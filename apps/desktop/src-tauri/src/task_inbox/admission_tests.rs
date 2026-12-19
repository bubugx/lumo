use super::*;

#[test]
fn save_and_start_ignores_same_project_tasks_that_are_only_queued() {
    let (dir, store) = store();
    let (_, queued) = started_fixture(&dir, &store, "preflight-queued");
    let mut proposal = ready_proposal("preflight-save-and-start");
    proposal.draft.workspace_id = queued.draft.workspace_id.clone();
    let pending = submit(&store, proposal, source()).unwrap();
    let mut reviewed = pending.draft.clone();
    reviewed.note = "saved before starting".into();
    let saved = update(
        &store,
        &pending.id,
        pending.revision,
        "ready",
        Some(reviewed.clone()),
    )
    .unwrap();
    let db = store.connection().unwrap();
    assert_eq!(
        get_on(&db, &queued.id).unwrap().execution_status.as_deref(),
        Some("queued")
    );
    assert!(
        automation::start_preflight_on(&db, &saved.id, saved.revision, &reviewed, false)
            .unwrap()
            .is_none()
    );
    assert_eq!(
        get_on(&db, &saved.id).unwrap().draft.note,
        "saved before starting"
    );
}

#[test]
fn automatic_dispatch_ignores_same_project_waiters_but_still_applies_queue_policy() {
    let (dir, store) = store();
    let (_, queued) = started_fixture(&dir, &store, "auto-preflight-queued");
    let settings = automation::Settings {
        enabled: true,
        concurrency: 1,
        ..Default::default()
    };
    let db = store.connection().unwrap();
    db.execute(
        "INSERT INTO task_automation_settings VALUES(1,0,?1)",
        [serde_json::to_string(&settings).unwrap()],
    )
    .unwrap();
    let mut proposal = ready_proposal("auto-preflight-candidate");
    proposal.draft.workspace_id = queued.draft.workspace_id.clone();
    proposal.draft.automation = Some(automation::Policy {
        enabled: true,
        role_mode: "direct".into(),
        ..Default::default()
    });
    let pending = submit(&store, proposal, source()).unwrap();
    assert!(automation::automatic_dispatch_allowed_on(&db, &pending).unwrap());
    assert!(automation::start_preflight_on(
        &db,
        &pending.id,
        pending.revision,
        &pending.draft,
        true
    )
    .unwrap()
    .is_none());
}

#[test]
fn stale_running_projection_without_host_reservations_does_not_block_a_new_task() {
    let (dir, store) = store();
    let (_, mut stale) = started_fixture(&dir, &store, "preflight-stale");
    let db = store.connection().unwrap();
    db.execute("DELETE FROM host_queue_jobs", []).unwrap();
    db.execute("DELETE FROM host_queue", []).unwrap();
    stale.execution_status = Some("running".into());
    write_on(&db, &stale).unwrap();
    let mut proposal = ready_proposal("preflight-after-stale");
    proposal.draft.workspace_id = stale.draft.workspace_id.clone();
    let candidate = submit(&store, proposal, source()).unwrap();
    assert_eq!(
        get_on(&db, &stale.id).unwrap().stage.as_deref(),
        Some("running")
    );
    assert!(automation::start_preflight_on(
        &db,
        &candidate.id,
        candidate.revision,
        &candidate.draft,
        false
    )
    .unwrap()
    .is_none());
}

#[test]
fn manual_save_and_start_allows_a_real_writer_in_the_same_project() {
    let (dir, store) = store();
    let (_, writer) = started_fixture(&dir, &store, "preflight-real-writer");
    let mut proposal = ready_proposal("preflight-busy-candidate");
    proposal.draft.workspace_id = writer.draft.workspace_id.clone();
    let pending = submit(&store, proposal, source()).unwrap();
    let mut draft = pending.draft.clone();
    draft.note = "run this saved edit alongside the existing writer".into();
    let saved = update(
        &store,
        &pending.id,
        pending.revision,
        "ready",
        Some(draft.clone()),
    )
    .unwrap();
    let db = store.connection().unwrap();
    store
        .claim(
            "preflight-writer-run",
            writer.session_id.as_deref().unwrap(),
            "agent.run",
            &json!({}),
        )
        .unwrap();
    for status in ["accepted", "running"] {
        if status == "running" {
            store
                .transition("preflight-writer-run", status, &Value::Null)
                .unwrap();
        }
        assert!(
            automation::start_preflight_on(&db, &saved.id, saved.revision, &draft, false)
                .unwrap()
                .is_none(),
            "A same-project writer in {status} must allow a new start"
        );
        assert_eq!(get_on(&db, &saved.id).unwrap().draft.note, draft.note);
        assert!(get_on(&db, &saved.id).unwrap().session_id.is_none());
    }
    store
        .transition("preflight-writer-run", "succeeded", &Value::Null)
        .unwrap();
    // The writer still has a queued turn and remains in the board's running
    // stage. It no longer owns a physical reservation after this real receipt.
    assert_eq!(
        get_on(&db, &writer.id).unwrap().stage.as_deref(),
        Some("running")
    );
    assert!(
        automation::start_preflight_on(&db, &saved.id, saved.revision, &draft, false)
            .unwrap()
            .is_none()
    );
}

