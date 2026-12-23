use super::*;
use crate::{host_sessions, host_team, host_team_runtime};

pub(super) fn properties(id: &Value) -> Value {
    json!({"requestId":id,"workspaceId":id,"coordinatorId":id,"priorTeamSessionId":id,
        "title":{"type":"string","minLength":1,"maxLength":160},
        "objective":{"type":"string","minLength":1,"maxLength":8000},
        "tasks":{"type":"array","minItems":2,"maxItems":20,"items":{
            "type":"object","additionalProperties":false,
            "required":["id","roleId","title","instruction","deliverable"],
            "properties":{"id":id,"roleId":id,"title":{"type":"string","minLength":1,"maxLength":160},
                "instruction":{"type":"string","minLength":1,"maxLength":7000},
                "deliverable":{"type":"string","minLength":1,"maxLength":2400},
                "access":{"enum":["read","write"],"description":"只读检查用 read，修改文件用 write。"},
                "paths":{"type":"array","maxItems":128,"uniqueItems":true,
                    "description":"准确列出本步骤涉及的项目内相对文件或目录，勿用通配符。不同角色的独立工作声明互不重叠的范围即可并行。范围不确定时留空，涉及写入时独占。",
                    "items":{"type":"string","minLength":1,"maxLength":300}},
                "dependsOn":{"type":"array","maxItems":19,"uniqueItems":true,"items":id,
                    "description":"只引用必须先完成的步骤 ID。独立交付同批安排，消费它们的整合或复核步骤依赖对应交付。"}
            }
        }}
    })
}

// Validate before showing the plan for approval. These are scheduler scopes,
// not additional filesystem permissions. An omitted scope stays exclusive for writes.
fn task_paths(task: &Value) -> Result<Vec<String>, String> {
    let Some(value) = task.get("paths") else {
        return Ok(vec![]);
    };
    let paths = value.as_array().ok_or("文件范围必须为路径数组")?;
    if paths.len() > 128 {
        return Err("每项分工最多声明 128 个文件范围".into());
    }
    let mut scopes = Vec::new();
    for path in paths {
        let raw = path.as_str().ok_or("文件范围必须为相对路径")?;
        let scope = raw
            .split(['/', '\\'])
            .filter(|part| !part.is_empty() && *part != ".")
            .collect::<Vec<_>>()
            .join("/");
        if raw.len() > 300
            || raw.starts_with(['/', '\\'])
            || raw.chars().any(char::is_control)
            || scope.is_empty()
            || scope.starts_with('~')
            || scope.contains([':', '*', '?', '[', '{'])
            || scope.split('/').any(|part| part == ".." || part.trim() != part)
        {
            return Err("请使用项目内具体的相对文件或目录路径，范围未知时留空".into());
        }
        if !scopes.contains(&scope) {
            scopes.push(scope);
        }
    }
    Ok(scopes)
}

struct Plan<'a> {
    parent: &'a Value,
    roles: Vec<&'a Value>,
    tasks: Vec<host_team::Task>,
    project: &'a Value,
    draft: Draft,
}

