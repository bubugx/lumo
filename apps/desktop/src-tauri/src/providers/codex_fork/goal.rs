//! Goal lifecycle stays inside the Codex adapter. A deferred fork may still
//! carry a native goal that would resume on the next user task.
use super::*;

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct Goal {
    thread_id: String,
    objective: String,
    status: String,
    created_at: i64,
    updated_at: i64,
    tokens_used: i64,
    time_used_seconds: i64,
    token_budget: Option<i64>,
}

pub(super) async fn read(p: &Process, thread: &str) -> Result<Option<Value>, String> {
    let response = p
        .rpc("thread/goal/get", json!({"threadId":thread}))
        .await
        .map_err(|_| {
            "当前 Codex 无法核验恢复分支的原生目标，请升级 CLI；文件尚未改变。".to_string()
        })?;
    // Require an explicit value, as returned by the verified CLI. An empty
    // success from a CLI ignoring this method is not absence proof.
    let value = response
        .get("goal")
        .ok_or("Codex 未明确返回原生目标状态，已停止恢复。")?;
    if value.is_null() {
        return Ok(None);
    }
    if value.to_string().len() > 1024 * 1024 {
        return Err("Codex 原生目标超过核验上限，已停止恢复。".into());
    }
    let goal: Goal = serde_json::from_value(value.clone())
        .map_err(|_| "Codex 原生目标格式不完整，已停止恢复。".to_string())?;
    if goal.thread_id != thread
        || goal.objective.trim().is_empty()
        || ![
            "active",
            "paused",
            "blocked",
            "usageLimited",
            "budgetLimited",
            "complete",
        ]
        .contains(&goal.status.as_str())
        || goal.created_at < 0
        || goal.updated_at < goal.created_at
        || goal.tokens_used < 0
        || goal.time_used_seconds < 0
        || goal.token_budget.is_some_and(|n| n <= 0)
    {
        return Err("Codex 原生目标归属或状态无效，已停止恢复。".into());
    }
    // Preserve unknown fields for source-change detection, without saving
    // objective text or provider metadata into the durable proof.
    Ok(Some(value.clone()))
}

pub(super) async fn detach(p: &Process, source: &str, fork: &str) -> Result<(), String> {
    if source == fork {
        return Err("不能对原会话清理恢复目标。".into());
    }
    if read(p, fork).await?.is_none() {
        return Ok(());
    }
    let response = p
        .rpc(
            "thread/goal/clear",
            json!({"threadId":fork,"origin":"automatic"}),
        )
        .await
        .map_err(|_| "无法清除新恢复分支继承的目标，未修改文件。".to_string())?;
    if response.get("cleared") != Some(&json!(true)) {
        return Err("Codex 未确认清除新恢复分支的目标，未修改文件。".into());
    }
    if read(p, fork).await?.is_some() {
        return Err("新恢复分支仍有原生目标，已停止恢复；文件尚未改变。".into());
    }
    Ok(())
}
