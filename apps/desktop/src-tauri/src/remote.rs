pub mod access;
mod crypto;
mod replay;
pub mod screen;
mod transport;
use futures_util::StreamExt;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, State, Webview};
use tokio::{
    sync::{mpsc, Mutex},
    task::JoinHandle,
};
#[derive(Default)]
pub struct Relay(Mutex<RelayState>);
#[derive(Default)]
struct RelayState {
    access: Option<access::Access>,
    desktop: access::Access,
    connections:
        std::collections::HashMap<String, (mpsc::Sender<transport::Outgoing>, JoinHandle<()>)>,
}
impl RelayState {
    async fn stop_channel(&mut self, channel: &str) {
        if let Some((_, job)) = self.connections.remove(channel) {
            // Drop the old peer's watch sender before releasing its viewer slot.
            job.abort();
            let _ = job.await;
        }
        self.desktop.screen.clear(Some(channel));
    }
}
fn device_channel(channel: &str, kind: &str) -> bool {
    channel == kind
        || channel
            .split_once(':')
            .is_some_and(|(prefix, id)| prefix == kind && uuid::Uuid::parse_str(id).is_ok())
}
fn remote_channel(channel: Option<String>) -> Result<String, String> {
    let channel = channel.unwrap_or_else(|| "desktop".into());
    if !["mobile", "desktop"].iter().any(|kind| device_channel(&channel, kind))
        && !channel.strip_prefix("assisted:").is_some_and(|id| uuid::Uuid::parse_str(id).is_ok()) {
        return Err("连接类型无效".into());
    }
    Ok(channel)
}

/// Reconnect the saved pairings without a desktop renderer.
pub(crate) async fn resume_host_pairings(app: AppHandle) {
    let Some(grant) = app.state::<Relay>().0.lock().await.collaboration_access() else {
        return;
    };
    let mut channels = vec!["desktop".to_owned(), "mobile".to_owned()];
    let hub = app.state::<crate::Hub>();
    if let Some(root) = hub.file.parent() {
        let registered = crate::credentials::read(root, "device-controller:incoming-pairings")
            .and_then(|value| {
                value
                    .map(|value| serde_json::from_str::<Vec<String>>(&value).map_err(|e| e.to_string()))
                    .transpose()
            });
        match registered {
            Ok(Some(registered)) => {
                for channel in registered {
                    if (device_channel(&channel, "desktop") || device_channel(&channel, "mobile"))
                        && !channels.contains(&channel)
                    {
                        channels.push(channel);
                    }
                }
            }
            Ok(None) => {}
            Err(error) => eprintln!("无法读取 Headless Host 远程配对索引：{error}"),
        }
    }
    for channel in channels {
        let Ok(pairing) = transport::saved(&app, &channel) else {
            continue;
        };
        if pairing["trusted"] != true
            || pairing["revokePending"] == true
            || !matches!(pairing["scope"].as_str(), None | Some("collaboration" | "collaboration_screen"))
        {
            continue;
        }
        let field = |name: &str| pairing[name].as_str().filter(|value| !value.is_empty());
        let (Some(server), Some(room), Some(token), Some(key)) = (
            field("server"), field("room"), field("desktopToken"), field("key"),
        ) else {
            continue;
        };
        if let Err(error) = transport::connect(app.clone(), Some(&grant.info.id), transport::Config {
            server: server.into(),
            room: room.into(),
            token: token.into(),
            key: Some(key.into()),
            connection_id: uuid::Uuid::new_v4().to_string(),
            channel,
        }).await {
            eprintln!("无法恢复 Headless Host 远程配对：{error}");
        }
    }
}

