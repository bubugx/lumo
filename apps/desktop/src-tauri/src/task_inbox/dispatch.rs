use super::*;
use crate::{
    host_preparation, host_queue, host_queue_runtime::PreparedTurn, host_sessions, host_snapshot,
    types::SingleTurnPreparation,
};
use std::path::Path;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum StartMode {
    Manual,
    Automatic,
    Concierge,
}

pub(super) fn load_snapshot(file: &Path, store: &HostStore) -> Result<Value, String> {
    let mut snapshot = host_snapshot::load_compact(file, store)?;
    // The UI's library root is runtime state, omitted from workspace.json.
    snapshot["libraryRoot"] = json!(file.parent().ok_or("共享资源目录不可用")?);
    Ok(snapshot)
}

fn load_dispatch_snapshot(file: &Path, store: &HostStore) -> Result<Value, String> {
    let mut snapshot = host_snapshot::load_headers(file, store)?;
    if snapshot["version"] == 2 {
        // Structural commits validate the session IDs and revisions from the
        // full index. Continuations hydrate just the selected session below.
        snapshot["version"] = json!(1);
    }
    snapshot["libraryRoot"] = json!(file.parent().ok_or("共享资源目录不可用")?);
    Ok(snapshot)
}

fn validate_inputs(file: &Path, snapshot: &Value, draft: &Draft, resource_directories: Option<&Vec<Value>>) -> Result<(), String> {
    let project_ids = super::projects::ids(draft);
    let workspaces: Vec<_> = snapshot["workspaces"].as_array().into_iter().flatten().filter(|w| w["id"].as_str().is_some_and(|id| project_ids.contains(&id))).collect();
    let mut directories = resource_directories.cloned().unwrap_or_else(|| workspaces.iter().flat_map(|project| crate::projects::roots(project)).collect());
    directories.extend(workspaces.iter().filter_map(|project| project["homePath"].as_str()).map(|path| json!({"path":path})));
    for mention in &draft.mention_ids {
        if let Some(id) = mention.strip_prefix("resource:") {
            let resource = snapshot["resources"].as_array().into_iter().flatten().find(|r| r["id"] == id)
                .ok_or("引用资源已移除，请重新选择后执行")?;
            let path = Path::new(resource["path"].as_str().unwrap_or_default());
            let in_root = |root: &str| !root.is_empty() && path.starts_with(root) && path != Path::new(root);
            let managed = snapshot["workspaces"].as_array().into_iter().flatten().any(|project| in_root(project["homePath"].as_str().unwrap_or_default()));
            if (managed || !in_root(snapshot["libraryRoot"].as_str().unwrap_or_default()))
                && !directories.iter().any(|root| in_root(root["path"].as_str().unwrap_or_default()))
            {
                return Err("引用资源不属于执行项目或共享库，请重新选择".into());
            }
        } else if !mention.starts_with("directory:") && !snapshot["roles"].as_array().into_iter().flatten().any(|role| role["id"] == *mention && !role["archivedAt"].is_number()) {
            return Err("任务引用类型不支持，请重新选择 Skill、MCP、规则或知识库".into());
        }
    }
    if !draft.attachments.is_empty() {
        let root = file.parent().ok_or("任务数据目录不可用")?.join("attachments").canonicalize().map_err(error)?;
        for attachment in &draft.attachments {
            let path = Path::new(&attachment.path).canonicalize().map_err(|_| format!("附件已丢失：{}，请重新添加", attachment.name))?;
            let metadata = path.metadata().map_err(error)?;
            if !path.starts_with(&root) || !metadata.is_file() || metadata.len() != attachment.size {
                return Err(format!("任务附件无效：{}，请重新添加", attachment.name));
            }
        }
    }
    Ok(())
}

pub(super) fn display_text(text: &str) -> String {
    // The editor keeps IDs in Markdown for reopening; execution text shows labels.
    let tokens = regex::Regex::new(r#"\[@ [^\]]+\]"#).unwrap();
    let label = regex::Regex::new(r#"\blabel="([^"]*)""#).unwrap();
    let entities = regex::Regex::new(r"&#(10|13|34|38|93);").unwrap();
    tokens.replace_all(text, |token: &regex::Captures<'_>| {
        label.captures(&token[0]).and_then(|value| value.get(1))
            .map(|value| {
                let label = value.as_str();
                if token[0].ends_with(r#" escaped="true"]"#) {
                    format!("@{}", entities.replace_all(label, |entity: &regex::Captures<'_>| {
                        match &entity[1] {
                            "10" => "\n",
                            "13" => "\r",
                            "34" => "\"",
                            "38" => "&",
                            _ => "]",
                        }
                    }))
                } else {
                    format!("@{label}")
                }
            }).unwrap_or_else(|| token[0].to_string())
    }).into_owned()
}

fn user_message(id: &str, body_id: &str, time: u64, text: String, draft: &Draft) -> Value {
    let text = display_text(&text);
    json!({"id":id,"role":"user","name":"你","time":time,
        "blocks":[{"id":body_id,"type":"text","text":text}],
        "mentionIds":draft.mention_ids,"attachments":draft.attachments})
}

