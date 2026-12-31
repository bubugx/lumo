use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex, OnceLock,
    },
    time::{Duration, Instant},
};
use tauri::{
    webview::{DownloadEvent, NewWindowResponse, PageLoadEvent, WebviewBuilder},
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, WebviewUrl,
};
use tauri_plugin_opener::OpenerExt;
static MIRRORS: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
static VIEWPORTS: OnceLock<Mutex<HashMap<String, f64>>> = OnceLock::new();
fn viewports() -> &'static Mutex<HashMap<String, f64>> {
    VIEWPORTS.get_or_init(Default::default)
}
fn mirrors() -> &'static Mutex<HashSet<String>> {
    MIRRORS.get_or_init(Default::default)
}
#[derive(Deserialize, Serialize)]
pub struct PickerTheme {
    scheme: String,
    colors: HashMap<String, String>,
}
static PICKING: OnceLock<Mutex<HashMap<String, Option<PickerTheme>>>> = OnceLock::new();
const NAVIGATION_TIMEOUT: Duration = Duration::from_secs(15);

enum NavigationStatus {
    Loading {
        started: Instant,
        cancel_timeout: Option<tokio::sync::oneshot::Sender<()>>,
        fragment: bool,
    },
    Ready,
    Failed(String),
}

struct Navigation {
    attempt: u64,
    requested: String,
    current: String,
    status: NavigationStatus,
}

impl Navigation {
    fn new(url: &str, previous: Option<&Self>) -> Self {
        static NEXT_ATTEMPT: AtomicU64 = AtomicU64::new(1);
        let fragment = previous.is_some_and(|page| {
            matches!(page.status, NavigationStatus::Ready)
                && page.current != url
                && url.contains('#')
                && page.current.split('#').next() == url.split('#').next()
        });
        Self {
            attempt: NEXT_ATTEMPT.fetch_add(1, Ordering::Relaxed),
            requested: url.into(),
            current: url.into(),
            status: NavigationStatus::Loading {
                started: Instant::now(),
                cancel_timeout: None,
                fragment,
            },
        }
    }

    fn needs_navigation(&self, url: &str) -> bool {
        match &self.status {
            NavigationStatus::Loading { started, .. } => {
                (self.requested != url && self.current != url)
                    || started.elapsed() >= NAVIGATION_TIMEOUT
            }
            NavigationStatus::Ready => self.current != url,
            NavigationStatus::Failed(_) => true,
        }
    }

    fn page_load(&mut self, url: &str, finished: bool) -> bool {
        let started = !finished && !matches!(self.status, NavigationStatus::Loading { .. });
        if started {
            *self = Self::new(url, None);
        }
        self.current = url.into();
        if finished {
            self.status = NavigationStatus::Ready;
        }
        started
    }

    fn sync(&mut self, url: &str, complete: bool, restored: bool) -> bool {
        match self.status {
            NavigationStatus::Failed(_) => return false,
            NavigationStatus::Loading { fragment, .. } => {
                if self.current != url || (complete && !restored && !fragment) {
                    return false;
                }
                if complete {
                    self.status = NavigationStatus::Ready;
                }
            }
            NavigationStatus::Ready => {}
        }
        self.current = url.into();
        true
    }

    fn open_result(
        &self,
        requested: &str,
        ignored_attempt: Option<u64>,
    ) -> Option<Result<(), String>> {
        if ignored_attempt == Some(self.attempt)
            || (self.requested != requested && self.current != requested)
        {
            return None;
        }
        self.result()
    }

    fn result(&self) -> Option<Result<(), String>> {
        match &self.status {
            NavigationStatus::Loading { .. } => None,
            NavigationStatus::Ready => Some(Ok(())),
            NavigationStatus::Failed(error) => Some(Err(error.clone())),
        }
    }
}

fn navigations() -> std::sync::MutexGuard<'static, HashMap<String, Navigation>> {
    static NAVIGATIONS: OnceLock<Mutex<HashMap<String, Navigation>>> = OnceLock::new();
    NAVIGATIONS
        .get_or_init(Default::default)
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

pub(crate) fn browser_agent_previous_attempt(tab: &str, requested: &str) -> Option<u64> {
    let requested = http_url(requested).ok()?;
    let id = label(Some(tab)).ok()?;
    let entries = navigations();
    let entry = entries.get(&id)?;
    entry
        .needs_navigation(requested.as_str())
        .then_some(entry.attempt)
}

