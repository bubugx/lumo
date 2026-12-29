use super::*;
use serde::{Deserialize, Serialize};
use tauri::{LogicalPosition, LogicalSize};

#[derive(Clone, Deserialize, PartialEq)]
pub struct Bounds {
    pub(super) x: f64,
    pub(super) y: f64,
    pub(super) width: f64,
    pub(super) height: f64,
}

#[derive(Default)]
pub(super) struct Layout {
    bounds: Option<Bounds>,
    visible: bool,
    presented: bool,
    revision: u64,
    terminal_reserved: bool,
    dock: Option<Dock>,
    grid: Option<(Bounds, Dock)>,
    sidebar_visible: Option<bool>,
    sidebar_insets: Option<SidebarInsets>,
}

#[derive(Clone, Deserialize, Serialize, PartialEq)]
pub struct Dock {
    side: String,
    width: f64,
    #[serde(default)]
    visible: bool,
    #[serde(default)]
    dragging: bool,
    sidebar_insets: Option<SidebarInsets>,
    panel: Option<DockPanel>,
}
#[derive(Clone, Deserialize, Serialize, PartialEq)]
struct SidebarInsets {
    top: f64,
    bottom: f64,
}
#[derive(Clone, Deserialize, Serialize, PartialEq)]
pub struct DockPanel {
    position: String,
    size: f64,
}
impl Dock {
    fn valid(&self, bounds: &Bounds) -> bool {
        matches!(self.side.as_str(), "left" | "right")
            && self.width.is_finite()
            && self.width >= 0.
            && self.width <= bounds.width
            && self.sidebar_insets.as_ref().is_none_or(|insets| {
                insets.top >= 0.
                    && insets.bottom >= 0.
                    && insets.top + insets.bottom <= bounds.height + 1.
            })
            && self.panel.as_ref().is_none_or(|panel| {
                matches!(panel.position.as_str(), "left" | "right" | "bottom")
                    && panel.size.is_finite()
                    && panel.size > 0.
                    && panel.size
                        <= if panel.position == "bottom" {
                            bounds.height
                        } else {
                            bounds.width - self.width
                        }
            })
    }
    fn same_controls(&self, other: &Self) -> bool {
        self.side == other.side
            && (self.width > 0.) == (other.width > 0.)
            && self.panel.as_ref().map(|panel| &panel.position)
                == other.panel.as_ref().map(|panel| &panel.position)
    }
}

#[derive(Clone, Deserialize)]
pub struct TerminalInset {
    height: f64,
    sidebar: f64,
}
impl TerminalInset {
    fn valid(&self, bounds: &Bounds) -> bool {
        self.height.is_finite()
            && self.sidebar.is_finite()
            && self.height >= 0.
            && self.height <= bounds.height
            && self.sidebar >= 0.
            && self.sidebar <= bounds.width
    }
}
impl Bounds {
    fn valid(&self) -> bool {
        [self.x, self.y, self.width, self.height]
            .iter()
            .all(|value| value.is_finite() && value.abs() < 100_000.)
            && self.width >= 0.
            && self.height >= 0.
    }
}

pub(super) fn park(editor: &Editor) -> Result<(), String> {
    {
        let mut layout = editor.layout.lock().map_err(|_| "编辑器布局锁不可用")?;
        layout.visible = false;
        layout.presented = false;
        layout.revision += 1;
    }
    let Some(child) = editor.app.get_webview(&editor.label) else {
        return Ok(());
    };
    #[cfg(target_os = "macos")]
    {
        crate::plugin_surface::stack_surface(&editor.app, &child, false)
    }
    #[cfg(not(target_os = "macos"))]
    {
        child.hide().map_err(|error| error.to_string())
    }
}

