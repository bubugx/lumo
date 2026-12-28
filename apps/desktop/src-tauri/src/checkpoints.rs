//! Local Git task checkpoints. Capture never writes the real index, HEAD,
//! branch, or worktree. Restoring is a separate coordinated operation, not an
//! inverse of `capture`: provider context must move with the filesystem.
use crate::host_store::HostStore;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
pub(crate) mod activity;
pub(crate) mod branches;
pub(crate) mod context;
mod git;
mod manifests;
pub(crate) mod preflight;
pub(crate) mod preview;
pub(crate) mod restore;
pub(crate) mod retention;
#[cfg(test)]
mod tests;
pub(crate) mod turns;
#[cfg(any(windows, test))]
mod windows;
use git::snapshot;

pub(crate) const REFRESH_FILES: &str = "\n当前工作区曾经过检查点恢复，本次使用新的原生上下文。历史对话中关于文件内容、执行结果及变更的假设可能已失效；请先检查当前实际文件与 Git 状态，再继续任务，不要将历史描述当作当前文件事实。\n";

pub(crate) async fn admit(
    store: HostStore,
    request: crate::types::RunRequest,
) -> Result<(Option<activity::Lease>, Option<std::sync::Arc<dyn crate::engine::context::NativeContext>>), String> {
    tokio::task::spawn_blocking(move || {
        let activity = activity::run(&store, &request.cwd, &request.run_id, &request.session_id)?;
        let native = activity::native::admit(activity.as_ref(), &store, &request)?;
        Ok((activity, native))
    })
    .await
    .map_err(|error| error.to_string())?
}