fn credential_key(channel: &str) -> String {
    match channel { "mobile" => "remote:pairing:mobile".into(), "desktop" => "remote:pairing".into(), _ => format!("remote:pairing:{channel}") }
}
/// Controller pairings are private application credentials, never part of the
/// workspace projection or a remotely-readable snapshot.
#[tauri::command]
pub fn device_controller_storage(
    state: State<'_, crate::Hub>,
    key: String,
    action: String,
    value: Option<String>,
) -> Result<Option<String>, String> {
    let coordination_part = key
        .strip_prefix("coordination-part.")
        .and_then(|value| value.rsplit_once('.'))
        .is_some_and(|(id, part)| {
            uuid::Uuid::parse_str(id).is_ok() && part.parse::<u8>().is_ok_and(|index| index < 40)
        });
    if !matches!(key.as_str(), "registry" | "coordination" | "pairing-delegation" | "assisted-registry" | "incoming-pairings")
        && !coordination_part
        && !key
            .strip_prefix("link.")
            .is_some_and(|id| uuid::Uuid::parse_str(id).is_ok())
    {
        return Err("设备存储标识无效".into());
    }
    let root = state.file.parent().ok_or("应用目录不可用")?;
    let id = format!("device-controller:{key}");
    match action.as_str() {
        "read" => crate::credentials::read(root, &id),
        "write" => {
            crate::credentials::write(root, &id, Some(value.as_deref().ok_or("设备数据为空")?))?;
            Ok(None)
        }
        "remove" => {
            crate::credentials::write(root, &id, None)?;
            Ok(None)
        }
        _ => Err("设备存储操作无效".into()),
    }
}
fn base(server: &str) -> Result<reqwest::Url, String> {
    let url = reqwest::Url::parse(server).map_err(|e| e.to_string())?;
    if url.scheme() != "https"
        && !(url.scheme() == "http"
            && matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]")))
    {
        return Err("服务地址需要 HTTPS".into());
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("服务地址无效".into());
    }
    Ok(url)
}
pub(crate) fn configured_service() -> &'static str {
    option_env!("VITE_LUMO_API")
        .filter(|value| !value.is_empty())
        .unwrap_or("http://127.0.0.1:4545")
}

#[tauri::command]
pub async fn remote_conversation_share(
    window: Webview,
    state: State<'_, crate::Hub>,
    action: String,
    id: Option<String>,
    payload: Option<Value>,
) -> Result<Value, String> {
    use ring::rand::{SecureRandom, SystemRandom};
    static OWNER: std::sync::Mutex<()> = std::sync::Mutex::new(());
    const OWNER_KEY: &str = "conversation-share-owner";
    if window.label() != "main" || window.window().label() != "main" {
        return Err("请在主窗口中管理会话分享".into());
    }
    let (method, path) = match (action.as_str(), id.as_deref(), payload.is_some()) {
        ("list", None, false) => (reqwest::Method::GET, "/v1/shares".to_string()),
        ("create", None, true) => (reqwest::Method::POST, "/v1/shares".to_string()),
        ("update" | "delete", Some(id), has_body)
            if has_body == (action == "update")
                && id.len() == 32
                && id
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-') =>
        {
            let method = if has_body {
                reqwest::Method::PATCH
            } else {
                reqwest::Method::DELETE
            };
            (method, format!("/v1/shares/{id}"))
        }
        _ => return Err("会话分享操作无效".into()),
    };
    let url = base(configured_service())?
        .join(&path)
        .map_err(|e| e.to_string())?;
    let root = state.file.parent().ok_or("应用目录不可用")?;
    let token = {
        let _lock = OWNER.lock().map_err(|_| "分享设备凭据暂时不可用")?;
        match crate::credentials::read(root, OWNER_KEY)? {
            Some(token) => token,
            None => {
                let mut bytes = [0u8; 32];
                SystemRandom::new()
                    .fill(&mut bytes)
                    .map_err(|_| "无法生成分享设备凭据")?;
                let token: String = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
                crate::credentials::write(root, OWNER_KEY, Some(&token))?;
                token
            }
        }
    };
    let client = crate::network::builder(&url)
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(12))
        .build()
        .map_err(|_| "分享服务连接初始化失败")?;
    let mut request = client.request(method, url).bearer_auth(token);
    if let Some(payload) = payload {
        request = request.json(&payload);
    }
    let response = request
        .send()
        .await
        .map_err(|error| crate::network::request_error(&error))?;
    let status = response.status();
    if status == reqwest::StatusCode::NO_CONTENT {
        return Ok(Value::Null);
    }
    let value = response.json::<Value>().await;
    if status.is_success() {
        return value.map_err(|_| "分享服务返回的数据无效".into());
    }
    let server_message = value
        .ok()
        .and_then(|value| value["error"].as_str().map(str::to_owned));
    Err(match status.as_u16() {
        400 | 409 | 429 | 503 => {
            server_message.unwrap_or_else(|| "分享服务繁忙，请稍后重试。".into())
        }
        404 if id.is_some() => "该分享已失效，请刷新列表。".into(),
        404 => "当前中继服务还未启用会话分享。".into(),
        413 => "分享内容超过当前中继的上传上限，请缩小选择范围。".into(),
        _ => "分享服务暂时不可用，请稍后重试。".into(),
    })
}

