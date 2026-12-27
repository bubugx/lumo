//! Measure managed files on demand and attribute known storage to local records.
use serde::{Deserialize, Serialize};
use serde_json::{value::RawValue, Value};
use std::{
    collections::{HashMap, HashSet},
    fs, io,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};
use tauri::{ipc::Channel, Manager, Webview};

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
enum Phase {
    Sessions,
    Database,
    Directories,
    Details,
    Backups,
}

#[derive(Serialize)]
pub(crate) struct Progress {
    phase: Phase,
    completed: usize,
    total: Option<usize>,
}

#[derive(Serialize)]
#[serde(tag = "type", content = "data", rename_all = "camelCase")]
pub(crate) enum ScanUpdate {
    Progress(Progress),
    Complete(Inventory),
    Error(String),
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Inventory {
    groups: Vec<Group>,
    sessions: Vec<SessionUsage>,
    tasks: Vec<TaskUsage>,
    database: Option<DatabaseUsage>,
    #[serde(skip_serializing_if = "Option::is_none")]
    payload_audit: Option<PayloadAudit>,
    scanned_at: u64,
    skipped: u64,
    warnings: Vec<String>,
    disk_cache_cleanup: bool,
}

#[derive(Serialize)]
struct Group {
    kind: &'static str,
    path: String,
    bytes: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    cleanup: Option<crate::storage_cleanup::Target>,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct SessionUsage {
    id: String,
    name: String,
    archived: bool,
    updated_at: u64,
    snapshot: u64,
    payloads: u64,
    shared: u64,
    attachments: u64,
    artifacts: u64,
    workspace: u64,
    agent: u64,
    diagnostics: u64,
    events: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TaskUsage {
    id: String,
    name: String,
    session_id: Option<String>,
    updated_at: u64,
    workspace: u64,
    record: u64,
    releasable: bool,
    #[serde(skip)]
    additional: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DatabaseUsage {
    unused_bytes: u64,
    wal_bytes: u64,
}

// Exclusive attribution by precedence: current workspace, recovery copies,
// remaining unknown owners. Unknown data can also belong to host checkpoints
// or an in-flight save and must never be treated as safe to remove.
#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct PayloadAudit {
    current_files: u64,
    backup_files: u64,
    backup_bytes: u64,
    unclassified_files: u64,
    unclassified_bytes: u64,
    skipped_backups: u64,
}

#[derive(Default)]
struct Scan {
    cancelled: Arc<AtomicBool>,
    skipped: u64,
    #[cfg(unix)]
    links: HashSet<(u64, u64)>,
}

pub(crate) fn allocated(meta: &fs::Metadata) -> u64 {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        meta.blocks() * 512
    }
    #[cfg(not(unix))]
    {
        meta.len()
    }
}

impl Scan {
    fn check(&self) -> Option<()> {
        (!self.cancelled.load(Ordering::Relaxed)).then_some(())
    }

    fn metadata(&mut self, path: &Path) -> Option<fs::Metadata> {
        match fs::symlink_metadata(path) {
            Ok(meta) if !meta.file_type().is_symlink() => Some(meta),
            Ok(_) => None,
            Err(error) => {
                if error.kind() != io::ErrorKind::NotFound {
                    self.skipped += 1;
                }
                None
            }
        }
    }

    fn entries(&mut self, path: &Path) -> Vec<PathBuf> {
        match fs::read_dir(path) {
            Ok(entries) => entries
                .take_while(|_| !self.cancelled.load(Ordering::Relaxed))
                .filter_map(|entry| match entry {
                    Ok(entry) => Some(entry.path()),
                    Err(_) => {
                        self.skipped += 1;
                        None
                    }
                })
                .collect(),
            Err(error) => {
                if error.kind() != io::ErrorKind::NotFound {
                    self.skipped += 1;
                }
                Vec::new()
            }
        }
    }

    fn file_bytes(&mut self, path: &Path) -> u64 {
        self.metadata(path)
            .filter(|meta| meta.is_file())
            .map_or(0, |meta| allocated(&meta))
    }

    fn tree(&mut self, root: &Path, mut file: impl FnMut(&Path, u64)) -> u64 {
        let mut directories = vec![root.to_owned()];
        let mut bytes = 0;
        while let Some(path) = directories.pop() {
            if self.check().is_none() {
                break;
            }
            let Some(meta) = self.metadata(&path) else {
                continue;
            };
            if meta.is_dir() {
                directories.extend(self.entries(&path));
            } else if meta.is_file() {
                #[cfg(unix)]
                {
                    use std::os::unix::fs::MetadataExt;
                    if meta.nlink() > 1 && !self.links.insert((meta.dev(), meta.ino())) {
                        continue;
                    }
                }
                file(&path, allocated(&meta));
            } else {
                continue;
            }
            bytes += allocated(&meta);
        }
        bytes
    }
}

fn data_kind(path: &Path) -> &'static str {
    match path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or_default()
    {
        "workspace.json"
        | "workspace-history.lock"
        | "workspace-history.sqlite"
        | "workspace-history.sqlite-wal"
        | "workspace-history.sqlite-shm"
        | "workspace-history.sqlite-journal"
        | "chats"
        | "attachments"
        | "projects"
        | "transcript-payloads" => "sessions",
        "task-workspaces" | "worktree-runtime" | "worktree-runtime-private-v1" => "workspaces",
        "host-runtime"
        | "design.sqlite"
        | "design.sqlite-wal"
        | "design.sqlite-shm"
        | "plugin-tools.sqlite"
        | "plugin-tools.sqlite-wal"
        | "plugin-tools.sqlite-shm"
        | "memory" => "database",
        "agent-state" => "agents",
        "instances" => "instances",
        "plugins" | "runtimes" | "editor-extensions" | "cli" => "components",
        "backups" | "storage-backups" | "workspace.before-history-v2.json" => "backups",
        name if name.starts_with("workspace.recovery-") && name.ends_with(".json") => "backups",
        "cache" | "logs" | "execution-traces" | "installation-tasks" | "model-discovery"
        | "usage-discovery" => "maintenance",
        name if crate::storage_maintenance::is_workspace_temp(name) => "maintenance",
        _ => "other",
    }
}

fn id_component(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 200
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
        && !matches!(id, "." | "..")
}

fn without_symlinks(base: &Path, relative: &Path) -> Option<PathBuf> {
    let mut path = base.to_owned();
    for part in relative.components() {
        let std::path::Component::Normal(part) = part else {
            return None;
        };
        path.push(part);
        if fs::symlink_metadata(&path).ok()?.file_type().is_symlink() {
            return None;
        }
    }
    Some(path)
}

#[derive(Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
struct SessionIndex {
    id: String,
    name: String,
    archived_at: Option<u64>,
    created: u64,
    directory: Option<PathBuf>,
    workspace_id: String,
    native_ids: HashMap<String, String>,
    history_import: Option<ImportedHistory>,
    messages: Vec<MessageIndex>,
    queued_messages: Option<Vec<MessageIndex>>,
}

impl SessionIndex {
    fn messages(&self) -> impl Iterator<Item = &MessageIndex> {
        self.messages
            .iter()
            .chain(self.queued_messages.iter().flatten())
    }

