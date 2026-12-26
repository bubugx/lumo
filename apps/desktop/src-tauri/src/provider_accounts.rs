//! Local account operations use the same storage boundary as execution and
//! discovery. Login launches the CLI directly in a PTY, never interpolates shell.
use crate::{agent_storage, terminal, types::Agent};
use std::{collections::HashSet, path::Path, sync::Mutex};
use tauri::{AppHandle, Emitter};

#[derive(Default)]
pub struct QuotaReads(Mutex<HashSet<String>>);

pub struct QuotaRead<'a> {
    reads: &'a QuotaReads,
    instance: Option<String>,
}

impl QuotaReads {
    pub fn begin(&self, instance: Option<&str>) -> Result<QuotaRead<'_>, String> {
        let instance = instance.map(str::to_owned);
        if let Some(id) = &instance {
            if !self
                .0
                .lock()
                .map_err(|_| "额度查询状态不可用")?
                .insert(id.clone())
            {
                return Err("此账号正在查询额度，请稍后重试。".into());
            }
        }
        Ok(QuotaRead {
            reads: self,
            instance,
        })
    }
}

impl Drop for QuotaRead<'_> {
    fn drop(&mut self) {
        if let (Some(id), Ok(mut reads)) = (&self.instance, self.reads.0.lock()) {
            reads.remove(id);
        }
    }
}

#[derive(Clone, Copy)]
pub struct Auth {
    args: &'static [&'static str],
    pub status: Option<&'static [&'static str]>,
    logout: Option<&'static [&'static str]>,
    hint: &'static str,
    interactive: bool,
    menu: Option<&'static str>,
}

impl Auth {
    fn login(
        args: &'static [&'static str],
        status: &'static [&'static str],
        logout: Option<&'static [&'static str]>,
    ) -> Self {
        Self {
            args,
            status: Some(status),
            logout,
            hint: "登录由 Lumo 调用本机 CLI 发起。",
            interactive: false,
            menu: None,
        }
    }

    fn setup(args: &'static [&'static str], hint: &'static str) -> Self {
        Self {
            args,
            status: None,
            logout: None,
            hint,
            interactive: true,
            menu: None,
        }
    }

    fn with_menu(mut self, menu: &'static str) -> Self {
        self.menu = Some(menu);
        self
    }

    pub fn for_agent(agent: &Agent) -> Option<Self> {
        let named = agent.instance_id.is_some();
        let kind = if named {
            agent.protocol.as_str()
        } else {
            agent.id.as_str()
        };
        Some(match (kind, agent.protocol.as_str()) {
            ("codex", "codex") => Self::login(
                &["login"],
                &["login", "status"],
                named.then_some(&["logout"][..]),
            ),
            ("claude", "claude") => Self::login(
                &["auth", "login"],
                &["auth", "status", "--json"],
                named.then_some(&["auth", "logout"][..]),
            ),
            ("cursor", "acp") => Self::login(&["login"], &["status"], Some(&["logout"])),
            ("kiro", "acp") => Self::login(&["login"], &["whoami"], Some(&["logout"])),
            ("antigravity", "acp") => Self::login(&["login"], &["login", "--status"], None),
            ("opencode", "acp") => Self::setup(
                &["auth", "login"],
                "支持登录模型服务或配置 API Key。",
            ),
            ("cline", "acp") => Self::setup(&["auth"], "支持选择登录方式或配置模型服务凭据。"),
            ("hermes", "acp") => Self::setup(&["model"], "支持选择模型服务并完成认证。"),
            ("codebuddy", "acp") => Self::setup(
                &[],
                "可在认证详情中查看 CodeBuddy 的登录选项。",
            ),
            ("gemini" | "qwen", "acp") => Self::setup(
                &[],
                "首次使用可选择认证方式，也可通过「打开登录菜单」重新配置。",
            )
            .with_menu("/auth"),
            ("kimi" | "pi" | "omp", "acp") => Self::setup(
                &[],
                "可通过「打开登录菜单」选择认证方式。",
            )
            .with_menu("/login"),
            ("openclaude", "claude") => Self::setup(
                &[],
                "可通过「打开登录菜单」选择模型服务。",
            )
            .with_menu("/provider"),
            ("dsh", "acp") => Self::setup(
                &["--profile", "tui"],
                "可在认证详情中选择模型或配置凭据。",
            ),
            ("zcode", "zcode") => {
                Self::setup(&[], "可在认证详情中选择模型或配置凭据。")
            }
            _ => return None,
        })
    }

    pub fn options(self) -> serde_json::Value {
        serde_json::json!({"hint":self.hint,"interactive":self.interactive,"canLogout":self.logout.is_some(),"menu":self.menu})
    }
}