#[cfg(test)]
pub(super) fn start(
    store: &HostStore,
    file: &Path,
    id: &str,
    revision: u64,
    draft: Draft,
    directory: impl FnOnce(&str) -> Result<String, String>,
) -> Result<(Item, Vec<host_store::StoredEvent>), String> {
    start_with_mode(store, file, id, revision, draft, directory, false)
}

#[cfg(test)]
pub(super) fn start_with_mode(
    store: &HostStore,
    file: &Path,
    id: &str,
    revision: u64,
    draft: Draft,
    directory: impl FnOnce(&str) -> Result<String, String>,
    automatic: bool,
) -> Result<(Item, Vec<host_store::StoredEvent>), String> {
    let defaults = super::defaults::settings(store)?;
    let mode = if automatic { StartMode::Automatic } else { StartMode::Manual };
    start_with_defaults(store, file, id, revision, draft, &defaults, directory, mode)
}

pub(super) fn start_with_defaults(
    store: &HostStore,
    file: &Path,
    id: &str,
    revision: u64,
    draft: Draft,
    defaults: &super::defaults::Settings,
    directory: impl FnOnce(&str) -> Result<String, String>,
    mode: StartMode,
) -> Result<(Item, Vec<host_store::StoredEvent>), String> {
    let automatic = mode == StartMode::Automatic;
    validate(&draft)?;
    let db = store.connection()?;
    let item = get_on(&db, id)?;
    if item.management.archived_at.is_some() { return Err("请先恢复归档任务再执行".into()); }
    if item.control_pending.is_some() {
        return Err("任务正在停止，请等待停止回执后操作".into());
    }
    if item.recorded_stage.is_some() {
        return Err("手动登记的交付不能伪造执行；需要继续工作时请新建任务".into());
    }
    if item.state == "started" {
        // Retried acceptance never starts twice. A new current-revision start
        // after stop/error continues in the existing task conversation.
        if mode == StartMode::Concierge || item.revision != revision
            || !matches!(item.stage.as_deref(), Some("ready" | "review" | "done"))
            || (automatic && item.stage.as_deref() != Some("ready"))
        {
            return Ok((item, vec![]));
        }
        drop(db);
        return continue_turn(store, file, id, revision, draft, defaults, None, automatic);
    }
    if item.revision != revision || item.state != "pending" {
        return Err("任务已更新或清理，请重新打开后执行".into());
    }
    let snapshot = load_dispatch_snapshot(file, store)?;
    create_turn(store, file, &db, item, draft, defaults, directory, mode, &snapshot, None)
}