fn plan<'a>(snapshot: &'a Value, parent: &str, args: &Value) -> Result<Plan<'a>, String> {
    let parent = owner(snapshot, parent)?;
    let workspace = args["workspaceId"].as_str().ok_or("团队方案缺少项目")?;
    let project = project_work::project(snapshot, workspace)?;
    if !project_work::has_working_directory(project) {
        return Err("请先为团队关联项目工作目录".into());
    }
    let title = args["title"].as_str().unwrap_or("").trim();
    let objective = args["objective"].as_str().unwrap_or("").trim();
    if title.is_empty() || objective.is_empty() {
        return Err("团队方案需要名称和目标".into());
    }
    let coordinator = args["coordinatorId"].as_str().ok_or("缺少负责协调的角色")?;
    let mut role_ids = Vec::new();
    let mut tasks = Vec::new();
    for task in args["tasks"].as_array().ok_or("缺少角色分工")? {
        let id = task["id"].as_str().ok_or("缺少步骤标识")?;
        let role = task["roleId"].as_str().ok_or("缺少步骤角色")?;
        host_store::valid_id(id)?;
        if !role_ids.contains(&role) {
            role_ids.push(role);
        }
        let title = task["title"].as_str().unwrap_or("").trim();
        let instruction = task["instruction"].as_str().unwrap_or("").trim();
        let deliverable = task["deliverable"].as_str().unwrap_or("").trim();
        if title.is_empty() || instruction.is_empty() || deliverable.is_empty() {
            return Err("每项分工都需要名称、工作说明和交付要求".into());
        }
        let paths = task_paths(task)?;
        let access = task["access"].as_str().unwrap_or("write");
        let mut instruction = format!("{instruction}\n\n交付要求：{deliverable}");
        if access == "read" && !paths.is_empty() {
            instruction.push_str(&format!("\n只读检查范围：{}", paths.join("、")));
            if instruction.chars().count() > 12000 {
                return Err("只读任务说明与范围过长，请缩小范围或拆分任务".into());
            }
        }
        tasks.push(host_team::Task {
            id: id.into(),
            title: title.into(),
            role_id: role.into(),
            instruction,
            access: access.into(),
            depends_on: serde_json::from_value(task.get("dependsOn").cloned().unwrap_or(json!([])))
                .map_err(error)?,
            phase: "work".into(),
            status: "pending".into(),
            stage: String::new(),
            paths,
            handoff_from: vec![],
            context_sources: vec![],
            message_id: None,
        });
    }
    if role_ids.len() < 2 || !role_ids.contains(&coordinator) {
        return Err("团队方案须为至少两个角色安排工作，并从中选定负责人".into());
    }
    let pool = policy::pool(snapshot);
    let roles = role_ids
        .iter()
        .map(|id| {
            if !pool.iter().any(|role| role["id"] == *id) {
                return Err("方案中的角色已停用、不在管家可调用范围或配置不可用".into());
            }
            snapshot["roles"]
                .as_array()
                .into_iter()
                .flatten()
                .find(|role| role["id"] == *id)
                .ok_or_else(|| "方案中的角色已经移除".into())
        })
        .collect::<Result<Vec<_>, String>>()?;
    host_team::validate_graph(&tasks)?;
    let parent_id = parent["id"].as_str().ok_or("管家会话标识缺失")?;
    let (proposal, _) = super::proposal(
        snapshot,
        parent_id,
        &json!({
            "requestId":args["requestId"],"title":title,"instruction":objective,"workspaceIds":[workspace],
        }),
    )?;
    Ok(Plan {
        parent,
        roles,
        tasks,
        project,
        draft: proposal.draft,
    })
}

fn previous_handoff(
    db: &rusqlite::Connection, parent: &str, args: &Value,
) -> Result<Option<Value>,String> {
    let Some(id) = args["priorTeamSessionId"].as_str() else { return Ok(None); };
    let raw: Option<(String,String)> = db.query_row(
        "SELECT s.document,t.document FROM lumo_sessions s JOIN host_teams t ON t.id=s.run_id
         WHERE s.id=?1 AND s.parent_id=?2 AND json_extract(s.document,'$.teamId')=t.id",
        params![id,parent], |row| Ok((row.get(0)?,row.get(1)?)),
    ).optional().map_err(error)?;
    let (receipt, workflow) = raw.ok_or("此前团队不属于当前管家会话")?;
    let receipt: Value = serde_json::from_str(&receipt).map_err(error)?;
    if receipt["workspaceId"] != args["workspaceId"] {
        return Err("此前团队与新方案的项目不一致".into());
    }
    let workflow: host_team::Workflow = serde_json::from_str(&workflow).map_err(error)?;
    Ok(Some(host_team::context::handoff(&workflow)))
}

pub(super) fn confirmation(
    db: &rusqlite::Connection, snapshot: &Value, parent: &str, args: &Value,
) -> Result<Value, String> {
    let plan = plan(snapshot, parent, args)?;
    let roles = plan
        .roles
        .iter()
        .map(|role| json!({"id":role["id"],"name":role["name"]}))
        .collect::<Vec<_>>();
    let directories = projects::resolve(snapshot, &plan.draft)?;
    let prior = previous_handoff(db,parent,args)?;
    Ok(json!({
        "card":{"lumoAction":"teamPlan","title":plan.draft.title,"objective":plan.draft.instruction,
            "projectName":plan.project["name"],"roles":roles,"coordinatorId":args["coordinatorId"],"tasks":args["tasks"],
            "priorTeamSessionId":args["priorTeamSessionId"]},
        "scope":host_store::fingerprint(&json!([directories,plan.roles,plan.parent["permissionMode"],prior])),
        "priorHandoff":prior
    }))
}

