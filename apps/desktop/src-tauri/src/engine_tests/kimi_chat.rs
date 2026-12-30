use super::*;


#[tokio::test]
async fn kimi_skips_optional_mcp_on_new_and_restored_sessions() {
    let temp =
        crate::data_paths::scratch(&format!("kimi-optional-mcp-{}", uuid::Uuid::new_v4())).unwrap();
    let fixture = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/agent.py");
    for resume in [None, Some("existing-kimi-session")] {
        let request: RunRequest = serde_json::from_value(json!({
            "runId":uuid::Uuid::new_v4().to_string(),"sessionId":"kimi-optional-mcp", "cwd":temp.path(),
            "prompt":"123", "resumeId":resume,
            "agent":{"id":"kimi","name":"Kimi","protocol":"acp","command":if cfg!(windows) {"python"} else {"python3"}, "args":[fixture,"acp","mcp-unsupported"]},
            "mcpServers":[
                {"name":"lumo_memory","command":std::env::current_exe().unwrap(),"args":["--memory-mcp"]},
                {"name":"external_stdio","command":"python3","args":[]},
                {"name":"external_http","type":"http","url":"http://127.0.0.1:1/mcp"}
            ]
        })).unwrap();
        let (tx, rx) = mpsc::unbounded_channel();
        let process = launch_with_sink(
            request,
            None,
            std::env::var("PATH").unwrap(),
            Arc::new(move |event| {
                let _ = tx.send(event);
            }),
        )
        .await
        .unwrap();
        assert!(process
            .request
            .mcp_servers
            .iter()
            .any(|server| server["name"] == "lumo_tools"));
        let outcome = execute(process.clone()).await;
        if let Err(error) = &outcome {
            process.finish(json!({"status":"error","error":error}));
        }
        let events = collect(&process, rx, true).await;
        process.stop_probe().await;
        assert!(outcome.is_ok(), "{outcome:?}");
        assert_eq!(events.last().unwrap().data["status"], "completed");
        assert!(events.iter().any(|event| event.kind == "text"));
        let notices = events
            .iter()
            .filter(|event| event.kind == "notice")
            .filter_map(|event| event.data["message"].as_str())
            .collect::<Vec<_>>()
            .join("\n");
        for name in ["lumo_tools", "external_stdio", "external_http"] {
            assert!(notices.contains(name), "{notices}");
        }
        assert!(notices.contains("切换到 Kimi Code"), "{notices}");
        if let Some(id) = resume {
            assert_eq!(*process.thread.lock().await, id);
        }
    }
}

