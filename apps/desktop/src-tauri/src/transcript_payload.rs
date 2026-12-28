//! Lossless process-log storage for the renderer. Public answers stay inline;
//! large tool records and thoughts are private, immutable files fetched on open.
use flate2::{bufread::GzDecoder, write::GzEncoder, Compression};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    time::Duration,
};
const INLINE: usize = 16 * 1024;
const GZIP: [u8; 2] = [0x1f, 0x8b];
fn directory(root: &Path) -> PathBuf {
    root.join("transcript-payloads")
}
fn key(text: &str) -> String {
    format!("{:x}", Sha256::digest(text.as_bytes()))
}
pub(crate) fn valid_key(hash: &str) -> bool {
    hash.len() == 64
        && hash.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}
pub(crate) fn path(root: &Path, hash: &str) -> Result<PathBuf, String> {
    if !valid_key(hash) {
        return Err("执行记录引用无效".into());
    }
    Ok(directory(root).join(format!("{hash}.txt")))
}
fn compress(text: &str) -> std::io::Result<Vec<u8>> {
    let mut encoder = GzEncoder::new(Vec::new(), Compression::fast());
    encoder.write_all(text.as_bytes())?;
    encoder.finish()
}
fn write_payload(file: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let temporary = file.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut target = options.open(&temporary)?;
    let written = target.write_all(bytes).and_then(|_| target.sync_all());
    drop(target);
    let result = written.and_then(|_| fs::rename(&temporary, file));
    if result.is_err() {
        let _ = fs::remove_file(temporary);
    }
    #[cfg(unix)]
    if result.is_ok() {
        fs::File::open(file.parent().expect("payload has a parent"))?.sync_all()?;
    }
    result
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
    match open_payload(&file) {
        Ok(input) => {
            let existing = decode_payload(input).map_err(|e| e.to_string())?;
            if existing != text {
                return Err("已有完整执行记录校验失败，原会话未被覆盖".into());
            }
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            let compressed = compress(text).map_err(|e| e.to_string())?;
            let bytes = if compressed.len() < text.len() { &compressed } else { text.as_bytes() };
            write_payload(&file, bytes).map_err(|e| e.to_string())?;
        }
        Err(e) => return Err(e.to_string()),
    }
    Ok(hash)
}
fn open_payload(file: &Path) -> std::io::Result<BufReader<fs::File>> {
    if !fs::symlink_metadata(file)?.is_file() {
        return Err(std::io::Error::new(std::io::ErrorKind::InvalidData, "执行记录必须是普通文件"));
    }
    Ok(BufReader::new(fs::File::open(file)?))
}
fn decode_payload(input: BufReader<fs::File>) -> std::io::Result<String> {
    decode_bounded(input, u64::MAX)
}

