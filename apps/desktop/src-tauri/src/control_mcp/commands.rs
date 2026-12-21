use super::{auth, http, tools};
use crate::{host_snapshot, Hub};
use serde::Serialize;
use std::sync::Arc;
use tauri::{AppHandle, Emitter, Manager, State};

#[derive(Default)]
pub struct Control {
    pub(super) running: tokio::sync::Mutex<Option<http::Running>>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    resource: Option<String>,
    local_address: Option<String>,
    public_origin: Option<String>,
    clients: Vec<auth::Client>,
    pending: Vec<auth::Consent>,
    grants: Vec<auth::Grant>,
    audit: Vec<auth::Audit>,
    projects: Option<Vec<auth::Project>>,
    available_scopes: Vec<&'static str>,
}
#[cfg(unix)]
pub(super) const AVAILABLE_SCOPES: [&str; 6] = [
    "lumo:read",
    "lumo:files",
    "lumo:create",
    "lumo:execute",
    "lumo:propose",
    auth::TASK_RECORD_SCOPE,
];
#[cfg(not(unix))]
pub(super) const AVAILABLE_SCOPES: [&str; 5] = [
    "lumo:read",
    "lumo:create",
    "lumo:execute",
    "lumo:propose",
    auth::TASK_RECORD_SCOPE,
];
pub fn initialize(store: &crate::host_store::HostStore) -> Result<(), String> {
    auth::initialize(store).map_err(|e| e.error_description)?;
    tools::writes::initialize(store)
}
fn source(app: &AppHandle) -> Result<serde_json::Value, String> {
    let hub = app.state::<Hub>();
    let _lock = hub.save_lock.blocking_lock();
    host_snapshot::load(&hub.file, &hub.host)
}
pub(super) fn projects(snapshot: &serde_json::Value) -> Vec<auth::Project> {
    snapshot["workspaces"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|p| {
            let id = p["id"].as_str()?.to_string();
            let name = p["name"].as_str()?.to_string();
            let root = std::fs::canonicalize(p["path"].as_str()?).ok()?;
            if !root.is_dir() {
                return None;
            }
            let file_path = match p["filePath"].as_str() {
                Some(p) => {
                    let file = std::fs::canonicalize(p).ok()?;
                    if !file.is_file() || !file.starts_with(&root) {
                        return None;
                    }
                    Some(file.to_string_lossy().into_owned())
                }
                None => None,
            };
            Some(auth::Project {
                id,
                name,
                root: root.to_string_lossy().into_owned(),
                file_path,
            })
        })
        .take(1024)
        .collect()
}
#[tauri::command]
pub async fn control_mcp_status(
    app: AppHandle,
    control: State<'_, Control>,
    include_projects: Option<bool>,
) -> Result<Status, String> {
    let (resource, local_address, public_origin) = {
        let running = control.running.lock().await;
        (
            running.as_ref().map(|r| r.resource.clone()),
            running.as_ref().map(|r| r.local_address.clone()),
            running.as_ref().and_then(|r| r.public_origin.clone()),
        )
    };
    tauri::async_runtime::spawn_blocking(move || {
        let selected = if include_projects.unwrap_or(false) {
            Some(projects(&source(&app)?))
        } else {
            None
        };
        let hub = app.state::<Hub>();
        Ok(Status {
            resource,
            local_address,
            public_origin,
            clients: auth::list_clients(&hub.host).map_err(|e| e.error_description)?,
            pending: auth::list_pending(&hub.host).map_err(|e| e.error_description)?,
            grants: auth::list_grants(&hub.host).map_err(|e| e.error_description)?,
            audit: auth::audit(&hub.host).map_err(|e| e.error_description)?,
            projects: selected,
            available_scopes: AVAILABLE_SCOPES.to_vec(),
        })
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn control_mcp_toggle(
    app: AppHandle,
    control: State<'_, Control>,
    enabled: bool,
    port: Option<u16>,
    public_origin: Option<String>,
) -> Result<Option<String>, String> {
    let mut running = control.running.lock().await;
    if !enabled {
        if let Some(server) = running.take() {
            server.stop().await;
        }
        return Ok(None);
    }
    if let Some(server) = running.as_ref() {
        return Ok(Some(server.resource.clone()));
    }
    let port = port.unwrap_or(38073);
    if port < 1024 {
        return Err("请选择 1024–65535 之间的固定端口".into());
    }
    let hub = app.state::<Hub>();
    let store = hub.host.clone();
    let private_roots = hub
        .file
        .parent()
        .map(|p| std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf()))
        .into_iter()
        .collect();
    let source_app = app.clone();
    let write_app = app.clone();
    let tools = tools::HostTools {
        store: store.clone(),
        snapshot: Arc::new(move || source(&source_app)),
        private_roots,
        write: Some(Arc::new(move |context, name, args| {
            if name == "lumo_propose_task" {
                let result={let hub=write_app.state::<Hub>();let _lock=hub.save_lock.blocking_lock();tools::writes::propose(&hub.host,&hub.file,context,args)?};
                crate::task_inbox::changed(&write_app);return Ok(result);
            }
            if name == "lumo_create_thread" {
                let created = {
                    let hub = write_app.state::<Hub>();
                    let _lock = hub.save_lock.blocking_lock();
                    tools::writes::create(&hub.host, &hub.file, context, args)?
                };
                if let Some(event) = created.event {
                    let _ = write_app.emit("host-record", event);
                }
                return Ok(created.value);
            }
            let scheduled = {
                let hub = write_app.state::<Hub>();
                let _lock = hub.save_lock.blocking_lock();
                match name {
                    "lumo_execute_thread" => {
                        tools::writes::submit(&hub.host, &hub.file, context, args)?
                    }
                    "lumo_stop_task" => tools::writes::stop(&hub.host, &hub.file, context, args)?,
                    _ => return Err("写入工具尚未开放".into()),
                }
            };
            crate::host_execution::publish(&write_app, scheduled.events);
            crate::host_queue_runtime::start(write_app.clone(), scheduled.session_id);
            Ok(scheduled.value)
        })),
    };
    let server =
        http::start_with_origin(store, port, Arc::new(tools), public_origin.as_deref()).await?;
    let resource = server.resource.clone();
    *running = Some(server);
    Ok(Some(resource))
}
#[tauri::command]
pub async fn control_mcp_verify(control: State<'_, Control>) -> Result<(), String> {
    // Do not hold the listener mutex across a network wait: the user can still
    // inspect status or close the interface while a proxy is unreachable.
    let verification = control
        .running
        .lock()
        .await
        .as_ref()
        .ok_or("请先开启接口")?
        .verification()?;
    verification.verify().await?;
    let current = control
        .running
        .lock()
        .await
        .as_ref()
        .ok_or("接口已关闭，请重新检查")?
        .verification()?;
    if current != verification {
        return Err("接口已重新开启，请重新检查".into());
    }
    Ok(())
}
#[tauri::command]
pub async fn control_mcp_register(
    app: AppHandle,
    name: String,
    redirect_uris: Vec<String>,
) -> Result<auth::Client, String> {
    tauri::async_runtime::spawn_blocking(move || {
        auth::register(&app.state::<Hub>().host, &name, redirect_uris)
            .map_err(|e| e.error_description)
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn control_mcp_update_client(
    app: AppHandle,
    id: String,
    redirect_uris: Vec<String>,
) -> Result<auth::Client, String> {
    tauri::async_runtime::spawn_blocking(move || {
        auth::update_client(&app.state::<Hub>().host, &id, redirect_uris)
            .map_err(|e| e.error_description)
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn control_mcp_decide(
    app: AppHandle,
    id: String,
    allow: bool,
    project_ids: Vec<String>,
    scopes: Vec<String>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let hub = app.state::<Hub>();
        if !allow {
            return auth::deny(&hub.host, &id).map_err(|e| e.error_description);
        }
        if scopes
            .iter()
            .any(|s| !AVAILABLE_SCOPES.contains(&s.as_str()))
        {
            return Err("当前接口尚未开放所选权限".into());
        }
        // Resolve IDs from trusted native state and hold the save lock through
        // approval. The WebView cannot submit arbitrary roots or a full grant.
        let _lock = hub.save_lock.blocking_lock();
        let snapshot = host_snapshot::load(&hub.file, &hub.host)?;
        let available = projects(&snapshot);
        let selected = project_ids
            .iter()
            .map(|id| {
                available
                    .iter()
                    .find(|p| &p.id == id)
                    .cloned()
                    .ok_or("项目已移除或不可用".to_string())
            })
            .collect::<Result<Vec<_>, _>>()?;
        auth::approve(&hub.host, &id, selected, &scopes.join(" "), "ask")
            .map_err(|e| e.error_description)
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn control_mcp_revoke(app: AppHandle, id: String, client: bool) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let hub = app.state::<Hub>();
        (if client {
            auth::revoke_client(&hub.host, &id)
        } else {
            auth::revoke(&hub.host, &id)
        })
        .map_err(|e| e.error_description)
    })
    .await
    .map_err(|e| e.to_string())?
}
