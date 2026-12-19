use super::*;
use crate::host_team::workcopy::git;
use std::path::Path;

fn queued_request(store: &HostStore, item: &Item) -> crate::types::RunRequest {
    let raw: String = store.connection().unwrap().query_row(
        "SELECT document FROM host_queue_jobs WHERE json_extract(document,'$.request.runId')=?1", [item.run_id.as_deref()], |row| row.get(0),
    ).unwrap();
    serde_json::from_value(serde_json::from_str::<Value>(&raw).unwrap()["request"].clone()).unwrap()
}

fn merge_and_remove(work: &workspace::Workspace) {
    let path = Path::new(&work.path);
    std::fs::write(path.join("baseline.txt"), "merged task result").unwrap();
    git(path, &["add", "baseline.txt"]).unwrap();
    git(path, &["commit", "-qm", "task result"]).unwrap();
    let head = git(path, &["rev-parse", "HEAD"]).unwrap();
    let source = Path::new(&work.source);
    git(source, &["merge", "--ff-only", &head]).unwrap();
    git(source, &["worktree", "remove", "--force", &work.path]).unwrap();
    assert!(!path.exists());
}

#[test]
fn merged_worktree_follows_its_project_and_invalidates_the_old_agent_thread() {
    let (dir, store) = store();
    let (file, started) = started_fixture(&dir, &store, "follow-merged-worktree");
    complete_queue(&store, &started);
    let original = started.management.workspace.as_ref().unwrap();
    let mut snapshot = crate::host_snapshot::load(&file, &store).unwrap();
    snapshot["sessions"][0]["nativeIds"] = json!({"codex":"old-worktree-thread"});
    snapshot["sessions"][0]["messages"] = json!([{"id":"history","role":"user","blocks":[{"id":"body","type":"text","text":"preserved task history"}]}]);
    crate::host_snapshot::save(&file, &store, &mut snapshot).unwrap();
    let mut request = queued_request(&store, &started);
    request.resume_id = Some("old-worktree-thread".into());
    request.logical_turn.as_mut().unwrap().before_ids = vec!["history".into()];
    merge_and_remove(original);
    let events =
        relocation::reconcile(&store, &file, started.session_id.as_deref().unwrap()).unwrap();
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].kind, "session.changed");
    let saved = get_on(&store.connection().unwrap(), &started.id).unwrap();
    let work = saved.management.workspace.as_ref().unwrap();
    assert_eq!(
        Path::new(&work.path),
        dunce::canonicalize(dir.path()).unwrap()
    );
    assert_eq!(work.kind, "project");
    assert!(work.custom && saved.draft.workspace_mode.is_none());
    assert_eq!(work.output_root, original.output_root);
    let fresh = crate::host_snapshot::load(&file, &store).unwrap();
    assert_eq!(fresh["sessions"][0]["directory"], work.path);
    assert_eq!(
        fresh["sessions"][0]["projectDirectories"][0]["path"],
        work.path
    );
    assert_eq!(fresh["sessions"][0]["nativeIds"], json!({}));
    assert_eq!(
        fresh["sessions"][0]["messages"],
        snapshot["sessions"][0]["messages"]
    );
    automation::guard_request(&store, &mut request).unwrap();
    assert_eq!(request.cwd, work.path);
    assert!(request.resume_id.is_none());
    assert!(request.instructions.contains("原任务目标"));
    crate::host_preparation::preserve_relocated_context(&file, &store, &mut request).unwrap();
    assert!(request.prompt.contains("preserved task history"));
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../../../packages/protocol/fixtures/single-turn-preparation-v1.json"
    ))
    .unwrap();
    let mut input: crate::types::SingleTurnPreparation =
        serde_json::from_value(fixture["samples"][0]["input"].clone()).unwrap();
    input.session = snapshot["sessions"][0].clone();
    input.configuration = snapshot.clone();
    input.cwd = original.path.clone();
    automation::bind_preparation(&store, &mut input).unwrap();
    assert_eq!(input.cwd, work.path);
    assert_eq!(input.session["nativeIds"], json!({}));
    assert!(
        relocation::reconcile(&store, &file, started.session_id.as_deref().unwrap())
            .unwrap()
            .is_empty()
    );
    assert!(!Path::new(&original.path).exists());
    assert_eq!(
        std::fs::read_to_string(dir.path().join("baseline.txt")).unwrap(),
        "merged task result"
    );
    assert_eq!(
        workspace::prepare(
            &file,
            &saved,
            &original.source,
            started.session_id.as_deref().unwrap()
        )
        .unwrap()
        .path,
        work.path
    );
}

