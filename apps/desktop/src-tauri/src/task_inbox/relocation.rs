//! Follow externally removed worktrees without recreating or deleting user files.
use super::*;
use crate::{host_sessions, host_snapshot};
use std::path::Path;

fn removed(work: &workspace::Workspace) -> Result<bool, String> {
    let path = Path::new(&work.path);
    Ok(work.kind == "worktree"
        && ["ready", "cleanup-error"].contains(&work.status.as_str())
        && !path.is_symlink()
        && !path.try_exists().map_err(error)?)
}

/// The caller holds Hub.save_lock; publication and task routing share one commit.
pub(crate) fn reconcile(
    store: &HostStore,
    file: &Path,
    session_id: &str,
) -> Result<Vec<host_store::StoredEvent>, String> {
    reconcile_with_snapshot(store, file, session_id, None)
}

pub(super) fn reconcile_with_snapshot(
    store: &HostStore,
    file: &Path,
    session_id: &str,
    snapshot: Option<&Value>,
) -> Result<Vec<host_store::StoredEvent>, String> {
    let db = store.connection()?;
    let initialized: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='task_inbox')",
            [],
            |row| row.get(0),
        )
        .map_err(error)?;
    if !initialized {
        return Ok(vec![]);
    }
    let owner: Option<String> = db.query_row("SELECT id FROM task_inbox WHERE json_extract(document,'$.sessionId')=?1 AND state!='dismissed' LIMIT 1", [session_id], |row| row.get(0)).optional().map_err(error)?;
    let Some(owner) = owner else {
        return Ok(vec![]);
    };
    let mut item = get_on(&db, &owner)?;
    if item.management.archived_at.is_some() || item.control_pending.is_some() {
        return Ok(vec![]);
    }
    let Some(original) = &item.management.workspace else {
        return Ok(vec![]);
    };
    let missing = std::iter::once(original)
        .chain(original.additional.iter())
        .map(removed)
        .collect::<Result<Vec<_>, _>>()?;
    let loaded;
    let snapshot = match snapshot {
        Some(snapshot) => snapshot,
        None => {
            loaded = host_snapshot::load_headers(file, store)?;
            &loaded
        }
    };
    let session = snapshot["sessions"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|s| s["id"] == session_id)
        .ok_or("关联任务会话已移除，请刷新后重试")?;
    let stale_session = session["directory"]
        .as_str()
        .is_some_and(|path| !Path::new(path).exists());
    if !missing.contains(&true) && !stale_session {
        return Ok(vec![]);
    }
    let mut work = original.clone();
    let projects = projects::resolve(&snapshot, &item.draft)?;
    for (index, _) in missing
        .into_iter()
        .enumerate()
        .filter(|(_, missing)| *missing)
    {
        let project = projects
            .get(index)
            .ok_or("原工作区没有可用的绑定项目，请核对执行目录")?;
        if index == 0 {
            work = workspace::follow_removed(file, &item, original, project)?;
            item.draft.workspace_path.clear();
            item.draft.workspace_mode = None;
        } else {
            let extra = &original.additional[index - 1];
            let child = projects::companion(&item, Some(extra), index - 1);
            work.additional[index - 1] = workspace::follow_removed(file, &child, extra, project)?;
        }
    }
    if work.status != "ready"
        || !Path::new(&work.path).is_dir()
        || work
            .additional
            .iter()
            .any(|extra| extra.status != "ready" || !Path::new(&extra.path).is_dir())
    {
        return Ok(vec![]);
    }
    let location = host_sessions::Location {
        directory: work.path.clone(),
        project_directories: projects::directories(&projects, &work),
        workspace_id: None,
        workspace_ids: vec![],
        name: None,
    };
    let revision = item.revision;
    item.management.workspace = Some(work.clone());
    item.management.checkpoint_error = None;
    item.revision += 1;
    item.updated_at = host_store::now();
    let tx = write_transaction(&db)?;
    let current = get_on(&tx, &owner)?;
    if current.revision != revision {
        return Err("任务目录更新期间状态已改变，请重试".into());
    }
    item.order = current.order;
    let command = format!(
        "inbox.relocate.{}.{}",
        &host_store::fingerprint(&json!(session_id))[..32],
        item.revision
    );
    // The relocation is a structural delta. Its commit validates the session
    // list and never writes the transcript index as a full snapshot.
    let mut snapshot = snapshot.clone();
    snapshot["version"] = json!(1);
    let committed =
        host_sessions::commit_relocation(&tx, &command, session_id, &snapshot, location)?;
    write_on(&tx, &item)?;
    workspace::save_manifest(file, &item, &work)?;
    for (index, extra) in work.additional.iter().enumerate() {
        workspace::save_manifest(file, &projects::companion(&item, Some(extra), index), extra)?;
    }
    tx.commit().map_err(error)?;
    Ok(committed.event.into_iter().collect())
}
