use super::*;
use crate::checkpoints::tests::Repo;

fn request(r: &Repo, session: &str, resume: Option<&str>) -> RunRequest {
    serde_json::from_value(json!({"runId":uuid::Uuid::new_v4().to_string(),"sessionId":session,
        "cwd":r.project,"prompt":"task","resumeId":resume,
        "agent":{"id":"codex","name":"Codex","command":"node","args":[],"protocol":"codex","env":{}}})).unwrap()
}
fn lease(r: &Repo, store: &HostStore, request: &RunRequest) -> Lease {
    store
        .claim(
            &request.run_id,
            &request.session_id,
            "agent.run",
            &json!({}),
        )
        .unwrap();
    registered_run(
        store,
        r.project.to_str().unwrap(),
        &request.run_id,
        &request.session_id,
    )
    .unwrap()
    .unwrap()
}
fn locked(r: &Repo, store: &HostStore, id: &str) -> Exclusive {
    let lock = exclusive(
        r.project.to_str().unwrap(),
        r.project.join(".git").to_str().unwrap(),
    )
    .unwrap();
    lock.begin_restore(store, id).unwrap();
    lock.restore_state(store, id, "files-applied", false)
        .unwrap();
    lock
}

#[test]
fn legacy_contexts_are_admitted_only_before_restore_and_current_fresh_bindings_are_durable() {
    let r = Repo::new();
    r.baseline();
    let legacy = request(&r, "old", Some("legacy-thread"));
    let first = lease(&r, &r.store, &legacy);
    let old = admit(Some(&first), &r.store, &legacy).unwrap().unwrap();
    assert_eq!(old.stamp().epoch, 0);
    old.bind("legacy-thread").unwrap();
    assert!(old.bind("different").is_err());
    assert!(old.bind_fresh("legacy-thread").is_err());
    old.bind_fresh("fresh-replay").unwrap();
    assert!(old.bind_fresh("fresh-replay").is_err());
    first.complete().unwrap();
    let branch = request(&r, "branch", Some("verified-fork"));
    let lock = locked(&r, &r.store, "restore");
    let stamp = lock
        .advance_native(&r.store, "restore", &branch, "branch", "verified-fork")
        .unwrap();
    assert_eq!(stamp.epoch, 1);
    assert_eq!(
        lock.advance_native(&r.store, "restore", &branch, "branch", "verified-fork")
            .unwrap(),
        stamp
    );
    assert!(lock
        .advance_native(&r.store, "restore", &branch, "branch", "other-fork")
        .is_err());
    assert!(old.bind("legacy-thread").is_err());
    assert!(old.bind_fresh("after-restore").is_err());
    lock.restore_state(&r.store, "restore", "compensated", true)
        .unwrap();
    drop(lock);
    for native in ["legacy-thread", "previously-unknown"] {
        let req = request(&r, "old", Some(native));
        let active = lease(&r, &r.store, &req);
        assert!(admit(Some(&active), &r.store, &req)
            .err()
            .unwrap()
            .contains("已失效"));
        drop(active);
    }
    let active = lease(&r, &r.store, &branch);
    let fork = admit(Some(&active), &r.store, &branch).unwrap().unwrap();
    fork.bind("verified-fork").unwrap();
    active.complete().unwrap();
    let fresh = request(&r, "old", None);
    let active = lease(&r, &r.store, &fresh);
    let guard = admit(Some(&active), &r.store, &fresh).unwrap().unwrap();
    assert!(guard.bind_fresh("unexpected").is_err());
    assert!(
        guard.bind("legacy-thread").is_err(),
        "fresh start cannot relabel a stale native ID"
    );
    guard.bind("new-thread").unwrap();
    active.complete().unwrap();
    let reopened = HostStore::open(r.store.identity().parent().unwrap()).unwrap();
    let next = request(&r, "old", Some("new-thread"));
    let active = lease(&r, &reopened, &next);
    admit(Some(&active), &reopened, &next)
        .unwrap()
        .unwrap()
        .bind("new-thread")
        .unwrap();
    active.complete().unwrap();
}

