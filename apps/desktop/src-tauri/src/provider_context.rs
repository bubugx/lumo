//! Provider-neutral context guards and control-only fork preparation. The
//! execution engine depends on these contracts, not the checkpoint journal or
//! its SQLite implementation. Fork preparation never sends a model turn.
use super::*;
use serde::{Deserialize, Serialize};

/// The host supplies a provider-neutral gate. Adapters call it after their
/// handshake, immediately before sending work; it never contains OAuth logic.
pub(crate) trait DispatchGuard: Send + Sync {
    fn authorize(
        &self,
        request: RunRequest,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<(), String>> + Send>>;
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct WorkspaceStamp {
    pub scope: String,
    pub epoch: i64,
}
pub(crate) trait NativeContext: Send + Sync {
    fn stamp(&self) -> WorkspaceStamp;
    fn bind(&self, thread: &str) -> Result<(), String>;
    fn bind_fresh(&self, thread: &str) -> Result<(), String>;
    fn requires_file_refresh(&self) -> bool;
}

/// Provider adapters normalize only the first persisted user input. The host
/// owns durable decisions about whether historical context may be inserted.
#[derive(Clone, Debug)]
pub(crate) enum FirstInput {
    Empty,
    Turn { id: String, texts: Vec<String> },
}
pub(crate) trait InputGuard: Send + Sync {
    fn prepare(
        &self,
        thread: &str,
        head: FirstInput,
        input: Vec<Value>,
    ) -> Result<Vec<Value>, String>;
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct NativeBoundary {
    pub protocol: String,
    pub thread_id: String,
    pub turn_id: String,
}
impl NativeBoundary {
    pub(crate) fn validate(&self) -> Result<(), String> {
        for id in [&self.thread_id, &self.turn_id] {
            if id.is_empty() || id.len() > 200 || id.chars().any(char::is_control) {
                return Err("任务缺少有效的原生会话/轮次边界，不能猜测恢复位置。".into());
            }
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PreparedFork {
    pub protocol: String,
    pub source_thread_id: String,
    pub before_turn_id: String,
    pub thread_id: String,
    pub retained_turns: usize,
    pub history_digest: String,
    /// Read-back proof that the newly created branch has no inherited native
    /// goal. Legacy records remain readable for compensation, not execution.
    #[serde(default)]
    pub goal_detached: bool,
}
impl PreparedFork {
    pub(crate) fn require_detached_goal(&self) -> Result<(), String> {
        if self.goal_detached {
            Ok(())
        } else {
            Err("恢复分支尚未确认清除继承目标，不能继续恢复或执行。".into())
        }
    }
}

/// Control-only preparation used by the checkpoint lifecycle coordinator.
pub(crate) async fn prepare(
    mut request: RunRequest,
    key: Option<String>,
    path: String,
    boundary: NativeBoundary,
) -> Result<PreparedFork, String> {
    boundary.validate()?;
    let adapter = providers::adapter(&request.agent.protocol)?;
    if request.agent.protocol != boundary.protocol || !adapter.capabilities().context_fork {
        return Err("当前 Agent 尚不支持经过验证的精确会话分支，不能联合恢复文件与会话。".into());
    }
    if request.goal.is_some() || request.action.is_some() {
        return Err("目标、循环和审查任务尚未提供精确联合恢复边界。".into());
    }
    request.prompt.clear();
    request.attachments.clear();
    request.knowledge_paths.clear();
    request.resume_id = None;
    // Control helpers get no transient browser/plugin credentials. The adapter
    // must never start a model turn or request source-conversation tools.
    request.mcp_servers.clear();
    let p = launch_with_sink(request, key, path, Arc::new(|_| {})).await?;
    let result = timeout(
        Duration::from_secs(60),
        adapter.fork_context(p.clone(), boundary),
    )
    .await
    .unwrap_or_else(|_| Err("原生会话分支校验超时；文件尚未改变。".into()));
    // Close directly as well as notifying the supervisor: no idle pool entry,
    // and no pending model/goal work survives the control request.
    p.connection.close();
    let _ = p.cancel.send(true);
    result
}
