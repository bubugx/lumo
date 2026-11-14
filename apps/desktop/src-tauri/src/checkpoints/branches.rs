//! Build the public restored conversation from an immutable task and verified
//! native fork. Never serialize the private launch request into a UI event.
use super::{turns, valid_id};
use crate::{
    engine::context::{NativeBoundary, PreparedFork},
    host_store::fingerprint,
    types::RunRequest,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Draft {
    pub version: u64,
    pub restore_id: String,
    pub source_session_id: String,
    pub source_run_id: String,
    pub turn_fingerprint: String,
    pub digest: String,
    /// Only this whitelisted view can eventually be published to clients.
    pub session: Value,
}
impl Draft {
    fn fingerprint(&self) -> String {
        fingerprint(&json!({"version":self.version,"restore":self.restore_id,
            "sourceSession":self.source_session_id,"sourceRun":self.source_run_id,
            "turn":self.turn_fingerprint,"session":self.session}))
    }
    pub(super) fn validate(&self) -> Result<(), String> {
        for value in [
            &self.restore_id,
            &self.source_session_id,
            &self.source_run_id,
        ] {
            valid_id(value)?;
        }
        valid_id(self.session["id"].as_str().ok_or("恢复会话标识缺失")?)?;
        if self.version != 1
            || self.digest != self.fingerprint()
            || self.session["id"] == self.source_session_id
            || self.session["forkedFrom"] != self.source_session_id
            || self.session["checkpointRestore"]["restoreId"] != self.restore_id
            || self.session["checkpointRestore"]["sessionId"] != self.source_session_id
            || self.session["checkpointRestore"]["runId"] != self.source_run_id
            || !self.session["checkpointRestore"]["bootstrapTranscript"].is_boolean()
            || self.session["messages"].as_array().is_none_or(|messages| {
                self.session["checkpointRestore"]["prefixMessages"].as_u64()
                    != Some(messages.len() as u64)
            })
            || self.turn_fingerprint.len() != 64
            || !self.turn_fingerprint.bytes().all(|b| b.is_ascii_hexdigit())
        {
            return Err("保留的恢复会话完整性或来源校验失败。".into());
        }
        Ok(())
    }
}

/// Deterministic IDs let a recovered coordinator publish the same messages,
/// rather than making another branch when a response was lost.
fn message_id(restore: &str, original: &str) -> String {
    format!(
        "restored-{}",
        &fingerprint(&json!([restore, original]))[..32]
    )
}

#[allow(dead_code)]
pub(crate) fn build(
    request: &RunRequest,
    source: &Value,
    workspace: Option<&Value>,
    boundary: &NativeBoundary,
    fork: &PreparedFork,
    restore_id: &str,
    session_id: &str,
    created_at: u64,
) -> Result<Draft, String> {
    valid_id(restore_id)?;
    valid_id(session_id)?;
    boundary.validate()?;
    fork.require_detached_goal()?;
    if session_id == request.session_id
        || created_at > 9_007_199_254_740_991
        || !crate::engine::provider_capabilities(&request.agent.protocol)?.context_fork
        || fork.protocol != request.agent.protocol
        || boundary.protocol != request.agent.protocol
        || fork.source_thread_id != boundary.thread_id
        || fork.before_turn_id != boundary.turn_id
        || fork.thread_id == fork.source_thread_id
        || fork.history_digest.len() != 64
        || !fork.history_digest.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return Err("恢复会话未绑定到已验证的原生分支。".into());
    }
    valid_id(&fork.thread_id)?;
    let plan = turns::prepare(request, source)?;
    let messages = plan
        .prefix
        .iter()
        .map(|message| {
            let mut value = message.clone();
            value["id"] = json!(message_id(restore_id, message["id"].as_str().unwrap()));
            let fields = value.as_object_mut().ok_or("历史消息格式无效")?;
            for field in [
                "approval",
                "runId",
                "retryOf",
                "nativeKey",
                "hostQueued",
                "queueRevision",
                "queueOrdinal",
                "executionId",
                "teamRunId",
                "teamTaskId",
                "teamTaskTitle",
                "segmentClosed",
            ] {
                fields.remove(field);
            }
            if ["thinking", "approval"].contains(&message["status"].as_str().unwrap_or("")) {
                fields.insert("status".into(), json!("cancelled"));
            }
            Ok(value)
        })
        .collect::<Result<Vec<_>, String>>()?;
    // A renamed/moved project must not redirect the restored task to its new
    // location. Unavailable project associations become a directory session.
    let workspace_id = workspace
        .filter(|w| {
            w["id"] == source["workspaceId"]
                && w["filePath"].as_str() == request.project_file.as_deref()
        })
        .and_then(|w| {
            let cwd = std::fs::canonicalize(&request.cwd).ok()?;
            let project = std::fs::canonicalize(w["path"].as_str()?).ok()?;
            (cwd == project).then(|| w["id"].as_str()).flatten()
        })
        .unwrap_or("");
    let mut name = source["name"]
        .as_str()
        .unwrap_or("会话")
        .chars()
        .take(110)
        .collect::<String>();
    name.push_str(" · 恢复");
    let mut session = json!({"id":session_id,"name":name,"renamed":true,
        "forkedFrom":request.session_id,"workspaceId":workspace_id,"directory":request.cwd,
        "agentId":request.agent.id,"profileId":request.profile.as_ref().map(|p|p.id.as_str()).unwrap_or(""),
        "mode":"single","roleIds":[],"status":"idle","messages":messages,
        "nativeIds":{plan.native_key:fork.thread_id},"created":created_at,
        "permissionMode":request.permission_mode,
        "checkpointRestore":{"restoreId":restore_id,"sessionId":request.session_id,"runId":request.run_id,
            "bootstrapTranscript":fork.retained_turns==0 && !messages.is_empty(),"prefixMessages":messages.len()}});
    let fields = session.as_object_mut().unwrap();
    if let Some(instance) = &request.agent.instance_id {
        fields.insert("providerInstanceId".into(), json!(instance));
    }
    if request.profile.is_none() {
        if let Some(model) = &request.native_model {
            fields.insert("nativeModel".into(), json!(model));
        }
    }
    if let Some(effort) = &request.reasoning_effort {
        fields.insert("reasoningEffort".into(), json!(effort));
    }
    if let Some(file) = &request.project_file {
        fields.insert("filePath".into(), json!(file));
    }
    let mut draft = Draft {
        version: 1,
        restore_id: restore_id.into(),
        source_session_id: request.session_id.clone(),
        source_run_id: request.run_id.clone(),
        turn_fingerprint: plan.fingerprint,
        digest: String::new(),
        session,
    };
    draft.digest = draft.fingerprint();
    draft.validate()?;
    Ok(draft)
}

#[cfg(test)]
mod tests;
