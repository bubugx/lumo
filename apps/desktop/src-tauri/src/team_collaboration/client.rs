//! Live edge transport over the opaque Lumo relay. The protocol reuses the
//! device relay's authenticated encryption with scoped request/response AAD.
use super::{
    domain,
    edge::{self, Peer},
};
use crate::{host_store::HostStore, remote::crypto};
use base64::{
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
    Engine,
};
use futures_util::{SinkExt, StreamExt};
use ring::{
    hmac,
    rand::{SecureRandom, SystemRandom},
    signature::{Ed25519KeyPair, KeyPair},
};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{path::Path, time::Duration};
use tauri::AppHandle;
use tokio::net::TcpStream;
use tokio_tungstenite::{
    tungstenite::{protocol::WebSocketConfig, Message},
    MaybeTlsStream, WebSocketStream,
};

const CREDENTIAL: &str = "team-collaboration-v1";
pub(super) type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;

fn random() -> Result<[u8; 32], String> {
    let mut bytes = [0; 32];
    SystemRandom::new()
        .fill(&mut bytes)
        .map_err(|_| "无法生成团队凭据")?;
    Ok(bytes)
}

pub(super) fn secret() -> Result<String, String> {
    Ok(random()?.iter().map(|byte| format!("{byte:02x}")).collect())
}

pub(super) fn random_key() -> Result<String, String> {
    Ok(STANDARD.encode(random()?))
}

pub(super) fn digest(input: &str) -> String {
    format!("{:x}", Sha256::digest(input.as_bytes()))
}

pub(super) fn notification_listener(peer: &Peer) -> String {
    let key = hmac::Key::new(hmac::HMAC_SHA256, peer.key.as_bytes());
    hmac::sign(
        &key,
        format!("lumo-team-notifications-v1:{}", peer.route).as_bytes(),
    )
    .as_ref()
    .iter()
    .map(|byte| format!("{byte:02x}"))
    .collect()
}

pub(super) fn decode_hex(value: &str) -> Result<Vec<u8>, String> {
    if !is_digest(value) {
        return Err("节点标识无效".into());
    }
    (0..64)
        .step_by(2)
        .map(|index| {
            u8::from_str_radix(&value[index..index + 2], 16).map_err(|_| "节点标识无效".into())
        })
        .collect()
}

pub(super) fn identity(token: &str) -> Result<Ed25519KeyPair, String> {
    Ed25519KeyPair::from_seed_unchecked(&decode_hex(token)?).map_err(|_| "节点凭据无效".into())
}

pub(super) fn actor(token: &str) -> Result<String, String> {
    Ok(identity(token)?
        .public_key()
        .as_ref()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect())
}

pub(super) fn sign(token: &str, payload: &Value) -> Result<String, String> {
    Ok(STANDARD.encode(
        identity(token)?
            .sign(payload.to_string().as_bytes())
            .as_ref(),
    ))
}

pub(super) fn verify(actor: &str, payload: &Value, signature: &str) -> Result<(), String> {
    if signature.len() > 100 {
        return Err("节点签名无效".into());
    }
    let signature = STANDARD.decode(signature).map_err(|_| "节点签名无效")?;
    ring::signature::UnparsedPublicKey::new(&ring::signature::ED25519, decode_hex(actor)?)
        .verify(payload.to_string().as_bytes(), &signature)
        .map_err(|_| "无法验证节点身份".into())
}

pub(super) fn is_digest(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|ch| ch.is_ascii_digit() || (b'a'..=b'f').contains(&ch))
}

pub(super) fn valid_key(value: &str) -> bool {
    STANDARD.decode(value).is_ok_and(|key| key.len() == 32)
}

pub(super) fn credential(root: &Path, create: bool) -> Result<Option<String>, String> {
    if let Some(value) = crate::credentials::read(root, CREDENTIAL)? {
        return Ok(Some(value));
    }
    if !create {
        return Ok(None);
    }
    let value = secret()?;
    crate::credentials::write(root, CREDENTIAL, Some(&value))?;
    Ok(Some(value))
}

