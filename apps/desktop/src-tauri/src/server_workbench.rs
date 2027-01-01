//! Workbench wire projection for an authorized desktop or mobile controller.
#[path = "server_workbench/files.rs"]
pub(crate) mod files;
#[path = "server_workbench/assistant.rs"]
mod assistant;
#[path = "server_workbench/conversation_settings.rs"]
pub(crate) mod conversation_settings;
#[path = "server_workbench/artifacts.rs"]
mod artifacts;
#[path = "server_workbench/tasks.rs"]
mod tasks;
#[path = "server_workbench/schedules.rs"]
pub(crate) mod schedules;

use crate::{
    host_sessions::{self, Change, Collection, Mutation},
    host_snapshot,
    host_store::{self, HostStore},
    remote_tasks::{self, conversation, str_arg, Caller},
    worker_host::{Host, Services},
};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde_json::{json, Value};
use std::{path::Path, sync::Arc};
use tokio::sync::Mutex;

#[derive(Default)]
pub(super) struct View {
    pub selected: Option<String>,
}

pub(super) async fn availability(app: &Host) -> Value {
    json!({
        "settings":{"onPower":false,"duringTasks":false,"launchAtLogin":false,
            "wakeBridge":false,"wakeMac":"","wakeBroadcast":""},
        "platform":std::env::consts::OS,"supported":false,"powerSource":"unknown",
        "preventingSleep":false,"activeTasks":app.runs().lock().await.len(),
        "error":"","loginRecovery":true,"unattendedLogout":true,"nativeTasks":true,
        "checkedAt":host_store::now()
    })
}

pub(crate) fn lookup<'a>(snapshot: &'a Value, id: &str) -> Result<&'a Value, String> {
    snapshot["sessions"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|session| session["id"] == id && session["skydive"] != true)
        .ok_or_else(|| "会话不存在".into())
}

fn latest_run(db: &Connection, session: &str) -> Result<Option<(String, String, String)>, String> {
    db.query_row(
        "SELECT t.id,t.room,COALESCE(j.run_id,t.run_id) FROM remote_tasks t
         LEFT JOIN host_queue_jobs j ON j.message_id=t.message_id
         WHERE t.session_id=?1 ORDER BY t.created DESC,t.rowid DESC LIMIT 1",
        [session],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    )
    .optional()
    .map_err(|error| error.to_string())
}

fn run_status(db: &Connection, session: &Value, run: Option<&str>) -> Result<String, String> {
    let mut status = None;
    if let Some(run) = run {
        status = db.query_row("SELECT status FROM host_commands WHERE command_id=?1", [run], |row| row.get::<_, String>(0))
            .optional().map_err(|error| error.to_string())?;
    }
    Ok(match status.as_deref() {
        Some("accepted" | "running") => "running",
        Some("succeeded") => "completed",
        Some("failed" | "interrupted") => "error",
        Some("cancelled") => "cancelled",
        _ => session["status"].as_str().unwrap_or("idle"),
    }.into())
}

fn device(file: &Path) -> Value {
    json!({"id": host_store::fingerprint(&json!(file)), "name":"Lumo Server"})
}

fn message_view(message: &Value, budget: &mut usize, full: bool) -> Value {
    let mut text = String::new();
    let mut blocks = vec![];
    for block in message["blocks"].as_array().into_iter().flatten().take(32) {
        if block["type"] != "text" {
            continue;
        }
        let value = block["text"].as_str().unwrap_or_default();
        let (body, truncated) = clip(value, (*budget).min(if full { 12000 } else { 1200 }));
        *budget -= body.len();
        if !text.is_empty() {
            text.push('\n');
        }
        text.push_str(body);
        blocks.push(json!({"id":block["id"],"type":"text","text":body,"truncated":truncated,"summary":{"label":"","detail":""}}));
    }
    let attachments: Vec<_> = message["attachments"].as_array().into_iter().flatten().take(12)
        .map(|item| json!({"id":item["id"],"name":item["name"],"size":item["size"],"mime":item["mime"]})).collect();
    json!({"id":message["id"],"time":message["time"],"role":message["role"],
        "artifacts":if full {artifacts::cards(message)} else {vec![]},
        "name":message["name"],"runId":message["runId"],"status":message["status"],
        "text":text,"blocks":blocks,"attachments":attachments})
}

