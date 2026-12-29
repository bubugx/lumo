use super::*;

#[cfg(windows)]
#[tokio::test]
async fn windows_bridge_receives_eof_before_force_kill() {
    let root = crate::data_paths::scratch(&format!("roam-exit-{}", uuid::Uuid::new_v4())).unwrap();
    let marker = root.path().join("closed");
    let script = r#"
        import { writeFileSync } from 'node:fs';
        process.stdin.on('end', () => setTimeout(() => writeFileSync(process.argv[2], 'clean'), 50));
        process.stdin.resume();
    "#;
    let request: RunRequest = serde_json::from_value(json!({
        "runId":"roam-exit","sessionId":"roam-exit","cwd":root.path(),"prompt":"test",
        "agent":{"id":"pi-roam","name":"Pi Roam","protocol":"acp","command":"node",
            "args":["--input-type=module","-e",script,"--","--lumo-pi-roam",marker]}
    })).unwrap();
    let p = launch_context(
        request,
        None,
        std::env::var("PATH").unwrap(),
        Arc::new(|_| {}),
        false,
        None,
    )
    .await
    .unwrap();
    p.connection.close();
    p.connection.wait_closed().await.unwrap();
    assert_eq!(std::fs::read_to_string(marker).unwrap(), "clean");
    assert!(p.write(json!({})).await.is_err());
}