/// Create a conversation for a new task, or replace a confirmed missing one.
fn create_turn(
    store: &HostStore,
    file: &Path,
    db: &rusqlite::Connection,
    mut item: Item,
    mut draft: Draft,
    defaults: &super::defaults::Settings,
    directory: impl FnOnce(&str) -> Result<String, String>,
    mode: StartMode,
    snapshot: &Value,
    action: Option<&super::board::Action>,
) -> Result<(Item, Vec<host_store::StoredEvent>), String> {
    let id = item.id.clone();
    let id = id.as_str();
    let automatic = mode == StartMode::Automatic;
    let replacing = item.state == "started";
    let reassignment = action.filter(|request| request.action == "reassign-role");
    let review = action.filter(|request| request.action == "rework");
    let prior_session = item.session_id.clone();
    let prior_run = item.run_id.clone();
    if replacing && item.management.workspace.is_none() && draft.workspace_path.trim().is_empty() {
        if let Some(run) = prior_run.as_deref() {
            let cwd: Option<String> = db.query_row(
                "SELECT json_extract(j.document,'$.request.cwd') FROM host_queue_jobs j
                 JOIN host_queue q USING(message_id)
                 WHERE q.session_id=?1 AND COALESCE(j.run_id,json_extract(j.document,'$.request.runId'))=?2",
                params![prior_session, run], |row| row.get(0),
            ).optional().map_err(error)?.flatten();
            if let Some(cwd) = cwd { draft.workspace_path = cwd; }
        }
    }
    let saved_draft = draft.clone();
    super::defaults::apply(defaults, &mut draft);
    super::automation::snapshot_rules(store, &mut item, &draft)?;
    let permission = json!(draft.permission_mode);
    for mention in super::automation::rule_mentions(store, snapshot)? {
        if !draft.mention_ids.contains(&mention) { draft.mention_ids.push(mention); }
    }
    super::roles::apply(snapshot, &mut item, &mut draft)?;
    if item.clarification_required
        || draft.instruction.trim().is_empty()
        || draft.agent_id.is_empty()
        || (item.project_required && draft.workspace_id.is_empty())
        || item
            .required_parameters
            .iter()
            .any(|k| draft.parameters.get(k).is_none_or(|v| v.trim().is_empty()))
    {
        return Err("请补充任务说明、执行器、项目和必填参数".into());
    }
    validate_inputs(file, snapshot, &draft, None)?;
    let agent = snapshot["agents"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|v| v["id"] == draft.agent_id)
        .ok_or("执行器配置已移除，请重新选择")?;
    if !crate::a2a::configured(agent) {
        return Err("执行器命令不可用".into());
    }
    if !draft.profile_id.is_empty()
        && !snapshot["profiles"]
            .as_array()
            .into_iter()
            .flatten()
            .any(|p| p["id"] == draft.profile_id)
    {
        return Err("模型配置已移除".into());
    }
    let key = if replacing { uuid::Uuid::new_v4().to_string() } else { id.to_owned() };
    let session_id = format!("inbox-thread-{key}");
    let run_id = format!("inbox-run-{key}");
    let message_id = format!("inbox.message.{key}");
    let projects = super::projects::resolve(snapshot, &draft)?;
    let file_path = snapshot["workspaces"].as_array().into_iter().flatten()
        .find(|project| project["id"] == draft.workspace_id)
        .and_then(|project| project["filePath"].as_str()).map(String::from);
    if draft.workspace_id.is_empty() && !replacing { let _ = directory(&session_id)?; }
    // A replacement retains the original workspace and persistent output ownership.
    item.draft = saved_draft.clone();
    let (cwd, project_directories) = if replacing && item.management.workspace.is_some() {
        let workspace = item.management.workspace.as_ref().unwrap();
        super::workspace::verify_ready(file, &item, workspace)?;
        for (index, additional) in workspace.additional.iter().enumerate() {
            super::workspace::verify_ready(file, &super::projects::companion(&item, Some(additional), index), additional)?;
        }
        if item.management.workspace_session_id.is_none() {
            item.management.workspace_session_id = prior_session.clone();
        }
        (workspace.path.clone(), super::projects::directories(&projects, workspace))
    } else if replacing && !saved_draft.workspace_path.trim().is_empty() {
        // A task adopted from an ordinary chat may have no managed workspace.
        // Reuse its recorded directory without taking ownership of its files.
        let path = dunce::canonicalize(&saved_draft.workspace_path).map_err(|_| "原会话工作目录不可用")?;
        if !path.is_dir() { return Err("原会话工作目录不可用".into()); }
        (path.to_string_lossy().into_owned(), projects.iter().map(|project| json!({
            "id":project["id"],"name":project["name"],"path":project["path"]
        })).collect())
    } else {
        let workspace = super::projects::prepare(file, &item, &projects, &session_id)?;
        if replacing { item.management.workspace_session_id = Some(session_id.clone()); }
        let cwd = workspace.path.clone();
        let directories = super::projects::directories(&projects, &workspace);
        item.management.workspace = Some(workspace);
        (cwd, directories)
    };
    item.management.attempt += 1;
    item.management.checkpoint_error = None;
    item.management.resumed_approval = None;
    let time = host_store::now();
    let mut text = draft.instruction.trim().to_owned();
    if replacing {
        let handoff = if reassignment.is_some() {
            "任务已交给当前角色。请核对已有成果和最近一次执行回执，保留可用工作，并按原任务要求完成交付。"
        } else {
            "原执行会话已删除，现继续同一任务。请核对原工作目录及已有成果，处理尚未完成的工作。"
        };
        text = format!("{handoff}\n\n任务目标：\n{text}");
        if let Some(run) = &prior_run {
            if let Some(result) = store.execution_result(run)? {
                let excerpt: String = result.text.chars().take(600).collect();
                text.push_str(&format!("\n\n上一轮执行状态：{}\n结果摘录：{}", result.status, excerpt));
            } else if let Some(status) = &item.execution_status {
                text.push_str(&format!("\n\n上一轮执行状态：{status}"));
            }
        }
        if let Some(review) = review {
            text.push_str(&format!("\n\n本轮审核修改意见：\n{}", review.note.as_deref().unwrap_or_default()));
        }
    }
    if !draft.note.trim().is_empty() {
        text.push_str(&format!("\n\n补充要求：\n{}", draft.note.trim()));
    }
    if !draft.parameters.is_empty() {
        text.push_str("\n\n执行参数：");
        for (k, v) in &draft.parameters {
            text.push_str(&format!("\n{k}：{v}"));
        }
    }
    text.push_str(&super::connections::resource_context(file, snapshot, &item)?);
    let message = user_message(&message_id, &format!("inbox.body.{key}"), time, text, &draft);
    let mut session = json!({"id":session_id,"workspaceId":draft.workspace_id,"name":draft.title,"renamed":true,"agentId":draft.agent_id,"profileId":draft.profile_id,"nativeModel":draft.native_model,"reasoningEffort":draft.reasoning_effort,"mode":"single","roleIds":[],"permissionMode":permission,"nativeIds":{},"messages":[],"status":"idle","created":time,"inboxId":id});
    if let Some(parent) = snapshot["sessions"].as_array().into_iter().flatten().find(|parent|
        parent["id"].as_str() == item.source.session_id.as_deref()
        && item.source.id == format!("lumo:{}", parent["id"].as_str().unwrap_or(""))) {
        let selected=item.management.role.as_ref().and_then(|r|r.id.as_deref());
        session["providerInstanceId"]=super::concierge::policy::account(snapshot,parent,selected,&draft.agent_id);
        let evidence:Value=item.source.evidence.as_deref().and_then(|s|serde_json::from_str(s).ok()).unwrap_or(Value::Null);
        session["lumoDelegation"]=json!({"parentSessionId":parent["id"],"sourceRunId":evidence["runId"],"sourceMessageId":evidence["sourceMessageId"],"kind":"task","roleId":selected,"reason":evidence["reason"]});
    }
    session["directory"] = json!(cwd);
    session["workspaceIds"] = json!(super::projects::ids(&draft));
    session["projectDirectories"] = json!(project_directories);
    let project_ids = super::projects::ids(&draft);
    session["projectResourceDirectories"] = json!(snapshot["workspaces"].as_array().into_iter().flatten()
        .filter(|project| project["id"].as_str().is_some_and(|id| project_ids.contains(&id)))
        .flat_map(crate::projects::roots).collect::<Vec<_>>());
    if let Some(role) = item.management.role.as_ref().and_then(|r| r.id.as_ref()) { session["roleIds"] = json!([role]); }
    if let Some(path) = file_path {
        session["filePath"] = json!(path);
    }
    let mut logical = session.clone();
    logical["messages"] = json!([message]);
    logical["roleAssignment"] = json!(item.management.role.as_ref()
        .filter(|choice| choice.reason == "用户指定").map(|_| "specified"));
    let mut prepared = host_preparation::prepare(SingleTurnPreparation {
        configuration: host_preparation::execution_configuration(snapshot),
        session: logical,
        agent_id: draft.agent_id.clone(),
        profile_id: draft.profile_id.clone(),
        cwd,
        run_id: run_id.clone(),
        assistant_id: format!("inbox.assistant.{key}"),
        time,
        retry: false,
        queued: true,
    })?;
    prepared.request.prompt.push_str(crate::team_task_projection::delivery_instruction_on(&db, id)?);
    item.management.dispatched_permission = Some(prepared.request.permission_mode);
    item.management.rules_run = Some(run_id.clone());
    super::automation::instructions(&item, &mut prepared.request);
    let tx = write_transaction(db)?;
    crate::team_task_projection::guard_start_on(&tx, id)?;
    let current = get_on(&tx, id)?;
    if let Some(request) = action {
        crate::team_task_projection::guard_user_action_on(&tx, id, &request.action)?;
        if let Some(prior) = super::board::command_replay(&tx, request)? { return Ok((prior, vec![])); }
    }
    if !replacing && current.state == "started" { return Ok((current, vec![])); }
    if current.revision != item.revision || current.control_pending.is_some()
        || (replacing && (current.session_id != prior_session || current.run_id != prior_run
            || current.stage != item.stage || super::board::is_active_on(&tx, &current)?)) {
        return Err("任务已更新，请刷新后执行".into());
    }
    // A board rank rebase preserves peer revisions and can run during preparation.
    item.order = current.order;
    super::automation::validate_dependencies(&tx, id, saved_draft.automation.as_ref())?;
    if automatic && !super::automation::automatic_dispatch_allowed_on(&tx, &current)? {
        return Ok((current, vec![]));
    }
    if mode == StartMode::Concierge {
        super::concierge::runtime::track_task_run_on(&tx, id, &run_id)?;
    }
    if replacing {
        super::timeline::preserve_runs(&tx, &current)?;
    }
    let creation = if reassignment.is_some() {
        host_sessions::commit_task_reassignment(
            &tx, &format!("inbox.create.{key}"),
            prior_session.as_deref().ok_or("原执行会话不可用")?, snapshot, session,
        )?
    } else {
        host_sessions::commit_creation(
            &tx, &format!("inbox.create.{key}"), &session_id, "inbox.session.create",
            snapshot, &host_sessions::Mutation {
                changes: vec![], create: vec![session], invalidate_native: vec![],
                archive: Default::default(), relocate: Default::default(),
            },
        )?
    };
    let spec = PreparedTurn {
        request: prepared.request,
        assistant: prepared.assistant,
        resume_prompt: prepared.resume_prompt,
        context_runs: prepared.context_runs,
        predecessor: None,
        allow_failure: false,
        immediate: false,
        require_confirmation: false,
        replay: false,
    };
    let (_, mut events) = host_queue::mutate_on(
        &tx,
        &format!("inbox.schedule.{key}"),
        &session_id,
        host_queue::Mutation::Schedule { message, spec },
    )?;
    if let Some(event) = creation.event {
        events.insert(0, event);
    }
    if let Some(request) = review {
        item.reviews.push(Review {
            id: request.command_id.clone(), run_id: prior_run, verdict: "rework".into(),
            note: request.note.clone().unwrap_or_default(), at: time,
        });
    }
    item.draft = saved_draft;
    item.state = "started".into();
    item.session_id = Some(session_id);
    item.run_id = Some(run_id);
    item.execution_status = Some("queued".into());
    item.stage = Some("running".into());
    item.execution_linked = true;
    item.execution_session_missing = false;
    item.execution_waiting = None;
    item.revision += 1;
    item.updated_at = time;
    write_on(&tx, &item)?;
    item = get_on(&tx, id)?;
    if let Some(request) = action {
        super::board::command_receipt(&tx, request, &item)?;
    }
    tx.commit().map_err(error)?;
    Ok((item, events))
}

