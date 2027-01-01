use super::{
    composer, host_store, optional_id, project_data, str_arg, wire_text, Caller, HostStore,
};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

pub(super) struct Selection {
    pub session: String,
    pub run: String,
    pub message: String,
    pub time: u64,
    pub base: Value,
    pub logical: Value,
    pub mode: String,
    pub project_info: Value,
    pub user: Value,
    pub cwd: PathBuf,
    pub existing: bool,
}

pub(super) fn authorize(db: &Connection, caller: &Caller, session: &str) -> Result<(), String> {
    let Caller::Paired(room) = caller else {
        return Ok(());
    };
    let exists: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM remote_tasks WHERE room=?1 AND session_id=?2)",
            params![room, session],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    if exists {
        Ok(())
    } else {
        Err("会话不属于这台配对设备".into())
    }
}

fn metadata(db: &Connection, caller: &Caller, session: &Value) -> Result<Value, String> {
    let previous: Option<String> = db.query_row(
        "SELECT conversation FROM remote_tasks WHERE session_id=?1 AND room=?2 ORDER BY created DESC,rowid DESC LIMIT 1",
        params![session["id"].as_str(), caller.room()],
        |row| row.get(0),
    ).optional().map_err(|error| error.to_string())?;
    let previous = project_data(previous);
    #[cfg(not(feature = "desktop"))]
    if matches!(caller, Caller::Workbench(_) | Caller::Local) && session["kind"] == "lumo" {
        return Ok(json!({"mode":"assistant","previous":previous}));
    }
    if matches!(caller, Caller::Paired(_)) || (cfg!(feature = "desktop") && previous.is_object()) {
        return Ok(previous);
    }
    let mode = if session["kind"] == "lumo" {
        "assistant"
    } else {
        session["mode"].as_str().unwrap_or("single")
    };
    Ok(json!({
        "mode": mode,
        "agentId": session["agentId"],
        "profileId": session["profileId"],
        "nativeModel": session["nativeModel"],
        "providerInstanceId": session["providerInstanceId"],
        "reasoningEffort": session["reasoningEffort"],
    }))
}

pub(crate) fn is_workbench_session(session: &Value) -> bool {
    !session["archivedAt"].is_number() && session["skydive"] != true
}

pub(super) fn index(snapshot: &Value, offset: usize) -> Value {
    const PAGE_SIZE: usize = 100;
    let mut sessions: Vec<_> = snapshot["sessions"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|session| is_workbench_session(session))
        .collect();
    sessions.sort_by_key(|session| std::cmp::Reverse(session["created"].as_u64()));
    let page: Vec<_> = sessions
        .iter()
        .skip(offset)
        .take(PAGE_SIZE)
        .map(|session| {
            json!({
                "id":session["id"], "name":session["name"], "workspaceId":session["workspaceId"],
                "agentId":session["agentId"], "mode":session["mode"], "kind":session["kind"],
                "created":session["created"],
            })
        })
        .collect();
    let next = offset.saturating_add(page.len());
    json!({"sessions":page,"nextOffset":(next < sessions.len()).then_some(next)})
}

pub(crate) fn active(db: &Connection, session: &str) -> Result<bool, String> {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM host_queue q
            LEFT JOIN host_queue_jobs j ON j.message_id=q.message_id
            LEFT JOIN host_commands c ON c.command_id=j.run_id
            WHERE q.session_id=?1 AND (q.status='queued'
              OR (q.status='running' AND (c.status IS NULL OR c.status IN ('accepted','running')))))
          OR EXISTS(SELECT 1 FROM host_teams WHERE session_id=?1 AND json_extract(document,'$.cleared')=0
           AND json_extract(document,'$.spec.team.status') IN ('active','waiting','paused','error'))
          OR EXISTS(SELECT 1 FROM host_executions WHERE session_id=?1 AND json_extract(document,'$.cleared')=0
           AND json_extract(document,'$.spec.execution.status')!='complete')",
        [session], |r|r.get(0),
    ).map_err(|e|e.to_string())
}

