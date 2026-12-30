//! Installs and authorizes the native companion declared by a plugin.
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::{
    collections::HashMap,
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
};
use tauri::{State, Webview};

#[cfg(unix)]
mod bridge;
#[cfg(unix)]
mod supervisor;
#[cfg(unix)]
pub(crate) use supervisor::Processes;
#[cfg(not(unix))]
#[derive(Default)]
pub(crate) struct Processes;
#[cfg(not(unix))]
impl Processes {
    pub(crate) fn reconcile(&self, _: &Value) {}
    pub(crate) fn shutdown(&self) {}
    pub(crate) fn stop(&self, _: &str) {}
}

impl Processes {
    pub(crate) fn catalog_changed(&self, id: &str, replaced: bool, enabled: bool) {
        if replaced || !enabled {
            self.stop(id);
        }
    }
}

pub(crate) const PERMISSION: &str = "process.background";

#[tauri::command]
pub(crate) fn plugin_background_target() -> Option<String> {
    let target = format!("{}-{}", std::env::consts::OS, std::env::consts::ARCH);
    crate::plugin_contract::contract()
        .process_targets
        .contains(&target)
        .then_some(target)
}

fn has_permission(manifest: &Value) -> bool {
    manifest["permissions"]
        .as_array()
        .is_some_and(|permissions| permissions.iter().any(|p| p == PERMISSION))
}

fn assets(manifest: &Value) -> Result<Option<&Map<String, Value>>, String> {
    let declared = manifest.get("backgroundProcess");
    if !has_permission(manifest) && declared.is_none() {
        return Ok(None);
    }
    let assets = declared
        .and_then(Value::as_object)
        .filter(|assets| !assets.is_empty() && has_permission(manifest))
        .ok_or("插件需要同时声明后台进程和 process.background 权限")?;
    if assets.iter().any(|(target, path)| {
        !crate::plugin_contract::contract()
            .process_targets
            .contains(target)
            || !path.as_str().is_some_and(|path| {
                path.len() <= 512
                    && path.split('/').all(|part| {
                        !matches!(part, "" | "." | "..")
                            && part
                                .bytes()
                                .all(|c| c.is_ascii_alphanumeric() || b"-_.".contains(&c))
                    })
            })
    }) {
        return Err("后台进程需要受支持的平台和包内相对路径".into());
    }
    Ok(Some(assets))
}

fn asset_file(directory: &Path, relative: &str) -> Result<(PathBuf, u64), String> {
    let mut path = directory.to_path_buf();
    for part in relative.split('/') {
        path.push(part);
        let meta = fs::symlink_metadata(&path).map_err(|e| format!("无法读取后台进程文件：{e}"))?;
        if meta.file_type().is_symlink() {
            return Err("后台进程文件路径不能包含符号链接".into());
        }
    }
    let meta = fs::metadata(&path).map_err(|e| format!("无法读取后台进程文件：{e}"))?;
    if !meta.is_file()
        || meta.len() == 0
        || meta.len() > crate::plugin_contract::contract().limits.expanded_bytes
    {
        return Err("后台进程需要有效的包内普通文件".into());
    }
    Ok((path, meta.len()))
}

pub(crate) fn validate_assets(directory: &Path, manifest: &Value) -> Result<(), String> {
    if let Some(assets) = assets(manifest)? {
        let mut total = 0;
        let mut seen = std::collections::HashSet::new();
        for path in assets
            .values()
            .map(|path| path.as_str().expect("validated path"))
        {
            if seen.insert(path) {
                total += asset_file(directory, path)?.1;
            }
        }
        if total > crate::plugin_contract::contract().limits.expanded_bytes {
            return Err("后台进程文件共计超过 32 MiB".into());
        }
    }
    Ok(())
}

pub(crate) fn install_assets(
    plugin: &Value,
    manifest: &mut Value,
    stage: &Path,
    release: &str,
) -> Result<(), String> {
    let Some(assets) = assets(&plugin["manifest"])? else {
        return Ok(());
    };
    let directory = Path::new(plugin["path"].as_str().ok_or("插件目录无效")?);
    let mut copied = HashMap::new();
    let mut remaining = crate::plugin_contract::contract().limits.expanded_bytes;
    for (target, path) in assets {
        let path = path.as_str().expect("validated path");
        let name = if let Some(name) = copied.get(path) {
            name
        } else {
            let name = format!("process-{}", copied.len());
            let (source, _) = asset_file(directory, path)?;
            let mut input = fs::File::open(source)
                .map_err(|e| e.to_string())?
                .take(remaining + 1);
            let mut options = fs::OpenOptions::new();
            options.write(true).create_new(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                options.mode(0o700);
            }
            let mut file = options.open(stage.join(&name)).map_err(|e| e.to_string())?;
            let size = std::io::copy(&mut input, &mut file).map_err(|e| e.to_string())?;
            if size == 0 || size > remaining {
                return Err("后台进程文件为空或共计超过 32 MiB".into());
            }
            remaining -= size;
            file.flush()
                .and_then(|_| file.sync_all())
                .map_err(|e| e.to_string())?;
            copied.entry(path).or_insert(name)
        };
        manifest["backgroundProcess"][target] = json!(format!("{release}/{name}"));
    }
    Ok(())
}