pub(super) async fn create(
    editor: &Arc<Editor>,
    base: &Path,
    password: &str,
) -> Result<(), String> {
    let origin = editor.origin.lock().unwrap().clone();
    let mut url = reqwest::Url::parse(&origin).map_err(|e| e.to_string())?;
    url.query_pairs_mut()
        .append_pair("folder", &editor.root.to_string_lossy());
    let login = format!("(() => {{ const login = () => {{ if (location.origin !== {} || !location.pathname.endsWith('/login')) return; const input = document.querySelector('input[name=password]'); if (input?.form) {{ input.value = {}; input.form.requestSubmit(); }} }}; if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', login, {{once:true}}); else login(); }})();", json!(origin), json!(password));
    let appearance = format!(
        "(() => {{ if (location.origin !== {}) return; const apply = () => {{ if (location.pathname.endsWith('/login')) return; if ({}) document.documentElement.setAttribute('data-lumo-fixed-layout', ''); const style = document.createElement('style'); style.id = 'lumo-editor-appearance'; style.textContent = {}; document.head.append(style); }}; if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', apply, {{once:true}}); else apply(); }})();",
        json!(origin), cfg!(target_os = "macos"), json!(include_str!("workbench.css"))
    );
    let directory = base.join("webviews").join(&editor.token);
    let surface = editor.clone();
    let app = editor.app.clone();
    let (sender, receiver) = oneshot::channel();
    editor
        .app
        .run_on_main_thread(move || {
            let result = (|| {
                if *surface.stop.borrow() {
                    return Err("扩展编辑器已关闭".to_string());
                }
                let allowed = origin.clone();
                let builder =
                    crate::plugin_surface::isolated_builder(&surface.label, url, directory)
                        .initialization_script(login)
                        .initialization_script(appearance)
                        .initialization_script(include_str!(concat!(env!("OUT_DIR"), "/editor_extensions/hover-layout.js")))
                        .initialization_script(if cfg!(debug_assertions) {
                            include_str!(concat!(
                                env!("OUT_DIR"),
                                "/editor_extensions/visual-probe.js"
                            ))
                        } else {
                            ""
                        })
                        .initialization_script(include_str!(concat!(
                            env!("OUT_DIR"),
                            "/editor_extensions/webview-layout.js"
                        )))
                        .on_navigation(move |url| url.origin().ascii_serialization() == allowed)
                        .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny);
                let child = app
                    .get_window("main")
                    .ok_or("主窗口不可用")?
                    .add_child(
                        builder,
                        LogicalPosition::new(-1001., 0.),
                        LogicalSize::new(1000., 700.),
                    )
                    .map_err(|e| e.to_string())?;
                if *surface.stop.borrow() {
                    let _ = child.close();
                    return Err("已取消创建编辑器界面".to_owned());
                }
                #[cfg(target_os = "macos")]
                crate::plugin_surface::stack_surface(&app, &child, false)?;
                #[cfg(not(target_os = "macos"))]
                child.hide().map_err(|e| e.to_string())?;
                Ok(())
            })();
            let _ = sender.send(result);
        })
        .map_err(|e| e.to_string())?;
    receiver.await.map_err(|_| "创建编辑器界面中断")?
}

