//! Shared streaming installer process lifetime, cancellation and bounded logging.
use crate::installations::Context;
use std::{collections::BTreeMap, path::Path, process::Stdio, time::Duration};
use tokio::io::AsyncReadExt;

pub(super) async fn run(
    program: &str,
    args: &[String],
    cwd: &Path,
    path: &str,
    context: &Context,
) -> Result<(), String> {
    run_with_environment(program, args, cwd, path, context, &BTreeMap::new()).await
}
pub(super) async fn run_with_environment(
    program: &str,
    args: &[String],
    cwd: &Path,
    path: &str,
    context: &Context,
    environment: &BTreeMap<String, String>,
) -> Result<(), String> {
    run_with_statuses(program, args, cwd, path, context, environment, &[]).await
}
pub(super) async fn run_with_statuses(
    program: &str,
    args: &[String],
    cwd: &Path,
    path: &str,
    context: &Context,
    environment: &BTreeMap<String, String>,
    accepted_codes: &[u32],
) -> Result<(), String> {
    run_with_deadline(
        program,
        args,
        cwd,
        path,
        context,
        environment,
        accepted_codes,
        Duration::from_secs(1800),
    )
    .await
}

async fn run_with_deadline(
    program: &str,
    args: &[String],
    cwd: &Path,
    path: &str,
    context: &Context,
    environment: &BTreeMap<String, String>,
    accepted_codes: &[u32],
    deadline: Duration,
) -> Result<(), String> {
    context.log(&format!(
        "执行 {} {}",
        Path::new(program)
            .file_name()
            .unwrap_or_default()
            .to_string_lossy(),
        args.join(" ")
    ))?;
    let mut cmd = crate::background_command(program);
    cmd.args(args)
        .envs(environment)
        .current_dir(cwd)
        .env("PATH", path)
        .env("CI", "1")
        .env("NONINTERACTIVE", "1")
        .env("HOMEBREW_NO_AUTO_UPDATE", "1")
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(unix)]
    cmd.process_group(0);
    let mut child = cmd.spawn().map_err(|e| format!("无法启动安装程序：{e}"))?;
    let stdout = child.stdout.take().ok_or("安装输出不可用")?;
    let stderr = child.stderr.take().ok_or("安装错误输出不可用")?;
    let (sender, mut receiver) = tokio::sync::mpsc::channel::<Result<Vec<u8>, String>>(16);
    let copy = |mut reader: Box<dyn tokio::io::AsyncRead + Unpin + Send>,
                sender: tokio::sync::mpsc::Sender<Result<Vec<u8>, String>>| {
        tokio::spawn(async move {
            let mut buffer = [0u8; 4096];
            loop {
                match reader.read(&mut buffer).await {
                    Ok(0) => break,
                    Err(_) => {
                        let _ = sender
                            .send(Err("安装输出读取失败，请重新检查安装状态。".into()))
                            .await;
                        break;
                    }
                    Ok(n) => {
                        if sender.send(Ok(buffer[..n].to_vec())).await.is_err() {
                            break;
                        }
                    }
                }
            }
        })
    };
    let out = copy(Box::new(stdout), sender.clone());
    let err = copy(Box::new(stderr), sender.clone());
    drop(sender);
    let mut cancel = context.clone();
    let timeout = tokio::time::sleep(deadline);
    tokio::pin!(timeout);
    let mut log = String::new();
    let mut tick = tokio::time::interval(Duration::from_millis(250));
    let mut closed = false;
    // The group leader remains unreaped while a descendant holds an output
    // pipe. Such descendants can still be writing the new installation. Do
    // not activate it early or lose the process-group identity on cancellation.
    let result = async {
        loop {
            tokio::select! {
                biased;
                _ = cancel.wait_cancelled() => break Err("安装已取消；官方脚本或系统包管理器已完成的修改可能保留，请重新检测。".into()),
                _ = &mut timeout => break Err("安装超过 30 分钟，请检查网络和安装依赖后重试。".into()),
                status = child.wait(), if closed => {
                    let status = status.map_err(|e| e.to_string())?;
                    let accepted = status.code().is_some_and(|code| accepted_codes.contains(&(code as u32)));
                    break if status.success() || accepted {
                        Ok(())
                    } else {
                        Err(format!("安装程序退出：{status}。请查看安装日志。"))
                    };
                }
                chunk = receiver.recv(), if !closed => {
                    if let Some(chunk) = chunk {
                        log.push_str(&String::from_utf8_lossy(&chunk?));
                        if log.len() > 8192 {
                            context.log(&log)?;
                            log.clear();
                        }
                    } else {
                        closed = true;
                    }
                }
                _ = tick.tick(), if !log.is_empty() => {
                    context.log(&log)?;
                    log.clear();
                }
            }
        }
    }.await;
    if result.is_err() {
        #[cfg(unix)]
        if let Some(id) = child.id() {
            unsafe {
                libc::kill(-(id as i32), libc::SIGKILL);
            }
        }
        #[cfg(windows)]
        if let Some(id) = child.id() {
            let _ = crate::background_command("taskkill.exe")
                .args(["/PID", &id.to_string(), "/T", "/F"])
                .output()
                .await;
        }
        let _ = child.kill().await;
        let _ = child.wait().await;
    }
    // Child processes can inherit a pipe. Never hang waiting for pipe EOF.
    let _ = tokio::time::timeout(Duration::from_millis(500), async {
        while let Some(Ok(chunk)) = receiver.recv().await {
            log.push_str(&String::from_utf8_lossy(&chunk));
            if log.len() > 8192 {
                context.log(&log)?;
                log.clear();
            }
        }
        Ok::<(), String>(())
    })
    .await;
    out.abort();
    err.abort();
    let _ = out.await;
    let _ = err.await;
    if !log.is_empty() {
        context.log(&log)?;
    }
    result
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::installations::{Begin, Installations, Target, TargetKind};
    use std::os::fd::AsRawFd;

    #[test]
    #[ignore = "real subprocess endpoint invoked by installer runner tests"]
    fn inherited_writer_peer() {
        let root = std::path::PathBuf::from(std::env::var_os("LUMO_INSTALL_RUNNER_QA").unwrap());
        let lock = std::fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(root.join("writer.lock"))
            .unwrap();
        assert_eq!(
            unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) },
            0
        );
        std::fs::write(root.join("ready"), "ready").unwrap();
        let delay: u64 = std::env::var("LUMO_INSTALL_RUNNER_DELAY_MS")
            .unwrap()
            .parse()
            .unwrap();
        std::thread::sleep(Duration::from_millis(delay));
        std::fs::write(root.join("installed-file"), "complete").unwrap();
        eprintln!("final descendant installation output");
    }

    async fn fixture(mode: &str, exit: u32, accepted: &[u32]) {
        let root =
            std::env::temp_dir().join(format!("lumo installer writer {}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let manager = Installations::open(&root.join("tasks")).unwrap();
        let id = uuid::Uuid::new_v4().to_string();
        let Begin::New(lease) = manager
            .begin(
                &id,
                Target {
                    kind: TargetKind::Cli,
                    id: "codex".into(),
                },
                &serde_json::json!({}),
            )
            .unwrap()
        else {
            panic!()
        };
        let environment = BTreeMap::from([
            (
                "LUMO_INSTALL_RUNNER_QA".into(),
                root.to_string_lossy().into_owned(),
            ),
            (
                "LUMO_INSTALL_RUNNER_EXE".into(),
                std::env::current_exe()
                    .unwrap()
                    .to_string_lossy()
                    .into_owned(),
            ),
            (
                "LUMO_INSTALL_RUNNER_DELAY_MS".into(),
                if mode == "finish" { "400" } else { "30000" }.into(),
            ),
        ]);
        // The actual parent exits while the descendant still holds stderr and
        // has not written the installed file. The old runner returned early.
        let script = format!("\"$LUMO_INSTALL_RUNNER_EXE\" --ignored --exact cli_install::runner::tests::inherited_writer_peer --nocapture >/dev/null &\nwhile [ ! -f \"$LUMO_INSTALL_RUNNER_QA/ready\" ]; do sleep 0.01; done\nexit {exit}\n");
        let args = vec!["-c".into(), script];
        let context = lease.context();
        let cancel = async {
            if mode == "cancel" {
                let _ = tokio::time::timeout(Duration::from_secs(5), async {
                    while !root.join("ready").exists() {
                        tokio::time::sleep(Duration::from_millis(10)).await;
                    }
                })
                .await;
                manager.cancel(&id).unwrap();
            }
        };
        let (result, _) = tokio::join!(
            run_with_deadline(
                "/bin/sh",
                &args,
                &root,
                "/usr/bin:/bin",
                &context,
                &environment,
                accepted,
                Duration::from_secs(if mode == "timeout" { 2 } else { 10 })
            ),
            cancel
        );
        assert!(
            root.join("ready").exists(),
            "descendant did not start: {result:?}"
        );
        if mode == "finish" {
            if exit == 0 || accepted.contains(&exit) {
                assert_eq!(result, Ok(()));
            } else {
                assert!(result.as_ref().unwrap_err().contains("退出"));
            }
            assert_eq!(
                std::fs::read_to_string(root.join("installed-file")).unwrap(),
                "complete"
            );
        } else {
            assert!(result.as_ref().unwrap_err().contains(if mode == "cancel" {
                "取消"
            } else {
                "30 分钟"
            }));
            assert!(
                !root.join("installed-file").exists(),
                "cancelled writer completed unexpectedly"
            );
        }
        let lock = std::fs::OpenOptions::new()
            .write(true)
            .open(root.join("writer.lock"))
            .unwrap();
        assert_eq!(
            unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) },
            0,
            "installer returned before the actual descendant released its lock"
        );
        let task = lease.complete(result).await.unwrap();
        if mode == "finish" {
            assert!(task.logs.contains("final descendant installation output"));
        }
        std::fs::remove_dir_all(root).unwrap();
    }

    #[tokio::test]
    async fn completion_waits_for_actual_writes_and_preserves_final_output_and_exit_status() {
        fixture("finish", 0, &[]).await;
        fixture("finish", 7, &[7]).await;
        fixture("finish", 9, &[]).await;
    }

    #[tokio::test]
    async fn timeout_and_cancellation_release_inherited_writer_before_return() {
        fixture("timeout", 0, &[]).await;
        fixture("cancel", 0, &[]).await;
    }
}
