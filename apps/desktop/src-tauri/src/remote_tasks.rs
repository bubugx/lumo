//! Trusted paired phones submit durable work without a renderer. Remote
//! arguments select saved configuration; they never supply executable paths.
pub(crate) mod composer;
pub(crate) mod conversation;
pub(crate) mod local_acp;
mod team;
pub(crate) mod uploads;

use crate::{
    host_queue,
    host_queue_runtime::PreparedTurn,
    host_sessions,
    host_store::{self, HostStore},
};
use rusqlite::{params, OptionalExtension, TransactionBehavior};
use serde_json::{json, Value};
use crate::worker_host::{Host, Services};
#[cfg(feature = "desktop")]
use tauri::Manager;

#[derive(Clone)]
pub(crate) enum Caller {
    Local,
    Paired(String),
    #[cfg(not(feature = "desktop"))]
    Workbench(String),
}

impl Caller {
    fn room(&self) -> &str {
        match self {
            Self::Local => "local-host",
            Self::Paired(room) => room,
            #[cfg(not(feature = "desktop"))]
            Self::Workbench(room) => room,
        }
    }
}

pub fn initialize(store: &HostStore) -> Result<(), String> {
    let mut db = store.connection()?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| error.to_string())?;
    tx.execute_batch("CREATE TABLE IF NOT EXISTS remote_tasks(id TEXT PRIMARY KEY,room TEXT NOT NULL,fingerprint TEXT NOT NULL,session_id TEXT NOT NULL,message_id TEXT NOT NULL,run_id TEXT NOT NULL,text TEXT NOT NULL,created INTEGER NOT NULL,result TEXT,project TEXT); CREATE INDEX IF NOT EXISTS remote_tasks_room ON remote_tasks(room,created);").map_err(|error| error.to_string())?;
    for (column, statement) in [
        (
            "project",
            "ALTER TABLE remote_tasks ADD COLUMN project TEXT",
        ),
        (
            "conversation",
            "ALTER TABLE remote_tasks ADD COLUMN conversation TEXT",
        ),
    ] {
        let exists: bool = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM pragma_table_info('remote_tasks') WHERE name=?1)",
                [column],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;
        if !exists {
            tx.execute(statement, [])
                .map_err(|error| error.to_string())?;
        }
    }
    tx.execute(
        "CREATE INDEX IF NOT EXISTS remote_tasks_session ON remote_tasks(room,session_id,created)",
        [],
    )
    .map_err(|error| error.to_string())?;
    tx.commit().map_err(|error| error.to_string())
}

fn project_data(raw: Option<String>) -> Value {
    raw.and_then(|value| serde_json::from_str(&value).ok())
        .unwrap_or(Value::Null)
}
pub(crate) fn str_arg<'a>(args: &'a Value, key: &str) -> Result<&'a str, String> {
    args[key]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| format!("缺少 {key}"))
}

fn optional_id<'a>(args: &'a Value, key: &str) -> Result<Option<&'a str>, String> {
    args.get(key)
        .map(|value| {
            let id = value.as_str().ok_or_else(|| format!("{key} 格式无效"))?;
            host_store::valid_id(id)?;
            Ok(id)
        })
        .transpose()
}
// Match the desktop's prefix and suffix commands and interval limits.
fn execution_command(text: &str) -> Result<Option<(&'static str, &str, Option<u64>)>, String> {
    static SUFFIX: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    let text = text.trim();
    let (command, body) = text.split_once(char::is_whitespace).unwrap_or((text, ""));
    let prefix = command.to_ascii_lowercase();
    let suffix = SUFFIX.get_or_init(||regex::Regex::new(r"(?is)^(.*?[^a-z0-9_/.:-])/(goal|loop)(?:\s+(\d+(?:\.\d+)?(?:s|m|h|秒|分钟|小时)))?$").unwrap()).captures(text);
    let (kind, mut objective, suffix_interval) = match prefix.as_str() {
        "/goal" => ("goal", body.trim(), None),
        "/loop" => ("loop", body.trim(), None),
        _ => match suffix.as_ref() {
            Some(captures) => (
                if captures[2].eq_ignore_ascii_case("goal") {
                    "goal"
                } else {
                    "loop"
                },
                captures.get(1).unwrap().as_str().trim(),
                captures.get(3).map(|item| item.as_str()),
            ),
            None => return Ok(None),
        },
    };
    let mut interval = None;
    if kind == "loop" {
        interval = Some(300000);
        let prefix_interval = objective.split_once(char::is_whitespace);
        let duration = suffix_interval.or_else(|| prefix_interval.map(|(duration, _)| duration));
        if let Some(duration) = duration {
            for (unit, factor) in [
                ("分钟", 60000.),
                ("小时", 3600000.),
                ("秒", 1000.),
                ("m", 60000.),
                ("h", 3600000.),
                ("s", 1000.),
            ] {
                let lower = duration.to_ascii_lowercase();
                if let Some(amount) = lower
                    .strip_suffix(unit)
                    .filter(|value| {
                        !value.is_empty() && value.chars().all(|c| c.is_ascii_digit() || c == '.')
                    })
                    .and_then(|value| value.parse::<f64>().ok())
                {
                    let ms = amount * factor;
                    if !(10000.0..=86400000.0).contains(&ms) {
                        return Err("循环间隔需在 10 秒至 24 小时之间".into());
                    }
                    interval = Some(ms as u64);
                    if suffix_interval.is_none() {
                        objective = prefix_interval.unwrap().1.trim();
                    }
                    break;
                }
            }
        }
    }
    if objective.is_empty() {
        return Err("请输入持续任务目标内容".into());
    }
    Ok(Some((kind, objective, interval)))
}

