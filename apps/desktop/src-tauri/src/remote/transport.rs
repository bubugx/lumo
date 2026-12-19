use super::*;
use std::time::{Duration, Instant};
use tauri::Manager;
use tokio_tungstenite::tungstenite::Message;
#[derive(Clone)]
pub struct Config {
    pub server: String,
    pub room: String,
    pub token: String,
    pub key: Option<String>,
    pub connection_id: String,
    pub channel: String,
}
fn saved(app: &AppHandle, channel: &str) -> Result<Value, String> {
    let hub = app.state::<crate::Hub>();
    let key = super::credential_key(channel);
    crate::credentials::read(hub.file.parent().ok_or("应用目录不可用")?, &key)?
        .map(|s| serde_json::from_str(&s).map_err(|_| "配对记录无效".into()))
        .transpose()
        .map(|v| v.unwrap_or(Value::Null))
}
fn trusted(app: &AppHandle, c: &Config) -> bool {
    saved(app, &c.channel).is_ok_and(|s| {
        s["trusted"] == true
            && s["revokePending"] != true
            && s["room"] == c.room
            && s["key"].as_str() == c.key.as_deref()
    })
}
fn event(app: &AppHandle, c: &Config, mut v: Value) {
    // Local delivery metadata separates a stalled renderer from relay latency.
    v["receivedAt"] = json!(crate::host_store::now());
    v["connectionId"] = json!(c.connection_id);
    v["channel"] = json!(c.channel);
    v["nativeRetry"] = json!(true);
    let _ = app.emit_to("main", "remote-relay", v);
}
fn packet(c: &Config, value: Value) -> Result<Message, String> {
    Ok(Message::Text(json!({"type":"packet","payload":super::crypto::encrypt(c.key.as_deref().ok_or("连接未配置原生密钥")?,&c.room,value)?}).to_string().into()))
}
fn transmit(write: &crate::relay_io::Outbox, message: Message) -> Result<(), String> {
    write.send(message, true, None)
}
fn transmit_peer(write: &crate::relay_io::Outbox, message: Message) -> Result<(), String> {
    let control = message.len() < 16 * 1024;
    write.peer(message, control)
}
async fn native(app: &AppHandle, c: &Config, value: &Value) -> Result<Option<Value>, String> {
    let method = value["method"].as_str().unwrap_or("");
    if !matches!(
        method,
        "desktop_ping"
            | "availability_status"
            | "availability_update"
            | "wake_device"
            | "native_run"
            | "native_tasks"
            | "native_catalog"
            | "native_stop"
            | "native_approval"
    ) {
        return Ok(None);
    }
    if !trusted(app, c) {
        return Err("请先在电脑端确认设备配对".into());
    }
    let args = value.get("args").cloned().unwrap_or(json!({}));
    let result = if method == "desktop_ping" {
        Ok(json!({"ok":true}))
    } else if method.starts_with("native_") {
        crate::remote_tasks::dispatch(app, &c.room, method, args).await
    } else {
        crate::remote_availability::dispatch(app, method, args).await
    };
    Ok(Some(match result {
        Ok(result) => json!({"type":"response","id":value["id"],"result":result}),
        Err(error) => json!({"type":"response","id":value["id"],"error":error}),
    }))
}
pub async fn connect(app: AppHandle, c: Config) -> Result<(), String> {
    let mut url = base(&c.server)?
        .join("/v1/relay")
        .map_err(|e| e.to_string())?;
    let scheme = if url.scheme() == "https" { "wss" } else { "ws" };
    url.set_scheme(scheme).map_err(|_| "连接地址无效")?;
    let (tx, mut rx) = mpsc::channel::<String>(32);
    let relay = app.state::<Relay>();
    let mut entries = relay.0.lock().await;
    if let Some((_, old)) = entries.remove(&c.channel) {
        old.abort();
    }
    let name = c.channel.clone();
    let owner = app.clone();
    let job = tokio::spawn(async move {
        let mut attempt = 0u32;
        let mut peer_epoch = 0u64;
        // Accepted work finishes even if its controller disconnects. Fence
        // replies after a disconnect, while tolerating repeated presence.
        let mut requests = tokio::task::JoinSet::<(u64, Value)>::new();
        loop {
            peer_epoch = peer_epoch.wrapping_add(1);
            let started = Instant::now();
            let result:Result<(),String>=async {
                let (socket,_)=tokio::time::timeout(Duration::from_secs(15),tokio_tungstenite::connect_async(url.as_str())).await.map_err(|_|"连接中继超时".to_string())?.map_err(|e|e.to_string())?;
                let (sink,mut read)=socket.split();
                let (write,writing)=crate::relay_io::writer(sink);tokio::pin!(writing);
                write.set_epoch(peer_epoch);
                transmit(&write,Message::Text(json!({"type":"auth","role":"desktop","room":c.room,"token":c.token}).to_string().into()))?;
                let mut tick=tokio::time::interval(Duration::from_secs(10));tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
                let authenticated_by=tokio::time::Instant::now()+Duration::from_secs(15);
                let mut last=Instant::now();let mut ready=false;let mut authenticated_peer=false;let mut seen=super::replay::ReplayWindow::default();
                loop {tokio::select! {
                    _=tokio::time::sleep_until(authenticated_by),if !ready=>{
                        return Err("authentication timeout".into());
                    },
                    result = &mut writing => {
                        if result.as_ref().is_err_and(|error| error==crate::relay_io::WRITE_TIMEOUT) {
                            owner.state::<crate::diagnostics::Diagnostics>().outcome("remote_relay_write_stall",write.write_started(),false);
                        }
                        return result;
                    },
                    _=tick.tick()=>{
                        let elapsed=last.elapsed().as_millis();
                        if elapsed>if ready{45_000}else{15_000}{return Err("连接心跳超时，正在恢复".into());}
                        transmit(&write,Message::Text(json!({"type":"ping"}).to_string().into()))?;
                        if authenticated_peer && trusted(&owner,&c){
                            transmit_peer(&write,packet(&c,json!({"type":"host_status","availability":owner.state::<crate::remote_availability::Availability>().status()}))?)?;
                        }
                    },
                    incoming=read.next()=>{
                        match incoming {
                            Some(Ok(Message::Ping(p)))=>{last=Instant::now();transmit(&write,Message::Pong(p))?;},
                            Some(Ok(Message::Pong(_)))=>{last=Instant::now();},
                            Some(Ok(Message::Text(text)))=>{
                                last=Instant::now();let Ok(value)=serde_json::from_str::<Value>(&text)else{continue};
                                if value["type"]=="ready" {ready=true;attempt=0;owner.state::<crate::diagnostics::Diagnostics>().outcome("remote_relay_connected",started,true);}
                                // Presence can be repeated by Redis refresh. Only an
                                // actual disconnect invalidates this peer's requests.
                                if value["type"]=="peer_disconnected" {
                                    authenticated_peer=false;peer_epoch=peer_epoch.wrapping_add(1);write.set_epoch(peer_epoch);
                                }
                                if value["type"]=="packet" && c.key.is_some(){
                                    let nonce=value["payload"]["nonce"].as_str().unwrap_or("").to_owned();
                                    let Ok((body,time))=super::crypto::decrypt_timed(c.key.as_deref().unwrap(),&c.room,&value["payload"])else{continue};
                                    if !seen.accept(nonce,time,crate::host_store::now())? {continue;}
                                    if body["type"]=="hello" && trusted(&owner,&c){
                                        authenticated_peer=true;
                                        transmit_peer(&write,packet(&c,json!({"type":"consent","allowed":true}))?)?;
                                        transmit_peer(&write,packet(&c,json!({"type":"host_status","availability":owner.state::<crate::remote_availability::Availability>().status()}))?)?;
                                    }
                                    if body["type"]=="request" {
                                        let method=body["method"].as_str().unwrap_or("");
                                        if method=="desktop_ping" {
                                            let response=match native(&owner,&c,&body).await {Ok(Some(v))=>v,Ok(None)=>continue,Err(e)=>json!({"type":"response","id":body["id"],"error":e})};
                                            transmit_peer(&write,packet(&c,response)?)?;continue;
                                        }
                                        if matches!(method,"availability_status"|"availability_update"|"wake_device"|"native_run"|"native_tasks"|"native_catalog"|"native_stop"|"native_approval"){
                                            if requests.len()>=16 {
                                                write.peer(packet(&c,json!({"type":"response","id":body["id"],"error":"电脑正在处理较多请求，请稍后核对原操作"}))?,false)?;
                                            } else {
                                                let app=owner.clone();let config=c.clone();let request_epoch=peer_epoch;
                                                requests.spawn(async move {
                                                    let response=match native(&app,&config,&body).await {
                                                        Ok(Some(v))=>v,
                                                        Ok(None)=>json!({"type":"response","id":body["id"],"error":"不支持的远程操作"}),
                                                        Err(e)=>json!({"type":"response","id":body["id"],"error":e}),
                                                    };(request_epoch,response)
                                                });
                                            }
                                            continue;
                                        }
                                    }
                                }
                                event(&owner,&c,value);
                            },
                            Some(Ok(Message::Close(frame)))=>return Err(frame.map(|f|f.reason.to_string()).unwrap_or_default()),
                            Some(Ok(_))=>{},_=>return Err("连接已断开".into())
                        }
                    },
                    completed=requests.join_next(),if !requests.is_empty()=>{
                        if let Some(Ok((request_epoch,response)))=completed {
                            if request_epoch==peer_epoch && trusted(&owner,&c) {write.send(packet(&c,response)?,false,Some(request_epoch))?;}
                        }
                    },
                    outgoing=rx.recv()=>{let Some(outgoing)=outgoing else{return Err("stopped".into())};write.send(Message::Text(outgoing.into()),false,Some(peer_epoch))?;}
                }}
            }.await;
            let reason = result.err().unwrap_or_default();
            let operation = match reason.as_str() {
                "rate limit" => "remote_relay_rate_limit",
                "relay backpressure" => "remote_relay_backpressure",
                "authentication timeout" => "remote_relay_auth_timeout",
                "中继发送超时，正在恢复" => "remote_relay_write_timeout",
                "连接发送队列繁忙，正在恢复" => "remote_relay_outbox_full",
                "连接消息窗口已满，正在更新连接" => "remote_relay_message_window",
                "replaced" => "remote_relay_replaced",
                "revoked" | "invalid pairing" | "invalid credentials" => {
                    "remote_relay_pairing_invalid"
                }
                "连接心跳超时，正在恢复" => "remote_relay_heartbeat_timeout",
                _ => "remote_relay_disconnected",
            };
            owner
                .state::<crate::diagnostics::Diagnostics>()
                .outcome(operation, started, false);
            let permanent = matches!(
                reason.as_str(),
                "revoked"
                    | "invalid message"
                    | "stopped"
                    | "invalid credentials"
                    | "invalid pairing"
                    | "replaced"
            );
            event(
                &owner,
                &c,
                json!({"type":"disconnected","reason":reason,"permanent":permanent}),
            );
            if permanent {
                break;
            }
            // Never replay packets left over from a broken connection. New
            // requests carry stable IDs; the phone queries the durable receipt.
            while rx.try_recv().is_ok() {}
            let delay = (750u64.saturating_mul(1 << attempt.min(5))).min(20_000);
            attempt = attempt.saturating_add(1);
            tokio::time::sleep(Duration::from_millis(delay)).await;
        }
    });
    entries.insert(name, (tx, job));
    Ok(())
}
pub fn restore(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let mut channels = vec!["desktop".to_string(), "mobile".to_string()];
        let hub = app.state::<crate::Hub>();
        if let Some(root) = hub.file.parent() {
            if let Ok(Some(raw)) =
                crate::credentials::read(root, "device-controller:assisted-registry")
            {
                if let Ok(items) = serde_json::from_str::<Vec<String>>(&raw) {
                    channels.extend(
                        items
                            .into_iter()
                            .filter(|channel| {
                                channel.starts_with("assisted:")
                                    && super::remote_channel(Some(channel.clone())).is_ok()
                            })
                            .take(32),
                    );
                }
            }
        }
        for channel in channels {
            let Ok(s) = saved(&app, &channel) else {
                continue;
            };
            if s["revokePending"] == true {
                continue;
            }
            let (Some(server), Some(room), Some(token), Some(key)) = (
                s["server"].as_str(),
                s["room"].as_str(),
                s["desktopToken"].as_str(),
                s["key"].as_str(),
            ) else {
                continue;
            };
            let configured = configured_service();
            let testing =
                cfg!(debug_assertions) && app.config().identifier.starts_with("studio.lumo.qa.");
            if !testing
                && base(server).ok().map(|u| u.origin().ascii_serialization())
                    != base(configured)
                        .ok()
                        .map(|u| u.origin().ascii_serialization())
            {
                continue;
            }
            let _ = connect(
                app.clone(),
                Config {
                    server: server.into(),
                    room: room.into(),
                    token: token.into(),
                    key: Some(key.into()),
                    connection_id: uuid::Uuid::new_v4().to_string(),
                    channel,
                },
            )
            .await;
        }
    });
}
