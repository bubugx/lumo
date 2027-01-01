//! Host-owned conversation changes. The caller holds Hub.save_lock and an
//! IMMEDIATE transaction, so its own journal transition can share this commit.
//! Only rare structural changes copy a full projection into SQLite. Ordinary
//! transcript/preferences saves continue to use the JSON projection.
use crate::host_store::{self, fingerprint, projection_cursor, session_revision, StoredEvent};
use rusqlite::{params, OptionalExtension, Transaction};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeSet;
mod creations;
pub(crate) use creations::{rebase, rebase_owned, rebase_owned_on};

// Serialize durable permission changes with their live process updates on both hosts.
pub(crate) static PERMISSION_UPDATE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Mutation {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub changes: Vec<Change>,
    pub create: Vec<Value>,
    pub invalidate_native: Vec<String>,
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub archive: std::collections::BTreeMap<String, u64>,
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub relocate: std::collections::BTreeMap<String, Location>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Change {
    pub collection: Collection,
    pub id: String,
    // Null removes a record. Session objects patch existing metadata and preserve messages.
    pub value: Value,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Collection {
    Workspaces,
    Sessions,
    SessionMessages,
    Roles,
    Schedules,
    Plugins,
}

impl Collection {
    pub(crate) fn key(self) -> &'static str {
        match self {
            Self::Workspaces => "workspaces",
            Self::Sessions | Self::SessionMessages => "sessions",
            Self::Roles => "roles",
            Self::Schedules => "schedules",
            Self::Plugins => "plugins",
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Location {
    pub directory: String,
    pub project_directories: Vec<Value>,
    #[serde(default)]
    pub workspace_id: Option<String>,
    #[serde(default)]
    pub workspace_ids: Vec<String>,
    #[serde(default)]
    pub name: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Publication {
    pub sequence: u64,
    pub revision: u64,
}
#[derive(Debug)]
pub(crate) struct Committed {
    pub publication: Publication,
    /// Only a new commit needs live delivery. Replays use the outbox; a
    /// duplicate command must not emit an old conversation payload again.
    pub event: Option<StoredEvent>,
}

fn failure(e: impl std::fmt::Display) -> String {
    format!("本机会话发布失败：{e}")
}

fn validate_mutation(snapshot: &Value, mutation: &Mutation) -> Result<(), String> {
    crate::host_snapshot::valid_workspace(snapshot)?;
    let sessions = snapshot["sessions"].as_array().ok_or("会话列表无效")?;
    let mut ids = BTreeSet::new();
    for session in sessions.iter() {
        let id = session["id"].as_str().ok_or("会话标识无效")?;
        host_store::valid_id(id)?;
        if !ids.insert(id.to_string()) {
            return Err("会话列表存在重复标识，未发布新会话".into());
        }
    }
    let mut invalidated = BTreeSet::new();
    for id in &mutation.invalidate_native {
        host_store::valid_id(id)?;
        if !invalidated.insert(id.clone()) || !ids.contains(id) {
            return Err("需要失效的原生会话不存在或重复，未发布新会话".into());
        }
    }
    for session in &mutation.create {
        let id = session["id"].as_str().ok_or("新会话标识无效")?;
        host_store::valid_id(id)?;
        if !session.is_object() || !session["messages"].is_array() || !ids.insert(id.to_string()) {
            return Err("新会话格式无效或标识已存在，未覆盖原会话".into());
        }
    }
    for (id, at) in &mutation.archive {
        host_store::valid_id(id)?;
        if !ids.contains(id) || *at == 0 { return Err("归档会话不存在或时间无效".into()); }
    }
    for (id, location) in &mutation.relocate {
        host_store::valid_id(id)?;
        if let Some(workspace_id) = &location.workspace_id {
            host_store::valid_id(workspace_id)?;
        }
        if location
            .workspace_ids
            .iter()
            .any(|workspace_id| host_store::valid_id(workspace_id).is_err())
        {
            return Err("会话关联项目标识无效".into());
        }
        if location.name.as_ref().is_some_and(|name| {
            name.trim().is_empty()
                || name.chars().count() > 120
                || name.chars().any(char::is_control)
        }) {
            return Err("会话名称无效".into());
        }
        let valid_path = |path: &str| {
            std::path::Path::new(path).is_absolute() && !path.chars().any(char::is_control)
        };
        if !sessions.iter().any(|session| session["id"] == *id)
            || !valid_path(&location.directory)
            || location.project_directories.iter().any(|project| {
                project["path"]
                    .as_str()
                    .is_none_or(|path| !valid_path(path))
            })
        {
            return Err("迁移会话不存在或执行目录无效".into());
        }
    }
    for change in &mutation.changes {
        host_store::valid_id(&change.id)?;
        if matches!(change.collection, Collection::SessionMessages) {
            if !ids.contains(&change.id) || change.value["role"] != "assistant"
                || !change.value["blocks"].is_array() || !change.value["time"].is_u64()
            {
                return Err("宿主消息格式无效".into());
            }
            host_store::valid_id(change.value["id"].as_str().ok_or("宿主消息缺少标识")?)?;
        } else if matches!(change.collection, Collection::Sessions) {
            if !ids.contains(&change.id) || (!change.value.is_null()
                && !change.value.as_object().is_some_and(|fields| fields.keys().all(|k|
                    matches!(k.as_str(), "name" | "renamed" | "archivedAt" | "pinnedAt" |
                        "agentId" | "profileId" | "nativeModel" | "providerInstanceId" |
                        "reasoningEffort" | "permissionMode" | "mode" | "roleIds" | "execution")))) {
                return Err("会话元数据变更无效".into());
            }
        } else if !change.value.is_null() && change.value["id"] != change.id {
            return Err("管理记录标识无效".into());
        }
    }
    if mutation.changes.is_empty()
        && mutation.create.is_empty()
        && mutation.invalidate_native.is_empty()
        && mutation.archive.is_empty()
        && mutation.relocate.is_empty()
    {
        return Err("会话变更为空".into());
    }
    Ok(())
}
fn project(snapshot: &Value, mutation: &Mutation, command: &str) -> Result<Value, String> {
    validate_mutation(snapshot, mutation)?;
    let mut result = snapshot.clone();
    let sessions = result["sessions"].as_array_mut().ok_or("会话列表无效")?;
    let invalidated: BTreeSet<_> = mutation.invalidate_native.iter().cloned().collect();
    for session in sessions.iter_mut() {
        if invalidated.contains(session["id"].as_str().unwrap()) {
            session["nativeIds"] = json!({});
            session["nativeContextInvalidated"] = json!({"commandId": command});
        }
    }
    for session in sessions.iter_mut() {
        if let Some(location) = mutation.relocate.get(session["id"].as_str().unwrap()) {
            session["directory"] = json!(location.directory);
            session["projectDirectories"] = json!(location.project_directories);
            if let Some(workspace_id) = &location.workspace_id {
                session["workspaceId"] = json!(workspace_id);
                session["workspaceIds"] = json!(if location.workspace_ids.is_empty() {
                    vec![workspace_id.clone()]
                } else {
                    location.workspace_ids.clone()
                });
            }
            if let Some(name) = &location.name {
                session["name"] = json!(name.trim());
                session["renamed"] = json!(true);
            }
            session["nativeIds"] = json!({});
            session["nativeContextInvalidated"] = json!({"commandId": command});
        }
        if let Some(at) = mutation.archive.get(session["id"].as_str().unwrap()) {
            session["archivedAt"] = json!(at);
        }
    }
    if mutation.archive.contains_key(result["activeSession"].as_str().unwrap_or("")) {
        result["activeSession"] = json!("");
        result["activeWorkspace"] = json!("");
    }
    result["sessions"].as_array_mut().unwrap().extend(mutation.create.iter().cloned());
    for change in &mutation.changes {
        let key = change.collection.key();
        if result[key].is_null() {
            result[key] = json!([]);
        }
        let items = result[key].as_array_mut().ok_or("管理记录列表无效")?;
        let index = items.iter().position(|item| item["id"] == change.id);
        if let Some(index) = index {
            if matches!(change.collection, Collection::SessionMessages) {
                let messages = items[index]["messages"].as_array_mut().ok_or("会话消息格式无效")?;
                if !messages.iter().any(|message| message["id"] == change.value["id"]) {
                    messages.push(change.value.clone());
                }
            } else if change.value.is_null() {
                items.remove(index);
            } else if matches!(change.collection, Collection::Sessions) {
                items[index].as_object_mut().ok_or("会话格式无效")?
                    .extend(change.value.as_object().ok_or("会话变更无效")?.clone());
            } else {
                items[index] = change.value.clone();
            }
        } else if !change.value.is_null() {
            items.push(change.value.clone());
        }
        if matches!(change.collection, Collection::Sessions)
            && result["activeSession"] == change.id
            && (change.value.is_null() || change.value["archivedAt"].is_number())
        {
            result["activeSession"] = json!("");
            result["activeWorkspace"] = json!("");
        }
    }
    Ok(result)
}

/// Idempotence survives outbox compaction: the terminal receipt retains only
/// the committed version/sequence, without another transcript copy. The
/// command fingerprint binds its content. A duplicate never recreates a deleted
/// conversation or overwrites a renamed/continued one.
#[allow(dead_code)]
pub(crate) fn commit(
    tx: &Transaction<'_>,
    command: &str,
    session: &str,
    kind: &str,
    snapshot: &Value,
    mutation: &Mutation,
) -> Result<Committed, String> {
    commit_inner(tx, command, session, kind, snapshot, mutation, Projection::Desktop)
}

/// A Server can validate the current durable turn at a newer event head
/// while preserving events that a later desktop renderer still needs to replay.
#[cfg(not(feature = "desktop"))]
pub(crate) fn commit_server_checkpoint(
    tx: &Transaction<'_>,
    command: &str,
    session: &str,
    kind: &str,
    saved: &Value,
    mutation: &Mutation,
    observed_head: u64,
) -> Result<Committed, String> {
    commit_inner(tx, command, session, kind, saved, mutation, Projection::Server(observed_head))
}

#[derive(Clone, Copy)]
enum Projection {
    Delta,
    Desktop,
    #[cfg(not(feature = "desktop"))]
    Server(u64),
}

/// Pure creation can coexist with unread Agent events. It persists only the
/// structural delta; it must never advance the transcript checkpoint/cursor.
pub(crate) fn commit_creation(
    tx: &Transaction<'_>,
    command: &str,
    session: &str,
    kind: &str,
    snapshot: &Value,
    mutation: &Mutation,
) -> Result<Committed, String> {
    if !mutation.changes.is_empty()
        || mutation.create.is_empty()
        || !mutation.invalidate_native.is_empty()
        || !mutation.archive.is_empty()
        || !mutation.relocate.is_empty()
    {
        return Err("增量发布只允许创建会话，不能使已有会话失效".into());
    }
    commit_inner(tx, command, session, kind, snapshot, mutation, Projection::Delta)
}

pub(crate) fn commit_archival(
    tx: &Transaction<'_>, command: &str, session: &str, snapshot: &Value,
) -> Result<Committed, String> {
    commit_inner(
        tx,
        command,
        session,
        "inbox.session.archive",
        snapshot,
        &Mutation {
            changes: vec![],
            create: vec![],
            invalidate_native: vec![],
            archive: [(session.to_owned(), host_store::now())]
                .into_iter()
                .collect(),
            relocate: Default::default(),
        },
        Projection::Delta,
    )
}

pub(crate) fn commit_task_reassignment(
    tx: &Transaction<'_>,
    command: &str,
    previous: &str,
    snapshot: &Value,
    replacement: Value,
) -> Result<Committed, String> {
    commit_inner(tx, command, previous, "inbox.session.reassign", snapshot, &Mutation {
        changes: vec![],
        create: vec![replacement],
        invalidate_native: vec![],
        archive: [(previous.to_owned(), host_store::now())].into_iter().collect(),
        relocate: Default::default(),
    }, Projection::Delta)
}

pub(crate) fn commit_relocation(
    tx: &Transaction<'_>, command: &str, session: &str, snapshot: &Value,
    location: Location,
) -> Result<Committed, String> {
    commit_relocations(
        tx,
        command,
        session,
        snapshot,
        [(session.to_owned(), location)].into_iter().collect(),
    )
}

pub(crate) fn commit_relocations(
    tx: &Transaction<'_>,
    command: &str,
    session: &str,
    snapshot: &Value,
    relocate: std::collections::BTreeMap<String, Location>,
) -> Result<Committed, String> {
    commit_inner(
        tx,
        command,
        session,
        "inbox.session.relocate",
        snapshot,
        &Mutation {
            changes: vec![],
            create: vec![],
            invalidate_native: vec![],
            archive: Default::default(),
            relocate,
        },
        Projection::Delta,
    )
}

pub(crate) fn commit_change(
    tx: &Transaction<'_>,
    command: &str,
    session: &str,
    snapshot: &Value,
    change: Change,
) -> Result<Committed, String> {
    commit_inner(tx, command, session, "workspace.manage", snapshot, &Mutation {
        create: vec![],
        invalidate_native: vec![],
        archive: Default::default(),
        relocate: Default::default(),
        changes: vec![change],
    }, Projection::Delta)
}

pub(crate) fn commit_session_settings(
    tx: &Transaction<'_>,
    command: &str,
    session: &str,
    snapshot: &Value,
    settings: Value,
    reset_context: bool,
) -> Result<Committed, String> {
    commit_inner(tx, command, session, "session.settings", snapshot, &Mutation {
        changes: vec![Change { collection: Collection::Sessions, id: session.into(), value: settings }],
        invalidate_native: if reset_context { vec![session.into()] } else { vec![] },
        create: vec![],
        archive: Default::default(),
        relocate: Default::default(),
    }, Projection::Delta)
}

pub(crate) fn set_permission_on(
    tx: &Transaction<'_>,
    session: &str,
    snapshot: &Value,
    mode: crate::types::PermissionMode,
) -> Result<(Option<StoredEvent>, bool), String> {
    let current = snapshot["sessions"].as_array().into_iter().flatten()
        .find(|value| value["id"] == session && !value["archivedAt"].is_number())
        .ok_or("会话已移除或归档，请重新选择")?;
    let permission = json!(mode);
    let event = if current["permissionMode"] != permission {
        commit_session_settings(
            tx,
            &uuid::Uuid::new_v4().to_string(),
            session,
            snapshot,
            json!({"permissionMode":permission}),
            true,
        )?.event
    } else {
        None
    };
    let task_changed = crate::task_inbox::set_session_permission_on(tx, session, mode)?;
    crate::host_queue_runtime::set_pending_permission_on(tx, current, mode)?;
    Ok((event, task_changed))
}

#[cfg(not(feature = "desktop"))]
pub(crate) fn commit_scheduled_turn(
    tx: &Transaction<'_>,
    command: &str,
    session: &str,
    snapshot: &Value,
    change: Change,
    created: Value,
) -> Result<Committed, String> {
    commit_inner(tx, command, session, "schedule.dispatch", snapshot, &Mutation {
        create: vec![created],
        invalidate_native: vec![],
        archive: Default::default(),
        relocate: Default::default(),
        changes: vec![change],
    }, Projection::Delta)
}

pub(crate) fn commit_lumo_message(
    tx: &Transaction<'_>,
    session: &str,
    snapshot: &Value,
    message: Value,
) -> Result<Committed, String> {
    let id = message["id"].as_str().ok_or("管家消息缺少标识")?.to_owned();
    commit_inner(tx, &id, session, "lumo.message", snapshot, &Mutation {
        create: vec![],
        invalidate_native: vec![],
        archive: Default::default(),
        relocate: Default::default(),
        changes: vec![Change { collection: Collection::SessionMessages, id: session.into(), value: message }],
    }, Projection::Delta)
}

fn commit_inner(
    tx: &Transaction<'_>,
    command: &str,
    session: &str,
    kind: &str,
    snapshot: &Value,
    mutation: &Mutation,
    projection: Projection,
) -> Result<Committed, String> {
    for id in [command, session, kind] {
        host_store::valid_id(id)?;
    }
    let hash = fingerprint(&json!({"kind":kind,"session":session,"mutation":mutation}));
    let existing: Option<(String, String, String, String, String)> = tx.query_row(
        "SELECT session_id,kind,fingerprint,status,result FROM host_commands WHERE command_id=?1",
        [command], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?)),
    ).optional().map_err(failure)?;
    if let Some((owner, previous_kind, previous_hash, status, raw)) = existing {
        if owner != session
            || previous_kind != kind
            || previous_hash != hash
            || status != "succeeded"
        {
            return Err("该命令标识已用于不同内容或尚未完成，未重复发布会话".into());
        }
        let publication: Publication = serde_json::from_str(&raw).map_err(failure)?;
        if publication.revision == 0
            || publication.revision > 9_007_199_254_740_991
            || publication.sequence == 0
            || publication.sequence > 9_007_199_254_740_991
        {
            return Err("已发布会话的回执校验失败，未重复执行".into());
        }
        return Ok(Committed {
            publication,
            event: None,
        });
    }
    host_store::validate_projection_on(tx, snapshot)?;
    let cursor = projection_cursor(snapshot)?;
    let checkpoint = !matches!(projection, Projection::Delta);
    if !checkpoint && cursor.is_none() {
        return Err("会话尚未迁移执行游标，请在客户端打开工作台后重试创建".into());
    }
    let head: u64 = tx.query_row(
        "SELECT MAX(COALESCE((SELECT MAX(sequence) FROM host_events),0),(SELECT value FROM host_meta WHERE key='retained_after'))",
        [], |r| r.get::<_,i64>(0).map(|n|n as u64),
    ).map_err(failure)?;
    // Never advance a checkpoint past Agent output it has not actually
    // consumed. The coordinator syncs the projection and retries publication.
    let observed = match projection {
        Projection::Delta | Projection::Desktop => cursor,
        #[cfg(not(feature = "desktop"))]
        Projection::Server(head) => Some(head),
    };
    if checkpoint && observed != Some(head) {
        return Err("会话仍有未同步的执行记录，请同步后继续发布；文件不会重复恢复".into());
    }
    let revision = session_revision(snapshot)?
        .checked_add(1)
        .filter(|r| *r <= 9_007_199_254_740_991)
        .ok_or("会话变更版本已超出范围")?;
    // Creation and archival deltas need no full transcript copy under the writer lock.
    let projected = if checkpoint { Some(project(snapshot, mutation, command)?) } else {
        validate_mutation(snapshot, mutation)?;
        None
    };
    let at = if kind == "lumo.message" {
        mutation.changes[0].value["time"].as_u64().ok_or("管家消息缺少时间")?
    } else {
        host_store::now()
    };
    tx.execute(
        "INSERT INTO host_commands(command_id,session_id,kind,fingerprint,status,created_at,updated_at) VALUES(?1,?2,?3,?4,'succeeded',?5,?5)",
        params![command,session,kind,hash,at as i64],
    ).map_err(failure)?;
    let data = json!({"revision":revision,"mutation":mutation});
    tx.execute(
        "INSERT INTO host_events(command_id,session_id,kind,data,at) VALUES(?1,?2,'session.changed',?3,?4)",
        params![command,session,data.to_string(),at as i64],
    ).map_err(failure)?;
    let event = StoredEvent {
        sequence: tx.last_insert_rowid() as u64,
        command_id: command.into(),
        session_id: session.into(),
        kind: "session.changed".into(),
        data,
        at,
    };
    let publication = Publication {
        sequence: event.sequence,
        revision,
    };
    tx.execute(
        "UPDATE host_commands SET result=?2 WHERE command_id=?1",
        params![
            command,
            serde_json::to_string(&publication).map_err(failure)?
        ],
    )
    .map_err(failure)?;
    tx.execute(
        "UPDATE host_meta SET value=?1 WHERE key='session_revision'",
        [revision as i64],
    )
    .map_err(failure)?;
    if let Some(mut projected) = projected {
        let cursor = match projection {
            Projection::Delta | Projection::Desktop => event.sequence,
            #[cfg(not(feature = "desktop"))]
            Projection::Server(_) => cursor.ok_or("尚无可重放的会话投影")?,
        };
        projected["hostEventCursor"] = json!(cursor);
        projected["hostSessionRevision"] = json!(revision);
        tx.execute(
            "INSERT INTO host_checkpoint(id,cursor,snapshot,created_at) VALUES(1,?1,?2,?3) ON CONFLICT(id) DO UPDATE SET cursor=excluded.cursor,snapshot=excluded.snapshot,created_at=excluded.created_at",
            params![cursor as i64,projected.to_string(),at as i64],
        ).map_err(failure)?;
        tx.execute(
            "DELETE FROM host_session_creations WHERE revision<=?1",
            [revision as i64],
        )
        .map_err(failure)?;
    } else {
        tx.execute(
            "INSERT INTO host_session_creations(revision,command_id,mutation) VALUES(?1,?2,?3)",
            params![
                revision as i64,
                command,
                serde_json::to_string(mutation).map_err(failure)?
            ],
        )
        .map_err(failure)?;
    }
    Ok(Committed {
        publication,
        event: Some(event),
    })
}

#[cfg(test)]
mod tests;
