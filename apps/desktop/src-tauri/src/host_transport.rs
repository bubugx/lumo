//! Framing and discovery for the local Host connection.
use serde_json::{json, Value};
use std::{
    future::Future,
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::oneshot,
    task::JoinSet,
    time::timeout,
};

const MAX_FRAME: usize = 4 * 1024 * 1024;
const MAX_CONNECTIONS: usize = 64;
const IO_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Endpoint {
    protocol: u32,
    transport: String,
    host: std::net::Ipv4Addr,
    port: u16,
    #[serde(skip_serializing_if = "String::is_empty")]
    token: String,
    pub(crate) pid: u32,
    started_at: u64,
}

impl Endpoint {
    pub(crate) fn new(port: u16) -> Self {
        Self {
            protocol: 1,
            transport: "tcp-loopback".into(),
            host: std::net::Ipv4Addr::LOCALHOST,
            port,
            token: uuid::Uuid::new_v4().to_string(),
            pid: std::process::id(),
            started_at: std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis() as u64,
        }
    }

    pub(crate) fn public_info(&self) -> Value {
        let mut endpoint = self.clone();
        endpoint.token.clear();
        json!(endpoint)
    }

    pub(crate) fn read(root: &Path) -> Result<Self, String> {
        let bytes = std::fs::read(Self::path(root)).map_err(|error| {
            if error.kind() == std::io::ErrorKind::NotFound {
                "Lumo 尚未启动".to_owned()
            } else {
                format!("无法读取 Lumo 端点：{error}")
            }
        })?;
        let endpoint: Self = serde_json::from_slice(&bytes)
            .map_err(|error| format!("Host 端点文件无效：{error}"))?;
        if endpoint.protocol != 1 || endpoint.transport != "tcp-loopback" {
            return Err("Host 端点协议不受支持".into());
        }
        if endpoint.host != std::net::Ipv4Addr::LOCALHOST
            || endpoint.port == 0
            || endpoint.token.is_empty()
        {
            return Err("本机 Lumo 端点无效".into());
        }
        Ok(endpoint)
    }

