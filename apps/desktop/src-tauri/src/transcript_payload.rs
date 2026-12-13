//! Lossless process-log storage for the renderer. Public answers stay inline;
//! large tool records and thoughts are private, immutable files fetched on open.
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};
const INLINE: usize = 16 * 1024;
fn directory(root: &Path) -> PathBuf {
    root.join("transcript-payloads")
}
fn key(text: &str) -> String {
    format!("{:x}", Sha256::digest(text.as_bytes()))
}
fn path(root: &Path, hash: &str) -> Result<PathBuf, String> {
    if hash.len() != 64
        || !hash
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
    {
        return Err("执行记录引用无效".into());
    }
    Ok(directory(root).join(format!("{hash}.txt")))
}
fn archive(root: &Path, text: &str) -> Result<String, String> {
    let hash = key(text);
    let file = path(root, &hash)?;
    fs::create_dir_all(directory(root)).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(directory(root), fs::Permissions::from_mode(0o700))
            .map_err(|e| e.to_string())?;
    }
    if file.exists() {
        let meta = fs::symlink_metadata(&file).map_err(|e| e.to_string())?;
        if !meta.file_type().is_file()
            || meta.len() != text.len() as u64
            || fs::read(&file).map_err(|e| e.to_string())? != text.as_bytes()
        {
            return Err("已有完整执行记录校验失败，原会话未被覆盖".into());
        }
    } else {
        let temporary = file.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
        let mut options = fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut target = options.open(&temporary).map_err(|e| e.to_string())?;
        target
            .write_all(text.as_bytes())
            .and_then(|_| target.sync_all())
            .map_err(|e| e.to_string())?;
        fs::rename(temporary, &file).map_err(|e| e.to_string())?;
    }
    Ok(hash)
}
pub fn read(root: &Path, hash: &str) -> Result<String, String> {
    let file = path(root, hash)?;
    if fs::symlink_metadata(&file)
        .map_err(|e| e.to_string())?
        .file_type()
        .is_symlink()
    {
        return Err("执行记录引用不能是链接".into());
    }
    let text = fs::read_to_string(file).map_err(|e| format!("完整执行记录不可用：{e}"))?;
    if key(&text) != hash {
        return Err("完整执行记录校验失败".into());
    }
    Ok(text)
}
fn short(text: &str, max: usize) -> String {
    let value: String = text.chars().take(max).collect();
    if value.len() < text.len() {
        format!("{value}\n[完整内容按需读取]")
    } else {
        value
    }
}
fn preview(value: &Value, depth: usize) -> Value {
    if value["type"] == "collabAgentToolCall" {
        // Keep every child identity and status available to the session summary.
        let mut summary = value.clone();
        if let Some(prompt) = value["prompt"].as_str() {
            summary["prompt"] = json!(short(prompt, 500));
        }
        if let Some(states) = summary["agentsStates"].as_object_mut() {
            for state in states.values_mut() {
                if let Some(message) = state["message"].as_str() {
                    state["message"] = json!(short(message, 180));
                }
            }
        }
        return summary;
    }
    match value {
        Value::String(s) => json!(short(s, if depth < 2 { 500 } else { 180 })),
        Value::Array(a) => Value::Array(a.iter().take(8).map(|v| preview(v, depth + 1)).collect()),
        Value::Object(o) if depth < 4 => Value::Object(
            o.iter()
                .take(40)
                .map(|(k, v)| (k.clone(), preview(v, depth + 1)))
                .collect(),
        ),
        Value::Object(_) => json!("[完整内容按需读取]"),
        other => other.clone(),
    }
}
pub fn compact_message(root: &Path, message: &mut Value) -> Result<(), String> {
    if ["thinking", "approval"]
        .iter()
        .any(|status| message["status"] == *status)
    {
        return Ok(());
    }
    for b in message
        .get_mut("blocks")
        .and_then(Value::as_array_mut)
        .into_iter()
        .flatten()
    {
        if !["tool", "thought", "log"]
            .iter()
            .any(|kind| b["type"] == *kind)
            || b.get("textSource").is_some()
        {
            continue;
        }
        let text = b["text"].as_str().unwrap_or("");
        if text.len() <= INLINE {
            continue;
        }
        let hash = archive(root, text)?;
        let bytes = text.len();
        let display = if b["type"] == "tool" {
            serde_json::from_str::<Value>(text)
                .ok()
                .map(|v| preview(&v, 0).to_string())
                .unwrap_or_else(|| short(text, 1200))
        } else {
            short(text, 1200)
        };
        b["text"] = json!(display);
        b["textSource"] = json!(hash);
        b["textBytes"] = json!(bytes);
        if let Some(title) = b["title"].as_str().filter(|s| s.len() > 800) {
            let hash = archive(root, title)?;
            let display = short(title, 240);
            b["title"] = json!(display);
            b["titleSource"] = json!(hash);
        }
    }
    Ok(())
}
pub fn compact(root: &Path, snapshot: &mut Value) -> Result<(), String> {
    for s in snapshot
        .get_mut("sessions")
        .and_then(Value::as_array_mut)
        .into_iter()
        .flatten()
    {
        for m in s
            .get_mut("messages")
            .and_then(Value::as_array_mut)
            .into_iter()
            .flatten()
        {
            compact_message(root, m)?;
        }
    }
    Ok(())
}
pub fn expand_message(root: &Path, message: &mut Value) -> Result<(), String> {
    for b in message
        .get_mut("blocks")
        .and_then(Value::as_array_mut)
        .into_iter()
        .flatten()
    {
        for (source, field) in [("textSource", "text"), ("titleSource", "title")] {
            if let Some(hash) = b[source].as_str() {
                b[field] = json!(read(root, hash)?);
                if let Some(o) = b.as_object_mut() {
                    o.remove(source);
                }
            }
        }
        if let Some(o) = b.as_object_mut() {
            o.remove("textBytes");
        }
    }
    Ok(())
}
pub fn expand(root: &Path, snapshot: &mut Value) -> Result<(), String> {
    for s in snapshot
        .get_mut("sessions")
        .and_then(Value::as_array_mut)
        .into_iter()
        .flatten()
    {
        for m in s
            .get_mut("messages")
            .and_then(Value::as_array_mut)
            .into_iter()
            .flatten()
        {
            expand_message(root, m)?;
        }
    }
    Ok(())
}
#[tauri::command]
pub async fn read_transcript_text(
    state: tauri::State<'_, crate::Hub>,
    view: tauri::Webview,
    hash: String,
) -> Result<String, String> {
    if !matches!(view.label(), "main" | "pet") {
        return Err("只有客户端能读取执行记录".into());
    }
    let root = state.file.parent().ok_or("会话目录不存在")?.to_owned();
    tauri::async_runtime::spawn_blocking(move || read(&root, &hash))
        .await
        .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn archive_transcript_message(
    state: tauri::State<'_, crate::Hub>,
    view: tauri::Webview,
    request: tauri::ipc::Request<'_>,
) -> Result<Value, String> {
    if !matches!(view.label(), "main" | "pet") {
        return Err("只有客户端能保存执行记录".into());
    }
    let bytes = match request.body() {
        tauri::ipc::InvokeBody::Raw(b) => b.clone(),
        _ => return Err("执行记录需要二进制数据".into()),
    };
    if !matches!(view.label(), "main" | "pet") {
        return Err("只有客户端能读取执行记录".into());
    }
    let root = state.file.parent().ok_or("会话目录不存在")?.to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        let mut message: Value = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
        compact_message(&root, &mut message)?;
        Ok(message)
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn transcript_digests(
    state: tauri::State<'_, crate::Hub>,
    view: tauri::Webview,
    mut messages: Vec<Value>,
) -> Result<Value, String> {
    if !matches!(view.label(), "main" | "pet") {
        return Err("只有客户端能读取执行记录".into());
    }
    let root = state.file.parent().ok_or("会话目录不存在")?.to_owned();
    tauri::async_runtime::spawn_blocking(move||{for m in &mut messages{expand_message(&root,m)?;}let last=messages.pop().ok_or("缺少用户消息")?;
        let history=messages.iter().map(crate::checkpoints::turns::semantic).collect::<Result<Vec<_>,_>>()?;
        Ok(json!({"historyDigest":crate::host_store::fingerprint(&json!(history)),"userDigest":crate::host_store::fingerprint(&crate::checkpoints::turns::semantic(&last)?)}))
    }).await.map_err(|e|e.to_string())?
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn compacted_subagent_records_keep_all_child_identities_and_statuses() {
        let root = std::env::temp_dir().join(format!("lumo-subagents-{}", uuid::Uuid::new_v4()));
        let ids: Vec<_> = (0..45).map(|i| format!("child-{i}")).collect();
        let states: serde_json::Map<String, Value> = ids.iter().map(|id| (
            id.clone(), json!({"status":"completed","message":"完整结果".repeat(1000)})
        )).collect();
        let original = json!({"status":"completed","blocks":[{"id":"wait","type":"tool","text":json!({
            "type":"collabAgentToolCall","tool":"wait","receiverThreadIds":ids,
            "agentsStates":states,"prompt":"完整任务".repeat(1000)
        }).to_string()}]});
        let mut compacted = original.clone();
        compact_message(&root, &mut compacted).unwrap();
        let data: Value = serde_json::from_str(compacted["blocks"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(data["receiverThreadIds"], json!(ids));
        assert_eq!(data["agentsStates"].as_object().unwrap().len(), 45);
        for id in &ids { assert_eq!(data["agentsStates"][id]["status"], "completed"); }
        assert!(compacted["blocks"][0]["textSource"].is_string());
        expand_message(&root, &mut compacted).unwrap();
        assert_eq!(compacted, original);
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn corrupt_existing_payload_never_replaces_the_original_message() {
        let root =
            std::env::temp_dir().join(format!("lumo-trace-corrupt-{}", uuid::Uuid::new_v4()));
        let text = "日志".repeat(20000);
        let hash = archive(&root, &text).unwrap();
        fs::write(path(&root, &hash).unwrap(), "corrupt").unwrap();
        let mut original = json!({"blocks":[{"id":"t","type":"tool","text":text}]});
        let before = original.clone();
        assert!(compact_message(&root, &mut original).is_err());
        assert_eq!(original, before);
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn legacy_messages_and_empty_workspaces_remain_exactly_unchanged() {
        let root = std::env::temp_dir();
        for original in [
            Value::Null,
            json!({"sessions":[{"messages":[{"text":"legacy"}]}]}),
        ] {
            let mut value = original.clone();
            compact(&root, &mut value).unwrap();
            expand(&root, &mut value).unwrap();
            assert_eq!(value, original);
        }
    }
    #[test]
    fn large_process_logs_roundtrip_without_changing_semantic_history() {
        let root = std::env::temp_dir().join(format!("lumo-trace-{}", uuid::Uuid::new_v4()));
        let original = json!({"sessions":[{"messages":[{"id":"m","role":"assistant","blocks":[{"id":"t","type":"tool","text":json!({"command":"x".repeat(2000),"output":"中文日志".repeat(20000)}).to_string(),"title":"x".repeat(2000)},{"id":"a","type":"text","text":"完整交付".repeat(20000)}]}]}]});
        let mut compacted = original.clone();
        compact(&root, &mut compacted).unwrap();
        assert!(
            compacted["sessions"][0]["messages"][0]["blocks"][0]["text"]
                .as_str()
                .unwrap()
                .len()
                < INLINE
        );
        assert!(compacted.to_string().len() < original.to_string().len());
        assert_eq!(
            compacted["sessions"][0]["messages"][0]["blocks"][1],
            original["sessions"][0]["messages"][0]["blocks"][1]
        );
        expand(&root, &mut compacted).unwrap();
        assert_eq!(compacted, original);
        assert!(read(&root, "../secret").is_err());
        fs::remove_dir_all(root).unwrap();
    }
}
