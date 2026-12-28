//! Explicit escape from an uncertain first dispatch. No send, fork or file
//! operation is performed. Journal acknowledgement and UI invalidation commit
//! together, so a stale window cannot silently reattach the retired branch.
use super::*;
#[cfg(feature = "desktop")]
use crate::Hub;
use crate::{host_sessions, types::CheckpointSeedView};
#[cfg(feature = "desktop")]
use tauri::{AppHandle, Emitter, State};

fn unresolved(store: &HostStore, intent: &Intent, saved: &Attempt) -> Result<bool, String> {
    Ok(!saved.detached && !confirmed(store, intent)? && {
        let receipt = owner(store, saved)?;
        !matches!(receipt.status.as_str(), "accepted" | "running")
    })
}

pub(crate) fn list(store: &HostStore) -> Result<Vec<CheckpointSeedView>, String> {
    let db = store.connection()?;
    // Filter before LIMIT: previously acknowledged sends must not hide older
    // unresolved records. Only identities are selected; private text stays here.
    let mut q = db.prepare("SELECT restore_id FROM task_checkpoint_seeds WHERE COALESCE(json_extract(document,'$.detached'),0)=0 ORDER BY rowid DESC").map_err(failure)?;
    let rows = q
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(failure)?;
    let mut result = vec![];
    for row in rows {
        let intent = read(&db, &row.map_err(failure)?)?.ok_or("历史补入的恢复记录不存在")?;
        let saved = attempt(&db, &intent)?.ok_or("历史补入记录不存在")?;
        if intent.phase == Phase::Published && unresolved(store, &intent, &saved)? {
            result.push(CheckpointSeedView {
                id: intent.id,
                session_id: saved.session_id,
                run_id: saved.run_id,
            });
            if result.len() == 30 {
                break;
            }
        }
    }
    Ok(result)
}

#[cfg(any(test, feature = "desktop"))]
fn detach(
    store: &HostStore,
    snapshot: &Value,
    id: &str,
    session: &str,
    run: &str,
) -> Result<Option<crate::host_store::StoredEvent>, String> {
    detach_on(store, snapshot, id, session, run, None)
}

pub(crate) fn detach_on(
    store: &HostStore,
    snapshot: &Value,
    id: &str,
    session: &str,
    run: &str,
    observed_head: Option<u64>,
) -> Result<Option<crate::host_store::StoredEvent>, String> {
    for value in [id, session, run] {
        valid_id(value)?;
    }
    let mut db = store.connection()?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(failure)?;
    let intent = read(&tx, id)?.ok_or("恢复记录不存在")?;
    let mut saved = attempt(&tx, &intent)?.ok_or("历史补入记录不存在")?;
    if intent.phase != Phase::Published || saved.session_id != session || saved.run_id != run {
        return Err("历史补入记录不属于当前会话和任务".into());
    }
    if saved.detached {
        return Ok(None);
    }
    if !unresolved(store, &intent, &saved)? {
        return Err("历史已确认送达或任务仍在执行，不能按中断状态处理。".into());
    }
    let active: bool = tx.query_row("SELECT EXISTS(SELECT 1 FROM host_commands WHERE session_id=?1 AND kind='agent.run' AND status IN ('accepted','running'))", [session], |r|r.get(0)).map_err(failure)?;
    if active {
        return Err("此会话仍有任务启动或执行中，请先停止并等待结束。".into());
    }
    let scheduled: bool = tx.query_row("SELECT EXISTS(SELECT 1 FROM host_queue WHERE session_id=?1 AND status IN ('queued','running')) OR EXISTS(SELECT 1 FROM host_executions WHERE session_id=?1 AND COALESCE(json_extract(document,'$.cleared'),0)=0 AND json_extract(document,'$.spec.execution.status')='active') OR EXISTS(SELECT 1 FROM host_teams WHERE session_id=?1 AND COALESCE(json_extract(document,'$.cleared'),0)=0 AND json_extract(document,'$.spec.team.status')='active')", [session], |r|r.get(0)).map_err(failure)?;
    if scheduled {
        return Err("此会话还有待执行消息或持续任务，请先处理队列并暂停持续任务。".into());
    }
    let exists = snapshot["sessions"]
        .as_array()
        .is_some_and(|items| items.iter().any(|s| s["id"] == session));
    let event = if exists {
        let command = format!(
            "seed-detach-{}",
            &crate::host_store::fingerprint(&json!([id, session, run]))[..32]
        );
        let mutation = host_sessions::Mutation {
            changes: vec![],
            create: vec![],
            invalidate_native: vec![session.into()],
            archive: Default::default(),
            relocate: Default::default(),
        };
        match observed_head {
            #[cfg(not(feature = "desktop"))]
            Some(head) => host_sessions::commit_server_checkpoint(
                &tx,
                &command,
                session,
                "checkpoint.seed.detach",
                snapshot,
                &mutation,
                head,
            )?,
            #[cfg(feature = "desktop")]
            Some(_) => return Err("桌面端需要已同步的会话投影".into()),
            None => host_sessions::commit(
                &tx,
                &command,
                session,
                "checkpoint.seed.detach",
                snapshot,
                &mutation,
            )?,
        }
        .event
    } else {
        // Deleting a session does not erase uncertain execution evidence or
        // recreate that session. The acknowledgement remains in this journal.
        crate::host_snapshot::valid_workspace(snapshot)?;
        None
    };
    saved.detached = true;
    save(&tx, &saved)?;
    tx.commit().map_err(failure)?;
    Ok(event)
}

#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn task_checkpoint_seed_pending(
    state: State<'_, Hub>,
) -> Result<Vec<CheckpointSeedView>, String> {
    let store = state.host.clone();
    tauri::async_runtime::spawn_blocking(move || list(&store))
        .await
        .map_err(failure)?
}

#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn task_checkpoint_seed_detach(
    app: AppHandle,
    state: State<'_, Hub>,
    id: String,
    session_id: String,
    run_id: String,
) -> Result<(), String> {
    let _operation = state.checkpoint_ops.lock().await;
    let _lifecycle = state.lifecycle.lock().await;
    let _save = state.save_lock.lock().await;
    let store = state.host.clone();
    let file = state.file.clone();
    let event = tauri::async_runtime::spawn_blocking(move || {
        let snapshot = crate::host_snapshot::load(&file, &store)?;
        detach(&store, &snapshot, &id, &session_id, &run_id)
    })
    .await
    .map_err(failure)??;
    if let Some(event) = event {
        let _ = app.emit("host-record", event);
    }
    let _ = app.emit("task-restore-changed", ());
    Ok(())
}

#[cfg(test)]
mod tests;
