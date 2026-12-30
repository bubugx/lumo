use futures_util::StreamExt;
use serde_json::{json, Value};
use tokio::sync::mpsc;
use crate::{remote_pairing::{self, base}, worker_host::{Host, Services}};
#[cfg(feature = "desktop")]
use super::{access::Access, AppHandle, Emitter, Relay};
#[cfg(not(feature = "desktop"))]
use super::Access;
use std::time::{Duration, Instant};
#[cfg(feature = "desktop")]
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
    pub grant: Option<Access>,
}
pub(super) fn saved(app: &Host, channel: &str) -> Result<Value, String> {
    let file = app.workspace_file();
    let key = remote_pairing::credential_key(channel);
    crate::credentials::read(file.parent().ok_or("应用目录不可用")?, &key)?
        .map(|s| serde_json::from_str(&s).map_err(|_| "配对记录无效".into()))
        .transpose()
        .map(|v| v.unwrap_or(Value::Null))
}
fn trusted(app: &Host, c: &Config) -> Option<Value> {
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
#[cfg(feature = "desktop")]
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

#[cfg(feature = "desktop")]
async fn collaboration_access(app: &Host) -> Option<Access> {
    app.state::<Relay>().0.lock().await.collaboration_access()
}
#[cfg(feature = "desktop")]
fn event(app: &Host, c: &Config, mut v: Value) {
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
#[cfg(feature = "desktop")]
async fn native(
    app: &Host, c: &Config, access: &Access,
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
            | "native_team_workspace"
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
    } else if method == "native_team_workspace" {
        let grant = grant.as_ref().ok_or("Lumo 远程连接已关闭")?;
        crate::team_collaboration::remote::dispatch(app, &c.room, &grant.info.id, args()).await
    } else if method.starts_with("native_") {
        let mut params = args();
        if matches!(method, "native_projects" | "native_project_create") {
            if let Some(params) = params.as_object_mut() {
                params.remove("includePaths");
                params.remove("includePath");
            }
        }
        crate::remote_tasks::dispatch(
            app, crate::remote_tasks::Caller::Paired(c.room.clone()), method, params,
        ).await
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
#[cfg(feature = "desktop")]
pub async fn connect(app: AppHandle, access_id: Option<&str>, c: Config) -> Result<(), String> {
    let relay = app.state::<Relay>();
    let mut state = relay.0.lock().await;
    let access = state.connection_access(access_id)?;
    state.stop_channel(&c.channel).await;
    let name = c.channel.clone();
    let (tx, job) = start(app.clone(), access, c)?;
    state.connections.insert(name, (tx, job));
    Ok(())
}

pub(super) fn start(owner: Host, access: Access, c: Config) -> Result<(mpsc::Sender<Outgoing>, tokio::task::JoinHandle<()>), String> {
    let mut url = base(&c.server)?.join("/v1/relay").map_err(|e| e.to_string())?;
    let scheme = if url.scheme() == "https" { "wss" } else { "ws" };
    url.set_scheme(scheme).map_err(|_| "连接地址无效")?;
    let (tx, mut rx) = mpsc::channel::<Outgoing>(32);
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
                let mut last=Instant::now();let mut ready=false;let mut authenticated_peer=false;
                #[cfg(not(feature = "desktop"))]
                let mut waiting_hello=false;let mut seen=super::replay::ReplayWindow::default();
                #[cfg(feature = "desktop")]
                let mut peer = tokio::sync::watch::channel(()).0;
                #[cfg(not(feature = "desktop"))]
                let mut cursor = None;
                #[cfg(not(feature = "desktop"))]
                let view = std::sync::Arc::new(tokio::sync::Mutex::new(super::workbench::View::default()));
                let mut updates = tokio::time::interval(Duration::from_millis(650));
                updates.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
                loop {tokio::select! {
                    _=access.closed()=>return Err("stopped".into()),
                    _=tokio::time::sleep_until(authenticated_by),if !ready=>{
                        return Err("authentication timeout".into());
                    },
                    result = &mut writing => {
                        if result.as_ref().is_err_and(|error| error==crate::relay_io::WRITE_TIMEOUT) {
                            owner.diagnostics().outcome("remote_relay_write_stall",write.write_started(),false);
                        }
                        return result;
                    },
                    _=updates.tick(),if cfg!(not(feature = "desktop"))=>{
                        #[cfg(not(feature = "desktop"))]
                        if collaboration_enabled(&owner).await && trusted(&owner,&c).as_ref().is_some_and(collaboration_pairing) {
                            if waiting_hello && !authenticated_peer {
                                authenticated_peer = true;
                                transmit_peer(&write,packet(&c,json!({"type":"consent","allowed":true,"scope":"collaboration"}))?)?;
                            }
                            if !authenticated_peer { continue; }
                            let head = owner.store().head()?;
                            if Some(head) != cursor {
                                cursor = Some(head);
                                let selection = view.lock().await.selected.clone();
                                let result = super::workbench::snapshot(&owner, selection.as_deref(), None).await?;
                                transmit_peer(&write,packet(&c,json!({"type":"snapshot","result":result}))?)?;
                            }
                        }
                    },
                    _=tick.tick()=>{
                        access.ensure_active()?;
                        #[cfg(not(feature = "desktop"))]
                        if !authenticated_peer && !owner.remote.invitation_active(&c.channel).await
                            && trusted(&owner, &c).is_none() { return Err("stopped".into()); }
                        let elapsed=last.elapsed().as_millis();
                        if elapsed>if ready{45_000}else{15_000}{return Err("连接心跳超时，正在恢复".into());}
                        transmit(&write,Message::Text(json!({"type":"ping"}).to_string().into()))?;
                        if authenticated_peer && collaboration_enabled(&owner).await && trusted(&owner,&c).as_ref().is_some_and(|settings| effective_scope(settings,true) != "approval") {
                            transmit_peer(&write,packet(&c,json!({"type":"host_status","availability":availability(&owner).await}))?)?;
                        }
                    },
                    incoming=read.next()=>{
                        access.ensure_active()?;
                        match incoming {
                            Some(Ok(Message::Ping(p)))=>{last=Instant::now();transmit(&write,Message::Pong(p))?;},
                            Some(Ok(Message::Pong(_)))=>{last=Instant::now();},
                            Some(Ok(Message::Text(text)))=>{
                                last=Instant::now();let Ok(value)=serde_json::from_str::<Value>(&text)else{continue};
                                if value["type"]=="ready" {ready=true;attempt=0;owner.diagnostics().outcome("remote_relay_connected",started,true);}
                                // Presence can be repeated by Redis refresh. Only an
                                // actual disconnect invalidates this peer's requests.
                                if value["type"]=="peer_disconnected" {
                                    authenticated_peer=false;
                                    #[cfg(not(feature = "desktop"))]
                                    { waiting_hello=false; cursor=None; }
                                    peer_epoch=peer_epoch.wrapping_add(1);write.set_epoch(peer_epoch);
                                    #[cfg(feature = "desktop")]
                                    { peer = tokio::sync::watch::channel(()).0; }
                                    #[cfg(feature = "desktop")]
                                    access.screen.disconnect(&owner, &c);
                                }
                                if value["type"]=="packet" && c.key.is_some(){
                                    let nonce=value["payload"]["nonce"].as_str().unwrap_or("").to_owned();
                                    let Ok((body,time))=super::crypto::decrypt_timed(c.key.as_deref().unwrap(),&c.room,&value["payload"])else{continue};
                                    if !seen.accept(nonce,time,crate::host_store::now())? {continue;}
                                    if body["type"]=="hello" {
                                        #[cfg(not(feature = "desktop"))]
                                        {
                                            waiting_hello=true;
                                            owner.remote.hello(&c.channel, body["name"].as_str().unwrap_or("Client")).await;
                                        }
                                        if let Some(settings)=trusted(&owner,&c) {
                                            authenticated_peer=true;
                                            #[cfg(feature = "desktop")]
                                            let scope=effective_scope(&settings,collaboration_enabled(&owner).await);
                                            #[cfg(not(feature = "desktop"))]
                                            let scope=if collaboration_pairing(&settings) && collaboration_enabled(&owner).await {"collaboration"} else {"approval"};
                                            let consent=json!({"type":"consent","allowed":true,"scope":consent_scope(scope,&body)});
                                            transmit_peer(&write,packet(&c,consent)?)?;
                                            #[cfg(not(feature = "desktop"))]
                                            if scope == "collaboration" {
                                                cursor = Some(owner.store().head()?);
                                                let result = super::workbench::snapshot(&owner, None, None).await?;
                                                transmit_peer(&write,packet(&c,json!({"type":"snapshot","result":result}))?)?;
                                            }
                                            if matches!(scope,"collaboration"|"collaboration_screen") {
                                                transmit_peer(&write,packet(&c,json!({"type":"host_status","availability":availability(&owner).await}))?)?;
                                            }
                                        }
                                    }
                                    if body["type"]=="request" {
                                        #[cfg(not(feature = "desktop"))]
                                        if !authenticated_peer { continue; }
                                        let method=body["method"].as_str().unwrap_or("");
                                        #[cfg(feature = "desktop")]
                                        if method == "native_team_workspace" && !authenticated_peer { continue; }
                                        if method=="desktop_ping" {
                                            #[cfg(feature = "desktop")]
                                            let result = native(&owner,&c,&access,&body,peer.subscribe()).await;
                                            #[cfg(not(feature = "desktop"))]
                                            let result = native_server(&owner,&c,&access,&body,view.clone()).await;
                                            let response=match result {Ok(Some(v))=>v,Ok(None)=>continue,Err(e)=>json!({"type":"response","id":body["id"],"error":e})};
                                            transmit_peer(&write,packet(&c,response)?)?;continue;
                                        }
                                        if cfg!(not(feature = "desktop")) || method.starts_with("remote_screen_") || matches!(method,"availability_status"|"availability_update"|"wake_device"|"native_upload_begin"|"native_upload_chunk"|"native_upload_finish"|"native_upload_remove"|"native_run"|"native_tasks"|"native_catalog"|"native_composer"|"native_models"|"native_session_read"|"native_assistant_work"|"native_run_status"|"native_resume"|"native_team_control"|"native_team_workspace"|"native_projects"|"native_project_create"|"native_stop"|"native_approval"){
                                            if requests.len()>=16 {
                                                write.peer(packet(&c,json!({"type":"response","id":body["id"],"error":"电脑正在处理较多请求，请稍后核对原操作"}))?,false)?;
                                            } else {
                                                let app=owner.clone();let config=c.clone();let access=access.clone();let request_epoch=peer_epoch;
                                                #[cfg(feature = "desktop")]
                                                let peer = peer.subscribe();
                                                #[cfg(not(feature = "desktop"))]
                                                let view = view.clone();
                                                let screen = method.starts_with("remote_screen_");
                                                requests.spawn(async move {
                                                    #[cfg(feature = "desktop")]
                                                    let result = native(&app,&config,&access,&body,peer).await;
                                                    #[cfg(not(feature = "desktop"))]
                                                    let result = native_server(&app,&config,&access,&body,view).await;
                                                    let response=match result {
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
                        if let Some(Ok((request_epoch,_screen,response)))=completed {
                            if request_epoch==peer_epoch {
                                if let Some(settings)=trusted(&owner,&c) {
                                    #[cfg(not(feature = "desktop"))]
                                    if !collaboration_pairing(&settings) || !owner.remote_enabled() { continue; }
                                    #[cfg(feature = "desktop")]
                                    let response = if _screen && !screen_allowed(&settings) && response.get("result").is_some() {
                                        json!({"type":"response","id":response["id"],"error":super::screen::UNAUTHORIZED})
                                    } else { response };
                                    write.send(packet(&c,response)?,false,Some(request_epoch))?;
                                }
                            }
                        }
                    },
                    outgoing=rx.recv()=>{
                        access.ensure_active()?;
                        let Some(outgoing)=outgoing else{return Err("stopped".into())};
                        if outgoing.grant.as_ref().is_none_or(Access::active) {
                            write.send(Message::Text(outgoing.text.into()),false,Some(peer_epoch))?;
                        }
                    }
                }}
            }.await;
            #[cfg(feature = "desktop")]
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
            owner.diagnostics()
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
    Ok((tx, job))
}


#[cfg(feature = "desktop")]
async fn availability(owner: &Host) -> Value {
    json!(owner.state::<crate::remote_availability::Availability>().status())
}

#[cfg(feature = "desktop")]
async fn collaboration_enabled(owner: &Host) -> bool {
    collaboration_access(owner).await.is_some()
}

#[cfg(not(feature = "desktop"))]
async fn collaboration_enabled(owner: &Host) -> bool {
    owner.remote_enabled()
}

#[cfg(not(feature = "desktop"))]
async fn availability(owner: &Host) -> Value {
    super::workbench::availability(owner).await
}

#[cfg(not(feature = "desktop"))]
fn event(_app: &Host, _c: &Config, _value: Value) {}

#[cfg(not(feature = "desktop"))]
fn collaboration_pairing(settings: &Value) -> bool {
    settings.get("scope").is_none() || matches!(settings["scope"].as_str(), Some("collaboration" | "collaboration_screen"))
}

#[cfg(not(feature = "desktop"))]
async fn native_server(
    app: &Host, c: &Config, access: &Access, value: &Value,
    view: std::sync::Arc<tokio::sync::Mutex<super::workbench::View>>,
) -> Result<Option<Value>, String> {
    access.ensure_active()?;
    let settings = trusted(app, c).ok_or("请先在 Host 确认设备配对")?;
    let method = value["method"].as_str().unwrap_or("");
    let result = if method == "desktop_ping" {
        Ok(json!({"ok":true}))
    } else {
        if !app.remote_enabled() || !collaboration_pairing(&settings) {
            return Err("当前设备未授权 Lumo 远程连接".into());
        }
        let mut args = value.get("args").cloned().unwrap_or_else(|| json!({}));
        if method.starts_with("native_") {
            if let Some(params) = args.as_object_mut() {
                params.remove("includePaths");
                params.remove("includePath");
            }
            crate::remote_tasks::dispatch(app, crate::remote_tasks::Caller::Paired(c.room.clone()), method, args).await
        } else {
            super::workbench::dispatch(app, &c.room, method, args, view).await
        }
    };
    access.ensure_active()?;
    Ok(Some(match result {
        Ok(result) => json!({"type":"response","id":value["id"],"result":result}),
        Err(error) => json!({"type":"response","id":value["id"],"error":error}),
    }))
}
