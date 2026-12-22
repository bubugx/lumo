use super::*;
use crate::{host_snapshot, host_store::HostStore};
use rusqlite::TransactionBehavior;
use std::{
    fs,
    path::{Path, PathBuf},
};

fn fixture() -> Value {
    serde_json::from_str(include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../packages/protocol/fixtures/host-session-mutation-v1.json"
    )))
    .unwrap()
}
struct Setup {
    root: PathBuf,
    store: HostStore,
    file: PathBuf,
    base: Value,
    mutation: Mutation,
}
impl Drop for Setup {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}
fn setup() -> Setup {
    let root =
        std::env::temp_dir().join(format!("lumo-session-publication-{}", uuid::Uuid::new_v4()));
    let store = HostStore::open(&root.join("host")).unwrap();
    store
        .claim("task", "source", "agent.run", &json!({}))
        .unwrap();
    store.transition("task", "running", &Value::Null).unwrap();
    store.transition("task", "succeeded", &Value::Null).unwrap();
    let data = fixture();
    let base = data["snapshot"].clone();
    let file = root.join("workspace.json");
    host_snapshot::save(&file, &store, &mut base.clone()).unwrap();
    Setup {
        root,
        store,
        file,
        base,
        mutation: serde_json::from_value(data["event"]["data"]["mutation"].clone()).unwrap(),
    }
}
fn publish(store: &HostStore, base: &Value, mutation: &Mutation) -> Result<Committed, String> {
    let mut db = store.connection()?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(failure)?;
    let result = commit(
        &tx,
        "publish",
        "source",
        "checkpoint.restore",
        base,
        mutation,
    )?;
    tx.commit().map_err(failure)?;
    Ok(result)
}

#[test]
fn shared_projection_and_atomic_checkpoint_preserve_history_and_preferences() {
    let s = setup();
    let before = fs::read(&s.file).unwrap();
    let event = publish(&s.store, &s.base, &s.mutation)
        .unwrap()
        .event
        .unwrap();
    let data = fixture();
    assert_eq!(event.sequence, 4);
    assert_eq!(event.data, data["event"]["data"]);
    assert_eq!(
        fs::read(&s.file).unwrap(),
        before,
        "publication doesn't rely on a second file commit"
    );
    let canonical = s.store.checkpoint().unwrap().unwrap();
    assert_eq!(canonical.snapshot, data["expected"]);
    assert_eq!(canonical.cursor, 4);
    assert_eq!(s.store.get("publish").unwrap().unwrap().status, "succeeded");
    assert_eq!(s.store.replay(3, None, 20).unwrap().events, vec![event]);
    let loaded = host_snapshot::load(&s.file, &s.store).unwrap();
    assert_eq!(loaded["sessions"], data["expected"]["sessions"]);
    assert_eq!(
        host_snapshot::load(&s.file, &s.store).unwrap(),
        data["expected"]
    );
    let backups: Vec<_> = fs::read_dir(&s.root)
        .unwrap()
        .flatten()
        .filter(|e| e.file_name().to_string_lossy().contains("recovery-"))
        .collect();
    assert_eq!(backups.len(), 1);
    assert_eq!(fs::read(backups[0].path()).unwrap(), before);
}

#[test]
fn equal_cursor_stale_save_and_compaction_cannot_discard_publication() {
    let s = setup();
    publish(&s.store, &s.base, &s.mutation).unwrap();
    let mut stale = s.base.clone();
    // This is the previously unprotected case: matching the event cursor does
    // not mean the old window actually possesses the new conversation.
    stale["hostEventCursor"] = json!(4);
    assert!(host_snapshot::save(&s.file, &s.store, &mut stale.clone())
        .unwrap_err()
        .contains("会话列表尚未同步"));
    assert!(s.store.compact(&stale, 0).is_err());
    stale["hostSessionRevision"] = json!(2);
    assert!(host_snapshot::save(&s.file, &s.store, &mut stale.clone()).is_err());
    assert_eq!(
        s.store.checkpoint().unwrap().unwrap().snapshot,
        fixture()["expected"]
    );
}

