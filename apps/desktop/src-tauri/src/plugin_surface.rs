//! Out-of-process plugin UI. A separate native webview/data context owns each
//! sandbox, while a bounded, per-instance loopback socket carries only RPC data.
//! Plugin code is never evaluated by the main workbench webview.
use axum::{
    body::Bytes,
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        State as HttpState,
    },
    http::{HeaderMap, StatusCode},
    response::{Html, IntoResponse},
    routing::get,
    Router,
};
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    io::{self, Write},
    mem::size_of,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};
use tauri::{
    webview::WebviewBuilder, AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, State,
    Webview, WebviewUrl,
};
use tokio::sync::{mpsc, watch, OwnedSemaphorePermit, Semaphore};

const MAX_MESSAGE: usize = 9 * 1024 * 1024;
// 50 MiB of selected attachments expands to about 67 MiB in base64. Only the
// workflow generation capability needs this input budget; its dispatcher still
// restricts the call to the enabled built-in workflow panel and validates files.
const MAX_WORKFLOW_INPUT: usize = 72 * 1024 * 1024;
const MAX_PENDING: usize = 16;
const MAX_RATE: u32 = 64;
const MAX_OUTGOING_BYTES: usize = 32 * 1024 * 1024;

fn incoming_size_allowed(method: Option<&str>, bytes: usize) -> bool {
    bytes <= if method == Some("workflow.generate") { MAX_WORKFLOW_INPUT } else { MAX_MESSAGE }
}

struct Outgoing {
    message: Value,
    bytes: OwnedSemaphorePermit,
}

impl Outgoing {
    fn new(message: Value, budget: &Arc<Semaphore>) -> Result<Option<Self>, String> {
        let mut remaining = MAX_OUTGOING_BYTES;
        let message = if reserve_message_cost(&message, &mut remaining) {
            message
        } else {
            let Some(id) = message["id"].as_u64() else { return Ok(None); };
            let reply = oversized_response(id);
            remaining = MAX_OUTGOING_BYTES;
            reserve_message_cost(&reply, &mut remaining);
            reply
        };
        let bytes = reserve_outgoing(budget, MAX_OUTGOING_BYTES - remaining)?;
        Ok(Some(Self { message, bytes }))
    }

    async fn encode(self, budget: &Arc<Semaphore>) -> Result<Option<(String, OwnedSemaphorePermit)>, String> {
        let Self { message, mut bytes } = self;
        let encoded = if bytes.num_permits() >= 64 * 1024 {
            tokio::task::spawn_blocking(move || encode_outgoing(&message))
                .await
                .map_err(|_| "插件响应编码中断，已停止该实例")?
        } else {
            encode_outgoing(&message)
        };
        let Some(text) = encoded else { return Ok(None); };
        let extra = text.len().saturating_sub(bytes.num_permits());
        if extra > 0 {
            bytes.merge(reserve_outgoing(budget, extra)?);
        }
        Ok(Some((text, bytes)))
    }
}

// Charge the queued JSON tree without reading or escaping string contents.
fn reserve_message_cost(message: &Value, remaining: &mut usize) -> bool {
    let cost = size_of::<Value>() + match message {
        Value::String(text) => text.capacity(),
        Value::Array(items) => (items.capacity() - items.len()) * size_of::<Value>(),
        _ => 0,
    };
    let Some(left) = remaining.checked_sub(cost) else { return false; };
    *remaining = left;
    match message {
        Value::Array(items) => items.iter().all(|item| reserve_message_cost(item, remaining)),
        Value::Object(items) => items.iter().all(|(key, value)| {
            let overhead = size_of::<String>() + size_of::<usize>() + key.capacity();
            let Some(left) = remaining.checked_sub(overhead) else { return false; };
            *remaining = left;
            reserve_message_cost(value, remaining)
        }),
        _ => true,
    }
}

fn reserve_outgoing(budget: &Arc<Semaphore>, bytes: usize) -> Result<OwnedSemaphorePermit, String> {
    budget
        .clone()
        .try_acquire_many_owned(bytes as u32)
        .map_err(|_| "插件接收队列超过字节限制".to_owned())
}

#[derive(Default)]
struct OutgoingFrame(Vec<u8>);

