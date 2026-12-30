//! Durable mapping between a shared task and its one native execution record.
//! Shared tasks do not create sessions until the recipient runs the local task.
use crate::{host_store::HostStore, task_inbox};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Binding {
    pub task_id: String,
    pub local_id: String,
    pub mode: String,
}

fn error(e: impl std::fmt::Display) -> String {
    format!("团队任务：{e}")
}

pub(crate) const DISABLED: &str = "团队协作已关闭，请在设置中开启";

pub(crate) fn enabled_on(db: &Connection) -> Result<bool, String> {
    db.query_row(
        "SELECT EXISTS (SELECT 1 FROM host_meta WHERE key='team_collaboration_enabled' AND value=1)",
        [],
        |row| row.get(0),
    )
    .map_err(|error| error.to_string())
}

pub(crate) fn schema(store: &HostStore) -> Result<(), String> {
    store.connection()?.execute_batch(
        "CREATE TABLE IF NOT EXISTS team_collaboration_cache(id INTEGER PRIMARY KEY CHECK(id=1), document TEXT NOT NULL, synced_at INTEGER NOT NULL);
         CREATE TABLE IF NOT EXISTS team_collaboration_bindings(task_id TEXT PRIMARY KEY, local_id TEXT NOT NULL UNIQUE, mode TEXT NOT NULL, review_version INTEGER NOT NULL DEFAULT 0);
         CREATE TABLE IF NOT EXISTS team_collaboration_progress(task_id TEXT PRIMARY KEY, native_stage TEXT NOT NULL);
         CREATE TABLE IF NOT EXISTS team_collaboration_publish(command_id TEXT PRIMARY KEY, local_id TEXT NOT NULL UNIQUE, document TEXT NOT NULL, mode TEXT NOT NULL);"
    ).map_err(error)
}
pub(super) fn empty() -> Value {
    json!({"memberId":"","teams":[],"tasks":[]})
}
pub(super) fn cached_on(db: &Connection) -> Result<(Value, u64), String> {
    let result: Option<(String, u64)> = db
        .query_row(
            "SELECT document,synced_at FROM team_collaboration_cache WHERE id=1",
            [],
            |row| Ok((row.get(0)?, row.get::<_, i64>(1)? as u64)),
        )
        .optional()
        .map_err(error)?;
    match result {
        Some((document, at)) => Ok((serde_json::from_str(&document).map_err(error)?, at)),
        None => Ok((empty(), 0)),
    }
}
pub(super) fn cache(store: &HostStore, snapshot: &Value) -> Result<(), String> {
    if !snapshot["memberId"].is_string()
        || !snapshot["teams"].is_array()
        || !snapshot["tasks"].is_array()
    {
        return Err("团队服务返回无效快照".into());
    }
    store.connection()?.execute(
        "INSERT INTO team_collaboration_cache VALUES(1,?1,?2) ON CONFLICT(id) DO UPDATE SET document=excluded.document,synced_at=excluded.synced_at",
        params![serde_json::to_string(snapshot).map_err(error)?,crate::host_store::now() as i64]
    ).map_err(error)?;
    Ok(())
}
pub(super) fn bindings(store: &HostStore) -> Result<Vec<Binding>, String> {
    let db = store.connection()?;
    let mut query = db
        .prepare("SELECT task_id,local_id,mode FROM team_collaboration_bindings ORDER BY task_id")
        .map_err(error)?;
    let rows = query
        .query_map([], |row| {
            Ok(Binding {
                task_id: row.get(0)?,
                local_id: row.get(1)?,
                mode: row.get(2)?,
            })
        })
        .map_err(error)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(error)
}
pub(super) fn by_local(db: &Connection, local: &str) -> Result<Option<Binding>, String> {
    db.query_row(
        "SELECT task_id,local_id,mode FROM team_collaboration_bindings WHERE local_id=?1",
        [local],
        |row| {
            Ok(Binding {
                task_id: row.get(0)?,
                local_id: row.get(1)?,
                mode: row.get(2)?,
            })
        },
    )
    .optional()
    .map_err(error)
}
pub(super) fn task<'a>(snapshot: &'a Value, id: &str) -> Option<&'a Value> {
    snapshot["tasks"]
        .as_array()?
        .iter()
        .find(|task| task["id"] == id)
}
pub(super) fn connected_state(
    store: &HostStore,
    online: bool,
    problem: Option<String>,
) -> Result<Value, String> {
    let (mut snapshot, at) = cached_on(&store.connection()?)?;
    snapshot["bindings"] = json!(bindings(store)?);
    snapshot["connected"] = json!(online);
    if at > 0 {
        snapshot["syncedAt"] = json!(at);
    }
    if let Some(problem) = problem {
        snapshot["error"] = json!(problem);
    }
    Ok(snapshot)
}
pub(super) fn bind_existing(
    store: &HostStore,
    task_id: &str,
    local_id: &str,
    mode: &str,
    command_id: &str,
) -> Result<(), String> {
    let db = store.connection()?;
    let tx = task_inbox::write_transaction(&db)?;
    tx.execute("INSERT INTO team_collaboration_bindings(task_id,local_id,mode) VALUES(?1,?2,?3) ON CONFLICT(task_id) DO NOTHING",params![task_id,local_id,mode]).map_err(error)?;
    let found = by_local(&tx, local_id)?.ok_or("已存在不同的任务关联")?;
    if found.task_id != task_id {
        return Err("已存在不同的任务关联".into());
    }
    tx.execute(
        "DELETE FROM team_collaboration_publish WHERE command_id=?1",
        [command_id],
    )
    .map_err(error)?;
    tx.commit().map_err(error)
}
pub(super) fn pending(store: &HostStore) -> Result<Vec<(String, String, Value, String)>, String> {
    let db = store.connection()?;
    let mut query = db
        .prepare("SELECT command_id,local_id,document,mode FROM team_collaboration_publish")
        .map_err(error)?;
    let rows = query
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
            ))
        })
        .map_err(error)?;
    rows.map(|r| {
        let (id, local, doc, mode) = r.map_err(error)?;
        Ok((id, local, serde_json::from_str(&doc).map_err(error)?, mode))
    })
    .collect()
}
pub(super) fn reserve_publish(
    store: &HostStore,
    command: &Value,
    local: &str,
    mode: &str,
) -> Result<(), String> {
    let db = store.connection()?;
    let tx = task_inbox::write_transaction(&db)?;
    let id = command["commandId"].as_str().ok_or("缺少命令标识")?;
    let document = serde_json::to_string(command).map_err(error)?;
    if let Some((previous,old_mode))=tx.query_row("SELECT document,mode FROM team_collaboration_publish WHERE command_id=?1 AND local_id=?2",params![id,local],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?))).optional().map_err(error)?{
        if previous==document && old_mode==mode{return Ok(());}
        return Err("相同命令标识已用于不同内容".into());
    }
    if by_local(&tx, local)?.is_some() {
        return Err("任务已关联团队".into());
    }
    let item = task_inbox::team_projection::item_on(&tx, local)?;
    if item.management.archived_at.is_some()
        || item.state == "dismissed"
        || item.stage.as_deref() == Some("done")
    {
        return Err("当前任务无法共享".into());
    }
    if mode == "outgoing" && task_inbox::team_projection::execution_active(&tx, &item)? {
        return Err("当前执行结束后，即可分派给其他成员".into());
    }
    tx.execute(
        "INSERT INTO team_collaboration_publish VALUES(?1,?2,?3,?4)",
        params![id, local, document, mode],
    )
    .map_err(error)?;
    tx.commit().map_err(error)
}
pub(super) fn reject_publish(store: &HostStore, id: &str) -> Result<(), String> {
    store
        .connection()?
        .execute(
            "DELETE FROM team_collaboration_publish WHERE command_id=?1",
            [id],
        )
        .map_err(error)?;
    Ok(())
}
pub(super) fn materialize(store: &HostStore, snapshot: &Value) -> Result<bool, String> {
    let Some(actor) = snapshot["memberId"].as_str() else {
        return Ok(false);
    };
    let mut changed = false;
    for shared in snapshot["tasks"].as_array().into_iter().flatten() {
        let Some(id) = shared["id"].as_str() else {
            continue;
        };
        if shared["assignee"] != actor || shared["stage"] == "offered" {
            continue;
        }
        let db = store.connection()?;
        let tx = task_inbox::write_transaction(&db)?;
        let previous: Option<(String, String)> = tx
            .query_row(
                "SELECT local_id,mode FROM team_collaboration_bindings WHERE task_id=?1",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(error)?;
        if let Some((_, mode)) = previous {
            if mode == "outgoing" {
                tx.execute(
                    "UPDATE team_collaboration_bindings SET mode='execution' WHERE task_id=?1",
                    [id],
                )
                .map_err(error)?;
                changed = true;
            }
            tx.commit().map_err(error)?;
            continue;
        }
        if shared["stage"] == "done" {
            continue;
        }
        let team = snapshot["teams"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|team| team["id"] == shared["teamId"]);
        let name = team.and_then(|v| v["name"].as_str()).unwrap_or("团队");
        let defaults = task_inbox::defaults::settings(store)?;
        let agent = defaults.agent_id.unwrap_or_default();
        let draft:task_inbox::Draft=serde_json::from_value(json!({
            "title":shared["title"], "instruction":shared["instruction"], "agentId":agent,
            "profileId":defaults.profile_id.unwrap_or_default(), "nativeModel":defaults.native_model,
            "reasoningEffort":defaults.reasoning_effort, "permissionMode":"default"
        })).map_err(error)?;
        let item = task_inbox::submit_initial_on(
            &tx,
            task_inbox::Proposal {
                idempotency_key: "team-task-v1".into(),
                draft,
                project_required: false,
                required_parameters: vec![],
                clarification_required: agent.is_empty(),
                clarification_note: None,
            },
            task_inbox::Source {
                kind: "team".into(),
                id: format!("team-task:{id}"),
                name: format!("团队：{name}"),
                event_id: id.into(),
                session_id: None,
                evidence: None,
            },
            None,
        )?;
        tx.execute("INSERT INTO team_collaboration_bindings(task_id,local_id,mode) VALUES(?1,?2,'execution')",params![id,item.id]).map_err(error)?;
        tx.commit().map_err(error)?;
        changed = true;
    }
    Ok(changed)
}

// Native scheduler admission still uses the ordinary task lifecycle. A bound
// team task additionally requires an accepted assignment and a known scope.
pub(crate) fn delivery_instruction_on(db: &Connection, id: &str) -> Result<&'static str, String> {
    Ok(if by_local(db, id)?.is_some_and(|binding| binding.mode == "execution") {
        "\n\n最终答复请写清本轮实际结果和验证结论，供用户审核团队交付。需要文件时，把完成的产物保存到本轮产物目录，并在最终答复中链接；文字结论或代码修改已足以交付时，无需为了交付另造文件。用户审核后确认提交。"
    } else {
        ""
    })
}