    pub(crate) fn path(root: &Path) -> PathBuf {
        root.join("host-runtime/endpoint.json")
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
    serde_json::from_slice(&payload).map_err(|error| format!("Host JSON 无效：{error}"))
}

async fn write_frame(socket: &mut TcpStream, value: &Value) -> Result<(), String> {
    let payload = serde_json::to_vec(value).map_err(|error| error.to_string())?;
    if payload.len() > MAX_FRAME {
        return Err("Host 消息过大".into());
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

pub(crate) async fn call(
    endpoint: &Endpoint,
    method: &str,
    params: Value,
) -> Result<Value, String> {
    timeout(IO_TIMEOUT, async {
        let mut socket = TcpStream::connect((endpoint.host, endpoint.port))
            .await
            .map_err(|error| format!("无法连接 Lumo Host：{error}"))?;
        let id = uuid::Uuid::new_v4().to_string();
        let request = json!({"id":id,"token":endpoint.token,"method":method,"params":params});
        write_frame(&mut socket, &request).await?;
        let response = read_frame(&mut socket).await?;
        if response["id"] != id || response["type"] != "response" {
            return Err("Host 响应与请求不匹配".into());
        }
        if let Some(error) = response["error"].as_str() {
            return Err(error.into());
        }
        response
            .get("result")
            .cloned()
            .ok_or("Host 响应缺少结果".into())
    })
    .await
    .map_err(|_| "连接本机 Lumo 超时".to_owned())?
}

/// Returns after an authenticated shutdown request has had its reply written.
pub(crate) async fn serve<F, R>(
    listener: TcpListener,
    endpoint: Endpoint,
    diagnostics: &crate::diagnostics::Diagnostics,
    dispatch: F,
) -> Result<(), String>
where
    F: Fn(String, Value) -> R + Clone + Send + 'static,
    R: Future<Output = Result<Value, String>> + Send + 'static,
{
    use std::sync::Arc;
    let token = Arc::new(endpoint.token);
    let mut requests = JoinSet::new();
    let capacity = MAX_CONNECTIONS;
    // During macOS startup Metal and WebKit still need descriptors to load their libraries.
    #[cfg(target_os = "macos")]
    let capacity = match unsafe { libc::sysconf(libc::_SC_OPEN_MAX) } {
        limit if limit > 0 => capacity.min((limit as usize).saturating_sub(64).max(1)),
        _ => capacity,
    };
    let (stop, mut stopped) = oneshot::channel::<()>();
    let stop = Arc::new(std::sync::Mutex::new(Some(stop)));
    let mut retrying = None;
    loop {
        tokio::select! {
            result = &mut stopped => return result.map_err(|error| error.to_string()),
            _ = requests.join_next(), if !requests.is_empty() => {},
            accepted = listener.accept(), if requests.len() < capacity => {
                // A dropped client or temporary descriptor shortage must not quit Lumo.
                let Ok((mut socket, _)) = accepted else {
                    retrying.get_or_insert_with(|| {
                        let started = std::time::Instant::now();
                        diagnostics.outcome("host_accept_retry", started, false);
                        started
                    });
                    tokio::time::sleep(Duration::from_millis(250)).await;
                    continue;
                };
                if let Some(started) = retrying.take() {
                    diagnostics.phase("host_accept_recovered", started);
                }
                let dispatch = dispatch.clone();
                let token = token.clone();
                let stop = stop.clone();
                requests.spawn(async move {
                    let Ok(Ok(request)) = timeout(IO_TIMEOUT, read_frame(&mut socket)).await else {
                        return;
                    };
                    let id = &request["id"];
                    let method = request["method"].as_str().unwrap_or_default();
                    let result = if request["token"].as_str() != Some(token.as_str()) {
                        Err("Host 身份验证失败".into())
                    } else if !request.get("params").is_none_or(Value::is_object) {
                        Err("Host 请求参数必须为对象".into())
                    } else if method == "host.shutdown" {
                        Ok(json!({"ok":true}))
                    } else {
                        dispatch(method.to_owned(), request.get("params").cloned().unwrap_or_else(|| json!({}))).await
                    };
                    let shutdown = method == "host.shutdown" && result.is_ok();
                    let response = match result {
                        Ok(result) => json!({"type":"response","id":id,"result":result}),
                        Err(error) => json!({"type":"response","id":id,"error":error}),
                    };
                    let _ = timeout(IO_TIMEOUT, write_frame(&mut socket, &response)).await;
                    if shutdown {
                        drop(socket);
                        if let Some(stop) = stop.lock().unwrap().take() {
                            let _ = stop.send(());
                        }
                    }
                });
            }
        }
    }
}

#[cfg(test)]
#[tokio::test]
async fn a_disconnected_client_does_not_stop_the_host_and_shutdown_still_replies() {
    let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
    let diagnostics = crate::diagnostics::Diagnostics::new(root.clone());
    let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))
        .await
        .unwrap();
    let endpoint = Endpoint::new(listener.local_addr().unwrap().port());
    let client = endpoint.clone();
    let server = serve(listener, endpoint, &diagnostics, |method, _| async move {
        assert_eq!(method, "host.ping");
        Ok(json!({"ok":true}))
    });
    let exercise = async {
        let mut socket = TcpStream::connect((client.host, client.port))
            .await
            .unwrap();
        socket.write_u32(128).await.unwrap();
        drop(socket);
        for method in ["host.ping", "host.shutdown"] {
            assert_eq!(
                call(&client, method, json!({})).await.unwrap(),
                json!({"ok":true})
            );
        }
    };
    let (result, ()) = timeout(Duration::from_secs(5), async {
        tokio::join!(server, exercise)
    })
    .await
    .unwrap();
    result.unwrap();
    let _ = std::fs::remove_dir_all(root);
}
