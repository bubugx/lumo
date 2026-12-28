use super::*;

#[tokio::test]
async fn kimi_code_acp_passes_mcp_and_resources_to_the_native_cli() {
    let root = crate::data_paths::scratch(&format!("kimi-code-{}", uuid::Uuid::new_v4())).unwrap();
    let command = if cfg!(windows) { "python" } else { "python3" };
    let fixture =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/kimi-code-mcp.py");
    let agent: Agent =
        serde_json::from_value(json!({"id":"kimi-code","name":"Kimi Code","protocol":"acp",
        "command":command,"args":[fixture,"acp"]}))
        .unwrap();
    let request: RunRequest = serde_json::from_value(json!({
        "runId":"kimi-code-mcp", "sessionId":"kimi-code-mcp", "cwd":root.path(), "agent":agent,
        "prompt":"probe", "mcpServers":[
            {"name":"probe","command":"node","args":["probe.mjs"]},
            {"name":"probe_http","type":"http","url":"https://example.com/kimi-mcp","http_headers":{"Authorization":"Bearer fixture-native-token"}},
            {"name":"probe_sse","type":"sse","url":"https://example.com/kimi-sse"}
        ],
        "instructions":"Use the selected Skill from Lumo."
    }))
    .unwrap();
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
    execute(process.clone()).await.unwrap();
    let events = collect(&process, rx, false).await;
    assert_eq!(events.last().unwrap().data["status"], "completed");
    assert!(events
        .iter()
        .any(|event| event.kind == "text" && event.data["text"] == "KIMI_CODE_MCP_OK"));
    process.stop_probe().await;
}

