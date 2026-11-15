//! Sanitized Lumo session catalog for execution visualizers. Raw messages and
//! credentials never cross this boundary; journals remain the precise source.
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
    time::SystemTime,
};

#[derive(PartialEq, Eq)]
struct Generation {
    modified: SystemTime,
    len: u64,
    identity: u64,
}
fn generation(file: &Path) -> Result<Generation, String> {
    let meta = std::fs::metadata(file).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    let identity = {
        use std::os::unix::fs::MetadataExt;
        meta.ino()
    };
    #[cfg(not(unix))]
    let identity = 0;
    Ok(Generation { modified: meta.modified().map_err(|e| e.to_string())?, len: meta.len(), identity })
}
static CATALOGS: OnceLock<Mutex<HashMap<PathBuf, (Generation, Value)>>> = OnceLock::new();
fn permitted(snapshot: &Value) -> bool {
    snapshot["plugins"]
        .as_array()
        .into_iter()
        .flatten()
        .any(|p| {
            p["enabled"] == true
                && p["manifest"]["permissions"]
                    .as_array()
                    .is_some_and(|ps| ps.contains(&json!("execution.read")))
        })
}
pub fn sync(root: &Path, snapshot: &Value) -> Result<(), String> {
    let file = root.join("execution-traces/sessions.json");
    if !permitted(snapshot) {
        if file.exists() {
            std::fs::remove_file(file).map_err(|e| e.to_string())?;
        }
        return Ok(());
    }
    crate::storage::save(&file, &catalog(snapshot))
}
// Only the explicit history request needs message metadata. Authorization reads
// deliberately omit messages; never build a catalog from that projection.
pub(crate) fn read_catalog(file: &Path) -> Result<Value, String> {
    // This runs on the blocking pool. Serialize concurrent readers so the
    // status probe and session query cannot parse the same large file twice.
    let mut cache = CATALOGS.get_or_init(Default::default).lock().map_err(|_| "会话目录缓存不可用")?;
    let before = generation(file)?;
    if let Some((old, value)) = cache.get(file) {
        if *old == before { return Ok(value.clone()); }
    }
    // serde_json::from_reader(File) performs tiny unbuffered reads. With real
    // transcripts this meant millions of syscalls and minute-long cold opens.
    let bytes = std::fs::read(file).map_err(|e| e.to_string())?;
    let snapshot: Value = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
    let value = catalog(&snapshot);
    // Never associate an old snapshot with a newer atomic workspace write.
    if before == generation(file)? {
        if cache.len() >= 8 { cache.clear(); }
        cache.insert(file.to_path_buf(), (before, value.clone()));
    }
    Ok(value)
}
pub(crate) fn catalog(snapshot: &Value) -> Value {
    let mut sessions = Vec::new();
    for session in snapshot["sessions"].as_array().into_iter().flatten() {
        let Some(id) = session["id"].as_str() else {
            continue;
        };
        let created = session["created"].as_u64().unwrap_or(0);
        let workspace = snapshot["workspaces"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|w| w["id"] == session["workspaceId"]);
        let cwd = session["directory"]
            .as_str()
            .or_else(|| workspace.and_then(|w| w["path"].as_str()));
        let agent = session["agentId"].as_str().unwrap_or("unknown");
        let mut records = Vec::new();
        for (i, message) in session["messages"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|m| m["role"] == "assistant")
            .enumerate()
        {
            if records.len() >= 20000 {
                break;
            }
            let run = message["runId"]
                .as_str()
                .or(message["id"].as_str())
                .map(str::to_owned)
                .unwrap_or_else(|| format!("snapshot-{id}-{i}"));
            let at = message["time"].as_u64().unwrap_or(created);
            let mut push = |kind: &str, mut data: Value, time: u64| {
                data["kind"] = json!(kind);
                data["runId"] = json!(run);
                data["sessionId"] = json!(id);
                data["at"] = json!(time);
                data["seq"] = json!(records.len());
                records.push(data);
            };
            push(
                "start",
                json!({"agentId":message["agentId"].as_str().unwrap_or(agent),"cwd":cwd,"model":session["nativeModel"]}),
                at,
            );
            for block in message["blocks"]
                .as_array()
                .into_iter()
                .flatten()
                .take(20000)
            {
                let kind = block["type"].as_str().unwrap_or("");
                if kind == "tool" {
                    let raw = block["text"]
                        .as_str()
                        .and_then(|text| serde_json::from_str::<Value>(text).ok())
                        .filter(Value::is_object)
                        .unwrap_or_else(|| json!({}));
                    let mut data =
                        crate::execution_trace::metadata("tool", &raw).unwrap_or(json!({}));
                    data["id"] = block["id"].clone();
                    if block["status"].is_string() {
                        data["status"] = block["status"].clone();
                    }
                    push("tool", data, at);
                } else if kind == "text" || kind == "thought" {
                    push(
                        kind,
                        json!({"chars":block["text"].as_str().map(|s|s.chars().count()).unwrap_or(0)}),
                        at,
                    );
                }
            }
            let status = message["status"].as_str().unwrap_or("completed");
            if ["completed", "error", "cancelled"].contains(&status) {
                push(
                    "done",
                    json!({"status":if status=="error"{"failed"}else{status}}),
                    message["finishedAt"].as_u64().unwrap_or(at).max(at),
                );
            }
        }
        if records.is_empty() {
            records.push(json!({"kind":"start","runId":format!("empty-{id}"),"sessionId":id,"at":created,"seq":0,"agentId":agent,"cwd":cwd,"model":session["nativeModel"]}));
        }
        sessions.push(json!({"id":id,"title":session["name"].as_str().unwrap_or("未命名会话").chars().take(240).collect::<String>(),"created":created,"status":session["status"],"records":records}));
    }
    json!({"version":1,"sessions":sessions})
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn explicit_catalog_reads_message_records_instead_of_authorization_projection() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir_all(&root).unwrap();
        let file = root.join("workspace.json");
        crate::storage::save(&file, &json!({"sessions":[{"id":"s","created":123,"messages":[{"role":"assistant","runId":"r","blocks":[{"type":"text","text":"PRIVATE"}],"status":"completed"}]}]})).unwrap();
        let result = read_catalog(&file).unwrap();
        assert_eq!(result["sessions"][0]["created"], 123);
        assert_eq!(result["sessions"][0]["records"][1]["kind"], "text");
        assert_eq!(result["sessions"][0]["records"][2]["kind"], "done");
        assert!(!result.to_string().contains("PRIVATE"));
        assert_eq!(read_catalog(&file).unwrap(), result);
        // Same-size atomic replacements still invalidate a warm catalog.
        let changed = std::fs::read_to_string(&file).unwrap().replace("123", "456");
        let replacement = root.join("replacement.json");
        std::fs::write(&replacement, changed).unwrap();
        std::fs::rename(&replacement, &file).unwrap();
        assert_eq!(read_catalog(&file).unwrap()["sessions"][0]["created"], 456);
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn catalog_keeps_lumo_identity_and_strips_message_bodies_and_credentials() {
        let value = catalog(
            &json!({"profiles":[{"apiKey":"SECRET"}],"sessions":[{"id":"s","name":"我的项目","agentId":"codex","created":100,"nativeIds":{"codex":"external-thread"},"messages":[{"id":"m","role":"assistant","agentId":"kiro","runId":"r","time":200,"status":"completed","blocks":[{"id":"b","type":"text","text":"PRIVATE_REPLY"},{"id":"c","type":"thought","text":"PRIVATE_THOUGHT"},{"id":"t","type":"tool","text":"{\"name\":\"Read\",\"input\":{\"file_path\":\"/tmp/a\",\"apiKey\":\"SECRET\"},\"output\":\"PRIVATE_OUTPUT\"}"}]}]}]}),
        );
        let serialized = value.to_string();
        assert!(!serialized.contains("PRIVATE"));
        assert!(!serialized.contains("SECRET"));
        assert!(!serialized.contains("external-thread"));
        assert_eq!(value["sessions"][0]["title"], "我的项目");
        assert_eq!(value["sessions"][0]["records"][0]["agentId"], "kiro");
        assert_eq!(value["sessions"][0]["records"][3]["file_path"], "/tmp/a");
    }
    #[test]
    fn inactive_plugins_do_not_export_a_catalog() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        sync(&root, &json!({"sessions":[]})).unwrap();
        assert!(!root.exists());
    }

    #[test]
    #[ignore = "read-only benchmark against an explicitly selected local snapshot"]
    fn real_catalog_latency() {
        let file = PathBuf::from(std::env::var("LUMO_PLUGIN_QA_SNAPSHOT").unwrap());
        let start = std::time::Instant::now();
        let catalog = read_catalog(&file).unwrap();
        let cold_ms = start.elapsed().as_secs_f64() * 1000.;
        let start = std::time::Instant::now();
        for _ in 0..10 { std::hint::black_box(read_catalog(&file).unwrap()); }
        println!("CATALOG_BENCH {{\"snapshotBytes\":{},\"catalogBytes\":{},\"sessions\":{},\"coldMs\":{cold_ms:.2},\"warmMs\":{:.2}}}",std::fs::metadata(&file).unwrap().len(),catalog.to_string().len(),catalog["sessions"].as_array().unwrap().len(),start.elapsed().as_secs_f64()*100.);
    }
}
