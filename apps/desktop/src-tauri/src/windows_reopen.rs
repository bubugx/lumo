//! A second interactive launch should surface the window that owns the data lease.
use windows_sys::Win32::UI::WindowsAndMessaging::{
    FindWindowW, IsIconic, IsWindowVisible, SetForegroundWindow, ShowWindowAsync, SW_RESTORE,
    SW_SHOW,
};

// Titles can change, and separate desktop profiles can share the same title.
fn main_class(identifier: &str) -> String {
    format!("Lumo.{identifier}.Main")
}

pub fn configure(config: &mut tauri::Config) {
    if let Some(main) = config.app.windows.iter_mut().find(|w| w.label == "main") {
        main.window_classname = Some(main_class(&config.identifier));
    }
}

fn show_command(minimized: bool, visible: bool) -> Option<i32> {
    if minimized {
        Some(SW_RESTORE)
    } else if !visible {
        Some(SW_SHOW)
    } else {
        None
    }
}

pub fn activate(identifier: &str) {
    let class: Vec<u16> = main_class(identifier).encode_utf16().chain([0]).collect();
    // SAFETY: class is NUL terminated and lives through FindWindowW. The other
    // instance may still be starting or closing. Never wait on its UI thread.
    unsafe {
        let hwnd = FindWindowW(class.as_ptr(), std::ptr::null());
        if hwnd.is_null() {
            return;
        }
        if let Some(command) = show_command(IsIconic(hwnd) != 0, IsWindowVisible(hwnd) != 0) {
            ShowWindowAsync(hwnd, command);
        }
        SetForegroundWindow(hwnd);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_profile_main_window_is_addressable() {
        let mut config: tauri::Config = serde_json::from_value(serde_json::json!({
            "identifier": "studio.lumo.test",
            "app": { "windows": [{"label": "pet"}, {"label": "main"}] }
        }))
        .unwrap();
        configure(&mut config);
        assert!(config.app.windows[0].window_classname.is_none());
        let class = config.app.windows[1].window_classname.as_ref().unwrap();
        assert_eq!(class, &main_class("studio.lumo.test"));
        assert_ne!(class, &main_class("studio.lumo.desktop"));
    }

    #[test]
    fn restore_minimized_show_hidden_and_preserve_maximized() {
        assert_eq!(show_command(true, true), Some(SW_RESTORE));
        assert_eq!(show_command(true, false), Some(SW_RESTORE));
        assert_eq!(show_command(false, false), Some(SW_SHOW));
        assert_eq!(show_command(false, true), None);
    }
}
