use super::*;

#[test]
fn continue_and_reassign_keep_task_identity_without_reopening_previous_assignment() {
    let (dir, store) = store();
    let file = launch_fixture(&dir);
    let mut snapshot = crate::host_snapshot::load(&file, &store).unwrap();
    snapshot["roles"] = json!([
        {"id":"builder","name":"工程师","identity":"实现并验证","agentId":"codex","profileId":"","configurationVersion":2},
        {"id":"reviewer","name":"审阅者","identity":"核对并交付","agentId":"codex","profileId":"","configurationVersion":5}
    ]);
    crate::host_snapshot::save(&file, &store, &mut snapshot).unwrap();

    let mut proposal = ready_proposal("execution-actions");
    proposal.draft.workspace_id = "project".into();
    proposal.draft.workspace_mode = Some("worktree".into());
    proposal.draft.automation = Some(automation::Policy {
        role_mode: "specified".into(),
        role_id: Some("builder".into()),
        ..Default::default()
    });
    let task = submit(&store, proposal, source()).unwrap();
    let (started, _) = dispatch::start(
        &store,
        &file,
        &task.id,
        task.revision,
        task.draft.clone(),
        |_| unreachable!(),
    )
    .unwrap();
    let prior_session = started.session_id.clone().unwrap();
    let workspace = started.management.workspace.clone().unwrap();
    let site = projected_site(&store, &started.id, true);
    assert_eq!(site["directory"], workspace.path);
    assert_eq!(site["isolation"], "worktree");
    assert_eq!(site["locationSource"], "queue");
    assert_eq!(site["verification"]["status"], "queued");
    assert!(site["verification"]["at"].as_u64().unwrap() > 0);
    let compact = projected_site(&store, &started.id, false);
    assert!(compact["directory"].is_null());
    assert_eq!(compact["verification"], site["verification"]);
    let result_path = std::path::Path::new(&workspace.path).join("verified.txt");
    std::fs::write(&result_path, "retained result").unwrap();

    let mut early = action(&started, "reassign-while-queued", "reassign-role");
    early.note = Some("reviewer".into());
    assert!(dispatch::followup(&store, &file, &early).is_err());
    complete_queue(&store, &started);
    let current = get_on(&store.connection().unwrap(), &started.id).unwrap();
    let mut continued = action(&current, "continue-first", "continue-session");
    continued.note = Some("处理尚未完成的验证".into());
    let (continued_run, events) = dispatch::followup(&store, &file, &continued).unwrap();
    assert!(!events.is_empty());
    assert_eq!(continued_run.id, current.id);
    assert_eq!(continued_run.session_id, current.session_id);
    assert_ne!(continued_run.run_id, current.run_id);
    assert_eq!(
        continued_run
            .management
            .role
            .as_ref()
            .unwrap()
            .id
            .as_deref(),
        Some("builder")
    );
    assert_eq!(
        continued_run.management.workspace.as_ref().unwrap().path,
        workspace.path
    );
    let (replayed, events) = dispatch::followup(&store, &file, &continued).unwrap();
    assert_eq!(replayed.run_id, continued_run.run_id);
    assert!(events.is_empty());
    complete_queue(&store, &continued_run);

    let current = get_on(&store.connection().unwrap(), &started.id).unwrap();
    let mut stale = action(&current, "reassign-stale-run", "reassign-role");
    stale.run_id = Some("different-run".into());
    stale.note = Some("reviewer".into());
    assert!(dispatch::followup(&store, &file, &stale).is_err());
    let mut role_change = action(&current, "reassign-to-reviewer", "reassign-role");
    role_change.note = Some("reviewer".into());
    let (reassigned, events) = dispatch::followup(&store, &file, &role_change).unwrap();
    assert!(!events.is_empty());
    assert_eq!(reassigned.id, current.id);
    assert_ne!(reassigned.session_id, current.session_id);
    assert_ne!(reassigned.run_id, current.run_id);
    let site = projected_site(&store, &reassigned.id, true);
    assert_eq!(site["directory"], workspace.path);
    assert_eq!(site["runId"].as_str(), reassigned.run_id.as_deref());
    assert_eq!(site["verification"]["status"], "queued");
    assert_eq!(
        reassigned.management.role.as_ref().unwrap().id.as_deref(),
        Some("reviewer")
    );
    assert_eq!(
        reassigned.management.workspace.as_ref().unwrap().path,
        workspace.path
    );
    assert_eq!(
        reassigned
            .management
            .workspace
            .as_ref()
            .unwrap()
            .output_root,
        workspace.output_root
    );
    assert_eq!(
        std::fs::read_to_string(result_path).unwrap(),
        "retained result"
    );
    let snapshot = crate::host_snapshot::load(&file, &store).unwrap();
    let sessions = snapshot["sessions"].as_array().unwrap();
    assert!(sessions
        .iter()
        .any(|session| session["id"] == prior_session && session["archivedAt"].is_number()));
    assert!(sessions
        .iter()
        .any(|session| session["id"].as_str() == reassigned.session_id.as_deref()));
    let db = store.connection().unwrap();
    assert!(host_store::ensure_dispatch_open(&db, &prior_session).is_err());
    let role_receipt: String = db
        .query_row(
            "SELECT json_extract(document,'$.assistant.roleExecution') FROM host_queue_jobs
         WHERE COALESCE(run_id,json_extract(document,'$.request.runId'))=?1",
            [reassigned.run_id.as_deref().unwrap()],
            |row| row.get(0),
        )
        .unwrap();
    let role_receipt: Value = serde_json::from_str(&role_receipt).unwrap();
    assert_eq!(role_receipt["configurationVersion"], 5);
    assert_eq!(role_receipt["assignment"], "specified");
    assert_eq!(role_receipt["workspaceIds"], json!(["project"]));
    let recorded: String = db.query_row(
        "SELECT document FROM task_inbox_timeline WHERE task_id=?1 AND json_extract(document,'$.previousSessionId')=?2",
        params![reassigned.id, prior_session], |row| row.get(0),
    ).unwrap();
    assert!(recorded.contains("审阅者"));
    let (replayed, events) = dispatch::followup(&store, &file, &role_change).unwrap();
    assert_eq!(replayed.run_id, reassigned.run_id);
    assert!(events.is_empty());
}

