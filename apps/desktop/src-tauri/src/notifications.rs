//! Notification credentials stay local; snapshots and remote projections contain only channel IDs.
#[cfg(feature = "desktop")]
pub mod control;
mod providers;
#[cfg(test)]
mod tests;
pub mod wechat;

#[cfg(feature = "desktop")]
use crate::language::current_locale;
use crate::language::Locale;
use serde::{Deserialize, Serialize};
use serde_json::json;
#[cfg(not(feature = "desktop"))]
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    sync::{Arc, Weak},
};
#[cfg(feature = "desktop")]
use tauri::{AppHandle, State};
#[cfg(feature = "desktop")]
use tauri_plugin_notification::NotificationExt;
#[cfg(any(feature = "desktop", test))]
use tokio::sync::watch;
use tokio::sync::{Mutex, OwnedMutexGuard};

const SECRET_FIELDS: &[&str] = &[
    "webhookUrl",
    "secret",
    "token",
    "appSecret",
    "contextToken",
    "syncBuf",
    "appToken",
    "botToken",
    "botSecret",
];
const STORE: &str = "notification-channels:v1";

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Channel {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub enabled: bool,
    #[serde(default)]
    pub config: BTreeMap<String, String>,
    #[serde(default, skip_deserializing)]
    pub configured_secrets: Vec<String>,
}
impl Channel {
    fn get(&self, key: &str) -> &str {
        self.config.get(key).map(String::as_str).unwrap_or("")
    }
    fn public(&self) -> Self {
        let mut channel = self.clone();
        for key in SECRET_FIELDS {
            if channel.config.remove(*key).is_some_and(|v| !v.is_empty()) {
                channel.configured_secrets.push((*key).into());
            }
        }
        channel
    }
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Notice {
    pub title: String,
    pub text: String,
    #[serde(skip, default = "default_notice_locale")]
    pub(crate) locale: Locale,
}

fn default_notice_locale() -> Locale {
    Locale::Chinese
}

impl Notice {
    fn truncate(&self, text: &str, limit: usize) -> String {
        providers::truncate_with_suffix(
            text,
            limit,
            self.locale.text(
                "\n…（完整结果见 Lumo）",
                "\n… (See the full result in Lumo.)",
            ),
        )
    }

    fn validate(&self) -> Result<(), String> {
        if self.title.trim().is_empty() || self.title.len() > 1024 || self.text.len() > 64 * 1024 {
            return Err("通知标题或正文长度无效".into());
        }
        Ok(())
    }
}
#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Delivery {
    pub channel_id: String,
    pub name: String,
    pub status: String,
    pub detail: Option<String>,
    pub at: u64,
}
pub struct Notifications {
    #[cfg(feature = "desktop")]
    control: control::Control,
    #[cfg(feature = "desktop")]
    wechat_logins: Mutex<BTreeMap<String, wechat::Login>>,
    root: PathBuf,
    configuration: Mutex<()>,
    #[cfg(any(feature = "desktop", test))]
    configuration_changed: watch::Sender<()>,
    delivery: Mutex<BTreeMap<PathBuf, Weak<Mutex<()>>>>,
}
impl Notifications {
    pub fn new(root: PathBuf) -> Self {
        Self {
            #[cfg(feature = "desktop")]
            control: control::Control::default(),
            #[cfg(feature = "desktop")]
            wechat_logins: Mutex::new(BTreeMap::new()),
            root,
            configuration: Mutex::new(()),
            #[cfg(any(feature = "desktop", test))]
            configuration_changed: watch::channel(()).0,
            delivery: Mutex::new(BTreeMap::new()),
        }
    }
    fn read(&self) -> Result<Vec<Channel>, String> {
        Self::read_at(&self.root)
    }
    fn read_at(root: &Path) -> Result<Vec<Channel>, String> {
        crate::credentials::read(root, STORE)?
            .map(|value| {
                serde_json::from_str(&value).map_err(|_| "通知配置损坏，请检查本地凭据".into())
            })
            .unwrap_or_else(|| Ok(Vec::new()))
    }
    fn write(&self, channels: &[Channel]) -> Result<(), String> {
        let value = serde_json::to_string(channels).map_err(|_| "通知配置序列化失败")?;
        crate::credentials::write(&self.root, STORE, Some(&value))?;
        #[cfg(any(feature = "desktop", test))]
        self.configuration_changed.send_replace(());
        Ok(())
    }
    #[cfg(any(feature = "desktop", test))]
    async fn save(&self, channel: Channel) -> Result<Channel, String> {
        self.save_channel(channel, false).await
    }