fn team_key(goal: &str, request: &str) -> String {
    host_store::fingerprint(&json!([goal, "team", request]))
}

fn existing(
    db: &rusqlite::Connection,
    parent: &str,
    id: &str,
    args: &Value,
) -> Result<bool, String> {
    let fingerprint: Option<String> = db.query_row(
        "SELECT json_extract(document,'$.planFingerprint') FROM lumo_sessions WHERE id=?1 AND parent_id=?2",
        params![id,parent], |row| row.get(0),
    ).optional().map_err(error)?;
    if fingerprint
        .as_ref()
        .is_some_and(|old| *old != host_store::fingerprint(args))
    {
        return Err("相同请求标识已用于另一套团队方案".into());
    }
    Ok(fingerprint.is_some())
}

pub(super) fn create(
    store: &HostStore,
    snapshot: &Value,
    parent: &str,
    run: &str,
    args: &Value,
    approved: &Value,
) -> Result<(Value, Vec<host_store::StoredEvent>), String> {
    let db = store.connection()?;
    let tx = write_transaction(&db)?;
    let goal = runtime::run_goal(&tx, run)?;
    let key = team_key(&goal, args["requestId"].as_str().ok_or("缺少请求标识")?);
    let id = format!("lumo-team-session-{key}");
    if existing(&tx, parent, &id, args)? {
        tx.commit().map_err(error)?;
        return Ok((sessions::result(store, parent, &id, true)?, vec![]));
    }
    if confirmation(&tx, snapshot, parent, args)? != *approved {
        return Err("项目目录、角色或管家权限已更新，请重新提交方案确认".into());
    }
    let plan = plan(snapshot, parent, args)?;
    let mut step =
        json!({"requestId":args["requestId"],"kind":"team","stepId":format!("team-{key}")});
    step["teamPlan"] = args.clone();
    let registration = runtime::register(&tx, parent, run, &step, &plan.draft)?;
    let team_id = format!("lumo-team-{key}");
    let directories = projects::resolve(snapshot, &plan.draft)?;
    let cwd = directories
        .first()
        .and_then(|p| p["path"].as_str())
        .ok_or("团队项目目录不可用")?;
    let coordinator = args["coordinatorId"].as_str().ok_or("缺少团队负责人")?;
    let leader = plan
        .roles
        .iter()
        .copied()
        .find(|role| role["id"] == coordinator)
        .ok_or("负责人不可用")?;
    let time = host_store::now();
    let user_id = format!("{id}-request");
    let message = json!({"id":user_id,"role":"user","name":"Lumo","time":time,
        "blocks":[{"id":format!("{id}-body"),"type":"text","text":plan.draft.instruction}]});
    let session = json!({"id":id,"name":plan.draft.title,"renamed":true,"workspaceId":plan.draft.workspace_id,
        "workspaceIds":[plan.draft.workspace_id],"projectDirectories":directories,"agentId":leader["agentId"],
        "profileId":leader["profileId"],"providerInstanceId":leader["providerInstanceId"],"nativeModel":leader["nativeModel"],
        "reasoningEffort":leader["reasoningEffort"],"permissionMode":plan.draft.permission_mode,
        "mode":"team","roleIds":plan.roles.iter().map(|r|&r["id"]).collect::<Vec<_>>(),"nativeIds":{},
        "directory":cwd,"messages":[message],"created":time,"status":"idle",
        "lumoDelegation":{"parentSessionId":parent,"sourceRunId":run,"kind":"session","teamId":team_id}});
    let configuration = crate::host_preparation::execution_configuration(snapshot);
    let mut members = Vec::new();
    for (index, role) in plan.roles.iter().enumerate() {
        let role_id = role["id"].as_str().ok_or("角色标识不可用")?;
        let mut logical = session.clone();
        // Prepare a single member's provider template. The team actor owns
        // the actual attempt, including its prompt and transcript message.
        logical["mode"] = json!("single");
        logical["messages"][0]["mentionIds"] = json!([role_id]);
        let mut prepared = crate::host_preparation::prepare(crate::types::SingleTurnPreparation {
            configuration: configuration.clone(),
            session: logical,
            cwd: cwd.into(),
            agent_id: role["agentId"].as_str().unwrap_or("").into(),
            profile_id: role["profileId"].as_str().unwrap_or("").into(),
            run_id: format!("{team_id}-template-{index}"),
            assistant_id: format!("{team_id}-member-{index}"),
            time,
            retry: false,
            queued: false,
        })?;
        prepared.request.logical_turn = None;
        prepared.request.action = None;
        members.push(host_team::Member {
            id: role_id.into(),
            name: role["name"].as_str().unwrap_or(role_id).into(),
            identity: role["identity"].as_str().unwrap_or("").into(),
            request: prepared.request,
            message: prepared.assistant,
            role_memory_context: None,
        });
    }
    let spec = host_team::Spec {
        session_id: id.clone(),
        members,
        team: host_team::Team {
            concurrency: host_team::Concurrency::from_settings(snapshot),
            id: team_id.clone(),
            user_message_id: user_id,
            coordinator_id: coordinator.into(),
            status: "active".into(),
            tasks: plan.tasks,
            directed: true,
            revision: 0,
            detail: None,
            selection_mode: None,
        },
        explicit_role_ids: vec![],
        scoped_role_ids: vec![],
        workcopy_policy: None,
        expected_base_commit: None,
        shared_context: approved["priorHandoff"].is_object().then(||host_team::context::SharedContext {
            objective: plan.draft.instruction.clone(), history:String::new(),
            prior_handoff:Some(approved["priorHandoff"].clone()),
        }),
        governance: None,
        legacy_team: None,
        initial_guidance: vec![message],
        execution: None,
    };
    let creation = host_sessions::commit_creation(
        &tx,
        &format!("{id}-create"),
        &id,
        "lumo.team.create",
        snapshot,
        &host_sessions::Mutation {
            changes: vec![],
            create: vec![session],
            invalidate_native: vec![],
            archive: Default::default(),
            relocate: Default::default(),
        },
    )?;
    let (_, mut events) = host_team::submit_on(&tx, spec)?;
    events.splice(0..0, creation.event);
    let receipt = json!({"id":id,"kind":"session","sessionId":id,"teamId":team_id,"planFingerprint":host_store::fingerprint(args),
        "sourceRunId":run,"runId":team_id,"title":plan.draft.title,"agentId":leader["agentId"],
        "workspaceId":plan.draft.workspace_id,"workspaceIds":[plan.draft.workspace_id],"revision":1,"status":"running"});
    tx.execute(
        "INSERT INTO lumo_sessions VALUES(?1,?2,?3,?4,?5)",
        params![id, goal, parent, team_id, receipt.to_string()],
    )
    .map_err(error)?;
    tx.execute(
        "INSERT INTO lumo_steps VALUES(?1,?2,?3,?4,'[]')",
        params![goal, registration.key, id, registration.stamp],
    )
    .map_err(error)?;
    tx.commit().map_err(error)?;
    Ok((sessions::result(store, parent, &id, false)?, events))
}

