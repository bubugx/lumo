//! One-off delegated conversations use ordinary host sessions and queues, never task inbox rows.
use super::*;

pub(super) fn schema(db: &rusqlite::Connection) -> Result<(), String> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS lumo_sessions(id TEXT PRIMARY KEY,goal_id TEXT NOT NULL,parent_id TEXT NOT NULL,run_id TEXT NOT NULL,document TEXT NOT NULL);").map_err(error)
}
pub(super) fn exists(store: &HostStore, id: &str) -> Result<bool, String> {
    let db = store.connection()?;
    schema(&db)?;
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM lumo_sessions WHERE id=?1)",
        [id],
        |r| r.get(0),
    )
    .map_err(error)
}
pub(super) fn run_owner(
    db: &rusqlite::Connection,
    run: &str,
) -> Result<Option<(String, String)>, String> {
    schema(db)?;
    db.query_row(
        "SELECT goal_id,id FROM lumo_sessions WHERE run_id=?1",
        [run],
        |r| Ok((r.get(0)?, r.get(1)?)),
    )
    .optional()
    .map_err(error)
}
pub(super) fn result(store: &HostStore, parent: &str, id: &str) -> Result<Value, String> {
    let db = store.connection()?;
    let (raw, run): (String, String) = db
        .query_row(
            "SELECT document,run_id FROM lumo_sessions WHERE id=?1 AND parent_id=?2",
            params![id, parent],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(error)?
        .ok_or("子会话不属于当前管家")?;
    let mut result: Value = serde_json::from_str(&raw).map_err(error)?;
    let outcome = store.execution_result(&run)?;
    result["status"] = json!(outcome
        .as_ref()
        .map(|r| r.status.as_str())
        .unwrap_or("queued"));
    let queued: Option<(String,i64)> = db.query_row("SELECT q.status,q.revision FROM host_queue q JOIN host_queue_jobs j USING(message_id) WHERE q.session_id=?1 AND json_extract(j.document,'$.request.runId')=?2",params![id,run],|r|Ok((r.get(0)?,r.get(1)?))).optional().map_err(error)?;
    if let Some((status, revision)) = &queued {
        result["revision"] = json!(revision + 1);
        if outcome.is_none() {
            result["status"] = json!(match status.as_str() {
                "removed" => "cancelled",
                "completed" => "succeeded",
                "error" => "failed",
                status => status,
            });
        }
    }
    if outcome.is_none() && queued.is_none() {
        let status: Option<String> = db
            .query_row(
                "SELECT status FROM host_commands WHERE command_id=?1",
                [&run],
                |r| r.get(0),
            )
            .optional()
            .map_err(error)?;
        if let Some(status) = status {
            result["status"] = json!(status);
        }
    }
    if result["status"] == "running" {
        let waiting:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM host_events a WHERE a.command_id=?1 AND a.kind='agent.approval' AND NOT EXISTS(SELECT 1 FROM host_events r WHERE r.command_id=a.command_id AND r.kind='agent.approval_resolved' AND json_extract(r.data,'$.id')=json_extract(a.data,'$.id') AND r.sequence>a.sequence))",[&run],|r|r.get(0)).map_err(error)?;
        if waiting {
            result["status"] = json!("approval");
        }
    }
    result["result"] =
        json!(outcome
            .as_ref()
            .map(|r| r.text.chars().take(6000).collect::<String>()));
    if result["stopRequested"] == true
        && ["queued", "running", "accepted", "approval"]
            .contains(&result["status"].as_str().unwrap_or(""))
    {
        result["status"] = json!("stopping");
    }
    result["waiting"] = if result["status"] == "queued" {
        json!("已进入执行队列，宿主会在子会话完成后自动续接")
    } else if result["status"] == "approval" {
        json!("等待用户批准或补充信息")
    } else {
        Value::Null
    };
    Ok(result)
}
pub(super) fn list(store: &HostStore, parent: &str) -> Result<Vec<Value>, String> {
    let db = store.connection()?;
    schema(&db)?;
    let mut q = db
        .prepare("SELECT id FROM lumo_sessions WHERE parent_id=?1 ORDER BY rowid DESC LIMIT 1000")
        .map_err(error)?;
    let ids = q
        .query_map([parent], |r| r.get::<_, String>(0))
        .map_err(error)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(error)?;
    ids.iter().map(|id| result(store, parent, id)).collect()
}
pub(super) fn create(
    store: &HostStore,
    snapshot: &Value,
    parent: &str,
    run: &str,
    args: &Value,
    draft: &Draft,
    cwd_fallback: impl FnOnce(&str) -> Result<String, String>,
) -> Result<(Value, Vec<host_store::StoredEvent>), String> {
    if args["dependencies"]
        .as_array()
        .is_some_and(|ids| !ids.is_empty())
    {
        return Err("有依赖和持续跟进的工作请派发为任务".into());
    }
    let db = store.connection()?;
    let tx = write_transaction(&db)?;
    let registration = runtime::register(&tx, parent, run, args, draft)?;
    if let Some(id) = registration.previous {
        let result = result(store, parent, &id)?;
        tx.commit().map_err(error)?;
        return Ok((result, vec![]));
    }
    let stamp = host_store::fingerprint(&json!([registration.goal, registration.key]));
    let id = format!("lumo-session-{stamp}");
    let child_run = format!("lumo-work-{stamp}");
    let projects = projects::resolve(snapshot, draft)?;
    let cwd = match projects.first().and_then(|p| p["path"].as_str()) {
        Some(path) => path.to_owned(),
        None => cwd_fallback(&id)?,
    };
    let parent_session = owner(snapshot, parent)?;
    let role = args["roleId"].as_str();
    let account = policy::account(snapshot, parent_session, role, &draft.agent_id);
    let logical_parent = parent_session["messages"]
        .as_array()
        .into_iter()
        .flatten()
        .rev()
        .find(|m| m["role"] == "user")
        .map(|m| m["id"].clone())
        .unwrap_or(Value::Null);
    let delegation = json!({"parentSessionId":parent,"sourceRunId":run,"sourceMessageId":logical_parent,"kind":"session","roleId":role,"reason":args["reason"]});
    let session = json!({"id":id,"name":draft.title,"renamed":true,"workspaceId":draft.workspace_id,"workspaceIds":projects::ids(draft),"projectDirectories":projects,"agentId":draft.agent_id,"profileId":draft.profile_id,"providerInstanceId":account,"nativeModel":draft.native_model,"reasoningEffort":draft.reasoning_effort,"permissionMode":draft.permission_mode,"mode":"single","roleIds":role.into_iter().collect::<Vec<_>>(),"nativeIds":{},"directory":cwd,"messages":[],"created":host_store::now(),"status":"idle","lumoDelegation":delegation});
    let message = json!({"id":format!("{id}-user"),"role":"user","name":"Lumo","time":host_store::now(),"mentionIds":draft.mention_ids,"blocks":[{"id":format!("{id}-body"),"type":"text","text":draft.instruction}]});
    let mut logical = session.clone();
    logical["messages"] = json!([message]);
    let plan = crate::host_preparation::prepare(crate::types::SingleTurnPreparation {
        configuration: crate::host_preparation::execution_configuration(snapshot),
        session: logical,
        agent_id: draft.agent_id.clone(),
        profile_id: draft.profile_id.clone(),
        cwd: cwd.clone(),
        run_id: child_run.clone(),
        assistant_id: format!("{id}-assistant"),
        time: host_store::now(),
        retry: false,
        queued: true,
    })?;
    let creation = crate::host_sessions::commit_creation(
        &tx,
        &format!("{id}-create"),
        &id,
        "lumo.session.create",
        snapshot,
        &crate::host_sessions::Mutation {
            create: vec![session],
            invalidate_native: vec![],
            archive: Default::default(),
            relocate: Default::default(),
        },
    )?;
    let spec = crate::host_queue_runtime::PreparedTurn {
        request: plan.request,
        assistant: plan.assistant,
        resume_prompt: plan.resume_prompt,
        context_runs: plan.context_runs,
        predecessor: None,
        allow_failure: false,
        immediate: false,
        require_confirmation: false,
        replay: false,
    };
    let (_, mut events) = crate::host_queue::mutate_on(
        &tx,
        &format!("{id}-schedule"),
        &id,
        crate::host_queue::Mutation::Schedule { message, spec },
    )?;
    if let Some(event) = creation.event {
        events.insert(0, event);
    }
    let result = json!({"id":id,"kind":"session","revision":1,"title":draft.title,"sessionId":id,"runId":child_run,"workspaceIds":projects::ids(draft),"agentId":draft.agent_id,"roleId":role,"sourceRunId":run,"reason":args["reason"],"status":"queued","instruction":draft.instruction,"waiting":"已进入执行队列，宿主会在子会话完成后自动续接"});
    tx.execute(
        "INSERT INTO lumo_sessions VALUES(?1,?2,?3,?4,?5)",
        params![id, registration.goal, parent, child_run, result.to_string()],
    )
    .map_err(error)?;
    tx.execute(
        "INSERT INTO lumo_steps VALUES(?1,?2,?3,?4,'[]')",
        params![registration.goal, registration.key, id, registration.stamp],
    )
    .map_err(error)?;
    tx.execute(
        "INSERT OR IGNORE INTO lumo_runs(run_id,goal_id,task_id) VALUES(?1,?2,?3)",
        params![child_run, registration.goal, id],
    )
    .map_err(error)?;
    tx.commit().map_err(error)?;
    Ok((result, events))
}
pub(super) async fn dispatch(
    app: &AppHandle,
    run: &str,
    args: &Value,
    prepared: &Value,
) -> Result<Value, String> {
    let app2 = app.clone();
    let run = run.to_owned();
    let args = args.clone();
    let prepared = prepared.clone();
    let (result, events) = tauri::async_runtime::spawn_blocking(move || {
        let hub = app2.state::<crate::Hub>();
        let _save = hub.save_lock.blocking_lock();
        let snapshot = crate::task_inbox::dispatch::load_snapshot(&hub.file, &hub.host)?;
        let source: Source = serde_json::from_value(prepared["source"].clone()).map_err(error)?;
        let (proposal, _) = super::proposal(
            &snapshot,
            source.session_id.as_deref().ok_or("缺少来源会话")?,
            &args,
        )?;
        create(
            &hub.host,
            &snapshot,
            source.session_id.as_deref().ok_or("缺少来源会话")?,
            &run,
            &args,
            &proposal.draft,
            |id| crate::managed_directory(&hub, "chats", id),
        )
    })
    .await
    .map_err(error)??;
    crate::host_execution::publish(app, events);
    crate::host_queue_runtime::start(app.clone(), result["sessionId"].as_str().unwrap().into());
    changed(app);
    Ok(result)
}
pub(super) fn stopped(db: &rusqlite::Connection, run: &str) -> Result<bool, String> {
    db.query_row("SELECT EXISTS(SELECT 1 FROM lumo_sessions WHERE run_id=?1 AND json_extract(document,'$.stopRequested')=1)",[run],|r|r.get(0)).map_err(error)
}
pub(super) fn cancel_queued(
    store: &HostStore,
    id: &str,
    command: &str,
) -> Result<Vec<host_store::StoredEvent>, String> {
    let db = store.connection()?;
    let tx = write_transaction(&db)?;
    tx.execute("UPDATE lumo_sessions SET document=json_set(document,'$.stopRequested',json('true')) WHERE id=?1",[id]).map_err(error)?;
    let message = format!("{id}-user");
    let entry = crate::host_queue::entry_query(&tx, &message)?;
    let events = if let Some(entry) = entry.filter(|e| e.status == "queued") {
        let command = format!(
            "lumo-stop-{}",
            host_store::fingerprint(&json!([command, id]))
        );
        crate::host_queue::mutate_on(
            &tx,
            &command,
            id,
            crate::host_queue::Mutation::Remove {
                message_id: message,
                revision: entry.revision,
            },
        )?
        .1
    } else {
        vec![]
    };
    tx.commit().map_err(error)?;
    Ok(events)
}
pub(super) async fn stop(app: &AppHandle, run: &str, args: &Value) -> Result<Value, String> {
    let process = app
        .state::<crate::Hub>()
        .runs
        .lock()
        .await
        .get(run)
        .cloned()
        .ok_or("执行已结束")?;
    let store = app.state::<crate::Hub>().host.clone();
    let parent = process.request.session_id.clone();
    let id = args["id"].as_str().unwrap();
    let current = result(&store, &parent, id)?;
    if args["revision"] != current["revision"] {
        return Err("子会话状态版本不匹配".into());
    }
    if ["succeeded", "failed", "cancelled", "interrupted"]
        .contains(&current["status"].as_str().unwrap_or(""))
    {
        return Ok(current);
    }
    process
        .authorize_host_operation("停止子会话", args.clone())
        .await?;
    let stop_store = store.clone();
    let stop_id = id.to_owned();
    let command = args["commandId"].as_str().unwrap().to_owned();
    let events = tauri::async_runtime::spawn_blocking(move || {
        cancel_queued(&stop_store, &stop_id, &command)
    })
    .await
    .map_err(error)??;
    crate::host_execution::publish(app, events);
    // Stop only the delegated run. A later user turn in this conversation is independent.
    let _ = crate::stop_agent(
        app.state::<crate::Hub>(),
        current["runId"].as_str().unwrap().to_owned(),
    )
    .await;
    result(&store, &parent, id)
}