#[test]
fn epoch_and_binding_are_isolated_by_worktree_host_provider_account_and_session() {
    let r = Repo::new();
    r.baseline();
    let branch = request(&r, "branch", Some("verified"));
    let lock = locked(&r, &r.store, "isolation");
    lock.advance_native(&r.store, "isolation", &branch, "branch", "verified")
        .unwrap();
    lock.restore_state(&r.store, "isolation", "compensated", true)
        .unwrap();
    drop(lock);
    let other = HostStore::open(&r.dir.join("other-host")).unwrap();
    crate::checkpoints::schema(&other).unwrap();
    for (kind, store) in [
        ("host", &other),
        ("session", &r.store),
        ("provider", &r.store),
        ("account", &r.store),
    ] {
        let mut changed = branch.clone();
        changed.run_id = uuid::Uuid::new_v4().to_string();
        match kind {
            "session" => changed.session_id = "other-session".into(),
            "provider" => changed.agent.protocol = "claude".into(),
            "account" => changed.agent.instance_id = Some(uuid::Uuid::new_v4().to_string()),
            _ => (),
        }
        let active = lease(&r, store, &changed);
        assert!(
            admit(Some(&active), store, &changed).is_err(),
            "{kind} borrowed fork authorization"
        );
        drop(active);
    }
    let linked = r.dir.join("linked");
    r.git(&["worktree", "add", "-b", "linked", linked.to_str().unwrap()]);
    let mut req = request(&r, "separate", Some("legacy-linked"));
    req.cwd = linked.to_string_lossy().into();
    r.store
        .claim(&req.run_id, &req.session_id, "agent.run", &json!({}))
        .unwrap();
    let active = registered_run(&r.store, &req.cwd, &req.run_id, &req.session_id)
        .unwrap()
        .unwrap();
    let guard = admit(Some(&active), &r.store, &req).unwrap().unwrap();
    assert_eq!(guard.stamp().epoch, 0);
    guard.bind("legacy-linked").unwrap();
    active.complete().unwrap();
    cleanup_test_scope(&req.cwd);
}

#[test]
fn active_task_blocks_epoch_changes_and_a_durable_barrier_blocks_admission() {
    let r = Repo::new();
    r.baseline();
    let req = request(&r, "task", None);
    let active = lease(&r, &r.store, &req);
    let guard = admit(Some(&active), &r.store, &req).unwrap().unwrap();
    assert!(exclusive(
        r.project.to_str().unwrap(),
        r.project.join(".git").to_str().unwrap()
    )
    .is_err());
    guard.bind("live").unwrap();
    active.complete().unwrap();
    let lock = locked(&r, &r.store, "protected");
    lock.advance_native(&r.store, "protected", &req, "new-session", "fork")
        .unwrap();
    drop(lock);
    let req = request(&r, "blocked", None);
    r.store
        .claim(&req.run_id, &req.session_id, "agent.run", &json!({}))
        .unwrap();
    assert!(registered_run(&r.store, &req.cwd, &req.run_id, &req.session_id).is_err());
    assert!(guard.bind("live").is_err());
}

#[test]
fn missing_epoch_metadata_cannot_reset_a_used_ledger_to_legacy_admission() {
    let r = Repo::new();
    r.baseline();
    let req = request(&r, "registered", None);
    let active = lease(&r, &r.store, &req);
    let guard = admit(Some(&active), &r.store, &req).unwrap().unwrap();
    let mut wrong = req.clone();
    wrong.run_id = uuid::Uuid::new_v4().to_string();
    assert!(admit(Some(&active), &r.store, &wrong)
        .err()
        .unwrap()
        .contains("不属于"));
    guard.bind("registered-native").unwrap();
    active.complete().unwrap();
    let scope = discover(&req.cwd).unwrap().unwrap();
    let lock = platform::Lock::open(scope).unwrap();
    lock.db()
        .unwrap()
        .execute("DELETE FROM native_epoch", [])
        .unwrap();
    assert!(
        lock.db().is_err(),
        "damaged native metadata reopened in legacy mode"
    );
    assert!(guard.bind("registered-native").is_err());
}

