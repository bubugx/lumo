use crate::{
    host_sessions::{Change, Collection},
    host_store,
    personal_tools::{check_revision, entries, name, page_of, record, required, Edit},
    worker_host::{Host, Services},
};
#[cfg(feature = "desktop")]
use crate::{personal_tools::edit, tool_gateway::Context};
use serde_json::{json, Value};

#[cfg(feature = "desktop")]
pub(super) mod schedules;
pub(crate) mod workflows;

#[cfg(feature = "desktop")]
pub(super) fn handles(method: &str) -> bool {
    ["role_", "session_", "workflow_", "schedule_", "task_inbox_"]
        .iter()
        .any(|prefix| method.starts_with(prefix))
}

async fn task(
    app: &Host,
    command: Option<&str>,
    method: &str,
    args: &Value,
) -> Result<Value, String> {
    use crate::task_inbox;
    if let Some(command) = command.filter(|_| method == "task_inbox_update") {
        let store = app.store();
        let command = command.to_owned();
        let request = json!({"module":"task_inbox","tool":method,"arguments":args});
        if let Some(receipt) = tokio::task::spawn_blocking(move || {
            crate::personal_tools::receipt(&store, &command, &request)
        })
        .await
        .map_err(|error| error.to_string())??
        {
            return Ok(receipt);
        }
    }
    match method {
        "task_inbox_list" => {
            let list = task_inbox::task_inbox_list(
                app.clone(),
                None,
                args["offset"].as_u64(),
                Some(args["limit"].as_u64().unwrap_or(20)),
            )
            .await?;
            let items: Vec<_> = list.items.iter().map(|item| json!({
                "id":item.id,"title":item.draft.title,"state":item.state,"stage":item.stage,"revision":item.revision
            })).collect();
            Ok(json!({"items":items,"total":list.total,"counts":list.counts}))
        }
        "task_inbox_get" => Ok(json!(
            task_inbox::task_inbox_get(app.clone(), required(args, "id")?.into(), None).await?
        )),
        "task_inbox_workspace" => task_inbox::workspace_tools::dispatch(app, args).await,
        "task_inbox_update" => {
            let id = required(args, "id")?;
            let revision = args["revision"].as_u64().ok_or("缺少任务 revision")?;
            let action = required(args, "action")?;
            let item = task_inbox::task_inbox_get(app.clone(), id.into(), None).await?;
            if revision != item.revision {
                return Err("任务已更新，请重新读取".into());
            }
            if action == "delete" {
                let command = command.ok_or("缺少请求标识")?;
                let request = serde_json::from_value(json!({
                    "id":id,"revision":revision,"commandId":command,"action":"delete","runId":item.run_id
                })).map_err(|e| e.to_string())?;
                let deleted = task_inbox::task_inbox_action(app.clone(), request).await?;
                return Ok(json!(task_inbox::deleted_receipt(&deleted)));
            }
            let draft = if action == "edit" {
                let mut draft = serde_json::to_value(&item.draft).map_err(|e| e.to_string())?;
                let patch = args["patch"]
                    .as_object()
                    .filter(|patch| !patch.is_empty())
                    .ok_or("缺少任务修改内容")?;
                draft.as_object_mut().unwrap().extend(patch.clone());
                Some(serde_json::from_value(draft).map_err(|e| e.to_string())?)
            } else {
                None
            };
            let id = id.to_owned();
            let action = action.to_owned();
            let store = app.store();
            let command = command.ok_or("缺少请求标识")?.to_owned();
            let request = json!({"module":"task_inbox","tool":method,"arguments":args});
            let result = tokio::task::spawn_blocking(move || {
                let db = store.connection()?;
                let tx = task_inbox::write_transaction(&db)?;
                let result = json!(task_inbox::update_on(&tx, &id, revision, &action, draft)?);
                tx.execute(
                    "INSERT INTO task_inbox_receipts(command_id,fingerprint,result) VALUES(?1,?2,?3)",
                    rusqlite::params![command,host_store::fingerprint(&request),result.to_string()],
                ).map_err(|e| e.to_string())?;
                tx.commit().map_err(|e| e.to_string())?;
                Ok::<_, String>(result)
            }).await.map_err(|e| e.to_string())??;
            task_inbox::changed(&app);
            Ok(result)
        }
        _ => Err("未知任务管理操作".into()),
    }
}

