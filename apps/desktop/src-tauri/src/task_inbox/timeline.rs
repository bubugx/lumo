use super::*;
use crate::types::Attachment;
use rusqlite::Connection;
use std::path::{Path, PathBuf};

#[path = "timeline_context.rs"]
pub(crate) mod context;

const PAGE_SIZE: usize = 40;

pub(super) fn schema(store: &HostStore) -> Result<(), String> {
    store.connection()?.execute_batch(
        "CREATE TABLE IF NOT EXISTS task_inbox_timeline(
            task_id TEXT NOT NULL REFERENCES task_inbox(id) ON DELETE CASCADE,
            id TEXT NOT NULL, at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
            kind TEXT NOT NULL, document TEXT NOT NULL, PRIMARY KEY(task_id,id));
         CREATE INDEX IF NOT EXISTS task_inbox_timeline_at ON task_inbox_timeline(task_id,at,id);
         CREATE INDEX IF NOT EXISTS task_inbox_timeline_notes ON task_inbox_timeline(task_id,updated_at)
            WHERE kind='note';
         CREATE INDEX IF NOT EXISTS task_inbox_timeline_replies
            ON task_inbox_timeline(task_id,json_extract(document,'$.threadId'),at,id)
            WHERE kind='note' AND json_extract(document,'$.parentId') IS NOT NULL;",
    ).map_err(error)
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Entry {
    id: String,
    at: i64,
    #[serde(flatten)]
    detail: Detail,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Detail {
    Change {
        fields: Vec<FieldChange>,
    },
    Stage {
        from: String,
        to: String,
        note: Option<String>,
    },
    Archive {
        archived: bool,
    },
    Session {
        #[serde(skip_serializing_if = "Option::is_none")]
        session_id: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        previous_session_id: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        previous_role: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        role: Option<String>,
    },
    Run {
        status: String,
        finished_at: Option<u64>,
        error: Option<String>,
    },
    RecordedProgress {
        text: String,
    },
    Note {
        text: String,
        revision: u64,
        edited_at: Option<u64>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        mention_ids: Vec<String>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        attachments: Vec<Attachment>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        parent_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        thread_id: Option<String>,
    },
}

#[derive(Debug, Serialize, Deserialize)]
struct FieldChange {
    field: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    before: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    after: Option<String>,
}

#[derive(Serialize, Deserialize)]
pub(crate) struct Cursor {
    at: i64,
    id: String,
}

#[derive(Serialize)]
pub(crate) struct Page {
    entries: Vec<Entry>,
    before: Option<Cursor>,
    replies: Vec<Entry>,
}

fn pending_stage(item: &Item) -> &str {
    if item.clarification_required || board::missing(item) {
        "clarify"
    } else {
        "ready"
    }
}

fn preview(value: &str) -> String {
    let mut chars = value.trim().chars();
    let mut text: String = chars.by_ref().take(600).collect();
    if chars.next().is_some() {
        text.push('…');
    }
    text
}

fn attachment_metadata(draft: &Draft) -> impl Iterator<Item = (&str, &str, &str, &str, u64)> {
    draft.attachments.iter().map(|attachment| {
        (
            attachment.id.as_str(),
            attachment.name.as_str(),
            attachment.path.as_str(),
            attachment.mime.as_str(),
            attachment.size,
        )
    })
}

pub(super) fn record_changes(db: &Connection, before: &Item, after: &Item) -> Result<(), String> {
    let at = host_store::now();
    let record = |detail: Detail| {
        let id = if matches!(&detail, Detail::RecordedProgress { .. }) {
            "recorded-progress".into()
        } else {
            uuid::Uuid::new_v4().to_string()
        };
        let at = match &detail {
            Detail::Session { .. } => after.updated_at,
            Detail::RecordedProgress { .. } => before.created_at,
            _ => at,
        };
        let document = serde_json::to_value(detail).map_err(error)?;
        db.execute(
            "INSERT INTO task_inbox_timeline VALUES(?1,?2,?3,?3,?4,?5)",
            params![
                after.id,
                id,
                at as i64,
                document["kind"].as_str(),
                document.to_string()
            ],
        )
        .map_err(error)?;
        Ok::<_, String>(())
    };
    let mut fields = Vec::new();
    let mut text_change = |field: &str, before: &str, after: &str| {
        if before != after {
            fields.push(FieldChange {
                field: field.into(),
                before: Some(preview(before)),
                after: Some(preview(after)),
            });
        }
    };
    let old = &before.draft;
    let new = &after.draft;
    text_change("title", &old.title, &new.title);
    text_change("instruction", &old.instruction, &new.instruction);
    text_change("note", &old.note, &new.note);
    let old_policy = old.automation.as_ref();
    let new_policy = new.automation.as_ref();
    let attachments_changed = attachment_metadata(old).ne(attachment_metadata(new));
    for (field, changed) in [
        (
            "projects",
            old.workspace_id != new.workspace_id || old.workspace_ids != new.workspace_ids,
        ),
        ("executor", old.agent_id != new.agent_id),
        (
            "model",
            old.profile_id != new.profile_id || old.native_model != new.native_model,
        ),
        ("reasoning", old.reasoning_effort != new.reasoning_effort),
        ("permissions", old.permission_mode != new.permission_mode),
        (
            "directory",
            old.workspace_mode != new.workspace_mode || old.workspace_path != new.workspace_path,
        ),
        ("parameters", old.parameters != new.parameters),
        (
            "attachments",
            attachments_changed || old.mention_ids != new.mention_ids,
        ),
        (
            "role",
            old_policy.map(|p| p.role_mode.as_str()).unwrap_or("auto")
                != new_policy.map(|p| p.role_mode.as_str()).unwrap_or("auto")
                || old_policy.and_then(|p| p.role_id.as_ref())
                    != new_policy.and_then(|p| p.role_id.as_ref()),
        ),
        (
            "queue",
            old_policy.and_then(|p| p.column_id.as_ref())
                != new_policy.and_then(|p| p.column_id.as_ref()),
        ),
        (
            "rules",
            old_policy
                .map(|p| (p.rules.as_str(), p.dependencies.as_slice()))
                .unwrap_or_default()
                != new_policy
                    .map(|p| (p.rules.as_str(), p.dependencies.as_slice()))
                    .unwrap_or_default(),
        ),
        ("resources", before.resources != after.resources),
    ] {
        if changed {
            fields.push(FieldChange {
                field: field.into(),
                before: None,
                after: None,
            });
        }
    }
    if !fields.is_empty() {
        record(Detail::Change { fields })?;
    }
    if before.state == "pending"
        && after.state == "pending"
        && before.recorded_stage.is_none()
        && after.recorded_stage.is_none()
    {
        let from = pending_stage(before);
        let to = pending_stage(after);
        if from != to || (to == "clarify" && before.clarification_note != after.clarification_note)
        {
            record(Detail::Stage {
                from: from.into(),
                to: to.into(),
                note: after.clarification_note.clone(),
            })?;
        }
    }
    if before.management.archived_at.is_some() != after.management.archived_at.is_some() {
        record(Detail::Archive {
            archived: after.management.archived_at.is_some(),
        })?;
    }
    if after.session_id.is_some() && before.session_id != after.session_id {
        let mut previous_session_id = None;
        if let Some(previous) = &before.session_id {
            let reassigned: bool = db.query_row(
                "SELECT EXISTS(SELECT 1 FROM host_commands WHERE session_id=?1 AND kind='inbox.session.reassign' AND status='succeeded')",
                [previous], |row| row.get(0),
            ).map_err(error)?;
            if reassigned { previous_session_id = Some(previous.clone()); }
        }
        record(Detail::Session {
            session_id: after.session_id.clone(),
            previous_role: previous_session_id.as_ref().and_then(|_| before.management.role.as_ref().map(|role| role.name.clone())),
            previous_session_id,
            role: after.management.role.as_ref().map(|role| role.name.clone()),
        })?;
    }
    if before.recorded_stage.as_deref() == Some("running")
        && after.recorded_stage.as_deref() != Some("running")
    {
        if let Some(text) = before.recorded_evidence.as_ref() {
            record(Detail::RecordedProgress { text: text.clone() })?;
        }
    }
    Ok(())
}

pub(super) fn notes_updated_at(db: &Connection, id: &str) -> Result<Option<u64>, String> {
    db.query_row(
        "SELECT MAX(updated_at) FROM task_inbox_timeline WHERE task_id=?1 AND kind='note'",
        [id],
        |row| Ok(row.get::<_, Option<i64>>(0)?.map(|at| at as u64)),
    )
    .map_err(error)
}

fn linked_run_boundary(
    db: &Connection,
    item: &Item,
    session: Option<&str>,
) -> Result<(i64, Option<String>), String> {
    let linked_at: i64 = db.query_row(
        "SELECT COALESCE(MAX(at),?2) FROM task_inbox_timeline WHERE task_id=?1 AND kind='session'",
        params![item.id, item.created_at as i64], |row| row.get(0),
    ).map_err(error)?;
    // Keep the existing turn that was adopted when an outside session was linked.
    let linked_run: Option<String> = if session.is_some() && item.management.workspace.is_none() {
        db.query_row(
            "SELECT command_id FROM host_commands WHERE session_id=?1 AND kind='agent.run'
             AND created_at<?2 ORDER BY created_at DESC,rowid DESC LIMIT 1",
            params![session, linked_at],
            |row| row.get(0),
        )
        .optional()
        .map_err(error)?
    } else {
        None
    };
    Ok((linked_at, linked_run))
}

// The same projection supplies live records and preserves them when a chat is replaced.
const RUN_ENTRIES: &str = "SELECT 'run/'||command_id AS id,created_at AS at,
                 json_object('kind','run','status',status,
                   'finishedAt',CASE WHEN status NOT IN ('accepted','running') THEN updated_at END,
                   'error',CASE WHEN status IN ('failed','interrupted') THEN
                      substr(COALESCE(json_extract(result,'$.message'),json_extract(result,'$.error')),1,600) END) AS document
               FROM host_commands WHERE session_id=:session AND kind='agent.run'
                 AND (created_at>=:linked_at OR command_id IN (:run,:linked_run))
             UNION ALL
             SELECT 'run/'||COALESCE(j.run_id,json_extract(j.document,'$.request.runId')),q.created_at,
                 json_object('kind','run','status',q.status,
                   'finishedAt',CASE WHEN q.status NOT IN ('queued','running') THEN q.updated_at END)
               FROM host_queue q JOIN host_queue_jobs j USING(message_id)
               WHERE q.session_id=:session AND (q.created_at>=:linked_at OR COALESCE(j.run_id,json_extract(j.document,'$.request.runId'))=:run)
                 AND COALESCE(j.run_id,json_extract(j.document,'$.request.runId')) IS NOT NULL
                 AND NOT EXISTS(SELECT 1 FROM host_commands c WHERE c.command_id=COALESCE(j.run_id,json_extract(j.document,'$.request.runId')) AND c.kind='agent.run')";

pub(super) fn preserve_runs(db: &Connection, item: &Item) -> Result<(), String> {
    let session = item.session_id.as_deref().filter(|_| item.execution_linked);
    let (linked_at, linked_run) = linked_run_boundary(db, item, session)?;
    db.execute(&format!(
        "INSERT OR IGNORE INTO task_inbox_timeline(task_id,id,at,updated_at,kind,document)
         SELECT :id,id,at,at,'run',document FROM ({RUN_ENTRIES})"
    ), rusqlite::named_params! {
        ":id": item.id, ":session": session, ":linked_at": linked_at,
        ":run": item.run_id, ":linked_run": linked_run,
    }).map_err(error)?;
    Ok(())
}

fn read(store: &HostStore, id: &str, before: Option<Cursor>) -> Result<Page, String> {
    let first = before.is_none();
    let mut db = store.connection()?;
    let tx = db.transaction().map_err(error)?;
    let item = get_on(&tx, id)?;
    let session = item.session_id.as_deref().filter(|_| item.execution_linked);
    let (linked_at, linked_run) = linked_run_boundary(&tx, &item, session)?;
    let Cursor { at, id: before_id } = before.unwrap_or(Cursor {
        at: i64::MAX,
        id: String::new(),
    });
    let mut stmt = tx.prepare(&format!(
        "WITH entries AS (
             SELECT id,at,document FROM task_inbox_timeline WHERE task_id=:id
               AND json_extract(document,'$.parentId') IS NULL
             UNION ALL
             {RUN_ENTRIES}
         ) SELECT id,at,document FROM entries WHERE (at,id)<(:at,:before_id) ORDER BY at DESC,id DESC LIMIT :limit",
    )).map_err(error)?;
    let mut entries = Vec::new();
    let rows = stmt
        .query_map(
            rusqlite::named_params! {
                ":id": id, ":session": session, ":linked_at": linked_at,
                ":run": item.run_id, ":at": at, ":before_id": before_id,
                ":limit": (PAGE_SIZE + 1) as i64, ":linked_run": linked_run,
            },
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, String>(2)?,
                ))
            },
        )
        .map_err(error)?;
    for row in rows {
        let (id, at, json) = row.map_err(error)?;
        let detail = serde_json::from_str(&json).map_err(error)?;
        entries.push(Entry { id, at, detail });
    }
    let before = if entries.len() > PAGE_SIZE {
        entries.pop();
        entries.last().map(|entry| Cursor {
            at: entry.at,
            id: entry.id.clone(),
        })
    } else {
        None
    };
    // Replies follow the page that contains their root, regardless of their own timestamp.
    // Source and review rows are projected by the client from the task document.
    let roots = json!(entries.iter().map(|entry| &entry.id).collect::<Vec<_>>()).to_string();
    let mut replies = tx
        .prepare(
            "SELECT id,at,document FROM task_inbox_timeline
         WHERE task_id=?1 AND kind='note' AND json_extract(document,'$.parentId') IS NOT NULL
         AND (json_extract(document,'$.threadId') IN (SELECT value FROM json_each(?2))
          OR (?3 AND (json_extract(document,'$.threadId') IN ('origin','recorded-progress')
            OR json_extract(document,'$.threadId') LIKE 'review/%'
            OR json_extract(document,'$.threadId') LIKE 'source-update/%')))
         ORDER BY at,id",
        )
        .map_err(error)?;
    let replies = replies
        .query_map(params![id, roots, first], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, String>(2)?,
            ))
        })
        .map_err(error)?
        .map(|row| {
            let (id, at, raw) = row.map_err(error)?;
            Ok(Entry {
                id,
                at,
                detail: serde_json::from_str(&raw).map_err(error)?,
            })
        })
        .collect::<Result<_, String>>()?;
    Ok(Page {
        entries,
        before,
        replies,
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct NoteInput {
    id: String,
    revision: Option<u64>,
    text: String,
    mention_ids: Option<Vec<String>>,
    attachments: Option<Vec<Attachment>>,
    parent_id: Option<String>,
}

fn note_on(db: &Connection, task_id: &str, id: &str) -> Result<Option<(i64, Detail)>, String> {
    let raw: Option<(i64, String)> = db.query_row(
        "SELECT at,document FROM task_inbox_timeline WHERE task_id=?1 AND id=?2 AND kind='note'",
        params![task_id, id], |row| Ok((row.get(0)?, row.get(1)?)),
    ).optional().map_err(error)?;
    raw.map(|(at, raw)| Ok((at, serde_json::from_str(&raw).map_err(error)?)))
        .transpose()
}

fn reply_thread(db: &Connection, item: &Item, parent: &str) -> Result<String, String> {
    if parent.len() > 500 || parent.chars().any(char::is_control) {
        return Err("回复记录标识无效".into());
    }
    if parent.starts_with("note/") {
        return match note_on(db, &item.id, parent)? {
            Some((_, Detail::Note { thread_id, .. })) => {
                Ok(thread_id.unwrap_or_else(|| parent.into()))
            }
            _ => Err("原记录已移除，请刷新任务记录".into()),
        };
    }
    let exists = if parent == "origin" {
        true
    } else if let Some(review) = parent.strip_prefix("review/") {
        item.reviews.iter().any(|entry| entry.id == review)
    } else if let Some(offset) = parent
        .strip_prefix("source-update/")
        .and_then(|value| value.parse::<usize>().ok())
    {
        item.source.evidence.as_ref().is_some_and(|evidence| {
            evidence
                .encode_utf16()
                .skip(offset)
                .take(4)
                .eq("变更同步".encode_utf16())
        })
    } else if let Some(run) = parent.strip_prefix("run/") {
        item.execution_linked && db.query_row(
            "SELECT EXISTS(SELECT 1 FROM host_commands WHERE session_id=?1 AND kind='agent.run' AND command_id=?2)
                 OR EXISTS(SELECT 1 FROM host_queue q JOIN host_queue_jobs j USING(message_id)
                    WHERE q.session_id=?1 AND COALESCE(j.run_id,json_extract(j.document,'$.request.runId'))=?2)
                 OR EXISTS(SELECT 1 FROM task_inbox_timeline WHERE task_id=?3 AND id=?4 AND kind='run')",
            params![item.session_id, run, item.id, parent], |row| row.get(0),
        ).map_err(error)?
    } else {
        (parent == "recorded-progress" && item.recorded_stage.as_deref() == Some("running"))
            || db
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM task_inbox_timeline WHERE task_id=?1 AND id=?2)",
                    params![item.id, parent],
                    |row| row.get(0),
                )
                .map_err(error)?
    };
    if !exists {
        return Err("原记录已移除，请刷新任务记录".into());
    }
    Ok(parent.into())
}