pub(super) fn invite_code(route: &str, key: &str) -> String {
    format!(
        "lumo-team-v1.{}",
        URL_SAFE_NO_PAD.encode(format!("{route}.{key}"))
    )
}

fn invitation(code: &str) -> Result<(String, String), String> {
    let payload = code
        .trim()
        .strip_prefix("lumo-team-v1.")
        .filter(|s| s.len() <= 200)
        .ok_or("邀请码无效")?;
    let bytes = URL_SAFE_NO_PAD.decode(payload).map_err(|_| "邀请码无效")?;
    let raw = std::str::from_utf8(&bytes).map_err(|_| "邀请码无效")?;
    let (route, key) = raw
        .split_once('.')
        .filter(|(route, key)| is_digest(route) && valid_key(key))
        .ok_or("邀请码无效")?;
    Ok((route.into(), key.into()))
}

pub(super) fn open(key: &str, route: &str, purpose: &str, packet: &Value) -> Result<Value, String> {
    crypto::decrypt_timed(key, &format!("lumo-team-v1:{route}:{purpose}"), packet)
        .map(|(value, _)| value)
}

pub(super) fn seal(key: &str, route: &str, purpose: &str, body: Value) -> Result<Value, String> {
    crypto::encrypt(key, &format!("lumo-team-v1:{route}:{purpose}"), body)
}

pub(super) struct ServiceError {
    pub message: String,
    pub rejected: bool,
}

impl ServiceError {
    pub(super) fn offline(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            rejected: false,
        }
    }
    pub(super) fn rejected(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            rejected: true,
        }
    }
}

pub(super) async fn socket(role: &str, token: &str) -> Result<Socket, String> {
    let base =
        reqwest::Url::parse(crate::remote::configured_service()).map_err(|e| e.to_string())?;
    let mut url = base.join("/v1/edge-relay").map_err(|e| e.to_string())?;
    let scheme = match base.scheme() {
        "https" => "wss",
        "http" if matches!(base.host_str(), Some("127.0.0.1" | "localhost" | "[::1]")) => "ws",
        _ => return Err("团队中继必须使用 HTTPS".into()),
    };
    if !base.username().is_empty() || base.password().is_some() {
        return Err("团队中继地址无效".into());
    }
    url.set_scheme(scheme).map_err(|_| "团队中继地址无效")?;
    let config = WebSocketConfig::default()
        .max_message_size(Some(crate::relay_io::MAX_MESSAGE_BYTES))
        .max_frame_size(Some(crate::relay_io::MAX_MESSAGE_BYTES));
    let (mut ws, _) = tokio::time::timeout(
        Duration::from_secs(5),
        tokio_tungstenite::connect_async_with_config(url.as_str(), Some(config), false),
    )
    .await
    .map_err(|_| "连接团队中继超时")?
    .map_err(|_| "连接团队中继失败")?;
    send(&mut ws, json!({"type":"auth","role":role,"token":token})).await?;
    Ok(ws)
}

pub(super) async fn send(ws: &mut Socket, message: Value) -> Result<(), String> {
    let message = message.to_string();
    if message.len() > crate::relay_io::MAX_MESSAGE_BYTES {
        return Err("团队消息过大".into());
    }
    tokio::time::timeout(
        Duration::from_secs(5),
        ws.send(Message::Text(message.into())),
    )
    .await
    .map_err(|_| "团队中继发送超时")?
    .map_err(|_| "团队中继连接断开".into())
}

pub(super) async fn next(ws: &mut Socket) -> Result<Value, String> {
    loop {
        match ws.next().await {
            Some(Ok(Message::Text(text))) => {
                return serde_json::from_str(&text).map_err(|_| "无效团队中继消息".into())
            }
            Some(Ok(Message::Ping(_))) => ws.flush().await.map_err(|_| "团队中继连接断开")?,
            Some(Ok(Message::Close(_))) | Some(Err(_)) | None => {
                return Err("团队中继连接断开".into())
            }
            _ => {}
        }
    }
}