    fn payload_keys(&self) -> impl Iterator<Item = String> + '_ {
        self.messages()
            .flat_map(|message| &message.blocks)
            .flat_map(|block| [block.text_source.as_ref(), block.title_source.as_ref()])
            .flatten()
            .cloned()
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ImportedHistory {
    source_session_id: String,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct MessageIndex {
    time: u64,
    blocks: Vec<BlockIndex>,
    attachments: Vec<AttachmentIndex>,
}

#[derive(Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
struct BlockIndex {
    text_source: Option<String>,
    title_source: Option<String>,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct AttachmentIndex {
    path: PathBuf,
}

#[derive(Deserialize, Default)]
#[serde(default)]
struct WorkspaceIndex<'a> {
    version: Value,
    #[serde(borrow)]
    sessions: Vec<&'a RawValue>,
    workspaces: Vec<Value>,
}

fn read_index(
    file: &Path,
    warnings: &mut Vec<String>,
    cancelled: &AtomicBool,
) -> Result<Vec<(SessionIndex, u64, Option<PathBuf>)>, String> {
    let raw = match fs::read(file) {
        Ok(raw) => raw,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error.to_string()),
    };
    let index: WorkspaceIndex = serde_json::from_slice(&raw).map_err(|error| error.to_string())?;
    let projects: HashMap<_, _> = index
        .workspaces
        .iter()
        .filter_map(|project| {
            Some((
                project["id"].as_str()?,
                PathBuf::from(project["path"].as_str()?),
            ))
        })
        .collect();
    let mut invalid = 0;
    let mut unavailable = 0;
    let split_history = index.version == 2;
    let mut history = None;
    let sessions = index
        .sessions
        .into_iter()
        .take_while(|_| !cancelled.load(Ordering::Relaxed))
        .filter_map(|raw| {
            // Resolve one session at a time so external payloads remain attributable
            // without keeping the entire reconstructed workspace in memory.
            let parsed = if split_history {
                serde_json::from_str::<Value>(raw.get()).and_then(|mut value| {
                    if crate::workspace_history::restore_session(
                        file,
                        &mut value,
                        &mut history,
                        || cancelled.load(Ordering::Relaxed),
                    )
                    .is_err()
                    {
                        unavailable += 1;
                    }
                    serde_json::from_value::<SessionIndex>(value)
                })
            } else {
                serde_json::from_str::<SessionIndex>(raw.get())
            };
            let Ok(session) = parsed else {
                invalid += 1;
                return None;
            };
            let project = projects.get(session.workspace_id.as_str()).cloned();
            Some((session, raw.get().len() as u64, project))
        })
        .collect();
    if invalid > 0 {
        warnings.push(format!("有 {invalid} 条会话记录的格式无法识别"));
    }
    if unavailable > 0 {
        warnings.push(format!(
            "有 {unavailable} 条会话的历史记录不可用，执行记录统计可能不完整"
        ));
    }
    Ok(sessions)
}

#[derive(Default)]
struct Attribution {
    files: HashMap<PathBuf, Vec<(usize, bool)>>,
    agents: HashMap<String, Vec<usize>>,
    session_ids: HashMap<String, usize>,
    external: HashSet<PathBuf>,
}

impl Attribution {
    fn sessions(
        &mut self,
        file: &Path,
        root: &Path,
        warnings: &mut Vec<String>,
        cancelled: &AtomicBool,
    ) -> Result<Vec<SessionUsage>, String> {
        let mut result = Vec::new();
        for (session, snapshot, project) in read_index(file, warnings, cancelled)? {
            if cancelled.load(Ordering::Relaxed) {
                break;
            }
            if !id_component(&session.id) || self.session_ids.contains_key(&session.id) {
                continue;
            }
            let index = result.len();
            self.session_ids.insert(session.id.clone(), index);
            let refs = session.payload_keys().collect::<HashSet<_>>();
            let mut directories = HashSet::new();
            let managed = root.join("chats").join(&session.id);
            if let Ok(relative) = managed.strip_prefix(root) {
                if let Some(path) = without_symlinks(root, relative) {
                    directories.insert(path);
                }
            }
            if id_component(&session.workspace_id) {
                if let Some(home) =
                    without_symlinks(root, &PathBuf::from("projects").join(&session.workspace_id))
                {
                    if let Some(path) =
                        without_symlinks(&home, &PathBuf::from(".lumo/sessions").join(&session.id))
                    {
                        directories.insert(path);
                    }
                }
            }
            for base in [project, session.directory].into_iter().flatten() {
                if !base.is_absolute() {
                    continue;
                }
                if let Ok(base) = dunce::canonicalize(base) {
                    if let Some(path) =
                        without_symlinks(&base, &PathBuf::from(".lumo/sessions").join(&session.id))
                    {
                        if !path.starts_with(root) {
                            self.external.insert(path.clone());
                        }
                        directories.insert(path);
                    }
                }
            }
            let mut attachments = HashSet::new();
            let mut updated_at = session.created;
            for message in session
                .messages
                .into_iter()
                .chain(session.queued_messages.into_iter().flatten())
            {
                updated_at = updated_at.max(message.time);
                for attachment in message.attachments {
                    if let Ok(relative) = attachment.path.strip_prefix(root.join("attachments")) {
                        if let Some(path) =
                            without_symlinks(root, &PathBuf::from("attachments").join(relative))
                        {
                            attachments.insert(path);
                        }
                    }
                }
            }
            for hash in refs {
                if let Ok(path) = crate::transcript_payload::path(root, &hash) {
                    self.files.entry(path).or_default().push((index, false));
                }
            }
            for path in attachments {
                self.files.entry(path).or_default().push((index, true));
            }
            for directory in directories {
                self.files
                    .entry(directory)
                    .or_default()
                    .push((index, false));
            }
            let native_ids: HashSet<_> = session
                .native_ids
                .into_values()
                .chain(
                    session
                        .history_import
                        .map(|history| history.source_session_id),
                )
                .filter_map(|id| uuid::Uuid::parse_str(&id).ok().map(|uuid| uuid.to_string()))
                .collect();
            for id in native_ids {
                self.agents.entry(id).or_default().push(index);
            }
            result.push(SessionUsage {
                id: session.id,
                name: session.name,
                archived: session.archived_at.unwrap_or(0) > 0,
                updated_at,
                snapshot,
                ..Default::default()
            });
        }
        Ok(result)
    }
}

fn task_rows(db: &rusqlite::Connection) -> rusqlite::Result<Vec<TaskUsage>> {
    let mut query = db.prepare(
        "SELECT id, COALESCE(json_extract(document,'$.title'),json_extract(document,'$.draft.title'),id),
          json_extract(document,'$.sessionId'), updated_at, octet_length(document),
          (json_extract(document,'$.management.workspace.status') = 'ready'
           AND COALESCE(json_extract(document,'$.management.workspace.custom'),0)=0
           AND json_extract(document,'$.management.workspace.kind')!='project'
           AND json_extract(document,'$.controlPending') IS NULL
           AND (json_extract(document,'$.management.archivedAt') IS NOT NULL
                OR json_extract(document,'$.stage') = 'done')
           AND json_extract(document,'$.executionStatus') IS NOT 'running') IS TRUE,
          COALESCE(json_array_length(document,'$.management.workspace.additional'),0)
         FROM task_inbox",
    )?;
    let rows = query.query_map([], |row| {
        Ok(TaskUsage {
            id: row.get(0)?,
            name: row.get(1)?,
            session_id: row.get(2)?,
            updated_at: row.get::<_, i64>(3)?.max(0) as u64,
            record: row.get::<_, i64>(4)?.max(0) as u64,
            releasable: row.get(5)?,
            additional: row.get::<_, i64>(6)?.max(0) as usize,
            workspace: 0,
        })
    })?;
    rows.collect()
}

fn database_rows(
    root: &Path,
    ids: &HashMap<String, usize>,
    sessions: &mut [SessionUsage],
    warnings: &mut Vec<String>,
    cancelled: Arc<AtomicBool>,
) -> (Option<DatabaseUsage>, Vec<TaskUsage>) {
    let path = crate::client_storage::path(root);
    if without_symlinks(root, Path::new("host-runtime/host.sqlite")).is_none() {
        return (None, Vec::new());
    }
    let opened =
        rusqlite::Connection::open_with_flags(&path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
            .and_then(|db| {
                db.busy_timeout(Duration::from_millis(100))?;
                Ok(db)
            });
    let mut db = match opened {
        Ok(db) => db,
        Err(error) => {
            warnings.push(format!("数据库统计：{error}"));
            return (None, Vec::new());
        }
    };
    let cancel_query = cancelled.clone();
    let _ = db.progress_handler(1000, Some(move || cancel_query.load(Ordering::Relaxed)));
    let database = db
        .query_row(
            "SELECT freelist_count*page_size FROM pragma_freelist_count,pragma_page_size",
            [],
            |row| Ok(row.get::<_, i64>(0)?.max(0) as u64),
        )
        .map(|unused_bytes| DatabaseUsage {
            unused_bytes,
            wal_bytes: fs::symlink_metadata(path.with_extension("sqlite-wal"))
                .ok()
                .filter(|meta| meta.is_file())
                .map_or(0, |meta| allocated(&meta)),
        })
        .map_err(|error| warnings.push(format!("数据库空页：{error}")))
        .ok();
    let deadline = Instant::now() + Duration::from_secs(2);
    let cancel_events = cancelled.clone();
    let _ = db.progress_handler(
        1000,
        Some(move || cancel_events.load(Ordering::Relaxed) || Instant::now() >= deadline),
    );
    let events = (|| -> rusqlite::Result<()> {
        let mut statement = db.prepare(
            "SELECT session_id,COALESCE(SUM(bytes),0) FROM (
               SELECT session_id,octet_length(data) AS bytes FROM host_events
               UNION ALL SELECT session_id,octet_length(result) FROM host_commands
             ) GROUP BY session_id",
        )?;
        let rows = statement.query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, i64>(1)?.max(0) as u64,
            ))
        })?;
        for row in rows {
            let (id, bytes) = row?;
            if let Some(index) = ids.get(&id) {
                sessions[*index].events = bytes;
            }
        }
        Ok(())
    })();
    if let Err(error) = events {
        warnings.push(format!("会话事件：{error}"));
    }
    if cancelled.load(Ordering::Relaxed) {
        return (None, Vec::new());
    }
    let _ = db.progress_handler(1000, Some(move || cancelled.load(Ordering::Relaxed)));
    let tasks = task_rows(&db).unwrap_or_else(|error| {
        warnings.push(format!("任务统计：{error}"));
        Vec::new()
    });
    (database, tasks)
}

