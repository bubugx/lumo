//! Idle CLI leases. Only a completed turn in the same logical conversation can
//! be borrowed. Active connections are never entries in this pool.
use crate::{cli_catalog::installer_id, engine::Connection, types::RunRequest};
use serde_json::json;
use std::collections::HashMap;
use std::{
    sync::{Arc, Mutex, OnceLock},
    time::{Duration, Instant},
};

pub(crate) const IDLE_TTL: Duration = Duration::from_secs(120);
const MAX_IDLE: usize = 4;
struct Idle {
    release_id: String,
    connection: Arc<Connection>,
    identity: String,
    slot: String,
    thread: String,
    fresh: bool,
    released: Instant,
}
fn entries() -> &'static Mutex<Vec<Idle>> {
    static ENTRIES: OnceLock<Mutex<Vec<Idle>>> = OnceLock::new();
    ENTRIES.get_or_init(Default::default)
}
fn retiring() -> &'static Mutex<Vec<(Arc<Connection>, String)>> {
    static RETIRING: OnceLock<Mutex<Vec<(Arc<Connection>, String)>>> = OnceLock::new();
    RETIRING.get_or_init(Default::default)
}
fn retire(entry: &Idle) {
    entry.connection.close();
    let mut pending = retiring().lock().unwrap();
    pending.retain(|(connection, _)| !*connection.exited.borrow());
    pending.push((entry.connection.clone(), entry.thread.clone()));
}
pub(crate) async fn wait_retired(thread: Option<&str>, session: &str) -> Result<(), String> {
    let Some(thread) = thread else { return Ok(()); };
    let pending: Vec<_> = retiring().lock().unwrap().iter()
        .filter(|(connection, id)| id == thread && connection.session_id == session).map(|(connection, _)| connection.clone()).collect();
    for connection in pending { connection.wait_closed().await?; }
    retiring().lock().unwrap().retain(|(connection, _)| !*connection.exited.borrow());
    Ok(())
}
fn generations() -> &'static Mutex<HashMap<String, u64>> {
    static GENERATIONS: OnceLock<Mutex<HashMap<String, u64>>> = OnceLock::new();
    GENERATIONS.get_or_init(Default::default)
}
fn worktree_epochs() -> &'static Mutex<HashMap<String, i64>> {
    static EPOCHS: OnceLock<Mutex<HashMap<String, i64>>> = OnceLock::new();
    EPOCHS.get_or_init(Default::default)
}
pub(crate) fn invalidate_worktree(stamp: &crate::engine::context::WorkspaceStamp) {
    let mut entries = entries().lock().unwrap();
    let mut epochs = worktree_epochs().lock().unwrap();
    let known = epochs.entry(stamp.scope.clone()).or_default();
    *known = (*known).max(stamp.epoch);
    let current = *known;
    drop(epochs);
    entries.retain(|entry| {
        let keep = entry
            .connection
            .native_stamp
            .get()
            .is_none_or(|saved| saved.scope != stamp.scope || saved.epoch >= current);
        if !keep {
            retire(entry);
        }
        keep
    });
}
fn account_key(agent_id: &str, instance_id: Option<&str>) -> String {
    crate::host_store::fingerprint(&json!([agent_id, instance_id]))
}
fn agent_key(agent_id: &str) -> String {
    crate::host_store::fingerprint(&json!(["cli-installation", installer_id(agent_id)]))
}
pub(crate) fn generation(agent_id: &str, instance_id: Option<&str>) -> u64 {
    let generations = generations().lock().unwrap();
    generations
        .get(&account_key(agent_id, instance_id))
        .copied()
        .unwrap_or(0)
        .wrapping_add(generations.get(&agent_key(agent_id)).copied().unwrap_or(0))
}
pub(crate) fn identity(request: &RunRequest, path: &str, key: Option<&str>, stamp: &str) -> String {
    // No raw credential, prompt or account path is logged or persisted here.
    // Excluding a field requires an explicit decision, rather than accidentally
    // sharing an evolving RunRequest's new configuration with another process.
    let mut value = serde_json::to_value(request).expect("serializable run request");
    for field in [
        "runId",
        "prompt",
        "attachments",
        "resumeId",
        "goal",
        "logicalTurn",
    ] {
        value.as_object_mut().unwrap().remove(field);
    }
    crate::host_store::fingerprint(
        &json!({"request":value,"path":path,"key":key,"headers":request.profile.as_ref().map(|profile| &profile.headers),"stateRoot":request.state_root,"configuration":stamp,"generation":generation(&request.agent.id,request.agent.instance_id.as_deref())}),
    )
}
pub(crate) fn slot(request: &RunRequest) -> String {
    crate::host_store::fingerprint(
        &json!({"session":request.session_id,"agent":request.agent.id,"account":request.agent.instance_id,"instructions":request.instructions,"action":request.action}),
    )
}
pub(crate) fn take(
    identity: &str,
    slot: &str,
    resume: Option<&str>,
    session: &str,
    fresh: bool,
) -> Option<(Arc<Connection>, String)> {
    let mut entries = entries().lock().unwrap();
    entries.retain(|entry| {
        let keep = entry.connection.alive()
            && entry.released.elapsed() < IDLE_TTL
            && (entry.slot != slot || entry.identity == identity)
            && (entry.connection.session_id != session || resume != Some(entry.thread.as_str()) || entry.identity == identity);
        if !keep {
            retire(entry);
        }
        keep
    });
    let index = entries
        .iter()
        .position(|entry| entry.identity == identity && entry.fresh == fresh && (fresh || resume == Some(entry.thread.as_str())))?;
    let entry = entries.remove(index);
    Some((entry.connection, if fresh { String::new() } else { entry.thread }))
}
pub(crate) fn release(connection: Arc<Connection>, identity: String, slot: String, thread: String, fresh: bool) {
    if !connection.alive() || thread.is_empty() {
        connection.close();
        return;
    }
    let release_id = uuid::Uuid::new_v4().to_string();
    {
        let mut entries = entries().lock().unwrap();
        if generation(&connection.agent_id, connection.instance_id.as_deref())
            != connection.account_generation
            || connection.native_stamp.get().is_some_and(|saved| {
                worktree_epochs()
                    .lock()
                    .unwrap()
                    .get(&saved.scope)
                    .is_some_and(|epoch| saved.epoch < *epoch)
            })
        {
            connection.close();
            return;
        }
        // Keep at most one idle generation per logical session/provider/role.
        entries.retain(|entry| {
            if entry.slot == slot {
                retire(entry);
                false
            } else {
                true
            }
        });
        while entries.len() >= MAX_IDLE {
            retire(&entries.remove(0));
        }
        entries.push(Idle {
            release_id: release_id.clone(),
            connection,
            identity,
            slot,
            thread,
            fresh,
            released: Instant::now(),
        });
    }
    tokio::spawn(async move {
        tokio::time::sleep(IDLE_TTL).await;
        let mut entries = entries().lock().unwrap();
        entries.retain(|entry| {
            if entry.release_id == release_id {
                retire(entry);
                false
            } else {
                true
            }
        });
    });
}
pub(crate) fn invalidate_account(agent: &crate::types::Agent) {
    let mut entries = entries().lock().unwrap();
    let mut generations = generations().lock().unwrap();
    let epoch = generations
        .entry(account_key(&agent.id, agent.instance_id.as_deref()))
        .or_default();
    *epoch = epoch.wrapping_add(1);
    drop(generations);
    entries.retain(|entry| {
        let keep = entry.connection.agent_id != agent.id
            || entry.connection.instance_id != agent.instance_id;
        if !keep {
            retire(entry);
        }
        keep
    });
}
/// A CLI update applies to all accounts, including an active connection which
/// may be offered back to the pool after the installation has completed.
pub(crate) fn invalidate_agent(agent_id: &str) {
    let mut entries = entries().lock().unwrap();
    let mut generations = generations().lock().unwrap();
    let epoch = generations.entry(agent_key(agent_id)).or_default();
    *epoch = epoch.wrapping_add(1);
    drop(generations);
    entries.retain(|entry| {
        let keep = installer_id(&entry.connection.agent_id) != installer_id(agent_id);
        if !keep {
            retire(entry);
        }
        keep
    });
}
pub(crate) fn close_all() {
    for entry in entries().lock().unwrap().drain(..) {
        entry.connection.close();
    }
    #[cfg(feature = "desktop")]
    crate::engine::skydive_warm::close_all();
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn kimi_code_shares_installation_updates_but_keeps_its_account() {
        assert_eq!(agent_key("kimi-code"), agent_key("kimi"));
        assert_ne!(account_key("kimi-code", None), account_key("kimi", None));
    }
    #[test]
    fn cli_update_invalidates_all_accounts_without_invalidating_another_agent() {
        let id = format!("installation-{}", uuid::Uuid::new_v4());
        let other = format!("unrelated-{}", uuid::Uuid::new_v4());
        let account = uuid::Uuid::new_v4().to_string();
        let before = generation(&id, None);
        let named = generation(&id, Some(&account));
        let unrelated = generation(&other, None);
        invalidate_agent(&id);
        assert_ne!(generation(&id, None), before);
        assert_ne!(generation(&id, Some(&account)), named);
        assert_eq!(generation(&other, None), unrelated);
    }
    #[test]
    fn identity_excludes_turn_input_but_includes_every_connection_setting() {
        let request: RunRequest = serde_json::from_value(json!({"runId":"one","sessionId":"session","cwd":"/tmp","prompt":"first","agent":{"id":"identity-fixture","name":"Codex","command":"codex","args":[],"protocol":"codex","env":{}}})).unwrap();
        let key = |request: &RunRequest| identity(request, "path", Some("key"), "stamp");
        let original = key(&request);
        let mut turn = request.clone();
        turn.run_id = "two".into();
        turn.prompt = "second".into();
        turn.resume_id = Some("thread".into());
        let fixture: serde_json::Value = serde_json::from_str(include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../packages/protocol/fixtures/logical-turn-v1.json"
        )))
        .unwrap();
        turn.logical_turn = Some(serde_json::from_value(fixture["reference"].clone()).unwrap());
        assert_eq!(original, key(&turn));
        for field in [
            "sessionId",
            "cwd",
            "projectFile",
            "instructions",
            "permissionMode",
            "nativeModel",
            "reasoningEffort",
            "mcpServers",
            "action",
        ] {
            let mut value = serde_json::to_value(&request).unwrap();
            value[field] = match field {
                "permissionMode" => json!("full"),
                "mcpServers" => json!([{"name":"new"}]),
                _ => json!("different"),
            };
            let changed: RunRequest = serde_json::from_value(value).unwrap();
            assert_ne!(original, key(&changed), "{field}");
        }
        let mut account = request.clone();
        account.agent.instance_id = Some(uuid::Uuid::new_v4().to_string());
        assert_ne!(original, key(&account));
        assert_ne!(
            original,
            identity(&request, "path", Some("changed-key"), "stamp")
        );
        assert_ne!(
            original,
            identity(&request, "path", Some("key"), "new-login")
        );
    }
}
