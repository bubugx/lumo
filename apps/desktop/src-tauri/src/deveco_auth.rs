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
    #[cfg(unix)]
    Browser(reqwest::Url),
    #[cfg(not(unix))]
    Delegated,
    Finished(Result<(), String>),
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum LoginProgress {
    #[cfg(unix)]
    BrowserOpened,
    #[cfg(not(unix))]
    BrowserRequested,
}

struct ActiveLogin {
    updates: watch::Receiver<LoginState>,
    #[cfg(not(unix))]
    cancel: watch::Sender<bool>,
}

#[derive(Default)]
pub(crate) struct LoginSessions(Mutex<Option<ActiveLogin>>);

impl LoginSessions {
    async fn start(&self, hub: &Hub, agent: Agent) -> Result<watch::Receiver<LoginState>, String> {
        default_agent(&agent)?;
        let mut active = self.0.lock().await;
        if let Some(previous) = active.as_mut() {
            if !matches!(*previous.updates.borrow(), LoginState::Finished(_)) {
                #[cfg(unix)]
                return Ok(previous.updates.clone());
                #[cfg(not(unix))]
                {
                    // The Windows CLI uses the shell's built-in browser launch.
                    // Wait for its process to exit before starting another login.
                    previous.cancel.send_replace(true);
                    let _ = previous
                        .updates
                        .wait_for(|state| matches!(state, LoginState::Finished(_)))
                        .await;
                }
            }
        }
        let (cli, usage) = Cli::resolve(hub, agent).await?;
        let (status, updates) = watch::channel(LoginState::Starting);
        let (cancel, cancelled) = watch::channel(false);
        #[cfg(not(unix))]
        let cancel_active = cancel.clone();
        tokio::spawn(async move {
            let _usage = usage;
            let result = cli.login(&status, cancel, cancelled).await;
            status.send_replace(LoginState::Finished(result));
        });
        *active = Some(ActiveLogin {
            updates: updates.clone(),
            #[cfg(not(unix))]
            cancel: cancel_active,
        });
        Ok(updates)
    }
}

impl Cli {
    async fn login(
        &self,
        status: &watch::Sender<LoginState>,
        cancel: watch::Sender<bool>,
        cancelled: watch::Receiver<bool>,
    ) -> Result<(), String> {
        let mut command = self.auth_command(&[
            "login",
            "--provider",
            "deveco",
            "--method",
            "Sign in with HUAWEI ID",
        ]);
        #[cfg(unix)]
        let browser = BrowserRequest::prepare(&self.cwd, &mut command)?;
        #[cfg(unix)]
        let progress = None;
        #[cfg(not(unix))]
        let (progress, launch) = {
            let (send, receive) = tokio::sync::oneshot::channel();
            (Some((&b"Opening browser for login..."[..], send)), receive)
        };
        let output = cli_process::output_until_cancelled(
            &mut command,
            Duration::from_secs(300),
            cancelled,
            progress,
        );
        tokio::pin!(output);
        #[cfg(unix)]
        let output = tokio::select! {
            result = &mut output => result,
            link = tokio::time::timeout(Duration::from_secs(45), browser.url()) => {
                match link {
                    Ok(Ok(url)) => { status.send_replace(LoginState::Browser(url)); }
                    _ => {
                        cancel.send_replace(true);
                        let _ = output.await;
                        return Err("DevEco Code 未能打开华为授权页面，请重新登录。".into());
                    }
                }
                output.await
            }
        };
        #[cfg(not(unix))]
        let output = tokio::select! {
            result = &mut output => result,
            launched = tokio::time::timeout(Duration::from_secs(45), launch) => {
                match launched {
                    Ok(Ok(())) => { status.send_replace(LoginState::Delegated); }
                    Ok(Err(_)) => {}
                    Err(_) => {
                        cancel.send_replace(true);
                        let _ = output.await;
                        return Err("DevEco Code 未能打开华为授权页面，请重新登录。".into());
                    }
                }
                output.await
            }
        };
        let output = output.map_err(|error| format!("华为账号登录未完成。{error}，请重试。"))?;
        login_result(&output)?;
        provider_connections::invalidate_account(&self.agent);
        Ok(())
    }
}

#[cfg(unix)]
struct BrowserRequest(PathBuf);

