//! Room-scoped, bounded staging for attachments from paired clients.
use super::str_arg;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    fs::{self, OpenOptions},
    io::{Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    time::Duration,
};

const MAX_FILE: u64 = 20 * 1024 * 1024;
const MAX_TOTAL: u64 = 50 * 1024 * 1024;
const MAX_FILES: usize = 12;
const CHUNK_SIZE: usize = 262144;

#[derive(Serialize, Deserialize)]
struct Upload {
    name: String,
    size: u64,
}

fn directory(file: &Path, room: &str) -> Result<PathBuf, String> {
    let root = file.parent().ok_or("用户数据目录不存在")?;
    Ok(root
        .join("remote-uploads")
        .join(crate::host_store::fingerprint(&json!(room))))
}

fn checked_id(id: &str) -> Result<(), String> {
    let parsed = uuid::Uuid::parse_str(id).map_err(|_| "附件标识格式无效")?;
    if parsed.to_string() != id {
        return Err("附件标识格式无效".into());
    }
    Ok(())
}

fn read_meta(dir: &Path) -> Result<Upload, String> {
    serde_json::from_slice(&fs::read(dir.join("meta.json")).map_err(|_| "附件不存在或已过期")?)
        .map_err(|_| "附件元数据无效".into())
}

fn mime(bytes: &[u8]) -> String {
    if let Ok(format) = image::guess_format(bytes) {
        format.to_mime_type().into()
    } else if bytes.starts_with(b"%PDF-") {
        "application/pdf".into()
    } else if std::str::from_utf8(bytes).is_ok() {
        "text/plain".into()
    } else {
        "application/octet-stream".into()
    }
}

pub(super) fn dispatch(
    file: &Path,
    room: &str,
    method: &str,
    args: &Value,
) -> Result<Value, String> {
    let id = str_arg(args, "uploadId")?;
    checked_id(id)?;
    let root = directory(file, room)?;
    let dir = root.join(id);
    match method {
        "native_upload_begin" => {
            let name = str_arg(args, "name")?;
            let size = args["size"]
                .as_u64()
                .filter(|size| *size <= MAX_FILE)
                .ok_or("单个附件不能超过 20 MB")?;
            if name.len() > 255
                || name.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|'])
                || name.ends_with(['.', ' '])
                || name.chars().any(char::is_control)
                || matches!(name, "." | "..")
            {
                return Err("附件文件名无效".into());
            }
            fs::create_dir_all(&root).map_err(|e| e.to_string())?;
            let mut count = 0;
            let mut total = 0;
            for entry in fs::read_dir(&root).map_err(|e| e.to_string())?.flatten() {
                let path = entry.path();
                if entry
                    .metadata()
                    .ok()
                    .and_then(|meta| meta.modified().ok())
                    .and_then(|at| at.elapsed().ok())
                    .is_some_and(|age| age > Duration::from_secs(86400))
                {
                    fs::remove_dir_all(&path).map_err(|e| e.to_string())?;
                    continue;
                }
                if path == dir {
                    continue;
                }
                if let Ok(meta) = read_meta(&path) {
                    count += 1;
                    total += meta.size;
                }
            }
            if let Ok(old) = read_meta(&dir) {
                if old.name != name || old.size != size {
                    return Err("附件标识已经使用".into());
                }
            } else {
                if count >= MAX_FILES || total + size > MAX_TOTAL {
                    return Err("最多上传 12 个附件，总大小 50 MB".into());
                }
                fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
                fs::write(dir.join("data"), []).map_err(|e| e.to_string())?;
                fs::write(
                    dir.join("meta.json"),
                    serde_json::to_vec(&Upload {
                        name: name.into(),
                        size,
                    })
                    .map_err(|e| e.to_string())?,
                )
                .map_err(|e| e.to_string())?;
            }
            Ok(json!({"id":id,"chunkSize":CHUNK_SIZE,"resumable":true}))
        }
        "native_upload_chunk" => {
            let meta = read_meta(&dir)?;
            let offset = args["offset"].as_u64().ok_or("附件偏移无效")?;
            let data = str_arg(args, "data")?;
            if data.len() > CHUNK_SIZE {
                return Err("附件数据块过大".into());
            }
            let bytes = STANDARD.decode(data).map_err(|_| "附件内容无效")?;
            let end = offset
                .checked_add(bytes.len() as u64)
                .filter(|end| *end <= meta.size)
                .ok_or("附件超出声明大小")?;
            let mut data = OpenOptions::new()
                .read(true)
                .write(true)
                .open(dir.join("data"))
                .map_err(|e| e.to_string())?;
            let length = data.metadata().map_err(|e| e.to_string())?.len();
            if end <= length {
                data.seek(SeekFrom::Start(offset))
                    .map_err(|e| e.to_string())?;
                let mut previous = vec![0; bytes.len()];
                data.read_exact(&mut previous).map_err(|e| e.to_string())?;
                if bytes != previous {
                    return Err("重复附件数据不一致".into());
                }
            } else if offset == length {
                if let Err(error) = data
                    .seek(SeekFrom::End(0))
                    .and_then(|_| data.write_all(&bytes))
                    .and_then(|_| data.sync_data())
                {
                    let _ = data.set_len(length);
                    return Err(error.to_string());
                }
            } else {
                return Err("附件传输进度不一致".into());
            }
            Ok(json!({"received":end}))
        }
        "native_upload_finish" => {
            let meta = read_meta(&dir)?;
            let bytes = fs::read(dir.join("data")).map_err(|e| e.to_string())?;
            if bytes.len() as u64 != meta.size {
                return Err("附件尚未传输完成".into());
            }
            Ok(json!({"id":id,"name":meta.name,"size":meta.size,"mime":mime(&bytes)}))
        }
        "native_upload_remove" => {
            match fs::remove_dir_all(dir) {
                Ok(()) => (),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => (),
                Err(error) => return Err(error.to_string()),
            }
            Ok(json!({"ok":true}))
        }
        _ => Err("附件操作无效".into()),
    }
}

