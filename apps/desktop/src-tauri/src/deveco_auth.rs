use crate::{agent_launch_path, cli_install, cli_process, provider_connections, types::Agent, Hub};
use serde::{Deserialize, Serialize};
use std::{path::PathBuf, process::Output, time::Duration};
use tauri::State;
use tokio::process::Command;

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
        if agent.id != "deveco" || agent.protocol != "acp" || agent.instance_id.is_some() {
            return Err("请选择 DevEco Code 的默认账号。".into());
        }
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

    async fn auth(&self, args: &[&str], deadline: Duration) -> Result<Output, String> {
        let mut command = Command::new(&self.program);
        command
            .arg("auth")
            .args(args)
            .current_dir(&self.cwd)
            .env("PATH", &self.path)
            .envs(&self.agent.env)
            .env("NO_COLOR", "1");
        cli_process::output(&mut command, deadline).await
    }

    async fn agreement(&self) -> Result<Agreement, String> {
        let output = self.auth(&["consent"], Duration::from_secs(15)).await?;
        Agreement::from_cli(&String::from_utf8_lossy(&output.stdout))
            .ok_or_else(|| "无法从已安装的 DevEco Code 读取产品协议。请更新 CLI 后重试。".into())
    }
}

#[tauri::command]
pub(crate) async fn deveco_agreement(
    state: State<'_, Hub>,
    agent: Agent,
    reviewed: Option<Agreement>,
) -> Result<Agreement, String> {
    let (cli, usage) = Cli::resolve(&state, agent).await?;
    let lock = reviewed.as_ref().map(|_| state.deveco_auth.clone());
    usage
        .run(async move {
            let _active = lock
                .map(|lock| lock.try_lock_owned())
                .transpose()
                .map_err(|_| "DevEco Code 正在处理账号认证，请稍后重试。")?;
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

#[tauri::command]
pub(crate) async fn deveco_login(state: State<'_, Hub>, agent: Agent) -> Result<(), String> {
    let (cli, usage) = Cli::resolve(&state, agent).await?;
    let lock = state.deveco_auth.clone();
    usage
        .run(async move {
            let _active = lock
                .try_lock_owned()
                .map_err(|_| "DevEco Code 正在处理账号认证，请稍后重试。")?;
            let output = cli
                .auth(
                    &[
                        "login",
                        "--provider",
                        "deveco",
                        "--method",
                        "Sign in with HUAWEI ID",
                    ],
                    Duration::from_secs(300),
                )
                .await
                .map_err(|error| format!("华为账号登录未完成。{error}，请重试。"))?;
            login_result(&output)?;
            provider_connections::invalidate_account(&cli.agent);
            Ok(())
        })
        .await
}

fn login_result(output: &Output) -> Result<(), String> {
    let stdout = String::from_utf8_lossy(&output.stdout);
    if output.status.success() && stdout.contains("Login successful") {
        return Ok(());
    }
    if stdout.contains("only supports China-region accounts")
        || String::from_utf8_lossy(&output.stderr).contains("only supports China-region accounts")
    {
        return Err("DevEco Code 当前仅支持中国区华为账号。".into());
    }
    Err("DevEco Code 未确认登录成功。请确认已在浏览器完成授权，再试一次。".into())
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
}
