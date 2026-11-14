use super::*;
use crate::checkpoints::restore::tests::{fixture, fork, reserve_fixture, source_fixture};

fn prepared() -> (crate::checkpoints::tests::Repo, Value) {
    let (r, fp) = fixture();
    begin(&r.store, "publish-restore", "session", "restore", &fp).unwrap();
    provider_ready(&r.store, "publish-restore", fork()).unwrap();
    reserve_fixture(&r.store, "publish-restore");
    capture_rescue(&r.store, "publish-restore").unwrap();
    let (mut source, workspace) = source_fixture(&r.store);
    source["nativeIds"] = json!({"original":"native-source"});
    let snapshot = json!({"version":1,"hostEventCursor":r.store.head().unwrap(),"hostSessionRevision":0,
        "sessions":[source],"workspaces":[workspace],"agents":[],"profiles":[],"resources":[],"roles":[],"plugins":[],"activeSession":"session"});
    (r, snapshot)
}

#[test]
fn inherited_goal_proof_is_required_for_final_publication() {
    let (r, snapshot) = prepared();
    writer::apply(&r.store, "publish-restore").unwrap();
    crate::checkpoints::restore::tests::remove_goal_proof(&r.store, "publish-restore");
    let head = r.store.head().unwrap();
    assert!(commit(&r.store, "publish-restore", &snapshot, vec![])
        .unwrap_err()
        .contains("继承目标"));
    assert_eq!(r.store.head().unwrap(), head);
    assert!(r.store.get("publish-restore").unwrap().is_none());
    assert!(assert_unblocked(&r.store, r.project.to_str().unwrap()).is_err());
    writer::compensate(&r.store, "publish-restore").unwrap();
}

#[test]
fn file_completion_and_source_identity_are_required_before_any_publication() {
    let (r, mut snapshot) = prepared();
    let head = r.store.head().unwrap();
    assert!(commit(&r.store, "publish-restore", &snapshot, vec![])
        .unwrap_err()
        .contains("尚未完成"));
    writer::apply(&r.store, "publish-restore").unwrap();
    snapshot["sessions"][0]["messages"][0]["blocks"][0]["text"] = json!("changed prefix");
    assert!(commit(&r.store, "publish-restore", &snapshot, vec![])
        .unwrap_err()
        .contains("已经改变"));
    assert_eq!(r.store.head().unwrap(), head);
    assert!(r.store.get("publish-restore").unwrap().is_none());
    assert!(r.store.checkpoint().unwrap().is_none());
    assert_eq!(
        read(&r.store.connection().unwrap(), "publish-restore")
            .unwrap()
            .unwrap()
            .phase,
        Phase::FilesApplied
    );
}

#[test]
fn restored_files_index_journal_event_and_new_session_have_one_durable_publication() {
    let (r, snapshot) = prepared();
    let original_history = snapshot["sessions"][0]["messages"].clone();
    let applied = writer::apply(&r.store, "publish-restore").unwrap();
    let before = manifest(&r.store, &applied.before_id, "session").unwrap();
    let restored_index = fs::read(r.project.join(".git/index")).unwrap();
    let committed = commit(&r.store, "publish-restore", &snapshot, vec![]).unwrap();
    assert!(committed.event.is_some());
    let intent = read(&r.store.connection().unwrap(), "publish-restore")
        .unwrap()
        .unwrap();
    assert_eq!(intent.phase, Phase::Published);
    assert_eq!(
        intent.publication.as_ref().unwrap().receipt,
        committed.publication
    );
    let projected = r.store.checkpoint().unwrap().unwrap().snapshot;
    assert_eq!(projected["sessions"].as_array().unwrap().len(), 2);
    assert_eq!(projected["sessions"][0]["messages"], original_history);
    assert_eq!(projected["sessions"][0]["nativeIds"], json!({}));
    assert_eq!(
        projected["sessions"][1],
        intent.branch.as_ref().unwrap().session
    );
    assert_eq!(projected["activeSession"], "session");
    assert_eq!(
        restored_index,
        base64::Engine::decode(
            &base64::engine::general_purpose::STANDARD,
            before.index.unwrap()
        )
        .unwrap()
    );
    // Later edits and a lost response must not cause files to restore again.
    r.write("a.txt", b"later user edit\n");
    let replay = commit(
        &r.store,
        "publish-restore",
        &Value::Null,
        vec!["unrelated".into()],
    )
    .unwrap();
    assert_eq!(replay.publication, committed.publication);
    assert!(replay.event.is_none());
    assert_eq!(
        fs::read(r.project.join("a.txt")).unwrap(),
        b"later user edit\n"
    );
    assert_eq!(
        fs::read(r.project.join(".git/index")).unwrap(),
        restored_index
    );
    assert_eq!(
        r.store
            .replay(snapshot["hostEventCursor"].as_u64().unwrap(), None, 20)
            .unwrap()
            .events
            .len(),
        1
    );
    // Publication alone cannot release quiescence: cleanup/invalidation of
    // live contexts still belongs to the full coordinator.
    assert!(activity::run(
        &r.store,
        r.project.to_str().unwrap(),
        "unsafe-next",
        "branch-publish-restore"
    )
    .is_err());
}