pub(crate) fn guard_start_on(db: &Connection, id: &str) -> Result<(), String> {
    let pending:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM team_collaboration_publish WHERE local_id=?1 AND mode='outgoing')",[id],|r|r.get(0)).map_err(error)?;
    if pending {
        return Err("团队分派正在确认，请等待回执".into());
    }
    let Some(binding) = by_local(db, id)? else {
        return Ok(());
    };
    if !cfg!(feature = "desktop") || !enabled_on(db)? {
        return Err(DISABLED.into());
    }
    let (snapshot, _) = cached_on(db)?;
    let shared = task(&snapshot, &binding.task_id).ok_or("团队任务当前不可访问")?;
    if binding.mode != "execution"
        || shared["assignee"] != snapshot["memberId"]
        || !matches!(
            shared["stage"].as_str(),
            Some("ready" | "clarify" | "running")
        )
    {
        return Err("该团队任务尚未接收或正在验收".into());
    }
    Ok(())
}
pub(crate) fn guard_user_action(store: &HostStore, id: &str, action: &str) -> Result<(), String> {
    let db = store.connection()?;
    guard_user_action_on(&db, id, action)
}

pub(crate) fn guard_user_action_on(db: &Connection, id: &str, action: &str) -> Result<(), String> {
    let Some(binding) = by_local(db, id)? else {
        return Ok(());
    };
    if binding.mode == "outgoing" {
        return Err("请在共享任务详情中处理已分派任务".into());
    }
    if matches!(
        action,
        "accept"
            | "rework"
            | "mark-done"
            | "mark-review"
            | "record-review"
            | "delete"
            | "dismiss"
            | "archive"
    ) {
        let (snapshot, _) = cached_on(db)?;
        let shared = task(&snapshot, &binding.task_id);
        if action == "archive" && shared.is_some_and(|t| t["stage"] == "done") {
            return Ok(());
        }
        return Err("团队交付、验收与归档请在任务的协作流程中处理".into());
    }
    Ok(())
}
pub(super) fn observed_stage(store: &HostStore, task_id: &str) -> Result<Option<String>, String> {
    store
        .connection()?
        .query_row(
            "SELECT native_stage FROM team_collaboration_progress WHERE task_id=?1",
            [task_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(error)
}

pub(super) fn observe_stage(
    store: &HostStore,
    task_id: &str,
    native_stage: &str,
) -> Result<(), String> {
    store.connection()?.execute(
        "INSERT INTO team_collaboration_progress VALUES (?1,?2) ON CONFLICT(task_id) DO UPDATE SET native_stage=excluded.native_stage",
        params![task_id,native_stage],
    ).map_err(error)?;
    Ok(())
}

pub(super) fn review_applied(store: &HostStore, task_id: &str, version: u64) -> Result<(), String> {
    store
        .connection()?
        .execute(
            "UPDATE team_collaboration_bindings SET review_version=?2 WHERE task_id=?1",
            params![task_id, version as i64],
        )
        .map_err(error)?;
    Ok(())
}
pub(super) fn applied_version(store: &HostStore, task_id: &str) -> Result<u64, String> {
    store
        .connection()?
        .query_row(
            "SELECT review_version FROM team_collaboration_bindings WHERE task_id=?1",
            [task_id],
            |r| Ok(r.get::<_, i64>(0)? as u64),
        )
        .map_err(error)
}

pub(super) fn root_id<'a>(snapshot: &'a Value, current: &'a Value) -> Option<&'a str> {
    let mut root = current;
    let mut visited = std::collections::HashSet::new();
    while let Some(parent) = root["parentId"].as_str() {
        if !visited.insert(parent) {
            break;
        }
        let Some(next) = task(snapshot, parent).filter(|next| next["teamId"] == current["teamId"])
        else {
            break;
        };
        root = next;
    }
    root["id"].as_str()
}
pub(super) fn context(snapshot: &Value, id: &str) -> Option<Value> {
    let current = task(snapshot, id)?;
    let tasks = snapshot["tasks"].as_array()?;
    let root_id = root_id(snapshot, current)?;
    use std::collections::{HashMap, HashSet, VecDeque};
    let mut children = HashMap::<&str, Vec<&Value>>::new();
    let mut root = current;
    for candidate in tasks
        .iter()
        .filter(|task| task["teamId"] == current["teamId"])
    {
        if candidate["id"] == root_id {
            root = candidate;
        }
        if let Some(parent) = candidate["parentId"].as_str() {
            children.entry(parent).or_default().push(candidate);
        }
    }
    let mut pending = VecDeque::from([root]);
    let mut visited = HashSet::new();
    let mut related = Vec::from([current]);
    while related.len() < 100 {
        let Some(task) = pending.pop_front() else {
            break;
        };
        let Some(task_id) = task["id"].as_str().filter(|id| visited.insert(*id)) else {
            continue;
        };
        if task_id != id {
            related.push(task);
        }
        pending.extend(children.remove(task_id).into_iter().flatten());
    }
    let mut projected = vec![];
    let mut bytes = 0;
    for t in related {
        let threads:Vec<_>=t["threads"].as_array().into_iter().flatten().map(|thread|
            json!({"id":thread["id"],"title":thread["title"],"anchor":thread["anchor"],"blocking":thread["blocking"],"resolved":thread["resolved"],"conclusion":thread["conclusion"],"latest":thread["messages"].as_array().and_then(|messages|messages.last())})).collect();
        let record = json!({"id":t["id"],"parentId":t["parentId"],"title":t["title"],"instruction":t["instruction"],
            "stage":t["stage"],"assignee":t["assignee"],"progress":t["progress"],"revision":t["revision"],
            "delivery":t["deliveries"].as_array().and_then(|d|d.last()),"threads":threads});
        let len = record.to_string().len();
        if bytes + len > 32000 {
            projected.push(json!({"id":t["id"],"title":t["title"],"stage":t["stage"],"revision":t["revision"],"details":"请使用 team_collaboration_context 查询完整任务"}));
            continue;
        }
        bytes += len;
        projected.push(record);
    }
    Some(json!({"taskId":id,"rootId":root_id,"tasks":projected}))
}
