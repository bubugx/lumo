use super::*;

fn snapshot_with_session(dir: &Directory, store: &HostStore) -> (std::path::PathBuf, Value) {
    let file = launch_fixture(dir);
    let mut snapshot = crate::host_snapshot::load(&file, store).unwrap();
    snapshot["sessions"] = json!([{
        "id":"existing-chat", "name":"已有工作会话", "mode":"single",
        "workspaceId":"project", "workspaceIds":["project"], "agentId":"codex",
        "profileId":"", "permissionMode":"full", "nativeIds":{}, "roleIds":[],
        "messages":[{"id":"original-user","role":"user","name":"你","time":1,"blocks":[{"id":"original-body","type":"text","text":"原会话上下文"}]}]
    }]);
    crate::storage::save(&file, &snapshot).unwrap();
    (file, snapshot)
}

fn link(
    store: &HostStore,
    snapshot: &Value,
    item: &Item,
    command: &str,
    session: &str,
) -> Result<Item, String> {
    let mut request = action(item, command, "link-session");
    request.note = Some(session.into());
    board::apply_with_snapshot(store, &request, Some(snapshot)).map(|(item, events)| {
        assert!(
            events.is_empty(),
            "Attaching a task must not create a conversation or turn"
        );
        item
    })
}

#[test]
fn linking_an_existing_task_preserves_its_identity_and_source_without_dispatching() {
    let (dir, store) = store();
    let (_file, snapshot) = snapshot_with_session(&dir, &store);
    let mut proposal = ready_proposal("existing-task");
    proposal.clarification_required = true;
    proposal.draft.automation = Some(automation::Policy {
        enabled: true,
        ..Default::default()
    });
    let pending = submit(&store, proposal, source()).unwrap();
    let db = store.connection().unwrap();
    db.execute("INSERT INTO host_commands(command_id,session_id,kind,fingerprint,status,created_at,updated_at) VALUES('existing-run','existing-chat','agent.run','fixture','running',1,1)", []).unwrap();
    let linked = link(
        &store,
        &snapshot,
        &pending,
        "link-existing-task",
        "existing-chat",
    )
    .unwrap();
    assert_eq!(linked.id, pending.id);
    assert_eq!(linked.revision, pending.revision + 1);
    assert_eq!(linked.draft.title, pending.draft.title);
    assert_eq!(linked.draft.instruction, pending.draft.instruction);
    assert_eq!(
        serde_json::to_value(&linked.source).unwrap(),
        serde_json::to_value(&pending.source).unwrap()
    );
    assert_eq!(
        serde_json::to_value(&linked.original).unwrap(),
        serde_json::to_value(&pending.original).unwrap()
    );
    assert_eq!(linked.session_id.as_deref(), Some("existing-chat"));
    assert_eq!(linked.run_id.as_deref(), Some("existing-run"));
    assert_eq!(linked.stage.as_deref(), Some("running"));
    assert!(linked.execution_linked && !linked.clarification_required);
    assert_eq!(linked.draft.workspace_id, "project");
    assert_eq!(linked.draft.permission_mode, "full");
    assert!(linked.management.workspace.is_none());
    assert_eq!(
        db.query_row("SELECT COUNT(*) FROM task_inbox", [], |row| row
            .get::<_, i64>(0))
            .unwrap(),
        1
    );
    assert_eq!(
        db.query_row("SELECT COUNT(*) FROM host_queue", [], |row| row
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
    assert_eq!(
        db.query_row("SELECT COUNT(*) FROM host_session_creations", [], |row| row
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
    let replayed = link(
        &store,
        &snapshot,
        &pending,
        "link-existing-task",
        "existing-chat",
    )
    .unwrap();
    assert_eq!(replayed.revision, linked.revision);
    assert!(
        link(&store, &snapshot, &pending, "stale-link", "existing-chat")
            .unwrap_err()
            .contains("已在其他设备更新")
    );
    let reopened = HostStore::open(dir.path()).unwrap();
    assert!(
        get_on(&reopened.connection().unwrap(), &pending.id)
            .unwrap()
            .execution_linked
    );
}

#[test]
fn linking_saves_the_edited_draft_atomically_with_the_session_reference() {
    let (dir, store) = store();
    let (_file, snapshot) = snapshot_with_session(&dir, &store);
    let pending = submit(&store, ready_proposal("link-with-edited-draft"), source()).unwrap();
    let mut draft = pending.draft.clone();
    draft.title = "补写后的关联任务".into();
    let mut request = action(&pending, "link-with-draft", "link-session");
    request.note = Some("missing-session".into());
    request.draft = Some(draft);
    assert!(board::apply_with_snapshot(&store, &request, Some(&snapshot)).is_err());
    let db = store.connection().unwrap();
    let unchanged = get_on(&db, &pending.id).unwrap();
    assert_eq!(unchanged.draft.title, pending.draft.title);
    assert_eq!(unchanged.revision, pending.revision);

    request.note = Some("existing-chat".into());
    let (linked, events) = board::apply_with_snapshot(&store, &request, Some(&snapshot)).unwrap();
    assert_eq!(linked.session_id.as_deref(), Some("existing-chat"));
    assert_eq!(linked.draft.title, "补写后的关联任务");
    assert_eq!(linked.revision, pending.revision + 1);
    assert!(events.is_empty());
}

#[test]
fn attached_task_tracks_real_completion_approval_and_new_runs_in_the_original_session() {
    let (dir, store) = store();
    let (_file, snapshot) = snapshot_with_session(&dir, &store);
    let pending = submit(&store, ready_proposal("link-status"), source()).unwrap();
    let linked = link(&store, &snapshot, &pending, "link-status", "existing-chat").unwrap();
    assert_eq!(linked.stage.as_deref(), Some("ready"));
    assert!(linked.run_id.is_none());
    let db = store.connection().unwrap();
    db.execute("INSERT INTO host_commands(command_id,session_id,kind,fingerprint,status,created_at,updated_at) VALUES('tracked-run','existing-chat','agent.run','fixture','running',1,1)", []).unwrap();
    let running = get_on(&db, &pending.id).unwrap();
    assert_eq!(running.stage.as_deref(), Some("running"));
    db.execute("INSERT INTO host_events(command_id,session_id,kind,data,at) VALUES('tracked-run','existing-chat','agent.approval',?1,1)", [json!({"id":"existing-question","question":true}).to_string()]).unwrap();
    assert_eq!(
        get_on(&db, &pending.id)
            .unwrap()
            .execution_waiting
            .as_deref(),
        Some("question")
    );
    db.execute(
        "UPDATE host_commands SET status='succeeded' WHERE command_id='tracked-run'",
        [],
    )
    .unwrap();
    let review = get_on(&db, &pending.id).unwrap();
    assert_eq!(review.stage.as_deref(), Some("review"));
    let done = board::apply(
        &store,
        &action(&review, "accept-original-delivery", "accept"),
    )
    .unwrap();
    assert_eq!(done.stage.as_deref(), Some("done"));
    db.execute("INSERT INTO host_commands(command_id,session_id,kind,fingerprint,status,created_at,updated_at) VALUES('tracked-next','existing-chat','agent.run','fixture','running',2,2)", []).unwrap();
    let next = get_on(&db, &pending.id).unwrap();
    assert_eq!(next.stage.as_deref(), Some("running"));
    assert_eq!(next.run_id.as_deref(), Some("tracked-next"));
    assert_eq!(next.session_id, linked.session_id);
    assert_eq!(
        db.query_row("SELECT COUNT(*) FROM host_queue", [], |row| row
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
}

#[test]
fn linked_task_rework_reuses_original_context_directory_and_conversation_without_inbox_ownership() {
    let (dir, store) = store();
    let (file, mut snapshot) = snapshot_with_session(&dir, &store);
    let original_directory = dir.path().join("existing-work");
    std::fs::create_dir_all(&original_directory).unwrap();
    snapshot["sessions"][0]["directory"] = json!(original_directory);
    crate::storage::save(&file, &snapshot).unwrap();
    let pending = submit(&store, ready_proposal("link-rework"), source()).unwrap();
    let linked = link(
        &store,
        &snapshot,
        &pending,
        "link-for-rework",
        "existing-chat",
    )
    .unwrap();
    let (started, _) = dispatch::start(
        &store,
        &file,
        &linked.id,
        linked.revision,
        linked.draft.clone(),
        |_| unreachable!(),
    )
    .unwrap();
    assert_eq!(started.session_id.as_deref(), Some("existing-chat"));
    let db = store.connection().unwrap();
    let raw: String = db
        .query_row(
            "SELECT document FROM host_queue_jobs WHERE COALESCE(run_id,json_extract(document,'$.request.runId'))=?1",
            [&started.run_id],
            |row| row.get(0),
        )
        .unwrap();
    let job: Value = serde_json::from_str(&raw).unwrap();
    assert_eq!(
        job["request"]["cwd"],
        json!(dunce::canonicalize(&original_directory)
            .unwrap()
            .to_string_lossy())
    );
    assert!(job["request"].to_string().contains("原会话上下文"));
    complete_queue(&store, &started);
    let review = get_on(&db, &started.id).unwrap();
    let mut request = action(&review, "linked-rework", "rework");
    request.note = Some("继续原会话的验收要求".into());
    let (reworked, _) = dispatch::rework(&store, &file, &request).unwrap();
    assert_eq!(reworked.session_id, linked.session_id);
    assert_ne!(reworked.run_id, started.run_id);
    assert!(reworked.management.workspace.is_none());
    assert_eq!(
        db.query_row("SELECT COUNT(*) FROM host_session_creations", [], |row| row
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
}

#[test]
fn session_links_reject_missing_archived_team_assigned_or_started_targets_atomically() {
    let (dir, store) = store();
    let (_file, snapshot) = snapshot_with_session(&dir, &store);
    let pending = submit(&store, ready_proposal("link-rejected"), source()).unwrap();
    assert!(link(&store, &snapshot, &pending, "link-missing", "missing").is_err());
    for field in ["archivedAt", "mode", "inboxId"] {
        let mut invalid = snapshot.clone();
        invalid["sessions"][0][field] = match field {
            "archivedAt" => json!(1),
            "mode" => json!("team"),
            _ => json!("another-task"),
        };
        assert!(link(
            &store,
            &invalid,
            &pending,
            &format!("invalid-{field}"),
            "existing-chat"
        )
        .is_err());
    }
    assert_eq!(
        get_on(&store.connection().unwrap(), &pending.id)
            .unwrap()
            .revision,
        pending.revision
    );
    let linked = link(&store, &snapshot, &pending, "valid-link", "existing-chat").unwrap();
    assert!(link(
        &store,
        &snapshot,
        &linked,
        "rebind-started",
        "existing-chat"
    )
    .unwrap_err()
    .contains("尚未开始"));
    let another = submit(&store, ready_proposal("another-link"), source()).unwrap();
    assert!(link(
        &store,
        &snapshot,
        &another,
        "already-linked",
        "existing-chat"
    )
    .unwrap_err()
    .contains("已关联其他任务"));
    assert!(get_on(&store.connection().unwrap(), &another.id)
        .unwrap()
        .session_id
        .is_none());
}

#[test]
fn deleted_linked_chat_can_resume_in_its_original_directory() {
    let (dir, store) = store();
    let (file, mut snapshot) = snapshot_with_session(&dir, &store);
    let cwd = dir.path().join("previous-chat-work");
    std::fs::create_dir_all(&cwd).unwrap();
    std::fs::write(cwd.join("existing.txt"), "work in progress").unwrap();
    snapshot["sessions"][0]["directory"] = json!(cwd);
    crate::storage::save(&file, &snapshot).unwrap();
    let pending = submit(&store, ready_proposal("missing-linked-chat"), source()).unwrap();
    let linked = link(&store, &snapshot, &pending, "link-before-deletion", "existing-chat").unwrap();

    // Archiving a conversation is not deletion and does not create a new one.
    snapshot["sessions"][0]["archivedAt"] = json!(host_store::now());
    crate::storage::save(&file, &snapshot).unwrap();
    assert!(reconcile_execution_sessions(&store, &snapshot).unwrap().is_empty());
    assert!(dispatch::start(&store, &file, &linked.id, linked.revision, linked.draft.clone(), |_| unreachable!()).is_err());

    snapshot["sessions"] = json!([]);
    crate::host_snapshot::save(&file, &store, &mut snapshot).unwrap();
    reconcile_execution_sessions(&store, &snapshot).unwrap();
    let missing = get_on(&store.connection().unwrap(), &linked.id).unwrap();
    assert!(missing.execution_session_missing);
    assert_eq!(missing.stage.as_deref(), Some("ready"));
    let (started, _) = dispatch::start(&store, &file, &missing.id, missing.revision, missing.draft.clone(), |_| unreachable!()).unwrap();
    assert_ne!(started.session_id, linked.session_id);
    assert_eq!(started.draft.permission_mode, "full");
    assert!(started.management.workspace.is_none());
    let db = store.connection().unwrap();
    let raw: String = db.query_row("SELECT document FROM host_queue_jobs WHERE COALESCE(run_id,json_extract(document,'$.request.runId'))=?1", [started.run_id], |row| row.get(0)).unwrap();
    let job: Value = serde_json::from_str(&raw).unwrap();
    assert_eq!(job["request"]["cwd"], json!(dunce::canonicalize(&cwd).unwrap().to_string_lossy()));
    assert_eq!(std::fs::read_to_string(cwd.join("existing.txt")).unwrap(), "work in progress");
}
