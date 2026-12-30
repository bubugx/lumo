//! Signed desktop updates. Only the main window can request an install.
//! Endpoints and public keys come from the application build, never IPC arguments.
use futures_util::StreamExt;
use serde::Serialize;
use serde_json::Value;
use std::{
    collections::BTreeSet,
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager, Webview};
use tauri_plugin_updater::{Update, Updater, UpdaterExt};
use tokio::io::AsyncWriteExt;
#[cfg(target_os = "macos")]
mod macos;

const MAX_PACKAGE: u64 = 512 * 1024 * 1024;
#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub phase: String,
    pub current_version: String,
    pub version: Option<String>,
    pub notes: Option<String>,
    pub downloaded: u64,
    pub total: Option<u64>,
    pub error: Option<String>,
    pub checked_at: Option<u64>,
    #[cfg(target_os = "macos")]
    #[serde(skip_serializing_if = "Option::is_none")]
    install_blocked: Option<macos::InstallBlock>,
}
#[derive(Default)]
pub struct Updates {
    operation: tokio::sync::Mutex<()>,
    status: Mutex<Status>,
    update: Mutex<Option<Update>>,
    pub installing: AtomicBool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallDeferred {
    active_session_ids: Vec<String>,
}

async fn active_session_ids(hub: &crate::Hub) -> Vec<String> {
    // Only this host's live executions are registered here. Session snapshots
    // can also show work delegated to another computer or already ended.
    hub.runs
        .lock()
        .await
        .values()
        .filter(|process| !*process.done.borrow())
        .map(|process| process.request.session_id.clone())
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect()
}

pub(crate) fn runs_changed(app: &AppHandle) {
    let _ = app.emit_to("main", "client-update-runs-changed", ());
}

fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
fn main_labels(view: &str, window: &str) -> Result<(), String> {
    if view != "main" || window != "main" {
        Err("只能从 Lumo 主窗口操作应用更新".into())
    } else {
        Ok(())
    }
}
// The main window gains a second webview when Browser opens. It is no
// longer a WebviewWindow, but the invoking main webview retains its identity.
fn main_only(view: &Webview) -> Result<(), String> {
    main_labels(view.label(), view.window().label())
}
#[cfg(test)]
mod caller_tests {
    #[test]
    fn only_the_main_webview_in_the_main_window_can_update() {
        assert!(super::main_labels("main", "main").is_ok());
        for (view, window) in [("lumo-browser", "main"), ("pet", "pet"), ("main", "other")] {
            assert!(super::main_labels(view, window).is_err());
        }
    }
}
fn cache(app: &AppHandle) -> PathBuf {
    app.state::<crate::Hub>()
        .file
        .parent()
        .unwrap()
        .join("updates")
}
fn allowed_url(url: &reqwest::Url) -> bool {
    url.username().is_empty()
        && url.password().is_none()
        && (url.scheme() == "https"
            || (url.scheme() == "http"
                && matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"))))
}
fn updater(app: &AppHandle, include_beta: bool) -> Result<Updater, String> {
    let key = app
        .config()
        .plugins
        .0
        .get("updater")
        .and_then(|config| config.get("pubkey"))
        .and_then(Value::as_str);
    if key.is_none_or(|key| key.trim().is_empty()) {
        return Err("此版本未配置签名更新，请向发布者获取新版安装包".into());
    }
    let endpoint = option_env!("LUMO_UPDATE_SERVICE")
        .unwrap_or_else(crate::remote::configured_service)
        .trim_end_matches('/');
    let mut url: reqwest::Url =
        format!("{endpoint}/v1/client-updates/{{{{target}}}}/{{{{arch}}}}/{{{{current_version}}}}")
            .parse()
            .map_err(|_| "应用更新服务配置无效")?;
    if !allowed_url(&url) {
        return Err("更新服务必须使用 HTTPS".into());
    }
    if include_beta {
        url.set_query(Some("channel=beta"));
    }
    let builder = app
        .updater_builder()
        .version_comparator(move |current, release| {
            (include_beta || release.version.pre.is_empty())
                && release.version.cmp_precedence(&current).is_gt()
        })
        .on_before_exit({
            let app = app.clone();
            move || {
                #[cfg(windows)]
                journal_windows_installers(&app);
                // Windows exits from inside the official installer. Keep the verified
                // download until the new version starts, so launch failures remain retryable.
                app.cleanup_before_exit();
            }
        });
    builder
        .endpoints(vec![url])
        .map_err(|e| e.to_string())?
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|e| e.to_string())
}
fn clear_cache(dir: &Path) -> Result<(), String> {
    if dir.exists() {
        fs::remove_dir_all(dir).map_err(|e| format!("清理更新缓存失败：{e}"))?;
    }
    Ok(())
}
fn status(app: &AppHandle) -> Status {
    let state = app.state::<Updates>();
    let mut s = state.status.lock().unwrap().clone();
    s.current_version = app.package_info().version.to_string();
    if s.phase.is_empty() {
        s.phase = "idle".into();
    }
    #[cfg(target_os = "macos")]
    if s.phase == "ready" {
        s.install_blocked = macos::check_install_location().err();
    }
    s
}
fn change(app: &AppHandle, f: impl FnOnce(&mut Status)) -> Status {
    #[cfg(target_os = "macos")]
    let started = Instant::now();
    {
        let state = app.state::<Updates>();
        let mut s = state.status.lock().unwrap();
        f(&mut s);
    }
    let s = status(app);
    #[cfg(target_os = "macos")]
    if let Some(block) = s.install_blocked {
        app.state::<crate::diagnostics::Diagnostics>()
            .outcome(block.operation, started, false);
    }
    let _ = app.emit_to("main", "client-update", &s);
    s
}
fn failure(app: &AppHandle, message: String) -> String {
    change(app, |s| {
        s.phase = "error".into();
        s.error = Some(message.clone());
    });
    message
}
fn assign(app: &AppHandle, update: Update, cached_bytes: Option<u64>) -> Status {
    let version = update.version.clone();
    let notes = update.body.clone();
    *app.state::<Updates>().update.lock().unwrap() = Some(update);
    change(app, |s| {
        s.phase = if cached_bytes.is_some() {
            "ready"
        } else {
            "available"
        }
        .into();
        s.version = Some(version);
        s.notes = notes;
        s.error = None;
        s.downloaded = cached_bytes.unwrap_or(0);
        s.total = cached_bytes;
    })
}
fn restore(app: &AppHandle, updater: &Updater, offered: Option<&Update>) -> Result<bool, String> {
    let dir = cache(app);
    // An interrupted download is never treated as an installable package.
    let _ = fs::remove_file(dir.join("package.part"));
    if !dir.join("release.json").is_file() {
        if dir.exists() {
            clear_cache(&dir)?;
        }
        return Ok(false);
    }
    let result = (|| {
        let meta = fs::metadata(dir.join("release.json")).map_err(|e| e.to_string())?;
        if meta.len() > 32768 {
            return Err("更新元数据损坏".into());
        }
        let raw: Value =
            serde_json::from_slice(&fs::read(dir.join("release.json")).map_err(|e| e.to_string())?)
                .map_err(|e| e.to_string())?;
        let Some(update) = updater.restore_update(raw).map_err(|e| e.to_string())? else {
            return Ok(false);
        };
        if offered.is_some_and(|offered| {
            offered.version != update.version
                || offered.signature != update.signature
                || offered.download_url != update.download_url
        }) {
            return Ok(false);
        }
        if !allowed_url(&update.download_url) {
            return Err("更新包地址无效".into());
        }
        let bytes = read_package(&dir)?;
        update
            .verify(&bytes)
            .map_err(|_| "缓存更新包签名校验失败，请重新下载".to_string())?;
        assign(app, update, Some(bytes.len() as u64));
        Ok(true)
    })();
    match result {
        Ok(true) => Ok(true),
        Ok(false) => {
            clear_cache(&dir)?;
            Ok(false)
        }
        Err(e) => {
            clear_cache(&dir)?;
            Err(e)
        }
    }
}
#[cfg(windows)]
fn journal_windows_installers(app: &AppHandle) {
    let Some(version) = status(app).version else {
        return;
    };
    let prefix = format!("{}-{}-updater-", app.package_info().name, version);
    let names: Vec<String> = fs::read_dir(std::env::temp_dir())
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().to_str()?.to_string();
            (name.starts_with(&prefix) && entry.file_type().ok()?.is_dir()).then_some(name)
        })
        .collect();
    let journal = app
        .state::<crate::Hub>()
        .file
        .with_file_name("update-install-cleanup.json");
    let _ = crate::storage::save(
        &journal,
        &serde_json::json!({"version":version,"names":names}),
    );
}
#[cfg(windows)]
fn cleanup_windows_installers(app: &AppHandle) {
    let journal = app
        .state::<crate::Hub>()
        .file
        .with_file_name("update-install-cleanup.json");
    let Ok(bytes) = fs::read(&journal) else {
        return;
    };
    if bytes.len() > 32768 {
        return;
    }
    let Ok(value) = serde_json::from_slice::<Value>(&bytes) else {
        return;
    };
    let Some(version) = value["version"].as_str() else {
        return;
    };
    // Wait until the relaunched binary reports the installed version.
    if app.package_info().version.to_string() != version {
        return;
    }
    let prefix = format!("{}-{}-updater-", app.package_info().name, version);
    let mut pending = vec![];
    for name in value["names"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
    {
        if !name.starts_with(&prefix) || name.contains(['/', '\\']) || name.contains("..") {
            continue;
        }
        let path = std::env::temp_dir().join(name);
        if fs::symlink_metadata(&path).is_ok_and(|m| m.is_dir() && !m.file_type().is_symlink())
            && fs::remove_dir_all(&path).is_err()
        {
            pending.push(name);
        }
    }
    if pending.is_empty() {
        let _ = fs::remove_file(journal);
    } else {
        let _ = crate::storage::save(
            &journal,
            &serde_json::json!({"version":version,"names":pending}),
        );
    }
}
fn read_package(dir: &Path) -> Result<Vec<u8>, String> {
    let path = dir.join("package.bin");
    let size = fs::metadata(&path).map_err(|e| e.to_string())?.len();
    if size == 0 || size > MAX_PACKAGE {
        return Err("更新包大小异常，请重新下载".into());
    }
    fs::read(path).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn client_update_status(window: Webview, app: AppHandle) -> Result<Status, String> {
    main_only(&window)?;
    Ok(status(&app))
}
#[tauri::command]
pub async fn client_update_active_sessions(
    window: Webview,
    app: AppHandle,
) -> Result<Vec<String>, String> {
    main_only(&window)?;
    Ok(active_session_ids(&app.state::<crate::Hub>()).await)
}
#[tauri::command]
pub async fn client_update_check(
    window: Webview,
    app: AppHandle,
    include_beta: Option<bool>,
) -> Result<Status, String> {
    main_only(&window)?;
    let state = app.state::<Updates>();
    let _guard = state.operation.try_lock().map_err(|_| "更新操作正在进行")?;
    *state.update.lock().unwrap() = None;
    change(&app, |s| {
        s.phase = "checking".into();
        s.version = None;
        s.notes = None;
        s.downloaded = 0;
        s.total = None;
        s.error = None;
    });
    #[cfg(windows)]
    cleanup_windows_installers(&app);
    let result = async {
        let updater = updater(&app, include_beta.unwrap_or(false))?;
        let offered = updater.check().await;
        // A successful online check decides which release may be restored. A
        // verified download can still be restored when the service is offline.
        let offline = matches!(&offered, Err(tauri_plugin_updater::Error::Reqwest(error))
            if error.is_connect() || error.is_timeout());
        if offline || matches!(&offered, Ok(Some(_))) {
            let handle = app.clone();
            let expected = offered.as_ref().ok().cloned().flatten();
            match tauri::async_runtime::spawn_blocking(move || {
                restore(&handle, &updater, expected.as_ref())
            })
            .await
            {
                Ok(Ok(true)) => return Ok(change(&app, |s| s.checked_at = Some(now()))),
                Ok(Err(error)) => {
                    change(&app, |s| s.error = Some(error));
                }
                Err(error) => return Err(format!("读取更新缓存失败：{error}")),
                _ => {}
            }
        }
        let update = offered.map_err(|_| "检查更新失败，请检查网络后重试".to_string())?;
        if let Some(update) = update {
            if !allowed_url(&update.download_url) {
                return Err("更新包必须使用 HTTPS 地址".into());
            }
            assign(&app, update, None);
        } else {
            clear_cache(&cache(&app))?;
            change(&app, |s| {
                s.phase = "latest".into();
            });
        }
        Ok(change(&app, |s| s.checked_at = Some(now())))
    }
    .await;
    result.map_err(|e| failure(&app, e))
}
async fn download(app: &AppHandle, update: &Update) -> Result<(), String> {
    let dir = cache(app);
    clear_cache(&dir)?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o700)).map_err(|e| e.to_string())?;
    }
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(20))
        .timeout(Duration::from_secs(1800))
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            if attempt.previous().len() >= 5 || !allowed_url(attempt.url()) {
                attempt.error("更新下载重定向地址无效")
            } else {
                attempt.follow()
            }
        }))
        .build()
        .map_err(|e| e.to_string())?;
    let response = client
        .get(update.download_url.clone())
        .send()
        .await
        .map_err(|_| "下载更新失败，请检查网络后重试")?
        .error_for_status()
        .map_err(|_| "更新包暂时无法下载，请稍后重试")?;
    let total = response.content_length();
    if total.is_some_and(|n| n == 0 || n > MAX_PACKAGE) {
        return Err("更新包大小异常".into());
    }
    change(app, |s| {
        s.total = total;
        s.downloaded = 0;
    });
    let mut stream = response.bytes_stream();
    let mut file = tokio::fs::File::create(dir.join("package.part"))
        .await
        .map_err(|e| e.to_string())?;
    let mut received = 0u64;
    let mut last = Instant::now();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|_| "更新下载中断，可重新下载")?;
        received += chunk.len() as u64;
        if received > MAX_PACKAGE {
            return Err("更新包超过 512 MiB 限额".into());
        }
        file.write_all(&chunk)
            .await
            .map_err(|_| "保存更新包失败，请检查磁盘空间")?;
        if last.elapsed() >= Duration::from_millis(150) {
            change(app, |s| s.downloaded = received);
            last = Instant::now();
        }
    }
    file.sync_all().await.map_err(|e| e.to_string())?;
    drop(file);
    if received == 0 || total.is_some_and(|n| n != received) {
        return Err("更新包下载不完整，请重试".into());
    }
    change(app, |s| {
        s.downloaded = received;
        s.phase = "verifying".into();
    });
    let bytes = tokio::fs::read(dir.join("package.part"))
        .await
        .map_err(|e| e.to_string())?;
    let verification_started = Instant::now();
    let verified = update.verify(&bytes);
    app.state::<crate::diagnostics::Diagnostics>().outcome(
        "client_update_verify",
        verification_started,
        verified.is_ok(),
    );
    verified
        .map_err(|_| "更新包签名或版本校验失败，已阻止安装，请重新下载或联系发布者".to_string())?;
    fs::rename(dir.join("package.part"), dir.join("package.bin")).map_err(|e| e.to_string())?;
    crate::storage::save(&dir.join("release.json"), &update.raw_json)?;
    change(app, |s| {
        s.phase = "ready".into();
        s.total = Some(received);
    });
    Ok(())
}
#[tauri::command]
pub async fn client_update_download(window: Webview, app: AppHandle) -> Result<Status, String> {
    main_only(&window)?;
    let state = app.state::<Updates>();
    let _guard = state.operation.try_lock().map_err(|_| "更新操作正在进行")?;
    let update = state.update.lock().unwrap().clone().ok_or("请先检查更新")?;
    if status(&app).phase == "ready" {
        return Ok(status(&app));
    }
    change(&app, |s| {
        s.phase = "downloading".into();
        s.error = None;
        s.downloaded = 0;
        s.total = None;
    });
    if let Err(error) = download(&app, &update).await {
        let _ = clear_cache(&cache(&app));
        return Err(failure(&app, error));
    }
    Ok(status(&app))
}
#[tauri::command]
pub async fn client_update_install(
    window: Webview,
    app: AppHandle,
) -> Result<InstallDeferred, String> {
    main_only(&window)?;
    let state = app.state::<Updates>();
    let _guard = state.operation.try_lock().map_err(|_| "更新操作正在进行")?;
    let started = Instant::now();
    let ready = status(&app);
    if ready.phase != "ready" {
        return Err("请先完成更新下载和校验".into());
    }
    #[cfg(target_os = "macos")]
    if let Some(block) = ready.install_blocked {
        app.state::<crate::diagnostics::Diagnostics>()
            .outcome(block.operation, started, false);
        let _ = app.emit_to("main", "client-update", &ready);
        return Err(block.message.into());
    }
    let hub = app.state::<crate::Hub>();
    let _lifecycle = hub.lifecycle.lock().await;
    let active_session_ids = active_session_ids(&hub).await;
    if !active_session_ids.is_empty() {
        return Ok(InstallDeferred { active_session_ids });
    }
    let update = state.update.lock().unwrap().clone().ok_or("请先检查更新")?;
    let bytes = read_package(&cache(&app))?;
    state.installing.store(true, Ordering::SeqCst);
    change(&app, |s| {
        s.phase = "installing".into();
        s.error = None;
    });
    #[cfg(target_os = "macos")]
    let directory = cache(&app);
    let result = tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        #[cfg(target_os = "macos")]
        {
            update.verify(&bytes).map_err(|error| error.to_string())?;
            macos::verify_update(&bytes, &directory, &update.version)?;
        }
        update.install(bytes).map_err(|error| error.to_string())
    })
    .await;
    app.state::<crate::diagnostics::Diagnostics>().outcome(
        "client_update_install",
        started,
        matches!(&result, Ok(Ok(()))),
    );
    match result {
        Ok(Ok(())) => {
            // The installer handles rollback and its extraction directories. Delete
            // our download before restart; retry cleanup on startup if it fails.
            let _ = clear_cache(&cache(&app));
            app.state::<crate::diagnostics::Diagnostics>()
                .phase("client_update_restart", Instant::now());
            app.restart();
        }
        other => {
            state.installing.store(false, Ordering::SeqCst);
            let error = format!(
                "安装更新失败，当前版本已保留：{}",
                match other {
                    Ok(Err(e)) => e.to_string(),
                    Err(e) => e.to_string(),
                    _ => unreachable!(),
                }
            );
            change(&app, |s| {
                s.phase = "ready".into();
                s.error = Some(error.clone());
            });
            Err(error)
        }
    }
}
#[tauri::command]
pub async fn client_update_discard(window: Webview, app: AppHandle) -> Result<Status, String> {
    main_only(&window)?;
    let state = app.state::<Updates>();
    let _guard = state.operation.try_lock().map_err(|_| "更新操作正在进行")?;
    clear_cache(&cache(&app))?;
    let available = state.update.lock().unwrap().is_some();
    Ok(change(&app, |s| {
        s.phase = if available { "available" } else { "idle" }.into();
        s.downloaded = 0;
        s.total = None;
        s.error = None;
    }))
}