#[tauri::command]
pub async fn editor_extensions_layout(
    app: AppHandle,
    view: Webview,
    state: State<'_, Hosts>,
    id: String,
    bounds: Bounds,
    visible: bool,
    mirror: bool,
    focus: Option<bool>,
    terminal: Option<TerminalInset>,
    dock: Option<Dock>,
    regions: Option<Vec<Bounds>>,
    input_regions: Option<Vec<Bounds>>,
    passthrough: Option<bool>,
) -> Result<(), String> {
    trusted(&view)?;
    if !bounds.valid() {
        return Err("编辑器显示区域无效".into());
    }
    let editor = entry(&state, &id)?;
    if terminal.as_ref().is_some_and(|inset| !inset.valid(&bounds)) {
        return Err("编辑器终端区域无效".into());
    }
    if dock.as_ref().is_some_and(|dock| !dock.valid(&bounds))
        || [regions.as_ref(), input_regions.as_ref()].into_iter().flatten().any(|regions| {
            regions.len() > 32
                || regions.iter().any(|region| {
                    !region.valid()
                        || region.x < -1.
                        || region.y < -1.
                        || region.x + region.width > bounds.width + 1.
                        || region.y + region.height > bounds.height + 1.
                })
        })
    {
        return Err("编辑器固定布局区域无效".into());
    }
    let terminal = terminal.filter(|inset| inset.height > 0. && cfg!(target_os = "macos"));
    let active = visible || mirror;
    if editor.visible.swap(active, Ordering::Relaxed) != active {
        *editor.last_visible.lock().unwrap() = Instant::now();
    }
    let handle = app.clone();
    let surface = editor.clone();
    let native_terminal = terminal.clone();
    let grid_dock = dock.clone();
    let (tx, rx) = oneshot::channel();
    app.run_on_main_thread(move || {
        let result = (|| {
            let active =
                active && surface.attached.load(Ordering::Relaxed) && !*surface.stop.borrow();
            let child = handle
                .get_webview(&surface.label)
                .ok_or("扩展编辑器界面不可用")?;
            let mut layout = surface.layout.lock().map_err(|_| "编辑器布局锁不可用")?;
            layout.revision += 1;
            let mut target = None;
            if active && bounds.width > 0. && bounds.height > 0. {
                let window = handle.get_window("main").ok_or("主窗口不可用")?;
                let size = window
                    .inner_size()
                    .map_err(|e| e.to_string())?
                    .to_logical::<f64>(window.scale_factor().map_err(|e| e.to_string())?);
                let x = bounds.x.max(0.);
                let y = bounds.y.max(0.);
                let width = (bounds.x + bounds.width).min(size.width) - x;
                let height = (bounds.y + bounds.height).min(size.height) - y;
                if width > 0. && height > 0. {
                    target = Some(Bounds {
                        x,
                        y,
                        width,
                        height,
                    });
                }
            }
            let show = visible && !mirror && target.is_some();
            let mut resize_grid = false;
            if let Some(bounds) = target {
                let sidebar_insets = grid_dock.as_ref().and_then(|dock| dock.sidebar_insets.as_ref());
                if layout.sidebar_insets.as_ref() != sidebar_insets {
                    let (top, bottom) = sidebar_insets.map_or((0., 0.), |insets| (insets.top, insets.bottom));
                    child.eval(format!(
                        "document.documentElement.style.setProperty('--lumo-sidebar-top', '{top}px'); document.documentElement.style.setProperty('--lumo-sidebar-bottom', '{bottom}px'); document.documentElement.toggleAttribute('data-lumo-inline-sidebar', {});",
                        sidebar_insets.is_some()
                    )).map_err(|error| error.to_string())?;
                    layout.sidebar_insets = sidebar_insets.cloned();
                }
                if let Some(dock) = &grid_dock {
                    if layout.sidebar_visible != Some(dock.visible) {
                        child.eval(format!("document.documentElement.toggleAttribute('data-lumo-show-sidebar', {});", dock.visible)).map_err(|error| error.to_string())?;
                        layout.sidebar_visible = Some(dock.visible);
                    }
                    resize_grid = layout.grid.as_ref() != Some(&(bounds.clone(), dock.clone()));
                }
                if !layout.visible || layout.bounds.as_ref() != Some(&bounds) {
                    child
                        .set_bounds(tauri::Rect {
                            position: LogicalPosition::new(bounds.x, bounds.y).into(),
                            size: LogicalSize::new(bounds.width, bounds.height).into(),
                        })
                        .map_err(|e| e.to_string())?;
                    layout.bounds = Some(bounds.clone());
                }
                #[cfg(target_os = "macos")]
                {
                    let regions = regions.clone().unwrap_or_else(|| {
                        let inset = native_terminal.as_ref();
                        let height = inset.map_or(0., |inset| inset.height);
                        let sidebar = inset.map_or(0., |inset| inset.sidebar);
                        vec![
                            Bounds {
                                x: 0.,
                                y: 0.,
                                width: bounds.width,
                                height: bounds.height - height,
                            },
                            Bounds {
                                x: bounds.width - sidebar,
                                y: bounds.height - height,
                                width: sidebar,
                                height,
                            },
                        ]
                    });
                    super::mac_surface::layout(&child, regions, input_regions, passthrough.unwrap_or(false))?;
                }
                if show && resize_grid && layout.presented {
                    if let Some(dock) = grid_dock.as_ref().filter(|dock| {
                        layout.grid.is_some() && layout.dock.as_ref().is_some_and(|previous| dock.same_controls(previous))
                    }) {
                        // Size-only changes stay in the WebView; do not wait for a script round trip per drag frame.
                        let script = format!("window.__lumoQueueDock?.({});", json!(dock));
                        child.eval(script).map_err(|error| error.to_string())?;
                        layout.grid = Some((bounds.clone(), dock.clone()));
                        layout.dock = Some(dock.clone());
                        resize_grid = false;
                    }
                }
            }
            if (!show || resize_grid) && layout.presented {
                child.eval("window.__lumoFinishDock?.();").map_err(|error| error.to_string())?;
            }
            if !show && layout.presented {
                #[cfg(target_os = "macos")]
                crate::plugin_surface::stack_surface(&handle, &child, false)?;
                #[cfg(not(target_os = "macos"))]
                child.hide().map_err(|e| e.to_string())?;
                layout.presented = false;
            }
            layout.visible = show;
            if show && (!layout.presented || native_terminal.is_some() || resize_grid) {
                return Ok(Some((child, layout.revision, !layout.presented)));
            }
            if show && focus.unwrap_or(false) {
                child.set_focus().map_err(|e| e.to_string())?;
            }
            Ok::<Option<(Webview, u64, bool)>, String>(None)
        })();
        let _ = tx.send(result);
    })
    .map_err(|e| e.to_string())?;
    if let Some((child, revision, promote)) = rx.await.map_err(|_| "编辑器布局更新已中断")??
    {
        // Apply clipping and input regions first; slow extension commands must not cover the terminal.
        let _serial = editor.surface_updates.lock().await;
        let current = || editor.layout.lock().is_ok_and(|layout| layout.revision == revision);
        if !current() { return Ok(()); }
        if let Some(dock) = &dock {
            let changed = editor.layout.lock().map_err(|_| "编辑器布局锁不可用")?
                .dock.as_ref().is_none_or(|previous| !dock.same_controls(previous));
            if changed {
                bridge::request(&editor, "dock", json!({"side":dock.side,"sidebar":dock.width>0.,"panel":dock.panel})).await?;
            }
            editor.layout.lock().map_err(|_| "编辑器布局锁不可用")?.dock = Some(dock.clone());
        } else {
            let reserved = editor.layout.lock().map_err(|_| "编辑器布局锁不可用")?.terminal_reserved;
            if reserved != terminal.is_some() {
                bridge::request(&editor, "terminalLayout", json!({"visible":terminal.is_some()})).await?;
                editor.layout.lock().map_err(|_| "编辑器布局锁不可用")?.terminal_reserved = terminal.is_some();
            }
        }
        if !current() { return Ok(()); }
        if let Some(dock) = &dock {
            let script = include_str!(concat!(
                env!("OUT_DIR"),
                "/editor_extensions/dock-layout.js"
            ))
            .replace("__LUMO_DOCK__", &json!(dock).to_string());
            for _ in 0..20 {
                if !current() { return Ok(()); }
                let (tx, rx) = oneshot::channel();
                let sender = Mutex::new(Some(tx));
                child
                    .eval_with_callback(&script, move |raw| {
                        if let Some(tx) = sender.lock().ok().and_then(|mut sender| sender.take()) {
                            let _ = tx.send(raw == "true");
                        }
                    })
                    .map_err(|error| error.to_string())?;
                if tokio::time::timeout(Duration::from_secs(1), rx)
                    .await
                    .ok()
                    .and_then(Result::ok)
                    == Some(true)
                {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(16)).await;
            }
        }
        if let Some(inset) = &terminal {
            let script = include_str!(concat!(
                env!("OUT_DIR"),
                "/editor_extensions/terminal-layout.js"
            ))
            .replace("__LUMO_TERMINAL_HEIGHT__", &json!(inset.height).to_string());
            for _ in 0..20 {
                if !current() { return Ok(()); }
                let (tx, rx) = oneshot::channel();
                let sender = Mutex::new(Some(tx));
                child
                    .eval_with_callback(&script, move |raw| {
                        if let Some(tx) = sender.lock().ok().and_then(|mut sender| sender.take()) {
                            let _ = tx.send(raw == "true");
                        }
                    })
                    .map_err(|error| error.to_string())?;
                if tokio::time::timeout(Duration::from_secs(1), rx)
                    .await
                    .ok()
                    .and_then(Result::ok)
                    == Some(true)
                {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(16)).await;
            }
        }
        if !current() { return Ok(()); }
        if let Some(dock) = &dock {
            let mut layout = editor.layout.lock().map_err(|_| "编辑器布局锁不可用")?;
            if layout.revision != revision { return Ok(()); }
            layout.grid = layout.bounds.clone().map(|bounds| (bounds, dock.clone()));
        }
        #[cfg(target_os = "macos")]
        if promote {
            let _ = crate::plugin_surface::snapshot_webview(child.clone(), Some(1.)).await;
        }
        let handle = app.clone();
        let editor = editor.clone();
        let (tx, rx) = oneshot::channel();
        app.run_on_main_thread(move || {
            let result = (|| {
                let mut layout = editor.layout.lock().map_err(|_| "编辑器布局锁不可用")?;
                if layout.revision != revision || !layout.visible || *editor.stop.borrow() {
                    return Ok(());
                }
                #[cfg(target_os = "macos")]
                if promote {
                    crate::plugin_surface::stack_surface(&handle, &child, true)?;
                }
                #[cfg(not(target_os = "macos"))]
                child.show().map_err(|e| e.to_string())?;
                layout.presented = true;
                if focus.unwrap_or(false) {
                    child.set_focus().map_err(|e| e.to_string())?;
                }
                Ok::<(), String>(())
            })();
            let _ = tx.send(result);
        })
        .map_err(|e| e.to_string())?;
        rx.await.map_err(|_| "编辑器显示已中断")??;
    }
    Ok(())
}

