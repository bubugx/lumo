use super::*;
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
