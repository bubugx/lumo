use super::*;

#[test]
fn dispatch_uses_the_defaults_from_role_selection() {
    let (dir, store) = store();
    let file = launch_fixture(&dir);
    let mut proposal = ready_proposal("defaults-snapshot");
    proposal.draft.permission_mode = "default".into();
    let task = submit(&store, proposal, source()).unwrap();
    let selected = defaults::Settings {
        permission_mode: crate::types::PermissionMode::Auto,
        ..Default::default()
    };
    // The user saves a new default after role selection has started.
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
        false,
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
fn business_queue_confirmation_gates_automatic_start_and_continuation_preserving_real_stages() {
    let (dir, store) = store();
    let file = launch_fixture(&dir);
    business_queue(&store, false);
    let mut proposal = business_proposal("business-lifecycle");
    proposal.clarification_required = true;
    let clarify = submit(&store, proposal, source()).unwrap();
    assert_eq!(clarify.stage.as_deref(), Some("clarify"));
    let ready = update(
        &store,
        &clarify.id,
        clarify.revision,
        "ready",
        Some(clarify.draft.clone()),
    )
    .unwrap();
    assert_eq!(
        ready.management.waiting_reason.as_deref(),
        Some("等待版本发布确认")
    );
    assert!(ready.management.queue_confirmation_required);
    let (waiting, events) = dispatch::start_with_mode(
        &store,
        &file,
        &ready.id,
        ready.revision,
        ready.draft.clone(),
        |_| unreachable!(),
        true,
    )
    .unwrap();
    assert!(waiting.run_id.is_none() && events.is_empty());
    let (running, _) = dispatch::start(
        &store,
        &file,
        &ready.id,
        ready.revision,
        ready.draft.clone(),
        |_| unreachable!(),
    )
    .unwrap();
    assert_eq!(running.stage.as_deref(), Some("running"));
    assert!(!running.management.queue_confirmation_required);
    complete_queue(&store, &running);
    let review = get_on(&store.connection().unwrap(), &running.id).unwrap();
    assert_eq!(review.stage.as_deref(), Some("review"));
    assert!(automation::wait_reason(
        &review,
        &[review.clone()],
        &automation::settings(&store).unwrap()
    )
    .is_some());
    let mut automatic = action(&review, "task-continue-business-gated", "rework");
    automatic.note = Some("继续未完成项".into());
    let (still_review, events) = dispatch::rework(&store, &file, &automatic).unwrap();
    assert_eq!(still_review.run_id, review.run_id);
    assert!(events.is_empty());
    let mut manual = action(&review, "business-manual-continue", "rework");
    manual.note = Some("人工确认，继续验证".into());
    let (continued, _) = dispatch::rework(&store, &file, &manual).unwrap();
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
fn queue_policy_is_rechecked_after_preparation_before_the_native_job_is_committed() {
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
            settings.columns[0].automatic = false;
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
    assert!(
        get_on(&store.connection().unwrap(), &ready.id)
            .unwrap()
            .management
            .queue_confirmation_required
    );
    let mut settings = automation::settings(&store).unwrap();
    settings.columns[0].automatic = true;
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
fn business_queues_allow_shared_projects_and_respect_capacity_dependencies_and_task_permission() {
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
    dependent.draft.automation.as_mut().unwrap().enabled = false;
    assert!(!automation::automatic_dispatch_allowed_on(&db, &dependent).unwrap());
    dependent.draft.automation.as_mut().unwrap().enabled = true;
    let mut settings = automation::settings(&store).unwrap();
    settings.enabled = false;
    automation::save_settings(&store, settings).unwrap();
    assert!(!automation::automatic_dispatch_allowed_on(&db, &dependent).unwrap());
}

#[test]
fn queue_removal_and_assignments_are_revision_guarded_and_unknown_queues_never_fall_back_to_automatic(
) {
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
    assert!(automation::wait_reason(
        &ready,
        &[ready.clone()],
        &automation::settings(&store).unwrap()
    )
    .unwrap()
    .contains("队列已不可用"));
}

#[test]
fn legacy_stage_queues_keep_their_ids_and_confirmation_policy_after_settings_migrate() {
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
    assert!(ready.management.queue_confirmation_required);
}

#[test]
fn queue_waiting_status_is_recomputed_for_stage_actions_and_manually_recorded_deliveries() {
    let (_dir, store) = store();
    business_queue(&store, false);
    let ready = submit(&store, business_proposal("queue-stage-status"), source()).unwrap();
    let clarify = board::apply(
        &store,
        &action(&ready, "queue-needs-clarification", "clarify"),
    )
    .unwrap();
    assert_eq!(clarify.stage.as_deref(), Some("clarify"));
    assert!(clarify.management.waiting_reason.is_none());
    assert!(!clarify.management.queue_confirmation_required);
    let ready = board::apply(&store, &action(&clarify, "queue-confirm-ready", "ready")).unwrap();
    assert!(ready.management.queue_confirmation_required);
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
        assert!(!recorded.management.queue_confirmation_required);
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
