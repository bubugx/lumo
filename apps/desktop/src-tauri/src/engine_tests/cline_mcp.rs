use super::*;

#[cfg(unix)]
#[path = "cline_mcp/relative_paths.rs"]
mod relative_paths;

#[cfg(unix)]
#[tokio::test]
async fn cline_launch_and_restart_read_native_mcp_settings_and_cleanup() {
    use std::os::unix::fs::PermissionsExt;
    let root =
        crate::data_paths::scratch(&format!("cline-engine-mcp-{}", uuid::Uuid::new_v4())).unwrap();
    let command = root.path().join("cline");
    let fixtures = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures");
    std::fs::copy(fixtures.join("cline-mcp.py"), &command).unwrap();
    std::fs::set_permissions(&command, std::fs::Permissions::from_mode(0o755)).unwrap();
    let log = root.path().join("settings.log");
    let probe = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../scripts/fixtures/resource-probe-mcp.mjs");
    let nonce = root.path().join("nonce");
    let receipt = root.path().join("receipt");
    for turn in 0..2 {
        let token = uuid::Uuid::new_v4().to_string();
        std::fs::write(&nonce, &token).unwrap();
        let req: RunRequest = serde_json::from_value(json!({
            "runId":uuid::Uuid::new_v4().to_string(), "sessionId":"cline-mcp-fixture", "cwd":root.path(), "prompt":"read_nonce",
            "resumeId":(turn == 1).then_some("cline-mcp-fixture"),
            "agent":{"id":"cline", "name":"Cline", "protocol":"acp", "command":command, "args":["--acp"],
                "env":{"CLINE_DIR":root.path(),"CLINE_QA_SETTINGS_LOG":log}},
            "mcpServers":[{"name":"lumo_resource_probe", "command":"node", "args":[probe,nonce,receipt]},
                {"name":"remote", "url":"https://example.com/mcp"}]
        })).unwrap();
        let (tx, rx) = mpsc::unbounded_channel();
        let p = launch_context(
            req,
            None,
            crate::shell_path(),
            Arc::new(move |e| {
                let _ = tx.send(e);
            }),
            None,
            true,
            None,
        )
        .await
        .unwrap();
        execute(p.clone()).await.unwrap();
        let events = collect(&p, rx, false).await;
        assert_eq!(
            events.last().unwrap().data["status"],
            "completed",
            "{events:?}"
        );
        assert!(events
            .iter()
            .any(|event| event.kind == "text" && event.data["text"].as_str() == Some(&token)));
        assert!(!events
            .iter()
            .any(|event| event.kind == "notice" && event.data.to_string().contains("remote")));
        let settings = std::fs::read_to_string(&log)
            .unwrap()
            .lines()
            .last()
            .unwrap()
            .to_owned();
        assert!(std::path::Path::new(&settings).is_file());
        p.stop_probe().await;
        assert!(!std::path::Path::new(&settings).exists());
    }
    let paths = std::fs::read_to_string(log).unwrap();
    assert_ne!(paths.lines().next(), paths.lines().nth(1));
    assert_eq!(std::fs::read_to_string(receipt).unwrap().lines().count(), 2);
}

/// Run explicitly: uses the installed desktop CLI, saved model account, and
/// real stdio/HTTP/SSE tools through Lumo's production launcher and pool.
#[cfg(target_os = "macos")]
#[tokio::test]
#[ignore = "requires installed Cline, a working model account and localhost access"]
async fn installed_cline_mcp_works_on_desktop_reuse_and_cli_restart() {
    let root =
        crate::data_paths::scratch(&format!("cline-live-mcp-{}", uuid::Uuid::new_v4())).unwrap();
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
        serde_json::from_value(json!({"id":"cline","name":"Cline","protocol":"acp",
        "command":"cline","args":["--acp"]}))
        .unwrap();
    let path = crate::prepare_agent_launch(&mut agent, &crate::shell_path())
        .await
        .unwrap();
    let mut resume = None;
    let mut previous = None::<Arc<Process>>;
    for (turn, mode) in ["desktop", "reuse", "cli-restart"].iter().enumerate() {
        if *mode == "cli-restart" {
            previous.as_ref().unwrap().stop_probe().await;
            // An explicitly configured native CLI follows the same launch
            // route. Set this to a separately installed CLI to test it too.
            if let Ok(command) = std::env::var("LUMO_QA_CLINE_COMMAND") {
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
        let events = events.expect("live Cline MCP turn timed out");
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
            "Cline {mode}: completed={completed}, answerMatches={}, receipts={new_calls:?}",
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
