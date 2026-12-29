//! VS Code-compatible editing in a separate WebContent process and a supervised
//! code-server / Node extension-host process tree. No extension code runs in Lumo.
mod bridge;
mod localization;
#[cfg(target_os = "macos")]
pub(crate) mod mac_surface;
mod runtime;
mod startup;
pub(crate) mod surface;

use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    process::Stdio,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager, State, Webview};
use tokio::sync::{mpsc, oneshot, watch};

#[derive(Default)]
pub struct Hosts {
    entries: Mutex<HashMap<String, Arc<Editor>>>,
    install: tokio::sync::Mutex<()>,
    opening: tokio::sync::Mutex<()>,
    starting: Mutex<HashMap<String, Arc<AtomicBool>>>,
    cancel: AtomicBool,
}
struct Status {
    value: Value,
    last_seen: Instant,
}
struct Editor {
    id: String,
    label: String,
    token: String,
    root: PathBuf,
    app: AppHandle,
    stop: watch::Sender<bool>,
    sender: mpsc::Sender<Value>,
    receiver: tokio::sync::Mutex<mpsc::Receiver<Value>>,
    pending: Mutex<HashMap<u64, oneshot::Sender<Result<Value, String>>>>,
    sequence: AtomicU64,
    status: Mutex<Status>,
    ready: watch::Sender<bool>,
    server_pid: AtomicU64,
    origin: Mutex<String>,
    visible: AtomicBool,
    layout: Mutex<surface::Layout>,
    surface_updates: tokio::sync::Mutex<()>,
    attached: AtomicBool,
    last_visible: Mutex<Instant>,
    reaped: AtomicBool,
    rate: Mutex<(Instant, u32)>,
}
impl Drop for Editor {
    fn drop(&mut self) {
        self.stop.send_replace(true);
    }
}

fn trusted(view: &Webview) -> Result<(), String> {
    if view.label() == "main" {
        Ok(())
    } else {
        Err("只有主工作台可以管理编辑器扩展".into())
    }
}
fn base(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .state::<crate::Hub>()
        .file
        .parent()
        .ok_or("客户端数据目录不可用")?
        .join("editor-extensions"))
}
fn entry(state: &Hosts, id: &str) -> Result<Arc<Editor>, String> {
    state
        .entries
        .lock()
        .unwrap()
        .get(id)
        .cloned()
        .ok_or("扩展编辑器已关闭".into())
}
fn publish(editor: &Editor, phase: &str, stage: Option<&str>, message: Option<&str>) {
    let mut status = editor.status.lock().unwrap();
    if phase == "starting" && status.value["phase"] == "ready" {
        return;
    }
    status.value["phase"] = json!(phase);
    if let Some(stage) = stage {
        status.value["stage"] = json!(stage);
    }
    if let Some(message) = message {
        status.value["message"] = json!(message);
    }
    let mut event = status.value.clone();
    event["id"] = json!(editor.id);
    drop(status);
    let _ = editor.app.emit_to("main", "editor-extensions-state", event);
}
fn close(app: &AppHandle, state: &Hosts, id: &str) {
    if let Some(cancel) = state.starting.lock().unwrap().get(id) {
        cancel.store(true, Ordering::Relaxed);
    }
    // Retain a stopping host until open() has waited for its process tree to exit.
    let editor = state.entries.lock().unwrap().get(id).cloned();
    if let Some(editor) = editor {
        editor.stop.send_replace(true);
        editor.pending.lock().unwrap().clear();
        if let Some(view) = app.get_webview(&editor.label) {
            #[cfg(target_os = "macos")]
            let _ = mac_surface::remove(&view);
            let _ = view.close();
        }
    }
}
pub fn close_all(app: &AppHandle) {
    if let Some(state) = app.try_state::<Hosts>() {
        for cancel in state.starting.lock().unwrap().values() {
            cancel.store(true, Ordering::Relaxed);
        }
        state.cancel.store(true, Ordering::Relaxed);
        let ids: Vec<_> = state.entries.lock().unwrap().keys().cloned().collect();
        for id in ids {
            close(app, &state, &id);
        }
    }
}

struct Opening<'a> {
    state: &'a Hosts,
    id: String,
    cancelled: Arc<AtomicBool>,
}
impl Drop for Opening<'_> {
    fn drop(&mut self) {
        self.state.starting.lock().unwrap().remove(&self.id);
    }
}