pub(super) async fn dispatch(
    app: &AppHandle,
    process: &crate::engine::Process,
    args: &Value,
    prepared: Value,
) -> Result<Value, String> {
    let hub = app.state::<crate::Hub>();
    let parent = process.request.session_id.clone();
    let run = process.request.run_id.clone();
    let receipt = {
        let db = hub.host.connection()?;
        let goal = runtime::run_goal(&db, &run)?;
        let request = args["requestId"].as_str().ok_or("缺少请求标识")?;
        let id = format!("lumo-team-session-{}", team_key(&goal, request));
        if existing(&db, &parent, &id, args)? {
            return sessions::result(&hub.host, &parent, &id, true);
        }
        prepared["card"].clone()
    };
    process
        .authorize_host_confirmation("确认团队执行方案", receipt)
        .await?;
    if *process.done.borrow() || *process.cancel.borrow() {return Err("管家执行已结束".into());}
    let next = app.clone();
    let args = args.clone();
    let (result, events) = tauri::async_runtime::spawn_blocking(move || {
        let hub = next.state::<crate::Hub>();
        let _save = hub.save_lock.blocking_lock();
        let snapshot = crate::host_snapshot::load_compact(&hub.file, &hub.host)?;
        create(&hub.host, &snapshot, &parent, &run, &args, &prepared)
    })
    .await
    .map_err(error)??;
    crate::host_execution::publish(app, events);
    if let Some(id) = result["teamId"].as_str() {
        host_team_runtime::start(app.clone(), id.into());
    }
    changed(app);
    Ok(result)
}