#[test]
fn final_publication_rechecks_files_deleted_paths_index_and_account() {
    for kind in ["file", "deleted", "index", "account"] {
        let (r, snapshot) = prepared();
        writer::apply(&r.store, "publish-restore").unwrap();
        let bytes = fs::read(r.project.join("a.txt")).unwrap();
        match kind {
            "file" => r.write("a.txt", b"later edit\n"),
            "deleted" => r.write("created.bin", b"new object after restored deletion"),
            "index" => {
                r.write("a.txt", b"user new staged\n");
                r.git(&["add", "a.txt"]);
            }
            "account" => {
                let (request, _) = context::load(&r.store, "restore", "session").unwrap();
                let (_, dir) = crate::agent_storage::prepare_agent(
                    Path::new(request.state_root.as_ref().unwrap()),
                    &request.agent,
                )
                .unwrap()
                .unwrap();
                fs::write(
                    dir.join("auth.json"),
                    br#"{"tokens":{"account_id":"different"}}"#,
                )
                .unwrap();
            }
            _ => unreachable!(),
        }
        assert!(
            commit(&r.store, "publish-restore", &snapshot, vec![]).is_err(),
            "{kind}"
        );
        assert!(r.store.get("publish-restore").unwrap().is_none());
        assert_eq!(
            read(&r.store.connection().unwrap(), "publish-restore")
                .unwrap()
                .unwrap()
                .phase,
            Phase::FilesApplied
        );
        if kind == "file" {
            assert_eq!(fs::read(r.project.join("a.txt")).unwrap(), b"later edit\n");
        }
        if kind == "account" {
            assert_eq!(fs::read(r.project.join("a.txt")).unwrap(), bytes);
        }
    }
}

#[test]
fn publication_metadata_cannot_disagree_with_the_terminal_host_receipt() {
    let (r, snapshot) = prepared();
    writer::apply(&r.store, "publish-restore").unwrap();
    commit(&r.store, "publish-restore", &snapshot, vec![]).unwrap();
    let db = r.store.connection().unwrap();
    db.execute(
        "UPDATE host_commands SET result='{}' WHERE command_id='publish-restore'",
        [],
    )
    .unwrap();
    assert!(read(&db, "publish-restore").is_err());
    assert!(commit(&r.store, "publish-restore", &snapshot, vec![]).is_err());
}

#[test]
fn publication_invalidates_all_related_sessions_and_authorizes_only_the_verified_branch() {
    let (r, mut snapshot) = prepared();
    snapshot["sessions"].as_array_mut().unwrap().extend([
        json!({"id":"same-project","workspaceId":"w","nativeIds":{"codex":"older"},"messages":[]}),
        json!({"id":"directory-only","directory":r.project,"nativeIds":{"claude":"other"},"messages":[]}),
        json!({"id":"outside","directory":r.dir,"nativeIds":{"codex":"untouched"},"messages":[]})]);
    writer::apply(&r.store, "publish-restore").unwrap();
    commit(&r.store, "publish-restore", &snapshot, vec![]).unwrap();
    let saved = read(&r.store.connection().unwrap(), "publish-restore")
        .unwrap()
        .unwrap();
    let publication = saved.publication.as_ref().unwrap();
    assert_eq!(
        publication.invalidated,
        vec!["directory-only", "same-project", "session"]
    );
    assert_eq!(publication.native_context.as_ref().unwrap().epoch, 1);
    let projected = r.store.checkpoint().unwrap().unwrap().snapshot;
    for id in ["session", "same-project", "directory-only"] {
        assert_eq!(
            projected["sessions"]
                .as_array()
                .unwrap()
                .iter()
                .find(|s| s["id"] == id)
                .unwrap()["nativeIds"],
            json!({})
        );
    }
    assert_eq!(
        projected["sessions"]
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["id"] == "outside")
            .unwrap()["nativeIds"],
        json!({"codex":"untouched"})
    );
    let ledger: String = r
        .store
        .connection()
        .unwrap()
        .query_row(
            "SELECT ledger FROM task_checkpoint_activities WHERE run_id='restore'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    let db = rusqlite::Connection::open(ledger).unwrap();
    let contexts: Vec<(String, i64)> = db
        .prepare("SELECT thread,epoch FROM native_contexts")
        .unwrap()
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert_eq!(contexts, vec![("verified-fork".into(), 1)]);
    let active: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM restores WHERE active=1)",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert!(
        active,
        "context publication must not prematurely release restoration protection"
    );
}

#[test]
fn host_commit_failure_after_global_epoch_change_keeps_protection_and_retries_without_advancing_twice(
) {
    let (r, snapshot) = prepared();
    writer::apply(&r.store, "publish-restore").unwrap();
    let head = r.store.head().unwrap();
    let db = r.store.connection().unwrap();
    db.execute_batch("CREATE TRIGGER reject_restore_publication BEFORE UPDATE OF state ON task_checkpoint_restores WHEN NEW.state='published' BEGIN SELECT RAISE(ABORT,'injected publication failure'); END;").unwrap();
    assert!(commit(&r.store, "publish-restore", &snapshot, vec![])
        .unwrap_err()
        .contains("injected publication failure"));
    assert_eq!(r.store.head().unwrap(), head);
    assert!(r.store.get("publish-restore").unwrap().is_none());
    assert_eq!(
        read(&db, "publish-restore").unwrap().unwrap().phase,
        Phase::FilesApplied
    );
    let ledger: String = db
        .query_row(
            "SELECT ledger FROM task_checkpoint_activities WHERE run_id='restore'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    let global = rusqlite::Connection::open(ledger).unwrap();
    assert_eq!(
        global
            .query_row("SELECT epoch FROM native_epoch WHERE id=1", [], |r| r
                .get::<_, i64>(0))
            .unwrap(),
        1
    );
    let active: bool = global
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM restores WHERE active=1)",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert!(active);
    db.execute_batch("DROP TRIGGER reject_restore_publication;")
        .unwrap();
    let committed = commit(&r.store, "publish-restore", &snapshot, vec![]).unwrap();
    assert!(committed.event.is_some());
    assert_eq!(
        global
            .query_row("SELECT epoch FROM native_epoch WHERE id=1", [], |r| r
                .get::<_, i64>(0))
            .unwrap(),
        1
    );
    assert_eq!(r.store.head().unwrap(), head + 1);
}
