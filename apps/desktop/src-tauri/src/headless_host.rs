//! Local client transport for the single Lumo application instance.
//! The same instance exposes this endpoint with a visible or hidden workbench.
use crate::{
    host_transport::{self, Endpoint},
    remote_tasks,
    Hub,
};
use serde_json::{json, Value};
use std::{
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
};
use tauri::{AppHandle, Manager};
use tokio::net::TcpListener;

static SHUTTING_DOWN: AtomicBool = AtomicBool::new(false);

pub struct Presentation {
    background: AtomicBool,
    pub private_display: bool,
    ready: AtomicBool,
}
impl Presentation {
    pub fn new(background: bool, private_display: bool) -> Self {
        Self {
            background: AtomicBool::new(background),
            private_display,
            ready: AtomicBool::new(false),
        }
    }
    pub fn background(&self) -> bool {
        self.background.load(Ordering::Acquire)
    }
    pub fn reveal(&self) {
        self.background.store(false, Ordering::Release);
    }
    pub fn workbench_loading(&self) {
        self.ready.store(false, Ordering::Release);
    }
}

#[tauri::command]
pub fn host_workbench_ready(
    view: tauri::Webview,
    state: tauri::State<'_, Presentation>,
) -> Result<(), String> {
    if view.label() != "main" {
        return Err("只有工作台可以发布准备状态".into());
    }
    state.ready.store(true, Ordering::Release);
    Ok(())
}

pub fn remove_endpoint(root: &Path) {
    let _ = std::fs::remove_file(Endpoint::path(root));
}

pub use crate::host_profile::configured_root as data_root;

async fn dispatch(app: &AppHandle, method: &str, params: Value) -> Result<Value, String> {
    match method {
        "host.ping" => Ok(json!({"ok":true})),
        "host.describe" => {
            let store = app.state::<Hub>().host.clone();
            let cursor = tokio::task::spawn_blocking(move || store.head())
                .await
                .map_err(|error| error.to_string())??;
            let presentation = app.state::<Presentation>();
            let visible = app
                .get_webview_window("main")
                .and_then(|window| window.is_visible().ok())
                .unwrap_or(false);
            Ok(json!({
                "protocolVersion": 1,
                "hostVersion": env!("CARGO_PKG_VERSION"),
                "pid": std::process::id(),
                "head": cursor,
                "windowVisible": visible,
                "privateDisplay": presentation.private_display,
                "workbenchReady": presentation.ready.load(Ordering::Acquire),
                "capabilities": [
                    "host_rpc_v1",
                    "project_create_v1",
                    "remote_tasks_v1",
                    "event_replay_v1",
                    "background_runs_v1",
                    "native_composer_v1",
                    "native_conversations_v1",
                    "team_collaboration_v1",
                    "team_chat_v1"
                ]
            }))
        }
        "host.activate" => {
            if app.state::<Presentation>().private_display {
                return Ok(
                    json!({"activated":false,"pid":std::process::id(),"privateDisplay":true}),
                );
            }
            crate::focus_main(app.clone())?;
            Ok(json!({"activated":true,"pid":std::process::id()}))
        }
        "collaboration.set_enabled" => {
            let enabled = params["enabled"].as_bool().ok_or("缺少 enabled 开关")?;
            crate::team_collaboration::set_enabled(app, enabled).await
        }
        "collaboration.set_profile" => crate::team_collaboration::set_profile(app, &params).await,
        "collaboration.state" if params["refresh"] == true => {
            crate::team_collaboration::refresh(app).await
        }
        "collaboration.state" => crate::team_collaboration::state(app),
        "collaboration.delivery" => crate::team_collaboration::delivery_access(app, &params).await,
        "collaboration.context" => {
            crate::team_collaboration::private_context::dispatch(app, &params).await
        }
        "collaboration.chat.state" => crate::team_collaboration::chat::state(
            app,
            params["teamId"].as_str().map(str::to_owned),
            params["before"].as_i64(),
            params["recallFrom"].as_i64(),
        ),
        "collaboration.chat.topics" => crate::team_collaboration::chat::topics(
            app, params["teamId"].as_str().ok_or("请选择团队群聊")?,
            params["discussionId"].as_str(), params["before"].as_i64(),
            params["recallFrom"].as_i64(),
        ),
        "collaboration.chat.send" => {
            let team = params["teamId"].as_str().ok_or("请选择团队群聊")?;
            let draft = serde_json::from_value(params["draft"].clone()).map_err(|_| "群消息格式无效")?;
            crate::team_collaboration::chat::enqueue(app, team, draft)?;
            Ok(json!({"queued":true}))
        }
        "collaboration.chat.recall" => {
            let team = params["teamId"].as_str().ok_or("请选择团队群聊")?;
            let message = params["messageId"].as_str().ok_or("请选择群消息")?;
            crate::team_collaboration::chat::recall_sent(app, team, message).await?;
            Ok(json!({"recalled":true}))
        }
        "collaboration.chat.file" => {
            let team = params["teamId"].as_str().ok_or("请选择团队群聊")?;
            let message = params["messageId"].as_str().ok_or("请选择群消息")?;
            let file = params["file"].as_u64().and_then(|v| usize::try_from(v).ok()).ok_or("请选择附件")?;
            let data = crate::team_collaboration::chat_files::fetch(app,team,message,file).await?;
            Ok(json!({"data":data}))
        }
        "collaboration.chat.reply_settings" => {
            let team = params["teamId"].as_str().ok_or("请选择团队群聊")?;
            crate::team_collaboration::chat_reply::configure(app, team, params.get("settings")).await
        }
        "collaboration.comment.image" => {
            let team = params["teamId"].as_str().ok_or("请选择团队")?;
            let task = params["taskId"].as_str().ok_or("请选择团队任务")?;
            let comment = params["messageId"].as_str().ok_or("请选择评论")?;
            let file = params["file"].as_u64().and_then(|v| usize::try_from(v).ok()).ok_or("请选择附件")?;
            let data = crate::team_collaboration::comment_files::fetch(app, team, task, comment, file).await?;
            Ok(json!({"data":data}))
        }
        "collaboration.chat.read" => {
            let team = params["teamId"].as_str().ok_or("请选择团队群聊")?;
            let seq = params["seq"].as_i64().ok_or("群消息序号无效")?;
            crate::team_collaboration::chat::mark_read(app, team, seq)?;
            Ok(json!({"ok":true}))
        }
        "collaboration.command" => {
            crate::team_collaboration::command(
                app,
                params["request"].clone(),
                params["localId"].as_str().map(str::to_owned),
            )
            .await
        }
        _ => remote_tasks::local_request(app, method, params).await,
    }
}