fn decode_bounded(mut input: BufReader<fs::File>, limit: u64) -> std::io::Result<String> {
    let mut text = String::new();
    if input.fill_buf()?.starts_with(&GZIP) {
        GzDecoder::new(&mut input)
            .take(limit)
            .read_to_string(&mut text)?;
    } else {
        input.take(limit).read_to_string(&mut text)?;
    }
    Ok(text)
}
pub fn read(root: &Path, hash: &str) -> Result<String, String> {
    let file = path(root, hash)?;
    let text = open_payload(&file).and_then(decode_payload)
        .map_err(|e| format!("完整执行记录不可用：{e}"))?;
    if key(&text) != hash {
        return Err("完整执行记录校验失败".into());
    }
    Ok(text)
}
fn compress_legacy(file: &Path, hash: &str) -> std::io::Result<()> {
    let mut input = open_payload(file)?;
    if input.fill_buf()?.starts_with(&GZIP) {
        return Ok(());
    }
    let mut text = String::new();
    input.read_to_string(&mut text)?;
    drop(input);
    if key(&text) != hash {
        return Err(std::io::Error::new(std::io::ErrorKind::InvalidData, "完整执行记录校验失败"));
    }
    let bytes = compress(&text)?;
    if bytes.len() + 4096 <= text.len() {
        write_payload(file, &bytes)?;
    }
    Ok(())
}
// An interrupted archive can leave a uniquely named temporary file. Only
// discard an old duplicate after verifying the published content. Indexed
// .txt files may belong to backups and must never be expired by age.
fn prune_duplicate(file: &Path, hash: &str, now: std::time::SystemTime) -> std::io::Result<()> {
    const LIMIT: u64 = 8 * 1024 * 1024;
    let meta = fs::symlink_metadata(file)?;
    if !meta.is_file()
        || meta.len() > LIMIT
        || !now
            .duration_since(meta.modified()?)
            .is_ok_and(|age| age.as_secs() >= 86400)
    {
        return Ok(());
    }
    #[cfg(unix)]
    if std::os::unix::fs::MetadataExt::nlink(&meta) != 1 {
        return Ok(());
    }
    let mut temp = open_payload(file)?;
    if temp.get_ref().try_lock().is_err() {
        return Ok(());
    }
    let result = (|| {
        let published = file.with_file_name(format!("{hash}.txt"));
        let stored = open_payload(&published)?;
        if stored.get_ref().metadata()?.len() != meta.len() {
            return Ok(());
        }
        let text = decode_bounded(stored, LIMIT + 1)?;
        if text.len() as u64 > LIMIT || key(&text) != hash {
            return Ok(());
        }
        let mut candidate = Vec::new();
        let mut confirmed = Vec::new();
        (&mut temp).take(LIMIT + 1).read_to_end(&mut candidate)?;
        open_payload(&published)?
            .take(LIMIT + 1)
            .read_to_end(&mut confirmed)?;
        let current = fs::symlink_metadata(file)?;
        if candidate.len() as u64 == meta.len()
            && candidate == confirmed
            && current.is_file()
            && current.len() == meta.len()
            && current.modified()? == meta.modified()?
        {
            fs::remove_file(file)?;
        }
        Ok(())
    })();
    // Close alone can leave the lock held briefly by a process spawned concurrently.
    result.and(temp.get_ref().unlock())
}

fn temporary_key(name: &str) -> Option<&str> {
    let (hash, id) = name.strip_suffix(".tmp")?.split_once('.')?;
    (valid_key(hash) && crate::storage_files::is_writer_id(id)).then_some(hash)
}

#[cfg(feature = "desktop")]
pub fn start_maintenance(root: PathBuf) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(60)).await;
        let dir = directory(&root);
        if !fs::symlink_metadata(&dir).is_ok_and(|metadata| metadata.is_dir()) {
            return;
        }
        let Ok(mut entries) = fs::read_dir(dir) else { return; };
        loop {
            let Ok((remaining, done)) = tauri::async_runtime::spawn_blocking(move || {
                let mut inspected_bytes = 0;
                for _ in 0..64 {
                    let Some(entry) = entries.next() else { return (entries, true); };
                    let Ok(entry) = entry else { continue; };
                    let name = entry.file_name();
                    if let Some(hash) = name.to_str().and_then(temporary_key) {
                        let _ = prune_duplicate(&entry.path(), hash, std::time::SystemTime::now());
                        // At most one duplicate check per background batch.
                        break;
                    }
                    let Some(hash) = name.to_str().and_then(|name| name.strip_suffix(".txt")).filter(|hash| valid_key(hash)) else { continue; };
                    if let Ok(metadata) = fs::symlink_metadata(entry.path()) {
                        if metadata.is_file() && metadata.len() > 4096 {
                            let _ = compress_legacy(&entry.path(), hash);
                            inspected_bytes += metadata.len();
                            if inspected_bytes >= 32 * 1024 * 1024 { break; }
                        }
                    }
                }
                (entries, false)
            }).await else { return; };
            if done { return; }
            entries = remaining;
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
    });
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
pub fn compact_message(root: &Path, message: &mut Value) -> Result<bool, String> {
    if ["thinking", "approval"]
        .iter()
        .any(|status| message["status"] == *status)
    {
        return Ok(false);
    }
    let mut changed = false;
    for b in message
        .get_mut("blocks")
        .and_then(Value::as_array_mut)
        .into_iter()
        .flatten()
    {
        changed |= compact_block(root, b)?;
    }
    Ok(changed)
}

