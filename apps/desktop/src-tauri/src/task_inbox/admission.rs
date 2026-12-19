//! Directory reservations share the host admission transaction; terminal receipts release them.
use super::*;
use crate::types::RunRequest;
use std::path::{Path, PathBuf};

pub(super) fn schema(db: &rusqlite::Connection) -> Result<(), String> {
    db.execute_batch("CREATE TABLE IF NOT EXISTS task_directory_leases(run_id TEXT NOT NULL,session_id TEXT NOT NULL,path TEXT NOT NULL,created_at INTEGER NOT NULL,PRIMARY KEY(run_id,path));").map_err(error)
}
pub(crate) fn roots(request: &RunRequest) -> Result<Vec<PathBuf>, String> {
    std::iter::once(&request.cwd)
        .chain(&request.additional_directories)
        .map(|path| {
            let actual =
                dunce::canonicalize(path).map_err(|_| "执行目录不可用，请核对项目后重试")?;
            // Subdirectories share their repository's index and working tree.
            Ok(actual
                .ancestors()
                .find(|root| root.join(".git").exists())
                .unwrap_or(&actual)
                .to_path_buf())
        })
        .collect()
}
pub(crate) fn wait_on(
    db: &rusqlite::Connection,
    request: &RunRequest,
    roots: &[PathBuf],
) -> Result<Option<String>, String> {
    schema(db)?;
    let mut query = db.prepare("SELECT l.path,l.session_id FROM task_directory_leases l LEFT JOIN host_commands c ON c.command_id=l.run_id WHERE l.run_id!=?1 AND (c.status IN ('accepted','running') OR EXISTS(SELECT 1 FROM host_queue_jobs j WHERE j.run_id=l.run_id AND j.state='running') OR (c.command_id IS NULL AND l.session_id!=?3 AND l.created_at>?2 AND NOT EXISTS(SELECT 1 FROM host_queue_jobs j WHERE j.run_id=l.run_id AND j.state IN ('completed','error','cancelled'))))").map_err(error)?;
    let rows = query
        .query_map(
            params![
                request.run_id,
                host_store::now().saturating_sub(60000) as i64,
                request.session_id
            ],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
        )
        .map_err(error)?;
    for row in rows {
        let (path, session) = row.map_err(error)?;
        if roots
            .iter()
            .any(|root| root.starts_with(Path::new(&path)) || Path::new(&path).starts_with(root))
        {
            return Ok(Some(format!(
                "等待执行会话 {session} 释放项目目录；管家应结束当前轮，宿主会在子任务完成后续接"
            )));
        }
    }
    Ok(None)
}
pub(crate) fn reserve(store: &HostStore, request: &RunRequest) -> Result<(), String> {
    let db = store.connection()?;
    let roots = roots(request)?;
    let tx = write_transaction(&db)?;
    super::concierge::runtime::guard(&tx, request)?;
    if let Some(reason) = wait_on(&tx, request, &roots)? {
        return Err(reason);
    }
    reserve_on(&tx, request, &roots)?;
    tx.commit().map_err(error)
}

pub(crate) fn reserve_on(
    db: &rusqlite::Transaction<'_>,
    request: &RunRequest,
    roots: &[PathBuf],
) -> Result<(), String> {
    for root in roots {
        db.execute(
            "INSERT OR IGNORE INTO task_directory_leases VALUES(?1,?2,?3,?4)",
            params![
                request.run_id,
                request.session_id,
                root.to_string_lossy(),
                host_store::now() as i64
            ],
        )
        .map_err(error)?;
    }
    // A terminal command can still have a queue worker finalizing the same directory.
    db.execute(
        "DELETE FROM task_directory_leases AS l
         WHERE NOT EXISTS(SELECT 1 FROM host_queue_jobs j WHERE j.run_id=l.run_id AND j.state='running')
           AND NOT EXISTS(SELECT 1 FROM host_commands c WHERE c.command_id=l.run_id AND c.status IN ('accepted','running'))
           AND (l.created_at<=?1 OR EXISTS(SELECT 1 FROM host_commands c WHERE c.command_id=l.run_id))",
        [host_store::now().saturating_sub(60000) as i64],
    ).map_err(error)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn overlapping_paths_serialize_but_unrelated_paths_and_terminal_receipts_release() {
        let root = std::env::temp_dir().join(format!("lumo-admission-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(root.join("a/sub")).unwrap();
        std::fs::create_dir_all(root.join("a/sibling")).unwrap();
        std::fs::create_dir_all(root.join("a/.git")).unwrap();
        std::fs::create_dir_all(root.join("b")).unwrap();
        let store = HostStore::open(&root.join("host")).unwrap();
        crate::host_queue::schema(&store).unwrap();
        let request = |run: &str, path: &str| {
            serde_json::from_value::<RunRequest>(json!({"runId":run,"sessionId":run,"agent":{"id":"a","name":"a","command":"echo","args":[],"protocol":"acp"},"cwd":root.join(path),"prompt":"test"})).unwrap()
        };
        let a = request("a", "a");
        reserve(&store, &a).unwrap();
        store.claim("a", "a", "agent.run", &json!({})).unwrap();
        assert!(reserve(&store, &request("sub", "a/sub")).is_err());
        assert!(reserve(&store, &request("sibling", "a/sibling")).is_err());
        assert!(reserve(&store, &request("parent", "")).is_err());
        reserve(&store, &request("b", "b")).unwrap();
        store.transition("a", "running", &json!({})).unwrap();
        store.transition("a", "running", &json!({})).unwrap();
        store.transition("a", "succeeded", &json!({})).unwrap();
        reserve(&store, &request("sub", "a/sub")).unwrap();
        drop(store);
        let _ = std::fs::remove_dir_all(root);
    }
}
