//! Application-local credentials. Never accesses the operating-system keychain.
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs,
    io::{ErrorKind, Write},
    path::{Path, PathBuf},
};

const LIMIT: usize = 1024 * 1024;

#[derive(Default, Deserialize, Serialize)]
pub(crate) struct Entry {
    pub(crate) value: String,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub(crate) headers: BTreeMap<String, String>,
}

fn path(root: &Path, id: &str) -> Result<PathBuf, String> {
    if id.is_empty() || id.len() > 512 {
        return Err("凭据标识无效".into());
    }
    let directory = root.join("credentials");
    reject_link(&directory)?;
    let path = directory.join(format!("{:x}.json", Sha256::digest(id.as_bytes())));
    reject_link(&path)?;
    Ok(path)
}
fn reject_link(path: &Path) -> Result<(), String> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.file_type().is_symlink() => Err("凭据路径不能是符号链接".into()),
        Ok(_) => Ok(()),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}
pub fn read(root: &Path, id: &str) -> Result<Option<String>, String> {
    Ok(read_entry(root, id)?.map(|entry| entry.value))
}
pub(crate) fn read_entry(root: &Path, id: &str) -> Result<Option<Entry>, String> {
    let path = path(root, id)?;
    let meta = match fs::metadata(&path) {
        Ok(meta) => meta,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.to_string()),
    };
    if !meta.is_file() || meta.len() > (LIMIT + 1024) as u64 {
        return Err("凭据文件无效".into());
    }
    serde_json::from_slice(&fs::read(path).map_err(|e| e.to_string())?)
        .map(Some)
        .map_err(|_| "凭据文件格式无效，请重新保存配置".into())
}
pub fn write(root: &Path, id: &str, value: Option<&str>) -> Result<(), String> {
    write_entry(
        root,
        id,
        value
            .map(|value| Entry {
                value: value.into(),
                ..Entry::default()
            })
            .as_ref(),
    )
}
pub(crate) fn write_entry(root: &Path, id: &str, entry: Option<&Entry>) -> Result<(), String> {
    let path = path(root, id)?;
    let Some(entry) = entry else {
        return match fs::remove_file(path) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(()),
            Err(e) => Err(e.to_string()),
        };
    };
    #[derive(Serialize)]
    struct Document<'a> {
        version: u8,
        #[serde(flatten)]
        entry: &'a Entry,
    }
    let bytes = serde_json::to_vec(&Document { version: 1, entry })
        .map_err(|_| "凭据文件格式无效，请重新保存配置")?;
    if entry.value.len() > LIMIT || bytes.len() > LIMIT + 1024 {
        return Err("凭据内容超过 1 MiB".into());
    }
    let directory = path.parent().ok_or("凭据目录无效")?;
    fs::create_dir_all(directory).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(directory, fs::Permissions::from_mode(0o700))
            .map_err(|e| e.to_string())?;
    }
    let temporary = directory.join(format!(".{}.tmp", uuid::Uuid::new_v4()));
    let result = (|| {
        let mut options = fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&temporary).map_err(|e| e.to_string())?;
        file.write_all(&bytes).map_err(|e| e.to_string())?;
        file.sync_all().map_err(|e| e.to_string())?;
        fs::rename(&temporary, &path).map_err(|e| e.to_string())
    })();
    if result.is_err() {
        let _ = fs::remove_file(temporary);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn persists_updates_clears_and_isolates_app_instances() {
        let root = std::env::temp_dir().join(format!("lumo-credentials-{}", uuid::Uuid::new_v4()));
        let other = root.join("other-instance");
        assert_eq!(read(&root, "model:test").unwrap(), None);
        write(&root, "model:test", Some("synthetic-key")).unwrap();
        assert_eq!(
            read(&root, "model:test").unwrap().as_deref(),
            Some("synthetic-key")
        );
        assert_eq!(read(&other, "model:test").unwrap(), None);
        write(&root, "oauth:test", Some("synthetic-token")).unwrap();
        write(&root, "model:test", Some("updated")).unwrap();
        assert_eq!(
            read(&root, "model:test").unwrap().as_deref(),
            Some("updated")
        );
        assert_eq!(
            read(&root, "oauth:test").unwrap().as_deref(),
            Some("synthetic-token")
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(root.join("credentials"))
                    .unwrap()
                    .permissions()
                    .mode()
                    & 0o777,
                0o700
            );
            assert_eq!(
                fs::metadata(path(&root, "model:test").unwrap())
                    .unwrap()
                    .permissions()
                    .mode()
                    & 0o777,
                0o600
            );
        }
        write(&root, "model:test", None).unwrap();
        write(&root, "model:test", None).unwrap();
        assert_eq!(read(&root, "model:test").unwrap(), None);
        assert!(write(&root, "too-large", Some(&"x".repeat(LIMIT + 1))).is_err());
        assert!(fs::read_dir(root.join("credentials")).unwrap().all(|e| e
            .unwrap()
            .path()
            .extension()
            .is_some_and(|v| v == "json")));
        fs::remove_dir_all(root).unwrap();
    }
    #[cfg(unix)]
    #[test]
    fn refuses_symbolic_links_without_touching_the_target() {
        let root = std::env::temp_dir().join(format!("lumo-credentials-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(root.join("credentials")).unwrap();
        let target = root.join("untouched");
        fs::write(&target, "keep").unwrap();
        std::os::unix::fs::symlink(&target, path(&root, "test").unwrap()).unwrap();
        assert!(read(&root, "test").is_err());
        assert!(write(&root, "test", Some("replace")).is_err());
        assert!(write(&root, "test", None).is_err());
        assert_eq!(fs::read_to_string(target).unwrap(), "keep");
        fs::remove_dir_all(root).unwrap();
    }
}
