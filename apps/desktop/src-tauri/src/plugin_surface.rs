//! Out-of-process plugin UI. A separate native webview/data context owns each
//! sandbox, while a bounded, per-instance loopback socket carries only RPC data.
//! Plugin code is never evaluated by the main workbench webview.
use axum::{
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
use tokio::sync::{mpsc, watch};

const MAX_MESSAGE: usize = 9 * 1024 * 1024;
const MAX_PENDING: usize = 16;
const MAX_RATE: u32 = 64;
#[derive(Default)]
pub struct Surfaces(Mutex<HashMap<String, Arc<Surface>>>);
struct Surface {
    label: String,
    event: String,
    origin: String,
    document: String,
    sender: mpsc::Sender<String>,
    receiver: Mutex<Option<mpsc::Receiver<String>>>,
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
}
impl Drop for Surface {
    fn drop(&mut self) {
        let _ = self.stop.send(true);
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
        .get(id)
        .cloned()
        .ok_or("插件运行时已关闭".into())
}
fn fault(surface: &Surface, error: &str) {
    let _ = surface.app.emit_to(
        "main",
        &surface.event,
        json!({"event":"runtime.status","phase":"error","error":error}),
    );
    let _ = surface.stop.send(true);
    if let Some(view) = surface.app.get_webview(&surface.label) {
        let _ = view.close();
    }
}
async fn socket(
    upgrade: WebSocketUpgrade,
    headers: HeaderMap,
    HttpState(surface): HttpState<Arc<Surface>>,
) -> impl IntoResponse {
    if headers.get("origin").and_then(|v| v.to_str().ok()) != Some(surface.origin.as_str()) {
        return StatusCode::FORBIDDEN.into_response();
    }
    surface.connected.store(true, Ordering::Relaxed);
    let receiver = surface.receiver.lock().ok().and_then(|mut r| r.take());
    let Some(receiver) = receiver else {
        return StatusCode::CONFLICT.into_response();
    };
    upgrade
        .max_message_size(MAX_MESSAGE)
        .max_frame_size(MAX_MESSAGE)
        .on_upgrade(move |socket| relay(socket, surface, receiver))
        .into_response()
}
async fn relay(socket: WebSocket, surface: Arc<Surface>, mut outgoing: mpsc::Receiver<String>) {
    let (mut write, mut read) = socket.split();
    let mut stop = surface.stop.subscribe();
    let mut heartbeat = Instant::now();
    let mut rate_window = Instant::now();
    let mut count = 0u32;
    let mut byte_count = 0usize;
    let mut timer = tokio::time::interval(Duration::from_secs(1));
    loop {
        tokio::select! {
            biased;
            _ = stop.changed() => break,
            _ = timer.tick() => {
                if heartbeat.elapsed() > Duration::from_secs(12) { fault(&surface,"插件无响应，已隔离停止。可以重新加载；已提交的操作请先核对结果。"); break; }
            }
            message = outgoing.recv() => {
                let Some(message) = message else { break; };
                if !matches!(tokio::time::timeout(Duration::from_secs(2), write.send(Message::Text(message.into()))).await, Ok(Ok(()))) {
                    fault(&surface,"插件通信通道无响应，已停止该插件实例"); break;
                }
            }
            message = read.next() => {
                let raw = match message { Some(Ok(Message::Text(text))) => text, Some(Ok(Message::Pong(_))) => continue, _ => { fault(&surface,"插件进程或通信通道已断开，请重新加载插件"); break; } };
                if raw.len() > MAX_MESSAGE { fault(&surface,"插件消息超过大小限制"); break; }
                if rate_window.elapsed() >= Duration::from_secs(1) {rate_window=Instant::now();count=0;byte_count=0;}
                count+=1;byte_count+=raw.len();
                if count>MAX_RATE || byte_count>16*1024*1024 { fault(&surface,"插件请求过于频繁，已停止该插件实例"); break; }
                let message: Value = match serde_json::from_str(&raw) { Ok(v) => v, Err(_) => { fault(&surface,"插件消息格式无效"); break; } };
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
                if surface.app.emit_to("main", &surface.event, message).is_err() {break;}
            }
        }
    }
}

/// Every instance gets a separate data context and origin: ephemeral WKWebKit /
/// WebKitGTK storage, and a distinct WebView2 environment on Windows.
fn isolated_builder(
    label: &str,
    url: tauri::Url,
    directory: std::path::PathBuf,
) -> WebviewBuilder<tauri::Wry> {
    WebviewBuilder::new(label, WebviewUrl::External(url))
        .data_directory(directory)
        .incognito(true)
        .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)
}

/// Keep WebKit's backing surface alive while inactive. NSView::setHidden
/// discards it on some macOS versions, yielding a white frame on the next
/// show even when the DOM/process never changed. Park behind the opaque main
/// workbench instead; it covers input and portal overlays as well as pixels.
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
            if let Some(parent) = native.superview() {
                parent.addSubview_positioned_relativeTo(native,
                    if visible { NSWindowOrderingMode::Above } else { NSWindowOrderingMode::Below },
                    Some(main));
            }
            let _: () = objc2::msg_send![native, setAccessibilityHidden: !visible];
        });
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
        document: html,
        sender,
        receiver: Mutex::new(Some(receiver)),
        stop,
        pending: Mutex::new(HashSet::new()),
        app: app.clone(),
        connected: AtomicBool::new(false),
        layout: Mutex::new(AppliedLayout { bounds: bounds.clone(), zoom: 1., visible: false, radius: 0. }),
    });
    {
        let mut entries = state.0.lock().map_err(|_| "插件运行时锁不可用")?;
        if entries.len() >= 32 || entries.contains_key(&instance) {
            return Err("插件运行实例已存在或数量超过限制".into());
        }
        entries.insert(instance.clone(), surface.clone());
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
            .with_graceful_shutdown(async move {
                let _ = stopped.changed().await;
            })
            .await;
    });
    let watch_surface = surface.clone();
    tauri::async_runtime::spawn(async move {
        let mut stop = watch_surface.stop.subscribe();
        tokio::select! { _=stop.changed()=>{}, _=tokio::time::sleep(Duration::from_secs(15))=>{if !watch_surface.connected.load(Ordering::Relaxed){fault(&watch_surface,"插件启动超时，已停止该实例");}} }
    });
    let (tx, rx) = tokio::sync::oneshot::channel();
    let ui_app = app.clone();
    let ui_url = url.clone();
    let scheduled = app.run_on_main_thread(move || {
        let result = (|| {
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
        if let Ok(mut entries) = state.0.lock() {
            entries.remove(&instance);
        }
        let _ = surface.stop.send(true);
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
    let mut text = message.to_string();
    if text.len() > MAX_MESSAGE {
        if let Some(id)=message["id"].as_u64() {
            text=json!({"id":id,"error":"插件响应超过通道大小限制，请分页或缩小读取范围"}).to_string();
        } else {return Err("插件事件超过通道大小限制".into());}
    }
    surface.sender.try_send(text).map_err(|_| {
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
) -> Result<Option<String>, String> {
    trusted(&view)?;
    let surface = entry(&state, &instance)?;
    let child = app.get_webview(&surface.label).ok_or("插件视图已关闭")?;
    snapshot_webview(child, None).await
}

/// Capture actual viewport pixels without resizing or changing page zoom.
pub(crate) async fn snapshot_webview(child: Webview, width: Option<f64>) -> Result<Option<String>, String> {
    #[cfg(target_os = "macos")]
    {
        let (tx, rx) = tokio::sync::oneshot::channel();
        child.with_webview(move |webview| {
            use base64::Engine;
            use objc2::{runtime::AnyObject, rc::Retained};
            let sender = Mutex::new(Some(tx));
            let callback = block2::RcBlock::new(move |image: *mut AnyObject, _error: *mut AnyObject| {
                let result = (|| unsafe {
                    if image.is_null() { return None; }
                    let tiff: Option<Retained<AnyObject>> = objc2::msg_send![image, TIFFRepresentation];
                    let bitmap: Option<Retained<AnyObject>> = objc2::msg_send![objc2::class!(NSBitmapImageRep), imageRepWithData: &*tiff?];
                    let properties: Retained<AnyObject> = objc2::msg_send![objc2::class!(NSDictionary), dictionary];
                    let png: Option<Retained<AnyObject>> = objc2::msg_send![&*bitmap?, representationUsingType: 4usize, properties: &*properties];
                    let png = png?;
                    let length: usize = objc2::msg_send![&*png, length];
                    if length == 0 || length > 16 * 1024 * 1024 { return None; }
                    let bytes: *const u8 = objc2::msg_send![&*png, bytes];
                    if bytes.is_null() { return None; }
                    Some(format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(std::slice::from_raw_parts(bytes, length))))
                })();
                if let Some(tx) = sender.lock().ok().and_then(|mut sender| sender.take()) {
                    let _ = tx.send(result);
                }
            });
            unsafe {
                let native = &*(webview.inner() as *const AnyObject);
                let config: Option<Retained<AnyObject>> = width.map(|width| {
                    let config: Retained<AnyObject> = objc2::msg_send![objc2::class!(WKSnapshotConfiguration), new];
                    let points: Retained<AnyObject> = objc2::msg_send![objc2::class!(NSNumber), numberWithDouble: width];
                    let _: () = objc2::msg_send![&*config, setSnapshotWidth: &*points];
                    config
                });
                let config = config.as_deref().map_or(std::ptr::null(), std::ptr::from_ref);
                let _: () = objc2::msg_send![native, takeSnapshotWithConfiguration: config, completionHandler: &*callback];
            }
        }).map_err(|e| e.to_string())?;
        return tokio::time::timeout(Duration::from_secs(2), rx).await
            .map_err(|_| "插件画面快照超时")?
            .map_err(|_| "插件画面快照已中断".into());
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
) -> Result<(), String> {
    trusted(&view)?;
    bounds.validate()?;
    let surface = entry(&state, &instance)?;
    let (tx, rx) = tokio::sync::oneshot::channel();
    let handle = app.clone();
    // Geometry, zoom and visibility must be applied in one UI turn. Separate
    // queued native commands exposed intermediate sizes and forced WebKit to
    // rebuild its backing surface even when only switching a retained page.
    app.run_on_main_thread(move || {
        let result = (|| {
            let child = handle.get_webview(&surface.label).ok_or("插件视图已关闭")?;
            let mut previous = surface.layout.lock().map_err(|_| "插件布局锁不可用")?;
            let visible = visible && bounds.width > 0. && bounds.height > 0.;
            if visible {
                let radius = radius.filter(|r| r.is_finite()).unwrap_or(0.).clamp(0., 100.);
                if previous.radius != radius {
                    #[cfg(target_os = "macos")]
                    round_surface(&child, radius)?;
                    previous.radius = radius;
                }
                if previous.bounds != bounds {
                    child.set_bounds(tauri::Rect {
                        position: LogicalPosition::new(bounds.x, bounds.y).into(),
                        size: LogicalSize::new(bounds.width, bounds.height).into(),
                    }).map_err(|e| e.to_string())?;
                    previous.bounds = bounds;
                }
                let zoom = if zoom.is_finite() { zoom.clamp(0.1, 4.) } else { 1. };
                if (previous.zoom - zoom).abs() > 0.0001 {
                    child.set_zoom(zoom).map_err(|e| e.to_string())?;
                    previous.zoom = zoom;
                }
                if !previous.visible {
                    #[cfg(not(target_os = "macos"))]
                    child.show().map_err(|e| e.to_string())?;
                    #[cfg(target_os = "macos")]
                    stack_surface(&handle, &child, true)?;
                }
            } else if previous.visible {
                #[cfg(target_os = "macos")]
                stack_surface(&handle, &child, false)?;
                #[cfg(not(target_os = "macos"))]
                child.hide().map_err(|e| e.to_string())?;
            }
            previous.visible = visible;
            Ok::<(), String>(())
        })();
        let _ = tx.send(result);
    }).map_err(|e| e.to_string())?;
    rx.await.map_err(|_| "插件布局更新已中断")?
}
#[tauri::command]
pub fn plugin_surface_close(
    app: AppHandle,
    view: Webview,
    state: State<'_, Surfaces>,
    instance: String,
) -> Result<(), String> {
    trusted(&view)?;
    let surface = state
        .0
        .lock()
        .map_err(|_| "插件运行时锁不可用")?
        .remove(&instance);
    if let Some(surface) = surface {
        let _ = surface.stop.send(true);
        if let Some(child) = app.get_webview(&surface.label) {
            child.close().map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}
