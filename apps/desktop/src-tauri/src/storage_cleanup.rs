//! Explicit removal of known disposable data, scoped to the selected directory.
use crate::storage_maintenance::Report;
use serde::{Deserialize, Serialize};
use std::{
    fs, io,
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::Manager;

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Target {
    Scratch,
    Logs,
    Traces,
    Cache,
    AgentCache,
    Speech,
    Backups,
    StorageBackups,
    ResourceTrash,
}

impl Target {
    pub(crate) fn local(name: &str) -> Option<Self> {
        Some(match name {
            "logs" => Self::Logs,
            "execution-traces" => Self::Traces,
            "cache" => Self::Cache,
            "agent-state" => Self::AgentCache,
            "backups" => Self::Backups,
            "storage-backups" => Self::StorageBackups,
            "trash" => Self::ResourceTrash,
            _ => return None,
        })
    }
}

fn directory(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|meta| {
        #[cfg(windows)]
        if std::os::windows::fs::MetadataExt::file_attributes(&meta) & 0x400 != 0 {
            return false;
        }
        meta.is_dir()
    })
}

fn record_error(error: io::Error, report: &mut Report) {
    if error.kind() != io::ErrorKind::NotFound {
        report.errors.push(error.to_string());
    }
}

fn entries(path: &Path, report: &mut Report) -> Vec<PathBuf> {
    match fs::read_dir(path) {
        Ok(entries) => entries
            .filter_map(|entry| match entry {
                Ok(entry) => Some(entry.path()),
                Err(error) => {
                    record_error(error, report);
                    None
                }
            })
            .collect(),
        Err(error) => {
            record_error(error, report);
            Vec::new()
        }
    }
}

fn bytes(meta: &fs::Metadata) -> u64 {
    #[cfg(unix)]
    if std::os::unix::fs::MetadataExt::nlink(meta) > 1 {
        return 0;
    }
    crate::storage_inventory::allocated(meta)
}

/// Measure one cleanup scope with the same directory accounting as the
/// inventory scanner. Hard-linked files are reported as unreliable because
/// another link outside the scope may still own the allocated blocks.
pub(crate) fn measure_tree(path: &Path) -> Option<u64> {
    let mut pending = vec![path.to_owned()];
    let mut total = 0;
    while let Some(entry) = pending.pop() {
        let meta = match fs::symlink_metadata(&entry) {
            Ok(meta) => meta,
            Err(error) if entry == path && error.kind() == io::ErrorKind::NotFound => return Some(0),
            Err(_) => return None,
        };
        if meta.file_type().is_symlink() {
            if entry == path {
                return None;
            }
            continue;
        }
        #[cfg(windows)]
        if std::os::windows::fs::MetadataExt::file_attributes(&meta) & 0x400 != 0 {
            return None;
        }
        if meta.is_dir() {
            total += crate::storage_inventory::allocated(&meta);
            let children = fs::read_dir(&entry)
                .ok()?
                .collect::<Result<Vec<_>, _>>()
                .ok()?;
            pending.extend(children.into_iter().map(|child| child.path()));
            continue;
        }
        if !meta.is_file() {
            continue;
        }
        #[cfg(unix)]
        if std::os::unix::fs::MetadataExt::nlink(&meta) > 1 {
            return None;
        }
        total += crate::storage_inventory::allocated(&meta);
    }
    Some(total)
}

pub(crate) fn clear_files(dir: &Path, keep: impl Fn(&Path) -> bool, report: &mut Report) {
    if !directory(dir) {
        return;
    }
    for path in entries(dir, report) {
        if keep(&path) {
            continue;
        }
        match fs::symlink_metadata(&path) {
            Ok(meta) if meta.is_file() => match fs::remove_file(path) {
                Ok(()) => {
                    report.removed_files += 1;
                    report.reclaimed_bytes += bytes(&meta);
                }
                Err(error) => record_error(error, report),
            },
            Err(error) => record_error(error, report),
            _ => {}
        }
    }
}

fn remove_tree(path: &Path, report: &mut Report) {
    if !directory(path) {
        return;
    }
    let mut pending = vec![path.to_owned()];
    let mut count = 0;
    let mut reclaimed = 0;
    while let Some(entry) = pending.pop() {
        if directory(&entry) {
            pending.extend(entries(&entry, report));
        } else if let Ok(meta) = fs::symlink_metadata(entry) {
            if meta.is_file() {
                count += 1;
                reclaimed += bytes(&meta);
            }
        }
    }
    match fs::remove_dir_all(path) {
        Ok(()) => {
            report.removed_files += count;
            report.reclaimed_bytes += reclaimed;
        }
        Err(error) => record_error(error, report),
    }
}