fn imported_attachment(root: &Path, attachment: &Attachment) -> Result<PathBuf, String> {
    use std::ffi::OsStr;
    if uuid::Uuid::parse_str(&attachment.id).is_err()
        || Path::new(&attachment.name).file_name() != Some(OsStr::new(&attachment.name))
    {
        return Err("任务记录附件无效".into());
    }
    let directory = root.join("attachments");
    let expected = directory.join(&attachment.id).join(&attachment.name);
    let file = crate::storage::within(&directory.to_string_lossy(), &expected.to_string_lossy())?;
    if std::fs::canonicalize(&attachment.path).ok().as_ref() != Some(&file)
        || !file.is_file()
        || file.metadata().map_err(error)?.len() != attachment.size
    {
        return Err("任务记录附件已变化，请重新导入".into());
    }
    Ok(file)
}

fn save_note(
    store: &HostStore,
    root: &Path,
    task_id: &str,
    note: NoteInput,
) -> Result<Entry, String> {
    host_store::valid_id(&note.id)?;
    let next_text = note.text.trim();
    if next_text.len() > 16000 || next_text.contains('\0') {
        return Err("记录内容过长或包含无效字符".into());
    }
    let db = store.connection()?;
    let tx = write_transaction(&db)?;
    let item = get_on(&tx, task_id)?;
    let id = format!("note/{}", note.id);
    let now = host_store::now().max(notes_updated_at(&tx, task_id)?.unwrap_or(0) + 1);
    let (at, mut detail) = match note_on(&tx, task_id, &id)? {
        Some(entry) => entry,
        None if note.revision.is_none() => (
            now as i64,
            Detail::Note {
                text: String::new(),
                revision: 0,
                edited_at: None,
                mention_ids: vec![],
                attachments: vec![],
                parent_id: note.parent_id.clone(),
                thread_id: note
                    .parent_id
                    .as_deref()
                    .map(|parent| reply_thread(&tx, &item, parent))
                    .transpose()?,
            },
        ),
        None => return Err("这条记录已移除，请刷新任务记录".into()),
    };
    let Detail::Note {
        text,
        revision,
        edited_at,
        mention_ids,
        attachments,
        parent_id,
        ..
    } = &mut detail
    else {
        return Err("记录已不可编辑".into());
    };
    if note.parent_id.is_some() && note.parent_id != *parent_id {
        return Err("此记录已关联其他回复位置".into());
    }
    let requested = note.revision.unwrap_or(0);
    let next_mentions = note.mention_ids.as_ref().unwrap_or(mention_ids);
    let next_attachments = note.attachments.as_ref().unwrap_or(attachments);
    // A retry after a lost response must match the entire saved record.
    if *revision > 0
        && (requested == *revision || requested.checked_add(1) == Some(*revision))
        && text.as_str() == next_text
        && next_mentions.as_slice() == mention_ids.as_slice()
        && json!(next_attachments) == json!(attachments)
    {
        return Ok(Entry { id, at, detail });
    }
    if requested != *revision {
        return Err("这条记录已更新，请重新打开后编辑".into());
    }
    if next_text.is_empty() && next_mentions.is_empty() && next_attachments.is_empty() {
        return Err("请填写记录内容或添加附件".into());
    }
    if next_mentions.len() > 30
        || next_mentions
            .iter()
            .any(|id| id.is_empty() || id.len() > 4000 || id.chars().any(char::is_control))
    {
        return Err("记录引用内容无效".into());
    }
    validate_attachments(next_attachments)?;
    if let Some(files) = note.attachments {
        for file in &files {
            if !attachments.iter().any(|prior| {
                prior.id == file.id
                    && prior.path == file.path
                    && prior.size == file.size
                    && prior.name == file.name
            }) {
                imported_attachment(root, file)?;
            }
        }
        *attachments = files;
    }
    if let Some(ids) = note.mention_ids {
        *mention_ids = ids;
    }
    *text = next_text.into();
    *edited_at = (*revision > 0).then_some(now);
    *revision += 1;
    tx.execute(
        "INSERT INTO task_inbox_timeline VALUES(?1,?2,?3,?4,'note',?5)
         ON CONFLICT(task_id,id) DO UPDATE SET updated_at=excluded.updated_at,document=excluded.document",
        params![task_id, id, at, now as i64, serde_json::to_string(&detail).map_err(error)?],
    ).map_err(error)?;
    tx.commit().map_err(error)?;
    Ok(Entry { id, at, detail })
}

