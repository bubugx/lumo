use super::*;

fn task(store: &HostStore, id: &str, session: &str, path: &std::path::Path) {
    std::fs::create_dir_all(path).unwrap();
    crate::task_inbox::schema(store).unwrap();
    let proposal = serde_json::from_value(json!({
        "idempotencyKey": id, "draft":{"title":id,"instruction":"continue", "agentId":"codex"},
        "projectRequired":false,"requiredParameters":[]
    }))
    .unwrap();
    let source = serde_json::from_value(
        json!({"kind":"manual","id":"fixture","name":"Fixture","eventId":id}),
    )
    .unwrap();
    let item = crate::task_inbox::submit(store, proposal, source).unwrap();
    store.connection().unwrap().execute(
        "UPDATE task_inbox SET state='started',document=json_set(document,'$.state','started','$.sessionId',?2,'$.management.workspace',json(?3)) WHERE id=?1",
        params![item.id,session,json!({"path":path,"source":path,"kind":"project","status":"ready","outputRoot":path}).to_string()],
    ).unwrap();
    enqueue(store, id, session, path);
}

fn enqueue(store: &HostStore, id: &str, session: &str, path: &std::path::Path) {
    let mut turn = spec(id);
    turn.request.session_id = session.into();
    turn.request.cwd = path.to_string_lossy().into();
    mutate(
        store,
        &format!("enqueue-{id}"),
        session,
        Mutation::Schedule {
            message: json!({"id":id,"role":"user","blocks":[{"type":"text","text":"continue"}]}),
            spec: turn,
        },
    )
    .unwrap();
}

#[test]
fn shared_projects_launch_while_a_run_with_a_legacy_directory_lease_is_active() {
    let f = Fixture::new();
    let project = f.root.join("project");
    std::fs::create_dir_all(project.join(".git")).unwrap();
    enqueue(&f.store, "scheduled", "scheduled-session", &project);
    task(&f.store, "managed", "managed-session", &project.join("sub"));
    enqueue(&f.store, "same-session", "direct-session", &project);
    f.store
        .claim("direct-run", "direct-session", "agent.run", &json!({}))
        .unwrap();
    f.store
        .transition("direct-run", "running", &Value::Null)
        .unwrap();
    let db = f.store.connection().unwrap();
    db.execute_batch(
        "CREATE TABLE task_directory_leases(
            run_id TEXT NOT NULL,session_id TEXT NOT NULL,path TEXT NOT NULL,
            created_at INTEGER NOT NULL,PRIMARY KEY(run_id,path)
        );",
    )
    .unwrap();
    db.execute(
        "INSERT INTO task_directory_leases VALUES('direct-run','direct-session',?1,?2)",
        params![project.to_string_lossy(), now() as i64],
    )
    .unwrap();
    assert!(matches!(
        claim_next(&f.store, "scheduled-session").unwrap(),
        Step::Launch(..)
    ));
    assert!(matches!(
        claim_next(&f.store, "managed-session").unwrap(),
        Step::Launch(..)
    ));
    assert!(matches!(
        claim_next(&f.store, "direct-session").unwrap(),
        Step::Wait
    ));
}

#[test]
fn concurrent_claims_respect_computer_capacity_for_shared_and_separate_directories() {
    for (shared_directory, concurrency, expected) in
        [(true, 2, 2), (true, 1, 1), (false, 1, 1), (false, 2, 2)]
    {
        let f = Fixture::new();
        task(&f.store, "first", "first-session", &f.root.join("first"));
        task(
            &f.store,
            "second",
            "second-session",
            &f.root
                .join(if shared_directory { "first" } else { "second" }),
        );
        f.store.connection().unwrap().execute("INSERT INTO task_automation_settings VALUES(1,0,?1)", [json!({"revision":0,"enabled":true,"concurrency":concurrency,"rules":"","notificationChannelIds":[],"columns":[],"retentionDays":null}).to_string()]).unwrap();
        let barrier = Arc::new(std::sync::Barrier::new(2));
        let workers = ["first-session", "second-session"].map(|session| {
            let store = f.store.clone();
            let barrier = barrier.clone();
            std::thread::spawn(move || {
                barrier.wait();
                match claim_next(&store, session).unwrap() {
                    Step::Launch(..) => true,
                    Step::Wait => false,
                    _ => panic!("expected a launch or a capacity wait"),
                }
            })
        });
        let launched = workers
            .into_iter()
            .map(|worker| worker.join().unwrap())
            .filter(|launched| *launched)
            .count();
        assert_eq!(launched, expected);
        let active: i64 = f
            .store
            .connection()
            .unwrap()
            .query_row(
                "SELECT COUNT(*) FROM host_queue_jobs WHERE state='running'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(active, expected as i64);
    }
}

#[test]
fn launch_rejection_without_an_agent_receipt_releases_the_slot_and_preserves_work() {
    let f = Fixture::new();
    task(&f.store, "first", "s", &f.root);
    task(&f.store, "second", "other", &f.root);
    claimed(&f.store);
    assert!(f.store.get("run-first").unwrap().is_none());
    let records =
        fail_worker(&f.store, "s", "launch|rejected PRIVATE_TOKEN /private/path").unwrap();
    assert!(running(&f.store, Some("s")).unwrap().is_empty());
    assert_eq!(
        records.last().unwrap().data["diagnostic"]["stage"],
        "launch"
    );
    assert!(!serde_json::to_string(&records)
        .unwrap()
        .contains("PRIVATE_TOKEN"));
    assert!(matches!(
        claim_next(&f.store, "s").unwrap(),
        Step::Paused(_)
    ));
    assert!(matches!(
        claim_next(&f.store, "other").unwrap(),
        Step::Launch(..)
    ));
    let mut db = f.store.connection().unwrap();
    let tx = db.transaction().unwrap();
    let saved = entry_query(&tx, "first").unwrap().unwrap();
    assert_eq!(saved.status, "interrupted");
    assert_eq!(saved.message["blocks"][0]["text"], "continue");
}

#[test]
fn failed_worker_keeps_a_capacity_slot_until_the_actual_agent_receipt_is_terminal() {
    let f = Fixture::new();
    task(&f.store, "first", "s", &f.root);
    task(&f.store, "second", "other", &f.root);
    f.store.connection().unwrap().execute(
        "INSERT INTO task_automation_settings VALUES(1,0,?1)",
        [json!({"revision":0,"enabled":true,"concurrency":1,"rules":"","notificationChannelIds":[],"columns":[],"retentionDays":null}).to_string()],
    ).unwrap();
    claimed(&f.store);
    f.store
        .claim("run-first", "s", "agent.run", &json!({}))
        .unwrap();
    f.store
        .transition("run-first", "running", &Value::Null)
        .unwrap();
    fail_worker(&f.store, "s", "launch|stop has not been confirmed").unwrap();
    assert!(matches!(claim_next(&f.store, "other").unwrap(), Step::Wait));
    f.store
        .transition("run-first", "failed", &json!({"status":"error"}))
        .unwrap();
    assert!(matches!(
        claim_next(&f.store, "other").unwrap(),
        Step::Launch(..)
    ));
}

#[test]
fn an_already_interrupted_unlaunched_job_leaves_other_sessions_available() {
    let f = Fixture::new();
    task(&f.store, "first", "s", &f.root);
    task(&f.store, "second", "other", &f.root);
    claimed(&f.store);
    finish(&f.store, "first", outcome("interrupted", "")).unwrap();
    assert!(matches!(
        claim_next(&f.store, "other").unwrap(),
        Step::Launch(..)
    ));
}
