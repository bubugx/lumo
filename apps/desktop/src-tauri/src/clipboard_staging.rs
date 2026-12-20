use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Deserialize;
use std::{
    collections::HashMap,
    fs::{self, OpenOptions},
    io::Write,
    path::{Component, Path, PathBuf},
    sync::{LazyLock, Mutex},
    time::{Duration, Instant},
};
use tauri::{Manager, Webview};
use uuid::Uuid;

const MAX_FILE: u64 = 128 * 1024 * 1024;
const MAX_PAGE: usize = 144 * 1024;
const RETENTION: Duration = Duration::from_secs(24 * 60 * 60);
const TRANSFER_TIMEOUT: Duration = Duration::from_secs(120);
static TRANSFERS: LazyLock<Mutex<HashMap<PathBuf, Stage>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

struct Stage {
    directory: PathBuf,
    name: String,
    size: u64,
    written: u64,
    touched: Instant,
    keep: bool,
}

impl Drop for Stage {
    fn drop(&mut self) {
        if !self.keep {
            let _ = fs::remove_dir_all(&self.directory);
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CopyRequest {
    transfer_id: Uuid,
    #[serde(flatten)]
    operation: Operation,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Operation {
    Cancel { cancel: bool },
    Write(Page),
}

#[derive(Deserialize)]
struct Page {
    name: String,
    size: u64,
    offset: u64,
    data: String,
    complete: bool,
}

fn safe_name(name: &str) -> bool {
    if name.is_empty()
        || name.len() > 255
        || name
            .chars()
            .any(|c| c.is_control() || c == '/' || c == '\\')
        || !matches!(
            Path::new(name).components().next(),
            Some(Component::Normal(_))
        )
    {
        return false;
    }
    #[cfg(windows)]
    {
        if name.ends_with([' ', '.']) || name.contains(['<', '>', ':', '"', '|', '?', '*']) {
            return false;
        }
        let first = name
            .split('.')
            .next()
            .unwrap_or_default()
            .to_ascii_uppercase();
        if matches!(first.as_str(), "CON" | "PRN" | "AUX" | "NUL")
            || ((first.starts_with("COM") || first.starts_with("LPT"))
                && matches!(
                    &first[3..],
                    "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
                ))
        {
            return false;
        }
    }
    true
}

fn stage_page(
    transfers: &mut HashMap<PathBuf, Stage>,
    directory: &Path,
    page: Page,
) -> Result<Option<Stage>, String> {
    if !safe_name(&page.name) {
        return Err("文件名无效".into());
    }
    if page.size > MAX_FILE || page.data.len() > MAX_PAGE / 3 * 4 {
        return Err("文件超过远程取回上限".into());
    }
    let bytes = STANDARD.decode(&page.data).map_err(|_| "文件数据无效")?;
    let end = page
        .offset
        .checked_add(bytes.len() as u64)
        .ok_or("文件读取位置无效")?;
    if end > page.size
        || page.complete != (end == page.size)
        || (bytes.is_empty() && page.size != 0)
    {
        return Err("文件传输未完成".into());
    }
    if page.offset == 0 {
        let parent = directory.parent().ok_or("缓存目录无效")?;
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            fs::DirBuilder::new()
                .mode(0o700)
                .create(directory)
                .map_err(|e| e.to_string())?;
        }
        #[cfg(not(unix))]
        fs::create_dir(directory).map_err(|e| e.to_string())?;
        transfers.insert(
            directory.to_path_buf(),
            Stage {
                directory: directory.to_path_buf(),
                name: page.name.clone(),
                size: page.size,
                written: 0,
                touched: Instant::now(),
                keep: false,
            },
        );
    }
    let transfer = transfers.get_mut(directory).ok_or("文件传输已失效")?;
    if transfer.written != page.offset || transfer.size != page.size || transfer.name != page.name {
        return Err("文件传输已变化".into());
    }
    let partial = directory.join("partial");
    OpenOptions::new()
        .create_new(page.offset == 0)
        .append(true)
        .open(&partial)
        .and_then(|mut file| file.write_all(&bytes))
        .map_err(|e| e.to_string())?;
    transfer.written = end;
    transfer.touched = Instant::now();
    if !page.complete {
        return Ok(None);
    }
    let output = directory.join("file");
    fs::create_dir(&output).map_err(|e| e.to_string())?;
    fs::rename(partial, output.join(&transfer.name)).map_err(|e| e.to_string())?;
    Ok(transfers.remove(directory))
}

fn clean_replaced(root: &Path, current: &Path, pending: &HashMap<PathBuf, Stage>) {
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path != current
            && !pending.contains_key(&path)
            && entry
                .file_name()
                .to_str()
                .is_some_and(|name| Uuid::parse_str(name).is_ok())
            && entry.file_type().is_ok_and(|kind| kind.is_dir())
            && entry
                .metadata()
                .and_then(|m| m.modified())
                .ok()
                .and_then(|time| time.elapsed().ok())
                .is_some_and(|age| age >= RETENTION)
        {
            let _ = fs::remove_dir_all(path);
        }
    }
}

#[tauri::command]
pub async fn copy_remote_file_to_clipboard(
    view: Webview,
    request: CopyRequest,
) -> Result<(), String> {
    if view.label() != "main" || view.window().label() != "main" {
        return Err("只有工作台可以复制文件".into());
    }
    let root = view
        .app_handle()
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("clipboard-files");
    let directory = root.join(request.transfer_id.to_string());
    tauri::async_runtime::spawn_blocking(move || {
        let mut transfers = TRANSFERS.lock().map_err(|_| "文件传输忙碌，请重试")?;
        transfers.retain(|_, pending| pending.touched.elapsed() < TRANSFER_TIMEOUT);
        match request.operation {
            Operation::Cancel { cancel } => {
                if !cancel {
                    return Err("文件传输操作无效".into());
                }
                transfers.remove(&directory);
            }
            Operation::Write(page) => {
                if let Some(mut ready) = stage_page(&mut transfers, &directory, page)? {
                    crate::clipboard::publish_file(
                        &view,
                        &directory.join("file").join(&ready.name),
                    )?;
                    ready.keep = true;
                    // Only expire clipboard files after a successful replacement.
                    clean_replaced(&root, &directory, &transfers);
                }
            }
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn page(data: &[u8], offset: u64, complete: bool) -> Page {
        Page {
            name: "报告.bin".into(),
            size: 4,
            offset,
            data: STANDARD.encode(data),
            complete,
        }
    }

    #[test]
    fn accepts_the_renderer_request_shape() {
        let id = Uuid::new_v4();
        let request: CopyRequest = serde_json::from_value(serde_json::json!({
            "transferId": id, "name": "报告.bin", "size": 2, "offset": 0, "data": "AP8=", "complete": true,
        })).unwrap();
        assert_eq!(request.transfer_id, id);
        assert!(
            matches!(request.operation, Operation::Write(page) if page.size == 2 && page.complete)
        );
        let cancel: CopyRequest = serde_json::from_value(serde_json::json!({
            "transferId": id, "cancel": true,
        }))
        .unwrap();
        assert!(matches!(
            cancel.operation,
            Operation::Cancel { cancel: true }
        ));
    }

    #[test]
    fn completes_binary_pages_and_retains_the_published_file() {
        let parent = std::env::temp_dir().join(format!("clipboard-test-{}", Uuid::new_v4()));
        let directory = parent.join(Uuid::new_v4().to_string());
        let mut transfers = HashMap::new();
        assert!(
            stage_page(&mut transfers, &directory, page(&[0, 255], 0, false))
                .unwrap()
                .is_none()
        );
        assert!(stage_page(&mut transfers, &directory, page(&[42], 3, true)).is_err());
        let mut ready = stage_page(&mut transfers, &directory, page(&[100, 20], 2, true))
            .unwrap()
            .unwrap();
        ready.keep = true;
        drop(ready);
        let output = directory.join("file").join("报告.bin");
        assert_eq!(fs::read(&output).unwrap(), [0, 255, 100, 20]);
        assert!(transfers.is_empty());
        fs::remove_dir_all(parent).unwrap();
    }

    #[test]
    fn rejects_path_components_and_disposes_canceled_partial_copies() {
        let parent = std::env::temp_dir().join(format!("clipboard-test-{}", Uuid::new_v4()));
        let directory = parent.join(Uuid::new_v4().to_string());
        let mut transfers = HashMap::new();
        for name in [
            "..",
            "nested/report.bin",
            "nested\\report.bin",
            "report\n.bin",
        ] {
            let mut unsafe_page = page(&[0, 255], 0, false);
            unsafe_page.name = name.into();
            assert!(stage_page(&mut transfers, &directory, unsafe_page).is_err());
            assert!(!directory.exists());
        }
        stage_page(&mut transfers, &directory, page(&[0, 255], 0, false)).unwrap();
        assert!(directory.join("partial").exists());
        transfers.remove(&directory);
        assert!(!directory.exists());
        fs::remove_dir(parent).unwrap();
    }
}