#[test]
fn removed_worktree_can_follow_a_project_with_another_active_task() {
    let (dir, store) = store();
    let (file, started) = started_fixture(&dir, &store, "follow-busy-project");
    complete_queue(&store, &started);
    merge_and_remove(started.management.workspace.as_ref().unwrap());
    let pending = submit(&store, ready_proposal("project-still-running"), source()).unwrap();
    let mut draft = pending.draft.clone();
    draft.workspace_id = "project".into();
    let (running, _) = dispatch::start(&store, &file, &pending.id, pending.revision, draft, |_| unreachable!()).unwrap();
    store.claim("project-still-running", running.session_id.as_deref().unwrap(), "agent.run", &json!({})).unwrap();
    store.transition("project-still-running", "running", &Value::Null).unwrap();

    let events = relocation::reconcile(&store, &file, started.session_id.as_deref().unwrap()).unwrap();
    assert_eq!(events.len(), 1);
    let relocated = get_on(&store.connection().unwrap(), &started.id).unwrap();
    assert_eq!(relocated.management.workspace.as_ref().unwrap().path, running.management.workspace.as_ref().unwrap().path);
    let mut request = queued_request(&store, &relocated);
    automation::guard_request(&store, &mut request).unwrap();
    assert_eq!(request.cwd, relocated.management.workspace.unwrap().path);
}

#[test]
fn task_center_retry_uses_the_project_after_external_worktree_removal() {
    let (dir, store) = store();
    let (file, started) = started_fixture(&dir, &store, "retry-merged-worktree");
    complete_queue(&store, &started);
    store
        .connection()
        .unwrap()
        .execute(
            "UPDATE host_queue SET status='failed' WHERE session_id=?1",
            [started.session_id.as_deref()],
        )
        .unwrap();
    merge_and_remove(started.management.workspace.as_ref().unwrap());
    let ready = get_on(&store.connection().unwrap(), &started.id).unwrap();
    assert_eq!(ready.stage.as_deref(), Some("ready"));
    let (retried, events) = dispatch::start(
        &store,
        &file,
        &ready.id,
        ready.revision,
        ready.draft.clone(),
        |_| unreachable!(),
    )
    .unwrap();
    assert_eq!(retried.session_id, started.session_id);
    assert_ne!(retried.run_id, started.run_id);
    assert!(events.iter().any(|event| event.kind == "session.changed"));
    let request = queued_request(&store, &retried);
    assert_eq!(
        Path::new(&request.cwd),
        dunce::canonicalize(dir.path()).unwrap()
    );
    assert!(request.resume_id.is_none());
}

#[test]
fn restart_recovers_a_removed_worktree_to_the_project_without_recreating_it() {
    let (dir, store) = store();
    let (file, started) = started_fixture(&dir, &store, "restart-merged-worktree");
    complete_queue(&store, &started);
    let old = started.management.workspace.as_ref().unwrap();
    merge_and_remove(old);
    cleanup::recover(&store, &file).unwrap();
    let reopened = HostStore::open(store.identity().parent().unwrap()).unwrap();
    let saved = get_on(&reopened.connection().unwrap(), &started.id).unwrap();
    assert_eq!(saved.management.workspace.as_ref().unwrap().kind, "project");
    assert_eq!(saved.management.workspace.as_ref().unwrap().status, "ready");
    assert!(saved.management.workspace.as_ref().unwrap().error.is_none());
    assert_eq!(
        crate::host_snapshot::load(&file, &reopened).unwrap()["sessions"][0]["directory"],
        saved.management.workspace.unwrap().path
    );
    assert!(!Path::new(&old.path).exists());
}