fn backup_index(root: &Path, file: &Path) -> bool {
    let Some(name) = file.file_name().and_then(|v| v.to_str()) else {
        return false;
    };
    if !name.starts_with("workspace") || !name.ends_with(".json") {
        return false;
    }
    file.parent() == Some(root)
        || file.starts_with(root.join("backups"))
        || file.starts_with(root.join("storage-backups"))
}

// Explicit refresh only. Read one backup at a time and never rehydrate the
// same payload for each backup. The ordinary inventory scans metadata only.
fn audit_backups(
    mut pending: HashMap<String, u64>,
    current_files: u64,
    mut copies: Vec<PathBuf>,
    warnings: &mut Vec<String>,
    cancelled: &AtomicBool,
    mut progress: impl FnMut(usize),
) -> PayloadAudit {
    let mut audit = PayloadAudit {
        current_files,
        ..Default::default()
    };
    copies.sort_unstable();
    let mut remaining = 1024 * 1024 * 1024u64;
    let deadline = Instant::now() + Duration::from_secs(5);
    for (i, copy) in copies.into_iter().enumerate() {
        if pending.is_empty() || cancelled.load(Ordering::Relaxed) {
            break;
        }
        progress(i);
        let Ok(meta) = fs::symlink_metadata(&copy) else {
            audit.skipped_backups += 1;
            continue;
        };
        if i >= 64
            || !meta.is_file()
            || meta.len() > remaining.min(160 * 1024 * 1024)
            || Instant::now() >= deadline
        {
            audit.skipped_backups += 1;
            continue;
        }
        remaining -= meta.len();
        let mut issues = Vec::new();
        let Ok(sessions) = read_index(&copy, &mut issues, cancelled) else {
            audit.skipped_backups += 1;
            continue;
        };
        if !issues.is_empty() {
            audit.skipped_backups += 1;
        }
        for (session, _, _) in sessions {
            if cancelled.load(Ordering::Relaxed) {
                break;
            }
            for id in session.payload_keys() {
                if let Some(bytes) = pending.remove(&id) {
                    audit.backup_files += 1;
                    audit.backup_bytes += bytes;
                }
            }
        }
    }
    if audit.skipped_backups > 0 {
        warnings.push(format!(
            "有 {} 份备份超过核对预算或无法完整读取，未确认归属的正文仍会保留",
            audit.skipped_backups
        ));
    }
    audit.unclassified_files = pending.len() as u64;
    audit.unclassified_bytes = pending.values().sum();
    audit
}

