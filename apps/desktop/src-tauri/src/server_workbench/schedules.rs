use super::{artifacts, read, str_arg};
use crate::{
    host_preparation, host_queue, host_queue_runtime,
    host_sessions::{self, Change, Collection},
    host_snapshot,
    host_store::{self, HostStore, StoredEvent},
    remote_tasks::composer,
    schedule_timing::{self, MINUTE},
    task_inbox::write_transaction,
    types::SingleTurnPreparation,
    worker_host::{Host, Services},
};
use chrono::{Local, TimeZone};
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde_json::{json, Value};
use std::path::Path;

const FIELDS: &[&str] = &[
    "name",
    "prompt",
    "outputTarget",
    "workspaceId",
    "agentId",
    "profileId",
    "nativeModel",
    "reasoningEffort",
    "permissionMode",
    "frequency",
    "time",
    "intervalMinutes",
    "weekdays",
    "monthDay",
    "exclusions",
    "notificationChannelIds",
    "mentionIds",
];
const RETENTION_KEY: &str = "server_schedule_retention_days";

fn values<'a>(record: &'a Value, field: &str) -> impl Iterator<Item = &'a Value> {
    record[field].as_array().into_iter().flatten()
}

fn error(value: impl std::fmt::Display) -> String {
    value.to_string()
}

fn revision(plan: &Value) -> String {
    host_store::fingerprint(plan)
}

fn settings(file: &Path, input: &Value, snapshot: &Value) -> Result<Value, String> {
    let object = input.as_object().ok_or("计划内容无效")?;
    if object.keys().any(|field| !FIELDS.contains(&field.as_str())) {
        return Err("计划包含未支持的字段".into());
    }
    let mut draft = input.clone();
    let name = str_arg(input, "name")?.trim();
    if name.is_empty()
        || name.chars().count() > 160
        || name.chars().any(char::is_control)
        || !input["prompt"].as_str().is_some_and(|prompt| {
            !prompt.trim().is_empty() && prompt.len() <= 64_000 && !prompt.contains('\0')
        })
        || !matches!(
            input["permissionMode"].as_str(),
            Some("ask" | "auto" | "full")
        )
        || !matches!(
            input["frequency"].as_str(),
            Some("once" | "daily" | "weekdays" | "weekly" | "monthly" | "interval")
        )
        || !matches!(
            input["outputTarget"].as_str(),
            None | Some("result" | "task-inbox")
        )
        || !input["time"].is_string()
    {
        return Err("计划名称、指令、权限或频率无效".into());
    }
    draft["name"] = json!(name);
    let agent = composer::agent(snapshot, str_arg(input, "agentId")?)?;
    let workspace = input["workspaceId"].as_str().ok_or("项目标识无效")?;
    if !workspace.is_empty() {
        composer::workspace(snapshot, workspace)?;
    }
    let profile = input["profileId"].as_str().ok_or("模型标识无效")?;
    if !profile.is_empty()
        && (agent["protocol"] == "acp"
            || !values(snapshot, "profiles").any(|entry| entry["id"] == profile))
    {
        return Err("计划模型配置不可用".into());
    }
    if !input["notificationChannelIds"].is_null() {
        let ids = input["notificationChannelIds"]
            .as_array()
            .filter(|ids| {
                ids.len() <= 100
                    && ids.iter().all(|id| {
                        id.as_str()
                            .is_some_and(|id| !id.is_empty() && id.len() <= 128 && id != "system")
                    })
            })
            .ok_or("通知渠道无效")?;
        if !ids.is_empty() {
            let channels = crate::notifications::Notifications::channel_choices(
                file.parent().ok_or("应用目录不可用")?,
            )?;
            if ids.iter().any(|id| {
                !channels
                    .as_array()
                    .into_iter()
                    .flatten()
                    .any(|channel| channel["id"] == *id)
            }) {
                return Err("通知渠道已移除，请重新选择".into());
            }
        }
    }
    if let Some(mentions) = input.get("mentionIds").filter(|value| !value.is_null()) {
        if !mentions.as_array().is_some_and(|ids| {
            ids.len() <= 30
                && ids.iter().all(|id| {
                    id.as_str().is_some_and(|id| {
                        !id.is_empty() && id.len() <= 2057 && !id.chars().any(char::is_control)
                    })
                })
        }) {
            return Err("计划引用无效".into());
        }
    }
    for field in ["nativeModel", "reasoningEffort"] {
        if !input[field].is_null()
            && !input[field]
                .as_str()
                .is_some_and(|value| value.len() <= 250 && !value.chars().any(char::is_control))
        {
            return Err("计划模型选项无效".into());
        }
    }
    schedule_timing::exclusions(&input["exclusions"])?;
    Ok(draft)
}

struct Run {
    item: Value,
    result: Value,
}