#[tauri::command]
pub fn editor_extensions_status(
    app: AppHandle,
    view: Webview,
    state: State<'_, Hosts>,
    id: Option<String>,
) -> Result<Value, String> {
    trusted(&view)?;
    let mut result = json!({"installed":runtime::installed(&base(&app)?).is_some(),"version":runtime::manifest()["version"]});
    if let Some(editor) = id.and_then(|id| entry(&state, &id).ok()) {
        result["state"] = editor.status.lock().unwrap().value.clone();
        result["serverPid"] = json!(editor.server_pid.load(Ordering::Relaxed));
        result["id"] = json!(editor.id);
    }
    Ok(result)
}

#[tauri::command]
pub fn editor_extensions_cancel(view: Webview, state: State<'_, Hosts>) -> Result<(), String> {
    trusted(&view)?;
    state.cancel.store(true, Ordering::Relaxed);
    Ok(())
}

#[tauri::command]
pub fn editor_extensions_detach(
    app: AppHandle,
    view: Webview,
    state: State<'_, Hosts>,
    id: String,
) -> Result<(), String> {
    trusted(&view)?;
    let Ok(editor) = entry(&state, &id) else {
        close(&app, &state, &id);
        return Ok(());
    };
    if *editor.stop.borrow() || editor.status.lock().unwrap().value["phase"] != "ready" {
        close(&app, &state, &id);
        return Ok(());
    }
    editor.attached.store(false, Ordering::Relaxed);
    editor.visible.store(false, Ordering::Relaxed);
    *editor.last_visible.lock().unwrap() = Instant::now();
    surface::park(&editor)
}