const MAX_FILES: usize = 20_000;
const MAX_FILE: u64 = 16 * 1024 * 1024;
const MAX_TOTAL: u64 = 128 * 1024 * 1024;
const MAX_INDEX: u64 = 16 * 1024 * 1024;
const TIME_LIMIT: Duration = Duration::from_secs(2);
const MAX_OUTPUT: u64 = 8 * 1024 * 1024;
static CAPTURE_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
fn capture_guard() -> Result<std::sync::MutexGuard<'static, ()>, String> {
    CAPTURE_LOCK.lock().map_err(|_| "检查点保存锁不可用".into())
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub path: String,
    pub mode: String,
    pub oid: String,
    pub size: u64,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Manifest {
    version: u8,
    root: String,
    git_dir: String,
    common_dir: String,
    head: Option<String>,
    branch: Option<String>,
    format: String,
    // Exact bytes preserve staged/unstaged separation and index extensions.
    // No raw index or file contents are returned to the WebView.
    index: Option<String>,
    index_digest: String,
    entries: Vec<Entry>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Checkpoint {
    pub id: String,
    pub run_id: String,
    pub session_id: String,
    pub phase: String,
    pub state: String,
    pub reason: Option<String>,
    pub created_at: u64,
    pub root: Option<String>,
    pub file_count: usize,
    pub total_bytes: u64,
    pub commit: Option<String>,
    pub reference: Option<String>,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Change {
    pub path: String,
    pub status: String,
    pub before_size: Option<u64>,
    pub after_size: Option<u64>,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    pub before: Checkpoint,
    pub after: Checkpoint,
    pub changes: Vec<Change>,
    // No caller can interpret a captured tree as permission to revert only
    // files while leaving the provider's native conversation at a newer head.
    pub can_restore: bool,
    pub restore_reason: String,
}
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
fn failure(e: impl std::fmt::Display) -> String {
    format!("检查点存储失败：{e}")
}
fn valid_id(id: &str) -> Result<(), String> {
    if id.is_empty() || id.len() > 200 || id.chars().any(char::is_control) {
        return Err("检查点标识无效".into());
    }
    Ok(())
}
pub fn schema(store: &HostStore) -> Result<(), String> {
    context::schema(store)?;
    store
        .connection()?
        .execute_batch(
            "CREATE TABLE IF NOT EXISTS task_checkpoints (
        id TEXT PRIMARY KEY, run_id TEXT NOT NULL, session_id TEXT NOT NULL,
        phase TEXT NOT NULL, document TEXT NOT NULL, manifest TEXT,
        UNIQUE(run_id,phase));
        CREATE INDEX IF NOT EXISTS task_checkpoints_session ON task_checkpoints(session_id);
        CREATE TABLE IF NOT EXISTS task_checkpoint_activities (
          run_id TEXT PRIMARY KEY, session_id TEXT NOT NULL, root TEXT NOT NULL,
          git_dir TEXT NOT NULL, activity_id TEXT NOT NULL, owner TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS task_checkpoint_restores (
          id TEXT PRIMARY KEY, root TEXT NOT NULL, state TEXT NOT NULL,
          document TEXT NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS task_restore_active_root ON task_checkpoint_restores(root)
          WHERE state NOT IN ('published','abandoned','failed');
        CREATE UNIQUE INDEX IF NOT EXISTS task_restore_branch_session ON task_checkpoint_restores(
          json_extract(document,'$.branch.session.id'))
          WHERE json_extract(document,'$.branch.session.id') IS NOT NULL;
        CREATE TABLE IF NOT EXISTS task_checkpoint_restore_moves (
          restore_id TEXT NOT NULL REFERENCES task_checkpoint_restores(id),
          sequence INTEGER NOT NULL, state TEXT NOT NULL, document TEXT NOT NULL,
          PRIMARY KEY(restore_id,sequence)
        );
        CREATE TABLE IF NOT EXISTS task_checkpoint_seeds (
          restore_id TEXT PRIMARY KEY REFERENCES task_checkpoint_restores(id),
          command_id TEXT NOT NULL REFERENCES host_commands(command_id),
          fingerprint TEXT NOT NULL, document TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS task_checkpoint_retention (
          run_id TEXT PRIMARY KEY, observed_at INTEGER NOT NULL,
          document TEXT, fingerprint TEXT
        );",
        )
        .map_err(failure)?;
    activity::schema(&store.connection()?)
}

/// A missing end snapshot after a host crash is not recoverable evidence.
/// Never manufacture it from the checkout found at the next application start.
pub fn recover(store: &HostStore) -> Result<(), String> {
    let db = store.connection()?;
    let mut query = db.prepare("SELECT b.run_id,b.session_id FROM task_checkpoints b JOIN host_commands c ON c.command_id=b.run_id WHERE b.phase='before' AND c.status NOT IN ('accepted','running') AND NOT EXISTS(SELECT 1 FROM task_checkpoints a WHERE a.run_id=b.run_id AND a.phase='after')").map_err(failure)?;
    let missing = query
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(failure)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(failure)?;
    drop(query);
    for (run, session) in missing {
        let record = Checkpoint {
            id: uuid::Uuid::new_v4().to_string(), run_id: run.clone(), session_id: session.clone(),
            phase: "after".into(), state: "unavailable".into(),
            reason: Some("宿主退出前未保存执行后检查点；已保留执行前快照，不会使用重启后的文件冒充原执行结果。".into()),
            created_at: now(), root: None, file_count: 0, total_bytes: 0, commit: None, reference: None,
        };
        db.execute("INSERT OR IGNORE INTO task_checkpoints(id,run_id,session_id,phase,document,manifest) VALUES(?1,?2,?3,'after',?4,NULL)",params![record.id,run,session,serde_json::to_string(&record).map_err(failure)?]).map_err(failure)?;
    }
    restore::recover(store)
}

pub fn capture(
    store: &HostStore,
    cwd: &str,
    run: &str,
    session: &str,
    phase: &str,
) -> Result<Checkpoint, String> {
    valid_id(run)?;
    valid_id(session)?;
    let receipt = store.get(run)?.ok_or("检查点缺少对应任务回执")?;
    if receipt.session_id != session || receipt.kind != "agent.run" {
        return Err("检查点任务不属于当前会话".into());
    }
    if !["before", "after"].contains(&phase) {
        return Err("检查点阶段无效".into());
    }
    if let Some(existing) = get_phase(store, run, session, phase)? {
        return Ok(existing);
    }
    let id = uuid::Uuid::new_v4().to_string();
    let namespace =
        crate::host_store::fingerprint(&serde_json::json!({"database":store.identity()}));
    let _lock = capture_guard()?;
    // A second caller may have completed while this request waited.
    if let Some(existing) = get_phase(store, run, session, phase)? {
        return Ok(existing);
    }
    let result = snapshot(cwd, &id, &namespace[..16]);
    let (mut view, manifest) = match result {
        Ok(result) => {
            let view = Checkpoint {
                id,
                run_id: run.into(),
                session_id: session.into(),
                phase: phase.into(),
                state: "captured".into(),
                reason: None,
                created_at: now(),
                root: Some(result.manifest.root.clone()),
                file_count: result.manifest.entries.len(),
                total_bytes: result.total,
                commit: Some(result.commit),
                reference: Some(result.reference),
            };
            let reference = manifests::reference(&view, &result.manifest)?;
            (view, Some(reference))
        }
        Err(reason) => (
            Checkpoint {
                id,
                run_id: run.into(),
                session_id: session.into(),
                phase: phase.into(),
                state: "unavailable".into(),
                reason: Some(reason),
                created_at: now(),
                root: None,
                file_count: 0,
                total_bytes: 0,
                commit: None,
                reference: None,
            },
            None,
        ),
    };
    let db = store.connection()?;
    db.execute("INSERT OR IGNORE INTO task_checkpoints(id,run_id,session_id,phase,document,manifest) VALUES(?1,?2,?3,?4,?5,?6)",params![view.id,run,session,phase,serde_json::to_string(&view).map_err(failure)?,manifest]).map_err(failure)?;
    // Concurrent duplicate capture returns the immutable winning record.
    if let Some(saved) = get_phase(store, run, session, phase)? {
        view = saved;
    }
    Ok(view)
}
fn get_phase(
    store: &HostStore,
    run: &str,
    session: &str,
    phase: &str,
) -> Result<Option<Checkpoint>, String> {
    let raw: Option<(String, String)> = store
        .connection()?
        .query_row(
            "SELECT session_id,document FROM task_checkpoints WHERE run_id=?1 AND phase=?2",
            params![run, phase],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(failure)?;
    raw.map(|(owner, raw)| {
        if owner != session {
            Err("检查点不属于当前会话".into())
        } else {
            serde_json::from_str(&raw).map_err(failure)
        }
    })
    .transpose()
}
pub fn list(
    store: &HostStore,
    session: &str,
    run: Option<&str>,
) -> Result<Vec<Checkpoint>, String> {
    valid_id(session)?;
    let db = store.connection()?;
    let mut query=db.prepare("SELECT document FROM task_checkpoints WHERE session_id=?1 AND (?2 IS NULL OR run_id=?2) ORDER BY rowid DESC LIMIT 200").map_err(failure)?;
    let rows = query
        .query_map(params![session, run], |r| r.get::<_, String>(0))
        .map_err(failure)?;
    rows.map(|row| serde_json::from_str(&row.map_err(failure)?).map_err(failure))
        .collect()
}
fn manifest(store: &HostStore, id: &str, session: &str) -> Result<Manifest, String> {
    let row: Option<(String, Option<String>)> = store
        .connection()?
        .query_row(
            "SELECT document,manifest FROM task_checkpoints WHERE id=?1 AND session_id=?2",
            params![id, session],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(failure)?;
    let (document, raw) = row.ok_or("没有可用的文件检查点")?;
    let record: Checkpoint = serde_json::from_str(&document).map_err(failure)?;
    if record.id != id || record.session_id != session {
        return Err("检查点清单身份不一致".into());
    }
    manifests::load(&record, &raw.ok_or("没有可用的文件检查点")?)
}