fn clip(text: &str, max: usize) -> (&str, bool) {
    let end = text.floor_char_boundary(text.len().min(max));
    (&text[..end], end < text.len())
}

fn session_view(
    session: &Value,
    db: &Connection,
    selected: bool,
    before: Option<&str>,
    budget: &mut usize,
) -> Result<Value, String> {
    let id = session["id"].as_str().ok_or("会话标识无效")?;
    let last = latest_run(db, id)?;
    let mut session = session.clone();
    conversation::hydrate(db, &mut session)?;
    let all = session["messages"].as_array().ok_or("会话历史不可用")?;
    let end = before
        .map(|id| {
            all.iter()
                .position(|message| message["id"] == id)
                .ok_or("历史消息位置已失效，请刷新会话")
        })
        .transpose()?
        .unwrap_or(all.len());
    let mut messages: Vec<_> = all[..end]
        .iter()
        .rev()
        .take(if selected { 45 } else { 1 })
        .map(|message| message_view(message, budget, selected))
        .collect();
    messages.reverse();
    let status = run_status(db, &session, last.as_ref().map(|(_, _, run)| run.as_str()))?;
    let mut projection = json!({
        "id":id,"name":session["name"],"created":session["created"],
        "agentId":session["agentId"],"workspaceId":session["workspaceId"],"mode":session["mode"],
        "status":status,"busy":status=="running","messageView":if selected {"full"} else {"preview"},
        "messageTotal":all.len(),"messages":messages,"queuedMessages":[],"pendingApprovals":[],
        "permissionMode":session["permissionMode"],"profileId":session["profileId"],
        "providerInstanceId":session["providerInstanceId"],"reasoningEffort":session["reasoningEffort"],
        "nativeModel":session["nativeModel"],"roleIds":session["roleIds"],"contextIds":session["contextIds"],
        "kind":session["kind"],"pinnedAt":session["pinnedAt"],"archivedAt":session["archivedAt"]
    });
    if let Some((_, _, run)) = last {
        projection["executionToken"] = json!(run);
        if matches!(status.as_str(), "completed" | "error" | "cancelled") {
            projection["resultRunId"] = json!(run);
        }
    }
    Ok(projection)
}

