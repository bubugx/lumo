//! Explicit, durable cleanup requests can outlive the Agent using the directory.
use super::*;
use std::{path::Path, sync::Arc};

pub(super) fn request_on(store: &HostStore, request: &board::Action) -> Result<Item, String> {
    let db = store.connection()?;
    let tx = write_transaction(&db)?;
    if let Some(prior) = board::command_replay(&tx, request)? {
        return Ok(prior);
    }
    let mut item = board::command_current(&tx, request)?;
    let work = item
        .management
        .workspace
        .as_ref()
        .ok_or("此任务没有独立工作区")?;
    if std::iter::once(work)
        .chain(work.additional.iter())
        .any(|work| work.custom || work.kind == "project")
    {
        return Err("仅可清理 Lumo 自动创建的独立空间，项目原目录和用户指定目录不会删除".into());
    }
    match request.action.as_str() {
        "request-cleanup" => {
            if !["ready", "released"].contains(&work.status.as_str()) {
                return Err("工作区状态尚未核对完成，现场已保留".into());
            }
            if work.status != "released" {
                item.management.workspace_cleanup_requested = Some(request.command_id.clone());
                item.management.workspace.as_mut().unwrap().error = None;
            } else {
                item.management.workspace_cleanup_requested = None;
            }
            item.draft
                .automation
                .get_or_insert_with(Default::default)
                .enabled = false;
        }
        "cancel-cleanup" => item.management.workspace_cleanup_requested = None,
        _ => return Err("未知工作区操作".into()),
    }
    item.revision += 1;
    item.updated_at = host_store::now();
    write_on(&tx, &item)?;
    board::command_receipt(&tx, request, &item)?;
    tx.commit().map_err(error)?;
    Ok(item)
}

pub(crate) async fn dispatch(app: &AppHandle, args: &Value) -> Result<Value, String> {
    let request = board::Action {
        id: args["id"].as_str().ok_or("缺少任务 ID")?.into(),
        revision: args["revision"].as_u64().ok_or("缺少 revision")?,
        command_id: args["commandId"].as_str().ok_or("缺少 commandId")?.into(),
        action: match args["action"].as_str() {
            Some("release") => "request-cleanup",
            Some("cancel") => "cancel-cleanup",
            Some("restore") => "restore-workspace",
            _ => return Err("未知工作区操作".into()),
        }
        .into(),
        note: None,
        before_id: None,
        run_id: None,
    };
    let id = request.id.clone();
    if request.action == "restore-workspace" {
        automation::manage(app, request).await?;
    } else {
        let runtime = app.state::<Arc<automation::Runtime>>();
        let _gate = runtime.gate.lock().await;
        let store = app.state::<crate::Hub>().host.clone();
        tauri::async_runtime::spawn_blocking(move || request_on(&store, &request))
            .await
            .map_err(error)??;
        changed(app);
    }
    drain(app).await?;
    let store = app.state::<crate::Hub>().host.clone();
    let item = tauri::async_runtime::spawn_blocking(move || get_on(&store.connection()?, &id))
        .await
        .map_err(error)??;
    let status = if item.management.workspace_cleanup_requested.is_some() {
        "requested"
    } else if item
        .management
        .workspace
        .as_ref()
        .is_some_and(|w| w.error.is_some())
    {
        "blocked"
    } else {
        item.management
            .workspace
            .as_ref()
            .map(|w| w.status.as_str())
            .unwrap_or("unavailable")
    };
    Ok(json!({"status":status,"task":item}))
}

/// Runs even when automatic task execution is disabled. Both database receipts
/// and live processes must be idle; the normal release path retains all files.
pub(super) async fn drain(app: &AppHandle) -> Result<(), String> {
    let runtime = app.state::<Arc<automation::Runtime>>();
    let _gate = runtime.gate.lock().await;
    let hub = app.state::<crate::Hub>();
    let active: Vec<String> = hub
        .runs
        .lock()
        .await
        .values()
        .filter(|run| !*run.done.borrow())
        .flat_map(|run| {
            std::iter::once(run.request.cwd.clone())
                .chain(run.request.additional_directories.clone())
        })
        .collect();
    let next = app.clone();
    let changed_any = tauri::async_runtime::spawn_blocking(move || -> Result<bool, String> {
        let hub = next.state::<crate::Hub>();
        let terminals = hub.terminals.lock().map_err(error)?;
        let mut active = active;
        active.extend(
            terminals
                .values()
                .filter(|t| t.output.lock().is_ok_and(|o| o.running()))
                .map(|t| t.cwd.clone()),
        );
        drain_on(&hub.host, &hub.file, &active)
    })
    .await
    .map_err(error)??;
    if changed_any {
        changed(app);
    }
    Ok(())
}

/// `active` contains actual live Agent and terminal working directories.
pub(super) fn drain_on(store: &HostStore, file: &Path, active: &[String]) -> Result<bool, String> {
    let mut changed_any = false;
    for item in automation::all(store)? {
        let Some(command) = &item.management.workspace_cleanup_requested else {
            continue;
        };
        let Some(work) = &item.management.workspace else {
            continue;
        };
        let roots: Vec<_> = std::iter::once(work)
            .chain(work.additional.iter())
            .collect();
        if board::is_active_on(&store.connection()?, &item)?
            || active.iter().any(|path| {
                roots
                    .iter()
                    .any(|w| workspace::overlaps(Path::new(path), Path::new(&w.path)))
            })
        {
            continue;
        }
        let request = board::Action {
            id: item.id.clone(),
            revision: item.revision,
            command_id: format!(
                "workspace-cleanup-{}",
                host_store::fingerprint(&json!([item.id, command]))
            ),
            action: "release".into(),
            note: None,
            before_id: None,
            run_id: item.run_id.clone(),
        };
        // apply records failures in workspace.error and clears the request.
        // A failed ownership or backup check must never be retried blindly.
        if let Err(reason) = super::cleanup::apply(store, file, &request) {
            let db = store.connection()?;
            let tx = write_transaction(&db)?;
            let mut current = get_on(&tx, &item.id)?;
            if current.management.workspace_cleanup_requested.as_ref() == Some(command) {
                current.management.workspace_cleanup_requested = None;
                if let Some(work) = current.management.workspace.as_mut() {
                    work.error = Some(reason);
                }
                current.revision += 1;
                write_on(&tx, &current)?;
            }
            tx.commit().map_err(error)?;
        }
        changed_any = true;
    }
    Ok(changed_any)
}
