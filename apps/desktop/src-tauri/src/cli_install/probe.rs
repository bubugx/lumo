//! Installation probes verify a runnable entry without opening an Agent task,
//! authenticating, or making a model request. Protocol adapters need an actual
//! handshake: accepting an empty successful `--version` is not that evidence.
use crate::{cli_catalog::Probe, installations::Context};
use serde_json::{json, Value};
use std::{collections::HashMap, process::Stdio, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWriteExt, BufReader},
    process::Command,
};

const OUTPUT_LIMIT: usize = 64 * 1024;
pub(crate) const TIMEOUT_ERROR: &str = "CLI 运行校验超时，已保留旧版本。";
async fn bounded(reader: impl AsyncRead + Unpin, limit: usize) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    reader
        .take((limit + 1) as u64)
        .read_to_end(&mut bytes)
        .await
        .map_err(|e| e.to_string())?;
    if bytes.len() > limit {
        return Err("CLI 校验输出超过限制，未切换版本。".into());
    }
    Ok(bytes)
}
fn version(value: &str) -> Result<String, String> {
    // Official Windows CLIs can print several version-detail lines with CRLF.
    // Normalize line endings before rejecting terminal control characters.
    let normalized = value.replace("\r\n", "\n");
    let text = normalized.trim();
    if text.is_empty()
        || text
            .chars()
            .any(|c| c.is_control() && c != '\n' && c != '\t')
    {
        return Err("CLI 未返回有效版本，未切换版本；请检查官方入口或安装方式。".into());
    }
    Ok(text.chars().take(160).collect())
}

#[cfg(test)]
mod version_tests {
    use super::version;

    #[test]
    fn windows_multiline_versions_accept_crlf_but_reject_terminal_controls() {
        assert_eq!(
            version("Hermes Agent v1.2.3\r\nPython: 3.14.9\r\n").unwrap(),
            "Hermes Agent v1.2.3\nPython: 3.14.9"
        );
        for output in ["", "\r\n", "1.2\rrewritten", "\u{1b}[31m1.2.3"] {
            assert!(version(output).is_err());
        }
    }
}
pub(crate) async fn verify(
    program: &str,
    path: &str,
    kind: &Probe,
    environment: &HashMap<String, String>,
    context: Option<&Context>,
) -> Result<String, String> {
    verify_with_deadline(
        program,
        path,
        kind,
        environment,
        context,
        Duration::from_secs(20),
    )
    .await
}

async fn verify_with_deadline(
    program: &str,
    path: &str,
    kind: &Probe,
    environment: &HashMap<String, String>,
    context: Option<&Context>,
    deadline: Duration,
) -> Result<String, String> {
    let mut command = Command::new(program);
    command.env("PATH", path).envs(environment);
    if matches!(kind, Probe::AcpSubcommand) {
        command.arg("acp");
    } else if matches!(kind, Probe::AcpFlag) {
        command.arg("--acp");
    }
    run(command, kind, context, deadline).await
}

/// Check the actual launch arguments, including ACP flags and bundled entry points.
/// An initialize request does not create a session or access a model.
pub(crate) async fn verify_acp(agent: &crate::types::Agent, path: &str) -> Result<String, String> {
    verify_acp_at(&agent.command, agent, path).await
}

/// The resolved executable can be a managed entry outside the inherited PATH.
pub(crate) async fn verify_acp_at(
    program: &str,
    agent: &crate::types::Agent,
    path: &str,
) -> Result<String, String> {
    let mut command = Command::new(program);
    command.args(&agent.args).env("PATH", path).envs(&agent.env);
    run(command, &Probe::Acp, None, Duration::from_secs(20)).await
}