pub(super) async fn followup(
    app: &AppHandle, run: &crate::engine::Process, args: &Value,
) -> Result<Value,String> {
    let parent = &run.request.session_id;
    let id = args["id"].as_str().ok_or("缺少团队会话标识")?;
    let store = &app.state::<crate::Hub>().host;
    let current = sessions::result(store,parent,id,true)?;
    let team = current["teamId"].as_str().ok_or("该工作不是团队会话")?;
    if let Some(project) = args["workspaceId"].as_str() {
        if !current["workspaceIds"].as_array().is_some_and(|ids|ids.iter().any(|id|id==project)) {
            return Err("团队会话不属于指定项目".into());
        }
    }
    if matches!(current["status"].as_str(),Some("succeeded")) {
        return Err("团队已完成，可用 lumo_team_dispatch 的 priorTeamSessionId 带上本次交接安排后续工作".into());
    }
    run.authorize_host_operation("续接原团队工作",json!({
        "id":id,"title":current["title"],"instruction":args["instruction"],"handoff":current["handoff"]
    })).await?;
    if *run.done.borrow() || *run.cancel.borrow() {return Err("管家执行已结束".into());}
    let command = format!("lumo-team-guide-{}",host_store::fingerprint(&json!([parent,args["commandId"]])));
    let user = json!({"id":command,"role":"user","name":"Lumo","lumoHandoff":true,
        "blocks":[{"id":format!("{command}-text"),"type":"text","text":args["instruction"]}]});
    host_team_runtime::host_team_control(app.clone(),app.state::<crate::Hub>(),
        command,team.into(),id.into(),"guide".into(),Some(user)).await?;
    Ok(json!({"work":sessions::result(store,parent,id,true)?}))
}

pub(super) fn result(
    db: &rusqlite::Connection,
    mut receipt: Value,
    team: &str,
    detail: bool,
) -> Result<Value, String> {
    let (status, revision, detail_text, cleared): (String, i64, Option<String>, bool) = db.query_row(
        "SELECT json_extract(document,'$.spec.team.status'),json_extract(document,'$.revision'),
         json_extract(document,'$.spec.team.detail'),json_extract(document,'$.cleared') FROM host_teams WHERE id=?1",
        [team], |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?,row.get(3)?)),
    ).map_err(error)?;
    receipt["status"] = json!(if cleared {
        "cancelled"
    } else {
        match status.as_str() {
            "complete" => "succeeded",
            "error" => "failed",
            "paused" => "cancelled",
            "waiting" => "waiting",
            _ => "running",
        }
    });
    receipt["revision"] = json!(revision);
    receipt["waiting"] = json!(detail_text);
    receipt
        .as_object_mut()
        .ok_or("团队回执无效")?
        .remove("planFingerprint");
    if detail {
        let raw: String = db
            .query_row(
                "SELECT document FROM host_teams WHERE id=?1",
                [team],
                |row| row.get(0),
            )
            .map_err(error)?;
        let workflow: host_team::Workflow = serde_json::from_str(&raw).map_err(error)?;
        receipt["handoff"] = host_team::context::handoff(&workflow);
        receipt["tasks"] = json!(workflow.spec.team.tasks.iter().map(|task| json!({
            "id":task.id,"title":task.title,"roleId":task.role_id,"status":task.status,"dependsOn":task.depends_on,
        })).collect::<Vec<_>>());
        receipt["result"] = json!(workflow.outcomes.iter().rev().take(20).map(|outcome| json!({
            "taskId":outcome.task_id,"succeeded":outcome.succeeded,"text":host_team::visible(&outcome.text).chars().take(600).collect::<String>(),
        })).collect::<Vec<_>>());
    }
    Ok(receipt)
}

pub(super) fn active_in_goal(
    db: &rusqlite::Connection,
    goal: &str,
) -> Result<Vec<(String, String)>, String> {
    let has_team: bool = db.query_row("SELECT EXISTS(SELECT 1 FROM lumo_sessions WHERE goal_id=?1 AND json_extract(document,'$.teamId') IS NOT NULL)",
        [goal], |row| row.get(0)).map_err(error)?;
    if !has_team {
        return Ok(vec![]);
    }
    let mut query = db
        .prepare(
            "SELECT s.id,s.run_id FROM lumo_sessions s JOIN host_teams t ON t.id=s.run_id
        WHERE s.goal_id=?1 AND json_extract(s.document,'$.teamId') IS NOT NULL
          AND json_extract(t.document,'$.spec.team.status') IN ('active','waiting')",
        )
        .map_err(error)?;
    let rows = query
        .query_map([goal], |row| Ok((row.get(0)?, row.get(1)?)))
        .map_err(error)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(error)
}

