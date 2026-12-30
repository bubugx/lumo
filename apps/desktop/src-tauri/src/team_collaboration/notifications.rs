//! Notifications use a pair's existing membership credential on a separate
//! relay route, so short RPC connections cannot displace the standing channel.
use super::{client, edge};
use crate::host_store::HostStore;
use serde_json::json;
use std::time::Duration;
use tauri::AppHandle;
use tokio::sync::broadcast;
use tokio::time::Instant;

const HEARTBEAT_IDLE: Duration = Duration::from_secs(50);
const HEARTBEAT_TIMEOUT: Duration = Duration::from_secs(10);

pub(super) struct Channel {
    pub route: String,
    listener: String,
    peer: edge::Peer,
}

impl Channel {
    pub(super) fn new(peer: edge::Peer) -> Self {
        let listener = client::notification_listener(&peer);
        Self {
            route: client::digest(&listener),
            listener,
            peer,
        }
    }
}

fn reconnect_delay(route: &str) -> Duration {
    Duration::from_millis(
        2_000 + u64::from(u16::from_str_radix(&route[..4], 16).unwrap_or(0) % 3000),
    )
}

async fn invalidate(socket: &mut client::Socket, channel: &Channel) -> Result<(), String> {
    let payload = client::seal(
        &channel.peer.key,
        &channel.route,
        "team-invalidation",
        json!({"type":"team-changed"}),
    )?;
    client::send(socket, json!({"type":"packet","payload":payload})).await
}

pub(super) async fn publish(
    app: AppHandle,
    store: HostStore,
    channel: Channel,
    mut changes: broadcast::Receiver<String>,
) {
    loop {
        if super::require_enabled(&store).is_err() {
            return;
        }
        let _ = publish_connection(&app, &store, &channel, &mut changes).await;
        tokio::time::sleep(reconnect_delay(&channel.route)).await;
    }
}

async fn publish_connection(
    app: &AppHandle,
    store: &HostStore,
    channel: &Channel,
    changes: &mut broadcast::Receiver<String>,
) -> Result<(), String> {
    let mut socket = client::socket("desktop", &channel.listener).await?;
    let mut connected = false;
    let mut active = edge::channel_active(store, &channel.peer.route)?;
    let mut deadline = Instant::now() + HEARTBEAT_IDLE;
    let mut awaiting_pong = false;
    loop {
        tokio::select! {
            message = client::next(&mut socket) => {
                let message = message?;
                awaiting_pong = false;
                deadline = Instant::now() + HEARTBEAT_IDLE;
                match message["type"].as_str() {
                    Some("peer_connected") => {
                        connected = true;
                        // Rejoining clients catch up from the owner, including revocations.
                        active = edge::channel_active(store, &channel.peer.route)?;
                        invalidate(&mut socket, channel).await?;
                    }
                    Some("peer_disconnected") => connected = false,
                    Some("packet") => {
                        if let Some(response) = client::receive_team(app, store, &channel.peer.route, &message["payload"]).await? {
                            client::send(&mut socket, json!({"type":"packet","payload":response})).await?;
                        }
                    }
                    _ => {}
                }
            }
            _ = tokio::time::sleep_until(deadline) => {
                if awaiting_pong {
                    return Err("团队通知连接无响应".into());
                }
                client::send(&mut socket, json!({"type":"ping"})).await?;
                awaiting_pong = true;
                deadline = Instant::now() + HEARTBEAT_TIMEOUT;
            }
            event = changes.recv() => {
                match event {
                    Ok(team) if team != channel.peer.team => continue,
                    Err(broadcast::error::RecvError::Closed) => return Ok(()),
                    Ok(_) | Err(broadcast::error::RecvError::Lagged(_)) => {}
                }
                let still_active = edge::channel_active(store, &channel.peer.route)?;
                if connected && (active || still_active) {
                    invalidate(&mut socket, channel).await?;
                }
                active = still_active;
            }
        }
    }
}

pub(super) async fn subscribe(app: AppHandle, channel: Channel) {
    loop {
        if !super::enabled(&app).unwrap_or(false) {
            return;
        }
        let _ = subscribe_connection(&app, &channel).await;
        super::peer_offline(&app, &channel.peer.team);
        tokio::time::sleep(reconnect_delay(&channel.route)).await;
    }
}

async fn subscribe_connection(app: &AppHandle, channel: &Channel) -> Result<(), String> {
    let mut socket = client::socket("mobile", &channel.route).await?;
    loop {
        let message = match tokio::time::timeout(HEARTBEAT_IDLE, client::next(&mut socket)).await {
            Ok(message) => message?,
            Err(_) => {
                client::send(&mut socket, json!({"type":"ping"})).await?;
                tokio::time::timeout(HEARTBEAT_TIMEOUT, client::next(&mut socket))
                    .await
                    .map_err(|_| "团队通知连接无响应")??
            }
        };
        match message["type"].as_str() {
            Some("packet") => {
                if client::is_invalidation(&channel.peer, &channel.route, &message["payload"]) {
                    super::sync_notification(app, &channel.peer, &mut socket).await?;
                }
            }
            Some("peer_disconnected") => super::peer_offline(app, &channel.peer.team),
            _ => {}
        }
    }
}
