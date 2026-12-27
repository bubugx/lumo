//! Retention applies only to known diagnostics and regenerable caches. Business
//! documents, transcripts, attachments, restore snapshots and credentials have
//! no quota here. Never follow directory symlinks or guess at arbitrary data.
use serde::Serialize;
use std::{
    fs,
    path::{Path, PathBuf},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
pub const LOG_DAYS: u64 = 7;
pub const LOG_BYTES: u64 = 500 * 1024 * 1024;
const DAY: u64 = 86400;
const WAL_TARGET_BYTES: u64 = 32 * 1024 * 1024;
static MAINTENANCE: std::sync::Mutex<()> = std::sync::Mutex::new(());
#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub removed_files: u64,
    pub reclaimed_bytes: u64,
    pub log_bytes: u64,
    pub wal_reclaimed_bytes: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bytes_after: Option<u64>,
    #[serde(skip_serializing_if = "is_zero")]
    pub in_use: u64,
    pub errors: Vec<String>,
}
fn is_zero(value: &u64) -> bool {
    *value == 0
}
fn reclaim_host_wal(path: &Path, threshold: u64) -> rusqlite::Result<u64> {
    let wal = path.with_extension("sqlite-wal");
    let bytes = fs::symlink_metadata(&wal)
        .ok()
        .filter(|metadata| metadata.is_file())
        .map_or(0, |metadata| metadata.len());
    if bytes <= threshold {
        return Ok(0);
    }
    let db = rusqlite::Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE)?;
    db.busy_timeout(Duration::from_millis(100))?;
    let (busy, frames, copied): (i64, i64, i64) =
        db.query_row("PRAGMA wal_checkpoint(PASSIVE)", [], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
    if busy != 0 || frames < 0 || copied != frames {
        return Ok(0);
    }
    // A snapshot can still pin a fully checkpointed WAL. SQLite arbitrates
    // the truncate, so active readers can keep their snapshot until next time.
    let busy: i64 = db.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |r| r.get(0))?;
    Ok(if busy == 0 { bytes } else { 0 })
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

fn stale_workspace_files(root: &Path, published: SystemTime, now: SystemTime, report: &mut Report) {
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        if !entry.file_name().to_str().is_some_and(is_workspace_temp) {
            continue;
        }
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        #[cfg(unix)]
        if std::os::unix::fs::MetadataExt::nlink(&meta) != 1 {
            continue;
        }
        let Ok(modified) = meta.modified() else {
            continue;
        };
        // A failed save might be the newest recoverable state, even days later.
        if meta.is_file()
            && modified < published
            && now
                .duration_since(modified)
                .is_ok_and(|age| age.as_secs() >= DAY)
        {
            remove(
                &Entry {
                    path,
                    bytes: meta.len(),
                    modified,
                },
                report,
            );
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DatabaseCompaction {
    pub reclaimed_bytes: u64,
    pub wal_pending: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bytes_after: Option<u64>,
}

fn compact_database(path: &Path) -> Result<DatabaseCompaction, String> {
    static COMPACTING: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _guard = COMPACTING.try_lock().map_err(|_| "正在整理数据库")?;
    let wal = path.with_extension("sqlite-wal");
    let size = |path: &Path| fs::symlink_metadata(path).ok()
        .filter(|meta| meta.is_file()).map_or(0, |meta| meta.len());
    let db_bytes = size(path);
    if db_bytes == 0 || !path.parent().is_some_and(|parent| {
        fs::symlink_metadata(parent).is_ok_and(|meta| meta.is_dir())
    }) {
        return Err("数据库目录不可用".into());
    }
    let before = db_bytes + size(&wal);
    let mut db = rusqlite::Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE)
        .map_err(|error| error.to_string())?;
    db.busy_timeout(Duration::from_millis(100)).map_err(|error| error.to_string())?;
    let checkpoint = |db: &rusqlite::Connection| db.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |row| row.get::<_, i64>(0));
    if checkpoint(&db).map_err(|error| error.to_string())? != 0 {
        return Err("数据库仍有打开的读写事务，请稍后再试".into());
    }
    let unused: i64 = db.query_row("PRAGMA freelist_count", [], |row| row.get(0))
        .map_err(|error| error.to_string())?;
    if unused > 0 {
        let active: bool = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM host_commands WHERE status IN ('accepted','running'))",
            [], |row| row.get(0),
        ).map_err(|error| error.to_string())?;
        if active {
            return Err("有任务正在执行，请在执行结束后整理数据库".into());
        }
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        db.progress_handler(1000, Some(move || std::time::Instant::now() >= deadline))
            .map_err(|error| error.to_string())?;
        db.execute_batch("VACUUM").map_err(|error| {
            if std::time::Instant::now() >= deadline {
                "数据库整理已超时，请在客户端空闲时重试".to_owned()
            } else {
                error.to_string()
            }
        })?;
        db.progress_handler(0, None::<fn() -> bool>).map_err(|error| error.to_string())?;
    }
    let wal_pending = checkpoint(&db).unwrap_or(1) != 0;
    drop(db);
    Ok(DatabaseCompaction {
        reclaimed_bytes: before.saturating_sub(size(path) + size(&wal)),
        wal_pending,
        bytes_after: path
            .parent()
            .and_then(crate::storage_cleanup::measure_tree),
    })
}