fn run_view(db: &Connection, run: &Value) -> Result<Run, String> {
    let mut status = run["status"].as_str().unwrap_or("idle").to_owned();
    let mut dispatch = run["dispatchState"].as_str();
    let mut result = run["result"].clone();
    let mut detail = run["detail"].clone();
    if let Some(id) = run["hostRunId"].as_str() {
        let queue: Option<(String, Option<String>)> = db.query_row(
            "SELECT q.status,j.outcome FROM host_queue q JOIN host_queue_jobs j USING(message_id) WHERE q.message_id=?1 AND q.session_id=?2",
            params![id,run["sessionId"].as_str()], |row| Ok((row.get(0)?,row.get(1)?)),
        ).optional().map_err(error)?;
        if let Some((state, saved)) = queue {
            let text = saved
                .as_deref()
                .map(serde_json::from_str::<crate::host_execution::TurnResult>)
                .transpose()
                .map_err(error)?
                .map(|result| result.text);
            status = match state.as_str() {
                "queued" | "running" => "thinking",
                "completed" => "completed",
                "cancelled" | "removed" => "cancelled",
                _ => "error",
            }
            .into();
            if state == "running" {
                let waiting: bool = db.query_row(
                    "SELECT EXISTS(SELECT 1 FROM host_events a WHERE a.command_id=?1 AND a.kind='agent.approval'
                     AND NOT EXISTS(SELECT 1 FROM host_events b WHERE b.command_id=a.command_id
                      AND b.sequence>a.sequence AND (b.kind='agent.done' OR (b.kind='agent.approval_resolved'
                        AND json_extract(b.data,'$.id')=json_extract(a.data,'$.id')))))",
                    [id], |row| row.get(0),
                ).map_err(error)?;
                if waiting {
                    status = "approval".into();
                }
            }
            dispatch = None;
            if let Some(text) = text {
                let message = json!({"role":"assistant","blocks":[{"type":"text","text":text}]});
                result = json!({"text":text,"files":artifacts::cards(&message)});
            }
            if state == "interrupted" {
                detail = json!("Server 已重启。此轮保留结果，可手动再运行。");
            }
        }
    }
    let terminal = matches!(status.as_str(), "completed" | "cancelled" | "error");
    Ok(Run {
        item: json!({"id":run["id"],"sessionId":run["sessionId"],"started":run["started"],
            "status":status,"dispatchState":dispatch,"detail":detail,
            "clearable":!pending_notification(run) && (dispatch==Some("not-started") || (terminal && dispatch.is_none())),
            "notification":run["notification"],
            "resultAvailable":result.is_object()}),
        result,
    })
}

fn visible_runs(
    db: &Connection,
    plan: &Value,
    offset: usize,
    limit: usize,
) -> Result<Vec<Value>, String> {
    values(plan, "runs")
        .skip(offset)
        .take(limit)
        .map(|run| run_view(db, run).map(|run| run.item))
        .collect()
}

fn busy(db: &Connection, plan: &Value) -> Result<bool, String> {
    for run in values(plan, "runs") {
        let view = run_view(db, run)?.item;
        if view["dispatchState"] == "unknown"
            || view["dispatchState"] == "starting"
            || matches!(view["status"].as_str(), Some("approval" | "thinking"))
        {
            return Ok(true);
        }
    }
    Ok(false)
}

fn view(db: &Connection, plan: &Value, detail: bool, preview: bool) -> Result<Value, String> {
    let mut data = json!({
        "id":plan["id"],"enabled":plan["enabled"],"nextRun":plan["nextRun"],"busy":busy(db, plan)?,
        "revision":if detail || preview {revision(plan)} else {String::new()},
        "viewRevision":revision(plan),"timezone":Local::now().format("%Z").to_string(),
        "runsTotal":values(plan,"runs").count(),"runs":visible_runs(db, plan, 0, if detail {50}else{1})?,
    });
    for field in FIELDS {
        if let Some(value) = plan.get(field).filter(|value| !value.is_null()) {
            data[*field] = value.clone();
        }
    }
    let prompt = plan["prompt"].as_str().unwrap_or("");
    if !detail {
        let end = if preview {
            prompt.floor_char_boundary(prompt.len().min(800))
        } else {
            0
        };
        data["prompt"] = json!(&prompt[..end]);
        data["promptTruncated"] = json!(preview && end < prompt.len());
    }
    Ok(data)
}

fn change(id: &str, plan: Value) -> Change {
    Change {
        collection: Collection::Schedules,
        id: id.into(),
        value: plan,
    }
}

fn publish_change(
    tx: &Transaction<'_>,
    snapshot: &Value,
    id: &str,
    value: Value,
) -> Result<Vec<StoredEvent>, String> {
    Ok(host_sessions::commit_change(
        tx,
        &format!("schedule.change.{}", uuid::Uuid::new_v4()),
        id,
        snapshot,
        change(id, value),
    )?
    .event
    .into_iter()
    .collect())
}

fn page(args: &Value) -> Result<usize, String> {
    if args["offset"].is_null() {
        return Ok(0);
    }
    args["offset"]
        .as_u64()
        .filter(|value| *value <= 100_000)
        .map(|value| value as usize)
        .ok_or("分页位置无效".into())
}

