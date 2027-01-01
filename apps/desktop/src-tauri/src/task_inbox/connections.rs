//! Explicit user links reuse conversations and authoritative plugin metadata.
use super::*;
use std::path::Path;

/// Attaching an existing task changes metadata only. Keep its proposal and
/// source intact, without creating a conversation or submitting a turn.
pub(super) fn link_session_on(
    db: &rusqlite::Connection,
    snapshot: &Value,
    item: &mut Item,
    session_id: &str,
) -> Result<(), String> {
    host_store::valid_id(session_id)?;
    if item.state != "pending"
        || item.session_id.is_some()
        || item.run_id.is_some()
        || item.recorded_stage.is_some()
        || item.management.archived_at.is_some()
        || item.management.workspace.is_some()
    {
        return Err("只有尚未开始且未归档的任务可以关联已有会话".into());
    }
    let session = snapshot["sessions"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|session| session["id"] == session_id && !session["archivedAt"].is_number())
        .ok_or("会话已移除或归档，请刷新后重新选择")?;
    if session["mode"] != "single" {
        return Err("请选择独立会话，团队会话请继续在原团队中跟进".into());
    }
    let assigned: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM task_inbox WHERE id!=?1 AND state!='dismissed' AND json_extract(document,'$.sessionId')=?2)",
        params![item.id, session_id], |row| row.get(0),
    ).map_err(error)?;
    if assigned || session["inboxId"].as_str().is_some_and(|id| id != item.id) {
        return Err("该会话已关联其他任务，请选择其他会话".into());
    }
    let workspace_id = session["workspaceId"].as_str().unwrap_or("");
    if item.project_required && workspace_id.is_empty() {
        return Err("此任务要求执行项目，请选择已绑定项目的会话".into());
    }
    item.draft.workspace_id = workspace_id.into();
    item.draft.workspace_ids = session["workspaceIds"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|id| id.as_str().map(str::to_owned))
        .collect();
    item.draft.workspace_mode = None;
    item.draft.workspace_path = session["directory"].as_str().unwrap_or("").into();
    item.draft.agent_id = session["agentId"].as_str().unwrap_or("").into();
    item.draft.profile_id = session["profileId"].as_str().unwrap_or("").into();
    item.draft.native_model = session["nativeModel"].as_str().map(str::to_owned);
    item.draft.reasoning_effort = session["reasoningEffort"].as_str().map(str::to_owned);
    item.draft.permission_mode = session["permissionMode"].as_str().unwrap_or("ask").into();
    // Following a conversation keeps its directory and execution ownership.
    let policy = item.draft.automation.get_or_insert_with(Default::default);
    policy.role_mode = "direct".into();
    policy.role_id = None;
    item.management.error = None;
    item.management.role = None;
    item.management.role_policy.clear();
    item.management.rules_snapshot.clear();
    item.management.rules_run = None;
    item.clarification_required = false;
    item.clarification_note = None;
    item.state = "started".into();
    item.session_id = Some(session_id.into());
    item.execution_linked = true;
    validate(&item.draft)?;
    Ok(())
}

