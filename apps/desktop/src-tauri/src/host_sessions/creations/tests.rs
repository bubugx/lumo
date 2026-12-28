use super::*;
use crate::host_snapshot;
use rusqlite::TransactionBehavior;
use std::{fs, path::PathBuf};

struct Sandbox {
    root: PathBuf,
    file: PathBuf,
    store: HostStore,
    base: Value,
}
impl Sandbox {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!("lumo-creations-{}", uuid::Uuid::new_v4()));
        let store = HostStore::open(&root.join("host")).unwrap();
        let file = root.join("workspace.json");
        let base = json!({"version":1,"sessions":[{"id":"original","name":"原会话","messages":[{"id":"kept","text":"历史"}]}],"workspaces":[],"agents":[],"profiles":[],"roles":[],"resources":[],"plugins":[],"hostEventCursor":0,"activeSession":"original","activityFloatEnabled":false});
        host_snapshot::save(&file, &store, &mut base.clone()).unwrap();
        Self {
            root,
            file,
            store,
            base,
        }
    }
    fn publish(&self, command: &str, snapshot: &Value) -> Result<Committed, String> {
        let mut db = self.store.connection()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(failure)?;
        let committed = commit_creation(
            &tx,
            command,
            command,
            "control.thread.create",
            snapshot,
            &mutation(command),
        )?;
        tx.commit().map_err(failure)?;
        Ok(committed)
    }
}
impl Drop for Sandbox {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}
fn mutation(id: &str) -> Mutation {
    Mutation {
        changes: vec![],
        create: vec![json!({"id":id,"name":"新任务","messages":[]})],
        invalidate_native: vec![],
        archive: Default::default(),
        relocate: Default::default(),
    }
}

#[test]
fn relocation_replays_without_advancing_unread_output_or_replacing_history() {
    let s = Sandbox::new();
    s.store
        .claim("running", "original", "agent.run", &json!({}))
        .unwrap();
    s.store
        .append("running", "agent.text", &json!({"text":"unread response"}))
        .unwrap();
    let mut db = s.store.connection().unwrap();
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .unwrap();
    commit_relocation(
        &tx,
        "relocate",
        "original",
        &s.base,
        Location {
            directory: s.root.to_string_lossy().into(),
            project_directories: vec![json!({"id":"project","name":"Project","path":s.root})],
            workspace_id: None,
            workspace_ids: vec![],
            name: None,
        },
    )
    .unwrap();
    tx.commit().unwrap();
    let loaded = host_snapshot::load(&s.file, &s.store).unwrap();
    assert_eq!(loaded["hostEventCursor"], 0);
    assert_eq!(loaded["hostSessionRevision"], 1);
    assert_eq!(
        loaded["sessions"][0]["directory"],
        s.root.to_string_lossy().as_ref()
    );
    assert_eq!(loaded["sessions"][0]["nativeIds"], json!({}));
    assert_eq!(
        loaded["sessions"][0]["messages"],
        s.base["sessions"][0]["messages"]
    );
    assert!(s
        .store
        .replay(0, None, 100)
        .unwrap()
        .events
        .iter()
        .any(|e| e.kind == "agent.text"));
    assert!(host_snapshot::save(&s.file, &s.store, &mut s.base.clone()).is_err());
    assert_eq!(host_snapshot::load(&s.file, &s.store).unwrap(), loaded);
}

#[test]
fn unread_agent_output_survives_creation_commit_and_projection_repair() {
    let s = Sandbox::new();
    s.store
        .claim("run", "original", "agent.run", &json!({}))
        .unwrap();
    s.store
        .append("run", "agent.text", &json!({"text":"未同步的回答"}))
        .unwrap();
    let before = fs::read(&s.file).unwrap();
    let committed = s.publish("new", &s.base).unwrap();
    assert!(s.store.checkpoint().unwrap().is_none());
    assert_eq!(
        fs::read(&s.file).unwrap(),
        before,
        "commit must not rely on writing JSON"
    );
    let loaded = host_snapshot::load(&s.file, &s.store).unwrap();
    assert_eq!(loaded["hostEventCursor"], 0);
    assert_eq!(loaded["hostSessionRevision"], 1);
    assert_eq!(loaded["sessions"][0], s.base["sessions"][0]);
    assert_eq!(loaded["activeSession"], "original");
    assert_eq!(loaded["activityFloatEnabled"], false);
    assert_eq!(loaded["sessions"][1]["id"], "new");
    let events = s.store.replay(0, None, 100).unwrap().events;
    assert!(events.iter().any(|e| e.kind == "agent.text"));
    assert_eq!(
        events.last().unwrap().sequence,
        committed.publication.sequence
    );
    let mut old = s.base.clone();
    old["hostEventCursor"] = json!(s.store.head().unwrap());
    assert!(host_snapshot::save(&s.file, &s.store, &mut old.clone()).is_err());
}

