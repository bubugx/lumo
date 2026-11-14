use super::*;
use crate::checkpoints::restore::continuation::{
    input_guard,
    tests::{prepared, published},
    validate_launch,
};

fn setup() -> (crate::checkpoints::tests::Repo, RunRequest, Value) {
    let (r, request) = prepared();
    r.store.execution_schema().unwrap();
    crate::host_queue::schema(&r.store).unwrap();
    crate::host_team::schema(&r.store).unwrap();
    published(&r.store);
    r.store
        .claim(
            &request.run_id,
            &request.session_id,
            "agent.run",
            &json!({}),
        )
        .unwrap();
    r.store
        .transition(&request.run_id, "running", &Value::Null)
        .unwrap();
    input_guard(&r.store, &request)
        .unwrap()
        .unwrap()
        .prepare(
            "verified-fork",
            FirstInput::Empty,
            vec![json!({"type":"text","text":"do not replay this uncertain task"})],
        )
        .unwrap();
    r.store
        .transition(&request.run_id, "interrupted", &Value::Null)
        .unwrap();
    let intent = read(&r.store.connection().unwrap(), "continue")
        .unwrap()
        .unwrap();
    let snapshot = json!({"version":1,"sessions":[intent.branch.unwrap().session],"workspaces":[],"agents":[],"profiles":[],"roles":[],"resources":[],"plugins":[],"hostSessionRevision":0,"hostEventCursor":r.store.head().unwrap()});
    (r, request, snapshot)
}

#[test]
fn explicit_detach_atomically_invalidates_context_preserves_evidence_and_is_idempotent() {
    let (r, mut request, snapshot) = setup();
    assert_eq!(list(&r.store).unwrap().len(), 1);
    let before = std::fs::read(r.project.join("a.txt")).unwrap();
    let mut stale = request.clone();
    stale.run_id = "stale-start-after-detach".into();
    let guard = input_guard(&r.store, &stale).unwrap().unwrap();
    let event = detach(
        &r.store,
        &snapshot,
        "continue",
        &request.session_id,
        &request.run_id,
    )
    .unwrap()
    .unwrap();
    assert_eq!(event.kind, "session.changed");
    let canonical = r.store.checkpoint().unwrap().unwrap().snapshot;
    assert_eq!(canonical["sessions"][0]["nativeIds"], json!({}));
    assert_eq!(
        canonical["sessions"][0]["messages"],
        snapshot["sessions"][0]["messages"]
    );
    assert_eq!(std::fs::read(r.project.join("a.txt")).unwrap(), before);
    let reopened = HostStore::open(r.store.identity().parent().unwrap()).unwrap();
    assert!(list(&reopened).unwrap().is_empty());
    let intent = read(&reopened.connection().unwrap(), "continue")
        .unwrap()
        .unwrap();
    let saved = attempt(&reopened.connection().unwrap(), &intent)
        .unwrap()
        .unwrap();
    assert!(saved.detached);
    assert!(saved.texts[0].contains("do not replay this uncertain task"));
    assert!(saved.confirmed_turn.is_none());
    assert!(validate_launch(&reopened, &request, None)
        .unwrap_err()
        .contains("停止使用"));
    assert!(input_guard(&reopened, &request).is_err());
    reopened
        .claim(&stale.run_id, &stale.session_id, "agent.run", &json!({}))
        .unwrap();
    assert!(guard
        .prepare(
            "verified-fork",
            FirstInput::Empty,
            vec![json!({"type":"text","text":"stale"})]
        )
        .unwrap_err()
        .contains("停止使用"));
    let head = reopened.head().unwrap();
    assert!(detach(
        &reopened,
        &Value::Null,
        "continue",
        &request.session_id,
        &request.run_id
    )
    .unwrap()
    .is_none());
    assert_eq!(reopened.head().unwrap(), head);
    request.resume_id = None;
    validate_launch(&reopened, &request, None).unwrap();
    assert!(input_guard(&reopened, &request).unwrap().is_none());
}

