//! Durable, sender-scoped inbox. Platform ACKs happen only after ingest commits.
pub mod adapters;
mod receivers;
#[cfg(test)]
mod tests;
use super::{Channel, Delivery, Notice, Notifications};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, time::Duration};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::{mpsc, oneshot, Mutex};

pub type SocketReply = (Value, oneshot::Sender<Result<(), String>>);
#[derive(Default)]
pub struct Control {
    pub sockets: Mutex<BTreeMap<String, mpsc::Sender<SocketReply>>>,
    statuses: Mutex<BTreeMap<String, ConnectionStatus>>,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionStatus {
    channel_id: String,
    state: String,
    detail: String,
    at: u64,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Incoming {
    pub id: String,
    pub channel_id: String,
    pub sender: String,
    pub conversation: String,
    pub text: String,
    pub at: u64,
    pub agent_id: String,
    pub workspace_id: String,
    pub permission_mode: String,
    pub session_id: Option<String>,
    pub control_since: String,
}
#[derive(Clone)]
pub(super) struct Event {
    pub id: String,
    pub sender: String,
    pub conversation: String,
    pub text: String,
    pub at: u64,
    // Contains platform reply routing, possibly expiring credentials. Never serialized to UI.
    pub route: Value,
}
pub(super) fn enabled(c: &Channel) -> bool {
    c.enabled && c.get("controlEnabled") == "true"
}
pub(super) fn authorized(c: &Channel, sender: &str) -> bool {
    !sender.is_empty()
        && if c.kind == "wechat" {
            sender == c.get("targetId")
        } else {
            c.get("allowedSenders")
                .split(|ch: char| ch == ',' || ch.is_whitespace())
                .any(|id| !id.is_empty() && id == sender)
        }
}
pub(super) fn validate(c: &Channel) -> Result<(), String> {
    if c.get("controlEnabled") != "true" {
        return Ok(());
    }
    if ![
        "wechat",
        "feishu",
        "wecom",
        "dingtalk",
        "slack",
        "telegram",
        "qq",
        "qq-onebot",
    ]
    .contains(&c.kind.as_str())
    {
        return Err("此渠道暂不支持接收任务".into());
    }
    for key in ["controlAgentId", "controlWorkspaceId"] {
        if c.get(key).is_empty() {
            return Err("请选择任务控制使用的 Agent 和工作区".into());
        }
    }
    if !["", "ask", "auto", "full"].contains(&c.get("controlPermissionMode")) {
        return Err("任务权限模式无效".into());
    }
    if c.kind != "wechat" && c.get("allowedSenders").trim().is_empty() {
        return Err("请填写允许派发任务的用户 ID".into());
    }
    let required: &[&str] = match c.kind.as_str() {
        "feishu" | "dingtalk" => &["appId", "appSecret", "controlChatId"],
        "slack" => &["appToken", "botToken", "controlChatId"],
        "wecom" => &["botId", "botSecret", "controlChatId"],
        "qq" => &["targetId"],
        "qq-onebot" => &["receiveUrl"],
        _ => &[],
    };
    for key in required {
        if c.get(key).is_empty() {
            return Err(format!("任务控制缺少 {key}"));
        }
    }
    if c.kind == "qq" && c.get("targetType") == "channel" {
        return Err("QQ 任务控制支持私聊或群聊，请选择对应对象".into());
    }
    if c.kind == "telegram" && c.get("chatId").parse::<i64>().is_err() {
        return Err("Telegram 接收任务请填写数字 Chat ID".into());
    }
    if c.kind == "qq-onebot" {
        receivers::onebot_url(c)?;
    }
    Ok(())
}
fn db(state: &Notifications) -> Result<Connection, String> {
    let dir = state.root.join("notifications/control");
    std::fs::create_dir_all(&dir).map_err(|_| "无法创建任务收件箱")?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700))
            .map_err(|_| "收件箱权限设置失败")?;
    }
    let path = dir.join("inbox.sqlite");
    let conn = Connection::open(&path).map_err(|_| "任务收件箱打开失败")?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600))
            .map_err(|_| "收件箱权限设置失败")?;
    }
    conn.busy_timeout(Duration::from_secs(3))
        .map_err(|_| "任务收件箱忙")?;
    conn.execute_batch("PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS inbox(id TEXT PRIMARY KEY, channel TEXT NOT NULL, envelope TEXT NOT NULL, route TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'pending', session TEXT, created INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS inbox_state ON inbox(state,created);
      CREATE TABLE IF NOT EXISTS replies(id TEXT NOT NULL, phase TEXT NOT NULL, receipt TEXT NOT NULL, PRIMARY KEY(id,phase));
      CREATE TABLE IF NOT EXISTS cursors(channel TEXT PRIMARY KEY,value TEXT NOT NULL);") .map_err(|_| "任务收件箱初始化失败")?;
    Ok(conn)
}
fn storage_error(_: rusqlite::Error) -> String {
    "任务收件箱读写失败".into()
}
pub(super) fn cursor(state: &Notifications, id: &str) -> Result<String, String> {
    Ok(db(state)?
        .query_row("SELECT value FROM cursors WHERE channel=?1", [id], |r| {
            r.get(0)
        })
        .optional()
        .map_err(storage_error)?
        .unwrap_or_default())
}
pub(super) fn save_cursor(state: &Notifications, id: &str, value: &str) -> Result<(), String> {
    db(state)?.execute("INSERT INTO cursors VALUES(?1,?2) ON CONFLICT(channel) DO UPDATE SET value=excluded.value", params![id,value]).map_err(storage_error)?;
    Ok(())
}
pub(super) async fn accept(app: &AppHandle, source: &Channel, event: Event) -> Result<(), String> {
    let app = app.clone();
    let source = source.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if ingest(&app.state::<Notifications>(), &source, event)? {
            let _ = app.emit_to("main", "notification-control-incoming", ());
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

fn ingest(state: &Notifications, source: &Channel, event: Event) -> Result<bool, String> {
    let Some(c) = state
        .read()?
        .into_iter()
        .find(|c| c.id == source.id && c.kind == source.kind)
    else {
        return Ok(false);
    };
    // Re-check current policy; a disabled or reconfigured connection cannot enqueue work.
    if !enabled(&c)
        || !authorized(&c, &event.sender)
        || c.get("controlSince") != source.get("controlSince")
    {
        return Ok(false);
    }
    let since = c
        .get("controlSince")
        .split(':')
        .next()
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(0);
    if event.at > 0 && event.at.saturating_add(5000) < since {
        return Ok(false);
    }
    if event.id.is_empty()
        || event.id.len() > 512
        || event.text.trim().is_empty()
        || event.text.len() > 20000
        || event.sender.len() > 512
        || event.conversation.len() > 512
    {
        return Ok(false);
    }
    let id = format!(
        "{:x}",
        Sha256::digest(format!("{}:{}:{}", c.id.len(), c.id, event.id))
    );
    let incoming = Incoming {
        id: id.clone(),
        channel_id: c.id.clone(),
        sender: event.sender,
        conversation: event.conversation,
        text: event.text.trim().into(),
        at: super::now(),
        agent_id: c.get("controlAgentId").into(),
        workspace_id: c.get("controlWorkspaceId").into(),
        permission_mode: if c.get("controlPermissionMode").is_empty() {
            "ask"
        } else {
            c.get("controlPermissionMode")
        }
        .into(),
        control_since: c.get("controlSince").into(),
        session_id: None,
    };
    let conn = db(state)?;
    // Bound backlog; leave the platform event unacknowledged if durable capacity is full.
    if conn
        .query_row(
            "SELECT COUNT(*) FROM inbox WHERE state='pending'",
            [],
            |r| r.get::<_, i64>(0),
        )
        .map_err(storage_error)?
        >= 1000
    {
        return Err("待处理任务过多，请先处理本机收件箱".into());
    }
    let inserted = conn.execute(
        "INSERT OR IGNORE INTO inbox(id,channel,envelope,route,created) VALUES(?1,?2,?3,?4,?5)",
        params![
            id,
            c.id,
            json!(incoming).to_string(),
            event.route.to_string(),
            incoming.at as i64
        ],
    )
    .map_err(storage_error)?;
    Ok(inserted != 0)
}
fn load(state: &Notifications, id: &str) -> Result<(Incoming, Value), String> {
    db(state)?
        .query_row(
            "SELECT envelope,route,session FROM inbox WHERE id=?1",
            [id],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, Option<String>>(2)?,
                ))
            },
        )
        .optional()
        .map_err(storage_error)?
        .ok_or_else(|| "任务消息不存在".to_string())
        .and_then(|(v, route, session)| {
            let mut incoming: Incoming = serde_json::from_str(&v).map_err(|_| "任务消息损坏")?;
            incoming.session_id = session;
            Ok((
                incoming,
                serde_json::from_str(&route).map_err(|_| "任务回复路由损坏")?,
            ))
        })
}
fn current_channel(state: &Notifications, incoming: &Incoming) -> Result<Channel, String> {
    let channels = state.read()?;
    allowed_channel(&channels, incoming)
        .cloned()
        .ok_or("渠道已关闭或发送者授权已撤销".into())
}
fn allowed_channel<'a>(channels: &'a [Channel], incoming: &Incoming) -> Option<&'a Channel> {
    channels.iter().find(|c| {
        c.id == incoming.channel_id
            && enabled(c)
            && authorized(c, &incoming.sender)
            && c.get("controlSince") == incoming.control_since
    })
}
#[tauri::command]
pub async fn notification_control_pending(
    app: AppHandle,
) -> Result<Vec<Incoming>, String> {
    tauri::async_runtime::spawn_blocking(move || pending(&app.state::<Notifications>()))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn notification_control_propose(
    app: AppHandle,
    id: String,
) -> Result<crate::task_inbox::Item, String> {
    let next = app.clone();
    let item = tauri::async_runtime::spawn_blocking(move || {
        propose(
            &next.state::<Notifications>(),
            &next.state::<crate::Hub>().host,
            &id,
        )
    })
    .await
    .map_err(|e| e.to_string())??;
    crate::task_inbox::changed(&app);
    Ok(item)
}
fn propose(
    notifications: &Notifications,
    store: &crate::host_store::HostStore,
    id: &str,
) -> Result<crate::task_inbox::Item, String> {
    let (incoming, _) = load(notifications, id)?;
    let channel = current_channel(notifications, &incoming)?;
    let rest = incoming
        .text
        .trim()
        .strip_prefix("/propose")
        .ok_or("请使用 /propose 任务内容")?;
    if !rest.is_empty() && !rest.starts_with(char::is_whitespace) {
        return Err("请使用 /propose 任务内容".into());
    }
    let text = rest.trim();
    if text.is_empty() {
        return Err("任务内容不能为空".into());
    }
    let proposal = crate::task_inbox::Proposal {
        idempotency_key: incoming.id.clone(),
        draft: crate::task_inbox::Draft {
            automation: None,
            manual_dispatch: false,
            title: text
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
                .chars()
                .take(80)
                .collect(),
            instruction: text.into(),
            note: "".into(),
            mention_ids: vec![],
            attachments: vec![],
            workspace_id: channel.get("controlWorkspaceId").into(),
            workspace_ids: vec![],
            workspace_mode: None,
            workspace_path: String::new(),
            agent_id: channel.get("controlAgentId").into(),
            profile_id: "".into(),
            native_model: None,
            reasoning_effort: None,
            permission_mode: "ask".into(),
            parameters: Default::default(),
        },
        project_required: true,
        required_parameters: vec![],
        clarification_required: false,
        clarification_note: None,
    };
    let source = crate::task_inbox::Source {
        kind: "channel".into(),
        id: format!("channel:{}", channel.id),
        name: channel.name,
        event_id: incoming.id.clone(),
        session_id: None,
        evidence: Some(format!("发送者：{} · 已授权聊天请求", incoming.sender)),
    };
    let item = crate::task_inbox::submit(store, proposal, source)?;
    // Commit first so a crash before claiming is recovered by the same key.
    claim(notifications, id, &format!("proposal:{}", item.id))?;
    Ok(item)
}

fn pending(state: &Notifications) -> Result<Vec<Incoming>, String> {
    if !state.root.join("notifications/control/inbox.sqlite").try_exists().map_err(|_| "任务收件箱不可用")? {
        return Ok(Vec::new());
    }
    let conn = db(state)?;
    let mut query = conn
        .prepare("SELECT id,envelope FROM inbox WHERE state='pending' ORDER BY CASE WHEN json_extract(envelope,'$.text') GLOB '/stop*' OR json_extract(envelope,'$.text') GLOB '/status*' OR json_extract(envelope,'$.text') GLOB '/result*' OR json_extract(envelope,'$.text') GLOB '/help*' THEN 0 ELSE 1 END, created LIMIT 20")
        .map_err(storage_error)?;
    let rows = query
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
        .map_err(storage_error)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(storage_error)?;
    if rows.is_empty() {
        return Ok(Vec::new());
    }
    let channels = state.read()?;
    let mut result = Vec::new();
    for (id, envelope) in rows {
        let mut item: Incoming = serde_json::from_str(&envelope).map_err(|_| "任务消息损坏")?;
        if let Some(c) = allowed_channel(&channels, &item) {
            item.agent_id = c.get("controlAgentId").into();
            item.workspace_id = c.get("controlWorkspaceId").into();
            item.permission_mode = if c.get("controlPermissionMode").is_empty() {
                "ask"
            } else {
                c.get("controlPermissionMode")
            }
            .into();
            result.push(item);
        } else {
            conn.execute("UPDATE inbox SET state='revoked' WHERE id=?1 AND state='pending'", [id])
                .map_err(storage_error)?;
        }
    }
    Ok(result)
}
#[tauri::command]
pub async fn notification_control_claim(
    state: State<'_, Notifications>,
    id: String,
    session_id: String,
) -> Result<bool, String> {
    claim(&state, &id, &session_id)
}
fn claim(state: &Notifications, id: &str, session_id: &str) -> Result<bool, String> {
    if session_id.is_empty() || session_id.len() > 128 {
        return Err("任务会话标识无效".into());
    }
    let (item, _) = load(&state, &id)?;
    current_channel(&state, &item)?;
    Ok(db(&state)?
        .execute(
            "UPDATE inbox SET state='claimed',session=?2 WHERE id=?1 AND state='pending'",
            params![id, session_id],
        )
        .map_err(storage_error)?
        == 1)
}
#[tauri::command]
pub async fn notification_control_reply(
    app: AppHandle,
    state: State<'_, Notifications>,
    id: String,
    phase: String,
    mut notice: Notice,
) -> Result<Delivery, String> {
    notice.locale = crate::language::current_locale(&app);
    reply(&app, &state, &id, &phase, &notice).await
}
async fn reply(
    app: &AppHandle,
    state: &Notifications,
    id: &str,
    phase: &str,
    notice: &Notice,
) -> Result<Delivery, String> {
    notice.validate()?;
    if !["accepted", "approval", "result", "command", "error"].contains(&phase) {
        return Err("回复阶段无效".into());
    }
    let (incoming, route) = load(state, id)?;
    let c = current_channel(state, &incoming)?;
    let mut receipt = Delivery {
        channel_id: c.id.clone(),
        name: c.name.clone(),
        status: "sending".into(),
        detail: None,
        at: super::now(),
    };
    // Atomic unique reservation serializes concurrent IPC and survives renderer restarts.
    {
        let conn = db(state)?;
        let inserted = conn
            .execute(
                "INSERT OR IGNORE INTO replies VALUES(?1,?2,?3)",
                params![id, phase, json!(receipt).to_string()],
            )
            .map_err(storage_error)?;
        if inserted == 0 {
            let saved: String = conn
                .query_row(
                    "SELECT receipt FROM replies WHERE id=?1 AND phase=?2",
                    params![id, phase],
                    |r| r.get(0),
                )
                .map_err(storage_error)?;
            let mut old: Delivery = serde_json::from_str(&saved).map_err(|_| "回复回执损坏")?;
            if old.status == "sending" {
                old.status = "unknown".into();
                old.detail = Some("上次回复结果未确认，未自动重发".into());
            }
            return Ok(old);
        }
    }
    let result = adapters::reply(state, &c, &incoming, &route, phase, notice).await;
    receipt.status = if result.is_ok() { "sent" } else { "error" }.into();
    receipt.detail = result.err();
    receipt.at = super::now();
    db(state)?
        .execute(
            "UPDATE replies SET receipt=?3 WHERE id=?1 AND phase=?2",
            params![id, phase, json!(receipt).to_string()],
        )
        .map_err(storage_error)?;
    if ["result", "command", "error"].contains(&phase) {
        db(state)?
            .execute("UPDATE inbox SET state='done' WHERE id=?1", [id])
            .map_err(storage_error)?;
    }
    if receipt.status != "sent" {
        let locale = notice.locale;
        let _ = super::system(
            app,
            &Notice {
                title: locale
                    .text("Lumo · 聊天任务回复失败", "Lumo · Task reply failed")
                    .into(),
                text: format!(
                    "{}\n{}",
                    c.name,
                    receipt
                        .detail
                        .as_deref()
                        .unwrap_or(locale.text("请检查连接", "Check the connection"))
                ),
                locale,
            },
        );
    }
    Ok(receipt)
}
#[tauri::command]
pub async fn notification_control_status(
    state: State<'_, Notifications>,
) -> Result<Vec<ConnectionStatus>, String> {
    Ok(state
        .control
        .statuses
        .lock()
        .await
        .values()
        .cloned()
        .collect())
}
pub(super) async fn status(state: &Notifications, id: &str, kind: &str, detail: &str) {
    state.control.statuses.lock().await.insert(
        id.into(),
        ConnectionStatus {
            channel_id: id.into(),
            state: kind.into(),
            detail: detail.into(),
            at: super::now(),
        },
    );
}
/// One worker per bot; changing configuration aborts its old socket before reconnecting.
pub fn start(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let mut workers: BTreeMap<String, (String, tokio::task::JoinHandle<()>)> = BTreeMap::new();
        let state = app.state::<Notifications>();
        let mut changes = state.configuration_changed.subscribe();
        loop {
            let handle = app.clone();
            let channels = tauri::async_runtime::spawn_blocking(move || {
                handle.state::<Notifications>().read().unwrap_or_default()
            })
            .await
            .unwrap_or_default();
            workers.retain(|id, (fingerprint, worker)| {
                let keep = channels.iter().any(|c| {
                    enabled(c) && c.kind != "wechat" && &c.id == id
                        && serde_json::to_string(&c.config).ok().as_ref() == Some(fingerprint)
                });
                if !keep {
                    worker.abort();
                }
                keep
            });
            for c in channels.iter().filter(|c| enabled(c) && c.kind != "wechat") {
                if workers.contains_key(&c.id) {
                    continue;
                }
                let fingerprint = serde_json::to_string(&c.config).unwrap_or_default();
                let handle = app.clone();
                let id = c.id.clone();
                let c = c.clone();
                let worker = tokio::spawn(async move {
                    let mut failures = 0u32;
                    loop {
                        let state = handle.state::<Notifications>();
                        status(&state, &c.id, "connecting", "正在连接任务机器人").await;
                        let started = std::time::Instant::now();
                        let error = receivers::run(&handle, &c)
                            .await
                            .err()
                            .unwrap_or_else(|| "连接已关闭".into());
                        state.control.sockets.lock().await.remove(&c.id);
                        status(&state, &c.id, "error", &error).await;
                        if started.elapsed() > Duration::from_secs(120) {
                            failures = 0;
                        }
                        failures = failures.saturating_add(1);
                        tokio::time::sleep(Duration::from_secs(
                            (2u64.pow(failures.min(6))).min(60),
                        ))
                        .await;
                    }
                });
                workers.insert(id, (fingerprint, worker));
            }
            {
                let mut statuses = state.control.statuses.lock().await;
                statuses.retain(|id, _| {
                    workers.contains_key(id)
                        || channels.iter().any(|c| c.id == *id && c.kind == "wechat" && enabled(c))
                });
            }
            let _ = tokio::time::timeout(Duration::from_secs(30), changes.changed()).await;
        }
    });
}