#[test]
fn sequential_creation_reopen_and_duplicates_preserve_renames_and_deletions() {
    let s = Sandbox::new();
    let original = s.publish("one", &s.base).unwrap().publication;
    let mut loaded = host_snapshot::load(&s.file, &s.store).unwrap();
    loaded["sessions"][1]["name"] = json!("手动重命名");
    host_snapshot::save(&s.file, &s.store, &mut loaded.clone()).unwrap();
    s.publish("two", &loaded).unwrap();
    let mut fresh = host_snapshot::load(&s.file, &s.store).unwrap();
    assert_eq!(fresh["sessions"][1]["name"], "手动重命名");
    assert_eq!(fresh["hostEventCursor"], 0);
    fresh["sessions"]
        .as_array_mut()
        .unwrap()
        .retain(|v| v["id"] != "one");
    host_snapshot::save(&s.file, &s.store, &mut fresh.clone()).unwrap();
    let replay = s.publish("one", &s.base).unwrap();
    assert_eq!(replay.publication, original);
    assert!(replay.event.is_none());
    let reopened = HostStore::open(&s.root.join("host")).unwrap();
    assert_eq!(host_snapshot::load(&s.file, &reopened).unwrap(), fresh);
    fresh["hostEventCursor"] = json!(s.store.head().unwrap());
    host_snapshot::save(&s.file, &s.store, &mut fresh.clone()).unwrap();
    host_snapshot::compact(&s.file, &s.store, 0).unwrap();
    assert_eq!(
        s.store
            .connection()
            .unwrap()
            .query_row("SELECT COUNT(*) FROM host_session_creations", [], |r| r
                .get::<_, i64>(0))
            .unwrap(),
        0
    );
    fs::remove_file(&s.file).unwrap();
    let restored = host_snapshot::load(&s.file, &s.store).unwrap();
    assert_eq!(restored["sessions"], fresh["sessions"]);
    assert!(s.publish("one", &s.base).unwrap().event.is_none());
}

#[test]
fn checkpoint_publication_is_a_barrier_followed_by_replayable_creations() {
    let s = Sandbox::new();
    s.publish("one", &s.base).unwrap();
    let mut loaded = host_snapshot::load(&s.file, &s.store).unwrap();
    loaded["hostEventCursor"] = json!(s.store.head().unwrap());
    let mut db = s.store.connection().unwrap();
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .unwrap();
    commit(
        &tx,
        "restore",
        "original",
        "checkpoint.restore",
        &loaded,
        &Mutation {
            changes: vec![],
            create: vec![json!({"id":"restored","messages":[]})],
            invalidate_native: vec!["original".into()],
            archive: Default::default(),
            relocate: Default::default(),
        },
    )
    .unwrap();
    tx.commit().unwrap();
    let checkpoint = s.store.checkpoint().unwrap().unwrap();
    s.publish("three", &checkpoint.snapshot).unwrap();
    // Disk is still revision one; it cannot skip revision two's invalidation.
    let recovered = host_snapshot::load(&s.file, &s.store).unwrap();
    assert_eq!(recovered["hostSessionRevision"], 3);
    assert_eq!(recovered["hostEventCursor"], checkpoint.cursor);
    assert_eq!(
        recovered["sessions"][0]["nativeContextInvalidated"]["commandId"],
        "restore"
    );
    assert_eq!(recovered["sessions"].as_array().unwrap().len(), 4);
    assert!(recovered.get("recoveryNotice").is_some());
}

#[test]
fn rollback_and_missing_deltas_do_not_corrupt_the_saved_projection() {
    let s = Sandbox::new();
    let mut db = s.store.connection().unwrap();
    {
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .unwrap();
        commit_creation(
            &tx,
            "rolled",
            "rolled",
            "control.thread.create",
            &s.base,
            &mutation("rolled"),
        )
        .unwrap();
    }
    assert_eq!(s.store.head().unwrap(), 0);
    assert_eq!(host_snapshot::load(&s.file, &s.store).unwrap(), s.base);
    s.publish("one", &s.base).unwrap();
    db.execute("DELETE FROM host_session_creations", [])
        .unwrap();
    let before = fs::read(&s.file).unwrap();
    assert!(host_snapshot::load(&s.file, &s.store).is_err());
    assert_eq!(fs::read(&s.file).unwrap(), before);
}

#[test]
fn pure_creation_rejects_invalidation_collisions_and_conflicting_receipts() {
    let s = Sandbox::new();
    let mut db = s.store.connection().unwrap();
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .unwrap();
    let mut change = mutation("new");
    change.invalidate_native.push("original".into());
    assert!(commit_creation(
        &tx,
        "bad",
        "original",
        "control.thread.create",
        &s.base,
        &change
    )
    .is_err());
    assert!(commit_creation(
        &tx,
        "collision",
        "original",
        "control.thread.create",
        &s.base,
        &mutation("original")
    )
    .is_err());
    drop(tx);
    s.publish("one", &s.base).unwrap();
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .unwrap();
    let mut changed = mutation("one");
    changed.create[0]["name"] = json!("不同内容");
    assert!(commit_creation(
        &tx,
        "one",
        "one",
        "control.thread.create",
        &s.base,
        &changed
    )
    .is_err());
}