#[cfg(test)]
#[tokio::test]
async fn pi_probe_uses_resolved_entry_and_configured_arguments() {
    let path = std::env::var("PATH").unwrap();
    let node = crate::resolve_command("node", &path).unwrap();
    let wrapper = r#"
        const input = require("node:readline").createInterface({input:process.stdin});
        input.once("line", line => {
            const req = JSON.parse(line);
            if (req.method !== "initialize" || process.argv[1] !== "acp" ||
                process.argv[2] !== process.env.LUMO_TEST_ARG) process.exit(3);
            console.log(JSON.stringify({jsonrpc:"2.0",id:req.id,
              result:{protocolVersion:1,agentInfo:{version:"1.2.3"}}}));
        });
    "#;
    let mut agent: crate::types::Agent = serde_json::from_value(json!({
        "id":"pi","name":"Pi","command":"unused-entry","protocol":"acp",
        "args":["-e", wrapper, "acp", "custom value"],"env":{"LUMO_TEST_ARG":"custom value"}
    }))
    .unwrap();
    assert_eq!(verify_acp_at(&node, &agent, &path).await.unwrap(), "1.2.3");
    agent.args[2] = "other".into();
    assert!(verify_acp_at(&node, &agent, &path).await.is_err());
}

// On Linux another concurrent fork can briefly inherit a writer for a
// freshly installed executable. Only retry a failed exec, never a running CLI.
#[cfg(any(target_os = "linux", test))]
async fn start_install_probe<T>(
    mut spawn: impl FnMut() -> std::io::Result<T>,
    mut cancel: Context,
    timeout: Duration,
) -> Result<(T, tokio::time::Instant), String> {
    use tokio::time::{sleep, sleep_until, Instant};

    let end = Instant::now() + timeout;
    let mut delays = [10, 20, 40, 80].into_iter();
    loop {
        if cancel.cancelled() {
            return Err(CANCEL_ERROR.into());
        }
        if Instant::now() >= end {
            return Err(TIMEOUT_ERROR.into());
        }
        let error = match spawn() {
            Ok(child) => return Ok((child, end)),
            Err(error) => error,
        };
        let Some(delay) = delays
            .next()
            .filter(|_| error.kind() == std::io::ErrorKind::ExecutableFileBusy)
        else {
            return Err(launch_error(error));
        };
        tokio::select! {
            biased;
            _ = cancel.wait_cancelled() => return Err(CANCEL_ERROR.into()),
            _ = sleep_until(end) => return Err(TIMEOUT_ERROR.into()),
            _ = sleep(Duration::from_millis(delay)) => {}
        }
    }
}

const CANCEL_ERROR: &str = "安装校验已取消，已保留旧版本。";

fn launch_error(error: std::io::Error) -> String {
    format!("CLI 安装后无法启动：{error}；已保留旧版本。")
}

#[cfg(test)]
mod install_start_tests {
    use super::*;
    use crate::installations::{Begin, Installations, Target, TargetKind};
    use std::io::ErrorKind;

    #[tokio::test]
    async fn only_busy_exec_retries_within_one_cancellable_budget() {
        let root = crate::data_paths::scratch(&format!("probe-{}", uuid::Uuid::new_v4())).unwrap();
        let manager = Installations::open(root.path()).unwrap();
        let id = uuid::Uuid::new_v4().to_string();
        let Begin::New(lease) = manager
            .begin(
                &id,
                Target {
                    kind: TargetKind::Cli,
                    id: "pi".into(),
                },
                &json!({}),
            )
            .unwrap()
        else {
            panic!()
        };
        let budget = Duration::from_secs(5);
        let mut attempts = 0;
        let (value, end) = start_install_probe(
            || {
                attempts += 1;
                if attempts == 1 {
                    Err(ErrorKind::ExecutableFileBusy.into())
                } else {
                    Ok(42)
                }
            },
            lease.context(),
            budget,
        )
        .await
        .unwrap();
        assert_eq!((value, attempts), (42, 2));
        assert!(end.saturating_duration_since(tokio::time::Instant::now()) < budget);

        for (kind, expected) in [
            (ErrorKind::PermissionDenied, 1),
            (ErrorKind::NotFound, 1),
            (ErrorKind::ExecutableFileBusy, 5),
        ] {
            let mut attempts = 0;
            let result = start_install_probe(
                || {
                    attempts += 1;
                    Err::<(), _>(kind.into())
                },
                lease.context(),
                budget,
            )
            .await;
            assert_eq!(result.unwrap_err(), launch_error(kind.into()));
            assert_eq!(attempts, expected);
        }
        let attempts = std::cell::Cell::new(0);
        let busy = || {
            attempts.set(attempts.get() + 1);
            Err::<(), _>(ErrorKind::ExecutableFileBusy.into())
        };
        let result = start_install_probe(busy, lease.context(), Duration::from_millis(2)).await;
        assert_eq!(result.unwrap_err(), TIMEOUT_ERROR);
        // A preempted task may already be out of time before the first attempt.
        assert!(attempts.get() <= 1);

        attempts.set(0);
        let (result, _) = tokio::join!(biased;
            start_install_probe(busy, lease.context(), budget),
            async { manager.cancel(&id).unwrap(); }
        );
        assert_eq!(result.unwrap_err(), CANCEL_ERROR);
        assert_eq!(attempts.get(), 1);
    }

