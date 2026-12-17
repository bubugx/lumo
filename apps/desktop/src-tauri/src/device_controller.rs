//! Independent native sockets for a computer acting as a multi-device
//! controller. Encryption/pairing remain in the shared protocol channel.
use futures_util::StreamExt;
use std::collections::HashMap;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::{
    sync::{mpsc, Mutex},
    task::JoinHandle,
};
type SocketJob = (mpsc::Sender<String>, JoinHandle<()>);
#[derive(Default)]
pub struct ControllerSockets(Mutex<HashMap<String, Option<SocketJob>>>);
fn socket_url(url: &str) -> Result<reqwest::Url, String> {
    let parsed = reqwest::Url::parse(url).map_err(|_| "设备服务地址无效")?;
    if !(parsed.scheme() == "wss"
        || (parsed.scheme() == "ws"
            && matches!(parsed.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"))))
        || parsed.host_str().is_none()
        || parsed.path() != "/v1/relay"
        || parsed.query().is_some()
        || parsed.fragment().is_some()
        || !parsed.username().is_empty()
        || parsed.password().is_some()
    {
        return Err("设备连接需要 HTTPS 中继地址".into());
    }
    Ok(parsed)
}
#[tauri::command]
pub async fn device_socket_open(
    app: AppHandle,
    sockets: State<'_, ControllerSockets>,
    id: String,
    url: String,
) -> Result<(), String> {
    uuid::Uuid::parse_str(&id).map_err(|_| "设备连接标识无效")?;
    let url = socket_url(&url)?;
    {
        let mut current = sockets.0.lock().await;
        if current.contains_key(&id) || current.len() >= 20 {
            return Err("设备连接已存在或超过 20 台上限".into());
        }
        current.insert(id.clone(), None);
    }
    let connection = tokio::time::timeout(
        std::time::Duration::from_secs(15),
        tokio_tungstenite::connect_async(url.as_str()),
    )
    .await;
    let socket = match connection {
        Ok(Ok((socket, _))) => socket,
        failed => {
            sockets.0.lock().await.remove(&id);
            return Err(if failed.is_err() {
                "连接设备中继超时"
            } else {
                "无法连接设备中继"
            }
            .into());
        }
    };
    let (sink, mut read) = socket.split();
    let (tx, mut rx) = mpsc::channel::<String>(32);
    let connection_id = id.clone();
    let job = tokio::spawn(async move {
        let (mut code, mut reason) = (1006u16, String::new());
        let (write, writing) = crate::relay_io::writer(sink);
        tokio::pin!(writing);
        loop {
            tokio::select! {
                result = &mut writing => {
                    code = 1013;
                    reason = result.err().unwrap_or_else(|| "连接已断开".into());
                    if reason == crate::relay_io::WRITE_TIMEOUT {
                        app.state::<crate::diagnostics::Diagnostics>().outcome("device_socket_write_timeout",write.write_started(),false);
                    }
                    break;
                }
                packet = read.next() => match packet {
                    Some(Ok(tokio_tungstenite::tungstenite::Message::Text(text))) => {
                        if text.len() > 1024 * 1024 { break; }
                        let _ = app.emit_to("main", "device-controller-socket", serde_json::json!({"id":connection_id,"text":text.to_string()}));
                    }
                    Some(Ok(tokio_tungstenite::tungstenite::Message::Ping(payload))) => {
                        if let Err(error) = write.send(tokio_tungstenite::tungstenite::Message::Pong(payload),true,None) {code=1013;reason=error;break;}
                    }
                    Some(Ok(tokio_tungstenite::tungstenite::Message::Close(frame))) => { if let Some(frame) = frame {code=frame.code.into();reason=frame.reason.to_string();} break; }
                    Some(Ok(_)) => {}, _ => break,
                },
                outbound = rx.recv() => match outbound {
                    Some(text) => {
                        let control=crate::relay_io::relay_control(&text);
                        if let Err(error)=write.send(tokio_tungstenite::tungstenite::Message::Text(text.into()),control,None){code=1013;reason=error;break;}
                    }
                    None => break,
                }
            }
        }
        app.state::<ControllerSockets>()
            .0
            .lock()
            .await
            .remove(&connection_id);
        let _ = app.emit_to(
            "main",
            "device-controller-socket",
            serde_json::json!({"id":connection_id,"code":code,"reason":reason}),
        );
    });
    let mut current = sockets.0.lock().await;
    if let Some(slot) = current.get_mut(&id) {
        *slot = Some((tx, job));
        Ok(())
    } else {
        job.abort();
        Err("设备连接已取消".into())
    }
}
#[tauri::command]
pub async fn device_socket_send(
    sockets: State<'_, ControllerSockets>,
    id: String,
    text: String,
) -> Result<(), String> {
    if text.len() > 1024 * 1024 {
        return Err("设备消息过大".into());
    }
    let tx = sockets
        .0
        .lock()
        .await
        .get(&id)
        .and_then(|item| item.as_ref())
        .map(|(tx, _)| tx.clone())
        .ok_or("设备连接已断开")?;
    tokio::time::timeout(std::time::Duration::from_secs(5), tx.send(text))
        .await
        .map_err(|_| "设备发送队列繁忙，请稍后核对原操作".to_string())?
        .map_err(|_| "设备连接已断开".into())
}
#[tauri::command]
pub async fn device_socket_close(
    sockets: State<'_, ControllerSockets>,
    id: String,
) -> Result<(), String> {
    if let Some(Some((_, job))) = sockets.0.lock().await.remove(&id) {
        job.abort();
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn controller_url_uses_tls_except_loopback_and_rejects_credentials_paths() {
        for valid in [
            "wss://lumo.org.cn/v1/relay",
            "ws://127.0.0.1:8080/v1/relay",
            "ws://[::1]:8080/v1/relay",
        ] {
            assert!(socket_url(valid).is_ok(), "{valid}");
        }
        for invalid in [
            "ws://example.com/v1/relay",
            "https://example.com/v1/relay",
            "wss://user:pass@example.com/v1/relay",
            "wss://example.com/other",
            "wss://example.com/v1/relay?token=secret",
            "wss://example.com/v1/relay#other",
        ] {
            assert!(socket_url(invalid).is_err(), "{invalid}");
        }
    }
}
