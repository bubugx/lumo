//! Native microphone lifetime is bounded independently of the renderer.
use serde_json::{json, Value};
use std::{
    process::Stdio,
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager, Webview};
#[cfg(target_os = "macos")]
use tauri::{WebviewWindow, Window};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    sync::mpsc,
};

const SHORTCUT: &str = "CommandOrControl+Shift+Space";
struct Active {
    id: String,
    control: mpsc::UnboundedSender<bool>,
}
#[derive(Default)]
pub struct Voice {
    active: Mutex<Option<Active>>,
    shortcut: Mutex<bool>,
}
fn caller_labels(view: &str, window: &str, expected: &str) -> Result<(), String> {
    if view == expected && window == expected {
        Ok(())
    } else {
        Err("语音操作来源无效".into())
    }
}
// Browser and plugin child views turn the main window into a multi-webview
// window. Authenticate the invoking view, without requiring WebviewWindow.
fn main_only(view: &Webview) -> Result<(), String> {
    caller_labels(view.label(), view.window().label(), "main")
}
fn overlay_only(view: &Webview) -> Result<(), String> {
    caller_labels(view.label(), view.window().label(), "voice")
}
fn publish(app: &AppHandle, id: &str, mut event: Value) {
    event["id"] = json!(id);
    let _ = app.emit_to("main", "voice-event", event);
}
#[tauri::command]
pub async fn voice_start(
    app: AppHandle,
    view: Webview,
    id: String,
    language: String,
) -> Result<(), String> {
    main_only(&view)?;
    if !["zh-CN", "en-US"].contains(&language.as_str()) || uuid::Uuid::parse_str(&id).is_err() {
        return Err("无效的语音请求".into());
    }
    let (tx, mut rx) = mpsc::unbounded_channel();
    for _ in 0..100 {
        if app
            .state::<Voice>()
            .active
            .lock()
            .map_err(|e| e.to_string())?
            .is_none()
        {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    {
        let state = app.state::<Voice>();
        let mut active = state.active.lock().map_err(|e| e.to_string())?;
        if active.is_some() {
            return Err("麦克风仍在释放，请稍后重试".into());
        }
        *active = Some(Active {
            id: id.clone(),
            control: tx,
        });
    }
    let spawned = spawn_recognizer(&app, &language);
    let mut child = match spawned {
        Ok(child) => child,
        Err(error) => {
            *app.state::<Voice>()
                .active
                .lock()
                .map_err(|e| e.to_string())? = None;
            return Err(error);
        }
    };
    tauri::async_runtime::spawn(async move {
        let stdout = child.stdout.take().expect("piped speech output");
        let mut lines = BufReader::new(stdout).lines();
        let mut stdin = child.stdin.take();
        let started = Instant::now();
        let mut stop_at: Option<Instant> = None;
        let mut terminal = false;
        let mut terminal_event = None;
        let mut canceled = false;
        loop {
            tokio::select! {
                control = rx.recv() => {
                    match control {
                        Some(true) | None => { canceled = true; break; }
                        Some(false) => {
                            if stop_at.is_none() {
                                stop_at = Some(Instant::now());
                                if let Some(input) = stdin.as_mut() { let _ = input.write_all(b"stop\n").await; }
                            }
                        }
                    }
                }
                line = lines.next_line() => {
                    match line {
                        Ok(Some(line)) => {
                            if let Ok(event) = serde_json::from_str::<Value>(&line) {
                                let kind = event["kind"].as_str().unwrap_or("");
                                if ["ready", "partial", "utterance", "level", "final", "error"].contains(&kind) {
                                    terminal = kind == "final" || kind == "error";
                                    if terminal { terminal_event = Some(event); break; }
                                    publish(&app, &id, event);
                                }
                            }
                        }
                        _ => break,
                    }
                }
                _ = tokio::time::sleep(Duration::from_millis(150)) => {
                    if started.elapsed() > Duration::from_secs(105) || stop_at.is_some_and(|t| t.elapsed() > Duration::from_secs(9)) { break; }
                }
            }
        }
        // EOF, cancellation, helper failure and timeout all release the native process.
        let _ = child.kill().await;
        let _ = child.wait().await;
        if !terminal && !canceled {
            publish(
                &app,
                &id,
                json!({"kind":"error","text":"系统语音识别已中断。请检查麦克风权限及系统听写设置后重试。"}),
            );
        }
        if let Ok(mut active) = app.state::<Voice>().active.lock() {
            if active.as_ref().is_some_and(|active| active.id == id) {
                *active = None;
            }
        };
        if let Some(event) = terminal_event {
            publish(&app, &id, event);
        }
    });
    Ok(())
}
pub(crate) fn clear_cache(app: &AppHandle, report: &mut crate::storage_maintenance::Report) -> Result<(), String> {
    let state = app.state::<Voice>();
    let active = state.active.lock().map_err(|_| "语音输入忙碌")?;
    if active.is_some() {
        report.in_use += 1;
        return Ok(());
    }
    let directory = app.path().app_cache_dir().map_err(|e| e.to_string())?;
    if std::fs::symlink_metadata(&directory).is_ok_and(|meta| meta.is_dir()) {
        crate::storage_cleanup::clear_files(&directory.join("system-speech"), |path| {
            !matches!(path.file_name().and_then(|name| name.to_str()), Some("lumo-speech" | "recognizer.ps1"))
        }, report);
    }
    Ok(())
}

fn spawn_recognizer(app: &AppHandle, language: &str) -> Result<tokio::process::Child, String> {
    let directory = app
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("system-speech");
    std::fs::create_dir_all(&directory).map_err(|e| e.to_string())?;
    #[cfg(target_os = "macos")]
    let mut command = {
        use std::os::unix::fs::PermissionsExt;
        let bytes = include_bytes!(concat!(env!("OUT_DIR"), "/lumo-speech"));
        let path = directory.join("lumo-speech");
        std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700))
            .map_err(|e| e.to_string())?;
        let mut command = tokio::process::Command::new(path);
        command.arg(language);
        command
    };
    #[cfg(target_os = "windows")]
    let mut command = {
        let path = directory.join("recognizer.ps1");
        // Windows PowerShell reads UTF-8 scripts reliably with a BOM.
        let script = format!("\u{feff}{}", include_str!("voice/recognizer.ps1"));
        std::fs::write(&path, script).map_err(|e| e.to_string())?;
        let mut command = tokio::process::Command::new("powershell.exe");
        command
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-ExecutionPolicy",
                "Bypass",
                "-File",
            ])
            .arg(path)
            .arg(language);
        command.creation_flags(0x08000000);
        command
    };
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        let _ = (directory, language);
        return Err("当前系统尚未支持语音输入。请使用 macOS 或 Windows 桌面应用。".into());
    }
    #[cfg(any(target_os = "macos", target_os = "windows"))]
    command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| format!("无法启动系统语音识别：{e}"))
}
#[tauri::command]
pub fn voice_stop(app: AppHandle, view: Webview, id: String, cancel: bool) -> Result<(), String> {
    main_only(&view)?;
    let state = app.state::<Voice>();
    let active = state.active.lock().map_err(|e| e.to_string())?;
    if let Some(active) = active.as_ref().filter(|active| active.id == id) {
        let _ = active.control.send(cancel);
    }
    Ok(())
}
#[tauri::command]
pub fn voice_action(app: AppHandle, view: Webview, action: String) -> Result<(), String> {
    overlay_only(&view)?;
    if ![
        "sync",
        "stop",
        "cancel",
        "record",
        "send",
        "open-session",
        "settings:dictation",
        "settings:microphone",
        "settings:speech",
    ]
    .contains(&action.as_str())
        && !(action.starts_with("edit:") && action.len() <= 64005)
    {
        return Err("语音操作无效".into());
    }
    app.emit_to("main", "voice-action", action)
        .map_err(|e| e.to_string())
}
#[tauri::command]
pub fn voice_shortcut(app: AppHandle, view: Webview, enabled: bool) -> Result<(), String> {
    main_only(&view)?;
    let state = app.state::<Voice>();
    let mut current = state.shortcut.lock().map_err(|e| e.to_string())?;
    if *current == enabled {
        return Ok(());
    }
    if enabled {
        app.global_shortcut()
            .on_shortcut(SHORTCUT, |app, _, event| {
                if event.state() == ShortcutState::Pressed {
                    let _ = app.emit_to("main", "voice-action", "toggle");
                }
            })
            .map_err(|e| format!("无法注册语音快捷键，可能已被其他应用占用：{e}"))?;
    } else {
        app.global_shortcut()
            .unregister(SHORTCUT)
            .map_err(|e| e.to_string())?;
    }
    *current = enabled;
    Ok(())
}
#[tauri::command]
pub fn voice_overlay(app: AppHandle, view: Webview, visible: bool) -> Result<(), String> {
    main_only(&view)?;
    if !visible {
        if let Some(overlay) = app.get_webview_window("voice") {
            overlay.hide().map_err(|e| e.to_string())?;
        }
        return Ok(());
    }
    let overlay = if let Some(overlay) = app.get_webview_window("voice") {
        overlay
    } else {
        tauri::WebviewWindowBuilder::new(
            &app,
            "voice",
            tauri::WebviewUrl::App("index.html?voice=1".into()),
        )
        .scroll_bar_style(crate::webview_scroll_bar_style())
        .title("Lumo 语音输入")
        .inner_size(420., 220.)
        .decorations(false)
        .transparent(true)
        .background_color(tauri::webview::Color(0, 0, 0, 0))
        .shadow(false)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        .skip_taskbar(true)
        .resizable(false)
        .visible(false)
        .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)
        .build()
        .map_err(|e| e.to_string())?
    };
    #[cfg(not(target_os = "macos"))]
    if let Some(monitor) = view
        .window()
        .current_monitor()
        .map_err(|e| e.to_string())?
        .or(app.primary_monitor().map_err(|e| e.to_string())?)
    {
        let factor = monitor.scale_factor();
        let position = monitor.position().to_logical::<f64>(factor);
        let size = monitor.size().to_logical::<f64>(factor);
        overlay
            .set_position(tauri::LogicalPosition::new(
                position.x + (size.width - 420.) / 2.,
                position.y + size.height - 240.,
            ))
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    position_at_screen_top(&overlay)?;
    overlay.show().map_err(|e| e.to_string())?;
    overlay.set_focus().map_err(|e| e.to_string())?;
    // Focusing the native window alone does not restore its WebView responder.
    // Reused overlays must receive keyboard events without a click first.
    AsRef::<Webview>::as_ref(&overlay)
        .set_focus()
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(target_os = "macos")]
fn position_at_screen_top(window: &WebviewWindow) -> Result<(), String> {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSColor, NSEvent, NSScreen, NSStatusWindowLevel, NSWindow};
    use objc2_foundation::NSPoint;
    let mtm = MainThreadMarker::new().ok_or("语音浮窗定位需要主线程")?;
    let pointer = window.ns_window().map_err(|e| e.to_string())?;
    // Tauri owns this NSWindow. AppKit screen coordinates include the menu bar;
    // ordinary floating windows are constrained below it by the window manager.
    let native = unsafe { &*(pointer as *const NSWindow) };
    let mouse = NSEvent::mouseLocation();
    let screens = NSScreen::screens(mtm);
    let screen = screens
        .iter()
        .find(|screen| {
            let frame = screen.frame();
            mouse.x >= frame.origin.x
                && mouse.x < frame.origin.x + frame.size.width
                && mouse.y >= frame.origin.y
                && mouse.y < frame.origin.y + frame.size.height
        })
        .or_else(|| native.screen())
        .ok_or("无法确定语音浮窗所在屏幕")?;
    native.setLevel(NSStatusWindowLevel + 1);
    native.setOpaque(false);
    native.setBackgroundColor(Some(&NSColor::clearColor()));
    native.setHasShadow(false);
    let screen_frame = screen.frame();
    let mut frame = native.frame();
    frame.origin = NSPoint::new(
        screen_frame.origin.x + (screen_frame.size.width - frame.size.width) / 2.,
        screen_frame.origin.y + screen_frame.size.height - frame.size.height,
    );
    native.setFrame_display(frame, true);
    // Reused overlays may move between displays with different camera cutouts.
    let _ = window.emit("voice-safe-top", screen.safeAreaInsets().top);
    Ok(())
}
#[tauri::command]
pub fn voice_open_settings(view: Webview, section: Option<String>) -> Result<(), String> {
    main_only(&view)?;
    let section = section.as_deref().unwrap_or("speech");
    if !["dictation", "microphone", "speech"].contains(&section) {
        return Err("无效的语音设置页面".into());
    }
    #[cfg(target_os = "macos")]
    std::process::Command::new("open")
        .arg(match section {
            "dictation" => {
                "x-apple.systempreferences:com.apple.Keyboard-Settings.extension?Dictation"
            }
            "microphone" => {
                "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone"
            }
            _ => {
                "x-apple.systempreferences:com.apple.preference.security?Privacy_SpeechRecognition"
            }
        })
        .spawn()
        .map_err(|e| e.to_string())?;
    #[cfg(target_os = "windows")]
    std::process::Command::new("explorer.exe")
        .arg(if section == "microphone" {
            "ms-settings:privacy-microphone"
        } else {
            "ms-settings:speech"
        })
        .spawn()
        .map_err(|e| e.to_string())?;
    Ok(())
}
pub fn shutdown(app: &AppHandle) {
    if let Some(overlay) = app.get_webview_window("voice") {
        let _ = overlay.hide();
    }
    if let Ok(active) = app.state::<Voice>().active.lock() {
        if let Some(active) = active.as_ref() {
            let _ = active.control.send(true);
        }
    }
}