pub(super) async fn pause(
    app: &AppHandle,
    session: &str,
    team: &str,
    command: &str,
) -> Result<(), String> {
    let key = host_store::fingerprint(&json!([team, command]));
    let action = host_team_runtime::host_team_control(
        app.clone(),
        app.state::<crate::Hub>(),
        format!("lumo-team-stop-{key}"),
        team.into(),
        session.into(),
        "pause".into(),
        None,
    )
    .await;
    match action {
        Err(failure) if failure == "协作已结束，不能重新打开" => Ok(()),
        other => other.map(|_| ()),
    }
}

pub(super) async fn stop(
    app: &AppHandle,
    parent: &str,
    session: &str,
    id: &str,
    args: &Value,
) -> Result<Value, String> {
    let store = app.state::<crate::Hub>().host.clone();
    let current = sessions::result(&store, parent, session, false)?;
    if current["revision"] != args["revision"] {
        return Err("团队会话状态已更新，请重新核对后再停止".into());
    }
    pause(app, session, id, args["commandId"].as_str().unwrap_or("")).await?;
    sessions::result(&store, parent, session, true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dispatch_preserves_independent_scopes_and_real_dependencies() {
        let snapshot = json!({
            "workspaces":[{"id":"project","name":"项目","path":std::env::temp_dir()}],
            "sessions":[{"id":"manager","kind":"lumo","agentId":"cli","permissionMode":"ask"}],
            "agents":[{"id":"cli","command":"cli"}],
            "roles":[{"id":"alpha","agentId":"cli"},{"id":"beta","agentId":"cli"}]
        });
        let mut args = json!({
            "requestId":"dispatch","workspaceId":"project","coordinatorId":"alpha",
            "title":"整理资料","objective":"生成两份资料并复核","tasks":[
                {"id":"a","roleId":"alpha","title":"甲","instruction":"写入甲","deliverable":"甲",
                 "paths":["./data//a.json", "data\\a.json"]},
                {"id":"b","roleId":"beta","title":"乙","instruction":"写入乙","deliverable":"乙",
                 "paths":["data/b.json"]},
                {"id":"check","roleId":"alpha","title":"核对","instruction":"核对格式","deliverable":"核对记录",
                 "access":"read","paths":["data/"],"dependsOn":["a","b"]}
            ]
        });
        let spec = super::super::tools()
            .into_iter()
            .find(|tool| tool["name"] == "lumo_team_dispatch")
            .unwrap();
        crate::plugin_tools::validate_input(&spec["inputSchema"], &args, 0).unwrap();
        let parsed = plan(&snapshot, "manager", &args).unwrap();
        let tasks = &parsed.tasks;
        assert_eq!(parsed.draft.permission_mode, "ask");
        assert_eq!(tasks[0].access, "write");
        assert_eq!(tasks[0].paths, ["data/a.json"]);
        assert!(!host_team::conflict(&tasks[0], &tasks[1]));
        assert_eq!(tasks[2].depends_on, ["a", "b"]);
        assert_eq!(tasks[2].access, "read");
        assert!(tasks[2].instruction.contains("只读检查范围：data"));
        assert!(host_team::conflict(&tasks[1], &tasks[2]));

        args["tasks"][1].as_object_mut().unwrap().remove("paths");
        let legacy = plan(&snapshot, "manager", &args).unwrap();
        assert!(legacy.tasks[1].paths.is_empty());
        assert!(host_team::conflict(&legacy.tasks[0], &legacy.tasks[1]));
    }

    #[test]
    fn dispatch_rejects_invalid_scopes_before_confirmation() {
        assert!(task_paths(&json!({"paths":[]})).unwrap().is_empty());
        for path in [
            "", ".", "  ", "/tmp/x", "~/x", "../x", "a/../x", r"a\..\x", r"\\server\x",
            r"C:\x", "./C:/x", "src/*", "a\nb",
        ] {
            assert!(task_paths(&json!({"paths":[path]})).is_err(), "{path:?}");
        }
        assert!(task_paths(&json!({"paths":[7]})).is_err());
        assert!(task_paths(&json!({"paths":["文".repeat(101)]})).is_err());
        assert!(task_paths(&json!({"paths":vec!["x"; 129]})).is_err());
    }
}