fn next(plan: &Value, at: i64) -> Result<i64, String> {
    schedule_timing::next_occurrence(plan, at).and_then(|value| {
        if value > at {
            Ok(value)
        } else {
            Err("请选择有效的未来执行时间".into())
        }
    })
}

fn with_next(plan: &mut Value, due: i64, now: i64) -> Result<(), String> {
    if plan["frequency"] == "once" {
        plan["enabled"] = json!(false);
        plan["nextRun"] = json!(0);
    } else {
        plan["nextRun"] = json!(schedule_timing::next_after_trigger(plan, due, now)?);
    }
    plan["lastTriggeredAt"] = json!(now);
    Ok(())
}

fn prepare_turn(
    file: &Path,
    snapshot: &Value,
    plan: &Value,
    run: &str,
    session: &Value,
    now: i64,
) -> Result<(Value, host_queue_runtime::PreparedTurn), String> {
    let mut snapshot = snapshot.clone();
    let project = str_arg(session, "workspaceId").unwrap_or("");
    let directory = if project.is_empty() {
        crate::data_paths::managed_directory(file, "chats", str_arg(session, "id")?)?
    } else {
        composer::refresh_resources(&mut snapshot, project)?;
        composer::workspace_directory(composer::workspace(&snapshot, project)?)?
            .into_os_string()
            .into_string()
            .map_err(|_| "项目目录编码无效")?
    };
    let workspace = if project.is_empty() {
        &Value::Null
    } else {
        composer::workspace(&snapshot, project)?
    };
    let prompt = str_arg(plan, "prompt")?;
    let text = if plan["outputTarget"] == "task-inbox" {
        format!("{prompt}\n\n{}", include_str!("schedule-inbox.txt").trim())
    } else {
        prompt.to_owned()
    };
    let mut user = json!({"id": run, "time":now,"role":"user","name":"你",
        "blocks":[{"id":format!("{run}-input"),"type":"text","text":text}], "mentionIds":[],"contextIds":[]});
    let mut selection = json!({});
    if plan["mentionIds"].is_array() {
        selection["mentionIds"] = plan["mentionIds"].clone();
    }
    composer::prepare_message(
        &snapshot,
        workspace,
        Path::new(&directory),
        str_arg(plan, "agentId")?,
        &selection,
        &text,
        &mut user,
        Path::new(&directory),
        session,
    )?;
    let mut logical = session.clone();
    logical["messages"] = json!([user]);
    let prepared = host_preparation::prepare_with_history(
        SingleTurnPreparation {
            configuration: host_preparation::execution_configuration(&snapshot),
            session: logical,
            agent_id: str_arg(plan, "agentId")?.into(),
            profile_id: plan["profileId"].as_str().unwrap_or("").into(),
            cwd: directory,
            run_id: run.into(),
            assistant_id: format!("{run}-reply"),
            time: now as u64,
            retry: false,
            queued: true,
        },
        file.parent(),
    )?;
    Ok((
        user,
        host_queue_runtime::PreparedTurn {
            request: prepared.request,
            assistant: prepared.assistant,
            resume_prompt: prepared.resume_prompt,
            context_runs: prepared.context_runs,
            predecessor: None,
            allow_failure: false,
            immediate: false,
            require_confirmation: false,
            replay: false,
        },
    ))
}

// Advance the plan, append its next execution record, and enqueue its exact
// turn in the same transaction. The launcher only observes committed jobs.
fn enqueue(
    tx: &Transaction<'_>,
    file: &Path,
    snapshot: &Value,
    plan: &mut Value,
    now: i64,
) -> Result<(String, Vec<StoredEvent>), String> {
    let id = str_arg(plan, "id")?.to_owned();
    let unique = uuid::Uuid::new_v4().to_string();
    let run = format!("schedule-{unique}");
    let session_id = unique;
    let mut session = json!({"id":session_id,"name":plan["name"],"scheduleId":id,
        "workspaceId":plan["workspaceId"],"agentId":plan["agentId"],"profileId":plan["profileId"],
        "nativeModel":plan["nativeModel"],"reasoningEffort":plan["reasoningEffort"],
        "permissionMode":plan["permissionMode"],"roleIds":[],"contextIds":[],"nativeIds":{},
        "mode":"single","status":"idle","created":now,"messages":[]});
    let (message, spec) = prepare_turn(file, snapshot, plan, &run, &session, now)?;
    session["directory"] = json!(spec.request.cwd);
    if !plan["runs"].is_array() {
        plan["runs"] = json!([]);
    }
    let mut record = json!({
        "id":run,"hostRunId":run,"sessionId":session_id,"started":now,
        "status":"thinking","permissionMode":plan["permissionMode"],
    });
    record_notification(plan, &mut record);
    plan["runs"].as_array_mut().unwrap().insert(0, record);
    let mut events: Vec<_> = host_sessions::commit_scheduled_turn(
        tx,
        &format!("{run}-publish"),
        &session_id,
        snapshot,
        change(&id, plan.clone()),
        session,
    )?
    .event
    .into_iter()
    .collect();
    events.extend(
        host_queue::mutate_on(
            tx,
            &format!("{run}-queue"),
            &session_id,
            host_queue::Mutation::Schedule { message, spec },
        )?
        .1,
    );
    let conversation =
        json!({"mode":"single","agentId":plan["agentId"],"profileId":plan["profileId"]});
    let project = values(snapshot, "workspaces")
        .find(|project| project["id"] == plan["workspaceId"])
        .map(|project| json!({"id":project["id"], "name":project["name"]}));
    tx.execute("INSERT INTO remote_tasks(id,room,fingerprint,session_id,message_id,run_id,text,created,project,conversation)
        VALUES(?1,'local-host',?1,?2,?1,?1,?3,?4,?5,?6)",
        params![run,session_id,plan["prompt"].as_str(),now,project.map(|value| value.to_string()),conversation.to_string()],
    ).map_err(error)?;
    Ok((session_id, events))
}