pub(crate) fn browser_agent_open_result(
    tab: &str,
    requested: &str,
    ignored_attempt: Option<u64>,
) -> Option<Result<(), String>> {
    let requested = http_url(requested).ok()?;
    let id = label(Some(tab)).ok()?;
    navigations()
        .get(&id)?
        .open_result(requested.as_str(), ignored_attempt)
}
fn picking() -> &'static Mutex<HashMap<String, Option<PickerTheme>>> {
    PICKING.get_or_init(Default::default)
}
pub fn label(tab: Option<&str>) -> Result<String, String> {
    match tab {
        None => Ok("workspace-browser".into()),
        Some(id)
            if !id.is_empty()
                && id.len() <= 80
                && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') =>
        {
            Ok(format!("browser-{id}"))
        }
        _ => Err("浏览器标签标识无效".into()),
    }
}

pub(crate) fn hide_workspace_browsers(app: &AppHandle) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        for (label, view) in handle.webviews() {
            if view.window().label() == "main"
                && (label == "workspace-browser" || label.starts_with("browser-"))
            {
                let _ = view.hide();
            }
        }
    });
}

async fn on_main_thread(
    app: AppHandle,
    operation: impl FnOnce(&AppHandle) -> Result<(), String> + Send + 'static,
) -> Result<(), String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let _ = tx.send(operation(&handle));
    }).map_err(|e| e.to_string())?;
    rx.await.map_err(|_| "浏览器主窗口已关闭")?
}

fn event(app: &AppHandle, name: &str, tab: &Option<String>, mut data: Value) {
    data["tabId"] = json!(tab);
    let _ = app.emit_to("main", name, data);
}

fn fail_navigation(
    app: &AppHandle,
    id: &str,
    tab: &Option<String>,
    failed_url: Option<&str>,
    message: String,
) {
    let url = {
        let mut entries = navigations();
        let Some(entry) = entries.get_mut(id) else {
            return;
        };
        if matches!(entry.status, NavigationStatus::Failed(_)) {
            return;
        }
        if let Some(url) = failed_url.and_then(|url| http_url(url).ok()) {
            entry.current = url.to_string();
        }
        entry.status = NavigationStatus::Failed(message.clone());
        entry.current.clone()
    };
    event(
        app,
        "browser-state",
        tab,
        json!({"url":url,"loading":false,"failed":true}),
    );
    event(app, "browser-notice", tab, json!({"message":message}));
}

fn begin_navigation(app: &AppHandle, id: &str, tab: &Option<String>, url: &str) -> bool {
    let mut entries = navigations();
    let entry = Navigation::new(url, entries.get(id));
    let fragment = matches!(
        entry.status,
        NavigationStatus::Loading { fragment: true, .. }
    );
    let attempt = entry.attempt;
    entries.insert(id.into(), entry);
    drop(entries);
    watch_navigation(app, id, tab, attempt);
    fragment
}

fn watch_navigation(app: &AppHandle, id: &str, tab: &Option<String>, attempt: u64) {
    let (cancel, canceled) = tokio::sync::oneshot::channel();
    {
        let mut entries = navigations();
        let Some(entry) = entries.get_mut(id).filter(|entry| entry.attempt == attempt) else {
            return;
        };
        let NavigationStatus::Loading { cancel_timeout, .. } = &mut entry.status else {
            return;
        };
        *cancel_timeout = Some(cancel);
    }
    let app = app.clone();
    let id = id.to_owned();
    let tab = tab.clone();
    tauri::async_runtime::spawn(async move {
        tokio::select! {
            _ = canceled => return,
            _ = tokio::time::sleep(NAVIGATION_TIMEOUT) => {}
        }
        let _ = on_main_thread(app, move |app| {
            let timed_out = navigations().get(&id).is_some_and(|entry| {
                entry.attempt == attempt && matches!(entry.status, NavigationStatus::Loading { .. })
            });
            if timed_out {
                fail_navigation(app, &id, &tab, None, "网页加载超时".into());
            }
            Ok(())
        })
        .await;
    });
}

