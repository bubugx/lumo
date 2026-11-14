//! An inbound grant may use only saved configuration inside a pinned project.
//! A short bearer token authorizes admission; its durable family governs the
//! later dispatch, including refresh scope reduction and client revocation.
use super::{auth, tools};
use crate::{
    host_authority::Policy,
    host_store,
    types::{PermissionMode, RunRequest},
};
use rusqlite::Connection;
use serde_json::{json, Value};
use std::{path::Path, sync::Arc};
pub(super) const KIND: &str = "control.oauth";
pub struct ControlPolicy;
pub fn policy() -> Arc<dyn Policy> {
    Arc::new(ControlPolicy)
}
fn descendant(path: &Value, root: &str) -> bool {
    let Some(path) = path.as_str() else {
        return false;
    };
    !root.is_empty() && Path::new(path) != Path::new(root) && Path::new(path).starts_with(root)
}
pub(super) fn stamp(snapshot: &Value, session: &Value) -> String {
    let array = |field: &str| snapshot[field].as_array().map(Vec::as_slice).unwrap_or(&[]);
    let project = array("workspaces")
        .iter()
        .find(|p| p["id"] == session["workspaceId"]);
    let root = project.and_then(|p| p["path"].as_str()).unwrap_or("");
    let library = snapshot["libraryRoot"].as_str().unwrap_or("");
    let resources: Vec<_> = array("resources")
        .iter()
        .filter(|r| descendant(&r["path"], root) || descendant(&r["path"], library))
        .collect();
    host_store::fingerprint(&json!({
        "agent":array("agents").iter().find(|a|a["id"]==session["agentId"]),
        "profile":array("profiles").iter().find(|p|p["id"]==session["profileId"]),
        "instance":array("providerInstances").iter().find(|p|p["id"]==session["providerInstanceId"]),
        "agentId":session["agentId"],"profileId":session["profileId"],"instanceId":session["providerInstanceId"],
        "project":project,"filePath":session["filePath"],"nativeModel":session["nativeModel"],
        "reasoningEffort":session["reasoningEffort"],"resources":resources,"libraryRoot":library,
        "pluginContexts":session["pluginContexts"],"plugins":snapshot["plugins"]
    }))
}
pub(super) fn ordinary(db: &Connection, session: &Value) -> Result<(), String> {
    if session["mode"] != "single"
        || session.get("execution").is_some_and(|v| !v.is_null())
        || session.get("archivedAt").is_some_and(|v| !v.is_null())
    {
        return Err("此接口只派发普通未归档会话，不能接管团队或目标任务".into());
    }
    for (table,query) in [
        ("host_teams","SELECT EXISTS(SELECT 1 FROM host_teams WHERE session_id=?1 AND COALESCE(json_extract(document,'$.cleared'),0)=0 AND (json_array_length(document,'$.active')>0 OR json_extract(document,'$.spec.team.status')='active'))"),
        ("host_executions","SELECT EXISTS(SELECT 1 FROM host_executions WHERE session_id=?1 AND COALESCE(json_extract(document,'$.cleared'),0)=0 AND json_extract(document,'$.spec.execution.status')!='complete')"),
    ] {
        let exists:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?1)",[table],|r|r.get(0)).map_err(|_|"无法核对任务所有权")?;
        if exists && db.query_row(query,[session["id"].as_str()],|r|r.get::<_,bool>(0)).map_err(|_|"无法核对任务所有权")? {
            return Err("当前会话仍由团队或目标调度器管理，未接管执行".into());
        }
    }
    Ok(())
}
impl Policy for ControlPolicy {
    fn kind(&self) -> &'static str {
        KIND
    }
    fn check(
        &self,
        db: &Connection,
        source: &Value,
        snapshot: &Value,
        request: &RunRequest,
    ) -> Result<(), String> {
        let text = |key: &str| source[key].as_str().ok_or("外部任务授权记录不完整");
        let grant = auth::recheck_family_on(db, text("family")?, text("resource")?, "lumo:execute")
            .map_err(|e| e.error_description)?;
        if text("sessionId")? != request.session_id
            || request.permission_mode != PermissionMode::Ask
            || request.goal.is_some()
        {
            return Err("外部任务会话或审批上限不一致，未派发任务".into());
        }
        let session = tools::session(snapshot, &grant, &request.session_id)?;
        ordinary(db, session)?;
        if stamp(snapshot, session) != text("configuration")? {
            return Err("排队期间项目或执行配置已改变，请检查后重新提交任务".into());
        }
        let project = tools::project(
            snapshot,
            &grant,
            session["workspaceId"].as_str().ok_or("会话项目已移除")?,
        )?;
        if Path::new(&request.cwd) != Path::new(&project.root)
            || request.project_file != project.file_path
        {
            return Err("外部任务的实际项目范围与授权不一致".into());
        }
        let cancelled:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM host_task_authorities a JOIN host_queue_jobs j ON j.message_id=a.message_id JOIN host_queue q ON q.message_id=j.message_id WHERE (j.run_id=?1 OR json_extract(j.document,'$.request.runId')=?1) AND q.status!='running')",[&request.run_id],|r|r.get(0)).map_err(|_|"无法核对任务派发状态")?;
        if cancelled {
            return Err("任务已停止或不再处于派发状态".into());
        }
        Ok(())
    }
}