    #[cfg(target_os = "linux")]
    #[tokio::test]
    async fn an_open_writer_delays_the_install_probe_without_replaying_it() {
        use std::{fs, os::unix::fs::PermissionsExt};
        let root = crate::data_paths::scratch(&format!("probe-{}", uuid::Uuid::new_v4())).unwrap();
        let script = root.path().join("probe.sh");
        fs::write(&script, "#!/bin/sh\necho ran >> \"$0.runs\"\necho 1.2.3\n").unwrap();
        fs::set_permissions(&script, fs::Permissions::from_mode(0o755)).unwrap();
        let writer = fs::OpenOptions::new().write(true).open(&script).unwrap();
        assert_eq!(
            Command::new(&script).spawn().unwrap_err().raw_os_error(),
            Some(libc::ETXTBSY)
        );
        let manager = Installations::open(root.path()).unwrap();
        let Begin::New(lease) = manager
            .begin(
                &uuid::Uuid::new_v4().to_string(),
                Target {
                    kind: TargetKind::Cli,
                    id: "pi".into(),
                },
                &json!({}),
            )
            .unwrap()
        else {
            panic!()
        };
        let context = lease.context();
        let environment = HashMap::new();
        let (answer, _) = tokio::join!(biased;
            verify(script.to_str().unwrap(), "/usr/bin:/bin", &Probe::Version, &environment, Some(&context)),
            async { drop(writer) }
        );
        assert_eq!(answer.as_deref(), Ok("1.2.3"));
        assert_eq!(
            fs::read_to_string(root.path().join("probe.sh.runs")).unwrap(),
            "ran\n"
        );
        lease.complete(answer.map(|_| ())).await.unwrap();
    }
}

