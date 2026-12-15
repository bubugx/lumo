use super::*;
use std::{collections::HashSet, time::Duration};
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
        s["trusted"] == true && s["revokePending"] != true && s["room"] == c.room && s["key"].as_str() == c.key.as_deref()
    })
}
fn event(app: &AppHandle, c: &Config, mut v: Value) {
    v["connectionId"] = json!(c.connection_id);
    v["channel"] = json!(c.channel);
    v["nativeRetry"] = json!(true);
    let _ = app.emit_to("main", "remote-relay", v);
}
fn packet(c: &Config, value: Value) -> Result<Message, String> {
    Ok(Message::Text(json!({"type":"packet","payload":super::crypto::encrypt(c.key.as_deref().ok_or("连接未配置原生密钥")?,&c.room,value)?}).to_string().into()))
}
async fn native(app: &AppHandle, c: &Config, value: &Value) -> Result<Option<Value>, String> {
    let method = value["method"].as_str().unwrap_or("");
    if !matches!(
        method,
        "availability_status"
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
    let result = if method.starts_with("native_") {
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
        loop {
            let result:Result<(),String>=async {
                let (socket,_)=tokio::time::timeout(Duration::from_secs(15),tokio_tungstenite::connect_async(url.as_str())).await.map_err(|_|"连接中继超时".to_string())?.map_err(|e|e.to_string())?;
                let (mut write,mut read)=socket.split();
                write.send(Message::Text(json!({"type":"auth","role":"desktop","room":c.room,"token":c.token}).to_string().into())).await.map_err(|e|e.to_string())?;
                let mut tick=tokio::time::interval(Duration::from_secs(10));tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
                let mut last=crate::host_store::now();let mut ready=false;let mut authenticated_peer=false;let mut seen=HashSet::new();
                loop {tokio::select! {
                    _=tick.tick()=>{
                        let elapsed=crate::host_store::now().saturating_sub(last);
                        if elapsed>if ready{45_000}else{15_000}{return Err("连接心跳超时，正在恢复".into());}
                        write.send(Message::Text(json!({"type":"ping"}).to_string().into())).await.map_err(|e|e.to_string())?;
                        if authenticated_peer && trusted(&owner,&c){
                            write.send(packet(&c,json!({"type":"host_status","availability":owner.state::<crate::remote_availability::Availability>().status()}))?).await.map_err(|e|e.to_string())?;
                        }
                    },
                    incoming=read.next()=>{
                        match incoming {
                            Some(Ok(Message::Ping(p)))=>{last=crate::host_store::now();write.send(Message::Pong(p)).await.map_err(|e|e.to_string())?;},
                            Some(Ok(Message::Pong(_)))=>{last=crate::host_store::now();},
                            Some(Ok(Message::Text(text)))=>{
                                last=crate::host_store::now();let Ok(value)=serde_json::from_str::<Value>(&text)else{continue};
                                if value["type"]=="ready" {ready=true;attempt=0;}
                                if value["type"]=="peer_disconnected"{authenticated_peer=false;}
                                if value["type"]=="packet" && c.key.is_some(){
                                    let nonce=value["payload"]["nonce"].as_str().unwrap_or("").to_owned();
                                    if seen.contains(&nonce){continue;}
                                    let Ok(body)=super::crypto::decrypt(c.key.as_deref().unwrap(),&c.room,&value["payload"])else{continue};
                                    if seen.len()>=4096 {return Err("连接消息窗口已满，正在更新连接".into());}seen.insert(nonce);
                                    if body["type"]=="hello" && trusted(&owner,&c){
                                        authenticated_peer=true;
                                        write.send(packet(&c,json!({"type":"consent","allowed":true}))?).await.map_err(|e|e.to_string())?;
                                        write.send(packet(&c,json!({"type":"host_status","availability":owner.state::<crate::remote_availability::Availability>().status()}))?).await.map_err(|e|e.to_string())?;
                                    }
                                    if body["type"]=="request" {
                                        let method=body["method"].as_str().unwrap_or("");
                                        if matches!(method,"availability_status"|"availability_update"|"wake_device"|"native_run"|"native_tasks"|"native_catalog"|"native_stop"|"native_approval"){
                                            let response=match native(&owner,&c,&body).await {Ok(Some(v))=>v,Ok(None)=>continue,Err(e)=>json!({"type":"response","id":body["id"],"error":e})};
                                            write.send(packet(&c,response)?).await.map_err(|e|e.to_string())?;continue;
                                        }
                                    }
                                }
                                event(&owner,&c,value);
                            },
                            Some(Ok(Message::Close(frame)))=>return Err(frame.map(|f|f.reason.to_string()).unwrap_or_default()),
                            Some(Ok(_))=>{},_=>return Err("连接已断开".into())
                        }
                    },
                    outgoing=rx.recv()=>{let Some(outgoing)=outgoing else{return Err("stopped".into())};write.send(Message::Text(outgoing.into())).await.map_err(|e|e.to_string())?;}
                }}
            }.await;
            let reason = result.err().unwrap_or_default();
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
        let mut channels=vec!["desktop".to_string(),"mobile".to_string()];
        let hub=app.state::<crate::Hub>();
        if let Some(root)=hub.file.parent() {
            if let Ok(Some(raw))=crate::credentials::read(root,"device-controller:assisted-registry") {
                if let Ok(items)=serde_json::from_str::<Vec<String>>(&raw) {
                    channels.extend(items.into_iter().filter(|channel|channel.starts_with("assisted:")&&super::remote_channel(Some(channel.clone())).is_ok()).take(32));
                }
            }
        }
        for channel in channels {
            let Ok(s) = saved(&app, &channel) else {
                continue;
            };
            if s["revokePending"] == true { continue; }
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