pub(crate) fn from_session(
    store: &HostStore,
    snapshot: &Value,
    session_id: &str,
    message_id: Option<&str>,
    linked: bool,
    mut proposal: Proposal,
) -> Result<Item, String> {
    host_store::valid_id(session_id)?;
    let session = snapshot["sessions"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|s| s["id"] == session_id && !s["archivedAt"].is_number())
        .ok_or("会话已移除或归档，请重新选择")?;
    if linked && (message_id.is_some() || session["mode"] == "team") {
        return Err("请将此事项创建为独立任务后执行".into());
    }
    let evidence = if let Some(id) = message_id {
        let message = session["messages"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|m| m["id"] == id)
            .ok_or("来源消息已移除，请重新选择")?;
        message["blocks"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|b| b["type"] == "text")
            .filter_map(|b| b["text"].as_str())
            .collect::<Vec<_>>()
            .join("\n")
    } else {
        format!(
            "{}：{}",
            if !linked && proposal.draft.manual_dispatch { "从原会话创建独立任务" } else { "在原会话中跟进" },
            session["name"].as_str().unwrap_or("会话")
        )
    };
    let session_permission = session["permissionMode"].as_str().unwrap_or("ask");
    if linked && proposal.draft.permission_mode == OMITTED {
        proposal.draft.permission_mode = session_permission.into();
    }
    if linked
        && (proposal.draft.workspace_id != session["workspaceId"].as_str().unwrap_or("")
            || proposal.draft.agent_id != session["agentId"].as_str().unwrap_or("")
            || proposal.draft.profile_id != session["profileId"].as_str().unwrap_or("")
            || proposal.draft.native_model.as_deref() != session["nativeModel"].as_str()
            || proposal.draft.reasoning_effort.as_deref() != session["reasoningEffort"].as_str()
            || proposal.draft.permission_mode != session_permission)
    {
        return Err("会话执行设置已改变，请重新打开创建任务窗口")?;
    }
    let db = store.connection()?;
    let tx = write_transaction(&db)?;
    if linked {
        let existing: Option<String> = tx.query_row(
            "SELECT id FROM task_inbox WHERE state!='dismissed' AND json_extract(document,'$.sessionId')=?1 LIMIT 1",
            [session_id], |r| r.get(0),
        ).optional().map_err(error)?;
        if let Some(id) = existing {
            return get_on(&tx, &id);
        }
    }
    let source = Source {
        kind: "agent".into(),
        id: format!("session:{session_id}"),
        name: session["name"]
            .as_str()
            .unwrap_or("会话")
            .chars()
            .take(120)
            .collect(),
        event_id: message_id.unwrap_or(&proposal.idempotency_key).to_owned(),
        session_id: Some(session_id.into()),
        evidence: Some(evidence.chars().take(4000).collect()),
    };
    let inheritance = if linked {
        DefaultInheritance::ExistingExecution
    } else if proposal.draft.agent_id.is_empty()
        && proposal.draft.profile_id.is_empty()
        && proposal.draft.native_model.is_none()
        && proposal.draft.reasoning_effort.is_none()
    {
        // These values are the fallback and the original request fingerprint.
        proposal.draft.agent_id = session["agentId"].as_str().unwrap_or("").into();
        proposal.draft.profile_id = session["profileId"].as_str().unwrap_or("").into();
        proposal.draft.native_model = session["nativeModel"].as_str().map(str::to_owned);
        proposal.draft.reasoning_effort = session["reasoningEffort"].as_str().map(str::to_owned);
        DefaultInheritance::SourceFallback
    } else {
        DefaultInheritance::Task
    };
    let mut item = submit_initial_with_permission_replay(
        &tx,
        proposal,
        source,
        None,
        (!linked).then_some(session_permission),
        inheritance,
    )?;
    if linked {
        item.draft.workspace_path = session["directory"].as_str().unwrap_or("").into();
        item.state = "started".into();
        item.session_id = Some(session_id.into());
        item.execution_linked = true;
        board::project_on(&tx, &mut item)?;
        write_on(&tx, &item)?;
    }
    tx.commit().map_err(error)?;
    Ok(item)
}

#[cfg(feature = "desktop")]
pub(super) fn resolve_resources(root: &Path, snapshot: &Value, item: &Item) -> Value {
    let mut sessions = BTreeMap::new();
    let resources: Vec<Value> = item
        .resources
        .iter()
        .map(|saved| {
            let sid = saved["sessionId"].as_str().unwrap_or("");
            let found = sessions
                .entry(sid.to_owned())
                .or_insert_with(|| crate::session_deliveries::read(root, snapshot, sid).ok());
            if let Some(current) = found
                .as_ref()
                .and_then(|s| s["resources"].as_array())
                .and_then(|items| items.iter().find(|r| r["key"] == saved["key"]))
            {
                let mut current = current.clone();
                current["sessionId"] = json!(sid);
                current
            } else {
                let mut missing = saved.clone();
                missing["unavailable"] = json!(true);
                missing["canOpen"] = json!(false);
                missing
            }
        })
        .collect();
    json!({"resources": resources})
}

#[cfg(feature = "desktop")]
pub(super) fn resource(
    store: &HostStore,
    root: &Path,
    snapshot: &Value,
    id: &str,
    revision: u64,
    session_id: &str,
    key: &str,
    remove: bool,
) -> Result<Item, String> {
    host_store::valid_id(id)?;
    host_store::valid_id(session_id)?;
    if key.is_empty() || key.len() > 512 {
        return Err("资源标识无效".into());
    }
    // Read plugin metadata before acquiring the host writer.
    let selected = if remove {
        None
    } else {
        let found = crate::session_deliveries::read(root, snapshot, session_id)?;
        let mut selected = found["resources"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|r| r["key"] == key)
            .cloned()
            .ok_or("资源已移除或插件不可用，请刷新后重试")?;
        selected["sessionId"] = json!(session_id);
        Some(selected)
    };
    let db = store.connection()?;
    let tx = write_transaction(&db)?;
    let mut item = get_on(&tx, id)?;
    if item.revision != revision || item.state == "dismissed" || item.control_pending.is_some() {
        return Err("任务已更新，请刷新任务后重试")?;
    }
    let position = item.resources.iter().position(|r| r["key"] == key);
    if remove {
        if let Some(index) = position {
            item.resources.remove(index);
        } else {
            return Ok(item);
        }
    } else if let Some(selected) = selected {
        if position.is_some() {
            return Ok(item);
        }
        if item.resources.len() >= 40 {
            return Err("每个任务最多挂载 40 份资源")?;
        }
        item.resources.push(selected);
    }
    item.revision += 1;
    item.updated_at = host_store::now();
    write_on(&tx, &item)?;
    tx.commit().map_err(error)?;
    Ok(item)
}

