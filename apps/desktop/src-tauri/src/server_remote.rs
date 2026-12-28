//! Native owner of relay pairings for a standalone Host.
#[path = "remote/crypto.rs"]
mod crypto;
#[path = "remote/replay.rs"]
mod replay;
#[path = "remote/transport.rs"]
mod transport;
#[path = "server_workbench.rs"]
pub(crate) mod workbench;

use crate::{credentials, host_store::now, remote_pairing as pairing, worker_host::Host};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::{Path, PathBuf},
};
use tokio::{
    sync::{mpsc, watch, Mutex},
    task::JoinHandle,
};

#[derive(Clone)]
struct Access(watch::Sender<bool>);
impl Access {
    fn new() -> Self {
        Self(watch::channel(false).0)
    }
    fn active(&self) -> bool {
        !*self.0.borrow()
    }
    fn ensure_active(&self) -> Result<(), String> {
        self.active()
            .then_some(())
            .ok_or_else(|| "远程连接已结束".into())
    }
    async fn closed(&self) {
        let _ = self.0.subscribe().wait_for(|value| *value).await;
    }
}

const INDEX: &str = "device-controller:incoming-pairings";

struct Connection {
    access: Access,
    _outgoing: mpsc::Sender<transport::Outgoing>,
    job: JoinHandle<()>,
}

#[derive(Default)]
struct State {
    connections: BTreeMap<String, Connection>,
    invitations: BTreeMap<String, (Value, Option<String>)>,
}

pub(crate) struct Relay {
    root: PathBuf,
    state: Mutex<State>,
}

impl Relay {
    pub(crate) fn new(root: &Path) -> Self {
        Self {
            root: root.to_owned(),
            state: Default::default(),
        }
    }

    fn indexed(&self) -> Result<BTreeSet<String>, String> {
        let value = credentials::read(&self.root, INDEX)?.unwrap_or_else(|| "[]".into());
        let channels: BTreeSet<String> =
            serde_json::from_str(&value).map_err(|_| "配对设备索引无效")?;
        if channels.iter().any(|channel| {
            !channel.contains(':')
                || !["desktop", "mobile"]
                    .into_iter()
                    .any(|kind| pairing::device_channel(channel, kind))
        }) {
            return Err("配对设备索引无效".into());
        }
        Ok(channels)
    }

    fn remember(&self, channel: &str, settings: &Value) -> Result<(), String> {
        let mut channels = self.indexed()?;
        channels.insert(channel.into());
        let channels = serde_json::to_string(&channels).map_err(|error| error.to_string())?;
        credentials::write(&self.root, INDEX, Some(&channels))?;
        credentials::write(
            &self.root,
            &pairing::credential_key(channel),
            Some(&settings.to_string()),
        )
    }

    pub(crate) async fn restore(&self, owner: Host) -> Result<(), String> {
        let mut state = self.state.lock().await;
        let channels = self
            .indexed()?
            .into_iter()
            .chain(["mobile".into(), "desktop".into()]);
        for channel in channels {
            let settings = match transport::saved(&owner, &channel) {
                Ok(settings) => settings,
                Err(error) => {
                    eprintln!("无法读取远程配对：{error}");
                    continue;
                }
            };
            if settings["trusted"] == true && settings["revokePending"] != true {
                if let Err(error) = state.connect(owner.clone(), channel, &settings) {
                    eprintln!("无法恢复远程配对：{error}");
                }
            }
        }
        Ok(())
    }

    pub(crate) fn enabled(&self) -> bool {
        pairing::restore_collaboration(&self.root)
    }

    pub(crate) async fn invitation_active(&self, channel: &str) -> bool {
        self.state
            .lock()
            .await
            .invitations
            .get(channel)
            .is_some_and(|(settings, _)| {
                settings["expires"]
                    .as_u64()
                    .is_some_and(|time| time > now())
            })
    }

    pub(crate) async fn hello(&self, channel: &str, name: &str) {
        if let Some((invitation, peer)) = self.state.lock().await.invitations.get_mut(channel) {
            if invitation["expires"]
                .as_u64()
                .is_some_and(|time| time > now())
            {
                *peer = Some(
                    name.chars()
                        .filter(|ch| !ch.is_control())
                        .take(100)
                        .collect(),
                );
            }
        }
    }