fn route_lock(route: &str) -> std::sync::Arc<tokio::sync::Mutex<()>> {
    use std::{
        collections::HashMap,
        sync::{Arc, Mutex, OnceLock, Weak},
    };
    type RouteLock = tokio::sync::Mutex<()>;
    static ROUTES: OnceLock<Mutex<HashMap<String, Weak<RouteLock>>>> = OnceLock::new();
    let mut routes = ROUTES
        .get_or_init(Default::default)
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    if let Some(lock) = routes.get(route).and_then(Weak::upgrade) {
        return lock;
    }
    routes.retain(|_, weak| weak.strong_count() > 0);
    let lock = Arc::new(RouteLock::new(()));
    routes.insert(route.into(), Arc::downgrade(&lock));
    lock
}

pub(super) async fn exchange(
    peer: &Peer,
    key: &str,
    request: Value,
) -> Result<Value, ServiceError> {
    exchange_many(peer, key, vec![request])
        .await?
        .pop()
        .ok_or_else(|| ServiceError::offline("团队所在节点未返回结果"))
}

pub(super) async fn exchange_many(
    peer: &Peer,
    key: &str,
    requests: Vec<Value>,
) -> Result<Vec<Value>, ServiceError> {
    let lock = route_lock(&peer.route);
    let _guard = lock.lock().await;
    let mut socket = None;
    let mut connected = false;
    let mut responses = Vec::with_capacity(requests.len());
    for mut request in requests {
        let id = request["id"]
            .as_str()
            .map(str::to_owned)
            .unwrap_or_else(domain::id);
        request["id"] = json!(id);
        let deadline = if request["proof"].is_object() { 16 } else { 6 };
        let packet = seal(key, &peer.route, "request", request).map_err(ServiceError::rejected)?;
        let response = tokio::time::timeout(Duration::from_secs(deadline), async {
            if socket.is_none() {
                socket = Some(self::socket("mobile", &peer.route).await?);
            }
            let ws = socket.as_mut().ok_or("团队中继连接无效")?;
            if connected {
                send(ws, json!({"type":"packet","payload":packet})).await?;
            }
            loop {
                let message = next(ws).await?;
                match message["type"].as_str() {
                    Some("peer_disconnected") if connected => {
                        return Err("团队所在节点已断开，稍后重试".into())
                    }
                    Some("peer_connected") if !connected => {
                        send(ws, json!({"type":"packet","payload":packet})).await?;
                        connected = true;
                    }
                    Some("packet") => {
                        if let Ok(response) =
                            open(key, &peer.route, "response", &message["payload"])
                        {
                            if response["id"] == id {
                                return Ok::<Value, String>(response);
                            }
                        }
                    }
                    _ => {}
                }
            }
        })
        .await
        .map_err(|_| ServiceError::offline("团队所在节点暂不可达，稍后重试"))?
        .map_err(ServiceError::offline)?;
        let failed = response["revoked"] == true || response["error"].is_string();
        responses.push(response);
        if failed {
            break;
        }
    }
    Ok(responses)
}

pub(super) async fn listen(
    app: AppHandle,
    store: HostStore,
    route: String,
    listener: String,
    token: String,
) {
    loop {
        let _ = serve(&app, &store, &route, &listener, &token).await;
        let delay = Duration::from_millis(
            2_000 + u64::from(u16::from_str_radix(&route[..4], 16).unwrap_or(0) % 3000),
        );
        tokio::time::sleep(delay).await;
    }
}

