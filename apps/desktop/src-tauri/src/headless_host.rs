//! Headless Host bootstrap and local client transport.
//!
//! The Host owns the durable runtime that the desktop window already uses.
//! This module only adds a transport and lifecycle entry point. It delegates
//! project and task operations to the existing remote task facade so the
//! desktop, mobile relay, and local CLI share one execution path.
use crate::{remote_tasks, Hub};
use serde_json::{json, Value};
use std::{
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
};
use tauri::{AppHandle, Manager};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    time::{timeout, Duration},
};

const MAX_FRAME: usize = 4 * 1024 * 1024;
const ENDPOINT_FILE: &str = "host-runtime/endpoint.json";
static EXIT_ALLOWED: AtomicBool = AtomicBool::new(false);

pub fn exit_allowed() -> bool {
    EXIT_ALLOWED.load(Ordering::Acquire)
}

pub fn data_root(home: &Path, identifier: &str) -> PathBuf {
    std::env::var_os("LUMO_HOST_DATA_ROOT")
        .map(PathBuf::from)
        .unwrap_or_else(|| crate::data_home::root(home, identifier))
}

#[derive(Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct Endpoint {
    protocol: u32,
    transport: &'static str,
    host: String,
    port: u16,
    token: String,
    pid: u32,
    started_at: u64,
}

fn endpoint_path(root: &Path) -> PathBuf {
    root.join(ENDPOINT_FILE)
}

fn write_endpoint(root: &Path, endpoint: &Endpoint) -> Result<(), String> {
    let path = endpoint_path(root);
    let parent = path.parent().ok_or("Host 目录不可用")?;
    std::fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    let bytes = serde_json::to_vec_pretty(endpoint).map_err(|error| error.to_string())?;
    let temporary = path.with_extension("json.tmp");
    std::fs::write(&temporary, bytes).map_err(|error| error.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&temporary, std::fs::Permissions::from_mode(0o600))
            .map_err(|error| error.to_string())?;
    }
    std::fs::rename(temporary, path).map_err(|error| error.to_string())
}

fn response(id: &Value, result: Result<Value, String>) -> Value {
    match result {
        Ok(result) => json!({"type":"response", "id":id, "result":result}),
        Err(error) => json!({"type":"response", "id":id, "error":error}),
    }
}

async fn read_frame(socket: &mut TcpStream) -> Result<Value, String> {
    let length = socket.read_u32().await.map_err(|error| error.to_string())? as usize;
    if length == 0 || length > MAX_FRAME {
        return Err("Host 请求帧无效".into());
    }
    let mut payload = vec![0; length];
    socket
        .read_exact(&mut payload)
        .await
        .map_err(|error| error.to_string())?;
    serde_json::from_slice(&payload).map_err(|error| format!("Host 请求 JSON 无效：{error}"))
}

async fn write_frame(socket: &mut TcpStream, value: &Value) -> Result<(), String> {
    let payload = serde_json::to_vec(value).map_err(|error| error.to_string())?;
    if payload.len() > MAX_FRAME {
        return Err("Host 响应过大".into());
    }
    socket
        .write_u32(payload.len() as u32)
        .await
        .map_err(|error| error.to_string())?;
    socket
        .write_all(&payload)
        .await
        .map_err(|error| error.to_string())
}

async fn dispatch(app: &AppHandle, method: &str, params: Value) -> Result<Value, String> {
    match method {
        "host.ping" => Ok(json!({"ok":true})),
        "host.describe" => {
            let store = app.state::<Hub>().host.clone();
            let cursor = tokio::task::spawn_blocking(move || store.head())
                .await
                .map_err(|error| error.to_string())??;
            Ok(json!({
                "protocolVersion": 1,
                "hostVersion": env!("CARGO_PKG_VERSION"),
                "pid": std::process::id(),
                "head": cursor,
                "capabilities": [
                    "host_rpc_v1",
                    "project_create_v1",
                    "remote_tasks_v1",
                    "event_replay_v1",
                    "background_runs_v1",
                    "native_composer_v1",
                    "native_conversations_v1"
                ]
            }))
        }
        "project.list" => {
            remote_tasks::dispatch(
                app,
                "local-host",
                "native_projects",
                json!({"includePaths":true}),
            )
            .await
        }
        "host.catalog" => {
            remote_tasks::dispatch(app, "local-host", "native_catalog", json!({})).await
        }
        "host.models" => remote_tasks::dispatch(app, "local-host", "native_models", params).await,
        "host.composer" => {
            remote_tasks::dispatch(app, "local-host", "native_composer", params).await
        }
        "project.create" => {
            let mut params = params;
            params["includePath"] = json!(true);
            remote_tasks::dispatch(app, "local-host", "native_project_create", params).await
        }
        "run.submit" => {
            let mut args = params;
            args["requestId"] = args
                .get("requestId")
                .cloned()
                .unwrap_or_else(|| json!(uuid::Uuid::new_v4().to_string()));
            remote_tasks::dispatch(app, "local-host", "native_run", args).await
        }
        "task.list" => remote_tasks::dispatch(app, "local-host", "native_tasks", json!({})).await,
        "run.status" => {
            let tasks =
                remote_tasks::dispatch(app, "local-host", "native_run_status", params).await?;
            Ok(tasks["tasks"]
                .as_array()
                .and_then(|tasks| tasks.first())
                .cloned()
                .unwrap_or(Value::Null))
        }
        "session.read" => {
            remote_tasks::dispatch(app, "local-host", "native_session_read", params).await
        }
        "assistant.work" => {
            remote_tasks::dispatch(app, "local-host", "native_assistant_work", params).await
        }
        "run.approval" => {
            remote_tasks::dispatch(app, "local-host", "native_approval", params).await
        }
        "run.resume" => remote_tasks::dispatch(app, "local-host", "native_resume", params).await,
        "team.control" => {
            remote_tasks::dispatch(app, "local-host", "native_team_control", params).await
        }
        "event.replay" => {
            let cursor = params["cursor"].as_u64().unwrap_or(0);
            let limit = params["limit"].as_u64().unwrap_or(100) as usize;
            let store = app.state::<Hub>().host.clone();
            let replay = tokio::task::spawn_blocking(move || store.replay(cursor, None, limit))
                .await
                .map_err(|error| error.to_string())??;
            serde_json::to_value(replay).map_err(|error| error.to_string())
        }
        "run.cancel" => {
            let id = params["id"].as_str().ok_or("缺少任务标识")?;
            remote_tasks::dispatch(app, "local-host", "native_stop", json!({"id":id})).await
        }
        "host.shutdown" => Ok(json!({"ok":true})),
        _ => Err("Host 操作不存在".into()),
    }
}

