//! Apply shared delivery and review receipts to the native task lifecycle.
use super::*;

/// Read through the ordinary native lifecycle projection.
pub(crate) fn item_on(db: &rusqlite::Connection, id: &str) -> Result<Item, String> {
    get_on(db, id)
}

pub(crate) fn execution_active(db: &rusqlite::Connection, item: &Item) -> Result<bool, String> {
    Ok(item.stage.as_deref() == Some("running")
        || item.control_pending.is_some()
        || board::is_active_on(db, item)?)
}

#[cfg(feature = "desktop")]
pub(crate) async fn stop_revoked_assignment(app: &Host, local: &str) -> Result<(), String> {
    let request = {
        let db = app.store().connection()?;
        let exists = db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM task_inbox WHERE id=?1)",
                [local],
                |row| row.get::<_, bool>(0),
            )
            .map_err(error)?;
        if !exists {
            return Ok(());
        }
        let item = get_on(&db, local)?;
        if !board::is_active_on(&db, &item)? {
            return Ok(());
        }
        let command_id = format!("team-revoke-{}-{}", item.id, item.revision);
        board::Action {
            id: item.id,
            revision: item.revision,
            command_id,
            action: "stop".into(),
            note: None,
            before_id: None,
            place: false,
            run_id: None,
            draft: None,
        }
    };
    let result = board::stop_before_action(app, &request).await;
    if result.is_err() {
        board::release_failed_control(&app.store(), &request)?;
    }
    result
}

#[cfg(feature = "desktop")]
pub(crate) fn remove_revoked_assignment(
    db: &rusqlite::Connection,
    local: &str,
) -> Result<(), String> {
    let exists = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM task_inbox WHERE id=?1)",
            [local],
            |row| row.get::<_, bool>(0),
        )
        .map_err(error)?;
    if exists {
        let item = get_on(db, local)?;
        if cleanup::pending(&item) {
            return Err("工作区正在保存或恢复，请等待完成".into());
        }
        if let Some(command) = &item.control_pending {
            db.execute(
                "UPDATE host_commands SET status='succeeded',updated_at=?2 WHERE command_id=?1 AND kind='task-inbox.control'",
                params![command,host_store::now() as i64],
            ).map_err(error)?;
        }
        board::delete_on(db, &item)?;
    }
    Ok(())
}

pub(crate) fn ensure_delivery_ready(db: &rusqlite::Connection, item: &Item) -> Result<(), String> {
    if execution_active(db, item)? {
        return Err("请等待本机执行结束后提交交付".into());
    }
    if item.state == "dismissed" || item.management.archived_at.is_some() {
        return Err("已清理或归档的任务无法提交交付".into());
    }
    Ok(())
}

/// A shared manual delivery is a recorded result, never a fabricated Agent run.
/// The authoritative shared receipt exists before this local projection changes.
pub(crate) fn record_delivery(store: &HostStore, id: &str, summary: &str) -> Result<bool, String> {
    let db = store.connection()?;
    let tx = write_transaction(&db)?;
    let mut item = get_on(&tx, id)?;
    if item.stage.as_deref() == Some("review") || item.stage.as_deref() == Some("done") {
        return Ok(false);
    }
    ensure_delivery_ready(&tx, &item)?;
    let record_id = format!("team-delivery-{}-{}", item.id, item.revision);
    board::record_progress(&mut item, "review", summary);
    if let Some(review) = item.reviews.last_mut() {
        review.id = record_id;
    }
    item.stage = Some("review".into());
    item.management.error = None;
    item.management.resumed_approval = None;
    item.revision += 1;
    item.updated_at = host_store::now();
    write_on(&tx, &item)?;
    tx.commit().map_err(error)?;
    Ok(true)
}

/// Apply a versioned shared review exactly once using the native receipt.
pub(crate) async fn apply_review(
    app: &Host,
    local: &str,
    shared: &str,
    version: u64,
    verdict: &str,
    feedback: &str,
    summary: &str,
) -> Result<(), String> {
    let store = app.store();
    let command_id = format!("team-review-{shared}-{version}");
    let item = {
        let db = store.connection()?;
        let applied: bool = db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM task_inbox_receipts WHERE command_id=?1)",
                [&command_id],
                |r| r.get(0),
            )
            .map_err(error)?;
        if applied {
            return Ok(());
        }
        get_on(&db, local)?
    };
    if verdict == "accept" {
        if item.stage.as_deref() == Some("done") {
            return Ok(());
        }
        if item.stage.as_deref() != Some("review") {
            record_delivery(&store, local, summary)?;
        }
        let item = get_on(&store.connection()?, local)?;
        let runtime = app.task_automation();
        let _gate = runtime.gate.lock().await;
        let feedback = feedback.to_owned();
        let accepted = tokio::task::spawn_blocking(move || {
            board::accept_team_review(&store, &item, command_id, feedback)
        })
        .await
        .map_err(error)??;
        item_changed(app, &accepted.id);
    } else if verdict == "rework" {
        let db = store.connection()?;
        let tx = write_transaction(&db)?;
        let mut item = get_on(&tx, local)?;
        if item.reviews.iter().any(|review| review.id == command_id) {
            return Ok(());
        }
        if board::is_active_on(&tx, &item)? {
            return Err("本机任务仍在执行，稍后处理返工回执".into());
        }
        item.reviews.push(Review {
            id: command_id,
            run_id: item.run_id.clone(),
            verdict: "rework".into(),
            note: feedback.into(),
            at: host_store::now(),
        });
        item.recorded_stage = None;
        item.recorded_evidence = None;
        item.clarification_required = item.state == "pending" && board::missing(&item);
        item.stage = Some(
            if item.clarification_required {
                "clarify"
            } else {
                "ready"
            }
            .into(),
        );
        if !item.draft.note.is_empty() {
            item.draft.note.push_str("\n\n");
        }
        item.draft.note.push_str(feedback);
        item.revision += 1;
        item.updated_at = host_store::now();
        write_on(&tx, &item)?;
        tx.commit().map_err(error)?;
    }
    Ok(())
}
