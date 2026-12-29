use super::*;

#[tokio::test(flavor = "current_thread")]
async fn accepted_team_task_continues_automatically_without_allowing_manual_rework() {
    use std::sync::Arc;
    use tauri::Manager;

    // Tauri's event loop and runtime are process-wide. Keep them out of
    // the process running the other tests, even with --test-threads=1.
    const CHILD: &str = "LUMO_TEST_TEAM_CONTINUATION_CHILD";
    if std::env::var_os(CHILD).is_none() {
        let name = module_path!().split_once("::").unwrap().1;
        let mut child = tokio::process::Command::new(std::env::current_exe().unwrap());
        child.env(CHILD, "1").arg("--exact").arg(format!(
            "{name}::accepted_team_task_continues_automatically_without_allowing_manual_rework"
        ));
        let result = crate::cli_process::output(&mut child, std::time::Duration::from_secs(45))
            .await
            .unwrap();
        let stdout = String::from_utf8_lossy(&result.stdout);
        assert!(
            result.status.success() && stdout.contains("1 passed"),
            "{stdout} {}",
            String::from_utf8_lossy(&result.stderr)
        );
        return;
    }

    let (dir, store) = store();
    let file = launch_fixture(&dir);
    business_queue(&store, true);
    let ready = submit(&store, business_proposal("team-continuation"), source()).unwrap();
    let db = store.connection().unwrap();
    db.execute(
        "INSERT OR REPLACE INTO host_meta(key,value) VALUES('team_collaboration_enabled',1)",
        [],
    )
    .unwrap();
    db.execute("INSERT INTO team_collaboration_bindings(task_id,local_id,mode) VALUES('shared',?1,'execution')", [&ready.id]).unwrap();
    let project = |assignee: &str, stage: &str| {
        let snapshot = json!({"teams":[{"id":"example"}],"memberId":"me","tasks":[
            {"teamId":"example","id":"shared","assignee":assignee,"stage":stage}
        ]});
        db.execute(
            "INSERT OR REPLACE INTO team_collaboration_cache(id,document,synced_at) VALUES(1,?1,1)",
            [snapshot.to_string()],
        )
        .unwrap();
    };
    project("me", "ready");
    let (started, _) = dispatch::start_with_mode(
        &store,
        &file,
        &ready.id,
        ready.revision,
        ready.draft.clone(),
        |_| unreachable!(),
        true,
    )
    .unwrap();
    complete_queue(&store, &started);
    db.execute("INSERT INTO host_commands(command_id,session_id,kind,fingerprint,status,created_at,updated_at) VALUES(?1,?2,'agent.run','fixture','succeeded',1,1)", params![started.run_id, started.session_id]).unwrap();
    db.execute("INSERT INTO host_events(command_id,session_id,kind,data,at) VALUES(?1,?2,'agent.text',?3,1)", params![started.run_id, started.session_id, json!({"text":"First step done.\n<lumo-task>continue</lumo-task>"}).to_string()]).unwrap();
    let review = get_on(&db, &started.id).unwrap();
    assert_eq!(review.stage.as_deref(), Some("review"));
    assert!(automation::automatic_dispatch_allowed_on(&db, &review).unwrap());
    let notice = crate::host_store::fingerprint(&json!([
        review.id,
        review.run_id,
        null,
        "交付等待验收",
        null
    ]));
    automation::reserve_notice(&store, &notice, &review.id).unwrap();
    let jobs = scheduled_job_count(&db);

    // Keep the queue worker from running between enqueue and assertions.
    tauri::async_runtime::set(tokio::runtime::Handle::current());
    let mut context = tauri::generate_context!();
    context.config_mut().app.windows.clear();
    let shell = tauri::Builder::default()
        .any_thread()
        .build(context)
        .unwrap();
    let app = shell.handle();
    app.manage(crate::Hub {
        host: store.clone(),
        installations: crate::installations::Installations::open(
            &dir.path().join("installation-tasks"),
        )
        .unwrap(),
        file,
        runs: Default::default(),
        terminals: Default::default(),
        save_lock: Default::default(),
        save_preparation: Default::default(),
        lifecycle: Default::default(),
        quota_reads: Default::default(),
        deveco_login_sessions: Default::default(),
        checkpoint_ops: Default::default(),
        path: String::new(),
    });
    app.manage(Arc::new(automation::Runtime::default()));
    app.manage(Arc::new(crate::host_execution::Runtime::default()));
    app.manage(Arc::new(crate::host_queue_runtime::Runtime::default()));

    project("me", "running");
    let command = format!("task-continue-{}", review.run_id.as_deref().unwrap());
    let mut forged = action(&review, &command, "rework");
    forged.note = Some("Not a scheduler request".into());
    assert!(task_inbox_action(app.clone(), forged).await.is_err());
    assert_eq!(scheduled_job_count(&db), jobs);
    for (owner, stage, paused) in [
        ("someone-else", "running", 0),
        ("me", "review", 0),
        ("me", "running", 1),
    ] {
        project(owner, stage);
        db.execute(
            "INSERT OR REPLACE INTO host_queue_sessions(session_id,paused) VALUES(?1,?2)",
            params![review.session_id, paused],
        )
        .unwrap();
        automation::reconcile(app).await.unwrap();
        let current = get_on(&db, &review.id).unwrap();
        assert!(
            current.management.error.is_none(),
            "{:?}",
            current.management.error
        );
        assert_eq!(current.run_id, review.run_id);
        assert_eq!(scheduled_job_count(&db), jobs);
    }
    db.execute(
        "UPDATE host_queue_sessions SET paused=0 WHERE session_id=?1",
        [&review.session_id],
    )
    .unwrap();
    automation::reconcile(app).await.unwrap();
    // No more awaits: the current-thread runtime drops any pending queue worker.
    let next = get_on(&db, &review.id).unwrap();
    assert!(
        next.management.error.is_none(),
        "{:?}",
        next.management.error
    );
    assert_eq!(next.session_id, review.session_id);
    assert_ne!(next.run_id, review.run_id);
    assert_eq!(scheduled_job_count(&db), jobs + 1);
    assert_eq!(next.reviews.iter().filter(|r| r.id == command).count(), 1);
}
