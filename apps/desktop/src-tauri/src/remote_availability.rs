//! Power assertions belong to the host, never to a window or a JS timer.
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{AppHandle, Emitter, Manager, State};
mod platform;
mod startup;
pub mod wake;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct Settings {
    pub on_power: bool,
    pub during_tasks: bool,
    pub launch_at_login: bool,
    pub wake_bridge: bool,
    pub wake_mac: String,
    pub wake_broadcast: String,
}
impl Default for Settings {
    fn default() -> Self {
        Self {
            on_power: false,
            during_tasks: true,
            launch_at_login: false,
            wake_bridge: false,
            wake_mac: String::new(),
            wake_broadcast: "255.255.255.255".into(),
        }
    }
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub settings: Settings,
    pub platform: String,
    pub supported: bool,
    pub power_source: String,
    pub preventing_sleep: bool,
    pub active_tasks: usize,
    pub error: String,
    pub login_recovery: bool,
    pub unattended_logout: bool,
    pub native_tasks: bool,
    pub checked_at: u64,
}
pub struct Availability {
    file: PathBuf,
    status: Arc<Mutex<Status>>,
    update: tokio::sync::Mutex<()>,
    signal: std::sync::mpsc::Sender<usize>,
}
impl Availability {
    pub fn status(&self) -> Status {
        self.status
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }
}
fn desired(settings: &Settings, ac: Option<bool>, tasks: usize, access: bool) -> bool {
    (access && settings.on_power && ac == Some(true)) || (settings.during_tasks && tasks > 0)
}
pub fn start(app: &AppHandle, root: PathBuf) {
    let file = root.join("remote-availability.json");
    let settings: Settings = std::fs::read(&file)
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default();
    let supported = cfg!(any(target_os = "macos", target_os = "windows"));
    let status = Arc::new(Mutex::new(Status {
        settings: settings.clone(),
        platform: std::env::consts::OS.into(),
        supported,
        power_source: "unknown".into(),
        preventing_sleep: false,
        active_tasks: 0,
        error: String::new(),
        login_recovery: startup::installed(app),
        unattended_logout: false,
        native_tasks: true,
        checked_at: 0,
    }));
    let (tx, rx) = std::sync::mpsc::channel();
    app.manage(Availability {
        file,
        status: status.clone(),
        update: Default::default(),
        signal: tx.clone(),
    });
    let owner = app.clone();
    std::thread::spawn(move || {
        let mut guard = platform::PowerGuard::default();
        let mut tasks = 0;
        loop {
            match rx.recv_timeout(Duration::from_secs(3)) {
                Ok(count) => {
                    tasks = count;
                }
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
                Err(_) => {}
            }
            let current = status
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .settings
                .clone();
            let ac = platform::on_ac();
            let error = guard
                .set(desired(
                    &current,
                    ac,
                    tasks,
                    crate::remote::access::has_connections(&owner),
                ))
                .err()
                .unwrap_or_default();
            let mut next = Status {
                settings: current.clone(),
                platform: std::env::consts::OS.into(),
                supported,
                power_source: match ac {
                    Some(true) => "ac",
                    Some(false) => "battery",
                    None => "unknown",
                }
                .into(),
                preventing_sleep: guard.active(),
                active_tasks: tasks,
                error,
                login_recovery: status
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .login_recovery,
                unattended_logout: false,
                native_tasks: true,
                checked_at: crate::host_store::now(),
            };
            let changed = {
                let mut old = status.lock().unwrap_or_else(|e| e.into_inner());
                let changed = old.preventing_sleep != next.preventing_sleep
                    || old.power_source != next.power_source
                    || old.error != next.error
                    || old.active_tasks != next.active_tasks;
                // A settings write may have completed while the OS call ran.
                // Never replace that newer configuration with this tick's copy.
                next.settings = old.settings.clone();
                next.login_recovery = old.login_recovery;
                *old = next.clone();
                changed
            };
            if changed {
                let _ = owner.emit("remote-availability", &next);
            }
        }
    });
    let owner = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            let hub = owner.state::<crate::Hub>();
            let tasks = hub.runs.lock().await.len();
            if tx.send(tasks).is_err() {
                break;
            }
            tokio::time::sleep(Duration::from_secs(3)).await;
        }
    });
}
#[tauri::command]
pub fn remote_availability_status(state: State<'_, Availability>) -> Status {
    state.status()
}
#[tauri::command]
pub async fn remote_availability_update(
    app: AppHandle,
    settings: Settings,
) -> Result<Status, String> {
    if !settings.wake_mac.is_empty() {
        wake::packet(&settings.wake_mac)?;
    }
    wake::destination(&settings.wake_broadcast)?;
    let state = app.state::<Availability>();
    let _lock = state.update.lock().await;
    let old = state.status().settings;
    let owner = app.clone();
    let next = settings.clone();
    let previous = old.clone();
    let file = state.file.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if next.launch_at_login != previous.launch_at_login {
            startup::set(&owner, next.launch_at_login)?;
        }
        if let Err(e) = crate::storage::save(&file, &json!(next)) {
            if next.launch_at_login != previous.launch_at_login {
                let _ = startup::set(&owner, previous.launch_at_login);
            }
            return Err(e);
        }
        Ok::<_, String>(())
    })
    .await
    .map_err(|e| e.to_string())??;
    {
        let mut status = state.status.lock().map_err(|_| "远程状态不可用")?;
        status.settings = settings.clone();
        status.login_recovery = startup::installed(&app);
    }
    let tasks = app.state::<crate::Hub>().runs.lock().await.len();
    state.signal.send(tasks).map_err(|_| "电源管理线程已停止")?;
    let status = state.status();
    let _ = app.emit("remote-availability", &status);
    Ok(status)
}
pub async fn dispatch(app: &AppHandle, method: &str, args: Value) -> Result<Value, String> {
    match method {
        "availability_status" => Ok(json!(app.state::<Availability>().status())),
        "availability_update" => {
            // Remote clients can control availability, but installation of a
            // login item and the LAN bridge remain explicit local actions.
            let mut settings = app.state::<Availability>().status().settings;
            settings.on_power = args["onPower"].as_bool().ok_or("远程可用设置无效")?;
            Ok(json!(
                remote_availability_update(app.clone(), settings).await?
            ))
        }
        "wake_device" => {
            if !app.state::<Availability>().status().settings.wake_bridge {
                return Err("这台电脑尚未开启局域网唤醒桥，请先在电脑端设置".into());
            }
            wake::send(
                args["mac"].as_str().ok_or("缺少目标网卡地址")?,
                args["broadcast"].as_str().unwrap_or("255.255.255.255"),
            )
            .await
        }
        _ => Err("远程可用操作不存在".into()),
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn power_policy_distinguishes_idle_availability_from_work() {
        let mut s = Settings::default();
        assert!(!desired(&s, Some(true), 0, true));
        assert!(desired(&s, Some(false), 1, false));
        s.on_power = true;
        assert!(desired(&s, Some(true), 0, true));
        assert!(!desired(&s, Some(true), 0, false));
        assert!(!desired(&s, Some(false), 0, true));
        assert!(!desired(&s, None, 0, true));
        s.during_tasks = false;
        assert!(!desired(&s, Some(false), 2, true));
    }
}