#[cfg(test)]
pub(super) fn rework(
    store: &HostStore,
    file: &Path,
    request: &super::board::Action,
) -> Result<(Item, Vec<host_store::StoredEvent>), String> {
    followup(store, file, request)
}

pub(super) fn followup(
    store: &HostStore,
    file: &Path,
    request: &super::board::Action,
) -> Result<(Item, Vec<host_store::StoredEvent>), String> {
    let db = store.connection()?;
    if let Some(prior) = super::board::command_replay(&db, request)? {
        return Ok((prior, vec![]));
    }
    let item = super::board::command_current(&db, request)?;
    if request.run_id != item.run_id {
        return Err("执行轮次已更新，请重新查看后操作".into());
    }
    if !item.execution_linked || item.recorded_stage.is_some() || item.management.archived_at.is_some() {
        return Err("只能接续已绑定执行会话且未归档的任务".into());
    }
    if item.management.workspace_cleanup_requested.is_some() {
        return Err("工作区已请求清理，请先取消清理或等待清理完成后恢复工作区".into());
    }
    if super::board::is_active_on(&db, &item)? {
        return Err("原执行尚未结束，请先等待或停止执行并确认回执".into());
    }
    let defaults = super::defaults::settings(store)?;
    let mut draft = item.draft.clone();
    match request.action.as_str() {
        "rework" => {
            if item.stage.as_deref() != Some("review") {
                return Err("只有已关联执行的待审核任务可以退回修改".into());
            }
            if request.note.as_deref().is_none_or(|note| note.trim().is_empty()) {
                return Err("请填写具体修改意见".into());
            }
        }
        "continue-session" => {
            if item.execution_session_missing {
                return Err("原会话已删除，请在任务详情选择恢复执行".into());
            }
            if matches!(item.execution_status.as_deref(), Some("queued" | "running" | "approval" | "uncertain")) {
                return Err("原执行状态尚未确认，请核对停止或完成回执后再继续".into());
            }
            if item.stage.as_deref() != Some("ready")
                && request.note.as_deref().is_none_or(|note| note.trim().is_empty())
            {
                return Err("请填写本轮要继续处理的要求".into());
            }
        }
        "reassign-role" => {
            if item.execution_session_missing {
                return Err("原执行会话已删除，请先恢复执行或另起任务".into());
            }
            let session = item.session_id.as_deref().ok_or("原执行会话不可用")?;
            if item.management.workspace.is_none() {
                return Err("原会话由用户独立管理，请另起任务交给其他角色".into());
            }
            if !matches!(item.execution_status.as_deref(),
                Some("completed" | "error" | "cancelled" | "interrupted" | "stopped")) {
                return Err("原执行状态尚未确认，请核对停止或完成回执后再改派".into());
            }
            let role_id = request.note.as_deref().ok_or("请选择接手角色")?;
            host_store::valid_id(role_id)?;
            if item.management.role.as_ref().and_then(|role| role.id.as_deref()) == Some(role_id) {
                return Err("该角色已有执行会话，请继续原执行".into());
            }
            let snapshot = load_dispatch_snapshot(file, store)?;
            if !snapshot["sessions"].as_array().into_iter().flatten().any(|entry| entry["id"] == session) {
                return Err("原执行会话已删除，请先恢复执行或另起任务".into());
            }
            let role = crate::host_preparation::role_dispatch::find(&snapshot, role_id)?;
            crate::host_preparation::role_dispatch::validate(&snapshot, role, false)?;
            draft.agent_id = role["agentId"].as_str().unwrap_or_default().into();
            draft.profile_id = role["profileId"].as_str().unwrap_or_default().into();
            draft.native_model = role["nativeModel"].as_str().map(String::from);
            draft.reasoning_effort = role["reasoningEffort"].as_str().map(String::from);
            draft.mention_ids.retain(|mention| {
                !snapshot["roles"].as_array().into_iter().flatten().any(|role| role["id"] == *mention)
            });
            let policy = draft.automation.get_or_insert_with(Default::default);
            policy.role_mode = "specified".into();
            policy.role_id = Some(role_id.into());
            return create_turn(store, file, &db, item, draft, &defaults,
                |session| crate::data_paths::managed_directory(file, "chats", session),
                StartMode::Manual, &snapshot, Some(request));
        }
        _ => return Err("任务操作无效".into()),
    }
    drop(db);
    continue_turn(
        store,
        file,
        &request.id,
        request.revision,
        draft,
        &defaults,
        Some(request),
        request.action == "rework" && request.command_id.starts_with("task-continue-"),
    )
}

