use super::*;
use crate::{
    control_mcp::authority, host_authority, host_preparation, host_queue,
    host_queue_runtime::PreparedTurn, types::SingleTurnPreparation,
};
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Submit {
    request_id: String,
    thread_id: String,
    text: String,
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Stop {
    request_id: String,
    thread_id: String,
    command_id: String,
}
pub struct Scheduled {
    pub value: Value,
    pub events: Vec<host_store::StoredEvent>,
    pub session_id: String,
}
fn key(family: &str, request: &str) -> String {
    host_store::fingerprint(&json!({"family":family,"requestId":request}))
}
fn prior(
    db: &rusqlite::Connection,
    family: &str,
    id: &str,
    kind: &str,
    hash: &str,
) -> Result<Option<(String, String)>, String> {
    let previous:Option<(String,String,String,String)>=db.query_row("SELECT kind,fingerprint,session_id,command_id FROM control_requests WHERE family=?1 AND request_id=?2",params![family,id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).optional().map_err(|_|"无法读取任务回执")?;
    match previous {
        Some((old, stamp, session, command)) if old == kind && stamp == hash => {
            Ok(Some((session, command)))
        }
        Some(_) => Err("该请求标识已用于不同内容，未重复执行任务".into()),
        None => Ok(None),
    }
}
fn save_request(
    db: &rusqlite::Connection,
    command: &str,
    family: &str,
    id: &str,
    kind: &str,
    hash: &str,
    session: &str,
) -> Result<(), String> {
    db.execute("INSERT INTO control_requests(command_id,family,request_id,kind,fingerprint,session_id) VALUES(?1,?2,?3,?4,?5,?6)",params![command,family,id,kind,hash,session]).map_err(|_|"无法保存任务回执")?;
    Ok(())
}
fn view(
    db: &rusqlite::Connection,
    run: &str,
    thread: &str,
    message: &str,
    dispatch: &str,
    exists: bool,
) -> Result<Value, String> {
    let status: Option<String> = db
        .query_row(
            "SELECT status FROM host_queue WHERE message_id=?1",
            [message],
            |r| r.get(0),
        )
        .optional()
        .map_err(|_| "无法读取任务状态")?;
    Ok(
        json!({"commandId":run,"dispatchId":dispatch,"threadId":thread,"messageId":message,"status":status.unwrap_or("unavailable".into()),"threadExists":exists}),
    )
}
pub fn submit(
    store: &HostStore,
    file: &Path,
    context: &auth::Context,
    args: Value,
) -> Result<Scheduled, String> {
    let request: Submit =
        serde_json::from_value(args).map_err(|_| "任务参数无效，只能指定请求标识、会话与文本")?;
    for id in [&request.request_id, &request.thread_id] {
        host_store::valid_id(id)?;
    }
    if request.text.trim().is_empty()
        || request.text.len() > 256 * 1024
        || request.text.contains('\0')
    {
        return Err("任务文本不能为空，且最多 256 KiB".into());
    }
    let snapshot = host_snapshot::load(file, store)?;
    host_snapshot::valid_workspace(&snapshot)?;
    let mut db = store.connection()?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|_| "无法接纳任务")?;
    let grant = auth::recheck_on(&tx, context, "lumo:execute").map_err(|e| e.error_description)?;
    let id = key(&grant.id, &request.request_id);
    let command = format!("control.execute.{id}");
    let run = format!("control.run.{id}");
    let message_id = format!("control.message.{id}");
    let hash =
        host_store::fingerprint(&serde_json::to_value(&request).map_err(|_| "任务参数无效")?);
    if let Some((thread, _)) = prior(&tx, &grant.id, &request.request_id, "thread.execute", &hash)?
    {
        let exists = array(&snapshot, "sessions")
            .iter()
            .any(|s| s["id"] == thread);
        // A deleted thread stays deleted; an immutable request never requeues it.
        if exists {
            session(&snapshot, &grant, &thread)?;
        }
        let value = view(&tx, &run, &thread, &message_id, &command, exists)?;
        return Ok(Scheduled {
            value,
            events: vec![],
            session_id: thread,
        });
    }
    let saved = session(&snapshot, &grant, &request.thread_id)?;
    authority::ordinary(&tx, saved)?;
    let project = project(
        &snapshot,
        &grant,
        saved["workspaceId"].as_str().ok_or("会话项目无效")?,
    )?;
    let time = host_store::now();
    let message = json!({"id":message_id,"role":"user","name":"外部任务","time":time,"blocks":[{"id":format!("control.body.{id}"),"type":"text","text":request.text}],"contextIds":[],"mentionIds":[]});
    let mut logical = saved.clone();
    logical["permissionMode"] = json!("ask");
    logical["messages"]
        .as_array_mut()
        .ok_or("会话消息列表无效")?
        .push(message.clone());
    // Preparation needs configuration, not other sessions' full transcripts.
    let mut configuration = Value::Object(
        [
            "agents",
            "profiles",
            "providerInstances",
            "roles",
            "workspaces",
            "resources",
            "libraryRoot",
        ]
        .into_iter()
        .map(|key| (key.to_owned(), snapshot[key].clone()))
        .collect(),
    );
    for workspace in configuration["workspaces"]
        .as_array_mut()
        .ok_or("项目列表无效")?
    {
        if workspace["id"] == project.id {
            workspace["path"] = json!(project.root);
            if let Some(file) = &project.file_path {
                workspace["filePath"] = json!(file);
            }
        }
    }
    let prepared = host_preparation::prepare(SingleTurnPreparation {
        configuration,
        session: logical,
        agent_id: saved["agentId"].as_str().ok_or("会话 Agent 已移除")?.into(),
        profile_id: saved["profileId"].as_str().unwrap_or("").into(),
        cwd: project.root.clone(),
        run_id: run.clone(),
        assistant_id: format!("control.assistant.{id}"),
        time,
        retry: false,
        queued: true,
    })?;
    let predecessor:Option<String>=tx.query_row("SELECT command_id FROM host_commands WHERE session_id=?1 AND kind='agent.run' AND command_id!=?2 ORDER BY (SELECT COALESCE(MAX(sequence),0) FROM host_events WHERE command_id=host_commands.command_id) DESC LIMIT 1",params![request.thread_id,run],|r|r.get(0)).optional().map_err(|_|"无法读取前序任务")?;
    let spec = PreparedTurn {
        request: prepared.request,
        assistant: prepared.assistant,
        resume_prompt: prepared.resume_prompt,
        context_runs: prepared.context_runs,
        predecessor,
        allow_failure: false,
        immediate: false,
        require_confirmation: false,
        replay: false,
    };
    let (_, events) = host_queue::mutate_on(
        &tx,
        &command,
        &request.thread_id,
        host_queue::Mutation::Schedule { message, spec },
    )?;
    host_authority::bind(
        &tx,
        &message_id,
        authority::KIND,
        &json!({"family":grant.id,"resource":grant.resource,"sessionId":request.thread_id,"configuration":authority::stamp(&snapshot,saved)}),
    )?;
    save_request(
        &tx,
        &command,
        &grant.id,
        &request.request_id,
        "thread.execute",
        &hash,
        &request.thread_id,
    )?;
    auth::audit_on(&tx, Some(&grant.id), &grant.client_id, "task.queued")
        .map_err(|e| e.error_description)?;
    let value = view(&tx, &run, &request.thread_id, &message_id, &command, true)?;
    tx.commit().map_err(|_| "无法提交任务")?;
    Ok(Scheduled {
        value,
        events,
        session_id: request.thread_id,
    })
}

pub fn stop(
    store: &HostStore,
    file: &Path,
    context: &auth::Context,
    args: Value,
) -> Result<Scheduled, String> {
    let request: Stop = serde_json::from_value(args).map_err(|_| "停止参数无效")?;
    for id in [&request.request_id, &request.thread_id, &request.command_id] {
        host_store::valid_id(id)?;
    }
    let snapshot = host_snapshot::load(file, store)?;
    host_snapshot::valid_workspace(&snapshot)?;
    let mut db = store.connection()?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|_| "无法停止任务")?;
    let grant = auth::recheck_on(&tx, context, "lumo:execute").map_err(|e| e.error_description)?;
    let hash =
        host_store::fingerprint(&serde_json::to_value(&request).map_err(|_| "停止参数无效")?);
    if let Some((thread, command)) =
        prior(&tx, &grant.id, &request.request_id, "thread.stop", &hash)?
    {
        let raw: String = tx
            .query_row(
                "SELECT result FROM host_commands WHERE command_id=?1",
                [command],
                |r| r.get(0),
            )
            .map_err(|_| "无法读取停止回执")?;
        return Ok(Scheduled {
            value: serde_json::from_str(&raw).map_err(|_| "停止回执无效")?,
            events: vec![],
            session_id: thread,
        });
    }
    session(&snapshot, &grant, &request.thread_id)?;
    let message:Option<(String,String)>=tx.query_row("SELECT a.message_id,a.document FROM host_task_authorities a JOIN host_queue_jobs j ON j.message_id=a.message_id JOIN host_queue q ON q.message_id=j.message_id WHERE q.session_id=?1 AND (j.run_id=?2 OR json_extract(j.document,'$.request.runId')=?2) AND a.kind=?3",params![request.thread_id,request.command_id,authority::KIND],|r|Ok((r.get(0)?,r.get(1)?))).optional().map_err(|_|"无法读取任务所有权")?;
    let (message_id, raw) = message.ok_or("只能停止本授权创建的任务")?;
    let owner: Value = serde_json::from_str(&raw).map_err(|_| "任务所有权无效")?;
    if owner["family"] != grant.id || owner["resource"] != grant.resource {
        return Err("只能停止本授权创建的任务".into());
    }
    let entry = host_queue::entry_query(&tx, &message_id)?.ok_or("任务已不存在")?;
    let command = format!("control.stop.{}", key(&grant.id, &request.request_id));
    let mut events = vec![];
    let terminal = !["queued", "running"].contains(&entry.status.as_str());
    if !terminal {
        tx.execute("UPDATE host_task_authorities SET cancelled_at=COALESCE(cancelled_at,?2) WHERE message_id=?1",params![message_id,host_store::now() as i64]).map_err(|_|"无法保存停止标记")?;
        if entry.status == "queued" {
            events = host_queue::mutate_on(
                &tx,
                &format!("{command}.remove"),
                &request.thread_id,
                host_queue::Mutation::Remove {
                    message_id: message_id.clone(),
                    revision: entry.revision,
                },
            )?
            .1;
        }
    }
    let value = json!({"threadId":request.thread_id,"commandId":request.command_id,"stopId":command,"status":if terminal{entry.status.as_str()}else if entry.status=="queued"{"removed"}else{"cancel_requested"}});
    // The stop receipt and the queue removal receipt have different schemas.
    // Keep both immutable so either command can be replayed independently.
    let time = host_store::now();
    tx.execute("INSERT INTO host_commands(command_id,session_id,kind,fingerprint,status,result,created_at,updated_at) VALUES(?1,?2,'control.stop',?3,'succeeded',?4,?5,?5)",params![command,request.thread_id,hash,value.to_string(),time as i64]).map_err(|_|"无法保存停止回执")?;
    save_request(
        &tx,
        &command,
        &grant.id,
        &request.request_id,
        "thread.stop",
        &hash,
        &request.thread_id,
    )?;
    auth::audit_on(
        &tx,
        Some(&grant.id),
        &grant.client_id,
        "task.stop_requested",
    )
    .map_err(|e| e.error_description)?;
    tx.commit().map_err(|_| "无法提交停止任务")?;
    Ok(Scheduled {
        value,
        events,
        session_id: request.thread_id,
    })
}
