//! Restored sessions are authorized by the private restore journal, never by
//! mutable checkpointRestore fields sent from a WebView.
use super::*;
use crate::types::RunRequest;
use std::sync::Arc;
mod seed;
pub(crate) use seed::recovery;

/// The hook is held only by the actual native Process, not serialized into a
/// frontend request or a connection-pool identity. Control-only helpers cannot
/// accidentally seed history or dispatch a user task.
pub(crate) fn input_guard(
    store: &HostStore,
    request: &RunRequest,
) -> Result<Option<Arc<dyn crate::engine::context::InputGuard>>, String> {
    let db = store.connection()?;
    let id: Option<String> = db.query_row(
        "SELECT id FROM task_checkpoint_restores WHERE json_extract(document,'$.branch.session.id')=?1",
        [&request.session_id], |row| row.get(0),
    ).optional().map_err(failure)?;
    let Some(id) = id else { return Ok(None) };
    let intent = read(&db, &id)?.ok_or("恢复日志不存在")?;
    if intent.phase != Phase::Published {
        return Err("恢复会话尚未完成联合发布，不能补入历史。".into());
    }
    let fork = intent.fork.as_ref().ok_or("恢复会话缺少原生分支")?;
    if request.resume_id.as_deref() != Some(fork.thread_id.as_str()) {
        return Ok(None);
    }
    fork.require_detached_goal()?;
    let branch = intent.branch.as_ref().ok_or("恢复会话缺少持久草稿")?;
    if !branch.session["checkpointRestore"]["bootstrapTranscript"]
        .as_bool()
        .unwrap_or(false)
        || seed::confirmed(store, &intent)?
    {
        return Ok(None);
    }
    if request.action.is_some() {
        return Err("此恢复分支尚需补入历史，请先发送一条任务消息，再使用审查或压缩操作。".into());
    }
    Ok(Some(Arc::new(seed::Guard::new(
        store.clone(),
        &intent,
        request,
    )?)))
}

pub(crate) fn validate_launch(
    store: &HostStore,
    request: &RunRequest,
    key: Option<&str>,
) -> Result<(), String> {
    let db = store.connection()?;
    let id: Option<String> = db
        .query_row(
            "SELECT id FROM task_checkpoint_restores WHERE json_extract(document,'$.branch.session.id')=?1",
            [&request.session_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(failure)?;
    let Some(id) = id else { return Ok(()) };
    let intent = read(&db, &id)?.ok_or("恢复会话的私有日志不存在，未启动任务。")?;
    if intent.phase != Phase::Published {
        return Err("此恢复会话尚未完成文件与上下文的联合发布，请先完成或处理恢复操作。".into());
    }
    let fork = intent.fork.as_ref().ok_or("恢复会话缺少已验证的原生分支")?;
    if request.resume_id.as_deref() == Some(fork.thread_id.as_str()) {
        if seed::retired(store, &intent)? {
            return Err("此原生分支已由你停止使用，请同步会话后使用新的上下文。".into());
        }
        fork.require_detached_goal()?;
        context::validate_continuation(store, &intent.run_id, &intent.session_id, request, key)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests;
