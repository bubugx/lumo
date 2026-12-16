use super::*;

#[test]
fn conversation_followup_reuses_original_and_tracks_real_runs_without_dispatch() {
    let (dir, store) = store();
    let file = launch_fixture(&dir);
    let mut snapshot = crate::host_snapshot::load(&file, &store).unwrap();
    snapshot["sessions"] = json!([{"id":"original-chat","name":"原会话","mode":"single","workspaceId":"","agentId":"codex","permissionMode":"ask","messages":[{"id":"original-message","role":"user","blocks":[{"type":"text","text":"原始事项"}]}]}]);
    crate::storage::save(&file, &snapshot).unwrap();
    let first = connections::from_session(&store, &snapshot, "original-chat", None, true, ready_proposal("follow")).unwrap();
    assert_eq!(first.session_id.as_deref(), Some("original-chat"));
    assert!(first.execution_linked);
    assert_eq!(first.stage.as_deref(), Some("ready"));
    assert!(first.run_id.is_none());
    let duplicate = connections::from_session(&store, &snapshot, "original-chat", None, true, ready_proposal("duplicate")).unwrap();
    assert_eq!(first.id, duplicate.id);
    let db = store.connection().unwrap();
    assert_eq!(db.query_row("SELECT COUNT(*) FROM host_queue", [], |r| r.get::<_, i64>(0)).unwrap(), 0);
    db.execute("INSERT INTO host_commands(command_id,session_id,kind,fingerprint,status,created_at,updated_at) VALUES('original-run','original-chat','agent.run','fixture','running',1,1)", []).unwrap();
    let running = get_on(&db, &first.id).unwrap();
    assert_eq!(running.stage.as_deref(), Some("running"));
    assert_eq!(running.run_id.as_deref(), Some("original-run"));
    db.execute("UPDATE host_commands SET status='succeeded' WHERE command_id='original-run'", []).unwrap();
    let review = get_on(&db, &first.id).unwrap();
    assert_eq!(review.stage.as_deref(), Some("review"));
    let done = board::apply(&store, &action(&review, "accept-follow", "accept")).unwrap();
    assert_eq!(done.stage.as_deref(), Some("done"));
    let item = connections::from_session(&store, &snapshot, "original-chat", Some("original-message"), false, ready_proposal("message")).unwrap();
    assert_eq!(item.state, "pending");
    assert!(item.session_id.is_none());
    assert_eq!(item.source.session_id.as_deref(), Some("original-chat"));
    assert_eq!(item.source.evidence.as_deref(), Some("原始事项"));
    assert!(connections::from_session(&store, &snapshot, "missing", None, true, ready_proposal("missing")).is_err());
    assert!(connections::from_session(&store, &snapshot, "original-chat", Some("missing"), false, ready_proposal("missing-message")).is_err());
}