fn snapshot_on(
    file: &Path,
    store: &HostStore,
    selected: Option<&str>,
    before: Option<&str>,
) -> Result<Value, String> {
    let snapshot = host_snapshot::load(file, store)?;
    let db = store.connection()?;
    let head = store.head()?.to_string();
    let mut ordered: Vec<_> = snapshot["sessions"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|session| session["skydive"] != true && session["id"].is_string())
        .collect();
    ordered.sort_by_key(|session| {
        (
            session["id"].as_str() != selected,
            session["archivedAt"].is_number(),
            std::cmp::Reverse(session["pinnedAt"].as_u64().unwrap_or(0)),
            std::cmp::Reverse(session["created"].as_u64().unwrap_or(0)),
        )
    });
    let mut budget = 130_000;
    let sessions: Vec<_> = ordered
        .iter()
        .take(100)
        .filter(|session| before.is_none() || session["id"].as_str() == selected)
        .map(|session| {
            let mut projection = session_view(
                session,
                &db,
                selected == session["id"].as_str(),
                before,
                &mut budget,
            )?;
            projection["detailVersion"] = json!(head);
            Ok::<_, String>(projection)
        })
        .collect::<Result<_, _>>()?;
    let collect = |key: &str, fields: &[&str]| -> Vec<Value> {
        snapshot[key]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|item| item["hidden"] != true && !item["archivedAt"].is_number())
            .take(100)
            .map(|item| {
                let fields = fields.iter().filter_map(|field| {
                    item.get(field)
                        .map(|value| (field.to_string(), value.clone()))
                });
                Value::Object(fields.collect())
            })
            .collect()
    };
    let task_version: String = db.query_row(
        "SELECT printf('%d:%d:%d',count(*),coalesce(max(updated_at),0),coalesce(sum(revision),0)) FROM task_inbox",
        [], |row| row.get(0),
    ).map_err(|error| error.to_string())?;
    let mut view =
        json!({"sessions":sessions,"taskCenterVersion":format!("{task_version}:{head}"),"updated":host_store::now(),"selectedSessionId":selected,
        "sessionIndexVersion":head,"sessionIndexTotal":ordered.len(),
        "workspaces":collect("workspaces",&["id","name","pinnedAt"]),
        "agents":collect("agents",&["id","name"]),
        "roles":collect("roles",&["id","name","agentId"]),
        "providerInstances":collect("providerInstances",&["id","name","agentId"]),
        "device":device(file),
        "capabilities":["workbench_conversations_v1","message_history","attachments","session_management",
            "project_browser","composer_catalog","send_receipt","session_cache","workspace_files_v1","task_checkpoints_v1","lumo","task_inbox_v1","task_center","schedule_external_notifications_v1","task_global_automation_v1","task_default_permission_v1","message_artifacts","artifact_pages",
            "task_defaults_v1","task_default_roles_v1","task_manual_dispatch_v1","task_board_placement_v1","task_execution_actions_v1","provider_instances","session_agent","session_reasoning","session_permission","session_mode"]});
    if crate::server_workflows::enabled(&snapshot) {
        view["capabilities"].as_array_mut().unwrap().push(json!("server_workflows_v1"));
    }
    Ok(view)
}

pub(super) async fn snapshot(
    app: &Host,
    selected: Option<&str>,
    before: Option<&str>,
) -> Result<Value, String> {
    let selected = selected.map(str::to_owned);
    let before = before.map(str::to_owned);
    let mut value = read(app, move |file, store| {
        snapshot_on(file, store, selected.as_deref(), before.as_deref())
    })
    .await?;
    let processes: Vec<_> = app.runs().lock().await.values().cloned().collect();
    for session in value["sessions"].as_array_mut().into_iter().flatten() {
        let id = session["id"].as_str().unwrap_or_default().to_owned();
        for process in processes
            .iter()
            .filter(|process| id == process.request.session_id)
        {
            let approvals = process.approvals.lock().await;
            if approvals.is_empty() {
                continue;
            }
            session["status"] = json!("approval");
            session["busy"] = json!(true);
            let messages = session["messages"].as_array_mut().unwrap();
            let mut pending = Vec::new();
            for (id, data) in approvals.iter().take(16) {
                let message_id = format!(
                    "approval.{}",
                    host_store::fingerprint(&json!([process.request.run_id, id]))
                );
                let mut approval = remote_tasks::approval_data(data);
                approval["id"] = json!(id);
                messages.push(json!({"id":message_id,"runId":process.request.run_id,
                    "name":process.request.agent.name,"role":"assistant","time":host_store::now(),
                    "text":"","status":"approval","approval":approval}));
                pending.push(json!({"messageId":message_id,"approval":approval}));
            }
            session["pendingApprovals"]
                .as_array_mut()
                .unwrap()
                .extend(pending);
        }
    }
    Ok(value)
}

pub(crate) async fn read<T: Send + 'static>(
    app: &Host,
    run: impl FnOnce(&Path, &HostStore) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let (file, store, lock) = (app.workspace_file(), app.store(), app.save_mutex());
    tokio::task::spawn_blocking(move || {
        let _save = lock.blocking_lock();
        run(&file, &store)
    })
    .await
    .map_err(|error| error.to_string())?
}