fn inspect(
    file: &Path,
    mut system: Vec<(&'static str, PathBuf)>,
    disk_cache_cleanup: bool,
    include_backup_references: bool,
    cancelled: Arc<AtomicBool>,
    mut report: impl FnMut(Progress),
) -> Option<Inventory> {
    let root = file.parent().expect("workspace file has a parent");
    let mut scan = Scan {
        cancelled,
        ..Scan::default()
    };
    let mut last_progress = Instant::now();
    let mut progress = |phase, completed, total| {
        if completed == 0 || last_progress.elapsed() >= Duration::from_millis(100) {
            last_progress = Instant::now();
            report(Progress {
                phase,
                completed,
                total,
            });
        }
    };
    scan.check()?;
    progress(Phase::Sessions, 0, None);
    if !scan.metadata(root).is_some_and(|meta| meta.is_dir()) {
        return Some(Inventory {
            groups: Vec::new(),
            sessions: Vec::new(),
            tasks: Vec::new(),
            database: None,
            payload_audit: None,
            scanned_at: crate::host_store::now(),
            skipped: scan.skipped,
            warnings: vec!["本机数据目录不可用".into()],
            disk_cache_cleanup,
        });
    }
    let mut attribution = Attribution::default();
    let mut warnings = Vec::new();
    let mut sessions = attribution
        .sessions(file, root, &mut warnings, &scan.cancelled)
        .unwrap_or_else(|error| {
            warnings.push(format!("会话统计：{error}"));
            attribution = Attribution::default();
            Vec::new()
        });
    scan.check()?;
    progress(Phase::Database, 0, None);
    let (database, mut tasks) = database_rows(
        root,
        &attribution.session_ids,
        &mut sessions,
        &mut warnings,
        scan.cancelled.clone(),
    );
    scan.check()?;
    let mut groups = Vec::new();
    let payload_dir = root.join("transcript-payloads");
    let mut pending = HashMap::new();
    let mut current_files = 0;
    let mut copies = Vec::new();
    progress(Phase::Directories, 0, None);
    let mut roots = scan.entries(root);
    roots.sort_unstable();
    let mut external = attribution.external.into_iter().collect::<Vec<_>>();
    external.sort_unstable();
    let total = Some(roots.len() + external.len() + system.len());
    let mut completed = 0;
    for path in roots {
        scan.check()?;
        progress(Phase::Directories, completed, total);
        completed += 1;
        let kind = data_kind(&path);
        let bytes = scan.tree(&path, |file, bytes| {
            if include_backup_references {
                if kind == "backups" && backup_index(root, file) {
                    copies.push(file.to_path_buf());
                }
                if file.parent() == Some(payload_dir.as_path()) {
                    if let Some(hash) = file
                        .file_name()
                        .and_then(|name| name.to_str())
                        .and_then(|name| name.strip_suffix(".txt"))
                        .filter(|id| crate::transcript_payload::valid_key(id))
                    {
                        if attribution.files.contains_key(file) {
                            current_files += 1;
                        } else {
                            pending.insert(hash.to_owned(), bytes);
                        }
                    }
                }
            }
            if path.ends_with("execution-traces")
                && file.extension().is_some_and(|ext| ext == "jsonl")
            {
                if let Some(index) = crate::plugin_execution::journal_session(file)
                    .and_then(|id| attribution.session_ids.get(&id).copied())
                {
                    sessions[index].diagnostics += bytes;
                }
            }
            if kind == "agents" && file.extension().is_some_and(|ext| ext == "jsonl") {
                let stem = file
                    .file_stem()
                    .and_then(|stem| stem.to_str())
                    .unwrap_or_default();
                let id = stem
                    .get(stem.len().saturating_sub(36)..)
                    .unwrap_or_default();
                if let Some(owners) = attribution.agents.get(id) {
                    for &index in owners {
                        if owners.len() > 1 {
                            sessions[index].shared += bytes;
                        } else {
                            sessions[index].agent += bytes;
                        }
                    }
                }
            }
        });
        if bytes > 0 {
            groups.push(Group {
                kind,
                cleanup: path
                    .file_name()
                    .and_then(|name| name.to_str())
                    .and_then(crate::storage_cleanup::Target::local),
                path: path.to_string_lossy().into_owned(),
                bytes,
            });
        }
    }
    let mut external_bytes = 0;
    let mut measured: Vec<PathBuf> = vec![root.to_owned()];
    for path in external {
        scan.check()?;
        progress(Phase::Directories, completed, total);
        completed += 1;
        if !measured.iter().any(|parent| path.starts_with(parent)) {
            external_bytes += scan.tree(&path, |_, _| {});
            measured.push(path);
        }
    }
    if external_bytes > 0 {
        groups.push(Group {
            kind: "projectFiles",
            cleanup: None,
            path: String::new(),
            bytes: external_bytes,
        });
    }
    // On Windows the suggested cache and local data paths can coincide.
    system.sort_by_key(|(_, path)| path.components().count());
    for (kind, path) in system {
        scan.check()?;
        progress(Phase::Directories, completed, total);
        completed += 1;
        if measured.iter().any(|parent| path.starts_with(parent)) {
            continue;
        }
        let bytes = scan.tree(&path, |_, _| {});
        if bytes > 0 {
            groups.push(Group {
                kind,
                cleanup: match kind {
                    "scratch" => Some(crate::storage_cleanup::Target::Scratch),
                    "systemCache" if path.ends_with("system-speech") => {
                        Some(crate::storage_cleanup::Target::Speech)
                    }
                    _ => None,
                },
                path: path.to_string_lossy().into_owned(),
                bytes,
            });
            measured.push(path);
        }
    }
    scan.check()?;
    let total = Some(attribution.files.len() + tasks.len());
    let mut completed = 0;
    progress(Phase::Details, completed, total);
    let mut detail_scan = Scan {
        cancelled: scan.cancelled.clone(),
        ..Scan::default()
    };
    for (path, owners) in attribution.files {
        scan.check()?;
        progress(Phase::Details, completed, total);
        completed += 1;
        if let Some(attachment) = owners
            .first()
            .filter(|_| {
                path.starts_with(root.join("transcript-payloads"))
                    || path.starts_with(root.join("attachments"))
            })
            .map(|(_, attachment)| *attachment)
        {
            let bytes = path
                .strip_prefix(root)
                .ok()
                .and_then(|relative| without_symlinks(root, relative))
                .map_or(0, |safe| detail_scan.file_bytes(&safe));
            for (index, _) in &owners {
                if owners.len() > 1 {
                    sessions[*index].shared += bytes;
                } else if attachment {
                    sessions[*index].attachments += bytes;
                } else {
                    sessions[*index].payloads += bytes;
                }
            }
        } else {
            for (index, _) in owners {
                let session = &mut sessions[index];
                for (name, count) in [
                    ("attachments", &mut session.attachments),
                    ("artifacts", &mut session.artifacts),
                ] {
                    if let Some(path) = without_symlinks(&path, Path::new(name)) {
                        *count += detail_scan.tree(&path, |_, _| {});
                    }
                }
            }
        }
    }
    for task in &mut tasks {
        scan.check()?;
        progress(Phase::Details, completed, total);
        completed += 1;
        if id_component(&task.id) {
            for index in 0..=task.additional {
                scan.check()?;
                let id = if index == 0 {
                    task.id.clone()
                } else {
                    format!("{}-project-{index}", task.id)
                };
                if let Some(path) = without_symlinks(
                    root,
                    &PathBuf::from("task-workspaces").join(id).join("work"),
                ) {
                    task.workspace += detail_scan.tree(&path, |_, _| {});
                }
            }
        }
        if let Some(index) = task
            .session_id
            .as_ref()
            .and_then(|id| attribution.session_ids.get(id))
        {
            sessions[*index].workspace += task.workspace;
        }
    }
    scan.check()?;
    let payload_audit = include_backup_references.then(|| {
        let total = Some(copies.len());
        progress(Phase::Backups, 0, total);
        audit_backups(
            pending,
            current_files,
            copies,
            &mut warnings,
            &scan.cancelled,
            |completed| {
                if completed > 0 {
                    progress(Phase::Backups, completed, total);
                }
            },
        )
    });
    scan.check()?;
    groups.sort_unstable_by_key(|group| std::cmp::Reverse(group.bytes));
    Some(Inventory {
        groups,
        sessions,
        tasks,
        database,
        payload_audit,
        scanned_at: crate::host_store::now(),
        skipped: scan.skipped + detail_scan.skipped,
        warnings,
        disk_cache_cleanup,
    })
}

pub(crate) fn require_main(view: &Webview) -> Result<(), String> {
    if view.label() == "main" {
        Ok(())
    } else {
        Err("请从客户端设置打开存储空间".into())
    }
}

#[derive(Default)]
struct ScanRequests {
    active: Mutex<Option<(String, Arc<AtomicBool>)>>,
}

impl ScanRequests {
    fn start(&self, id: String) -> Arc<AtomicBool> {
        let cancelled = Arc::new(AtomicBool::new(false));
        if let Some((_, previous)) = self.active.lock().unwrap().replace((id, cancelled.clone())) {
            previous.store(true, Ordering::Relaxed);
        }
        cancelled
    }

    fn take(&self, id: &str) -> Option<Arc<AtomicBool>> {
        let mut active = self.active.lock().unwrap();
        if active.as_ref().is_some_and(|(current, _)| current == id) {
            return active.take().map(|(_, cancelled)| cancelled);
        }
        None
    }

    fn cancel(&self, id: &str) {
        if let Some(cancelled) = self.take(id) {
            cancelled.store(true, Ordering::Relaxed);
        }
    }
}

static SCANS: ScanRequests = ScanRequests {
    active: Mutex::new(None),
};
static SCAN_WORKER: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[tauri::command]
pub(crate) fn cancel_storage_inventory(view: Webview, scan_id: String) -> Result<(), String> {
    require_main(&view)?;
    SCANS.cancel(&scan_id);
    Ok(())
}

#[tauri::command]
pub(crate) fn storage_inventory(
    view: Webview,
    state: tauri::State<'_, crate::Hub>,
    scan_id: String,
    include_backup_references: Option<bool>,
    updates: Channel<ScanUpdate>,
) -> Result<(), String> {
    require_main(&view)?;
    let app = view.app_handle();
    let file = state.file.clone();
    let mut system = Vec::new();
    if let Ok(data) = app.path().app_local_data_dir() {
        system.push(("systemData", data));
    }
    if let Ok(cache) = app.path().app_cache_dir() {
        #[cfg(target_os = "macos")]
        {
            system.push(("webCache", cache.join("WebKit/NetworkCache")));
            system.push(("systemCache", cache.join("WebKit/CacheStorage")));
            system.push(("systemCache", cache.join("WebKit/HSTS")));
            system.push(("systemCache", cache.join("WebKit/AlternativeServices")));
            system.push(("systemCache", cache.join("plugin-webviews")));
            system.push(("systemCache", cache.join("system-speech")));
        }
        #[cfg(not(target_os = "macos"))]
        system.push(("systemCache", cache));
    }
    system.push(("scratch", crate::data_paths::scratch_root()));
    #[cfg(target_os = "macos")]
    if let Ok(home) = app.path().home_dir() {
        system.push((
            "systemData",
            home.join("Library/WebKit").join(&app.config().identifier),
        ));
    }

    let cancelled = SCANS.start(scan_id.clone());
    tauri::async_runtime::spawn(async move {
        // A replacement can wait for the previous worker's last filesystem operation
        // while its cancellation is being observed.
        let _worker = SCAN_WORKER.lock().await;
        if cancelled.load(Ordering::Relaxed) {
            return;
        }
        let progress_updates = updates.clone();
        let result = tauri::async_runtime::spawn_blocking(move || {
            inspect(
                &file,
                system,
                cfg!(target_os = "macos"),
                include_backup_references.unwrap_or(false),
                cancelled,
                |progress| {
                    let _ = progress_updates.send(ScanUpdate::Progress(progress));
                },
            )
        })
        .await;
        if SCANS.take(&scan_id).is_some() {
            let update = match result {
                Ok(Some(inventory)) => ScanUpdate::Complete(inventory),
                Ok(None) => return,
                Err(error) => ScanUpdate::Error(error.to_string()),
            };
            let _ = updates.send(update);
        }
    });
    Ok(())
}

#[cfg(target_os = "macos")]
#[tauri::command]
pub(crate) async fn clear_storage_web_cache(view: Webview) -> Result<Option<u64>, String> {
    use objc2::{class, msg_send, runtime::AnyObject};
    use objc2_foundation::NSString;

    #[link(name = "WebKit", kind = "framework")]
    unsafe extern "C" {
        static WKWebsiteDataTypeDiskCache: &'static NSString;
    }

    require_main(&view)?;
    let (ready, done) = tokio::sync::oneshot::channel();
    view.with_webview(move |webview| unsafe {
        let configuration: *mut AnyObject = msg_send![webview.inner() as *mut AnyObject, configuration];
        let store: *mut AnyObject = msg_send![configuration, websiteDataStore];
        let types: *mut AnyObject = msg_send![class!(NSSet), setWithObject: WKWebsiteDataTypeDiskCache];
        let date: *mut AnyObject = msg_send![class!(NSDate), distantPast];
        let ready = std::cell::Cell::new(Some(ready));
        let completion = block2::RcBlock::new(move || {
            if let Some(ready) = ready.take() {
                let _ = ready.send(());
            }
        });
        let _: () = msg_send![store, removeDataOfTypes: types, modifiedSince: date, completionHandler: &*completion];
    }).map_err(|error| error.to_string())?;
    tokio::time::timeout(Duration::from_secs(30), done)
        .await
        .map_err(|_| "WebKit 未在规定时间内完成缓存清理")?
        .map_err(|_| "WebKit 缓存清理未完成".to_owned())?;
    let Some(cache) = view
        .app_handle()
        .path()
        .app_cache_dir()
        .ok()
        .map(|path| path.join("WebKit/NetworkCache"))
    else {
        return Ok(None);
    };
    tauri::async_runtime::spawn_blocking(move || crate::storage_cleanup::measure_tree(&cache))
        .await
        .map_err(|error| error.to_string())
}

#[cfg(not(target_os = "macos"))]
#[tauri::command]
pub(crate) async fn clear_storage_web_cache() -> Result<Option<u64>, String> {
    Err("此平台暂不支持单独清理网页磁盘缓存".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn classifies_history_indexes_backups_and_writer_temps_separately() {
        let id = uuid::Uuid::new_v4();
        for path in [
            "workspace.json",
            "workspace-history.sqlite",
            "workspace-history.sqlite-wal",
            "workspace-history.sqlite-shm",
            "workspace-history.sqlite-journal",
            "workspace-history.lock",
        ] {
            assert_eq!(data_kind(Path::new(path)), "sessions");
        }
        assert_eq!(
            data_kind(Path::new("workspace.before-history-v2.json")),
            "backups"
        );
        assert_eq!(
            data_kind(Path::new(&format!("workspace.recovery-{id}.json"))),
            "backups"
        );
        assert_eq!(
            data_kind(Path::new(&format!("workspace.{id}.tmp"))),
            "maintenance"
        );
        assert_eq!(data_kind(Path::new("workspace.user.tmp")), "other");
    }

    fn inventory(file: &Path, include_backup_references: bool) -> Inventory {
        inspect(
            file,
            vec![],
            false,
            include_backup_references,
            Arc::default(),
            |_| {},
        )
        .unwrap()
    }

    #[test]
    fn cancelling_an_old_scan_does_not_cancel_its_replacement() {
        let scans = ScanRequests::default();
        let old = scans.start("old".into());
        let current = scans.start("current".into());
        scans.cancel("old");
        assert!(old.load(Ordering::Relaxed));
        assert!(scans.take("old").is_none());
        assert!(!current.load(Ordering::Relaxed));

        scans.cancel("current");
        assert!(current.load(Ordering::Relaxed));
        assert!(scans.take("current").is_none());
    }

    #[test]
    fn cancelled_walk_stops_before_remaining_files_and_does_not_publish_partial_inventory() {
        let root =
            std::env::temp_dir().join(format!("lumo-inventory-cancel-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        for name in ["first", "second"] {
            fs::write(root.join(name), b"test").unwrap();
        }
        let cancelled = Arc::<AtomicBool>::default();
        let mut scan = Scan {
            cancelled: cancelled.clone(),
            ..Scan::default()
        };
        let mut visited = 0;
        scan.tree(&root, |_, _| {
            visited += 1;
            cancelled.store(true, Ordering::Relaxed);
        });
        assert_eq!(visited, 1);

        let file = root.join("workspace.json");
        cancelled.store(false, Ordering::Relaxed);
        assert!(
            inspect(&file, vec![], false, false, cancelled.clone(), |progress| {
                if matches!(progress.phase, Phase::Directories) {
                    cancelled.store(true, Ordering::Relaxed);
                }
            })
            .is_none()
        );
        assert_eq!(inventory(&file, false).groups.len(), 2);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn only_manual_refresh_checks_backup_references_without_changing_total_or_deleting_orphans() {
        let root = std::env::temp_dir().join(format!("lumo-audit-{}", uuid::Uuid::new_v4()));
        let file = root.join("workspace.json");
        let keys = [
            "a".repeat(64),
            "b".repeat(64),
            "c".repeat(64),
            "d".repeat(64),
        ];
        for id in &keys {
            let path = crate::transcript_payload::path(&root, id).unwrap();
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, [42; 8192]).unwrap();
        }
        let state = |current: &str, queued: &str| json!({"version":1,"sessions":[{"id":"s","messages":[{"blocks":[{"textSource":current}]}],"queuedMessages":[{"blocks":[{"titleSource":queued}]}]}]});
        fs::write(&file, state(&keys[0], &keys[0]).to_string()).unwrap();
        fs::write(
            root.join("workspace.before-history-v2.json"),
            state(&keys[0], &keys[1]).to_string(),
        )
        .unwrap();
        let backups = root.join("backups/version-a");
        fs::create_dir_all(&backups).unwrap();
        fs::write(
            backups.join("workspace.json"),
            state(&keys[1], &keys[2]).to_string(),
        )
        .unwrap();
        fs::write(root.join("workspace.recovery-bad.json"), b"{").unwrap();
        fs::File::create(backups.join("workspace-oversize.json"))
            .unwrap()
            .set_len(161 * 1024 * 1024)
            .unwrap();
        let ordinary = inventory(&file, false);
        assert!(ordinary.payload_audit.is_none());
        assert!(ordinary.warnings.is_empty());
        let manual = inventory(&file, true);
        let audit = manual.payload_audit.unwrap();
        assert_eq!(
            (
                audit.current_files,
                audit.backup_files,
                audit.unclassified_files
            ),
            (1, 2, 1)
        );
        assert_eq!(audit.skipped_backups, 2);
        assert_eq!(manual.warnings.len(), 1);
        let size = |id: &str| {
            allocated(&fs::metadata(crate::transcript_payload::path(&root, id).unwrap()).unwrap())
        };
        assert_eq!(audit.backup_bytes, size(&keys[1]) + size(&keys[2]));
        assert_eq!(audit.unclassified_bytes, size(&keys[3]));
        let total = |groups: &[Group]| groups.iter().map(|g| g.bytes).sum::<u64>();
        assert_eq!(total(&ordinary.groups), total(&manual.groups));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn split_history_counts_payload_owners_and_warns_on_missing_chunks() {
        let root = std::env::temp_dir().join(format!("lumo-inventory-{}", uuid::Uuid::new_v4()));
        let file = root.join("workspace.json");
        let hash = "a".repeat(64);
        let payload = crate::transcript_payload::path(&root, &hash).unwrap();
        fs::create_dir_all(payload.parent().unwrap()).unwrap();
        fs::write(&payload, [7; 8192]).unwrap();
        let state = json!({
            "version":1, "agents":[], "profiles":[], "plugins":[], "resources":[],
            "roles":[], "workspaces":[], "sessions":[
                {"id":"s", "messages":[{"id":"m","time":123,"blocks":[
                    {"type":"tool","text":"preview","textSource":hash},
                    {"type":"text","text":"x".repeat(8192)}
                ]}]},
                {"id":"second","messages":[{"id":"n","time":456,"blocks":[
                    {"type":"tool","text":"preview","textSource":"b".repeat(64)},
                    {"type":"text","text":"y".repeat(8192)}
                ]}]}
            ]
        });
        crate::workspace_history::save(&file, &state).unwrap();
        let inventory = inventory(&file, false);
        let bytes = allocated(&fs::metadata(&payload).unwrap());
        assert_eq!(inventory.sessions[0].payloads, bytes);
        assert!(inventory
            .groups
            .iter()
            .any(|g| { g.kind == "sessions" && g.path.ends_with("workspace-history.sqlite") }));

        let mut disk: Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
        disk["sessions"][0]["messages"][0]["_history"] = json!(["0".repeat(64)]);
        fs::write(&file, disk.to_string()).unwrap();
        let mut warnings = Vec::new();
        let sessions = read_index(&file, &mut warnings, &AtomicBool::default()).unwrap();
        assert_eq!(warnings.len(), 1);
        assert_eq!(sessions[0].0.messages[0].time, 123);
        assert_eq!(
            sessions[1].0.messages[0].blocks[0].text_source,
            Some("b".repeat(64))
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn inventory_attributes_shared_files_projects_tasks_and_sqlite_without_following_links() {
        let root = std::env::temp_dir().join(format!("lumo-inventory-{}", uuid::Uuid::new_v4()));
        let data = root.join("data");
        let project = root.join("project");
        let write = |path: &Path, bytes: &[u8]| {
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, bytes).unwrap();
        };
        let hash = "a".repeat(64);
        let payload = crate::transcript_payload::path(&data, &hash).unwrap();
        let attachment = data.join("attachments/fixture.txt");
        let artifact = project.join(".lumo/sessions/first/artifacts/report.md");
        let work = data.join("task-workspaces/task/work/working.txt");
        let companion = data.join("task-workspaces/task-project-1/work/additional.txt");
        let unrelated = project.join("project-source.txt");
        for path in [
            &payload,
            &attachment,
            &artifact,
            &work,
            &companion,
            &unrelated,
        ] {
            write(path, &[7; 8192]);
        }
        #[cfg(unix)]
        std::os::unix::fs::symlink(&unrelated, artifact.with_file_name("outside")).unwrap();
        let file = data.join("workspace.json");
        write(
            &file,
            &serde_json::to_vec(&json!({
                "sessions": [
                    {"id":"malformed", "messages":7},
                    {"id":"first", "name":"First", "archivedAt":4, "directory":project,
                     "queuedMessages":null, "messages":[{"time":5, "blocks":[{"textSource":hash}],
                      "attachments":[{"path":attachment}]}]},
                    {"id":"second", "name":"Second", "messages":[{"blocks":[{"titleSource":hash}]}]}
                ]
            }))
            .unwrap(),
        );
        let db_path = crate::client_storage::path(&data);
        fs::create_dir_all(db_path.parent().unwrap()).unwrap();
        let db = rusqlite::Connection::open(db_path).unwrap();
        db.execute_batch("CREATE TABLE host_events(session_id TEXT,data TEXT);
            CREATE TABLE host_commands(session_id TEXT,result TEXT);
            CREATE TABLE task_inbox(id TEXT,updated_at INTEGER,document TEXT);
            INSERT INTO host_events VALUES ('first','事件');
            INSERT INTO host_commands VALUES ('first','结果');
            INSERT INTO task_inbox VALUES ('task',5,'{\"title\":\"Task\",\"sessionId\":\"first\",\"stage\":\"done\",\"management\":{\"workspace\":{\"status\":\"ready\",\"kind\":\"worktree\",\"additional\":[{}]}}}');").unwrap();
        let inventory = inventory(&file, false);
        assert_eq!(inventory.sessions.len(), 2);
        assert_eq!(inventory.warnings.len(), 1);
        let first = &inventory.sessions[0];
        let second = &inventory.sessions[1];
        assert_eq!(first.updated_at, 5);
        assert!(first.archived);
        assert_eq!(first.events, 12);
        assert_eq!(
            first.attachments,
            allocated(&fs::metadata(attachment).unwrap())
        );
        assert_eq!(
            first.artifacts,
            Scan::default().tree(artifact.parent().unwrap(), |_, _| {})
        );
        assert_eq!(first.shared, allocated(&fs::metadata(payload).unwrap()));
        assert_eq!(first.shared, second.shared);
        assert_eq!(first.payloads + second.payloads, 0);
        let task = &inventory.tasks[0];
        assert!(task.releasable);
        assert_eq!(
            task.workspace,
            [work, companion]
                .iter()
                .map(|p| Scan::default().tree(p.parent().unwrap(), |_, _| {}))
                .sum::<u64>()
        );
        assert_eq!(first.workspace, task.workspace);
        assert_eq!(task.session_id.as_deref(), Some("first"));
        assert_eq!(
            inventory
                .groups
                .iter()
                .find(|group| group.kind == "projectFiles")
                .unwrap()
                .bytes,
            Scan::default().tree(artifact.parent().unwrap().parent().unwrap(), |_, _| {})
        );
        assert!(inventory.database.is_some());
        drop(db);
        fs::remove_dir_all(root).unwrap();
    }
}