#[test]
#[ignore = "child process terminates immediately after the durable creation commit"]
fn creation_process_exit_helper() {
    let root = PathBuf::from(std::env::var_os("LUMO_CREATION_CRASH_ROOT").unwrap());
    let store = HostStore::open(&root.join("host")).unwrap();
    let snapshot: Value =
        serde_json::from_slice(&fs::read(root.join("workspace.json")).unwrap()).unwrap();
    let mut db = store.connection().unwrap();
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .unwrap();
    commit_creation(
        &tx,
        "crashed",
        "crashed",
        "control.thread.create",
        &snapshot,
        &mutation("crashed"),
    )
    .unwrap();
    tx.commit().unwrap();
    std::process::exit(17);
}

#[test]
fn creation_recovers_after_real_process_exit_before_json_save_or_response() {
    let s = Sandbox::new();
    s.store
        .claim("live", "original", "agent.run", &json!({}))
        .unwrap();
    s.store
        .append("live", "agent.text", &json!({"text":"仍然保留"}))
        .unwrap();
    let before = fs::read(&s.file).unwrap();
    let exit = std::process::Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "host_sessions::creations::tests::creation_process_exit_helper",
            "--ignored",
            "--nocapture",
        ])
        .env("LUMO_CREATION_CRASH_ROOT", &s.root)
        .status()
        .unwrap();
    assert_eq!(exit.code(), Some(17));
    assert_eq!(fs::read(&s.file).unwrap(), before);
    let reopened = HostStore::open(&s.root.join("host")).unwrap();
    let loaded = host_snapshot::load(&s.file, &reopened).unwrap();
    assert_eq!(loaded["hostEventCursor"], 0);
    assert_eq!(loaded["sessions"][1]["id"], "crashed");
    assert_eq!(loaded["sessions"][0], s.base["sessions"][0]);
    assert!(reopened
        .replay(0, None, 100)
        .unwrap()
        .events
        .iter()
        .any(|e| e.kind == "agent.text"));
    assert!(s.publish("crashed", &s.base).unwrap().event.is_none());
}

#[test]
fn legacy_cursor_requires_native_migration_and_invalid_recovery_does_not_multiply_backups() {
    let s = Sandbox::new();
    let mut legacy = s.base.clone();
    legacy.as_object_mut().unwrap().remove("hostEventCursor");
    assert!(s.publish("legacy", &legacy).unwrap_err().contains("迁移"));
    assert_eq!(s.store.head().unwrap(), 0);
    let db = s.store.connection().unwrap();
    db.execute(
        "INSERT INTO host_checkpoint(id,cursor,snapshot,created_at) VALUES(1,0,?1,1)",
        [s.base.to_string()],
    )
    .unwrap();
    s.publish("one", &s.base).unwrap();
    db.execute("DELETE FROM host_session_creations", [])
        .unwrap();
    let before = fs::read(&s.file).unwrap();
    for _ in 0..3 {
        assert!(host_snapshot::load(&s.file, &s.store).is_err());
    }
    assert_eq!(fs::read(&s.file).unwrap(), before);
    assert_eq!(
        fs::read_dir(&s.root)
            .unwrap()
            .flatten()
            .filter(|v| v.file_name().to_string_lossy().contains("recovery-"))
            .count(),
        0
    );
}

#[cfg(feature = "desktop")]
#[test]
fn management_receipt_and_delta_survive_reopen_without_replaying_the_write() {
    use crate::personal_tools::{edit_on, Edit};
    let fixture = Sandbox::new();
    let request = json!({"module":"projects","tool":"project_create","arguments":{"id":"p"}});
    let hash = fingerprint(&request);
    let value = json!({"id":"p","name":"验收","revision":1});
    let (result, events) = edit_on(&fixture.store,&fixture.file,"original","command",&hash, |_, _| {
        Ok((Edit::Change(Change { collection:Collection::Workspaces,id:"p".into(),value:value.clone() }),value.clone()))
    }).unwrap();
    assert_eq!(result, value);
    assert_eq!(events.len(), 1);
    let reopen = HostStore::open(&fixture.root.join("host")).unwrap();
    let (previous,replayed) = edit_on(&reopen,&fixture.file,"original","command",&hash,|_,_|{
        panic!("committed write must return its durable result")
    }).unwrap();
    assert_eq!(previous,value);
    assert!(replayed.is_empty());
    assert!(crate::personal_tools::receipt(&reopen,"command",&json!({"other":true})).is_err());
    assert!(host_snapshot::save(&fixture.file,&reopen,&mut fixture.base.clone()).is_err());
    let snapshot = host_snapshot::load_compact(&fixture.file,&reopen).unwrap();
    assert_eq!(snapshot["workspaces"][0],value);
    assert_eq!(snapshot["sessions"][0]["messages"],fixture.base["sessions"][0]["messages"]);
    assert_eq!(snapshot["hostEventCursor"],0);
}