#[tauri::command]
pub fn remote_open_mobile_download(
    window: Webview,
    app: AppHandle,
    platform: String,
) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    if window.label() != "main" || window.window().label() != "main" {
        return Err("请在主窗口中打开移动端入口".into());
    }
    if !matches!(platform.as_str(), "android" | "ios") {
        return Err("移动端平台无效".into());
    }
    let mut url = base(configured_service())?
        .join("/connect")
        .map_err(|e| e.to_string())?;
    url.query_pairs_mut().append_pair("platform", &platform);
    app.opener()
        .open_url(url.as_str(), None::<String>)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn remote_pair(
    window: Webview,
    relay: State<'_, Relay>,
    access_id: Option<String>,
    server: String,
    ttl_seconds: Option<u32>,
) -> Result<Value, String> {
    access::ensure_main(&window)?;
    let access = relay
        .0
        .lock()
        .await
        .connection_access(access_id.as_deref())?;
    if ttl_seconds.is_some_and(|ttl| !(15..=600).contains(&ttl)) {
        return Err("邀请有效期需为15至600秒".into());
    }
    let url = base(&server)?
        .join("/v1/pairings")
        .map_err(|e| e.to_string())?;
    let request = crate::network::client(&url)?
        .post(url)
        .json(&ttl_seconds.map(|ttl|json!({"ttlSeconds":ttl})).unwrap_or(json!({})))
        .timeout(std::time::Duration::from_secs(15));
    tokio::select! {
        biased;
        _ = access.closed() => Err("远程接入已结束".into()),
        result = async {
            request.send().await?.error_for_status()?.json::<Value>().await
        } => {
            access.ensure_active()?;
            result.map_err(|e| e.to_string())
        }
    }
}
#[tauri::command]
pub async fn remote_connect(
    window: Webview,
    app: AppHandle,
    server: String,
    room: String,
    token: String,
    connection_id: String,
    channel: Option<String>,
    key: Option<String>,
    access_id: Option<String>,
) -> Result<(), String> {
    access::ensure_main(&window)?;
    let channel = remote_channel(channel)?;
    transport::connect(
        app,
        access_id.as_deref(),
        transport::Config {
            server,
            room,
            token,
            connection_id,
            channel,
            key,
        },
    )
    .await
}
#[tauri::command]
pub async fn remote_send(
    window: Webview,
    relay: State<'_, Relay>,
    packet: Value,
    channel: Option<String>,
    access_id: Option<String>,
) -> Result<(), String> {
    access::ensure_main(&window)?;
    let channel = remote_channel(channel)?;
    enqueue(&relay, access_id.as_deref(), &channel, packet).await
}
async fn enqueue(
    relay: &Relay,
    access_id: Option<&str>,
    channel: &str,
    packet: Value,
) -> Result<(), String> {
    let text = json!({"type":"packet","payload":packet}).to_string();
    if text.len() > 1024 * 1024 {
        return Err("远程消息过大".into());
    }
    // Never hold the registry lock while a slow channel waits for space.
    let (access, tx) = {
        let state = relay.0.lock().await;
        let access = state.connection_access(access_id)?;
        let tx = state.connections.get(channel)
            .map(|(tx, _)| tx.clone())
            .ok_or("远程连接已断开")?;
        (access, tx)
    };
    tokio::select! {
        biased;
        _ = access.closed() => Err("远程接入已结束".into()),
        result = tokio::time::timeout(std::time::Duration::from_secs(5), tx.send(transport::Outgoing {
            text,
            grant: access_id.map(|_| access.clone()),
        })) =>
            result.map_err(|_| "远程发送队列繁忙，请稍后核对原操作".to_string())?
                .map_err(|_| "远程连接已断开".to_string()),
    }
}
#[tauri::command]
pub async fn remote_disconnect(
    relay: State<'_, Relay>,
    channel: Option<String>,
) -> Result<(), String> {
    let channel = remote_channel(channel)?;
    let mut state = relay.0.lock().await;
    state.stop_channel(&channel).await;
    Ok(())
}
#[tauri::command]
pub async fn remote_revoke(server: String, room: String, token: String) -> Result<(), String> {
    let url = base(&server)?
        .join(&format!("/v1/pairings/{room}"))
        .map_err(|e| e.to_string())?;
    crate::network::client(&url)?
        .delete(url)
        .bearer_auth(token)
        .timeout(std::time::Duration::from_secs(10))
        .send()
        .await
        .map_err(|e| e.to_string())?
        .error_for_status()
        .map_err(|e| e.to_string())?;
    Ok(())
}
#[derive(Default, serde::Deserialize, serde::Serialize)]
#[serde(default, deny_unknown_fields)]
pub struct UsageMetrics {
    launch: u8,
    task_completed: u16,
    task_failed: u16,
    #[serde(skip_serializing_if = "zero_counter")]
    feature_task: u16,
    #[serde(skip_serializing_if = "zero_counter")]
    feature_team: u16,
    #[serde(skip_serializing_if = "zero_counter")]
    feature_schedule: u16,
    #[serde(skip_serializing_if = "zero_counter")]
    feature_plugin: u16,
    #[serde(skip_serializing_if = "zero_counter")]
    feature_knowledge: u16,
    #[serde(default, skip_serializing_if = "zero_counter")]
    agent_codex: u16,
    #[serde(default, skip_serializing_if = "zero_counter")]
    agent_claude: u16,
    #[serde(default, skip_serializing_if = "zero_counter")]
    agent_cursor: u16,
    #[serde(default, skip_serializing_if = "zero_counter")]
    agent_codebuddy: u16,
    #[serde(default, skip_serializing_if = "zero_counter")]
    agent_gemini: u16,
    #[serde(default, skip_serializing_if = "zero_counter")]
    agent_opencode: u16,
    #[serde(default, skip_serializing_if = "zero_counter")]
    agent_other: u16,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    plugins: Vec<PluginUsageMetrics>,
}
#[derive(Default, serde::Deserialize, serde::Serialize)]
#[serde(default, deny_unknown_fields)]
struct PluginUsageMetrics {
    id: String,
    opens: u16,
    tool_completed: u16,
    tool_failed: u16,
}
fn zero_counter(value: &u16) -> bool {
    *value == 0
}

