//! Plugin APIs need permissions and roots, never the transcript or bundled JS.
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::HashMap,
    fs::File,
    io::Read,
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
    time::SystemTime,
};

#[derive(Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
struct Projection {
    plugins: Vec<Plugin>,
    sessions: Vec<Session>,
    workspaces: Vec<Value>,
    resources: Vec<Value>,
    active_workspace: Value,
    profiles: Vec<ModelProfile>,
    roles: Vec<EditorRole>,
    #[serde(skip_serializing_if = "Option::is_none")]
    host_event_cursor: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    host_session_revision: Option<u64>,
}
#[derive(Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
struct ModelProfile {
    id: Value,
    name: Value,
    model: Value,
    protocol: Value,
    base_url: Value,
}
#[derive(Default, Deserialize, Serialize)]
#[serde(default)]
struct EditorRole {
    id: Value,
    name: Value,
    identity: Value,
}
#[derive(Default, Deserialize, Serialize)]
#[serde(default)]
struct Plugin {
    id: Value,
    enabled: Value,
    manifest: Value,
    #[serde(deserialize_with = "plugin_settings")]
    settings: Value,
}
fn plugin_settings<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<Value, D::Error> {
    let mut value = Value::deserialize(deserializer)?;
    if let Value::Object(fields) = &mut value {
        fields.retain(|key, _| {
            matches!(key.as_str(), "backgroundOnly" | "backgroundOnlyRevision" | "allowBackgroundProcess")
        });
    }
    Ok(value)
}
#[derive(Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
struct Session {
    id: Value,
    name: Value,
    directory: Value,
    inbox_id: Value,
    archived_at: Value,
    workspace_id: Value,
    profile_id: Value,
    permission_mode: Value,
    plugin_contexts: Value,
    forge: Value,
}
#[derive(PartialEq, Eq)]
pub(crate) struct Stamp {
    len: u64,
    modified: SystemTime,
    created: Option<SystemTime>,
    identity: u64,
    changed: (i64, i64),
}
pub(crate) fn stamp(meta: &std::fs::Metadata) -> Result<Stamp, String> {
    #[cfg(unix)]
    let identity = {
        use std::os::unix::fs::MetadataExt;
        meta.ino()
    };
    #[cfg(not(unix))]
    let identity = 0;
    #[cfg(unix)]
    let changed = {
        use std::os::unix::fs::MetadataExt;
        (meta.ctime(), meta.ctime_nsec())
    };
    #[cfg(not(unix))]
    let changed = (0, 0);
    Ok(Stamp {
        len: meta.len(),
        modified: meta.modified().map_err(|e| e.to_string())?,
        created: meta.created().ok(),
        identity,
        changed,
    })
}
static CACHE: OnceLock<Mutex<HashMap<PathBuf, (Stamp, Value)>>> = OnceLock::new();
pub(crate) fn read(file: &Path) -> Result<Value, String> {
    // Linux can report identical ctime for writes in the same clock tick.
    // Re-read permissions here so restoring mtime cannot keep a revoked grant cached.
    let mut cache = if cfg!(target_os = "linux") {
        None
    } else {
        Some(
            CACHE
                .get_or_init(Default::default)
                .lock()
                .map_err(|_| "插件授权缓存不可用")?,
        )
    };
    // Atomic workspace replacement changes the file identity.
    for _ in 0..3 {
        if let Some(entries) = &cache {
            let current = stamp(&std::fs::metadata(file).map_err(|e| e.to_string())?)?;
            if let Some((old, value)) = entries.get(file) {
                if *old == current {
                    return Ok(value.clone());
                }
            }
        }
        let handle = File::open(file).map_err(|e| e.to_string())?;
        if let Some((opened, value)) = read_current_projection(file, handle)? {
            if let Some(entries) = &mut cache {
                if entries.len() >= 16 {
                    entries.clear();
                }
                entries.insert(file.to_path_buf(), (opened, value.clone()));
            }
            return Ok(value);
        }
    }
    Err("插件授权正在更新，请重试".into())
}

