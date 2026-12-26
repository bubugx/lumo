use crate::{agent_launch_path, cli_install, cli_process, provider_connections, types::Agent, Hub};
use serde::{Deserialize, Serialize};
use std::{path::PathBuf, process::Output, time::Duration};
use tauri::{ipc::Channel, State};
use tokio::{
    process::Command,
    sync::{watch, Mutex},
};

#[derive(Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Agreement {
    terms_url: String,
    privacy_url: String,
    version: String,
}

impl Agreement {
    fn from_cli(output: &str) -> Option<Self> {
        // DevEco prints the agreement details followed by an instruction to
        // confirm. The read-only command exits with code 1 on a pipe.
        let field = |label: &str| {
            output
                .lines()
                .find_map(|line| line.split_once(label).map(|(_, value)| value.trim()))
        };
        let url = |label: &str| {
            let value = field(label)?;
            let url = reqwest::Url::parse(value).ok()?;
            (url.scheme() == "https" && url.host_str() == Some("legal.cloud.huawei.com"))
                .then(|| url.into())
        };
        let version = field("Version: ")?;
        if version.is_empty() || version.len() > 40 || version.chars().any(char::is_control) {
            return None;
        }
        Some(Self {
            terms_url: url("Terms: ")?,
            privacy_url: url("Privacy: ")?,
            version: version.to_owned(),
        })
    }
}

struct Cli {
    program: String,
    path: String,
    cwd: PathBuf,
    agent: Agent,
}

impl Cli {
    async fn resolve(
        state: &Hub,
        agent: Agent,
    ) -> Result<(Self, crate::installations::CliUse), String> {
        default_agent(&agent)?;
        let usage = state.installations.use_cli(&agent.id)?;
        let root = state.file.parent().ok_or("应用目录不存在")?;
        let managed = cli_install::managed_path(root, &state.path);
        let (program, path) = agent_launch_path(&agent.command, &managed).await?;
        let cwd = root.join("agent-auth").join("deveco");
        tokio::fs::create_dir_all(&cwd)
            .await
            .map_err(|e| e.to_string())?;
        Ok((
            Self {
                program,
                path,
                cwd,
                agent,
            },
            usage,
        ))
    }

    fn auth_command(&self, args: &[&str]) -> Command {
        let mut command = Command::new(&self.program);
        command
            .arg("auth")
            .args(args)
            .current_dir(&self.cwd)
            .env("PATH", &self.path)
            .envs(&self.agent.env)
            .env("NO_COLOR", "1");
        command
    }

    async fn auth(&self, args: &[&str], deadline: Duration) -> Result<Output, String> {
        cli_process::output(&mut self.auth_command(args), deadline).await
    }

    async fn agreement(&self) -> Result<Agreement, String> {
        let output = self.auth(&["consent"], Duration::from_secs(15)).await?;
        Agreement::from_cli(&String::from_utf8_lossy(&output.stdout))
            .ok_or_else(|| "无法从已安装的 DevEco Code 读取产品协议。请更新 CLI 后重试。".into())
    }
}

