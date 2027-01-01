use super::*;

#[test]
fn dispatch_uses_the_supplied_defaults_snapshot() {
    let (dir, store) = store();
    let file = launch_fixture(&dir);
    let mut proposal = ready_proposal("defaults-snapshot");
    proposal.draft.permission_mode = "default".into();
    let task = submit(&store, proposal, source()).unwrap();
    let selected = defaults::Settings {
        permission_mode: crate::types::PermissionMode::Auto,
        ..Default::default()
    };
    // The stored settings can differ from the snapshot supplied to dispatch.
    assert_eq!(defaults::settings(&store).unwrap().permission_mode, crate::types::PermissionMode::Ask);
    let (started, _) = dispatch::start_with_defaults(
        &store,
        &file,
        &task.id,
        task.revision,
        task.draft.clone(),
        &selected,
        |id| {
            let path = dir.path().join("chats").join(id);
            std::fs::create_dir_all(&path).unwrap();
            Ok(path.to_string_lossy().into())
        },
        dispatch::StartMode::Manual,
    )
    .unwrap();
    let snapshot = crate::host_snapshot::load(&file, &store).unwrap();
    let session = snapshot["sessions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|session| session["id"].as_str() == started.session_id.as_deref())
        .unwrap();
    assert_eq!(session["permissionMode"], "auto");
    assert_eq!(started.draft.permission_mode, "default");
}

#[test]
fn computer_rules_resolve_shared_references_in_actual_prepared_jobs() {
    let (dir, store) = store();
    let file = launch_fixture(&dir);
    let mut snapshot = crate::host_snapshot::load(&file, &store).unwrap();
    snapshot["resources"] = json!([
        {"id":"schedule-skill","kind":"skill","name":"调度技能","path":dir.path().join("skills/check/SKILL.md"),"content":"SCHEDULE_SKILL_BODY","enabled":false},
        {"id":"schedule-rule","kind":"rule","name":"调度规则","path":dir.path().join("rules/check.md"),"content":"SCHEDULE_RULE_BODY","enabled":false},
        {"id":"schedule-mcp","kind":"mcp","name":"调度工具","path":dir.path().join("mcp/check.json"),"content":"{\"mcpServers\":{\"scheduler-check\":{\"command\":\"echo\",\"args\":[\"ok\"]}}}","enabled":false}
    ]);
    crate::storage::save(&file, &snapshot).unwrap();
    let settings = automation::Settings {
        rules: "遵循 [@ id=\"resource:schedule-rule\" label=\"调度规则\"]".into(),
        mention_ids: ["schedule-skill", "schedule-rule", "schedule-mcp"]
            .map(|id| format!("resource:{id}"))
            .to_vec(),
        ..Default::default()
    };
    store
        .connection()
        .unwrap()
        .execute(
            "INSERT INTO task_automation_settings VALUES(1,0,?1)",
            [serde_json::to_string(&settings).unwrap()],
        )
        .unwrap();
    let pending = submit(&store, ready_proposal("schedule-references"), source()).unwrap();
    let (started, _) = dispatch::start(
        &store,
        &file,
        &pending.id,
        pending.revision,
        pending.draft.clone(),
        |id| {
            let path = dir.path().join("chats").join(id);
            std::fs::create_dir_all(&path).unwrap();
            Ok(path.to_string_lossy().into())
        },
    )
    .unwrap();
    assert!(
        started.draft.mention_ids.is_empty(),
        "Computer rules must not rewrite the task's own references"
    );
    assert_eq!(started.management.rules_snapshot, "遵循 @调度规则");
    let raw: String = store.connection().unwrap().query_row("SELECT document FROM host_queue_jobs WHERE json_extract(document,'$.request.runId')=?1", [started.run_id.as_deref()], |r| r.get(0)).unwrap();
    let job: Value = serde_json::from_str(&raw).unwrap();
    let instructions = job["request"]["instructions"].as_str().unwrap();
    assert!(
        instructions.contains("SCHEDULE_SKILL_BODY") && instructions.contains("SCHEDULE_RULE_BODY")
    );
    assert!(job["request"]["mcpServers"]
        .as_array()
        .unwrap()
        .iter()
        .any(|server| server["name"] == "scheduler-check"));

    snapshot["libraryRoot"] = json!(dir.path());
    let mut input: crate::types::SingleTurnPreparation = serde_json::from_value(
        serde_json::from_str::<Value>(include_str!(
            "../../../../../packages/protocol/fixtures/single-turn-preparation-v1.json"
        ))
        .unwrap()["samples"][0]["input"]
            .clone(),
    )
    .unwrap();
    input.configuration = snapshot;
    input.session["id"] = json!(started.session_id);
    input.session["messages"] = json!([{"id":"followup","role":"user","blocks":[{"type":"text","text":"继续"}],"mentionIds":["resource:task-own"]}]);
    automation::bind_preparation(&store, &mut input).unwrap();
    let mentions = input.session["messages"][0]["mentionIds"]
        .as_array()
        .unwrap();
    assert_eq!(mentions.len(), 4);
    assert_eq!(mentions[0], "resource:task-own");

    input.configuration["resources"] = json!([]);
    assert!(automation::bind_preparation(&store, &mut input)
        .unwrap_err()
        .contains("已移除"));
}

#[test]
fn legacy_waiting_limits_are_read_but_never_persisted_or_used_for_capacity() {
    let (_dir, store) = store();
    let settings: automation::Settings = serde_json::from_value(json!({
        "revision":0,"enabled":true,"concurrency":1,"maxWaiting":1,"rules":"",
        "notificationChannelIds":[],"columns":[],"retentionDays":null
    }))
    .unwrap();
    assert!(serde_json::to_value(&settings)
        .unwrap()
        .get("maxWaiting")
        .is_none());
    store
        .connection()
        .unwrap()
        .execute(
            "INSERT INTO task_automation_settings VALUES(1,0,?1)",
            [serde_json::to_string(&settings).unwrap()],
        )
        .unwrap();
    assert!(automation::settings(&store).unwrap().mention_ids.is_empty());
}

fn business_queue(store: &HostStore, automatic: bool) -> automation::Settings {
    automation::save_settings(
        store,
        automation::Settings {
            enabled: true,
            columns: vec![automation::Column {
                id: "release-queue".into(),
                name: "版本发布".into(),
                _legacy_stage: None,
                automatic,
            }],
            ..Default::default()
        },
    )
    .unwrap()
}

fn business_proposal(key: &str) -> Proposal {
    let mut proposal = ready_proposal(key);
    proposal.draft.workspace_id = "project".into();
    proposal.draft.automation = Some(automation::Policy {
        enabled: true,
        role_mode: "direct".into(),
        column_id: Some("release-queue".into()),
        ..Default::default()
    });
    proposal
}

#[test]
fn ready_tasks_follow_the_global_scheduler_without_rewriting_legacy_flags() {
    let (dir, store) = store();
    let file = launch_fixture(&dir);
    let db = store.connection().unwrap();
    let mut settings = business_queue(&store, false);
    settings.enabled = false;
    let mut settings = automation::save_settings(&store, settings).unwrap();
    let original_tasks = [
        submit(&store, ready_proposal("legacy-no-policy"), source()).unwrap(),
        submit(&store, business_proposal("legacy-false-policy"), source()).unwrap(),
        submit(&store, business_proposal("legacy-paused-policy"), source()).unwrap(),
        submit(
            &store,
            ready_proposal("ready-external-proposal"),
            Source {
                kind: "plugin".into(),
                id: "plugin:fixture".into(),
                ..source()
            },
        )
        .unwrap(),
    ];
    // Write the two document shapes saved by earlier clients. New-task defaults
    // must not hide the compatibility problem with persisted ready tasks.
    db.execute(
        "UPDATE task_inbox SET document=json_remove(document,'$.automation','$.original.automation') WHERE id=?1",
        [&original_tasks[0].id],
    )
    .unwrap();
    db.execute(
        "UPDATE task_inbox SET document=json_set(document,'$.automation',json(?2),'$.original.automation',json(?2)) WHERE id=?1",
        params![
            &original_tasks[1].id,
            json!({"enabled":false,"roleMode":"direct","rules":"核对原始交付","columnId":"release-queue"}).to_string(),
        ],
    )
    .unwrap();
    db.execute(
        "UPDATE task_inbox SET document=json_set(document,'$.automation.enabled',json('false'),'$.management.automationPaused',json('true')) WHERE id=?1",
        [&original_tasks[2].id],
    )
    .unwrap();
    let tasks = original_tasks.map(|task| get_on(&db, &task.id).unwrap());
    for task in &tasks {
        assert_eq!(task.stage.as_deref(), Some("ready"));
        assert!(task.run_id.is_none());
        assert!(!automation::automatic_dispatch_allowed_on(&db, task).unwrap());
        assert!(
            automation::start_preflight_on(&db, &task.id, task.revision, &task.draft, true)
                .unwrap()
                .is_some()
        );
    }
    assert_eq!(scheduled_job_count(&db), 0);

    settings.enabled = true;
    automation::save_settings(&store, settings).unwrap();
    for task in &tasks {
        assert!(automation::automatic_dispatch_allowed_on(&db, task).unwrap());
        assert!(
            automation::start_preflight_on(&db, &task.id, task.revision, &task.draft, true)
                .unwrap()
                .is_none()
        );
        let start = || {
            dispatch::start_with_mode(
                &store,
                &file,
                &task.id,
                task.revision,
                task.draft.clone(),
                |id| {
                    let path = dir.path().join("chats").join(id);
                    std::fs::create_dir_all(&path).map_err(error)?;
                    Ok(path.to_string_lossy().into())
                },
                true,
            )
            .unwrap()
        };
        let (started, _) = start();
        assert_eq!(started.stage.as_deref(), Some("running"));
        assert_eq!(
            serde_json::to_value(&started.draft.automation).unwrap(),
            serde_json::to_value(&task.draft.automation).unwrap()
        );
        let run = started.run_id.as_deref().unwrap();
        let raw: String = db.query_row(
            "SELECT document FROM host_queue_jobs WHERE json_extract(document,'$.request.runId')=?1",
            [run],
            |row| row.get(0),
        ).unwrap();
        let job: Value = serde_json::from_str(&raw).unwrap();
        assert!(job["request"]["instructions"]
            .as_str()
            .unwrap()
            .contains("<lumo-task>continue</lumo-task>"));
        let (duplicate, events) = start();
        assert_eq!(duplicate.run_id.as_deref(), Some(run));
        assert!(events.is_empty());
    }
    assert_eq!(scheduled_job_count(&db), tasks.len() as i64);
    let saved = get_on(&db, &tasks[1].id).unwrap();
    let policy = saved.draft.automation.unwrap();
    assert_eq!(policy.role_mode, "direct");
    assert_eq!(policy.rules, "核对原始交付");
    assert_eq!(policy.column_id.as_deref(), Some("release-queue"));
}

fn scheduled_job_count(db: &rusqlite::Connection) -> i64 {
    db.query_row("SELECT COUNT(*) FROM host_queue_jobs", [], |row| row.get(0))
        .unwrap()
}

#[test]
fn manually_held_ready_task_is_not_dispatched_until_explicit_start() {
    let (dir, store) = store();
    let file = launch_fixture(&dir);
    business_queue(&store, false);
    let mut proposal = ready_proposal("role-task-held");
    proposal.draft.manual_dispatch = true;
    let task = submit(&store, proposal, source()).unwrap();
    let db = store.connection().unwrap();
    assert_eq!(task.stage.as_deref(), Some("ready"));
    assert!(get_on(&db, &task.id).unwrap().draft.manual_dispatch);
    let mut older_client_edit = task.draft.clone();
    older_client_edit.manual_dispatch = false;
    let updated = update(&store, &task.id, task.revision, "edit", Some(older_client_edit)).unwrap();
    assert!(updated.draft.manual_dispatch);
    assert!(!automation::automatic_dispatch_allowed_on(&db, &updated).unwrap());
    assert!(automation::start_preflight_on(&db, &updated.id, updated.revision, &updated.draft, true)
        .unwrap().is_some());
    assert_eq!(scheduled_job_count(&db), 0);
    assert!(automation::start_preflight_on(&db, &updated.id, updated.revision, &updated.draft, false)
        .unwrap().is_none());
    let (started, _) = dispatch::start_with_mode(
        &store, &file, &updated.id, updated.revision, updated.draft,
        |id| {
            let path = dir.path().join("chats").join(id);
            std::fs::create_dir_all(&path).map_err(error)?;
            Ok(path.to_string_lossy().into_owned())
        },
        false,
    ).unwrap();
    assert_eq!(started.state, "started");
    assert!(started.run_id.is_some());
    assert_eq!(scheduled_job_count(&db), 1);
}

#[test]
fn legacy_task_actions_and_linked_sessions_follow_real_lifecycle_state() {
    let (dir, store) = store();
    let file = launch_fixture(&dir);
    business_queue(&store, false);
    let db = store.connection().unwrap();
    let ready = submit(&store, ready_proposal("legacy-task-actions"), source()).unwrap();
    for operation in ["pause-auto", "enable-auto"] {
        let request = action(&ready, &format!("old-task-{operation}"), operation);
        assert!(automation::manage_on(&store, &file, &request)
            .unwrap_err().contains("全局自动调度"));
    }
    let task = get_on(&db, &ready.id).unwrap();
    assert_eq!(task.revision, ready.revision);
    assert!(automation::automatic_dispatch_allowed_on(&db, &task).unwrap());
    assert_eq!(
        serde_json::to_value(&task.draft.automation).unwrap(),
        serde_json::to_value(&ready.draft.automation).unwrap()
    );

    let mut snapshot = crate::host_snapshot::load(&file, &store).unwrap();
    snapshot["sessions"] = json!([{"id":"linked-chat","name":"已有会话","mode":"single","workspaceId":"","agentId":"codex","permissionMode":"ask","messages":[]}]);
    crate::storage::save(&file, &snapshot).unwrap();
    let linked = connections::from_session(
        &store,
        &snapshot,
        "linked-chat",
        None,
        true,
        ready_proposal("linked-ready"),
    )
    .unwrap();
    assert_eq!(linked.stage.as_deref(), Some("ready"));
    assert!(!automation::automatic_dispatch_allowed_on(&db, &linked).unwrap());
    assert_eq!(scheduled_job_count(&db), 0);
}

#[test]
fn automatic_continuation_recovers_tasks_that_reached_a_legacy_round_limit() {
    let (dir, store) = store();
    let file = launch_fixture(&dir);
    business_queue(&store, true);
    let mut proposal = business_proposal("legacy-round-limit");
    proposal
        .draft
        .automation
        .as_mut()
        .unwrap()
        ._legacy_max_attempts = 20;
    let ready = submit(&store, proposal, source()).unwrap();
    let (started, _) = dispatch::start_with_mode(
        &store,
        &file,
        &ready.id,
        ready.revision,
        ready.draft.clone(),
        |_| unreachable!(),
        true,
    )
    .unwrap();
    complete_queue(&store, &started);
    let db = store.connection().unwrap();
    let mut review = get_on(&db, &started.id).unwrap();
    review.management.attempt = 20;
    review.management.error = Some("自动接续轮数已用完，请检查结果后手动继续".into());
    write_on(&db, &review).unwrap();

    schema(&store).unwrap();
    schema(&store).unwrap();
    let upgraded = get_on(&db, &started.id).unwrap();
    assert!(upgraded.management.error.is_none());
    assert_eq!(upgraded.revision, review.revision + 1);
    let mut request = action(&upgraded, "task-continue-legacy-round-limit", "rework");
    request.note = Some("继续完成未验收的工作".into());
    let (continued, _) = dispatch::rework(&store, &file, &request).unwrap();
    assert_ne!(continued.run_id, upgraded.run_id);
    assert_eq!(continued.session_id, started.session_id);
    assert_eq!(continued.management.attempt, 21);
}

#[test]
fn business_queue_groups_work_across_automatic_start_continuation_and_acceptance() {
    let (dir, store) = store();
    let file = launch_fixture(&dir);
    business_queue(&store, false);
    let mut proposal = business_proposal("business-lifecycle");
    proposal.clarification_required = true;
    let clarify = submit(&store, proposal, source()).unwrap();
    assert_eq!(clarify.stage.as_deref(), Some("clarify"));
    let db = store.connection().unwrap();
    assert!(!automation::automatic_dispatch_allowed_on(&db, &clarify).unwrap());
    let ready = update(
        &store,
        &clarify.id,
        clarify.revision,
        "ready",
        Some(clarify.draft.clone()),
    )
    .unwrap();
    assert!(ready.management.waiting_reason.is_none());
    let (running, _) = dispatch::start_with_mode(
        &store,
        &file,
        &ready.id,
        ready.revision,
        ready.draft.clone(),
        |_| unreachable!(),
        true,
    )
    .unwrap();
    assert_eq!(running.stage.as_deref(), Some("running"));
    complete_queue(&store, &running);
    let review = get_on(&db, &running.id).unwrap();
    assert_eq!(review.stage.as_deref(), Some("review"));
    assert!(automation::wait_reason(&review, &[review.clone()]).is_none());
    let mut automatic = action(&review, "task-continue-business-queue", "rework");
    automatic.note = Some("继续未完成项".into());
    let mut settings = automation::settings(&store).unwrap();
    settings.enabled = false;
    let mut settings = automation::save_settings(&store, settings).unwrap();
    let (still_review, events) = dispatch::rework(&store, &file, &automatic).unwrap();
    assert_eq!(still_review.run_id, review.run_id);
    assert!(events.is_empty());
    settings.enabled = true;
    automation::save_settings(&store, settings).unwrap();
    let (continued, _) = dispatch::rework(&store, &file, &automatic).unwrap();
    assert_ne!(continued.run_id, review.run_id);
    complete_queue(&store, &continued);
    let review = get_on(&store.connection().unwrap(), &continued.id).unwrap();
    let done = board::apply(&store, &action(&review, "business-accept", "accept")).unwrap();
    assert_eq!(done.stage.as_deref(), Some("done"));
    for item in [&clarify, &ready, &running, &still_review, &continued, &done] {
        assert_eq!(
            item.draft.automation.as_ref().unwrap().column_id.as_deref(),
            Some("release-queue")
        );
    }
    assert_eq!(
        store
            .connection()
            .unwrap()
            .query_row("SELECT COUNT(*) FROM host_queue", [], |row| row
                .get::<_, i64>(0))
            .unwrap(),
        2
    );
}

#[test]
fn an_actual_stop_keeps_a_completed_turn_from_being_continued_automatically() {
    let (dir, store) = store();
    let (file, running) = started_fixture(&dir, &store, "stop-before-continuation");
    business_queue(&store, false);
    complete_queue(&store, &running);
    let db = store.connection().unwrap();
    let review = get_on(&db, &running.id).unwrap();
    assert_eq!(review.stage.as_deref(), Some("review"));
    let stop = action(&review, "stop-reviewed-turn", "stop");
    board::pause_for_control(&store, &stop).unwrap();
    let stopped = board::apply(&store, &stop).unwrap();
    assert_eq!(stopped.stage.as_deref(), Some("review"));
    assert!(stopped.control_pending.is_none());
    assert!(!automation::automatic_dispatch_allowed_on(&db, &stopped).unwrap());

    let mut automatic = action(&stopped, "task-continue-stopped-turn", "rework");
    automatic.note = Some("继续未完成项".into());
    let (unchanged, events) = dispatch::rework(&store, &file, &automatic).unwrap();
    assert_eq!(unchanged.run_id, review.run_id);
    assert!(events.is_empty());
    assert_eq!(scheduled_job_count(&db), 1);
}

#[test]
fn global_scheduler_is_rechecked_before_the_native_job_is_committed() {
    let (dir, store) = store();
    let file = launch_fixture(&dir);
    business_queue(&store, true);
    let mut proposal = business_proposal("queue-preparation-race");
    proposal.draft.workspace_id.clear();
    let ready = submit(&store, proposal, source()).unwrap();
    let (waiting, events) = dispatch::start_with_mode(
        &store,
        &file,
        &ready.id,
        ready.revision,
        ready.draft.clone(),
        |session| {
            let mut settings = automation::settings(&store)?;
            settings.enabled = false;
            automation::save_settings(&store, settings)?;
            let path = dir.path().join("chats").join(session);
            std::fs::create_dir_all(&path).map_err(error)?;
            Ok(path.to_string_lossy().into())
        },
        true,
    )
    .unwrap();
    assert!(waiting.run_id.is_none() && events.is_empty());
    assert_eq!(
        store
            .connection()
            .unwrap()
            .query_row("SELECT COUNT(*) FROM host_queue", [], |row| row
                .get::<_, i64>(0))
            .unwrap(),
        0
    );
    assert!(get_on(&store.connection().unwrap(), &ready.id)
        .unwrap().management.waiting_reason.is_none());
    let mut settings = automation::settings(&store).unwrap();
    settings.enabled = true;
    settings.columns[0].automatic = false;
    automation::save_settings(&store, settings).unwrap();
    let (running, _) = dispatch::start_with_mode(
        &store,
        &file,
        &ready.id,
        ready.revision,
        ready.draft.clone(),
        |session| {
            let path = dir.path().join("chats").join(session);
            std::fs::create_dir_all(&path).map_err(error)?;
            Ok(path.to_string_lossy().into())
        },
        true,
    )
    .unwrap();
    assert_eq!(running.stage.as_deref(), Some("running"));
}

#[test]
fn business_queues_allow_shared_projects_and_respect_capacity_and_dependencies() {
    let (dir, store) = store();
    let file = launch_fixture(&dir);
    let mut settings = business_queue(&store, true);
    settings.columns.push(automation::Column {
        id: "content-queue".into(),
        name: "内容制作".into(),
        _legacy_stage: None,
        automatic: true,
    });
    settings.concurrency = 2;
    automation::save_settings(&store, settings).unwrap();
    let first = submit(&store, business_proposal("queue-shared-first"), source()).unwrap();
    let mut proposal = business_proposal("queue-shared-second");
    proposal.draft.automation.as_mut().unwrap().column_id = Some("content-queue".into());
    let second = submit(&store, proposal, source()).unwrap();
    let (running, _) = dispatch::start_with_mode(
        &store,
        &file,
        &first.id,
        first.revision,
        first.draft.clone(),
        |_| unreachable!(),
        true,
    )
    .unwrap();
    let db = store.connection().unwrap();
    // Scheduling creates a waiter. This scenario exercises an actual claimed
    // turn, which owns a computer execution slot and allows the same project.
    db.execute("UPDATE host_queue_jobs SET state='running' WHERE message_id IN (SELECT message_id FROM host_queue WHERE session_id=?1)", [running.session_id.as_deref()]).unwrap();
    assert!(
        automation::automatic_dispatch_allowed_on(&db, &second).unwrap(),
        "Another queue may run in the same project when capacity is available"
    );
    let mut other_project = second.clone();
    other_project.draft.workspace_id = "other-project".into();
    assert!(automation::automatic_dispatch_allowed_on(&db, &other_project).unwrap());
    let mut settings = automation::settings(&store).unwrap();
    settings.concurrency = 1;
    automation::save_settings(&store, settings).unwrap();
    assert!(
        !automation::automatic_dispatch_allowed_on(&db, &other_project).unwrap(),
        "Queues share the execution computer's capacity"
    );
    complete_queue(&store, &running);
    let mut dependent = second.clone();
    dependent.draft.automation.as_mut().unwrap().dependencies = vec![first.id.clone()];
    assert!(
        !automation::automatic_dispatch_allowed_on(&db, &dependent).unwrap(),
        "Delivery must be accepted before a dependent task starts"
    );
    let review = get_on(&db, &first.id).unwrap();
    board::apply(
        &store,
        &action(&review, "accept-queue-dependency", "accept"),
    )
    .unwrap();
    assert!(automation::automatic_dispatch_allowed_on(&db, &dependent).unwrap());
    let mut settings = automation::settings(&store).unwrap();
    settings.enabled = false;
    automation::save_settings(&store, settings).unwrap();
    assert!(!automation::automatic_dispatch_allowed_on(&db, &dependent).unwrap());
}

#[test]
fn queue_references_are_validated_when_edited_and_stale_grouping_can_still_run() {
    let (dir, store) = store();
    let file = launch_fixture(&dir);
    let settings = business_queue(&store, true);
    let ready = submit(&store, business_proposal("queue-removal"), source()).unwrap();
    let mut removed = settings.clone();
    removed.columns.clear();
    assert!(automation::save_settings(&store, removed.clone())
        .unwrap_err()
        .contains("先移出"));
    let mut queue_action = action(&ready, "queue-move-default", "queue");
    queue_action.note = Some(String::new());
    let moved = automation::manage_on(&store, &file, &queue_action).unwrap();
    assert_eq!(moved.stage, ready.stage);
    assert!(moved.draft.automation.as_ref().unwrap().column_id.is_none());
    automation::save_settings(&store, removed).unwrap();
    let replay = submit(&store, business_proposal("queue-removal"), source()).unwrap();
    assert_eq!(replay.id, moved.id);
    assert!(automation::save_settings(&store, settings)
        .unwrap_err()
        .contains("已更新"));
    assert!(
        submit(&store, business_proposal("queue-unavailable"), source())
            .unwrap_err()
            .contains("队列已不可用")
    );
    let mut invalid = moved.draft.clone();
    invalid.automation.as_mut().unwrap().column_id = Some("missing-queue".into());
    assert!(
        update(&store, &moved.id, moved.revision, "edit", Some(invalid))
            .unwrap_err()
            .contains("队列已不可用")
    );
    let db = store.connection().unwrap();
    db.execute(
        "UPDATE task_inbox SET document=json_set(document,'$.automation.columnId','missing-queue') WHERE id=?1",
        [&moved.id],
    ).unwrap();
    let missing_group = get_on(&db, &moved.id).unwrap();
    assert!(automation::automatic_dispatch_allowed_on(&db, &missing_group).unwrap());
    assert!(automation::start_preflight_on(
        &db,
        &missing_group.id,
        missing_group.revision,
        &missing_group.draft,
        true,
    ).unwrap().is_none());
}

#[test]
fn legacy_stage_queues_keep_their_ids_and_accept_settings_without_automatic() {
    let (_dir, store) = store();
    let settings: automation::Settings = serde_json::from_value(json!({
        "revision":0,"enabled":false,"concurrency":2,"rules":"","notificationChannelIds":[],
        "columns":[{"id":"old-queue","name":"旧业务队列","stage":"ready","automatic":false}],"retentionDays":null
    })).unwrap();
    let saved = automation::save_settings(&store, settings).unwrap();
    let value = serde_json::to_value(&saved).unwrap();
    assert_eq!(value["columns"][0]["id"], "old-queue");
    assert_eq!(value["columns"][0]["automatic"], false);
    assert!(value["columns"][0].get("stage").is_none());
    let mut proposal = ready_proposal("legacy-queue-task");
    proposal.draft.automation = Some(automation::Policy {
        column_id: Some("old-queue".into()),
        ..Default::default()
    });
    let ready = submit(&store, proposal, source()).unwrap();
    assert!(ready.management.waiting_reason.is_none());
    let mut without_legacy_flag = value;
    without_legacy_flag["columns"][0].as_object_mut().unwrap().remove("automatic");
    automation::save_settings(&store, serde_json::from_value(without_legacy_flag).unwrap()).unwrap();
}

#[test]
fn business_queue_preserves_clarification_and_external_delivery_lifecycle() {
    let (_dir, store) = store();
    let db = store.connection().unwrap();
    business_queue(&store, false);
    let ready = submit(&store, business_proposal("queue-stage-status"), source()).unwrap();
    let clarify = board::apply(
        &store,
        &action(&ready, "queue-needs-clarification", "clarify"),
    )
    .unwrap();
    assert_eq!(clarify.stage.as_deref(), Some("clarify"));
    assert!(clarify.management.waiting_reason.is_none());
    assert!(!automation::automatic_dispatch_allowed_on(&db, &clarify).unwrap());
    let ready = board::apply(&store, &action(&clarify, "queue-confirm-ready", "ready")).unwrap();
    assert!(automation::automatic_dispatch_allowed_on(&db, &ready).unwrap());
    for stage in ["review", "done"] {
        let recorded = board::record(
            &store,
            business_proposal(&format!("queue-record-{stage}")),
            stage,
            "已有交付与检查依据",
        )
        .unwrap();
        assert_eq!(recorded.stage.as_deref(), Some(stage));
        assert!(recorded.management.waiting_reason.is_none());
        assert!(!automation::automatic_dispatch_allowed_on(&db, &recorded).unwrap());
        assert_eq!(
            recorded
                .draft
                .automation
                .as_ref()
                .unwrap()
                .column_id
                .as_deref(),
            Some("release-queue")
        );
    }
    assert_eq!(
        store
            .connection()
            .unwrap()
            .query_row("SELECT COUNT(*) FROM host_queue", [], |row| row
                .get::<_, i64>(0))
            .unwrap(),
        0
    );
}

#[cfg(all(feature = "desktop", windows))]
#[path = "team_continuation_tests.rs"]
mod team_continuation;
