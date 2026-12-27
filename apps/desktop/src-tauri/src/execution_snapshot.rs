//! Sanitized Lumo session catalog for execution visualizers. Raw messages and
//! credentials never cross this boundary; journals remain the precise source.
use crate::plugin_authorization::{stamp, Stamp};
use ring::digest::{self, SHA256};
use serde::{Deserialize, Serialize};
use serde_json::{
    json,
    value::{to_raw_value, RawValue},
    Value,
};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, OnceLock},
};

#[derive(Deserialize)]
struct Snapshot<'a> {
    #[serde(default)]
    version: Value,
    #[serde(borrow, default)]
    sessions: Option<Vec<&'a RawValue>>,
    #[serde(default)]
    workspaces: Value,
}

// Only sanitized JSON and digests survive a read. The plugin sees the original wire format.
#[derive(Serialize)]
pub(crate) struct Catalog {
    version: u8,
    sessions: Vec<Arc<RawValue>>,
    #[serde(skip)]
    by_digest: HashMap<[u8; 32], Arc<RawValue>>,
}

type Entry = Mutex<Option<(Option<Stamp>, Arc<Catalog>)>>;
static CATALOGS: OnceLock<Mutex<HashMap<PathBuf, Arc<Entry>>>> = OnceLock::new();

pub(crate) fn read_catalog(file: &Path) -> Result<Arc<Catalog>, String> {
    // Coalesce readers of the same workspace without holding the registry during file I/O.
    let slot = {
        let mut cache = CATALOGS
            .get_or_init(Default::default)
            .lock()
            .map_err(|_| "会话目录缓存不可用")?;
        if cache.len() >= 8 && !cache.contains_key(file) {
            cache.retain(|_, slot| Arc::strong_count(slot) > 1);
        }
        cache.entry(file.to_owned()).or_default().clone()
    };
    let mut entry = slot.lock().map_err(|_| "会话目录缓存不可用")?;
    let generation = || stamp(&std::fs::metadata(file).map_err(|e| e.to_string())?);
    let before = generation()?;
    if let Some((Some(old), value)) = entry.as_ref() {
        if *old == before {
            return Ok(value.clone());
        }
    }
    let bytes = std::fs::read(file).map_err(|e| e.to_string())?;
    // A concurrent save can invalidate the file stamp. Digest matches still allow
    // per-session reuse on the next read, even during continuous workspace writes.
    let verified = (before == generation()?).then_some(before);
    let value = Arc::new(
        catalog(file, &bytes, entry.as_ref().map(|(_, v)| v.as_ref()))
            .map_err(|e| e.to_string())?,
    );
    *entry = Some((verified, value.clone()));
    Ok(value)
}