pub(super) fn select(
    db: &Connection,
    file: &Path,
    snapshot: &Value,
    caller: &Caller,
    key: &str,
    args: &Value,
    text: &str,
) -> Result<Selection, String> {
    let existing_id = optional_id(args, "sessionId")?;
    let session = existing_id
        .map(str::to_owned)
        .unwrap_or_else(|| format!("remote-session-{key}"));
    let mut base;
    let mode;
    let preserve_run_directory;
    if existing_id.is_some() {
        authorize(db, caller, &session)?;
        base = snapshot["sessions"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|item| item["id"] == session && is_workbench_session(item))
            .ok_or("会话已移除或归档")?
            .clone();
        use crate::host_preparation::role_dispatch;
        let bound_role = role_dispatch::bound_role(snapshot, &base).is_some();
        preserve_run_directory = bound_role && role_dispatch::fixed_role(snapshot, &base).is_none();
        if active(db, &session)? {
            return Err("请先处理当前任务；活动或暂停的团队可以通过团队控制入口继续".into());
        }
        let previous = if bound_role {
            json!({"mode":"single"})
        } else {
            metadata(db, caller, &base)?
        };
        mode = previous["mode"].as_str().unwrap_or("single").to_owned();
        #[cfg(not(feature = "desktop"))]
        if mode == "assistant" && previous.get("previous").is_some() {
            let saved = &snapshot["lumoSettings"];
            if saved["agentId"].is_string() {
                let mut changed = false;
                for field in ["agentId", "profileId", "nativeModel", "providerInstanceId", "reasoningEffort"] {
                    let prior = previous["previous"].get(field).unwrap_or(&base[field]);
                    let value = &saved[field];
                    changed |= prior.as_str().unwrap_or("") != value.as_str().unwrap_or("");
                    base[field] = value.clone();
                }
                if changed {
                    base["nativeIds"] = json!({});
                }
            }
        }
        for field in [
            "agentId",
            "profileId",
            "nativeModel",
            "providerInstanceId",
            "reasoningEffort",
        ] {
            if let Some(value) = previous.get(field) {
                base[field] = value.clone();
            }
        }
        if bound_role && (args.get("mode").is_some_and(|value| value != "single")
            || ["agentId", "profileId", "nativeModel", "providerInstanceId", "reasoningEffort"]
                .iter().any(|field| args.get(field).is_some_and(|value| value != &base[*field])))
        {
            return Err("本执行会话已绑定角色，请从任务详情改派或另起任务".into());
        }
        if args.get("mode").is_some_and(|value| value != &mode) {
            return Err("请新建会话切换执行模式".into());
        }
        if args
            .get("workspaceId")
            .is_some_and(|value| value != &base["workspaceId"])
        {
            return Err("原会话的项目已改变，请重新打开".into());
        }
    } else {
        preserve_run_directory = false;
        mode = args
            .get("mode")
            .map(|value| value.as_str().ok_or("执行模式无效"))
            .transpose()?
            .unwrap_or("single")
            .into();
        if !matches!(mode.as_str(), "single" | "assistant" | "team") {
            return Err("执行模式无效".into());
        }
        let project = match caller {
            Caller::Local => args["workspaceId"].as_str().ok_or("缺少 workspaceId")?,
            _ => str_arg(args, "workspaceId")?,
        };
        let agent = if mode == "assistant" {
            snapshot["lumoSettings"]["agentId"]
                .as_str()
                .filter(|id| !id.is_empty())
                .or_else(|| args["agentId"].as_str())
                .ok_or("请先配置管家 Agent")?
        } else {
            str_arg(args, "agentId")?
        };
        base = json!({"id":session,"workspaceId":project,"name":if mode=="assistant" {"Lumo 管家".into()}else{text.chars().take(60).collect::<String>()},"renamed":true,"agentId":agent,"profileId":"","mode":if mode=="team"{"team"}else{"single"},"roleIds":[],"permissionMode":"ask","contextIds":[],"status":"idle","messages":[],"nativeIds":{},"created":host_store::now()});
        if mode == "assistant" {
            for field in [
                "providerInstanceId",
                "profileId",
                "nativeModel",
                "reasoningEffort",
            ] {
                if let Some(value) = snapshot["lumoSettings"]
                    .get(field)
                    .filter(|v| v.is_string())
                {
                    base[field] = value.clone();
                }
            }
        }
    }
    // Legacy paired tasks cannot raise the workbench approval policy.
    if cfg!(feature = "desktop") || matches!(caller, Caller::Paired(_)) || base["permissionMode"].is_null() {
        base["permissionMode"] = json!("ask");
    }
    if let Some(agent) = optional_id(args, "agentId")? {
        if mode == "single" && base["agentId"] != agent {
            base["agentId"] = json!(agent);
            base["profileId"] = json!("");
            for field in ["nativeModel", "providerInstanceId", "reasoningEffort"] {
                base.as_object_mut().unwrap().remove(field);
            }
        }
    }
    let setting = |field: &str| -> Result<Option<&str>, String> {
        if args[field].is_null() {
            Ok(None)
        } else {
            optional_id(args, field)
        }
    };
    let profile = setting("profileId")?;
    let model = setting("nativeModel")?;
    if profile.is_some() && model.is_some() {
        return Err("请选择自定义模型配置或原生模型其中一项".into());
    }
    if mode != "single"
        && (profile.is_some()
            || model.is_some()
            || args.get("providerInstanceId").is_some()
            || args.get("reasoningEffort").is_some())
    {
        return Err("此模式沿用已保存的管家或角色执行配置".into());
    }
    if mode == "single" {
        for field in [
            "profileId",
            "nativeModel",
            "providerInstanceId",
            "reasoningEffort",
        ] {
            if args.get(field).is_some_and(Value::is_null) {
                base.as_object_mut().unwrap().remove(field);
            }
        }
    }
    if let Some(profile) = profile {
        base["profileId"] = json!(profile);
        base.as_object_mut().unwrap().remove("nativeModel");
    }
    if let Some(model) = model {
        base["nativeModel"] = json!(model);
        base["profileId"] = json!("");
    }
    for field in ["providerInstanceId", "reasoningEffort"] {
        if let Some(value) = setting(field)? {
            base[field] = json!(value);
        }
    }
    let project = base["workspaceId"].as_str().ok_or("项目不可用")?;
    let (cwd, project_info) = if preserve_run_directory {
        let directory = base["directory"].as_str()
            .filter(|path| Path::new(path).is_absolute())
            .and_then(|path| dunce::canonicalize(path).ok())
            .filter(|path| path.is_dir())
            .ok_or("原会话目录已不可用，请从任务详情核对工作区")?;
        let info = if project.is_empty() {
            Value::Null
        } else {
            let workspace = composer::workspace(snapshot, project)?;
            json!({"id":project,"name":workspace["name"].as_str().unwrap_or_default().chars().take(120).collect::<String>()})
        };
        (directory, info)
    } else if project.is_empty() && matches!(&mode[..], "assistant" | "single") {
        let cwd = crate::data_paths::managed_directory(file, "chats", &session)?;
        base["directory"] = json!(cwd);
        (PathBuf::from(cwd), Value::Null)
    } else {
        let workspace = composer::workspace(snapshot, project)?;
        let cwd = composer::workspace_directory(workspace)?;
        let info = json!({"id":project,"name":workspace["name"].as_str().unwrap_or_default().chars().take(120).collect::<String>()});
        (cwd, info)
    };
    let run = format!("remote-run-{key}");
    let message = format!("remote.message.{key}");
    #[cfg(not(feature = "desktop"))]
    let message = if matches!(caller, Caller::Workbench(_)) {
        args["requestId"].as_str().and_then(|id| uuid::Uuid::parse_str(id).ok())
            .map(|id| id.to_string()).unwrap_or(message)
    } else { message };
    let time = host_store::now();
    let user = json!({"id":message,"role":"user","name":"你","time":time,"blocks":[{"id":format!("remote.body.{key}"),"type":"text","text":text}],"contextIds":[],"mentionIds":[]});
    let mut logical = base.clone();
    hydrate(db, &mut logical)?;
    Ok(Selection {
        session,
        run,
        message,
        time,
        base,
        logical,
        mode,
        project_info,
        user,
        cwd,
        existing: existing_id.is_some(),
    })
}