pub fn login_session(agent: &Agent) -> String {
    match &agent.instance_id {
        Some(instance) => format!("account:{instance}"),
        None => format!("account:default:{}", agent.id),
    }
}

pub fn login_in_progress(terminals: &terminal::Terminals, agent: &Agent) -> Result<bool, String> {
    let session = login_session(agent);
    let registry = terminals.lock().map_err(|_| "终端注册表不可用")?;
    Ok(registry.values().any(|terminal| {
        terminal.session_id == session
            && terminal
                .output
                .lock()
                .map(|output| output.running())
                .unwrap_or(true)
    }))
}

pub fn close_previous_login(
    app: &AppHandle,
    terminals: &terminal::Terminals,
    session: &str,
) -> Result<(), String> {
    let previous = terminals
        .lock()
        .map_err(|_| "终端注册表不可用")?
        .iter()
        .filter(|(_, terminal)| terminal.session_id == session)
        .map(|(id, _)| id.clone())
        .collect::<Vec<_>>();
    for id in previous {
        terminal::close(terminals, &id)?;
        let _ = app.emit("terminal-state", serde_json::json!({"id": id}));
    }
    Ok(())
}

pub fn login_plan(
    root: &Path,
    agent: &Agent,
    command: String,
    sign_out: bool,
) -> Result<(String, terminal::Launch), String> {
    let auth = Auth::for_agent(agent).ok_or("此 Agent 未提供已适配的本机登录入口。")?;
    let args = if sign_out {
        auth.logout.ok_or("此 Agent 未提供独立的退出登录命令。")?
    } else {
        auth.args
    };
    let prepared = agent_storage::prepare_agent(root, agent)?;
    let mut env = agent.env.clone();
    let mut remove_env = [
        "CLAUDECODE",
        "CLAUDE_CODE_SESSION_ID",
        "CLAUDE_CODE_HOST_SESSION_ID",
        "CLAUDE_CODE_MESSAGING_SOCKET",
        "CLAUDE_CODE_MESSAGING_TOKEN",
        "ELECTRON_RUN_AS_NODE",
    ]
    .map(String::from)
    .to_vec();
    if agent.instance_id.is_some() {
        remove_env.extend(agent_storage::AUTH_ENV.iter().copied().map(String::from));
    }
    if agent.id == "cursor" {
        remove_env.push("NO_OPEN_BROWSER".into());
    }
    for name in &remove_env {
        env.remove(name);
    }
    let cwd = if agent.instance_id.is_some() {
        prepared
            .as_ref()
            .ok_or("该 Agent 不支持独立账号")?
            .1
            .clone()
    } else {
        root.join("account-setup").join(&agent.id)
    };
    if let Some((variable, directory)) = prepared {
        if agent.instance_id.is_some() && agent.protocol == "codex" {
            env.insert(
                "CODEX_SQLITE_HOME".into(),
                directory.to_string_lossy().into_owned(),
            );
        }
        env.insert(variable, directory.to_string_lossy().into_owned());
    }
    std::fs::create_dir_all(&cwd).map_err(|error| error.to_string())?;
    Ok((
        cwd.to_string_lossy().into_owned(),
        terminal::Launch {
            program: command,
            args: args.iter().copied().map(String::from).collect(),
            env,
            remove_env,
        },
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn account_quota_reads_exclude_login_only_for_the_same_instance() {
        let reads = QuotaReads::default();
        let first = reads.begin(Some("first")).unwrap();
        assert!(reads.begin(Some("first")).is_err());
        assert!(reads.begin(Some("second")).is_ok());
        drop(first);
        assert!(reads.begin(Some("first")).is_ok());
    }
    #[test]
    fn account_login_is_direct_and_cannot_reuse_inherited_or_explicit_credentials() {
        let root = std::env::temp_dir().join(format!("lumo-accounts-{}", uuid::Uuid::new_v4()));
        let instance = uuid::Uuid::new_v4().to_string();
        let agent: Agent = serde_json::from_value(json!({"id":"claude","name":"Claude","command":"claude","args":[],"protocol":"claude","instanceId":instance,"env":{"ANTHROPIC_AUTH_TOKEN":"test-value","CLAUDE_CONFIG_DIR":"/external/account"}})).unwrap();
        let (cwd, plan) =
            login_plan(&root, &agent, "/path with spaces/claude".into(), false).unwrap();
        assert!(cwd.contains(&instance));
        assert_eq!(plan.program, "/path with spaces/claude");
        assert_eq!(plan.args, vec!["auth", "login"]);
        assert_eq!(plan.env["CLAUDE_CONFIG_DIR"], cwd);
        assert!(!plan.env.contains_key("ANTHROPIC_AUTH_TOKEN"));
        assert!(plan.remove_env.contains(&"CLAUDE_CODE_OAUTH_TOKEN".into()));
        std::fs::remove_dir_all(root).unwrap();
    }
}