#[test]
fn attached_resources_are_authoritative_current_deduplicated_and_revision_guarded() {
    let (dir, store) = store();
    let snapshot = json!({"sessions":[{"id":"source"}],"plugins":[{"id":"lumo.requirements","enabled":true,"manifest":{"name":"需求空间","permissions":["requirements.read"],"contributes":{"resourceNavigation":true}}}]});
    std::fs::write(dir.path().join("workspace.json"), snapshot.to_string()).unwrap();
    let doc = crate::requirements::execute(dir.path(), "lumo.requirements", "create", &json!({"title":"任务需求","text":"PRIVATE_BODY","commandId":"create-resource"}), "source", Value::Null).unwrap();
    let key = format!("lumo.requirements:requirement:{}", doc["id"].as_str().unwrap());
    let first = submit(&store, ready_proposal("resource-task"), source()).unwrap();
    assert!(connections::resource(&store, dir.path(), &snapshot, &first.id, first.revision, "source", "missing", false).is_err());
    let attached = connections::resource(&store, dir.path(), &snapshot, &first.id, first.revision, "source", &key, false).unwrap();
    assert_eq!(attached.resources.len(), 1);
    assert!(!json!(attached.resources).to_string().contains("PRIVATE_BODY"));
    assert!(connections::resource(&store, dir.path(), &snapshot, &first.id, first.revision, "source", &key, true).is_err());
    let duplicate = connections::resource(&store, dir.path(), &snapshot, &attached.id, attached.revision, "source", &key, false).unwrap();
    assert_eq!(duplicate.revision, attached.revision);
    crate::requirements::execute(dir.path(), "lumo.requirements", "edit", &json!({"id":doc["id"],"expectedRevision":1,"commandId":"edit-resource","text":"PRIVATE_NEW_BODY"}), "source", Value::Null).unwrap();
    let current = connections::resolve_resources(dir.path(), &snapshot, &attached);
    assert_eq!(current["resources"][0]["documentRevision"], 2);
    assert!(!current.to_string().contains("PRIVATE"));
    let context = connections::resource_context(&dir.path().join("workspace.json"), &snapshot, &attached).unwrap();
    assert!(context.contains("任务需求") && context.contains(doc["id"].as_str().unwrap()));
    let mut disabled = snapshot.clone(); disabled["plugins"][0]["enabled"] = json!(false);
    assert_eq!(connections::resolve_resources(dir.path(), &disabled, &attached)["resources"][0]["unavailable"], true);
    let reopened = HostStore::open(dir.path()).unwrap();
    assert_eq!(get_on(&reopened.connection().unwrap(), &attached.id).unwrap().resources.len(), 1);
    let removed = connections::resource(&store, dir.path(), &disabled, &attached.id, attached.revision, "source", &key, true).unwrap();
    assert!(removed.resources.is_empty());
    assert!(crate::requirements::execute(dir.path(), "lumo.requirements", "get", &json!({"id":doc["id"]}), "source", Value::Null).is_ok());
}
fn proposal(key: &str) -> Proposal {
    Proposal {
        idempotency_key: key.into(),
        draft: Draft {
            title: "修复连接反馈".into(),
            instruction: "复现后修复".into(),
            note: "".into(),
            workspace_id: "".into(),
            agent_id: "codex".into(),
            profile_id: "".into(),
            native_model: None,
            reasoning_effort: None,
            permission_mode: "ask".into(),
            parameters: BTreeMap::new(),
        },
        project_required: true,
        required_parameters: vec![],
        clarification_required: false,
        clarification_note: None,
    }
}
fn source() -> Source {
    Source {
        kind: "manual".into(),
        id: "test".into(),
        name: "测试".into(),
        event_id: "event".into(),
        session_id: None,
        evidence: None,
    }
}
struct Directory(std::path::PathBuf);
impl Directory {
    fn path(&self) -> &std::path::Path {
        &self.0
    }
}
impl Drop for Directory {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}
fn store() -> (Directory, HostStore) {
    let dir = Directory(std::env::temp_dir().join(format!("lumo-inbox-{}", uuid::Uuid::new_v4())));
    let store = HostStore::open(dir.path()).unwrap();
    crate::host_queue::schema(&store).unwrap();
    schema(&store).unwrap();
    (dir, store)
}
#[test]
fn durable_idempotency_and_revision_guards() {
    let (dir, store) = store();
    let first = submit(&store, proposal("one"), source()).unwrap();
    assert_eq!(
        submit(&store, proposal("one"), source()).unwrap().id,
        first.id
    );
    let mut conflict = proposal("one");
    conflict.draft.title = "不同内容".into();
    assert!(submit(&store, conflict, source()).is_err());
    let cleared = update(&store, &first.id, 1, "dismiss", None).unwrap();
    assert!(update(&store, &first.id, 1, "restore", None).is_err());
    let restored = update(&store, &first.id, cleared.revision, "restore", None).unwrap();
    assert_eq!(restored.state, "pending");
    let reopened = HostStore::open(dir.path()).unwrap();
    assert_eq!(
        get_on(&reopened.connection().unwrap(), &first.id)
            .unwrap()
            .revision,
        3
    );
    assert_eq!(list(&reopened, Some("pending"), 0, 50).unwrap().total, 1);
}
#[test]
fn permanent_delete_preserves_revision_and_prevents_source_replay() {
    let (_dir, store) = store();
    let item = submit(&store, proposal("delete"), source()).unwrap();
    let dismissed = update(&store, &item.id, item.revision, "dismiss", None).unwrap();
    assert!(update(&store, &item.id, item.revision, "delete", None).is_err());
    update(&store, &item.id, dismissed.revision, "delete", None).unwrap();
    assert!(get_on(&store.connection().unwrap(), &item.id).is_err());
    assert_eq!(list(&store, None, 0, 50).unwrap().total, 0);
    assert!(submit(&store, proposal("delete"), source()).is_err());
    let pending = submit(&store, proposal("delete-pending"), source()).unwrap();
    update(&store, &pending.id, pending.revision, "delete", None).unwrap();
    assert!(get_on(&store.connection().unwrap(), &pending.id).is_err());
}

