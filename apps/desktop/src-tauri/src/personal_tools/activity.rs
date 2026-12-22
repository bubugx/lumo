use super::*;
use rusqlite::{params, Connection};

pub(super) fn tools() -> Vec<Value> {
    let mut props = page();
    props["sessionId"] = id();
    props["includeFinished"] = json!({"type":"boolean"});
    vec![spec("activity_list", "查询本机运行中、等批准、阻塞或排队的工作，以及最近状态转换。可按 sessionId 筛选，也可带上近期已结束工作。", props, &[], true)]
}

fn from_store(db: &Connection, args: &Value) -> Result<Value, String> {
    let session = args["sessionId"].as_str();
    let include_finished = args["includeFinished"] == true;
    let offset = args["offset"].as_i64().unwrap_or(0);
    let limit = args["limit"].as_i64().unwrap_or(20);
    const QUERY: &str = "WITH activity AS (
            SELECT command_id AS id,session_id,kind,status,created_at,updated_at
            FROM host_commands WHERE kind IN ('agent.run','team.start','execution.start')
            AND (?1 IS NULL OR session_id=?1)
            AND (status IN ('accepted','running') OR (?2 AND updated_at>=?3))
            UNION ALL
            SELECT message_id,session_id,'queue',status,created_at,updated_at
            FROM host_queue WHERE status='queued' AND (?1 IS NULL OR session_id=?1)
        )";
    let since = host_store::now().saturating_sub(7 * 86400000) as i64;
    let count: i64 = db
        .query_row(
            &format!("{QUERY} SELECT COUNT(*) FROM activity"),
            params![session, include_finished, since],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    let mut stmt = db
        .prepare(&format!(
            "{QUERY}
        SELECT id,session_id,kind,status,created_at,updated_at
        FROM activity ORDER BY updated_at DESC,id LIMIT ?4 OFFSET ?5"
        ))
        .map_err(|e| e.to_string())?;
    let mut rows = stmt
        .query(params![session, include_finished, since, limit, offset])
        .map_err(|e| e.to_string())?;
    let has_gateway: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='tool_gateway_calls')",
        [], |row|row.get(0)).map_err(|e|e.to_string())?;
    let mut items = vec![];
    while let Some(row) = rows.next().map_err(|e| e.to_string())? {
        let (id, session, kind, mut status, created, updated) = (|| {
            Ok::<_, rusqlite::Error>((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, i64>(4)?,
                row.get::<_, i64>(5)?,
            ))
        })()
        .map_err(|e| e.to_string())?;
        let mut waiting = Value::Null;
        if kind == "queue" {
            let pause: Option<String> = db
                .query_row(
                    "SELECT reason FROM host_queue_sessions WHERE session_id=?1 AND paused=1",
                    [&session],
                    |row| row.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?
                .flatten();
            waiting = json!(pause.unwrap_or_else(|| "等待宿主执行队列".into()));
        } else if status == "running" {
            let approval: Option<(Option<String>, bool)> = db
                .query_row(
                    "SELECT COALESCE(json_extract(a.data,'$.title'),json_extract(a.data,'$.tool')),
                        COALESCE(json_extract(a.data,'$.question'),0)
                 FROM host_events a WHERE a.command_id=?1 AND a.kind='agent.approval'
                 AND NOT EXISTS(SELECT 1 FROM host_events b WHERE b.command_id=a.command_id
                   AND b.kind='agent.approval_resolved' AND b.sequence>a.sequence
                   AND json_extract(b.data,'$.id')=json_extract(a.data,'$.id'))
                 ORDER BY a.sequence DESC LIMIT 1",
                    [&id],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            if let Some((tool, question)) = approval {
                status = "waiting".into();
                waiting = json!({"reason":if question {"question"}else{"approval"},"tool":tool});
            }
        }
        if kind == "team.start" && status == "running" {
            let team: Option<(String, Option<String>)> = db.query_row(
                "SELECT json_extract(document,'$.spec.team.status'),json_extract(document,'$.spec.team.detail')
                 FROM host_teams WHERE id=?1",[&id],|row|Ok((row.get(0)?,row.get(1)?)))
                .optional().map_err(|e|e.to_string())?;
            if let Some((state, detail)) = team.filter(|(state, _)| state != "active") {
                status = state;
                waiting = json!(detail);
            }
        }
        if kind == "execution.start" && status == "running" {
            let goal: Option<(String, Option<String>)> = db.query_row(
                "SELECT json_extract(document,'$.spec.execution.status'),json_extract(document,'$.spec.execution.detail')
                 FROM host_executions WHERE id=?1",[&id],|row|Ok((row.get(0)?,row.get(1)?)))
                .optional().map_err(|e|e.to_string())?;
            if let Some((state, detail)) = goal.filter(|(state, _)| state != "active") {
                status = state;
                waiting = json!(detail);
            }
        }
        let mut tools = vec![];
        if kind == "agent.run" && has_gateway && matches!(status.as_str(), "running" | "waiting") {
            let mut pending = db.prepare(
                "SELECT module,tool,started FROM tool_gateway_calls WHERE session=?1 AND state='running'
                 AND started>=?2 AND tool!='activity_list' ORDER BY started DESC LIMIT 8"
            ).map_err(|e|e.to_string())?;
            tools = pending.query_map(params![session,created],|r| Ok(json!({
                "module":r.get::<_,String>(0)?,"tool":r.get::<_,String>(1)?,"startedAt":r.get::<_,i64>(2)?
            }))).map_err(|e|e.to_string())?.collect::<Result<Vec<_>,_>>().map_err(|e|e.to_string())?;
        }
        let mut events = db.prepare("SELECT kind,at FROM host_events WHERE command_id=?1
             AND (kind IN ('agent.approval','agent.approval_resolved','agent.done','team.state','execution.state') OR kind LIKE 'command.%')
             ORDER BY sequence DESC LIMIT 5").map_err(|e| e.to_string())?;
        let transitions = events
            .query_map([&id], |row| {
                Ok(json!({
                    "kind":row.get::<_,String>(0)?,"at":row.get::<_,i64>(1)?
                }))
            })
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        items.push(json!({"id":id,"sessionId":session,"kind":kind,"status":status,"waiting":waiting,
            "createdAt":created,"updatedAt":updated,"transitions":transitions,"pendingTools":tools}));
    }
    Ok(json!({"items":items,"total":count}))
}

pub(super) async fn dispatch(context: &Context, args: &Value) -> Result<Value, String> {
    let store = context.app.state::<Hub>().host.clone();
    let input = args.clone();
    tauri::async_runtime::spawn_blocking(move || from_store(&store.connection()?, &input))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn shows_approvals_queue_reason_and_recent_transitions() {
        let root = std::env::temp_dir().join(format!("lumo-activity-{}", uuid::Uuid::new_v4()));
        let store = host_store::HostStore::open(&root).unwrap();
        crate::host_queue::schema(&store).unwrap();
        store
            .claim("run", "session", "agent.run", &json!({}))
            .unwrap();
        store.transition("run", "running", &Value::Null).unwrap();
        store
            .append(
                "run",
                "agent.approval",
                &json!({"id":"approval","title":"测试调用","question":false}),
            )
            .unwrap();
        let db = store.connection().unwrap();
        db.execute("INSERT INTO host_queue(message_id,session_id,revision,status,message,created_at,updated_at)
            VALUES('queued','session',1,'queued','{}',1,2)",[]).unwrap();
        db.execute("INSERT INTO host_queue_sessions(session_id,paused,reason) VALUES('session',1,'等待人工恢复')",[]).unwrap();
        let page = from_store(&db, &json!({"sessionId":"session","limit":2})).unwrap();
        assert_eq!(page["total"], 2);
        assert_eq!(page["items"][0]["waiting"]["tool"], "测试调用");
        assert_eq!(page["items"][0]["transitions"][0]["kind"], "agent.approval");
        assert_eq!(page["items"][1]["waiting"], "等待人工恢复");
        assert_eq!(from_store(&db, &json!({"offset":30})).unwrap()["total"], 2);
        store
            .append("run", "agent.approval_resolved", &json!({"id":"approval"}))
            .unwrap();
        assert_eq!(
            from_store(&db, &json!({})).unwrap()["items"][0]["status"],
            "running"
        );
        drop(db);
        drop(store);
        std::fs::remove_dir_all(root).unwrap();
    }
}