fn projected_site(store: &HostStore, id: &str, full: bool) -> Value {
    let db = store.connection().unwrap();
    let mut item = get_on(&db, id).unwrap();
    execution_site::project_on(&db, &mut item, full).unwrap();
    json!(item.execution_site)
}

#[test]
fn site_uses_the_linked_runs_launch_configuration_and_only_exposes_directory_fields() {
    let (dir, store) = store();
    let file = launch_fixture(&dir);
    let snapshot = json!({"sessions":[{
        "id":"linked-site","name":"实际会话","mode":"single","workspaceId":"",
        "agentId":"codex","permissionMode":"ask","messages":[]
    }]});
    let item = connections::from_session(
        &store,
        &snapshot,
        "linked-site",
        None,
        true,
        ready_proposal("linked-site"),
    )
    .unwrap();
    assert!(projected_site(&store, &item.id, true).is_null());
    crate::checkpoints::schema(&store).unwrap();
    let cwd = file.parent().unwrap().join("runtime");
    let dependency = cwd.join("dependency");
    let request: crate::types::RunRequest = serde_json::from_value(json!({
        "runId":"linked-run","sessionId":"linked-site",
        "agent":{"id":"codex","name":"Codex","protocol":"codex","command":"codex","args":[]},
        "cwd":cwd,"additionalDirectories":[dependency],"prompt":"PRIVATE_PROMPT"
    }))
    .unwrap();
    store
        .claim("linked-run", "linked-site", "agent.run", &json!({}))
        .unwrap();
    assert!(projected_site(&store, &item.id, true)["directory"].is_null());
    crate::checkpoints::context::record(&store, &request).unwrap();
    let site = projected_site(&store, &item.id, true);
    assert_eq!(site["directory"], json!(cwd));
    assert_eq!(site["additionalDirectories"], json!([dependency]));
    assert_eq!(site["isolation"], "unknown");
    assert_eq!(site["locationSource"], "launch");
    assert_eq!(site["verification"]["status"], "accepted");
    assert!(!site.to_string().contains("PRIVATE_PROMPT"));

    store
        .transition("linked-run", "running", &Value::Null)
        .unwrap();
    store
        .record_agent_events(&[crate::types::AgentEvent {
            run_id: "linked-run".into(),
            session_id: "linked-site".into(),
            kind: "approval".into(),
            data: json!({"id":"approval-one","question":true}),
        }])
        .unwrap();
    let waiting = projected_site(&store, &item.id, true);
    assert_eq!(waiting["verification"]["status"], "question");
    assert_eq!(waiting["verification"]["source"], "run");
    assert_eq!(waiting["directory"], site["directory"]);
}

#[test]
fn site_distinguishes_pending_failed_and_confirmed_stop_receipts() {
    let (dir, store) = store();
    let (file, started) = started_fixture(&dir, &store, "site-stop");
    let failed = action(&started, "site-failed-stop", "stop");
    board::pause_for_control(&store, &failed).unwrap();
    let stopping = projected_site(&store, &started.id, true);
    assert_eq!(stopping["verification"]["status"], "stopping");
    assert_eq!(stopping["verification"]["source"], "control");
    board::release_failed_control(&store, &failed).unwrap();
    let unconfirmed = projected_site(&store, &started.id, true);
    assert_eq!(unconfirmed["verification"]["status"], "stop-unconfirmed");

    let stopped = action(&started, "site-confirmed-stop", "stop");
    board::pause_for_control(&store, &stopped).unwrap();
    let item = board::apply(&store, &stopped).unwrap();
    let confirmation = projected_site(&store, &started.id, true);
    assert_eq!(confirmation["verification"]["status"], "stopped");
    let (restarted, _) = dispatch::start(
        &store,
        &file,
        &item.id,
        item.revision,
        item.draft.clone(),
        |_| unreachable!(),
    )
    .unwrap();
    let site = projected_site(&store, &restarted.id, true);
    assert_eq!(site["verification"]["status"], "queued");
    assert_eq!(site["runId"].as_str(), restarted.run_id.as_deref());
}