#[tauri::command]
pub async fn editor_extensions_inspect(
    app: AppHandle,
    view: Webview,
    state: State<'_, Hosts>,
    id: String,
    geometry_only: Option<bool>,
) -> Result<Value, String> {
    trusted(&view)?;
    if !cfg!(debug_assertions) {
        return Err("仅调试版本可检查编辑器界面".into());
    }
    let editor = entry(&state, &id)?;
    let child = app
        .get_webview(&editor.label)
        .ok_or("扩展编辑器界面不可用")?;
    let (tx, rx) = oneshot::channel();
    let sender = Mutex::new(Some(tx));
    child
        .eval_with_callback(
            include_str!(concat!(env!("OUT_DIR"), "/editor_extensions/inspect.js"))
                .replace("__LUMO_INSPECT_GEOMETRY__", if geometry_only.unwrap_or(false) { "true" } else { "false" }),
            move |raw| {
                if let Some(tx) = sender.lock().ok().and_then(|mut sender| sender.take()) {
                    let _ = tx.send(serde_json::from_str::<Value>(&raw).unwrap_or(Value::Null));
                }
            },
        )
        .map_err(|error| error.to_string())?;
    let result = tokio::time::timeout(Duration::from_secs(2), rx)
        .await
        .map_err(|_| "检查编辑器界面超时")?
        .map_err(|_| "检查编辑器界面已中断".to_string())?;
    #[cfg(all(debug_assertions, target_os = "macos"))]
    let result = {
        let mut result = result;
        result["native"] = super::mac_surface::inspect(&app, &child).await?;
        result
    };
    Ok(result)
}