#[tauri::command]
pub async fn editor_extensions_open(
    app: AppHandle,
    view: Webview,
    state: State<'_, Hosts>,
    id: String,
    cwd: String,
    session_id: Option<String>,
) -> Result<Value, String> {
    trusted(&view)?;
    if id.is_empty()
        || id.len() > 128
        || !id.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-')
    {
        return Err("编辑器实例标识无效".into());
    }
    let cancelled = Arc::new(AtomicBool::new(false));
    state
        .starting
        .lock()
        .unwrap()
        .insert(id.clone(), cancelled.clone());
    let opening = Opening {
        state: &state,
        id: id.clone(),
        cancelled,
    };
    let _opening = state.opening.lock().await;
    if opening.cancelled.load(Ordering::Relaxed) {
        return Err("已取消打开扩展编辑器".into());
    }
    if let Ok(editor) = entry(&state, &id) {
        if !*editor.stop.borrow() {
            editor.attached.store(true, Ordering::Relaxed);
            return Ok(
                json!({"id":id,"serverPid":editor.server_pid.load(Ordering::Relaxed),"state":editor.status.lock().unwrap().value}),
            );
        }
        close(&app, &state, &id);
    }
    let check_app = app.clone();
    let root = tokio::task::spawn_blocking(move || {
        let root = std::fs::canonicalize(&cwd).map_err(|_| "请先关联可用的本地项目目录")?;
        if !root.is_dir() {
            return Err("请选择项目目录".to_string());
        }
        let hub = check_app.state::<crate::Hub>();
        let snapshot = if let Some(id) = &session_id {
            let mut snapshot = crate::plugin_authorization::read(&hub.file)?;
            crate::add_managed_session_directory(&hub, &mut snapshot, id)?;
            snapshot
        } else {
            Value::Null
        };
        crate::file_access::write_path(
            &snapshot,
            session_id.as_deref(),
            &cwd,
            root.to_str().ok_or("项目路径编码无效")?,
        )?;
        Ok::<_, String>(root)
    })
    .await
    .map_err(|e| e.to_string())??;
    if opening.cancelled.load(Ordering::Relaxed) {
        return Err("已取消打开扩展编辑器".into());
    }
    let warm = state
        .entries
        .lock()
        .unwrap()
        .values()
        .find(|editor| {
            let status = editor.status.lock().unwrap();
            editor.root == root
                && !editor.attached.load(Ordering::Relaxed)
                && !*editor.stop.borrow()
                && status.value["phase"] == "ready"
                && status.last_seen.elapsed() < Duration::from_secs(10)
        })
        .cloned();
    if let Some(editor) = warm {
        editor.attached.store(true, Ordering::Relaxed);
        return Ok(
            json!({"id":editor.id,"serverPid":editor.server_pid.load(Ordering::Relaxed),"state":editor.status.lock().unwrap().value,"reused":true}),
        );
    }
    let idle: Vec<_> = {
        let entries = state.entries.lock().unwrap();
        entries
            .values()
            .filter(|editor| {
                *editor.stop.borrow()
                    || (!editor.visible.load(Ordering::Relaxed)
                        && (editor.root == root || entries.len() >= 2)
                        && editor.status.lock().unwrap().value["dirty"]
                            .as_array()
                            .is_none_or(Vec::is_empty))
            })
            .cloned()
            .collect()
    };
    for editor in idle {
        editor.status.lock().unwrap().value["phase"] = json!("paused");
        close(&app, &state, &editor.id);
        let deadline = Instant::now() + Duration::from_secs(5);
        while !editor.reaped.load(Ordering::Relaxed) && Instant::now() < deadline {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        if !editor.reaped.load(Ordering::Relaxed) {
            return Err("旧的扩展编辑器仍在退出，请稍后重试".into());
        }
        state.entries.lock().unwrap().remove(&editor.id);
    }
    {
        let entries = state.entries.lock().unwrap();
        if entries.len() >= 2 {
            return Err("已有两个项目正在运行扩展，请先关闭一个项目的文件查看器再重试".into());
        }
        if entries
            .values()
            .any(|editor| editor.root == root && !*editor.stop.borrow())
        {
            return Err("这个项目的扩展编辑器已在另一文件查看器中打开".into());
        }
    }
    let base = base(&app)?;
    let _ = app.emit_to(
        "main",
        "editor-extensions-state",
        json!({"id":id,"phase":"starting","stage":if runtime::installed(&base).is_some(){"launch"}else{"prepare"}}),
    );
    let runtime = runtime::ensure(&app, &state, &base).await?;
    if opening.cancelled.load(Ordering::Relaxed) {
        return Err("已取消打开扩展编辑器".into());
    }
    let profile_root = base.clone();
    let workspace = root.clone();
    let profile =
        tokio::task::spawn_blocking(move || runtime::configure(&profile_root, &workspace))
            .await
            .map_err(|e| e.to_string())??;
    if opening.cancelled.load(Ordering::Relaxed) {
        return Err("已取消打开扩展编辑器".into());
    }
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| e.to_string())?;
    let bridge_origin = format!(
        "http://{}",
        listener.local_addr().map_err(|e| e.to_string())?
    );
    let token = uuid::Uuid::new_v4().simple().to_string();
    let (stop, _) = watch::channel(false);
    let (ready, _) = watch::channel(false);
    let (sender, receiver) = mpsc::channel(16);
    let editor = Arc::new(Editor {
        id: id.clone(),
        label: format!("extension-editor-{id}"),
        token: token.clone(),
        root: root.clone(),
        app: app.clone(),
        stop,
        sender,
        receiver: tokio::sync::Mutex::new(receiver),
        pending: Mutex::new(HashMap::new()),
        sequence: AtomicU64::new(1),
        status: Mutex::new(Status {
            value: json!({"phase":"starting","stage":"launch"}),
            last_seen: Instant::now(),
        }),
        ready,
        server_pid: AtomicU64::new(0),
        origin: Mutex::new(String::new()),
        visible: AtomicBool::new(false),
        layout: Mutex::new(surface::Layout::default()),
        surface_updates: tokio::sync::Mutex::new(()),
        attached: AtomicBool::new(true),
        last_visible: Mutex::new(Instant::now()),
        reaped: AtomicBool::new(false),
        rate: Mutex::new((Instant::now(), 0)),
    });
    state
        .entries
        .lock()
        .unwrap()
        .insert(id.clone(), editor.clone());
    tokio::spawn(bridge::serve(editor.clone(), listener));
    let result = start(&editor, &runtime, &base, &profile, &bridge_origin, &token).await;
    if result.is_err() {
        if editor.server_pid.load(Ordering::Relaxed) == 0 {
            editor.reaped.store(true, Ordering::Relaxed);
        }
        close(&app, &state, &id);
    }
    if let Err(error) = &result {
        publish(&editor, "stopped", None, Some(error));
    }
    result.map(|_| json!({"id":id,"serverPid":editor.server_pid.load(Ordering::Relaxed),"state":editor.status.lock().unwrap().value}))
}