fn clear_directory(dir: &Path, report: &mut Report) {
    if !directory(dir) {
        return;
    }
    clear_files(dir, |_| false, report);
    for child in entries(dir, report) {
        remove_tree(&child, report);
    }
}

fn clear_scratch(root: &Path, current_pid: u32, alive: impl Fn(u32) -> bool, report: &mut Report) {
    if !directory(root) {
        return;
    }
    for path in entries(root, report) {
        let Some(pid) = path
            .file_name()
            .and_then(|name| name.to_str())
            .and_then(|name| {
                name.parse::<u32>()
                    .ok()
                    .filter(|pid| *pid != 0 && pid.to_string() == name)
            })
        else {
            continue;
        };
        if !directory(&path) {
            continue;
        }
        if pid != current_pid {
            if alive(pid) {
                report.in_use += 1;
            } else {
                remove_tree(&path, report);
            }
            continue;
        }
        for session in entries(&path, report) {
            let Some(name) = session.file_name().and_then(|name| name.to_str()) else {
                continue;
            };
            if !directory(&session) {
                continue;
            }
            if name
                .strip_prefix(".cleanup-")
                .is_some_and(crate::storage_maintenance::is_writer_id)
            {
                remove_tree(&session, report);
            } else if crate::data_paths::valid_id(name).is_ok() {
                let retired = path.join(format!(".cleanup-{}", uuid::Uuid::new_v4()));
                // A new run can reuse the original name as soon as the rename completes.
                match crate::data_paths::retire_scratch(&session, &retired) {
                    Ok(true) => remove_tree(&retired, report),
                    Ok(false) => report.in_use += 1,
                    Err(error) => record_error(error, report),
                }
            }
        }
    }
}