fn attachment_page(
    store: &HostStore,
    root: &Path,
    task_id: &str,
    note_id: &str,
    attachment_id: &str,
    offset: u64,
) -> Result<Value, String> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    use std::io::{Read, Seek, SeekFrom};
    let db = store.connection()?;
    let Some((_, Detail::Note { attachments, .. })) = note_on(&db, task_id, note_id)? else {
        return Err("任务记录不存在".into());
    };
    let attachment = attachments
        .iter()
        .find(|entry| entry.id == attachment_id)
        .ok_or("附件不属于此任务记录")?;
    if offset > attachment.size {
        return Err("附件读取位置无效".into());
    }
    let mut file = std::fs::File::open(imported_attachment(root, attachment)?).map_err(error)?;
    file.seek(SeekFrom::Start(offset)).map_err(error)?;
    let mut bytes = Vec::new();
    file.take(256 * 1024)
        .read_to_end(&mut bytes)
        .map_err(error)?;
    let next = offset + bytes.len() as u64;
    if next < attachment.size && bytes.is_empty() {
        return Err("任务记录附件已变化".into());
    }
    Ok(json!({"data":STANDARD.encode(bytes),"nextOffset":(next < attachment.size).then_some(next)}))
}

#[cfg_attr(feature = "desktop", tauri::command)]
pub(crate) async fn task_inbox_timeline(
    app: Host,
    id: String,
    before: Option<Cursor>,
) -> Result<Page, String> {
    let store = app.store();
    tokio::task::spawn_blocking(move || read(&store, &id, before))
        .await
        .map_err(error)?
}

#[cfg_attr(feature = "desktop", tauri::command)]
pub(crate) async fn task_inbox_note_save(
    app: Host,
    id: String,
    note: NoteInput,
) -> Result<Entry, String> {
    let store = app.store();
    let root = crate::data_paths::attachment_root(&app.workspace_file(), None)?;
    let entry = tokio::task::spawn_blocking(move || save_note(&store, &root, &id, note))
        .await
        .map_err(error)??;
    #[cfg(feature = "desktop")]
    let _ = app.emit("task-inbox-changed", ());
    Ok(entry)
}

#[cfg_attr(feature = "desktop", tauri::command)]
pub(crate) async fn task_inbox_note_attachment(
    app: Host,
    id: String,
    note_id: String,
    attachment_id: String,
    offset: Option<u64>,
) -> Result<Value, String> {
    let store = app.store();
    let root = crate::data_paths::attachment_root(&app.workspace_file(), None)?;
    tokio::task::spawn_blocking(move || {
        attachment_page(
            &store,
            &root,
            &id,
            &note_id,
            &attachment_id,
            offset.unwrap_or(0),
        )
    })
    .await
    .map_err(error)?
}

#[cfg(test)]
#[path = "timeline_tests.rs"]
mod tests;