fn shutdown(app: &AppHandle, code: i32) {
    if !EXIT_ALLOWED.swap(true, Ordering::AcqRel) {
        if let Some(root) = app.state::<Hub>().file.parent() {
            let _ = std::fs::remove_file(endpoint_path(root));
        }
        #[cfg(windows)]
        {
            // The Windows event loop may fail to dispatch an exit with no windows.
            crate::close_native_runtime(app);
            std::process::exit(code);
        }
        #[cfg(not(windows))]
        app.exit(code);
    }
}

async fn handle_connection(mut socket: TcpStream, app: AppHandle, token: Arc<String>) {
    let request = match timeout(Duration::from_secs(30), read_frame(&mut socket)).await {
        Ok(Ok(request)) => request,
        _ => return,
    };
    let id = request.get("id").cloned().unwrap_or(Value::Null);
    let method = request["method"].as_str().unwrap_or_default();
    let result = if request["token"].as_str() != Some(token.as_str()) {
        Err("Host 身份验证失败".into())
    } else if !request
        .get("params")
        .is_none_or(serde_json::Value::is_object)
    {
        Err("Host 请求参数必须为对象".into())
    } else {
        dispatch(
            &app,
            method,
            request.get("params").cloned().unwrap_or_else(|| json!({})),
        )
        .await
    };
    let stop = method == "host.shutdown" && result.is_ok();
    let _ = timeout(
        Duration::from_secs(30),
        write_frame(&mut socket, &response(&id, result)),
    )
    .await;
    if stop {
        drop(socket);
        shutdown(&app, 0);
    }
}

pub fn start(app: AppHandle, root: PathBuf) {
    tauri::async_runtime::spawn(async move {
        #[cfg(unix)]
        let mut terminate =
            match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
                Ok(signal) => signal,
                Err(error) => {
                    eprintln!("无法监听 Host 退出信号：{error}");
                    shutdown(&app, 1);
                    return;
                }
            };
        let listener = match TcpListener::bind(("127.0.0.1", 0)).await {
            Ok(listener) => listener,
            Err(error) => {
                eprintln!("无法启动 Headless Host RPC：{error}");
                shutdown(&app, 1);
                return;
            }
        };
        let port = match listener.local_addr() {
            Ok(address) => address.port(),
            Err(error) => {
                eprintln!("无法读取 Headless Host 端口：{error}");
                shutdown(&app, 1);
                return;
            }
        };
        let token = Arc::new(uuid::Uuid::new_v4().to_string());
        let endpoint_record = Endpoint {
            protocol: 1,
            transport: "tcp-loopback",
            host: "127.0.0.1".into(),
            port,
            token: token.as_ref().clone(),
            pid: std::process::id(),
            started_at: crate::host_store::now(),
        };
        if let Err(error) = write_endpoint(&root, &endpoint_record) {
            eprintln!("无法写入 Headless Host 端点：{error}");
            shutdown(&app, 1);
            return;
        }
        #[cfg(unix)]
        {
            let owner = app.clone();
            tauri::async_runtime::spawn(async move {
                terminate.recv().await;
                shutdown(&owner, 0);
            });
        }
        loop {
            let Ok((socket, _)) = listener.accept().await else {
                break;
            };
            let app = app.clone();
            let token = token.clone();
            tauri::async_runtime::spawn(handle_connection(socket, app, token));
        }
        shutdown(&app, 1);
    });
}

pub fn endpoint(root: &Path) -> Result<Value, String> {
    let path = endpoint_path(root);
    let bytes = std::fs::read(path).map_err(|_| "Headless Host 尚未启动".to_string())?;
    serde_json::from_slice(&bytes).map_err(|error| format!("Host 端点文件无效：{error}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn endpoint_file_is_private_and_versioned() {
        let root =
            std::env::temp_dir().join(format!("lumo-headless-endpoint-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let record = Endpoint {
            protocol: 1,
            transport: "tcp-loopback",
            host: "127.0.0.1".into(),
            port: 1234,
            token: "secret".into(),
            pid: 1,
            started_at: 1,
        };
        write_endpoint(&root, &record).unwrap();
        let parsed = endpoint(&root).unwrap();
        assert_eq!(parsed["protocol"], 1);
        assert_eq!(parsed["transport"], "tcp-loopback");
        std::fs::remove_dir_all(root).unwrap();
    }
}