fn session_metadata(session: &Value) -> Value {
    let mut metadata = json!({"messageCount":entries(session,"messages").count()});
    for key in [
        "id",
        "name",
        "workspaceId",
        "agentId",
        "profileId",
        "mode",
        "archivedAt",
        "created",
        "status",
    ] {
        if let Some(value) = session.get(key).filter(|value| !value.is_null()) {
            metadata[key] = value.clone();
        }
    }
    metadata
}

fn session_revision(session: &Value) -> Value {
    json!({"metadata":session_metadata(session),"lastMessageId":entries(session,"messages").last().map(|m| &m["id"])})
}

fn session_view(session: &Value) -> Value {
    json!({"session":session_metadata(session),"revision":host_store::fingerprint(&session_revision(session))})
}

fn assignable(session: &Value, source: &str) -> bool {
    session["id"] != source
        && session["skydive"] != true
        && session["mode"].as_str().unwrap_or("single") == "single"
        && session["kind"] != "lumo"
        && !session["archivedAt"].is_number()
        && session["scheduleId"].is_null()
        && session["deviceTask"].is_null()
        && !session["id"]
            .as_str()
            .unwrap_or("")
            .starts_with("computer:")
}

pub(super) fn busy(db: &rusqlite::Connection, session: &Value) -> Result<bool, String> {
    if entries(session, "queuedMessages").next().is_some()
        || session["workflowInProgress"].is_object()
        || session["workflowInProgress"] == true
        || matches!(
            session["status"].as_str(),
            Some("thinking" | "approval" | "running" | "streaming")
        )
    {
        return Ok(true);
    }
    db.query_row("SELECT
        EXISTS(SELECT 1 FROM host_queue WHERE session_id=?1 AND status IN ('queued','running')) OR
        EXISTS(SELECT 1 FROM host_commands WHERE session_id=?1 AND kind IN ('agent.run','execution.start','team.start') AND status IN ('accepted','running'))",
        [session["id"].as_str()], |row| row.get(0)).map_err(|e| e.to_string())
}

fn session_edit(
    db: &rusqlite::Connection,
    snapshot: &Value,
    source: &str,
    method: &str,
    args: &Value,
) -> Result<(Edit, Value), String> {
    let id = required(args, "id")?;
    host_store::valid_id(id)?;
    let current = record(snapshot, "sessions", &args["id"]);
    if method == "session_create" {
        if current.is_some() {
            return Err("会话 ID 已存在，请查询原会话".into());
        }
        let source = record(snapshot, "sessions", &json!(source)).ok_or("来源会话不存在")?;
        let project = args["workspaceId"]
            .as_str()
            .or_else(|| source["workspaceId"].as_str())
            .unwrap_or("");
        if !project.is_empty()
            && record(snapshot, "workspaces", &json!(project))
                .is_none_or(|record| record["hidden"] == true)
        {
            return Err("项目不存在或已归档".into());
        }
        let mut session = json!({"id":id,"name":name(args,"name",120)?,"renamed":true,
            "workspaceId":project,"agentId":source["agentId"].as_str().unwrap_or(""),
            "profileId":source["profileId"].as_str().unwrap_or(""),"permissionMode":"ask","roleIds":[],
            "mode":"single","status":"idle","messages":[],"nativeIds":{},"created":host_store::now()});
        for field in ["providerInstanceId", "nativeModel", "reasoningEffort"] {
            if let Some(value) = source.get(field) {
                session[field] = value.clone();
            }
        }
        let result = session_view(&session);
        return Ok((Edit::CreateSession(session), result));
    }
    let current = current.ok_or("会话不存在")?;
    check_revision(&session_revision(current), args)?;
    if busy(db, current)? {
        return Err("会话正在执行或排队，请先停止".into());
    }
    let managed: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM task_inbox WHERE json_extract(document,'$.sessionId')=?1)",
            [id],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    if managed
        || current["scheduleId"].is_string()
        || current["inboxId"].is_string()
        || current["lumoDelegation"].is_object()
    {
        return Err("请通过任务或计划管理其关联会话".into());
    }
    if (method == "session_delete" || args["archived"] == true)
        && (id == source || current["kind"] == "lumo")
    {
        return Err("不能归档或删除当前来源或管家会话".into());
    }
    let (value, result) = if method == "session_delete" {
        (Value::Null, json!({"deleted":true}))
    } else {
        let mut patch = json!({});
        if args.get("name").is_some() {
            patch["name"] = json!(name(args, "name", 120)?);
            patch["renamed"] = json!(true);
        }
        if let Some(archived) = args["archived"].as_bool() {
            patch["archivedAt"] = if archived {
                json!(host_store::now())
            } else {
                Value::Null
            };
        }
        if patch.as_object().unwrap().is_empty() {
            return Err("缺少会话修改内容".into());
        }
        let mut next = current.clone();
        next.as_object_mut()
            .unwrap()
            .extend(patch.as_object().unwrap().clone());
        (patch, session_view(&next))
    };
    Ok((
        Edit::Change(Change {
            collection: Collection::Sessions,
            id: id.into(),
            value,
        }),
        result,
    ))
}