#[tauri::command]
pub(crate) async fn clear_storage_directory(
    view: tauri::Webview,
    target: Target,
) -> Result<Report, String> {
    crate::storage_inventory::require_main(&view)?;
    let app = view.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        static CLEANING: Mutex<()> = Mutex::new(());
        let _cleanup = CLEANING
            .try_lock()
            .map_err(|_| "正在清理存储，请稍后重试")?;
        let hub = app.state::<crate::Hub>();
        let root = hub.file.parent().ok_or("应用目录不存在")?;
        if !directory(root) {
            return Err("应用目录不可用".into());
        }
        let mut report = Report::default();
        match target {
            Target::Scratch => clear_scratch(
                &crate::data_paths::scratch_root(),
                std::process::id(),
                crate::cli_install::generations::alive,
                &mut report,
            ),
            Target::Logs => app
                .state::<crate::diagnostics::Diagnostics>()
                .clear(&mut report)?,
            Target::Traces => {
                crate::execution_trace::clear(&root.join("execution-traces"), &mut report)?
            }
            Target::Speech => crate::voice::clear_cache(&app, &mut report)?,
            Target::Cache => clear_directory(&root.join("cache"), &mut report),
            Target::AgentCache => {
                crate::storage_maintenance::clear_expired_agent_cache(root, &mut report)?
            }
            Target::Backups => {
                let _save = hub.save_lock.blocking_lock();
                clear_directory(&root.join("backups"), &mut report);
            }
            Target::StorageBackups => {
                let _migration = crate::client_storage::MIGRATION_BACKUPS
                    .lock()
                    .map_err(|_| "存储迁移忙碌")?;
                clear_directory(&root.join("storage-backups"), &mut report);
            }
            Target::ResourceTrash => {
                let _trash = crate::resource_removal::RESOURCE_TRASH
                    .lock()
                    .map_err(|_| "资源回收目录忙碌")?;
                if directory(&root.join("trash")) {
                    clear_directory(&root.join("trash/resources"), &mut report);
                }
            }
        }
        let measured = match target {
            Target::Scratch => Some(crate::data_paths::scratch_root()),
            Target::Logs => Some(root.join("logs")),
            // These targets require a full inventory to update session history.
            Target::Traces | Target::AgentCache => None,
            Target::Cache => Some(root.join("cache")),
            Target::Speech => app
                .path()
                .app_cache_dir()
                .ok()
                .map(|path| path.join("system-speech")),
            Target::Backups => Some(root.join("backups")),
            Target::StorageBackups => Some(root.join("storage-backups")),
            Target::ResourceTrash => Some(root.join("trash")),
        };
        if report.errors.is_empty() {
            report.bytes_after = measured.as_deref().and_then(measure_tree);
        }
        Ok(report)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scratch_cleanup_keeps_active_sessions_and_other_clients_then_allows_reuse() {
        let root = std::env::temp_dir().join(format!("lumo-cleanup-{}", uuid::Uuid::new_v4()));
        let scratch = root.join("lumo");
        let current = std::process::id();
        let active = crate::data_paths::scratch_at(&scratch, "active").unwrap();
        let second = crate::data_paths::scratch_at(&scratch, "active").unwrap();
        let idle = crate::data_paths::scratch_at(&scratch, "idle").unwrap();
        let idle_path = idle.path().to_owned();
        drop(idle);
        let other_pid = if current == 41 { 43 } else { 41 };
        let stopped_pid = if current == 42 { 44 } else { 42 };
        let other = scratch.join(other_pid.to_string()).join("session");
        let stopped = scratch.join(stopped_pid.to_string()).join("session");
        let webkit = scratch.join("WebKit");
        for dir in [&idle_path, &other, &stopped, &webkit] {
            fs::create_dir_all(dir).unwrap();
            fs::write(dir.join("sample"), "temporary").unwrap();
        }
        fs::write(active.path().join("sample"), "active").unwrap();
        drop(active);
        let mut report = Report::default();
        clear_scratch(&scratch, current, |pid| pid == other_pid, &mut report);
        assert_eq!(report.removed_files, 2);
        assert_eq!(report.in_use, 2);
        assert!(report.errors.is_empty());
        assert!(report.reclaimed_bytes > 0);
        assert_eq!(fs::read(second.path().join("sample")).unwrap(), b"active");
        assert!(other.join("sample").is_file());
        assert!(webkit.join("sample").is_file());
        assert!(!stopped.exists());
        assert!(!idle_path.exists());

        let reused = crate::data_paths::scratch_at(&scratch, "idle").unwrap();
        assert_eq!(reused.path(), idle_path);
        assert!(reused.path().is_dir());
        drop(second);
        let mut report = Report::default();
        clear_scratch(&scratch, current, |_| false, &mut report);
        assert_eq!(report.removed_files, 2);
        assert_eq!(report.in_use, 1);
        assert!(reused.path().is_dir());
        drop(reused);
        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn scoped_cleanup_keeps_link_destinations_and_durable_siblings() {
        let root = std::env::temp_dir().join(format!("lumo-cleanup-{}", uuid::Uuid::new_v4()));
        let cache = root.join("cache");
        let external = root.join("external");
        fs::create_dir_all(cache.join("nested")).unwrap();
        fs::create_dir(&external).unwrap();
        fs::write(root.join("workspace.json"), "durable").unwrap();
        fs::write(external.join("outside"), "retained").unwrap();
        fs::write(cache.join("nested/old"), "temporary").unwrap();
        std::os::unix::fs::symlink(&external, cache.join("nested/linked")).unwrap();
        std::os::unix::fs::symlink(&external, root.join("logs")).unwrap();
        let mut report = Report::default();
        clear_files(&root.join("logs"), |_| false, &mut report);
        clear_directory(&cache, &mut report);
        assert_eq!(report.removed_files, 1);
        assert!(report.errors.is_empty());
        assert!(root.join("workspace.json").is_file());
        assert!(external.join("outside").is_file());
        assert!(!cache.join("nested").exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn measured_scope_matches_remaining_directory_allocation_and_rejects_hard_links() {
        let root = std::env::temp_dir().join(format!("lumo-measure-{}", uuid::Uuid::new_v4()));
        let scope = root.join("cache");
        fs::create_dir_all(scope.join("nested")).unwrap();
        fs::write(scope.join("nested/data"), "cache").unwrap();
        let expected = [scope.clone(), scope.join("nested"), scope.join("nested/data")]
            .into_iter()
            .map(|path| crate::storage_inventory::allocated(&fs::symlink_metadata(path).unwrap()))
            .sum::<u64>();
        assert_eq!(measure_tree(&scope), Some(expected));

        #[cfg(unix)]
        std::fs::hard_link(scope.join("nested/data"), scope.join("nested/alias")).unwrap();
        #[cfg(unix)]
        assert_eq!(measure_tree(&scope), None);
        fs::remove_dir_all(root).unwrap();
    }
}