#[test]
fn deliberate_edits_and_deletion_survive_duplicate_publication_and_compaction() {
    let s = setup();
    let publication = publish(&s.store, &s.base, &s.mutation).unwrap().publication;
    let mut current = host_snapshot::load(&s.file, &s.store).unwrap();
    current["sessions"][2]["name"] = json!("用户重命名");
    current["activityFloatEnabled"] = json!(true);
    host_snapshot::save(&s.file, &s.store, &mut current.clone()).unwrap();
    let duplicate = publish(&s.store, &s.base, &s.mutation).unwrap();
    assert_eq!(duplicate.publication, publication);
    assert!(duplicate.event.is_none());
    assert_eq!(host_snapshot::load(&s.file, &s.store).unwrap(), current);
    current["sessions"]
        .as_array_mut()
        .unwrap()
        .retain(|v| v["id"] != "restored");
    host_snapshot::save(&s.file, &s.store, &mut current.clone()).unwrap();
    assert_eq!(host_snapshot::compact(&s.file, &s.store, 0).unwrap(), 4);
    assert!(s.store.replay(0, None, 20).unwrap().snapshot_required);
    let duplicate = publish(&s.store, &s.base, &s.mutation).unwrap();
    assert_eq!(duplicate.publication, publication);
    assert!(duplicate.event.is_none());
    assert_eq!(s.store.head().unwrap(), 4);
    assert_eq!(host_snapshot::load(&s.file, &s.store).unwrap(), current);
    // Once the new projection is compacted, missing-file recovery also keeps
    // the user's deletion instead of reapplying a permanent creation overlay.
    fs::remove_file(&s.file).unwrap();
    let recovered = host_snapshot::load(&s.file, &s.store).unwrap();
    assert_eq!(recovered["sessions"], current["sessions"]);
    assert_eq!(recovered["activityFloatEnabled"], true);
}

#[test]
fn caller_journal_and_publication_roll_back_together_and_reused_ids_are_refused() {
    let s = setup();
    let mut db = s.store.connection().unwrap();
    db.execute_batch("CREATE TABLE coordinator_intents(id TEXT PRIMARY KEY,state TEXT NOT NULL); INSERT INTO coordinator_intents VALUES('publish','files-applied');").unwrap();
    {
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .unwrap();
        commit(
            &tx,
            "publish",
            "source",
            "checkpoint.restore",
            &s.base,
            &s.mutation,
        )
        .unwrap();
        tx.execute(
            "UPDATE coordinator_intents SET state='published' WHERE id='publish'",
            [],
        )
        .unwrap();
        // Dropping the caller transaction simulates a subsequent journal
        // failure, including the terminal receipt and creation event.
    }
    assert_eq!(s.store.head().unwrap(), 3);
    assert!(s.store.get("publish").unwrap().is_none());
    assert!(s.store.checkpoint().unwrap().is_none());
    assert_eq!(
        db.query_row("SELECT state FROM coordinator_intents", [], |r| r
            .get::<_, String>(0))
            .unwrap(),
        "files-applied"
    );
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .unwrap();
    commit(
        &tx,
        "publish",
        "source",
        "checkpoint.restore",
        &s.base,
        &s.mutation,
    )
    .unwrap();
    tx.execute("UPDATE coordinator_intents SET state='published'", [])
        .unwrap();
    tx.commit().unwrap();
    assert_eq!(
        db.query_row("SELECT state FROM coordinator_intents", [], |r| r
            .get::<_, String>(0))
            .unwrap(),
        "published"
    );
    let mut changed = s.mutation.clone();
    changed.create[0]["name"] = json!("different");
    assert!(publish(&s.store, &s.base, &changed)
        .unwrap_err()
        .contains("不同内容"));
    assert_eq!(s.store.head().unwrap(), 4);
}

#[test]
fn missing_event_projection_conflicts_and_invalid_batches_do_not_commit() {
    let s = setup();
    for mutation in [
        Mutation {
            changes: vec![],
            create: vec![],
            invalidate_native: vec![],
            archive: Default::default(),
            relocate: Default::default(),
        },
        Mutation {
            changes: vec![],
            create: vec![s.base["sessions"][0].clone()],
            invalidate_native: vec![],
            archive: Default::default(),
            relocate: Default::default(),
        },
        Mutation {
            changes: vec![],
            create: vec![json!({"id":"bad","messages":null})],
            invalidate_native: vec![],
            archive: Default::default(),
            relocate: Default::default(),
        },
        Mutation {
            changes: vec![],
            create: vec![json!({"id":"界".repeat(100),"messages":[]})],
            invalidate_native: vec![],
            archive: Default::default(),
            relocate: Default::default(),
        },
        Mutation {
            changes: vec![],
            create: vec![],
            invalidate_native: vec!["missing".into()],
            archive: Default::default(),
            relocate: Default::default(),
        },
        Mutation {
            changes: vec![],
            create: vec![],
            invalidate_native: vec!["source".into(), "source".into()],
            archive: Default::default(),
            relocate: Default::default(),
        },
    ] {
        assert!(publish(&s.store, &s.base, &mutation).is_err());
    }
    assert_eq!(s.store.head().unwrap(), 3);
    assert!(s.store.get("publish").unwrap().is_none());
    s.store
        .claim("another", "unrelated", "agent.run", &json!({}))
        .unwrap();
    assert!(publish(&s.store, &s.base, &s.mutation)
        .unwrap_err()
        .contains("未同步的执行记录"));
    let mut synced = s.base.clone();
    synced["hostEventCursor"] = json!(4);
    let event = publish(&s.store, &synced, &s.mutation)
        .unwrap()
        .event
        .unwrap();
    assert_eq!(event.sequence, 5);
    let snapshot = s.store.checkpoint().unwrap().unwrap();
    assert_eq!(snapshot.cursor, 5);
    assert_eq!(snapshot.snapshot["hostSessionRevision"], 1);
}