pub(super) fn read(
    store: &HostStore,
    file: &Path,
    caller: &Caller,
    args: &Value,
) -> Result<Value, String> {
    let session_id = str_arg(args, "sessionId")?;
    let db = store.connection()?;
    authorize(&db, caller, session_id)?;
    let snapshot = crate::host_snapshot::load(file, store)?;
    let mut session = snapshot["sessions"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|s| s["id"] == session_id && is_workbench_session(s))
        .ok_or("会话已移除或归档")?
        .clone();
    let metadata = metadata(&db, caller, &session)?;
    hydrate(&db, &mut session)?;
    let mut remaining = 300_000;
    let messages: Vec<_> = session["messages"]
        .as_array()
        .ok_or("会话历史不可用")?
        .iter()
        .filter(|message| message["removedFromConversation"] != true)
        .collect();
    let end = args["before"]
        .as_u64()
        .map(|n| n as usize)
        .unwrap_or(messages.len())
        .min(messages.len());
    let start = end.saturating_sub(args["limit"].as_u64().unwrap_or(50).clamp(1, 100) as usize);
    let mut result = Vec::new();
    for message in messages[start..end].iter().rev() {
        if !matches!(
            message["role"].as_str(),
            Some("user" | "assistant" | "system")
        ) {
            continue;
        }
        let body = message["blocks"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|block| block["type"] == "text")
            .filter_map(|block| block["text"].as_str())
            .collect::<Vec<_>>()
            .join("\n");
        let (body, truncated) = wire_text(&body, 48000, &mut remaining);
        let attachments: Vec<_> = message["attachments"].as_array().into_iter().flatten().take(12)
            .map(|attachment|json!({"id":attachment["id"],"name":attachment["name"],"size":attachment["size"],"mime":attachment["mime"]})).collect();
        result.push(json!({"attachments":attachments,"id":message["id"],"role":message["role"],"name":message["name"],"time":message["time"],"text":body,"status":message["status"],"truncated":truncated}));
    }
    result.reverse();
    Ok(
        json!({"id":session_id,"name":session["name"],"workspaceId":session["workspaceId"],"agentId":session["agentId"],"messages":result,"conversation":metadata,"before":if start>0 {Some(start)}else{None}}),
    )
}