fn new_session(file: &Path, store: &HostStore, room: &str, args: &Value) -> Result<Value, String> {
    let requested = args["clientSessionId"]
        .as_str()
        .map(uuid::Uuid::parse_str)
        .transpose()
        .map_err(|_| "新会话请求标识无效")?;
    let id = requested.unwrap_or_else(uuid::Uuid::new_v4).to_string();
    let mode = args["mode"].as_str().unwrap_or("single");
    if !matches!(mode, "single" | "team") {
        return Err("会话模式无效".into());
    }
    let workbench = host_snapshot::load_compact(file, store)?;
    if let Ok(existing) = lookup(&workbench, &id) {
        if existing["remoteCreationId"] == id && existing["remoteCreationRoom"] == room {
            return Ok(json!({"id":id}));
        }
        return Err("会话请求标识已被使用".into());
    }
    let project = args["workspaceId"].as_str().ok_or("缺少 workspaceId")?;
    if !project.is_empty() && !workbench["workspaces"]
        .as_array()
        .into_iter()
        .flatten()
        .any(|item| item["id"] == project && item["hidden"] != true)
    {
        return Err("项目不存在".into());
    }
    let agent = args["agentId"]
        .as_str()
        .or_else(|| workbench["agents"].as_array()?.first()?["id"].as_str())
        .ok_or("请先配置 Agent")?;
    let mut selection_args = args.clone();
    selection_args["agentId"] = json!(agent);
    let (selection, _) = conversation_settings::selection(&workbench, &Value::Null, &selection_args)?;
    let permission = args.get("permissionMode").map(conversation_settings::permission)
        .transpose()?.unwrap_or(crate::types::PermissionMode::Ask);
    let mut session = json!({"id":id,"name":"新会话","mode":mode,"agentId":agent,"workspaceId":project,
        "permissionMode":permission,"status":"idle","created":host_store::now(),"messages":[],
        "nativeIds":{},"roleIds":[],"contextIds":[],"remoteCreationId":id,"remoteCreationRoom":room});
    session.as_object_mut().unwrap().extend(selection.as_object().unwrap().clone());
    if let Some(value) = args.get("roleIds") {
        session["roleIds"] = value.clone();
    }
    let mut db = store.connection()?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| error.to_string())?;
    host_sessions::commit_creation(
        &tx,
        &format!("remote.session.{id}"),
        &id,
        "remote.session.create",
        &workbench,
        &Mutation {
            changes: vec![],
            create: vec![session],
            invalidate_native: vec![],
            archive: Default::default(),
            relocate: Default::default(),
        },
    )?;
    tx.commit().map_err(|error| error.to_string())?;
    Ok(json!({"id":id}))
}

fn patch_session(file: &Path, store: &HostStore, args: &Value) -> Result<bool, String> {
    let id = str_arg(args, "sessionId")?;
    let snapshot = host_snapshot::load_compact(file, store)?;
    let session = lookup(&snapshot, id)?;
    let mut db = store.connection()?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| error.to_string())?;
    let busy: bool = tx.query_row("SELECT EXISTS(SELECT 1 FROM host_commands WHERE session_id=?1 AND status IN ('running','accepted') AND kind='agent.run')
        OR EXISTS(SELECT 1 FROM host_queue WHERE session_id=?1 AND status IN ('queued','running'))",
        [id], |row| row.get(0)).map_err(|error| error.to_string())?;
    let patch = if let Some(name) = args["name"].as_str() {
        let name = name.trim();
        if name.is_empty() || name.chars().count() > 120 {
            return Err("会话名称需为 1–120 个字符".into());
        }
        json!({"name":name,"renamed":true})
    } else {
        match args["action"].as_str() {
            Some("pin") => {
                json!({"pinnedAt":if session["pinnedAt"].is_number(){Value::Null}else{json!(host_store::now())}})
            }
            Some("archive") if !busy => json!({"archivedAt":host_store::now()}),
            Some("restore") if !busy => json!({"archivedAt":null}),
            Some("delete") if !busy => Value::Null,
            _ if busy => return Err("请先停止任务，再调整会话".into()),
            _ => return Err("会话操作无效".into()),
        }
    };
    let deleted = patch.is_null();
    host_sessions::commit_change(
        &tx,
        &format!("remote.session.{}", uuid::Uuid::new_v4()),
        id,
        &snapshot,
        Change {
            collection: Collection::Sessions,
            id: id.into(),
            value: patch,
        },
    )?;
    let tasks_changed = deleted && !crate::task_inbox::set_execution_session_missing_on(&tx, id, true)?.is_empty();
    tx.commit().map_err(|error| error.to_string())?;
    Ok(tasks_changed)
}