#[test]
fn active_or_confirmed_send_and_foreign_owner_are_not_detachable() {
    let (r, request, mut snapshot) = setup();
    assert!(
        detach(&r.store, &snapshot, "continue", "foreign", &request.run_id)
            .unwrap_err()
            .contains("不属于")
    );
    r.store
        .claim(
            "pending-launch",
            &request.session_id,
            "agent.run",
            &json!({}),
        )
        .unwrap();
    assert!(detach(
        &r.store,
        &snapshot,
        "continue",
        &request.session_id,
        &request.run_id
    )
    .unwrap_err()
    .contains("仍有任务"));
    r.store
        .transition("pending-launch", "failed", &Value::Null)
        .unwrap();
    snapshot["hostEventCursor"] = json!(r.store.head().unwrap());
    let intent = read(&r.store.connection().unwrap(), "continue")
        .unwrap()
        .unwrap();
    let mut saved = attempt(&r.store.connection().unwrap(), &intent)
        .unwrap()
        .unwrap();
    saved.confirmed_turn = Some("confirmed-turn".into());
    save(&r.store.connection().unwrap(), &saved).unwrap();
    assert!(list(&r.store).unwrap().is_empty());
    assert!(detach(
        &r.store,
        &snapshot,
        "continue",
        &request.session_id,
        &request.run_id
    )
    .unwrap_err()
    .contains("已确认"));
}

#[test]
fn stale_snapshot_rolls_back_acknowledgement_and_deleted_session_is_not_recreated() {
    let (r, request, mut snapshot) = setup();
    r.store
        .claim("unseen-event", "other", "noop", &Value::Null)
        .unwrap();
    assert!(detach(
        &r.store,
        &snapshot,
        "continue",
        &request.session_id,
        &request.run_id
    )
    .unwrap_err()
    .contains("未同步"));
    assert_eq!(list(&r.store).unwrap().len(), 1);
    snapshot["sessions"] = json!([]);
    snapshot["hostEventCursor"] = json!(r.store.head().unwrap());
    let head = r.store.head().unwrap();
    assert!(detach(
        &r.store,
        &snapshot,
        "continue",
        &request.session_id,
        &request.run_id
    )
    .unwrap()
    .is_none());
    assert!(list(&r.store).unwrap().is_empty());
    assert_eq!(r.store.head().unwrap(), head);
    assert!(r.store.checkpoint().unwrap().is_none());
}

#[test]
fn malformed_seed_fails_closed_and_public_list_does_not_expose_text_or_native_ids() {
    let (r, _, _) = setup();
    let value = serde_json::to_value(list(&r.store).unwrap()).unwrap();
    let keys = value[0].as_object().unwrap();
    assert_eq!(keys.len(), 3);
    assert!(
        keys.contains_key("id") && keys.contains_key("runId") && keys.contains_key("sessionId")
    );
    r.store.connection().unwrap().execute("UPDATE task_checkpoint_seeds SET document=replace(document,'do not replay','tampered')", []).unwrap();
    assert!(list(&r.store).unwrap_err().contains("完整性"));
}

#[test]
fn pending_automation_must_be_handled_before_explicit_context_detach() {
    for (table, document) in [
        (
            "host_executions",
            json!({"cleared":false,"spec":{"execution":{"status":"active"}}}),
        ),
        (
            "host_teams",
            json!({"cleared":false,"spec":{"team":{"status":"active"}}}),
        ),
    ] {
        let (r, request, snapshot) = setup();
        r.store
            .connection()
            .unwrap()
            .execute(
                &format!("INSERT INTO {table}(id,session_id,document) VALUES('scheduled',?1,?2)"),
                params![request.session_id, document.to_string()],
            )
            .unwrap();
        assert!(detach(
            &r.store,
            &snapshot,
            "continue",
            &request.session_id,
            &request.run_id
        )
        .unwrap_err()
        .contains("持续任务"));
        assert_eq!(list(&r.store).unwrap().len(), 1);
    }
    let (r, request, snapshot) = setup();
    r.store.connection().unwrap().execute("INSERT INTO host_queue(message_id,session_id,revision,status,message,created_at,updated_at,position) VALUES('queued',?1,1,'queued','{}',1,1,1)", [&request.session_id]).unwrap();
    assert!(detach(
        &r.store,
        &snapshot,
        "continue",
        &request.session_id,
        &request.run_id
    )
    .unwrap_err()
    .contains("队列"));
    assert_eq!(list(&r.store).unwrap().len(), 1);
}