fn default_agent(agent: &Agent) -> Result<(), String> {
    if agent.id != "deveco" || agent.protocol != "acp" || agent.instance_id.is_some() {
        return Err("请选择 DevEco Code 的默认账号。".into());
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn deveco_agreement(
    state: State<'_, Hub>,
    agent: Agent,
    reviewed: Option<Agreement>,
) -> Result<Agreement, String> {
    let (cli, usage) = Cli::resolve(&state, agent).await?;
    let lock = reviewed
        .as_ref()
        .map(|_| state.deveco_agreement_update.clone());
    usage
        .run(async move {
            let _active = lock
                .map(|lock| lock.try_lock_owned())
                .transpose()
                .map_err(|_| "正在保存 DevEco Code 产品协议，请稍后重试。")?;
            let agreement = cli.agreement().await?;
            if let Some(reviewed) = reviewed {
                if reviewed != agreement {
                    return Err("产品协议已更新，请重新打开使用设置并阅读最新协议。".into());
                }
                let output = cli
                    .auth(&["consent", "--accept"], Duration::from_secs(30))
                    .await?;
                let stdout = String::from_utf8_lossy(&output.stdout);
                if stdout.contains("Service agreements changed") {
                    return Err("服务协议已更新，请重新打开使用设置并阅读最新协议。".into());
                }
                if !output.status.success() || !stdout.contains("Product agreements accepted") {
                    return Err("DevEco Code 未确认接受协议，请重试。".into());
                }
                provider_connections::invalidate_account(&cli.agent);
            }
            Ok(agreement)
        })
        .await
}

#[derive(Clone)]
enum LoginState {
    Starting,
    BrowserRequested,
    BrowserUnconfirmed,
    Finished(Result<(), String>),
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum LoginProgress {
    BrowserRequested,
    BrowserUnconfirmed,
}

struct ActiveLogin {
    updates: watch::Receiver<LoginState>,
    cancel: watch::Sender<bool>,
}

#[derive(Default)]
pub(crate) struct LoginSessions(Mutex<Option<ActiveLogin>>);

impl LoginSessions {
    async fn start(
        &self,
        hub: &Hub,
        agent: Agent,
        restart: bool,
    ) -> Result<watch::Receiver<LoginState>, String> {
        default_agent(&agent)?;
        let mut active = self.0.lock().await;
        if let Some(previous) = active.as_mut() {
            if !matches!(*previous.updates.borrow(), LoginState::Finished(_)) {
                if !restart {
                    return Ok(previous.updates.clone());
                }
                // Release the previous CLI's local callback listener before relaunching.
                previous.cancel.send_replace(true);
                let _ = previous
                    .updates
                    .wait_for(|state| matches!(state, LoginState::Finished(_)))
                    .await;
            }
        }
        let (cli, usage) = Cli::resolve(hub, agent).await?;
        let (status, updates) = watch::channel(LoginState::Starting);
        let (cancel, cancelled) = watch::channel(false);
        let cancel_active = cancel.clone();
        tokio::spawn(async move {
            let _usage = usage;
            let result = cli.login(&status, cancelled).await;
            status.send_replace(LoginState::Finished(result));
        });
        *active = Some(ActiveLogin {
            updates: updates.clone(),
            cancel: cancel_active,
        });
        Ok(updates)
    }
}

impl Cli {
    async fn login(
        &self,
        status: &watch::Sender<LoginState>,
        cancelled: watch::Receiver<bool>,
    ) -> Result<(), String> {
        let mut command = self.auth_command(&[
            "login",
            "--provider",
            "deveco",
            "--method",
            "Sign in with HUAWEI ID",
        ]);
        let output = run_login(&mut command, status, cancelled, Duration::from_secs(15)).await?;
        login_result(&output)?;
        provider_connections::invalidate_account(&self.agent);
        Ok(())
    }
}

async fn run_login(
    command: &mut Command,
    status: &watch::Sender<LoginState>,
    cancelled: watch::Receiver<bool>,
    startup: Duration,
) -> Result<Output, String> {
    // The CLI owns the browser launch and loopback callback. Its output marks a
    // launch request, which can arrive before the browser window is visible.
    let (send, mut launch) = tokio::sync::oneshot::channel();
    let output = cli_process::output_until_cancelled(
        command,
        Duration::from_secs(300),
        cancelled,
        Some((b"Opening browser for login", send)),
    );
    tokio::pin!(output);
    let output = tokio::select! {
        result = &mut output => result,
        launched = tokio::time::timeout(startup, &mut launch) => match launched {
            Ok(Ok(())) => {
                status.send_replace(LoginState::BrowserRequested);
                output.await
            }
            Ok(Err(_)) => output.await,
            Err(_) => {
                status.send_replace(LoginState::BrowserUnconfirmed);
                tokio::select! {
                    result = &mut output => result,
                    launched = &mut launch => {
                        if launched.is_ok() {
                            status.send_replace(LoginState::BrowserRequested);
                        }
                        output.await
                    }
                }
            }
        }
    };
    output.map_err(|error| format!("华为账号登录未完成。{error}，请重试。"))
}

#[tauri::command]
pub(crate) async fn deveco_login(
    state: State<'_, Hub>,
    agent: Agent,
    restart: Option<bool>,
    on_progress: Channel<LoginProgress>,
) -> Result<(), String> {
    let mut updates = state
        .deveco_login_sessions
        .start(&state, agent, restart.unwrap_or(false))
        .await?;
    loop {
        let status = updates.borrow_and_update().clone();
        match status {
            LoginState::Starting => {}
            LoginState::BrowserRequested => {
                let _ = on_progress.send(LoginProgress::BrowserRequested);
            }
            LoginState::BrowserUnconfirmed => {
                let _ = on_progress.send(LoginProgress::BrowserUnconfirmed);
            }
            LoginState::Finished(result) => return result,
        }
        updates
            .changed()
            .await
            .map_err(|_| "DevEco Code 登录意外中断，请重试。")?;
    }
}

fn login_result(output: &Output) -> Result<(), String> {
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    if output.status.success() && stdout.contains("Login successful") {
        return Ok(());
    }
    if stdout.contains("only supports China-region accounts")
        || stderr.contains("only supports China-region accounts")
    {
        return Err("DevEco Code 当前仅支持中国区华为账号。".into());
    }
    if stdout.contains("only available in Mainland China")
        || stderr.contains("only available in Mainland China")
    {
        return Err("DevEco Code 当前仅在中国大陆提供登录服务。".into());
    }
    for text in [&stdout, &stderr] {
        if text.contains("Failed to open login page") || text.contains("Failed to open browser") {
            return Err("DevEco Code 无法打开系统浏览器，请检查默认浏览器设置后重试。".into());
        }
        if text.contains("All ports are in use") {
            return Err("DevEco Code 的本机授权回调端口已被占用，请结束其他登录后重试。".into());
        }
    }
    Err("DevEco Code 未确认华为账号登录成功，请重试。".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deveco_auth_reads_only_official_agreement_links() {
        let output = "┌  DevEco Code product agreements\n│\n●  Terms: https://legal.cloud.huawei.com/terms?code=CN\n│  Privacy: https://legal.cloud.huawei.com/privacy\n│  Version: 1\n";
        let agreement = Agreement::from_cli(output).unwrap();
        assert_eq!(agreement.version, "1");
        assert_eq!(
            agreement.terms_url,
            "https://legal.cloud.huawei.com/terms?code=CN"
        );
        assert!(Agreement::from_cli(
            &output.replace("legal.cloud.huawei.com/terms", "example.test/terms")
        )
        .is_none());
        assert!(Agreement::from_cli(&output.replace("Version: 1", "")).is_none());
    }

    #[cfg(unix)]
    #[test]
    fn deveco_auth_requires_a_login_confirmation_even_on_zero_exit() {
        use std::os::unix::process::ExitStatusExt;
        let mut output = Output {
            status: std::process::ExitStatus::from_raw(0),
            stdout: b"Opening browser for login...\nDone".to_vec(),
            stderr: vec![],
        };
        assert!(login_result(&output).is_err());
        output.stdout = b"Login successful\nDone".to_vec();
        assert!(login_result(&output).is_ok());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn deveco_auth_reports_browser_request_while_the_cli_waits() {
        let mut command = Command::new("/bin/sh");
        command.args([
            "-c",
            "printf 'Opening browser for login...\\n'; exec /bin/sleep 30",
        ]);
        let (status, mut updates) = watch::channel(LoginState::Starting);
        let (cancel, cancelled) = watch::channel(false);
        let output = run_login(&mut command, &status, cancelled, Duration::from_secs(5));
        tokio::pin!(output);
        tokio::select! {
            result = &mut output => panic!("CLI stopped before authorization: {result:?}"),
            changed = updates.changed() => {
                changed.unwrap();
                assert!(matches!(*updates.borrow(), LoginState::BrowserRequested));
            }
        }
        cancel.send_replace(true);
        assert!(output.await.unwrap_err().contains("CLI 操作已取消"));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn deveco_auth_offers_retry_without_stopping_a_slow_launch() {
        let mut command = Command::new("/bin/sleep");
        command.arg("30");
        let (status, mut updates) = watch::channel(LoginState::Starting);
        let (cancel, cancelled) = watch::channel(false);
        let output = run_login(&mut command, &status, cancelled, Duration::from_millis(40));
        tokio::pin!(output);
        tokio::select! {
            result = &mut output => panic!("Stopped a pending CLI: {result:?}"),
            changed = updates.changed() => {
                changed.unwrap();
                assert!(matches!(*updates.borrow(), LoginState::BrowserUnconfirmed));
            }
        }
        cancel.send_replace(true);
        assert!(output.await.unwrap_err().contains("CLI 操作已取消"));
    }
}