async fn serve(
    app: &AppHandle,
    store: &HostStore,
    route: &str,
    listener: &str,
    token: &str,
) -> Result<(), String> {
    let mut ws = socket("desktop", listener).await?;
    loop {
        let envelope = tokio::time::timeout(Duration::from_secs(50), next(&mut ws)).await;
        let message = match envelope {
            Ok(result) => result?,
            Err(_) => {
                send(&mut ws, json!({"type":"ping"})).await?;
                continue;
            }
        };
        if message["type"] != "packet" {
            continue;
        }
        super::require_enabled(store)?;
        let payload = &message["payload"];
        let response = if let Some(response) =
            super::private_context::receive(store, route, token, payload).await?
        {
            Some(response)
        } else {
            receive_team(app, store, route, payload).await?
        };
        if let Some(payload) = response {
            send(&mut ws, json!({"type":"packet","payload":payload})).await?;
        }
    }
}

pub(super) async fn receive_team(
    app: &AppHandle,
    store: &HostStore,
    route: &str,
    payload: &Value,
) -> Result<Option<Value>, String> {
    let owner = store.clone();
    let route = route.to_owned();
    let payload = payload.clone();
    let response = tokio::task::spawn_blocking(move || {
        super::require_enabled(&owner)?;
        edge::receive(&owner, &route, &payload)
    })
    .await
    .map_err(|error| error.to_string())??;
    Ok(response.map(|response| {
        if let Some(team) = response.changed_team {
            super::owner_changed(app, team, true);
        }
        response.packet
    }))
}

pub(super) struct PullReceipt {
    result: Value,
    pub(super) chat_changed: bool,
}

pub(super) async fn pull(
    store: &HostStore,
    actor: &str,
    peer: &Peer,
    command: Option<&Value>,
) -> Result<Value, ServiceError> {
    pull_team(store, actor, peer, command)
        .await
        .map(|receipt| receipt.result)
}

fn chat_cursors(store: &HostStore, peer: &Peer) -> Result<(i64, i64), ServiceError> {
    let db = store.connection().map_err(ServiceError::offline)?;
    Ok((
        super::chat::latest(&db, &peer.team).map_err(ServiceError::offline)?,
        super::chat::recall_revision(&db, &peer.team).map_err(ServiceError::offline)?,
    ))
}

pub(super) async fn pull_team(
    store: &HostStore,
    actor: &str,
    peer: &Peer,
    command: Option<&Value>,
) -> Result<PullReceipt, ServiceError> {
    let sync = route_lock(&format!("sync:{}", peer.route));
    let _guard = sync.lock().await;
    let (known, profile) = if command.is_none() {
        edge::replica_check(store, peer, actor).map_err(ServiceError::offline)?
    } else {
        (None, None)
    };
    let (chat_after, recall_after) = chat_cursors(store, peer)?;
    let response = exchange(
        peer,
        &peer.key,
        json!({"command":command,"knownVersion":known,"profile":profile,
            "chatAfter":chat_after,"chatRecallAfter":recall_after}),
    )
    .await?;
    apply_pull(store, actor, peer, command, known, response)
}

pub(super) async fn pull_connected(
    store: &HostStore,
    actor: &str,
    peer: &Peer,
    socket: &mut Socket,
    pending: &mut bool,
) -> Result<PullReceipt, ServiceError> {
    let sync = route_lock(&format!("sync:{}", peer.route));
    let _guard = sync.lock().await;
    let (known, profile) =
        edge::replica_check(store, peer, actor).map_err(ServiceError::offline)?;
    let id = domain::id();
    let notification_route = digest(&notification_listener(peer));
    let (chat_after, recall_after) = chat_cursors(store, peer)?;
    let payload = seal(
        &peer.key,
        &peer.route,
        "request",
        json!({
            "id":id,"knownVersion":known,"profile":profile,
            "chatAfter":chat_after,"chatRecallAfter":recall_after
        }),
    )
    .map_err(ServiceError::rejected)?;
    let response = tokio::time::timeout(Duration::from_secs(6), async {
        send(socket, json!({"type":"packet","payload":payload})).await?;
        loop {
            let message = next(socket).await?;
            if message["type"] == "peer_disconnected" {
                return Err("团队所在节点已断开，稍后重试".to_owned());
            }
            if message["type"] == "packet" {
                if is_invalidation(peer, &notification_route, &message["payload"]) {
                    *pending = true;
                    continue;
                }
                if let Ok(response) = open(&peer.key, &peer.route, "response", &message["payload"])
                {
                    if response["id"] == id {
                        return Ok(response);
                    }
                }
            }
        }
    })
    .await
    .map_err(|_| ServiceError::offline("团队所在节点暂不可达，稍后重试"))?
    .map_err(ServiceError::offline)?;
    let chat_pending = response["chatPending"] == true || response["chat"]["more"] == true;
    let receipt = apply_pull(store, actor, peer, None, known, response)?;
    *pending |= chat_pending;
    Ok(receipt)
}

