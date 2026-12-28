//! Opt-in metadata journals for execution visualizers. Never persist model text,
//! tool input/output, command arguments, credentials, or prompts.
use crate::types::RunRequest;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    fs,
    io::Write,
    path::PathBuf,
    sync::{LazyLock, Mutex},
    time::{SystemTime, UNIX_EPOCH},
};
const MAX_RUN: u64 = 16 * 1024 * 1024;
const MAX_TOTAL: u64 = 256 * 1024 * 1024;
static ACTIVE_JOURNALS: LazyLock<Mutex<HashMap<PathBuf, Vec<PathBuf>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

#[cfg(feature = "desktop")]
pub(crate) fn clear(
    directory: &std::path::Path,
    report: &mut crate::storage_maintenance::Report,
) -> Result<(), String> {
    let active = ACTIVE_JOURNALS.lock().map_err(|_| "执行追踪忙碌")?;
    report.in_use += active.keys().filter(|path| path.parent() == Some(directory)).count() as u64;
    crate::storage_cleanup::clear_files(directory, |path| {
        path.extension().is_none_or(|ext| ext != "jsonl")
            || active.contains_key(path)
            || active.values().any(|segments| segments.iter().any(|segment| segment == path))
    }, report);
    Ok(())
}
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
pub struct Journal {
    file: PathBuf,
    state: PathBuf,
    run: String,
    session: String,
    seq: Mutex<u64>,
    authorization: Mutex<Option<(SystemTime, u64, bool)>>,
}
impl Drop for Journal {
    fn drop(&mut self) {
        if let Ok(mut active) = ACTIVE_JOURNALS.lock() {
            active.remove(&self.file);
        }
    }
}
fn enabled(state: &std::path::Path) -> bool {
    crate::plugin_authorization::read(state).ok()
        .is_some_and(|v| {
            v["plugins"].as_array().into_iter().flatten().any(|p| {
                p["enabled"] == true
                    && p["manifest"]["permissions"]
                        .as_array()
                        .is_some_and(|ps| ps.contains(&json!("execution.read")))
            })
        })
}
impl Journal {
    pub fn new(req: &RunRequest) -> Option<Self> {
        if req.prompt.is_empty() {
            return None;
        }
        let root = PathBuf::from(req.state_root.as_ref()?)
            .parent()?
            .to_path_buf();
        let state = root.join("workspace.json");
        if !enabled(&state) {
            return None;
        }
        let dir = root.join("execution-traces");
        fs::create_dir_all(&dir).ok()?;
        let mut active = ACTIVE_JOURNALS.lock().ok()?;
        let mut entries: Vec<_> = fs::read_dir(&dir)
            .ok()?
            .flatten()
            .filter_map(|e| {
                e.metadata()
                    .ok()
                    .map(|m| (e.path(), m.len(), m.modified().ok()))
            })
            .collect();
        entries.sort_by_key(|e| e.2);
        let mut total: u64 = entries.iter().map(|e| e.1).sum();
        for (path, size, modified) in entries {
            let old = modified
                .and_then(|t| t.elapsed().ok())
                .is_some_and(|d| d.as_secs() >= crate::storage_files::LOG_DAYS * 86400);
            if (old || total > MAX_TOTAL)
                && !active.contains_key(&path)
                && !active.values().any(|segments| segments.contains(&path))
            {
                let _ = fs::remove_file(path);
                total = total.saturating_sub(size);
            }
        }
        let journal = Self {
            file: dir.join(format!("{}.jsonl", uuid::Uuid::new_v4())),
            state,
            run: req.run_id.clone(),
            session: req.session_id.clone(),
            seq: Mutex::new(0),
            authorization: Mutex::new(None),
        };
        active.insert(journal.file.clone(), Vec::new());
        drop(active);
        journal.write("start",json!({"agentId":req.agent.id,"protocol":req.agent.protocol,"cwd":req.cwd,"model":req.native_model.as_ref().or(req.profile.as_ref().map(|p|&p.model))}));
        Some(journal)
    }
    fn authorized(&self) -> bool {
        let Ok(meta) = fs::metadata(&self.state) else {
            return false;
        };
        let Ok(modified) = meta.modified() else {
            return false;
        };
        let Ok(mut cache) = self.authorization.lock() else {
            return false;
        };
        if let Some((stamp, len, allowed)) = *cache {
            if stamp == modified && len == meta.len() {
                return allowed;
            }
        }
        let allowed = enabled(&self.state);
        *cache = Some((modified, meta.len(), allowed));
        allowed
    }
    fn write(&self, kind: &str, data: Value) {
        // Recheck authorization so disabling a visualizer also stops an active run's recording.
        if !self.authorized() {
            return;
        }
        let Ok(mut seq) = self.seq.lock() else {
            return;
        };
        *seq += 1;
        if fs::metadata(&self.file).is_ok_and(|m| m.len() >= MAX_RUN) {
            // Readers enumerate all jsonl files; retain run/sequence identity
            // while rotating the segment rather than silently dropping events.
            let segment = self.file.with_file_name(format!("{}.jsonl", uuid::Uuid::new_v4()));
            let Ok(mut active) = ACTIVE_JOURNALS.lock() else { return };
            if fs::rename(&self.file, &segment).is_err() {
                return;
            }
            active.entry(self.file.clone()).or_default().push(segment);
        }
        let mut value = data;
        value["at"] = json!(now());
        value["seq"] = json!(*seq);
        value["kind"] = json!(kind);
        value["runId"] = json!(self.run);
        value["sessionId"] = json!(self.session);
        let mut options = fs::OpenOptions::new();
        options.create(true).append(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        if let Ok(mut f) = options.open(&self.file) {
            let _ = writeln!(f, "{value}");
        }
    }
    pub fn record(&self, kind: &str, data: &Value) {
        if let Some(value) = metadata(kind, data) {
            self.write(kind, value)
        }
    }
}
fn error_class(v: &Value) -> &'static str {
    let s = v.to_string().to_lowercase();
    if s.contains("invalid_argument") || s.contains("request contains an invalid argument") {
        "invalid_argument"
    } else if s.contains("quota") || s.contains("rate limit") || s.contains("usage limit") {
        "rate_limit"
    } else if s.contains("unauthorized") || s.contains("not logged") || s.contains("api key") {
        "authentication"
    } else {
        "agent_error"
    }
}
pub(crate) fn metadata(kind: &str, data: &Value) -> Option<Value> {
    let mut out = json!({});
    match kind {
        "text" | "thought" => {
            out["chars"] = json!(data["text"].as_str().map(str::len).unwrap_or(0));
        }
        "usage" => {
            for k in [
                "scope",
                "scopeId",
                "source",
                "inputTokens",
                "outputTokens",
                "cachedInputTokens",
                "cacheWriteInputTokens",
                "totalTokens",
                "contextUsed",
                "contextWindow",
                "costUsd",
            ] {
                if !data[k].is_null() {
                    out[k] = data[k].clone();
                }
            }
        }
        "tool" => {
            let typ = data["type"]
                .as_str()
                .or(data["kind"].as_str())
                .unwrap_or("tool");
            if typ == "reasoning" {
                return None;
            }
            let name = data["name"]
                .as_str()
                .or(data["toolName"].as_str())
                .unwrap_or(match typ {
                    "commandExecution" => "exec_command",
                    "fileChange" => "apply_patch",
                    "read" => "Read",
                    "edit" => "Edit",
                    "search" => "Grep",
                    "webSearch" => "WebSearch",
                    "mcpToolCall" => "mcp",
                    _ => typ,
                });
            out["tool"] = json!(name.chars().take(120).collect::<String>());
            out["id"] = data
                .get("id")
                .or(data.get("toolCallId"))
                .or(data.get("tool_use_id"))
                .cloned()
                .unwrap_or(Value::Null);
            out["status"] = data["status"].clone();
            let parsed = data["input"]
                .as_str()
                .or(data["rawInput"].as_str())
                .and_then(|s| serde_json::from_str::<Value>(s).ok());
            let input = parsed.as_ref().unwrap_or_else(|| {
                if data["input"].is_object() {
                    &data["input"]
                } else if data["rawInput"].is_object() {
                    &data["rawInput"]
                } else {
                    data
                }
            });
            for k in ["file_path", "path", "skill", "subagent_type"] {
                if let Some(s) = input[k].as_str() {
                    out[k] = json!(s.chars().take(1024).collect::<String>());
                }
            }
            if typ == "mcpToolCall" {
                out["tool"] = json!(format!(
                    "mcp__{}__{}",
                    data["server"].as_str().unwrap_or("mcp"),
                    data["tool"].as_str().unwrap_or("tool")
                ));
            }
            if let Some(locations) = data["locations"].as_array() {
                out["paths"] = json!(locations
                    .iter()
                    .filter_map(|c| c["path"].as_str())
                    .take(100)
                    .collect::<Vec<_>>());
            }
            if let Some(changes) = data["changes"].as_array() {
                out["paths"] = json!(changes
                    .iter()
                    .filter_map(|c| c["path"].as_str())
                    .take(100)
                    .collect::<Vec<_>>());
            }
            // Only a fixed shell-verb vocabulary survives; never persist supplied args.
            let command = input["command"]
                .as_str()
                .or(input["cmd"].as_str())
                .unwrap_or("");
            let words: Vec<_> = command.split_whitespace().take(2).collect();
            if let Some(first) = words.first() {
                if [
                    "git", "npm", "pnpm", "yarn", "cargo", "go", "pytest", "rg", "ls", "cat",
                    "curl", "make", "python", "node", "tsc",
                ]
                .contains(first)
                {
                    out["verb"] = json!(first);
                    if let Some(second) = words.get(1) {
                        if [
                            "test", "build", "check", "lint", "status", "diff", "log", "show",
                            "commit", "add", "install", "run",
                        ]
                        .contains(second)
                        {
                            out["verb"] = json!(format!("{first} {second}"));
                        }
                    }
                }
            }
            if data["status"] == "failed"
                || data["status"] == "error"
                || data["isError"] == true
                || data["exitCode"].as_i64().is_some_and(|c| c != 0)
            {
                out["error"] = json!(true);
                out["errorClass"] = json!("tool_error");
            }
        }
        "error" => {
            out["errorClass"] = json!(error_class(data));
        }
        "done" => {
            out["status"] = data["status"]
                .as_str()
                .map(|s| json!(s))
                .unwrap_or(json!("completed"));
            if !data["error"].is_null() {
                out["status"] = json!("failed");
                out["errorClass"] = json!(error_class(&data["error"]));
            }
        }
        "approval" | "approval_resolved" => {}
        _ => return None,
    };
    Some(out)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn full_segment_rotates_and_keeps_recording_the_same_run() {
        let dir = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        fs::create_dir_all(&dir).unwrap();
        let state = dir.join("workspace.json");
        fs::write(&state, json!({"plugins":[{"enabled":true,"manifest":{"permissions":["execution.read"]}}]}).to_string()).unwrap();
        let file = dir.join("active.jsonl");
        fs::File::create(&file).unwrap().set_len(MAX_RUN).unwrap();
        let journal = Journal { file: file.clone(), state, run: "run".into(), session: "session".into(), seq: Mutex::new(41), authorization: Mutex::new(None) };
        journal.write("done", json!({"status":"completed"}));
        let record: Value = serde_json::from_str(&fs::read_to_string(file).unwrap()).unwrap();
        assert_eq!(record["seq"], 42);
        assert_eq!(record["runId"], "run");
        assert_eq!(record["kind"], "done");
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 3);
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn strips_text_arguments_and_secrets() {
        let v=metadata("tool",&json!({"id":"a","type":"commandExecution","command":"npm test --token SECRET","output":"PRIVATE","env":{"KEY":"SECRET"}})).unwrap();
        assert_eq!(v["verb"], "npm test");
        assert!(!v.to_string().contains("SECRET"));
        assert!(!v.to_string().contains("PRIVATE"));
        assert_eq!(
            metadata("text", &json!({"text":"SECRET"})).unwrap(),
            json!({"chars":6})
        );
    }
    #[test]
    fn context_is_separate_and_failure_classified() {
        assert_eq!(
            metadata("error", &json!({"message":"usage limit reached SECRET"})).unwrap()
                ["errorClass"],
            "rate_limit"
        );
        let u = metadata(
            "usage",
            &json!({"scope":"context","contextUsed":100,"text":"SECRET"}),
        )
        .unwrap();
        assert!(u["totalTokens"].is_null());
        assert!(!u.to_string().contains("SECRET"));
    }
}