    pub(crate) async fn rpc(
        &self,
        owner: Host,
        method: &str,
        args: Value,
    ) -> Result<Value, String> {
        match method {
            "pair.create" => {
                use ring::rand::{SecureRandom, SystemRandom};
                let kind = args["kind"].as_str().unwrap_or("mobile");
                if !matches!(kind, "mobile" | "desktop") {
                    return Err("连接类型无效".into());
                }
                let server = pairing::base(
                    args["server"]
                        .as_str()
                        .unwrap_or_else(|| pairing::configured_service()),
                )?;
                let relay = server
                    .join("/v1/pairings")
                    .map_err(|error| error.to_string())?;
                let mut settings: Value = crate::network::client(&relay)?
                    .post(relay)
                    .timeout(std::time::Duration::from_secs(15))
                    .send()
                    .await
                    .map_err(|error| error.to_string())?
                    .error_for_status()
                    .map_err(|error| error.to_string())?
                    .json()
                    .await
                    .map_err(|error| error.to_string())?;
                if !settings.is_object() {
                    return Err("配对服务响应无效".into());
                }
                let id = format!("{kind}:{}", uuid::Uuid::new_v4());
                let mut secret = [0; 32];
                SystemRandom::new()
                    .fill(&mut secret)
                    .map_err(|_| "无法生成配对密钥")?;
                settings["server"] = json!(server.as_str().trim_end_matches('/'));
                settings["key"] = json!(STANDARD.encode(secret));
                settings["scope"] = json!("collaboration");
                settings["expires"] = json!(now() + 300_000);
                let mut link =
                    reqwest::Url::parse("lumo://pair").map_err(|error| error.to_string())?;
                for (query, field) in [
                    ("server", "server"),
                    ("room", "room"),
                    ("token", "mobileToken"),
                    ("key", "key"),
                ] {
                    link.query_pairs_mut()
                        .append_pair(query, settings[field].as_str().ok_or("配对服务响应无效")?);
                }
                let code = format!(
                    "LUMO1.{}",
                    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(link.as_str())
                );
                let expires = settings["expires"].clone();
                let mut state = self.state.lock().await;
                state.prune();
                state.connect(owner, id.clone(), &settings)?;
                state.invitations.insert(id.clone(), (settings, None));
                Ok(json!({"id":id,"link":link.as_str(),"code":code,"expires":expires}))
            }
            "pair.list" => {
                let mut state = self.state.lock().await;
                state.prune();
                let mut devices: Vec<_> = state.invitations.iter().map(|(id, (settings, name))|
                    json!({"id":id,"name":name,"status":"pending","expires":settings["expires"]})
                ).collect();
                for id in self
                    .indexed()?
                    .into_iter()
                    .chain(["mobile".into(), "desktop".into()])
                {
                    let settings = transport::saved(&owner, &id)?;
                    if settings["trusted"] == true && settings["revokePending"] != true {
                        devices
                            .push(json!({"id":id,"name":settings["peerName"],"status":"trusted"}));
                    }
                }
                Ok(json!({"devices":devices,"enabled":self.enabled()}))
            }
            "pair.approve" => {
                let id = pairing::remote_channel(args["id"].as_str().map(str::to_owned))?;
                let mut state = self.state.lock().await;
                state.prune();
                let (settings, name) = state.invitations.get(&id).ok_or("配对邀请已失效")?;
                let mut settings = settings.clone();
                settings["peerName"] = json!(name.as_deref().ok_or("请先用客户端打开配对链接")?);
                settings["trusted"] = json!(true);
                settings["expires"] = json!(0);
                self.remember(&id, &settings)?;
                credentials::write(&self.root, pairing::PREFERENCE, Some(pairing::ENABLED))?;
                state.invitations.remove(&id);
                // The original relay job will see the trusted credential on
                // the next hello or heartbeat, without replacing the socket.
                Ok(json!({"ok":true}))
            }
            "pair.revoke" => {
                let id = pairing::remote_channel(args["id"].as_str().map(str::to_owned))?;
                let mut state = self.state.lock().await;
                let settings = state
                    .invitations
                    .remove(&id)
                    .map(|item| item.0)
                    .unwrap_or(transport::saved(&owner, &id)?);
                credentials::write(&self.root, &pairing::credential_key(&id), None)?;
                let mut channels = self.indexed()?;
                if channels.remove(&id) {
                    let value =
                        serde_json::to_string(&channels).map_err(|error| error.to_string())?;
                    credentials::write(&self.root, INDEX, Some(&value))?;
                }
                state.stop(&id);
                drop(state);
                if let (Some(server), Some(room), Some(token)) = (
                    settings["server"].as_str(),
                    settings["room"].as_str(),
                    settings["desktopToken"].as_str(),
                ) {
                    let mut url = pairing::base(server)?;
                    url.path_segments_mut()
                        .map_err(|_| "配对服务地址无效")?
                        .clear()
                        .extend(["v1", "pairings", room]);
                    crate::network::client(&url)?
                        .delete(url)
                        .bearer_auth(token)
                        .timeout(std::time::Duration::from_secs(10))
                        .send()
                        .await
                        .map_err(|error| error.to_string())?
                        .error_for_status()
                        .map_err(|error| error.to_string())?;
                }
                Ok(json!({"ok":true}))
            }
            _ => Err("配对操作不存在".into()),
        }
    }
}

impl State {
    fn connect(&mut self, owner: Host, channel: String, settings: &Value) -> Result<(), String> {
        let field = |name: &str| {
            settings[name]
                .as_str()
                .filter(|value| !value.is_empty())
                .map(str::to_owned)
                .ok_or_else(|| "配对记录无效".to_owned())
        };
        let config = transport::Config {
            server: field("server")?,
            room: field("room")?,
            token: field("desktopToken")?,
            key: Some(field("key")?),
            channel: channel.clone(),
            connection_id: uuid::Uuid::new_v4().to_string(),
        };
        let access = Access::new();
        let (outgoing, job) = transport::start(owner, access.clone(), config)?;
        self.stop(&channel);
        self.connections.insert(
            channel,
            Connection {
                access,
                _outgoing: outgoing,
                job,
            },
        );
        Ok(())
    }

    fn stop(&mut self, channel: &str) {
        if let Some(connection) = self.connections.remove(channel) {
            connection.access.0.send_replace(true);
            connection.job.abort();
        }
    }

    fn prune(&mut self) {
        let expired: Vec<_> = self
            .invitations
            .iter()
            .filter(|(_, (settings, _))| {
                settings["expires"]
                    .as_u64()
                    .is_none_or(|time| time <= now())
            })
            .map(|(channel, _)| channel.clone())
            .collect();
        for channel in expired {
            self.invitations.remove(&channel);
            self.stop(&channel);
        }
    }
}
