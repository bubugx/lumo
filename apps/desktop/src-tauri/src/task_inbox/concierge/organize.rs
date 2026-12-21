//! Read and apply a bounded plan for turning scattered conversations into
//! project-owned work. The preview is deterministic and the write path uses
//! the host session publication transaction.
use super::*;
use crate::host_sessions;
use rusqlite::OptionalExtension;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

const DEFAULT_DAYS: u64 = 30;
const MAX_DAYS: u64 = 3650;
const MAX_ITEMS: usize = 40;

fn text(message: &Value) -> String {
    message["blocks"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|block| block["type"] == "text")
        .filter_map(|block| block["text"].as_str())
        .collect::<Vec<_>>()
        .join("\n")
}

fn last_activity(session: &Value) -> u64 {
    session["messages"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|message| message["time"].as_u64())
        .max()
        .or_else(|| session["created"].as_u64())
        .unwrap_or(0)
}

fn recent_text(session: &Value) -> String {
    session["messages"]
        .as_array()
        .into_iter()
        .flatten()
        .rev()
        .filter(|message| message["role"] == "user" || message["role"] == "assistant")
        .map(text)
        .find(|value| !value.trim().is_empty())
        .unwrap_or_default()
}

fn excerpt(value: &str, limit: usize) -> String {
    value.chars().take(limit).collect()
}

fn roots(snapshot: &Value, workspace_id: &str) -> Vec<PathBuf> {
    snapshot["workspaces"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|workspace| workspace["id"] == workspace_id && workspace["hidden"] != true)
        .map(crate::projects::roots)
        .unwrap_or_default()
        .into_iter()
        .filter_map(|root| root["path"].as_str().map(PathBuf::from))
        .filter(|path| path.is_dir())
        .collect()
}

fn workspace_name(snapshot: &Value, workspace_id: Option<&str>) -> Option<String> {
    workspace_id.and_then(|id| {
        snapshot["workspaces"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|workspace| workspace["id"] == id && workspace["hidden"] != true)
            .and_then(|workspace| workspace["name"].as_str())
            .map(str::to_owned)
    })
}

fn workspace_for_directory(snapshot: &Value, directory: &str) -> Option<(String, String)> {
    let directory = dunce::canonicalize(directory).ok()?;
    let mut matches = Vec::new();
    for workspace in snapshot["workspaces"].as_array().into_iter().flatten() {
        if workspace["hidden"] == true {
            continue;
        }
        let Some(id) = workspace["id"].as_str() else { continue };
        if roots(snapshot, id)
            .iter()
            .filter_map(|root| dunce::canonicalize(root).ok())
            .any(|root| directory.starts_with(&root))
        {
            matches.push((id.to_owned(), workspace["name"].as_str().unwrap_or(id).to_owned()));
        }
    }
    (matches.len() == 1).then(|| matches.remove(0))
}

fn task_owner(db: &rusqlite::Connection, session_id: &str) -> Result<Option<String>, String> {
    let initialized: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='task_inbox')",
            [],
            |row| row.get(0),
        )
        .map_err(error)?;
    if !initialized {
        return Ok(None);
    }
    db.query_row(
        "SELECT id FROM task_inbox WHERE json_extract(document,'$.sessionId')=?1
         AND state<>'dismissed' LIMIT 1",
        [session_id],
        |row| row.get(0),
    )
    .optional()
    .map_err(error)
}

fn busy(db: &rusqlite::Connection, session_id: &str) -> Result<bool, String> {
    let queued = if db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='host_queue')",
            [],
            |row| row.get::<_, bool>(0),
        )
        .map_err(error)?
    {
        db.query_row(
            "SELECT EXISTS(SELECT 1 FROM host_queue WHERE session_id=?1 AND status IN ('queued','running'))",
            [session_id],
            |row| row.get::<_, bool>(0),
        )
        .map_err(error)?
    } else {
        false
    };
    let running = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM host_commands WHERE session_id=?1 AND kind='agent.run' AND status IN ('accepted','running'))",
            [session_id],
            |row| row.get::<_, bool>(0),
        )
        .map_err(error)?;
    Ok(queued || running)
}

