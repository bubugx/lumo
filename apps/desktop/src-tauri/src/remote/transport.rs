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
pub(super) struct Outgoing {
    pub text: String,
    pub grant: Option<super::access::Access>,
}
pub(super) fn saved(app: &AppHandle, channel: &str) -> Result<Value, String> {
    let hub = app.state::<crate::Hub>();
    let key = super::credential_key(channel);
    crate::credentials::read(hub.file.parent().ok_or("应用目录不可用")?, &key)?
        .map(|s| serde_json::from_str(&s).map_err(|_| "配对记录无效".into()))
        .transpose()
        .map(|v| v.unwrap_or(Value::Null))
}
fn trusted(app: &AppHandle, c: &Config) -> Option<Value> {
    saved(app, &c.channel).ok().filter(|s| {
        s["trusted"] == true
            && s["revokePending"] != true
            && s["room"] == c.room
            && s["key"].as_str() == c.key.as_deref()
    })
}
pub(super) fn screen_allowed(settings: &Value) -> bool {
    matches!(
        settings["scope"].as_str(),
        Some("screen" | "collaboration_screen")
    )
}
pub(super) fn screen_authorized(app: &AppHandle, c: &Config) -> bool {
    trusted(app, c).as_ref().is_some_and(screen_allowed)
}
fn effective_scope(settings: &Value, enabled: bool) -> &'static str {
    match (screen_allowed(settings), enabled) {
        (true, true) => "collaboration_screen",
        (true, false) => "screen",
        (false, true)
            if settings.get("scope").is_none() || settings["scope"] == "collaboration" =>
        {
            "collaboration"
        }
        _ => "approval",
    }
}
fn consent_scope(scope: &'static str, hello: &Value) -> &'static str {
    if scope == "collaboration_screen"
        && !hello["capabilities"].as_array().is_some_and(|capabilities| {
            capabilities.iter().any(|value| value == "collaboration_screen")
        })
    {
        return "collaboration";
    }
    scope
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_clients_keep_the_existing_conversation_scope_when_screen_control_is_added() {
        let legacy = json!({"capabilities":["snapshot_ack"]});
        let current = json!({"capabilities":["snapshot_ack","collaboration_screen"]});
        assert_eq!(
            consent_scope("collaboration_screen", &legacy),
            "collaboration"
        );
        assert_eq!(
            consent_scope("collaboration_screen", &current),
            "collaboration_screen"
        );
        assert_eq!(consent_scope("screen", &legacy), "screen");
        assert_eq!(consent_scope("approval", &legacy), "approval");
    }
}

async fn collaboration_access(app: &AppHandle) -> Option<super::access::Access> {
    app.state::<Relay>().0.lock().await.collaboration_access()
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
async fn native(
    app: &AppHandle, c: &Config, access: &super::access::Access,
    value: &Value, peer: tokio::sync::watch::Receiver<()>,
) -> Result<Option<Value>, String> {
    access.ensure_active()?;
    let method = value["method"].as_str().unwrap_or("");
    let screen = method.starts_with("remote_screen_");
    if !screen && !matches!(
        method,
        "desktop_ping"
            | "availability_status"
            | "availability_update"
            | "wake_device"
            | "native_upload_begin"
            | "native_upload_chunk"
            | "native_upload_finish"
            | "native_upload_remove"
            | "native_run"
            | "native_tasks"
            | "native_catalog"
            | "native_composer"
            | "native_models"
            | "native_session_read"
            | "native_assistant_work"
            | "native_run_status"
            | "native_resume"
            | "native_team_control"
            | "native_projects"
            | "native_project_create"
            | "native_stop"
            | "native_approval"
    ) {
        return Ok(None);
    }
    let grant = if screen {
        None
    } else {
        let settings = trusted(app, c).ok_or("请先在电脑端确认设备配对")?;
        if method == "desktop_ping" {
            None
        } else {
            let grant = collaboration_access(app)
                .await
                .ok_or("Lumo 远程连接已关闭")?;
            if effective_scope(&settings, true) == "approval" {
                return Err("当前设备未授权 Lumo 远程连接".into());
            }
            grant.ensure_active()?;
            Some(grant)
        }
    };
    let args = || value.get("args").cloned().unwrap_or(json!({}));
    let result = if screen {
        super::screen::dispatch(app.clone(), c.clone(), access.clone(), peer, value).await
    } else if method == "desktop_ping" {
        Ok(json!({"ok":true}))
    } else if method.starts_with("native_") {
        let mut params = args();
        if matches!(method, "native_projects" | "native_project_create") {
            if let Some(params) = params.as_object_mut() {
                params.remove("includePaths");
                params.remove("includePath");
            }
        }
        crate::remote_tasks::dispatch(app, &c.room, method, params).await
    } else {
        crate::remote_availability::dispatch(app, method, args()).await
    };
    if let Some(grant) = grant {
        grant.ensure_active()?;
    }
    Ok(Some(match result {
        Ok(result) => json!({"type":"response","id":value["id"],"result":result}),
        Err(error) => json!({"type":"response","id":value["id"],"error":error}),
    }))
}
pub async fn connect(app: AppHandle, access_id: Option<&str>, c: Config) -> Result<(), String> {
    let mut url = base(&c.server)?
        .join("/v1/relay")
        .map_err(|e| e.to_string())?;
    let scheme = if url.scheme() == "https" { "wss" } else { "ws" };
    url.set_scheme(scheme).map_err(|_| "连接地址无效")?;
    let (tx, mut rx) = mpsc::channel::<Outgoing>(32);
    let relay = app.state::<Relay>();
    let mut state = relay.0.lock().await;
    let access = state.connection_access(access_id)?;
    state.stop_channel(&c.channel).await;
    let name = c.channel.clone();
    let owner = app.clone();
    let job = tokio::spawn(async move {
        let mut attempt = 0u32;
        let mut peer_epoch = 0u64;
        // Accepted work finishes even if its controller disconnects. Fence
        // replies after a disconnect, while tolerating repeated presence.
        let mut requests = tokio::task::JoinSet::<(u64, bool, Value)>::new();
        while access.active() {
            peer_epoch = peer_epoch.wrapping_add(1);
            let started = Instant::now();
            let result:Result<(),String>=async {
                let (socket,_)=tokio::time::timeout(Duration::from_secs(15),tokio_tungstenite::connect_async(url.as_str())).await.map_err(|_|"连接中继超时".to_string())?.map_err(|e|e.to_string())?;
                access.ensure_active()?;
                let (sink,mut read)=socket.split();
                let (write,writing)=crate::relay_io::writer(sink);tokio::pin!(writing);
                write.set_epoch(peer_epoch);
                transmit(&write,Message::Text(json!({"type":"auth","role":"desktop","room":c.room,"token":c.token}).to_string().into()))?;
                let mut tick=tokio::time::interval(Duration::from_secs(10));tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
                let authenticated_by=tokio::time::Instant::now()+Duration::from_secs(15);
                let mut last=Instant::now();let mut ready=false;let mut authenticated_peer=false;let mut seen=super::replay::ReplayWindow::default();
                let mut peer = tokio::sync::watch::channel(()).0;
                loop {tokio::select! {
                    _=access.closed()=>return Err("stopped".into()),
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
                        access.ensure_active()?;
                        let elapsed=last.elapsed().as_millis();
                        if elapsed>if ready{45_000}else{15_000}{return Err("连接心跳超时，正在恢复".into());}
                        transmit(&write,Message::Text(json!({"type":"ping"}).to_string().into()))?;
                        if authenticated_peer && collaboration_access(&owner).await.is_some() && trusted(&owner,&c).as_ref().is_some_and(|settings| effective_scope(settings,true) != "approval") {
                            transmit_peer(&write,packet(&c,json!({"type":"host_status","availability":owner.state::<crate::remote_availability::Availability>().status()}))?)?;
                        }
                    },
                    incoming=read.next()=>{
                        access.ensure_active()?;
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
                                    peer = tokio::sync::watch::channel(()).0;
                                    access.screen.disconnect(&owner, &c);
                                }
                                if value["type"]=="packet" && c.key.is_some(){
                                    let nonce=value["payload"]["nonce"].as_str().unwrap_or("").to_owned();
                                    let Ok((body,time))=super::crypto::decrypt_timed(c.key.as_deref().unwrap(),&c.room,&value["payload"])else{continue};
                                    if !seen.accept(nonce,time,crate::host_store::now())? {continue;}
                                    if body["type"]=="hello" {
                                        if let Some(settings)=trusted(&owner,&c) {
                                            authenticated_peer=true;
                                            let scope=effective_scope(&settings,collaboration_access(&owner).await.is_some());
                                            let consent=json!({"type":"consent","allowed":true,"scope":consent_scope(scope,&body)});
                                            transmit_peer(&write,packet(&c,consent)?)?;
                                            if matches!(scope,"collaboration"|"collaboration_screen") {
                                                transmit_peer(&write,packet(&c,json!({"type":"host_status","availability":owner.state::<crate::remote_availability::Availability>().status()}))?)?;
                                            }
                                        }
                                    }
                                    if body["type"]=="request" {
                                        let method=body["method"].as_str().unwrap_or("");
                                        if method=="desktop_ping" {
                                            let response=match native(&owner,&c,&access,&body,peer.subscribe()).await {Ok(Some(v))=>v,Ok(None)=>continue,Err(e)=>json!({"type":"response","id":body["id"],"error":e})};
                                            transmit_peer(&write,packet(&c,response)?)?;continue;
                                        }
                                        if method.starts_with("remote_screen_") || matches!(method,"availability_status"|"availability_update"|"wake_device"|"native_upload_begin"|"native_upload_chunk"|"native_upload_finish"|"native_upload_remove"|"native_run"|"native_tasks"|"native_catalog"|"native_composer"|"native_models"|"native_session_read"|"native_assistant_work"|"native_run_status"|"native_resume"|"native_team_control"|"native_projects"|"native_project_create"|"native_stop"|"native_approval"){
                                            if requests.len()>=16 {
                                                write.peer(packet(&c,json!({"type":"response","id":body["id"],"error":"电脑正在处理较多请求，请稍后核对原操作"}))?,false)?;
                                            } else {
                                                let app=owner.clone();let config=c.clone();let access=access.clone();let request_epoch=peer_epoch;
                                                let peer = peer.subscribe();
                                                let screen = method.starts_with("remote_screen_");
                                                requests.spawn(async move {
                                                    let response=match native(&app,&config,&access,&body,peer).await {
                                                        Ok(Some(v))=>v,
                                                        Ok(None)=>json!({"type":"response","id":body["id"],"error":"不支持的远程操作"}),
                                                        Err(e)=>json!({"type":"response","id":body["id"],"error":e}),
                                                    };(request_epoch,screen,response)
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
                        access.ensure_active()?;
                        if let Some(Ok((request_epoch,screen,mut response)))=completed {
                            if request_epoch==peer_epoch {
                                if let Some(settings)=trusted(&owner,&c) {
                                    if screen && !screen_allowed(&settings) && response.get("result").is_some() {
                                        response=json!({"type":"response","id":response["id"],"error":super::screen::UNAUTHORIZED});
                                    }
                                    write.send(packet(&c,response)?,false,Some(request_epoch))?;
                                }
                            }
                        }
                    },
                    outgoing=rx.recv()=>{
                        access.ensure_active()?;
                        let Some(outgoing)=outgoing else{return Err("stopped".into())};
                        if outgoing.grant.as_ref().is_none_or(super::access::Access::active) {
                            write.send(Message::Text(outgoing.text.into()),false,Some(peer_epoch))?;
                        }
                    }
                }}
            }.await;
            access.screen.disconnect(&owner, &c);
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
            if permanent || !access.active() {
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
    state.connections.insert(name, (tx, job));
    Ok(())
}
