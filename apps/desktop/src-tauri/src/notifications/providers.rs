use super::{Channel, Notice};
use base64::Engine;
use futures_util::{SinkExt, StreamExt};
use hmac::{Hmac, Mac};
use reqwest::{Client, Url};
use serde_json::{json, Value};
use sha2::Sha256;
use std::time::Duration;

pub(super) fn truncate_with_suffix(text: &str, limit: usize, suffix: &str) -> String {
    if text.len() <= limit {
        return text.into();
    }
    let mut end = limit.saturating_sub(suffix.len());
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}{suffix}", &text[..end])
}
fn required(channel: &Channel, key: &str) -> Result<(), String> {
    if channel.get(key).is_empty() {
        Err(format!("请填写 {key}"))
    } else {
        Ok(())
    }
}
fn url(raw: &str, allow_http: bool) -> Result<Url, String> {
    let url = Url::parse(raw).map_err(|_| "通知地址格式无效")?;
    if url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
        || !(url.scheme() == "https"
            || (url.scheme() == "http" && (allow_http || crate::network::is_loopback(&url))))
    {
        return Err("请填写 HTTPS 地址；本地服务可使用 HTTP，认证信息请填写在凭据字段".into());
    }
    Ok(url)
}
pub(super) fn validate(c: &Channel, recipient: bool) -> Result<(), String> {
    match c.kind.as_str() {
        "wechat" => super::wechat::validate(c, recipient)?,
        "feishu" | "wecom" | "dingtalk" | "slack" => {
            required(c, "webhookUrl")?;
            let u = url(c.get("webhookUrl"), false)?;
            let valid = match c.kind.as_str() {
                "feishu" => {
                    matches!(u.host_str(), Some("open.feishu.cn" | "open.larksuite.com"))
                        && u.path().starts_with("/open-apis/bot/v2/hook/")
                }
                "wecom" => {
                    u.host_str() == Some("qyapi.weixin.qq.com")
                        && u.path() == "/cgi-bin/webhook/send"
                }
                "dingtalk" => {
                    u.host_str() == Some("oapi.dingtalk.com") && u.path() == "/robot/send"
                }
                "slack" => {
                    matches!(
                        u.host_str(),
                        Some("hooks.slack.com" | "hooks.slack-gov.com")
                    ) && u.path().starts_with("/services/")
                }
                _ => false,
            };
            if !valid || u.scheme() != "https" {
                return Err("请填写所选平台的机器人 Webhook 地址".into());
            }
        }
        "telegram" => {
            required(c, "token")?;
            required(c, "chatId")?;
            if !c
                .get("token")
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_-:".contains(&b))
                || !c.get("token").contains(':')
            {
                return Err("Telegram Bot Token 格式无效".into());
            }
            if !c.get("threadId").is_empty()
                && !c.get("threadId").parse::<u64>().is_ok_and(|id| id > 0)
            {
                return Err("话题 ID 必须是正整数".into());
            }
        }
        "qq" => {
            required(c, "appId")?;
            required(c, "appSecret")?;
            if !c.get("appId").bytes().all(|b| b.is_ascii_digit()) {
                return Err("QQ App ID 必须是数字".into());
            }
            if recipient {
                required(c, "targetId")?;
            }
            if !["user", "group", "channel"].contains(&c.get("targetType")) {
                return Err("请选择 QQ 接收对象类型".into());
            }
        }
        "qq-onebot" => {
            required(c, "endpoint")?;
            let endpoint = url(c.get("endpoint"), true)?;
            if endpoint.query().is_some() {
                return Err("OneBot 地址请勿包含查询参数，访问令牌请填写在独立字段中".into());
            }
            required(c, "targetId")?;
            if !["user", "group"].contains(&c.get("targetType"))
                || c.get("targetId").parse::<u64>().is_err()
            {
                return Err("请填写 QQ 号或群号，并选择接收对象类型".into());
            }
        }
        "webhook" | "ntfy" => {
            required(c, "webhookUrl")?;
            let u = url(c.get("webhookUrl"), false)?;
            if c.kind == "ntfy" && u.path().trim_matches('/').is_empty() {
                return Err("ntfy 地址须包含订阅主题".into());
            }
        }
        _ => return Err("不支持的通知平台".into()),
    }
    Ok(())
}
pub(super) fn client(url: &Url) -> Result<Client, String> {
    crate::network::builder(url)
        .timeout(Duration::from_secs(15))
        .connect_timeout(Duration::from_secs(8))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "通知网络初始化失败".into())
}
pub(super) async fn response(request: reqwest::RequestBuilder) -> Result<String, String> {
    let mut response = request.send().await.map_err(|e| {
        if e.is_timeout() {
            "通知请求超时，接收结果未确认；请核对接收端"
        } else {
            "通知网络请求失败，请检查网络、代理和通知地址"
        }
    })?;
    if !response.status().is_success() {
        return Err(format!(
            "通知接口返回 HTTP {}，请检查凭据、机器人权限或限流状态",
            response.status().as_u16()
        ));
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "读取通知响应失败，接收结果未确认")?
    {
        if bytes.len() + chunk.len() > 64 * 1024 {
            return Err("通知响应过大，接收结果未确认".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    String::from_utf8(bytes).map_err(|_| "通知接口返回了无效文本".into())
}
pub(super) fn parse_json(text: &str) -> Result<Value, String> {
    serde_json::from_str(text).map_err(|_| "通知接口响应格式无效，未确认发送成功".into())
}
fn code_zero(v: &Value, field: &str) -> Result<(), String> {
    match v[field].as_i64() {
        Some(0) => Ok(()),
        Some(code) => Err(format!(
            "平台拒绝通知（错误码 {code}），请检查凭据、机器人安全设置、接收对象和发送额度"
        )),
        None => Err("平台未返回有效成功回执".into()),
    }
}
fn sign(key: &[u8], message: &[u8]) -> String {
    let mut mac = Hmac::<Sha256>::new_from_slice(key).expect("HMAC accepts arbitrary keys");
    mac.update(message);
    base64::engine::general_purpose::STANDARD.encode(mac.finalize().into_bytes())
}
fn payload(c: &Channel, notice: &Notice, at: u64) -> Result<(Url, Value), String> {
    let text = format!("{}\n\n{}", notice.title, notice.text);
    let (raw, body) = match c.kind.as_str() {
        "feishu" => {
            let mut body =
                json!({"msg_type":"text","content":{"text":notice.truncate(&text, 18000)}});
            if !c.get("secret").is_empty() {
                let stamp = (at / 1000).to_string();
                body["timestamp"] = json!(stamp);
                body["sign"] = json!(sign(
                    format!("{stamp}\n{}", c.get("secret")).as_bytes(),
                    b""
                ));
            }
            (c.get("webhookUrl").to_string(), body)
        }
        "wecom" => (
            c.get("webhookUrl").into(),
            json!({"msgtype":"text","text":{"content":notice.truncate(&text, 2048)}}),
        ),
        "dingtalk" => {
            let mut u = url(c.get("webhookUrl"), false)?;
            if !c.get("secret").is_empty() {
                // Replace old signatures if a previously signed URL was pasted.
                let pairs: Vec<_> = u
                    .query_pairs()
                    .filter(|(k, _)| k != "timestamp" && k != "sign")
                    .map(|(k, v)| (k.into_owned(), v.into_owned()))
                    .collect();
                u.set_query(None);
                u.query_pairs_mut()
                    .extend_pairs(pairs)
                    .append_pair("timestamp", &at.to_string())
                    .append_pair(
                        "sign",
                        &sign(
                            c.get("secret").as_bytes(),
                            format!("{at}\n{}", c.get("secret")).as_bytes(),
                        ),
                    );
            }
            (
                u.into(),
                json!({"msgtype":"text","text":{"content":notice.truncate(&text, 18000)}}),
            )
        }
        "slack" => (
            c.get("webhookUrl").into(),
            json!({"text":notice.truncate(&text, 2900),"blocks":[{"type":"section","text":{"type":"plain_text","text":notice.truncate(&text, 2900)}}],"unfurl_links":false,"unfurl_media":false}),
        ),
        "telegram" => {
            let mut body = json!({"chat_id":c.get("chatId"),"text":notice.truncate(&text, 3800),"link_preview_options":{"is_disabled":true}});
            if let Ok(id) = c.get("threadId").parse::<u64>() {
                body["message_thread_id"] = json!(id);
            }
            (
                format!("https://api.telegram.org/bot{}/sendMessage", c.get("token")),
                body,
            )
        }
        "qq-onebot" => {
            let mut u = url(c.get("endpoint"), true)?;
            u.set_query(None);
            u.set_path(&format!(
                "{}/{}",
                u.path().trim_end_matches('/'),
                if c.get("targetType") == "group" {
                    "send_group_msg"
                } else {
                    "send_private_msg"
                }
            ));
            let mut body = json!({"message":[{"type":"text","data":{"text":notice.truncate(&text, 4000)}}],"auto_escape":true});
            body[if c.get("targetType") == "group" {
                "group_id"
            } else {
                "user_id"
            }] = json!(c
                .get("targetId")
                .parse::<u64>()
                .map_err(|_| "QQ 号或群号无效")?);
            (u.into(), body)
        }
        "ntfy" => {
            let mut u = url(c.get("webhookUrl"), false)?;
            let topic = u.path().trim_matches('/').to_string();
            u.set_path("/");
            u.set_query(None);
            (
                u.into(),
                json!({"topic":topic,"title":notice.truncate(&notice.title, 200),"message":notice.truncate(&notice.text, 3800),"priority":4}),
            )
        }
        "webhook" => (
            c.get("webhookUrl").into(),
            json!({"title":notice.title,"text":notice.text,"source":"lumo","kind":"schedule"}),
        ),
        _ => return Err("通知平台不支持此请求".into()),
    };
    Ok((url(&raw, c.kind == "qq-onebot")?, body))
}
fn accepted(kind: &str, text: &str) -> Result<(), String> {
    match kind {
        "slack" => {
            if text.trim() == "ok" {
                Ok(())
            } else {
                Err("Slack 未返回 ok，请检查 Incoming Webhook".into())
            }
        }
        "webhook" => Ok(()),
        "feishu" => {
            let v = parse_json(text)?;
            code_zero(
                &v,
                if v.get("code").is_some() {
                    "code"
                } else {
                    "StatusCode"
                },
            )
        }
        "wecom" | "dingtalk" => code_zero(&parse_json(text)?, "errcode"),
        "telegram" => {
            let v = parse_json(text)?;
            if v["ok"] == true {
                Ok(())
            } else {
                Err(format!(
                    "Telegram 拒绝通知（错误码 {}），请检查 Token、Chat ID、机器人会话和发送权限",
                    v["error_code"].as_i64().unwrap_or(-1)
                ))
            }
        }
        "qq-onebot" => {
            let v = parse_json(text)?;
            if v["status"] == "ok" {
                code_zero(&v, "retcode")
            } else {
                Err("OneBot 拒绝通知，请检查登录状态和接收对象".into())
            }
        }
        "ntfy" => {
            let v = parse_json(text)?;
            if v["id"].as_str().is_some() {
                Ok(())
            } else {
                Err("ntfy 未返回发布回执".into())
            }
        }
        "qq" => {
            let v = parse_json(text)?;
            if v["id"].as_str().is_some() || v["message_id"].as_str().is_some() {
                Ok(())
            } else {
                code_zero(&v, "code").and(Err("QQ 未返回消息 ID，请检查机器人主动消息权限".into()))
            }
        }
        _ => Err("不支持的通知平台".into()),
    }
}
pub(super) async fn qq_token(c: &Channel, fixture: Option<&str>) -> Result<String, String> {
    let u = url(
        &fixture
            .map(|base| format!("{base}/app/getAppAccessToken"))
            .unwrap_or_else(|| "https://bots.qq.com/app/getAppAccessToken".into()),
        false,
    )?;
    let result = response(
        client(&u)?
            .post(u)
            .json(&json!({"appId":c.get("appId"),"clientSecret":c.get("appSecret")})),
    )
    .await?;
    parse_json(&result)?["access_token"]
        .as_str()
        .filter(|t| !t.is_empty())
        .map(String::from)
        .ok_or("QQ 获取 Access Token 失败，请检查 App ID / App Secret".into())
}
pub(super) fn qq_base(c: &Channel) -> &'static str {
    if c.get("sandbox") == "true" {
        "https://sandbox.api.sgroup.qq.com"
    } else {
        "https://api.sgroup.qq.com"
    }
}
pub(super) async fn send(c: &Channel, notice: &Notice) -> Result<(), String> {
    send_using(c, notice, None).await
}
// Endpoint replacement is private and only used by loopback transport tests.
async fn send_using(c: &Channel, notice: &Notice, fixture: Option<&str>) -> Result<(), String> {
    if c.kind == "wechat" {
        return super::wechat::send(c, notice, fixture).await;
    }
    validate(c, true)?;
    if c.kind == "qq" {
        let token = qq_token(c, fixture).await?;
        let mut u = url(fixture.unwrap_or(qq_base(c)), false)?;
        {
            let mut segments = u.path_segments_mut().map_err(|_| "QQ API 地址无效")?;
            match c.get("targetType") {
                "group" => {
                    segments.extend(["v2", "groups", c.get("targetId"), "messages"]);
                }
                "user" => {
                    segments.extend(["v2", "users", c.get("targetId"), "messages"]);
                }
                _ => {
                    segments.extend(["channels", c.get("targetId"), "messages"]);
                }
            }
        }
        let mut body =
            json!({"content":notice.truncate(&format!("{}\n\n{}",notice.title,notice.text),1500)});
        if c.get("targetType") != "channel" {
            body["msg_type"] = json!(0);
        }
        let result = response(
            client(&u)?
                .post(u)
                .header("Authorization", format!("QQBot {token}"))
                .header("X-Union-Appid", c.get("appId"))
                .json(&body),
        )
        .await?;
        return accepted("qq", &result);
    }
    let (mut u, body) = payload(c, notice, super::now())?;
    if let Some(base) = fixture {
        let replacement = url(base, true)?;
        u.set_scheme(replacement.scheme())
            .map_err(|_| "测试地址无效")?;
        u.set_host(replacement.host_str())
            .map_err(|_| "测试地址无效")?;
        u.set_port(replacement.port()).map_err(|_| "测试地址无效")?;
    }
    let mut request = client(&u)?.post(u).json(&body);
    if ["qq-onebot", "webhook", "ntfy"].contains(&c.kind.as_str()) && !c.get("token").is_empty() {
        request = request.bearer_auth(c.get("token"));
    }
    accepted(&c.kind, &response(request).await?)
}

pub(super) async fn qq_recipient(c: &Channel) -> Result<(String, String), String> {
    if c.kind != "qq" {
        return Err("仅 QQ 官方机器人支持识别 OpenID".into());
    }
    validate(c, false)?;
    tokio::time::timeout(Duration::from_secs(65), async {
        let token = qq_token(c, None).await?;
        let u = url(&format!("{}/gateway", qq_base(c)), false)?;
        let gateway = parse_json(&response(client(&u)?.get(u).header("Authorization",format!("QQBot {token}"))).await?)?;
        let gateway_url = gateway["url"].as_str().ok_or("QQ 未返回网关地址，请检查机器人权限")?;
        let parsed = Url::parse(gateway_url).map_err(|_| "QQ 网关地址无效")?;
        if parsed.scheme() != "wss" || !parsed.host_str().is_some_and(|h| h == "qq.com" || h.ends_with(".qq.com")) { return Err("QQ 返回的网关地址无效".into()); }
        let (mut socket, _) = tokio_tungstenite::connect_async(gateway_url).await.map_err(|_| "连接 QQ 网关失败，请检查网络")?;
        let mut sequence = Value::Null;
        let mut heartbeat = tokio::time::interval_at(tokio::time::Instant::now() + Duration::from_secs(30), Duration::from_secs(30));
        loop {
            tokio::select! {
                _ = heartbeat.tick() => {
                    socket.send(tokio_tungstenite::tungstenite::Message::Text(json!({"op":1,"d":sequence}).to_string().into())).await.map_err(|_|"QQ 心跳发送失败")?;
                }
                next = socket.next() => {
                    let message = next.ok_or("QQ 连接已关闭，请重试识别")?.map_err(|_| "QQ 网关读取失败")?;
                    if !message.is_text() { continue; }
                    let event: Value = serde_json::from_str(message.to_text().map_err(|_|"QQ 消息格式无效")?).map_err(|_|"QQ 消息格式无效")?;
                    if event["s"].is_number() { sequence = event["s"].clone(); }
                    match event["op"].as_i64() {
                        Some(10) => {
                            let interval = Duration::from_millis(event["d"]["heartbeat_interval"].as_u64().unwrap_or(30000).clamp(1000,60000));
                            heartbeat = tokio::time::interval_at(tokio::time::Instant::now() + interval, interval);
                            socket.send(tokio_tungstenite::tungstenite::Message::Text(json!({"op":2,"d":{"token":format!("QQBot {token}"),"intents":1u64<<25,"shard":[0,1],"properties":{"$os":"lumo","$browser":"lumo","$device":"lumo"}}}).to_string().into())).await.map_err(|_| "QQ 网关认证发送失败")?;
                        }
                        Some(9) | Some(7) => return Err("QQ 网关认证失效或需要重连，请重试并检查机器人权限".into()),
                        Some(0) => {
                            if let Some(target) = recipient_event(&event) {
                                let _ = socket.close(None).await;
                                return Ok(target);
                            }
                        }
                        _ => {}
                    }
                }
            }
        }
    }).await.map_err(|_| "识别超时。请点击识别后向 QQ 机器人私聊发消息，或在群内 @机器人；沙箱模式需先添加测试成员".to_string())?
}
fn recipient_event(event: &Value) -> Option<(String, String)> {
    let (kind, id) = match event["t"].as_str()? {
        "C2C_MESSAGE_CREATE" => ("user", event["d"]["author"]["user_openid"].as_str()?),
        "GROUP_AT_MESSAGE_CREATE" => ("group", event["d"]["group_openid"].as_str()?),
        _ => return None,
    };
    (!id.is_empty()).then(|| (kind.into(), id.into()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{collections::BTreeMap, sync::Arc};
    use tokio::sync::Mutex;
    fn channel(kind: &str) -> Channel {
        let raw = match kind {
            "feishu" => "https://open.feishu.cn/open-apis/bot/v2/hook/fixture",
            "wecom" => "https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=fixture",
            "dingtalk" => "https://oapi.dingtalk.com/robot/send?access_token=fixture",
            "slack" => "https://hooks.slack.com/services/fixture",
            "ntfy" => "https://ntfy.sh/fixture-topic",
            _ => "https://example.com/hook",
        };
        Channel {
            id: kind.into(),
            name: kind.into(),
            kind: kind.into(),
            enabled: true,
            configured_secrets: vec![],
            config: BTreeMap::from([
                ("webhookUrl".into(), raw.into()),
                ("secret".into(), "fixture-secret".into()),
                ("token".into(), "1234:fixture-token".into()),
                ("chatId".into(), "-100123456".into()),
                ("endpoint".into(), "http://127.0.0.1:3000".into()),
                ("targetType".into(), "user".into()),
                ("targetId".into(), "123456".into()),
                ("appId".into(), "1234".into()),
                ("appSecret".into(), "fixture-app-secret".into()),
            ]),
        }
    }
    fn notice() -> Notice {
        Notice {
            title: "日报已完成".into(),
            text: "包含中文、换行\n和 <标签> & [CQ:at,qq=all]".into(),
            locale: crate::language::Locale::Chinese,
        }
    }
    #[test]
    fn signing_matches_independent_hmac_vectors_and_dingtalk_url_encoding() {
        let (u, v) = payload(&channel("feishu"), &notice(), 1700000000000).unwrap();
        assert_eq!(u.host_str(), Some("open.feishu.cn"));
        assert_eq!(v["timestamp"], "1700000000");
        assert_eq!(v["sign"], "eSSBpPPdWfBl7avPl9BWSBfQOnLGZ91Xn8G5oZis0sc=");
        let (u, _) = payload(&channel("dingtalk"), &notice(), 1700000000000).unwrap();
        let q: BTreeMap<_, _> = u.query_pairs().collect();
        assert_eq!(
            q.get("sign").unwrap(),
            "gIUqOEU7dEruH5nj2xv88HPqxCLcD6EYqLsd6yP4eoA="
        );
        assert!(u.as_str().contains("%3D"));
    }
    #[test]
    fn rejects_untrusted_platform_urls_and_malformed_configuration() {
        for (kind, raw) in [
            (
                "slack",
                "https://hooks.slack.com.attacker.test/services/key",
            ),
            (
                "wecom",
                "http://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=x",
            ),
            ("webhook", "https://user:password@example.com/hook"),
            ("webhook", "file:///tmp/hook"),
        ] {
            let mut c = channel(kind);
            c.config.insert("webhookUrl".into(), raw.into());
            assert!(validate(&c, true).is_err());
        }
        let mut qq = channel("qq");
        qq.config.remove("targetId");
        assert!(validate(&qq, false).is_ok());
        assert!(validate(&qq, true).is_err());
    }
    #[test]
    fn rejects_http_200_business_errors_and_malformed_successes() {
        for (kind, body) in [
            ("feishu", r#"{"code":19024}"#),
            ("wecom", r#"{"errcode":93000}"#),
            ("dingtalk", r#"{"errcode":310000}"#),
            ("telegram", r#"{"ok":false,"error_code":403}"#),
            ("qq-onebot", r#"{"status":"failed","retcode":100}"#),
            ("slack", "invalid_token"),
            ("qq", r#"{"code":304023}"#),
        ] {
            assert!(accepted(kind, body).is_err(), "{kind}");
        }
        for kind in [
            "feishu",
            "wecom",
            "dingtalk",
            "telegram",
            "qq",
            "qq-onebot",
            "ntfy",
        ] {
            assert!(accepted(kind, "{}").is_err());
            assert!(accepted(kind, "<html>error</html>").is_err());
        }
    }
    #[test]
    fn unicode_limits_and_plain_onebot_segments_prevent_cq_injection() {
        let s = "报告🙂".repeat(3000);
        let n = Notice {
            title: "完成".into(),
            text: s,
            locale: crate::language::Locale::Chinese,
        };
        let (_, v) = payload(&channel("wecom"), &n, 1).unwrap();
        let content = v["text"]["content"].as_str().unwrap();
        assert!(content.len() <= 2048);
        assert!(content.ends_with("…（完整结果见 Lumo）"));
        let english_notice = Notice {
            locale: crate::language::Locale::English,
            ..n
        };
        let (_, v) = payload(&channel("wecom"), &english_notice, 1).unwrap();
        let content = v["text"]["content"].as_str().unwrap();
        assert!(content.len() <= 2048);
        assert!(content.ends_with("… (See the full result in Lumo.)"));
        let (_, v) = payload(&channel("qq-onebot"), &notice(), 1).unwrap();
        assert_eq!(v["message"][0]["type"], "text");
        assert!(v["message"][0]["data"]["text"]
            .as_str()
            .unwrap()
            .contains("[CQ:at,qq=all]"));
    }
    #[test]
    fn qq_gateway_extracts_only_recipient_ids_from_relevant_events() {
        assert_eq!(
            recipient_event(
                &json!({"t":"C2C_MESSAGE_CREATE","d":{"author":{"user_openid":"user-openid"}}})
            ),
            Some(("user".into(), "user-openid".into()))
        );
        assert_eq!(
            recipient_event(
                &json!({"t":"GROUP_AT_MESSAGE_CREATE","d":{"group_openid":"group-openid"}})
            ),
            Some(("group".into(), "group-openid".into()))
        );
        assert_eq!(
            recipient_event(&json!({"t":"READY","d":{"id":"irrelevant"}})),
            None
        );
    }
    #[tokio::test]
    async fn all_nine_adapters_complete_real_http_requests_with_auth_and_platform_acknowledgements()
    {
        use axum::{
            extract::{OriginalUri, State},
            http::HeaderMap,
            response::IntoResponse,
            routing::post,
            Json, Router,
        };
        type Captures = Arc<Mutex<Vec<(String, HeaderMap, Value)>>>;
        async fn receive(
            State(captured): State<Captures>,
            OriginalUri(uri): OriginalUri,
            headers: HeaderMap,
            Json(body): Json<Value>,
        ) -> axum::response::Response {
            captured
                .lock()
                .await
                .push((uri.path().into(), headers, body));
            let reply = match uri.path() {
                "/app/getAppAccessToken" => {
                    r#"{"access_token":"fixture-access-token","expires_in":7200}"#
                }
                "/robot/send" | "/cgi-bin/webhook/send" => r#"{"errcode":0}"#,
                "/services/fixture" => "ok",
                "/send_private_msg" => r#"{"status":"ok","retcode":0}"#,
                "/bot1234:fixture-token/sendMessage" => r#"{"ok":true,"result":{}}"#,
                "/open-apis/bot/v2/hook/fixture" => r#"{"code":0}"#,
                _ => r#"{"id":"fixture-message-id"}"#,
            };
            (axum::http::StatusCode::OK, reply).into_response()
        }
        let captured: Captures = Default::default();
        let router = Router::new()
            .fallback(post(receive))
            .with_state(captured.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        for kind in [
            "feishu",
            "wecom",
            "dingtalk",
            "slack",
            "telegram",
            "qq",
            "qq-onebot",
            "ntfy",
            "webhook",
        ] {
            send_using(&channel(kind), &notice(), Some(&base))
                .await
                .unwrap_or_else(|e| panic!("{kind}: {e}"));
        }
        let requests = captured.lock().await;
        assert_eq!(requests.len(), 10); // QQ obtains a token before its send request.
        let token = requests
            .iter()
            .find(|r| r.0 == "/app/getAppAccessToken")
            .unwrap();
        assert_eq!(token.2["clientSecret"], "fixture-app-secret");
        let qq = requests
            .iter()
            .find(|r| r.0 == "/v2/users/123456/messages")
            .unwrap();
        assert_eq!(qq.1["authorization"], "QQBot fixture-access-token");
        assert_eq!(qq.2["msg_type"], 0);
        let onebot = requests
            .iter()
            .find(|r| r.0 == "/send_private_msg")
            .unwrap();
        assert_eq!(onebot.1["authorization"], "Bearer 1234:fixture-token");
        assert_eq!(onebot.2["user_id"], 123456);
        let ntfy = requests.iter().find(|r| r.0 == "/").unwrap();
        assert_eq!(ntfy.2["topic"], "fixture-topic");
        server.abort();
    }
    #[tokio::test]
    async fn transport_rejects_redirects_and_http_errors_without_leaking_urls_or_tokens() {
        use axum::{http::StatusCode, response::IntoResponse, Router};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let router = Router::new().fallback(|| async {
            (
                StatusCode::FOUND,
                [("location", "https://example.invalid/stolen")],
                "fixture-secret",
            )
                .into_response()
        });
        let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        let error = send_using(&channel("webhook"), &notice(), Some(&base))
            .await
            .unwrap_err();
        assert!(error.contains("302"));
        assert!(!error.contains("fixture-secret"));
        assert!(!error.contains(&base));
        server.abort();
    }
}
