use super::*;
use std::path::Path;

#[test]
fn cleanup_request_waits_for_receipts_and_live_processes_then_restores_exact_files() {
    let (dir, store) = store();
    automation::save_settings(&store, automation::Settings { enabled: true, ..Default::default() }).unwrap();
    let db = store.connection().unwrap();
    let (file, item) = started_fixture(&dir, &store, "agent-cleanup");
    let work = item.management.workspace.clone().unwrap();
    std::fs::write(
        Path::new(&work.path).join("baseline.txt"),
        "retained agent work",
    )
    .unwrap();
    let requested =
        workspace_tools::request_on(&store, &action(&item, "request", "request-cleanup")).unwrap();
    assert!(requested.management.workspace_cleanup_requested.is_some());
    assert!(!workspace_tools::drain_on(&store, &file, &[]).unwrap());
    assert!(Path::new(&work.path).exists());
    complete_queue(&store, &item);
    let waiting_for_cleanup = get_on(&db, &item.id).unwrap();
    assert_eq!(waiting_for_cleanup.stage.as_deref(), Some("review"));
    assert!(!automation::automatic_dispatch_allowed_on(&db, &waiting_for_cleanup).unwrap());
    let mut followup = action(&waiting_for_cleanup, "continue-cleaning", "continue-session");
    followup.note = Some("补充验证".into());
    assert!(dispatch::followup(&store, &file, &followup)
        .is_err_and(|reason| reason.contains("清理")));
    // A process or terminal may outlive its database receipt.
    assert!(!workspace_tools::drain_on(&store, &file, &[format!("{}/nested", work.path)]).unwrap());
    assert!(workspace_tools::drain_on(&store, &file, &[]).unwrap());
    let saved = get_on(&store.connection().unwrap(), &item.id).unwrap();
    assert_eq!(saved.stage.as_deref(), Some("review"));
    assert!(saved.reviews.is_empty());
    assert!(saved.management.workspace_cleanup_requested.is_none());
    assert_eq!(
        saved.management.workspace.as_ref().unwrap().status,
        "released"
    );
    assert!(!Path::new(&work.path).exists());
    assert!(!automation::automatic_dispatch_allowed_on(&db, &saved).unwrap());
    assert_eq!(
        std::fs::read_to_string(dir.path().join("baseline.txt")).unwrap(),
        "original baseline"
    );
    assert!(!workspace_tools::drain_on(&store, &file, &[]).unwrap());
    let restored = automation::manage_on(
        &store,
        &file,
        &action(&saved, "restore", "restore-workspace"),
    )
    .unwrap();
    assert_eq!(
        restored.management.workspace.as_ref().unwrap().status,
        "ready"
    );
    assert_eq!(
        std::fs::read_to_string(Path::new(&work.path).join("baseline.txt")).unwrap(),
        "retained agent work"
    );
    assert_eq!(serde_json::to_value(&restored.draft.automation).unwrap(), serde_json::to_value(&item.draft.automation).unwrap());
    let mut followup = action(&restored, "continue-after-restore", "rework");
    followup.note = Some("继续核对恢复的成果".into());
    let (continued, _) = dispatch::rework(&store, &file, &followup).unwrap();
    assert_eq!(continued.session_id, restored.session_id);
    assert_ne!(continued.run_id, restored.run_id);
    let raw: String = store
        .connection()
        .unwrap()
        .query_row(
            "SELECT document FROM host_queue_jobs WHERE COALESCE(run_id,json_extract(document,'$.request.runId'))=?1",
            [continued.run_id.as_deref()],
            |row| row.get(0),
        )
        .unwrap();
    let job: Value = serde_json::from_str(&raw).unwrap();
    assert_eq!(job["request"]["cwd"], work.path);
}

#[test]
fn cleanup_request_is_versioned_idempotent_and_cancelled_requests_never_reappear() {
    let (dir, store) = store();
    let (file, item) = started_fixture(&dir, &store, "cancel-agent-cleanup");
    let request = action(&item, "request", "request-cleanup");
    let pending = workspace_tools::request_on(&store, &request).unwrap();
    assert_eq!(
        workspace_tools::request_on(&store, &request)
            .unwrap()
            .revision,
        pending.revision
    );
    assert!(
        workspace_tools::request_on(&store, &action(&item, "stale", "cancel-cleanup")).is_err()
    );
    assert!(
        workspace_tools::request_on(&store, &action(&pending, "request", "cancel-cleanup"))
            .is_err()
    );
    let cancelled =
        workspace_tools::request_on(&store, &action(&pending, "cancel", "cancel-cleanup")).unwrap();
    assert!(cancelled.management.workspace_cleanup_requested.is_none());
    // A lost response replay returns its receipt without applying the old request again.
    workspace_tools::request_on(&store, &request).unwrap();
    complete_queue(&store, &item);
    assert!(!workspace_tools::drain_on(&store, &file, &[]).unwrap());
    assert!(Path::new(&cancelled.management.workspace.unwrap().path).is_dir());
}