pub(crate) fn compact_block(root: &Path, b: &mut Value) -> Result<bool, String> {
    if !["tool", "thought", "log"]
        .iter()
        .any(|kind| b["type"] == *kind)
        || b.get("textSource").is_some()
    {
        return Ok(false);
    }
    let text = b["text"].as_str().unwrap_or("");
    if text.len() <= INLINE {
        return Ok(false);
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
    Ok(true)
}

pub fn compact(root: &Path, snapshot: &mut Value) -> Result<bool, String> {
    let mut changed = false;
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
            changed |= compact_message(root, m)?;
        }
    }
    Ok(changed)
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
#[cfg(feature = "desktop")]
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
#[cfg(feature = "desktop")]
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
#[cfg(feature = "desktop")]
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
    fn duplicate_cleanup_requires_published_verified_bytes_and_an_old_unlocked_writer_temp() {
        let root = std::env::temp_dir().join(format!("lumo-payload-{}", uuid::Uuid::new_v4()));
        let hash = archive(&root, &"long output".repeat(2000)).unwrap();
        let published = path(&root, &hash).unwrap();
        let name = format!("{hash}.{}.tmp", uuid::Uuid::new_v4());
        assert_eq!(temporary_key(&name), Some(hash.as_str()));
        assert!(temporary_key(&format!("{hash}.custom.tmp")).is_none());
        assert!(temporary_key(&format!("unrelated.{}.tmp", uuid::Uuid::new_v4())).is_none());
        let temp = directory(&root).join(name);
        let bytes = fs::read(&published).unwrap();
        fs::write(&temp, &bytes).unwrap();
        let now = fs::metadata(&temp).unwrap().modified().unwrap();
        let later = now + Duration::from_secs(90000);
        prune_duplicate(&temp, &hash, now).unwrap();
        assert!(temp.exists());
        let held = fs::File::open(&temp).unwrap();
        held.lock().unwrap();
        prune_duplicate(&temp, &hash, later).unwrap();
        assert!(temp.exists());
        held.unlock().unwrap();
        drop(held);
        fs::remove_file(&published).unwrap();
        assert!(prune_duplicate(&temp, &hash, later).is_err());
        assert!(temp.exists());
        fs::write(&published, vec![0; bytes.len()]).unwrap();
        prune_duplicate(&temp, &hash, later).unwrap();
        assert!(temp.exists());
        fs::write(&published, &bytes).unwrap();
        prune_duplicate(&temp, &hash, later).unwrap();
        assert!(!temp.exists());
        assert_eq!(read(&root, &hash).unwrap(), "long output".repeat(2000));
        fs::remove_dir_all(root).unwrap();
    }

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
    fn legacy_payload_is_replaced_atomically_while_readers_keep_the_same_text() {
        let root = std::env::temp_dir().join(format!("lumo-trace-migrate-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(directory(&root)).unwrap();
        let text = "执行记录😀\n".repeat(40_000);
        let hash = key(&text);
        let file = path(&root, &hash).unwrap();
        fs::write(&file, &text).unwrap();
        assert_eq!(read(&root, &hash).unwrap(), text);
        std::thread::scope(|scope| {
            let reader = scope.spawn(|| {
                for _ in 0..8 {
                    assert_eq!(read(&root, &hash).unwrap(), text);
                }
            });
            compress_legacy(&file, &hash).unwrap();
            reader.join().unwrap();
        });
        let stored = fs::read(&file).unwrap();
        assert!(stored.starts_with(&GZIP));
        assert!(stored.len() < text.len() / 10);
        assert_eq!(archive(&root, &text).unwrap(), hash);
        assert_eq!(fs::read(&file).unwrap(), stored);
        fs::write(&file, "damaged legacy file").unwrap();
        assert!(compress_legacy(&file, &hash).is_err());
        assert_eq!(fs::read(&file).unwrap(), b"damaged legacy file");
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn corrupt_existing_payload_never_replaces_the_original_message() {
        let root =
            std::env::temp_dir().join(format!("lumo-trace-corrupt-{}", uuid::Uuid::new_v4()));
        let text = "日志".repeat(20000);
        let hash = archive(&root, &text).unwrap();
        let file = path(&root, &hash).unwrap();
        let mut compressed = fs::read(&file).unwrap();
        assert!(compressed.starts_with(&GZIP));
        compressed.truncate(compressed.len() - 5);
        fs::write(&file, &compressed).unwrap();
        let mut original = json!({"blocks":[{"id":"t","type":"tool","text":text}]});
        let before = original.clone();
        assert!(compact_message(&root, &mut original).is_err());
        assert_eq!(original, before);
        assert!(read(&root, &hash).is_err());
        assert_eq!(fs::read(&file).unwrap(), compressed);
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
