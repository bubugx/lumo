use super::*;
use crate::{host_queue, host_queue_runtime::PreparedTurn, host_store::StoredEvent};
use std::path::Path;

pub(super) fn schema(db: &rusqlite::Connection) -> Result<(), String> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS lumo_followups(
            parent_id TEXT NOT NULL, command_id TEXT NOT NULL, goal_id TEXT NOT NULL,
            work_id TEXT NOT NULL, kind TEXT NOT NULL, run_id TEXT NOT NULL,
            source_run_id TEXT NOT NULL, fingerprint TEXT NOT NULL,
            PRIMARY KEY(parent_id,command_id)
        );
        CREATE INDEX IF NOT EXISTS lumo_followup_work ON lumo_followups(parent_id,kind,work_id);
        CREATE INDEX IF NOT EXISTS lumo_followup_goal ON lumo_followups(goal_id);",
    )
    .map_err(error)
}

pub(super) fn task_source(
    db: &rusqlite::Connection,
    parent: &str,
    id: &str,
) -> Result<Option<String>, String> {
    db.query_row(
        "SELECT source_run_id FROM lumo_followups WHERE parent_id=?1 AND kind='task' AND work_id=?2 ORDER BY rowid LIMIT 1",
        params![parent, id],
        |row| row.get(0),
    )
    .optional()
    .map_err(error)
}

pub(super) fn ordinary_session(session: &Value, parent: &str, task: bool) -> bool {
    session["id"] != parent
        && session["kind"] != "lumo"
        && session["mode"].as_str().unwrap_or("single") == "single"
        && session["deviceTask"].is_null()
        && !session["scheduleId"].is_string()
        && (task || !session["inboxId"].is_string())
}

pub(super) fn session_in_project(session: &Value, workspace: &str) -> bool {
    session["workspaceId"] == workspace || session["workspaceIds"].as_array()
        .is_some_and(|ids| ids.iter().any(|id| id == workspace))
}

fn recorded_parent(db: &rusqlite::Connection, session: &Value) -> Result<Option<String>, String> {
    let linked: Option<String> = db.query_row(
        "SELECT parent_id FROM lumo_sessions WHERE id=?1", [session["id"].as_str()], |row| row.get(0),
    ).optional().map_err(error)?;
    Ok(linked.or_else(|| session["lumoDelegation"]["parentSessionId"].as_str().map(str::to_owned)))
}

pub(super) fn owned_by_another_parent(db: &rusqlite::Connection, session: &Value, parent: &str) -> Result<bool, String> {
    Ok(recorded_parent(db, session)?.is_some_and(|owner| owner != parent))
}

struct Target<'a> {
    session: &'a Value,
    confirm: bool,
    item: Option<Item>,
}

fn original_role<'a>(snapshot: &'a Value, session: &'a Value, item: Option<&'a Item>) -> Result<Option<&'a str>, String> {
    use crate::host_preparation::role_dispatch;
    let role = item.and_then(|item| item.management.role.as_ref()).and_then(|choice| choice.id.as_deref())
        .or_else(|| role_dispatch::bound_role(snapshot, session))
        .or_else(|| snapshot["roleRecords"]["conversations"].as_array().into_iter().flatten().rev()
            .find(|link| link["sessionId"] == session["id"] && link["workspaceId"] == session["workspaceId"])
            .and_then(|link| link["roleId"].as_str()))
        .or_else(|| session["messages"].as_array().into_iter().flatten().rev()
            .find(|message| message["role"] == "assistant" && message["segmentClosed"] != true)
            .and_then(|message| message["roleId"].as_str()));
    if role.is_some_and(|id| !role_dispatch::allowed_in_concierge(snapshot, id)) {
        return Err("该角色不在管家可调用范围，请核对管家设置".into());
    }
    Ok(role)
}