pub(super) fn is_invalidation(peer: &Peer, route: &str, payload: &Value) -> bool {
    open(&peer.key, route, "team-invalidation", payload)
        .is_ok_and(|hint| hint["type"] == "team-changed")
}

fn apply_pull(
    store: &HostStore,
    actor: &str,
    peer: &Peer,
    command: Option<&Value>,
    known: Option<String>,
    response: Value,
) -> Result<PullReceipt, ServiceError> {
    if response["revoked"] == true {
        edge::remove_replica(store, peer).map_err(ServiceError::offline)?;
        if command.is_some_and(|command| command["action"] == "leave-team") {
            return Ok(PullReceipt {
                result: json!({"teamId":peer.team}),
                chat_changed: false,
            });
        }
        return Err(ServiceError::rejected("团队成员授权已撤销"));
    }
    if let Some(error) = peer_rejection(command, &response) {
        return Err(ServiceError::rejected(error));
    }
    if response["unchanged"] != true || known.is_none() {
        edge::apply_replica(store, peer, actor, &response["document"])
            .map_err(ServiceError::offline)?;
    }
    let chat_changed = super::chat::apply_page(store, &peer.team, actor, &response["chat"])
        .map_err(ServiceError::offline)?;
    Ok(PullReceipt {
        result: response["result"].clone(),
        chat_changed,
    })
}

fn peer_rejection<'a>(command: Option<&Value>, response: &'a Value) -> Option<&'a str> {
    let error = response["error"].as_str()?;
    if error == "缺少字段 taskId"
        && command.is_some_and(|command| command["action"] == "chat-recall")
    {
        return Some("团队所在电脑的 Lumo 版本较旧，请更新后再撤回消息。");
    }
    if error == "缺少字段 taskId"
        && command.is_some_and(|command| command["action"] == super::chat_reply::CREATE_TASKS_ACTION)
    {
        return Some("团队所在电脑的 Lumo 版本较旧，请更新后再自动创建团队任务。");
    }
    if error == domain::TASK_ACTION_DENIED
        && command.is_some_and(|command| command["action"] == "discussion-status")
    {
        return Some("团队所在电脑的 Lumo 版本较旧，请更新后再管理讨论状态。");
    }
    // Older owners send the same rejection for non-participants and for unrelated task actions.
    if error == domain::TASK_ACTION_DENIED
        && response["taskConversationForAllMembers"] != true
        && command.is_some_and(|command| {
            matches!(
                command["action"].as_str(),
                Some("comment" | "reply-comment" | "discuss-in-chat" | "discuss" | "reply")
            )
        })
    {
        return Some("团队所在电脑的 Lumo 版本较旧，请更新该电脑的 Lumo 后再试评论或发起讨论。");
    }
    Some(error)
}

#[cfg(test)]
mod rejection_tests {
    use super::*;