#[test]
fn affected_sessions_include_unused_directory_projects_and_history_but_not_linked_worktrees() {
    let r = Repo::new();
    r.baseline();
    let req = request(&r, "historical", None);
    lease(&r, &r.store, &req).complete().unwrap();
    let nested = r.project.join("sub");
    fs::create_dir(&nested).unwrap();
    let linked = r.dir.join("linked");
    r.git(&["worktree", "add", "-b", "linked", linked.to_str().unwrap()]);
    let snapshot = json!({"workspaces":[{"id":"project","path":r.project},{"id":"linked","path":linked}],
        "sessions":[{"id":"project-only","workspaceId":"project"},{"id":"directory","directory":nested},
            {"id":"historical"},{"id":"linked","workspaceId":"linked"},{"id":"unrelated","directory":r.dir}]});
    let lock = locked(&r, &r.store, "affected");
    assert_eq!(
        lock.affected_sessions(&r.store, &snapshot).unwrap(),
        vec!["project-only", "directory", "historical"]
    );
    lock.restore_state(&r.store, "affected", "compensated", true)
        .unwrap();
    drop(lock);
    cleanup_test_scope(linked.to_str().unwrap());
}

#[test]
#[ignore = "child-process durable native-context test"]
fn native_context_child_exit() {
    let cwd = std::env::var("LUMO_NATIVE_CONTEXT_CWD").unwrap();
    let root = std::env::var("LUMO_NATIVE_CONTEXT_STORE").unwrap();
    let store = HostStore::open(Path::new(&root)).unwrap();
    let req:RunRequest=serde_json::from_value(json!({"runId":"child","sessionId":"branch","cwd":cwd,"prompt":"task",
        "agent":{"id":"codex","name":"Codex","command":"node","args":[],"protocol":"codex","env":{}}})).unwrap();
    let scope = discover(&cwd).unwrap().unwrap();
    let lock = exclusive(&cwd, scope.git.to_str().unwrap()).unwrap();
    lock.begin_restore(&store, "crash").unwrap();
    lock.restore_state(&store, "crash", "files-applied", false)
        .unwrap();
    lock.advance_native(&store, "crash", &req, "branch", "fork-after-crash")
        .unwrap();
    std::process::exit(79);
}

#[test]
fn independent_process_exit_after_epoch_commit_keeps_barrier_and_retry_is_idempotent() {
    let r = Repo::new();
    r.baseline();
    let status = std::process::Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "checkpoints::activity::native::tests::native_context_child_exit",
            "--ignored",
            "--nocapture",
        ])
        .env("LUMO_NATIVE_CONTEXT_CWD", &r.project)
        .env(
            "LUMO_NATIVE_CONTEXT_STORE",
            r.store.identity().parent().unwrap(),
        )
        .status()
        .unwrap();
    assert_eq!(status.code(), Some(79));
    let req = request(&r, "branch", Some("fork-after-crash"));
    r.store
        .claim(&req.run_id, &req.session_id, "agent.run", &json!({}))
        .unwrap();
    assert!(registered_run(&r.store, &req.cwd, &req.run_id, &req.session_id).is_err());
    let lock = locked(&r, &r.store, "crash");
    assert_eq!(
        lock.advance_native(&r.store, "crash", &req, "branch", "fork-after-crash")
            .unwrap()
            .epoch,
        1
    );
    lock.restore_state(&r.store, "crash", "compensated", true)
        .unwrap();
    drop(lock);
    let next = request(&r, "branch", Some("fork-after-crash"));
    let active = lease(&r, &r.store, &next);
    admit(Some(&active), &r.store, &next)
        .unwrap()
        .unwrap()
        .bind("fork-after-crash")
        .unwrap();
    active.complete().unwrap();
}