async fn run(
    mut command: Command,
    kind: &Probe,
    context: Option<&Context>,
    deadline: Duration,
) -> Result<String, String> {
    let native_bridge = command
        .as_std()
        .get_args()
        .any(|arg| arg == "--lumo-kimi" || arg == "--lumo-pi-roam");
    let program = command
        .as_std()
        .get_program()
        .to_str()
        .ok_or("CLI 入口编码无效")?;
    let _generation = super::generations::use_program(program)?;
    crate::cli_process::hide_console(&mut command);
    command
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    match kind {
        Probe::Version => {
            command.arg("--version").stdin(Stdio::null());
        }
        Probe::Acp | Probe::AcpSubcommand | Probe::AcpFlag => {
            command.stdin(Stdio::piped());
        }
    }
    #[cfg(unix)]
    command.process_group(0);
    #[cfg(target_os = "linux")]
    let (mut child, deadline) = match context {
        Some(context) => start_install_probe(|| command.spawn(), context.clone(), deadline).await?,
        None => (
            command.spawn().map_err(launch_error)?,
            tokio::time::Instant::now() + deadline,
        ),
    };
    #[cfg(not(target_os = "linux"))]
    let mut child = command.spawn().map_err(launch_error)?;
    let process_id = child.id();
    if let Some(lease) = &_generation {
        lease.bind_child(process_id);
    }
    let stdout = child.stdout.take().ok_or("CLI 校验输出不可用")?;
    let stderr = child.stderr.take().ok_or("CLI 校验错误输出不可用")?;
    let mut errors = tokio::spawn(bounded(stderr, OUTPUT_LIMIT));
    let mut diagnostics = None;
    let mut cancel = context.cloned();
    let action = async {
        match kind {
            Probe::Version => {
                // Keep the group leader unreaped until both pipes finish. A
                // descendant may inherit either pipe after its parent exits;
                // timeout/cancellation must still own the process-group ID.
                let (output, stderr) = tokio::join!(bounded(stdout, OUTPUT_LIMIT), &mut errors);
                diagnostics =
                    Some(stderr.unwrap_or_else(|_| Err("CLI 校验错误输出任务中断".into())));
                let output = output?;
                diagnostics
                    .as_ref()
                    .unwrap()
                    .as_ref()
                    .map_err(Clone::clone)?;
                let status = child.wait().await.map_err(|e| e.to_string())?;
                if !status.success() {
                    return Err("CLI 安装后无法运行，已保留旧版本。".into());
                }
                let answer = version(&String::from_utf8_lossy(&output));
                if answer.is_err() {
                    if let Some(context) = context {
                        let preview: String = String::from_utf8_lossy(&output)
                            .chars()
                            .take(1024)
                            .collect();
                        context.log(&format!(
                            "CLI 版本输出无效（转义预览）：{}",
                            serde_json::to_string(&preview).unwrap_or_default()
                        ))?;
                    }
                }
                answer
            }
            Probe::Acp | Probe::AcpSubcommand | Probe::AcpFlag => {
                let mut input = child.stdin.take().ok_or("CLI 初始化输入不可用")?;
                let request = json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1,"clientCapabilities":{},"clientInfo":{"name":"lumo-install-check","version":env!("CARGO_PKG_VERSION")}}});
                input
                    .write_all(format!("{request}\n").as_bytes())
                    .await
                    .map_err(|e| e.to_string())?;
                input.flush().await.map_err(|e| e.to_string())?;
                let mut lines = BufReader::new(stdout.take(OUTPUT_LIMIT as u64)).lines();
                while let Some(line) = lines.next_line().await.map_err(|e| e.to_string())? {
                    let Ok(response) = serde_json::from_str::<Value>(&line) else {
                        continue;
                    };
                    if response["id"] != 1 {
                        continue;
                    }
                    if response["error"].is_object() {
                        return Err("CLI 的 ACP 初始化失败，未切换版本；请查看安装日志。".into());
                    }
                    if response["result"]["protocolVersion"] != 1 {
                        return Err("CLI 未返回受支持的 ACP 协议版本，未切换版本。".into());
                    }
                    return version(
                        response["result"]["agentInfo"]["version"]
                            .as_str()
                            .unwrap_or(""),
                    );
                }
                Err("CLI 在返回 ACP 初始化结果前退出，未切换版本。".into())
            }
        }
    };
    #[cfg(target_os = "linux")]
    let timeout = tokio::time::sleep_until(deadline);
    #[cfg(not(target_os = "linux"))]
    let timeout = tokio::time::sleep(deadline);
    let result = tokio::select! { biased;
        _ = async { match &mut cancel { Some(context) => context.wait_cancelled().await, None => std::future::pending().await } } => Err(CANCEL_ERROR.into()),
        _ = timeout => Err(TIMEOUT_ERROR.into()),
        value = action => value,
    };
    // ACP initialize is sufficient; never create a session or leave the probe
    // process (and any inherited subprocesses) running after activation.
    // Child::id becomes None after wait has reaped the process. Never signal
    // the captured spawn PID after that point: the OS may already reuse it.
    #[cfg(unix)]
    if native_bridge {
        if let Some(pid) = child.id() {
            unsafe {
                libc::kill(-(pid as i32), libc::SIGTERM);
            }
            let _ = tokio::time::timeout(Duration::from_millis(4500), child.wait()).await;
        }
    }
    if let Some(pid) = child.id() {
        #[cfg(unix)]
        unsafe {
            libc::kill(-(pid as i32), libc::SIGKILL);
        }
        #[cfg(windows)]
        {
            let _ = crate::background_command("taskkill.exe")
                .args(["/PID", &pid.to_string(), "/T", "/F"])
                .output()
                .await;
        }
        let _ = child.kill().await;
        let _ = child.wait().await;
    }
    let diagnostics = match diagnostics {
        Some(bytes) => Ok(Ok(bytes)),
        None => tokio::time::timeout(Duration::from_millis(500), &mut errors).await,
    };
    match diagnostics {
        Ok(Ok(Ok(bytes))) if !bytes.is_empty() && result.is_err() => {
            if let Some(context) = context {
                context.log(&String::from_utf8_lossy(&bytes))?;
            }
        }
        Err(_) => {
            errors.abort();
            let _ = errors.await;
        }
        _ => {}
    }
    result
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::installations::{Begin, Installations, Target, TargetKind};

    #[test]
    #[ignore = "subprocess endpoint invoked by probe lifetime tests"]
    fn descendant_lock_peer() {
        use std::os::fd::AsRawFd;
        let path = std::path::PathBuf::from(std::env::var_os("LUMO_PROBE_QA_LOCK").unwrap());
        let file = std::fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(false)
            .open(&path)
            .unwrap();
        assert_eq!(
            unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) },
            0
        );
        std::fs::write(path.with_extension("ready"), "ready").unwrap();
        std::thread::sleep(Duration::from_secs(30));
    }

    #[tokio::test]
    async fn inherited_stderr_timeout_cancellation_and_acp_completion_release_descendants() {
        use std::os::{fd::AsRawFd, unix::fs::PermissionsExt};
        for mode in ["timeout", "cancel", "acp"] {
            let root =
                std::env::temp_dir().join(format!("lumo probe lifetime {}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(&root).unwrap();
            let lock = root.join("descendant.lock");
            let ready = lock.with_extension("ready");
            let script = root.join("probe.sh");
            let peer = "\"$LUMO_PROBE_QA_EXE\" --ignored --exact cli_install::probe::tests::descendant_lock_peer --nocapture >/dev/null &\nwhile [ ! -f \"$LUMO_PROBE_QA_READY\" ]; do sleep 0.01; done\n";
            let response = if mode == "acp" {
                "read request\nprintf '%s\\n' '{\"id\":1,\"result\":{\"protocolVersion\":1,\"agentInfo\":{\"version\":\"1.2.3\"}}}'\nread next\n"
            } else {
                // The descendant closes stdout but retains stderr. Reaping
                // this leader before stderr EOF loses safe group ownership.
                "printf '1.2.3\\n'\nexit 0\n"
            };
            std::fs::write(&script, format!("#!/bin/sh\n{peer}{response}")).unwrap();
            std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
            let manager = Installations::open(&root.join("tasks")).unwrap();
            let id = uuid::Uuid::new_v4().to_string();
            let Begin::New(lease) = manager
                .begin(
                    &id,
                    Target {
                        kind: TargetKind::Cli,
                        id: "pi".into(),
                    },
                    &json!({}),
                )
                .unwrap()
            else {
                panic!()
            };
            let environment = HashMap::from([
                (
                    "LUMO_PROBE_QA_EXE".into(),
                    std::env::current_exe()
                        .unwrap()
                        .to_string_lossy()
                        .into_owned(),
                ),
                (
                    "LUMO_PROBE_QA_LOCK".into(),
                    lock.to_string_lossy().into_owned(),
                ),
                (
                    "LUMO_PROBE_QA_READY".into(),
                    ready.to_string_lossy().into_owned(),
                ),
            ]);
            let context = lease.context();
            let kind = if mode == "acp" {
                Probe::Acp
            } else {
                Probe::Version
            };
            let cancel = async {
                if mode == "cancel" {
                    let _ = tokio::time::timeout(Duration::from_secs(5), async {
                        while !ready.exists() {
                            tokio::time::sleep(Duration::from_millis(10)).await;
                        }
                    })
                    .await;
                    manager.cancel(&id).unwrap();
                }
            };
            let (answer, _) = tokio::join!(
                verify_with_deadline(
                    script.to_str().unwrap(),
                    "/usr/bin:/bin",
                    &kind,
                    &environment,
                    Some(&context),
                    // macOS can spend close to two seconds validating both
                    // the shell entry and the freshly linked helper binary.
                    // Leave startup room while still forcing the inherited
                    // pipe to time out (production keeps its own deadline).
                    Duration::from_secs(if mode == "timeout" { 5 } else { 10 })
                ),
                cancel
            );
            if mode == "acp" {
                assert_eq!(answer.as_deref(), Ok("1.2.3"));
            } else {
                assert!(
                    answer.as_ref().unwrap_err().contains(if mode == "cancel" {
                        "取消"
                    } else {
                        "超时"
                    }),
                    "unexpected probe result in {mode}: {answer:?}"
                );
            }
            assert!(ready.exists(), "the real descendant must have started");
            let file = std::fs::OpenOptions::new().write(true).open(&lock).unwrap();
            assert_eq!(
                unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) },
                0,
                "probe returned with a live descendant in {mode}"
            );
            lease.complete(answer.map(|_| ())).await.unwrap();
            std::fs::remove_dir_all(root).unwrap();
        }
    }
    async fn fixture(body: &str, kind: Probe) -> Result<String, String> {
        fixture_configured(body, kind, None).await
    }
    async fn fixture_configured(
        body: &str,
        kind: Probe,
        config: Option<crate::cli_catalog::ProbeConfig>,
    ) -> Result<String, String> {
        use std::os::unix::fs::PermissionsExt;
        let root = std::env::temp_dir().join(format!("lumo-cli-probe-{}", uuid::Uuid::new_v4()));
        tokio::fs::create_dir_all(&root).await.unwrap();
        let script = root.join("probe.sh");
        tokio::fs::write(&script, format!("#!/bin/sh\n{body}\n"))
            .await
            .unwrap();
        tokio::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755))
            .await
            .unwrap();
        let manager = Installations::open(&root).unwrap();
        let Begin::New(lease) = manager
            .begin(
                &uuid::Uuid::new_v4().to_string(),
                Target {
                    kind: TargetKind::Cli,
                    id: "pi".into(),
                },
                &json!({}),
            )
            .unwrap()
        else {
            panic!()
        };
        let environment = config
            .map(|c| c.environment(&root.join(".version-probe")))
            .unwrap_or_default();
        let answer = verify(
            script.to_str().unwrap(),
            "/usr/bin:/bin",
            &kind,
            &environment,
            Some(&lease.context()),
        )
        .await;
        lease.complete(answer.clone().map(|_| ())).await.unwrap();
        tokio::fs::remove_dir_all(root).await.unwrap();
        answer
    }
    #[tokio::test]
    async fn vendor_first_start_writes_stay_in_the_installation_probe_directory() {
        for (id, variable) in [
            ("claude", "CLAUDE_CONFIG_DIR"),
            ("cursor", "CURSOR_CONFIG_DIR"),
            ("cline", "CLINE_DIR"),
        ] {
            let catalog = crate::cli_catalog::Catalog::bundled().unwrap();
            let config = catalog
                .agents
                .iter()
                .find(|a| a.id == id)
                .unwrap()
                .probe_config
                .clone();
            let body = format!(
                "test -n \"${variable}\" || exit 42\ncase \"${variable}\" in */.version-probe) ;; *) exit 43 ;; esac\nmkdir -p \"${variable}\"\nprintf '{{}}' > \"${variable}/first-start.json\"\nprintf '1.2.3\\n'"
            );
            assert_eq!(
                fixture_configured(&body, Probe::Version, config)
                    .await
                    .unwrap(),
                "1.2.3"
            );
        }
    }
    #[tokio::test]
    async fn empty_version_exit_is_not_a_verified_installation() {
        assert!(fixture("exit 0", Probe::Version)
            .await
            .unwrap_err()
            .contains("有效版本"));
        assert_eq!(
            fixture("printf '1.2.3\\n'", Probe::Version).await.unwrap(),
            "1.2.3"
        );
    }
    #[tokio::test]
    async fn adapter_initialize_is_verified_without_creating_a_session() {
        let body = "read request\ncase \"$request\" in *'\"method\":\"initialize\"'*) ;; *) exit 2 ;; esac\nprintf '%s\\n' '{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{\"protocolVersion\":1,\"agentInfo\":{\"version\":\"0.0.34\"}}}'\nread next\nexit 99";
        assert_eq!(fixture(body, Probe::Acp).await.unwrap(), "0.0.34");
        let flagged = format!("test \"$1\" = --acp || exit 3\n{body}");
        assert_eq!(fixture(&flagged, Probe::AcpFlag).await.unwrap(), "0.0.34");
        assert!(fixture(
            "read request\nprintf '%s\\n' '{\"id\":1,\"error\":{\"message\":\"failed\"}}'",
            Probe::Acp
        )
        .await
        .unwrap_err()
        .contains("初始化失败"));
        assert!(fixture(
            "read request\nprintf '%s\\n' '{\"id\":1,\"result\":{\"protocolVersion\":2}}'",
            Probe::Acp
        )
        .await
        .unwrap_err()
        .contains("协议版本"));
    }
}
