//! Durable queue mutations. Dispatch belongs to the host scheduler: changing a
//! row's status alone is deliberately not exposed as an execution operation.
use crate::{
    host_execution,
    host_store::{fingerprint, HostStore, StoredEvent},
};
use rusqlite::{params, OptionalExtension, Transaction, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::time::{SystemTime, UNIX_EPOCH};
#[cfg(feature = "desktop")]
use tauri::{AppHandle, State};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct QueueEntry {
    pub message_id: String,
    pub session_id: String,
    pub revision: u64,
    pub ordinal: u64,
    pub status: String,
    pub message: Value,
    pub created_at: u64,
    pub updated_at: u64,
    #[serde(default)]
    pub preparing: bool,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QueueEditSource {
    pub entry: QueueEntry,
    pub content_version: String,
}
pub(crate) fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
pub(crate) fn database(error: impl std::fmt::Display) -> String {
    format!("本机消息队列存储失败：{error}")
}
pub(crate) fn valid(value: &str, label: &str) -> Result<(), String> {
    if value.trim().is_empty() || value.len() > 200 || value.chars().any(char::is_control) {
        return Err(format!("{label}无效"));
    }
    Ok(())
}

/// A queue turn can start before its renderer projection is saved. Bind the
/// persisted source to the same message, session and semantic turn digest.
pub(crate) fn logical_user(
    db: &rusqlite::Connection,
    request: &crate::types::RunRequest,
) -> Result<Option<Value>, String> {
    let Some(reference) = &request.logical_turn else {
        return Ok(None);
    };
    let exists: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='host_queue')",
            [],
            |row| row.get(0),
        )
        .map_err(database)?;
    if !exists {
        return Ok(None);
    }
    let raw: Option<String> = db
        .query_row(
            "SELECT message FROM host_queue WHERE message_id=?1 AND session_id=?2",
            params![reference.user_message_id, request.session_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(database)?;
    let Some(raw) = raw else {
        return Ok(None);
    };
    let message: Value = serde_json::from_str(&raw).map_err(database)?;
    if fingerprint(&crate::checkpoints::turns::semantic(&message)?) != reference.user_digest {
        return Err("当前队列消息与执行来源摘要不一致".into());
    }
    Ok(Some(message))
}

fn validate_message(message: &Value, message_id: &str) -> Result<(), String> {
    valid(message_id, "队列消息标识")?;
    if message["id"].as_str() != Some(message_id)
        || message["role"] != "user"
        || message.to_string().len() > 4 * 1024 * 1024
    {
        return Err("队列消息标识、角色或内容大小无效".into());
    }
    let blocks = message["blocks"].as_array().ok_or("队列消息正文无效")?;
    if blocks
        .iter()
        .any(|b| b["type"] != "text" || b["text"].as_str().is_none())
    {
        return Err("队列消息只能包含用户文本和附件".into());
    }
    let attachments = match message.get("attachments") {
        None | Some(Value::Null) => vec![],
        Some(Value::Array(values)) => values
            .iter()
            .map(|v| {
                let attachment = serde_json::from_value::<crate::types::Attachment>(v.clone())
                    .map_err(|_| "队列附件无效")?;
                valid(&attachment.id, "附件标识")?;
                if attachment.path.is_empty() || attachment.name.is_empty() {
                    return Err("队列附件路径或名称无效".to_string());
                }
                Ok(attachment)
            })
            .collect::<Result<Vec<_>, String>>()?,
        _ => return Err("队列附件列表无效".into()),
    };
    if !blocks
        .iter()
        .any(|b| b["text"].as_str().is_some_and(|s| !s.trim().is_empty()))
        && attachments.is_empty()
    {
        return Err("待执行消息不能为空".into());
    }
    Ok(())
}
const COLUMNS: &str =
    "message_id,session_id,revision,status,message,created_at,updated_at,position, (json_extract(message,'$.queuePreparation') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM host_queue_jobs WHERE host_queue_jobs.message_id=host_queue.message_id))";
fn entry_from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<QueueEntry> {
    let raw: String = row.get(4)?;
    Ok(QueueEntry {
        message_id: row.get(0)?,
        session_id: row.get(1)?,
        revision: row.get::<_, i64>(2)? as u64,
        ordinal: row.get::<_, i64>(7)? as u64,
        status: row.get(3)?,
        message: serde_json::from_str(&raw).map_err(|e| {
            rusqlite::Error::FromSqlConversionFailure(4, rusqlite::types::Type::Text, Box::new(e))
        })?,
        created_at: row.get::<_, i64>(5)? as u64,
        updated_at: row.get::<_, i64>(6)? as u64,
        preparing: row.get(8)?,
    })
}
pub(crate) fn entry_query(tx: &Transaction<'_>, id: &str) -> Result<Option<QueueEntry>, String> {
    tx.query_row(
        &format!("SELECT {COLUMNS} FROM host_queue WHERE message_id=?1"),
        [id],
        entry_from_row,
    )
    .optional()
    .map_err(database)
}
pub fn schema(store: &HostStore) -> Result<(), String> {
    const TABLE: &str = "CREATE TABLE IF NOT EXISTS host_queue(
        position INTEGER PRIMARY KEY AUTOINCREMENT,message_id TEXT NOT NULL UNIQUE,
        session_id TEXT NOT NULL,revision INTEGER NOT NULL CHECK(revision>=0),
        status TEXT NOT NULL,message TEXT NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL);";
    let mut db = store.connection()?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(database)?;
    tx.execute_batch(TABLE).map_err(database)?;
    let position: i64 = tx
        .query_row(
            "SELECT COUNT(*) FROM pragma_table_info('host_queue') WHERE name='position'",
            [],
            |r| r.get(0),
        )
        .map_err(database)?;
    if position == 0 {
        // Preserve order from the early schema. Explicit sequence IDs also
        // remain stable through VACUUM and removal of other queue entries.
        tx.execute_batch("ALTER TABLE host_queue RENAME TO host_queue_v0;")
            .map_err(database)?;
        tx.execute_batch(TABLE).map_err(database)?;
        tx.execute_batch("INSERT INTO host_queue(message_id,session_id,revision,status,message,created_at,updated_at)
            SELECT message_id,session_id,revision,status,message,created_at,updated_at FROM host_queue_v0 ORDER BY rowid;
            DROP TABLE host_queue_v0;").map_err(database)?;
    }
    tx.execute_batch(
        "CREATE INDEX IF NOT EXISTS host_queue_session ON host_queue(session_id,status);
         CREATE INDEX IF NOT EXISTS host_queue_history ON host_queue(session_id,position);",
    )
    .map_err(database)?;
    tx.execute_batch("CREATE TABLE IF NOT EXISTS host_queue_jobs(
        message_id TEXT PRIMARY KEY REFERENCES host_queue(message_id),document TEXT NOT NULL,
        state TEXT NOT NULL DEFAULT 'pending',run_id TEXT,lease_until INTEGER NOT NULL DEFAULT 0,
        dispatch_sequence INTEGER NOT NULL DEFAULT 0,priority INTEGER NOT NULL DEFAULT 0,
        lease_owner TEXT,baseline TEXT,outcome TEXT);
        CREATE INDEX IF NOT EXISTS host_queue_jobs_run ON host_queue_jobs(run_id);
        CREATE TABLE IF NOT EXISTS host_queue_sessions(session_id TEXT PRIMARY KEY,paused INTEGER NOT NULL DEFAULT 0,reason TEXT);
        CREATE TABLE IF NOT EXISTS host_queue_imports(session_id TEXT NOT NULL,message_id TEXT NOT NULL,migration_version INTEGER NOT NULL,message TEXT NOT NULL,position INTEGER NOT NULL,created_at INTEGER NOT NULL,PRIMARY KEY(session_id,message_id,migration_version));").map_err(database)?;
    tx.commit().map_err(database)?;
    crate::host_authority::schema(store)
}
pub fn list(store: &HostStore, session: Option<&str>) -> Result<Vec<QueueEntry>, String> {
    let db = store.connection()?;
    // The sequence follows transaction order, even when clocks coincide or move
    // backwards. Message IDs and wall-clock time are not FIFO order keys.
    let mut q=db.prepare(&format!("SELECT {COLUMNS} FROM host_queue WHERE status='queued' AND (?1 IS NULL OR session_id=?1) ORDER BY position")).map_err(database)?;
    let result = q
        .query_map([session], entry_from_row)
        .map_err(database)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(database);
    result
}
pub(crate) fn event(
    tx: &Transaction<'_>,
    command: &str,
    session: &str,
    kind: &str,
    data: Value,
    time: u64,
) -> Result<StoredEvent, String> {
    tx.execute(
        "INSERT INTO host_events(command_id,session_id,kind,data,at) VALUES(?1,?2,?3,?4,?5)",
        params![command, session, kind, data.to_string(), time as i64],
    )
    .map_err(database)?;
    Ok(StoredEvent {
        sequence: tx.last_insert_rowid() as u64,
        command_id: command.into(),
        session_id: session.into(),
        kind: kind.into(),
        data,
        at: time,
    })
}
#[derive(Serialize)]
#[serde(tag = "operation", rename_all = "camelCase")]
pub(crate) enum Mutation {
    Enqueue {
        message: Value,
    },
    Schedule {
        message: Value,
        spec: crate::host_queue_runtime::PreparedTurn,
    },
    Edit {
        message_id: String,
        revision: u64,
        #[serde(skip_serializing_if = "Option::is_none")]
        content_version: Option<String>,
        text: String,
        spec: Option<crate::host_queue_runtime::PreparedTurn>,
    },
    Remove {
        message_id: String,
        revision: u64,
    },
    Take {
        message_id: String,
    },
}
impl Mutation {
    fn kind(&self) -> &'static str {
        match self {
            Self::Enqueue { .. } => "queue.enqueue",
            Self::Schedule { .. } => "queue.schedule",
            Self::Edit { .. } => "queue.edit",
            Self::Remove { .. } => "queue.remove",
            Self::Take { .. } => "queue.take",
        }
    }
    fn id(&self) -> Result<&str, String> {
        match self {
            Self::Enqueue { message } | Self::Schedule { message, .. } => message["id"]
                .as_str()
                .ok_or_else(|| "队列消息缺少标识".into()),
            Self::Edit { message_id, .. }
            | Self::Remove { message_id, .. }
            | Self::Take { message_id } => Ok(message_id),
        }
    }
}
pub(crate) fn mutate(
    store: &HostStore,
    command: &str,
    session: &str,
    mutation: Mutation,
) -> Result<(QueueEntry, Vec<StoredEvent>), String> {
    let mut db = store.connection()?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(database)?;
    let result = mutate_on(&tx, command, session, mutation)?;
    tx.commit().map_err(database)?;
    Ok(result)
}

/// The caller can bind authorization/admission to the same transaction. No
/// process starts here; live delivery and scheduler wake-up follow commit.
pub(crate) fn mutate_on(
    tx: &Transaction<'_>,
    command: &str,
    session: &str,
    mutation: Mutation,
) -> Result<(QueueEntry, Vec<StoredEvent>), String> {
    valid(command, "队列命令标识")?;
    valid(session, "会话标识")?;
    let id = mutation.id()?;
    valid(id, "队列消息标识")?;
    if let Mutation::Enqueue { message } | Mutation::Schedule { message, .. } = &mutation {
        validate_message(message, id)?;
    }
    if let Mutation::Schedule { spec, .. } = &mutation {
        spec.validate(session)?;
        if spec
            .request
            .logical_turn
            .as_ref()
            .is_some_and(|r| r.user_message_id != id)
        {
            return Err("队列执行配置不属于当前用户消息".into());
        }
    }
    if let Mutation::Edit {
        spec: Some(spec), ..
    } = &mutation
    {
        spec.validate(session)?;
        if spec
            .request
            .logical_turn
            .as_ref()
            .is_some_and(|r| r.user_message_id != id)
        {
            return Err("队列执行配置不属于当前用户消息".into());
        }
    }
    if let Mutation::Edit { text, .. } = &mutation {
        if text.len() > 4 * 1024 * 1024 {
            return Err("待执行文本过大".into());
        }
    }
    crate::host_store::ensure_dispatch_open(&tx, session)?;
    let kind = mutation.kind();
    let hash = fingerprint(&json!({"sessionId":session,"mutation":mutation}));
    let previous:Option<(String,String,String,String,String)>=tx.query_row("SELECT session_id,kind,fingerprint,status,result FROM host_commands WHERE command_id=?1",[command],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?))).optional().map_err(database)?;
    if let Some((old_session, old_kind, old_hash, status, result)) = previous {
        if old_session != session || old_kind != kind || old_hash != hash {
            return Err("该队列命令 ID 已用于不同内容，请重新生成命令标识".into());
        }
        if status != "succeeded" {
            return Err("队列命令回执异常，请重新读取队列后重试".into());
        }
        return Ok((serde_json::from_str(&result).map_err(database)?, vec![]));
    }
    let before = entry_query(&tx, id)?;
    let time = now();
    let (message, status, revision, event_kind) = match &mutation {
        Mutation::Enqueue { message } | Mutation::Schedule { message, .. } => {
            if let Some(entry) = &before {
                if entry.session_id != session {
                    return Err("队列消息不属于当前会话".into());
                }
                if entry.status != "queued" || entry.message != *message {
                    return Err("该消息已经加入队列或已处理，请重新读取队列".into());
                }
                (message.clone(), "queued", entry.revision, None)
            } else {
                (message.clone(), "queued", 0, Some("queue.enqueued"))
            }
        }
        Mutation::Edit { .. } | Mutation::Remove { .. } | Mutation::Take { .. } => {
            let entry = before.as_ref().ok_or("队列消息不存在")?;
            if entry.session_id != session {
                return Err("队列消息不属于当前会话".into());
            }
            if entry.status != "queued" {
                return Err("消息已开始执行或已移除，无法修改".into());
            }
            if let Mutation::Edit {
                text,
                revision,
                content_version,
                ..
            } = &mutation
            {
                // Preparation and reordering can advance the queue revision without editing the message.
                let unchanged = match content_version {
                    Some(version) => *version == fingerprint(&entry.message),
                    None => entry.revision == *revision,
                };
                if !unchanged {
                    return Err("任务正文已被更新，请核对最新内容后再编辑".into());
                }
                let mut message = entry.message.clone();
                if message["pluginPush"].is_object() {
                    return Err("插件事件保留原始内容，可以从队列移除".into());
                }
                let mut blocks = vec![json!({"id":uuid::Uuid::new_v4().to_string(),"type":"text","text":text})];
                blocks.extend(message["blocks"].as_array().into_iter().flatten()
                    .filter(|block| block["textReference"].is_object()).cloned());
                message["blocks"] = Value::Array(blocks);
                validate_message(&message, id)?;
                (message, "queued", entry.revision + 1, Some("queue.updated"))
            } else {
                if let Mutation::Remove { revision, .. } = &mutation {
                    if entry.revision != *revision {
                        return Err("队列消息已被其他窗口修改，请重新打开后操作".into());
                    }
                } else {
                    if entry.message["pluginPush"].is_object() {
                        return Err("插件事件保留原始内容，可以从队列移除".into());
                    }
                    let leased: bool = tx
                        .query_row(
                            "SELECT EXISTS(SELECT 1 FROM host_queue_jobs WHERE message_id=?1 AND lease_until>?2)",
                            params![id, time as i64],
                            |r| r.get(0),
                        )
                        .map_err(database)?;
                    if leased {
                        return Err("其他窗口正在编辑此任务".into());
                    }
                }
                (
                    entry.message.clone(),
                    "removed",
                    entry.revision + 1,
                    Some("queue.removed"),
                )
            }
        }
    };
    tx.execute("INSERT INTO host_commands(command_id,session_id,kind,fingerprint,status,created_at,updated_at) VALUES(?1,?2,?3,?4,'accepted',?5,?5)",params![command,session,kind,hash,time as i64]).map_err(database)?;
    let mut records = vec![event(
        &tx,
        command,
        session,
        "command.accepted",
        json!({"kind":kind}),
        time,
    )?];
    if before.is_none() {
        if message["pluginPush"]["mode"] != "wake" {
            let cleared = tx.execute(
                "UPDATE host_queue_sessions SET paused=0,reason=NULL WHERE session_id=?1
              AND NOT EXISTS(SELECT 1 FROM host_queue WHERE session_id=?1 AND status IN ('queued','running'))",
                [session],
            ).map_err(database)?;
            if cleared > 0 {
                records.push(event(&tx, command, session, "queue.resumed", json!({"paused":false}), time)?);
            }
        }
        tx.execute("INSERT INTO host_queue(message_id,session_id,revision,status,message,created_at,updated_at) VALUES(?1,?2,?3,?4,?5,?6,?6)",params![id,session,revision as i64,status,message.to_string(),time as i64]).map_err(database)?;
    } else if event_kind.is_some() {
        tx.execute("UPDATE host_queue SET revision=?2,status=?3,message=?4,updated_at=?5 WHERE message_id=?1",params![id,revision as i64,status,message.to_string(),time as i64]).map_err(database)?;
    }
    if let Mutation::Schedule { spec, .. } = &mutation {
        let previous: Option<String> = tx
            .query_row(
                "SELECT document FROM host_queue_jobs WHERE message_id=?1",
                [id],
                |r| r.get(0),
            )
            .optional()
            .map_err(database)?;
        let document = serde_json::to_string(spec).map_err(database)?;
        if previous.as_ref().is_some_and(|old| old != &document) {
            return Err("此队列消息已有执行配置，请使用编辑操作修改".into());
        }
        if previous.is_none() {
            if before.as_ref().is_some_and(|entry| entry.preparing) {
                tx.execute("UPDATE host_queue SET revision=revision+1, updated_at=?2 WHERE message_id=?1", params![id,time as i64]).map_err(database)?;
            }
            let used: bool = tx.query_row("SELECT EXISTS(SELECT 1 FROM host_commands WHERE command_id=?1) OR EXISTS(SELECT 1 FROM host_queue_jobs WHERE json_extract(document,'$.request.runId')=?1)",[&spec.request.run_id],|r|r.get(0)).map_err(database)?;
            if used {
                return Err("此运行标识已存在，请重新准备任务".into());
            }
            tx.execute(
                "INSERT INTO host_queue_jobs(message_id,document,priority) VALUES(?1,?2,?3)",
                params![id, document, i64::from(spec.immediate)],
            )
            .map_err(database)?;
        }
        tx.execute("INSERT INTO host_queue_sessions(session_id,paused) VALUES(?1,0) ON CONFLICT(session_id) DO NOTHING",[session]).map_err(database)?;
        if spec.immediate && previous.is_none() {
            tx.execute("UPDATE host_queue_sessions SET paused=0,reason=NULL WHERE session_id=?1",[session]).map_err(database)?;
            records.push(event(&tx, command, session, "queue.resumed", json!({"paused":false}), time)?);
        }
        if spec.require_confirmation && previous.is_none() {
            tx.execute("INSERT INTO host_queue_imports(session_id,message_id,migration_version,message,position,created_at) SELECT session_id,message_id,1,message,position,created_at FROM host_queue WHERE message_id=?1 ON CONFLICT DO NOTHING",[id]).map_err(database)?;
            let reason = "旧版待执行任务已迁移并保留，请确认后点击发送继续";
            tx.execute(
                "UPDATE host_queue_sessions SET paused=1,reason=?2 WHERE session_id=?1",
                params![session, reason],
            )
            .map_err(database)?;
            records.push(event(
                &tx,
                command,
                session,
                "queue.paused",
                json!({"reason":reason}),
                time,
            )?);
        }
    }
    if let Mutation::Edit { spec, .. } = &mutation {
        let scheduled: Option<String> = tx
            .query_row(
                "SELECT document FROM host_queue_jobs WHERE message_id=?1",
                [id],
                |r| r.get(0),
            )
            .optional()
            .map_err(database)?;
        let preparing = before.as_ref().is_some_and(|entry| entry.preparing);
        if scheduled.is_some() || (preparing && spec.is_some()) {
            let mut spec = spec
                .clone()
                .ok_or("此消息已由宿主管理，需要同时更新执行配置")?;
            if let Some(document) = &scheduled {
                // Editing the message keeps the dispatch policy already committed by the host.
                let previous: crate::host_queue_runtime::PreparedTurn =
                    serde_json::from_str(document).map_err(database)?;
                spec.immediate = previous.immediate;
                spec.allow_failure = previous.allow_failure;
            }
            let used:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM host_commands WHERE command_id=?1) OR EXISTS(SELECT 1 FROM host_queue_jobs WHERE message_id<>?2 AND json_extract(document,'$.request.runId')=?1)",params![spec.request.run_id,id],|r|r.get(0)).map_err(database)?;
            if used {
                return Err("此运行标识已存在，请重新准备任务".into());
            }
            let changed = tx
                .execute(
                    "INSERT INTO host_queue_jobs(message_id,document,priority) VALUES(?1,?2,?3)
                    ON CONFLICT(message_id) DO UPDATE SET document=excluded.document WHERE state='pending'",
                    params![id, serde_json::to_string(&spec).map_err(database)?, i64::from(spec.immediate)],
                )
                .map_err(database)?;
            if changed != 1 {
                return Err("任务已开始执行，无法修改".into());
            }
            if scheduled.is_none() {
                tx.execute(
                    "INSERT INTO host_queue_sessions(session_id,paused) VALUES(?1,0) ON CONFLICT(session_id) DO NOTHING",
                    [session],
                ).map_err(database)?;
                if spec.immediate {
                    tx.execute(
                        "UPDATE host_queue_sessions SET paused=0,reason=NULL WHERE session_id=?1",
                        [session],
                    )
                    .map_err(database)?;
                    records.push(event(
                        tx, command, session, "queue.resumed", json!({"paused":false}), time,
                    )?);
                }
            }
        }
    }
    let entry = entry_query(&tx, id)?.ok_or("队列事务丢失消息")?;
    if entry.status == "removed" {
        let run: Option<String> = tx.query_row(
            "SELECT COALESCE(run_id,json_extract(document,'$.request.runId')) FROM host_queue_jobs WHERE message_id=?1",
            [id], |row| row.get(0),
        ).optional().map_err(database)?.flatten();
        if let Some(run) = run {
            #[cfg(feature = "desktop")]
            crate::task_inbox::concierge::runtime::record_child_result_on(&tx, &run)?;
        }
    }
    let event_kind = event_kind.or_else(|| (before.as_ref().is_some_and(|entry| entry.preparing) && !entry.preparing && entry.status == "queued").then_some("queue.updated"));
    if let Some(kind) = event_kind {
        records.push(event(
            &tx,
            command,
            session,
            kind,
            json!({"entry":entry}),
            time,
        )?);
    }
    tx.execute(
        "UPDATE host_commands SET status='succeeded',result=?2,updated_at=?3 WHERE command_id=?1",
        params![
            command,
            serde_json::to_string(&entry).map_err(database)?,
            time as i64
        ],
    )
    .map_err(database)?;
    records.push(event(
        &tx,
        command,
        session,
        "command.succeeded",
        serde_json::to_value(&entry).map_err(database)?,
        time,
    )?);
    Ok((entry, records))
}
#[cfg(feature = "desktop")]
async fn execute(
    app: AppHandle,
    state: State<'_, crate::Hub>,
    command: String,
    session: String,
    mutation: Mutation,
) -> Result<QueueEntry, String> {
    let store = state.host.clone();
    let (entry, events) =
        tauri::async_runtime::spawn_blocking(move || mutate(&store, &command, &session, mutation))
            .await
            .map_err(database)??;
    host_execution::publish(&app, events);
    Ok(entry)
}
#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn host_queue_list(state: State<'_, crate::Hub>) -> Result<Vec<QueueEntry>, String> {
    let store = state.host.clone();
    tauri::async_runtime::spawn_blocking(move || list(&store, None))
        .await
        .map_err(database)?
}
pub(crate) fn read_edit_source(
    store: &HostStore,
    session: &str,
    id: &str,
) -> Result<Option<QueueEditSource>, String> {
    valid(session, "会话标识")?;
    valid(id, "队列消息标识")?;
    let mut db = store.connection()?;
    let tx = db.transaction().map_err(database)?;
    Ok(entry_query(&tx, id)?
        .filter(|entry| entry.session_id == session && entry.status == "queued")
        .map(|entry| QueueEditSource {
            content_version: fingerprint(&entry.message),
            entry,
        }))
}
#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn host_queue_read(
    state: State<'_, crate::Hub>,
    session_id: String,
    message_id: String,
) -> Result<Option<QueueEditSource>, String> {
    let store = state.host.clone();
    tauri::async_runtime::spawn_blocking(move || read_edit_source(&store, &session_id, &message_id))
        .await
        .map_err(database)?
}
#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn host_queue_enqueue(
    app: AppHandle,
    state: State<'_, crate::Hub>,
    command_id: String,
    session_id: String,
    message: Value,
) -> Result<QueueEntry, String> {
    execute(
        app,
        state,
        command_id,
        session_id,
        Mutation::Enqueue { message },
    )
    .await
}
#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn host_queue_schedule(
    app: AppHandle,
    state: State<'_, crate::Hub>,
    command_id: String,
    session_id: String,
    message: Value,
    spec: crate::host_queue_runtime::PreparedTurn,
) -> Result<QueueEntry, String> {
    let entry = execute(
        app.clone(),
        state,
        command_id,
        session_id.clone(),
        Mutation::Schedule { message, spec },
    )
    .await?;
    crate::host_queue_runtime::start(app, session_id);
    Ok(entry)
}
#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn host_queue_edit(
    app: AppHandle,
    state: State<'_, crate::Hub>,
    command_id: String,
    session_id: String,
    message_id: String,
    revision: u64,
    content_version: Option<String>,
    text: String,
    spec: Option<crate::host_queue_runtime::PreparedTurn>,
) -> Result<QueueEntry, String> {
    let entry = execute(
        app.clone(),
        state,
        command_id,
        session_id.clone(),
        Mutation::Edit {
            message_id,
            revision,
            content_version,
            text,
            spec,
        },
    )
    .await?;
    crate::host_queue_runtime::start(app, session_id);
    Ok(entry)
}
#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn host_queue_take(
    app: AppHandle,
    state: State<'_, crate::Hub>,
    command_id: String,
    session_id: String,
    message_id: String,
) -> Result<QueueEntry, String> {
    let entry = execute(
        app.clone(),
        state,
        command_id,
        session_id.clone(),
        Mutation::Take { message_id },
    )
    .await?;
    crate::host_queue_runtime::start(app, session_id);
    Ok(entry)
}
#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn host_queue_remove(
    app: AppHandle,
    state: State<'_, crate::Hub>,
    command_id: String,
    session_id: String,
    message_id: String,
    revision: u64,
) -> Result<QueueEntry, String> {
    let entry = execute(
        app.clone(),
        state,
        command_id,
        session_id.clone(),
        Mutation::Remove {
            message_id,
            revision,
        },
    )
    .await?;
    crate::host_queue_runtime::start(app, session_id);
    Ok(entry)
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QueueOrder { pub message_id: String, pub revision: u64 }
fn reorder(store: &HostStore, command: &str, session: &str, order: Vec<QueueOrder>) -> Result<(Vec<QueueEntry>, Vec<StoredEvent>), String> {
    valid(command, "队列命令标识")?;
    valid(session, "会话标识")?;
    let mut db = store.connection()?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate).map_err(database)?;
    crate::host_store::ensure_dispatch_open(&tx, session)?;
    let hash = fingerprint(&json!({"session":session,"order":order}));
    let old: Option<(String,String)> = tx.query_row("SELECT fingerprint,result FROM host_commands WHERE command_id=?1", [command], |r|Ok((r.get(0)?,r.get(1)?))).optional().map_err(database)?;
    if let Some((saved,result)) = old {
        if saved != hash { return Err("队列排序命令已用于不同内容".into()); }
        return Ok((serde_json::from_str(&result).map_err(database)?, vec![]));
    }
    let mut query = tx.prepare(&format!("SELECT {COLUMNS} FROM host_queue WHERE session_id=?1 AND status='queued' ORDER BY position")).map_err(database)?;
    let entries = query.query_map([session], entry_from_row).map_err(database)?.collect::<Result<Vec<_>,_>>().map_err(database)?;
    drop(query);
    let unique: std::collections::HashSet<_> = order.iter().map(|o| &o.message_id).collect();
    if entries.len() != order.len() || unique.len() != order.len() || order.iter().any(|o| !entries.iter().any(|e| e.message_id == o.message_id && e.revision == o.revision)) {
        return Err("队列已经变化，请刷新后重新排序".into());
    }
    let time = now();
    tx.execute("INSERT INTO host_commands(command_id,session_id,kind,fingerprint,status,created_at,updated_at) VALUES(?1,?2,'queue.reorder',?3,'accepted',?4,?4)",params![command,session,hash,time as i64]).map_err(database)?;
    // Move to negative slots first to preserve the global integer primary key.
    tx.execute("UPDATE host_queue SET position=-position WHERE session_id=?1 AND status='queued'",[session]).map_err(database)?;
    let mut result = Vec::new();
    let mut events = Vec::new();
    for (index,item) in order.iter().enumerate() {
        tx.execute("UPDATE host_queue SET position=?2,revision=revision+1,updated_at=?3 WHERE message_id=?1",params![item.message_id,entries[index].ordinal as i64,time as i64]).map_err(database)?;
        let entry = entry_query(&tx, &item.message_id)?.ok_or("队列任务不存在")?;
        events.push(event(&tx,command,session,"queue.updated",json!({"entry":entry}),time)?);
        result.push(entry);
    }
    tx.execute("UPDATE host_commands SET status='succeeded',result=?2 WHERE command_id=?1",params![command,serde_json::to_string(&result).map_err(database)?]).map_err(database)?;
    tx.commit().map_err(database)?;
    Ok((result,events))
}
#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn host_queue_reorder(app: AppHandle, state: State<'_, crate::Hub>, command_id:String, session_id:String, order:Vec<QueueOrder>) -> Result<Vec<QueueEntry>,String> {
    let store = state.host.clone();
    let key = session_id.clone();
    let (entries,events) = tauri::async_runtime::spawn_blocking(move||reorder(&store,&command_id,&key,order)).await.map_err(database)??;
    host_execution::publish(&app, events);
    crate::host_queue_runtime::start(app, session_id);
    Ok(entries)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reorder_is_atomic_persistent_and_rejects_stale_or_incomplete_orders() {
        let f=Fixture::new();
        for id in ["a","b","c"] {mutate(&f.store,&format!("add-{id}"),"session",Mutation::Enqueue{message:message(id,id)}).unwrap();}
        let order=|ids:Vec<&str>,revision|ids.into_iter().map(|id|QueueOrder{message_id:id.into(),revision}).collect();
        let (result,events)=reorder(&f.store,"sort","session",order(vec!["c","a","b"],0)).unwrap();
        assert_eq!(result.iter().map(|e|e.message_id.as_str()).collect::<Vec<_>>(),vec!["c","a","b"]);
        assert_eq!(events.len(),3);
        assert_eq!(list(&f.store,Some("session")).unwrap(),result);
        assert!(reorder(&f.store,"stale","session",order(vec!["a","b","c"],0)).is_err());
        assert!(reorder(&f.store,"partial","session",order(vec!["a","b"],1)).is_err());
        assert_eq!(list(&f.store,Some("session")).unwrap(),result);
        assert!(reorder(&f.store,"sort","session",order(vec!["c","a","b"],0)).unwrap().1.is_empty());
    }
    struct Fixture {
        root: std::path::PathBuf,
        store: HostStore,
    }
    impl Fixture {
        fn new() -> Self {
            let root = std::env::temp_dir().join(format!("lumo-queue-{}", uuid::Uuid::new_v4()));
            let store = HostStore::open(&root).unwrap();
            schema(&store).unwrap();
            Self { root, store }
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }
    fn message(id: &str, text: &str) -> Value {
        json!({"id":id,"role":"user","name":"你","time":1,"blocks":[{"id":"body","type":"text","text":text}]})
    }
    fn add(s: &HostStore, command: &str, id: &str, text: &str) -> (QueueEntry, Vec<StoredEvent>) {
        mutate(
            s,
            command,
            "session",
            Mutation::Enqueue {
                message: message(id, text),
            },
        )
        .unwrap()
    }
    fn edit(
        s: &HostStore,
        command: &str,
        id: &str,
        revision: u64,
        text: &str,
    ) -> Result<(QueueEntry, Vec<StoredEvent>), String> {
        mutate(
            s,
            command,
            "session",
            Mutation::Edit {
                message_id: id.into(),
                revision,
                content_version: None,
                text: text.into(),
                spec: None,
            },
        )
    }
    fn remove(
        s: &HostStore,
        command: &str,
        id: &str,
        revision: u64,
    ) -> Result<(QueueEntry, Vec<StoredEvent>), String> {
        mutate(
            s,
            command,
            "session",
            Mutation::Remove {
                message_id: id.into(),
                revision,
            },
        )
    }
    #[test]
    fn sealed_session_rejects_delayed_queue_admission() {
        let fixture = Fixture::new();
        fixture.store.seal_unaccepted_session("session").unwrap();
        assert!(mutate(&fixture.store, "enqueue", "session", Mutation::Enqueue { message: message("user", "inspect") }).is_err());
        assert!(fixture.store.get("enqueue").unwrap().is_none());
    }
    #[test]
    fn caller_transaction_rolls_back_admission_receipt_and_queue_events_together() {
        let f = Fixture::new();
        let mut db = f.store.connection().unwrap();
        db.execute_batch("CREATE TABLE admission_audit(command_id TEXT PRIMARY KEY);")
            .unwrap();
        {
            let tx = db
                .transaction_with_behavior(TransactionBehavior::Immediate)
                .unwrap();
            mutate_on(
                &tx,
                "admitted",
                "session",
                Mutation::Enqueue {
                    message: message("m", "执行内容"),
                },
            )
            .unwrap();
            tx.execute("INSERT INTO admission_audit VALUES('admitted')", [])
                .unwrap();
        }
        assert!(list(&f.store, None).unwrap().is_empty());
        assert_eq!(f.store.head().unwrap(), 0);
        assert!(f.store.get("admitted").unwrap().is_none());
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .unwrap();
        let result = mutate_on(
            &tx,
            "admitted",
            "session",
            Mutation::Enqueue {
                message: message("m", "执行内容"),
            },
        )
        .unwrap();
        tx.execute("INSERT INTO admission_audit VALUES('admitted')", [])
            .unwrap();
        tx.commit().unwrap();
        assert_eq!(list(&f.store, None).unwrap(), vec![result.0]);
        assert_eq!(
            f.store.get("admitted").unwrap().unwrap().status,
            "succeeded"
        );
    }
    #[test]
    fn early_schema_migrates_in_order_and_positions_survive_vacuum() {
        let f = Fixture::new();
        let db = f.store.connection().unwrap();
        db.execute_batch("DROP TABLE host_queue_jobs; DROP TABLE host_queue; CREATE TABLE host_queue(message_id TEXT PRIMARY KEY,session_id TEXT,revision INTEGER,status TEXT,message TEXT,created_at INTEGER,updated_at INTEGER);").unwrap();
        for id in ["z", "a"] {
            db.execute(
                "INSERT INTO host_queue VALUES(?1,'session',0,'queued',?2,1,1)",
                params![id, message(id, "text").to_string()],
            )
            .unwrap();
        }
        drop(db);
        schema(&f.store).unwrap();
        let before = list(&f.store, None).unwrap();
        assert_eq!(
            before
                .iter()
                .map(|v| v.message_id.as_str())
                .collect::<Vec<_>>(),
            vec!["z", "a"]
        );
        f.store
            .connection()
            .unwrap()
            .execute_batch("VACUUM;")
            .unwrap();
        schema(&f.store).unwrap();
        assert_eq!(list(&f.store, None).unwrap(), before);
    }
    #[test]
    fn fifo_survives_identical_timestamps_reverse_ids_and_reopen() {
        let f = Fixture::new();
        add(&f.store, "one", "z", "first");
        add(&f.store, "two", "a", "second");
        f.store
            .connection()
            .unwrap()
            .execute("UPDATE host_queue SET created_at=1", [])
            .unwrap();
        let reopened = HostStore::open(&f.root).unwrap();
        schema(&reopened).unwrap();
        let items = list(&reopened, Some("session")).unwrap();
        assert_eq!(
            items
                .iter()
                .map(|v| v.message_id.as_str())
                .collect::<Vec<_>>(),
            vec!["z", "a"]
        );
        assert!(items[0].ordinal < items[1].ordinal);
        assert!(list(&reopened, Some("other")).unwrap().is_empty());
    }
    #[test]
    fn retry_returns_original_receipt_without_republishing_stale_queue_state() {
        let f = Fixture::new();
        let (first, events) = add(&f.store, "one", "m", "one");
        assert_eq!(
            events.iter().map(|e| e.kind.as_str()).collect::<Vec<_>>(),
            vec!["command.accepted", "queue.enqueued", "command.succeeded"]
        );
        edit(&f.store, "edit", "m", 0, "new").unwrap();
        let (receipt, repeat) = add(&f.store, "one", "m", "one");
        assert_eq!(receipt, first);
        assert!(repeat.is_empty());
        assert_eq!(
            list(&f.store, None).unwrap()[0].message["blocks"][0]["text"],
            "new"
        );
    }
    #[test]
    fn another_command_for_same_message_is_acknowledged_without_duplicate_event() {
        let f = Fixture::new();
        add(&f.store, "one", "m", "text");
        let (_, events) = add(&f.store, "two", "m", "text");
        assert_eq!(events.len(), 2);
        assert_eq!(list(&f.store, None).unwrap().len(), 1);
        assert_eq!(f.store.get("two").unwrap().unwrap().status, "succeeded");
        assert!(add(&f.store, "two", "m", "text").1.is_empty());
    }
    #[test]
    fn command_id_binds_kind_session_and_exact_request() {
        let f = Fixture::new();
        add(&f.store, "same", "m", "one");
        assert!(mutate(
            &f.store,
            "same",
            "session",
            Mutation::Enqueue {
                message: message("m", "two")
            }
        )
        .is_err());
        assert!(mutate(
            &f.store,
            "same",
            "other",
            Mutation::Enqueue {
                message: message("m", "one")
            }
        )
        .is_err());
        assert!(remove(&f.store, "same", "m", 0).is_err());
        assert_eq!(f.store.head().unwrap(), 3);
    }
    #[test]
    fn text_edit_preserves_attachments_mentions_commands_and_context() {
        let f = Fixture::new();
        let mut m = message("m", "before");
        m["attachments"] = json!([{"id":"image","name":"原图.png","path":"/local/attachment.png","size":123,"mime":"image/png"}]);
        m["mentionIds"] = json!(["directory:/project"]);
        m["contextIds"] = json!(["rule-1"]);
        m["commands"] = json!([{"name":"review","prompt":"review it"}]);
        mutate(
            &f.store,
            "add",
            "session",
            Mutation::Enqueue { message: m.clone() },
        )
        .unwrap();
        let (edited, _) = edit(&f.store, "edit", "m", 0, "").unwrap();
        assert_eq!(edited.revision, 1);
        for key in [
            "id",
            "role",
            "name",
            "time",
            "attachments",
            "mentionIds",
            "contextIds",
            "commands",
        ] {
            assert_eq!(edited.message[key], m[key]);
        }
        assert!(edit(&f.store, "edit", "m", 0, "").unwrap().1.is_empty());
    }
    #[test]
    fn stale_revision_and_cross_session_mutations_do_not_commit() {
        let f = Fixture::new();
        add(&f.store, "add", "m", "one");
        edit(&f.store, "edit", "m", 0, "two").unwrap();
        let head = f.store.head().unwrap();
        assert!(edit(&f.store, "stale", "m", 0, "lost").is_err());
        assert!(remove(&f.store, "stale-remove", "m", 0).is_err());
        assert!(mutate(
            &f.store,
            "other",
            "other",
            Mutation::Remove {
                message_id: "m".into(),
                revision: 1
            }
        )
        .is_err());
        assert!(f.store.get("stale").unwrap().is_none());
        assert_eq!(f.store.head().unwrap(), head);
    }
    #[test]
    fn removal_is_durable_and_cannot_resurrect_processed_message() {
        let f = Fixture::new();
        add(&f.store, "add", "m", "text");
        let (removed, events) = remove(&f.store, "remove", "m", 0).unwrap();
        assert_eq!(removed.revision, 1);
        assert_eq!(events[1].kind, "queue.removed");
        assert!(list(&f.store, None).unwrap().is_empty());
        assert!(mutate(
            &f.store,
            "re-add",
            "session",
            Mutation::Enqueue {
                message: message("m", "text")
            }
        )
        .is_err());
        assert!(edit(&f.store, "edit", "m", 1, "late").is_err());
        let (same, events) = remove(&f.store, "remove", "m", 0).unwrap();
        assert_eq!(same, removed);
        assert!(events.is_empty());
    }
    #[test]
    fn invalid_empty_assistant_oversized_or_malformed_attachment_is_rejected() {
        let f = Fixture::new();
        let mut values = vec![
            message("m", " "),
            message("m", &"x".repeat(4 * 1024 * 1024)),
        ];
        let mut assistant = message("m", "text");
        assistant["role"] = json!("assistant");
        values.push(assistant);
        let mut attachment = message("m", "text");
        attachment["attachments"] = json!([{"id":"fake"}]);
        values.push(attachment);
        let mut tool = message("m", "text");
        tool["blocks"][0]["type"] = json!("tool");
        values.push(tool);
        for (i, m) in values.into_iter().enumerate() {
            assert!(mutate(
                &f.store,
                &format!("bad-{i}"),
                "session",
                Mutation::Enqueue { message: m }
            )
            .is_err());
        }
        assert!(mutate(
            &f.store,
            "",
            "session",
            Mutation::Enqueue {
                message: message("m", "x")
            }
        )
        .is_err());
        assert!(list(&f.store, None).unwrap().is_empty());
        assert_eq!(f.store.head().unwrap(), 0);
    }
    #[test]
    fn event_failure_rolls_back_message_receipt_and_every_event() {
        let f = Fixture::new();
        f.store.connection().unwrap().execute_batch("CREATE TRIGGER reject_queue_event BEFORE INSERT ON host_events WHEN NEW.kind='queue.enqueued' BEGIN SELECT RAISE(ABORT,'simulated disk failure'); END;").unwrap();
        assert!(mutate(
            &f.store,
            "add",
            "session",
            Mutation::Enqueue {
                message: message("m", "text")
            }
        )
        .is_err());
        assert!(list(&f.store, None).unwrap().is_empty());
        assert!(f.store.get("add").unwrap().is_none());
        assert_eq!(f.store.head().unwrap(), 0);
        f.store
            .connection()
            .unwrap()
            .execute_batch("DROP TRIGGER reject_queue_event;")
            .unwrap();
        add(&f.store, "add", "m", "text");
        assert_eq!(list(&f.store, None).unwrap().len(), 1);
    }
    #[test]
    fn returned_events_are_exact_contiguous_committed_replay() {
        let f = Fixture::new();
        let (_, mut events) = add(&f.store, "add", "m", "text");
        events.extend(edit(&f.store, "edit", "m", 0, "updated").unwrap().1);
        events.extend(remove(&f.store, "remove", "m", 1).unwrap().1);
        assert_eq!(f.store.replay(0, None, 100).unwrap().events, events);
        assert_eq!(
            events.iter().map(|e| e.sequence).collect::<Vec<_>>(),
            (1..=9).collect::<Vec<_>>()
        );
    }
    #[test]
    fn concurrent_duplicate_enqueue_has_one_mutation_and_one_receipt() {
        let f = Fixture::new();
        let barrier = std::sync::Arc::new(std::sync::Barrier::new(3));
        let threads = (0..2)
            .map(|_| {
                let s = f.store.clone();
                let b = barrier.clone();
                std::thread::spawn(move || {
                    b.wait();
                    add(&s, "same", "m", "text")
                })
            })
            .collect::<Vec<_>>();
        barrier.wait();
        let results = threads
            .into_iter()
            .map(|t| t.join().unwrap())
            .collect::<Vec<_>>();
        assert_eq!(results[0].0, results[1].0);
        assert_eq!(results.iter().map(|v| v.1.len()).sum::<usize>(), 3);
        assert_eq!(list(&f.store, None).unwrap().len(), 1);
    }
    #[test]
    fn concurrent_edit_cas_prevents_lost_updates() {
        let f = Fixture::new();
        add(&f.store, "add", "m", "start");
        let barrier = std::sync::Arc::new(std::sync::Barrier::new(3));
        let threads = (0..2)
            .map(|i| {
                let s = f.store.clone();
                let b = barrier.clone();
                std::thread::spawn(move || {
                    b.wait();
                    edit(&s, &format!("edit-{i}"), "m", 0, &format!("text-{i}"))
                })
            })
            .collect::<Vec<_>>();
        barrier.wait();
        let results = threads
            .into_iter()
            .map(|t| t.join().unwrap())
            .collect::<Vec<_>>();
        assert_eq!(results.iter().filter(|v| v.is_ok()).count(), 1);
        assert_eq!(list(&f.store, None).unwrap()[0].revision, 1);
        assert_eq!(f.store.head().unwrap(), 6);
    }
}
