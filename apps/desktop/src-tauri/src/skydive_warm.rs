use super::{launch_context_mode, Connection, LaunchMode};
use crate::{types::RunRequest, Hub};
use serde_json::json;
use std::{
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{AppHandle, Manager, Webview};
use tokio::sync::watch;

const LIFETIME: Duration = Duration::from_secs(30);
const HANDSHAKE: Duration = Duration::from_secs(8);
const BORROW_WAIT: Duration = Duration::from_millis(350);

struct Slot {
    session: String,
    changed: watch::Sender<bool>,
    connection: Option<Arc<Connection>>,
}

static SLOT: Mutex<Option<Slot>> = Mutex::new(None);

pub(crate) fn close_all() {
    SLOT.lock().unwrap().take();
}

impl Drop for Slot {
    fn drop(&mut self) {
        if let Some(connection) = self.connection.take() {
            connection.close();
        }
    }
}

pub(super) fn pending(session: &str) -> bool {
    SLOT.lock()
        .unwrap()
        .as_ref()
        .is_some_and(|slot| slot.session == session)
}

pub(super) fn identity(req: &RunRequest, path: &str, key: Option<&str>, config: &str) -> String {
    // These fields determine the Codex app-server process and its model gateway.
    // Thread instructions, sandbox and tool bindings are supplied only on the real turn.
    crate::host_store::fingerprint(&json!([
        req.session_id,
        req.agent,
        req.cwd,
        req.state_root,
        req.profile,
        req.native_model,
        req.reasoning_effort,
        path,
        key,
        config,
        crate::provider_connections::generation(&req.agent.id, req.agent.instance_id.as_deref()),
    ]))
}

fn release(session: &str) {
    let mut slot = SLOT.lock().unwrap();
    if slot.as_ref().is_some_and(|slot| slot.session == session) {
        slot.take();
    }
}

pub(super) async fn take(session: &str, identity: Option<&str>) -> Option<Arc<Connection>> {
    let identity = identity?;
    let mut ready = {
        let slot = SLOT.lock().unwrap();
        slot.as_ref()
            .filter(|slot| slot.session == session)?
            .changed
            .subscribe()
    };
    if tokio::time::timeout(BORROW_WAIT, ready.wait_for(|ready| *ready))
        .await
        .is_err()
    {
        release(session);
        return None;
    }
    let mut slot = SLOT.lock().unwrap();
    if slot.as_ref()?.session != session {
        return None;
    }
    let mut entry = slot.take()?;
    let connection = entry.connection.as_ref()?;
    if !connection.alive()
        || connection.warm_identity.as_deref() != Some(identity)
        || crate::provider_connections::generation(
            &connection.agent_id,
            connection.instance_id.as_deref(),
        ) != connection.account_generation
    {
        return None;
    }
    entry.connection.take()
}

fn main_only(view: &Webview, session: &str) -> Result<(), String> {
    if view.label() != "main"
        || view.window().label() != "main"
        || uuid::Uuid::parse_str(session).is_err()
    {
        return Err("Skydive 预热请求无效".into());
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn skydive_release_prewarm(view: Webview, session_id: String) -> Result<(), String> {
    main_only(&view, &session_id)?;
    release(&session_id);
    Ok(())
}

#[tauri::command]
pub(crate) async fn skydive_prewarm(
    app: AppHandle,
    view: Webview,
    session_id: String,
    agent_id: String,
    profile_id: Option<String>,
    provider_instance_id: Option<String>,
    native_model: Option<String>,
    reasoning_effort: Option<String>,
) -> Result<bool, String> {
    main_only(&view, &session_id)?;
    if !cfg!(target_os = "macos") {
        return Ok(false);
    }
    let (changed, mut cancelled) = watch::channel(false);
    {
        let mut slot = SLOT.lock().unwrap();
        if slot.as_ref().is_some_and(|slot| slot.session == session_id) {
            return Ok(false);
        }
        *slot = Some(Slot {
            session: session_id.clone(),
            changed,
            connection: None,
        });
    }
    let expires = session_id.clone();
    tokio::spawn(async move {
        tokio::time::sleep(LIFETIME).await;
        release(&expires);
    });

    let result = async {
        let hub = app.state::<Hub>();
        let root = hub.file.parent().ok_or("应用目录不可用")?;
        if crate::computer_tools::skydive::require_voice(&hub.file).is_err() { return Ok(None); }
        let snapshot = crate::host_snapshot::load_compact(&hub.file, &hub.host)?;
        let find = |list: &str, id: &str| snapshot[list].as_array().into_iter().flatten().find(|item| item["id"] == id).cloned();
        let mut agent: crate::types::Agent = serde_json::from_value(find("agents", &agent_id).ok_or("Agent 配置已被移除")?)
            .map_err(|_| "Agent 配置格式无效")?;
        if agent.protocol != "codex" { return Ok(None); }
        agent.instance_id = provider_instance_id;
        if let Some(instance) = &agent.instance_id {
            if agent.id != "codex" || find("providerInstances", instance).is_none_or(|entry| entry["agentId"] != agent.id) {
                return Err("Skydive 账号配置已被移除".into());
            }
        }
        let profile: Option<crate::types::Profile> = profile_id.filter(|id| !id.is_empty()).map(|id| {
            serde_json::from_value(find("profiles", &id).ok_or("模型配置已被移除")?).map_err(|_| "模型配置格式无效")
        }).transpose()?;
        hub.installations.assert_cli_available(&agent.id)?;
        if agent.instance_id.is_some() && crate::provider_accounts::login_in_progress(&hub.terminals, &agent)? {
            return Ok(None);
        }
        let path = crate::cli_install::managed_path(root, &hub.path);
        let path = crate::prepare_agent_launch(&mut agent, &path).await?;
        let cwd = crate::managed_directory(&hub, "chats", &session_id)?;
        let mut request: RunRequest = serde_json::from_value(json!({
            "runId":uuid::Uuid::new_v4(),"sessionId":session_id,"agent":agent,"cwd":cwd,
            "prompt":"","profile":profile,"nativeModel":native_model,"reasoningEffort":reasoning_effort,
        })).map_err(|e| e.to_string())?;
        let key = request.profile.as_mut().map(|profile| crate::storage::load_model_credentials(root, profile)).transpose()?;
        request.state_root = Some(root.join("agent-state").to_string_lossy().into());
        let process = launch_context_mode(request, key, path, Arc::new(|_| {}), super::LaunchServices { app: Some(app.clone()), diagnostics: None }, false, None, LaunchMode::Prewarm).await?;
        let initialized = tokio::select! {
            value = tokio::time::timeout(HANDSHAKE, process.initialize_codex()) =>
                value.map_err(|_| "Codex 连接预热超时".to_string()).and_then(|value| value),
            _ = cancelled.changed() => Err("Skydive 连接预热已结束".into()),
        };
        if let Err(error) = initialized {
            process.connection.close();
            return Err(error);
        }
        Ok::<_, String>(Some(process.connection.clone()))
    }.await;

    match result {
        Ok(Some(connection)) => {
            let mut slot = SLOT.lock().unwrap();
            if let Some(slot) = slot.as_mut().filter(|slot| slot.session == session_id) {
                slot.connection = Some(connection);
                slot.changed.send_replace(true);
                Ok(true)
            } else {
                connection.close();
                Ok(false)
            }
        }
        Ok(None) => {
            release(&session_id);
            Ok(false)
        }
        Err(error) => {
            release(&session_id);
            Err(error)
        }
    }
}