fn clean(
    db: &Connection,
    plan: &mut Value,
    args: &Value,
    action: &str,
    before: Option<i64>,
) -> Result<usize, String> {
    let runs = plan["runs"].as_array().cloned().unwrap_or_default();
    let selected = args["runIds"].as_array().filter(|ids| {
        !ids.is_empty()
            && ids.len() <= 500
            && ids
                .iter()
                .all(|id| id.as_str().is_some_and(|id| !id.is_empty()))
    });
    let boundary = if action == "clear-selected" && selected.is_none() {
        let cursor = str_arg(args, "beforeRunId")?;
        Some(
            runs.iter()
                .position(|run| run["id"] == cursor)
                .ok_or("分界记录已移除，请重新选择")?,
        )
    } else {
        None
    };
    let mut retained = Vec::new();
    let mut count = 0;
    for (index, run) in runs.into_iter().enumerate() {
        let matches = if let Some(before) = before {
            run["started"].as_i64().is_some_and(|date| date < before)
        } else if let Some(ids) = selected {
            ids.contains(&run["id"])
        } else if let Some(boundary) = boundary {
            index > boundary
        } else {
            true
        };
        if matches && run_view(db, &run)?.item["clearable"] == true {
            count += 1;
        } else {
            retained.push(run);
        }
    }
    if boundary.is_some() && args["expectedCount"] != json!(count) {
        return Err("可清理的记录已变化，请重新选择范围".into());
    }
    plan["runs"] = json!(retained);
    Ok(count)
}

type Outcome = (Value, Option<String>, Vec<StoredEvent>);