#[cfg(feature = "desktop")]
pub(crate) fn read_complete(file: &Path, room: &str, id: &str, limit: usize) -> Result<Vec<u8>, String> {
    checked_id(id)?;
    let dir = directory(file, room)?.join(id);
    let meta = read_meta(&dir)?;
    if meta.size == 0 || meta.size > limit as u64 {
        return Err("群附件总大小不能超过 2 MiB".into());
    }
    let data = fs::read(dir.join("data")).map_err(|e| e.to_string())?;
    if data.len() as u64 != meta.size {
        return Err("附件尚未传输完成".into());
    }
    Ok(data)
}

pub(crate) fn import(
    file: &Path,
    room: &str,
    args: &Value,
    user: &mut Value,
    target: &Path,
) -> Result<(), String> {
    let Some(ids) = args.get("uploadIds") else {
        return Ok(());
    };
    let ids = ids
        .as_array()
        .filter(|ids| ids.len() <= MAX_FILES)
        .ok_or("附件列表无效")?;
    let mut attachments = user["attachments"].as_array().cloned().unwrap_or_default();
    let mut total = attachments
        .iter()
        .filter_map(|a| a["size"].as_u64())
        .sum::<u64>();
    let root = directory(file, room)?;
    let mut imported = std::collections::HashSet::new();
    for id in ids {
        let id = id.as_str().ok_or("附件标识无效")?;
        checked_id(id)?;
        if !imported.insert(id) {
            continue;
        }
        let dir = root.join(id);
        let meta = read_meta(&dir)?;
        if attachments.len() >= MAX_FILES || total + meta.size > MAX_TOTAL {
            return Err("最多 12 个附件，总大小 50 MB".into());
        }
        let bytes = fs::read(dir.join("data")).map_err(|e| e.to_string())?;
        if bytes.len() as u64 != meta.size {
            return Err("附件尚未传输完成".into());
        }
        total += meta.size;
        attachments.push(
            serde_json::to_value(crate::attachments::save(target, &meta.name, &bytes)?)
                .map_err(|e| e.to_string())?,
        );
    }
    user["attachments"] = json!(attachments);
    Ok(())
}