#[tauri::command]
pub(crate) async fn compact_storage_database(
    view: tauri::Webview, state: tauri::State<'_, crate::Hub>,
) -> Result<DatabaseCompaction, String> {
    crate::storage_inventory::require_main(&view)?;
    let path = crate::client_storage::path(state.file.parent().ok_or("应用目录不存在")?);
    tauri::async_runtime::spawn_blocking(move || compact_database(&path))
        .await.map_err(|error| error.to_string())?
}

#[derive(Clone)]
struct Entry {
    path: PathBuf,
    bytes: u64,
    modified: SystemTime,
}
fn files(dir: &Path, out: &mut Vec<Entry>) {
    if !fs::symlink_metadata(dir).is_ok_and(|m| m.is_dir() && !m.file_type().is_symlink()) {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(m) = fs::symlink_metadata(&path) else {
            continue;
        };
        if m.file_type().is_symlink() {
            continue;
        }
        if m.is_dir() {
            files(&path, out)
        } else if m.is_file() {
            out.push(Entry {
                path,
                bytes: m.len(),
                modified: m.modified().unwrap_or(SystemTime::now()),
            });
        }
    }
}
fn remove(entry: &Entry, report: &mut Report) {
    if !fs::symlink_metadata(&entry.path).is_ok_and(|m| m.is_file() && !m.file_type().is_symlink())
    {
        return;
    }
    match fs::remove_file(&entry.path) {
        Ok(()) => {
            report.removed_files += 1;
            report.reclaimed_bytes += entry.bytes;
        }
        Err(e) => report.errors.push(e.to_string()),
    }
}
fn prune(
    mut entries: Vec<Entry>,
    now: SystemTime,
    days: u64,
    budget: u64,
    report: &mut Report,
) -> u64 {
    entries.sort_by_key(|e| e.modified);
    let mut total: u64 = entries.iter().map(|e| e.bytes).sum();
    for e in entries {
        let expired = now
            .duration_since(e.modified)
            .is_ok_and(|d| d.as_secs() >= days * DAY);
        if expired || total > budget {
            let before = report.reclaimed_bytes;
            remove(&e, report);
            total = total.saturating_sub(report.reclaimed_bytes - before);
        }
    }
    total
}
fn agent_homes(root: &Path) -> Vec<PathBuf> {
    fn visit(dir: &Path, depth: u8, out: &mut Vec<PathBuf>) {
        if depth > 3 {
            return;
        }
        let Ok(entries) = fs::read_dir(dir) else {
            return;
        };
        for e in entries.flatten() {
            let p = e.path();
            if !fs::symlink_metadata(&p).is_ok_and(|m| m.is_dir() && !m.file_type().is_symlink()) {
                continue;
            }
            if p.join("log").is_dir() || p.join("logs").is_dir() || p.join("shell_snapshots").is_dir() {
                out.push(p.clone());
            }
            visit(&p, depth + 1, out);
        }
    }
    let mut out = vec![];
    let agent_root = root.join("agent-state");
    if fs::symlink_metadata(&agent_root).is_ok_and(|meta| meta.is_dir()) {
        visit(&agent_root, 0, &mut out);
    }
    out.sort();
    out.dedup();
    out
}