#[test]
fn publication_process_exit_helper() {
    let Ok(root) = std::env::var("LUMO_SESSION_PUBLICATION_CHILD") else {
        return;
    };
    let store = HostStore::open(&Path::new(&root).join("host")).unwrap();
    let data = fixture();
    let mutation = serde_json::from_value(data["event"]["data"]["mutation"].clone()).unwrap();
    publish(&store, &data["snapshot"], &mutation).unwrap();
    // No destructors, response, event emission or workspace JSON write.
    std::process::exit(79);
}

#[test]
fn committed_publication_recovers_after_real_process_exit_before_response_or_json_save() {
    let s = setup();
    let status = std::process::Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "host_sessions::tests::publication_process_exit_helper",
            "--nocapture",
        ])
        .env("LUMO_SESSION_PUBLICATION_CHILD", &s.root)
        .status()
        .unwrap();
    assert_eq!(status.code(), Some(79));
    let reopened = HostStore::open(&s.root.join("host")).unwrap();
    assert_eq!(
        serde_json::from_slice::<Value>(&fs::read(&s.file).unwrap()).unwrap(),
        s.base
    );
    let recovered = host_snapshot::load(&s.file, &reopened).unwrap();
    assert_eq!(recovered["sessions"], fixture()["expected"]["sessions"]);
    assert_eq!(recovered["hostSessionRevision"], 1);
    assert_eq!(
        publish(&reopened, &s.base, &s.mutation)
            .unwrap()
            .publication
            .sequence,
        4
    );
    assert_eq!(reopened.replay(3, None, 20).unwrap().events.len(), 1);
}

/// Used only by the isolated native verifier. This is not a production IPC or
/// a way to mark a checkpoint restore published without its coordinator.
#[test]
#[ignore = "seeds the dedicated native session-publication QA instance"]
fn native_publication_fixture() {
    let root = std::env::var_os("HOME")
        .map(PathBuf::from)
        .unwrap()
        .join(".lumo/instances/studio.lumo.qa.session-publication");
    let store = HostStore::open(&root.join("host-runtime")).unwrap();
    let file = root.join("workspace.json");
    match std::env::var("LUMO_SESSION_NATIVE_STAGE").unwrap().as_str() {
        "seed" => {
            assert!(!file.exists(), "QA instance must start empty");
            store
                .claim("task", "source", "agent.run", &json!({}))
                .unwrap();
            store.transition("task", "running", &Value::Null).unwrap();
            store.transition("task", "succeeded", &Value::Null).unwrap();
            let data = fixture();
            let mut base = data["snapshot"].clone();
            let mut mutation: Mutation =
                serde_json::from_value(data["event"]["data"]["mutation"].clone()).unwrap();
            for session in base["sessions"]
                .as_array_mut()
                .unwrap()
                .iter_mut()
                .chain(mutation.create.iter_mut())
            {
                for (key, value) in json!({"mode":"single","roleIds":[],"status":"idle","created":1,
                    "workspaceId":"","directory":root,"agentId":"codex","profileId":""})
                .as_object()
                .unwrap()
                {
                    session[key] = value.clone();
                }
                for message in session["messages"].as_array_mut().unwrap() {
                    message["role"] = json!("user");
                    message["time"] = json!(1);
                    message["status"] = json!("completed");
                    message["blocks"] = json!([{"id":"text","type":"text","text":"原始历史"}]);
                }
            }
            host_snapshot::save(&file, &store, &mut base.clone()).unwrap();
            publish(&store, &base, &mutation).unwrap();
            // Leave workspace.json stale, exactly as a process exit between
            // the SQLite commit and JSON replacement would do.
        }
        "next" => {
            let base = host_snapshot::load(&file, &store).unwrap();
            let mut session = base["sessions"]
                .as_array()
                .unwrap()
                .iter()
                .find(|s| s["id"] == "restored")
                .unwrap()
                .clone();
            session["id"] = json!("live-restored");
            session["name"] = json!("实时发布会话");
            session
                .as_object_mut()
                .unwrap()
                .remove("nativeContextInvalidated");
            let mutation = Mutation {
                changes: vec![],
                create: vec![session],
                invalidate_native: vec!["restored".into()],
            archive: Default::default(),
                relocate: Default::default(),
            };
            let mut db = store.connection().unwrap();
            let tx = db
                .transaction_with_behavior(TransactionBehavior::Immediate)
                .unwrap();
            let result = commit(
                &tx,
                "live-publish",
                "source",
                "session.qa",
                &base,
                &mutation,
            )
            .unwrap();
            tx.commit().unwrap();
            assert_eq!(result.publication.revision, 2);
        }
        other => panic!("unknown isolated QA stage {other}"),
    }
}