fn target<'a>(
    db: &rusqlite::Connection,
    snapshot: &'a Value,
    parent: &str,
    args: &Value,
) -> Result<Target<'a>, String> {
    let id = args["id"].as_str().ok_or("缺少原任务或会话标识")?;
    let task = args["kind"] == "task";
    if task && runtime::is_deleted(db, id)? && deleted_task_result(db, parent, id)?.is_some() {
        return Err(runtime::DELETED_TASK_NOTICE.into());
    }
    let item = task.then(|| get_on(db, id)).transpose()?;
    if let Some(item) = &item {
        if item.state == "dismissed" || item.management.archived_at.is_some() {
            return Err("请先在任务详情恢复原任务".into());
        }
        if item.control_pending.is_some() {
            return Err("任务正在停止，请等待停止回执".into());
        }
        if item
            .management
            .workspace
            .as_ref()
            .is_some_and(|work| work.status != "ready")
        {
            return Err("请先在任务详情恢复原工作区".into());
        }
    }
    let session_id = match &item {
        Some(item) => item
            .session_id
            .as_deref()
            .filter(|_| item.execution_linked)
            .ok_or("原任务尚无执行会话，请在任务详情确认执行")?,
        None => id,
    };
    let session = snapshot["sessions"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|value| value["id"] == session_id && !value["archivedAt"].is_number())
        .ok_or("原执行会话不可用")?;
    if !ordinary_session(session, parent, task) {
        return Err("请从原任务或会话的执行入口继续此工作".into());
    }
    let recorded_parent = recorded_parent(db, session)?;
    if recorded_parent.as_deref().is_some_and(|owner| owner != parent) {
        return Err("此执行会话由另一个管家对话管理，请回到其来源对话继续".into());
    }
    let associated = match &item {
        Some(item) => {
            (item.source.id == format!("lumo:{parent}")
                && item.source.session_id.as_deref() == Some(parent))
                || task_source(db, parent, id)?.is_some()
        }
        None => recorded_parent.as_deref() == Some(parent),
    };
    if !associated {
        let workspace_id = args["workspaceId"]
            .as_str()
            .ok_or("请核实并指定原工作的项目 ID")?;
        project_work::project(snapshot, workspace_id)?;
        let matches_project = match &item {
            Some(item) => projects::ids(&item.draft).contains(&workspace_id),
            None => session_in_project(session, workspace_id),
        };
        if !matches_project {
            return Err("所选任务或会话不属于指定项目".into());
        }
    }
    Ok(Target {
        session,
        confirm: !associated,
        item,
    })
}

pub(super) fn confirmation(
    store: &HostStore,
    snapshot: &Value,
    parent: &str,
    args: &Value,
) -> Result<Value, String> {
    let db = store.connection()?;
    let Target {
        session,
        confirm,
        item,
    } = target(&db, snapshot, parent, args)?;
    Ok(json!({
        "confirm": confirm,
        "sessionId": session["id"],
        "title": item.as_ref().map(|item| item.draft.title.as_str()).or(session["name"].as_str()),
        "workspaceId": session["workspaceId"],
        "agentId": session["agentId"],
        "roleId": original_role(snapshot, session, item.as_ref())?,
    }))
}

fn permission(parent: &Value, target: &Value) -> &'static str {
    let modes = [
        parent["permissionMode"].as_str(),
        target["permissionMode"].as_str(),
    ];
    match modes {
        [Some("full"), Some("full")] => "full",
        [Some("full" | "auto"), Some("full" | "auto")] => "auto",
        _ => "ask",
    }
}