fn read_current_projection(file: &Path, handle: File) -> Result<Option<(Stamp, Value)>, String> {
    let opened = stamp(&handle.metadata().map_err(|e| e.to_string())?)?;
    let mut bytes = Vec::with_capacity(opened.len as usize);
    handle
        .take(opened.len.saturating_add(1))
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    let projection: Projection = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
    let value = serde_json::to_value(projection).map_err(|e| e.to_string())?;
    // A replaced generation may contain permissions that have been revoked.
    if opened != stamp(&std::fs::metadata(file).map_err(|e| e.to_string())?)? {
        return Ok(None);
    }
    Ok(Some((opened, value)))
}
/// Publish the small authorization projection from a workspace write that
/// already has parsed data. Bind it to that exact file generation, never a
/// later writer's metadata. This keeps streaming saves off the read hot path.
pub(crate) fn remember(file: &Path, metadata: &std::fs::Metadata, snapshot: &Value) {
    if cfg!(target_os = "linux") || file.file_name().and_then(|n| n.to_str()) != Some("workspace.json") {
        return;
    }
    let Ok(written) = stamp(metadata) else { return };
    let fields = |v: &Value, names: &[&str]| {
        let mut out = serde_json::Map::new();
        for name in names {
            if let Some(value) = v.get(*name) {
                out.insert((*name).to_owned(), value.clone());
            }
        }
        Value::Object(out)
    };
    let selected = serde_json::json!({
        "plugins":snapshot["plugins"].as_array().into_iter().flatten().map(|p|fields(p,&["id","enabled","manifest","settings"])).collect::<Vec<_>>(),
        "sessions":snapshot["sessions"].as_array().into_iter().flatten().map(|s|fields(s,&["id","name","directory","inboxId","archivedAt","workspaceId","profileId","permissionMode","pluginContexts","forge"])).collect::<Vec<_>>(),
        "profiles":snapshot["profiles"].as_array().into_iter().flatten().map(|p|fields(p,&["id","name","protocol","model","baseUrl"])).collect::<Vec<_>>(),
        "roles":snapshot["roles"].as_array().into_iter().flatten().map(|r|fields(r,&["id","name","identity"])).collect::<Vec<_>>(),
        "workspaces":snapshot["workspaces"],"resources":snapshot["resources"],"activeWorkspace":snapshot["activeWorkspace"],
        "hostEventCursor":snapshot["hostEventCursor"],"hostSessionRevision":snapshot["hostSessionRevision"]
    });
    let Ok(projection) = serde_json::from_value::<Projection>(selected) else {
        return;
    };
    let Ok(value) = serde_json::to_value(projection) else {
        return;
    };
    let Ok(mut cache) = CACHE.get_or_init(Default::default).lock() else {
        return;
    };
    if std::fs::metadata(file)
        .ok()
        .and_then(|m| stamp(&m).ok())
        .as_ref()
        != Some(&written)
    {
        return;
    }
    if cache.len() >= 16 {
        cache.clear();
    }
    cache.insert(file.to_path_buf(), (written, value));
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn cold_and_cached_projections_keep_task_workspace_identity_without_transcripts() {
        let dir = std::env::temp_dir().join(format!("lumo-auth-task-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("workspace.json");
        let state = json!({"sessions":[{"id":"task-session","inboxId":"task","directory":"/isolated/work","messages":[{"text":"PRIVATE_TRANSCRIPT"}]}]});
        std::fs::write(&file, state.to_string()).unwrap();
        let cold = read(&file).unwrap();
        crate::storage::save(&file, &state).unwrap();
        let cached = read(&file).unwrap();
        for projection in [cold, cached] {
            assert_eq!(projection["sessions"][0]["inboxId"], "task");
            assert_eq!(projection["sessions"][0]["directory"], "/isolated/work");
            assert!(!projection.to_string().contains("PRIVATE_TRANSCRIPT"));
        }
        let _ = std::fs::remove_dir_all(dir);
    }
    #[test]
    fn owned_save_primes_exact_generation_and_restored_mtime_revokes_it() {
        let dir =
            std::env::temp_dir().join(format!("lumo-auth-generation-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("workspace.json");
        let state = serde_json::json!({"plugins":[{"id":"p","enabled":true,"manifest":{}}],"sessions":[],"workspaces":[],"resources":[]});
        crate::storage::save(&file, &state).unwrap();
        #[cfg(not(target_os = "linux"))]
        {
            let expected = stamp(&std::fs::metadata(&file).unwrap()).unwrap();
            assert!(
                CACHE
                    .get()
                    .unwrap()
                    .lock()
                    .unwrap()
                    .get(&file)
                    .is_some_and(|(saved, _)| *saved == expected),
                "owned atomic saves seed the exact post-rename generation"
            );
        }
        let original = std::fs::read_to_string(&file)
            .unwrap()
            .replace("true", "true ");
        std::fs::write(&file, &original).unwrap();
        let modified = std::fs::metadata(&file).unwrap().modified().unwrap();
        assert_eq!(read(&file).unwrap()["plugins"][0]["enabled"], true);
        let revoked = original.replace("true ", "false");
        assert_eq!(original.len(), revoked.len());
        std::fs::write(&file, revoked).unwrap();
        std::fs::File::options()
            .write(true)
            .open(&file)
            .unwrap()
            .set_times(std::fs::FileTimes::new().set_modified(modified))
            .unwrap();
        #[cfg(unix)]
        assert_eq!(read(&file).unwrap()["plugins"][0]["enabled"], false);
        std::fs::write(&file, b"{broken").unwrap();
        assert!(read(&file).is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn projection_omits_heavy_private_fields_and_observes_atomic_revocation() {
        let dir = std::env::temp_dir().join(format!("lumo-plugin-auth-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("workspace.json");
        let mut state = json!({"plugins":[{"id":"p","enabled":true,"manifest":{"permissions":["storage"]},"script":"private-js"}],"sessions":[{"id":"s","directory":"/project","messages":[{"text":"private-transcript"}],"archivedAt":42}],"workspaces":[{"path":"/project"}],"resources":[],"activeWorkspace":"w"});
        state["profiles"] = json!([{"id":"model","name":"Model","protocol":"openai","model":"configured","baseUrl":"https://example.com","apiKey":"private-key","headers":{"X-Account":"private-header"}}]);
        state["sessions"][0]["profileId"] = json!("model");
        state["plugins"][0]["settings"] = json!({"backgroundOnly":true,"backgroundOnlyRevision":"revision","allowBackgroundProcess":true,"apiKey":"private-setting"});
        crate::storage::save(&file, &state).unwrap();
        let first = read(&file).unwrap();
        assert!(!first.to_string().contains("private"));
        assert_eq!(first["sessions"][0]["archivedAt"], 42);
        assert_eq!(first["sessions"][0]["profileId"], "model");
        assert_eq!(first["profiles"][0]["model"], "configured");
        assert!(first["profiles"][0].get("headers").is_none());
        assert_eq!(first["plugins"][0]["enabled"], true);
        assert_eq!(
            first["plugins"][0]["settings"],
            json!({"backgroundOnly":true,"backgroundOnlyRevision":"revision","allowBackgroundProcess":true})
        );
        assert_eq!(read(&file).unwrap(), first);
        // Simulate an external/older process that cannot publish our cache.
        let old_generation = File::open(&file).unwrap();
        state["plugins"][0]["enabled"] = json!(false);
        let replacement = dir.join("external.json");
        std::fs::write(&replacement, serde_json::to_vec(&state).unwrap()).unwrap();
        std::fs::rename(replacement, &file).unwrap();
        assert!(read_current_projection(&file, old_generation)
            .unwrap()
            .is_none());
        assert_eq!(read(&file).unwrap()["plugins"][0]["enabled"], false);
        // Publishing the prior generation cannot resurrect that permission.
        let stale_metadata = std::fs::metadata(&file).unwrap();
        state["plugins"][0]["enabled"] = json!(true);
        crate::storage::save(&file, &state).unwrap();
        let mut stale = state.clone();
        stale["plugins"][0]["enabled"] = json!(false);
        remember(&file, &stale_metadata, &stale);
        assert_eq!(read(&file).unwrap()["plugins"][0]["enabled"], true);
        std::fs::write(&file, "broken").unwrap();
        assert!(read(&file).is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }
}

#[cfg(test)]
mod benchmark {
    #[test]
    #[ignore = "read-only local benchmark; requires LUMO_PLUGIN_QA_SNAPSHOT"]
    fn workspace_authorization_latency() {
        let file = std::path::PathBuf::from(std::env::var("LUMO_PLUGIN_QA_SNAPSHOT").unwrap());
        let bytes = std::fs::metadata(&file).unwrap().len();
        let start = std::time::Instant::now();
        for _ in 0..5 {
            let raw = std::fs::read_to_string(&file).unwrap();
            let full: serde_json::Value = serde_json::from_str(&raw).unwrap();
            std::hint::black_box(&full);
        }
        let full_ms = start.elapsed().as_secs_f64() * 200.;
        let start = std::time::Instant::now();
        let projection = super::read(&file).unwrap();
        let cold_ms = start.elapsed().as_secs_f64() * 1000.;
        let start = std::time::Instant::now();
        for _ in 0..100 {
            std::hint::black_box(super::read(&file).unwrap());
        }
        let warm_ms = start.elapsed().as_secs_f64() * 10.;
        println!("AUTH_BENCH {{\"snapshotBytes\":{bytes},\"projectionBytes\":{},\"previousPerCallMs\":{full_ms:.3},\"coldMs\":{cold_ms:.3},\"warmPerCallMs\":{warm_ms:.3}}}",projection.to_string().len());
    }
}
