use super::{AppHandle, Emitter, Relay, State, Webview};
use std::path::Path;
use tauri::Manager;
use tokio::sync::{watch, Mutex};

const CLOSED: &str = "远程接入未开启或已关闭";
const PREFERENCE: &str = "remote:access-enabled";
const ENABLED: &str = "enabled-v1";

#[derive(Clone, serde::Serialize)]
pub struct AccessInfo {
    pub(super) id: String,
    accepting: bool,
}

#[derive(Clone)]
pub(super) struct Access {
    pub(super) info: AccessInfo,
    revoked: watch::Sender<bool>,
}

impl Access {
    pub(super) fn new() -> Self {
        Self {
            info: AccessInfo {
                id: uuid::Uuid::new_v4().to_string(),
                accepting: true,
            },
            revoked: watch::channel(false).0,
        }
    }

    pub(super) fn active(&self) -> bool {
        !*self.revoked.borrow()
    }

    fn status(&self) -> AccessInfo {
        AccessInfo {
            id: self.info.id.clone(),
            accepting: self.active(),
        }
    }

    pub(super) fn ensure_active(&self) -> Result<(), String> {
        self.active().then_some(()).ok_or_else(|| CLOSED.into())
    }

    pub(super) async fn closed(&self) {
        let mut revoked = self.revoked.subscribe();
        let _ = revoked.wait_for(|closed| *closed).await;
    }
}

pub(crate) fn restore(root: &Path) -> Relay {
    let enabled = crate::credentials::read(root, PREFERENCE)
        .ok()
        .flatten()
        .as_deref()
        == Some(ENABLED);
    Relay(Mutex::new(super::RelayState {
        access: enabled.then(Access::new),
        ..Default::default()
    }))
}

pub(crate) fn enabled(app: &AppHandle) -> bool {
    app.state::<Relay>().0.try_lock().is_ok_and(|state|
        state.access.as_ref().is_some_and(Access::active))
}

impl super::RelayState {
    pub(super) fn require_access(&self, id: &str) -> Result<Access, String> {
        self.access
            .as_ref()
            .filter(|access| access.info.id == id && access.active())
            .cloned()
            .ok_or_else(|| CLOSED.into())
    }

    fn enable(&mut self, root: &Path) -> Result<AccessInfo, String> {
        if self.access.is_some() {
            return Err("远程接入已经开启".into());
        }
        crate::credentials::write(root, PREFERENCE, Some(ENABLED))?;
        let access = Access::new();
        let info = access.info.clone();
        self.access = Some(access);
        Ok(info)
    }

    fn disable(&mut self, root: &Path, id: &str) -> Result<bool, String> {
        let Some(access) = self.access.as_ref().filter(|access| access.info.id == id) else {
            return Ok(false);
        };
        access.revoked.send_replace(true);
        for (_, (_, job)) in self.connections.drain() {
            job.abort();
        }
        // Retain the ID on a write error so the local UI can retry saving the choice.
        crate::credentials::write(root, PREFERENCE, None)
            .map_err(|error| format!("已断开远程连接，关闭设置保存失败，请重试：{error}"))?;
        self.access = None;
        Ok(true)
    }
}

pub(super) fn ensure_main(window: &Webview) -> Result<(), String> {
    if window.label() == "main" && window.window().label() == "main" {
        Ok(())
    } else {
        Err("请在 Lumo 主窗口管理远程接入".into())
    }
}

#[tauri::command]
pub async fn remote_access_status(
    window: Webview,
    relay: State<'_, Relay>,
) -> Result<Option<AccessInfo>, String> {
    ensure_main(&window)?;
    Ok(relay.0.lock().await.access.as_ref().map(Access::status))
}

#[tauri::command]
pub async fn remote_access_open(
    window: Webview,
    relay: State<'_, Relay>,
    hub: State<'_, crate::Hub>,
) -> Result<AccessInfo, String> {
    ensure_main(&window)?;
    let root = hub.file.parent().ok_or("应用目录不可用")?;
    relay.0.lock().await.enable(root)
}

#[tauri::command]
pub async fn remote_access_end(
    window: Webview,
    app: AppHandle,
    hub: State<'_, crate::Hub>,
    access_id: String,
) -> Result<(), String> {
    ensure_main(&window)?;
    let root = hub.file.parent().ok_or("应用目录不可用")?;
    let result = app
        .state::<Relay>()
        .0
        .lock()
        .await
        .disable(root, &access_id);
    if !matches!(result, Ok(false)) {
        let _ = app.emit_to(
            "main",
            "remote-access-ended",
            serde_json::json!({
                "id": access_id,
                "saved": result.is_ok(),
            }),
        );
    }
    result.map(|_| ())
}

#[tauri::command]
pub async fn remote_window_ready(
    window: Webview,
    relay: State<'_, Relay>,
    access_id: String,
) -> Result<bool, String> {
    ensure_main(&window)?;
    let access = relay.0.lock().await.require_access(&access_id)?;
    let host = window.window();
    Ok(access.active()
        && host.is_visible().unwrap_or(false)
        && !host.is_minimized().unwrap_or(true)
        && desktop_unlocked())
}

