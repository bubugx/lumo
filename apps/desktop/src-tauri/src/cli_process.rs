//! Bounded read-only CLI subprocesses with host-owned lifetime and release leases.
use std::process::Stdio;
use tokio::{
    io::AsyncReadExt,
    process::Command,
    time::{timeout, Duration},
};

/// Background CLI commands communicate through pipes, so Windows needs no console.
pub(crate) fn hide_console(command: &mut Command) {
    #[cfg(windows)]
    command.creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW);
    #[cfg(not(windows))]
    let _ = command;
}

#[cfg(windows)]
pub(crate) fn hide_console_std(command: &mut std::process::Command) {
    use std::os::windows::process::CommandExt;
    command.creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW);
}

/// A read-only query must reap its process before its installation-use permit
/// is released. Dropping Command::output on timeout only requests termination.
pub(crate) async fn output(
    command: &mut Command,
    deadline: Duration,
) -> Result<std::process::Output, String> {
    output_with_limits(command, deadline, 1024 * 1024, 1024 * 1024).await
}

/// Different read-only metadata formats have different bounded sizes. The
/// supervisor and process ownership stay identical for all callers.
pub(crate) async fn output_with_limits(
    command: &mut Command,
    deadline: Duration,
    stdout_limit: usize,
    stderr_limit: usize,
) -> Result<std::process::Output, String> {
    let program = command
        .as_std()
        .get_program()
        .to_str()
        .ok_or("CLI 入口编码无效")?;
    let generation = crate::cli_install::generations::use_program(program)?;
    hide_console(command);
    #[cfg(unix)]
    command.process_group(0);
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let mut child = command
        .spawn()
        .map_err(|_| "无法启动 CLI 查询，请检查可执行文件与参数".to_string())?;
    if let Some(lease) = &generation {
        lease.bind_child(child.id());
    }
    // The host supervisor owns the child and lease even if an IPC waiter or
    // discovery JoinSet is dropped. A deadline always terminates and reaps it.
    tokio::spawn(async move {
        let _generation = generation;
        let stdout = child.stdout.take().ok_or("CLI 查询标准输出不可用")?;
        let stderr = child.stderr.take().ok_or("CLI 查询错误输出不可用")?;
        async fn read(
            reader: impl tokio::io::AsyncRead + Unpin,
            limit: usize,
        ) -> Result<Vec<u8>, String> {
            let mut bytes = Vec::new();
            reader
                .take(limit as u64 + 1)
                .read_to_end(&mut bytes)
                .await
                .map_err(|_| "CLI 查询输出读取失败")?;
            if bytes.len() > limit {
                return Err("CLI 查询输出超过大小限制".into());
            }
            Ok(bytes)
        }
        let mut out = tokio::spawn(read(stdout, stdout_limit));
        let mut err = tokio::spawn(read(stderr, stderr_limit));
        let result = timeout(deadline, async {
            let stdout = (&mut out).await.map_err(|_| "CLI 查询标准输出任务中断")??;
            let stderr = (&mut err).await.map_err(|_| "CLI 查询错误输出任务中断")??;
            let status = child.wait().await.map_err(|_| "CLI 查询进程等待失败")?;
            Ok(std::process::Output {
                status,
                stdout,
                stderr,
            })
        })
        .await
        .unwrap_or_else(|_| Err("CLI 查询超时".into()));
        if result.is_err() {
            #[cfg(unix)]
            if let Some(pid) = child.id() {
                // Keep the leader unreaped until pipe collection finishes, so a
                // timeout cannot signal a group whose ID has already been reused.
                unsafe {
                    libc::kill(-(pid as i32), libc::SIGKILL);
                }
            }
            let _ = child.kill().await;
            let _ = child.wait().await;
        }
        out.abort();
        err.abort();
        result
    })
    .await
    .map_err(|_| "CLI 查询监督任务中断")?
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[tokio::test]
    async fn metadata_limits_are_independent_and_exact_boundaries_succeed() {
        for (stdout, stderr, valid) in [(6, 3, true), (5, 3, false), (6, 2, false)] {
            let mut command = Command::new("/bin/sh");
            command.args(["-c", "printf abcdef; printf xyz >&2"]);
            let result =
                output_with_limits(&mut command, Duration::from_secs(5), stdout, stderr).await;
            if valid {
                let output = result.unwrap();
                assert!(output.status.success());
                assert_eq!(output.stdout, b"abcdef");
                assert_eq!(output.stderr, b"xyz");
            } else {
                assert!(result.unwrap_err().contains("大小限制"));
            }
        }
    }
}