#[test]
fn listing_keeps_one_snapshot_while_tasks_are_permanently_deleted() {
    let (_dir, store) = store();
    let tasks = (0..48).map(|i| submit(&store, proposal(&format!("concurrent-delete-{i}")), source()).unwrap()).collect::<Vec<_>>();
    let finished = std::sync::atomic::AtomicBool::new(false);
    let barrier = std::sync::Barrier::new(2);
    std::thread::scope(|scope| {
        scope.spawn(|| {
            barrier.wait();
            for item in &tasks {
                update(&store, &item.id, item.revision, "delete", None).unwrap();
            }
            finished.store(true, std::sync::atomic::Ordering::Release);
        });
        barrier.wait();
        while !finished.load(std::sync::atomic::Ordering::Acquire) {
            let page = list(&store, None, 0, 100).unwrap();
            assert_eq!(page.total as usize, page.items.len());
        }
    });
    assert_eq!(list(&store, None, 0, 100).unwrap().total, 0);
}

fn action(item: &Item, command: &str, operation: &str) -> board::Action {
    board::Action {
        id: item.id.clone(),
        revision: item.revision,
        command_id: command.into(),
        action: operation.into(),
        note: None,
        before_id: None,
        run_id: item.run_id.clone(),
    }
}
fn ready_proposal(key: &str) -> Proposal {
    let mut value = proposal(key);
    value.project_required = false;
    value
}

#[test]
fn forced_clarification_is_atomic_and_blocks_execution_until_explicitly_ready() {
    let (dir, store) = store();
    let file = launch_fixture(&dir);
    let mut proposal = ready_proposal("forced");
    proposal.clarification_required = true;
    proposal.clarification_note = Some("请确认范围".into());
    let first = submit(&store, proposal, source()).unwrap();
    assert_eq!(first.stage.as_deref(), Some("clarify"));
    let mut draft = first.draft.clone();
    draft.workspace_id = "project".into();
    assert!(dispatch::start(
        &store,
        &file,
        &first.id,
        first.revision,
        draft,
        |_| unreachable!()
    )
    .is_err());
    let ready = board::apply(&store, &action(&first, "ready", "ready")).unwrap();
    assert_eq!(ready.stage.as_deref(), Some("ready"));
    assert!(!ready.clarification_required);
    let repeated = board::apply(&store, &action(&first, "ready", "ready")).unwrap();
    assert_eq!(repeated.revision, ready.revision);
    assert!(board::apply(&store, &action(&first, "old", "clarify")).is_err());
}

