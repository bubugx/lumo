use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    sync::{Mutex, OnceLock},
};
use tauri::{
    webview::{DownloadEvent, PageLoadEvent, WebviewBuilder},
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
static PICKING: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
fn picking() -> &'static Mutex<HashSet<String>> {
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
pub fn validate_url(url: &str) -> Result<(), String> {
    http_url(url).map(|_| ())
}
pub async fn tool_action(
    app: &AppHandle,
    tab: &str,
    action: &str,
    args: &Value,
) -> Result<Value, String> {
    let view = app
        .get_webview(&label(Some(tab))?)
        .ok_or("请先使用 browser_open 打开网页")?;
    let (tx, rx) = tokio::sync::oneshot::channel();
    let sender = Mutex::new(Some(tx));
    let script=format!("(()=>{{try{{if(document.readyState==='loading')throw Error('页面仍在加载');return {{result:window.__lumoBrowserTools.run({},{})}}}}catch(e){{return {{error:e.message||String(e)}}}}}})()",json!(action),args);
    view.eval_with_callback(script, move |raw| {
        if let Some(tx) = sender.lock().ok().and_then(|mut v| v.take()) {
            let result = if raw.len() > 1024 * 1024 {
                Err("页面结果过大，请缩小查询范围".into())
            } else {
                serde_json::from_str::<Value>(&raw)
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
    picking().lock().unwrap().remove(&view_label);
    if let Some(view) = app.get_webview(&view_label) {
        // Agent notifications and UI attachment can request the same URL.
        // Attaching/resizing is not a reload; explicit reload has its own action.
        if view.url().ok().as_ref() != Some(&url) {
            view.navigate(url).map_err(|e| e.to_string())?;
        }
    } else {
        let nav_app = app.clone();
        let page_app = app.clone();
        let download_app = app.clone();
        let nav_tab = tab_id.clone();
        let page_tab = tab_id.clone();
        let download_tab = tab_id.clone();
        let nav_label = view_label.clone();
        let page_label = view_label.clone();
        let view=WebviewBuilder::new(&view_label,WebviewUrl::External(url)).focused(false)
  .initialization_script(include_str!("browser-mirror.js")).initialization_script(include_str!("browser-picker.js")).initialization_script(include_str!("browser-tools.js"))
  .on_download(move|view,download|{if let DownloadEvent::Requested{..}=download{event(&download_app,"browser-notice",&download_tab,json!({"message":"这是文件下载链接，可在系统浏览器中打开下载。"}));if let Ok(url)=view.url(){event(&download_app,"browser-state",&download_tab,json!({"url":url.as_str(),"loading":false}));}}false})
  .on_navigation(move|url|{
   let payload=|limit|url.query_pairs().find(|(k,_)|k=="payload").and_then(|(_,v)|(v.len()<=limit).then(||serde_json::from_str::<Value>(&v).ok()).flatten());
   match url.scheme(){
    "lumo-pick"=>{if picking().lock().unwrap().remove(&nav_label){if let Some(data)=payload(30000){event(&nav_app,"browser-element-selected",&nav_tab,data);}}event(&nav_app,"browser-picker",&nav_tab,json!({"active":false}));false},
    "lumo-cancel"=>{picking().lock().unwrap().remove(&nav_label);event(&nav_app,"browser-picker",&nav_tab,json!({"active":false}));false},
    "lumo-route"=>{if let Some(data)=payload(30000){event(&nav_app,"browser-state",&nav_tab,data);}false},
    "http"|"https"=>true,_=>false}
  })
  .on_page_load(move|view,payload|{let finished=matches!(payload.event(),PageLoadEvent::Finished);event(&page_app,"browser-state",&page_tab,json!({"url":payload.url().as_str(),"loading":!finished}));if finished{if mirrors().lock().unwrap().contains(&page_label){let _=view.eval("window.__lumoMirror=true");}let _=view.eval("location.href='lumo-route://event?payload='+encodeURIComponent(JSON.stringify({url:location.href,title:document.title,loading:false}))");if picking().lock().unwrap().contains(&page_label){let _=view.eval("window.__lumoPicker?.setActive(true)");}}});
        app.get_window("main")
            .ok_or("主窗口不存在")?
            .add_child(
                view,
                LogicalPosition::new(-bounds.width.max(1.) - 1., 0.),
                LogicalSize::new(bounds.width.max(1.), bounds.height.max(1.)),
            )
            .map_err(|e| e.to_string())?;
    }
    browser_layout(app, bounds, visible.unwrap_or(true), tab_id, mirror).await
}
#[tauri::command]
pub async fn browser_layout(
    app: AppHandle,
    bounds: Bounds,
    visible: bool,
    tab_id: Option<String>,
    mirror: Option<bool>,
) -> Result<(), String> {
    let id = label(tab_id.as_deref())?;
    on_main_thread(app, move |app| layout(app, id, bounds, visible, mirror.unwrap_or(false))).await
}

fn layout(app: &AppHandle, id: String, bounds: Bounds, visible: bool, mirror: bool) -> Result<(), String> {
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
            park_browser(app, &view)?;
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
            crate::plugin_surface::stack_surface(app, &view, true)?;
        } else {
            view.hide().map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}
#[cfg(target_os = "macos")]
fn park_browser(app: &AppHandle, view: &tauri::Webview) -> Result<(), String> {
    // Keep WebKit rendering for snapshots without leaving an interactive
    // native surface over the workbench.
    let scale = app.get_window("main").ok_or("主窗口不存在")?.scale_factor()
        .map_err(|e| e.to_string())?;
    let width = view.bounds().map_err(|e| e.to_string())?.size.to_logical::<f64>(scale).width;
    view.set_position(LogicalPosition::new(-width - 1., 0.))
        .map_err(|e| e.to_string())?;
    crate::plugin_surface::stack_surface(app, view, false)
}

#[tauri::command]
pub async fn browser_snapshot(app: AppHandle, view: tauri::Webview, tab_id: Option<String>) -> Result<Option<String>, String> {
    if view.label() != "main" { return Err("仅主工作台可读取浏览器画面".into()); }
    let child = app.get_webview(&label(tab_id.as_deref())?).ok_or("浏览器视图已关闭")?;
    crate::plugin_surface::snapshot_webview(child, Some(640.)).await
}
#[tauri::command]
pub async fn browser_close(app: AppHandle, tab_id: Option<String>) -> Result<(), String> {
    let id = label(tab_id.as_deref())?;
    on_main_thread(app, move |app| {
        picking().lock().unwrap().remove(&id);
        mirrors().lock().unwrap().remove(&id);
        viewports().lock().unwrap().remove(&id);
        if let Some(view) = app.get_webview(&id) {
            let _ = view.hide();
            view.close().map_err(|e| e.to_string())?;
        }
        Ok(())
    }).await
}
#[tauri::command]
pub fn browser_action(
    app: AppHandle,
    action: String,
    tab_id: Option<String>,
) -> Result<(), String> {
    let id = label(tab_id.as_deref())?;
    let view = app.get_webview(&id).ok_or("请先打开网页")?;
    let script = match action.as_str() {
        "back" => "history.back()",
        "forward" => "history.forward()",
        "reload" => return view.reload().map_err(|e| e.to_string()),
        "pick" => {
            let mut picks = picking().lock().unwrap();
            let active = if picks.remove(&id) {
                false
            } else {
                picks.insert(id);
                true
            };
            event(&app, "browser-picker", &tab_id, json!({"active":active}));
            if active {
                "window.__lumoPicker?.setActive(true)"
            } else {
                "window.__lumoPicker?.setActive(false)"
            }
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
}
