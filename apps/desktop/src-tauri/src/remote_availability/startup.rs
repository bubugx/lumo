use tauri::AppHandle;
#[cfg(target_os = "macos")]
fn path(app: &AppHandle) -> Option<std::path::PathBuf> {
    dirs::home_dir().map(|h| {
        h.join("Library/LaunchAgents")
            .join(format!("{}.remote.plist", app.config().identifier))
    })
}
#[cfg(target_os = "macos")]
pub fn installed(app: &AppHandle) -> bool {
    path(app).is_some_and(|p| p.is_file())
}
#[cfg(target_os = "macos")]
pub fn set(app: &AppHandle, enabled: bool) -> Result<(), String> {
    let path = path(app).ok_or("用户目录不可用")?;
    if !enabled {
        if path.exists() {
            std::fs::remove_file(path).map_err(|e| e.to_string())?;
        }
        return Ok(());
    }
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    fn xml(s: &str) -> String {
        s.replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;")
            .replace('"', "&quot;")
    }
    let content=format!("<?xml version=\"1.0\" encoding=\"UTF-8\"?><!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\"><plist version=\"1.0\"><dict><key>Label</key><string>{}.remote</string><key>ProgramArguments</key><array><string>{}</string><string>--background</string></array><key>RunAtLoad</key><true/><key>LimitLoadToSessionType</key><string>Aqua</string><key>ProcessType</key><string>Interactive</string></dict></plist>",xml(&app.config().identifier),xml(&exe.to_string_lossy()));
    std::fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
    std::fs::write(&path, content).map_err(|e| e.to_string())?;
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600))
        .map_err(|e| e.to_string())?;
    Ok(())
}
#[cfg(target_os = "windows")]
pub fn installed(app: &AppHandle) -> bool {
    let mut command = std::process::Command::new("reg.exe");
    crate::cli_process::hide_console_std(&mut command);
    command
        .args([
            "query",
            r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run",
            "/v",
            &app.config().identifier,
        ])
        .output()
        .is_ok_and(|r| r.status.success())
}
#[cfg(target_os = "windows")]
pub fn set(app: &AppHandle, enabled: bool) -> Result<(), String> {
    let mut cmd = std::process::Command::new("reg.exe");
    crate::cli_process::hide_console_std(&mut cmd);
    if enabled {
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        cmd.args([
            "add",
            r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run",
            "/v",
            &app.config().identifier,
            "/t",
            "REG_SZ",
            "/d",
            &format!("\"{}\" --background", exe.display()),
            "/f",
        ]);
    } else {
        if !installed(app) {
            return Ok(());
        }
        cmd.args([
            "delete",
            r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run",
            "/v",
            &app.config().identifier,
            "/f",
        ]);
    }
    let r = cmd.output().map_err(|e| e.to_string())?;
    if r.status.success() {
        Ok(())
    } else {
        Err("无法修改当前用户的登录启动项".into())
    }
}
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub fn installed(_: &AppHandle) -> bool {
    false
}
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
pub fn set(_: &AppHandle, _: bool) -> Result<(), String> {
    Err("此系统尚未支持登录启动".into())
}