    #[test]
    fn legacy_conversation_rejection_points_to_the_team_owner() {
        let legacy = json!({"error":domain::TASK_ACTION_DENIED});
        let current =
            json!({"error":domain::TASK_ACTION_DENIED,"taskConversationForAllMembers":true});
        for action in ["comment", "reply-comment", "discuss-in-chat"] {
            let command = json!({"action":action});
            assert!(peer_rejection(Some(&command), &legacy)
                .is_some_and(|message| message.contains("请更新该电脑的 Lumo")));
            assert_eq!(
                peer_rejection(Some(&command), &current),
                Some(domain::TASK_ACTION_DENIED)
            );
        }
        let classify = json!({"action":"classify-task"});
        assert_eq!(
            peer_rejection(Some(&classify), &legacy),
            Some(domain::TASK_ACTION_DENIED)
        );
        let discuss = json!({"action":"discuss-in-chat"});
        let blocking = json!({"error":"仅任务分派人、执行人或验收人可以设置阻塞讨论"});
        assert_eq!(
            peer_rejection(Some(&discuss), &blocking),
            blocking["error"].as_str()
        );
    }
}

pub(super) async fn join(
    store: &HostStore,
    token: &str,
    actor: &str,
    command: &Value,
) -> Result<Value, ServiceError> {
    let (route, invite_key) =
        invitation(domain::field(command, "code").map_err(ServiceError::rejected)?)
            .map_err(ServiceError::rejected)?;
    if edge::peers(store).map_err(ServiceError::offline)?.len() >= 20 {
        return Err(ServiceError::rejected("团队数量已达上限"));
    }
    let key = hmac::Key::new(hmac::HMAC_SHA256, token.as_bytes());
    let member_key = STANDARD
        .encode(hmac::sign(&key, format!("lumo-team-member-v1:{route}").as_bytes()).as_ref());
    let peer = Peer {
        team: String::new(),
        route,
        key: member_key,
    };
    let proof = json!({"purpose":"join-team","route":peer.route,"member":actor,
        "memberKey":peer.key,"memberName":command["memberName"]});
    let signature = sign(token, &proof).map_err(ServiceError::rejected)?;
    let response = exchange(&peer,&invite_key,json!({"member":actor,"memberKey":peer.key,
        "proof":proof,"signature":signature,"command":{"action":"join","memberName":command["memberName"]}})).await?;
    if let Some(error) = response["error"].as_str() {
        return Err(ServiceError::rejected(error));
    }
    if response["revoked"] == true {
        return Err(ServiceError::rejected("团队成员授权已撤销"));
    }
    edge::apply_replica(store, &peer, actor, &response["document"])
        .map_err(ServiceError::rejected)?;
    Ok(response["result"].clone())
}

pub(super) async fn request(
    app: &AppHandle,
    store: &HostStore,
    token: &str,
    command: &Value,
) -> Result<Value, ServiceError> {
    let actor = actor(token).map_err(ServiceError::rejected)?;
    let action = command["action"].as_str().unwrap_or("");
    let result = match action {
        "join" => join(store, token, &actor, command).await?,
        "create-team" => {
            edge::apply_owned(store, "", &actor, command)
                .map_err(ServiceError::rejected)?
                .ok_or_else(|| ServiceError::rejected("团队创建失败"))?
                .0
        }
        _ => {
            let team = edge::team_for(store, &actor, command).map_err(ServiceError::rejected)?;
            match edge::apply_owned(store, &team, &actor, command)
                .map_err(ServiceError::rejected)?
            {
                Some((result, changed)) => {
                    if changed {
                        super::owner_changed(app, team, false);
                    }
                    result
                }
                None => {
                    let peer = edge::peers(store)
                        .map_err(ServiceError::offline)?
                        .into_iter()
                        .find(|p| p.team == team)
                        .ok_or_else(|| ServiceError::rejected("团队不存在或不可访问"))?;
                    pull(store, &actor, &peer, Some(command)).await?
                }
            }
        }
    };
    let snapshot = edge::reassemble(store, &actor).map_err(ServiceError::offline)?;
    Ok(json!({"result":result,"snapshot":snapshot}))
}