fn request_for(store: &HostStore, item: &Item) -> crate::types::RunRequest {
    let raw: String = store
        .connection()
        .unwrap()
        .query_row(
            "SELECT document FROM host_queue_jobs WHERE json_extract(document,'$.request.runId')=?1",
            [item.run_id.as_deref()],
            |row| row.get(0),
        )
        .unwrap();
    serde_json::from_value(serde_json::from_str::<Value>(&raw).unwrap()["request"].clone()).unwrap()
}

#[test]
fn save_and_start_prepares_the_selected_project_directory_while_another_task_is_running() {
    let (dir, store) = store();
    let file = launch_fixture(&dir);
    let first = submit(&store, ready_proposal("shared-original-first"), source()).unwrap();
    let mut draft = first.draft.clone();
    draft.workspace_id = "project".into();
    let (running, _) = dispatch::start(
        &store,
        &file,
        &first.id,
        first.revision,
        draft,
        |_| unreachable!(),
    )
    .unwrap();
    store
        .claim(
            "shared-original-active",
            running.session_id.as_deref().unwrap(),
            "agent.run",
            &json!({}),
        )
        .unwrap();
    store
        .transition("shared-original-active", "running", &Value::Null)
        .unwrap();

    let pending = submit(&store, ready_proposal("shared-original-second"), source()).unwrap();
    let mut draft = pending.draft.clone();
    draft.workspace_id = "project".into();
    draft.note = "saved while another task writes in this directory".into();
    let saved = update(
        &store,
        &pending.id,
        pending.revision,
        "ready",
        Some(draft.clone()),
    )
    .unwrap();
    let db = store.connection().unwrap();
    assert!(
        automation::start_preflight_on(&db, &saved.id, saved.revision, &draft, false)
            .unwrap()
            .is_none()
    );
    let (started, _) = dispatch::start(
        &store,
        &file,
        &saved.id,
        saved.revision,
        draft,
        |_| unreachable!(),
    )
    .unwrap();
    assert_eq!(started.draft.note, saved.draft.note);
    assert_eq!(
        started.management.workspace.as_ref().unwrap().path,
        running.management.workspace.as_ref().unwrap().path
    );
    assert_eq!(
        started.management.workspace.as_ref().unwrap().kind,
        "project"
    );
    assert_ne!(started.session_id, running.session_id);
    assert!(automation::can_claim_on(&db, started.session_id.as_deref().unwrap()).unwrap());
    let mut request = request_for(&store, &started);
    automation::guard_request(&store, &mut request).unwrap();
    assert_eq!(request.cwd, running.management.workspace.unwrap().path);
    assert_eq!(
        store.get("shared-original-active").unwrap().unwrap().status,
        "running"
    );
}

#[test]
fn queued_tasks_sharing_a_directory_do_not_block_claim_or_conversation_followup() {
    let (dir, store) = store();
    let (_, first) = started_fixture(&dir, &store, "directory-admission-first");
    let (_, mut second) = started_fixture(&dir, &store, "directory-admission-second");
    second.management.workspace.as_mut().unwrap().path =
        first.management.workspace.as_ref().unwrap().path.clone();
    let db = store.connection().unwrap();
    write_on(&db, &second).unwrap();
    for item in [&first, &second] {
        assert_eq!(
            get_on(&db, &item.id).unwrap().stage.as_deref(),
            Some("running")
        );
        assert!(automation::can_claim_on(&db, item.session_id.as_deref().unwrap()).unwrap());
    }

    // The previous turn has finished, while another task still waits in the
    // same project. Sending a follow-up must not mistake that waiter for a CLI.
    complete_queue(&store, &first);
    let mut request = request_for(&store, &first);
    request.run_id = "directory-admission-followup".into();
    automation::guard_request(&store, &mut request).unwrap();
}

