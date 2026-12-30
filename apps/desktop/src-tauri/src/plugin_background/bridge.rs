//! The child inherits a private socket for capability requests. Its stdio
//! remains available to the plugin for logs and application-specific messages.
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    future::Future,
    os::{
        fd::AsRawFd,
        unix::{net::UnixStream as StdStream, process::CommandExt},
    },
    pin::Pin,
    process::Command,
    time::Duration,
};
use tauri::{AppHandle, Manager, Runtime};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::UnixStream,
    sync::{oneshot, watch},
};

const FD: i32 = 3;
const MAX_REQUEST: usize = 64 * 1024;
const MAX_RESPONSE: usize = 1024 * 1024;

pub(super) type Handler = Box<
    dyn Fn(
            String,
            Value,
            watch::Receiver<bool>,
        ) -> Pin<Box<dyn Future<Output = Result<Value, String>> + Send>>
        + Send,
>;

pub(super) fn handler(app: AppHandle, id: String, release: String, session: String) -> Handler {
    Box::new(move |method, args, cancelled| {
        let (app, id, release, session) =
            (app.clone(), id.clone(), release.clone(), session.clone());
        Box::pin(
            async move { dispatch(app, id, &release, &session, &method, args, cancelled).await },
        )
    })
}

async fn dispatch(
    app: AppHandle,
    id: String,
    release: &str,
    session: &str,
    method: &str,
    args: Value,
    cancelled: watch::Receiver<bool>,
) -> Result<Value, String> {
    match method {
        "tools.search" | "tools.load" | "tools.read" | "tools.call" | "tools.graph" => {
            return crate::tool_gateway::plugin_request(
                &app,
                &id,
                session,
                &method.replace('.', "_"),
                &args,
                None,
                Some(release),
            )
            .await;
        }
        "agent.list" | "agent.run" | "sidebar.setBadge" => {
            return worker_request(&app, &id, release, method, args, cancelled).await;
        }
        _ => {}
    }
    let state = app.state::<crate::Hub>();
    if let Some(action) = method.strip_prefix("storage.") {
        if ["get", "set", "list", "delete", "batch", "stats"].contains(&action) {
            return crate::plugin_api::database(
                &state.file,
                &state.save_lock,
                id,
                action.into(),
                args,
                Some(release),
            )
            .await;
        }
    }
    match method {
        "notifications.send" => {
            let notice = serde_json::from_value(args).map_err(|e| e.to_string())?;
            let _lock = state.save_lock.clone().lock_owned().await;
            let data = crate::plugin_authorization::read(&state.file)?;
            super::authorize_origin(&data, &id, release)?;
            crate::notifications::plugin_notification_send(app.clone(), state, id, notice).await?;
            Ok(Value::Null)
        }
        "concierge.push" => {
            let request = serde_json::from_value(args).map_err(|e| e.to_string())?;
            let receipt = crate::task_inbox::concierge::plugin_push::push_desktop(
                app,
                id,
                request,
                Some(release.into()),
            )
            .await?;
            serde_json::to_value(receipt).map_err(|e| e.to_string())
        }
        _ => Err("后台进程不支持此 Lumo 方法".into()),
    }
}

pub(super) async fn worker_request<R: Runtime>(
    app: &AppHandle<R>,
    id: &str,
    release: &str,
    method: &str,
    args: Value,
    cancelled: watch::Receiver<bool>,
) -> Result<Value, String> {
    match method {
        "agent.list" | "agent.run" => {
            crate::plugin_agent::dispatch(&app.state(), id, release, method, args, cancelled).await
        }
        "sidebar.setBadge" => {
            let count = serde_json::from_value(args["count"].clone())
                .map_err(|_| "徽标数量必须是有效的非负整数")?;
            crate::plugin_badges::update(app, id, count, Some(release)).await?;
            Ok(Value::Null)
        }
        _ => Err("后台进程不支持此 Lumo 方法".into()),
    }
}