pub(crate) fn same_assets(installed: &Value, source: &Value) -> bool {
    let existing = &installed["manifest"]["backgroundProcess"];
    let incoming = &source["manifest"]["backgroundProcess"];
    if existing.is_null() && incoming.is_null() {
        return true;
    }
    let files = |plugin: &Value, target: &str| {
        let directory = Path::new(plugin["path"].as_str()?);
        let path = plugin["manifest"]["backgroundProcess"][target].as_str()?;
        fs::read(asset_file(directory, path).ok()?.0).ok()
    };
    match (existing.as_object(), incoming.as_object()) {
        (Some(existing), Some(incoming)) if existing.len() == incoming.len() => {
            incoming.keys().all(|target| {
                files(source, target)
                    .is_some_and(|bytes| files(installed, target).as_ref() == Some(&bytes))
            })
        }
        _ => false,
    }
}

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(crate) enum Request {
    Start {
        #[serde(default)]
        session_id: String,
    },
    Stop,
    Status,
    Write {
        text: String,
    },
}

#[cfg(all(test, unix))]
mod tests;

#[tauri::command]
pub(crate) async fn plugin_background_process(
    view: Webview,
    app: tauri::AppHandle,
    state: State<'_, crate::Hub>,
    processes: State<'_, Processes>,
    plugin_id: String,
    request: Request,
) -> Result<Value, String> {
    if view.label() != "main" {
        return Err("后台进程只能由 Lumo 插件容器操作".into());
    }
    #[cfg(not(unix))]
    {
        let _ = (app, state, processes, plugin_id, request);
        Err("当前客户端平台不支持插件后台进程".into())
    }
    #[cfg(unix)]
    {
        let guard = state.save_lock.clone().lock_owned().await;
        let file = state.file.clone();
        let processes = processes.inner().clone();
        tauri::async_runtime::spawn_blocking(move || {
            let _guard = guard;
            invoke(&file, &processes, &plugin_id, request, Some(app))
        })
        .await
        .map_err(|e| e.to_string())?
    }
}

#[cfg(unix)]
fn request_snapshot(
    file: &Path,
    host: Option<&crate::host_store::HostStore>,
    request: &Request,
) -> Result<Value, String> {
    if let (Request::Start { .. }, Some(host)) = (request, host) {
        // A catalog change may be committed while its disk projection is stale.
        return crate::host_snapshot::load_headers(file, host);
    }
    crate::plugin_authorization::read(file)
}

#[cfg(unix)]
fn invoke(
    file: &Path,
    processes: &Processes,
    id: &str,
    request: Request,
    app: Option<tauri::AppHandle>,
) -> Result<Value, String> {
    use tauri::Manager;
    let hub = app.as_ref().map(|app| app.state::<crate::Hub>());
    let snapshot = request_snapshot(file, hub.as_ref().map(|hub| &hub.host), &request)?;
    let installed = enabled_plugin(&snapshot, id)?;
    let relative = executable(installed)?;
    let root = file.parent().ok_or("应用目录不存在")?;
    let directory = root.join("plugins").join(id);
    if let Request::Start { session_id } = request {
        let manifest: Value = serde_json::from_str(&crate::storage::read_text(
            &directory.join("lumo.plugin.json"),
        )?)
        .map_err(|e| e.to_string())?;
        if manifest != installed["manifest"] {
            return Err("插件安装版本已更改，请完成更新后重试".into());
        }
        let (program, _) = asset_file(&directory, relative)?;
        if !session_id.is_empty() {
            crate::tool_gateway::session(&snapshot, &session_id)?;
        }
        let handler = app.map(|app| bridge::handler(app, id.into(), relative.into(), session_id));
        return processes.start(id, relative, &program, &directory, handler);
    }
    processes.request(id, relative, request)
}

fn enabled_plugin<'a>(snapshot: &'a Value, id: &str) -> Result<&'a Value, String> {
    if matches!(id, "" | "." | "..")
        || !id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"-.".contains(&c))
    {
        return Err("插件 ID 无效".into());
    }
    let plugin = snapshot["plugins"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|p| p["id"] == id && p["enabled"] == true)
        .ok_or("插件未启用")?;
    if !has_permission(&plugin["manifest"]) {
        return Err(format!("插件缺少 {PERMISSION} 权限"));
    }
    if plugin["settings"]["allowBackgroundProcess"] != true {
        return Err("请先在插件权限中允许后台进程".into());
    }
    Ok(plugin)
}

fn executable(plugin: &Value) -> Result<&str, String> {
    let target = plugin_background_target().ok_or("当前客户端平台不支持插件后台进程")?;
    let relative = assets(&plugin["manifest"])?
        .and_then(|paths| paths.get(&target))
        .and_then(Value::as_str)
        .ok_or("此插件未提供适用于当前平台的后台进程")?;
    let parts: Vec<_> = relative.split('/').collect();
    if !matches!(parts.as_slice(), ["releases", generation, name]
        if uuid::Uuid::parse_str(generation).is_ok() && crate::plugin_contract::process_asset(name))
    {
        return Err("请先将后台进程安装到 Lumo 管理的插件目录".into());
    }
    Ok(relative)
}

pub(crate) fn authorize_origin(snapshot: &Value, id: &str, release: &str) -> Result<(), String> {
    let plugin = enabled_plugin(snapshot, id)?;
    if executable(plugin)? != release {
        return Err("后台进程的插件版本已更改".into());
    }
    Ok(())
}