#[tauri::command]
pub async fn editor_extensions_key(
    app: AppHandle,
    view: Webview,
    state: State<'_, Hosts>,
    id: String,
    key: String,
) -> Result<(), String> {
    trusted(&view)?;
    if !cfg!(debug_assertions) {
        return Err("仅调试版本可发送编辑器测试按键".into());
    }
    let parts: Vec<_> = key.split('-').collect();
    let letter = *parts.last().unwrap_or(&"");
    if key != "input-b" && !(matches!(parts.first(), Some(&"command" | &"control"))
        && matches!(letter, "a" | "c" | "x" | "v" | "z" | "y" | "s" | "f" | "h")
        && (parts.len() == 2 || parts.len() == 3 && parts[1] == "shift")) {
        return Err("不支持的编辑器测试按键".into());
    }
    #[cfg(target_os = "macos")]
    {
        let editor = entry(&state, &id)?;
        let child = app
            .get_webview(&editor.label)
            .ok_or("扩展编辑器界面不可用")?;
        let window = app.get_window("main").ok_or("主窗口不可用")?;
        let (tx, rx) = oneshot::channel();
        app.run_on_main_thread(move || {
            let result=(||unsafe {
                use objc2::{msg_send,runtime::AnyObject,MainThreadMarker};
                use objc2_app_kit::{NSApplication,NSEvent,NSEventModifierFlags,NSEventType,NSWindow};
                use objc2_foundation::{NSPoint,NSString};
                let native=&*(window.ns_window().map_err(|error|error.to_string())? as *const NSWindow);
                native.makeKeyWindow();
                child.set_focus().map_err(|error|error.to_string())?;
                let mut flags=if key.starts_with("command") {NSEventModifierFlags::Command} else if key.starts_with("control") {NSEventModifierFlags::Control} else {NSEventModifierFlags::empty()};
                if key.contains("shift") {flags|=NSEventModifierFlags::Shift;}
                let letter=key.rsplit('-').next().unwrap();
                let character=NSString::from_str(&if key.contains("shift") {letter.to_uppercase()} else {letter.into()});
                let key_code=match letter {"a"=>0,"c"=>8,"x"=>7,"v"=>9,"y"=>16,"s"=>1,"f"=>3,"h"=>4,"b"=>11,_=>6};
                let application=NSApplication::sharedApplication(MainThreadMarker::new().unwrap());
                for kind in [NSEventType::KeyDown,NSEventType::KeyUp] {
                    let event=NSEvent::keyEventWithType_location_modifierFlags_timestamp_windowNumber_context_characters_charactersIgnoringModifiers_isARepeat_keyCode(kind,NSPoint::new(0.,0.),flags,0.,native.windowNumber(),None,&character,&character,false,key_code).ok_or("无法创建编辑器测试按键")?;
                    if kind==NSEventType::KeyDown && flags.contains(NSEventModifierFlags::Command) {
                        let menu: *mut AnyObject=msg_send![&*application, mainMenu];
                        if !menu.is_null() && msg_send![menu, performKeyEquivalent: &*event] {continue;}
                    }
                    if crate::macos::editor_control_paste(&event) { continue; }
                    native.sendEvent(&event);
                }
                Ok::<(),String>(())
            })();
            let _=tx.send(result);
        }).map_err(|error|error.to_string())?;
        rx.await.map_err(|_| "编辑器测试按键中断")?
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, state, id, key);
        Err("当前平台不支持原生编辑器按键验收".into())
    }
}