impl Write for OutgoingFrame {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        if bytes.len() > MAX_MESSAGE - self.0.len() {
            return Err(io::Error::other("插件响应超过通道大小限制"));
        }
        self.0.extend_from_slice(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

fn encode_outgoing(message: &Value) -> Option<String> {
    let mut frame = OutgoingFrame::default();
    if serde_json::to_writer(&mut frame, message).is_err() {
        return message["id"].as_u64().map(|id| oversized_response(id).to_string());
    }
    String::from_utf8(frame.0).ok()
}

fn oversized_response(id: u64) -> Value {
    json!({"id":id,"error":"插件响应超过通道大小限制，请分页或缩小读取范围"})
}
#[derive(Default)]
pub struct Surfaces(Mutex<SurfaceRegistry>);
#[derive(Default)]
struct SurfaceRegistry {
    generation: u64,
    entries: HashMap<String, Arc<Surface>>,
}
struct Surface {
    label: String,
    event: String,
    origin: String,
    document: Bytes,
    sender: mpsc::Sender<Outgoing>,
    receiver: Mutex<Option<mpsc::Receiver<Outgoing>>>,
    outgoing_bytes: Arc<Semaphore>,
    stop: watch::Sender<bool>,
    pending: Mutex<HashSet<u64>>,
    app: AppHandle,
    connected: AtomicBool,
    layout: Mutex<AppliedLayout>,
}
struct AppliedLayout {
    bounds: Bounds,
    zoom: f64,
    visible: bool,
    radius: f64,
    presented: bool,
    revision: u64,
    passthrough: bool,
}
impl Drop for Surface {
    fn drop(&mut self) {
        self.stop.send_replace(true);
    }
}
#[derive(Clone, Deserialize, PartialEq)]
pub struct Bounds {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}
impl Bounds {
    fn validate(&self) -> Result<(), String> {
        if [self.x, self.y, self.width, self.height]
            .iter()
            .all(|v| v.is_finite() && v.abs() <= 100_000.)
            && self.width >= 0.
            && self.height >= 0.
        {
            Ok(())
        } else {
            Err("插件视图尺寸无效".into())
        }
    }
}
fn trusted(view: &Webview) -> Result<(), String> {
    if view.label() == "main" {
        Ok(())
    } else {
        Err("只有主工作台能管理插件进程".into())
    }
}
fn entry(state: &Surfaces, id: &str) -> Result<Arc<Surface>, String> {
    state
        .0
        .lock()
        .map_err(|_| "插件运行时锁不可用")?
        .entries
        .get(id)
        .cloned()
        .ok_or("插件运行时已关闭".into())
}
fn close(surface: &Surface) -> Result<(), String> {
    surface.stop.send_replace(true);
    if let Some(view) = surface.app.get_webview(&surface.label) {
        view.close().map_err(|e| e.to_string())?;
    }
    Ok(())
}
async fn wait_for_stop(stop: &mut watch::Receiver<bool>) {
    let _ = stop.wait_for(|stopped| *stopped).await;
}
pub(crate) fn close_all(app: &AppHandle) {
    let Some(state) = app.try_state::<Surfaces>() else {
        return;
    };
    let entries = {
        let Ok(mut registry) = state.0.lock() else {
            return;
        };
        registry.generation += 1;
        std::mem::take(&mut registry.entries)
    };
    for surface in entries.values() {
        let _ = close(surface);
    }
}
#[cfg(target_os = "macos")]
pub(crate) fn on_webview_terminated(view: &Webview) {
    let Some(state) = view.app_handle().try_state::<Surfaces>() else {
        return;
    };
    let surface = state.0.lock().ok().and_then(|registry| {
        registry
            .entries
            .values()
            .find(|surface| surface.label == view.label())
            .cloned()
    });
    if let Some(surface) = surface {
        fault(&surface, "插件进程已退出，请重新加载插件");
    }
}
fn fault(surface: &Surface, error: &str) {
    if surface.stop.send_replace(true) {
        return;
    }
    let _ = surface.app.emit_to(
        "main",
        &surface.event,
        json!({"event":"runtime.status","phase":"error","error":error}),
    );
    if let Some(state) = surface.app.try_state::<Surfaces>() {
        if let Ok(mut registry) = state.0.lock() {
            registry
                .entries
                .retain(|_, entry| !std::ptr::eq(entry.as_ref(), surface));
        }
    }
    let _ = close(surface);
}
async fn socket(
    upgrade: WebSocketUpgrade,
    headers: HeaderMap,
    HttpState(surface): HttpState<Arc<Surface>>,
) -> impl IntoResponse {
    if headers.get("origin").and_then(|v| v.to_str().ok()) != Some(surface.origin.as_str()) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let receiver = surface.receiver.lock().ok().and_then(|mut r| r.take());
    let Some(receiver) = receiver else {
        return StatusCode::CONFLICT.into_response();
    };
    upgrade
        .max_message_size(MAX_WORKFLOW_INPUT)
        .max_frame_size(MAX_WORKFLOW_INPUT)
        .on_upgrade(move |socket| {
            surface.connected.store(true, Ordering::Relaxed);
            relay(socket, surface, receiver)
        })
        .into_response()
}
async fn relay(socket: WebSocket, surface: Arc<Surface>, mut outgoing: mpsc::Receiver<Outgoing>) {
    let (mut write, mut read) = socket.split();
    let mut stop = surface.stop.subscribe();
    let mut heartbeat = Instant::now();
    let mut rate_window = Instant::now();
    let mut count = 0u32;
    let mut byte_count = 0usize;
    let mut workflow_bytes = 0usize;
    let mut timer = tokio::time::interval(Duration::from_secs(1));
    loop {
        tokio::select! {
            biased;
            _ = wait_for_stop(&mut stop) => break,
            _ = timer.tick() => {
                if heartbeat.elapsed() > Duration::from_secs(12) { fault(&surface,"插件无响应，已隔离停止。可以重新加载；已提交的操作请先核对结果。"); break; }
            }
            message = outgoing.recv() => {
                let Some(message) = message else { break; };
                let (text, _bytes) = match message.encode(&surface.outgoing_bytes).await {
                    Ok(Some(encoded)) => encoded,
                    Ok(None) => continue,
                    Err(error) => {
                        fault(&surface, &error);
                        break;
                    }
                };
                if *surface.stop.borrow() {
                    break;
                }
                if !matches!(tokio::time::timeout(Duration::from_secs(2), write.send(Message::Text(text.into()))).await, Ok(Ok(()))) {
                    fault(&surface,"插件通信通道无响应，已停止该插件实例"); break;
                }
            }
            message = read.next() => {
                let raw = match message { Some(Ok(Message::Text(text))) => text, Some(Ok(Message::Pong(_))) => continue, _ => { fault(&surface,"插件进程或通信通道已断开，请重新加载插件"); break; } };
                if raw.len() > MAX_WORKFLOW_INPUT { fault(&surface,"插件消息超过大小限制"); break; }
                let message: Value = match serde_json::from_str(&raw) { Ok(v) => v, Err(_) => { fault(&surface,"插件消息格式无效"); break; } };
                let method = message["method"].as_str();
                if !incoming_size_allowed(method, raw.len()) { fault(&surface,"插件消息超过大小限制"); break; }
                if rate_window.elapsed() >= Duration::from_secs(1) {rate_window=Instant::now();count=0;byte_count=0;workflow_bytes=0;}
                count+=1;
                if method == Some("workflow.generate") { workflow_bytes+=raw.len(); } else { byte_count+=raw.len(); }
                if count>MAX_RATE || byte_count>16*1024*1024 || workflow_bytes>2*MAX_WORKFLOW_INPUT {
                    let operation = if count > MAX_RATE {
                        "plugin_surface_rate_limit"
                    } else {
                        "plugin_surface_input_budget"
                    };
                    let app = surface.app.clone();
                    tokio::task::spawn_blocking(move || {
                        if let Some(log) = app.try_state::<crate::diagnostics::Diagnostics>() {
                            log.outcome(operation, rate_window, false);
                        }
                    });
                    fault(&surface,"插件请求过于频繁，已停止该插件实例");
                    break;
                }
                if message["event"] == "runtime.heartbeat" { heartbeat = Instant::now(); continue; }
                if message["event"] == "runtime.status" {
                    if !matches!(message["phase"].as_str(),Some("data"|"ready"|"error")) {continue;}
                } else {
                    let Some(id)=message["id"].as_u64().filter(|id|*id>0) else {fault(&surface,"插件请求标识无效");break;};
                    let Some(method)=message["method"].as_str().filter(|s|!s.is_empty()&&s.len()<=100) else {fault(&surface,"插件请求方法无效");break;};
                    let _=method;
                    if !message["args"].is_object() {fault(&surface,"插件请求参数无效");break;}
                    let accepted=surface.pending.lock().map(|mut p|p.len()<MAX_PENDING && p.insert(id)).unwrap_or(false);
                    if !accepted {fault(&surface,"插件并发请求超过限制或请求标识重复");break;}
                }
                if surface.app.emit_to("main", &surface.event, message).is_err() {
                    fault(&surface, "主工作台通信已断开，请重新加载插件");
                    break;
                }
            }
        }
    }
}

/// Every instance gets a separate data context and origin: ephemeral WKWebKit /
/// WebKitGTK storage, and a distinct WebView2 environment on Windows.
pub(crate) fn isolated_builder(
    label: &str,
    url: tauri::Url,
    directory: std::path::PathBuf,
) -> WebviewBuilder<tauri::Wry> {
    WebviewBuilder::new(label, WebviewUrl::External(url))
        .scroll_bar_style(crate::webview_scroll_bar_style())
        // Plugins handle internal drags in the DOM. The native file handler
        // consumes drop events, including Git files dragged into staging.
        .disable_drag_drop_handler()
        .data_directory(directory)
        .incognito(true)
        .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)
}

/// Keep WebKit's backing surface alive while inactive. NSView::setHidden
/// discards it on some macOS versions, yielding a white frame on the next
/// show even when the DOM/process never changed. Park outside the window as
/// well as below the main view: covered WKWebViews can still update cursor rects.
#[cfg(target_os = "macos")]
pub(crate) fn stack_surface(app: &AppHandle, child: &Webview, visible: bool) -> Result<(), String> {
    let main = app.get_webview("main").ok_or("主工作台不可用")?;
    let child = child.clone();
    main.with_webview(move |main| {
        let main_pointer = main.inner() as usize;
        let _ = child.with_webview(move |webview| unsafe {
            use objc2_app_kit::{NSView, NSWindowOrderingMode};
            let native = &*(webview.inner() as *const NSView);
            let main = &*(main_pointer as *const NSView);
            let container = crate::editor_extensions::mac_surface::root(native);
            let root = container.as_deref().unwrap_or(native);
            if !visible {
                let mut origin = native.frame().origin;
                origin.x = -native.frame().size.width - 1.;
                native.setFrameOrigin(origin);
            }
            if let Some(parent) = root.superview() {
                parent.addSubview_positioned_relativeTo(root,
                    if visible { NSWindowOrderingMode::Above } else { NSWindowOrderingMode::Below },
                    Some(main));
            }
            let _: () = objc2::msg_send![native, setAccessibilityHidden: !visible];
        });
    }).map_err(|e| e.to_string())
}

#[cfg(target_os = "macos")]
pub(crate) fn size_parked_webview(child: &Webview, width: f64, height: f64) -> Result<(), String> {
    child.set_bounds(tauri::Rect {
        position: LogicalPosition::new(-width - 1., 0.).into(),
        size: LogicalSize::new(width, height).into(),
    }).map_err(|e| e.to_string())
}

#[cfg(target_os = "macos")]
fn round_surface(child: &Webview, radius: f64) -> Result<(), String> {
    child.with_webview(move |webview| unsafe {
        use objc2::runtime::AnyObject;
        let native = &*(webview.inner() as *const objc2_app_kit::NSView);
        native.setWantsLayer(true);
        let layer: Option<objc2::rc::Retained<AnyObject>> = objc2::msg_send![native, layer];
        if let Some(layer) = layer {
            let flipped: bool = objc2::msg_send![&*layer, isGeometryFlipped];
            let _: () = objc2::msg_send![&*layer, setCornerRadius: radius];
            // Only the two upper corners match the workbench's 16px 16px 0 0.
            let _: () = objc2::msg_send![&*layer, setMaskedCorners: if flipped { 3usize } else { 12usize }];
            let _: () = objc2::msg_send![&*layer, setMasksToBounds: true];
        }
    }).map_err(|e| e.to_string())
}

/// Native QA reads the actual WebContent PID, never a fabricated renderer ID.
/// Private WebKit diagnostics are compiled out of distributed release builds.
#[tauri::command]
pub async fn plugin_surface_diagnostic(
    app: AppHandle,
    view: Webview,
    state: State<'_, Surfaces>,
    instance: Option<String>,
) -> Result<Value, String> {
    trusted(&view)?;
    #[cfg(all(debug_assertions, target_os = "macos"))]
    {
        let target = if let Some(instance) = instance {
            app.get_webview(&entry(&state, &instance)?.label)
        } else {
            app.get_webview("main")
        }
        .ok_or("视图不存在")?;
        let (tx, rx) = tokio::sync::oneshot::channel();
        target
            .with_webview(move |webview| {
                let pid: i32 = unsafe {
                    objc2::msg_send![
                        &*(webview.inner() as *const objc2::runtime::AnyObject),
                        _webProcessIdentifier
                    ]
                };
                let _ = tx.send(pid);
            })
            .map_err(|e| e.to_string())?;
        return Ok(
            json!({"webProcessId":rx.await.map_err(|_|"进程诊断已关闭")?,"hostProcessId":std::process::id()}),
        );
    }
    #[cfg(not(all(debug_assertions, target_os = "macos")))]
    {
        let _ = (app, state, instance);
        Err("此构建不提供插件进程诊断".into())
    }
}

/// Only deferred managed installations can be hydrated, after checking the
/// current enabled catalog and unchanged permission manifest.
#[tauri::command]
pub async fn plugin_surface_assets(
    view: Webview,
    state: State<'_, crate::Hub>,
    plugin_id: String,
) -> Result<Value, String> {
    trusted(&view)?;
    let file = state.file.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let data = crate::plugin_authorization::read(&file)?;
        let plugin = data["plugins"]
            .as_array()
            .and_then(|ps| {
                ps.iter()
                    .find(|p| p["id"] == plugin_id && p["enabled"] == true)
            })
            .ok_or("插件未启用")?;
        if plugin_id.is_empty()
            || plugin_id == "."
            || plugin_id == ".."
            || !plugin_id
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '.')
        {
            return Err("插件 ID 无效".into());
        }
        let dir = file
            .parent()
            .ok_or("应用目录不存在")?
            .join("plugins")
            .join(&plugin_id);
        let loaded = crate::storage::load_plugin(&dir.to_string_lossy())?;
        if loaded["id"] != plugin_id || loaded["manifest"] != plugin["manifest"] {
            return Err("插件安装版本已变化，请重新安装或刷新客户端后打开".into());
        }
        Ok(json!({"script":loaded["script"],"panelHtml":loaded["panelHtml"]}))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn plugin_surface_open(
    app: AppHandle,
    view: Webview,
    state: State<'_, Surfaces>,
    instance: String,
    document: String,
    bounds: Bounds,
) -> Result<(), String> {
    trusted(&view)?;
    let generation = state
        .0
        .lock()
        .map_err(|_| "插件运行时锁不可用")?
        .generation;
    bounds.validate()?;
    let uuid = uuid::Uuid::parse_str(&instance).map_err(|_| "插件实例标识无效")?;
    if document.len() > 12 * 1024 * 1024 {
        return Err("插件文档超过限制".into());
    }
    let directory = app
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("plugin-webviews")
        .join(uuid.to_string());
    let download_root = app.path().download_dir().map_err(|e| e.to_string())?;
    let label = format!("plugin-{uuid}");
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| e.to_string())?;
    let origin = format!(
        "http://{}",
        listener.local_addr().map_err(|e| e.to_string())?
    );
    let secret = uuid::Uuid::new_v4().simple().to_string();
    let url = format!("{origin}/{secret}");
    let html = include_str!("plugin-surface.html")
        .replace(
            "__SOCKET__",
            &format!(
                "ws://{}/{secret}/channel",
                listener.local_addr().map_err(|e| e.to_string())?
            ),
        )
        .replace(
            "__DOCUMENT__",
            &json!(document).to_string().replace('<', "\\u003c"),
        );
    let (sender, receiver) = mpsc::channel(64);
    let (stop, _) = watch::channel(false);
    let surface = Arc::new(Surface {
        label: label.clone(),
        event: format!("plugin-surface-{uuid}"),
        origin,
        document: Bytes::from(html),
        sender,
        receiver: Mutex::new(Some(receiver)),
        outgoing_bytes: Arc::new(Semaphore::new(MAX_OUTGOING_BYTES)),
        stop,
        pending: Mutex::new(HashSet::new()),
        app: app.clone(),
        connected: AtomicBool::new(false),
        layout: Mutex::new(AppliedLayout { bounds: bounds.clone(), zoom: 1., visible: false, radius: 0., presented: false, revision: 0, passthrough: false }),
    });
    {
        let mut registry = state.0.lock().map_err(|_| "插件运行时锁不可用")?;
        if registry.generation != generation {
            return Err("主工作台已重新加载".into());
        }
        if registry.entries.len() >= 32 || registry.entries.contains_key(&instance) {
            return Err("插件运行实例已存在或数量超过限制".into());
        }
        registry.entries.insert(instance.clone(), surface.clone());
    }
    let route = Router::new()
        .route(
            &format!("/{secret}"),
            get(|HttpState(s): HttpState<Arc<Surface>>| async move {
                (
                    [(axum::http::header::CACHE_CONTROL, "no-store")],
                    Html(s.document.clone()),
                )
            }),
        )
        .route(&format!("/{secret}/channel"), get(socket))
        .with_state(surface.clone());
    let mut stopped = surface.stop.subscribe();
    tauri::async_runtime::spawn(async move {
        let _ = axum::serve(listener, route)
            .with_graceful_shutdown(async move { wait_for_stop(&mut stopped).await })
            .await;
    });
    let watch_surface = surface.clone();
    tauri::async_runtime::spawn(async move {
        let mut stop = watch_surface.stop.subscribe();
        tokio::select! {
            _ = wait_for_stop(&mut stop) => {},
            _ = tokio::time::sleep(Duration::from_secs(15)) => {
                if !watch_surface.connected.load(Ordering::Relaxed) {
                    fault(&watch_surface, "插件启动超时，已停止该实例");
                }
            }
        }
    });
    let (tx, rx) = tokio::sync::oneshot::channel();
    let ui_app = app.clone();
    let ui_url = url.clone();
    let ui_surface = surface.clone();
    let scheduled = app.run_on_main_thread(move || {
        let result = (|| {
            if *ui_surface.stop.borrow() {
                return Err("插件运行时已关闭".into());
            }
            let allowed = ui_url.clone();
            let builder = isolated_builder(
                &label,
                ui_url.parse().map_err(|_| "插件地址无效")?,
                directory,
            )
            .on_navigation(move |url| {
                url.as_str() == allowed || matches!(url.as_str(), "about:blank" | "about:srcdoc")
            })
            .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
            .on_download(move |_, event| {
                if let tauri::webview::DownloadEvent::Requested { url, destination } = event {
                    if !matches!(url.scheme(), "blob" | "data") {
                        return false;
                    }
                    let name = destination
                        .file_name()
                        .unwrap_or(std::ffi::OsStr::new("export"))
                        .to_string_lossy();
                    *destination = download_root
                        .join(format!("lumo-{}-{name}", uuid::Uuid::new_v4().simple()));
                }
                true
            });
            let child = ui_app
                .get_window("main")
                .ok_or("主窗口不可用")?
                .add_child(
                    builder,
                    LogicalPosition::new(bounds.x, bounds.y),
                    LogicalSize::new(bounds.width.max(1.), bounds.height.max(1.)),
                )
                .map_err(|e| e.to_string())?;
            #[cfg(target_os = "macos")]
            stack_surface(&ui_app, &child, false)?;
            #[cfg(not(target_os = "macos"))]
            child.hide().map_err(|e| e.to_string())?;
            Ok::<(), String>(())
        })();
        let _ = tx.send(result);
    });
    let result = match scheduled {
        Ok(()) => rx.await.unwrap_or_else(|_| Err("创建插件进程中断".into())),
        Err(error) => Err(error.to_string()),
    };
    if result.is_err() {
        if let Ok(mut registry) = state.0.lock() {
            registry.entries.retain(|_, entry| !Arc::ptr_eq(entry, &surface));
        }
        let _ = close(&surface);
    }
    result
}
#[tauri::command]
pub fn plugin_surface_send(
    view: Webview,
    state: State<'_, Surfaces>,
    instance: String,
    message: Value,
) -> Result<(), String> {
    trusted(&view)?;
    let surface = entry(&state, &instance)?;
    if *surface.stop.borrow() {
        return Err("插件进程已停止".into());
    }
    if let Some(id) = message["id"].as_u64() {
        surface
            .pending
            .lock()
            .map_err(|_| "插件请求锁不可用")?
            .remove(&id);
    }
    let outgoing = Outgoing::new(message, &surface.outgoing_bytes).inspect_err(|_| {
        fault(&surface, "插件接收消息过慢，已停止该实例");
    })?.ok_or("插件事件超过通道大小限制")?;
    surface.sender.try_send(outgoing).map_err(|_| {
        fault(&surface, "插件接收消息过慢，已停止该实例");
        "插件接收队列已满".into()
    })
}
#[tauri::command]
pub async fn plugin_surface_snapshot(
    app: AppHandle,
    view: Webview,
    state: State<'_, Surfaces>,
    instance: String,
    mirror: Option<bool>,
    snapshot_width: Option<f64>,
) -> Result<Option<String>, String> {
    trusted(&view)?;
    let surface = entry(&state, &instance)?;
    let child = app.get_webview(&surface.label).ok_or("插件视图已关闭")?;
    snapshot_webview(child, mirror.unwrap_or_default().then_some(snapshot_width.unwrap_or(640.))).await
}