#[test]
fn shared_directory_allows_claims_during_running_and_suspended_turns() {
    let (dir, store) = store();
    let (_, first) = started_fixture(&dir, &store, "directory-reservation-first");
    let (_, mut second) = started_fixture(&dir, &store, "directory-reservation-second");
    second.management.workspace.as_mut().unwrap().path =
        first.management.workspace.as_ref().unwrap().path.clone();
    let db = store.connection().unwrap();
    write_on(&db, &second).unwrap();
    db.execute("UPDATE host_queue_jobs SET state='running' WHERE message_id IN (SELECT message_id FROM host_queue WHERE session_id=?1)", [first.session_id.as_deref()]).unwrap();
    assert!(automation::can_claim_on(&db, second.session_id.as_deref().unwrap()).unwrap());
    complete_queue(&store, &first);
    let active_run = "directory-approval-run";
    store
        .claim(
            active_run,
            first.session_id.as_deref().unwrap(),
            "agent.run",
            &json!({}),
        )
        .unwrap();
    assert!(automation::can_claim_on(&db, second.session_id.as_deref().unwrap()).unwrap());
    store
        .transition(active_run, "running", &Value::Null)
        .unwrap();
    db.execute("INSERT INTO host_events(command_id,session_id,kind,data,at) VALUES(?1,?2,'agent.approval',?3,1)", params![active_run,first.session_id,json!({"id":"wait","schedulerSuspended":true}).to_string()]).unwrap();
    assert!(get_on(&db, &first.id).unwrap().management.waiting_suspended);
    assert!(automation::can_claim_on(&db, second.session_id.as_deref().unwrap()).unwrap());
    store
        .transition(active_run, "succeeded", &Value::Null)
        .unwrap();
    assert!(automation::can_claim_on(&db, second.session_id.as_deref().unwrap()).unwrap());
}

#[test]
fn stopped_tasks_cannot_claim_a_queued_turn_before_the_stop_receipt() {
    let (dir, store) = store();
    let (_, mut item) = started_fixture(&dir, &store, "stop-admission");
    item.control_pending = Some("stop-not-yet-finished".into());
    let db = store.connection().unwrap();
    write_on(&db, &item).unwrap();
    assert!(!automation::can_claim_on(&db, item.session_id.as_deref().unwrap()).unwrap());
    let mut request = request_for(&store, &item);
    assert_eq!(
        automation::guard_request(&store, &mut request).unwrap_err(),
        "任务正在停止，请等待停止回执后继续"
    );
    item.management.workspace = None;
    write_on(&db, &item).unwrap();
    assert!(automation::guard_request(&store, &mut request).is_err());
}

#[test]
fn followup_allows_shared_projects_and_additional_directories_with_available_capacity() {
    let (dir, store) = store();
    let (_, first) = started_fixture(&dir, &store, "admission-reasons-first");
    let (_, second) = started_fixture(&dir, &store, "admission-reasons-second");
    let db = store.connection().unwrap();
    store
        .claim(
            "busy-command",
            first.session_id.as_deref().unwrap(),
            "agent.run",
            &json!({}),
        )
        .unwrap();
    store
        .transition("busy-command", "running", &Value::Null)
        .unwrap();
    let mut request = request_for(&store, &second);
    let mut settings = automation::Settings {
        concurrency: 1,
        ..Default::default()
    };
    db.execute(
        "INSERT INTO task_automation_settings VALUES(1,0,?1)",
        [serde_json::to_string(&settings).unwrap()],
    )
    .unwrap();
    assert_eq!(
        automation::guard_request(&store, &mut request).unwrap_err(),
        "执行槽位已满，等待当前任务结束后继续"
    );
    settings.concurrency = 2;
    db.execute(
        "UPDATE task_automation_settings SET document=?1",
        [serde_json::to_string(&settings).unwrap()],
    )
    .unwrap();
    automation::guard_request(&store, &mut request).unwrap();
    let mut shared = first.clone();
    shared
        .management
        .workspace
        .as_mut()
        .unwrap()
        .additional
        .push(second.management.workspace.as_ref().unwrap().clone());
    write_on(&db, &shared).unwrap();
    automation::guard_request(&store, &mut request).unwrap();
    store
        .transition("busy-command", "succeeded", &Value::Null)
        .unwrap();
    automation::guard_request(&store, &mut request).unwrap();
    let mut unavailable = get_on(&db, &second.id).unwrap();
    for status in ["releasing", "released", "restoring", "cleanup-error"] {
        unavailable.management.workspace.as_mut().unwrap().status = status.into();
        write_on(&db, &unavailable).unwrap();
        assert!(!automation::can_claim_on(&db, second.session_id.as_deref().unwrap()).unwrap());
        assert_eq!(
            automation::guard_request(&store, &mut request).unwrap_err(),
            "任务工作区尚未就绪，请在任务中心恢复现场后继续"
        );
    }
    unavailable.management.archived_at = Some(host_store::now());
    write_on(&db, &unavailable).unwrap();
    assert_eq!(
        automation::guard_request(&store, &mut request).unwrap_err(),
        "请先恢复归档任务"
    );
}