fn continue_turn(
    store: &HostStore,
    file: &Path,
    id: &str,
    revision: u64,
    mut draft: Draft,
    defaults: &super::defaults::Settings,
    action: Option<&super::board::Action>,
    automatic: bool,
) -> Result<(Item, Vec<host_store::StoredEvent>), String> {
    let review = action.filter(|request| request.action == "rework");
    let continuation = action.filter(|request| request.action == "continue-session");
    validate(&draft)?;
    let mut saved_draft = draft.clone();
    super::defaults::apply(defaults, &mut draft);
    let db = store.connection()?;
    if let Some(request) = action {
        if let Some(prior) = super::board::command_replay(&db, request)? {
            return Ok((prior, vec![]));
        }
    }
    let mut item = get_on(&db, id)?;
    if item.management.archived_at.is_some() { return Err("请先恢复归档任务".into()); }
    if let Some(request) = action {
        if request.run_id != item.run_id {
            return Err("执行轮次已更新，请重新查看交付后提出修改".into());
        }
    }
    if item.revision != revision
        || item.control_pending.is_some()
        || !item.execution_linked
        || super::board::is_active_on(&db, &item)?
    {
        return Err("任务已更新或仍在执行，请刷新后操作".into());
    }
    if review.is_some() && item.stage.as_deref() != Some("review")
        || review.is_none() && !matches!(item.stage.as_deref(), Some("ready" | "review" | "done"))
    {
        return Err("任务状态已改变，未创建新执行".into());
    }
    if draft.workspace_path.trim() != item.draft.workspace_path.trim()
        || draft.workspace_mode != item.draft.workspace_mode
        || super::projects::ids(&draft) != super::projects::ids(&item.draft) {
        return Err("任务已经开始，重试与返工复用原工作目录；更换目录请创建后续任务".into());
    }
    let session_id = item.session_id.clone().ok_or("关联执行会话不存在")?;
    let mut snapshot = load_dispatch_snapshot(file, store)?;
    let sessions = snapshot["sessions"].as_array().ok_or("会话列表不可用，请刷新后重试")?;
    if !sessions.iter().any(|session| session["id"] == session_id) {
        if continuation.is_some() {
            return Err("原会话已删除，请在任务详情选择恢复执行".into());
        }
        let mode = if automatic { StartMode::Automatic } else { StartMode::Manual };
        return create_turn(store, file, &db, item, saved_draft, defaults,
            |session| crate::data_paths::managed_directory(file, "chats", session), mode, &snapshot, review);
    }
    if action.is_none() && item.stage.as_deref() != Some("ready") {
        return Ok((item, vec![]));
    }
    let mut directory_events = if continuation.is_some() {
        // This operation promises the original workspace. Recovery or relocation
        // can be inspected from the task before choosing how to continue.
        vec![]
    } else {
        super::relocation::reconcile_with_snapshot(store, file, &session_id, Some(&snapshot))?
    };
    if !directory_events.is_empty() {
        item = get_on(&db, id)?;
        saved_draft.workspace_path = item.draft.workspace_path.clone();
        saved_draft.workspace_mode = item.draft.workspace_mode.clone();
        draft.workspace_path = saved_draft.workspace_path.clone();
        draft.workspace_mode = saved_draft.workspace_mode.clone();
        snapshot = load_dispatch_snapshot(file, store)?;
    }
    let revision = item.revision;
    let session = snapshot["sessions"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|s| s["id"] == session_id && !s["archivedAt"].is_number() && item.execution_linked)
        .ok_or("关联会话已归档，请先恢复会话")?;
    if saved_draft.permission_mode == item.draft.permission_mode {
        if let Some(mode) = super::defaults::session_permission_override(&db, &item, session)? {
            saved_draft.permission_mode = mode.as_str().into();
            draft.permission_mode = saved_draft.permission_mode.clone();
        }
    }
    if continuation.is_some() {
        // Keep the role used by the previous execution instead of adopting a
        // background role match or a pending task setting.
        let dispatched_role: Option<String> = db.query_row(
            "SELECT json_extract(j.document,'$.assistant.roleId') FROM host_queue_jobs j
             JOIN host_queue q USING(message_id)
             WHERE q.session_id=?1 AND COALESCE(j.run_id,json_extract(j.document,'$.request.runId'))=?2",
            params![session_id, item.run_id], |row| row.get(0),
        ).optional().map_err(error)?.flatten();
        let role_id = dispatched_role.as_deref()
            .or_else(|| item.management.role.as_ref().and_then(|role| role.id.as_deref()))
            .or_else(|| (item.management.attempt == 0).then(||
                session["roleIds"].as_array().filter(|roles| roles.len() == 1)
                    .and_then(|roles| roles[0].as_str())).flatten());
        let selected = draft.automation.get_or_insert_with(Default::default);
        selected.role_mode = if role_id.is_some() { "specified" } else { "direct" }.into();
        selected.role_id = role_id.map(str::to_owned);
        if let Some(agent) = session["agentId"].as_str().filter(|agent| !agent.is_empty()) {
            draft.agent_id = agent.into();
            draft.profile_id = session["profileId"].as_str().unwrap_or_default().into();
            draft.native_model = session["nativeModel"].as_str().map(String::from);
            draft.reasoning_effort = session["reasoningEffort"].as_str().map(String::from);
        }
        if let Some(role_id) = selected.role_id.as_deref() {
            let role = crate::host_preparation::role_dispatch::find(&snapshot, role_id)?;
            crate::host_preparation::role_dispatch::validate(&snapshot, role, false)?;
            if role["agentId"] != draft.agent_id {
                draft.agent_id = role["agentId"].as_str().unwrap_or_default().into();
                draft.profile_id = role["profileId"].as_str().unwrap_or_default().into();
                draft.native_model = role["nativeModel"].as_str().map(String::from);
                draft.reasoning_effort = role["reasoningEffort"].as_str().map(String::from);
            }
        }
    }
    let agent = snapshot["agents"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|a| a["id"] == draft.agent_id && crate::a2a::configured(a))
        .ok_or("执行器不可用")?;
    let _ = agent;
    if !draft.profile_id.is_empty()
        && !snapshot["profiles"]
            .as_array()
            .into_iter()
            .flatten()
            .any(|p| p["id"] == draft.profile_id)
    {
        return Err("模型配置已移除".into());
    }
    super::automation::snapshot_rules(store, &mut item, &draft)?;
    for mention in super::automation::rule_mentions(store, &snapshot)? {
        if !draft.mention_ids.contains(&mention) { draft.mention_ids.push(mention); }
    }
    let prior_role = item.management.role.clone();
    let pending_role = item.management.next_role.clone();
    super::roles::apply(&snapshot, &mut item, &mut draft)?;
    if continuation.is_some() {
        item.management.role_policy = super::automation::role_policy(&saved_draft);
        item.management.next_role = pending_role;
        if let (Some(prior), Some(current)) = (prior_role, item.management.role.as_mut()) {
            if prior.id == current.id { current.reason = prior.reason; }
        }
    }
    let cwd = if let Some(workspace) = &item.management.workspace {
        if workspace.status != "ready" { return Err("工作区已释放，请在任务更多操作中恢复工作区后继续".into()); }
        if continuation.is_some() {
            super::workspace::verify_ready(file, &item, workspace)?;
            for (index, additional) in workspace.additional.iter().enumerate() {
                super::workspace::verify_ready(file, &super::projects::companion(&item, Some(additional), index), additional)?;
            }
        }
        workspace.path.clone()
    } else if let Some(path) = session["directory"].as_str().filter(|path| !path.trim().is_empty()) {
        let directory = dunce::canonicalize(path).map_err(|_| "原会话目录已不可用，请在原会话中核对后继续")?;
        if !directory.is_dir() { return Err("原会话目录不可用".into()); }
        directory.to_string_lossy().into_owned()
    } else if draft.workspace_id.is_empty() {
        session["directory"]
            .as_str()
            .ok_or("会话目录不可用")?
            .to_string()
    } else {
        let workspace = snapshot["workspaces"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|w| w["id"] == draft.workspace_id && w["hidden"] != true)
            .ok_or("执行项目已移除")?;
        let directory = dunce::canonicalize(workspace["path"].as_str().ok_or("项目目录不可用")?)
            .map_err(error)?;
        if !directory.is_dir() {
            return Err("项目目录不可用".into());
        }
        directory.to_string_lossy().into_owned()
    };
    item.draft = saved_draft;
    item.management.attempt += 1;
    item.management.checkpoint_error = None;
    if item.clarification_required || super::board::missing(&item) {
        return Err("请先补全任务执行信息".into());
    }
    let next = uuid::Uuid::new_v4().to_string();
    let run_id = format!("inbox-run-{next}");
    let message_id = format!("inbox.message.{next}");
    let time = host_store::now();
    let mut text = if let Some(request) = review {
        format!("请在原任务与原会话中继续修改，保留已完成且验证通过的工作。\n\n任务目标：\n{}\n\n本轮审核修改意见：\n{}\n\n完成后报告修改和验证结果，等待用户重新验收。",draft.instruction,request.note.as_deref().unwrap_or_default())
    } else if let Some(note) = continuation.and_then(|request| request.note.as_deref()).filter(|note| !note.trim().is_empty()) {
        format!("请继续原任务，保留已验证的成果。\n\n任务目标：\n{}\n\n本轮要求：\n{}", draft.instruction, note.trim())
    } else {
        format!(
            "继续完成原任务；核对已完成工作，处理尚未完成的部分并验证。\n\n{}\n\n补充要求：{}",
            draft.instruction, draft.note
        )
    };
    text.push_str(&super::connections::resource_context(file, &snapshot, &item)?);
    if !session["projectDirectories"].is_array() {
        super::projects::resolve(&snapshot, &draft)?;
    }
    validate_inputs(file, &snapshot, &draft, session["projectResourceDirectories"].as_array())?;
    if review.is_some() && !draft.note.trim().is_empty() {
        text.push_str(&format!("\n\n补充要求：\n{}", draft.note.trim()));
    }
    let message = user_message(&message_id, &format!("inbox.body.{next}"), time, text, &draft);
    let mut logical = session.clone();
    if snapshot["_historyGeneration"].is_string() {
        crate::workspace_history::hydrate_session(file, &mut logical)?;
    }
    for message in logical["messages"].as_array_mut().into_iter().flatten() {
        crate::transcript_payload::expand_message(file.parent().ok_or("会话目录不可用")?, message)?;
    }
    logical["agentId"] = json!(draft.agent_id);
    logical["profileId"] = json!(draft.profile_id);
    logical["nativeModel"] = json!(draft.native_model);
    logical["reasoningEffort"] = json!(draft.reasoning_effort);
    logical["permissionMode"] = json!(draft.permission_mode);
    logical["roleIds"] = json!(item.management.role.as_ref().and_then(|role| role.id.clone()).into_iter().collect::<Vec<_>>());
    logical["roleAssignment"] = json!(item.management.role.as_ref()
        .filter(|choice| choice.reason == "用户指定").map(|_| "specified"));
    logical["messages"]
        .as_array_mut()
        .ok_or("关联会话消息无效")?
        .push(message.clone());
    let mut prepared = host_preparation::prepare(SingleTurnPreparation {
        configuration: host_preparation::execution_configuration(&snapshot),
        session: logical,
        agent_id: draft.agent_id.clone(),
        profile_id: draft.profile_id.clone(),
        cwd,
        run_id: run_id.clone(),
        assistant_id: format!("inbox.assistant.{next}"),
        time,
        retry: false,
        queued: true,
    })?;
    prepared.request.prompt.push_str(crate::team_task_projection::delivery_instruction_on(&db, id)?);
    item.management.dispatched_permission = Some(prepared.request.permission_mode);
    let permission = json!(prepared.request.permission_mode);
    item.management.rules_run = Some(run_id.clone());
    super::automation::instructions(&item, &mut prepared.request);
    let spec = PreparedTurn {
        request: prepared.request,
        assistant: prepared.assistant,
        resume_prompt: prepared.resume_prompt,
        context_runs: prepared.context_runs,
        predecessor: None,
        allow_failure: true,
        immediate: true,
        require_confirmation: false,
        replay: false,
    };
    let tx = write_transaction(&db)?;
    if let Some(request) = action {
        crate::team_task_projection::guard_user_action_on(&tx, id, &request.action)?;
        if let Some(prior) = super::board::command_replay(&tx, request)? { return Ok((prior, vec![])); }
    }
    crate::team_task_projection::guard_start_on(&tx, id)?;
    let current = get_on(&tx, id)?;
    if current.revision != revision || current.run_id != item.run_id || current.control_pending.is_some()
        || super::board::is_active_on(&tx, &current)? || current.stage != item.stage {
        return Err("任务已更新或仍在执行，请刷新后操作".into());
    }
    item.order = current.order;
    super::automation::validate_dependencies(&tx, id, draft.automation.as_ref())?;
    if automatic && !super::automation::automatic_dispatch_allowed_on(&tx, &current)? {
        return Ok((current, vec![]));
    }
    let settings = if session["permissionMode"] != permission {
        host_sessions::commit_session_settings(
            &tx,
            &format!("inbox.permission.{next}"),
            &session_id,
            &snapshot,
            json!({"permissionMode":permission}),
            true,
        )?.event
    } else {
        None
    };
    let (_, mut events) = host_queue::mutate_on(
        &tx,
        &format!("inbox.schedule.{next}"),
        &session_id,
        host_queue::Mutation::Schedule { message, spec },
    )?;
    if let Some(event) = settings {
        events.insert(0, event);
    }
    if let Some(request) = review {
        item.reviews.push(Review {
            id: request.command_id.clone(),
            run_id: item.run_id.clone(),
            verdict: "rework".into(),
            note: request.note.clone().unwrap_or_default(),
            at: time,
        })
    }
    item.run_id = Some(run_id);
    item.execution_status = Some("queued".into());
    item.execution_waiting = None;
    item.stage = Some("running".into());
    item.revision += 1;
    item.updated_at = time;
    write_on(&tx, &item)?;
    item = get_on(&tx, id)?;
    if let Some(request) = action {
        super::board::command_receipt(&tx, request, &item)?
    }
    tx.commit().map_err(error)?;
    directory_events.extend(events);
    Ok((item, directory_events))
}