#[test]
fn multiple_projects_follow_only_the_removed_worktrees() {
    let (dir, store) = store();
    let file = launch_fixture(&dir);
    let second = custom_directory();
    launch_fixture(&second);
    let mut snapshot = crate::host_snapshot::load(&file, &store).unwrap();
    snapshot["workspaces"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"second","name":"Second","path":second.path()}));
    crate::host_snapshot::save(&file, &store, &mut snapshot).unwrap();
    let item = submit(&store, ready_proposal("multiple-follow"), source()).unwrap();
    let mut draft = item.draft.clone();
    draft.workspace_id = "project".into();
    draft.workspace_ids = vec!["project".into(), "second".into()];
    draft.workspace_mode = Some("worktree".into());
    let (started, _) = dispatch::start(
        &store,
        &file,
        &item.id,
        item.revision,
        draft,
        |_| unreachable!(),
    )
    .unwrap();
    complete_queue(&store, &started);
    let work = started.management.workspace.as_ref().unwrap();
    let mut request = queued_request(&store, &started);
    request.resume_id = Some("old-multiple-thread".into());
    merge_and_remove(&work.additional[0]);
    relocation::reconcile(&store, &file, started.session_id.as_deref().unwrap()).unwrap();
    automation::guard_request(&store, &mut request).unwrap();
    assert_eq!(request.cwd, work.path);
    assert_eq!(
        request.additional_directories,
        vec![dunce::canonicalize(second.path())
            .unwrap()
            .to_string_lossy()
            .into_owned()]
    );
    assert!(request.resume_id.is_none());
    let fresh = crate::host_snapshot::load(&file, &store).unwrap();
    assert_eq!(fresh["sessions"][0]["directory"], work.path);
    assert_eq!(
        fresh["sessions"][0]["projectDirectories"][1]["path"],
        request.additional_directories[0]
    );
    assert!(Path::new(&work.path).is_dir());
    merge_and_remove(work);
    relocation::reconcile(&store, &file, started.session_id.as_deref().unwrap()).unwrap();
    assert_eq!(
        get_on(&store.connection().unwrap(), &started.id)
            .unwrap()
            .management
            .workspace
            .unwrap()
            .kind,
        "project"
    );
}

#[test]
fn an_existing_worktree_keeps_its_directory_and_native_thread() {
    let (dir, store) = store();
    let (file, started) = started_fixture(&dir, &store, "keep-live-worktree");
    let before = crate::host_snapshot::load(&file, &store).unwrap();
    assert!(
        relocation::reconcile(&store, &file, started.session_id.as_deref().unwrap())
            .unwrap()
            .is_empty()
    );
    assert_eq!(
        get_on(&store.connection().unwrap(), &started.id)
            .unwrap()
            .revision,
        started.revision
    );
    assert_eq!(crate::host_snapshot::load(&file, &store).unwrap(), before);
}

#[test]
fn missing_custom_directory_is_preserved_as_an_error_without_fallback() {
    let (dir, store) = store();
    let file = launch_fixture(&dir);
    let custom = custom_directory();
    let selected = custom.path().join("chosen");
    let item = submit(&store, ready_proposal("missing-custom-follow"), source()).unwrap();
    let mut draft = item.draft.clone();
    draft.workspace_id.clear();
    draft.workspace_path = selected.to_string_lossy().into();
    let (started, _) = dispatch::start(&store, &file, &item.id, item.revision, draft, |session| {
        Ok(dir.path().join(session).to_string_lossy().into())
    })
    .unwrap();
    complete_queue(&store, &started);
    let mut request = queued_request(&store, &started);
    std::fs::remove_dir_all(&selected).unwrap();
    assert!(
        relocation::reconcile(&store, &file, started.session_id.as_deref().unwrap())
            .unwrap()
            .is_empty()
    );
    assert!(automation::guard_request(&store, &mut request)
        .unwrap_err()
        .contains("目录已不可用"));
    assert!(!selected.exists());
}

#[test]
fn a_rebound_project_cannot_silently_replace_the_worktree_source() {
    let (dir, store) = store();
    let (file, started) = started_fixture(&dir, &store, "reject-rebound-source");
    complete_queue(&store, &started);
    merge_and_remove(started.management.workspace.as_ref().unwrap());
    let other = custom_directory();
    launch_fixture(&other);
    let mut snapshot = crate::host_snapshot::load(&file, &store).unwrap();
    snapshot["workspaces"][0]["path"] = json!(other.path());
    crate::host_snapshot::save(&file, &store, &mut snapshot).unwrap();
    assert!(
        relocation::reconcile(&store, &file, started.session_id.as_deref().unwrap())
            .unwrap_err()
            .contains("绑定项目已改变")
    );
    assert_eq!(
        get_on(&store.connection().unwrap(), &started.id)
            .unwrap()
            .revision,
        started.revision
    );
}
