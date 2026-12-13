use super::*;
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
            permission_mode: "ask".into(),
            parameters: BTreeMap::new(),
        },
        project_required: true,
        required_parameters: vec![],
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
