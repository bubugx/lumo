//! Immutable Lumo message boundary for a native task. A steer can create many
//! assistant segments for one native run; none is a new restore boundary.
//! This module only plans a branch. It never edits the source conversation.
use crate::{
    host_store::fingerprint,
    types::{LogicalTurn, RunRequest},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;

const MAX_MESSAGES: usize = 20_000;
const MAX_KEY: usize = 128 * 1024;

fn id(value: &str) -> Result<(), String> {
    if value.is_empty() || value.len() > 200 || value.chars().any(char::is_control) {
        Err("会话轮次消息标识无效".into())
    } else {
        Ok(())
    }
}
pub(crate) fn validate(reference: &LogicalTurn) -> Result<(), String> {
    if reference.version != 1
        || !["single", "queue", "team", "goal", "loop", "workflow"].contains(&reference.kind.as_str())
        || reference.native_key.is_empty()
        || reference.native_key.len() > MAX_KEY
        || reference.native_key.chars().any(char::is_control)
        || reference.before_ids.len() > MAX_MESSAGES
        || [&reference.history_digest, &reference.user_digest]
            .iter()
            .any(|v| {
                v.len() != 64
                    || !v
                        .bytes()
                        .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            })
    {
        return Err("会话轮次版本、类型或摘要无效".into());
    }
    id(&reference.user_message_id)?;
    id(&reference.assistant_message_id)?;
    let mut ids = HashSet::new();
    ids.insert(reference.user_message_id.as_str());
    if !ids.insert(reference.assistant_message_id.as_str()) {
        return Err("会话轮次中的消息标识重复".into());
    }
    for before in &reference.before_ids {
        id(before)?;
        if !ids.insert(before) {
            return Err("会话轮次中的消息标识重复".into());
        }
    }
    Ok(())
}

fn text(value: &Value, field: &str) -> Result<Value, String> {
    value
        .get(field)
        .filter(|v| v.is_string())
        .cloned()
        .ok_or_else(|| format!("会话消息的 {field} 字段无效"))
}
fn array<'a>(value: &'a Value, field: &str) -> Result<&'a [Value], String> {
    match value.get(field) {
        None | Some(Value::Null) => Ok(&[]),
        Some(Value::Array(items)) if items.len() <= MAX_MESSAGES => Ok(items),
        _ => Err(format!("会话消息的 {field} 列表无效")),
    }
}
fn strings(value: &Value, field: &str) -> Result<Value, String> {
    let items = array(value, field)?;
    if items.iter().any(|v| !v.is_string()) {
        return Err(format!("会话消息的 {field} 列表无效"));
    }
    Ok(json!(items))
}
fn optional(value: &Value, field: &str, boolean: bool) -> Result<Value, String> {
    let v = value.get(field).unwrap_or(&Value::Null);
    if v.is_null()
        || if boolean {
            v.is_boolean()
        } else {
            v.is_string()
        }
    {
        Ok(v.clone())
    } else {
        Err(format!("会话消息的 {field} 字段无效"))
    }
}

/// Versioned array record shared with turn-reference.ts. All numeric fields
/// are safe integers, so Rust and JS hash exactly the same UTF-8 JSON bytes.
pub(crate) fn semantic(message: &Value) -> Result<Value, String> {
    let message_id = text(message, "id")?;
    id(message_id.as_str().unwrap())?;
    let role = text(message, "role")?;
    if !["user", "assistant", "system"].contains(&role.as_str().unwrap()) {
        return Err("会话消息角色无效".into());
    }
    if !message["blocks"].is_array() {
        return Err("会话消息缺少内容列表".into());
    }
    let blocks = array(message, "blocks")?
        .iter()
        .map(|b| Ok(json!([text(b, "id")?, text(b, "type")?, text(b, "text")?])))
        .collect::<Result<Vec<_>, String>>()?;
    let attachments = array(message, "attachments")?
        .iter()
        .map(|a| {
            let size = a["size"]
                .as_u64()
                .filter(|v| *v <= 9_007_199_254_740_991)
                .ok_or("会话附件大小无效")?;
            Ok(json!([
                text(a, "id")?,
                text(a, "name")?,
                text(a, "path")?,
                text(a, "mime")?,
                size
            ]))
        })
        .collect::<Result<Vec<_>, String>>()?;
    let commands = array(message, "commands")?
        .iter()
        .map(|c| {
            Ok(json!([
                text(c, "id")?,
                text(c, "name")?,
                text(c, "description")?,
                optional(c, "prompt", false)?,
                optional(c, "native", true)?
            ]))
        })
        .collect::<Result<Vec<_>, String>>()?;
    Ok(json!([
        message_id,
        role,
        optional(message, "runId", false)?,
        optional(message, "name", false)?,
        blocks,
        attachments,
        strings(message, "mentionIds")?,
        strings(message, "contextIds")?,
        commands
    ]))
}

// Semantic records contain only arrays and scalar values. Hash the same
// canonical JSON as v1, one message at a time, to bound peak memory.
pub(crate) fn history_digest(
    messages: &[Value],
    mut record: impl FnMut(&Value) -> Result<Value, String>,
) -> Result<String, String> {
    use sha2::{Digest, Sha256};
    let mut digest = Sha256::new();
    digest.update(b"[");
    for (index, message) in messages.iter().enumerate() {
        if index != 0 {
            digest.update(b",");
        }
        serde_json::to_writer(&mut digest, &record(message)?).map_err(|e| e.to_string())?;
    }
    digest.update(b"]");
    Ok(format!("{:x}", digest.finalize()))
}

