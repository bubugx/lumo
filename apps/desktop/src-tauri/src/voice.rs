//! Native microphone lifetime is bounded independently of the renderer.
use serde_json::{json, Value};
use std::{
    process::Stdio,
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager, Webview};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    sync::mpsc,
};

struct Active {
    id: String,
    control: mpsc::UnboundedSender<bool>,
}
#[derive(Default)]
pub struct Voice {
    active: Mutex<Option<Active>>,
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
    continuous: Option<bool>,
) -> Result<(), String> {
    main_only(&view)?;
    if !["zh-CN", "en-US"].contains(&language.as_str()) || uuid::Uuid::parse_str(&id).is_err() {
        return Err("无效的语音请求".into());
    }
    let continuous = continuous.unwrap_or(false);
    if continuous {
        if !cfg!(target_os = "macos") {
            return Err("Skydive 连续语音需要 macOS".into());
        }
        crate::computer_tools::skydive::require_voice(&app.state::<crate::Hub>().file)?;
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
    let spawned = spawn_recognizer(&app, &language, continuous);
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
        let mut last_activity = Instant::now();
        let mut stop_at: Option<Instant> = None;
        let mut terminal = false;
        let mut terminal_event = None;
        let mut canceled = false;
        let mut watchdog = tokio::time::interval(Duration::from_millis(150));
        let lifetime = Duration::from_secs(if continuous { 310 } else { 105 });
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
                                if ["ready", "partial", "utterance", "level", "final", "error"].contains(&kind)
                                    || (continuous && ["endpoint", "segment"].contains(&kind))
                                {
                                    terminal = kind == "final" || kind == "error";
                                    if terminal { terminal_event = Some(event); break; }
                                    if kind == "segment" { last_activity = Instant::now(); }
                                    publish(&app, &id, event);
                                }
                            }
                        }
                        _ => break,
                    }
                }
                _ = watchdog.tick() => {
                    if last_activity.elapsed() > lifetime || stop_at.is_some_and(|t| t.elapsed() > Duration::from_secs(9)) { break; }
                }
            }
        }
        // EOF, cancellation, helper failure and timeout all release the native process.
        let _ = child.kill().await;
        let _ = child.wait().await;
        if let Ok(mut active) = app.state::<Voice>().active.lock() {
            if active.as_ref().is_some_and(|active| active.id == id) {
                *active = None;
            }
        };
        if let Some(event) = terminal_event {
            publish(&app, &id, event);
        } else if !terminal && !canceled {
            publish(
                &app,
                &id,
                json!({"kind":"error","text":"系统语音识别已中断。请检查麦克风权限及系统听写设置后重试。"}),
            );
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

fn spawn_recognizer(app: &AppHandle, language: &str, _continuous: bool) -> Result<tokio::process::Child, String> {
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
        if _continuous { command.arg("--continuous"); }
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
pub fn shutdown(app: &AppHandle) {
    if let Ok(active) = app.state::<Voice>().active.lock() {
        if let Some(active) = active.as_ref() {
            let _ = active.control.send(true);
        }
    }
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
            "dictation" => "x-apple.systempreferences:com.apple.Keyboard-Settings.extension?Dictation",
            "microphone" => "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
            _ => "x-apple.systempreferences:com.apple.preference.security?Privacy_SpeechRecognition",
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
            ("main", "other"),
        ] {
            assert!(caller_labels(view, window, "main").is_err());
        }
    }


}