#[tauri::command]
pub async fn editor_extensions_sidebar(
    app: AppHandle,
    view: Webview,
    state: State<'_, Hosts>,
    id: String,
    width: Option<f64>,
) -> Result<Option<f64>, String> {
    trusted(&view)?;
    if width.is_some_and(|value| !value.is_finite() || !(170. ..=480.).contains(&value)) {
        return Err("编辑器侧栏宽度无效".into());
    }
    let editor = entry(&state, &id)?;
    let child = app
        .get_webview(&editor.label)
        .ok_or("扩展编辑器界面不可用")?;
    let script = include_str!(concat!(env!("OUT_DIR"), "/editor_extensions/sidebar.js"))
        .replace("__LUMO_PANEL_WIDTH__", &json!(width).to_string());
    let (tx, rx) = oneshot::channel();
    let sender = Mutex::new(Some(tx));
    child
        .eval_with_callback(script, move |raw| {
            if let Some(tx) = sender.lock().ok().and_then(|mut sender| sender.take()) {
                let width = serde_json::from_str::<Value>(&raw)
                    .ok()
                    .and_then(|value| value.as_f64())
                    .filter(|value| value.is_finite() && (170. ..=480.).contains(value));
                let _ = tx.send(width);
            }
        })
        .map_err(|error| error.to_string())?;
    tokio::time::timeout(Duration::from_secs(2), rx)
        .await
        .map_err(|_| "编辑器侧栏布局超时")?
        .map_err(|_| "编辑器侧栏布局已中断".into())
}