pub(super) fn resource_context(
    file: &Path,
    snapshot: &Value,
    item: &Item,
) -> Result<String, String> {
    if item.resources.is_empty() {
        return Ok(String::new());
    }
    #[cfg(feature = "desktop")]
    let resolved = resolve_resources(file.parent().ok_or("资源目录不存在")?, snapshot, item);
    #[cfg(not(feature = "desktop"))]
    let resolved = {
        let _ = (file, snapshot);
        let mut resources = item.resources.clone();
        for resource in &mut resources {
            resource["unavailable"] = json!(true);
        }
        json!({"resources": resources})
    };
    let mut text = "\n\n任务关联资源（通过对应插件读取最新内容）：".to_string();
    for r in resolved["resources"].as_array().into_iter().flatten() {
        text.push_str(&format!(
            "\n- {} · {}；类型：{}；资源 ID：{}；来源会话：{}{}",
            r["title"].as_str().unwrap_or("资源"),
            r["pluginName"].as_str().unwrap_or("插件"),
            r["kind"].as_str().unwrap_or(""),
            r["id"].as_str().unwrap_or(""),
            r["sessionId"].as_str().unwrap_or(""),
            if r["unavailable"] == true {
                "（暂不可用，请向用户确认）"
            } else {
                ""
            }
        ));
    }
    Ok(text)
}

#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn task_inbox_from_session(
    view: tauri::Webview,
    app: AppHandle,
    session_id: String,
    message_id: Option<String>,
    linked: bool,
    proposal: Proposal,
) -> Result<Item, String> {
    if view.label() != "main" {
        return Err("请在主工作台创建任务".into());
    }
    let next = app.clone();
    let item = tauri::async_runtime::spawn_blocking(move || {
        let hub = next.state::<crate::Hub>();
        let _lock = hub.save_lock.blocking_lock();
        let snapshot = crate::host_snapshot::load_compact(&hub.file, &hub.host)?;
        from_session(
            &hub.host,
            &snapshot,
            &session_id,
            message_id.as_deref(),
            linked,
            proposal,
        )
    })
    .await
    .map_err(error)??;
    changed(&app);
    Ok(item)
}

#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn task_inbox_resource(
    view: tauri::Webview,
    app: AppHandle,
    id: String,
    revision: u64,
    session_id: String,
    key: String,
    remove: bool,
) -> Result<Item, String> {
    if view.label() != "main" {
        return Err("请在主工作台管理任务资源".into());
    }
    let next = app.clone();
    let item = tauri::async_runtime::spawn_blocking(move || {
        let hub = next.state::<crate::Hub>();
        let _lock = hub.save_lock.blocking_lock();
        let snapshot = crate::host_snapshot::load_compact(&hub.file, &hub.host)?;
        resource(
            &hub.host,
            hub.file.parent().ok_or("资源目录不存在")?,
            &snapshot,
            &id,
            revision,
            &session_id,
            &key,
            remove,
        )
    })
    .await
    .map_err(error)??;
    changed(&app);
    Ok(item)
}

#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn task_inbox_resources(
    view: tauri::Webview,
    app: AppHandle,
    id: String,
) -> Result<Value, String> {
    if view.label() != "main" {
        return Err("请在主工作台读取任务资源".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let hub = app.state::<crate::Hub>();
        let _lock = hub.save_lock.blocking_lock();
        let snapshot = crate::host_snapshot::load_compact(&hub.file, &hub.host)?;
        let item = get_on(&hub.host.connection()?, &id)?;
        Ok(resolve_resources(
            hub.file.parent().ok_or("资源目录不存在")?,
            &snapshot,
            &item,
        ))
    })
    .await
    .map_err(error)?
}