fn action(
    file: &Path,
    store: &HostStore,
    snapshot: &Value,
    args: &Value,
    creator: Option<&str>,
) -> Result<Outcome, String> {
    let id = str_arg(args, "id")?;
    host_store::valid_id(id)?;
    let action = str_arg(args, "action")?;
    let old = values(snapshot, "schedules").find(|plan| plan["id"] == id);
    let db = store.connection()?;
    let tx = write_transaction(&db)?;
    let now = host_store::now() as i64;
    let mut plan = if action == "create" {
        if !(10..=100).contains(&id.len())
            || !id
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
        {
            return Err("计划请求标识无效".into());
        }
        let draft = settings(file, &args["draft"], snapshot)?;
        let signature = host_store::fingerprint(&draft);
        if let Some(old) = old {
            if old["serverCreateFingerprint"] != signature {
                return Err("该计划请求标识已用于不同内容".into());
            }
            return Ok((view(&tx, old, true, false)?, None, vec![]));
        }
        let mut plan = draft;
        plan["id"] = json!(id);
        plan["serverCreateFingerprint"] = json!(signature);
        plan["enabled"] = json!(true);
        plan["nextRun"] = json!(next(&plan, now)?);
        plan["runs"] = json!([]);
        if let Some(session) = creator {
            plan["createdBySessionId"] = json!(session);
        }
        plan
    } else {
        let old = old.ok_or("计划已移除")?;
        let rev = revision(old);
        let explicit = action == "clear-selected"
            && args["runIds"].is_array()
            && args["beforeRunId"].is_null();
        if !explicit && args["revision"] != rev {
            return Err("计划已更新，请重新打开后操作".into());
        }
        old.clone()
    };
    let mut session = None;
    let mut cleared = None;
    let events = match action {
        "run" => {
            if busy(&tx, &plan)? {
                return Err("计划仍在执行或等待核对".into());
            }
            let (id, events) = enqueue(&tx, file, snapshot, &mut plan, now)?;
            session = Some(id);
            events
        }
        "delete" => {
            if busy(&tx, &plan)? || values(&plan, "runs").any(pending_notification) {
                return Err("计划仍在执行、等待核对或发送通知".into());
            }
            let events = publish_change(&tx, snapshot, id, Value::Null)?;
            tx.commit().map_err(error)?;
            return Ok((json!({"deleted":true}), None, events));
        }
        control => {
            match control {
                "create" => {}
                "save" => {
                    let draft = settings(file, &args["draft"], snapshot)?;
                    plan.as_object_mut().unwrap().remove("scheduleError");
                    let calendar = [
                        "frequency",
                        "time",
                        "intervalMinutes",
                        "weekdays",
                        "monthDay",
                    ];
                    let changed = calendar.iter().any(|field| plan[*field] != draft[*field]);
                    let exclusions_changed = plan["exclusions"] != draft["exclusions"];
                    let pending = plan["nextRun"].as_i64().filter(|at| *at > now);
                    for field in FIELDS {
                        plan.as_object_mut().unwrap().remove(*field);
                        if let Some(value) = draft.get(*field) {
                            plan[*field] = value.clone();
                        }
                    }
                    if changed || exclusions_changed {
                        let after = if !changed && plan["frequency"] == "interval" {
                            pending.map_or(now, |at| {
                                at - plan["intervalMinutes"].as_i64().unwrap_or(0) * MINUTE
                            })
                        } else {
                            now
                        };
                        let time = schedule_timing::next_occurrence(&plan, after)?;
                        if time <= now {
                            return Err("请选择有效的未来执行时间".into());
                        }
                        plan["nextRun"] = json!(time);
                    }
                }
                "toggle" => {
                    let enabled = args["enabled"].as_bool().unwrap_or(plan["enabled"] != true);
                    if enabled && plan["enabled"] != true {
                        if plan["frequency"] == "once" {
                            let time = (plan["nextRun"].as_i64().unwrap_or(0).max(now + MINUTE)
                                + MINUTE
                                - 1)
                                / MINUTE
                                * MINUTE;
                            plan["time"] = json!(Local
                                .timestamp_millis_opt(time)
                                .single()
                                .ok_or("日历日期超出范围")?
                                .format("%Y-%m-%dT%H:%M")
                                .to_string());
                        }
                        plan["nextRun"] = json!(next(&plan, now)?);
                        plan.as_object_mut().unwrap().remove("scheduleError");
                    }
                    plan["enabled"] = json!(enabled);
                }
                "clear" | "clear-selected" => {
                    if control == "clear-selected"
                        && !args["runIds"].is_null()
                        && (!args["runIds"].as_array().is_some_and(|ids| {
                            !ids.is_empty()
                                && ids.len() <= 500
                                && ids
                                    .iter()
                                    .all(|id| id.as_str().is_some_and(|id| !id.is_empty()))
                        }) || !args["beforeRunId"].is_null())
                    {
                        return Err("请选择要清理的执行记录".into());
                    }
                    if args["beforeRunId"].is_string() && args["viewRevision"] != revision(&plan) {
                        return Err("执行记录已变化，请重新打开详情".into());
                    }
                    cleared = Some(clean(&tx, &mut plan, args, control, None)?);
                }
                "resolve" => {
                    let id = str_arg(args, "runId")?;
                    let run = plan["runs"]
                        .as_array_mut()
                        .and_then(|runs| runs.iter_mut().find(|run| run["id"] == id))
                        .ok_or("执行记录已移除")?;
                    if run["dispatchState"] != "unknown" {
                        return Err("只有待核对执行可执行此操作".into());
                    }
                    let sid = str_arg(run, "sessionId")?;
                    let accepted: bool = tx
                        .query_row(
                            "SELECT EXISTS(SELECT 1 FROM host_queue WHERE session_id=?1)",
                            [sid],
                            |row| row.get(0),
                        )
                        .map_err(error)?;
                    if accepted {
                        return Err("已有宿主接纳记录，请打开对应会话核对".into());
                    }
                    crate::host_store::seal_unaccepted_on(&tx, sid)?;
                    run["status"] = json!("idle");
                    run["dispatchState"] = json!("not-started");
                    run["detail"] = json!("未接纳的会话已封存。此轮不会补发。");
                }
                _ => return Err("计划操作无效".into()),
            }
            publish_change(&tx, snapshot, id, plan.clone())?
        }
    };
    let mut result = view(&tx, &plan, true, false)?;
    if let Some(count) = cleared {
        result["clearedRuns"] = json!(count);
    }
    tx.commit().map_err(error)?;
    Ok((result, session, events))
}

fn preferences(store: &HostStore, snapshot: &Value, args: &Value) -> Result<Value, String> {
    let db = store.connection()?;
    let prior: Option<i64> = db
        .query_row(
            "SELECT value FROM host_meta WHERE key=?1",
            [RETENTION_KEY],
            |row| row.get(0),
        )
        .optional()
        .map_err(error)?;
    let days = if args["days"].is_null() {
        prior
            .or(snapshot["scheduleRunRetentionDays"].as_i64())
            .unwrap_or(30)
    } else {
        let days = args["days"]
            .as_i64()
            .filter(|days| [0, 7, 30, 90].contains(days))
            .ok_or("记录保留时间无效")?;
        db.execute("INSERT INTO host_meta(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
            params![RETENTION_KEY,days]).map_err(error)?;
        days
    };
    Ok(json!({"days":days}))
}