fn role_view(role: &Value) -> Value {
    json!({"role":role,"revision":host_store::fingerprint(role)})
}

fn references_role(
    db: &rusqlite::Connection,
    snapshot: &Value,
    root: &std::path::Path,
    id: &str,
) -> Result<bool, String> {
    if entries(snapshot, "sessions").any(|s| {
        entries(s, "roleIds").any(|r| r == id)
            || entries(s, "messages")
                .any(|m| m["roleId"] == id || entries(m, "mentionIds").any(|r| r == id))
    }) || entries(snapshot, "schedules").any(|s| entries(s, "mentionIds").any(|r| r == id))
        || workflows::definitions(root)?
            .iter()
            .any(|w| entries(w, "nodes").any(|n| n["roleId"] == id))
    {
        return Ok(true);
    }
    db.query_row("SELECT EXISTS(SELECT 1 FROM task_inbox WHERE json_extract(document,'$.automation.roleId')=?1
        OR json_extract(document,'$.management.role.id')=?1
        OR EXISTS(SELECT 1 FROM json_each(document,'$.mentionIds') WHERE value=?1))",[id], |row|row.get(0)).map_err(|e|e.to_string())
}

fn role_edit(
    db: &rusqlite::Connection,
    snapshot: &Value,
    root: &std::path::Path,
    source: &str,
    method: &str,
    args: &Value,
) -> Result<(Edit, Value), String> {
    let id = required(args, "id")?;
    host_store::valid_id(id)?;
    let previous = record(snapshot, "roles", &args["id"]);
    if method == "role_create" {
        if previous.is_some() {
            return Err("角色 ID 已存在，请查询原角色".into());
        }
    } else {
        check_revision(previous.ok_or("角色不存在")?, args)?;
    }
    let (value, result) = if method == "role_delete" {
        if references_role(db, snapshot, root, id)? {
            return Err("角色仍被会话、计划、工作流或任务引用，请归档角色".into());
        }
        (Value::Null, json!({"deleted":true}))
    } else {
        let source = record(snapshot, "sessions", &json!(source)).ok_or("来源会话不存在")?;
        let mut role = previous.cloned().unwrap_or_else(|| {
            let mut role = json!({"id":id,"color":"#64748b","profileId":""});
            for field in [
                "agentId",
                "profileId",
                "nativeModel",
                "reasoningEffort",
                "providerInstanceId",
            ] {
                if let Some(value) = source.get(field) {
                    role[field] = value.clone();
                }
            }
            role
        });
        if let Some(patch) = args["role"].as_object() {
            role.as_object_mut().unwrap().extend(patch.clone());
            role["name"] = json!(name(&role, "name", 100)?);
            if role["identity"]
                .as_str()
                .is_none_or(|text| text.trim().is_empty() || text.contains('\0'))
            {
                return Err("请填写角色职责".into());
            }
            if let Some(color) = patch.get("color").and_then(Value::as_str) {
                if color.len() != 7
                    || !color.starts_with('#')
                    || !color.as_bytes()[1..].iter().all(u8::is_ascii_hexdigit)
                {
                    return Err("角色颜色无效".into());
                }
            }
            if patch.get("mentionIds").is_some()
                && entries(&role, "mentionIds")
                    .any(|id| record(snapshot, "resources", id).is_none())
            {
                return Err("角色引用的资源不存在，请先查询资源".into());
            }
        }
        if previous.is_none()
            || [
                "agentId",
                "profileId",
                "providerInstanceId",
                "nativeModel",
                "reasoningEffort",
            ]
            .iter()
            .any(|field| args["role"].get(*field).is_some())
        {
            let agent = record(snapshot, "agents", &role["agentId"]).ok_or("角色执行器不可用")?;
            if role["profileId"].as_str().is_some_and(|id| !id.is_empty())
                && (agent["protocol"] == "acp"
                    || record(snapshot, "profiles", &role["profileId"]).is_none())
            {
                return Err("角色模型配置不可用".into());
            }
            if role["providerInstanceId"]
                .as_str()
                .is_some_and(|id| !id.is_empty())
                && record(snapshot, "providerInstances", &role["providerInstanceId"])
                    .is_none_or(|i| i["agentId"] != role["agentId"])
            {
                return Err("角色账号不属于所选执行器".into());
            }
        }
        if let Some(archived) = args["archived"].as_bool() {
            if archived {
                role["archivedAt"] = json!(host_store::now());
            } else {
                role.as_object_mut().unwrap().remove("archivedAt");
            }
        }
        let result = role_view(&role);
        (role, result)
    };
    Ok((
        Edit::Change(Change {
            collection: Collection::Roles,
            id: id.into(),
            value,
        }),
        result,
    ))
}

