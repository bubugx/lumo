//! Sanitized Lumo session catalog for execution visualizers. Raw messages and
//! credentials never cross this boundary; journals remain the precise source.
use serde_json::{json, Value};
use std::path::Path;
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
}