/// Match host-generated IDs and the actual queued user message after edit CAS.
/// The prior history digest stays immutable. A still-streaming predecessor
/// cannot be silently relabelled as the previously prepared history.
pub(crate) fn rebind(
    request: &mut RunRequest,
    assistant: &Value,
    user: Option<&Value>,
) -> Result<(), String> {
    let Some(reference) = request.logical_turn.as_mut() else {
        return Ok(());
    };
    if assistant["runId"] != request.run_id
        || assistant["role"] != "assistant"
        || assistant["nativeKey"] != reference.native_key
    {
        return Err("宿主生成的回复与原生会话轮次不一致".into());
    }
    reference.assistant_message_id = text(assistant, "id")?.as_str().unwrap().into();
    if let Some(user) = user {
        if user["id"] != reference.user_message_id || user["role"] != "user" {
            return Err("队列执行配置不属于当前用户消息".into());
        }
        reference.user_digest = fingerprint(&semantic(user)?);
    }
    validate(reference)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BranchPlan {
    pub source_session_id: String,
    pub run_id: String,
    pub user_message_id: String,
    pub assistant_message_id: String,
    pub native_key: String,
    pub prefix: Vec<Value>,
    pub fingerprint: String,
}

/// `session` must come from the saved host projection under the save lock.
/// Publication must revalidate the plan before committing a new conversation.
#[allow(dead_code)]
pub(crate) fn prepare(request: &RunRequest, session: &Value) -> Result<BranchPlan, String> {
    let reference = request
        .logical_turn
        .as_ref()
        .ok_or("此旧任务没有精确的会话消息边界，不能联合恢复。")?;
    validate(reference)?;
    if request.goal.is_some()
        || request.action.is_some()
        || !["single", "queue"].contains(&reference.kind.as_str())
        || session["mode"] != "single"
        || session["id"] != request.session_id
    {
        return Err("此会话或任务模式尚未提供经过验证的联合恢复边界。".into());
    }
    let messages = session["messages"].as_array().ok_or("会话历史格式无效")?;
    if messages.len() > MAX_MESSAGES {
        return Err("会话历史超过恢复检查上限".into());
    }
    let mut unique = HashSet::new();
    for message in messages {
        let message_id = message["id"].as_str().ok_or("会话消息缺少标识")?;
        id(message_id)?;
        if !unique.insert(message_id) {
            return Err("会话历史包含重复消息，已拒绝恢复".into());
        }
    }
    let source = messages
        .iter()
        .position(|m| m["id"] == reference.user_message_id)
        .ok_or("原始用户消息已移除，无法恢复该任务。")?;
    let assistant = messages
        .iter()
        .position(|m| m["id"] == reference.assistant_message_id)
        .ok_or("原始回复消息已移除，无法恢复该任务。")?;
    // A continuation following guidance is not the native turn's first reply.
    if assistant != source + 1 || messages[source]["role"] != "user" {
        return Err("原始会话轮次的位置已改变，不能推断恢复位置。".into());
    }
    let answer = &messages[assistant];
    let instance = request
        .agent
        .instance_id
        .as_deref()
        .filter(|s| !s.is_empty());
    if answer["role"] != "assistant"
        || answer["runId"] != request.run_id
        || answer["nativeKey"] != reference.native_key
        || answer["agentId"] != request.agent.id
        || answer["providerInstanceId"]
            .as_str()
            .filter(|s| !s.is_empty())
            != instance
        || answer["profileId"].as_str().unwrap_or("")
            != request
                .profile
                .as_ref()
                .map(|p| p.id.as_str())
                .unwrap_or("")
        || answer.get("teamRunId").is_some_and(|v| !v.is_null())
        || answer.get("executionId").is_some_and(|v| !v.is_null())
    {
        return Err("原始回复的 Agent、账号、模型或任务身份不一致。".into());
    }
    let prefix = &messages[..source];
    if prefix
        .iter()
        .map(|m| m["id"].as_str().unwrap())
        .ne(reference.before_ids.iter().map(String::as_str))
        || prefix.iter().any(|m| m["runId"] == request.run_id)
        || fingerprint(&json!(prefix
            .iter()
            .map(semantic)
            .collect::<Result<Vec<_>, _>>()?))
            != reference.history_digest
        || fingerprint(&semantic(&messages[source])?) != reference.user_digest
    {
        return Err("任务之前的消息或原始请求已经改变，请重新检查会话历史。".into());
    }
    let confirmation = fingerprint(&json!({"version":1,"session":request.session_id,
        "run":request.run_id,"turn":reference,"source":semantic(&messages[source])?}));
    Ok(BranchPlan {
        source_session_id: request.session_id.clone(),
        run_id: request.run_id.clone(),
        user_message_id: reference.user_message_id.clone(),
        assistant_message_id: reference.assistant_message_id.clone(),
        native_key: reference.native_key.clone(),
        prefix: prefix.to_vec(),
        fingerprint: confirmation,
    })
}

#[cfg(test)]
mod tests;
