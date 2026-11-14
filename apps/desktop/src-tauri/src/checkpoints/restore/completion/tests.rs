use super::*;
use crate::checkpoints::restore::tests::{fixture, fork, reserve_fixture, source_fixture};
use crate::types::RunRequest;

const ID: &str = "finish-restore";
fn prepared() -> (crate::checkpoints::tests::Repo, serde_json::Value) {
    let (r, fingerprint) = fixture();
    begin(&r.store, ID, "session", "restore", &fingerprint).unwrap();
    provider_ready(&r.store, ID, fork()).unwrap();
    reserve_fixture(&r.store, ID);
    capture_rescue(&r.store, ID).unwrap();
    let (source, workspace) = source_fixture(&r.store);
    let snapshot = json!({"version":1,"hostEventCursor":r.store.head().unwrap(),"hostSessionRevision":0,
        "sessions":[source],"workspaces":[workspace],"agents":[],"profiles":[],"resources":[],"roles":[],"plugins":[],"activeSession":"session"});
    (r, snapshot)
}
fn ledger(store: &HostStore) -> rusqlite::Connection {
    let file: String = store
        .connection()
        .unwrap()
        .query_row(
            "SELECT ledger FROM task_checkpoint_activities WHERE run_id='restore'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    rusqlite::Connection::open(file).unwrap()
}
fn next_request(store: &HostStore, resume: Option<&str>) -> RunRequest {
    let (mut request, _) = context::load(store, "restore", "session").unwrap();
    request.run_id = uuid::Uuid::new_v4().to_string();
    request.session_id = format!("branch-{ID}");
    request.resume_id = resume.map(String::from);
    request
}
fn task(store: &HostStore, request: &RunRequest) -> activity::Lease {
    store
        .claim(
            &request.run_id,
            &request.session_id,
            "agent.run",
            &json!({}),
        )
        .unwrap();
    activity::run(store, &request.cwd, &request.run_id, &request.session_id)
        .unwrap()
        .unwrap()
}

#[test]
fn committed_publication_is_required_and_completed_ack_does_not_rewrite_later_work() {
    let (r, snapshot) = prepared();
    assert!(finish(&r.store, ID).unwrap_err().contains("持久发布"));
    writer::apply(&r.store, ID).unwrap();
    assert!(finish(&r.store, ID).is_err());
    let receipt = publication::commit(&r.store, ID, &snapshot, vec![])
        .unwrap()
        .publication;
    let next = next_request(&r.store, Some("verified-fork"));
    r.store
        .claim(&next.run_id, &next.session_id, "agent.run", &json!({}))
        .unwrap();
    assert!(activity::run(&r.store, &next.cwd, &next.run_id, &next.session_id).is_err());
    assert!(activity::terminal(&next.cwd, &next.session_id).is_err());
    let reopened = HostStore::open(r.store.identity().parent().unwrap()).unwrap();
    assert_eq!(finish(&reopened, ID).unwrap(), receipt);
    let active = task(&reopened, &next_request(&reopened, Some("verified-fork")));
    // A duplicate is acknowledged with this shared task lease still alive.
    r.write("a.txt", b"new work after successful restoration\n");
    let head = reopened.head().unwrap();
    let saved = reopened.checkpoint().unwrap().unwrap().snapshot;
    assert_eq!(finish(&reopened, ID).unwrap(), receipt);
    assert_eq!(reopened.head().unwrap(), head);
    assert_eq!(reopened.checkpoint().unwrap().unwrap().snapshot, saved);
    assert_eq!(
        fs::read(r.project.join("a.txt")).unwrap(),
        b"new work after successful restoration\n"
    );
    active.complete().unwrap();
    // New native contexts are admitted, while all old/unknown resume IDs fail.
    let fresh = next_request(&reopened, None);
    let active = task(&reopened, &fresh);
    let guard = activity::native::admit(Some(&active), &reopened, &fresh)
        .unwrap()
        .unwrap();
    guard.bind("new-after-restore").unwrap();
    active.complete().unwrap();
    for native in ["native-source", "unknown"] {
        let mut request = next_request(&reopened, Some(native));
        request.session_id = "session".into();
        let active = task(&reopened, &request);
        assert!(activity::native::admit(Some(&active), &reopened, &request).is_err());
        drop(active);
    }
    let global = ledger(&reopened);
    assert_eq!(
        global
            .query_row("SELECT COUNT(*) FROM native_releases", [], |r| r
                .get::<_, i64>(0))
            .unwrap(),
        1
    );
    assert_eq!(
        global
            .query_row("SELECT epoch FROM native_epoch", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        1
    );
}

#[test]
fn missing_or_changed_cross_database_proof_keeps_worktree_protected() {
    for kind in [
        "authorization",
        "epoch",
        "binding",
        "owner",
        "state",
        "context",
        "receipt",
        "goal",
        "stamp",
    ] {
        let (r, snapshot) = prepared();
        writer::apply(&r.store, ID).unwrap();
        publication::commit(&r.store, ID, &snapshot, vec![]).unwrap();
        let global = ledger(&r.store);
        match kind {
            "authorization" => {
                global.execute("DELETE FROM native_restores", []).unwrap();
            }
            "epoch" => {
                global
                    .execute("UPDATE native_epoch SET epoch=2", [])
                    .unwrap();
            }
            "binding" => {
                global
                    .execute("UPDATE native_restores SET binding='different'", [])
                    .unwrap();
            }
            "owner" => {
                global
                    .execute("UPDATE restores SET owner='other-host'", [])
                    .unwrap();
            }
            "state" => {
                global
                    .execute("UPDATE restores SET state='restoring'", [])
                    .unwrap();
            }
            "context" => {
                global.execute("DELETE FROM native_contexts", []).unwrap();
            }
            "receipt" => {
                r.store
                    .connection()
                    .unwrap()
                    .execute(
                        "UPDATE host_commands SET result='{}' WHERE command_id=?1",
                        [ID],
                    )
                    .unwrap();
            }
            "goal" => crate::checkpoints::restore::tests::remove_goal_proof(&r.store, ID),
            "stamp" => {
                mutate(&r.store, ID, |i| {
                    i.publication.as_mut().unwrap().native_context = None;
                    Ok(())
                })
                .unwrap();
            }
            _ => unreachable!(),
        }
        assert!(finish(&r.store, ID).is_err(), "accepted {kind}");
        assert_eq!(
            global
                .query_row("SELECT COUNT(*) FROM restores WHERE active=1", [], |r| r
                    .get::<_, i64>(0))
                .unwrap(),
            1,
            "{kind}"
        );
        assert_eq!(
            global
                .query_row("SELECT COUNT(*) FROM native_releases", [], |r| r
                    .get::<_, i64>(0))
                .unwrap(),
            0
        );
    }
}

#[test]
fn release_receipt_failure_rolls_back_barrier_removal_and_can_be_retried() {
    let (r, snapshot) = prepared();
    writer::apply(&r.store, ID).unwrap();
    let receipt = publication::commit(&r.store, ID, &snapshot, vec![])
        .unwrap()
        .publication;
    let global = ledger(&r.store);
    global.execute_batch("CREATE TRIGGER reject_release BEFORE INSERT ON native_releases BEGIN SELECT RAISE(ABORT,'injected release failure'); END;").unwrap();
    assert!(finish(&r.store, ID)
        .unwrap_err()
        .contains("injected release failure"));
    assert_eq!(
        global
            .query_row("SELECT active FROM restores WHERE id=?1", [ID], |r| r
                .get::<_, i64>(0))
            .unwrap(),
        1
    );
    assert_eq!(
        global
            .query_row("SELECT COUNT(*) FROM native_releases", [], |r| r
                .get::<_, i64>(0))
            .unwrap(),
        0
    );
    global.execute_batch("DROP TRIGGER reject_release").unwrap();
    assert_eq!(finish(&r.store, ID).unwrap(), receipt);
    global
        .execute("UPDATE native_releases SET proof='changed'", [])
        .unwrap();
    assert!(finish(&r.store, ID).unwrap_err().contains("解除回执"));
}

#[test]
#[ignore = "child process finalization fixture"]
fn completion_child_exit() {
    let root = std::env::var("LUMO_FINISH_STORE").unwrap();
    let store = HostStore::open(Path::new(&root)).unwrap();
    if std::env::var("LUMO_FINISH_POINT").unwrap() != "before" {
        finish(&store, ID).unwrap();
    }
    std::process::exit(83);
}

#[test]
fn actual_process_exit_on_either_side_of_global_completion_is_reconciled_without_replay() {
    for point in [
        "before",
        "barrier-updated",
        "release-recorded",
        "global-committed",
        "after",
    ] {
        let (r, snapshot) = prepared();
        writer::apply(&r.store, ID).unwrap();
        let receipt = publication::commit(&r.store, ID, &snapshot, vec![])
            .unwrap()
            .publication;
        let status = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "checkpoints::restore::completion::tests::completion_child_exit",
                "--ignored",
                "--nocapture",
            ])
            .env("LUMO_FINISH_STORE", r.store.identity().parent().unwrap())
            .env("LUMO_FINISH_POINT", point)
            .status()
            .unwrap();
        assert_eq!(status.code(), Some(83));
        let global = ledger(&r.store);
        assert_eq!(
            global
                .query_row("SELECT active FROM restores WHERE id=?1", [ID], |r| r
                    .get::<_, bool>(0))
                .unwrap(),
            !["global-committed", "after"].contains(&point)
        );
        let reopened = HostStore::open(r.store.identity().parent().unwrap()).unwrap();
        let head = reopened.head().unwrap();
        // Startup reconciliation must finalize only the durable completion
        // step. It must not rerun files or create another host event.
        crate::checkpoints::recover(&reopened).unwrap();
        crate::checkpoints::recover(&reopened).unwrap();
        assert!(
            read(&reopened.connection().unwrap(), ID)
                .unwrap()
                .unwrap()
                .completed
        );
        let bytes = fs::read(r.project.join("a.txt")).unwrap();
        assert_eq!(finish(&reopened, ID).unwrap(), receipt);
        assert_eq!(reopened.head().unwrap(), head);
        assert_eq!(fs::read(r.project.join("a.txt")).unwrap(), bytes);
        assert_eq!(
            global
                .query_row("SELECT COUNT(*) FROM native_releases", [], |r| r
                    .get::<_, i64>(0))
                .unwrap(),
            1
        );
        let next = next_request(&reopened, Some("verified-fork"));
        let active = task(&reopened, &next);
        activity::native::admit(Some(&active), &reopened, &next)
            .unwrap()
            .unwrap()
            .bind("verified-fork")
            .unwrap();
        active.complete().unwrap();
    }
}
