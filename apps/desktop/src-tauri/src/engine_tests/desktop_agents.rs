use super::*;

#[cfg(unix)]
#[path = "desktop_agents/cline_paths.rs"]
mod cline_paths;


#[cfg(unix)]
#[tokio::test]
async fn cline_saved_provider_catalogs_and_selected_model_credentials_stay_together() {
    use std::os::unix::fs::PermissionsExt;
    let temp =
        crate::data_paths::scratch(&format!("cline-routing-{}", uuid::Uuid::new_v4())).unwrap();
    let command = temp.path().join("cline");
    let fixture =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/cline-providers.py");
    std::fs::copy(fixture, &command).unwrap();
    std::fs::set_permissions(&command, std::fs::Permissions::from_mode(0o755)).unwrap();
    let file = temp.path().join("providers.json");
    let saved = json!({"version":1,"providers":{
        "gemini":{"settings":{"apiKey":"gemini-fixture-key"},"updatedAt":"2026-12-26T04:35:46Z"},
        "deepseek":{"settings":{"apiKey":"deepseek-fixture-key"},"updatedAt":"2026-12-26T05:25:36Z"}
    }})
    .to_string();
    std::fs::write(&file, &saved).unwrap();
    let agent: Agent = serde_json::from_value(json!({"id":"cline","name":"Cline","protocol":"acp",
        "command":command,"args":["--acp"],"env":{"CLINE_PROVIDER_SETTINGS_PATH":file}}))
    .unwrap();
    let path = std::env::var("PATH").unwrap();
    let items = discover_models(
        agent.clone(),
        temp.path().to_str().unwrap().into(),
        path.clone(),
        None,
        None,
    )
    .await
    .unwrap();
    assert_eq!(items.len(), 2);
    assert!(items
        .iter()
        .any(|model| model["id"] == "cline/deepseek/shared-model" && model["isDefault"] == true));
    assert!(items
        .iter()
        .any(|model| model["id"] == "cline/gemini/shared-model" && model["isDefault"] == false));
    for provider in ["deepseek", "gemini"] {
        let request: RunRequest = serde_json::from_value(json!({
            "runId":uuid::Uuid::new_v4().to_string(),"sessionId":"cline-routing","agent":agent,
            "cwd":temp.path(),"prompt":"fixture","nativeModel":format!("cline/{provider}/shared-model")
        })).unwrap();
        let (tx, rx) = mpsc::unbounded_channel();
        let p = launch_with_sink(
            request,
            None,
            path.clone(),
            Arc::new(move |e| {
                let _ = tx.send(e);
            }),
        )
        .await
        .unwrap();
        execute(p.clone()).await.unwrap();
        let events = collect(&p, rx, false).await;
        assert_eq!(events.last().unwrap().data["status"], "completed");
        let output = serde_json::to_string(&events).unwrap();
        assert!(output.contains(&format!("PROVIDER={provider}")));
        assert!(
            !output.contains("fixture-key"),
            "borrowed keys must be redacted"
        );
        assert!(!serde_json::to_string(&p.request)
            .unwrap()
            .contains("fixture-key"));
        p.stop_probe().await;
    }
    let legacy: RunRequest = serde_json::from_value(json!({
        "runId":"legacy-model","sessionId":"cline-routing","agent":agent,
        "cwd":temp.path(),"prompt":"must not be dispatched","nativeModel":"shared-model"
    }))
    .unwrap();
    let p = launch_with_sink(legacy, None, path, Arc::new(|_| {}))
        .await
        .unwrap();
    assert!(execute(p.clone())
        .await
        .unwrap_err()
        .contains("重新选择带供应商名称的模型"));
    p.stop_probe().await;
    assert_eq!(std::fs::read_to_string(file).unwrap(), saved);
}


#[cfg(target_os = "macos")]
#[tokio::test]
#[ignore = "requires Cline with saved Gemini and DeepSeek providers; no model inference"]
async fn installed_cline_discovers_deepseek_alongside_the_previous_provider() {
    let temp =
        crate::data_paths::scratch(&format!("cline-catalog-{}", uuid::Uuid::new_v4())).unwrap();
    let mut agent: Agent = serde_json::from_value(
        json!({"id":"cline","name":"Cline","protocol":"acp","command":"cline","args":["--acp"]}),
    )
    .unwrap();
    let path = crate::prepare_agent_launch(&mut agent, &crate::shell_path())
        .await
        .unwrap();
    let items = discover_models(
        agent,
        temp.path().to_str().unwrap().into(),
        path,
        None,
        None,
    )
    .await
    .unwrap();
    assert!(items.iter().any(|model| model["id"]
        .as_str()
        .is_some_and(|id| id.starts_with("cline/deepseek/"))));
    assert!(items.iter().any(|model| model["id"]
        .as_str()
        .is_some_and(|id| id.starts_with("cline/gemini/"))));
    eprintln!("Discovered {} provider-qualified Cline models", items.len());
}

/// Explicit opt-in: uses the vendor's own saved login and makes two small model requests.
#[cfg(target_os = "macos")]
#[tokio::test]
#[ignore = "requires an installed desktop Agent and a working native model account"]
async fn installed_cline_conversation_and_restart_use_the_production_launcher() {
    let id = "cline".to_string();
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