fn request(file: &Path, store: &HostStore, method: &str, args: &Value) -> Result<Outcome, String> {
    let snapshot = host_snapshot::load_compact(file, store)?;
    if method == "schedule_action" {
        return action(file, store, &snapshot, args, None);
    }
    let db = store.connection()?;
    let value = match method {
        "schedule_refresh" => json!({"ok":true}),
        "schedule_channels" => crate::notifications::Notifications::channel_choices(
            file.parent().ok_or("应用目录不可用")?,
        )?,
        "schedule_preferences" => preferences(store, &snapshot, args)?,
        "schedule_list" => {
            let mut plans: Vec<_> = values(&snapshot, "schedules").collect();
            plans.sort_by_key(|value| {
                (
                    value["enabled"] != true,
                    value["nextRun"].as_i64().unwrap_or(0),
                )
            });
            let items = plans
                .iter()
                .skip(page(args)?)
                .take(30)
                .map(|plan| view(&db, plan, false, args["preview"] == true))
                .collect::<Result<Vec<_>, _>>()?;
            json!({"items":items,"total":plans.len()})
        }
        "schedule_get" | "schedule_runs" | "schedule_result" => {
            let id = str_arg(args, "id")?;
            let plan = values(&snapshot, "schedules")
                .find(|plan| plan["id"] == id)
                .ok_or("计划已移除")?;
            match method {
                "schedule_get" => view(&db, plan, true, false)?,
                "schedule_runs" => json!({"items":visible_runs(&db,plan,page(args)?,50)?,
                    "total":values(plan,"runs").count(),"viewRevision":revision(plan)}),
                _ => {
                    let run_id = str_arg(args, "runId")?;
                    let run = values(plan, "runs")
                        .find(|run| run["id"] == run_id)
                        .ok_or("运行记录已移除")?;
                    let Run { mut item, result } = run_view(&db, run)?;
                    let text: Vec<_> = result["text"]
                        .as_str()
                        .unwrap_or("")
                        .encode_utf16()
                        .collect();
                    let start = if args["offset"].is_null() {
                        0
                    } else {
                        args["offset"]
                            .as_u64()
                            .filter(|value| *value <= text.len() as u64)
                            .ok_or("结果位置无效")? as usize
                    };
                    let mut end = (start + 16000).min(text.len());
                    if text
                        .get(end)
                        .is_some_and(|code| (0xDC00..=0xDFFF).contains(code))
                    {
                        end -= 1;
                    }
                    item["text"] =
                        json!(String::from_utf16(&text[start..end]).map_err(|_| "结果位置无效")?);
                    item["nextOffset"] = json!((end < text.len()).then_some(end));
                    item["files"] = json!(values(&result, "files")
                        .take(100)
                        .cloned()
                        .collect::<Vec<_>>());
                    item
                }
            }
        }
        _ => return Err("计划操作无效".into()),
    };
    Ok((value, None, vec![]))
}

pub(super) async fn dispatch(app: &Host, method: &str, args: Value) -> Result<Value, String> {
    let method = method.to_owned();
    let (result, session, events) =
        read(app, move |file, store| request(file, store, &method, &args)).await?;
    if !events.is_empty() {
        app.publish(events);
    }
    if let Some(session) = session {
        host_queue_runtime::start(app.clone(), session);
    }
    Ok(result)
}

fn tick(file: &Path, store: &HostStore, retention: bool) -> Result<Outcome, String> {
    let snapshot = host_snapshot::load_compact(file, store)?;
    let db = store.connection()?;
    let now = host_store::now() as i64;
    let days = if retention {
        preferences(store, &snapshot, &Value::Null)?["days"]
            .as_i64()
            .unwrap_or(0)
    } else {
        0
    };
    for schedule in values(&snapshot, "schedules") {
        let mut plan = schedule.clone();
        let id = str_arg(schedule, "id")?;
        if days > 0
            && clean(
                &db,
                &mut plan,
                &Value::Null,
                "clear",
                Some(now - days * 86_400_000),
            )? > 0
        {
            let tx = write_transaction(&db)?;
            let events = publish_change(&tx, &snapshot, id, plan)?;
            tx.commit().map_err(error)?;
            return Ok((Value::Null, None, events));
        }
        let Some(due) = schedule["nextRun"]
            .as_i64()
            .filter(|at| *at > 0 && *at <= now)
        else {
            continue;
        };
        if schedule["enabled"] != true || busy(&db, schedule)? {
            continue;
        }
        let timing = schedule_timing::exclusions(&plan["exclusions"]).map(|rules| {
            schedule_timing::excluded_until(&rules, due).is_some()
                || schedule_timing::excluded_until(&rules, now).is_some()
        });
        let advance = with_next(&mut plan, due, now);
        let tx = write_transaction(&db)?;
        if let Err(reason) = advance {
            plan["enabled"] = json!(false);
            plan["nextRun"] = json!(0);
            plan["scheduleError"] = json!(reason);
        }
        let skip = timing != Ok(false) || plan["scheduleError"].is_string();
        if !skip {
            // Roll back every write from an unsuccessful reservation before
            // recording the failed attempt. Do not retry an uncertain commit.
            match enqueue(&tx, file, &snapshot, &mut plan, now) {
                Ok((session, events)) => {
                    tx.commit().map_err(error)?;
                    return Ok((Value::Null, Some(session), events));
                }
                Err(reason) => {
                    tx.rollback().map_err(error)?;
                    plan = schedule.clone();
                    with_next(&mut plan, due, now)?;
                    if !plan["runs"].is_array() {
                        plan["runs"] = json!([]);
                    }
                    let mut record = json!({
                        "id":uuid::Uuid::new_v4().to_string(),"sessionId":"","started":now,
                        "status":"error","dispatchState":"not-started","detail":reason,
                    });
                    record_notification(&plan, &mut record);
                    plan["runs"].as_array_mut().unwrap().insert(0, record);
                    let retry = write_transaction(&db)?;
                    let events = publish_change(&retry, &snapshot, id, plan)?;
                    retry.commit().map_err(error)?;
                    return Ok((Value::Null, None, events));
                }
            }
        }
        let events = publish_change(&tx, &snapshot, id, plan)?;
        tx.commit().map_err(error)?;
        return Ok((Value::Null, None, events));
    }
    Ok((Value::Null, None, vec![]))
}