#[cfg(feature = "desktop")]
pub(super) async fn dispatch(
    context: &Context,
    method: &str,
    args: &Value,
) -> Result<Value, String> {
    if method.starts_with("task_inbox_") {
        return task(
            &context.app,
            context.lineage.parent_id.as_deref(),
            method,
            args,
        )
        .await;
    }
    if method.starts_with("schedule_") {
        return schedules::dispatch(context, method, args).await;
    }
    if method.starts_with("workflow_") {
        return workflows::dispatch(context, method, args).await;
    }
    let source = context.lineage.session_id.clone();
    match method {
        "role_list" | "role_get" | "session_list" | "session_get" => {
            let snapshot = context.snapshot().await?;
            read_catalog(&snapshot, &source, method, args)
        }
        "role_create" | "role_update" | "role_delete" => {
            let root = context.root()?;
            let operation = method.to_owned();
            let input = args.clone();
            edit(context, "roles", method, args, move |db, snapshot| {
                role_edit(db, snapshot, &root, &source, &operation, &input)
            })
            .await
        }
        "session_create" | "session_update" | "session_delete" => {
            let operation = method.to_owned();
            let input = args.clone();
            edit(context, "sessions", method, args, move |db, snapshot| {
                session_edit(db, snapshot, &source, &operation, &input)
            })
            .await
        }
        _ => Err("未知管理操作".into()),
    }
}