pub(super) fn attach(command: &mut Command) -> std::io::Result<UnixStream> {
    let (host, child) = StdStream::pair()?;
    host.set_nonblocking(true)?;
    let host = UnixStream::from_std(host)?;
    command.env("LUMO_PLUGIN_RPC_FD", FD.to_string());
    // pre_exec runs after fork. Only async-signal-safe descriptor operations
    // may run here. The inherited endpoint is the process's authentication.
    unsafe {
        command.pre_exec(move || {
            let fd = child.as_raw_fd();
            let result = if fd == FD {
                libc::fcntl(fd, libc::F_SETFD, 0)
            } else {
                libc::dup2(fd, FD)
            };
            if result < 0 {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        });
    }
    Ok(host)
}

fn empty_args() -> Value {
    json!({})
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    id: Value,
    method: String,
    #[serde(default = "empty_args")]
    args: Value,
}

pub(super) async fn serve(stream: UnixStream, handler: Handler, mut closed: oneshot::Receiver<()>) {
    let (stop, cancelled) = watch::channel(false);
    let mut agent = None;
    serve_requests(stream, handler, &mut closed, &stop, cancelled, &mut agent).await;
    stop.send_replace(true);
    if let Some(job) = agent {
        let _ = job.await;
    }
}

async fn serve_requests(
    stream: UnixStream,
    handler: Handler,
    closed: &mut oneshot::Receiver<()>,
    stop: &watch::Sender<bool>,
    cancelled: watch::Receiver<bool>,
    agent: &mut Option<tokio::task::JoinHandle<Value>>,
) {
    let (read, mut write) = stream.into_split();
    let mut read = BufReader::new(read);
    let mut bytes = Vec::new();
    loop {
        bytes.clear();
        let received = {
            let mut line = (&mut read).take((MAX_REQUEST + 1) as u64);
            let mut read_line = std::pin::pin!(line.read_until(b'\n', &mut bytes));
            loop {
                tokio::select! {
                    biased;
                    _ = &mut *closed => return,
                    // Keep the same read future while replying to the Agent:
                    // a partially received line still belongs to this frame.
                    result = pending_reply(agent) => {
                        *agent = None;
                        let Ok(result) = result else { return };
                        if !send_reply(&mut write, closed, result).await {
                            return;
                        }
                    }
                    result = &mut read_line => break result,
                }
            }
        };
        let Ok(size @ 1..=MAX_REQUEST) = received else {
            return;
        };
        if bytes[size - 1] != b'\n' {
            return;
        }
        let request = serde_json::from_slice::<Request>(&bytes)
            .ok()
            .filter(|request| {
                request.id.as_u64().is_some()
                    || request
                        .id
                        .as_str()
                        .is_some_and(|id| !id.is_empty() && id.len() <= 160)
            });
        let reply = match request {
            Some(Request { id, method, args })
                if args.is_object() && (1..=100).contains(&method.len()) =>
            {
                if method == "agent.run" {
                    if agent.is_some() {
                        json!({"id":id,"error":"此插件已有后台 Agent 正在执行"})
                    } else {
                        let call = handler(method, args, cancelled.clone());
                        *agent = Some(tokio::spawn(async move { response(id, call.await) }));
                        continue;
                    }
                } else {
                    let mut call = handler(method, args, cancelled.clone());
                    let result = tokio::select! {
                        biased;
                        _ = &mut *closed => {
                            stop.send_replace(true);
                            // Already-admitted writes still own their receipts.
                            let _ = call.await;
                            return;
                        }
                        result = &mut call => result,
                    };
                    response(id, result)
                }
            }
            Some(request) => json!({"id":request.id,"error":"后台进程请求需要方法名及对象参数"}),
            None => json!({"id":null,"error":"后台进程请求格式无效"}),
        };
        if !send_reply(&mut write, closed, reply).await {
            return;
        }
    }
}

async fn pending_reply(
    pending: &mut Option<tokio::task::JoinHandle<Value>>,
) -> Result<Value, tokio::task::JoinError> {
    match pending {
        Some(job) => job.await,
        None => std::future::pending().await,
    }
}

fn response(id: Value, result: Result<Value, String>) -> Value {
    match result {
        Ok(result) => json!({"id":id,"result":result}),
        Err(error) => json!({"id":id,"error":error}),
    }
}

async fn send_reply(
    write: &mut tokio::net::unix::OwnedWriteHalf,
    closed: &mut oneshot::Receiver<()>,
    reply: Value,
) -> bool {
    let Ok(mut bytes) = serde_json::to_vec(&reply) else {
        return false;
    };
    if bytes.len() >= MAX_RESPONSE {
        bytes = json!({"id":reply["id"],"error":"后台进程回执超过 1 MiB，请缩小查询范围或核对写入结果"})
            .to_string()
            .into_bytes();
    }
    bytes.push(b'\n');
    tokio::select! {
        biased;
        _ = closed => false,
        result = tokio::time::timeout(Duration::from_secs(5), write.write_all(&bytes)) =>
            matches!(result, Ok(Ok(()))),
    }
}