fn usage_payload(
    installation_id: &str,
    platform: &str,
    metrics: &UsageMetrics,
) -> Result<Value, String> {
    if !(20..=80).contains(&installation_id.len())
        || !installation_id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
        || !matches!(platform, "macos" | "windows" | "linux")
        || metrics.launch > 1
        || metrics.task_completed > 100
        || metrics.task_failed > 100
        || [
            metrics.feature_task,
            metrics.feature_team,
            metrics.feature_schedule,
            metrics.feature_plugin,
            metrics.feature_knowledge,
            metrics.agent_codex,
            metrics.agent_claude,
            metrics.agent_cursor,
            metrics.agent_codebuddy,
            metrics.agent_gemini,
            metrics.agent_opencode,
            metrics.agent_other,
        ]
        .iter()
        .any(|value| *value > 100)
        || metrics.plugins.len() > 20
        || metrics.plugins.iter().any(|p| {
            p.id.is_empty() || p.id.len() > 160
                || !p.id.as_bytes()[0].is_ascii_alphanumeric()
                || !p.id.bytes().all(|b| b.is_ascii_alphanumeric() || b".-".contains(&b))
                || p.opens > 100 || p.tool_completed > 100 || p.tool_failed > 100
        })
        || metrics.plugins.iter().map(|p| &p.id).collect::<std::collections::HashSet<_>>().len() != metrics.plugins.len()
    {
        return Err("匿名统计参数无效".into());
    }
    Ok(json!({"installationId": installation_id, "platform": platform, "metrics": metrics}))
}