fn read_catalog(
    snapshot: &Value,
    source: &str,
    method: &str,
    args: &Value,
) -> Result<Value, String> {
    match method {
        "role_list" => {
            let mut result = page_of(
                entries(snapshot, "roles").map(|role| {
                    json!({
                        "id":role["id"],"name":role["name"],"agentId":role["agentId"],
                        "profileId":role["profileId"],"archivedAt":role["archivedAt"]
                    })
                }),
                args,
            );
            for key in ["agents", "profiles"] {
                result[key] = json!(entries(snapshot, key)
                    .map(|value| json!({"id":value["id"],"name":value["name"]}))
                    .collect::<Vec<_>>());
            }
            Ok(result)
        }
        "role_get" => record(snapshot, "roles", &args["id"])
            .map(role_view)
            .ok_or("角色不存在".into()),
        "session_get" => record(snapshot, "sessions", &args["id"])
            .filter(|session| session["skydive"] != true || session["id"] == source)
            .map(session_view)
            .ok_or("会话不存在".into()),
        _ => {
            let query = args["query"].as_str().unwrap_or("").to_lowercase();
            Ok(page_of(
                entries(snapshot, "sessions")
                    .filter(|s| {
                        s["skydive"] != true
                            && args["workspaceId"]
                                .as_str()
                                .is_none_or(|id| id.is_empty() || s["workspaceId"] == id)
                            && args["archived"]
                                .as_bool()
                                .is_none_or(|archived| s["archivedAt"].is_number() == archived)
                            && (args["assignable"] != true || assignable(s, source))
                            && s["name"]
                                .as_str()
                                .unwrap_or("")
                                .to_lowercase()
                                .contains(&query)
                    })
                    .map(session_metadata),
                args,
            ))
        }
    }
}

#[cfg(not(feature = "desktop"))]
pub(crate) async fn server(
    app: &Host,
    run: &std::sync::Arc<crate::engine::Process>,
    module: &str,
    method: &str,
    args: &Value,
    command: &str,
) -> Result<Value, String> {
    use crate::server_remote::workbench::read;
    if method.starts_with("task_inbox_") {
        return task(app, Some(command), method, args).await;
    }
    if matches!(method, "session_send" | "session_assignment_get") {
        return crate::session_tools::assignment::dispatch(app, run, method, args).await;
    }
    let source = run.request.session_id.clone();
    let run = run.clone();
    let (module, method, args, command) = (
        module.to_owned(),
        method.to_owned(),
        args.clone(),
        command.to_owned(),
    );
    let (result, events) = read(app, move |file, store| {
        if *run.done.borrow() || *run.cancel.borrow() {
            return Err("任务已结束".into());
        }
        let root = file.parent().ok_or("应用目录不可用")?;
        let snapshot = if matches!(
            method.as_str(),
            "session_search" | "session_get" | "session_update" | "session_delete"
        ) {
            crate::host_snapshot::load(file, store)?
        } else {
            crate::host_snapshot::load_compact(file, store)?
        };
        let session = crate::server_remote::workbench::lookup(&snapshot, &source)?;
        if session["archivedAt"].is_number() {
            return Err("来源会话已归档".into());
        }
        if method.starts_with("workflow_") {
            return workflows::execute(
                root,
                store,
                &snapshot,
                &source,
                Some(&command),
                &method,
                &args,
            )
            .map(|value| (value, vec![]));
        }
        if method == "session_search" {
            let mut args = args;
            if args["sessionId"] == "current" {
                args["sessionId"] = json!(source);
            }
            let db = store.connection()?;
            return crate::session_tools::search::search_with_queue(root, &snapshot, &args, Some(&db))
                .map(|value| (value, vec![]));
        }
        if matches!(
            method.as_str(),
            "role_list" | "role_get" | "session_list" | "session_get"
        ) {
            return read_catalog(&snapshot, &source, &method, &args).map(|value| (value, vec![]));
        }
        let fingerprint =
            host_store::fingerprint(&json!({"module":module,"tool":method,"arguments":args}));
        crate::personal_tools::edit_on(store, file, &source, &command, &fingerprint, |db, _| {
            match module.as_str() {
                "roles" => role_edit(db, &snapshot, root, &source, &method, &args),
                "sessions" => session_edit(db, &snapshot, &source, &method, &args),
                _ => Err("未知管理操作".into()),
            }
        })
    })
    .await?;
    if !events.is_empty() {
        app.publish(events);
    }
    Ok(result)
}
