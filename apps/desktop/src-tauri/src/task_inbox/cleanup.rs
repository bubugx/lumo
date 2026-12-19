//! Persist workspace operation intent before filesystem work; no copy or Git
//! process holds SQLite's writer lock. Restart reconciles rather than replays.
use super::*;
use std::path::Path;

pub(super) fn pending(item: &Item) -> bool {
    item.management
        .workspace
        .as_ref()
        .is_some_and(|w| ["releasing", "restoring"].contains(&w.status.as_str()))
}

pub(super) fn apply(
    store: &HostStore,
    file: &Path,
    request: &board::Action,
) -> Result<Item, String> {
    let db = store.connection()?;
    let tx = write_transaction(&db)?;
    if let Some(prior) = board::command_replay(&tx, request)? {
        return Ok(prior);
    }
    let mut item = board::command_current(&tx, request)?;
    if board::is_active_on(&tx, &item)? {
        return Err("执行尚未退出，现场已保留".into());
    }
    let original = item
        .management
        .workspace
        .clone()
        .ok_or("此任务没有独立工作区")?;
    let restore = request.action == "restore-workspace";
    if original.custom {
        return Err("用户指定的工作目录由用户管理，不参与释放或恢复；删除任务也会保留目录".into());
    }
    if restore && original.status != "released" {
        return Err("工作区仍在保留中".into());
    }
    if !restore && original.status == "released" {
        if item.management.workspace_cleanup_requested.take().is_some() {
            item.revision += 1;
            item.updated_at = host_store::now();
            write_on(&tx, &item)?;
        }
        board::command_receipt(&tx, request, &item)?;
        tx.commit().map_err(error)?;
        return Ok(item);
    }
    let mut intent = item.clone();
    intent.management.workspace.as_mut().unwrap().status =
        if restore { "restoring" } else { "releasing" }.into();
    intent
        .draft
        .automation
        .get_or_insert_with(Default::default)
        .enabled = false;
    intent.revision += 1;
    write_on(&tx, &intent)?;
    tx.commit().map_err(error)?;

    let result = if restore {
        let session = item.session_id.as_deref().ok_or("缺少任务会话")?;
        let projects: Vec<_> = std::iter::once(&original).chain(original.additional.iter())
            .map(|work| json!({"path":work.source})).collect();
        super::projects::prepare(file, &item, &projects, session)
            .map(|workspace| item.management.workspace = Some(workspace))
    } else {
        workspace::release(file, &mut item)
    };

    let tx = write_transaction(&db)?;
    let mut current = get_on(&tx, &request.id)?;
    if current.revision != intent.revision || !pending(&current) {
        return Err("现场操作期间任务已改变，请核对工作区状态".into());
    }
    let failure = result.err();
    current.management.workspace_cleanup_requested = None;
    if failure.is_none() {
        current.management.workspace = item.management.workspace;
        current.management.checkpoint_run = item.management.checkpoint_run;
        current.management.checkpoint_error = None;
    } else {
        current.management.workspace = Some(original);
        current.management.workspace.as_mut().unwrap().error = failure.clone();
    }
    current.revision += 1;
    current.updated_at = host_store::now();
    write_on(&tx, &current)?;
    if failure.is_none() {
        board::command_receipt(&tx, request, &current)?;
    }
    tx.commit().map_err(error)?;
    match failure {
        Some(reason) => Err(reason),
        None => Ok(current),
    }
}

pub(super) fn recover(store: &HostStore, file: &Path) -> Result<(), String> {
    for mut item in automation::all(store)? {
        if item.management.workspace.as_ref().is_some_and(|work| {
            std::iter::once(work)
                .chain(work.additional.iter())
                .any(|work| {
                    work.kind == "worktree"
                        && ["ready", "cleanup-error"].contains(&work.status.as_str())
                        && !Path::new(&work.path).exists()
                })
        }) {
            if let Some(session) = &item.session_id {
                if super::relocation::reconcile(store, file, session).is_ok() {
                    item = get_on(&store.connection()?, &item.id)?;
                }
            }
        }
        let Some(workspace) = item.management.workspace.as_ref() else {
            continue;
        };
        if !pending(&item) && (workspace.status != "ready" || std::iter::once(workspace).chain(workspace.additional.iter()).all(|work| Path::new(&work.path).is_dir())) {
            continue;
        }
        let revision = item.revision;
        if pending(&item) {
            // An interrupted filesystem operation is reconciled, never replayed.
            item.management.workspace_cleanup_requested = None;
        }
        let restored = workspace::recover(file, &item);
        item.draft
            .automation
            .get_or_insert_with(Default::default)
            .enabled = false;
        match restored {
            Ok((workspace, run)) => {
                item.management.workspace = Some(workspace);
                item.management.checkpoint_run = run;
            }
            Err(reason) => {
                let workspace = item.management.workspace.as_mut().unwrap();
                workspace.status = "cleanup-error".into();
                workspace.error = Some(reason);
            }
        }
        let db = store.connection()?;
        let tx = write_transaction(&db)?;
        if get_on(&tx, &item.id)?.revision == revision {
            item.revision += 1;
            write_on(&tx, &item)?;
        }
        tx.commit().map_err(error)?;
    }
    Ok(())
}