fn catalog(file: &Path, bytes: &[u8], previous: Option<&Catalog>) -> serde_json::Result<Catalog> {
    let Snapshot {
        version,
        sessions,
        workspaces,
    } = serde_json::from_slice(bytes)?;
    let mut result = Catalog {
        version: 1,
        sessions: Vec::new(),
        by_digest: HashMap::new(),
    };
    // Directory fallback depends on the workspace table as well as the session.
    let scope = digest::digest(&SHA256, &serde_json::to_vec(&(&version, &workspaces))?);
    let mut pending = Vec::new();
    let mut ordered = Vec::new();
    let mut uncached_bytes = 0;
    for raw in sessions.unwrap_or_default() {
        let mut hash = digest::Context::new(&SHA256);
        hash.update(scope.as_ref());
        hash.update(raw.get().as_bytes());
        let key: [u8; 32] = hash.finish().as_ref().try_into().expect("SHA-256");
        if let Some(found) = previous.and_then(|p| p.by_digest.get(&key)) {
            result.by_digest.insert(key, found.clone());
        } else {
            uncached_bytes += raw.get().len();
            pending.push((key, raw));
        }
        ordered.push(key);
    }
    let project = |(key, raw): ([u8; 32], &RawValue)| -> serde_json::Result<_> {
        let mut session: Value = serde_json::from_str(raw.get())?;
        if version == 2 {
            crate::workspace_history::hydrate_session(file, &mut session)
                .map_err(|error| serde_json::Error::io(std::io::Error::other(error)))?;
        }
        let Some(id) = session["id"].as_str() else {
            return Ok(None);
        };
        let row: Arc<RawValue> =
            Arc::from(to_raw_value(&project_session(id, &session, &workspaces))?);
        Ok(Some((key, row)))
    };
    // Only large cold loads merit extra threads. The caller also processes a share.
    if pending.len() > 1 && uncached_bytes >= 4 * 1024 * 1024 {
        let workers = std::thread::available_parallelism()
            .map_or(1, |n| n.get())
            .min(4)
            .min(pending.len());
        pending.sort_unstable_by_key(|(_, raw)| std::cmp::Reverse(raw.get().len()));
        std::thread::scope(|scope| -> serde_json::Result<()> {
            let batch = |index| {
                pending
                    .iter()
                    .copied()
                    .skip(index)
                    .step_by(workers)
                    .map(project)
                    .collect::<serde_json::Result<Vec<_>>>()
            };
            let mut jobs = Vec::new();
            for index in 1..workers {
                if let Ok(job) =
                    std::thread::Builder::new().spawn_scoped(scope, move || batch(index))
                {
                    jobs.push(job);
                } else {
                    result.by_digest.extend(batch(index)?.into_iter().flatten());
                }
            }
            result.by_digest.extend(batch(0)?.into_iter().flatten());
            for job in jobs {
                result.by_digest.extend(
                    job.join()
                        .map_err(|_| {
                            serde_json::Error::io(std::io::Error::other("生成会话目录失败"))
                        })??
                        .into_iter()
                        .flatten(),
                );
            }
            Ok(())
        })?;
    } else {
        for item in pending {
            result.by_digest.extend(project(item)?);
        }
    }
    result.sessions = ordered
        .iter()
        .filter_map(|key| result.by_digest.get(key).cloned())
        .collect();
    Ok(result)
}

