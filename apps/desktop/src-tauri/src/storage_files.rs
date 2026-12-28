//! Atomic profile and workspace file writes.
pub(crate) const LOG_DAYS: u64 = 7;

use serde_json::Value;
use std::{
    fs,
    path::{Path, PathBuf},
};

pub fn save(path: &Path, value: &Value) -> Result<(), String> {
    prepare_save(path, value)?.commit(value)
}

pub(crate) struct PreparedSave {
    temporary: PathBuf,
    path: PathBuf,
    written: fs::File,
    committed: bool,
}

impl PreparedSave {
    pub(crate) fn commit(mut self, value: &Value) -> Result<(), String> {
        fs::rename(&self.temporary, &self.path).map_err(|e| e.to_string())?;
        self.committed = true;
        #[cfg(unix)]
        if let Some(parent) = self.path.parent() {
            fs::File::open(parent)
                .and_then(|file| file.sync_all())
                .map_err(|e| {
                    format!("文件已替换，但目录同步失败，请重新载入后确认保存状态：{e}")
                })?;
        }
        // fstat the owned file after rename: rename can update ctime. A later
        // atomic writer has a different inode, so remember still rejects it.
        if let Ok(metadata) = self.written.metadata() {
            crate::host_snapshot::remember_saved(&self.path, &metadata, value);
            crate::plugin_authorization::remember(&self.path, &metadata, value);
        }
        Ok(())
    }
}

impl Drop for PreparedSave {
    fn drop(&mut self) {
        if !self.committed {
            let _ = fs::remove_file(&self.temporary);
        }
    }
}

pub(crate) fn prepare_save(path: &Path, value: &Value) -> Result<PreparedSave, String> {
    use std::io::Write;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let tmp = path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
    let result = (|| {
        let mut options = fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&tmp).map_err(|e| e.to_string())?;
        if path
            .file_name()
            .is_some_and(|name| name == "workspace.json")
        {
            let mut writer = std::io::BufWriter::with_capacity(64 * 1024, &mut file);
            serde_json::to_writer(&mut writer, value).map_err(|e| e.to_string())?;
            writer.flush().map_err(|e| e.to_string())?;
        } else {
            let bytes = serde_json::to_vec_pretty(value).map_err(|e| e.to_string())?;
            file.write_all(&bytes).map_err(|e| e.to_string())?;
        }
        file.sync_all().map_err(|e| e.to_string())?;
        let written = file;
        Ok(PreparedSave {
            temporary: tmp.clone(),
            path: path.to_path_buf(),
            written,
            committed: false,
        })
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}
pub fn within(root: &str, relative: &str) -> Result<PathBuf, String> {
    let base = fs::canonicalize(root).map_err(|e| e.to_string())?;
    let path = base.join(relative);
    let resolved = fs::canonicalize(&path)
        .or_else(|_| {
            path.parent()
                .map(fs::canonicalize)
                .unwrap_or_else(|| Err(std::io::Error::other("无效路径")))
                .map(|p| p.join(path.file_name().unwrap_or_default()))
        })
        .map_err(|e| e.to_string())?;
    if !resolved.starts_with(&base) {
        return Err("路径超出了已选择的工作区".into());
    }
    Ok(resolved)
}

pub(crate) fn prepare_resource_parent(root: &str, target: &Path) -> Result<(), String> {
    let parent = target.parent().ok_or("资源目录无效")?;
    let ancestor = parent
        .ancestors()
        .find(|path| path.exists())
        .ok_or("资源目录不存在")?;
    within(root, &ancestor.to_string_lossy())?;
    fs::create_dir_all(parent).map_err(|error| error.to_string())?;
    within(root, &parent.to_string_lossy())?;
    Ok(())
}

pub(crate) fn is_workspace_temp(name: &str) -> bool {
    name.strip_prefix("workspace.")
        .and_then(|name| name.strip_suffix(".tmp"))
        .is_some_and(is_writer_id)
}

pub(crate) fn is_writer_id(id: &str) -> bool {
    uuid::Uuid::parse_str(id).is_ok_and(|uuid| {
        uuid.get_version_num() == 4
            && uuid.get_variant() == uuid::Variant::RFC4122
            && uuid.to_string() == id
    })
}
