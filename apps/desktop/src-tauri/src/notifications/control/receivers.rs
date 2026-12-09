//! Outbound-only connections: no public callback port is needed on the user's computer.
use super::{accept, adapters, cursor, save_cursor, status, SocketReply};
use crate::notifications::{providers, Channel, Notifications};
use futures_util::{SinkExt, StreamExt};
use prost::Message as ProtoMessage;
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager};
use tokio_tungstenite::{
    tungstenite::{client::IntoClientRequest, Message},
    MaybeTlsStream, WebSocketStream,
};
type Socket = WebSocketStream<MaybeTlsStream<tokio::net::TcpStream>>;
async fn post(url: &str, token: Option<&str>, body: Value) -> Result<Value, String> {
    let u = reqwest::Url::parse(url).map_err(|_| "机器人接口地址无效")?;
    let mut r = providers::client(&u)?.post(u).json(&body);
    if let Some(t) = token {
        r = r.bearer_auth(t);
    }
    providers::parse_json(&providers::response(r).await?)
}
async fn connect(url: &str, domains: &[&str]) -> Result<Socket, String> {
    let u = reqwest::Url::parse(url).map_err(|_| "机器人长连接地址无效")?;
    if u.scheme() != "wss"
        || !u.host_str().is_some_and(|h| {
            domains
                .iter()
                .any(|d| h == *d || h.ends_with(&format!(".{d}")))
        })
        || !u.username().is_empty()
        || u.password().is_some()
    {
        return Err("机器人返回了无效的长连接地址".into());
    }
    connect_request(url.into_client_request().map_err(|_| "长连接请求无效")?).await
}
async fn connect_request(
    req: tokio_tungstenite::tungstenite::http::Request<()>,
) -> Result<Socket, String> {
    let mut config = tokio_tungstenite::tungstenite::protocol::WebSocketConfig::default();
    config.max_message_size = Some(512 * 1024);
    config.max_frame_size = Some(512 * 1024);
    tokio::time::timeout(
        Duration::from_secs(20),
        tokio_tungstenite::connect_async_with_config(req, Some(config), false),
    )
    .await
    .map_err(|_| "机器人长连接超时")?
    .map(|(s, _)| s)
    .map_err(|_| "机器人长连接失败，请检查网络、凭据和应用权限".into())
}
async fn send(socket: &mut Socket, v: Value) -> Result<(), String> {
    socket
        .send(Message::Text(v.to_string().into()))
        .await
        .map_err(|_| "机器人连接发送失败".into())
}
async fn queue(app: &AppHandle, c: &Channel, v: &Value) -> Result<(), String> {
    if let Some(e) = adapters::parse(c, v) {
        accept(app, c, e).await?;
    }
    Ok(())
}
fn text(v: Message) -> Result<Option<Value>, String> {
    match v {
        Message::Text(s) => serde_json::from_str(&s)
            .map(Some)
            .map_err(|_| "机器人消息格式无效".into()),
        Message::Close(_) => Err("机器人连接已关闭".into()),
        _ => Ok(None),
    }
}
async fn online(app: &AppHandle, c: &Channel) {
    status(
        &app.state::<Notifications>(),
        &c.id,
        "connected",
        "已连接，等待授权用户发送任务",
    )
    .await;
}
pub(super) fn onebot_url(c: &Channel) -> Result<reqwest::Url, String> {
    let u = reqwest::Url::parse(c.get("receiveUrl")).map_err(|_| "OneBot WebSocket 地址无效")?;
    if !["ws", "wss"].contains(&u.scheme())
        || u.host_str().is_none()
        || !u.username().is_empty()
        || u.password().is_some()
        || u.query().is_some()
        || u.fragment().is_some()
    {
        return Err("请填写 OneBot 正向 WebSocket 地址，令牌填写在访问令牌字段".into());
    }
    Ok(u)
}
pub(super) async fn run(app: &AppHandle, c: &Channel) -> Result<(), String> {
    match c.kind.as_str() {
        "telegram" => telegram(app, c).await,
        "feishu" => feishu(app, c).await,
        "qq" => qq(app, c).await,
        "slack" => slack(app, c).await,
        "dingtalk" => dingtalk(app, c).await,
        "wecom" => wecom(app, c).await,
        "qq-onebot" => onebot(app, c).await,
        _ => Err("此渠道不支持接收任务".into()),
    }
}
async fn telegram(app: &AppHandle, c: &Channel) -> Result<(), String> {
    let state = app.state::<Notifications>();
    let mut offset = cursor(&state, &c.id)?.parse::<i64>().unwrap_or(0);
    loop {
        let u = reqwest::Url::parse(&format!(
            "https://api.telegram.org/bot{}/getUpdates",
            c.get("token")
        ))
        .map_err(|_| "Telegram 地址无效")?;
        let client = crate::network::builder(&u)
            .timeout(Duration::from_secs(40))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|_| "Telegram 网络初始化失败")?;
        let raw =
            providers::response(client.post(u).json(
                &json!({"offset":offset,"timeout":25,"limit":1,"allowed_updates":["message"]}),
            ))
            .await
            .map_err(|e| {
                if e.contains("409") {
                    "Telegram 已有 Webhook 或另一轮询连接，请先在平台关闭冲突的接收方式".into()
                } else {
                    e
                }
            })?;
        let v = providers::parse_json(&raw)?;
        if v["ok"] != true {
            return Err("Telegram 接收失败，请检查 Token 和轮询冲突".into());
        }
        online(app, c).await;
        for update in v["result"].as_array().ok_or("Telegram 接收格式无效")? {
            queue(app, c, update).await?;
            if let Some(id) = update["update_id"].as_i64() {
                offset = offset.max(id + 1);
                save_cursor(&state, &c.id, &offset.to_string())?;
            }
        }
        tokio::time::sleep(Duration::from_millis(300)).await;
    }
}
async fn onebot(app: &AppHandle, c: &Channel) -> Result<(), String> {
    let u = onebot_url(c)?;
    let mut req = u
        .as_str()
        .into_client_request()
        .map_err(|_| "OneBot 连接请求无效")?;
    if !c.get("token").is_empty() {
        req.headers_mut().insert(
            "Authorization",
            format!("Bearer {}", c.get("token"))
                .parse()
                .map_err(|_| "OneBot 令牌无效")?,
        );
    }
    let mut ws = connect_request(req).await?;
    online(app, c).await;
    loop {
        let msg = tokio::time::timeout(Duration::from_secs(100), ws.next())
            .await
            .map_err(|_| "OneBot 心跳超时")?
            .ok_or("OneBot 连接关闭")?
            .map_err(|_| "OneBot 接收失败")?;
        if let Some(v) = text(msg)? {
            queue(app, c, &v).await?;
        }
        ws.flush().await.map_err(|_| "OneBot 连接断开")?;
    }
}
async fn slack(app: &AppHandle, c: &Channel) -> Result<(), String> {
    let v = post(
        "https://slack.com/api/apps.connections.open",
        Some(c.get("appToken")),
        json!({}),
    )
    .await?;
    if v["ok"] != true {
        return Err(
            "Slack Socket Mode 连接失败，请检查 App Token 和 connections:write 权限".into(),
        );
    }
    let mut ws = connect(
        v["url"].as_str().ok_or("Slack 未返回连接地址")?,
        &["slack.com"],
    )
    .await?;
    online(app, c).await;
    let mut heart = tokio::time::interval(Duration::from_secs(25));
    let mut last = Instant::now();
    loop {
        tokio::select! {
            _=heart.tick()=>{if last.elapsed()>Duration::from_secs(100){return Err("Slack 心跳超时".into());}ws.send(Message::Ping(Vec::new().into())).await.map_err(|_|"Slack 心跳失败")?;},
            msg=ws.next()=>{last=Instant::now();let msg=msg.ok_or("Slack 连接关闭")?.map_err(|_|"Slack 接收失败")?;if let Some(v)=text(msg)?{
                if v["type"]=="disconnect"{return Err("Slack 请求重连".into());}
                if v["type"]=="events_api" {queue(app,c,&v).await?;send(&mut ws,json!({"envelope_id":v["envelope_id"]})).await?;}
            }ws.flush().await.map_err(|_|"Slack 连接关闭")?;}
        }
    }
}
async fn dingtalk(app: &AppHandle, c: &Channel) -> Result<(), String> {
    let v=post("https://api.dingtalk.com/v1.0/gateway/connections/open",None,json!({"clientId":c.get("appId"),"clientSecret":c.get("appSecret"),"ua":"Lumo","subscriptions":[{"type":"CALLBACK","topic":"/v1.0/im/bot/messages/get"}]})).await?;
    let mut u = reqwest::Url::parse(v["endpoint"].as_str().ok_or("钉钉未返回 Stream 地址")?)
        .map_err(|_| "钉钉 Stream 地址无效")?;
    u.query_pairs_mut().append_pair(
        "ticket",
        v["ticket"].as_str().ok_or("钉钉未返回 Stream ticket")?,
    );
    let mut ws = connect(u.as_str(), &["dingtalk.com"]).await?;
    online(app, c).await;
    let mut heart = tokio::time::interval(Duration::from_secs(25));
    let mut last = Instant::now();
    loop {
        tokio::select! {
            _=heart.tick()=>{if last.elapsed()>Duration::from_secs(100){return Err("钉钉心跳超时".into());}ws.send(Message::Ping(Vec::new().into())).await.map_err(|_|"钉钉心跳失败")?;},
            msg=ws.next()=>{last=Instant::now();let msg=msg.ok_or("钉钉连接关闭")?.map_err(|_|"钉钉接收失败")?;if let Some(v)=text(msg)?{
                if v["type"]=="SYSTEM" {send(&mut ws,json!({"code":200,"headers":v["headers"],"message":"OK","data":v["data"]})).await?;if v["headers"]["topic"]=="disconnect"{return Err("钉钉请求重连".into());}}
                if v["type"]=="CALLBACK" {
                    if v["headers"]["topic"]=="/v1.0/im/bot/messages/get"{let body:Value=serde_json::from_str(v["data"].as_str().ok_or("钉钉回调格式无效")?).map_err(|_|"钉钉回调格式无效")?;queue(app,c,&body).await?;}
                    send(&mut ws,json!({"code":200,"headers":{"contentType":"application/json","messageId":v["headers"]["messageId"]},"message":"OK","data":json!({"response":{}}).to_string()})).await?;
                }
            }ws.flush().await.map_err(|_|"钉钉连接关闭")?;}
        }
    }
}
async fn qq(app: &AppHandle, c: &Channel) -> Result<(), String> {
    let token = providers::qq_token(c, None).await?;
    let u = reqwest::Url::parse(&format!("{}/gateway", providers::qq_base(c))).unwrap();
    let v = providers::parse_json(
        &providers::response(
            providers::client(&u)?
                .get(u)
                .header("Authorization", format!("QQBot {token}")),
        )
        .await?,
    )?;
    let mut ws = connect(v["url"].as_str().ok_or("QQ 未返回网关")?, &["qq.com"]).await?;
    let mut seq = Value::Null;
    // Wait for Hello before the first protocol heartbeat. Sending immediately
    // after the TCP handshake can be rejected before Identify is accepted.
    let mut heart = tokio::time::interval_at(
        tokio::time::Instant::now() + Duration::from_secs(30),
        Duration::from_secs(30),
    );
    let mut last = Instant::now();
    loop {
        tokio::select! {
            _=heart.tick()=>{if last.elapsed()>Duration::from_secs(100){return Err("QQ 心跳超时".into());}send(&mut ws,json!({"op":1,"d":seq})).await?;},
            msg=ws.next()=>{last=Instant::now();let msg=msg.ok_or("QQ 连接关闭")?.map_err(|_|"QQ 接收失败")?;if let Some(v)=text(msg)?{
                if v["s"].is_number(){seq=v["s"].clone();}
                match v["op"].as_u64(){
                    Some(10)=>{let dur=Duration::from_millis(v["d"]["heartbeat_interval"].as_u64().unwrap_or(30000).clamp(1000,60000));heart=tokio::time::interval_at(tokio::time::Instant::now()+dur,dur);send(&mut ws,json!({"op":2,"d":{"token":format!("QQBot {token}"),"intents":1u64<<25,"shard":[0,1],"properties":{"$os":"lumo","$browser":"lumo","$device":"lumo"}}})).await?;},
                    Some(7)|Some(9)=>return Err("QQ 请求重新认证，请检查机器人权限".into()),
                    Some(0)=>{if v["t"]=="READY"||v["t"]=="RESUMED"{online(app,c).await;}queue(app,c,&v).await?;},_=>{}
                }
            }ws.flush().await.map_err(|_|"QQ 连接关闭")?;}
        }
    }
}
async fn wecom(app: &AppHandle, c: &Channel) -> Result<(), String> {
    let mut ws = connect("wss://openws.work.weixin.qq.com", &["work.weixin.qq.com"]).await?;
    let auth = format!("lumo-auth-{}", uuid::Uuid::new_v4());
    send(&mut ws,json!({"cmd":"aibot_subscribe","headers":{"req_id":auth},"body":{"bot_id":c.get("botId"),"secret":c.get("botSecret")}})).await?;
    let (tx, mut rx) = tokio::sync::mpsc::channel::<SocketReply>(16);
    let state = app.state::<Notifications>();
    let mut pending: BTreeMap<String, (Instant, tokio::sync::oneshot::Sender<Result<(), String>>)> =
        BTreeMap::new();
    let mut heart = tokio::time::interval(Duration::from_secs(25));
    let mut last = Instant::now();
    loop {
        tokio::select! {
            _=heart.tick()=>{if last.elapsed()>Duration::from_secs(90){return Err("企微心跳超时".into());}pending.retain(|_,(at,_)|at.elapsed()<Duration::from_secs(16));send(&mut ws,json!({"cmd":"ping","headers":{"req_id":format!("lumo-ping-{}",uuid::Uuid::new_v4())}})).await?;},
            Some((v,ack))=rx.recv()=>{let id=v["headers"]["req_id"].as_str().unwrap_or("").to_string();send(&mut ws,v).await?;pending.insert(id,(Instant::now(),ack));},
            msg=ws.next()=>{last=Instant::now();let msg=msg.ok_or("企微连接关闭")?.map_err(|_|"企微接收失败")?;if let Some(v)=text(msg)?{
                let req=v["headers"]["req_id"].as_str().unwrap_or("");
                if req==auth {adapters::accepted(&v,"errcode")?;state.control.sockets.lock().await.insert(c.id.clone(),tx.clone());online(app,c).await;}
                else if let Some((_,ack))=pending.remove(req){let _=ack.send(adapters::accepted(&v,"errcode"));}
                else {if v["body"]["event"]["eventtype"]=="disconnected_event"{return Err("企微机器人被其他连接接管，请停用重复连接".into());}queue(app,c,&v).await?;}
            }ws.flush().await.map_err(|_|"企微连接关闭")?;}
        }
    }
}
#[derive(Clone, PartialEq, prost::Message)]
struct Header {
    #[prost(string, required, tag = "1")]
    key: String,
    #[prost(string, required, tag = "2")]
    value: String,
}
#[derive(Clone, PartialEq, prost::Message)]
struct Frame {
    #[prost(uint64, required, tag = "1")]
    seq_id: u64,
    #[prost(uint64, required, tag = "2")]
    log_id: u64,
    #[prost(int32, required, tag = "3")]
    service: i32,
    #[prost(int32, required, tag = "4")]
    method: i32,
    #[prost(message, repeated, tag = "5")]
    headers: Vec<Header>,
    #[prost(string, tag = "6")]
    payload_encoding: String,
    #[prost(string, tag = "7")]
    payload_type: String,
    #[prost(bytes = "vec", tag = "8")]
    payload: Vec<u8>,
    #[prost(string, tag = "9")]
    log_id_new: String,
}
fn header<'a>(f: &'a Frame, key: &str) -> &'a str {
    f.headers
        .iter()
        .find(|h| h.key == key)
        .map(|h| h.value.as_str())
        .unwrap_or("")
}
#[derive(Default)]
struct Fragments {
    items: BTreeMap<String, (Instant, Vec<Option<Vec<u8>>>)>,
}
impl Fragments {
    fn merge(&mut self, f: &Frame) -> Result<Option<Vec<u8>>, String> {
        self.items
            .retain(|_, (at, _)| at.elapsed() < Duration::from_secs(30));
        let total = header(f, "sum").parse::<usize>().unwrap_or(1);
        let seq = header(f, "seq").parse::<usize>().unwrap_or(0);
        if total == 1 {
            return Ok(Some(f.payload.clone()));
        }
        if total == 0 || total > 64 || seq >= total || self.items.len() > 100 {
            return Err("飞书消息分片无效".into());
        }
        let id = header(f, "message_id").to_string();
        let entry = self
            .items
            .entry(id.clone())
            .or_insert_with(|| (Instant::now(), vec![None; total]));
        if entry.1.len() != total {
            return Err("飞书消息分片不一致".into());
        }
        entry.1[seq] = Some(f.payload.clone());
        if entry.1.iter().flatten().map(Vec::len).sum::<usize>() > 512 * 1024 {
            return Err("飞书消息过长".into());
        }
        if entry.1.iter().any(Option::is_none) {
            return Ok(None);
        }
        let (_, parts) = self.items.remove(&id).unwrap();
        Ok(Some(parts.into_iter().flatten().flatten().collect()))
    }
}
async fn feishu(app: &AppHandle, c: &Channel) -> Result<(), String> {
    let mut channel = c.clone();
    let token = adapters::feishu_token(c).await?;
    let info_url = reqwest::Url::parse(&format!(
        "{}/open-apis/bot/v3/info/",
        adapters::feishu_base(c)
    ))
    .unwrap();
    let info = providers::parse_json(
        &providers::response(
            providers::client(&info_url)?
                .get(info_url)
                .bearer_auth(token),
        )
        .await?,
    )?;
    adapters::accepted(&info, "code")?;
    channel.config.insert(
        "botOpenId".into(),
        info["bot"]["open_id"]
            .as_str()
            .ok_or("无法识别飞书应用机器人身份")?
            .into(),
    );
    let c = &channel;
    let v = post(
        &format!("{}/callback/ws/endpoint", adapters::feishu_base(c)),
        None,
        json!({"AppID":c.get("appId"),"AppSecret":c.get("appSecret")}),
    )
    .await?;
    adapters::accepted(&v, "code")?;
    let url = v["data"]["URL"].as_str().ok_or("飞书未返回连接地址")?;
    let service = reqwest::Url::parse(url)
        .map_err(|_| "飞书连接地址无效")?
        .query_pairs()
        .find(|(k, _)| k == "service_id")
        .and_then(|(_, v)| v.parse().ok())
        .ok_or("飞书连接缺少 service_id")?;
    let mut ws = connect(url, &["feishu.cn", "larksuite.com"]).await?;
    online(app, c).await;
    let mut dur = v["data"]["ClientConfig"]["PingInterval"]
        .as_u64()
        .unwrap_or(30)
        .clamp(5, 120);
    let mut heart = tokio::time::interval(Duration::from_secs(dur));
    let mut last = Instant::now();
    let mut parts = Fragments::default();
    loop {
        tokio::select! {
            _=heart.tick()=>{if last.elapsed()>Duration::from_secs(dur*3+10){return Err("飞书心跳超时".into());}let frame=Frame{service,method:0,headers:vec![Header{key:"type".into(),value:"ping".into()}],..Default::default()};ws.send(Message::Binary(frame.encode_to_vec().into())).await.map_err(|_|"飞书心跳失败")?;},
            msg=ws.next()=>{last=Instant::now();let msg=msg.ok_or("飞书连接关闭")?.map_err(|_|"飞书接收失败")?;
                if let Message::Binary(data)=msg {
                    let mut frame=Frame::decode(data.as_ref()).map_err(|_|"飞书帧格式无效")?;
                    if frame.method==0&&header(&frame,"type")=="pong"{if let Ok(v)=serde_json::from_slice::<Value>(&frame.payload){if let Some(seconds)=v["PingInterval"].as_u64(){dur=seconds.clamp(5,120);heart=tokio::time::interval(Duration::from_secs(dur));}}}
                    else if frame.method==1&&header(&frame,"type")=="event" {if let Some(payload)=parts.merge(&frame)?{let v:Value=serde_json::from_slice(&payload).map_err(|_|"飞书事件格式无效")?;queue(app,c,&v).await?;frame.payload=json!({"code":200}).to_string().into_bytes();ws.send(Message::Binary(frame.encode_to_vec().into())).await.map_err(|_|"飞书事件确认失败")?;}}
                }else if matches!(msg,Message::Close(_)){return Err("飞书连接关闭".into());}
                ws.flush().await.map_err(|_|"飞书连接关闭")?;
            }
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn feishu_frames_roundtrip_and_reassemble_out_of_order() {
        // Feishu uses proto2 required scalar fields, including zero-valued ping fields.
        assert_eq!(
            Frame::default().encode_to_vec(),
            vec![8, 0, 16, 0, 24, 0, 32, 0]
        );
        let frame = |seq, body: &str| Frame {
            method: 1,
            headers: vec![
                Header {
                    key: "message_id".into(),
                    value: "m".into(),
                },
                Header {
                    key: "sum".into(),
                    value: "2".into(),
                },
                Header {
                    key: "seq".into(),
                    value: format!("{seq}"),
                },
            ],
            payload: body.as_bytes().into(),
            ..Default::default()
        };
        let f = frame(1, "world");
        assert_eq!(Frame::decode(f.encode_to_vec().as_slice()).unwrap(), f);
        let mut parts = Fragments::default();
        assert!(parts.merge(&f).unwrap().is_none());
        assert_eq!(
            parts.merge(&frame(0, "hello ")).unwrap().unwrap(),
            b"hello world"
        );
        assert!(parts.merge(&frame(2, "x")).is_err());
    }
}