async fn start(
    editor: &Arc<Editor>,
    runtime: &Path,
    base: &Path,
    profile: &Path,
    bridge_origin: &str,
    token: &str,
) -> Result<(), String> {
    if *editor.stop.borrow() {
        return Err("已取消打开扩展编辑器".into());
    }
    publish(editor, "starting", Some("launch"), None);
    // Descendant sockets may outlive the reaped launcher briefly during group shutdown.
    let deadline = Instant::now() + Duration::from_secs(5);
    let port = loop {
        match runtime::port(profile) {
            Ok(port) => break port,
            Err(error) if Instant::now() >= deadline => return Err(error),
            Err(_) => tokio::time::sleep(Duration::from_millis(50)).await,
        }
        if *editor.stop.borrow() {
            return Err("已取消打开扩展编辑器".into());
        }
    };
    let origin = format!("http://127.0.0.1:{port}");
    *editor.origin.lock().unwrap() = origin.clone();
    let password = format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    );
    let socket = if cfg!(windows) {
        PathBuf::from(format!(r"\\.\pipe\lumo-editor-{token}"))
    } else {
        std::env::temp_dir().join(format!("lumo-editor-{token}.sock"))
    };
    let mut command = runtime::command(runtime, base, profile);
    let output = startup::Output::new(
        profile.join("startup.log"),
        vec![password.clone(), token.to_owned()],
    );
    command
        .arg("--bind-addr")
        .arg(format!("127.0.0.1:{port}"))
        .arg("--auth")
        .arg("password")
        .arg("--cookie-suffix")
        .arg(token)
        .arg("--session-socket")
        .arg(&socket)
        .arg("--reconnection-grace-time")
        .arg("30")
        .arg("--disable-proxy")
        .arg("--disable-file-downloads")
        .arg("--disable-file-uploads")
        .arg("--disable-getting-started-override")
        .arg("--disable-workspace-trust")
        .env("PASSWORD", &password)
        .env("LUMO_EDITOR_BRIDGE", format!("{bridge_origin}/{token}"))
        .current_dir(&editor.root)
        .arg(&editor.root);
    let mut child = command
        .spawn()
        .map_err(|e| format!("无法启动独立编辑器：{e}"))?;
    let pid = child.id().ok_or("编辑器进程不可用")?;
    output.capture(child.stdout.take().unwrap());
    output.capture(child.stderr.take().unwrap());
    editor.server_pid.store(pid as u64, Ordering::Relaxed);
    #[cfg(unix)]
    unsafe {
        libc::setpriority(libc::PRIO_PROCESS, pid, 5);
    }
    let process = editor.clone();
    let process_output = output.clone();
    tokio::spawn(async move {
        // wait() closes Child.stdin; retain the pipe until the native supervisor exits.
        let _keepalive = child.stdin.take();
        let mut stop = process.stop.subscribe();
        let exited = tokio::select! {
            result = child.wait() => Some(result),
            _ = async { if !*stop.borrow() { let _ = stop.changed().await; } } => None,
        };
        if exited.is_none() {
            #[cfg(unix)]
            unsafe {
                libc::kill(-(pid as i32), libc::SIGKILL);
            }
            #[cfg(windows)]
            {
                let _ = tokio::process::Command::new("taskkill.exe")
                    .args(["/PID", &pid.to_string(), "/T", "/F"])
                    .output()
                    .await;
            }
            let _ = child.kill().await;
            let _ = child.wait().await;
        }
        process.stop.send_replace(true);
        process.reaped.store(true, Ordering::Relaxed);
        #[cfg(unix)]
        let _ = tokio::fs::remove_file(socket).await;
        process.pending.lock().unwrap().clear();
        let phase = if process.status.lock().unwrap().value["phase"] == "paused" {
            "paused"
        } else {
            "stopped"
        };
        let message = process.status.lock().unwrap().value["message"]
            .as_str()
            .unwrap_or("扩展编辑器已停止，可以重新打开。")
            .to_owned();
        publish(&process, phase, None, Some(&message));
        process_output.save().await;
    });
    let client = reqwest::Client::builder()
        .no_proxy()
        .connect_timeout(Duration::from_secs(1))
        .timeout(Duration::from_secs(2))
        .build()
        .map_err(|e| e.to_string())?;
    let deadline = Instant::now() + Duration::from_secs(45);
    loop {
        if *editor.stop.borrow() {
            return Err("独立编辑器进程启动失败".into());
        }
        if client
            .get(format!("{origin}/healthz"))
            .send()
            .await
            .is_ok_and(|r| r.status().is_success())
        {
            break;
        }
        if Instant::now() > deadline {
            return Err("启动编辑器超时，请重试".into());
        }
        tokio::time::sleep(Duration::from_millis(150)).await;
    }
    publish(editor, "starting", Some("page"), None);
    tokio::time::timeout(
        Duration::from_secs(15),
        surface::create(editor, base, &password),
    )
    .await
    .map_err(|_| "创建编辑器界面超时，请重新打开")??;
    publish(editor, "starting", Some("extensions"), None);
    if let Err(error) = startup::wait_ready(
        editor.ready.subscribe(),
        editor.stop.subscribe(),
        Duration::from_secs(45),
    )
    .await
    {
        output.save().await;
        return Err(error);
    }
    let observed = editor.clone();
    tokio::spawn(async move {
        let mut stop = observed.stop.subscribe();
        loop {
            tokio::select! {
                _ = async { if !*stop.borrow() { let _ = stop.changed().await; } } => break,
                _ = tokio::time::sleep(Duration::from_secs(5)) => {
                    let status = observed.status.lock().unwrap();
                    if !observed.visible.load(Ordering::Relaxed) && observed.last_visible.lock().unwrap().elapsed() > Duration::from_secs(120) && status.value["dirty"].as_array().is_some_and(Vec::is_empty) {
                        drop(status);
                        observed.status.lock().unwrap().value["phase"] = json!("paused");
                        observed.stop.send_replace(true);
                        if let Some(view) = observed.app.get_webview(&observed.label) {
                            #[cfg(target_os = "macos")]
                            let _ = mac_surface::remove(&view);
                            let _ = view.close();
                        }
                        break;
                    }
                    let delay = status.last_seen.elapsed();
                    if delay > Duration::from_secs(20) {
                        let _ = observed.app.emit_to("main", "editor-extensions-state", json!({"id":observed.id,"phase":"unresponsive","message":"扩展暂时没有响应。可继续预览文件，或重启扩展编辑器。"}));
                    }
                }
            }
        }
    });
    Ok(())
}