fn navigate(
    app: &AppHandle,
    view: &tauri::Webview,
    tab: &Option<String>,
    url: reqwest::Url,
) -> Result<(), String> {
    let id = view.label();
    let fragment = begin_navigation(app, id, tab, url.as_str());
    event(
        app,
        "browser-state",
        tab,
        json!({"url":url.as_str(),"loading":true}),
    );
    view.navigate(url).map_err(|error| {
        let message = error.to_string();
        fail_navigation(app, id, tab, None, message.clone());
        message
    })?;
    // Fragment jumps can complete without a native load event. Hidden tabs don't poll.
    if fragment {
        sync_browser_state(app, view, tab.clone(), None)?;
    }
    Ok(())
}

fn browser_favicon_urls(data: &Value) -> Vec<&str> {
    data.as_array()
        .into_iter()
        .flatten()
        .take(4)
        .filter_map(Value::as_str)
        .filter(|url| {
            url.len() <= 16 * 1024
                && (url
                    .get(..11)
                    .is_some_and(|prefix| prefix.eq_ignore_ascii_case("data:image/"))
                    || http_url(url).is_ok())
        })
        .collect()
}

// WebKit strings can contain isolated UTF-16 surrogates, including after title truncation.
// Normalize them before IPC so a single string cannot invalidate the entire state or tool reply.
const ENCODE_JSON: &str = r#"(value) => JSON.stringify(value, (_, item) =>
    typeof item === 'string'
      ? item.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]|[\uD800-\uDFFF]/g,
          (code) => code.length === 1 ? '\uFFFD' : code)
      : item)"#;

