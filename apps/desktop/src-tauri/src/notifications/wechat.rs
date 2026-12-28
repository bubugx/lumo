//! Personal WeChat notifications via ClawBot / iLink QR pairing.
//! Protocol reference: nexu-io/nexu's openclaw-weixin runtime plugin.
use super::{providers, Channel, Notice, Notifications};
use base64::Engine;
use serde::Serialize;
use serde_json::{json, Value};
use std::{collections::BTreeMap, time::Duration};
#[cfg(feature = "desktop")]
use tauri::{AppHandle, Manager, State};

const BASE: &str = "https://ilinkai.weixin.qq.com";
#[derive(Clone)]
pub(super) struct Login {
    id: String,
    qr: String,
    started: u64,
    token_at_start: String,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QrCode {
    login_id: String,
    qr_content: String,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LoginStatus {
    status: String,
    channel: Option<Channel>,
}
fn base_url(c: &Channel) -> Result<reqwest::Url, String> {
    let raw = if c.get("baseUrl").is_empty() {
        BASE
    } else {
        c.get("baseUrl")
    };
    let u = reqwest::Url::parse(raw).map_err(|_| "微信 API 地址无效")?;
    if u.scheme() != "https"
        || !u
            .host_str()
            .is_some_and(|h| h == "ilinkai.weixin.qq.com" || h.ends_with(".ilinkai.weixin.qq.com"))
        || !u.username().is_empty()
        || u.password().is_some()
        || u.query().is_some()
        || u.fragment().is_some()
        || !["", "/"].contains(&u.path())
    {
        return Err("微信登录返回了无效的 iLink 服务地址".into());
    }
    Ok(u)
}
pub(super) fn validate(c: &Channel, recipient: bool) -> Result<(), String> {
    base_url(c)?;
    if recipient
        && (c.get("token").is_empty()
            || c.get("targetId").is_empty()
            || c.get("contextToken").is_empty())
    {
        return Err("请先扫码连接微信，然后在微信 ClawBot 中发送一条消息以绑定通知接收对象".into());
    }
    if recipient && !c.get("connectionError").is_empty() {
        return Err(c.get("connectionError").into());
    }
    Ok(())
}
fn endpoint(c: &Channel, path: &str, fixture: Option<&str>) -> Result<reqwest::Url, String> {
    let base = if let Some(raw) = fixture {
        reqwest::Url::parse(raw).map_err(|_| "微信测试地址无效")?
    } else {
        base_url(c)?
    };
    base.join(path).map_err(|_| "微信接口地址无效".into())
}
async fn post(
    c: &Channel,
    path: &str,
    body: Value,
    fixture: Option<&str>,
    timeout: u64,
) -> Result<Value, String> {
    let u = endpoint(c, path, fixture)?;
    let random = u32::from_be_bytes(uuid::Uuid::new_v4().as_bytes()[..4].try_into().unwrap());
    let uin = base64::engine::general_purpose::STANDARD.encode(random.to_string());
    let client = crate::network::builder(&u)
        .timeout(Duration::from_secs(timeout))
        .connect_timeout(Duration::from_secs(8))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "微信网络初始化失败")?;
    let request = client
        .post(u)
        .header("AuthorizationType", "ilink_bot_token")
        .header("X-WECHAT-UIN", uin)
        .bearer_auth(c.get("token"))
        .json(&body);
    providers::parse_json(&providers::response(request).await?)
}
fn check(v: &Value) -> Result<(), String> {
    for key in ["ret", "errcode"] {
        if let Some(value) = v.get(key) {
            let code = value.as_i64().ok_or("微信响应错误码格式无效")?;
            if code == -14 {
                return Err("微信登录已失效，请在通知设置中重新扫码连接".into());
            }
            if code != 0 {
                return Err(format!("微信拒绝通知（错误码 {code}），请在 ClawBot 中发送消息刷新会话，或重新扫码连接"));
            }
        }
    }
    Ok(())
}
fn base_info() -> Value {
    json!({"channel_version":env!("CARGO_PKG_VERSION")})
}
pub(super) async fn send(
    c: &Channel,
    notice: &Notice,
    fixture: Option<&str>,
) -> Result<(), String> {
    validate(c, true)?;
    let v=post(c,"/ilink/bot/sendmessage",json!({"base_info":base_info(),"msg":{
        "from_user_id":"","to_user_id":c.get("targetId"),"client_id":format!("lumo-{}",uuid::Uuid::new_v4()),
        "message_type":2,"message_state":2,"context_token":c.get("contextToken"),
        "item_list":[{"type":1,"text_item":{"text":notice.truncate(&format!("{}\n\n{}",notice.title,notice.text),3800)}}]
    }}),fixture,15).await?;
    if !v.is_object() {
        return Err("微信未返回有效发送回执".into());
    }
    check(&v)
}
async fn qr_start(c: &Channel, fixture: Option<&str>) -> Result<(String, String), String> {
    let mut u = endpoint(c, "/ilink/bot/get_bot_qrcode", fixture)?;
    u.query_pairs_mut().append_pair("bot_type", "3");
    let v = providers::parse_json(&providers::response(providers::client(&u)?.get(u)).await?)?;
    check(&v)?;
    let qr = v["qrcode"]
        .as_str()
        .filter(|s| !s.is_empty() && s.len() < 8192)
        .ok_or("微信未返回登录二维码")?;
    let content = v["qrcode_img_content"]
        .as_str()
        .filter(|s| !s.is_empty() && s.len() < 8192)
        .ok_or("微信未返回二维码内容")?;
    Ok((qr.into(), content.into()))
}
async fn qr_poll(c: &Channel, qr: &str, fixture: Option<&str>) -> Result<Value, String> {
    let mut u = endpoint(c, "/ilink/bot/get_qrcode_status", fixture)?;
    u.query_pairs_mut().append_pair("qrcode", qr);
    let client = crate::network::builder(&u)
        .timeout(Duration::from_secs(38))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "微信网络初始化失败")?;
    let response =
        providers::response(client.get(u).header("iLink-App-ClientVersion", "1")).await?;
    let v = providers::parse_json(&response)?;
    check(&v)?;
    Ok(v)
}
fn confirmed(c: &mut Channel, v: &Value) -> Result<(), String> {
    let token = v["bot_token"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or("微信未返回机器人令牌")?;
    let target = v["ilink_user_id"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or("微信未返回扫码用户 ID")?;
    let bot = v["ilink_bot_id"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or("微信未返回机器人 ID")?;
    let base = v["baseurl"]
        .as_str()
        .filter(|s| !s.is_empty())
        .unwrap_or(BASE);
    let mut cfg = BTreeMap::from([
        ("token".into(), token.into()),
        ("targetId".into(), target.into()),
        ("botId".into(), bot.into()),
        ("baseUrl".into(), base.into()),
    ]);
    for key in [
        "token",
        "targetId",
        "botId",
        "baseUrl",
        "contextToken",
        "syncBuf",
        "connectionError",
    ] {
        c.config.remove(key);
    }
    c.config.append(&mut cfg);
    validate(c, false)
}
#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn notification_wechat_login_start(
    state: State<'_, Notifications>,
    channel_id: String,
) -> Result<QrCode, String> {
    let channel = state
        .read()?
        .into_iter()
        .find(|c| c.id == channel_id && c.kind == "wechat")
        .ok_or("请先保存微信渠道")?;
    let (qr, content) = qr_start(&channel, None).await?;
    let login = Login {
        id: uuid::Uuid::new_v4().to_string(),
        qr,
        started: super::now(),
        token_at_start: channel.get("token").into(),
    };
    let id = login.id.clone();
    let mut logins = state.wechat_logins.lock().await;
    logins.retain(|_, v| super::now().saturating_sub(v.started) < 300000);
    logins.insert(channel_id, login);
    Ok(QrCode {
        login_id: id,
        qr_content: content,
    })
}
#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn notification_wechat_login_poll(
    state: State<'_, Notifications>,
    channel_id: String,
    login_id: String,
) -> Result<LoginStatus, String> {
    let login = state
        .wechat_logins
        .lock()
        .await
        .get(&channel_id)
        .filter(|l| l.id == login_id)
        .cloned()
        .ok_or("微信二维码已更新，请重新扫码")?;
    if super::now().saturating_sub(login.started) > 300000 {
        return Ok(LoginStatus {
            status: "expired".into(),
            channel: None,
        });
    }
    let channel = state
        .read()?
        .into_iter()
        .find(|c| c.id == channel_id && c.kind == "wechat")
        .ok_or("微信渠道已删除")?;
    let v = qr_poll(&channel, &login.qr, None).await?;
    let status = v["status"]
        .as_str()
        .filter(|s| ["wait", "scaned", "confirmed", "expired"].contains(s))
        .ok_or("微信扫码状态无效")?;
    if status != "confirmed" {
        return Ok(LoginStatus {
            status: status.into(),
            channel: None,
        });
    }
    let mut logins = state.wechat_logins.lock().await;
    if !logins.get(&channel_id).is_some_and(|l| l.id == login_id) {
        return Err("微信二维码已更新，忽略旧登录结果".into());
    }
    let _lock = state.configuration.lock().await;
    let mut channels = state.read()?;
    let index = channels
        .iter()
        .position(|c| c.id == channel_id && c.kind == "wechat")
        .ok_or("微信渠道已删除")?;
    if channels[index].get("token") != login.token_at_start {
        return Err("微信连接已变更，请重新扫码".into());
    }
    confirmed(&mut channels[index], &v)?;
    if channels.iter().enumerate().any(|(i, c)| {
        i != index && c.kind == "wechat" && c.get("botId") == channels[index].get("botId")
    }) {
        return Err("此微信机器人已绑定其他通知渠道，请编辑原渠道".into());
    }
    let public = channels[index].public();
    state.write(&channels)?;
    logins.remove(&channel_id);
    Ok(LoginStatus {
        status: "confirmed".into(),
        channel: Some(public),
    })
}
fn updates(c: &Channel, v: &Value) -> Result<BTreeMap<String, String>, String> {
    check(v)?;
    let mut config = c.config.clone();
    if let Some(buf) = v["get_updates_buf"].as_str() {
        config.insert("syncBuf".into(), buf.into());
    }
    // Bind only the QR owner's conversation. Other senders cannot take over a
    // notification recipient by sending an unsolicited message to the bot.
    if let Some(messages) = v["msgs"].as_array() {
        for msg in messages {
            if msg["from_user_id"].as_str() == Some(c.get("targetId"))
                && msg["message_type"].as_u64() == Some(1)
                && msg["group_id"].as_str().is_none_or(|id| id.is_empty())
            {
                if let Some(token) = msg["context_token"].as_str().filter(|s| !s.is_empty()) {
                    config.insert("contextToken".into(), token.into());
                    config.remove("connectionError");
                }
            }
        }
    }
    Ok(config)
}
async fn refresh_data(
    c: &Channel,
    fixture: Option<&str>,
) -> Result<(BTreeMap<String, String>, Value), String> {
    let v = post(
        c,
        "/ilink/bot/getupdates",
        json!({"get_updates_buf":c.get("syncBuf"),"base_info":base_info()}),
        fixture,
        38,
    )
    .await?;
    Ok((updates(c, &v)?, v))
}
#[cfg(feature = "desktop")]
#[cfg(test)]
async fn refresh(c: &Channel, fixture: Option<&str>) -> Result<BTreeMap<String, String>, String> {
    refresh_data(c, fixture).await.map(|(config, _)| config)
}
#[cfg(feature = "desktop")]
pub fn start(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let state = app.state::<Notifications>();
        let mut changes = state.configuration_changed.subscribe();
        loop {
            let handle = app.clone();
            let channels = tauri::async_runtime::spawn_blocking(move || {
                handle.state::<Notifications>().read().unwrap_or_default()
            })
                .await
                .unwrap_or_default()
                .into_iter()
                .filter(|c| {
                    c.kind == "wechat"
                        && c.enabled
                        && !c.get("token").is_empty()
                        && c.get("connectionError").is_empty()
                })
                .collect::<Vec<_>>();
            if channels.is_empty() {
                let _ = tokio::time::timeout(Duration::from_secs(30), changes.changed()).await;
                continue;
            }
            futures_util::future::join_all(channels.into_iter().map(|channel| {
                let app = &app;
                async move {
                    let result = refresh_data(&channel, None).await;
                    if let Ok((_, ref payload)) = result {
                        let state = app.state::<Notifications>();
                        if super::control::enabled(&channel) {
                            for message in payload["msgs"].as_array().into_iter().flatten() {
                                if let Some(event) =
                                    super::control::adapters::parse(&channel, message)
                                {
                                    if super::control::accept(app, &channel, event).await.is_err() {
                                        return;
                                    }
                                }
                            }
                            super::control::status(
                                &state,
                                &channel.id,
                                "connected",
                                "已连接，仅接收扫码用户的任务",
                            )
                            .await;
                        }
                    } else if let Err(ref error) = result {
                        if super::control::enabled(&channel) {
                            super::control::status(
                                &app.state::<Notifications>(),
                                &channel.id,
                                "error",
                                error,
                            )
                            .await;
                        }
                    }
                    let state = app.state::<Notifications>();
                    let _lock = state.configuration.lock().await;
                    let Ok(mut channels) = state.read() else {
                        return;
                    };
                    let Some(current) = channels.iter_mut().find(|c| {
                        c.id == channel.id
                            && c.kind == "wechat"
                            && c.get("token") == channel.get("token")
                    }) else {
                        return;
                    };
                    let config = match result {
                        Ok((config, _)) => config,
                        Err(error) if error.contains("登录已失效") => {
                            let mut config = current.config.clone();
                            config.insert("connectionError".into(), error);
                            config
                        }
                        Err(_) => return,
                    };
                    let mut changed = false;
                    for key in ["syncBuf", "contextToken", "connectionError"] {
                        if current.config.get(key) != config.get(key) {
                            changed = true;
                            if let Some(value) = config.get(key) {
                                current.config.insert(key.into(), value.clone());
                            } else {
                                current.config.remove(key);
                            }
                        }
                    }
                    if changed {
                        let _ = state.write(&channels);
                    }
                }
            }))
            .await;
            tokio::time::sleep(Duration::from_secs(3)).await;
        }
    });
}