#[cfg(target_os = "macos")]
fn safe_top(window: &Window) -> f64 {
    use objc2::MainThreadMarker;
    use objc2_app_kit::NSWindow;
    let Some(_) = MainThreadMarker::new() else {
        return 0.;
    };
    let Ok(pointer) = window.ns_window() else {
        return 0.;
    };
    let native = unsafe { &*(pointer as *const NSWindow) };
    native
        .screen()
        .map(|screen| screen.safeAreaInsets().top)
        .unwrap_or(0.)
}
#[tauri::command]
pub fn voice_geometry(view: Webview, height: Option<f64>) -> Result<f64, String> {
    overlay_only(&view)?;
    let window = view.window();
    if let Some(height) = height {
        if !height.is_finite() || !(80. ..=520.).contains(&height) {
            return Err("无效的语音浮窗尺寸".into());
        }
        #[cfg(target_os = "macos")]
        {
            use objc2_app_kit::NSWindow;
            let _mtm = objc2::MainThreadMarker::new().ok_or("语音浮窗调整需要主线程")?;
            let native =
                unsafe { &*(window.ns_window().map_err(|e| e.to_string())? as *const NSWindow) };
            let mut frame = native.frame();
            frame.origin.y += frame.size.height - height;
            frame.size.height = height;
            native.setFrame_display(frame, true);
        }
        #[cfg(not(target_os = "macos"))]
        {
            let factor = window.scale_factor().map_err(|e| e.to_string())?;
            let size = window
                .outer_size()
                .map_err(|e| e.to_string())?
                .to_logical::<f64>(factor);
            let position = window
                .outer_position()
                .map_err(|e| e.to_string())?
                .to_logical::<f64>(factor);
            window
                .set_size(tauri::LogicalSize::new(420., height))
                .map_err(|e| e.to_string())?;
            window
                .set_position(tauri::LogicalPosition::new(
                    position.x,
                    position.y + size.height - height,
                ))
                .map_err(|e| e.to_string())?;
        }
    }
    #[cfg(target_os = "macos")]
    {
        Ok(safe_top(&window))
    }
    #[cfg(not(target_os = "macos"))]
    {
        Ok(0.)
    }
}

#[cfg(test)]
mod caller_tests {
    use super::caller_labels;

    #[test]
    fn main_commands_require_both_the_main_view_and_its_window() {
        assert!(caller_labels("main", "main", "main").is_ok());
        for (view, window) in [
            ("workspace-browser", "main"),
            ("browser-tab", "main"),
            ("plugin-surface", "main"),
            ("voice", "voice"),
            ("main", "other"),
        ] {
            assert!(caller_labels(view, window, "main").is_err());
        }
    }

    #[test]
    fn overlay_commands_require_both_the_voice_view_and_its_window() {
        assert!(caller_labels("voice", "voice", "voice").is_ok());
        for (view, window) in [
            ("main", "main"),
            ("voice", "main"),
            ("browser-tab", "voice"),
            ("plugin-surface", "main"),
        ] {
            assert!(caller_labels(view, window, "voice").is_err());
        }
    }
}
