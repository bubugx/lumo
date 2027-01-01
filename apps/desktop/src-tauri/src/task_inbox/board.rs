//! Task lifecycle is a projection of real host receipts plus explicit review.
use super::*;
use crate::host_store::StoredEvent;
use rusqlite::{Connection, Transaction};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Action {
    pub id: String,
    pub revision: u64,
    pub command_id: String,
    pub action: String,
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default)]
    pub before_id: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub place: bool,
    #[serde(default)]
    pub run_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub draft: Option<Draft>,
}

pub(super) fn schema(store: &HostStore) -> Result<(), String> {
    store.connection()?.execute_batch("CREATE TABLE IF NOT EXISTS task_inbox_receipts(command_id TEXT PRIMARY KEY,fingerprint TEXT NOT NULL,result TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS task_inbox_receipts_item ON task_inbox_receipts(json_extract(result,'$.id'));
      CREATE TABLE IF NOT EXISTS task_inbox_deleted(source_id TEXT NOT NULL,idempotency_key TEXT NOT NULL,fingerprint TEXT NOT NULL,deleted_at INTEGER NOT NULL,PRIMARY KEY(source_id,idempotency_key));").map_err(error)
}
pub(super) fn reject_deleted(
    db: &Connection,
    source: &str,
    key: &str,
    matches_request: impl Fn(&str) -> bool,
) -> Result<(), String> {
    let deleted: Option<String> = db
        .query_row(
            "SELECT fingerprint FROM task_inbox_deleted WHERE source_id=?1 AND idempotency_key=?2",
            params![source, key],
            |r| r.get(0),
        )
        .optional()
        .map_err(error)?;
    match deleted {
        Some(prior) if !matches_request(&prior) => Err("相同请求标识已用于不同内容".into()),
        Some(_) => Err("此任务已被永久删除；相同请求不会重新创建任务".into()),
        None => Ok(()),
    }
}
pub(super) fn missing(item: &Item) -> bool {
    item.draft.title.trim().is_empty()
        || item.draft.instruction.trim().is_empty()
        || item.draft.agent_id.is_empty()
        || (item.project_required && item.draft.workspace_id.is_empty())
        || item.required_parameters.iter().any(|k| {
            item.draft
                .parameters
                .get(k)
                .is_none_or(|v| v.trim().is_empty())
        })
}
fn linked_on(db: &Connection, item: &Item) -> Result<bool, String> {
    let Some(session) = item.session_id.as_deref() else {
        return Ok(false);
    };
    if item.state != "started" {
        return Ok(false);
    }
    if item.execution_linked {
        return Ok(true);
    }
    if item.run_id.is_none() {
        return Ok(false);
    }
    // Structural creation deltas are immutable ownership evidence. Source
    // sessions and arbitrary ordinary conversations cannot qualify here.
    let mut q = db
        .prepare("SELECT mutation FROM host_session_creations WHERE command_id=?1")
        .map_err(error)?;
    let rows = q
        .query_map([format!("inbox.create.{}", item.id)], |r| {
            r.get::<_, String>(0)
        })
        .map_err(error)?;
    for row in rows {
        let mutation: Value = serde_json::from_str(&row.map_err(error)?).map_err(error)?;
        if mutation["create"].as_array().is_some_and(|sessions| {
            sessions
                .iter()
                .any(|s| s["id"] == session && s["inboxId"] == item.id)
        }) {
            return Ok(true);
        }
    }
    // Older tasks can predate the ownership flag and have compacted creation
    // deltas. The original deterministic run receipt still proves a task-owned chat.
    if session == format!("inbox-thread-{}", item.id) {
        let run = format!("inbox-run-{}", item.id);
        let owned: bool = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM host_commands WHERE session_id=?1 AND command_id=?2 AND kind='agent.run')
                OR EXISTS(SELECT 1 FROM host_queue q JOIN host_queue_jobs j USING(message_id)
                    WHERE q.session_id=?1 AND COALESCE(j.run_id,json_extract(j.document,'$.request.runId'))=?2)",
            params![session, run], |row| row.get(0),
        ).map_err(error)?;
        if owned { return Ok(true); }
    }
    let snapshot: Option<Value> = db
        .query_row("SELECT snapshot FROM host_checkpoint WHERE id=1", [], |r| {
            crate::startup_payload::sqlite_json(r, 0)
        })
        .optional()
        .map_err(error)?;
    if let Some(snapshot) = snapshot {
        return Ok(snapshot["sessions"].as_array().is_some_and(|sessions| {
            sessions
                .iter()
                .any(|s| s["id"] == session && s["inboxId"] == item.id)
        }));
    }
    Ok(false)
}
pub(super) fn project_on(db: &Connection, item: &mut Item) -> Result<(), String> {
    item.execution_waiting = None;
    item.management.waiting_suspended = false;
    item.execution_linked = linked_on(db, item)?;
    if item.state == "started" {
        if let Some(session) = item.session_id.as_deref() {
            // Include turns sent directly in the embedded conversation. The
            // latest actual run, not the original proposal's message, owns review.
            let newest: Option<(String, String, i64)> = db.query_row(
                "SELECT command_id,status,created_at FROM host_commands
                 WHERE session_id=?1 AND kind='agent.run' ORDER BY created_at DESC,rowid DESC LIMIT 1",
                [session], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            ).optional().map_err(error)?;
            let queued: Option<(String, String, i64, String)> = db.query_row(
                "SELECT COALESCE(j.run_id,json_extract(j.document,'$.request.runId')),q.status,q.created_at,q.message_id
                 FROM host_queue q JOIN host_queue_jobs j USING(message_id)
                 WHERE q.session_id=?1 ORDER BY q.position DESC LIMIT 1",
                [session], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            ).optional().map_err(error)?;
            let chosen = match (newest, queued) {
                (Some(run), Some(queue)) if run.0 == queue.0 => Some((
                    run.0,
                    if queue.1 == "queued" || queue.1 == "running" {
                        map_status(&run.1)
                    } else {
                        queue.1
                    },
                )),
                // A newer queued follow-up must not hide the question or
                // permission blocking the turn ahead of it.
                (Some(run), Some(queue))
                    if queue.1 == "queued" && matches!(run.1.as_str(), "accepted" | "running") =>
                {
                    Some((run.0, map_status(&run.1)))
                }
                (Some(run), Some(queue)) => {
                    // The queue row already identifies both the message and the
                    // conversation. Use the session index when finding its receipt.
                    let queue_sequence: Option<i64> = db.query_row(
                        "SELECT MIN(sequence) FROM host_events
                         WHERE session_id=?1 AND kind='queue.enqueued' AND json_extract(data,'$.entry.messageId')=?2",
                        params![session, queue.3], |r| r.get(0),
                    ).map_err(error)?;
                    let run_sequence: Option<i64> = db
                        .query_row(
                            "SELECT MIN(sequence) FROM host_events WHERE command_id=?1",
                            [&run.0],
                            |r| r.get(0),
                        )
                        .map_err(error)?;
                    let queue_newer = match (queue_sequence, run_sequence) {
                        (Some(queue), Some(run)) => queue > run,
                        _ => queue.2 >= run.2,
                    };
                    if queue_newer {
                        Some((queue.0, queue.1))
                    } else {
                        Some((run.0, map_status(&run.1)))
                    }
                }
                (Some(run), None) => Some((run.0, map_status(&run.1))),
                (None, queue) => queue.map(|(run, status, _, _)| (run, status)),
            };
            if let Some((run, status)) = chosen {
                item.run_id = Some(run);
                item.execution_status = Some(status)
            }
            if item.execution_status.as_deref() == Some("running") {
                if let Some(run) = item.run_id.as_deref() {
                    let waiting:Option<String>=db.query_row("SELECT a.data FROM host_events a WHERE a.command_id=?1 AND a.kind='agent.approval' AND NOT EXISTS(SELECT 1 FROM host_events r WHERE r.command_id=a.command_id AND r.kind='agent.approval_resolved' AND json_extract(r.data,'$.id')=json_extract(a.data,'$.id') AND r.sequence>a.sequence) ORDER BY a.sequence DESC LIMIT 1",[run],|r|r.get(0)).optional().map_err(error)?;
                    if let Some(raw) = waiting {
                        let value: Value = serde_json::from_str(&raw).map_err(error)?;
                        let quiet: bool = db.query_row("SELECT NOT EXISTS(SELECT 1 FROM host_events WHERE command_id=?1 AND kind IN ('agent.tool','agent.text','agent.thought','agent.approval_resolved') AND sequence>(SELECT MAX(sequence) FROM host_events WHERE command_id=?1 AND kind='agent.approval' AND json_extract(data,'$.id')=?2))", params![run,value["id"].as_str()], |r| r.get(0)).map_err(error)?;
                        // Response publication is batched; reserve the slot before the process resumes.
                        let resuming: bool = db.query_row("SELECT EXISTS(SELECT 1 FROM task_automation_answers WHERE run_id=?1 AND request_id=?2 AND state IN ('sending','resolved'))", params![run,value["id"].as_str()], |r| r.get(0)).map_err(error)?;
                        item.management.waiting_suspended = value["schedulerSuspended"] == true && quiet && !resuming;
                        item.execution_waiting = Some(
                            if value["question"] == true {
                                "question"
                            } else {
                                "permission"
                            }
                            .into(),
                        )
                    }
                }
            }
        }
    }
    // A legacy task can still have an active-looking cached status after its
    // conversation was removed. Only a real outstanding execution blocks recovery.
    if item.execution_session_missing
        && matches!(item.execution_status.as_deref(), Some("queued" | "running" | "approval"))
        && !is_active_on(db, item)?
    {
        item.execution_status = Some("interrupted".into());
        item.execution_waiting = None;
    }
    // Queue completion and the executor receipt are written separately. Review
    // becomes available only after both are terminal, matching accept/rework.
    if item.execution_status.as_deref() == Some("completed") && is_active_on(db, item)? {
        item.execution_status = Some("running".into());
    }
    let stage = if let Some(recorded) = item.recorded_stage.as_deref() {
        recorded
    } else if item.clarification_required || (item.state == "pending" && missing(item)) {
        "clarify"
    } else if item.state != "started" {
        "ready"
    } else if item
        .reviews
        .iter()
        .any(|r| r.verdict == "accept" && r.run_id == item.run_id)
    {
        "done"
    } else if item.reviews.iter().any(|review|review.verdict=="rework" && review.run_id==item.run_id) {
        "ready"
    } else {
        match item.execution_status.as_deref() {
            Some("completed") => "review",
            Some("queued" | "running" | "approval") => "running",
            _ => "ready",
        }
    };
    item.stage = Some(stage.into());
    Ok(())
}
fn map_status(status: &str) -> String {
    match status {
        "accepted" | "running" => "running",
        "succeeded" => "completed",
        "failed" => "error",
        other => other,
    }
    .into()
}
pub(super) fn is_active_on(db: &Connection, item: &Item) -> Result<bool, String> {
    let Some(session) = item.session_id.as_deref() else {
        return Ok(false);
    };
    db.query_row("SELECT EXISTS(SELECT 1 FROM host_queue WHERE session_id=?1 AND status IN ('queued','running')) OR EXISTS(SELECT 1 FROM host_commands WHERE session_id=?1 AND kind='agent.run' AND status IN ('accepted','running'))",[session],|r|r.get(0)).map_err(error)
}
pub(super) fn delete_on(db: &Connection, item: &Item) -> Result<(), String> {
    if is_active_on(db, item)? {
        return Err("执行尚未停止，任务记录已保留".into());
    }
    db.execute("INSERT OR IGNORE INTO task_inbox_deleted SELECT source_id,idempotency_key,fingerprint,?2 FROM task_inbox WHERE id=?1",params![item.id,host_store::now() as i64]).map_err(error)?;
    super::concierge::runtime::record_deleted_task(db, item)?;
    db.execute("DELETE FROM task_inbox WHERE id=?1", [&item.id])
        .map_err(error)?;
    db.execute("DELETE FROM task_automation_notices WHERE task_id=?1", [&item.id]).map_err(error)?;
    if let Some(session) = item.session_id.as_deref() {
        db.execute("DELETE FROM task_automation_answers WHERE run_id IN (SELECT command_id FROM host_commands WHERE session_id=?1)", [session]).map_err(error)?;
    }
    // Keep only content-free command receipts. Permanent task deletion must
    // not leave copies of its instructions or review notes in the replay log.
    let clean = deleted_receipt(item);
    db.execute(
        "UPDATE task_inbox_receipts SET result=?2 WHERE json_extract(result,'$.id')=?1",
        params![item.id, serde_json::to_string(&clean).map_err(error)?],
    )
    .map_err(error)?;
    Ok(())
}
pub(crate) fn deleted_receipt(item: &Item) -> Item {
    let mut clean = item.clone();
    clean.draft.title = "已删除任务".into();
    clean.draft.instruction.clear();
    clean.draft.note.clear();
    clean.draft.parameters.clear();
    clean.draft.automation = None;
    clean.management = Default::default();
    clean.notes_updated_at = None;
    clean.draft.mention_ids.clear();
    clean.draft.attachments.clear();
    clean.original = None;
    clean.source = Source {
        kind: "manual".into(),
        id: "deleted".into(),
        name: "".into(),
        event_id: "deleted".into(),
        session_id: None,
        evidence: None,
    };
    clean.recorded_evidence = None;
    clean.clarification_note = None;
    clean.reviews.clear();
    clean.resources.clear();
    clean.required_parameters.clear();
    clean.control_pending = None;
    clean.execution_site = None;
    clean
}
fn replay(db: &Connection, request: &Action) -> Result<Option<Item>, String> {
    let prior: Option<(String, String)> = db
        .query_row(
            "SELECT fingerprint,result FROM task_inbox_receipts WHERE command_id=?1",
            [&request.command_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(error)?;
    if let Some((hash, raw)) = prior {
        if hash != host_store::fingerprint(&json!(request)) {
            return Err("相同命令标识已用于不同操作".into());
        }
        return serde_json::from_str(&raw).map(Some).map_err(error);
    }
    Ok(None)
}
fn receipt(db: &Connection, request: &Action, item: &Item) -> Result<(), String> {
    db.execute(
        "INSERT INTO task_inbox_receipts(command_id,fingerprint,result) VALUES(?1,?2,?3)",
        params![
            request.command_id,
            host_store::fingerprint(&json!(request)),
            serde_json::to_string(item).map_err(error)?
        ],
    )
    .map_err(error)?;
    db.execute("UPDATE host_commands SET status='succeeded',updated_at=?2,result=?3 WHERE command_id=?1 AND kind='task-inbox.control'",params![request.command_id,host_store::now() as i64,control_result(request, item).to_string()]).map_err(error)?;
    Ok(())
}
fn control_result(request: &Action, item: &Item) -> Value {
    if request.action == "stop" {
        json!({"action":"stop","taskId":item.id,"runId":item.run_id})
    } else {
        Value::Null
    }
}
fn validate_action(request: &Action) -> Result<(), String> {
    host_store::valid_id(&request.id)?;
    host_store::valid_id(&request.command_id)?;
    for id in [request.run_id.as_deref(), request.before_id.as_deref()]
        .into_iter()
        .flatten()
    {
        host_store::valid_id(id)?;
    }
    if ![
        "clarify", "ready", "record-review", "mark-review", "mark-done", "accept", "rework", "stop", "delete", "reorder",
        "archive", "unarchive", "release", "restore-workspace", "enable-auto", "pause-auto", "queue",
        "request-cleanup", "cancel-cleanup", "link-session", "continue-session", "reassign-role",
    ]
    .contains(&request.action.as_str())
        || (request.draft.is_some() && request.action != "link-session")
        || request
            .note
            .as_ref()
            .is_some_and(|s| s.len() > 16000 || s.contains('\0'))
    {
        return Err("任务操作或说明无效".into());
    }
    Ok(())
}
fn current(db: &Connection, request: &Action) -> Result<Item, String> {
    let item = get_on(db, &request.id)?;
    if super::cleanup::pending(&item) { return Err("工作区正在保存或恢复，请等待完成".into()); }
    if item.revision != request.revision {
        return Err("任务已在其他设备更新，请重新打开后操作".into());
    }
    if let Some(owner) = item.control_pending.as_ref() {
        if owner != &request.command_id || !["stop", "delete"].contains(&request.action.as_str()) {
            return Err("任务正在停止，请等待停止回执后操作".into());
        }
        let prior:Option<String>=db.query_row("SELECT fingerprint FROM host_commands WHERE command_id=?1 AND kind='task-inbox.control'",[owner],|r|r.get(0)).optional().map_err(error)?;
        if prior.as_deref() != Some(host_store::fingerprint(&json!(request)).as_str()) {
            return Err("相同命令标识已用于不同操作".into());
        }
    }
    Ok(item)
}

fn delete_and_record(tx: Transaction<'_>, request: &Action, mut item: Item) -> Result<Item, String> {
    delete_on(&tx, &item)?;
    item.control_pending = None;
    receipt(&tx, request, &deleted_receipt(&item))?;
    tx.commit().map_err(error)?;
    Ok(item)
}

pub(super) fn delete_unlinked(store: &HostStore, request: &Action) -> Result<Option<Item>, String> {
    validate_action(request)?;
    let db = store.connection()?;
    let tx = write_transaction(&db)?;
    if let Some(prior) = replay(&tx, request)? {
        return Ok(Some(prior));
    }
    crate::team_task_projection::guard_user_action_on(&tx, &request.id, &request.action)?;
    let item = current(&tx, request)?;
    if item.session_id.is_some() || item.management.workspace.is_some() {
        return Ok(None);
    }
    delete_and_record(tx, request, item).map(Some)
}

#[cfg(test)]
pub(super) fn apply(store: &HostStore, request: &Action) -> Result<Item, String> {
    apply_with_snapshot(store, request, None).map(|(item, _)| item)
}
#[cfg(test)]
pub(super) fn apply_with_snapshot(store: &HostStore, request: &Action, snapshot: Option<&Value>) -> Result<(Item, Vec<StoredEvent>), String> {
    let db = store.connection()?;
    let tx = write_transaction(&db)?;
    apply_on(tx, request, snapshot)
}

pub(super) fn apply_latest(store: &HostStore, request: &Action, snapshot: Option<Value>) -> Result<(Item, Vec<StoredEvent>), String> {
    let db = store.connection()?;
    let tx = write_transaction(&db)?;
    crate::team_task_projection::guard_user_action_on(&tx, &request.id, &request.action)?;
    // Other native actors can publish a session after the snapshot is read.
    let snapshot = snapshot
        .map(|value| crate::host_sessions::rebase_owned_on(&tx, value).map(|(snapshot, _)| snapshot))
        .transpose()?;
    apply_on(tx, request, snapshot.as_ref())
}

pub(super) fn accept_team_review(
    store: &HostStore,
    item: &Item,
    command_id: String,
    feedback: String,
) -> Result<Item, String> {
    let request = Action {
        id: item.id.clone(),
        revision: item.revision,
        command_id,
        action: "accept".into(),
        note: Some(feedback),
        before_id: None,
        place: false,
        run_id: item.run_id.clone(),
        draft: None,
    };
    let db = store.connection()?;
    // The collaboration service already accepted this review. Apply its receipt
    // through the normal board transaction without attempting a local review.
    let tx = write_transaction(&db)?;
    apply_on(tx, &request, None).map(|(item, _)| item)
}

fn apply_on(tx: Transaction<'_>, request: &Action, snapshot: Option<&Value>) -> Result<(Item, Vec<StoredEvent>), String> {
    validate_action(request)?;
    if let Some(prior) = replay(&tx, request)? {
        return Ok((prior, vec![]));
    }
    let mut item = current(&tx, request)?;
    match request.action.as_str() {
        "link-session" => {
            if let Some(draft) = &request.draft {
                validate(draft)?;
                super::automation::validate_policy_references(&tx, &item.id, draft.automation.as_ref())?;
                item.draft = draft.clone();
            }
            super::connections::link_session_on(
                &tx, snapshot.ok_or("会话列表不可用，请刷新后重试")?, &mut item,
                request.note.as_deref().filter(|id| !id.is_empty()).ok_or("请选择要关联的会话")?,
            )?;
        }
        "clarify" if item.state == "pending" && item.recorded_stage.is_none() => {
            item.clarification_required = true;
            item.clarification_note = request.note.clone();
        }
        "ready" if item.state == "pending" && item.recorded_stage.is_none() => {
            if missing(&item) {
                return Err("请补充任务说明、执行器、项目和必填参数".into());
            }
            item.clarification_required = false;
            item.clarification_note = None;
        }
        "record-review" if item.state == "pending"
            && item.recorded_stage.as_deref() == Some("running")
            && item.management.archived_at.is_none() =>
        {
            let evidence = delivery_evidence(request.note.as_deref())?;
            record_progress(&mut item, "review", evidence);
        }
        "mark-review" | "mark-done" if item.stage.as_deref() == Some("ready")
            && item.state != "dismissed" && item.management.archived_at.is_none()
            && !is_active_on(&tx, &item)? =>
        {
            let stage = if request.action == "mark-review" { "review" } else { "done" };
            record_progress(&mut item, stage, request.note.as_deref().unwrap_or_default().trim());
            item.stage = Some(stage.into());
            item.management.error = None;
            item.management.resumed_approval = None;
        }
        "accept" if item.stage.as_deref() == Some("review") && !is_active_on(&tx, &item)? => {
            if item.recorded_stage.is_none() && request.run_id != item.run_id {
                return Err("执行轮次已更新，请重新查看交付后验收".into());
            }
            item.reviews.push(Review {
                id: request.command_id.clone(),
                run_id: item.run_id.clone(),
                verdict: "accept".into(),
                note: request.note.clone().unwrap_or_default(),
                at: host_store::now(),
            });
            if item.recorded_stage.is_some() {
                item.recorded_stage = Some("done".into())
            }
        }
        "reorder" => {}
        "stop" if item.state == "started" && !is_active_on(&tx, &item)? => {
            item.management.resumed_approval = None;
        }
        "delete" => {
            let mut events = vec![];
            if let Some(snapshot) = snapshot {
                if item.execution_linked {
                    if let Some(session) = item.session_id.as_deref().filter(|id|
                        snapshot["sessions"].as_array().is_some_and(|sessions| sessions.iter().any(|s| s["id"] == *id))) {
                        let committed = crate::host_sessions::commit_archival(&tx,
                            &format!("inbox.archive.{}", request.command_id), session, snapshot)?;
                        events.extend(committed.event);
                    }
                }
            }
            return Ok((delete_and_record(tx, request, item)?, events));
        }
        _ => return Err("任务状态已改变，此操作不可用".into()),
    }
    item.control_pending = None;
    let reorder = request.action == "reorder";
    let place = request.place && matches!(request.action.as_str(), "clarify" | "ready" | "accept" | "stop");
    let rebase = if reorder || place || matches!(request.action.as_str(), "mark-review" | "mark-done") {
        project_on(&tx, &mut item)?;
        reorder_on(&tx, &mut item, request.before_id.as_deref(), reorder)?
    } else {
        false
    };
    item.revision += 1;
    item.updated_at = host_store::now();
    write_on(&tx, &item)?;
    item = get_on(&tx, &item.id)?;
    item.order_rebased = rebase;
    receipt(&tx, request, &item)?;
    tx.commit().map_err(error)?;
    Ok((item, vec![]))
}
fn reorder_on(tx: &Transaction<'_>, item: &mut Item, before: Option<&str>, strict: bool) -> Result<bool, String> {
    if before == Some(item.id.as_str()) {
        return Ok(false);
    }
    let target = if let Some(id) = before {
        let exists = tx.query_row("SELECT EXISTS(SELECT 1 FROM task_inbox WHERE id=?1 AND state!='dismissed')",
            [id], |row| row.get::<_, bool>(0)).map_err(error)?;
        if exists && get_on(tx, id)?.stage == item.stage {
            Some(id)
        } else if strict {
            return Err("目标任务不在同一状态列".into());
        } else {
            // The board can advance while a transition is in flight. Keep the
            // committed transition and append if its original anchor moved.
            None
        }
    } else {
        None
    };
    if let Some(order) = drop_order(tx, &item.id, target)? {
        item.order = Some(order);
        return Ok(false);
    }
    // Older clients wrote dense ranks. Leave gaps when a drop runs out of room
    // and preserve the peer order and revisions during this one set-based write.
    tx.execute(
        "WITH ranks AS MATERIALIZED (
            SELECT id,row_number() OVER (ORDER BY COALESCE(json_extract(document,'$.order'),-created_at),id)*?2 AS position
            FROM task_inbox WHERE state!='dismissed' AND id!=?1
        )
        UPDATE task_inbox AS task SET document=json_set(task.document,'$.order',ranks.position)
        FROM ranks WHERE task.id=ranks.id",
        params![item.id, ORDER_STEP],
    ).map_err(error)?;
    item.order = Some(drop_order(tx, &item.id, target)?.ok_or("任务排序范围不可用")?);
    Ok(true)
}

const ORDER_STEP: i64 = 1024;
const JS_SAFE_ORDER: i64 = 9_007_199_254_740_991;

fn drop_order(db: &Connection, id: &str, before: Option<&str>) -> Result<Option<i64>, String> {
    let rank = "COALESCE(json_extract(document,'$.order'),-created_at)";
    let order = if let Some(before) = before {
        let right: i64 = db.query_row(
            &format!("SELECT {rank} FROM task_inbox WHERE id=?1"), [before], |row| row.get(0),
        ).map_err(error)?;
        let left: Option<i64> = db.query_row(
            &format!("SELECT {rank} FROM task_inbox WHERE {rank}<=?1 AND ({rank},id)<(?1,?2)
                AND id!=?3 AND state!='dismissed' ORDER BY {rank} DESC,id DESC LIMIT 1"),
            params![right,before,id], |row| row.get(0),
        ).optional().map_err(error)?;
        match left {
            None => right.checked_sub(ORDER_STEP),
            Some(left) => {
                let middle = left.midpoint(right);
                (middle > left && middle < right).then_some(middle)
            }
        }
    } else {
        let last: Option<i64> = db.query_row(
            &format!("SELECT {rank} FROM task_inbox WHERE id!=?1 AND state!='dismissed'
                ORDER BY {rank} DESC,id DESC LIMIT 1"),
            [id], |row| row.get(0),
        ).optional().map_err(error)?;
        match last {
            Some(last) => last.checked_add(ORDER_STEP),
            None => Some(0),
        }
    };
    Ok(order.filter(|order| (-JS_SAFE_ORDER..=JS_SAFE_ORDER).contains(order)))
}
pub(super) fn pause_for_control(
    store: &HostStore,
    request: &Action,
) -> Result<(Item, Vec<StoredEvent>), String> {
    validate_action(request)?;
    let db = store.connection()?;
    let tx = write_transaction(&db)?;
    if let Some(prior) = replay(&tx, request)? {
        return Ok((prior, vec![]));
    }
    let mut item = current(&tx, request)?;
    let hash = host_store::fingerprint(&json!(request));
    tx.execute("INSERT OR IGNORE INTO host_commands(command_id,session_id,kind,fingerprint,status,created_at,updated_at,result) VALUES(?1,?2,'task-inbox.control',?3,'accepted',?4,?4,?5)",params![request.command_id,item.session_id.as_deref().unwrap_or(&item.id),hash,host_store::now() as i64,control_result(request, &item).to_string()]).map_err(error)?;
    let matches:bool=tx.query_row("SELECT kind='task-inbox.control' AND fingerprint=?2 FROM host_commands WHERE command_id=?1",params![request.command_id,hash],|r|r.get(0)).map_err(error)?;
    if !matches {
        return Err("相同命令标识已用于不同操作".into());
    }
    item.control_pending = Some(request.command_id.clone());
    write_on(&tx, &item)?;
    if let Some(session) = item.session_id.as_deref() {
        tx.execute("INSERT INTO host_queue_sessions(session_id,paused,reason) VALUES(?1,1,'任务中心已停止执行') ON CONFLICT(session_id) DO UPDATE SET paused=1,reason=excluded.reason",[session]).map_err(error)?;
        // Not-yet-claimed turns are cancelled in the same transaction that
        // pauses dispatch. Already claimed turns are stopped and awaited below.
        let mut q = tx
            .prepare("SELECT message_id FROM host_queue WHERE session_id=?1 AND status='queued'")
            .map_err(error)?;
        let cancelled = q
            .query_map([session], |r| r.get::<_, String>(0))
            .map_err(error)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(error)?;
        drop(q);
        tx.execute("UPDATE host_queue_jobs SET state='cancelled' WHERE message_id IN (SELECT message_id FROM host_queue WHERE session_id=?1 AND status='queued')",[session]).map_err(error)?;
        tx.execute("UPDATE host_queue SET status='cancelled',revision=revision+1,updated_at=?2 WHERE session_id=?1 AND status='queued'",params![session,host_store::now() as i64]).map_err(error)?;
        let mut events = vec![crate::host_queue::event(
            &tx,
            &request.command_id,
            session,
            "queue.paused",
            json!({"paused":true,"reason":"任务中心已停止执行"}),
            host_store::now(),
        )?];
        for id in cancelled {
            if let Some(entry) = crate::host_queue::entry_query(&tx, &id)? {
                events.push(crate::host_queue::event(
                    &tx,
                    &request.command_id,
                    session,
                    "queue.updated",
                    json!({"entry":entry}),
                    host_store::now(),
                )?)
            }
        }
        tx.commit().map_err(error)?;
        return Ok((item, events));
    }
    tx.commit().map_err(error)?;
    Ok((item, vec![]))
}
pub(super) async fn stop_before_action(app: &Host, request: &Action) -> Result<(), String> {
    let store = app.store();
    let command = request.clone();
    let (item, events) = tokio::task::spawn_blocking(move || {
        pause_for_control(&store, &command)
    })
    .await
    .map_err(error)??;
    crate::host_execution::publish(app, events);
    item_changed(app, &item.id);
    let Some(session) = item.session_id else {
        return Ok(());
    };
    crate::host_queue_runtime::start(app.clone(), session.clone());
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(25);
    loop {
        let processes = app
            .runs()
            .lock()
            .await
            .values()
            .filter(|p| p.request.session_id == session)
            .cloned()
            .collect::<Vec<_>>();
        for process in processes {
            process.stop_and_wait().await?;
        }
        let store = app.store();
        let id = item.id.clone();
        let active = tokio::task::spawn_blocking(move || {
            let db = store.connection()?;
            let current = get_on(&db, &id)?;
            is_active_on(&db, &current)
        })
        .await
        .map_err(error)??;
        if !active {
            return Ok(());
        }
        if std::time::Instant::now() >= deadline {
            return Err("执行尚未确认停止，任务与执行记录已保留，请稍后重试".into());
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
}
pub(super) fn release_failed_control(store: &HostStore, request: &Action) -> Result<(), String> {
    let db = store.connection()?;
    let tx = write_transaction(&db)?;
    if let Ok(mut item) = get_on(&tx, &request.id) {
        if item.control_pending.as_deref() == Some(request.command_id.as_str()) {
            item.control_pending = None;
            write_on(&tx, &item)?;
            tx.execute("UPDATE host_commands SET status='failed',updated_at=?2 WHERE command_id=?1 AND kind='task-inbox.control'",params![request.command_id,host_store::now() as i64]).map_err(error)?;
        }
    }
    tx.commit().map_err(error)
}
pub async fn task_inbox_action(app: Host, request: Action) -> Result<Item, String> {
    if request.action == "delete" {
        let store = app.store();
        let copy = request.clone();
        if let Some(deleted) =
            tokio::task::spawn_blocking(move || delete_unlinked(&store, &copy))
                .await
                .map_err(error)??
        {
            changed(&app);
            return Ok(deleted);
        }
    }
    if request.action == "stop" {
        // Replays must not pause a newer run that followed the original command.
        let store = app.store();
        let copy = request.clone();
        if let Some(prior) =
            tokio::task::spawn_blocking(move || replay(&store.connection()?, &copy))
                .await
                .map_err(error)??
        {
            return Ok(prior);
        }
    }
    let controls_execution = ["stop", "delete"].contains(&request.action.as_str());
    let result = async {
        if controls_execution {
            stop_before_action(&app, &request).await?;
            if request.action == "delete" {
                super::automation::cleanup_before_delete(&app, &request).await?;
            }
        }
        let (file, store, save) = (app.workspace_file(), app.store(), app.save_mutex());
        let command = request.clone();
        tokio::task::spawn_blocking(move || {
            if !["rework", "delete", "link-session", "continue-session", "reassign-role"].contains(&command.action.as_str()) {
                return apply_latest(&store, &command, None);
            }
            let _lock = save.blocking_lock();
            if ["rework", "continue-session", "reassign-role"].contains(&command.action.as_str()) {
                return dispatch::followup(&store, &file, &command);
            }
            let snapshot = crate::host_snapshot::load_compact(&file, &store)?;
            apply_latest(&store, &command, Some(snapshot))
        }).await.map_err(error)?
    }.await;
    let item = match result {
        Ok(item) => item,
        Err(failure) => {
            if controls_execution {
                let store = app.store();
                let copy = request.clone();
                tokio::task::spawn_blocking(move || release_failed_control(&store, &copy))
                    .await
                    .map_err(error)??;
                item_changed(&app, &request.id);
            }
            return Err(failure);
        }
    };
    let schedules = ["rework", "continue-session", "reassign-role"].contains(&request.action.as_str());
    let changed_task = !schedules || !item.1.is_empty();
    crate::host_execution::publish(&app, item.1);
    if let Some(session) = item.0.session_id.as_ref().filter(|_| schedules) {
        crate::host_queue_runtime::start(app.clone(), session.clone());
    }
    if changed_task {
        if request.action == "delete" || item.0.order_rebased {
            changed(&app);
        } else {
            item_changed(&app, &item.0.id);
        }
    }
    Ok(item.0)
}
pub(super) fn delivery_evidence(evidence: Option<&str>) -> Result<&str, String> {
    evidence
        .filter(|text| !text.trim().is_empty() && text.len() <= 16000 && !text.contains('\0'))
        .ok_or_else(|| "登记交付需填写有效的结果说明与依据".into())
}

pub(super) fn record_progress(item: &mut Item, stage: &str, evidence: &str) {
    item.recorded_stage = Some(stage.into());
    item.recorded_evidence = (!evidence.is_empty()).then(|| evidence.into());
    item.clarification_required = false;
    if stage != "running" {
        item.reviews.push(Review {
            id: format!("record.{}", item.id),
            run_id: None,
            verdict: "record".into(),
            note: evidence.into(),
            at: host_store::now(),
        });
    }
}

pub(super) fn record(
    store: &HostStore,
    proposal: Proposal,
    stage: &str,
    evidence: &str,
) -> Result<Item, String> {
    if !["review", "done"].contains(&stage) {
        return Err("登记交付需填写有效的结果说明与依据".into());
    }
    let evidence = delivery_evidence(Some(evidence))?;
    let source = Source {
        kind: "manual".into(),
        id: "manual-record".into(),
        name: format!(
            "手动登记 · {}",
            if stage == "review" {
                "待审核"
            } else {
                "已完成"
            }
        ),
        event_id: proposal.idempotency_key.clone(),
        session_id: None,
        evidence: Some(evidence.into()),
    };
    let db = store.connection()?;
    let tx = write_transaction(&db)?;
    let mut item = submit_on(&tx, proposal, source)?;
    if item.recorded_stage.is_some() {
        return Ok(item);
    }
    record_progress(&mut item, stage, evidence);
    write_on(&tx, &item)?;
    item = get_on(&tx, &item.id)?;
    tx.commit().map_err(error)?;
    Ok(item)
}
pub async fn task_inbox_record(
    app: Host,
    proposal: Proposal,
    stage: String,
    evidence: String,
) -> Result<Item, String> {
    let store = app.store();
    let item =
        tokio::task::spawn_blocking(move || record(&store, proposal, &stage, &evidence))
            .await
            .map_err(error)??;
    changed(&app);
    Ok(item)
}

pub(super) fn command_replay(db: &Connection, request: &Action) -> Result<Option<Item>, String> {
    replay(db, request)
}
pub(super) fn command_current(db: &Connection, request: &Action) -> Result<Item, String> {
    validate_action(request)?;
    current(db, request)
}
pub(super) fn command_receipt(
    db: &Connection,
    request: &Action,
    item: &Item,
) -> Result<(), String> {
    receipt(db, request, item)
}
