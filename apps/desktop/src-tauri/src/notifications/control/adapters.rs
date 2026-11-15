use super::{Event, Incoming};
use crate::notifications::{providers, Channel, Notice, Notifications};
use serde_json::{json, Value};

fn s(v: &Value) -> String {
    v.as_str()
        .map(str::to_owned)
        .or_else(|| v.as_i64().map(|n| n.to_string()))
        .or_else(|| v.as_u64().map(|n| n.to_string()))
        .unwrap_or_default()
}
fn timestamp(v: &Value) -> u64 {
    v.as_u64()
        .or_else(|| v.as_str().and_then(|v| v.parse().ok()))
        .map(|n| if n < 10_000_000_000 { n * 1000 } else { n })
        .unwrap_or(0)
}
fn bound(c: &Channel, conversation: &str) -> bool {
    !conversation.is_empty()
        && conversation
            == match c.kind.as_str() {
                "wechat" | "qq" | "qq-onebot" => c.get("targetId"),
                "telegram" => c.get("chatId"),
                _ => c.get("controlChatId"),
            }
}
fn strip_mentions(text: &str) -> String {
    // Strip platform mention tokens only; remaining text is passed unchanged to the Agent.
    let re = regex::Regex::new(r"<@!?[A-Za-z0-9_]+>|@_user_\d+").unwrap();
    re.replace_all(text, "").trim().into()
}
pub(in crate::notifications) fn parse(c: &Channel, v: &Value) -> Option<Event> {
    let mut e = match c.kind.as_str() {
        "wechat" => {
            if v["message_type"] != 1 || v["group_id"].as_str().is_some_and(|s| !s.is_empty()) {
                return None;
            }
            let text = v["item_list"]
                .as_array()?
                .iter()
                .filter(|i| i["type"] == 1)
                .filter_map(|i| i["text_item"]["text"].as_str())
                .collect::<Vec<_>>()
                .join("\n");
            Event {
                id: s(&v["message_id"]),
                sender: s(&v["from_user_id"]),
                conversation: s(&v["from_user_id"]),
                text,
                at: timestamp(&v["create_time_ms"]),
                route: json!({}),
            }
        }
        "telegram" => {
            let m = &v["message"];
            if m["from"]["is_bot"] == true || m["chat"]["type"] == "channel" {
                return None;
            }
            if !c.get("threadId").is_empty() && s(&m["message_thread_id"]) != c.get("threadId") {
                return None;
            }
            Event {
                id: s(&v["update_id"]),
                sender: s(&m["from"]["id"]),
                conversation: s(&m["chat"]["id"]),
                text: s(&m["text"]),
                at: timestamp(&m["date"]),
                route: json!({"messageId":m["message_id"],"threadId":m["message_thread_id"]}),
            }
        }
        "qq" => {
            let m = &v["d"];
            let (sender, conversation, kind) = match v["t"].as_str()? {
                "C2C_MESSAGE_CREATE" => (
                    s(&m["author"]["user_openid"]),
                    s(&m["author"]["user_openid"]),
                    "user",
                ),
                "GROUP_AT_MESSAGE_CREATE" => (
                    s(&m["author"]["member_openid"]),
                    s(&m["group_openid"]),
                    "group",
                ),
                _ => return None,
            };
            if kind != c.get("targetType") {
                return None;
            }
            Event {
                id: s(&m["id"]),
                sender,
                conversation,
                text: strip_mentions(&s(&m["content"])),
                at: 0,
                route: json!({"messageId":m["id"],"targetType":kind}),
            }
        }
        "feishu" => {
            if v["header"]["event_type"] != "im.message.receive_v1" {
                return None;
            }
            let event = &v["event"];
            let m = &event["message"];
            if event["sender"]["sender_type"] != "user" || m["message_type"] != "text" {
                return None;
            }
            if m["chat_type"] == "group"
                && !m["mentions"].as_array().is_some_and(|a| {
                    a.iter().any(|m| {
                        m["id"]["open_id"]
                            .as_str()
                            .is_some_and(|id| id == c.get("botOpenId"))
                    })
                })
            {
                return None;
            }
            let content: Value = serde_json::from_str(m["content"].as_str()?).ok()?;
            Event {
                id: s(&m["message_id"]),
                sender: s(&event["sender"]["sender_id"]["open_id"]),
                conversation: s(&m["chat_id"]),
                text: strip_mentions(&s(&content["text"])),
                at: timestamp(&m["create_time"]),
                route: json!({"messageId":m["message_id"]}),
            }
        }
        "slack" => {
            let event = &v["payload"]["event"];
            if event.get("bot_id").is_some()
                || event.get("subtype").is_some()
                || ![Some("message"), Some("app_mention")].contains(&event["type"].as_str())
            {
                return None;
            }
            if event["channel_type"] != "im" && event["type"] != "app_mention" {
                return None;
            }
            Event {
                id: s(&v["payload"]["event_id"]),
                sender: s(&event["user"]),
                conversation: s(&event["channel"]),
                text: strip_mentions(&s(&event["text"])),
                at: event["ts"]
                    .as_str()
                    .and_then(|t| t.parse::<f64>().ok())
                    .map(|t| (t * 1000.) as u64)
                    .unwrap_or(0),
                route: json!({"threadTs":event.get("thread_ts").unwrap_or(&event["ts"])}),
            }
        }
        "dingtalk" => {
            if v["msgtype"] != "text" || v["senderId"].as_str().is_none() {
                return None;
            }
            if v["conversationType"] == "2" && v["isInAtList"] != true {
                return None;
            }
            let sender = v["senderStaffId"]
                .as_str()
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
                .unwrap_or_else(|| s(&v["senderId"]));
            Event {
                id: s(&v["msgId"]),
                sender,
                conversation: s(&v["conversationId"]),
                text: s(&v["text"]["content"]),
                at: timestamp(&v["createAt"]),
                route: json!({"sessionWebhook":v["sessionWebhook"],"expires":v["sessionWebhookExpiredTime"]}),
            }
        }
        "wecom" => {
            if v["cmd"] != "aibot_msg_callback" {
                return None;
            }
            let m = &v["body"];
            if m["msgtype"] != "text" {
                return None;
            }
            let sender = s(&m["from"]["userid"]);
            let conversation = if m["chattype"] == "group" {
                s(&m["chatid"])
            } else {
                sender.clone()
            };
            Event {
                id: s(&m["msgid"]),
                sender,
                conversation,
                text: s(&m["text"]["content"]),
                at: timestamp(&m["create_time"]),
                route: json!({"reqId":v["headers"]["req_id"]}),
            }
        }
        "qq-onebot" => {
            if v["post_type"] != "message" || v["user_id"] == v["self_id"] {
                return None;
            }
            let kind = if v["message_type"] == "group" {
                "group"
            } else if v["message_type"] == "private" {
                "user"
            } else {
                return None;
            };
            if kind != c.get("targetType") {
                return None;
            }
            let items = v["message"].as_array()?;
            if kind == "group"
                && !items
                    .iter()
                    .any(|i| i["type"] == "at" && s(&i["data"]["qq"]) == s(&v["self_id"]))
            {
                return None;
            }
            Event {
                id: s(&v["message_id"]),
                sender: s(&v["user_id"]),
                conversation: s(&v[if kind == "group" {
                    "group_id"
                } else {
                    "user_id"
                }]),
                text: items
                    .iter()
                    .filter(|i| i["type"] == "text")
                    .filter_map(|i| i["data"]["text"].as_str())
                    .collect::<Vec<_>>()
                    .join(""),
                at: timestamp(&v["time"]),
                route: json!({"targetType":kind}),
            }
        }
        _ => return None,
    };
    if !bound(c, &e.conversation) || !super::authorized(c, &e.sender) {
        return None;
    }
    // Telegram commands may carry the bot username in groups.
    if c.kind == "telegram" && e.text.starts_with('/') {
        if let Some((head, tail)) = e.text.split_once(' ') {
            e.text = format!("{} {}", head.split('@').next().unwrap_or(head), tail);
        } else {
            e.text = e.text.split('@').next().unwrap_or(&e.text).into();
        }
    }
    Some(e)
}
async fn request(url: &str, bearer: Option<&str>, body: Value) -> Result<Value, String> {
    let u = reqwest::Url::parse(url).map_err(|_| "机器人 API 地址无效")?;
    let mut req = providers::client(&u)?.post(u).json(&body);
    if let Some(token) = bearer {
        req = req.bearer_auth(token);
    }
    providers::parse_json(&providers::response(req).await?)
}
pub(super) fn accepted(v: &Value, key: &str) -> Result<(), String> {
    if v[key].as_i64() == Some(0) {
        Ok(())
    } else {
        Err(format!(
            "机器人接口拒绝请求（错误码 {}）",
            v[key].as_i64().unwrap_or(-1)
        ))
    }
}
pub(super) async fn feishu_token(c: &Channel) -> Result<String, String> {
    let v = request(
        &format!(
            "{}/open-apis/auth/v3/tenant_access_token/internal",
            feishu_base(c)
        ),
        None,
        json!({"app_id":c.get("appId"),"app_secret":c.get("appSecret")}),
    )
    .await?;
    accepted(&v, "code")?;
    v["tenant_access_token"]
        .as_str()
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .ok_or("飞书未返回应用令牌".into())
}
pub(super) fn feishu_base(c: &Channel) -> &'static str {
    if c.get("lark") == "true" {
        "https://open.larksuite.com"
    } else {
        "https://open.feishu.cn"
    }
}
pub(super) async fn reply(
    state: &Notifications,
    c: &Channel,
    item: &Incoming,
    route: &Value,
    phase: &str,
    notice: &Notice,
) -> Result<(), String> {
    let raw = format!("{}\n\n{}", notice.title, notice.text);
    match c.kind.as_str() {
        "wechat" => super::super::wechat::send(c, notice, None).await,
        "telegram" => {
            let mut body = json!({"chat_id":item.conversation,"text":providers::truncate(&raw,3800),"reply_parameters":{"message_id":route["messageId"],"allow_sending_without_reply":true}});
            if route["threadId"].is_number() {
                body["message_thread_id"] = route["threadId"].clone();
            }
            let v = request(
                &format!("https://api.telegram.org/bot{}/sendMessage", c.get("token")),
                None,
                body,
            )
            .await?;
            if v["ok"] == true {
                Ok(())
            } else {
                Err("Telegram 回复失败，请检查机器人权限".into())
            }
        }
        "feishu" => {
            let token = feishu_token(c).await?;
            let mut u = reqwest::Url::parse(feishu_base(c)).unwrap();
            u.path_segments_mut().unwrap().extend([
                "open-apis",
                "im",
                "v1",
                "messages",
                route["messageId"].as_str().ok_or("飞书消息 ID 无效")?,
                "reply",
            ]);
            accepted(&request(u.as_str(),Some(&token),json!({"msg_type":"text","content":json!({"text":providers::truncate(&raw,28000)}).to_string()})).await?,"code")
        }
        "slack" => {
            let v=request("https://slack.com/api/chat.postMessage",Some(c.get("botToken")),json!({"channel":item.conversation,"thread_ts":route["threadTs"],"text":providers::truncate(&raw,28000),"mrkdwn":false,"unfurl_links":false,"unfurl_media":false})).await?;
            if v["ok"] == true {
                Ok(())
            } else {
                Err("Slack 回复失败，请检查 chat:write 权限和频道成员关系".into())
            }
        }
        "qq" => {
            let token = providers::qq_token(c, None).await?;
            let mut u = reqwest::Url::parse(providers::qq_base(c)).unwrap();
            u.path_segments_mut().unwrap().extend([
                "v2",
                if route["targetType"] == "group" {
                    "groups"
                } else {
                    "users"
                },
                &item.conversation,
                "messages",
            ]);
            let seq = match phase {
                "accepted" => 1,
                "approval" => 2,
                "result" => 3,
                _ => 4,
            };
            let req=providers::client(&u)?.post(u).header("Authorization",format!("QQBot {token}")).header("X-Union-Appid",c.get("appId")).json(&json!({"msg_type":0,"content":providers::truncate(&raw,1500),"msg_id":route["messageId"],"msg_seq":seq}));
            let v = providers::parse_json(&providers::response(req).await?)?;
            if v["id"].is_string() || v["message_id"].is_string() {
                Ok(())
            } else {
                Err("QQ 回复未返回消息 ID，可能超出被动回复时效或配额".into())
            }
        }
        "qq-onebot" => {
            let mut routed = c.clone();
            routed
                .config
                .insert("targetId".into(), item.conversation.clone());
            routed
                .config
                .insert("targetType".into(), s(&route["targetType"]));
            providers::send(&routed, notice).await
        }
        "dingtalk" => {
            let u = reqwest::Url::parse(
                route["sessionWebhook"]
                    .as_str()
                    .ok_or("钉钉会话回复地址缺失")?,
            )
            .map_err(|_| "钉钉回复地址无效")?;
            if u.scheme() != "https"
                || u.host_str() != Some("oapi.dingtalk.com")
                || !["/robot/send", "/robot/sendBySession"].contains(&u.path())
                || !u.username().is_empty()
                || u.password().is_some()
            {
                return Err("钉钉回复地址无效".into());
            }
            if timestamp(&route["expires"]) > 0
                && timestamp(&route["expires"]) < super::super::now()
            {
                return Err("钉钉会话回复已过期，请发送 /result 获取结果".into());
            }
            accepted(
                &request(
                    u.as_str(),
                    None,
                    json!({"msgtype":"text","text":{"content":providers::truncate(&raw,3800)}}),
                )
                .await?,
                "errcode",
            )
        }
        "wecom" => {
            let tx = state
                .control
                .sockets
                .lock()
                .await
                .get(&c.id)
                .cloned()
                .ok_or("企微机器人尚未连接")?;
            let (ack, receive) = tokio::sync::oneshot::channel();
            let request_id = format!("lumo-reply-{}", uuid::Uuid::new_v4());
            tx.send((json!({"cmd":"aibot_send_msg","headers":{"req_id":request_id},"body":{"chatid":item.conversation,"msgtype":"markdown","markdown":{"content":providers::truncate(&raw,14000)}}}),ack)).await.map_err(|_|"企微连接已关闭")?;
            tokio::time::timeout(std::time::Duration::from_secs(15), receive)
                .await
                .map_err(|_| "企微回复回执超时")?
                .map_err(|_| "企微连接中断，回复未确认")?
        }
        _ => Err("此渠道不支持任务回复".into()),
    }
}