pub(crate) async fn run(app: Host) {
    let mut cleanup_at = 0;
    loop {
        let now = host_store::now();
        let cleanup = now >= cleanup_at;
        match read(&app, move |file, store| tick(file, store, cleanup)).await {
            Ok((_, session, events)) => {
                let events_empty = events.is_empty();
                if !events_empty {
                    app.publish(events);
                }
                if let Some(session) = session {
                    host_queue_runtime::start(app.clone(), session);
                }
                if cleanup && events_empty {
                    cleanup_at = now + 3_600_000;
                }
            }
            Err(reason) => eprintln!("定时计划核对失败：{reason}"),
        }
        tokio::time::sleep(std::time::Duration::from_secs(2)).await;
    }
}

fn pending_notification(run: &Value) -> bool {
    run["notification"]["server"] == true && run["notification"]["state"] == "pending"
}

fn record_notification(plan: &Value, run: &mut Value) {
    let ids: Vec<_> = values(plan, "notificationChannelIds")
        .filter_map(Value::as_str)
        .filter(|id| *id != "system")
        .take(100)
        .collect();
    if !ids.is_empty() {
        run["notification"] = json!({"server":true,"state":"pending","channelIds":ids});
    }
}

struct PendingNotice {
    plan_id: String,
    run_id: String,
    channels: Vec<String>,
    title: String,
    text: String,
}

fn next_notice(file: &Path, store: &HostStore) -> Result<Option<PendingNotice>, String> {
    let snapshot = host_snapshot::load_compact(file, store)?;
    let db = store.connection()?;
    let locale = crate::language::host_locale();
    for plan in values(&snapshot, "schedules") {
        for run in values(plan, "runs").filter(|run| pending_notification(run)) {
            let result = run_view(&db, run)?;
            let status = match result.item["status"].as_str() {
                Some("completed") => locale.text("已完成", "Completed"),
                Some("error") => locale.text("执行失败", "Failed"),
                Some("cancelled") => locale.text("已停止", "Stopped"),
                _ => continue,
            };
            let mut text = result.result["text"]
                .as_str()
                .filter(|text| !text.trim().is_empty())
                .or_else(|| result.item["detail"].as_str())
                .unwrap_or(status)
                .to_owned();
            if let Some(files) = result.result["files"].as_array() {
                let names: Vec<_> = files
                    .iter()
                    .filter_map(|file| file["name"].as_str())
                    .take(30)
                    .collect();
                if !names.is_empty() {
                    text.push_str(locale.text("\n\n交付文件 ", "\n\nOutput files "));
                    text.push_str(&names.join(", "));
                }
            }
            text.truncate(text.floor_char_boundary(text.len().min(16_000)));
            let name = str_arg(plan, "name")?.chars().take(160).collect::<String>();
            return Ok(Some(PendingNotice {
                plan_id: str_arg(plan, "id")?.into(),
                run_id: str_arg(run, "id")?.into(),
                channels: values(&run["notification"], "channelIds")
                    .filter_map(Value::as_str)
                    .map(str::to_owned)
                    .collect(),
                title: format!("Lumo · {name} · {status}"),
                text,
            }));
        }
    }
    Ok(None)
}

