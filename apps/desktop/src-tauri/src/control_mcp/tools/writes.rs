//! Native-only adaptation. The caller holds Hub.save_lock. External arguments
//! cannot contain a launch request, filesystem root, credentials or permission.
use super::*;
use crate::{host_sessions, host_snapshot, host_store};
use rusqlite::TransactionBehavior;
use serde::{Deserialize, Serialize};
mod execution;
mod proposals;
pub use proposals::propose;
#[cfg(test)]
pub use execution::Scheduled;
pub use execution::{stop, submit};

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Create {
    request_id: String,
    project_id: String,
    agent_id: String,
    #[serde(default)]
    profile_id: String,
    #[serde(default = "default_name")]
    name: String,
}
fn default_name() -> String {
    "新的任务".into()
}

pub(crate) fn initialize(store: &HostStore) -> Result<(), String> {
    store
        .connection()?
        .execute_batch(
            "CREATE TABLE IF NOT EXISTS control_requests(
        command_id TEXT PRIMARY KEY REFERENCES host_commands(command_id),
        family TEXT NOT NULL REFERENCES control_oauth_grants(id),
        request_id TEXT NOT NULL,kind TEXT NOT NULL,fingerprint TEXT NOT NULL,
        session_id TEXT NOT NULL,UNIQUE(family,request_id));",
        )
        .map_err(|_| "无法初始化本机任务接口".to_string())
}
#[derive(Debug)]
pub struct Created {
    pub value: Value,
    pub event: Option<host_store::StoredEvent>,
}

pub fn create(
    store: &HostStore,
    file: &Path,
    context: &auth::Context,
    args: Value,
) -> Result<Created, String> {
    let mut request: Create =
        serde_json::from_value(args).map_err(|_| "创建参数无效，不能指定目录、权限或执行配置")?;
    for value in [&request.request_id, &request.project_id, &request.agent_id] {
        host_store::valid_id(value)?;
    }
    if !request.profile_id.is_empty() {
        host_store::valid_id(&request.profile_id)?;
    }
    request.name = request.name.trim().to_string();
    if request.name.is_empty()
        || request.name.chars().count() > 120
        || request.name.chars().any(char::is_control)
    {
        return Err("会话名称需为 1–120 个字符且不能包含控制字符".into());
    }
    let snapshot = host_snapshot::load(file, store)?;
    host_snapshot::valid_workspace(&snapshot)?;
    let mut db = store.connection()?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|_| "无法接纳创建请求")?;
    // The IMMEDIATE lock orders revocation and creation: no write admitted
    // after a committed revocation can use an earlier authenticated context.
    let grant = auth::recheck_on(&tx, context, "lumo:create").map_err(|e| e.error_description)?;
    let p = project(&snapshot, &grant, &request.project_id)?;
    let key = host_store::fingerprint(&json!({"family":grant.id,"requestId":request.request_id}));
    let command = format!("control.create.{key}");
    let hash =
        host_store::fingerprint(&serde_json::to_value(&request).map_err(|_| "创建参数无效")?);
    let previous: Option<(String,String,String,String,String)> = tx.query_row(
        "SELECT r.kind,r.fingerprint,r.session_id,c.status,c.result FROM control_requests r JOIN host_commands c ON c.command_id=r.command_id WHERE r.family=?1 AND r.request_id=?2",
        params![grant.id,request.request_id], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?)),
    ).optional().map_err(|_| "无法读取创建回执")?;
    let (session_id, publication, event) = if let Some((kind, old_hash, session_id, status, raw)) =
        previous
    {
        if kind != "thread.create" || hash != old_hash || status != "succeeded" {
            return Err("该请求标识已用于不同内容，未重复创建会话".into());
        }
        let publication: host_sessions::Publication =
            serde_json::from_str(&raw).map_err(|_| "创建回执无效")?;
        (session_id, publication, None)
    } else {
        if !array(&snapshot, "agents")
            .iter()
            .any(|a| a["id"] == request.agent_id)
        {
            return Err("Agent 配置已移除，请查询客户端现有配置".into());
        }
        if !request.profile_id.is_empty()
            && !array(&snapshot, "profiles")
                .iter()
                .any(|p| p["id"] == request.profile_id)
        {
            return Err("模型配置已移除，请查询客户端现有配置".into());
        }
        let session_id = format!("control.thread.{key}");
        let mut session = json!({"id":session_id,"workspaceId":p.id,"name":request.name,"renamed":true,"agentId":request.agent_id,"profileId":request.profile_id,"mode":"single","roleIds":[],"permissionMode":"ask","contextIds":[],"status":"idle","messages":[],"nativeIds":{},"created":host_store::now()});
        if let Some(file_path) = &p.file_path {
            session["filePath"] = json!(file_path);
        }
        let committed = host_sessions::commit_creation(
            &tx,
            &command,
            &session_id,
            "control.thread.create",
            &snapshot,
            &host_sessions::Mutation {
                changes: vec![],
                create: vec![session],
                invalidate_native: vec![],
            archive: Default::default(),
                relocate: Default::default(),
            },
        )?;
        tx.execute("INSERT INTO control_requests(command_id,family,request_id,kind,fingerprint,session_id) VALUES(?1,?2,?3,'thread.create',?4,?5)",params![command,grant.id,request.request_id,hash,session_id]).map_err(|_| "无法保存创建回执")?;
        auth::audit_on(&tx, Some(&grant.id), &grant.client_id, "thread.created")
            .map_err(|e| e.error_description)?;
        (session_id, committed.publication, committed.event)
    };
    tx.commit().map_err(|_| "无法提交创建请求")?;
    // Rebase also repairs a crash after the SQL commit and before file save.
    // Its transcript cursor stays unchanged; the outbox still holds all output.
    let projected = host_snapshot::load(file, store)?;
    let exists = array(&projected, "sessions")
        .iter()
        .any(|s| s["id"] == session_id);
    Ok(Created {
        value: json!({"commandId":command,"threadId":session_id,"status":"succeeded","threadExists":exists,"publication":publication}),
        event,
    })
}