pub(crate) fn clear_expired_agent_cache(root: &Path, report: &mut Report) -> Result<(), String> {
    let _guard = MAINTENANCE.lock().map_err(|_| "存储维护忙碌")?;
    let mut snapshots = vec![];
    for home in agent_homes(root) {
        files(&home.join("shell_snapshots"), &mut snapshots);
    }
    prune(snapshots, SystemTime::now(), LOG_DAYS, 64 * 1024 * 1024, report);
    Ok(())
}
/// Single daily diagnostics segment rolls instead of silently dropping events.
pub fn diagnostic_segment(dir: &Path, day: u64, limit: u64) -> PathBuf {
    let original = dir.join(format!("{day}.jsonl"));
    if !fs::metadata(&original).is_ok_and(|m| m.len() >= limit) {
        return original;
    }
    let mut segment = 1;
    loop {
        let p = dir.join(format!("{day}-{segment}.jsonl"));
        if !fs::metadata(&p).is_ok_and(|m| m.len() >= limit) {
            return p;
        }
        segment += 1;
    }
}
pub fn diagnostic_files(dir: &Path, day: u64) -> Vec<PathBuf> {
    let Ok(entries) = fs::read_dir(dir) else {
        return vec![];
    };
    let mut out: Vec<_> = entries
        .flatten()
        .filter_map(|e| {
            let name = e.file_name();
            let name = name.to_str()?;
            let stem = name.strip_suffix(".jsonl")?;
            let mut parts = stem.split('-');
            if parts.next()?.parse::<u64>().ok()? != day {
                return None;
            }
            let part = parts
                .next()
                .map(str::parse::<u64>)
                .transpose()
                .ok()?
                .unwrap_or(0);
            if parts.next().is_some() {
                return None;
            }
            Some((part, e.path()))
        })
        .collect();
    out.sort_by_key(|e| e.0);
    out.into_iter().map(|e| e.1).collect()
}
fn provider_logs(path: &Path, cutoff: u64, budget: u64) -> Result<u64, String> {
    if !fs::symlink_metadata(path).is_ok_and(|m| m.is_file() && !m.file_type().is_symlink()) {
        return Ok(0);
    }
    let db =
        rusqlite::Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE)
            .map_err(|e| e.to_string())?;
    db.busy_timeout(Duration::from_millis(100))
        .map_err(|e| e.to_string())?;
    // Only the documented Codex diagnostics schema is eligible, not its
    // session/state databases. Unknown vendor schemas stay untouched.
    let known:bool=db.query_row("SELECT count(*)=3 FROM pragma_table_info('logs') WHERE name IN ('id','ts','estimated_bytes')",[],|r|r.get(0)).map_err(|e|e.to_string())?;
    if !known {
        return Ok(fs::metadata(path).map(|m| m.len()).unwrap_or(0));
    }
    let mut removed = db
        .execute("DELETE FROM logs WHERE ts<?1", [cutoff as i64])
        .map_err(|e| e.to_string())?;
    let total: u64 = db
        .query_row(
            "SELECT coalesce(sum(max(estimated_bytes,1)),0) FROM logs",
            [],
            |r| Ok(r.get::<_, i64>(0)?.max(0) as u64),
        )
        .map_err(|e| e.to_string())?;
    if total > budget {
        removed+=db.execute("DELETE FROM logs WHERE id IN(SELECT id FROM(SELECT id,estimated_bytes,SUM(max(estimated_bytes,1)) OVER(ORDER BY ts,id) AS running FROM logs) WHERE running-max(estimated_bytes,1)<?1)",[(total-budget)as i64]).map_err(|e|e.to_string())?;
    }
    if removed > 0 {
        let _ = db.execute_batch("PRAGMA wal_checkpoint(PASSIVE);");
        let _ = db.execute_batch("VACUUM;");
    }
    let bytes = fs::metadata(path).map(|m| m.len()).unwrap_or(0)
        + fs::metadata(format!("{}-wal", path.display()))
            .map(|m| m.len())
            .unwrap_or(0);
    Ok(bytes)
}
fn deployment_logs(root: &Path, cutoff: u64, budget: u64) -> Result<u64, String> {
    let path = crate::client_storage::path(root);
    if !path.exists() {
        return Ok(0);
    }
    let db =
        rusqlite::Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE)
            .map_err(|e| e.to_string())?;
    db.busy_timeout(Duration::from_millis(100))
        .map_err(|e| e.to_string())?;
    db.pragma_update(None, "foreign_keys", "ON").map_err(|e| e.to_string())?;
    // These tables hold diagnostics only. Never prune host_events, execution
    // receipts, grants, memory facts or other durable business records.
    let mut metadata_bytes = 0;
    for (table, size) in [
        ("control_oauth_audit", "length(cast(coalesce(family,'')||client_id||action AS BLOB))+32"),
        ("memory_recall_log", "length(cast(run_id AS BLOB))+40"),
    ] {
        let exists: bool = db.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name=?1)", [table], |r| r.get(0)).map_err(|e|e.to_string())?;
        if !exists { continue; }
        db.execute(&format!("DELETE FROM {table} WHERE at<?1"), [(cutoff*1000)as i64]).map_err(|e|e.to_string())?;
        let total = db.query_row(&format!("SELECT coalesce(sum({size}),0) FROM {table}"), [], |r|r.get::<_,i64>(0)).map_err(|e|e.to_string())?.max(0) as u64;
        let quota = budget / 8;
        if total > quota {
            db.execute(&format!("DELETE FROM {table} WHERE id IN(SELECT id FROM(SELECT id,{size} AS bytes,SUM({size}) OVER(ORDER BY at,id) AS running FROM {table}) WHERE running-bytes<?1)"), [(total-quota)as i64]).map_err(|e|e.to_string())?;
        }
        metadata_bytes += db.query_row(&format!("SELECT coalesce(sum({size}),0) FROM {table}"), [], |r|r.get::<_,i64>(0)).map_err(|e|e.to_string())?.max(0) as u64;
    }
    let budget = budget.saturating_sub(metadata_bytes);
    let exists:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='deployment_jobs')",[],|r|r.get(0)).map_err(|e|e.to_string())?;
    if !exists {
        return Ok(metadata_bytes);
    }
    db.execute("UPDATE deployment_jobs SET output='' WHERE finished<?1 AND octet_length(output)>0",[(cutoff*1000)as i64]).map_err(|e|e.to_string())?;
    let output_bytes = || db.query_row(
        "SELECT coalesce(sum(octet_length(output)),0) FROM deployment_jobs",
        [],
        |r| Ok(r.get::<_, i64>(0)?.max(0) as u64),
    ).map_err(|e| e.to_string());
    let mut total = output_bytes()?;
    if total > budget {
        db.execute("WITH sized AS (
                SELECT plugin,id,finished,octet_length(output) AS bytes
                FROM deployment_jobs WHERE finished IS NOT NULL AND octet_length(output)>0
            ), ranked AS (
                SELECT plugin,id,bytes,SUM(bytes) OVER(ORDER BY finished,plugin,id) AS running FROM sized
            ) UPDATE deployment_jobs SET output=''
            WHERE (plugin,id) IN(SELECT plugin,id FROM ranked WHERE running-bytes<?1)",
            [(total - budget) as i64],
        ).map_err(|e| e.to_string())?;
        total = output_bytes()?;
    }
    Ok(total + metadata_bytes)
}
pub fn maintain(root: &Path, installation_logs: u64) -> Report {
    maintain_at(root, SystemTime::now(), installation_logs)
}
fn maintain_at(root: &Path, now: SystemTime, installation_logs: u64) -> Report {
    let _guard = MAINTENANCE.lock().unwrap_or_else(|e| e.into_inner());
    let mut report = Report::default();
    let cutoff = now
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
        .saturating_sub(LOG_DAYS * DAY);
    let deployment = match deployment_logs(root, cutoff, 64 * 1024 * 1024) {
        Ok(n) => n,
        Err(e) => {
            report.errors.push(e);
            0
        }
    };
    let homes = agent_homes(root);
    let mut log_files = vec![];
    files(&root.join("logs"), &mut log_files);
    for entry in &mut log_files {
        if let Some(day) = entry
            .path
            .file_stem()
            .and_then(|n| n.to_str())
            .and_then(|n| n.split('-').next())
            .and_then(|n| n.parse::<u64>().ok())
        {
            if let Some(start) = day
                .checked_mul(DAY)
                .and_then(|s| UNIX_EPOCH.checked_add(Duration::from_secs(s)))
            {
                entry.modified = entry.modified.min(start);
            }
        }
    }
    files(&root.join("execution-traces"), &mut log_files);
    let mut databases = vec![];
    for home in &homes {
        for d in [home.join("log"), home.join("logs")] {
            let mut entries = vec![];
            files(&d, &mut entries);
            for e in entries {
                let name = e.path.file_name().and_then(|n| n.to_str()).unwrap_or("");
                if name.ends_with(".sqlite") {
                    databases.push(e.path);
                } else if !name.ends_with("-wal")
                    && !name.ends_with("-shm")
                    && !name.starts_with('.')
                {
                    log_files.push(e);
                }
            }
        }
    }
    let remaining = LOG_BYTES.saturating_sub(deployment + installation_logs);
    let per_db = remaining / ((databases.len() + 1) as u64);
    let mut db_bytes = 0;
    for db in databases {
        match provider_logs(&db, cutoff, per_db) {
            Ok(n) => db_bytes += n,
            Err(e) => {
                db_bytes += fs::metadata(&db).map(|m| m.len()).unwrap_or(0);
                report.errors.push(e);
            }
        }
    }
    report.log_bytes = deployment
        + installation_logs
        + db_bytes
        + prune(
            log_files,
            now,
            LOG_DAYS,
            remaining.saturating_sub(db_bytes),
            &mut report,
        );
    let mut cache = vec![];
    files(&root.join("cache"), &mut cache);
    prune(cache, now, 7, 256 * 1024 * 1024, &mut report);
    let mut snapshots = vec![];
    for home in homes {
        files(&home.join("shell_snapshots"), &mut snapshots);
    }
    prune(snapshots, now, 7, 64 * 1024 * 1024, &mut report);
    prune_workspace_files(root, now, &mut report);
    match reclaim_host_wal(&crate::client_storage::path(root), WAL_TARGET_BYTES) {
        Ok(bytes) => report.wal_reclaimed_bytes = bytes,
        Err(e) => report.errors.push(e.to_string()),
    }
    report
}
fn prune_workspace_files(root: &Path, now: SystemTime, report: &mut Report) {
    // Preserve recovery candidates and referenced releases if the published
    // workspace is missing or unreadable. Reuse the cached plugin projection.
    let file = root.join("workspace.json");
    let Ok(meta) = fs::symlink_metadata(&file) else {
        return;
    };
    if !meta.is_file() || !fs::symlink_metadata(root).is_ok_and(|m| m.is_dir()) {
        return;
    }
    let Ok(snapshot) = crate::plugin_authorization::read(&file) else {
        return;
    };
    if let Ok(published) = meta.modified() {
        stale_workspace_files(root, published, now, report);
    }
    if !fs::symlink_metadata(root.join("plugins"))
        .is_ok_and(|m| m.is_dir() && !m.file_type().is_symlink())
    {
        return;
    }
    let Ok(plugins) = fs::read_dir(root.join("plugins")) else {
        return;
    };
    for plugin in plugins.flatten() {
        let dir = plugin.path();
        if !fs::symlink_metadata(&dir).is_ok_and(|m| m.is_dir() && !m.file_type().is_symlink()) {
            continue;
        }
        let Ok(raw) = fs::read(dir.join("lumo.plugin.json")) else {
            continue;
        };
        let Ok(manifest) = serde_json::from_slice::<serde_json::Value>(&raw) else {
            continue;
        };
        let mut keep = std::collections::HashSet::new();
        let mut retain = |manifest: &serde_json::Value| {
            for key in ["entry", "panel", "icon"] {
                if let Some(path) = manifest[key].as_str() {
                    let p: Vec<_> = path.split('/').collect();
                    if p.len() == 3 && p[0] == "releases" {
                        keep.insert(p[1].to_owned());
                    }
                }
            }
        };
        retain(&manifest);
        if let Some(ps) = snapshot["plugins"].as_array() {
            for p in ps {
                if p["id"] == manifest["id"] {
                    retain(&p["manifest"]);
                }
            }
        }
        let releases = dir.join("releases");
        if !fs::symlink_metadata(&releases).is_ok_and(|m| m.is_dir() && !m.file_type().is_symlink())
        {
            continue;
        }
        let Ok(entries) = fs::read_dir(&releases) else {
            continue;
        };
        let mut entries: Vec<_> = entries
            .flatten()
            .filter_map(|e| {
                let m = fs::symlink_metadata(e.path()).ok()?;
                if !m.is_dir() || m.file_type().is_symlink() {
                    return None;
                }
                Some((e.path(), m.modified().ok()?))
            })
            .collect();
        entries.sort_by_key(|e| std::cmp::Reverse(e.1));
        for (p, _) in entries.iter().take(2) {
            if let Some(n) = p.file_name().and_then(|n| n.to_str()) {
                keep.insert(n.to_owned());
            }
        }
        for (path, modified) in entries {
            let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            if keep.contains(name)
                || !now
                    .duration_since(modified)
                    .is_ok_and(|d| d.as_secs() >= 7 * DAY)
            {
                continue;
            }
            // Release generations contain program assets only. Unexpected
            // directories/user data stop automatic removal of that generation.
            let Ok(children) = fs::read_dir(&path) else {
                continue;
            };
            let children: Vec<_> = children.flatten().collect();
            if children.iter().any(|e| {
                !e.file_type().is_ok_and(|t| t.is_file())
                    || !matches!(
                        e.file_name().to_str(),
                        Some("index.js" | "panel.html" | "icon.svg" | "icon.png" | "icon.webp")
                    )
            }) {
                continue;
            }
            for child in children {
                if let Ok(m) = child.metadata() {
                    remove(
                        &Entry {
                            path: child.path(),
                            bytes: m.len(),
                            modified,
                        },
                        report,
                    );
                }
            }
            let _ = fs::remove_dir(path);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn root() -> PathBuf {
        let p =
            std::env::temp_dir().join(format!("lumo-storage-retention-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&p).unwrap();
        p
    }
    fn write(path: &Path, size: u64, modified: SystemTime) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let file = fs::File::create(path).unwrap();
        file.set_len(size).unwrap();
        file.set_times(fs::FileTimes::new().set_modified(modified))
            .unwrap();
    }
    #[test]
    fn workspace_cleanup_requires_a_readable_newer_publication_and_an_expired_writer_temp() {
        let root = root();
        let temp = || root.join(format!("workspace.{}.tmp", uuid::Uuid::new_v4()));
        let published = root.join("workspace.json");
        let old = temp();
        let newer = temp();
        let fresh = temp();
        let now = UNIX_EPOCH + Duration::from_secs(20_000 * DAY);
        let expired = now - Duration::from_secs(DAY);
        write(&old, 1024, expired - Duration::from_secs(60));
        write(&newer, 2048, expired);
        write(&fresh, 4096, expired + Duration::from_secs(60));
        let protected = [
            root.join("workspace.00000000-0000-0000-0000-000000000000.tmp"),
            root.join("workspace.user.tmp"),
            root.join("workspace.before-history-v2.json"),
            root.join(format!("workspace.recovery-{}.json", uuid::Uuid::new_v4())),
            root.join("workspace-history.sqlite"),
            root.join("backups").join(old.file_name().unwrap()),
        ];
        for path in &protected {
            write(path, 10, expired - Duration::from_secs(120));
        }
        let mut report = Report::default();
        prune_workspace_files(&root, now, &mut report);
        assert!(old.exists());
        fs::write(&published, b"{").unwrap();
        prune_workspace_files(&root, now, &mut report);
        assert!(old.exists());
        let publish = |time| {
            fs::write(&published, br#"{"version":1,"sessions":[],"plugins":[]}"#).unwrap();
            fs::File::options()
                .write(true)
                .open(&published)
                .unwrap()
                .set_times(fs::FileTimes::new().set_modified(time))
                .unwrap();
        };
        publish(expired - Duration::from_secs(30));
        prune_workspace_files(&root, now, &mut report);
        assert!(!old.exists());
        assert!(newer.exists());
        assert_eq!(report.reclaimed_bytes, 1024);
        publish(now);
        prune_workspace_files(&root, now, &mut report);
        assert!(!newer.exists());
        assert!(fresh.exists());
        assert!(protected.iter().all(|path| path.exists()));
        assert_eq!(report.removed_files, 2);
        assert_eq!(report.reclaimed_bytes, 3072);
        assert!(report.errors.is_empty());
        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn workspace_cleanup_skips_symlinks_and_hard_links() {
        let root = root();
        let target = root.join("user.json");
        let now = SystemTime::now();
        write(&target, 256, now - Duration::from_secs(DAY * 3));
        let temp = || root.join(format!("workspace.{}.tmp", uuid::Uuid::new_v4()));
        let symlink = temp();
        let hardlink = temp();
        std::os::unix::fs::symlink(&target, &symlink).unwrap();
        fs::hard_link(&target, &hardlink).unwrap();
        fs::write(
            root.join("workspace.json"),
            br#"{"version":1,"sessions":[]}"#,
        )
        .unwrap();
        let mut report = Report::default();
        prune_workspace_files(&root, now + Duration::from_secs(DAY * 2), &mut report);
        assert!(symlink.is_symlink() && hardlink.exists() && target.exists());
        assert_eq!(report.removed_files, 0);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn expires_logs_and_caches_and_rolls_oldest_at_combined_500mb_without_touching_business() {
        let root = root();
        let now = SystemTime::now();
        let old = now - Duration::from_secs(8 * DAY);
        write(&root.join("logs/old.jsonl"), 10, old);
        write(&root.join("execution-traces/old.jsonl"), 10, old);
        write(
            &root.join("logs/a.jsonl"),
            260 * 1024 * 1024,
            now - Duration::from_secs(60),
        );
        write(&root.join("logs/b.jsonl"), 260 * 1024 * 1024, now);
        write(&root.join("cache/figma/token/old.json"), 10, old);
        for p in [
            "chats/session/design.design",
            "attachments/req.docx",
            "storage-backups/migration.sqlite",
            "backups/workspace.json",
            "credentials/token",
        ] {
            write(&root.join(p), 10, old);
        }
        let report = maintain_at(&root, now, 0);
        assert!(report.errors.is_empty(), "{:?}", report.errors);
        assert!(report.log_bytes <= LOG_BYTES);
        assert!(!root.join("logs/a.jsonl").exists());
        assert!(root.join("logs/b.jsonl").exists());
        assert!(!root.join("cache/figma/token/old.json").exists());
        assert!(!root.join("logs/old.jsonl").exists());
        for p in [
            "chats/session/design.design",
            "attachments/req.docx",
            "storage-backups/migration.sqlite",
            "backups/workspace.json",
            "credentials/token",
        ] {
            assert!(root.join(p).exists());
        }
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn diagnostics_rotates_and_exports_all_segments() {
        let root = root();
        write(&root.join("42.jsonl"), 10, SystemTime::now());
        assert_eq!(diagnostic_segment(&root, 42, 10), root.join("42-1.jsonl"));
        write(&root.join("42-1.jsonl"), 5, SystemTime::now());
        assert_eq!(
            diagnostic_files(&root, 42),
            vec![root.join("42.jsonl"), root.join("42-1.jsonl")]
        );
        assert_eq!(diagnostic_segment(&root, 42, 10), root.join("42-1.jsonl"));
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn host_diagnostics_expire_but_grants_and_memory_facts_remain() {
        let root = root();
        let path = crate::client_storage::path(&root);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        let db = rusqlite::Connection::open(path).unwrap();
        db.execute_batch("CREATE TABLE control_oauth_audit(id INTEGER PRIMARY KEY,family TEXT,client_id TEXT,action TEXT,at INTEGER);INSERT INTO control_oauth_audit VALUES(1,NULL,'client','read',1),(2,NULL,'client','read',999000);CREATE TABLE memory_recall_log(id INTEGER PRIMARY KEY,run_id TEXT,at INTEGER);INSERT INTO memory_recall_log VALUES(1,'run',1);CREATE TABLE memory_facts(id TEXT);INSERT INTO memory_facts VALUES('keep');CREATE TABLE control_oauth_grants(id TEXT);INSERT INTO control_oauth_grants VALUES('keep');").unwrap();
        db.execute_batch("CREATE TABLE memory_recall_entries(recall_id INTEGER NOT NULL REFERENCES memory_recall_log(id) ON DELETE CASCADE,source_id TEXT NOT NULL);
            INSERT INTO memory_recall_entries VALUES(1,'old');
            CREATE TABLE deployment_jobs(plugin TEXT,id TEXT,finished INTEGER,output TEXT,status TEXT,PRIMARY KEY(plugin,id));
            INSERT INTO deployment_jobs VALUES('fixture','active',NULL,'active','running'),('fixture','old',1,'expired','finished'),
                ('fixture','first',100001,'first recent output','finished'),('fixture','latest',100002,'latest','finished');").unwrap();
        assert!(deployment_logs(&root, 100, 1024).unwrap() > 0);
        for (table, count) in [("control_oauth_audit",1),("memory_recall_log",0),("memory_recall_entries",0),("memory_facts",1),("control_oauth_grants",1)] {
            assert_eq!(db.query_row(&format!("SELECT count(*) FROM {table}"), [], |r|r.get::<_,i64>(0)).unwrap(), count);
        }
        let retained = |id: &str| db.query_row("SELECT output FROM deployment_jobs WHERE id=?1", [id], |r| r.get::<_, String>(0)).unwrap();
        assert_eq!(retained("old"), "");
        // Keep this budget high enough that the separate audit quota does not
        // absorb the one-byte reduction before deployment outputs are ranked.
        let active = "active".repeat(100);
        db.execute("UPDATE deployment_jobs SET output=?1 WHERE id='active'", [&active]).unwrap();
        let current_bytes = deployment_logs(&root, 100, 1024).unwrap();
        assert!(deployment_logs(&root, 100, current_bytes - 1).unwrap() < current_bytes);
        assert_eq!(retained("first"), "");
        assert_eq!(retained("active"), active);
        assert_eq!(retained("latest"), "latest");
        drop(db);
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn compact_database_reclaims_free_pages_and_preserves_remaining_rows() {
        let root = root();
        let path = root.join("host.sqlite");
        let db = rusqlite::Connection::open(&path).unwrap();
        db.execute_batch(
            "PRAGMA journal_mode=WAL;
             CREATE TABLE host_commands(status TEXT);
             CREATE TABLE fixture(body BLOB);
             INSERT INTO fixture VALUES (zeroblob(524288)), ('保留');
             DELETE FROM fixture WHERE rowid=1;
             INSERT INTO host_commands VALUES ('running');",
        ).unwrap();
        assert!(compact_database(&path).err().unwrap().contains("任务正在执行"));
        db.execute("UPDATE host_commands SET status='completed'", []).unwrap();
        let report = compact_database(&path).unwrap();
        assert!(report.reclaimed_bytes >= 512 * 1024);
        assert!(!report.wal_pending);
        assert_eq!(db.query_row("SELECT body FROM fixture", [], |row| row.get::<_, String>(0)).unwrap(), "保留");
        assert_eq!(db.query_row("PRAGMA freelist_count", [], |row| row.get::<_, i64>(0)).unwrap(), 0);
        drop(db);
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn oversized_wal_waits_for_readers_and_then_releases_disk_space() {
        let root = root();
        let store = crate::host_store::HostStore::open(&root).unwrap();
        let path = root.join("host.sqlite");
        let writer = store.connection().unwrap();
        writer.execute_batch("CREATE TABLE fixture(body BLOB); INSERT INTO fixture VALUES (zeroblob(4096));").unwrap();
        let mut reader = store.connection().unwrap();
        let snapshot = reader.transaction().unwrap();
        let count = |db: &rusqlite::Connection| db.query_row("SELECT count(*) FROM fixture", [], |row| row.get::<_, i64>(0)).unwrap();
        assert_eq!(count(&snapshot), 1);
        writer.execute_batch("INSERT INTO fixture VALUES (zeroblob(131072));").unwrap();
        let wal = root.join("host.sqlite-wal");
        let before = fs::metadata(&wal).unwrap().len();
        assert!(before > 128 * 1024);
        assert_eq!(reclaim_host_wal(&path, WAL_TARGET_BYTES).unwrap(), 0);
        assert_eq!(reclaim_host_wal(&path, 0).unwrap(), 0);
        assert_eq!(count(&snapshot), 1);
        snapshot.commit().unwrap();
        assert_eq!(reclaim_host_wal(&path, 0).unwrap(), before);
        assert_eq!(fs::metadata(wal).unwrap().len(), 0);
        assert_eq!(count(&writer), 2);
        assert_eq!(writer.query_row("PRAGMA integrity_check", [], |row| row.get::<_, String>(0)).unwrap(), "ok");
        drop((reader, writer, store));
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn provider_sqlite_logs_expire_without_deleting_session_database() {
        let root = root();
        let path = root.join("logs.sqlite");
        let db = rusqlite::Connection::open(&path).unwrap();
        db.execute_batch("CREATE TABLE logs(id INTEGER PRIMARY KEY,ts INTEGER,estimated_bytes INTEGER);INSERT INTO logs VALUES(1,10,100),(2,999,100);CREATE TABLE session_state(id TEXT);INSERT INTO session_state VALUES('keep');").unwrap();
        drop(db);
        provider_logs(&path, 100, 1024 * 1024).unwrap();
        let db = rusqlite::Connection::open(&path).unwrap();
        assert_eq!(
            db.query_row("SELECT count(*) FROM logs", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            1
        );
        assert_eq!(
            db.query_row("SELECT count(*) FROM session_state", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            1
        );
        drop(db);
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn release_cleanup_keeps_current_referenced_and_business_data() {
        let root = root();
        let now = SystemTime::now();
        let dir = root.join("plugins/p");
        fs::create_dir_all(&dir).unwrap();
        fs::write(
            dir.join("lumo.plugin.json"),
            r#"{"id":"p","entry":"releases/current/index.js"}"#,
        )
        .unwrap();
        fs::write(root.join("workspace.json"),r#"{"plugins":[{"id":"p","manifest":{"entry":"releases/referenced/index.js"}}],"sessions":[],"resources":[],"workspaces":[]}"#).unwrap();
        for (name, age) in [
            ("current", 0),
            ("previous", 2),
            ("referenced", 8),
            ("business", 8),
            ("obsolete", 8),
        ] {
            let generation = dir.join("releases").join(name);
            write(&generation.join("index.js"), 10, now);
            if name == "business" {
                write(&generation.join("important.design"), 10, now);
            }
            #[cfg(windows)]
            let directory = {
                use std::os::windows::fs::OpenOptionsExt;
                use windows_sys::Win32::Storage::FileSystem::{
                    FILE_FLAG_BACKUP_SEMANTICS, FILE_WRITE_ATTRIBUTES,
                };
                fs::OpenOptions::new()
                    .access_mode(FILE_WRITE_ATTRIBUTES)
                    .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
                    .open(&generation)
                    .unwrap()
            };
            #[cfg(not(windows))]
            let directory = fs::File::open(&generation).unwrap();
            directory
                .set_times(fs::FileTimes::new().set_modified(now - Duration::from_secs(age * DAY)))
                .unwrap();
        }
        prune_workspace_files(&root, now, &mut Report::default());
        assert!(!dir.join("releases/obsolete").exists());
        for name in ["current", "previous", "referenced", "business"] {
            assert!(dir.join("releases").join(name).exists());
        }
        fs::remove_dir_all(root).unwrap();
    }
    #[cfg(unix)]
    #[test]
    fn symlinks_cannot_redirect_maintenance() {
        let external = root();
        let root = root();
        write(
            &external.join("valuable.json"),
            20,
            SystemTime::now() - Duration::from_secs(9 * DAY),
        );
        std::os::unix::fs::symlink(&external, root.join("cache")).unwrap();
        maintain_at(&root, SystemTime::now(), 0);
        assert!(external.join("valuable.json").exists());
        fs::remove_dir_all(root).unwrap();
        fs::remove_dir_all(external).unwrap();
    }
}

#[tauri::command]
pub async fn maintain_storage(view: tauri::Webview, state: tauri::State<'_, crate::Hub>) -> Result<Report, String> {
    crate::storage_inventory::require_main(&view)?;
    let root = state.file.parent().ok_or("应用目录不存在")?.to_path_buf();
    let installations = state.installations.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = installations.maintain_logs()?;
        Ok(maintain(&root, bytes))
    })
    .await
    .map_err(|e| e.to_string())?
}