fn shutdown(app: &AppHandle, code: i32) {
    if !SHUTTING_DOWN.swap(true, Ordering::AcqRel) {
        #[cfg(windows)]
        if app.state::<Presentation>().background() {
            let app = app.clone();
            // A detached Windows Host can stop accepting connections while
            // its native event loop still holds the profile lease.
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_secs(10));
                crate::close_native_runtime(&app);
                std::process::exit(code);
            });
        }
        app.exit(code);
    }
}

pub fn start(app: AppHandle, root: PathBuf) {
    tauri::async_runtime::spawn(async move {
        let result = serve(&app, &root).await;
        // Windows may terminate the native loop without delivering RunEvent::Exit
        // in a noninteractive session. The app still owns the data lease here.
        #[cfg(windows)]
        remove_endpoint(&root);
        match result {
            Ok(reason) => {
                app.state::<crate::diagnostics::Diagnostics>()
                    .phase(reason, std::time::Instant::now());
                shutdown(&app, 0);
            }
            Err(error) => {
                app.state::<crate::diagnostics::Diagnostics>()
                    .outcome("host_start_failed", std::time::Instant::now(), false);
                eprintln!("无法运行 Lumo Host：{error}");
                shutdown(&app, 1);
            }
        }
    });
}

async fn serve(app: &AppHandle, root: &Path) -> Result<&'static str, String> {
    #[cfg(unix)]
    let mut terminate = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        .map_err(|error| error.to_string())?;
    #[cfg(unix)]
    let mut interrupt = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::interrupt())
        .map_err(|error| error.to_string())?;
    let host = async {
        loop {
            match listen(app, root).await {
                Ok(()) => return Ok("host_exit_shutdown"),
                Err(error) if app.state::<Presentation>().background() => return Err(error),
                Err(_) => {
                    app.state::<crate::diagnostics::Diagnostics>()
                        .outcome("host_start_retry", std::time::Instant::now(), false);
                    tokio::time::sleep(std::time::Duration::from_secs(5)).await;
                }
            }
        }
    };
    #[cfg(unix)]
    return tokio::select! {
        result = host => result,
        _ = terminate.recv() => Ok("host_exit_sigterm"),
        _ = interrupt.recv() => Ok("host_exit_sigint"),
    };
    #[cfg(not(unix))]
    host.await
}

async fn listen(app: &AppHandle, root: &Path) -> Result<(), String> {
    let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))
        .await
        .map_err(|error| error.to_string())?;
    let endpoint = Endpoint::new(
        listener
            .local_addr()
            .map_err(|error| error.to_string())?
            .port(),
    );
    crate::storage::save(
        &Endpoint::path(root),
        &serde_json::to_value(&endpoint).map_err(|error| error.to_string())?,
    )?;
    let diagnostics = app.state::<crate::diagnostics::Diagnostics>();
    let app = app.clone();
    host_transport::serve(listener, endpoint, &diagnostics, move |method, params| {
        let app = app.clone();
        async move { dispatch(&app, &method, params).await }
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn endpoint_file_is_private_and_versioned() {
        let root =
            std::env::temp_dir().join(format!("lumo-headless-endpoint-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let record = Endpoint::new(1234);
        crate::storage::save(
            &Endpoint::path(&root),
            &serde_json::to_value(record).unwrap(),
        )
        .unwrap();
        let parsed = Endpoint::read(&root).unwrap().public_info();
        assert_eq!(parsed["protocol"], 1);
        assert_eq!(parsed["transport"], "tcp-loopback");
        assert!(parsed.get("token").is_none());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                std::fs::metadata(Endpoint::path(&root))
                    .unwrap()
                    .permissions()
                    .mode()
                    & 0o777,
                0o600
            );
        }
        std::fs::remove_dir_all(root).unwrap();
    }
}