#[test]
fn manual_delivery_needs_evidence_and_never_creates_a_run() {
    let (_dir, store) = store();
    assert!(board::record(&store, ready_proposal("no-evidence"), "done", "").is_err());
    let review = board::record(
        &store,
        ready_proposal("manual-review"),
        "review",
        "已附需求说明文档",
    )
    .unwrap();
    assert_eq!(review.stage.as_deref(), Some("review"));
    assert!(review.session_id.is_none() && review.run_id.is_none());
    assert!(!review.execution_linked);
    let accepted = board::apply(&store, &action(&review, "accept-manual", "accept")).unwrap();
    assert_eq!(accepted.stage.as_deref(), Some("done"));
    let replay = board::record(
        &store,
        ready_proposal("manual-review"),
        "review",
        "已附需求说明文档",
    )
    .unwrap();
    assert_eq!(replay.stage.as_deref(), Some("done"));
    assert!(board::record(
        &store,
        ready_proposal("manual-review"),
        "done",
        "已附需求说明文档"
    )
    .is_err());
    let db = store.connection().unwrap();
    assert_eq!(
        db.query_row("SELECT COUNT(*) FROM host_queue", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
}

#[test]
fn ordering_survives_restart_and_rejects_cross_column_insert() {
    let (dir, store) = store();
    let first = submit(&store, ready_proposal("order-a"), source()).unwrap();
    let second = submit(&store, ready_proposal("order-b"), source()).unwrap();
    let mut reorder = action(&first, "reorder-a", "reorder");
    reorder.before_id = Some(second.id.clone());
    let changed = board::apply(&store, &reorder).unwrap();
    assert_eq!(changed.order, Some(0));
    let reopened = HostStore::open(dir.path()).unwrap();
    let page = list(&reopened, None, 0, 50).unwrap();
    assert_eq!(page.items[0].id, first.id);
    assert_eq!(page.items[1].id, second.id);
    let mut forced = ready_proposal("order-clarify");
    forced.clarification_required = true;
    let clarify = submit(&store, forced, source()).unwrap();
    let mut invalid = action(&changed, "cross-order", "reorder");
    invalid.before_id = Some(clarify.id);
    assert!(board::apply(&store, &invalid).is_err());
}

fn started_fixture(dir: &Directory, store: &HostStore, key: &str) -> (std::path::PathBuf, Item) {
    let file = launch_fixture(dir);
    let item = submit(store, proposal(key), source()).unwrap();
    let mut draft = item.draft.clone();
    draft.workspace_id = "project".into();
    let (started, _) = dispatch::start(
        store,
        &file,
        &item.id,
        item.revision,
        draft,
        |_| unreachable!(),
    )
    .unwrap();
    (file, started)
}
fn complete_queue(store: &HostStore, item: &Item) {
    let db = store.connection().unwrap();
    db.execute(
        "UPDATE host_queue SET status='completed' WHERE session_id=?1",
        [item.session_id.as_ref().unwrap()],
    )
    .unwrap();
    db.execute("UPDATE host_queue_jobs SET state='completed' WHERE message_id IN (SELECT message_id FROM host_queue WHERE session_id=?1)",[item.session_id.as_ref().unwrap()]).unwrap();
}
#[test]
fn review_waits_for_both_queue_and_executor_completion_receipts() {
    let (dir, store) = store();
    let (_file, started) = started_fixture(&dir, &store, "completion-barrier");
    complete_queue(&store, &started);
    let db = store.connection().unwrap();
    db.execute("INSERT INTO host_commands(command_id,session_id,kind,fingerprint,status,created_at,updated_at) VALUES(?1,?2,'agent.run','fixture','running',?3,?3)",params![started.run_id,started.session_id,host_store::now() as i64]).unwrap();
    let closing = get_on(&db, &started.id).unwrap();
    assert_eq!(closing.stage.as_deref(), Some("running"));
    assert_eq!(closing.execution_status.as_deref(), Some("running"));
    db.execute("UPDATE host_commands SET status='succeeded' WHERE command_id=?1",[started.run_id.as_ref().unwrap()]).unwrap();
    assert_eq!(get_on(&db, &started.id).unwrap().stage.as_deref(), Some("review"));
}
#[test]
fn completed_execution_requires_review_and_rework_reuses_session_with_new_run() {
    let (dir, store) = store();
    let (file, started) = started_fixture(&dir, &store, "rework");
    assert_eq!(started.stage.as_deref(), Some("running"));
    assert!(board::apply(&store, &action(&started, "premature", "accept")).is_err());
    complete_queue(&store, &started);
    let review = get_on(&store.connection().unwrap(), &started.id).unwrap();
    assert_eq!(review.stage.as_deref(), Some("review"));
    let mut request = action(&review, "rework-one", "rework");
    request.note = Some("请补充断网恢复的验证".into());
    let (reworking, events) = dispatch::rework(&store, &file, &request).unwrap();
    assert_eq!(reworking.session_id, review.session_id);
    assert_ne!(reworking.run_id, review.run_id);
    assert_eq!(reworking.reviews[0].run_id, review.run_id);
    assert!(!events.is_empty());
    let (replay, events) = dispatch::rework(&store, &file, &request).unwrap();
    assert_eq!(replay.run_id, reworking.run_id);
    assert!(events.is_empty());
    let db = store.connection().unwrap();
    assert_eq!(
        db.query_row("SELECT COUNT(*) FROM host_queue", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        2
    );
    drop(db);
    complete_queue(&store, &reworking);
    let review2 = get_on(&store.connection().unwrap(), &started.id).unwrap();
    let mut stale = action(&review2, "stale-accept", "accept");
    stale.run_id = review.run_id;
    assert!(board::apply(&store, &stale).is_err());
    let done = board::apply(&store, &action(&review2, "accept-current", "accept")).unwrap();
    assert_eq!(done.stage.as_deref(), Some("done"));
    let snapshot = crate::host_snapshot::load(&file, &store).unwrap();
    assert_eq!(snapshot["sessions"].as_array().unwrap().len(), 1);
}

#[test]
fn latest_conversation_turn_invalidates_old_acceptance_and_projects_question() {
    let (dir, store) = store();
    let (_file, started) = started_fixture(&dir, &store, "latest");
    complete_queue(&store, &started);
    let review = get_on(&store.connection().unwrap(), &started.id).unwrap();
    board::apply(&store, &action(&review, "accept-old", "accept")).unwrap();
    let db = store.connection().unwrap();
    let time = host_store::now() + 1000;
    db.execute("INSERT INTO host_commands(command_id,session_id,kind,fingerprint,status,created_at,updated_at) VALUES('conversation-new',?1,'agent.run','test','running',?2,?2)",params![started.session_id,time as i64]).unwrap();
    db.execute("INSERT INTO host_events(command_id,session_id,kind,data,at) VALUES('conversation-new',?1,'agent.approval',?2,?3)",params![started.session_id,json!({"id":"question-one","question":true}).to_string(),time as i64]).unwrap();
    let current = get_on(&db, &started.id).unwrap();
    assert_eq!(current.stage.as_deref(), Some("running"));
    assert_eq!(current.run_id.as_deref(), Some("conversation-new"));
    assert_eq!(current.execution_waiting.as_deref(), Some("question"));
    db.execute("INSERT INTO host_events(command_id,session_id,kind,data,at) VALUES('conversation-new',?1,'agent.approval_resolved',?2,?3)",params![started.session_id,json!({"id":"question-one"}).to_string(),time as i64]).unwrap();
    assert!(get_on(&db, &started.id)
        .unwrap()
        .execution_waiting
        .is_none());
    db.execute(
        "UPDATE host_commands SET status='succeeded' WHERE command_id='conversation-new'",
        [],
    )
    .unwrap();
    assert_eq!(
        get_on(&db, &started.id).unwrap().stage.as_deref(),
        Some("review")
    );
}

#[test]
fn stop_claim_cancels_pending_dispatch_and_deletion_keeps_tombstone() {
    let (dir, store) = store();
    let (_file, started) = started_fixture(&dir, &store, "stop-delete");
    assert!(update(&store, &started.id, started.revision, "delete", None).is_err());
    let request = action(&started, "stop-delete-one", "delete");
    let (stopping, events) = board::pause_for_control(&store, &request).unwrap();
    assert!(!events.is_empty());
    assert!(stopping.control_pending.is_some());
    assert!(crate::host_store::ensure_dispatch_open(
        &store.connection().unwrap(),
        started.session_id.as_deref().unwrap()
    )
    .is_err());
    let deleted = board::apply(&store, &request).unwrap();
    assert_eq!(deleted.id, started.id);
    assert!(get_on(&store.connection().unwrap(), &started.id).is_err());
    assert!(submit(&store, proposal("stop-delete"), source()).is_err());
    let replay = board::apply(&store, &request).unwrap();
    assert!(replay.draft.instruction.is_empty());
    assert!(replay.reviews.is_empty());
}

#[test]
fn stopped_task_restarts_in_same_session_without_duplicate_runs() {
    let (dir, store) = store();
    let (file, started) = started_fixture(&dir, &store, "stop-restart");
    let request = action(&started, "stop-one", "stop");
    board::pause_for_control(&store, &request).unwrap();
    let stopped = board::apply(&store, &request).unwrap();
    assert_eq!(stopped.stage.as_deref(), Some("ready"));
    assert_eq!(stopped.state, "started");
    let (restarted, _) = dispatch::start(
        &store,
        &file,
        &stopped.id,
        stopped.revision,
        stopped.draft.clone(),
        |_| unreachable!(),
    )
    .unwrap();
    assert_eq!(restarted.session_id, started.session_id);
    assert_ne!(restarted.run_id, started.run_id);
    let (replayed, events) = dispatch::start(
        &store,
        &file,
        &stopped.id,
        stopped.revision,
        stopped.draft,
        |_| unreachable!(),
    )
    .unwrap();
    assert_eq!(replayed.run_id, restarted.run_id);
    assert!(events.is_empty());
    assert_eq!(
        store
            .connection()
            .unwrap()
            .query_row("SELECT COUNT(*) FROM host_queue", [], |r| r
                .get::<_, i64>(0))
            .unwrap(),
        2
    );
}

#[test]
fn failed_rework_admission_rolls_back_review_and_new_run() {
    let (dir, store) = store();
    let (file, started) = started_fixture(&dir, &store, "rework-rollback");
    complete_queue(&store, &started);
    let review = get_on(&store.connection().unwrap(), &started.id).unwrap();
    let mut request = action(&review, "rework-fails", "rework");
    request.note = Some("补充验收证据".into());
    store.connection().unwrap().execute_batch("CREATE TRIGGER reject_rework BEFORE INSERT ON host_queue_jobs BEGIN SELECT RAISE(ABORT,'storage unavailable'); END;").unwrap();
    assert!(dispatch::rework(&store, &file, &request).is_err());
    let retained = get_on(&store.connection().unwrap(), &started.id).unwrap();
    assert_eq!(retained.stage.as_deref(), Some("review"));
    assert_eq!(retained.run_id, review.run_id);
    assert_eq!(retained.revision, review.revision);
    assert!(retained.reviews.is_empty());
    assert_eq!(
        store
            .connection()
            .unwrap()
            .query_row("SELECT COUNT(*) FROM host_queue", [], |r| r
                .get::<_, i64>(0))
            .unwrap(),
        1
    );
}

#[test]
fn legacy_document_defaults_project_without_inventing_execution_link() {
    let (_dir, store) = store();
    let item = submit(&store, ready_proposal("legacy"), source()).unwrap();
    let mut legacy = serde_json::to_value(&item).unwrap();
    for key in [
        "stage",
        "order",
        "clarificationRequired",
        "clarificationNote",
        "recordedStage",
        "recordedEvidence",
        "reviews",
        "executionWaiting",
        "executionLinked",
        "controlPending",
    ] {
        legacy.as_object_mut().unwrap().remove(key);
    }
    legacy["source"]["sessionId"] = json!("ordinary-source-session");
    store
        .connection()
        .unwrap()
        .execute(
            "UPDATE task_inbox SET document=?2 WHERE id=?1",
            params![item.id, legacy.to_string()],
        )
        .unwrap();
    let loaded = get_on(&store.connection().unwrap(), &item.id).unwrap();
    assert_eq!(loaded.stage.as_deref(), Some("ready"));
    assert!(loaded.session_id.is_none());
    assert!(loaded.run_id.is_none());
    assert!(!loaded.execution_linked);
}
#[test]
fn concurrent_submission_has_one_item() {
    let (_dir, store) = store();
    let handles = (0..8)
        .map(|_| {
            let s = store.clone();
            std::thread::spawn(move || submit(&s, proposal("same"), source()).unwrap().id)
        })
        .collect::<Vec<_>>();
    let ids = handles
        .into_iter()
        .map(|h| h.join().unwrap())
        .collect::<std::collections::HashSet<_>>();
    assert_eq!(ids.len(), 1);
    assert_eq!(list(&store, None, 0, 50).unwrap().total, 1);
}
#[test]
fn concurrent_edit_and_clear_cannot_overwrite() {
    let (_dir, store) = store();
    let first = submit(&store, proposal("edit"), source()).unwrap();
    let mut draft = first.draft.clone();
    draft.note = "已补充".into();
    let edited = update(&store, &first.id, 1, "edit", Some(draft)).unwrap();
    assert_eq!(edited.draft.note, "已补充");
    assert_eq!(edited.original.as_ref().unwrap().note, "");
    assert!(update(&store, &first.id, 1, "dismiss", None).is_err());
    assert_eq!(
        get_on(&store.connection().unwrap(), &first.id)
            .unwrap()
            .state,
        "pending"
    );
}

fn launch_fixture(dir: &Directory) -> std::path::PathBuf {
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../../../packages/protocol/fixtures/single-turn-preparation-v1.json"
    ))
    .unwrap();
    let mut snapshot = fixture["samples"][0]["input"]["configuration"].clone();
    snapshot["version"] = json!(1);
    snapshot["sessions"] = json!([]);
    snapshot["plugins"] = json!([]);
    snapshot["hostEventCursor"] = json!(0);
    snapshot["hostSessionRevision"] = json!(0);
    snapshot["workspaces"][0]["path"] = json!(dir.path().to_string_lossy());
    let file = dir.path().join("workspace.json");
    crate::storage::save(&file, &snapshot).unwrap();
    file
}
#[test]
fn acceptance_atomically_creates_one_session_and_one_native_job() {
    let (dir, store) = store();
    let file = launch_fixture(&dir);
    let item = submit(&store, proposal("start"), source()).unwrap();
    let mut draft = item.draft.clone();
    draft.workspace_id = "project".into();
    draft.note = "用户批准的补充".into();
    let (started, events) = dispatch::start(
        &store,
        &file,
        &item.id,
        item.revision,
        draft.clone(),
        |_| unreachable!(),
    )
    .unwrap();
    assert_eq!(started.state, "started");
    assert!(events.iter().any(|e| e.kind == "session.changed"));
    crate::data_paths::run_artifacts(
        dir.path(),
        started.session_id.as_ref().unwrap(),
        started.run_id.as_ref().unwrap(),
    )
    .unwrap();
    let (repeated, replay) = dispatch::start(
        &store,
        &file,
        &item.id,
        item.revision,
        draft,
        |_| unreachable!(),
    )
    .unwrap();
    assert_eq!(repeated.session_id, started.session_id);
    assert!(replay.is_empty());
    let snapshot = crate::host_snapshot::load(&file, &store).unwrap();
    assert_eq!(snapshot["sessions"].as_array().unwrap().len(), 1);
    assert_eq!(
        store
            .connection()
            .unwrap()
            .query_row("SELECT COUNT(*) FROM host_queue_jobs", [], |r| r
                .get::<_, i64>(0))
            .unwrap(),
        1
    );
    assert!(update(&store, &item.id, started.revision, "dismiss", None).is_err());
}
#[test]
fn rejected_native_admission_rolls_back_item_and_conversation() {
    let (dir, store) = store();
    let file = launch_fixture(&dir);
    let item = submit(&store, proposal("rollback"), source()).unwrap();
    let mut draft = item.draft.clone();
    draft.workspace_id = "project".into();
    store.connection().unwrap().execute_batch("CREATE TRIGGER reject_inbox_job BEFORE INSERT ON host_queue_jobs BEGIN SELECT RAISE(ABORT,'disk unavailable'); END;").unwrap();
    assert!(dispatch::start(&store, &file, &item.id, 1, draft, |_| unreachable!()).is_err());
    assert_eq!(
        get_on(&store.connection().unwrap(), &item.id)
            .unwrap()
            .state,
        "pending"
    );
    let snapshot = crate::host_snapshot::load(&file, &store).unwrap();
    assert!(snapshot["sessions"].as_array().unwrap().is_empty());
    assert_eq!(
        store
            .connection()
            .unwrap()
            .query_row("SELECT COUNT(*) FROM host_queue", [], |r| r
                .get::<_, i64>(0))
            .unwrap(),
        0
    );
}

#[test]
fn deletion_and_archival_commit_together_and_rollback_together() {
    let (dir, store) = store();
    let (file, started) = started_fixture(&dir, &store, "archive-delete");
    let request = action(&started, "archive-delete", "delete");
    board::pause_for_control(&store, &request).unwrap();
    let snapshot = crate::host_snapshot::load_compact(&file, &store).unwrap();
    let db = store.connection().unwrap();
    db.execute_batch("CREATE TRIGGER reject_delete BEFORE DELETE ON task_inbox BEGIN SELECT RAISE(ABORT,'fixture'); END;").unwrap();
    assert!(board::apply_with_snapshot(&store, &request, Some(&snapshot)).is_err());
    assert!(get_on(&db, &started.id).is_ok());
    let recovered = crate::host_snapshot::load_compact(&file, &store).unwrap();
    assert!(recovered["sessions"][0]["archivedAt"].is_null());
    db.execute_batch("DROP TRIGGER reject_delete;").unwrap();
    let (_, events) = board::apply_with_snapshot(&store, &request, Some(&snapshot)).unwrap();
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].kind, "session.changed");
    assert!(get_on(&db, &started.id).is_err());
    let recovered = crate::host_snapshot::load_compact(&file, &store).unwrap();
    let session = recovered["sessions"].as_array().unwrap().iter().find(|s| s["id"] == started.session_id.as_ref().unwrap().as_str()).unwrap();
    assert!(session["archivedAt"].as_u64().unwrap() > 0);
    assert!(board::apply_with_snapshot(&store, &request, Some(&recovered)).unwrap().1.is_empty());
}

#[test]
fn native_model_and_reasoning_are_preserved_in_task_admission() {
    let (dir, store) = store();
    let file = launch_fixture(&dir);
    let mut proposal = ready_proposal("model-choice");
    proposal.draft.workspace_id = "project".into();
    proposal.draft.native_model = Some("gpt-5.4".into());
    proposal.draft.reasoning_effort = Some("high".into());
    let item = submit(&store, proposal, source()).unwrap();
    dispatch::start(&store, &file, &item.id, item.revision, item.draft, |_| unreachable!()).unwrap();
    let raw: String = store.connection().unwrap().query_row("SELECT document FROM host_queue_jobs LIMIT 1", [], |r| r.get(0)).unwrap();
    let job: Value = serde_json::from_str(&raw).unwrap();
    assert_eq!(job["request"]["nativeModel"], "gpt-5.4");
    assert_eq!(job["request"]["reasoningEffort"], "high");
}