fn sync_browser_state(
    app: &AppHandle,
    view: &tauri::Webview,
    tab: Option<String>,
    complete: Option<tokio::sync::mpsc::Sender<()>>,
) -> Result<(), String> {
    let app = app.clone();
    let id = view.label().to_string();
    let attempt = navigations().get(&id).map(|entry| entry.attempt);
    // This evaluates only in the real main frame; pages receive no native IPC.
    let script = format!("({ENCODE_JSON})({{url:location.href,title:document.title.slice(0,512),loading:document.readyState!=='complete',faviconUrls:window.__lumoBrowserEvents?.faviconUrls(),events:window.__lumoBrowserEvents?.drain()||[]}})");
    view.eval_with_callback(script, move |raw| {
        if let Some(complete) = &complete {
            let _ = complete.try_send(());
        }
        if raw.len() > 256 * 1024 {
            return;
        }
        let Ok(Value::String(text)) = serde_json::from_str::<Value>(&raw) else {
            return;
        };
        let Ok(data) = serde_json::from_str::<Value>(&text) else {
            return;
        };
        let Some(url) = data["url"].as_str().filter(|url| http_url(url).is_ok()) else {
            return;
        };
        // A queued evaluation can still see the previous document just after
        // navigate(). Its complete state must not finish the new request.
        // History restores and same-document fragment jumps can omit Finished.
        let history_restored = data["events"].as_array().is_some_and(|events| {
            events.iter().any(|item| {
                item["type"] == "lumo-route"
                    && item["payload"]["historyRestored"] == true
                    && item["payload"]["url"].as_str() == Some(url)
            })
        });
        {
            let mut entries = navigations();
            let Some(entry) = entries.get_mut(&id) else {
                return;
            };
            if Some(entry.attempt) != attempt
                || !entry.sync(url, data["loading"] == false, history_restored)
            {
                return;
            }
        }
        event(
            &app,
            "browser-state",
            &tab,
            json!({
                "url":url,"title":data["title"],"loading":data["loading"],
                "faviconUrls":browser_favicon_urls(&data["faviconUrls"])
            }),
        );
        if let Some(events) = data["events"].as_array() {
            for item in events.iter().take(8) {
                if item.to_string().len() > 32000 || !item["payload"].is_object() {
                    continue;
                }
                match item["type"].as_str() {
                    Some("lumo-pick")
                        if item["payload"]["url"].as_str() == Some(url)
                            && ["selector", "tag", "text", "html"]
                                .iter()
                                .all(|key| item["payload"][key].is_string())
                            && ["x", "y", "width", "height"]
                                .iter()
                                .all(|key| item["payload"]["bounds"][key].is_number())
                            && picking().lock().unwrap().remove(&id).is_some() =>
                    {
                        event(
                            &app,
                            "browser-element-selected",
                            &tab,
                            item["payload"].clone(),
                        );
                        event(&app, "browser-picker", &tab, json!({"active":false}));
                    }
                    Some("lumo-cancel") if picking().lock().unwrap().remove(&id).is_some() => {
                        event(&app, "browser-picker", &tab, json!({"active":false}));
                    }
                    Some("lumo-route")
                        if item["payload"]["restore"] == true
                            && mirrors().lock().unwrap().contains(&id) =>
                    {
                        event(&app, "browser-state", &tab, json!({"restore":true}));
                    }
                    _ => {}
                }
            }
        }
    })
    .map_err(|e| e.to_string())
}
pub fn validate_url(url: &str) -> Result<(), String> {
    http_url(url).map(|_| ())
}
pub(crate) fn tool_webview(app: &AppHandle, tab: &str) -> Result<tauri::Webview, String> {
    let id = label(Some(tab))?;
    let view = app
        .get_webview(&id)
        .ok_or("请先使用 browser_open 打开网页")?;
    // The previous document can still answer JavaScript while a reload is pending.
    let entries = navigations();
    let entry = entries.get(&id).ok_or("页面已关闭")?;
    entry
        .result()
        .unwrap_or_else(|| Err("页面仍在加载".into()))?;
    Ok(view)
}
pub async fn tool_action(
    app: &AppHandle,
    tab: &str,
    action: &str,
    args: &Value,
) -> Result<Value, String> {
    let view = tool_webview(app, tab)?;
    let (tx, rx) = tokio::sync::oneshot::channel();
    let sender = Mutex::new(Some(tx));
    let script = format!(
        r#"(() => {{
          const encode = {ENCODE_JSON};
          try {{
            if (document.readyState === 'loading') throw Error('页面仍在加载');
            return encode({{result: window.__lumoBrowserTools.run({},{})}});
          }} catch (e) {{
            return encode({{error: e.message || String(e)}});
          }}
        }})()"#,
        json!(action),
        args,
    );
    view.eval_with_callback(script, move |raw| {
        if let Some(tx) = sender.lock().ok().and_then(|mut v| v.take()) {
            let result = if raw.len() > 1024 * 1024 {
                Err("页面结果过大，请缩小查询范围".into())
            } else {
                serde_json::from_str::<String>(&raw)
                    .and_then(|text| serde_json::from_str::<Value>(&text))
                    .map_err(|e| e.to_string())
                    .and_then(|v| {
                        if let Some(e) = v["error"].as_str() {
                            Err(e.into())
                        } else {
                            Ok(v["result"].clone())
                        }
                    })
            };
            let _ = tx.send(result);
        }
    })
    .map_err(|e| e.to_string())?;
    tokio::time::timeout(std::time::Duration::from_secs(12), rx)
        .await
        .map_err(|_| "页面响应超时，请等待加载后重试")?
        .map_err(|_| "页面已关闭")?
}
#[derive(Deserialize)]
pub struct Bounds {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}
fn http_url(url: &str) -> Result<reqwest::Url, String> {
    let parsed = reqwest::Url::parse(url).map_err(|_| "地址无效")?;
    if !["https", "http"].contains(&parsed.scheme())
        || parsed.host_str().is_none()
        || !parsed.username().is_empty()
        || parsed.password().is_some()
    {
        return Err("仅支持不含账号密码的 HTTP(S) 地址".into());
    }
    Ok(parsed)
}
#[tauri::command]
pub async fn browser_open(
    app: AppHandle,
    url: String,
    bounds: Bounds,
    tab_id: Option<String>,
    mirror: Option<bool>,
    visible: Option<bool>,
) -> Result<(), String> {
    let url = http_url(&url)?;
    let view_label = label(tab_id.as_deref())?;
    on_main_thread(app, move |app| {
        open_webview(app, url, &bounds, tab_id, &view_label)?;
        layout(
            app,
            view_label,
            bounds,
            visible.unwrap_or(true),
            mirror.unwrap_or(false),
            false,
        )
    })
    .await
}