pub(crate) async fn manage_session(app: &Host, args: Value) -> Result<(), String> {
    if read(app, move |file, store| patch_session(file, store, &args)).await? {
        crate::task_inbox::changed(app);
    }
    Ok(())
}

pub(super) async fn dispatch(
    app: &Host,
    room: &str,
    method: &str,
    args: Value,
    view: Arc<Mutex<View>>,
) -> Result<Value, String> {
    let room = &format!("workbench:{room}");
    let caller = Caller::Workbench(room.clone());
    match method {
        "workflow_list" | "workflow_start" | "workflow_status" | "workflow_runs" |
        "workflow_answer" | "workflow_cancel" | "workflow_pause" | "workflow_resume" =>
            crate::server_workflows::request(app, method.trim_start_matches("workflow_"), args).await,
        "availability_status" => Ok(availability(app).await),
        "desktop_workspace" => files::dispatch(app, args).await,
        "get_message_artifact" => files::message_artifact(app, args).await,
        "lumo_open" => {
            let search = crate::cli_install::managed_path(
                app.workspace_file().parent().ok_or("应用目录不可用")?,
                app.agent_path(),
            );
            let id = read(app, move |file, store| assistant::open(file, store, &search)).await?;
            view.lock().await.selected = Some(id.clone());
            let snapshot = snapshot(app, Some(&id), None).await?;
            Ok(json!({"id":id,"snapshot":snapshot}))
        }
        "lumo_settings_get" | "lumo_settings_save" | "lumo_work_list" => {
            assistant::dispatch(app, method, args).await
        }
        method if method.starts_with("task_inbox_")
            || method.starts_with("task_automation_") || method.starts_with("task_defaults_") =>
        {
            tasks::dispatch(app, room, method, args).await
        }
        method if method.starts_with("schedule_") => schedules::dispatch(app, method, args).await,
        "snapshot" | "view_session" => {
            let session = args["sessionId"].as_str().map(str::to_owned);
            let selected = {
                let mut view = view.lock().await;
                if session.is_some() {
                    view.selected = session.clone();
                }
                view.selected.clone()
            };
            let result = snapshot(app, selected.as_deref(), None).await?;
            if method == "view_session" {
                let session = session.ok_or("缺少会话标识")?;
                let detail = result["sessions"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .find(|item| item["id"] == session)
                    .ok_or("会话不存在")?;
                let version = detail["detailVersion"].clone();
                if version == args["version"] {
                    return Ok(json!({"sessionId":session,"version":version,"unchanged":true}));
                }
                Ok(
                    json!({"sessionId":session,"version":version,"unchanged":false,"snapshot":result}),
                )
            } else {
                Ok(result)
            }
        }
        "session_index" => {
            let offset = args["offset"].as_u64().unwrap_or(0) as usize;
            let limit = args["limit"].as_u64().unwrap_or(100).clamp(1, 100) as usize;
            read(app, move |file, store| {
                let snapshot = host_snapshot::load_compact(file, store)?;
                let mut sessions: Vec<_> = snapshot["sessions"].as_array().into_iter().flatten()
                    .filter(|item| item["skydive"] != true).collect();
                sessions.sort_by_key(|item| std::cmp::Reverse(item["created"].as_u64()));
                let items: Vec<_> = sessions.iter().skip(offset).take(limit).map(|session| {
                    let mut item = (*session).clone();
                    for field in ["messages","nativeIds","directory","remoteCreationRoom","pluginContexts","deviceTask"] {
                        item.as_object_mut().unwrap().remove(field);
                    }
                    item["activity"] = session["created"].clone();
                    item
                }).collect();
                // Keep the projection allowlist identical to the normal wire snapshot.
                let keys = ["id","mode","kind","name","status","created","workspaceId","agentId","activity",
                    "pinnedAt","archivedAt","roleIds","inboxId","scheduleId","providerInstanceId"];
                let items: Vec<_> = items.into_iter().map(|item| Value::Object(keys.iter()
                    .filter_map(|key| item.get(*key).map(|value| (key.to_string(), value.clone()))).collect())).collect();
                Ok(json!({"items":items,"total":sessions.len(),"version":store.head()?.to_string()}))
            }).await
        }
        "message_history" => {
            let id = str_arg(&args, "sessionId")?;
            let page = snapshot(app, Some(id), Some(str_arg(&args, "before")?)).await?;
            page["sessions"]
                .as_array()
                .and_then(|items| items.first())
                .cloned()
                .ok_or_else(|| "会话不存在".into())
        }
        "get_message" => read(app, move |file, store| {
            let session_id = str_arg(&args, "sessionId")?;
            let message_id = str_arg(&args, "messageId")?;
            let snapshot = host_snapshot::load(file, store)?;
            let mut session = lookup(&snapshot, session_id)?.clone();
            conversation::hydrate(&store.connection()?, &mut session)?;
            let message = session["messages"].as_array().into_iter().flatten()
                .find(|message| message["id"] == message_id).ok_or("消息不存在")?;
            let blocks = || message["blocks"].as_array().into_iter().flatten();
            if args.get("blockId").is_some() {
                let block_id = str_arg(&args, "blockId")?;
                let text = blocks().find(|block| block["id"] == block_id)
                    .and_then(|block| block["text"].as_str())
                    .ok_or("执行记录不存在")?;
                let offset = args.get("offset")
                    .map(|value| value.as_u64().filter(|value| *value <= 9_007_199_254_740_991).ok_or("内容范围无效"))
                    .transpose()?.unwrap_or_default();
                let revision = host_store::fingerprint(&json!(text));
                if args.get("revision").is_some_and(|value| *value != revision) {
                    return Err("内容已变化，请重新读取。".into());
                }
                let mut byte_start = 0;
                let mut units = 0;
                for ch in text.chars() {
                    if units >= offset { break; }
                    units += ch.len_utf16() as u64;
                    byte_start += ch.len_utf8();
                }
                if units != offset {
                    return Err("内容范围无效".into());
                }
                let mut byte_end = byte_start;
                for ch in text[byte_start..].chars() {
                    if units + ch.len_utf16() as u64 > offset + 32_000 { break; }
                    units += ch.len_utf16() as u64;
                    byte_end += ch.len_utf8();
                }
                return Ok(json!({"revision":revision,"text":&text[byte_start..byte_end],
                    "nextOffset":(byte_end < text.len()).then_some(units)}));
            }
            if message["role"] != "user" {
                return Err("只能编辑用户消息".into());
            }
            let edit = args["edit"] == true;
            let text = blocks()
                .filter(|block| block["type"] == "text" && (!edit || !block["textReference"].is_object()))
                .filter_map(|block| block["text"].as_str()).collect::<Vec<_>>().join("\n");
            let attachments: Vec<_> = message["attachments"].as_array().into_iter().flatten()
                .map(|item| json!({"id":item["id"], "name":item["name"], "size":item["size"], "mime":item["mime"]}))
                .collect();
            let mut response = json!({"text":text,"attachments":attachments});
            if edit {
                response["mentionIds"] = json!(message["mentionIds"].as_array().cloned().unwrap_or_default());
            }
            Ok(response)
        }).await,
        "execution_state" | "session_environment" => {
            let environment = method == "session_environment";
            read(app, move |file, store| {
            let id = str_arg(&args, "sessionId")?;
            let snapshot = host_snapshot::load_compact(file, store)?;
            let session = lookup(&snapshot, id)?;
            let db = store.connection()?;
            let latest = latest_run(&db, id)?;
            let token = latest.map(|(_, _, run)| run);
            let status = run_status(&db, session, token.as_deref())?;
            let busy = matches!(status.as_str(), "running" | "thinking" | "approval");
            if environment {
                let project = session["workspaceId"].as_str().unwrap_or_default();
                let name = remote_tasks::composer::workspace(&snapshot, project).ok().and_then(|value| value["name"].as_str()).unwrap_or_default();
                let agent_id = session["agentId"].as_str().unwrap_or_default();
                let agent = remote_tasks::composer::agent(&snapshot, agent_id).ok().and_then(|value| value["name"].as_str()).unwrap_or_default();
                let profile = snapshot["profiles"].as_array().into_iter().flatten().find(|value| value["id"].is_string() && value["id"] == session["profileId"]);
                let model = profile.and_then(|value| value["name"].as_str()).or_else(|| session["nativeModel"].as_str()).unwrap_or_default();
                let permission = session["permissionMode"].as_str().unwrap_or("ask");
                return Ok(json!({"computer":device(file),"sessionId":id,
                    "project":{"id":project,"name":name,"directory":files::directory(file,&snapshot,session)?},
                    "executor":{"id":agent_id,"name":agent,"model":model},
                    "run":{"token":token,"status":status,"busy":busy},"permissionMode":permission,
                    "authorized":true,"checkedAt":host_store::now()}));
            }
            Ok(json!({"busy":busy,"executionToken":token,"status":status}))
        }).await
        }
        "browse_projects" => {
            read(app, move |_, _| {
                crate::remote_projects::browse(args["path"].as_str().unwrap_or(""))
            })
            .await
        }
        "select_project" => {
            let path = str_arg(&args, "path")?.to_owned();
            let (project, events) = read(app, move |file, store| {
                crate::remote_projects::select_host(file, store, &path)
            }).await?;
            crate::host_execution::publish(app, events);
            let workspace = json!({"id":project["id"],"name":project["name"]});
            Ok(json!({"workspace":workspace,"snapshot":snapshot(app,None,None).await?}))
        }
        "new_session" => {
            let room = room.to_owned();
            let result = read(app, move |file, store| {
                new_session(file, store, &room, &args)
            })
            .await?;
            view.lock().await.selected = result["id"].as_str().map(str::to_owned);
            Ok(result)
        }
        "manage_session" => {
            manage_session(app, args).await?;
            let selected = view.lock().await.selected.clone();
            snapshot(app, selected.as_deref(), None).await
        }
        "set_session_agent" | "set_session_permission" | "configure_session" => {
            let id = str_arg(&args, "sessionId")?.to_owned();
            match method {
                "set_session_agent" => conversation_settings::set_agent(app, id, args).await?,
                "configure_session" => conversation_settings::set_mode(app, id, args).await?,
                _ => conversation_settings::set_permission(app, id, conversation_settings::permission(&args["mode"])?).await?,
            }
            let selected = view.lock().await.selected.clone();
            snapshot(app, selected.as_deref(), None).await
        }
        "composer_catalog" | "agent_models" => {
            let mut args = args;
            if method == "agent_models" {
                if let Some(fields) = args.as_object_mut() {
                    for field in ["workspaceId", "providerInstanceId", "reasoningModel"] {
                        if fields.get(field).is_some_and(|value| {
                            value.is_null() || value.as_str() == Some("")
                        }) {
                            fields.remove(field);
                        }
                    }
                }
            }
            if let Some(id) = args["sessionId"].as_str().map(str::to_owned) {
                let session = read(app, move |file, store| {
                    Ok(lookup(&host_snapshot::load_compact(file, store)?, &id)?.clone())
                })
                .await?;
                for field in ["workspaceId", "agentId", "providerInstanceId"] {
                    if session[field].as_str().is_some_and(|value| !value.is_empty()) {
                        args[field] = session[field].clone();
                    }
                }
            }
            let target = if method == "composer_catalog" {
                "native_composer"
            } else {
                "native_models"
            };
            remote_tasks::dispatch(app, caller, target, args).await
        }
        "upload_begin" | "upload_chunk" | "upload_finish" | "upload_remove" => {
            remote_tasks::dispatch(app, caller, &format!("native_{method}"), args).await
        }
        "send_message" => {
            let mut payload = json!({"sessionId":str_arg(&args,"sessionId")?,"text":str_arg(&args,"text")?,
                "requestId":args["clientMessageId"].as_str().map(str::to_owned).unwrap_or_else(||uuid::Uuid::new_v4().to_string())});
            for (wire, native) in [
                ("mentionIds", "mentionIds"),
                ("attachmentIds", "uploadIds"),
                ("textReferences", "textReferences"),
                ("contextIds", "contextIds"),
            ] {
                if let Some(value) = args.get(wire) {
                    payload[native] = value.clone();
                }
            }
            let receipt = remote_tasks::dispatch(app, caller, "native_run", payload).await?;
            let binding = &receipt["conversation"];
            Ok(json!({"ok":true,"sessionId":receipt["sessionId"],"runId":receipt["runId"],
                "accepted":receipt["accepted"],"replayed":receipt["replayed"],"project":receipt["project"],
                "roleId":binding["roleId"],"roleName":binding["roleName"],
                "roleExecution":binding["roleExecution"],"lumoDispatchRoleId":binding["lumoDispatchRoleId"]}))
        }
        "message_receipt" => {
            let id = str_arg(&args, "clientMessageId")?;
            let key = host_store::fingerprint(&json!({"room":room,"request":id}));
            let session = str_arg(&args, "sessionId")?.to_owned();
            read(app, move |_, store| {
                let present: bool = store
                    .connection()?
                    .query_row(
                        "SELECT EXISTS(SELECT 1 FROM remote_tasks WHERE id=?1 AND session_id=?2)",
                        params![key, session],
                        |row| row.get(0),
                    )
                    .map_err(|error| error.to_string())?;
                Ok(json!({"accepted":present,"found":present}))
            })
            .await
        }
        "stop_run" => {
            let id = str_arg(&args, "sessionId")?.to_owned();
            let (task, room, run) =
                read(app, move |_, store| latest_run(&store.connection()?, &id))
                    .await?
                    .ok_or("任务已结束")?;
            if args["executionToken"]
                .as_str()
                .is_some_and(|token| token != run)
            {
                return Err("原执行已结束或已变化，请核对当前执行状态".into());
            }
            let owner = if room == "local-host" {
                Caller::Local
            } else {
                Caller::Workbench(room)
            };
            remote_tasks::dispatch(app, owner, "native_stop", json!({"id":task})).await
        }
        "respond_approval" => {
            let session = str_arg(&args, "sessionId")?;
            let message = str_arg(&args, "messageId")?;
            let allow = args["allow"].as_bool().ok_or("审批结果无效")?;
            let processes: Vec<_> = app
                .runs()
                .lock()
                .await
                .values()
                .filter(|process| process.request.session_id == session)
                .cloned()
                .collect();
            for process in processes {
                let id = process
                    .approvals
                    .lock()
                    .await
                    .keys()
                    .find(|id| {
                        args["approvalId"]
                            .as_str()
                            .is_none_or(|wanted| wanted == *id)
                            && message
                                == format!(
                                    "approval.{}",
                                    host_store::fingerprint(&json!([process.request.run_id, id]))
                                )
                    })
                    .cloned();
                if let Some(id) = id {
                    app
                        .approve(&process.request.run_id, &id, allow, args["answer"].as_str().map(str::to_owned))
                        .await?;
                    return Ok(json!({"ok":true}));
                }
            }
            Err("审批已过期".into())
        }
        _ => Err("不支持的远程操作".into()),
    }
}