fn candidate(snapshot: &Value, db: &rusqlite::Connection, session: &Value) -> Result<Value, String> {
    let id = session["id"].as_str().ok_or("会话标识缺失")?;
    let current_id = session["workspaceId"].as_str().filter(|id| !id.is_empty());
    let current_name = workspace_name(snapshot, current_id);
    let (suggested_id, suggested_name, reason) = if let (Some(id), Some(name)) =
        (current_id, current_name.clone())
    {
        (Some(id.to_owned()), Some(name), "已有项目关联")
    } else if let Some(directory) = session["directory"].as_str() {
        match workspace_for_directory(snapshot, directory) {
            Some((id, name)) => (Some(id), Some(name), "工作目录匹配项目"),
            None => (None, None, "没有唯一的项目目录匹配"),
        }
    } else {
        (None, None, "会话没有工作目录")
    };
    let managed_task = task_owner(db, id)?;
    let is_busy = busy(db, id)?;
    let archived = session["archivedAt"].is_number();
    let scheduled = session["scheduleId"].is_string();
    let ordinary = session["mode"] == "single"
        && session["kind"] != "lumo"
        && !session["inboxId"].is_string()
        && !scheduled;
    let skip_reason = if archived {
        Some("会话已归档")
    } else if managed_task.is_some() || session["inboxId"].is_string() {
        Some("会话已由任务管理")
    } else if is_busy {
        Some("会话正在执行")
    } else if scheduled {
        Some("定时会话不自动整理")
    } else if !ordinary {
        Some("仅支持普通单人会话")
    } else if suggested_id.is_none() {
        Some(reason)
    } else {
        None
    };
    let summary = excerpt(&recent_text(session), 700);
    Ok(json!({
        "sessionId": id,
        "title": session["name"],
        "currentWorkspaceId": current_id,
        "currentWorkspaceName": current_name,
        "suggestedWorkspaceId": suggested_id,
        "suggestedWorkspaceName": suggested_name,
        "matchReason": reason,
        "summary": summary,
        "lastActivity": last_activity(session),
        "messageCount": session["messages"].as_array().map_or(0, Vec::len),
        "managedTaskId": managed_task,
        "busy": is_busy,
        "archived": archived,
        "scheduled": scheduled,
        "skipReason": skip_reason,
        "assignable": skip_reason.is_none(),
    }))
}

fn options(args: &Value) -> (u64, usize, String) {
    let days = args["sinceDays"].as_u64().unwrap_or(DEFAULT_DAYS).clamp(1, MAX_DAYS);
    let limit = (args["limit"].as_u64().unwrap_or(20) as usize).clamp(1, MAX_ITEMS);
    let query = args["query"].as_str().unwrap_or("").trim().to_lowercase();
    (days, limit, query)
}

pub(super) fn preview(
    store: &HostStore,
    snapshot: &Value,
    parent: &str,
    args: &Value,
) -> Result<Value, String> {
    let owner = super::owner(snapshot, parent)?;
    let db = store.connection()?;
    let (days, limit, query) = options(args);
    let now = host_store::now();
    let cutoff = now.saturating_sub(days.saturating_mul(86_400_000));
    let mut items = snapshot["sessions"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|session| session["id"] != owner["id"])
        .filter(|session| session["kind"] != "lumo")
        .filter(|session| last_activity(session) >= cutoff)
        .filter(|session| {
            query.is_empty()
                || session["name"]
                    .as_str()
                    .unwrap_or("")
                    .to_lowercase()
                    .contains(&query)
                || recent_text(session).to_lowercase().contains(&query)
        })
        .map(|session| candidate(snapshot, &db, session))
        .collect::<Result<Vec<_>, _>>()?;
    items.sort_by(|a, b| {
        b["lastActivity"]
            .as_u64()
            .cmp(&a["lastActivity"].as_u64())
            .then_with(|| a["sessionId"].as_str().cmp(&b["sessionId"].as_str()))
    });
    items.truncate(limit);
    let fingerprint = host_store::fingerprint(&json!({
        "revision": snapshot["hostSessionRevision"],
        "sinceDays": days,
        "limit": limit,
        "query": query,
        "items": items.iter().map(|item| json!({
            "sessionId": item["sessionId"],
            "suggestedWorkspaceId": item["suggestedWorkspaceId"],
            "title": item["title"],
            "lastActivity": item["lastActivity"],
        })).collect::<Vec<_>>(),
    }));
    let mut groups = serde_json::Map::new();
    for item in &items {
        let key = item["suggestedWorkspaceId"]
            .as_str()
            .or(item["currentWorkspaceId"].as_str())
            .unwrap_or("unassigned");
        groups
            .entry(key.to_owned())
            .or_insert_with(|| json!({"workspaceId":if key=="unassigned" {Value::Null}else{json!(key)},"workspaceName":item["suggestedWorkspaceName"].as_str().or(item["currentWorkspaceName"].as_str()).unwrap_or("未关联项目"),"sessionIds":[]}))
            ["sessionIds"].as_array_mut().unwrap().push(item["sessionId"].clone());
    }
    Ok(json!({
        "fingerprint": fingerprint,
        "sinceDays": days,
        "items": items,
        "groups": groups.into_values().collect::<Vec<_>>(),
        "nextActions": [
            "对有唯一项目匹配的会话，可用 lumo_organize_apply 批量关联并重命名",
            "对仍无唯一匹配的会话，先向用户确认项目，再应用整理",
            "整理完成后，对有明确未完成事项的分组用 lumo_dispatch 创建任务"
        ],
    }))
}