#[cfg(unix)]
impl BrowserRequest {
    fn prepare(cwd: &std::path::Path, command: &mut Command) -> Result<Self, String> {
        use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
        const CAPTURE: &str = r#"#!/bin/sh
umask 077
[ "$#" -eq 1 ] || exit 1
printf '%s' "$1" > "$LUMO_DEVECO_BROWSER_REQUEST.tmp" &&
    /bin/mv -f "$LUMO_DEVECO_BROWSER_REQUEST.tmp" "$LUMO_DEVECO_BROWSER_REQUEST"
"#;
        let directory = cwd.join(format!("browser-{}", uuid::Uuid::new_v4()));
        std::fs::DirBuilder::new()
            .mode(0o700)
            .create(&directory)
            .map_err(|_| "无法准备 DevEco Code 浏览器授权。")?;
        let request = Self(directory);
        for launcher in ["open", "xdg-open"] {
            let file = request.0.join(launcher);
            std::fs::write(&file, CAPTURE)
                .and_then(|_| {
                    std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o700))
                })
                .map_err(|_| "无法准备 DevEco Code 浏览器授权。")?;
        }
        let inherited_path = std::env::var_os("PATH").unwrap_or_default();
        let path = command
            .as_std()
            .get_envs()
            .find_map(|(name, value)| (name == "PATH").then_some(value).flatten())
            .unwrap_or(&inherited_path);
        let path = std::env::join_paths(
            std::iter::once(request.0.clone()).chain(std::env::split_paths(path)),
        )
        .map_err(|_| "DevEco Code 的可执行文件搜索路径无效。")?;
        command
            .env("PATH", path)
            .env("LUMO_DEVECO_BROWSER_REQUEST", request.0.join("url"));
        Ok(request)
    }

    async fn url(&self) -> Result<reqwest::Url, String> {
        let file = self.0.join("url");
        loop {
            match tokio::fs::read_to_string(&file).await {
                Ok(value) => {
                    let _ = tokio::fs::remove_file(&file).await;
                    return official_login_url(&value)
                        .ok_or_else(|| "DevEco Code 返回了无效的华为授权地址。".into());
                }
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                    tokio::time::sleep(Duration::from_millis(100)).await;
                }
                Err(_) => return Err("无法读取 DevEco Code 的华为授权地址。".into()),
            }
        }
    }
}

#[cfg(unix)]
impl Drop for BrowserRequest {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[cfg(unix)]
fn official_login_url(value: &str) -> Option<reqwest::Url> {
    let url = reqwest::Url::parse(value).ok()?;
    (url.scheme() == "https"
        && url.host_str() == Some("cn.devecostudio.huawei.com")
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url.path() == "/console/DevEcoIDE/apply")
        .then_some(url)
}

#[tauri::command]
pub(crate) async fn deveco_login(
    state: State<'_, Hub>,
    agent: Agent,
    on_progress: Channel<LoginProgress>,
) -> Result<(), String> {
    let mut updates = state.deveco_login_sessions.start(&state, agent).await?;
    loop {
        let status = updates.borrow_and_update().clone();
        match status {
            LoginState::Starting => {}
            #[cfg(unix)]
            LoginState::Browser(url) => {
                #[cfg(target_os = "macos")]
                {
                    let mut command = Command::new("/usr/bin/open");
                    command.arg(url.as_str());
                    if !cli_process::output(&mut command, Duration::from_secs(10))
                        .await
                        .is_ok_and(|output| output.status.success())
                    {
                        return Err("无法打开默认浏览器，请检查系统浏览器设置后重试。".into());
                    }
                }
                #[cfg(not(target_os = "macos"))]
                tauri_plugin_opener::open_url(url.as_str(), None::<&str>)
                    .map_err(|_| "无法打开默认浏览器，请检查系统浏览器设置后重试。")?;
                let _ = on_progress.send(LoginProgress::BrowserOpened);
            }
            #[cfg(not(unix))]
            LoginState::Delegated => {
                let _ = on_progress.send(LoginProgress::BrowserRequested);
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
    async fn deveco_auth_captures_the_browser_request_while_the_cli_waits() {
        let url = "https://cn.devecostudio.huawei.com/console/DevEcoIDE/apply?port=10101&appid=1008&code=test";
        let mut command = Command::new("/bin/sh");
        command.args(["-c", "open \"$1\" && exec /bin/sleep 30", "fixture", url]);
        let request = BrowserRequest::prepare(&std::env::temp_dir(), &mut command).unwrap();
        let (cancel, cancelled) = watch::channel(false);
        let output = cli_process::output_until_cancelled(
            &mut command,
            Duration::from_secs(10),
            cancelled,
            None,
        );
        tokio::pin!(output);
        tokio::select! {
            result = &mut output => panic!("CLI stopped before authorization: {result:?}"),
            captured = tokio::time::timeout(Duration::from_secs(5), request.url()) => {
                assert_eq!(captured.unwrap().unwrap().as_str(), url);
            }
        }
        cancel.send_replace(true);
        assert_eq!(output.await.unwrap_err(), "CLI 操作已取消");
        assert!(!request.0.join("url").exists());
        let path = request.0.clone();
        drop(request);
        assert!(!path.exists());
    }

    #[cfg(unix)]
    #[test]
    fn deveco_auth_accepts_only_the_vendor_authorization_endpoint() {
        for url in [
            "http://cn.devecostudio.huawei.com/console/DevEcoIDE/apply",
            "https://cn.devecostudio.huawei.com:999/console/DevEcoIDE/apply",
            "https://cn.devecostudio.huawei.com@elsewhere.test/console/DevEcoIDE/apply",
            "https://cn.devecostudio.huawei.com/elsewhere",
        ] {
            assert!(official_login_url(url).is_none(), "accepted {url}");
        }
    }
}
