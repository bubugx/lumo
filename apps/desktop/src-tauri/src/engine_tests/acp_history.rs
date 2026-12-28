use super::*;

#[tokio::test]
async fn stopping_acp_cancels_the_daemon_work_before_terminating_its_viewer() {
    let temp = crate::data_paths::scratch(&format!("acp-owner-{}", uuid::Uuid::new_v4())).unwrap();
    let state = temp.path().join("owner-state");
    let fixture = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/agent.py");
    let request: RunRequest = serde_json::from_value(json!({
        "runId":"acp-owner-cancel","sessionId":"owner-cancel","cwd":temp.path(),"prompt":"wait for stop",
        "agent":{"id":"hermes","name":"Hermes","protocol":"acp","command":if cfg!(windows) {"python"} else {"python3"},
            "args":[fixture,"acp","acp-owner-cancel"],"env":{"LUMO_QA_OWNER_STATE":state}}
    })).unwrap();
    let (tx, mut events) = mpsc::unbounded_channel();
    let p = launch_with_sink(
        request,
        None,
        std::env::var("PATH").unwrap(),
        Arc::new(move |event| { let _ = tx.send(event); }),
    )
    .await
    .unwrap();
    let running = p.clone();
    let driver = tokio::spawn(async move {
        if let Err(error) = execute(running.clone()).await {
            running.finish(json!({"status":"error","error":error}));
        }
    });
    timeout(Duration::from_secs(5), async {
        while std::fs::read_to_string(&state).ok().as_deref() != Some("busy") {
            tokio::select! {
                event = events.recv() => {
                    let event = event.expect("ACP fixture event stream closed before startup");
                    assert_ne!(event.kind, "done", "ACP fixture exited before becoming busy: {:?}", event.data);
                }
                _ = tokio::time::sleep(Duration::from_millis(10)) => {}
            }
        }
    })
    .await
    .unwrap();
    p.stop_and_wait().await.unwrap();
    driver.await.unwrap();
    assert_eq!(
        std::fs::read_to_string(state).unwrap(),
        "idle",
        "the shared owner must not leave the next turn session_busy"
    );
}
#[tokio::test]
async fn acp_restoration_replay_never_becomes_new_output_and_real_repeated_text_survives() {
    let root = std::env::temp_dir().join(format!("lumo-acp-history-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&root).unwrap();
    let fixture = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../tests/fixtures/acp-history-peer.mjs");
    for index in 0..4 {
        let request:RunRequest=serde_json::from_value(json!({"runId":format!("turn-{index}"),"sessionId":"lumo-history-switch","cwd":root,"prompt":format!("最新请求 {index}"),"resumeId":if index==0 {Value::Null}else{json!("history-thread")},"permissionMode":"ask","agent":{"id":"history-fixture","name":"ACP fixture","protocol":"acp","command":"node","args":[fixture],"env":{}}})).unwrap();
        let (tx, rx) = mpsc::unbounded_channel();
        let p = launch_with_sink(
            request,
            None,
            std::env::var("PATH").unwrap(),
            Arc::new(move |e| {
                let _ = tx.send(e);
            }),
        )
        .await
        .unwrap();
        execute(p.clone()).await.unwrap();
        let events = collect(&p, rx, true).await;
        assert_eq!(events.last().unwrap().data["status"], "completed");
        let all = serde_json::to_string(&events).unwrap();
        assert!(
            !all.contains("OLD_REPLAY"),
            "history leaked into turn {index}: {all}"
        );
        assert!(!all.contains("WRONG_SESSION"));
        assert_eq!(
            events
                .iter()
                .filter(|e| e.kind == "text" && e.data["text"] == "CURRENT_REPLY")
                .count(),
            2,
            "legitimate repeated chunks were removed"
        );
        assert!(all.contains("CURRENT_THOUGHT") && all.contains("CURRENT_TOOL"));
        assert!(
            events.iter().any(|e| e.kind == "commands"),
            "initialization commands were lost"
        );
    }
    let _ = std::fs::remove_dir_all(root);
}

#[tokio::test]
async fn acp_resumes_without_replaying_when_only_resume_is_advertised() {
    let root = std::env::temp_dir().join(format!("lumo-acp-resume-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&root).unwrap();
    let fixture = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../tests/fixtures/acp-history-peer.mjs");
    let request: RunRequest = serde_json::from_value(json!({
        "runId":"resume-turn", "sessionId":"lumo-resume", "cwd":root,
        "prompt":"follow up", "resumeId":"history-thread", "permissionMode":"ask",
        "agent":{"id":"resume-fixture","name":"ACP fixture","protocol":"acp",
                 "command":"node","args":[fixture,"resume-only",root],"env":{}}
    }))
    .unwrap();
    let (tx, rx) = mpsc::unbounded_channel();
    let p = launch_with_sink(
        request,
        None,
        std::env::var("PATH").unwrap(),
        Arc::new(move |e| {
            let _ = tx.send(e);
        }),
    )
    .await
    .unwrap();
    execute(p.clone()).await.unwrap();
    let events = collect(&p, rx, true).await;
    assert_eq!(events.last().unwrap().data["status"], "completed");
    assert!(events
        .iter()
        .any(|e| e.kind == "session" && e.data["id"] == "history-thread"));
    assert!(events
        .iter()
        .any(|e| e.kind == "text" && e.data["text"] == "CURRENT_REPLY"));
    drop(p);
    let _ = std::fs::remove_dir_all(root);
}