#[cfg(target_os = "macos")]
fn snapshot_png(bitmap: &objc2_app_kit::NSBitmapImageRep) -> Option<String> {
    use base64::Engine;
    use objc2_app_kit::NSBitmapImageFileType;
    use objc2_foundation::NSDictionary;

    let png = unsafe {
        bitmap.representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::new())
    }?;
    let bytes = unsafe { png.as_bytes_unchecked() };
    if bytes.is_empty() || bytes.len() > 16 * 1024 * 1024 {
        return None;
    }
    Some(format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(bytes)
    ))
}

/// Capture actual viewport pixels without resizing or changing page zoom.
pub(crate) async fn snapshot_webview(child: Webview, width: Option<f64>) -> Result<Option<String>, String> {
    #[cfg(target_os = "macos")]
    {
        use objc2::{AnyThread, rc::autoreleasepool};
        use objc2_app_kit::{NSBitmapImageRep, NSImage, NSView};

        let (tx, rx) = tokio::sync::oneshot::channel();
        child.with_webview(move |webview| {
            use objc2::{runtime::AnyObject, rc::Retained};
            let native = unsafe { &*(webview.inner() as *const NSView) };
            let size = native.bounds().size;
            if size.width < 1. || size.height < 1. {
                let _ = tx.send(None);
                return;
            }
            let sender = Mutex::new(Some(tx));
            let callback = block2::RcBlock::new(move |image: *mut NSImage, _error: *mut AnyObject| {
                // Only the retained, immutable Core Graphics image crosses to the worker.
                let pixels = unsafe { image.as_ref() }.and_then(|image| unsafe {
                    image.CGImageForProposedRect_context_hints(std::ptr::null_mut(), None, None)
                });
                if let Some(tx) = sender.lock().ok().and_then(|mut sender| sender.take()) {
                    let _ = tx.send(pixels);
                }
            });
            unsafe {
                let config: Option<Retained<AnyObject>> = width.map(|width| {
                    // WebKit scales both axes to this width. Upscaling a narrow
                    // transition frame can block the page on a huge bitmap.
                    let width = width.clamp(1., size.width);
                    let config: Retained<AnyObject> = objc2::msg_send![objc2::class!(WKSnapshotConfiguration), new];
                    let points: Retained<AnyObject> = objc2::msg_send![objc2::class!(NSNumber), numberWithDouble: width];
                    let _: () = objc2::msg_send![&*config, setSnapshotWidth: &*points];
                    config
                });
                let config = config.as_deref().map_or(std::ptr::null(), std::ptr::from_ref);
                let _: () = objc2::msg_send![native, takeSnapshotWithConfiguration: config, completionHandler: &*callback];
            }
        }).map_err(|e| e.to_string())?;
        let pixels = tokio::time::timeout(Duration::from_secs(2), rx).await
            .map_err(|_| "插件画面快照超时")?
            .map_err(|_| "插件画面快照已中断")?;
        let Some(pixels) = pixels else { return Ok(None); };
        return tauri::async_runtime::spawn_blocking(move || {
            autoreleasepool(|_| {
                let bitmap = NSBitmapImageRep::initWithCGImage(NSBitmapImageRep::alloc(), &pixels);
                snapshot_png(&bitmap)
            })
        }).await.map_err(|error| error.to_string());
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (child, width);
        Ok(None)
    }
}
#[tauri::command]
pub async fn plugin_surface_layout(
    app: AppHandle,
    view: Webview,
    state: State<'_, Surfaces>,
    instance: String,
    bounds: Bounds,
    visible: bool,
    zoom: f64,
    radius: Option<f64>,
    passthrough: Option<bool>,
    mirror: Option<bool>,
) -> Result<(), String> {
    trusted(&view)?;
    bounds.validate()?;
    let surface = entry(&state, &instance)?;
    let presenting = surface.clone();
    let (tx, rx) = tokio::sync::oneshot::channel();
    let handle = app.clone();
    #[cfg(not(target_os = "macos"))]
    let _ = mirror;
    // Geometry, zoom and visibility must be applied in one UI turn. Separate
    // queued native commands exposed intermediate sizes and forced WebKit to
    // rebuild its backing surface even when only switching a retained page.
    app.run_on_main_thread(move || {
        let result = (|| {
            let child = handle.get_webview(&surface.label).ok_or("插件视图已关闭")?;
            let mut previous = surface.layout.lock().map_err(|_| "插件布局锁不可用")?;
            previous.revision += 1;
            let visible = visible && bounds.width > 0. && bounds.height > 0.;
            if visible {
                let passthrough = passthrough.unwrap_or(false);
                let input_changed = !previous.visible || previous.bounds != bounds || previous.passthrough != passthrough;
                previous.passthrough = passthrough;
                let radius = radius.filter(|r| r.is_finite()).unwrap_or(0.).clamp(0., 100.);
                if previous.radius != radius {
                    #[cfg(target_os = "macos")]
                    round_surface(&child, radius)?;
                    previous.radius = radius;
                }
                if !previous.visible || previous.bounds != bounds {
                    child.set_bounds(tauri::Rect {
                        position: LogicalPosition::new(bounds.x, bounds.y).into(),
                        size: LogicalSize::new(bounds.width, bounds.height).into(),
                    }).map_err(|e| e.to_string())?;
                    previous.bounds = bounds.clone();
                }
                #[cfg(target_os = "macos")]
                if input_changed {
                    // Resize the live page while its input passes through to
                    // the workbench's captured pointer and drag shield.
                    crate::editor_extensions::mac_surface::plugin_layout(&child, bounds.width, bounds.height, passthrough)?;
                }
                #[cfg(not(target_os = "macos"))]
                let _ = input_changed;
                let zoom = if zoom.is_finite() { zoom.clamp(0.1, 4.) } else { 1. };
                if (previous.zoom - zoom).abs() > 0.0001 {
                    child.set_zoom(zoom).map_err(|e| e.to_string())?;
                    previous.zoom = zoom;
                }
                if !previous.presented {
                    #[cfg(not(target_os = "macos"))]
                    child.show().map_err(|e| e.to_string())?;
                }
            } else {
                #[cfg(target_os = "macos")]
                if mirror.unwrap_or_default() && bounds.width >= 1. && bounds.height >= 1. {
                    if previous.bounds != bounds {
                        size_parked_webview(&child, bounds.width, bounds.height)?;
                        previous.bounds = bounds.clone();
                    }
                    if previous.zoom != 1. {
                        child.set_zoom(1.).map_err(|e| e.to_string())?;
                        previous.zoom = 1.;
                    }
                }
                if previous.visible {
                    #[cfg(target_os = "macos")]
                    stack_surface(&handle, &child, false)?;
                    #[cfg(not(target_os = "macos"))]
                    child.hide().map_err(|e| e.to_string())?;
                    previous.presented = false;
                }
            }
            previous.visible = visible;
            #[cfg(target_os = "macos")]
            if visible && !previous.presented { return Ok(Some((child, previous.revision))); }
            #[cfg(not(target_os = "macos"))]
            { previous.presented = visible; }
            Ok::<Option<(Webview, u64)>, String>(None)
        })();
        let _ = tx.send(result);
    }).map_err(|e| e.to_string())?;
    if let Some((child, revision)) = rx.await.map_err(|_| "插件布局更新已中断")?? {
        // Flush the restored WebKit viewport while the previous bitmap still
        // covers it. Promoting a relocated view before its first paint flashes white.
        let _ = snapshot_webview(child.clone(), Some(1.)).await;
        let (tx, rx) = tokio::sync::oneshot::channel();
        let handle = app.clone();
        app.run_on_main_thread(move || {
            let result = (|| {
                let mut layout = presenting.layout.lock().map_err(|_| "插件布局锁不可用")?;
                if layout.revision != revision || !layout.visible { return Ok(()); }
                #[cfg(target_os = "macos")]
                stack_surface(&handle, &child, true)?;
                layout.presented = true;
                Ok::<(), String>(())
            })();
            let _ = tx.send(result);
        }).map_err(|e| e.to_string())?;
        rx.await.map_err(|_| "插件显示已中断")??;
    }
    Ok(())
}
#[tauri::command]
pub fn plugin_surface_close(
    view: Webview,
    state: State<'_, Surfaces>,
    instance: String,
) -> Result<(), String> {
    trusted(&view)?;
    let surface = state
        .0
        .lock()
        .map_err(|_| "插件运行时锁不可用")?
        .entries
        .remove(&instance);
    if let Some(surface) = surface {
        close(&surface)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_workflow_generation_accepts_the_conversation_attachment_budget() {
        let attachment_envelope = (50 * 1024 * 1024usize + 2) / 3 * 4 + 1024 * 1024;
        assert!(incoming_size_allowed(Some("workflow.generate"), attachment_envelope));
        for method in [None, Some("storage.set"), Some("editor.assist"), Some("workflow.save")] {
            assert!(incoming_size_allowed(method, MAX_MESSAGE));
            assert!(!incoming_size_allowed(method, MAX_MESSAGE + 1));
        }
        assert!(!incoming_size_allowed(Some("workflow.generate"), MAX_WORKFLOW_INPUT + 1));
    }

    #[tokio::test]
    async fn response_budget_covers_queued_and_serialized_messages_until_released() {
        let value = Value::String("\n".repeat(128));
        let capacity = 300;
        let budget = Arc::new(Semaphore::new(capacity));
        let first = Outgoing::new(value.clone(), &budget).unwrap().unwrap();
        assert!(Outgoing::new(value.clone(), &budget).is_err());
        let (text, bytes) = first.encode(&budget).await.unwrap().unwrap();
        assert_eq!(text, value.to_string());
        assert_eq!(budget.available_permits(), capacity - text.len());
        drop(bytes);
        assert_eq!(budget.available_permits(), capacity);
    }

    #[tokio::test]
    async fn fifo_responses_keep_order_and_report_wire_limit() {
        let budget = Arc::new(Semaphore::new(MAX_OUTGOING_BYTES));
        let (sender, mut receiver) = mpsc::channel(3);
        let large = json!({"id":1,"result":"text".repeat(MAX_MESSAGE / 4)});
        let following = json!({"event":"editor.delta","detail":{"sequence":2}});
        for message in [large, following.clone()] {
            sender.try_send(Outgoing::new(message, &budget).unwrap().unwrap()).ok().unwrap();
        }
        let (first, _) = receiver.recv().await.unwrap().encode(&budget).await.unwrap().unwrap();
        let first: Value = serde_json::from_str(&first).unwrap();
        assert_eq!(first["id"], 1);
        assert!(first["error"].is_string());
        let (second, _) = receiver.recv().await.unwrap().encode(&budget).await.unwrap().unwrap();
        assert_eq!(second, following.to_string());

        let oversized = json!({"id":3,"result":"data".repeat(MAX_OUTGOING_BYTES / 4)});
        let (third, _) = Outgoing::new(oversized, &budget).unwrap().unwrap()
            .encode(&budget).await.unwrap().unwrap();
        assert_eq!(third, oversized_response(3).to_string());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn snapshot_png_round_trips_pixels_across_threads() {
        use base64::Engine;
        use objc2::{rc::autoreleasepool, AnyThread};
        use objc2_app_kit::NSBitmapImageRep;
        use objc2_foundation::NSData;

        let pixels = image::RgbaImage::from_pixel(2, 3, image::Rgba([250, 20, 5, 255]));
        let mut buffer = std::io::Cursor::new(Vec::new());
        pixels.write_to(&mut buffer, image::ImageFormat::Png).unwrap();
        let source = NSData::with_bytes(buffer.get_ref());
        let bitmap = NSBitmapImageRep::imageRepWithData(&source).unwrap();
        let cg_image = bitmap.CGImage().unwrap();
        drop(bitmap);
        let snapshot = std::thread::spawn(move || {
            autoreleasepool(|_| {
                let bitmap = NSBitmapImageRep::initWithCGImage(NSBitmapImageRep::alloc(), &cg_image);
                snapshot_png(&bitmap).unwrap()
            })
        }).join().unwrap();
        let encoded = snapshot.strip_prefix("data:image/png;base64,").unwrap();
        let bytes = base64::engine::general_purpose::STANDARD.decode(encoded).unwrap();
        let decoded = image::load_from_memory_with_format(&bytes, image::ImageFormat::Png).unwrap();
        assert_eq!(decoded.to_rgba8(), pixels);
    }
}
