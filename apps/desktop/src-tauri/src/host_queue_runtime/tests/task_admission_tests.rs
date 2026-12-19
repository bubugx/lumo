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
fn shared_directory_waits_for_the_real_terminal_receipt_then_claims_immediately() {
    let f = Fixture::new();
    task(&f.store, "first", "first-session", &f.root);
    task(&f.store, "second", "second-session", &f.root);
    assert!(matches!(
        claim_next(&f.store, "first-session").unwrap(),
        Step::Launch(..)
    ));
    assert!(matches!(
        claim_next(&f.store, "second-session").unwrap(),
        Step::Wait
    ));
    f.store
        .claim("run-first", "first-session", "agent.run", &json!({}))
        .unwrap();
    f.store
        .transition("run-first", "running", &Value::Null)
        .unwrap();
    f.store
        .transition("run-first", "succeeded", &json!({"status":"completed"}))
        .unwrap();
    // An unrelated admission must not release the directory while the worker finalizes.
    let other = Fixture::new();
    task(&f.store, "third", "third-session", &other.root);
    assert!(matches!(
        claim_next(&f.store, "third-session").unwrap(),
        Step::Launch(..)
    ));
    let mut direct = spec("direct").request;
    direct.cwd = f.root.to_string_lossy().into_owned();
    assert!(crate::task_inbox::admission::reserve(&f.store, &direct).is_err());
    finish(&f.store, "third", outcome("succeeded", "done")).unwrap();
    finish(&f.store, "first", outcome("succeeded", "done")).unwrap();
    assert!(matches!(
        claim_next(&f.store, "second-session").unwrap(),
        Step::Launch(..)
    ));
    finish(&f.store, "second", outcome("succeeded", "done")).unwrap();
    assert!(matches!(
        claim_next(&f.store, "second-session").unwrap(),
        Step::Idle
    ));
}

#[test]
fn concurrent_claims_respect_directory_reservations_and_the_computer_capacity() {
    for (shared_directory, concurrency, expected) in
        [(true, 2, 1), (true, 1, 1), (false, 1, 1), (false, 2, 2)]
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
                    _ => panic!("expected one launch and one waiter"),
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
fn launch_rejection_without_an_agent_receipt_releases_the_reservation_and_preserves_work() {
    let f = Fixture::new();
    task(&f.store, "first", "s", &f.root);
    task(&f.store, "second", "other", &f.root);
    claimed(&f.store);
    assert!(f.store.get("run-first").unwrap().is_none());
    let records =
        fail_worker(&f.store, "s", "launch|rejected PRIVATE_TOKEN /private/path").unwrap();
    assert!(running(&f.store, Some("s")).unwrap().is_empty());
    let leases: i64 = f
        .store
        .connection()
        .unwrap()
        .query_row(
            "SELECT COUNT(*) FROM task_directory_leases WHERE run_id='run-first'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(
        leases, 0,
        "an unlaunched run must not retain a 60-second directory hold"
    );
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
fn failed_worker_keeps_a_directory_lease_until_the_actual_agent_receipt_is_terminal() {
    let f = Fixture::new();
    task(&f.store, "first", "s", &f.root);
    task(&f.store, "second", "other", &f.root);
    claimed(&f.store);
    f.store
        .claim("run-first", "s", "agent.run", &json!({}))
        .unwrap();
    f.store
        .transition("run-first", "running", &Value::Null)
        .unwrap();
    fail_worker(&f.store, "s", "launch|stop has not been confirmed").unwrap();
    let leases: i64 = f
        .store
        .connection()
        .unwrap()
        .query_row(
            "SELECT COUNT(*) FROM task_directory_leases WHERE run_id='run-first'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(leases, 1);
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
fn retrying_failure_cleanup_releases_an_already_interrupted_unlaunched_lease() {
    let f = Fixture::new();
    task(&f.store, "first", "s", &f.root);
    task(&f.store, "second", "other", &f.root);
    claimed(&f.store);
    finish(&f.store, "first", outcome("interrupted", "")).unwrap();
    assert!(matches!(claim_next(&f.store, "other").unwrap(), Step::Wait));
    fail_worker(
        &f.store,
        "s",
        "launch|retry after interrupted intent committed",
    )
    .unwrap();
    assert!(matches!(
        claim_next(&f.store, "other").unwrap(),
        Step::Launch(..)
    ));
}