fn open_webview(
    app: &AppHandle,
    url: reqwest::Url,
    bounds: &Bounds,
    tab_id: Option<String>,
    view_label: &str,
) -> Result<(), String> {
    picking().lock().unwrap().remove(view_label);
    if let Some(view) = app.get_webview(view_label) {
        // Agent notifications and UI attachment can request the same URL.
        // Attaching/resizing is not a reload; explicit reload has its own action.
        // The platform webview can have no URL after a provisional load fails.
        let needs_navigation = navigations()
            .get(view_label)
            .is_none_or(|entry| entry.needs_navigation(url.as_str()));
        if needs_navigation {
            navigate(app, &view, &tab_id, url)?;
        }
        return Ok(());
    }

    let page_app = app.clone();
    let download_app = app.clone();
    let page_tab = tab_id.clone();
    let download_tab = tab_id.clone();
    let download_label = view_label.to_owned();
    let page_label = view_label.to_owned();
    let popup_app = app.clone();
    let popup_label = view_label.to_owned();
    let popup_tab = tab_id.clone();
    let window = app.get_window("main").ok_or("主窗口不存在")?;
    begin_navigation(app, view_label, &tab_id, url.as_str());
    let view = WebviewBuilder::new(view_label, WebviewUrl::External(url))
        .focused(false)
        .scroll_bar_style(crate::webview_scroll_bar_style())
        .initialization_script_for_all_frames(include_str!(concat!(
            env!("OUT_DIR"),
            "/browser-navigation.js"
        )))
        .initialization_script(include_str!(concat!(env!("OUT_DIR"), "/browser-events.js")))
        .initialization_script(include_str!(concat!(env!("OUT_DIR"), "/browser-mirror.js")))
        .initialization_script(include_str!(concat!(env!("OUT_DIR"), "/browser-picker.js")))
        .initialization_script(include_str!(concat!(env!("OUT_DIR"), "/browser-tools.js")))
        .on_download(move |_, download| {
            if let DownloadEvent::Requested { url, .. } = download {
                let message = "这是文件下载链接，可在系统浏览器中打开下载。";
                let loading = navigations().get(&download_label).is_some_and(|entry| {
                    matches!(entry.status, NavigationStatus::Loading { .. })
                        && (entry.requested == url.as_str() || entry.current == url.as_str())
                });
                if loading {
                    fail_navigation(
                        &download_app,
                        &download_label,
                        &download_tab,
                        None,
                        message.into(),
                    );
                } else {
                    event(
                        &download_app,
                        "browser-notice",
                        &download_tab,
                        json!({"message":message}),
                    );
                }
            }
            false
        })
        .on_navigation(|url| matches!(url.scheme(), "http" | "https"))
        .on_new_window(move |url, _| {
            // Tool pages share one visible browser surface. Route target=_blank,
            // named targets and window.open through it, including cross-origin frames.
            if let Ok(url) = http_url(url.as_str()) {
                let app = popup_app.clone();
                let label = popup_label.clone();
                let tab = popup_tab.clone();
                // Dispatch outside the policy callback to avoid re-entering WebKit.
                tauri::async_runtime::spawn(async move {
                    let _ = on_main_thread(app, move |app| {
                        if let Some(view) = app.get_webview(&label) {
                            navigate(app, &view, &tab, url)?;
                        }
                        Ok(())
                    })
                    .await;
                });
            } else {
                event(
                    &popup_app,
                    "browser-notice",
                    &popup_tab,
                    json!({"message":"此新窗口链接暂不支持，请使用 HTTP(S) 地址。"}),
                );
            }
            NewWindowResponse::Deny
        })
        .on_page_load(move |view, payload| {
            let url = payload.url();
            if !matches!(url.scheme(), "http" | "https") {
                return;
            }
            let finished = matches!(payload.event(), PageLoadEvent::Finished);
            let new_attempt = {
                let mut entries = navigations();
                let Some(entry) = entries.get_mut(&page_label) else {
                    return;
                };
                entry
                    .page_load(url.as_str(), finished)
                    .then_some(entry.attempt)
            };
            if let Some(attempt) = new_attempt {
                watch_navigation(&page_app, &page_label, &page_tab, attempt);
            }
            event(
                &page_app,
                "browser-state",
                &page_tab,
                json!({"url":url.as_str(),"loading":!finished}),
            );
            if finished {
                let mirrored = mirrors().lock().unwrap().contains(&page_label);
                if mirrored {
                    let _ = view.eval("window.__lumoMirror=true");
                }
                let _ = sync_browser_state(&page_app, &view, page_tab.clone(), None);
                let picker_theme = picking()
                    .lock()
                    .unwrap()
                    .get(&page_label)
                    .map(|theme| json!(theme));
                if let Some(theme) = picker_theme {
                    let _ = view.eval(format!("window.__lumoPicker?.setActive(true,{})", theme));
                }
            }
        });
    let child = window
        .add_child(
            view,
            LogicalPosition::new(-bounds.width.max(1.) - 1., 0.),
            LogicalSize::new(bounds.width.max(1.), bounds.height.max(1.)),
        )
        .map_err(|error| {
            navigations().remove(view_label);
            error.to_string()
        })?;
    #[cfg(target_os = "macos")]
    {
        let app = app.clone();
        let id = view_label.to_owned();
        child
            .with_webview(move |platform| {
                // Tauri supplies the live WKWebView on the main thread.
                unsafe {
                    wry::set_navigation_failure_handler(platform.inner(), move |url, code| {
                        let message = match code {
                            -1001 => "网页加载超时".into(),
                            -1003 => "找不到网页服务器".into(),
                            -1004 => "无法连接网页服务器".into(),
                            -1009 => "网络连接不可用".into(),
                            _ => format!("网页加载失败（WebKit 错误 {code}）"),
                        };
                        fail_navigation(&app, &id, &tab_id, url.as_deref(), message);
                    });
                }
            })
            .map_err(|e| e.to_string())?;
    }
    #[cfg(not(target_os = "macos"))]
    let _ = child;
    Ok(())
}
#[tauri::command]
pub async fn browser_layout(
    app: AppHandle,
    bounds: Bounds,
    visible: bool,
    tab_id: Option<String>,
    mirror: Option<bool>,
    passthrough: Option<bool>,
) -> Result<(), String> {
    let id = label(tab_id.as_deref())?;
    on_main_thread(app, move |app| layout(app, id, bounds, visible, mirror.unwrap_or(false), passthrough.unwrap_or(false))).await
}

