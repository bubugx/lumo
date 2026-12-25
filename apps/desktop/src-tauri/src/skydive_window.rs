use serde::{Deserialize, Serialize};
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, Webview, WebviewUrl, WebviewWindowBuilder,
};

const LABEL: &str = "skydive";
const WIDTH: f64 = 266.;
const HEIGHT: f64 = 180.;

fn caller(view: &Webview, label: &str) -> Result<(), String> {
    if view.label() == label && view.window().label() == label {
        Ok(())
    } else {
        Err("Skydive 窗口操作来源无效".into())
    }
}

fn preference(app: &AppHandle) -> std::path::PathBuf {
    app.state::<crate::Hub>()
        .file
        .with_file_name("skydive-window.json")
}

#[tauri::command]
pub(crate) fn skydive_window_visible(
    app: AppHandle,
    view: Webview,
    visible: bool,
) -> Result<(), String> {
    caller(&view, "main")?;
    if !visible {
        if let Some(window) = app.get_webview_window(LABEL) {
            window.hide().map_err(|e| e.to_string())?;
        }
        return Ok(());
    }
    if !cfg!(target_os = "macos") {
        return Err("Skydive 浮层需要 macOS".into());
    }
    if !crate::computer_tools::skydive::enabled_at(&app.state::<crate::Hub>().file) {
        return Err("Skydive 插件已停用".into());
    }
    let window = match app.get_webview_window(LABEL) {
        Some(window) => window,
        None => {
            WebviewWindowBuilder::new(&app, LABEL, WebviewUrl::App("index.html?skydive=1".into()))
                .title("Skydive")
                .inner_size(WIDTH, HEIGHT)
                .resizable(false)
                .decorations(false)
                .transparent(true)
                .background_color(tauri::webview::Color(0, 0, 0, 0))
                .shadow(false)
                .always_on_top(true)
                .visible_on_all_workspaces(true)
                .skip_taskbar(true)
                .focused(false)
                .visible(false)
                .build()
                .map_err(|e| e.to_string())?
        }
    };
    let saved: Option<PhysicalPosition<i32>> = std::fs::read(preference(&app))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok());
    let display = if let Some(position) = saved {
        window
            .monitor_from_point(position.x as f64, position.y as f64)
            .ok()
            .flatten()
    } else {
        None
    }
    .or_else(|| view.window().current_monitor().ok().flatten())
    .or_else(|| window.primary_monitor().ok().flatten());
    if let Some(display) = display {
        let area = display.work_area();
        let scale = display.scale_factor();
        let left = area.position.x;
        let top = area.position.y;
        let right = left + (area.size.width as i32 - (WIDTH * scale).round() as i32).max(0);
        let bottom = top + (area.size.height as i32 - (HEIGHT * scale).round() as i32).max(0);
        let position = saved
            .filter(|p| (left..=right).contains(&p.x) && (top..=bottom).contains(&p.y))
            .unwrap_or(PhysicalPosition::new(
                left + (right - left) / 2,
                top + (8. * scale) as i32,
            ));
        window.set_position(position).map_err(|e| e.to_string())?;
    }
    window.show().map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) fn skydive_window_save_position(app: AppHandle, view: Webview) -> Result<(), String> {
    caller(&view, LABEL)?;
    let position = view.window().outer_position().map_err(|e| e.to_string())?;
    crate::storage::save(&preference(&app), &serde_json::json!(position))
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(crate) enum Action {
    Ready,
    Close,
    History,
    Stop,
    Pause,
    Record,
    Send { text: String },
    VoiceSettings { section: String },
    PermissionSettings { section: String },
}

#[tauri::command]
pub(crate) fn skydive_window_action(
    app: AppHandle,
    view: Webview,
    action: Action,
) -> Result<(), String> {
    caller(&view, LABEL)?;
    if matches!(&action, Action::Send { text } if text.len() > 64_000) {
        return Err("Skydive 指令过长".into());
    }
    app.emit_to("main", "skydive-window-action", action)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) fn skydive_open_permission_settings(
    view: Webview,
    section: String,
) -> Result<(), String> {
    caller(&view, "main")?;
    let url = match section.as_str() {
        "accessibility" => {
            "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"
        }
        "screen" => "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
        _ => return Err("无效的 Skydive 授权页面".into()),
    };
    #[cfg(target_os = "macos")]
    std::process::Command::new("open")
        .arg(url)
        .spawn()
        .map_err(|e| e.to_string())?;
    #[cfg(not(target_os = "macos"))]
    let _ = url;
    Ok(())
}