fn project_session(id: &str, session: &Value, workspaces: &Value) -> Value {
    let created = session["created"].as_u64().unwrap_or(0);
    let workspace = workspaces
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
                let mut data = crate::execution_trace::metadata("tool", &raw).unwrap_or(json!({}));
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
    let mut row = json!({"id":id,"title":session["name"].as_str().unwrap_or("未命名会话").chars().take(240).collect::<String>(),"created":created,"status":session["status"]});
    row["records"] = Value::Array(records);
    row
}
#[cfg(test)]
mod tests {
    use super::*;
    fn inline_catalog(bytes: &[u8], previous: Option<&Catalog>) -> serde_json::Result<Catalog> {
        catalog(Path::new("workspace.json"), bytes, previous)
    }
    #[test]
    fn projected_history_stays_sanitized_and_uses_the_current_message_hashes() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir_all(&root).unwrap();
        let file = root.join("workspace.json");
        let mut doc = json!({
            "version":1, "agents":[], "profiles":[], "plugins":[], "resources":[],
            "roles":[], "workspaces":[], "sessions":[
                {"id":"s","messages":[{"id":"m","role":"assistant","runId":"r","blocks":[
                    {"type":"text","text":"PRIVATE".repeat(1024)}
                ]}]},
                {"id":"unchanged","messages":[]}
            ]
        });
        crate::workspace_history::save(&file, &doc).unwrap();
        let first = read_catalog(&file).unwrap();
        let initial = serde_json::to_value(&first).unwrap();
        assert_eq!(initial["sessions"][0]["records"][1]["kind"], "text");
        assert!(!initial.to_string().contains("PRIVATE"));
        doc["sessions"][0]["messages"][0]["blocks"][0]["type"] = json!("thought");
        crate::workspace_history::save(&file, &doc).unwrap();
        let next = read_catalog(&file).unwrap();
        assert!(!Arc::ptr_eq(&first.sessions[0], &next.sessions[0]));
        assert!(Arc::ptr_eq(&first.sessions[1], &next.sessions[1]));
        let output = serde_json::to_value(next).unwrap();
        assert_eq!(output["sessions"][0]["records"][1]["kind"], "thought");
        assert!(!output.to_string().contains("PRIVATE"));
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn explicit_catalog_reads_message_records_instead_of_authorization_projection() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir_all(&root).unwrap();
        let file = root.join("workspace.json");
        crate::storage::save(&file, &json!({"sessions":[{"id":"s","created":123,"messages":[{"role":"assistant","runId":"r","blocks":[{"type":"text","text":"PRIVATE"}],"status":"completed"}]}]})).unwrap();
        let first = read_catalog(&file).unwrap();
        let result = serde_json::to_value(&first).unwrap();
        assert_eq!(result["sessions"][0]["created"], 123);
        assert_eq!(result["sessions"][0]["records"][1]["kind"], "text");
        assert_eq!(result["sessions"][0]["records"][2]["kind"], "done");
        assert!(!result.to_string().contains("PRIVATE"));
        let cached = read_catalog(&file).unwrap();
        assert!(Arc::ptr_eq(&cached, &first));
        let reply = crate::plugin_execution::ExecutionReply::Catalog(cached);
        let wire = serde_json::to_string(&reply).unwrap();
        assert_eq!(serde_json::from_str::<Value>(&wire).unwrap(), result);
        #[cfg(unix)]
        {
            let modified = std::fs::metadata(&file).unwrap().modified().unwrap();
            std::thread::sleep(std::time::Duration::from_millis(10));
            let edited = std::fs::read_to_string(&file)
                .unwrap()
                .replace("123", "234");
            std::fs::write(&file, edited).unwrap();
            std::fs::File::open(&file)
                .unwrap()
                .set_modified(modified)
                .unwrap();
            assert_eq!(
                serde_json::to_value(read_catalog(&file).unwrap()).unwrap()["sessions"][0]
                    ["created"],
                234
            );
        }
        // Same-size atomic replacements still invalidate a warm catalog.
        let changed = std::fs::read_to_string(&file)
            .unwrap()
            .replace("123", "456")
            .replace("234", "456");
        let replacement = root.join("replacement.json");
        std::fs::write(&replacement, changed).unwrap();
        std::fs::rename(&replacement, &file).unwrap();
        assert_eq!(
            serde_json::to_value(read_catalog(&file).unwrap()).unwrap()["sessions"][0]["created"],
            456
        );
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn catalog_keeps_lumo_identity_and_strips_message_bodies_and_credentials() {
        let snapshot = json!({"profiles":[{"apiKey":"SECRET","headers":{"X-Account":"PRIVATE_HEADER"}}],"sessions":[{"id":"s","name":"我的项目","agentId":"codex","created":100,"nativeIds":{"codex":"external-thread"},"messages":[{"id":"m","role":"assistant","agentId":"kiro","runId":"r","time":200,"status":"completed","blocks":[{"id":"b","type":"text","text":"PRIVATE_REPLY"},{"id":"c","type":"thought","text":"PRIVATE_THOUGHT"},{"id":"t","type":"tool","text":"{\"name\":\"Read\",\"input\":{\"file_path\":\"/tmp/a\",\"apiKey\":\"SECRET\"},\"output\":\"PRIVATE_OUTPUT\"}"}]}]}]});
        let value = serde_json::to_value(
            inline_catalog(&serde_json::to_vec(&snapshot).unwrap(), None).unwrap(),
        )
        .unwrap();
        let serialized = value.to_string();
        assert!(!serialized.contains("PRIVATE"));
        assert!(!serialized.contains("SECRET"));
        assert!(!serialized.contains("external-thread"));
        assert_eq!(value["sessions"][0]["title"], "我的项目");
        assert_eq!(value["sessions"][0]["records"][0]["agentId"], "kiro");
        assert_eq!(value["sessions"][0]["records"][3]["file_path"], "/tmp/a");
    }
    #[test]
    fn unchanged_sessions_reuse_their_projection_across_saves() {
        let mut doc = json!({"workspaces":[{"id":"w","path":"/old"}],"sessions":[{"id":"s","workspaceId":"w"},{"id":"b","name":"before"}]});
        let first = inline_catalog(&serde_json::to_vec(&doc).unwrap(), None).unwrap();
        doc["sessions"][1]["name"] = json!("after");
        doc["sessions"].as_array_mut().unwrap().reverse();
        let second = inline_catalog(&serde_json::to_vec(&doc).unwrap(), Some(&first)).unwrap();
        assert!(Arc::ptr_eq(&first.sessions[0], &second.sessions[1]));
        assert!(!Arc::ptr_eq(&first.sessions[1], &second.sessions[0]));
        let output = serde_json::to_value(&second).unwrap();
        assert_eq!(output["sessions"][0]["title"], "after");
        assert_eq!(output.as_object().unwrap().len(), 2);
        doc["workspaces"][0]["path"] = json!("/new");
        doc["sessions"].as_array_mut().unwrap().remove(0);
        let last = inline_catalog(&serde_json::to_vec(&doc).unwrap(), Some(&second)).unwrap();
        assert_eq!(last.by_digest.len(), 1);
        assert_eq!(
            serde_json::to_value(last).unwrap()["sessions"][0]["records"][0]["cwd"],
            "/new"
        );
        assert!(inline_catalog(b"{", Some(&second)).is_err());
    }
    #[test]
    fn concurrent_readers_share_rebuild_and_do_not_reuse_a_replaced_file() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let file = root.join("workspace.json");
        let write = |id: &str| {
            crate::storage::save(&file, &json!({"sessions":[{"id":"unchanged"},{"id":id}]}))
                .unwrap()
        };
        write("old");
        let first = read_catalog(&file).unwrap();
        write("new");
        let latest = std::thread::scope(|scope| {
            let peer = scope.spawn(|| read_catalog(&file).unwrap());
            let local = read_catalog(&file).unwrap();
            assert!(Arc::ptr_eq(&local, &peer.join().unwrap()));
            local
        });
        assert!(Arc::ptr_eq(&first.sessions[0], &latest.sessions[0]));
        assert_eq!(
            serde_json::to_value(&latest).unwrap()["sessions"][1]["id"],
            "new"
        );
        std::fs::write(&file, b"{").unwrap();
        assert!(read_catalog(&file).is_err());
        write("restored");
        assert_eq!(
            serde_json::to_value(read_catalog(&file).unwrap()).unwrap()["sessions"][1]["id"],
            "restored"
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn large_cold_catalog_preserves_order_and_omits_invalid_rows() {
        let sessions = (0..8)
            .map(|id| json!({"id":id.to_string(),"unrelated":"x".repeat((id + 1)*125000)}))
            .collect::<Vec<_>>();
        let mut doc = json!({"sessions": sessions});
        doc["sessions"]
            .as_array_mut()
            .unwrap()
            .insert(2, json!({"name":"no id"}));
        let output =
            serde_json::to_value(inline_catalog(&serde_json::to_vec(&doc).unwrap(), None).unwrap())
                .unwrap();
        assert_eq!(output["sessions"].as_array().unwrap().len(), 8);
        for id in 0..8 {
            assert_eq!(output["sessions"][id]["id"], id.to_string());
        }
    }

    #[test]
    #[ignore = "read-only benchmark against an explicitly selected local snapshot"]
    fn real_catalog_latency() {
        let file = PathBuf::from(std::env::var("LUMO_PLUGIN_QA_SNAPSHOT").unwrap());
        let start = std::time::Instant::now();
        let catalog = read_catalog(&file).unwrap();
        let cold_ms = start.elapsed().as_secs_f64() * 1000.;
        let start = std::time::Instant::now();
        let mut hits = 0;
        for _ in 0..10 {
            let next = read_catalog(&file).unwrap();
            hits += usize::from(Arc::ptr_eq(&catalog, &next));
        }
        let warm_ms = start.elapsed().as_secs_f64() * 100.;
        let start = std::time::Instant::now();
        let source = std::fs::read(&file).unwrap();
        let next = super::catalog(&file, &source, Some(&catalog)).unwrap();
        let rebuild_ms = start.elapsed().as_secs_f64() * 1000.;
        assert_eq!(
            serde_json::to_string(&catalog).unwrap(),
            serde_json::to_string(&next).unwrap()
        );
        let start = std::time::Instant::now();
        let bytes = serde_json::to_string(&catalog).unwrap().len();
        let encode_ms = start.elapsed().as_secs_f64() * 1000.;
        println!(
            "CATALOG_BENCH {}",
            json!({
                "snapshotBytes": std::fs::metadata(&file).unwrap().len(),
                "catalogBytes": bytes, "sessions": catalog.sessions.len(),
                "coldMs": cold_ms, "warmMs": warm_ms, "sameGenerationReads": hits,
                "rebuildMs": rebuild_ms, "serializeMs": encode_ms
            })
        );
    }
}