fn layout(app: &AppHandle, id: String, bounds: Bounds, visible: bool, mirror: bool, passthrough: bool) -> Result<(), String> {
    if let Some(view) = app.get_webview(&id) {
        let showing_mirror = visible && mirror;
        let changed = if showing_mirror {
            mirrors().lock().unwrap().insert(id.clone())
        } else {
            mirrors().lock().unwrap().remove(&id)
        };
        if changed {
            let _ = view.eval(if showing_mirror {
                "window.__lumoMirror=true"
            } else {
                "window.__lumoMirror=false"
            });
        }
        if !visible {
            return view.hide().map_err(|e| e.to_string());
        }
        #[cfg(target_os = "macos")]
        if mirror {
            // Move the live view out of the window before enabling it for
            // snapshots. The mirror card alone handles clicks in this mode.
            park_browser(app, &view, &bounds)?;
            return view.show().map_err(|e| e.to_string());
        }
        let viewport = app.get_window("main").ok_or("主窗口不存在")?;
        let size = viewport.inner_size().map_err(|e| e.to_string())?
            .to_logical::<f64>(viewport.scale_factor().map_err(|e| e.to_string())?);
        let x = bounds.x.max(0.);
        let y = bounds.y.max(0.);
        let width = (bounds.x + bounds.width).min(size.width) - x;
        let height = (bounds.y + bounds.height).min(size.height) - y;
        if width > 0. && height > 0. {
            let zoom = {
                let mut sizes = viewports().lock().unwrap();
                if mirror { let width = *sizes.entry(id.clone()).or_insert(960.); (bounds.width / width).clamp(0.1, 1.) }
                else { sizes.insert(id.clone(), bounds.width); 1. }
            };
            view.set_zoom(zoom).map_err(|e| e.to_string())?;
            view.set_bounds(tauri::Rect {
                position: LogicalPosition::new(x, y).into(),
                size: LogicalSize::new(width, height).into(),
            }).map_err(|e| e.to_string())?;
            view.show().map_err(|e| e.to_string())?;
            #[cfg(target_os = "macos")]
            crate::editor_extensions::mac_surface::plugin_layout(&view, width, height, passthrough)?;
            #[cfg(not(target_os = "macos"))]
            let _ = passthrough;
            #[cfg(target_os = "macos")]
            crate::plugin_surface::stack_surface(app, &view, true)?;
        } else {
            view.hide().map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}
#[cfg(target_os = "macos")]
fn park_browser(app: &AppHandle, view: &tauri::Webview, bounds: &Bounds) -> Result<(), String> {
    // Keep WebKit rendering for snapshots without leaving an interactive
    // native surface over the workbench.
    if bounds.width >= 1. && bounds.height >= 1. {
        crate::plugin_surface::size_parked_webview(view, bounds.width, bounds.height)?;
    } else {
        let scale = app.get_window("main").ok_or("主窗口不存在")?.scale_factor()
            .map_err(|e| e.to_string())?;
        let width = view.bounds().map_err(|e| e.to_string())?.size.to_logical::<f64>(scale).width;
        view.set_position(LogicalPosition::new(-width - 1., 0.))
            .map_err(|e| e.to_string())?;
    }
    crate::plugin_surface::stack_surface(app, view, false)
}

#[tauri::command]
pub async fn browser_snapshot(
    app: AppHandle,
    view: tauri::Webview,
    tab_id: Option<String>,
    snapshot_width: Option<f64>,
) -> Result<Option<String>, String> {
    if view.label() != "main" { return Err("仅主工作台可读取浏览器画面".into()); }
    let child = app.get_webview(&label(tab_id.as_deref())?).ok_or("浏览器视图已关闭")?;
    crate::plugin_surface::snapshot_webview(child, Some(snapshot_width.unwrap_or(640.))).await
}
#[tauri::command]
pub async fn browser_close(app: AppHandle, tab_id: Option<String>) -> Result<(), String> {
    let id = label(tab_id.as_deref())?;
    on_main_thread(app, move |app| {
        picking().lock().unwrap().remove(&id);
        mirrors().lock().unwrap().remove(&id);
        viewports().lock().unwrap().remove(&id);
        navigations().remove(&id);
        if let Some(view) = app.get_webview(&id) {
            let _ = view.hide();
            #[cfg(target_os = "macos")]
            crate::editor_extensions::mac_surface::remove(&view)?;
            view.close().map_err(|e| e.to_string())?;
        }
        Ok(())
    }).await
}
#[tauri::command]
pub async fn browser_action(
    app: AppHandle,
    action: String,
    tab_id: Option<String>,
    picker_theme: Option<PickerTheme>,
) -> Result<(), String> {
    let id = label(tab_id.as_deref())?;
    let view = app.get_webview(&id).ok_or("请先打开网页")?;
    let script = match action.as_str() {
        "sync" => {
            // The renderer schedules its next poll after the page has answered,
            // rather than after evaluateJavaScript has merely been enqueued.
            let (done, mut result) = tokio::sync::mpsc::channel(1);
            sync_browser_state(&app, &view, tab_id, Some(done))?;
            return match tokio::time::timeout(std::time::Duration::from_secs(2), result.recv()).await {
                Ok(Some(())) => Ok(()),
                Ok(None) => Err("浏览器状态同步已中断".into()),
                Err(_) => Err("浏览器状态同步超时".into()),
            };
        }
        "back" => "history.back()",
        "forward" => "history.forward()",
        "reload" => {
            return on_main_thread(app, move |app| {
                let view = app.get_webview(&id).ok_or("请先打开网页")?;
                let address = navigations().get(&id).map(|entry| {
                    (
                        entry.current.clone(),
                        !matches!(entry.status, NavigationStatus::Ready),
                    )
                });
                if let Some((url, retry)) = address {
                    if retry {
                        return navigate(app, &view, &tab_id, http_url(&url)?);
                    }
                    begin_navigation(app, &id, &tab_id, &url);
                    event(
                        app,
                        "browser-state",
                        &tab_id,
                        json!({"url":url,"loading":true}),
                    );
                }
                view.reload().map_err(|error| {
                    let message = error.to_string();
                    fail_navigation(app, &id, &tab_id, None, message.clone());
                    message
                })
            })
            .await;
        }
        "pick-theme" => {
            let mut picks = picking().lock().unwrap();
            if let Some(theme) = picks.get_mut(&id) {
                *theme = picker_theme;
                view.eval(format!("window.__lumoPicker?.setTheme({})", json!(theme)))
                    .map_err(|e| e.to_string())?;
            }
            return Ok(());
        }
        "pick" => {
            let mut picks = picking().lock().unwrap();
            let active = picks.remove(&id).is_none();
            let theme = if active {
                let theme = json!(&picker_theme);
                picks.insert(id, picker_theme);
                theme
            } else {
                Value::Null
            };
            event(&app, "browser-picker", &tab_id, json!({"active":active}));
            return view.eval(format!("window.__lumoPicker?.setActive({active},{theme})"))
                .map_err(|e| e.to_string());
        }
        _ => return Err("不支持的浏览器操作".into()),
    };
    view.eval(script).map_err(|e| e.to_string())
}
#[tauri::command]
pub fn browser_external(app: AppHandle, url: String) -> Result<(), String> {
    app.opener()
        .open_url(http_url(&url)?.to_string(), None::<String>)
        .map_err(|e| e.to_string())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn tab_labels_are_scoped() {
        assert_ne!(label(Some("a")).unwrap(), label(Some("b")).unwrap());
        assert!(label(Some("../main")).is_err());
        assert_eq!(label(None).unwrap(), "workspace-browser");
    }
    #[test]
    fn urls_reject_credentials() {
        assert!(http_url("https://user:password@example.com").is_err());
        assert!(http_url("http://127.0.0.1:1430/").is_ok());
    }
    #[test]
    fn favicon_urls_only_keep_images_and_http_addresses() {
        let input = json!([
            "data:IMAGE/png;base64,AAAA",
            "https://example.com/favicon.svg",
            "javascript:alert(1)",
            "https://user:password@example.com/favicon.ico",
        ]);
        let urls = browser_favicon_urls(&input);
        assert_eq!(urls, ["data:IMAGE/png;base64,AAAA", "https://example.com/favicon.svg"]);
    }
    #[test]
    fn agent_open_readiness_tracks_the_request_without_requiring_the_redirect_target_to_match() {
        let requested = "https://example.com/";
        let redirected = "https://example.com/redirected";
        let mut entry = Navigation::new(requested, None);
        assert_eq!(entry.open_result(requested, None), None);
        assert!(!entry.needs_navigation(requested));
        entry.page_load(redirected, false);
        entry.page_load(redirected, true);
        assert_eq!(entry.open_result(requested, None), Some(Ok(())));
        assert_eq!(
            entry.open_result("https://example.com/previous", None),
            None
        );
        assert!(!entry.needs_navigation(redirected));
        assert!(entry.needs_navigation(requested));
    }

    #[test]
    fn fragment_jumps_finish_on_matching_location_but_reload_waits_for_the_new_document() {
        let base = "https://example.com/page";
        let target = "https://example.com/page#section";
        let mut page = Navigation::new(base, None);
        page.page_load(base, true);
        let mut jump = Navigation::new(target, Some(&page));
        assert!(!jump.sync(base, true, false));
        assert_eq!(jump.result(), None);
        assert!(jump.sync(target, true, false));
        assert_eq!(jump.open_result(target, None), Some(Ok(())));

        let mut reload = Navigation::new(target, Some(&jump));
        assert!(!reload.sync(target, true, false));
        assert_eq!(reload.result(), None);
        reload.page_load(target, true);
        assert_eq!(reload.result(), Some(Ok(())));

        let other = "https://example.com/other#section";
        let mut navigation = Navigation::new(other, Some(&jump));
        assert!(!navigation.sync(other, true, false));
        assert!(navigation.sync(other, true, true));
        assert_eq!(navigation.result(), Some(Ok(())));
    }

    #[test]
    fn failed_navigation_can_retry_or_open_a_different_url() {
        let requested = "http://127.0.0.1:1430/first";
        let different = "http://127.0.0.1:1430/second";
        let mut failed = Navigation::new(requested, None);
        failed.status = NavigationStatus::Failed("无法连接网页服务器".into());
        assert!(failed.needs_navigation(requested));
        assert!(failed.needs_navigation(different));
        assert!(matches!(failed.open_result(requested, None), Some(Err(_))));
        assert_eq!(failed.open_result(requested, Some(failed.attempt)), None);

        let mut retry = Navigation::new(requested, Some(&failed));
        retry.page_load(requested, true);
        assert_eq!(
            retry.open_result(requested, Some(failed.attempt)),
            Some(Ok(()))
        );
    }
}