#[cfg(feature = "desktop")]
#[cfg(test)]
mod tests {
    use super::*;
    fn channel() -> Channel {
        Channel {
            id: "wechat".into(),
            name: "微信".into(),
            kind: "wechat".into(),
            enabled: true,
            config: BTreeMap::new(),
            configured_secrets: vec![],
        }
    }
    fn login() -> Value {
        json!({"status":"confirmed","bot_token":"fixture-wechat-token","ilink_user_id":"owner-user","ilink_bot_id":"fixture-bot","baseurl":BASE})
    }
    #[test]
    fn pairing_requires_credentials_and_rejects_arbitrary_service_urls() {
        let mut c = channel();
        assert!(validate(&c, false).is_ok());
        assert!(validate(&c, true).is_err());
        confirmed(&mut c, &login()).unwrap();
        assert_eq!(c.get("targetId"), "owner-user");
        assert!(validate(&c, true).is_err());
        c.config.insert("contextToken".into(), "context".into());
        assert!(validate(&c, true).is_ok());
        for bad in [
            "https://ilinkai.weixin.qq.com.attacker.test",
            "http://ilinkai.weixin.qq.com",
            "https://user:password@ilinkai.weixin.qq.com",
        ] {
            let mut v = login();
            v["baseurl"] = json!(bad);
            assert!(confirmed(&mut channel(), &v).is_err());
        }
    }
    #[test]
    fn context_updates_bind_only_the_qr_owner_and_keep_sync_cursor() {
        let mut c = channel();
        confirmed(&mut c, &login()).unwrap();
        let cfg = updates(
            &c,
            &json!({"ret":0,"get_updates_buf":"cursor","msgs":[
                {"from_user_id":"attacker","message_type":1,"context_token":"wrong"},
                {"from_user_id":"owner-user","message_type":2,"context_token":"bot-message"},
            {"from_user_id":"owner-user","message_type":1,"context_token":"owner-context"},
            {"from_user_id":"owner-user","message_type":1,"group_id":"group","context_token":"wrong-group-context"}
            ]}),
        )
        .unwrap();
        assert_eq!(cfg["contextToken"], "owner-context");
        assert_eq!(cfg["syncBuf"], "cursor");
        c.config = cfg;
        let public = c.public();
        let text = serde_json::to_string(&public).unwrap();
        for secret in ["owner-context", "fixture-wechat-token", "cursor"] {
            assert!(!text.contains(secret));
        }
        assert!(public.configured_secrets.contains(&"contextToken".into()));
    }
    #[test]
    fn login_expiry_and_business_errors_are_not_success() {
        assert!(check(&json!({"ret":-14})).unwrap_err().contains("重新扫码"));
        assert!(check(&json!({"ret":0,"errcode":400})).is_err());
        assert!(check(&json!({"ret":"0"})).is_err());
        assert!(check(&json!({})).is_ok()); // iLink SendMessageResp is an empty object on success.
    }
    #[tokio::test]
    async fn qr_login_context_poll_and_send_use_the_real_http_protocol() {
        use axum::{
            extract::{OriginalUri, State},
            http::HeaderMap,
            response::IntoResponse,
            Json, Router,
        };
        use std::sync::Arc;
        use tokio::sync::Mutex;
        type Captures = Arc<Mutex<Vec<(String, HeaderMap, Value)>>>;
        async fn receive(
            State(capture): State<Captures>,
            OriginalUri(uri): OriginalUri,
            headers: HeaderMap,
            body: String,
        ) -> axum::response::Response {
            let parsed = serde_json::from_str(&body).unwrap_or(Value::Null);
            capture
                .lock()
                .await
                .push((uri.to_string(), headers, parsed));
            Json(match uri.path() {
                "/ilink/bot/get_bot_qrcode"=>json!({"qrcode":"fixture-qr","qrcode_img_content":"https://weixin.qq.com/fixture-login"}),
                "/ilink/bot/get_qrcode_status"=>login(),
                "/ilink/bot/getupdates"=>json!({"ret":0,"get_updates_buf":"next-cursor","msgs":[{"from_user_id":"owner-user","message_type":1,"context_token":"fixture-context"}]}),
                _=>json!({"ret":0}),
            }).into_response()
        }
        let capture: Captures = Default::default();
        let app = Router::new().fallback(receive).with_state(capture.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let mut c = channel();
        let (qr, content) = qr_start(&c, Some(&base)).await.unwrap();
        assert_eq!(content, "https://weixin.qq.com/fixture-login");
        let v = qr_poll(&c, &qr, Some(&base)).await.unwrap();
        confirmed(&mut c, &v).unwrap();
        c.config = refresh(&c, Some(&base)).await.unwrap();
        assert_eq!(c.get("contextToken"), "fixture-context");
        send(
            &c,
            &Notice {
                title: "微信定时通知".into(),
                text: "真实 HTTP 协议测试".into(),
                locale: crate::language::Locale::Chinese,
            },
            Some(&base),
        )
        .await
        .unwrap();
        let requests = capture.lock().await;
        assert_eq!(requests.len(), 4);
        assert!(requests[0].0.contains("bot_type=3"));
        assert!(requests[1].0.contains("qrcode=fixture-qr"));
        assert_eq!(requests[1].1["ilink-app-clientversion"], "1");
        let send = &requests[3];
        assert_eq!(send.1["authorizationtype"], "ilink_bot_token");
        assert_eq!(send.1["authorization"], "Bearer fixture-wechat-token");
        assert!(send.1.contains_key("x-wechat-uin"));
        assert_eq!(send.2["msg"]["to_user_id"], "owner-user");
        assert_eq!(send.2["msg"]["context_token"], "fixture-context");
        assert_eq!(send.2["msg"]["message_type"], 2);
        assert!(send.2["msg"]["item_list"][0]["text_item"]["text"]
            .as_str()
            .unwrap()
            .contains("真实 HTTP"));
        server.abort();
    }
}