pub(super) fn enqueue(
    store: &HostStore,
    file: &Path,
    parent: &str,
    parent_run: &str,
    args: &Value,
    authorized: &Value,
) -> Result<(Value, Vec<StoredEvent>), String> {
    let snapshot = dispatch::load_snapshot(file, store)?;
    let parent_session = owner(&snapshot, parent)?;
    let db = store.connection()?;
    let tx = write_transaction(&db)?;
    let id = args["id"].as_str().ok_or("缺少原任务或会话标识")?;
    let command_id = args["commandId"].as_str().ok_or("缺少继续执行标识")?;
    let instruction = args["instruction"]
        .as_str()
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .ok_or("请填写继续执行说明")?;
    let fingerprint = host_store::fingerprint(args);
    let prior: Option<(String, String)> = tx
        .query_row(
            "SELECT run_id,fingerprint FROM lumo_followups WHERE parent_id=?1 AND command_id=?2",
            params![parent, command_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(error)?;
    if let Some((run_id, previous)) = prior {
        if previous != fingerprint {
            return Err("相同继续执行标识已用于不同内容".into());
        }
        return Ok((
            json!({"work":work_result(store, parent, id, false)?,"queuedRunId":run_id}),
            vec![],
        ));
    }
    let Target {
        session,
        confirm,
        item,
    } = target(&tx, &snapshot, parent, args)?;
    let role = original_role(&snapshot, session, item.as_ref())?;
    if authorized["sessionId"] != session["id"]
        || authorized["agentId"] != session["agentId"]
        || authorized["workspaceId"] != session["workspaceId"]
        || authorized["roleId"].as_str() != role
        || confirm && authorized["confirm"] != true
    {
        return Err("原工作已更新，请重新核对后继续".into());
    }
    let session_id = session["id"].as_str().ok_or("会话标识不可用")?;
    let workspace_id = session["workspaceId"].as_str().filter(|id| !id.is_empty());
    let workspace = workspace_id.map(|id| project_work::project(&snapshot, id)).transpose()?;
    let directory = session["directory"]
        .as_str()
        .filter(|path| !path.is_empty())
        .or_else(|| workspace.and_then(|value| value["path"].as_str()))
        .ok_or("原会话没有可用的工作目录，请为项目关联工作文件夹")?;
    let cwd = dunce::canonicalize(directory)
        .ok()
        .filter(|dir| dir.is_dir())
        .ok_or("原会话文件夹不可用，请在项目设置中重新关联")?;
    let goal = runtime::run_goal(&tx, parent_run)?;
    let active: bool = tx
        .query_row("SELECT state='active' FROM lumo_goals WHERE id=?1", [&goal], |r| r.get(0))
        .map_err(error)?;
    if !active {
        return Err("管家目标已停止或完成".into());
    }
    let stamp = host_store::fingerprint(&json!([parent, command_id]));
    let run_id = format!("lumo-followup-{stamp}");
    let message_id = format!("lumo-followup-message-{stamp}");
    let time = host_store::now();
    let mut message = json!({"id":message_id,"name":"Lumo","role":"user","time":time,
        "blocks":[{"type":"text","id":format!("lumo-followup-text-{stamp}"),"text":instruction}]});
    let mut logical = session.clone();
    if let Some(role) = role {
        message["mentionIds"] = json!([role]);
        message["directRoleIds"] = json!([role]);
        if let Some(item) = &item {
            logical["inboxId"] = json!(item.id);
            logical["roleIds"] = json!([role]);
        }
    }
    logical["permissionMode"] = json!(permission(parent_session, session));
    let history = logical["messages"]
        .as_array_mut()
        .ok_or("原会话记录不可用")?;
    history.push(message.clone());
    let plan = crate::host_preparation::prepare(crate::types::SingleTurnPreparation {
        configuration: crate::host_preparation::execution_configuration(&snapshot),
        session: logical,
        agent_id: session["agentId"].as_str().unwrap_or("").into(),
        profile_id: session["profileId"].as_str().unwrap_or("").into(),
        cwd: cwd.to_string_lossy().into_owned(),
        run_id: run_id.clone(),
        assistant_id: format!("lumo-followup-answer-{stamp}"),
        time,
        retry: false,
        queued: true,
    })?;
    let role_receipt = role.map(|role| json!({
        "id":role,
        "name":plan.assistant["name"],
        "version":plan.assistant["roleExecution"]["configurationVersion"]
    }));
    let (_, events) = host_queue::mutate_on(
        &tx,
        &format!("lumo-followup-command-{stamp}"),
        session_id,
        host_queue::Mutation::Schedule {
            message,
            spec: PreparedTurn {
                request: plan.request,
                assistant: plan.assistant,
                resume_prompt: plan.resume_prompt,
                context_runs: plan.context_runs,
                predecessor: None,
                allow_failure: true,
                immediate: false,
                require_confirmation: false,
                replay: false,
            },
        },
    )?;
    let kind = args["kind"].as_str().ok_or("缺少任务或会话类型")?;
    tx.execute(
        "INSERT INTO lumo_followups VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",
        params![
            parent,
            command_id,
            goal,
            id,
            kind,
            run_id,
            parent_run,
            fingerprint
        ],
    )
    .map_err(error)?;
    tx.execute(
        "INSERT INTO lumo_runs(run_id,goal_id,task_id) VALUES(?1,?2,?3)",
        params![run_id, goal, id],
    )
    .map_err(error)?;
    if item.is_none() {
        sessions::track_followup(
            &tx,
            session,
            parent,
            parent_run,
            &goal,
            &run_id,
            instruction,
            role_receipt.as_ref(),
        )?;
    }
    tx.commit().map_err(error)?;
    Ok((
        json!({"work":work_result(store, parent, id, false)?,"queuedRunId":run_id}),
        events,
    ))
}