/// Explicit opt-in: uses the vendor's own saved login and makes two small model requests.
#[cfg(target_os = "macos")]
#[tokio::test]
#[ignore = "requires an installed desktop Agent and a working native model account"]
async fn installed_kimi_conversation_and_restart_use_the_production_launcher() {
    let id = "kimi".to_string();
    assert!(matches!(
        id.as_str(),
        "cline" | "hermes" | "kimi" | "pi-roam"
    ));
    let temp =
        crate::data_paths::scratch(&format!("desktop-live-{}", uuid::Uuid::new_v4())).unwrap();
    let mut resume = None::<String>;
    let cancel_first = std::env::var("LUMO_QA_CANCEL_FIRST").as_deref() == Ok("1");
    for turn in 0..2 {
        let mut agent: Agent = serde_json::from_value(json!({
            "id":id,"name":id,"protocol":"acp","command":id,
            "args":if id == "cline" {vec!["--acp"]}else if id == "pi-roam" {vec![]}else{vec!["acp"]}
        }))
        .unwrap();
        let path = crate::prepare_agent_launch(&mut agent, &crate::shell_path())
            .await
            .unwrap();
        if id == "kimi" {
            assert!(crate::desktop_agents::is_bridge(&agent));
            agent.args[7] = temp
                .path()
                .join("kimi-state")
                .to_string_lossy()
                .into_owned();
        }
        if id == "pi-roam" {
            assert!(crate::desktop_agents::is_bridge(&agent));
            agent.args[7] = temp
                .path()
                .join("roam-state")
                .to_string_lossy()
                .into_owned();
        }
        let prompt = if matches!(id.as_str(), "kimi" | "pi-roam") && turn == 1 && !cancel_first {
            "What test token did I ask you to remember? Reply only with the token. Do not call tools."
        } else {
            "Remember the test token LUMO_CONNECTION_OK. Reply with exactly LUMO_CONNECTION_OK. Do not call tools."
        };
        let request: RunRequest = serde_json::from_value(json!({
            "runId":uuid::Uuid::new_v4().to_string(), "sessionId":"desktop-live-qa",
            "cwd":temp.path(),"agent":agent,"resumeId":resume,"nativeModel":std::env::var("LUMO_QA_NATIVE_MODEL").ok(),
            "prompt":prompt,"reasoningEffort":if id == "kimi" {Some("low")}else{None},
            "mcpServers":if matches!(id.as_str(), "kimi" | "pi-roam") {vec![
                json!({"name":"lumo_memory","command":std::env::current_exe().unwrap(),
                    "args":["--memory-mcp",temp.path().to_str().unwrap(),"desktop-live-qa","none"]}),
                json!({"name":"desktop_qa_external","command":"python3", "args":["-c","raise SystemExit(0)"]})
            ]} else {vec![]}
        }))
        .unwrap();
        let (tx, mut rx) = mpsc::unbounded_channel();
        let p = launch_with_sink(
            request,
            None,
            path,
            Arc::new(move |e| {
                let _ = tx.send(e);
            }),
        )
        .await
        .unwrap();
        let running = p.clone();
        let driver = tokio::spawn(async move { execute(running).await });
        if cancel_first && turn == 0 {
            timeout(Duration::from_secs(30), async {
                while !p.acp_prompt_started.load(Ordering::Acquire) {
                    tokio::task::yield_now().await;
                }
            })
            .await
            .unwrap();
            tokio::time::sleep(Duration::from_millis(300)).await;
            p.stop_and_wait().await.unwrap();
            let mut done = p.done.subscribe();
            timeout(Duration::from_secs(5), done.wait_for(|done| *done))
                .await
                .unwrap()
                .unwrap();
        }
        let result = timeout(Duration::from_secs(90), driver)
            .await
            .unwrap()
            .unwrap();
        let mut text = String::new();
        let mut status = Value::Null;
        let mut notices = Vec::new();
        while let Ok(event) = rx.try_recv() {
            match event.kind.as_str() {
                "session" => resume = event.data["id"].as_str().map(str::to_owned),
                "text" => text.push_str(event.data["text"].as_str().unwrap_or_default()),
                "done" => status = event.data,
                "notice" => notices.push(
                    event.data["message"]
                        .as_str()
                        .unwrap_or_default()
                        .to_owned(),
                ),
                _ => {}
            }
        }
        p.connection.close();
        p.connection.wait_closed().await.unwrap();
        if cancel_first && turn == 0 {
            assert_eq!(status["status"], "cancelled", "{status}");
        } else {
            assert!(result.is_ok(), "turn {turn}: {result:?}");
            assert_eq!(status["status"], "completed", "turn {turn}: {status}");
            assert!(
                text.contains("LUMO_CONNECTION_OK"),
                "turn {turn}: no expected answer"
            );
        }
        assert!(resume.is_some());
        if matches!(id.as_str(), "kimi" | "pi-roam") {
            let notices = notices.join("\n");
            assert!(
                notices.contains("lumo_tools") && notices.contains("desktop_qa_external"),
                "{notices}"
            );
        }
    }
    if id == "kimi" {
        std::fs::remove_dir_all(temp.path().join("kimi-state")).unwrap();
    }
}
