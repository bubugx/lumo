//! Named account operations use the same storage boundary as execution and
//! discovery. Login launches the CLI directly in a PTY, never interpolates shell.
use crate::{agent_storage, terminal, types::Agent};
use std::{collections::HashSet, path::Path, sync::Mutex};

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
            if !self.0.lock().map_err(|_| "额度查询状态不可用")?.insert(id.clone()) {
                return Err("此账号正在查询额度，请稍后重试。".into());
            }
        }
        Ok(QuotaRead { reads: self, instance })
    }
}

impl Drop for QuotaRead<'_> {
    fn drop(&mut self) {
        if let (Some(id), Ok(mut reads)) = (&self.instance, self.reads.0.lock()) {
            reads.remove(id);
        }
    }
}

pub fn login_in_progress(
    terminals: &terminal::Terminals,
    instance_id: Option<&str>,
) -> Result<bool, String> {
    let Some(instance) = instance_id else {
        return Ok(false);
    };
    let session = format!("account:{instance}");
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

pub fn login_plan(
    root: &Path,
    agent: &Agent,
    command: String,
) -> Result<(String, terminal::Launch), String> {
    if agent.instance_id.is_none() {
        return Err("请选择独立账号实例".into());
    }
    let prepared = agent_storage::prepare_agent(root, agent)?.ok_or("该 Agent 不支持独立账号")?;
    let mut env = agent.env.clone();
    for name in agent_storage::AUTH_ENV {
        env.remove(*name);
    }
    env.insert(prepared.0, prepared.1.to_string_lossy().into_owned());
    if agent.protocol == "codex" {
        env.insert(
            "CODEX_SQLITE_HOME".into(),
            prepared.1.to_string_lossy().into_owned(),
        );
    }
    let args = match agent.protocol.as_str() {
        "codex" => vec!["login".into()],
        "claude" => vec!["auth".into(), "login".into()],
        _ => return Err("当前 Agent 暂未适配独立账号登录".into()),
    };
    let mut remove_env = agent_storage::AUTH_ENV
        .iter()
        .map(|s| s.to_string())
        .collect::<Vec<_>>();
    remove_env.extend(
        [
            "CLAUDECODE",
            "CLAUDE_CODE_SESSION_ID",
            "CLAUDE_CODE_HOST_SESSION_ID",
            "CLAUDE_CODE_MESSAGING_SOCKET",
            "CLAUDE_CODE_MESSAGING_TOKEN",
            "ELECTRON_RUN_AS_NODE",
        ]
        .map(String::from),
    );
    for name in &remove_env {
        env.remove(name);
    }
    Ok((
        prepared.1.to_string_lossy().into_owned(),
        terminal::Launch {
            program: command,
            args,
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
        let (cwd, plan) = login_plan(&root, &agent, "/path with spaces/claude".into()).unwrap();
        assert!(cwd.contains(&instance));
        assert_eq!(plan.program, "/path with spaces/claude");
        assert_eq!(plan.args, vec!["auth", "login"]);
        assert_eq!(plan.env["CLAUDE_CONFIG_DIR"], cwd);
        assert!(!plan.env.contains_key("ANTHROPIC_AUTH_TOKEN"));
        assert!(plan.remove_env.contains(&"CLAUDE_CODE_OAUTH_TOKEN".into()));
        std::fs::remove_dir_all(root).unwrap();
    }
}