// Headless can read completed queue turns before a desktop renderer has saved
// their event projection. Keep original IDs, and prefer real projected messages.
pub(crate) fn hydrate(db: &Connection, session: &mut Value) -> Result<(), String> {
    let id = session["id"].as_str().ok_or("缺少会话标识")?.to_owned();
    let messages = session["messages"]
        .as_array_mut()
        .ok_or("会话历史格式无效")?;
    let mut known: std::collections::HashSet<_> = messages
        .iter()
        .filter_map(|m| m["id"].as_str().map(str::to_owned))
        .collect();
    let mut q=db.prepare("SELECT q.message,j.document,j.outcome FROM host_queue q JOIN host_queue_jobs j USING(message_id) WHERE q.session_id=?1 ORDER BY q.position").map_err(|e|e.to_string())?;
    let rows = q
        .query_map([&id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, Option<String>>(2)?,
            ))
        })
        .map_err(|e| e.to_string())?;
    for row in rows {
        let (user, spec, result) = row.map_err(|e| e.to_string())?;
        let user: Value = serde_json::from_str(&user).map_err(|e| e.to_string())?;
        let spec: crate::host_queue_runtime::PreparedTurn =
            serde_json::from_str(&spec).map_err(|e| e.to_string())?;
        let uid = user["id"].as_str().ok_or("消息标识无效")?.to_owned();
        if known.insert(uid.clone()) {
            insert_by_time(messages, user);
        }
        let result: Option<crate::host_execution::TurnResult> = match result {
            Some(raw) => Some(serde_json::from_str(&raw).map_err(|e| e.to_string())?),
            None => HostStore::execution_observation_in(db, &spec.request.run_id, true)?,
        };
        let Some(result) = result else {
            continue;
        };
        if result.text.is_empty() && ["accepted", "running"].contains(&result.status.as_str()) {
            continue;
        }
        let Some(assistant) = projected_reply(spec.assistant, result) else {
            continue;
        };
        let aid = assistant["id"].as_str().ok_or("回复标识无效")?.to_owned();
        if known.insert(aid) {
            let index = messages
                .iter()
                .position(|m| m["id"] == uid)
                .map(|i| i + 1)
                .unwrap_or(messages.len());
            messages.insert(index, assistant);
        }
    }
    // Read turns in their original order and only let the newest retry
    // replace a reply already present in the saved conversation.
    let mut query = db.prepare(
        "SELECT data, LAST_VALUE(json_extract(data,'$.message.runId')) OVER (
            PARTITION BY json_extract(data,'$.message.id') ORDER BY sequence
            ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING
        ) FROM host_events WHERE session_id=?1 AND kind IN ('team.turn','execution.turn')
        ORDER BY sequence",
    ).map_err(|e| e.to_string())?;
    let rows = query
        .query_map([&id], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?))
        })
        .map_err(|e| e.to_string())?;
    for row in rows {
        let (raw, latest_run) = row.map_err(|e| e.to_string())?;
        let mut data: Value = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
        let message = data["message"].take();
        let Some(message_id) = message["id"].as_str() else {
            continue;
        };
        let Some(run) = message["runId"].as_str() else {
            continue;
        };
        let retry = message["teamRunId"].is_string()
            && message["retryOf"].is_string()
            && latest_run.as_deref() == Some(run);
        let previous = if known.contains(message_id) {
            if !retry {
                continue;
            }
            let Some(index) = messages.iter().position(|old| {
                old["id"] == message_id
                    && old["runId"] != run
                    && old["teamRunId"] == message["teamRunId"]
                    && old["teamTaskId"] == message["teamTaskId"]
            }) else {
                continue;
            };
            Some(index)
        } else {
            None
        };
        let reply = match HostStore::execution_observation_in(db, run, true)? {
            Some(result) => projected_reply(message.clone(), result),
            None if retry => Some(message.clone()),
            None => None,
        };
        let Some(reply) = reply else { continue };
        if let Some(index) = previous {
            let prior_run = messages[index]["runId"].as_str().map(str::to_owned);
            let last = messages
                .iter()
                .rposition(|old| prior_run.as_deref().is_some_and(|run| old["runId"] == run))
                .unwrap_or(index);
            messages[last] = reply;
            messages.retain(|old| !prior_run.as_deref().is_some_and(|run| old["runId"] == run));
        } else {
            known.insert(message_id.to_owned());
            insert_by_time(messages, reply);
        }
    }
    Ok(())
}

fn insert_by_time(messages: &mut Vec<Value>, message: Value) {
    let time = message["time"].as_u64().unwrap_or(0);
    let index = messages
        .iter()
        .position(|prior| prior["time"].as_u64().is_some_and(|at| at > time))
        .unwrap_or(messages.len());
    messages.insert(index, message);
}

fn projected_reply(mut message: Value, result: crate::host_execution::TurnResult) -> Option<Value> {
    let id = message["id"].as_str()?.to_owned();
    let text = if message["teamRunId"].is_string() {
        crate::host_team::visible(&result.text)
    } else {
        result.text.as_str()
    };
    message["blocks"] = json!([{"id":format!("{id}-text"),"type":"text","text":text}]);
    message["status"] = json!(match result.status.as_str() {
        "succeeded" => "completed",
        "accepted" | "running" => "thinking",
        "cancelled" | "interrupted" => "cancelled",
        _ => "error",
    });
    Some(message)
}
