use super::*;
use crate::host_store::StoredEvent;

fn message(id: &str, text: &str, reply_to: &Value, at: u64) -> Value {
    json!({
        "id":id,"role":"assistant","name":"Lumo","time":at,"status":"completed",
        "lumoProgress":true,"lumoReplyTo":reply_to,
        "blocks":[{"id":format!("{id}-text"),"type":"text","text":text}]
    })
}

fn already_posted(db: &rusqlite::Connection, id: &str) -> Result<bool, String> {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM host_commands WHERE command_id=?1 AND kind='lumo.message')",
        [id],
        |row| row.get(0),
    )
    .map_err(error)
}

pub(super) fn post(
    store: &HostStore,
    snapshot: &Value,
    run: &crate::types::RunRequest,
    args: &Value,
) -> Result<(Value, Option<StoredEvent>), String> {
    let parent = owner(snapshot, &run.session_id)?;
    if parent["kind"] != "lumo" {
        return Err("请在 Lumo 管家会话中发送进度消息".into());
    }
    let text = args["text"].as_str().unwrap_or("").trim();
    if text.is_empty() {
        return Err("请填写需要同步的进展或问题".into());
    }
    let related = args["relatedMessageId"].as_str();
    if related.is_some_and(|id| {
        !parent["messages"]
            .as_array()
            .into_iter()
            .flatten()
            .any(|m| {
                m["id"] == id
                    && (m["role"] == "assistant"
                        || (m["role"] == "user" && m["lumoGoalId"].is_null()))
            })
    }) {
        return Err("关联消息不属于当前管家会话".into());
    }
    let db = store.connection()?;
    let tx = write_transaction(&db)?;
    let goal = runtime::run_goal(&tx, &run.run_id)?;
    let state = runtime::load(&tx, &goal)?;
    if state["state"] != "active" || state["sessionId"] != run.session_id {
        return Err("管家目标已结束或不属于当前会话".into());
    }
    let reply = run
        .logical_turn
        .as_ref()
        .map(|turn| json!(turn.user_message_id));
    let reply = reply
        .as_ref()
        .filter(|id| {
            id.as_str()
                .is_some_and(|id| !id.starts_with("lumo-result-"))
        })
        .unwrap_or(&state["rootMessageId"]);
    let id = format!(
        "lumo-update-{}",
        host_store::fingerprint(&json!([run.run_id, args["requestId"]]))
    );
    let mut row = message(&id, text, reply, host_store::now());
    if let Some(related) = related {
        row["lumoRelatedMessageId"] = json!(related);
    }
    // A caller may retry across MCP connections. Bind the command to its content and original time.
    if let Some(at) = tx
        .query_row(
            "SELECT created_at FROM host_commands WHERE command_id=?1 AND kind='lumo.message'",
            [&id],
            |row| row.get::<_, i64>(0),
        )
        .optional()
        .map_err(error)?
    {
        row["time"] = json!(at);
    }
    let publication =
        crate::host_sessions::commit_lumo_message(&tx, &run.session_id, snapshot, row)?;
    tx.commit().map_err(error)?;
    Ok((
        json!({"messageId":id,"sessionId":run.session_id}),
        publication.event,
    ))
}

fn from_work(
    db: &rusqlite::Connection,
    goal: &Value,
    work: &Value,
) -> Result<Option<Value>, String> {
    if work["archived"] == true || work["status"] == "deleted" {
        return Ok(None);
    }
    let status = work["status"].as_str().unwrap_or("");
    let stage = work["stage"].as_str().unwrap_or("");
    let waiting = work["waiting"].as_str().unwrap_or("");
    // The parent summarizes terminal receipts after its children settle.
    // Publish a standalone notice only when the user can unblock the run.
    let (state, body, action) = match (status, stage, waiting) {
        ("approval", _, "question") => ("question", "有个问题需要你回答。", "查看问题"),
        ("approval", _, "permission") => ("permission", "在等你授权。", "查看请求"),
        ("approval", _, _) => ("approval", "需要你确认才能继续。", "查看详情"),
        (_, "clarify", _) => ("clarify", "我还需要一点信息。", "去补充"),
        _ => return Ok(None),
    };
    let run = work["runId"].as_str().unwrap_or("");
    let approval = if status == "approval" && !run.is_empty() {
        db.query_row(
            "SELECT sequence FROM host_events WHERE command_id=?1 AND kind='agent.approval' ORDER BY sequence DESC LIMIT 1",
            [run], |row| row.get::<_, i64>(0),
        ).optional().map_err(error)?
    } else {
        None
    };
    let id = format!(
        "lumo-progress-{}",
        host_store::fingerprint(&json!([
            goal["sessionId"],
            work["id"],
            run,
            state,
            approval
        ]))
    );
    let title = work["title"].as_str().unwrap_or("已安排的工作");
    let title = title.replace(['\r', '\n'], " ");
    let mut text = format!("「{title}」{body}");
    if let Some(url) = links::work_url(work) {
        text.push_str(&format!(" [{action}]({url})"));
    }
    let mut row = message(&id, &text, &goal["rootMessageId"], host_store::now());
    row["lumoWorkIds"] = json!([work["id"]]);
    Ok(Some(row))
}

