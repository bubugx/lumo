use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    sync::{Mutex, OnceLock},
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
static NAVIGATIONS: OnceLock<Mutex<HashMap<String, (String, bool)>>> = OnceLock::new();
fn navigations() -> &'static Mutex<HashMap<String, (String, bool)>> {
    NAVIGATIONS.get_or_init(Default::default)
}
pub(crate) fn browser_agent_open_ready(tab: &str, requested: &str) -> bool {
    let Ok(requested) = http_url(requested) else { return false; };
    label(Some(tab)).ok().is_some_and(|id| navigations().lock().unwrap().get(&id)
        .is_some_and(|(url, loading)| url == requested.as_str() && !loading))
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

fn sync_browser_state(
    app: &AppHandle,
    view: &tauri::Webview,
    tab: Option<String>,
    complete: Option<tokio::sync::mpsc::Sender<()>>,
) -> Result<(), String> {
    let app = app.clone();
    let id = view.label().to_string();
    // This evaluates only in the real main frame; pages receive no native IPC.
    view.eval_with_callback("JSON.stringify({url:location.href,title:document.title.slice(0,512),loading:document.readyState!=='complete',faviconUrls:window.__lumoBrowserEvents?.faviconUrls(),events:window.__lumoBrowserEvents?.drain()||[]})", move |raw| {
        if let Some(complete) = &complete { let _ = complete.try_send(()); }
        if raw.len() > 256 * 1024 { return; }
        let Ok(Value::String(text)) = serde_json::from_str::<Value>(&raw) else { return; };
        let Ok(data) = serde_json::from_str::<Value>(&text) else { return; };
        let Some(url) = data["url"].as_str().filter(|url| http_url(url).is_ok()) else { return; };
        // A queued evaluation can still see the previous document just after
        // navigate(). Its complete state must not finish the new request.
        // WebKit's back/forward cache can restore a complete document without a
        // Finished callback. Only that matching history entry may finish early.
        let history_restored = data["events"].as_array().is_some_and(|events| events.iter().any(|item|
            item["type"] == "lumo-route" && item["payload"]["historyRestored"] == true && item["payload"]["url"].as_str() == Some(url)));
        {
            let mut entries = navigations().lock().unwrap();
            if let Some((expected, loading)) = entries.get_mut(&id) {
                if data["loading"] == false && *loading {
                    if !history_restored || expected.as_str() != url { return; }
                    *loading = false;
                }
            }
        }
        event(&app, "browser-state", &tab, json!({
            "url":url,"title":data["title"],"loading":data["loading"],
            "faviconUrls":browser_favicon_urls(&data["faviconUrls"])
        }));
        if let Some(events) = data["events"].as_array() {
            for item in events.iter().take(8) {
                if item.to_string().len() > 32000 || !item["payload"].is_object() { continue; }
                match item["type"].as_str() {
                    Some("lumo-pick") if item["payload"]["url"].as_str() == Some(url) &&
                        ["selector", "tag", "text", "html"].iter().all(|key| item["payload"][key].is_string()) &&
                        ["x", "y", "width", "height"].iter().all(|key| item["payload"]["bounds"][key].is_number()) &&
                        picking().lock().unwrap().remove(&id).is_some() => {
                        event(&app, "browser-element-selected", &tab, item["payload"].clone());
                        event(&app, "browser-picker", &tab, json!({"active":false}));
                    }
                    Some("lumo-cancel") if picking().lock().unwrap().remove(&id).is_some() => {
                        event(&app, "browser-picker", &tab, json!({"active":false}));
                    }
                    Some("lumo-route") if item["payload"]["restore"] == true && mirrors().lock().unwrap().contains(&id) => {
                        event(&app, "browser-state", &tab, json!({"restore":true}));
                    }
                    _ => {}
                }
            }
        }
    }).map_err(|e| e.to_string())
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
            navigations().lock().unwrap().insert(view_label.clone(), (url.to_string(), true));
            view.navigate(url).map_err(|e| e.to_string())?;
        } else {
            let mut navigation = navigations().lock().unwrap();
            let loading = navigation.get(&view_label).is_some_and(|(_, loading)| *loading);
            navigation.insert(view_label.clone(), (url.to_string(), loading));
        }
    } else {
        let page_app = app.clone();
        let download_app = app.clone();
        let page_tab = tab_id.clone();
        let download_tab = tab_id.clone();
        let download_label = view_label.clone();
        let page_label = view_label.clone();
        let popup_app = app.clone();
        let popup_label = view_label.clone();
        let popup_tab = tab_id.clone();
        navigations().lock().unwrap().insert(view_label.clone(), (url.to_string(), true));
        let view=WebviewBuilder::new(&view_label,WebviewUrl::External(url)).focused(false)
  .scroll_bar_style(crate::webview_scroll_bar_style())
  .initialization_script_for_all_frames(include_str!(concat!(env!("OUT_DIR"), "/browser-navigation.js")))
  .initialization_script(include_str!(concat!(env!("OUT_DIR"), "/browser-events.js"))).initialization_script(include_str!(concat!(env!("OUT_DIR"), "/browser-mirror.js"))).initialization_script(include_str!(concat!(env!("OUT_DIR"), "/browser-picker.js"))).initialization_script(include_str!(concat!(env!("OUT_DIR"), "/browser-tools.js")))
  .on_download(move|_,download|{if let DownloadEvent::Requested{..}=download{event(&download_app,"browser-notice",&download_tab,json!({"message":"这是文件下载链接，可在系统浏览器中打开下载。"}));let url = navigations().lock().ok().and_then(|mut entries| entries.get_mut(&download_label).map(|(url,loading)|{*loading=false;url.clone()}));if let Some(url)=url{event(&download_app,"browser-state",&download_tab,json!({"url":url,"loading":false}));}}false})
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
              if let Some(view) = app.get_webview(&label) {
                  navigations().lock().unwrap().insert(label.clone(), (url.to_string(), true));
                  event(&app, "browser-state", &tab, json!({"url":url.as_str(),"loading":true}));
                  if let Err(error) = view.navigate(url.clone()) {
                      navigations().lock().unwrap().insert(label, (url.to_string(), false));
                      event(&app, "browser-state", &tab, json!({"url":url.as_str(),"loading":false}));
                      event(&app, "browser-notice", &tab, json!({"message":format!("无法打开链接：{error}")}));
                  }
              }
          });
      } else {
          event(&popup_app, "browser-notice", &popup_tab, json!({"message":"此新窗口链接暂不支持，请使用 HTTP(S) 地址。"}));
      }
      NewWindowResponse::Deny
  })
  .on_page_load(move |view, payload| {
      let finished = matches!(payload.event(), PageLoadEvent::Finished);
      if let Some((_, loading)) = navigations().lock().unwrap().get_mut(&page_label) {
          *loading = !finished;
      }
      event(&page_app, "browser-state", &page_tab, json!({"url":payload.url().as_str(),"loading":!finished}));
      if finished {
          if mirrors().lock().unwrap().contains(&page_label) {
              let _ = view.eval("window.__lumoMirror=true");
          }
          let _ = sync_browser_state(&page_app, &view, page_tab.clone(), None);
          if let Some(theme) = picking().lock().unwrap().get(&page_label) {
              let _ = view.eval(format!("window.__lumoPicker?.setActive(true,{})", json!(theme)));
          }
      }
  });
        app.get_window("main")
            .ok_or("主窗口不存在")?
            .add_child(
                view,
                LogicalPosition::new(-bounds.width.max(1.) - 1., 0.),
                LogicalSize::new(bounds.width.max(1.), bounds.height.max(1.)),
            )
            .map_err(|e| e.to_string())?;
    }
    browser_layout(app, bounds, visible.unwrap_or(true), tab_id, mirror, None).await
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
        navigations().lock().unwrap().remove(&id);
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
        "reload" => return view.reload().map_err(|e| e.to_string()),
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
        let tab = "redirect-readiness-test";
        let id = label(Some(tab)).unwrap();
        let requested = "https://example.com/";
        navigations().lock().unwrap().insert(id.clone(), (requested.into(), true));
        assert!(!browser_agent_open_ready(tab, requested));
        navigations().lock().unwrap().get_mut(&id).unwrap().1 = false;
        assert!(browser_agent_open_ready(tab, "https://example.com"));
        assert!(!browser_agent_open_ready(tab, "https://example.com/previous"));
        navigations().lock().unwrap().remove(&id);
        assert!(!browser_agent_open_ready(tab, requested));
    }
}