#[test]
fn cleanup_request_survives_restart_but_backup_failure_is_recorded_without_retries() {
    let (dir, store) = store();
    let (file, item) = started_fixture(&dir, &store, "blocked-agent-cleanup");
    let work = item.management.workspace.as_ref().unwrap();
    std::fs::write(
        Path::new(&work.path).join("ignored-unique.txt"),
        "unique ignored content",
    )
    .unwrap();
    workspace_tools::request_on(&store, &action(&item, "request", "request-cleanup")).unwrap();
    complete_queue(&store, &item);
    let reopened = HostStore::open(dir.path()).unwrap();
    cleanup::recover(&reopened, &file).unwrap();
    assert!(get_on(&reopened.connection().unwrap(), &item.id)
        .unwrap()
        .management
        .workspace_cleanup_requested
        .is_some());
    assert!(workspace_tools::drain_on(&reopened, &file, &[]).unwrap());
    let saved = get_on(&reopened.connection().unwrap(), &item.id).unwrap();
    assert!(saved.management.workspace_cleanup_requested.is_none());
    assert!(saved
        .management
        .workspace
        .as_ref()
        .unwrap()
        .error
        .as_ref()
        .unwrap()
        .contains("忽略"));
    assert!(Path::new(&work.path).exists());
    assert!(!workspace_tools::drain_on(&reopened, &file, &[]).unwrap());
    assert_eq!(
        std::fs::read_to_string(Path::new(&work.path).join("ignored-unique.txt")).unwrap(),
        "unique ignored content"
    );
}

#[test]
fn cleanup_request_rejects_project_and_user_owned_directories() {
    let (dir, store) = store();
    let (file, item) = started_fixture(&dir, &store, "protect-agent-cleanup");
    complete_queue(&store, &item);
    for (kind, custom) in [("project", true), ("directory", true), ("project", false)] {
        let mut changed = get_on(&store.connection().unwrap(), &item.id).unwrap();
        let work = changed.management.workspace.as_mut().unwrap();
        work.kind = kind.into();
        work.custom = custom;
        write_on(&store.connection().unwrap(), &changed).unwrap();
        assert!(workspace_tools::request_on(
            &store,
            &action(&changed, "request", "request-cleanup")
        )
        .unwrap_err()
        .contains("项目原目录"));
    }
    assert!(!workspace_tools::drain_on(&store, &file, &[]).unwrap());
    assert_eq!(
        std::fs::read_to_string(dir.path().join("baseline.txt")).unwrap(),
        "original baseline"
    );
}

#[test]
fn cleanup_of_ordinary_directory_keeps_backup_and_restores_before_continuing() {
    let (dir, store) = store();
    let file = launch_fixture(&dir);
    let mut item = submit(&store, ready_proposal("agent-ordinary"), source()).unwrap();
    item.session_id = Some("ordinary-session".into());
    item.run_id = Some("ordinary-run".into());
    let work = workspace::prepare(&file, &item, "", "ordinary-session").unwrap();
    item.management.workspace = Some(work.clone());
    write_on(&store.connection().unwrap(), &item).unwrap();
    std::fs::write(
        Path::new(&work.path).join("important.txt"),
        "directory work",
    )
    .unwrap();
    workspace_tools::request_on(&store, &action(&item, "request", "request-cleanup")).unwrap();
    assert!(workspace_tools::drain_on(&store, &file, &[]).unwrap());
    assert!(!Path::new(&work.path).exists());
    assert_eq!(
        std::fs::read_to_string(
            Path::new(&work.output_root).join("workspace/ordinary-run/important.txt")
        )
        .unwrap(),
        "directory work"
    );
    let saved = get_on(&store.connection().unwrap(), &item.id).unwrap();
    automation::manage_on(
        &store,
        &file,
        &action(&saved, "restore", "restore-workspace"),
    )
    .unwrap();
    assert_eq!(
        std::fs::read_to_string(Path::new(&work.path).join("important.txt")).unwrap(),
        "directory work"
    );
}

#[test]
fn cleanup_intent_blocks_new_dispatch_and_interrupted_operations_are_not_replayed() {
    let (dir, store) = store();
    let (file, item) = started_fixture(&dir, &store, "interrupted-agent-cleanup");
    complete_queue(&store, &item);
    let mut pending =
        workspace_tools::request_on(&store, &action(&item, "request", "request-cleanup")).unwrap();
    pending.management.workspace.as_mut().unwrap().status = "releasing".into();
    write_on(&store.connection().unwrap(), &pending).unwrap();
    assert!(host_store::ensure_dispatch_open(
        &store.connection().unwrap(),
        pending.session_id.as_ref().unwrap()
    )
    .unwrap_err()
    .contains("清理"));
    cleanup::recover(&store, &file).unwrap();
    let recovered = get_on(&store.connection().unwrap(), &item.id).unwrap();
    assert!(recovered.management.workspace_cleanup_requested.is_none());
    assert!(!workspace_tools::drain_on(&store, &file, &[]).unwrap());
    assert!(Path::new(&recovered.management.workspace.unwrap().path).exists());
}

#[test]
fn recovered_released_workspace_clears_its_request_without_repeating_cleanup() {
    let (dir, store) = store();
    let (file, item) = started_fixture(&dir, &store, "released-agent-cleanup");
    complete_queue(&store, &item);
    let mut pending =
        workspace_tools::request_on(&store, &action(&item, "request", "request-cleanup")).unwrap();
    workspace::release(&file, &mut pending).unwrap();
    write_on(&store.connection().unwrap(), &pending).unwrap();
    assert!(workspace_tools::drain_on(&store, &file, &[]).unwrap());
    assert!(get_on(&store.connection().unwrap(), &item.id)
        .unwrap()
        .management
        .workspace_cleanup_requested
        .is_none());
    assert!(!workspace_tools::drain_on(&store, &file, &[]).unwrap());
}