#[tauri::command]
pub async fn editor_extensions_snapshot(
    app: AppHandle,
    view: Webview,
    state: State<'_, Hosts>,
    id: String,
    width: Option<f64>,
) -> Result<Option<String>, String> {
    trusted(&view)?;
    let editor = entry(&state, &id)?;
    let child = app
        .get_webview(&editor.label)
        .ok_or("扩展编辑器界面不可用")?;
    crate::plugin_surface::snapshot_webview(child, Some(width.unwrap_or(640.).clamp(320., 2000.)))
        .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fixed_dock_rejects_invalid_sides_dimensions_and_panel_positions() {
        let bounds = Bounds {
            x: 0.,
            y: 0.,
            width: 900.,
            height: 600.,
        };
        let mut dock = Dock {
            side: "right".into(),
            width: 230.,
            visible: false,
            dragging: false,
            sidebar_insets: None,
            panel: Some(DockPanel {
                position: "bottom".into(),
                size: 180.,
            }),
        };
        assert!(dock.valid(&bounds));
        let previous = dock.clone();
        dock.width = 260.;
        assert!(dock.same_controls(&previous));
        assert!(dock != previous);
        for width in [f64::NAN, -1., 901.] {
            dock.width = width;
            assert!(!dock.valid(&bounds));
        }
        dock.width = 230.;
        dock.side = "top".into();
        assert!(!dock.valid(&bounds));
        dock.side = "left".into();
        for (position, size) in [
            ("top", 180.),
            ("right", 700.),
            ("bottom", 601.),
            ("left", f64::INFINITY),
        ] {
            dock.panel = Some(DockPanel {
                position: position.into(),
                size,
            });
            assert!(!dock.valid(&bounds));
        }
    }

    #[test]
    fn terminal_cutout_stays_inside_the_native_viewport() {
        let bounds = Bounds {
            x: 20.,
            y: 40.,
            width: 800.,
            height: 600.,
        };
        for (height, sidebar) in [(0., 0.), (100., 230.), (600., 800.)] {
            assert!(TerminalInset { height, sidebar }.valid(&bounds));
        }
        for (height, sidebar) in [
            (-1., 230.),
            (601., 230.),
            (100., -1.),
            (100., 801.),
            (f64::NAN, 230.),
            (100., f64::INFINITY),
        ] {
            assert!(!TerminalInset { height, sidebar }.valid(&bounds));
        }
    }
    #[test]
    fn rejects_invalid_native_view_bounds() {
        assert!(Bounds {
            x: 0.,
            y: 40.,
            width: 900.,
            height: 600.
        }
        .valid());
        assert!(!Bounds {
            x: 0.,
            y: 0.,
            width: f64::NAN,
            height: 600.
        }
        .valid());
        assert!(!Bounds {
            x: 0.,
            y: 0.,
            width: -1.,
            height: 600.
        }
        .valid());
    }
}
