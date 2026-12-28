//! Durable task ownership is independent of the renderer and executor. Policies
//! validate a trusted saved configuration; no remote caller supplies a policy.
use crate::{host_store::HostStore, types::RunRequest};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::Value;
use std::{collections::HashMap, sync::Arc};
#[cfg(feature = "desktop")]
use tauri::{AppHandle, Manager};

#[cfg(feature = "desktop")]
pub(crate) struct Gate(pub AppHandle);
#[cfg(feature = "desktop")]
impl crate::engine::context::DispatchGuard for Gate {
    fn authorize(
        &self,
        request: RunRequest,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<(), String>> + Send>> {
        Box::pin(check_app(self.0.clone(), request, true))
    }
}

pub trait Policy: Send + Sync {
    fn kind(&self) -> &'static str;
    fn check(
        &self,
        db: &Connection,
        source: &Value,
        snapshot: &Value,
        request: &RunRequest,
    ) -> Result<(), String>;
}
pub struct Policies(HashMap<&'static str, Arc<dyn Policy>>);
impl Policies {
    pub fn new(policies: Vec<Arc<dyn Policy>>) -> Result<Self, String> {
        let mut result = HashMap::new();
        for policy in policies {
            if result.insert(policy.kind(), policy).is_some() {
                return Err("任务授权策略重复".into());
            }
        }
        Ok(Self(result))
    }
    pub(crate) fn check(
        &self,
        db: &Connection,
        snapshot: &Value,
        request: &RunRequest,
    ) -> Result<(), String> {
        let Some((kind, document, cancelled)) = owner(db, &request.run_id)? else {
            return Ok(());
        };
        if cancelled {
            return Err("任务已取消，未继续派发".into());
        }
        let policy = self
            .0
            .get(kind.as_str())
            .ok_or("任务授权策略不可用，未派发任务")?;
        policy.check(db, &document, snapshot, request)
    }
    /// A durable one-shot permit orders revocation versus task delivery.
    /// A crash after this insert is recovered as interrupted, never resent.
    pub(crate) fn authorize(
        &self,
        db: &Connection,
        snapshot: &Value,
        request: &RunRequest,
    ) -> Result<(), String> {
        if owner(db, &request.run_id)?.is_none() {
            return Ok(());
        }
        self.check(db, snapshot, request)?;
        db.execute(
            "INSERT INTO host_task_dispatches(run_id,authorized_at) VALUES(?1,?2)",
            params![request.run_id, crate::host_store::now() as i64],
        )
        .map_err(|_| "任务派发许可已经登记或无法持久保存，未重复派发".to_string())?;
        Ok(())
    }
}
pub(crate) fn schema(store: &HostStore) -> Result<(), String> {
    store.connection()?.execute_batch("CREATE TABLE IF NOT EXISTS host_task_authorities(
        message_id TEXT PRIMARY KEY REFERENCES host_queue(message_id),kind TEXT NOT NULL,document TEXT NOT NULL,cancelled_at INTEGER);
        CREATE TABLE IF NOT EXISTS host_task_dispatches(run_id TEXT PRIMARY KEY REFERENCES host_commands(command_id),authorized_at INTEGER NOT NULL);").map_err(|_|"无法初始化任务授权记录".to_string())
}
pub(crate) fn bind(
    db: &Connection,
    message: &str,
    kind: &str,
    document: &Value,
) -> Result<(), String> {
    db.execute(
        "INSERT INTO host_task_authorities(message_id,kind,document) VALUES(?1,?2,?3)",
        params![message, kind, document.to_string()],
    )
    .map_err(|_| "无法保存任务授权记录".to_string())?;
    Ok(())
}
pub(crate) fn owner(db: &Connection, run: &str) -> Result<Option<(String, Value, bool)>, String> {
    let exists:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='host_task_authorities')",[],|r|r.get(0)).map_err(|_|"无法读取任务授权记录")?;
    if !exists {
        return Ok(None);
    }
    let row:Option<(String,String,bool)>=db.query_row("SELECT a.kind,a.document,a.cancelled_at IS NOT NULL FROM host_task_authorities a JOIN host_queue_jobs j ON j.message_id=a.message_id WHERE j.run_id=?1 OR json_extract(j.document,'$.request.runId')=?1",[run],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional().map_err(|_|"无法读取任务授权记录")?;
    row.map(|(kind, raw, cancelled)| {
        Ok((
            kind,
            serde_json::from_str(&raw).map_err(|_| "任务授权记录格式无效")?,
            cancelled,
        ))
    })
    .transpose()
}
pub(crate) fn cancelled_runs(db: &Connection, session: &str) -> Result<Vec<String>, String> {
    let mut q=db.prepare("SELECT j.run_id FROM host_task_authorities a JOIN host_queue_jobs j ON j.message_id=a.message_id JOIN host_queue q ON q.message_id=j.message_id WHERE q.session_id=?1 AND q.status='running' AND a.cancelled_at IS NOT NULL AND j.run_id IS NOT NULL").map_err(|_|"无法检查任务停止状态")?;
    let values = q
        .query_map([session], |r| r.get(0))
        .map_err(|_| "无法检查任务停止状态")?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| "无法检查任务停止状态".to_string());
    values
}
/// Dispatch linearizes at the final committed permit, after expensive launch
/// preparation. Earlier revocation denies it; once permitted, stop is explicit.
#[cfg(feature = "desktop")]
pub(crate) async fn check_app(
    app: AppHandle,
    request: RunRequest,
    dispatch: bool,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let hub = app.state::<crate::Hub>();
        let managed = owner(&hub.host.connection()?, &request.run_id)?.is_some();
        let remote = request.agent.protocol == "a2a";
        if !managed && !remote {
            return Ok(());
        }
        let _lock = hub.save_lock.blocking_lock();
        let snapshot = crate::host_snapshot::load(&hub.file, &hub.host)?;
        if remote {
            let current = snapshot["agents"].as_array().into_iter().flatten().find(|agent| {
                agent["id"] == request.agent.id && agent["protocol"] == "a2a"
            });
            if !current.is_some_and(|agent| agent["a2a"] == serde_json::json!(request.agent.a2a)) {
                return Err("A2A 连接已移除或修改，请重新发送任务".into());
            }
        }
        if !managed {
            return Ok(());
        }
        let mut db = hub.host.connection()?;
        let tx = db
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|_| "无法检查任务授权")?;
        let policies = app.state::<Policies>();
        if dispatch {
            policies.authorize(&tx, &snapshot, &request)?;
        } else {
            policies.check(&tx, &snapshot, &request)?;
        }
        tx.commit().map_err(|_| "无法提交任务授权检查".to_string())
    })
    .await
    .map_err(|_| "任务授权检查未完成")?
}
