//! Actual platform locks/SQLite with the common internal registration policy.
//! Windows public admission is tested separately and intentionally stays off.
use super::*;
use crate::checkpoints::tests::Repo;
use serde_json::json;

fn claim(r: &Repo, id: &str) {
    r.store
        .claim(id, "session", "agent.run", &json!({}))
        .unwrap();
}
fn start(r: &Repo, id: &str) -> Lease {
    claim(r, id);
    registered_run(&r.store, r.project.to_str().unwrap(), id, "session")
        .unwrap()
        .unwrap()
}
fn ready(r: &Repo, id: &str) -> Result<(), String> {
    registered_source_ready(&r.store, id, "session", r.project.to_str().unwrap())
}

#[test]
fn receipt_ownership_is_checked_before_any_activity_is_registered() {
    let r = Repo::new();
    let root = r.project.to_str().unwrap();
    assert!(registered_run(&r.store, root, "missing", "session").is_err());
    claim(&r, "wrong-session");
    assert!(registered_run(&r.store, root, "wrong-session", "other").is_err());
    r.store
        .claim("wrong-kind", "session", "terminal", &json!({}))
        .unwrap();
    assert!(registered_run(&r.store, root, "wrong-kind", "session").is_err());
    assert_eq!(
        r.store
            .connection()
            .unwrap()
            .query_row(
                "SELECT COUNT(*) FROM task_checkpoint_activities",
                [],
                |row| row.get::<_, i64>(0)
            )
            .unwrap(),
        0
    );
}

#[test]
fn completed_interval_becomes_ready_and_reopen_checks_session_and_exact_ledger_identity() {
    let r = Repo::new();
    let active = start(&r, "completed");
    assert!(ready(&r, "completed").is_err());
    active.complete().unwrap();
    ready(&r, "completed").unwrap();
    let reopened = HostStore::open(r.store.identity().parent().unwrap()).unwrap();
    let root = r.project.to_str().unwrap();
    registered_source_ready(&reopened, "completed", "session", root).unwrap();
    assert!(registered_source_ready(&reopened, "completed", "different", root).is_err());
    let db = reopened.connection().unwrap();
    let ledger: String = db
        .query_row(
            "SELECT ledger FROM task_checkpoint_activities WHERE run_id='completed'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    db.execute(
        "UPDATE task_checkpoint_activities SET ledger=ledger || '.alias' WHERE run_id='completed'",
        [],
    )
    .unwrap();
    assert!(registered_source_ready(&reopened, "completed", "session", root).is_err());
    db.execute(
        "UPDATE task_checkpoint_activities SET ledger=?1 WHERE run_id='completed'",
        [&ledger],
    )
    .unwrap();
    registered_source_ready(&reopened, "completed", "session", root).unwrap();
    db.execute(
        "UPDATE task_checkpoint_activities SET owner='different-host' WHERE run_id='completed'",
        [],
    )
    .unwrap();
    assert!(registered_source_ready(&reopened, "completed", "session", root).is_err());
}

#[test]
fn overlapping_terminal_and_aborted_intervals_never_become_restore_evidence() {
    let r = Repo::new();
    let task = start(&r, "overlapped");
    let terminal = registered_terminal(r.project.to_str().unwrap(), "other-session")
        .unwrap()
        .unwrap();
    task.complete().unwrap();
    terminal.complete().unwrap();
    assert!(ready(&r, "overlapped").unwrap_err().contains("重叠"));
    drop(start(&r, "aborted"));
    assert!(ready(&r, "aborted").unwrap_err().contains("未正常结束"));
    start(&r, "later-independent").complete().unwrap();
    ready(&r, "later-independent").unwrap();
}

#[test]
fn persisted_restore_barrier_rejects_agent_terminal_and_historical_source_admission() {
    let r = Repo::new();
    start(&r, "original").complete().unwrap();
    let root = r.project.to_str().unwrap();
    let git = r.project.join(".git");
    let lock = exclusive(root, git.to_str().unwrap()).unwrap();
    lock.begin_restore(&r.store, "unfinished").unwrap();
    drop(lock);
    claim(&r, "blocked");
    assert!(registered_run(&r.store, root, "blocked", "session").is_err());
    assert!(registered_terminal(root, "terminal").is_err());
    assert!(ready(&r, "original").is_err());
    let lock = exclusive(root, git.to_str().unwrap()).unwrap();
    lock.restore_state(&r.store, "unfinished", "compensated", true)
        .unwrap();
    drop(lock);
    ready(&r, "original").unwrap();
}

#[cfg(windows)]
#[test]
fn internal_registration_does_not_enable_the_unverified_windows_public_capability() {
    let r = Repo::new();
    claim(&r, "public");
    let root = r.project.to_str().unwrap();
    assert!(run(&r.store, root, "public", "session").unwrap().is_none());
    assert!(terminal(root, "session").unwrap().is_none());
    assert!(native::admit(
        None,
        &r.store,
        &serde_json::from_value(json!({
            "runId":"public", "sessionId":"session", "cwd":root, "prompt":"fixture",
            "agent":{"id":"codex","name":"Codex","command":"node","args":[],"protocol":"codex"}
        }))
        .unwrap()
    )
    .unwrap()
    .is_none());
    assert!(source_ready(&r.store, "public", "session", root).is_err());
}