#[cfg(target_os = "macos")]
fn desktop_unlocked() -> bool {
    use core_foundation::{
        base::{CFType, TCFType},
        boolean::CFBoolean,
        dictionary::{CFDictionary, CFDictionaryRef},
        string::CFString,
    };
    #[link(name = "CoreGraphics", kind = "framework")]
    unsafe extern "C" {
        fn CGSessionCopyCurrentDictionary() -> CFDictionaryRef;
    }
    let raw = unsafe { CGSessionCopyCurrentDictionary() };
    if raw.is_null() {
        return false;
    }
    let session = unsafe { CFDictionary::<CFString, CFType>::wrap_under_create_rule(raw) };
    let flag = |name| session.find(&CFString::new(name))
        .and_then(|value| value.downcast::<CFBoolean>())
        .map(bool::from);
    flag("kCGSSessionOnConsoleKey") == Some(true)
        && flag("kCGSessionLoginDoneKey") == Some(true)
        && flag("CGSSessionScreenIsLocked") != Some(true)
}

#[cfg(windows)]
fn desktop_unlocked() -> bool {
    use std::ffi::c_void;
    #[link(name = "user32")]
    unsafe extern "system" {
        fn OpenInputDesktop(flags: u32, inherit: i32, access: u32) -> *mut c_void;
        fn CloseDesktop(desktop: *mut c_void) -> i32;
        fn GetUserObjectInformationW(
            handle: *mut c_void, index: i32, output: *mut c_void, length: u32, needed: *mut u32,
        ) -> i32;
    }
    unsafe {
        let desktop = OpenInputDesktop(0, 0, 1); // DESKTOP_READOBJECTS
        if desktop.is_null() {
            return false;
        }
        let mut name = [0u16; 64];
        let mut needed = 0;
        let valid = GetUserObjectInformationW(
            desktop, 2, name.as_mut_ptr().cast(), (name.len() * 2) as u32, &mut needed,
        ); // UOI_NAME
        CloseDesktop(desktop);
        let name = name.split(|value| *value == 0).next().unwrap_or_default();
        valid != 0 && String::from_utf16_lossy(name).eq_ignore_ascii_case("Default")
    }
}

#[cfg(not(any(target_os = "macos", windows)))]
fn desktop_unlocked() -> bool {
    false
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::time::Duration;

    struct TestRoot(PathBuf);

    impl TestRoot {
        fn new() -> Self {
            let root =
                std::env::temp_dir().join(format!("lumo-remote-access-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir(&root).unwrap();
            Self(root)
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TestRoot {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[tokio::test]
    async fn explicit_permission_survives_restart_and_disable_revokes_existing_relays() {
        let root = TestRoot::new();
        let relay = restore(root.path());
        let mut state = relay.0.lock().await;
        assert!(state.require_access("unknown").is_err());
        let first = state.enable(root.path()).unwrap();
        let grant = state.require_access(&first.id).unwrap();
        let (send, _) = tokio::sync::mpsc::channel(1);
        let job = tokio::spawn(std::future::pending());
        let abort = job.abort_handle();
        state.connections.insert("mobile".into(), (send, job));
        let restart = restore(root.path());
        let restored = restart.0.lock().await;
        let restored_id = &restored.access.as_ref().unwrap().info.id;
        assert_ne!(restored_id, &first.id);
        assert!(restored.require_access(restored_id).is_ok());
        assert!(restored.require_access(&first.id).is_err());

        assert!(state.disable(root.path(), &first.id).unwrap());
        assert!(state.connections.is_empty());
        tokio::time::timeout(Duration::from_secs(1), grant.closed())
            .await
            .unwrap();
        assert!(!grant.active());
        assert!(state.require_access(&first.id).is_err());
        assert!(restore(root.path()).0.lock().await.access.is_none());
        tokio::time::timeout(Duration::from_secs(1), async {
            while !abort.is_finished() {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();

        let second = state.enable(root.path()).unwrap();
        assert!(!state.disable(root.path(), &first.id).unwrap());
        assert!(state.require_access(&first.id).is_err());
        assert!(state.require_access(&second.id).is_ok());
    }

    #[tokio::test]
    async fn unrecognized_persisted_permission_fails_closed() {
        let root = TestRoot::new();
        crate::credentials::write(root.path(), PREFERENCE, Some("unexpected")).unwrap();
        assert!(restore(root.path()).0.lock().await.access.is_none());
    }

    #[tokio::test]
    async fn failed_preference_write_still_revokes_live_access_and_can_be_retried() {
        let root = TestRoot::new();
        let unusable = TestRoot::new();
        crate::credentials::write(unusable.path(), PREFERENCE, Some(ENABLED)).unwrap();
        let marker = std::fs::read_dir(unusable.path().join("credentials"))
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path();
        std::fs::remove_file(&marker).unwrap();
        std::fs::create_dir(&marker).unwrap();
        let relay = restore(root.path());
        let mut state = relay.0.lock().await;
        let info = state.enable(root.path()).unwrap();
        assert!(state.disable(unusable.path(), &info.id).is_err());
        assert!(state.require_access(&info.id).is_err());
        assert!(!state.access.as_ref().unwrap().status().accepting);
        assert!(state.disable(root.path(), &info.id).unwrap());
        assert!(restore(root.path()).0.lock().await.access.is_none());
    }
}