    async fn save_channel(
        &self,
        mut channel: Channel,
        outbound_only: bool,
    ) -> Result<Channel, String> {
        let _lock = self.configuration.lock().await;
        let mut channels = self.read()?;
        if outbound_only
            && channels
                .iter()
                .any(|old| old.id == channel.id && old.get("controlEnabled") == "true")
        {
            return Err("此渠道已启用接收端控制，请在客户端的通知设置中编辑".into());
        }
        if channel.id.is_empty()
            || channel.id == "system"
            || channel.id.len() > 128
            || channel.name.trim().is_empty()
            || channel.name.len() > 320
        {
            return Err("请填写有效的渠道名称".into());
        }
        channel.name = channel.name.trim().into();
        channel.configured_secrets.clear();
        for value in channel.config.values_mut() {
            *value = value.trim().into();
        }
        if channel.config.len() > 48 || channel.config.values().any(|s| s.len() > 8192) {
            return Err("渠道配置过长".into());
        }
        if let Some(old) = channels
            .iter()
            .find(|c| c.id == channel.id && c.kind == channel.kind)
        {
            for key in SECRET_FIELDS {
                // An omitted/blank secret retains the saved value. Explicit empty string in
                // clearSecrets removes optional credentials without returning their contents.
                if channel.get(key).is_empty() {
                    if let Some(value) = old.config.get(*key) {
                        channel.config.insert((*key).into(), value.clone());
                    }
                }
            }
        }
        let clear = channel.config.remove("clearSecrets").unwrap_or_default();
        for key in clear.split(',').filter(|key| SECRET_FIELDS.contains(key)) {
            channel.config.remove(key);
        }
        // Renderer cannot move the replay cutoff backwards. Enabling control starts
        // a new epoch; messages queued under an older opt-in are never dispatched.
        #[cfg(feature = "desktop")]
        {
            let old = channels.iter().find(|c| c.id == channel.id);
            if channel.get("controlEnabled") == "true" {
                let since = old
                    .filter(|c| {
                        c.kind == channel.kind
                            && c.get("controlEnabled") == "true"
                            && [
                                "controlAgentId",
                                "controlWorkspaceId",
                                "controlPermissionMode",
                                "allowedSenders",
                                "targetId",
                                "targetType",
                                "controlChatId",
                                "appId",
                                "appSecret",
                                "token",
                                "botToken",
                                "appToken",
                                "botId",
                                "botSecret",
                                "receiveUrl",
                                "endpoint",
                                "threadId",
                                "chatId",
                            ]
                            .iter()
                            .all(|key| c.get(key) == channel.get(key))
                    })
                    .map(|c| c.get("controlSince").to_string())
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| format!("{}:{}", now(), uuid::Uuid::new_v4()));
                channel.config.insert("controlSince".into(), since);
            } else {
                channel.config.remove("controlSince");
            }
            control::validate(&channel)?;

            if control::enabled(&channel) {
                let key = match channel.kind.as_str() {
                    "wechat" | "wecom" => "botId",
                    "telegram" => "token",
                    "slack" => "appToken",
                    "qq-onebot" => "receiveUrl",
                    _ => "appId",
                };
                if !channel.get(key).is_empty()
                    && channels.iter().any(|c| {
                        c.id != channel.id
                            && c.kind == channel.kind
                            && control::enabled(c)
                            && c.get(key) == channel.get(key)
                    })
                {
                    return Err(
                        "此机器人已在另一渠道启用任务控制，请编辑原渠道，避免接收连接冲突".into(),
                    );
                }
            }
        }
        providers::validate(&channel, false)?;
        if !channels.iter().any(|c| c.id == channel.id) && channels.len() >= 100 {
            return Err("通知渠道最多 100 个".into());
        }
        channels.retain(|c| c.id != channel.id);
        channels.push(channel.clone());
        self.write(&channels)?;
        Ok(channel.public())
    }

    pub(crate) async fn public_channels(&self) -> Result<Vec<Channel>, String> {
        let _lock = self.configuration.lock().await;
        Ok(self.read()?.iter().map(Channel::public).collect())
    }

    pub(crate) async fn save_outbound(&self, channel: Channel) -> Result<Channel, String> {
        if channel.config.keys().any(|key| {
            !SECRET_FIELDS.contains(&key.as_str())
                && !matches!(
                    key.as_str(),
                    "botId"
                        | "appId"
                        | "chatId"
                        | "threadId"
                        | "targetId"
                        | "targetType"
                        | "sandbox"
                        | "endpoint"
                        | "clearSecrets"
                        | "baseUrl"
                        | "userId"
                        | "accountId"
                        | "receiverId"
                )
        }) {
            return Err("包含出站通知未支持的配置字段".into());
        }
        self.save_channel(channel, true).await
    }

    pub(crate) async fn public_delete(&self, id: &str) -> Result<(), String> {
        let _lock = self.configuration.lock().await;
        let mut channels = self.read()?;
        channels.retain(|channel| channel.id != id);
        self.write(&channels)
    }

    #[cfg(not(feature = "desktop"))]
    pub(crate) async fn deliver_external(
        &self,
        key: &str,
        ids: &[String],
        title: String,
        text: String,
    ) -> Result<Vec<Delivery>, String> {
        let notice = Notice {
            title,
            text,
            locale: crate::language::host_locale(),
        };
        notice.validate()?;
        let mut ids = ids.to_vec();
        ids.sort();
        ids.dedup();
        let receipts =
            futures_util::future::join_all(ids.iter().map(|id| {
                self.deliver_one(key, id, &notice, |_| Err("Server 仅发送外部通知".into()))
            }))
            .await;
        receipts.into_iter().collect()
    }

    #[cfg(not(feature = "desktop"))]
    pub(crate) async fn test_external(&self, id: &str) -> Result<(), String> {
        let channel = self
            .read()?
            .into_iter()
            .find(|channel| channel.id == id && channel.enabled)
            .ok_or("通知渠道不存在或未启用")?;
        let locale = crate::language::host_locale();
        let notice = Notice {
            title: locale
                .text("Lumo · 通知连接测试", "Lumo · Test notification")
                .into(),
            text: locale
                .text(
                    "Lumo Server 通知渠道已连接。",
                    "Lumo Server notification channel connected.",
                )
                .into(),
            locale,
        };
        providers::send(&channel, &notice).await
    }

    #[cfg(not(feature = "desktop"))]
    pub(crate) fn channel_choices(root: &Path) -> Result<Value, String> {
        let channels: Vec<_> = Self::read_at(root)?.into_iter()
            .filter(|channel| channel.id != "system")
            .map(|channel| json!({"id":channel.id,"name":channel.name,"kind":channel.kind,"enabled":channel.enabled}))
            .collect();
        Ok(json!(channels))
    }

    #[cfg(feature = "desktop")]
    pub(crate) async fn public_test(
        &self,
        app: &AppHandle,
        channel_id: &str,
    ) -> Result<(), String> {
        let locale = current_locale(app);
        let notice = Notice {
            title: locale.text("Lumo · 通知连接测试", "Lumo · Test notification").into(),
            text: locale.text(
                "通知渠道已连接。定时任务绑定此渠道后，你将在这里收到任务结果。",
                "This channel is connected. You will receive results here when a scheduled task uses this channel.",
            ).into(),
            locale,
        };
        if channel_id == "system" {
            return system(app, &notice);
        }
        let channel = self
            .read()?
            .into_iter()
            .find(|channel| channel.id == channel_id)
            .ok_or("通知渠道不存在")?;
        if !channel.enabled {
            return Err("请先启用该渠道".into());
        }
        providers::send(&channel, &notice).await
    }

    #[cfg(feature = "desktop")]
    pub(crate) async fn public_deliver(
        &self,
        app: &AppHandle,
        delivery_id: String,
        channel_ids: Vec<String>,
        mut notice: Notice,
    ) -> Result<Vec<Delivery>, String> {
        notice.locale = current_locale(app);
        self.deliver(delivery_id, channel_ids, notice, |notice| {
            system(app, notice)
        })
        .await
    }
    fn receipt_path(&self, key: &str, channel_id: &str) -> PathBuf {
        let hash = Sha256::digest(format!("{}:{key}:{channel_id}", key.len()).as_bytes());
        self.root
            .join("notifications/receipts")
            .join(format!("{hash:x}.json"))
    }
    async fn deliver_one<F>(
        &self,
        key: &str,
        id: &str,
        notice: &Notice,
        system: F,
    ) -> Result<Delivery, String>
    where
        F: FnOnce(&Notice) -> Result<(), String>,
    {
        // Reserve durably before any external side effect. A crash during dispatch is
        // reported as unknown, never automatically replayed to a chat recipient.
        let path = self.receipt_path(key, id);
        let lease = {
            let mut locks = self.delivery.lock().await;
            locks.retain(|_, lock| lock.strong_count() > 0);
            if let Some(lease) = locks.get(&path).and_then(Weak::upgrade) {
                lease
            } else {
                let lease = Arc::new(Mutex::new(()));
                locks.insert(path.clone(), Arc::downgrade(&lease));
                lease
            }
        };
        let lease = Arc::new(lease.lock_owned().await);
        let reading_path = path.clone();
        let previous = tokio::task::spawn_blocking(move || match std::fs::read(reading_path) {
            Ok(raw) => serde_json::from_slice::<Delivery>(&raw)
                .map(Some)
                .map_err(|_| "通知回执损坏，未自动重发".to_string()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error.to_string()),
        })
        .await
        .map_err(|e| e.to_string())??;
        if let Some(mut receipt) = previous {
            if receipt.status == "sending" {
                receipt.status = "unknown".into();
                receipt.detail = Some("上次发送被中断，结果未知；请核对接收端，未自动重发".into());
            }
            return Ok(receipt);
        }
        let channel = if id == "system" {
            None
        } else {
            let root = self.root.clone();
            tokio::task::spawn_blocking(move || Self::read_at(&root))
                .await
                .map_err(|e| e.to_string())??
                .into_iter()
                .find(|c| c.id == id)
        };
        let mut receipt = Delivery {
            channel_id: id.into(),
            name: channel.as_ref().map(|c| c.name.clone()).unwrap_or_else(|| {
                if id == "system" {
                    "系统通知"
                } else {
                    "渠道已删除"
                }
                .into()
            }),
            status: "sending".into(),
            detail: None,
            at: now(),
        };
        save_receipt(&path, &receipt, lease.clone()).await?;
        let result = if id == "system" {
            system(notice)
        } else if let Some(channel) = channel {
            if !channel.enabled {
                Err("渠道已停用".into())
            } else {
                providers::send(&channel, notice).await
            }
        } else {
            Err("通知渠道已删除，请重新绑定".into())
        };
        receipt.status = if result.is_ok() { "sent" } else { "error" }.into();
        receipt.detail = result.err();
        receipt.at = now();
        save_receipt(&path, &receipt, lease).await?;
        Ok(receipt)
    }
}
async fn save_receipt(
    path: &Path,
    receipt: &Delivery,
    lease: Arc<OwnedMutexGuard<()>>,
) -> Result<(), String> {
    let (path, receipt) = (path.to_path_buf(), receipt.clone());
    tokio::task::spawn_blocking(move || {
        // A cancelled caller must not let a retry overtake an unfinished disk write.
        let _lease = lease;
        crate::storage::save(&path, &json!(receipt))
    })
    .await
    .map_err(|e| e.to_string())?
}
fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
#[cfg(feature = "desktop")]
fn system(app: &AppHandle, notice: &Notice) -> Result<(), String> {
    show_system(app, &notice.title, &notice.truncate(&notice.text, 500))
}
#[cfg(feature = "desktop")]
pub(crate) fn show_system(app: &AppHandle, title: &str, text: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    if tauri::is_dev() {
        static SENDER: std::sync::Once = std::sync::Once::new();
        SENDER.call_once(|| {
            // The backend accepts the sender once per process. Set it before Tauri's
            // development-mode Terminal default so macOS uses the registered Lumo icon.
            if let Err(error) = notify_rust::set_application(&app.config().identifier) {
                eprintln!("无法设置 Lumo 系统通知发送者：{error}");
            }
        });
    }
    app.notification()
        .builder()
        .title(title)
        .body(text)
        .show()
        .map_err(|_| "系统通知发送失败，请检查系统通知权限".into())
}
#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn plugin_notification_send(
    app: AppHandle,
    state: State<'_, crate::Hub>,
    plugin_id: String,
    mut notice: Notice,
) -> Result<(), String> {
    let data = crate::plugin_api::authorize(&state, &plugin_id, "notifications.send")?;
    let name = data["plugins"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|plugin| plugin["id"] == plugin_id && plugin["enabled"] == true)
        .and_then(|plugin| plugin["manifest"]["name"].as_str())
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .unwrap_or(&plugin_id);
    let title = notice.title.trim();
    if title.is_empty() {
        return Err("通知标题不能为空".into());
    }
    notice.title = format!("{name} · {title}");
    notice.validate()?;
    let text = providers::truncate_with_suffix(&notice.text, 500, "…");
    show_system(&app, &notice.title, &text)
}
#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn notification_channels(
    state: State<'_, Notifications>,
) -> Result<Vec<Channel>, String> {
    state.public_channels().await
}
#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn notification_channel_save(
    state: State<'_, Notifications>,
    channel: Channel,
) -> Result<Channel, String> {
    state.save(channel).await
}
#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn notification_channel_delete(
    state: State<'_, Notifications>,
    id: String,
) -> Result<(), String> {
    state.public_delete(&id).await
}
#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn notification_test(
    app: AppHandle,
    state: State<'_, Notifications>,
    channel_id: String,
) -> Result<(), String> {
    state.public_test(&app, &channel_id).await
}
#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn notification_deliver(
    app: AppHandle,
    state: State<'_, Notifications>,
    delivery_id: String,
    channel_ids: Vec<String>,
    notice: Notice,
) -> Result<Vec<Delivery>, String> {
    state
        .public_deliver(&app, delivery_id, channel_ids, notice)
        .await
}
impl Notifications {
    async fn deliver<F>(
        &self,
        delivery_id: String,
        channel_ids: Vec<String>,
        notice: Notice,
        system: F,
    ) -> Result<Vec<Delivery>, String>
    where
        F: Fn(&Notice) -> Result<(), String> + Sync,
    {
        notice.validate()?;
        if delivery_id.is_empty() || delivery_id.len() > 200 || channel_ids.len() > 100 {
            return Err("通知派发参数无效".into());
        }
        let mut ids = if channel_ids.is_empty() {
            vec!["system".to_string()]
        } else {
            channel_ids
        };
        ids.sort();
        ids.dedup();
        // Independent recipients run concurrently; duplicate IPC reads each recipient's receipt.
        let mut results = futures_util::future::join_all(ids.iter().map(|id| {
            let delivery_id = &delivery_id;
            let notice = &notice;
            let system = &system;
            async move {
                self.deliver_one(&delivery_id, id, &notice, &system)
                    .await
                    .unwrap_or_else(|detail| Delivery {
                        channel_id: id.clone(),
                        name: if id == "system" {
                            "系统通知".into()
                        } else {
                            "通知渠道".into()
                        },
                        status: "error".into(),
                        detail: Some(detail),
                        at: now(),
                    })
            }
        }))
        .await;
        if results.iter().any(|r| r.status != "sent")
            && !results.iter().any(|r| r.channel_id == "system")
        {
            let fallback = Notice {
                title: notice.title.clone(),
                text: format!(
                    "{}\n\n{}",
                    notice.locale.text(
                        "外部通知未全部送达，请在定时任务执行详情中查看。",
                        "Some external notifications were not delivered. Check the scheduled run details.",
                    ),
                    notice.text
                ),
                locale: notice.locale,
            };
            results.push(
                self.deliver_one(&delivery_id, "system", &fallback, &system)
                    .await?,
            );
        }
        Ok(results)
    }
}

#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn notification_qq_recipient(
    state: State<'_, Notifications>,
    channel_id: String,
) -> Result<Channel, String> {
    let channel = state
        .read()?
        .into_iter()
        .find(|c| c.id == channel_id)
        .ok_or("请先保存 QQ 渠道")?;
    if control::enabled(&channel) {
        return Err("请先关闭任务控制再识别接收对象，避免重复连接 QQ 网关".into());
    }
    let (target_type, target_id) = providers::qq_recipient(&channel).await?;
    let _lock = state.configuration.lock().await;
    let mut channels = state.read()?;
    let latest = channels
        .iter_mut()
        .find(|c| c.id == channel_id)
        .ok_or("QQ 渠道已删除")?;
    if latest.kind != channel.kind || latest.config != channel.config {
        return Err("渠道已修改，请重新识别接收对象".into());
    }
    latest.config.insert("targetType".into(), target_type);
    latest.config.insert("targetId".into(), target_id);
    let public = latest.public();
    state.write(&channels)?;
    Ok(public)
}