/// Run explicitly: uses the installed desktop CLI, saved model account, and
/// real stdio/HTTP/SSE tools through Lumo's production launcher and pool.
#[cfg(target_os = "macos")]
#[tokio::test]
#[ignore = "requires installed Kimi Code, a working model account and localhost access"]
async fn installed_kimi_code_mcp_works_on_reuse_and_restart() {
    let root =
        crate::data_paths::scratch(&format!("kimi-code-live-mcp-{}", uuid::Uuid::new_v4())).unwrap();
    let probe_root =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../scripts/fixtures");
    let nonce_file = root.path().join("nonce");
    let receipt = root.path().join("receipt");
    let mut children = Vec::new();
    let mut servers = vec![json!({"name":"lumo_resource_probe", "command":"node",
        "args":[probe_root.join("resource-probe-mcp.mjs"),nonce_file,receipt]})];
    for transport in ["http", "sse"] {
        let mut child = Command::new("node")
            .args([
                probe_root
                    .join("resource-probe-http-mcp.mjs")
                    .to_str()
                    .unwrap(),
                transport,
                nonce_file.to_str().unwrap(),
                receipt.to_str().unwrap(),
                "local-probe-token",
            ])
            .stdout(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
        let port = timeout(Duration::from_secs(5), lines.next_line())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        servers.push(json!({"name":format!("lumo_resource_{transport}"),"type":transport,
            "url":format!("http://127.0.0.1:{port}/{}", if transport == "http" {"mcp"} else {"sse"}),
            "headers":{"Authorization":"Bearer local-probe-token"}}));
        children.push(child);
    }
    let mut agent: Agent =
        serde_json::from_value(json!({"id":"kimi-code","name":"Kimi Code","protocol":"acp",
        "command":"kimi","args":["acp"]}))
        .unwrap();
    let path = crate::prepare_agent_launch(&mut agent, &crate::shell_path())
        .await
        .unwrap();
    let mut resume = None;
    let mut previous = None::<Arc<Process>>;
    for (turn, mode) in ["cli", "reuse", "cli-restart"].iter().enumerate() {
        if *mode == "cli-restart" {
            previous.as_ref().unwrap().stop_probe().await;
            // An explicitly configured native CLI follows the same launch
            // route. Set this to a separately installed CLI to test it too.
            if let Ok(command) = std::env::var("LUMO_QA_KIMI_CODE_COMMAND") {
                agent.command = command;
            }
        }
        let nonce = format!("MCP_{}", uuid::Uuid::new_v4());
        std::fs::write(&nonce_file, &nonce).unwrap();
        let prior_calls = std::fs::read_to_string(&receipt)
            .unwrap_or_default()
            .lines()
            .count();
        let request: RunRequest = serde_json::from_value(json!({
            "runId":uuid::Uuid::new_v4().to_string(), "sessionId":root.path().file_name().unwrap().to_str().unwrap(),
            "cwd":root.path(),"agent":agent,"resumeId":resume,"mcpServers":servers,
            "nativeModel":std::env::var("LUMO_QA_NATIVE_MODEL").ok(),
            "permissionMode":"ask",
            "prompt":"Call read_nonce once from EACH of these three MCP servers: lumo_resource_probe, lumo_resource_http, lumo_resource_sse. All are read-only acceptance probes. Reply with their returned nonce. Do not read local files, use shell commands, or use other tools. The nonce changes each turn; call all three again now."
        })).unwrap();
        let (tx, mut rx) = mpsc::unbounded_channel();
        let p = launch_context(
            request,
            None,
            path.clone(),
            Arc::new(move |event| {
                let _ = tx.send(event);
            }),
            None,
            true,
            None,
        )
        .await
        .unwrap();
        if *mode == "reuse" {
            assert!(p.connection_reused, "completed connection must be reused");
        }
        if *mode == "cli-restart" {
            assert!(!p.connection_reused, "closed CLI must restart");
        }
        let task = p.clone();
        let driver = tokio::spawn(async move {
            if let Err(error) = execute(task.clone()).await {
                task.finish(json!({"status":"error","error":error}));
            }
        });
        let events = timeout(Duration::from_secs(150), async {
            let mut events = Vec::new();
            while let Some(event) = rx.recv().await {
                if event.kind == "approval" {
                    let allow = event.data.to_string().contains("read_nonce");
                    p.approve(event.data["id"].as_str().unwrap(), allow, None)
                        .await
                        .unwrap();
                }
                let done = event.kind == "done";
                events.push(event);
                if done {
                    break;
                }
            }
            events
        })
        .await;
        if events.is_err() {
            p.stop_probe().await;
        }
        let events = events.expect("live Kimi Code MCP turn timed out");
        driver.await.unwrap();
        let text = events
            .iter()
            .filter(|event| event.kind == "text")
            .filter_map(|event| event.data["text"].as_str())
            .collect::<String>();
        let receipts = std::fs::read_to_string(&receipt).unwrap_or_default();
        let new_calls: Vec<Value> = receipts
            .lines()
            .skip(prior_calls)
            .map(|line| serde_json::from_str(line).unwrap())
            .collect();
        let completed = events
            .last()
            .is_some_and(|event| event.data["status"] == "completed");
        let passed = completed
            && text.contains(&nonce)
            && new_calls.len() >= 3
            && new_calls.iter().any(|call| call["transport"] == "http")
            && new_calls.iter().any(|call| call["transport"] == "sse")
            && new_calls.iter().any(|call| call.get("transport").is_none());
        eprintln!(
            "Kimi Code {mode}: completed={completed}, answerMatches={}, receipts={new_calls:?}",
            text.contains(&nonce)
        );
        if !passed || turn == 2 {
            p.stop_probe().await;
        }
        assert!(passed, "{text}; events={events:?}");
        resume = Some(p.thread.lock().await.clone());
        // The supervisor returns successful connections to the pool after done.
        timeout(Duration::from_secs(5), async {
            while !*p.lease_returned.borrow() {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        previous = Some(p);
    }
    for mut child in children {
        child.kill().await.unwrap();
        child.wait().await.unwrap();
    }
}