pub(super) fn pending(
    db: &rusqlite::Connection,
    store: &HostStore,
    parent: &str,
    goal: &Value,
) -> Result<Vec<Value>, String> {
    let mut query = db
        .prepare(
            "SELECT task_id FROM lumo_steps WHERE goal_id=?1
         UNION SELECT work_id FROM lumo_followups WHERE goal_id=?1 AND parent_id=?2",
        )
        .map_err(error)?;
    let ids = query
        .query_map(params![goal["id"].as_str(), parent], |row| {
            row.get::<_, String>(0)
        })
        .map_err(error)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(error)?;
    let mut updates = Vec::new();
    for id in ids {
        let work = work_result(store, parent, &id, false)?;
        let run = work["runId"].as_str();
        let needs_clarification =
            run.is_none() && work["status"] == "pending" && work["stage"] == "clarify";
        if !needs_clarification
            && !runtime::tracked_work_run_on(db, goal["id"].as_str().unwrap_or_default(), &id, run)?
        {
            continue;
        }
        if let Some(update) = from_work(db, goal, &work)? {
            if !already_posted(db, update["id"].as_str().unwrap())? {
                updates.push(update);
            }
        }
    }
    Ok(updates)
}

fn commit_pending(
    tx: &rusqlite::Transaction<'_>,
    snapshot: &mut Value,
    parent: &str,
    updates: Vec<Value>,
) -> Result<Vec<StoredEvent>, String> {
    let mut events = Vec::new();
    for message in updates {
        let publication = crate::host_sessions::commit_lumo_message(tx, parent, snapshot, message)?;
        snapshot["hostSessionRevision"] = json!(publication.publication.revision);
        events.extend(publication.event);
    }
    Ok(events)
}

pub(super) async fn sync(app: &Host, parent: &str, goal: &Value) -> Result<(), String> {
    let app2 = app.clone();
    let parent = parent.to_owned();
    let goal = goal.clone();
    let events = tokio::task::spawn_blocking(move || {
        let (file, store, save) = (app2.workspace_file(), app2.store(), app2.save_mutex());
        let db = store.connection()?;
        if pending(&db, &store, &parent, &goal)?.is_empty() {
            return Ok(vec![]);
        }
        let _save = save.blocking_lock();
        let mut snapshot = crate::host_snapshot::load_compact(&file, &store)?;
        if owner(&snapshot, &parent).is_err() {
            return Ok(vec![]);
        }
        let tx = write_transaction(&db)?;
        if runtime::load(&tx, goal["id"].as_str().unwrap())?["state"] != "active" {
            return Ok(vec![]);
        }
        let updates = pending(&tx, &store, &parent, &goal)?;
        let events = commit_pending(&tx, &mut snapshot, &parent, updates)?;
        tx.commit().map_err(error)?;
        Ok::<_, String>(events)
    })
    .await
    .map_err(error)??;
    crate::host_execution::publish(app, events);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn attention_notice_links_to_the_work_and_preserves_the_discussion_reference() {
        let db = rusqlite::Connection::open_in_memory().unwrap();
        let goal = json!({"sessionId":"concierge","rootMessageId":"request"});
        let work = json!({"id":"qa/12","kind":"task","status":"approval","waiting":"permission","title":"筛选验收"});
        let notice = from_work(&db, &goal, &work).unwrap().unwrap();
        assert_eq!(notice["lumoReplyTo"], "request");
        assert_eq!(notice["lumoWorkIds"], json!(["qa/12"]));
        assert_eq!(
            notice["blocks"][0]["text"],
            "「筛选验收」在等你授权。 [查看请求](lumo://open/task/qa%2F12)"
        );
    }

    #[test]
    fn routine_work_states_do_not_publish_standalone_notices() {
        let db = rusqlite::Connection::open_in_memory().unwrap();
        let goal = json!({"sessionId":"concierge","rootMessageId":"request"});
        for (status, stage) in [
            ("running", "running"),
            ("succeeded", "review"),
            ("completed", "done"),
        ] {
            let work =
                json!({"id":"task","kind":"task","status":status,"stage":stage,"title":"验收"});
            assert!(from_work(&db, &goal, &work).unwrap().is_none());
        }
    }
}
