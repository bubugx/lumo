//! Codex boundary-aware fork with read-back verification. Unknown parameters
//! can be ignored by older CLIs; a successful RPC is not sufficient evidence.
use super::super::context::{NativeBoundary, PreparedFork};
use super::*;
use std::collections::HashSet;
mod goal;

const MAX_TURNS: usize = 10_000;
const MAX_HISTORY_BYTES: usize = 16 * 1024 * 1024;

async fn history(p: &Process, thread: &str) -> Result<Vec<Value>, String> {
    let mut turns = Vec::new();
    let mut ids = HashSet::new();
    let mut cursors = HashSet::new();
    let mut cursor = Value::Null;
    let mut bytes = 0usize;
    // Fail closed rather than treating a repeated/invalid cursor as EOF.
    for _ in 0..128 {
        let page = p.rpc("thread/turns/list", json!({"threadId":thread,"sortDirection":"asc","limit":100,"itemsView":"full","cursor":cursor})).await
            .map_err(|_| "当前 Codex 无法读取完整分页会话历史，请升级 CLI 后再使用联合恢复。".to_string())?;
        let data = page["data"]
            .as_array()
            .ok_or("Codex 未返回可校验的原生会话历史")?;
        for turn in data {
            let id = turn["id"]
                .as_str()
                .filter(|s| !s.is_empty() && s.len() <= 200 && !s.chars().any(char::is_control))
                .ok_or("原生会话历史缺少轮次标识")?;
            if !ids.insert(id.to_string()) {
                return Err("原生会话历史分页重复，未创建可用恢复分支。".into());
            }
            if !matches!(
                turn["status"].as_str(),
                Some("completed" | "failed" | "interrupted")
            ) {
                return Err("原生会话仍有执行中的轮次，请等待任务结束后再恢复。".into());
            }
            if !turn["items"].is_array() || turn["itemsView"] != "full" {
                return Err("Codex 仅返回历史摘要，无法验证完整上下文边界。".into());
            }
            bytes = bytes.saturating_add(turn.to_string().len());
            if turns.len() >= MAX_TURNS || bytes > MAX_HISTORY_BYTES {
                return Err("会话历史超过安全校验上限；文件尚未改变。".into());
            }
            turns.push(turn.clone());
        }
        match page.get("nextCursor") {
            None | Some(Value::Null) => return Ok(turns),
            Some(Value::String(next))
                if !next.is_empty() && next.len() <= 4096 && cursors.insert(next.clone()) =>
            {
                cursor = json!(next);
            }
            _ => return Err("Codex 返回无效或重复的历史游标".into()),
        }
    }
    Err("原生会话历史分页超过安全上限".into())
}

fn stable_history(turns: &[Value]) -> Vec<Value> {
    turns.iter().map(|turn| {
        // Hydration can enrich timing metadata. Context contents and original
        // turn IDs must remain identical; missing items are never synthesized.
        json!({"id":turn["id"],"status":turn["status"],"items":turn["items"],"error":turn["error"],"rootTurnId":turn["rootTurnId"]})
    }).collect()
}

pub(super) async fn prepare(
    p: Arc<Process>,
    boundary: NativeBoundary,
) -> Result<PreparedFork, String> {
    boundary.validate()?;
    p.initialize_codex().await?;
    let source = history(&p, &boundary.thread_id).await?;
    let index = source
        .iter()
        .position(|turn| turn["id"] == boundary.turn_id)
        .ok_or("原生会话不存在记录中的轮次；不能推测回退边界。")?;
    let expected = stable_history(&source[..index]);
    let source_goal = goal::read(&p, &boundary.thread_id).await?;
    let r = &p.request;
    let (approval, sandbox) = r.permission_mode.codex();
    let mut params = json!({"threadId":boundary.thread_id,"beforeTurnId":boundary.turn_id,"excludeTurns":true,"deferGoalContinuation":true,"cwd":r.cwd,"approvalPolicy":approval,"sandbox":sandbox,"developerInstructions":r.instructions});
    // Supply no per-run MCP configuration to the control helper. No turn/start
    // or tool-execution request is ever sent during fork preparation.
    params["config"] = json!({"mcp_servers":{}});
    if let Some(model) = &r.native_model {
        params["model"] = json!(model);
    }
    if let Some(profile) = &r.profile {
        params["model"] = json!(profile.model);
        params["config"]["model_provider"] = json!("lumo");
        params["config"]["model_providers"] = json!({"lumo":{"name":profile.name,"base_url":profile.base_url,"env_key":"LUMO_MODEL_KEY","wire_api":"responses","supports_websockets":false}});
    }
    let response = p.rpc("thread/fork", params).await.map_err(|_| {
        "当前 Codex 无法按指定轮次创建会话分支；请升级 CLI。文件尚未改变。".to_string()
    })?;
    let fork = response["thread"]["id"]
        .as_str()
        .filter(|id| !id.is_empty() && id.len() <= 200 && !id.chars().any(char::is_control))
        .ok_or("Codex 未返回有效的新会话分支标识")?
        .to_string();
    if fork == boundary.thread_id {
        return Err("Codex 返回了原会话而非独立分支，已拒绝恢复。".into());
    }
    // Clear only the independent branch, before validating its final history.
    // deferGoalContinuation alone does not prevent a later resume continuing
    // an inherited goal. Never clear or resume the source conversation.
    goal::detach(&p, &boundary.thread_id, &fork).await?;
    let actual = history(&p, &fork).await?;
    if stable_history(&actual) != expected {
        return Err(
            "Codex 会话分支的历史边界不匹配，可能是 CLI 未支持指定轮次；文件尚未改变。".into(),
        );
    }
    // Detect source activity during preparation instead of silently mixing two
    // different versions of history. The host coordinator also holds its lock.
    if stable_history(&history(&p, &boundary.thread_id).await?) != stable_history(&source) {
        return Err("准备分支期间原生会话发生变化，请结束其他执行后重试。".into());
    }
    if goal::read(&p, &boundary.thread_id).await? != source_goal {
        return Err("准备分支期间原会话的目标发生变化，已停止恢复；文件尚未改变。".into());
    }
    Ok(PreparedFork {
        protocol: "codex".into(),
        source_thread_id: boundary.thread_id,
        before_turn_id: boundary.turn_id,
        thread_id: fork,
        retained_turns: expected.len(),
        history_digest: crate::host_store::fingerprint(&json!(expected)),
        goal_detached: true,
    })
}