/// Real Roam, real saved account, real MCP receipts through the production
/// engine. The CLI route uses the vendor CLI already shipped with the app.
#[cfg(target_os = "macos")]
#[tokio::test]
#[ignore = "requires a running Pi Roam service, saved model account and localhost access"]
async fn installed_pi_roam_mcp_desktop_pool_and_cli_restart() {
    use std::os::unix::fs::symlink;
    let root =
        crate::data_paths::scratch(&format!("roam-live-mcp-{}", uuid::Uuid::new_v4())).unwrap();
    let fixtures =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../scripts/fixtures");
    let nonce_file = root.path().join("nonce");
    let receipt = root.path().join("receipt");
    let mut peers = Vec::new();
    let mut servers = vec![json!({"name":"lumo_resource_probe", "command":"node",
        "args":[fixtures.join("resource-probe-mcp.mjs"),nonce_file,receipt,"LUMO_PROBE_VALUE"],
        "env":{"LUMO_PROBE_VALUE":"lumo-probe-value"}})];
    for transport in ["http", "sse"] {
        let mut child = Command::new("node")
            .args([
                fixtures
                    .join("resource-probe-http-mcp.mjs")
                    .to_str()
                    .unwrap(),
                transport,
                nonce_file.to_str().unwrap(),
                receipt.to_str().unwrap(),
                "roam-probe-token",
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
        servers.push(
            json!({"name":format!("lumo_resource_{transport}"),"type":transport,
            "url":format!("http://127.0.0.1:{port}/{}",if transport == "http" {"mcp"} else {"sse"}),
            "headers":{"Authorization":"Bearer roam-probe-token"}}),
        );
        peers.push(child);
    }
    let mut agent: Agent = serde_json::from_value(
        json!({"id":"pi-roam","name":"Pi Roam","protocol":"acp","command":"pi-roam","args":[]}),
    )
    .unwrap();
    let path = crate::prepare_agent_launch(&mut agent, &crate::shell_path())
        .await
        .unwrap();
    assert!(crate::desktop_agents::pi_roam::is_bridge(&agent));
    let bin = root.path().join("bin");
    std::fs::create_dir(&bin).unwrap();
    symlink(&agent.command, bin.join("node")).unwrap();
    symlink(
        std::path::Path::new(&agent.args[5]).join("dist/pi-roam.js"),
        bin.join("pi-roam"),
    )
    .unwrap();
    agent.args[7] = root.path().join("state").to_string_lossy().into_owned();
    let models = discover_models(
        agent.clone(),
        root.path().to_string_lossy().into_owned(),
        path.clone(),
        None,
        None,
    )
    .await
    .unwrap();
    let model = std::env::var("LUMO_QA_NATIVE_MODEL")
        .ok()
        .or_else(|| {
            models
                .iter()
                .find(|model| {
                    model["id"].as_str().is_some_and(|id| {
                        id.rsplit('/')
                            .next()
                            .is_some_and(|id| id.starts_with("deepseek") && id.ends_with("flash"))
                    })
                })
                .and_then(|model| model["id"].as_str().map(str::to_owned))
        })
        .expect("configured DeepSeek Flash model or LUMO_QA_NATIVE_MODEL");
    let mut resume = None;
    let mut previous = None::<Arc<Process>>;
    for (turn, mode) in ["desktop", "reuse", "cli-restart"].iter().enumerate() {
        if *mode == "cli-restart" {
            previous.as_ref().unwrap().stop_probe().await;
            agent.command = bin.join("pi-roam").to_string_lossy().into_owned();
            agent.args.clear();
            crate::prepare_agent_launch(&mut agent, &path)
                .await
                .unwrap();
            assert!(crate::desktop_agents::pi_roam::is_bridge(&agent));
            agent.args[7] = root.path().join("state").to_string_lossy().into_owned();
        }
        let nonce = format!("ROAM_MCP_{}", uuid::Uuid::new_v4());
        std::fs::write(&nonce_file, &nonce).unwrap();
        let prior_calls = std::fs::read_to_string(&receipt)
            .unwrap_or_default()
            .lines()
            .count();
        let request: RunRequest = serde_json::from_value(json!({
            "runId":uuid::Uuid::new_v4().to_string(), "sessionId":root.path().file_name().unwrap().to_str().unwrap(),
            "cwd":root.path(),"agent":agent,"resumeId":resume,"mcpServers":servers,"nativeModel":model,"permissionMode":"ask",
            "prompt":"Call read_nonce once from EACH of these three MCP servers: lumo_resource_probe, lumo_resource_http, lumo_resource_sse. All are read-only acceptance probes. Use codemode and api() to discover their namespaces if needed. Reply with the returned nonce. Do not read local files, run shell commands or use other tools. The nonce changes each turn; call all three again now."
        })).unwrap();
        let (tx, mut rx) = mpsc::unbounded_channel();
        let p = launch_context(
            request,
            None,
            path.clone(),
            Arc::new(move |event| {
                let _ = tx.send(event);
            }),
            true,
            None,
        )
        .await
        .unwrap();
        assert_eq!(p.connection_reused, *mode == "reuse");
        let task = p.clone();
        let driver = tokio::spawn(async move {
            if let Err(error) = execute(task.clone()).await {
                task.finish(json!({"status":"error","error":error}));
            }
        });
        let events = timeout(Duration::from_secs(180), async {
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
        let events = events.expect("real Roam MCP turn timed out");
        driver.await.unwrap();
        let text = events
            .iter()
            .filter(|event| event.kind == "text")
            .filter_map(|event| event.data["text"].as_str())
            .collect::<String>();
        let receipts = std::fs::read_to_string(&receipt).unwrap_or_default();
        let calls: Vec<Value> = receipts
            .lines()
            .skip(prior_calls)
            .map(|line| serde_json::from_str(line).unwrap())
            .collect();
        let approvals = events
            .iter()
            .filter(|event| event.kind == "approval")
            .count();
        let completed = events
            .last()
            .is_some_and(|event| event.data["status"] == "completed");
        let passed = completed
            && text.contains(&nonce)
            && approvals >= 3
            && calls.iter().any(|call| call["transport"] == "http")
            && calls.iter().any(|call| call["transport"] == "sse")
            && calls.iter().any(|call| call.get("transport").is_none());
        eprintln!("Pi Roam {mode}: completed={completed}, answerMatches={}, approvals={approvals}, receipts={calls:?}",text.contains(&nonce));
        let mut returned = p.lease_returned.subscribe();
        timeout(Duration::from_secs(5), returned.wait_for(|done| *done))
            .await
            .unwrap()
            .unwrap();
        if !passed || turn == 2 {
            p.stop_probe().await;
        }
        assert!(passed, "{text}; events={events:?}");
        resume = Some(p.thread.lock().await.clone());
        previous = Some(p);
    }
    for mut peer in peers {
        peer.kill().await.unwrap();
        peer.wait().await.unwrap();
    }
    for entry in std::fs::read_dir(root.path().join("state")).unwrap() {
        let state: Value =
            serde_json::from_slice(&std::fs::read(entry.unwrap().path()).unwrap()).unwrap();
        assert_eq!(
            state["mcpThings"],
            json!([]),
            "owned native MCP things must be removed on exit"
        );
        assert!(!state.to_string().contains("roam-probe-token"));
    }
}
