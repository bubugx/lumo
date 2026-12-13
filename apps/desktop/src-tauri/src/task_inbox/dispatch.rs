use super::*;
use crate::{
    host_preparation, host_queue, host_queue_runtime::PreparedTurn, host_sessions, host_snapshot,
    types::SingleTurnPreparation,
};
use std::path::Path;

pub(super) fn start(
    store: &HostStore,
    file: &Path,
    id: &str,
    revision: u64,
    draft: Draft,
    directory: impl FnOnce(&str) -> Result<String, String>,
) -> Result<(Item, Vec<host_store::StoredEvent>), String> {
    validate(&draft)?;
    let snapshot = host_snapshot::load(file, store)?;
    let mut db = store.connection()?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(error)?;
    let mut item = get_on(&tx, id)?;
    if item.state == "started" {
        return Ok((item, vec![]));
    }
    if item.revision != revision || item.state != "pending" {
        return Err("任务已更新或清理，请重新打开后执行".into());
    }
    if draft.instruction.trim().is_empty()
        || draft.agent_id.is_empty()
        || (item.project_required && draft.workspace_id.is_empty())
        || item
            .required_parameters
            .iter()
            .any(|k| draft.parameters.get(k).is_none_or(|v| v.trim().is_empty()))
    {
        return Err("请补充任务说明、执行器、项目和必填参数".into());
    }
    let agent = snapshot["agents"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|v| v["id"] == draft.agent_id)
        .ok_or("执行器配置已移除，请重新选择")?;
    if agent["command"].as_str().is_none_or(str::is_empty) {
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
    let session_id = format!("inbox-thread-{id}");
    let run_id = format!("inbox-run-{id}");
    let message_id = format!("inbox.message.{id}");
    let (cwd, file_path) = if draft.workspace_id.is_empty() {
        (directory(&session_id)?, None)
    } else {
        let workspace = snapshot["workspaces"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|v| v["id"] == draft.workspace_id && v["hidden"] != true)
            .ok_or("执行项目已移除，请重新选择")?;
        let root = std::fs::canonicalize(workspace["path"].as_str().ok_or("项目目录不可用")?)
            .map_err(error)?;
        if !root.is_dir() {
            return Err("项目目录不可用".into());
        }
        (
            root.to_string_lossy().into_owned(),
            workspace["filePath"].as_str().map(String::from),
        )
    };
    let time = host_store::now();
    let mut text = draft.instruction.trim().to_owned();
    if !draft.note.trim().is_empty() {
        text.push_str(&format!("\n\n补充要求：\n{}", draft.note.trim()));
    }
    if !draft.parameters.is_empty() {
        text.push_str("\n\n执行参数：");
        for (k, v) in &draft.parameters {
            text.push_str(&format!("\n{k}：{v}"));
        }
    }
    let message = json!({"id":message_id,"role":"user","name":"你","time":time,"blocks":[{"id":format!("inbox.body.{id}"),"type":"text","text":text}]});
    let mut session = json!({"id":session_id,"workspaceId":draft.workspace_id,"name":draft.title,"renamed":true,"agentId":draft.agent_id,"profileId":draft.profile_id,"mode":"single","roleIds":[],"permissionMode":draft.permission_mode,"nativeIds":{},"messages":[],"status":"idle","created":time,"inboxId":id});
    if draft.workspace_id.is_empty() {
        session["directory"] = json!(cwd);
    }
    if let Some(path) = file_path {
        session["filePath"] = json!(path);
    }
    let mut logical = session.clone();
    logical["messages"] = json!([message]);
    let configuration = Value::Object(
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
        .map(|k| (k.into(), snapshot[k].clone()))
        .collect(),
    );
    let prepared = host_preparation::prepare(SingleTurnPreparation {
        configuration,
        session: logical,
        agent_id: draft.agent_id.clone(),
        profile_id: draft.profile_id.clone(),
        cwd,
        run_id: run_id.clone(),
        assistant_id: format!("inbox.assistant.{id}"),
        time,
        retry: false,
        queued: true,
    })?;
    let creation = host_sessions::commit_creation(
        &tx,
        &format!("inbox.create.{id}"),
        &session_id,
        "inbox.session.create",
        &snapshot,
        &host_sessions::Mutation {
            create: vec![session],
            invalidate_native: vec![],
        },
    )?;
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
        &format!("inbox.schedule.{id}"),
        &session_id,
        host_queue::Mutation::Schedule { message, spec },
    )?;
    if let Some(event) = creation.event {
        events.insert(0, event);
    }
    item.draft = draft;
    item.state = "started".into();
    item.session_id = Some(session_id);
    item.run_id = Some(run_id);
    item.execution_status = Some("queued".into());
    item.revision += 1;
    item.updated_at = time;
    write_on(&tx, &item)?;
    tx.commit().map_err(error)?;
    Ok((item, events))
}