fn location_for(
    snapshot: &Value,
    session: &Value,
    workspace_id: &str,
    name: Option<String>,
) -> Result<host_sessions::Location, String> {
    let project = project_work::project(snapshot, workspace_id)?;
    let directories = crate::projects::roots(project)
        .into_iter()
        .filter_map(|root| {
            Some(json!({"id":root["id"],"name":root["name"],"path":root["path"],"projectId":workspace_id}))
        })
        .collect::<Vec<_>>();
    let directory = session["directory"]
        .as_str()
        .filter(|path| Path::new(path).is_dir())
        .map(str::to_owned)
        .or_else(|| directories.first().and_then(|root| root["path"].as_str().map(str::to_owned)))
        .ok_or("目标项目没有可用工作目录")?;
    Ok(host_sessions::Location {
        directory,
        project_directories: directories,
        workspace_id: Some(workspace_id.to_owned()),
        workspace_ids: vec![workspace_id.to_owned()],
        name,
    })
}

pub(super) async fn apply(
    app: &AppHandle,
    run: &crate::engine::Process,
    args: &Value,
) -> Result<Value, String> {
    let hub = app.state::<crate::Hub>();
    let parent = run.request.session_id.clone();
    let command = args["requestId"]
        .as_str()
        .ok_or("缺少整理请求标识")?
        .to_owned();
    let input_items = args["items"].as_array().ok_or("缺少整理项目")?;
    if input_items.is_empty() || input_items.len() > MAX_ITEMS {
        return Err("整理项目数量需为 1–40 项".into());
    }
    let file = hub.file.clone();
    let store = hub.host.clone();
    let app = app.clone();
    let args = args.clone();
    let _lock = hub.save_lock.lock().await;
    tauri::async_runtime::spawn_blocking(move || {
        let snapshot = crate::host_snapshot::load_compact(&file, &store)?;
        host_store::valid_id(&command)?;
        let (since_days, limit, query) = options(&args);
        let request_hash = host_store::fingerprint(&json!({
            "fingerprint": args["fingerprint"],
            "sinceDays": since_days,
            "limit": limit,
            "query": query,
            "items": args["items"],
        }));
        let db = store.connection()?;
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS lumo_organize_receipts(
                parent_id TEXT NOT NULL,
                request_id TEXT NOT NULL,
                fingerprint TEXT NOT NULL,
                result TEXT NOT NULL,
                PRIMARY KEY(parent_id, request_id)
            );",
        )
        .map_err(error)?;
        if let Some((previous, raw)) = db
            .query_row(
                "SELECT fingerprint,result FROM lumo_organize_receipts
                 WHERE parent_id=?1 AND request_id=?2",
                rusqlite::params![parent, command],
                |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
            )
            .optional()
            .map_err(error)?
        {
            if previous != request_hash {
                return Err("相同整理请求标识已用于不同内容".into());
            }
            let mut replay: Value = serde_json::from_str(&raw).map_err(error)?;
            replay["replayed"] = json!(true);
            return Ok(replay);
        }
        let preview = preview(
            &store,
            &snapshot,
            &parent,
            &json!({
                "sinceDays": since_days,
                "limit": limit,
                "query": query
            }),
        )?;
        if preview["fingerprint"] != args["fingerprint"] {
            return Err("整理预览已过期，请重新读取最近会话后再应用".into());
        }
        let allowed = preview["items"].as_array().into_iter().flatten().collect::<Vec<_>>();
        let sessions = snapshot["sessions"].as_array().ok_or("会话列表无效")?;
        let mut locations = BTreeMap::new();
        let mut changed = Vec::new();
        for input in args["items"].as_array().ok_or("缺少整理项目")? {
            let id = input["sessionId"].as_str().ok_or("整理项目缺少会话标识")?;
            if locations.contains_key(id) {
                return Err("整理项目不能重复包含同一会话".into());
            }
            let item = allowed
                .iter()
                .find(|candidate| candidate["sessionId"] == id)
                .ok_or("整理项目不在最近会话预览中")?;
            if item["assignable"] != true {
                return Err(item["skipReason"]
                    .as_str()
                    .unwrap_or("当前会话不能自动整理")
                    .to_owned());
            }
            let target = input["workspaceId"]
                .as_str()
                .or(item["suggestedWorkspaceId"].as_str())
                .ok_or("会话没有唯一项目匹配，请先确认项目")?;
            if item["suggestedWorkspaceId"].as_str() != Some(target) {
                return Err("自动整理只能应用预览给出的唯一项目匹配".into());
            }
            let session = sessions
                .iter()
                .find(|session| session["id"] == id)
                .ok_or("会话不存在")?;
            let location = location_for(
                &snapshot,
                session,
                target,
                input["name"].as_str().map(str::to_owned),
            )?;
            locations.insert(id.to_owned(), location);
            changed.push(json!({
                "sessionId": id,
                "workspaceId": target,
                "name": input["name"],
                "title": item["title"]
            }));
        }
        let tx = crate::task_inbox::write_transaction(&db)?;
        let host_command = format!("lumo-organize-{command}");
        let committed = host_sessions::commit_relocations(
            &tx,
            &host_command,
            &parent,
            &snapshot,
            locations,
        )?;
        let result = json!({
            "applied": true,
            "changed": changed,
            "publication": committed.publication,
            "message": "已整理会话项目关联。对有明确未完成事项的分组可以继续用 lumo_dispatch 创建任务。"
        });
        tx.execute(
            "INSERT INTO lumo_organize_receipts(parent_id,request_id,fingerprint,result)
             VALUES(?1,?2,?3,?4)",
            rusqlite::params![parent, command, request_hash, result.to_string()],
        )
        .map_err(error)?;
        tx.commit().map_err(error)?;
        if let Some(event) = committed.event {
            crate::host_execution::publish(&app, vec![event]);
        }
        crate::task_inbox::changed(&app);
        Ok(result)
    })
    .await
    .map_err(error)?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preview_matches_recent_unassigned_session_to_a_unique_project() {
        let root = std::env::temp_dir().join(format!("lumo-organize-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let project = root.join("repo");
        std::fs::create_dir_all(&project).unwrap();
        let store = HostStore::open(&root).unwrap();
        let snapshot = json!({
            "hostSessionRevision": 3,
            "lumoSettings": {},
            "workspaces": [{"id":"p","name":"仓库","path":project,"roots":[{"id":"r","name":"repo","path":project}]}],
            "sessions": [{"id":"manager","kind":"lumo","mode":"single","messages":[{"role":"user","blocks":[{"type":"text","text":"整理"}]}]},
                {"id":"chat","name":"散落登录修复","mode":"single","workspaceId":"","directory":project,"created":host_store::now(),"messages":[{"role":"user","time":host_store::now(),"blocks":[{"type":"text","text":"修复登录回跳并验证"}]}]}]
        });
        let preview = preview(&store, &snapshot, "manager", &json!({"sinceDays":30,"limit":20})).unwrap();
        assert_eq!(preview["items"][0]["suggestedWorkspaceId"], "p");
        assert_eq!(preview["items"][0]["assignable"], true);
        assert_eq!(preview["groups"][0]["workspaceId"], "p");
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn preview_keeps_overlapping_projects_unassigned() {
        let root = std::env::temp_dir().join(format!("lumo-organize-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let project = root.join("repo");
        std::fs::create_dir_all(&project).unwrap();
        let store = HostStore::open(&root).unwrap();
        let now = host_store::now();
        let snapshot = json!({
            "hostSessionRevision": 1,
            "workspaces": [
                {"id":"first","name":"第一个仓库","roots":[{"path":project}]},
                {"id":"second","name":"第二个仓库","roots":[{"path":project}]}
            ],
            "sessions": [
                {"id":"manager","kind":"lumo","mode":"single","messages":[]},
                {"id":"chat","name":"待确认","mode":"single","workspaceId":"","directory":project,
                 "created":now,"messages":[{"role":"user","time":now,"blocks":[{"type":"text","text":"检查重叠目录"}]}]}
            ]
        });
        let preview = preview(&store, &snapshot, "manager", &json!({})).unwrap();
        assert_eq!(preview["items"][0]["suggestedWorkspaceId"], Value::Null);
        assert_eq!(preview["items"][0]["assignable"], false);
        assert_eq!(preview["items"][0]["matchReason"], "没有唯一的项目目录匹配");
        assert_eq!(preview["items"][0]["skipReason"], "没有唯一的项目目录匹配");
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn preview_reports_archived_sessions_instead_of_hiding_them() {
        let root = std::env::temp_dir().join(format!("lumo-organize-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let project = root.join("repo");
        std::fs::create_dir_all(&project).unwrap();
        let store = HostStore::open(&root).unwrap();
        let now = host_store::now();
        let snapshot = json!({
            "hostSessionRevision": 1,
            "workspaces": [{"id":"p","name":"仓库","roots":[{"path":project}]}],
            "sessions": [
                {"id":"manager","kind":"lumo","mode":"single","messages":[]},
                {"id":"archived","name":"已归档","mode":"single","directory":project,
                 "archivedAt":now,"created":now,"messages":[{"role":"user","time":now,"blocks":[{"type":"text","text":"已归档工作"}]}]}
            ]
        });
        let preview = preview(&store, &snapshot, "manager", &json!({})).unwrap();
        assert_eq!(preview["items"].as_array().unwrap().len(), 1);
        assert_eq!(preview["items"][0]["archived"], true);
        assert_eq!(preview["items"][0]["assignable"], false);
        assert_eq!(preview["items"][0]["skipReason"], "会话已归档");
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn preview_reports_running_and_task_managed_sessions() {
        let root = std::env::temp_dir().join(format!("lumo-organize-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let project = root.join("repo");
        std::fs::create_dir_all(&project).unwrap();
        let store = HostStore::open(&root).unwrap();
        let db = store.connection().unwrap();
        db.execute_batch(
            "CREATE TABLE task_inbox(id TEXT PRIMARY KEY, document TEXT NOT NULL, state TEXT NOT NULL);",
        )
        .unwrap();
        db.execute(
            "INSERT INTO host_commands(command_id,session_id,kind,fingerprint,status,created_at,updated_at)
             VALUES('running-command','running','agent.run','fixture','running',1,1)",
            [],
        )
        .unwrap();
        db.execute(
            "INSERT INTO task_inbox(id,document,state) VALUES('managed-task','{\"sessionId\":\"managed\"}','started')",
            [],
        )
        .unwrap();
        let now = host_store::now();
        let message = |id: &str| {
            json!({"role":"user","time":now,"blocks":[{"type":"text","text":id}]})
        };
        let snapshot = json!({
            "hostSessionRevision": 1,
            "workspaces": [{"id":"p","name":"仓库","roots":[{"path":project}]}],
            "sessions": [
                {"id":"manager","kind":"lumo","mode":"single","messages":[]},
                {"id":"running","name":"执行中","mode":"single","directory":project,"created":now,"messages":[message("running")]},
                {"id":"managed","name":"任务管理中","mode":"single","directory":project,"created":now,"messages":[message("managed")]}
            ]
        });
        let preview = preview(&store, &snapshot, "manager", &json!({})).unwrap();
        let running = preview["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|item| item["sessionId"] == "running")
            .unwrap();
        assert_eq!(running["busy"], true);
        assert_eq!(running["skipReason"], "会话正在执行");
        assert_eq!(running["assignable"], false);
        let managed = preview["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|item| item["sessionId"] == "managed")
            .unwrap();
        assert_eq!(managed["managedTaskId"], "managed-task");
        assert_eq!(managed["skipReason"], "会话已由任务管理");
        assert_eq!(managed["assignable"], false);
        std::fs::remove_dir_all(root).unwrap();
    }
}