#[tauri::command]
pub async fn editor_extensions_action(
    view: Webview,
    state: State<'_, Hosts>,
    id: String,
    action: String,
    mut args: Value,
) -> Result<Value, String> {
    trusted(&view)?;
    let editor = entry(&state, &id)?;
    if args.to_string().len() > 4 * 1024 * 1024 {
        return Err("编辑器请求内容过大".into());
    }
    match action.as_str() {
        "open" | "close" | "editor" | "preview" if action != "editor" || args["path"].is_string() => {
            let path = args["path"].as_str().ok_or("请选择文件")?;
            let file = crate::storage::within(editor.root.to_str().ok_or("项目路径无效")?, path)?;
            args["path"] = json!(file.to_string_lossy());
        }
        "install" => {
            if let Some(id) = args["extensionId"].as_str() {
                if id.len() > 200 || !id.split('.').all(|part| !part.is_empty() && part.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')) || id.split('.').count() != 2 { return Err("扩展标识无效".into()); }
                return bridge::request(&editor, &action, args).await;
            }
            let path = args["path"].as_str().ok_or("请选择 VSIX 文件")?;
            let file = std::fs::canonicalize(path).map_err(|e| e.to_string())?;
            if !file
                .extension()
                .is_some_and(|extension| extension.eq_ignore_ascii_case("vsix"))
                || !file.is_file()
            {
                return Err("请选择 VS Code 扩展包（.vsix）".into());
            }
            args["path"] = json!(file.to_string_lossy());
        }
        "save" | "extensions" | "gitlens" | "gitlensRefresh" | "search" | "editor" | "clear" | "theme" | "diagnostics" | "terminalLayout" | "dock" => {}
        _ => return Err("不支持的编辑器操作".into()),
    }
    bridge::request(&editor, &action, args).await
}

#[tauri::command]
pub fn editor_extensions_close(
    app: AppHandle,
    view: Webview,
    state: State<'_, Hosts>,
    id: String,
) -> Result<(), String> {
    trusted(&view)?;
    close(&app, &state, &id);
    Ok(())
}