pub(crate) fn submit(
    store: &HostStore,
    file: &std::path::Path,
    caller: &Caller,
    args: Value,
) -> Result<(Value, Vec<host_store::StoredEvent>), String> {
    let room = caller.room();
    let request = str_arg(&args, "requestId")?;
    host_store::valid_id(request)?;
    let text = str_arg(&args, "text")?;
    if text.trim().is_empty() || text.len() > 80000 || text.contains('\0') {
        return Err("任务内容为空或超过长度限制".into());
    }
    let key = host_store::fingerprint(&json!({"room":room,"request":request}));
    let hash = host_store::fingerprint(&args);
    let mut snapshot = crate::host_snapshot::load(file, store)?;
    crate::host_snapshot::valid_workspace(&snapshot)?;
    let mut db = store.connection()?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    let old: Option<(String, String, String, Option<String>, Option<String>)> = tx
        .query_row(
            "SELECT fingerprint,session_id,run_id,project,conversation FROM remote_tasks WHERE id=?1",
            [&key],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    if let Some((old, session, run, project, conversation)) = old {
        if old != hash {
            return Err("此请求已用于其他任务，请勿重复提交".into());
        }
        return Ok((
            json!({"id":key,"sessionId":session,"runId":run,"accepted":true,"replayed":true,"project":project_data(project),"conversation":project_data(conversation)}),
            vec![],
        ));
    }
    let selection = conversation::select(&tx, file, &snapshot, caller, &key, &args, text)?;
    let conversation::Selection {
        session,
        run,
        message,
        time,
        mut base,
        mut logical,
        mode,
        project_info,
        mut user,
        cwd,
        existing,
    } = selection;
    #[cfg(not(feature = "desktop"))]
    let settings = if existing && mode == "single" && matches!(caller, Caller::Local) {
        use crate::server_remote::workbench::{conversation_settings::MODEL_FIELDS, lookup};
        let previous = lookup(&snapshot, &session)?;
        let changed = |field: &str| previous[field].as_str().unwrap_or_default()
            != base[field].as_str().unwrap_or_default();
        let reset_context = MODEL_FIELDS[..4].iter().any(|field| changed(field));
        let patch: serde_json::Map<String, Value> = MODEL_FIELDS.iter()
            .filter(|field| changed(field))
            .map(|field| ((*field).to_owned(), base[*field].clone()))
            .collect();
        if reset_context {
            logical["nativeIds"] = json!({});
        }
        if patch.is_empty() {
            None
        } else {
            host_sessions::commit_session_settings(
                &tx, &format!("remote.settings.{key}"), &session, &snapshot,
                Value::Object(patch), reset_context,
            )?.event
        }
    } else {
        None
    };
    let project_id = base["workspaceId"].as_str().ok_or("项目不可用")?;
    let workspace = if project_id.is_empty() {
        &Value::Null
    } else {
        composer::refresh_resources(&mut snapshot, project_id)?;
        composer::workspace(&snapshot, project_id)?
    };
    let agent = base["agentId"].as_str().ok_or("缺少 Agent")?.to_owned();
    let profile_id = base["profileId"].as_str().unwrap_or_default().to_owned();
    let mut effective_args = args.clone();
    effective_args["mode"] = json!(mode);
    let target = crate::data_paths::attachment_root(file, Some(&session))?;
    let addressed = composer::prepare_message(
        &snapshot,
        workspace,
        &cwd,
        &agent,
        &effective_args,
        text,
        &mut user,
        &target,
        &logical,
    )?;
    uploads::import(file, room, &args, &mut user, &target)?;
    let bound_role = crate::host_preparation::role_dispatch::bound_role(&snapshot, &logical).is_some();
    if addressed && !bound_role
        && mode != "team"
        && (!args["profileId"].is_null() || !args["nativeModel"].is_null())
    {
        return Err("指定角色时使用该角色的模型配置".into());
    }
    if mode == "assistant" {
        let mentions = user["mentionIds"]
            .as_array_mut()
            .ok_or("引用格式无效")?;
        if !mentions.iter().any(|id| id == "lumo:guide") {
            mentions.push(json!("lumo:guide"));
        }
    }
    logical["messages"]
        .as_array_mut()
        .ok_or("会话历史格式无效")?
        .push(user.clone());
    let execution = execution_command(text)?;
    if execution.is_some() && (mode != "single" || addressed || bound_role || crate::concierge_prompt::is_lumo_turn(&logical)) {
        return Err("持续任务使用单 Agent 模式，请新建单 Agent 会话".into());
    }
    let mut metadata = json!({"mode":mode,"agentId":agent,"profileId":profile_id,"nativeModel":base["nativeModel"],"providerInstanceId":base["providerInstanceId"],"reasoningEffort":base["reasoningEffort"]});
    if let Some((kind, _, _)) = execution {
        metadata["executionKind"] = json!(kind);
    }
    let created = if existing {
        if mode == "team" || execution.is_some() {
            host_sessions::commit_lumo_message(&tx, &session, &snapshot, user.clone())?.event
        } else {
            None
        }
    } else {
        if mode == "team" || mode == "assistant" || execution.is_some() {
            base["messages"] = json!([user.clone()]);
        }
        let creation_command = format!("remote.create.{key}");
        base["hostCreationCommandId"] = json!(creation_command);
        host_sessions::commit_creation(
            &tx,
            &creation_command,
            &session,
            "remote.session.create",
            &snapshot,
            &host_sessions::Mutation {
                changes: vec![],
                create: vec![base.clone()],
                invalidate_native: vec![],
                archive: Default::default(),
                relocate: Default::default(),
            },
        )?
        .event
    };
    let mut events = if mode == "team" {
        let spec = team::prepare(&snapshot, &logical, &user, &run, &cwd)?;
        crate::host_team::submit_on(&tx, spec)?.1
    } else {
        let configuration = crate::host_preparation::execution_configuration(&snapshot);
        let plan = crate::host_preparation::prepare_with_history(
            crate::types::SingleTurnPreparation {
                configuration,
                session: logical,
                agent_id: agent.into(),
                profile_id: profile_id.into(),
                cwd: cwd.to_string_lossy().into(),
                run_id: run.clone(),
                assistant_id: format!("remote.assistant.{key}"),
                time,
                retry: false,
                queued: true,
            },
            file.parent(),
        )?;
        if plan.assistant["roleId"].is_string() {
            metadata["roleId"] = plan.assistant["roleId"].clone();
            metadata["roleName"] = plan.assistant["name"].clone();
            metadata["roleExecution"] = plan.assistant["roleExecution"].clone();
        }
        if plan.assistant["lumoDispatchRoleId"].is_string() {
            metadata["lumoDispatchRoleId"] = plan.assistant["lumoDispatchRoleId"].clone();
        }
        if let Some((kind, objective, interval_ms)) = execution {
            let mut request = plan.request;
            request.logical_turn = None;
            request.run_id = format!("{run}-turn");
            let mut assistant = plan.assistant;
            assistant["runId"] = json!(request.run_id);
            assistant["executionId"] = json!(run);
            let spec = crate::host_execution::Spec {
                execution: crate::host_execution::Execution {
                    id: run.clone(),
                    kind: kind.into(),
                    objective: objective.into(),
                    status: "active".into(),
                    created_at: time,
                    elapsed_ms: 0,
                    iterations: 0,
                    resumed_at: Some(time),
                    interval_ms,
                    next_run: None,
                    token_budget: None,
                    tokens_used: None,
                    native: false,
                    origin: Some("user".into()),
                    detail: None,
                    host_managed: true,
                },
                request,
                message: assistant,
            };
            HostStore::execution_submit_on(&tx, spec)?.1
        } else {
            let mut spec = PreparedTurn {
                request: plan.request,
                assistant: plan.assistant,
                resume_prompt: plan.resume_prompt,
                context_runs: plan.context_runs,
                predecessor: None,
                allow_failure: existing,
                immediate: false,
                require_confirmation: false,
                replay: false,
            };
            if existing && mode == "single" && matches!(caller, Caller::Local) {
                local_acp::restore(&tx, &snapshot, &base, &mut spec)?;
            }
            host_queue::mutate_on(
                &tx,
                &format!("remote.submit.{key}"),
                &session,
                host_queue::Mutation::Schedule {
                    message: user,
                    spec,
                },
            )?
            .1
        }
    };
    if let Some(e) = created {
        events.insert(0, e);
    }
    #[cfg(not(feature = "desktop"))]
    if let Some(e) = settings {
        events.insert(0, e);
    }
    tx.execute("INSERT INTO remote_tasks(id,room,fingerprint,session_id,message_id,run_id,text,created,project,conversation) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",params![key,room,hash,session,message,run,text,time as i64,project_info.to_string(),metadata.to_string()]).map_err(|e|e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok((
        json!({"id":key,"sessionId":session,"runId":run,"accepted":true,"replayed":false,"project":project_info,"conversation":metadata}),
        events,
    ))
}
#[cfg(test)]
pub(crate) fn list(store: &HostStore, room: &str) -> Result<Value, String> {
    list_filtered(store, room, None)
}

fn list_filtered(store: &HostStore, room: &str, run_id: Option<&str>) -> Result<Value, String> {
    let db = store.connection()?;
    let mut q=db.prepare("SELECT t.id,t.session_id,COALESCE(j.run_id,json_extract(j.document,'$.request.runId'),t.run_id),t.text,t.created,COALESCE(q.status,'unavailable'),CASE WHEN j.message_id IS NULL THEN t.result ELSE j.outcome END,t.project,t.conversation FROM remote_tasks t LEFT JOIN host_queue q ON q.message_id=t.message_id LEFT JOIN host_queue_jobs j ON j.message_id=t.message_id WHERE t.room=?1 AND (?2 IS NULL OR t.run_id=?2 OR j.run_id=?2 OR json_extract(j.document,'$.request.runId')=?2) ORDER BY t.created DESC,t.rowid DESC LIMIT 30").map_err(|e|e.to_string())?;
    let rows = q
        .query_map(params![room, run_id], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, i64>(4)?,
                r.get::<_, String>(5)?,
                r.get::<_, Option<String>>(6)?,
                r.get::<_, Option<String>>(7)?,
                r.get::<_, Option<String>>(8)?,
            ))
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    let mut tasks = vec![];
    // The relay accepts 1 MiB frames. Keep plaintext well below that after
    // JSON escaping, encryption and base64, including histories with long output.
    let mut remaining = 300_000usize;
    for (id, session, run, text, created, mut status, cached, project, metadata) in rows {
        let metadata = project_data(metadata);
        let mut team_view = Value::Null;
        let mut execution_view = Value::Null;
        let mut result = if metadata["mode"] == "team" {
            let value = crate::host_team::get(store, &run)?;
            status = match value.spec.team.status.as_str() {
                "active" => "running",
                "complete" => "completed",
                "waiting" => "waiting",
                "paused" => "paused",
                _ => "error",
            }
            .into();
            let view = value.view();
            let tasks: Vec<_> = value
                .spec
                .team
                .tasks
                .iter()
                .take(if run_id.is_some() { 100 } else { 30 })
                .map(|task| {
                    json!({"id":task.id,"title":wire_text(&task.title,1000,&mut remaining).0,
                    "roleId":task.role_id,"phase":task.phase,"status":task.status})
                })
                .collect();
            let detail = value
                .spec
                .team
                .detail
                .as_deref()
                .map(|detail| wire_text(detail, 2000, &mut remaining).0);
            let interaction = &view["teamRun"]["governance"]["interaction"];
            let interaction = if serde_json::to_vec(interaction)
                .map(|bytes| bytes.len())
                .unwrap_or(usize::MAX)
                <= 16000
            {
                interaction.clone()
            } else {
                json!({"id":interaction["id"],"kind":interaction["kind"],"question":"确认内容过长，请在电脑端查看","options":[],"truncated":true})
            };
            team_view = json!({"id":run,"status":value.spec.team.status,"detail":detail,"tasks":tasks,
                "taskCount":value.spec.team.tasks.len(),"interaction":interaction});
            if status == "completed" || status == "error" {
                let body = value
                    .outcomes
                    .iter()
                    .rev()
                    .find(|outcome| outcome.succeeded)
                    .map(|outcome| crate::host_team::visible(&outcome.text))
                    .unwrap_or_default();
                json!({"text":body,"status":if status=="completed"{"succeeded"}else{"failed"}})
            } else {
                Value::Null
            }
        } else if metadata["executionKind"].is_string() {
            let value = store.execution_get(&run)?.ok_or("持续任务已移除")?;
            status = if value.cleared {
                "cancelled"
            } else {
                match value.spec.execution.status.as_str() {
                    "active" => "running",
                    "complete" => "completed",
                    "paused" => "paused",
                    "blocked" => "waiting",
                    _ => "error",
                }
            }
            .into();
            execution_view = json!({"id":run,"kind":value.spec.execution.kind,"status":status,
                "iterations":value.spec.execution.iterations,"nextRun":value.spec.execution.next_run,
                "detail":value.spec.execution.detail});
            json!({"text":value.prior_text,"status":if status=="completed"{"succeeded"}else{status.as_str()}})
        } else if let Some(cached) = cached {
            {
                let value = serde_json::from_str::<Value>(&cached).unwrap_or(Value::Null);
                json!({"text":value["text"],"status":value["status"]})
            }
        } else if let Some(result) = store.execution_result(&run)? {
            let result = json!({"text":result.text.chars().take(64000).collect::<String>(),"status":result.status});
            db.execute(
                "UPDATE remote_tasks SET result=?2 WHERE id=?1",
                params![id, result.to_string()],
            )
            .map_err(|e| e.to_string())?;
            result
        } else {
            Value::Null
        };
        let text = wire_text(&text, 2_000, &mut remaining).0;
        if let Some(body) = result["text"].as_str() {
            let (body, truncated) = wire_text(body, 48_000, &mut remaining);
            result["text"] = json!(body);
            result["truncated"] = json!(truncated);
        }
        tasks.push(json!({"id":id,"sessionId":session,"runId":run,"text":text,"createdAt":created,"status":status,"result":result,"approvals":[],"project":project_data(project),"conversation":metadata,"team":team_view,"execution":execution_view}));
    }
    Ok(json!({"tasks":tasks}))
}
fn wire_text(text: &str, limit: usize, remaining: &mut usize) -> (String, bool) {
    let mut end = text.len().min(limit).min(*remaining / 6);
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    let value = text[..end].to_owned();
    *remaining = remaining.saturating_sub(serde_json::to_vec(&value).map(|v| v.len()).unwrap_or(0));
    (value, end < text.len())
}
pub(crate) fn approval_data(record: &Value) -> Value {
    let mut input = record
        .get("params")
        .or_else(|| record["request"].get("input"))
        .cloned()
        .unwrap_or(Value::Null);
    crate::engine::display_acp_tool_name(record["method"].as_str().unwrap_or(""), &mut input);
    let oversized = serde_json::to_vec(&input)
        .map(|bytes| bytes.len())
        .unwrap_or(usize::MAX)
        > 24000;
    if record["method"] == "item/fileChange/requestApproval" {
        // Direct mobile clients read description, not the native params. Keep
        // grantRoot separate from paths: one patch can ask for a wider scope.
        let describe = |fields: [&str; 5]| {
            let mut parts = Vec::new();
            for field in fields {
                if let Some(value) = input[field].as_str().filter(|v| !v.trim().is_empty()) {
                    if !parts.contains(&value) {
                        parts.push(value);
                    }
                }
            }
            parts.join("\n")
        };
        let description = describe(["fileChangePreview", "reason", "path", "file_path", "grantRoot"]);
        if oversized || description.encode_utf16().count() > 3000 {
            // Match the desktop relay's UTF-16 budget. Keep scope first when
            // clipped and direct the user to the host for the full request.
            let mut summary = describe(["grantRoot", "path", "file_path", "fileChangePreview", "reason"]);
            let mut units = 0;
            if let Some((end, _)) = summary.char_indices().find(|(_, c)| {
                units += c.len_utf16();
                units > 2999
            }) {
                summary.truncate(end);
                summary.push('…');
            }
            return json!({"title":"审批内容过长，请在电脑端查看","input":{},"truncated":true,
                "localOnly":true,"description":summary});
        }
        if !description.is_empty() {
            return json!({"title":"apply_patch","input":input,"question":false,
                "description":description});
        }
    }
    let title = input["reason"]
        .as_str()
        .or(input["toolCall"]["title"].as_str())
        .or(record["request"]["tool_name"].as_str())
        .unwrap_or("这项操作需要你确认");
    if oversized {
        return json!({"title":"审批内容过长，请在电脑端查看","input":{},"truncated":true});
    }
    json!({"title":title,"input":input,"question":input["questions"].is_array()})
}
fn assistant_work(store: &HostStore, session: &str) -> Result<Value, String> {
    let page = crate::task_inbox::concierge::task_page(store, session, 0, 100)?;
    let items:Vec<_>=page["items"].as_array().into_iter().flatten().map(|work|json!({"id":work["id"],"title":work["title"],"status":work["status"],"stage":work["stage"],"runId":work["runId"],"teamId":work["teamId"]})).collect();
    Ok(json!({"items":items,"total":page["total"]}))
}

fn managed_runs(store: &HostStore, task: &Value) -> Result<Vec<String>, String> {
    let mut runs = vec![str_arg(task, "runId")?.to_owned()];
    let team_runs = |id: &str| -> Result<Vec<String>, String> {
        Ok(crate::host_team::get(store, id)?
            .active
            .into_iter()
            .map(|attempt| attempt.run_id)
            .collect())
    };
    if task["conversation"]["executionKind"].is_string() {
        if let Some(run) = store
            .execution_get(&runs[0])?
            .and_then(|value| value.run_id)
        {
            runs.push(run);
        }
    }
    if task["conversation"]["mode"] == "team" {
        runs.extend(team_runs(&runs[0])?);
    }
    if task["conversation"]["mode"] == "assistant" {
        let work = assistant_work(store, str_arg(task, "sessionId")?)?;
        for item in work["items"].as_array().into_iter().flatten() {
            if let Some(id) = item["teamId"].as_str() {
                runs.extend(team_runs(id)?);
            } else if let Some(id) = item["runId"].as_str() {
                runs.push(id.into());
            }
        }
    }
    Ok(runs)
}

pub(crate) async fn dispatch(
    app: &Host,
    caller: Caller,
    method: &str,
    args: Value,
) -> Result<Value, String> {
    let room = caller.room();
    match method {
        "native_upload_begin"
        | "native_upload_chunk"
        | "native_upload_finish"
        | "native_upload_remove" => {
            let (file, save) = (app.workspace_file(), app.save_mutex());
            let room = room.to_owned();
            let method = method.to_owned();
            tokio::task::spawn_blocking(move || {

                let _lock = save.blocking_lock();
                uploads::dispatch(&file, &room, &method, &args)
            })
            .await
            .map_err(|e| e.to_string())?
        }
        "native_run" => {
            let (file, store, save) = (app.workspace_file(), app.store(), app.save_mutex());
            let (value, events) = tokio::task::spawn_blocking(move || {

                let _lock = save.blocking_lock();
                submit(&store, &file, &caller, args)
            })
            .await
            .map_err(|e| e.to_string())??;
            crate::host_execution::publish(app, events);
            if value["conversation"]["mode"] == "team" {
                crate::host_team_runtime::start(
                    app.clone(),
                    value["runId"].as_str().unwrap().into(),
                );
            } else if value["conversation"]["executionKind"].is_string() {
                crate::host_execution::start(app.clone(), value["runId"].as_str().unwrap().into());
            } else {
                crate::host_queue_runtime::start(
                    app.clone(),
                    value["sessionId"].as_str().unwrap().into(),
                );
            }
            Ok(value)
        }
        "native_tasks" | "native_run_status" => {
            let filter = if method == "native_run_status" {
                Some(str_arg(&args, "runId")?.to_owned())
            } else {
                None
            };
            let store = app.store();
            let room = room.to_owned();
            let mut value = tokio::task::spawn_blocking(move || {
                list_filtered(&store, &room, filter.as_deref())
            })
            .await
            .map_err(|e| e.to_string())??;
            let runs = app
                .runs()
                .lock()
                .await
                .values()
                .cloned()
                .collect::<Vec<_>>();
            if runs.is_empty() {
                return Ok(value);
            }
            let mut approval_budget = 90_000usize;
            for task in value["tasks"].as_array_mut().unwrap() {
                let mut approvals = Vec::new();
                let store = app.store();
                let descriptor = task.clone();
                let authorized_runs =
                    tokio::task::spawn_blocking(move || managed_runs(&store, &descriptor))
                        .await
                        .map_err(|e| e.to_string())??;
                for run in runs
                    .iter()
                    .filter(|run| authorized_runs.contains(&run.request.run_id))
                {
                    for (id, data) in run.approvals.lock().await.iter() {
                        let mut data = approval_data(data);
                        let size = serde_json::to_vec(&data)
                            .map(|bytes| bytes.len())
                            .unwrap_or(usize::MAX);
                        if size > approval_budget {
                            data = json!({"title":"审批详情超出当前列表容量，请在电脑端查看","input":{},"truncated":true});
                        } else {
                            approval_budget -= size;
                        }
                        approvals.push(json!({"id":id,"runId":run.request.run_id,"data":data}));
                        if approvals.len() >= 20 {
                            break;
                        }
                    }
                    if approvals.len() >= 20 {
                        break;
                    }
                }
                if !approvals.is_empty() {
                    task["status"] = json!("approval");
                }
                task["approvals"] = json!(approvals);
            }
            Ok(value)
        }
        "native_catalog" => {
            let (file, store, save) = (app.workspace_file(), app.store(), app.save_mutex());
            tokio::task::spawn_blocking(move || {

                let _lock = save.blocking_lock();
                let s = crate::host_snapshot::load(&file, &store)?;
                let select = |key: &str| {
                    s[key]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter(|v| v["hidden"] != true)
                        .take(100)
                        .map(|v| json!({"id":v["id"],"name":v["name"]}))
                        .collect::<Vec<_>>()
                };
                Ok(json!({"agents":select("agents"),"workspaces":select("workspaces"),"profiles":select("profiles"),"roles":composer::roles(&s).map(|role|json!({"id":role["id"],"name":role["name"]})).take(100).collect::<Vec<_>>(),"assistantAgentId":s["lumoSettings"]["agentId"],"providerInstances":s["providerInstances"].as_array().into_iter().flatten().take(100).map(|item|json!({"id":item["id"],"agentId":item["agentId"],"name":item["name"]})).collect::<Vec<_>>(),"composerCatalog":true,"conversations":true,"attachments":true}))
            })
            .await
            .map_err(|e| e.to_string())?
        }
        "local_sessions" if matches!(caller, Caller::Local) => {
            let (file, store, save) = (app.workspace_file(), app.store(), app.save_mutex());
            let offset = args["offset"].as_u64().and_then(|value| usize::try_from(value).ok()).unwrap_or(0);
            tokio::task::spawn_blocking(move || {

                let _lock = save.blocking_lock();
                let snapshot = crate::host_snapshot::load_compact(&file, &store)?;
                Ok(conversation::index(&snapshot, offset))
            }).await.map_err(|e| e.to_string())?
        }
        "native_session_read" | "native_assistant_work" => {
            let (file, store, save) = (app.workspace_file(), app.store(), app.save_mutex());
            let method = method.to_owned();
            tokio::task::spawn_blocking(move || {

                let _lock = save.blocking_lock();
                if method == "native_session_read" {
                    conversation::read(&store, &file, &caller, &args)
                } else {
                    let id = str_arg(&args, "sessionId")?;
                    conversation::authorize(&store.connection()?, &caller, id)?;
                    assistant_work(&store, id)
                }
            })
            .await
            .map_err(|e| e.to_string())?
        }
        "native_models" => {
            let (file, store, save) = (app.workspace_file(), app.store(), app.save_mutex());
            let params = args.clone();
            let (snapshot, mut agent, cwd) = tokio::task::spawn_blocking(move || {

                let _lock = save.blocking_lock();
                let snapshot = crate::host_snapshot::load_compact(&file, &store)?;
                let id = str_arg(&params, "agentId")?;
                let saved = composer::agent(&snapshot, id)?;
                let agent: crate::types::Agent =
                    serde_json::from_value(saved.clone()).map_err(|_| "Agent 配置无效")?;
                let cwd = optional_id(&params, "workspaceId")?
                    .map(|id| {
                        composer::workspace(&snapshot, id).and_then(composer::workspace_directory)
                    })
                    .transpose()?
                    .map(|path| path.to_string_lossy().into_owned());
                Ok::<_, String>((snapshot, agent, cwd))
            })
            .await
            .map_err(|e| e.to_string())??;
            agent.instance_id = optional_id(&args, "providerInstanceId")?.map(str::to_owned);
            if let Some(instance) = &agent.instance_id {
                if !snapshot["providerInstances"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .any(|value| value["id"] == *instance && value["agentId"] == agent.id)
                {
                    return Err("账号实例不可用".into());
                }
            }
            let protocol = agent.protocol.clone();
            let reasoning_model = optional_id(&args, "reasoningModel")?.map(str::to_owned);
            #[cfg(feature = "desktop")]
            let native = crate::discover_agent_models(app.state::<crate::Hub>(), agent, cwd, reasoning_model).await;
            #[cfg(not(feature = "desktop"))]
            let native = app.discover_models(agent, cwd, reasoning_model).await;
            let (models,error)=match native {
                Ok(models)=>(models.into_iter().take(250).map(|model|json!({"id":model["id"],"name":model["name"],"isDefault":model["isDefault"],"supportedReasoningEfforts":model["supportedReasoningEfforts"],"defaultReasoningEffort":model["defaultReasoningEffort"]})).collect::<Vec<_>>(),None),
                Err(_)=>(vec![],Some("无法读取 Agent 模型目录，可选择已保存的模型")),
            };
            let profiles: Vec<_> = if crate::engine::provider_capabilities(&protocol)
                .map(|c| c.custom_models)
                .unwrap_or(false)
            {
                snapshot["profiles"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .take(100)
                    .map(|value| json!({"id":value["id"],"name":value["name"]}))
                    .collect()
            } else {
                vec![]
            };
            let efforts: Vec<_> = if protocol == "codex" {
                ["low", "medium", "high", "xhigh"]
                    .iter()
                    .map(|value| json!({"reasoningEffort":value}))
                    .collect()
            } else {
                vec![]
            };
            Ok(
                json!({"native":models,"profiles":profiles,"reasoningEfforts":efforts,"error":error}),
            )
        }
        "native_composer" => {
            let (file, store, save) = (app.workspace_file(), app.store(), app.save_mutex());
            tokio::task::spawn_blocking(move || {

                let mut snapshot = {
                    let _lock = save.blocking_lock();
                    crate::host_snapshot::load(&file, &store)?
                };
                composer::refresh_resources(&mut snapshot, str_arg(&args, "workspaceId")?)?;
                let mut catalog = composer::catalog(&snapshot, &args)?;
                if let Some(session_id) = optional_id(&args, "sessionId")? {
                    let _lock = save.blocking_lock();
                    let history = conversation::read(&store, &file, &caller, &json!({"sessionId":session_id,"limit":30}))?;
                    if history["workspaceId"] != args["workspaceId"] {return Err("会话不属于当前项目".into());}
                    let mentions = catalog["mentions"].as_array_mut().unwrap();
                    for message in history["messages"].as_array().into_iter().flatten().rev() {
                        if !matches!(message["role"].as_str(),Some("user"|"assistant")) {continue;}
                        let text = message["text"].as_str().unwrap_or_default();
                        if text.trim().is_empty() {continue;}
                        mentions.push(json!({"id":format!("message:{}",message["id"].as_str().unwrap_or_default()),
                          "name":text.chars().take(70).collect::<String>(),"kind":"message","description":message["name"]}));
                    }
                }
                Ok(catalog)
            })
            .await
            .map_err(|e| e.to_string())?
        }
        "native_projects" => {
            let (file, store, save) = (app.workspace_file(), app.store(), app.save_mutex());
            let include_paths = args["includePaths"] == true;
            tokio::task::spawn_blocking(move || {

                let _lock = save.blocking_lock();
                crate::remote_projects::list_host(&file, &store, include_paths)
            })
            .await
            .map_err(|e| e.to_string())?
        }
        "native_project_create" => {
            let request_id = str_arg(&args, "requestId")?.to_owned();
            let name = str_arg(&args, "name")?.to_owned();
            let path = str_arg(&args, "path")?.to_owned();
            let (file, store, save) = (app.workspace_file(), app.store(), app.save_mutex());
            let room = room.to_owned();
            let (project, events) = tokio::task::spawn_blocking(move || {

                let _lock = save.blocking_lock();
                crate::remote_projects::create_host(
                    &file,
                    &store,
                    &room,
                    &request_id,
                    &name,
                    &path,
                )
            })
            .await
            .map_err(|e| e.to_string())??;
            crate::host_execution::publish(app, events);
            if args["includePath"] == true {
                Ok(project)
            } else {
                Ok(json!({"id":project["id"],"name":project["name"]}))
            }
        }
        "native_stop" | "native_approval" | "native_resume" | "native_team_control" => {
            let id = str_arg(&args, "id")?.to_owned();
            let room_key = room.to_owned();
            let store = app.store();
            let (session,run,metadata,message,revision)=tokio::task::spawn_blocking(move||{
                store.connection()?.query_row("SELECT t.session_id,COALESCE(j.run_id,json_extract(j.document,'$.request.runId'),t.run_id),t.conversation,t.message_id,q.revision FROM remote_tasks t LEFT JOIN host_queue q ON q.message_id=t.message_id LEFT JOIN host_queue_jobs j ON j.message_id=t.message_id WHERE t.id=?1 AND t.room=?2",params![id,room_key],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,Option<String>>(2)?,r.get::<_,String>(3)?,r.get::<_,Option<i64>>(4)?))).map_err(|_|"任务不属于这台配对设备".to_owned())
            }).await.map_err(|e|e.to_string())??;
            let metadata = project_data(metadata);
            if method == "native_approval" {
                let task = json!({"sessionId":session,"runId":run,"conversation":metadata});
                let target = optional_id(&args, "runId")?.unwrap_or(&run);
                let store = app.store();
                let authorized =
                    tokio::task::spawn_blocking(move || managed_runs(&store, &task))
                        .await
                        .map_err(|e| e.to_string())??;
                if !authorized.iter().any(|id| id == target) {
                    return Err("审批不属于此任务".into());
                }
                #[cfg(feature = "desktop")]
                crate::respond_approval(
                    app.clone(),
                    app.state::<crate::Hub>(),
                    target.into(),
                    str_arg(&args, "approvalId")?.into(),
                    args["allow"].as_bool().ok_or("审批结果无效")?,
                    args["answer"].as_str().map(str::to_owned),
                    None,
                )
                .await?;
                #[cfg(not(feature = "desktop"))]
                app.approve(
                    target, str_arg(&args, "approvalId")?,
                    args["allow"].as_bool().ok_or("审批结果无效")?,
                    args["answer"].as_str().map(str::to_owned),
                ).await?;
            } else if metadata["executionKind"].is_string() {
                let action = match method {
                    "native_stop" => "pause",
                    "native_resume" => "resume",
                    _ => str_arg(&args, "action")?,
                };
                let command = format!(
                    "remote.execution.{}",
                    host_store::fingerprint(&json!([room, uuid::Uuid::new_v4().to_string()]))
                );
                if action == "guide" {
                    let text = str_arg(&args, "text")?;
                    if text.len() > 80000 {
                        return Err("补充内容过长".into());
                    }
                    let user = json!({"id":format!("{command}-user"),"role":"user","name":"你","time":host_store::now(),"blocks":[{"id":format!("{command}-body"),"type":"text","text":text}]});
                    return Ok(crate::host_execution::execution_guide(
                        app.clone(),
                        run,
                        session,
                        user,
                    )
                    .await?
                    .unwrap_or(json!({"ok":true})));
                }
                if !matches!(action, "pause" | "resume" | "clear") {
                    return Err("不支持的持续任务操作".into());
                }
                return crate::host_execution::execution_control(
                    app.clone(),
                    command,
                    run,
                    session,
                    action.into(),
                )
                .await;
            } else if metadata["mode"] == "team" {
                let action = match method {
                    "native_stop" => "pause",
                    "native_resume" => "resume",
                    _ => str_arg(&args, "action")?,
                };
                let command = optional_id(&args, "requestId")?
                    .map(str::to_owned)
                    .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
                let command = format!(
                    "remote.team.{}",
                    host_store::fingerprint(&json!([room, command]))
                );
                if action == "respond" {
                    let response = crate::host_team::governance::Response {
                        interaction_id: str_arg(&args, "interactionId")?.into(),
                        answer: args["answer"].as_str().unwrap_or_default().into(),
                        approve: args["allow"] == true,
                        member: None,
                    };
                    crate::host_team_runtime::team_respond(
                        app.clone(),
                        command,
                        run,
                        session,
                        response,
                    )
                    .await?;
                    return Ok(json!({"ok":true}));
                }
                if !matches!(action, "pause" | "resume" | "guide") {
                    return Err("不支持的团队控制操作".into());
                }
                let user = if action == "guide" {
                    let text = str_arg(&args, "text")?;
                    if text.len() > 80000 {
                        return Err("补充内容过长".into());
                    }
                    Some(
                        json!({"id":format!("{command}-user"),"role":"user","name":"你","time":args["time"].as_u64().unwrap_or(0),"blocks":[{"id":format!("{command}-body"),"type":"text","text":text}]}),
                    )
                } else {
                    None
                };
                crate::host_team_runtime::team_control(
                    app.clone(),
                    command,
                    run,
                    session,
                    action.into(),
                    user,
                )
                .await?;
                return Ok(json!({"ok":true}));
            } else {
                if method == "native_team_control" {
                    return Err("当前任务不是团队".into());
                }
                let action = if method == "native_resume" {
                    "resume"
                } else {
                    "pause"
                };
                let command = optional_id(&args, "requestId")?
                    .map(str::to_owned)
                    .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
                let command = format!(
                    "remote.queue.{}",
                    host_store::fingerprint(&json!([room, command]))
                );
                let selected_revision = if action == "resume" {
                    args["revision"]
                        .as_u64()
                        .or(revision.map(|value| value as u64))
                } else {
                    None
                };
                crate::host_queue_runtime::queue_control(
                    app.clone(),
                    command,
                    session,
                    action.into(),
                    (action == "resume").then_some(message),
                    selected_revision,
                )
                .await?;
                if method == "native_stop" {
                    let _ = app.stop(run).await;
                }
            }
            Ok(json!({"ok":true}))
        }
        _ => Err("后台任务操作不存在".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn codex_file_approval_matches_the_mobile_card_fixture() {
        // The mobile component test consumes this same response without rebuilding its description.
        let card: Value = serde_json::from_str(include_str!(
            "../tests/fixtures/codex-mobile-approval.json"
        ))
        .unwrap();
        let record = json!({"method":"item/fileChange/requestApproval","params":card["input"]});
        assert_eq!(approval_data(&record), card);
    }

    #[test]
    fn codex_file_approval_mobile_description_preserves_scope_reason_and_fallbacks() {
        for (params, expected) in [
            (json!({"fileChangePreview":"+ docs/test","grantRoot":"docs","reason":"Review"}), "+ docs/test\nReview\ndocs"),
            (json!({"path":"a","file_path":"b","grantRoot":"docs"}), "a\nb\ndocs"),
            (json!({"grantRoot":"docs","reason":"Review"}), "Review\ndocs"),
            (json!({"grantRoot":"docs","path":"docs"}), "docs"),
            (json!({"fileChangePreview":"+ docs/test","grantRoot":null}), "+ docs/test"),
            (json!({"reason":"Review"}), "Review"),
            (json!({"reason":null,"grantRoot":null}), ""),
        ] {
            let data = approval_data(&json!({"method":"item/fileChange/requestApproval","params":params}));
            assert_eq!(data["input"], params);
            assert_eq!(data["description"].as_str().unwrap_or_default(), expected);
            assert_ne!(data["title"], "Review");
            assert!(data.get("localOnly").is_none());
        }
    }
    #[test]
    fn codex_file_approval_mobile_never_authorizes_a_clipped_scope() {
        for reason in ["😀".repeat(1600), "x".repeat(25000)] {
            let data = approval_data(&json!({"method":"item/fileChange/requestApproval",
                "params":{"fileChangePreview":"+ docs/test","reason":reason,"grantRoot":"docs"}}));
            assert_eq!(data["localOnly"], true);
            assert_eq!(data["input"], json!({}));
            let summary = data["description"].as_str().unwrap();
            assert!(summary.starts_with("docs\n+ docs/test\n"));
            assert!(summary.ends_with('…'));
            assert!(summary.encode_utf16().count() <= 3000);
        }
    }
    #[test]
    fn long_results_fit_the_encrypted_relay_and_approval_details_are_visible() {
        let mut remaining = 300_000;
        let source = "很长的结果\n\"".repeat(100_000);
        let values = (0..30)
            .map(|_| wire_text(&source, 48_000, &mut remaining).0)
            .collect::<Vec<_>>();
        assert!(serde_json::to_vec(&values).unwrap().len() < 310_000);
        let data = approval_data(&json!({"params":{"reason":"确认命令","command":"echo ok"}}));
        assert_eq!(data["title"], "确认命令");
        assert_eq!(data["input"]["command"], "echo ok");
    }
    #[test]
    fn durable_admission_is_idempotent_and_uses_valid_execution_paths() {
        let root =
            std::env::temp_dir().join(format!("lumo-native-remote-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let store = HostStore::open(&root.join("host")).unwrap();
        store.execution_schema().unwrap();
        host_queue::schema(&store).unwrap();
        crate::host_team::schema(&store).unwrap();
        store.connection().unwrap().execute_batch("CREATE TABLE remote_tasks(id TEXT PRIMARY KEY,room TEXT NOT NULL,fingerprint TEXT NOT NULL,session_id TEXT NOT NULL,message_id TEXT NOT NULL,run_id TEXT NOT NULL,text TEXT NOT NULL,created INTEGER NOT NULL,result TEXT); INSERT INTO remote_tasks VALUES('legacy','legacy-room','fingerprint','session','message','run','previous task',0,NULL);").unwrap();
        initialize(&store).unwrap();
        initialize(&store).unwrap();
        assert!(list(&store, "legacy-room").unwrap()["tasks"][0]["project"].is_null());
        let source: Value = serde_json::from_str(include_str!(
            "../../../../packages/protocol/fixtures/single-turn-preparation-v1.json"
        ))
        .unwrap();
        let mut snapshot = source["samples"][0]["input"]["configuration"].clone();
        let agent = snapshot["agents"][0]["id"].as_str().unwrap().to_owned();
        snapshot["version"] = json!(1);
        snapshot["sessions"] = json!([]);
        snapshot["plugins"] = json!([]);
        snapshot["hostEventCursor"] = json!(0);
        snapshot["hostSessionRevision"] = json!(0);
        snapshot["workspaces"] = json!([{"id":"project","name":"QA","path":root}]);
        snapshot["resources"] = json!([]);
        snapshot["roles"] = json!([]);
        let file = root.join("workspace.json");
        crate::storage::save(&file, &snapshot).unwrap();
        let args = json!({"requestId":"request-1","workspaceId":"project","agentId":agent,"text":"verify"});
        let (one, events) = submit(&store, &file, &Caller::Paired("room".into()), args.clone()).unwrap();
        assert!(!events.is_empty());
        crate::data_paths::run_artifacts(
            &root,
            one["sessionId"].as_str().unwrap(),
            one["runId"].as_str().unwrap(),
        )
        .unwrap();
        let (two, events) = submit(&store, &file, &Caller::Paired("room".into()), args.clone()).unwrap();
        assert_eq!(one["id"], two["id"]);
        assert_eq!(one["project"], json!({"id":"project","name":"QA"}));
        assert_eq!(two["project"], one["project"]);
        assert_eq!(
            list(&store, "room").unwrap()["tasks"][0]["project"],
            one["project"]
        );
        assert!(events.is_empty());
        let mut changed = args.clone();
        changed["text"] = json!("different");
        assert!(submit(&store, &file, &Caller::Paired("room".into()), changed).is_err());
        let mut invalid = args;
        invalid["requestId"] = json!("request-2");
        invalid["workspaceId"] = json!("missing");
        assert!(submit(&store, &file, &Caller::Paired("room".into()), invalid).is_err());
        assert_eq!(
            list(&store, "other-room").unwrap()["tasks"]
                .as_array()
                .unwrap()
                .len(),
            0
        );
        assert_eq!(
            list(&store, "room").unwrap()["tasks"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        let mut snapshot = crate::host_snapshot::load(&file, &store).unwrap();
        snapshot["roles"] = json!([{"id":"reviewer","name":"评审","agentId":agent,"configurationVersion":4}]);
        crate::storage::save(&file, &snapshot).unwrap();
        for (request, mentions, expected) in [
            ("role-direct", json!(["reviewer"]), "roleId"),
            ("role-delegated", json!(["lumo:guide","reviewer"]), "lumoDispatchRoleId"),
        ] {
            let input = json!({"requestId":request,"workspaceId":"project","agentId":agent,"text":"verify","mentionIds":mentions});
            let (receipt, _) = submit(&store,&file,&Caller::Paired("room".into()),input.clone()).unwrap();
            assert_eq!(receipt["conversation"][expected], "reviewer");
            let db = store.connection().unwrap();
            let (prepared, message): (String,String) = db.query_row(
                "SELECT j.document,q.message FROM host_queue_jobs j JOIN host_queue q USING(message_id)
                 WHERE json_extract(j.document,'$.request.runId')=?1",
                [receipt["runId"].as_str().unwrap()], |row| Ok((row.get(0)?, row.get(1)?)),
            ).unwrap();
            let prepared:Value=serde_json::from_str(&prepared).unwrap();
            let message:Value=serde_json::from_str(&message).unwrap();
            assert_eq!(message["directRoleIds"],json!(["reviewer"]));
            assert_eq!(prepared["assistant"][expected],"reviewer");
            let (replayed,events)=submit(&store,&file,&Caller::Paired("room".into()),input).unwrap();
            assert!(events.is_empty());
            assert_eq!(replayed["conversation"],receipt["conversation"]);
        }

        let role_directory = root.join("task-worktree");
        std::fs::create_dir(&role_directory).unwrap();
        std::fs::write(role_directory.join("task-evidence.txt"), "worktree evidence").unwrap();
        let mut snapshot = crate::host_snapshot::load(&file, &store).unwrap();
        snapshot["sessions"].as_array_mut().unwrap().push(json!({
            "id":"role-task","inboxId":"linked-task","name":"已绑定角色的执行会话","workspaceId":"project",
            "mode":"single","agentId":agent,"roleIds":["reviewer"],"directory":role_directory,
            "permissionMode":"ask","messages":[],"nativeIds":{},"created":1,"status":"idle"
        }));
        crate::storage::save(&file, &snapshot).unwrap();
        let original = json!({"requestId":"role-task-followup","sessionId":"role-task","text":"继续核对"});
        for (field, value) in [
            ("mode", json!("assistant")),
            ("mode", json!("team")),
            ("agentId", json!("other-agent")),
            ("mentionIds", json!(["lumo:guide"])),
        ] {
            let mut input = original.clone();
            input[field] = value;
            let err = submit(&store, &file, &Caller::Local, input).unwrap_err();
            assert!(err.contains("已绑定角色"), "{err}");
        }
        let mut input = original;
        input["mentionIds"] = json!(["file:task-evidence.txt"]);
        let (receipt, _) = submit(&store, &file, &Caller::Local, input).unwrap();
        assert_eq!(receipt["sessionId"], "role-task");
        assert_eq!(receipt["conversation"]["roleId"], "reviewer");
        let original_directory = store.connection().unwrap().query_row(
            "SELECT json_extract(document,'$.request.cwd') FROM host_queue_jobs
             WHERE json_extract(document,'$.request.runId')=?1",
            [receipt["runId"].as_str().unwrap()],
            |row| row.get::<_, String>(0),
        ).unwrap();
        assert_eq!(std::path::Path::new(&original_directory), dunce::canonicalize(role_directory).unwrap());

        let mut snapshot = crate::host_snapshot::load(&file, &store).unwrap();
        snapshot["sessions"].as_array_mut().unwrap().push(json!({
            "id":"role-chat","fixedRoleId":"reviewer","name":"角色会话","workspaceId":"",
            "mode":"single","agentId":agent,"roleIds":["reviewer"],"permissionMode":"ask",
            "messages":[],"nativeIds":{},"created":1,"status":"idle"
        }));
        snapshot["sessions"].as_array_mut().unwrap().push(json!({
            "id":"legacy-role-chat","name":"旧版角色会话","workspaceId":"",
            "mode":"single","agentId":agent,"roleIds":[],"permissionMode":"ask",
            "messages":[],"nativeIds":{},"created":1,"status":"idle"
        }));
        snapshot["roleRecords"] = json!({"conversations":[{
            "sessionId":"legacy-role-chat","workspaceId":"","roleId":"reviewer"
        }]});
        crate::storage::save(&file, &snapshot).unwrap();
        let (receipt, _) = submit(&store, &file, &Caller::Local, json!({
            "requestId":"open-role-chat","sessionId":"role-chat","text":"核对文档"
        })).unwrap();
        assert_eq!(receipt["conversation"]["roleId"], "reviewer");
        assert_eq!(receipt["conversation"]["roleExecution"]["userMessageId"],
            format!("remote.message.{}", receipt["id"].as_str().unwrap()));
        let (legacy, _) = submit(&store, &file, &Caller::Local, json!({
            "requestId":"reopen-legacy","sessionId":"legacy-role-chat","text":"继续核对"
        })).unwrap();
        assert_eq!(legacy["conversation"]["roleId"], "reviewer");
        assert!(legacy["conversation"]["roleExecution"]["assignment"].is_null());
        drop(store);
        std::fs::remove_dir_all(root).unwrap();
    }
}

pub(crate) async fn local_request(app: &Host, method: &str, params: Value) -> Result<Value, String> {
    match method {
        "project.list" => {
            dispatch(
                app,
                Caller::Local,
                "native_projects",
                json!({"includePaths":true}),
            )
            .await
        }
        "host.catalog" => {
            dispatch(app, Caller::Local, "native_catalog", json!({})).await
        }
        "host.models" => dispatch(app, Caller::Local, "native_models", params).await,
        "host.composer" => {
            dispatch(app, Caller::Local, "native_composer", params).await
        }
        "project.create" => {
            let mut params = params;
            params["includePath"] = json!(true);
            dispatch(app, Caller::Local, "native_project_create", params).await
        }
        "run.submit" => {
            let mut args = params;
            args["requestId"] = args
                .get("requestId")
                .cloned()
                .unwrap_or_else(|| json!(uuid::Uuid::new_v4().to_string()));
            dispatch(app, Caller::Local, "native_run", args).await
        }
        "task.list" => dispatch(app, Caller::Local, "native_tasks", json!({})).await,
        "session.list" => {
            dispatch(app, Caller::Local, "local_sessions", params).await
        }
        "run.status" => {
            let tasks =
                dispatch(app, Caller::Local, "native_run_status", params).await?;
            Ok(tasks["tasks"]
                .as_array()
                .and_then(|tasks| tasks.first())
                .cloned()
                .unwrap_or(Value::Null))
        }
        "session.read" => {
            dispatch(app, Caller::Local, "native_session_read", params).await
        }
        "assistant.work" => {
            dispatch(app, Caller::Local, "native_assistant_work", params).await
        }
        "run.approval" => {
            dispatch(app, Caller::Local, "native_approval", params).await
        }
        "run.resume" => dispatch(app, Caller::Local, "native_resume", params).await,
        "team.control" => {
            dispatch(app, Caller::Local, "native_team_control", params).await
        }
        "event.replay" => {
            let cursor = params["cursor"].as_u64().unwrap_or(0);
            let limit = params["limit"].as_u64().unwrap_or(100) as usize;
            let store = app.store();
            let replay = tokio::task::spawn_blocking(move || store.replay(cursor, None, limit))
                .await
                .map_err(|error| error.to_string())??;
            serde_json::to_value(replay).map_err(|error| error.to_string())
        }
        "run.cancel" => {
            let id = params["id"].as_str().ok_or("缺少任务标识")?;
            dispatch(app, Caller::Local, "native_stop", json!({"id":id})).await
        }
        _ => Err("Host 操作不存在".into()),
    }
}