#[tauri::command]
pub async fn report_metrics(
    server: String,
    installation_id: String,
    platform: String,
    metrics: UsageMetrics,
    batch_id: Option<String>,
) -> Result<(), String> {
    let mut payload = usage_payload(&installation_id, &platform, &metrics)?;
    if let Some(id) = batch_id {
        if !(20..=80).contains(&id.len())
            || !id
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
        {
            return Err("统计批次无效".into());
        }
        payload["batchId"] = json!(id);
    }
    let url = base(&server)?
        .join("/v1/telemetry")
        .map_err(|e| e.to_string())?;
    crate::network::client(&url)?
        .post(url)
        .header("X-Lumo-App-Version", env!("CARGO_PKG_VERSION"))
        .json(&payload)
        .timeout(std::time::Duration::from_secs(10))
        .send()
        .await
        .map_err(|e| e.to_string())?
        .error_for_status()
        .map_err(|e| e.to_string())?;
    Ok(())
}
#[tauri::command]
pub async fn remote_credentials(
    window: Webview,
    state: State<'_, crate::Hub>,
    value: Option<Value>,
    clear: bool,
    channel: Option<String>,
) -> Result<Value, String> {
    access::ensure_main(&window)?;
    let channel = remote_channel(channel)?;
    let root = state.file.parent().ok_or("应用目录不存在")?.to_path_buf();
    tauri::async_runtime::spawn_blocking(move || {
        let id = credential_key(&channel);
        if clear {
            crate::credentials::write(&root, &id, None)?;
            return Ok(Value::Null);
        }
        if let Some(value) = value {
            crate::credentials::write(&root, &id, Some(&value.to_string()))?;
            return Ok(json!({"ok":true}));
        }
        match crate::credentials::read(&root, &id)? {
            Some(value) => {
                serde_json::from_str(&value).map_err(|_| "配对信息无效，请重新配对".into())
            }
            None => Ok(Value::Null),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod usage_tests {
    use super::*;
    #[tokio::test]
    async fn stop_channel_releases_the_old_screen_peer_before_returning() {
        let mut state = RelayState {
            access: Some(access::Access::new()),
            ..Default::default()
        };
        let (peer, viewer) = tokio::sync::watch::channel(());
        let (tx, _) = mpsc::channel(1);
        let job = tokio::spawn(async move { peer.closed().await });
        state.connections.insert("mobile".into(), (tx, job));

        state.stop_channel("desktop").await;
        assert!(viewer.has_changed().is_ok());
        tokio::time::timeout(
            std::time::Duration::from_secs(1),
            state.stop_channel("mobile"),
        )
        .await
        .expect("stopping a relay must not wait for the viewer to exit");
        // No yield here: a replacement can open as soon as stop_channel returns.
        assert!(viewer.has_changed().is_err());
        assert!(state.connections.is_empty());
        assert!(state.access.unwrap().active());
    }

    #[tokio::test]
    async fn a_full_channel_does_not_lock_out_other_devices_or_disconnect() {
        let relay = std::sync::Arc::new(Relay::default());
        let (tx, mut rx) = mpsc::channel(1);
        tx.send(transport::Outgoing {
            text: "full".into(),
            grant: None,
        })
        .await
        .unwrap();
        let job = tokio::spawn(std::future::pending());
        let access = access::Access::new();
        let id = access.info.id.clone();
        {
            let mut state = relay.0.lock().await;
            state.access = Some(access);
            state.connections.insert("desktop".into(), (tx, job));
        }
        let owner = relay.clone();
        let send =
            tokio::spawn(
                async move { enqueue(&owner, Some(&id), "desktop", json!({"v":1})).await },
            );
        tokio::task::yield_now().await;
        assert!(!send.is_finished());
        let mut channels = relay.0.try_lock().expect("backpressure held the connection registry lock");
        let (_, job) = channels.connections.remove("desktop").unwrap();
        job.abort();
        drop(channels);
        assert_eq!(rx.recv().await.unwrap().text, "full");
        send.await.unwrap().unwrap();
    }

    #[tokio::test]
    async fn timed_out_packets_are_not_sent_when_queue_space_returns() {
        let relay = Relay::default();
        let (tx, mut rx) = mpsc::channel(1);
        tx.send(transport::Outgoing {
            text: "full".into(),
            grant: None,
        })
        .await
        .unwrap();
        let job = tokio::spawn(std::future::pending());
        let access = access::Access::new();
        let id = access.info.id.clone();
        {
            let mut state = relay.0.lock().await;
            state.access = Some(access);
            state.connections.insert("desktop".into(), (tx, job));
        }
        let result = enqueue(&relay, Some(&id), "desktop", json!({"v":1})).await;
        assert!(result.unwrap_err().contains("队列繁忙"));
        assert_eq!(rx.recv().await.unwrap().text, "full");
        assert!(rx.try_recv().is_err());
        relay.0.lock().await.connections.remove("desktop").unwrap().1.abort();
    }

    #[test]
    fn direct_device_pairings_have_independent_credentials() {
        let first = format!("mobile:{}", uuid::Uuid::new_v4());
        let second = format!("mobile:{}", uuid::Uuid::new_v4());
        let computer = format!("desktop:{}", uuid::Uuid::new_v4());
        for channel in [&first, &second, &computer] {
            assert_eq!(remote_channel(Some(channel.clone())).unwrap(), *channel);
            assert_ne!(credential_key(channel), credential_key("mobile"));
            assert_ne!(credential_key(channel), credential_key("desktop"));
        }
        assert_ne!(credential_key(&first), credential_key(&second));
        assert!(device_channel(&first, "mobile"));
        assert!(!device_channel(&computer, "mobile"));
    }

    #[test]
    fn assisted_channels_have_independent_credentials_without_legacy_fallback() {
        let id = uuid::Uuid::new_v4();
        let channel = format!("assisted:{id}");
        assert_eq!(remote_channel(Some(channel.clone())).unwrap(), channel);
        assert_eq!(credential_key(&channel), format!("remote:pairing:{channel}"));
        assert_ne!(credential_key(&channel), credential_key("desktop"));
        assert_ne!(credential_key(&channel), credential_key("mobile"));
        assert_eq!(credential_key("desktop"), "remote:pairing");
        assert_eq!(credential_key("mobile"), "remote:pairing:mobile");
        for invalid in ["assisted:", "assisted:../desktop", "desktop:mobile", "mobile/other"] {
            assert!(remote_channel(Some(invalid.into())).is_err());
        }
    }

    #[test]
    fn accepts_only_bounded_anonymous_counters() {
        let id = "synthetic-installation-2026";
        assert!(usage_payload(
            id,
            "macos",
            &UsageMetrics {
                launch: 1,
                task_completed: 4,
                task_failed: 2,
                feature_plugin: 4,
                ..Default::default()
            }
        )
        .is_ok());
        assert!(usage_payload("/Users/private/path", "macos", &UsageMetrics::default()).is_err());
        assert!(usage_payload(id, "private-model", &UsageMetrics::default()).is_err());
        assert!(usage_payload(
            id,
            "macos",
            &UsageMetrics {
                task_completed: 101,
                ..Default::default()
            }
        )
        .is_err());
        assert!(serde_json::from_value::<UsageMetrics>(json!({"prompt":"private"})).is_err());
        assert!(usage_payload(
            id,
            "macos",
            &UsageMetrics {
                feature_knowledge: 101,
                ..Default::default()
            }
        )
        .is_err());
    }

    #[tokio::test]
    async fn native_report_transmits_only_aggregate_metrics() {
        let (tx, mut rx) = mpsc::channel(1);
        let app = axum::Router::new().route(
            "/v1/telemetry",
            axum::routing::post(
                move |headers: axum::http::HeaderMap, axum::Json(value): axum::Json<Value>| {
                    let tx = tx.clone();
                    async move {
                        let version = headers
                            .get("x-lumo-app-version")
                            .and_then(|value| value.to_str().ok())
                            .map(str::to_owned);
                        let _ = tx.send((version, value)).await;
                        axum::http::StatusCode::ACCEPTED
                    }
                },
            ),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let job = tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });
        let result = report_metrics(
            format!("http://{address}"),
            "synthetic-installation-2026".into(),
            "macos".into(),
            UsageMetrics {
                launch: 0,
                task_completed: 3,
                task_failed: 1,
                feature_knowledge: 2,
                plugins: vec![PluginUsageMetrics { id: "lumo.figma".into(), opens: 2, tool_completed: 3, tool_failed: 1 }],
                ..Default::default()
            },
            None,
        )
        .await;
        let payload = tokio::time::timeout(std::time::Duration::from_secs(5), rx.recv()).await;
        job.abort();
        result.unwrap();
        let (version, payload) = payload.unwrap().unwrap();
        assert_eq!(version.as_deref(), Some(env!("CARGO_PKG_VERSION")));
        assert_eq!(
            payload,
            json!({"installationId":"synthetic-installation-2026", "platform":"macos", "metrics":{"launch":0,"task_completed":3,"task_failed":1,"feature_knowledge":2,"plugins":[{"id":"lumo.figma","opens":2,"tool_completed":3,"tool_failed":1}]}})
        );
    }
}