pub(crate) async fn notify_runs(app: Host) {
    loop {
        match read(&app, next_notice).await {
            Ok(Some(notice)) => {
                let result = app
                    .notifications
                    .deliver_external(
                        &format!("schedule:{}", notice.run_id),
                        &notice.channels,
                        notice.title,
                        notice.text,
                    )
                    .await;
                let receipt = match result {
                    Ok(receipts) => {
                        let state = if receipts.iter().any(|r| r.status == "unknown") {
                            "unknown"
                        } else if receipts.iter().any(|r| r.status != "sent") {
                            "error"
                        } else {
                            "sent"
                        };
                        json!({"state":state,"receipts":receipts})
                    }
                    Err(reason) => json!({"state":"unknown","detail":reason}),
                };
                let updated = read(&app, move |file, store| {
                    let snapshot = host_snapshot::load_compact(file, store)?;
                    let Some(plan) =
                        values(&snapshot, "schedules").find(|plan| plan["id"] == notice.plan_id)
                    else {
                        return Ok(vec![]);
                    };
                    let mut plan = plan.clone();
                    let Some(run) = plan["runs"]
                        .as_array_mut()
                        .into_iter()
                        .flatten()
                        .find(|run| run["id"] == notice.run_id && pending_notification(run))
                    else {
                        return Ok(vec![]);
                    };
                    run["notification"]
                        .as_object_mut()
                        .ok_or("通知记录无效")?
                        .extend(receipt.as_object().cloned().unwrap_or_default());
                    let db = store.connection()?;
                    let tx = write_transaction(&db)?;
                    let events = publish_change(&tx, &snapshot, &notice.plan_id, plan)?;
                    tx.commit().map_err(error)?;
                    Ok(events)
                })
                .await;
                match updated {
                    Ok(events) => {
                        app.publish(events);
                        continue;
                    }
                    Err(reason) => eprintln!("定时通知回执保存失败：{reason}"),
                }
            }
            Ok(None) => {}
            Err(reason) => eprintln!("定时通知核对失败：{reason}"),
        }
        tokio::time::sleep(std::time::Duration::from_secs(2)).await;
    }
}

pub(crate) async fn agent(
    app: &Host,
    run: &std::sync::Arc<crate::engine::Process>,
    method: &str,
    args: &Value,
) -> Result<Value, String> {
    let method = method.to_owned();
    let args = args.clone();
    let run = run.clone();
    let (value, _, events) = read(app, move |file, store| {
        if *run.cancel.borrow() || *run.done.borrow() {
            return Err("任务已结束".into());
        }
        let snapshot = host_snapshot::load_compact(file, store)?;
        let source = super::lookup(&snapshot, &run.request.session_id)?;
        if source["archivedAt"].is_number() {
            return Err("来源会话已归档".into());
        }
        let mut plans: Vec<_> = values(&snapshot, "schedules").collect();
        if method == "schedule_list" {
            plans.sort_by_key(|plan| (plan["enabled"] != true, plan["nextRun"].as_i64().unwrap_or(0)));
            let items = plans.iter().skip(page(&args)?).take(args["limit"].as_u64().unwrap_or(30) as usize)
                .map(|plan| json!({"id":plan["id"],"name":plan["name"],"frequency":plan["frequency"],
                    "time":plan["time"],"enabled":plan["enabled"],"nextRun":plan["nextRun"]})).collect::<Vec<_>>();
            return Ok((json!({"items":items,"total":plans.len(),"timezone":Local::now().format("%Z").to_string()}),None,vec![]));
        }
        let input = if method == "schedule_create" {
            let request = &run.request;
            let id = format!("agent-plan-{}", host_store::fingerprint(&json!({
                "agent":request.agent.id,"account":request.agent.instance_id,"requestId":args["requestId"]
            })));
            let mut draft = json!({
                "agentId":request.agent.id,"profileId":request.profile.as_ref().map(|p|p.id.as_str()).unwrap_or(""),
                "nativeModel":request.native_model,"reasoningEffort":request.reasoning_effort,
                "workspaceId":source["workspaceId"].as_str().unwrap_or(""),"permissionMode":"ask",
                "time":"","intervalMinutes":60,"outputTarget":"result",
            });
            for field in FIELDS {
                if let Some(value) = args.get(field) {
                    draft[*field] = value.clone();
                }
            }
            json!({"id":id,"action":"create","draft":draft})
        } else {
            let id = str_arg(&args, "id")?;
            let plan = plans.into_iter().find(|plan| plan["id"] == id).ok_or("计划不存在")?;
            match method.as_str() {
                "schedule_get" => return Ok((view(&store.connection()?, plan, true, false)?,None,vec![])),
                "schedule_delete" => json!({"id":id,"action":"delete","revision":args["revision"]}),
                "schedule_update" if args["enabled"].is_boolean() && args["patch"].is_null() =>
                    json!({"id":id,"action":"toggle","revision":args["revision"],"enabled":args["enabled"]}),
                "schedule_update" if args["enabled"].is_null() && args["patch"].as_object().is_some_and(|patch| !patch.is_empty()) => {
                    let draft = FIELDS.iter().filter_map(|field| args["patch"].get(field)
                        .or_else(|| plan.get(field)).map(|value| ((*field).to_owned(),value.clone())))
                        .collect::<serde_json::Map<_,_>>();
                    json!({"id":id,"action":"save","revision":args["revision"],"draft":draft})
                }
                _ => return Err("请分开修改计划内容和启停状态".into()),
            }
        };
        action(file, store, &snapshot, &input, Some(&run.request.session_id))
    }).await?;
    app.publish(events);
    Ok(value)
}
