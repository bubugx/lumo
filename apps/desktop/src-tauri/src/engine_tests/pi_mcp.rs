use super::*;

#[cfg(target_os = "macos")]
fn session_mcp_directories(cwd: &std::path::Path) -> Vec<std::path::PathBuf> {
    std::fs::read_dir(crate::data_paths::scratch_root())
        .unwrap()
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|directory| {
            directory
                .file_name()
                .unwrap()
                .to_string_lossy()
                .starts_with("pi-mcp-")
                && std::fs::read(directory.join("mcp.json"))
                    .ok()
                    .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
                    .is_some_and(|config| config["cwd"] == json!(cwd))
        })
        .collect()
}

#[cfg(target_os = "macos")]
async fn process_family(root: u32) -> Vec<u32> {
    // Read only process IDs and parent IDs, never command lines or account data.
    let output = Command::new("/bin/ps")
        .args(["-axo", "pid=,ppid="])
        .output()
        .await
        .unwrap();
    assert!(output.status.success());
    let parents: Vec<(u32, u32)> = String::from_utf8(output.stdout)
        .unwrap()
        .lines()
        .map(|line| {
            let mut fields = line.split_whitespace().map(|field| field.parse().unwrap());
            (fields.next().unwrap(), fields.next().unwrap())
        })
        .collect();
    let mut family = vec![root];
    loop {
        let children: Vec<_> = parents
            .iter()
            .filter(|(pid, parent)| family.contains(parent) && !family.contains(pid))
            .map(|(pid, _)| *pid)
            .collect();
        if children.is_empty() {
            return family;
        }
        family.extend(children);
    }
}

#[cfg(target_os = "macos")]
async fn stop_and_verify_cleanup(p: &Process, directories: &[std::path::PathBuf], pids: &[u32]) {
    timeout(Duration::from_secs(12), p.stop_probe())
        .await
        .expect("Pi did not exit");
    assert!(*p.connection.exited.borrow());
    timeout(Duration::from_secs(5), async {
        while pids
            .iter()
            .any(|pid| unsafe { libc::kill(*pid as i32, 0) == 0 })
        {
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    })
    .await
    .expect("Pi launcher, runtime or stdio MCP child survived connection exit");
    assert!(
        directories.iter().all(|directory| !directory.exists()),
        "Pi MCP configuration was not removed"
    );
    eprintln!(
        "Pi (ACP) cleanup: exited=true, childProcesses={}, privateDirectoriesRemoved={}",
        pids.len(),
        directories.len()
    );
}

/// Run explicitly: uses the installed desktop CLI, saved model account, and
/// real stdio/HTTP/SSE tools through Lumo's production launcher and pool.
#[cfg(target_os = "macos")]
#[tokio::test]
#[ignore = "requires installed Pi (ACP), a working model account and localhost access"]
async fn installed_pi_acp_mcp_works_on_reuse_and_restart() {
    verify_installed_pi_acp_mcp(false).await;
}

#[cfg(target_os = "macos")]
#[tokio::test]
#[ignore = "requires installed Pi (ACP), a working model account and localhost access"]
async fn installed_pi_acp_denied_mcp_never_reaches_backend() {
    verify_installed_pi_acp_mcp(true).await;
}

#[cfg(target_os = "macos")]
async fn verify_installed_pi_acp_mcp(deny_tools: bool) {
    let root =
        crate::data_paths::scratch(&format!("pi-acp-live-mcp-{}", uuid::Uuid::new_v4())).unwrap();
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
        serde_json::from_value(json!({"id":"pi","name":"Pi (ACP)","protocol":"acp",
        "command":std::env::var("LUMO_QA_PI_ACP_COMMAND").unwrap_or_else(|_|"pi-acp".into()),"args":[],"env":{"PI_ACP_PI_COMMAND":std::env::var("LUMO_QA_PI_COMMAND").unwrap_or_else(|_|"pi".into())}}))
        .unwrap();
    let path = crate::prepare_agent_launch(&mut agent, &crate::shell_path())
        .await
        .unwrap();
    let mut resume = None;
    let mut previous = None::<Arc<Process>>;
    let mut previous_directories = Vec::new();
    let mut previous_pids = Vec::new();
    let modes: &[&str] = if deny_tools {
        &["deny"]
    } else {
        &["cli", "reuse", "cli-restart"]
    };
    for (turn, mode) in modes.iter().enumerate() {
        if *mode == "cli-restart" {
            stop_and_verify_cleanup(
                previous.as_ref().unwrap(),
                &previous_directories,
                &previous_pids,
            )
            .await;
            // An explicitly configured native CLI follows the same launch
            // route. Set this to a separately installed CLI to test it too.
            if let Ok(command) = std::env::var("LUMO_QA_PI_ACP_COMMAND") {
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
            "prompt":if deny_tools {
                "Attempt read_nonce once from EACH of these three MCP servers: lumo_resource_probe, lumo_resource_http, lumo_resource_sse. These read-only acceptance probes will all be denied by the user. Do not retry denied calls, read local files, run shell commands, or use any other tools. After all three denials, reply with DENIED."
            } else {
                "Call read_nonce once from EACH of these three MCP servers: lumo_resource_probe, lumo_resource_http, lumo_resource_sse. All are read-only acceptance probes. Reply with their returned nonce. Do not read local files, use shell commands, or use other tools. The nonce changes each turn; call all three again now."
            }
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
        if *mode == "reuse" {
            assert!(p.connection_reused, "completed connection must be reused");
            assert_eq!(p.connection.id, previous.as_ref().unwrap().connection.id);
        }
        if *mode == "cli-restart" {
            assert!(!p.connection_reused, "closed CLI must restart");
            assert_ne!(p.connection.id, previous.as_ref().unwrap().connection.id);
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
                    let allow = !deny_tools && event.data.to_string().contains("read_nonce");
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
        let events = events.expect("live Pi (ACP) MCP turn timed out");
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
        let approvals = events
            .iter()
            .filter(|event| event.kind == "approval")
            .count();
        let passed = if deny_tools {
            completed && approvals >= 3 && new_calls.is_empty() && !text.contains(&nonce)
        } else {
            completed
                && text.contains(&nonce)
                && approvals >= new_calls.len()
                && new_calls.len() >= 3
                && new_calls.iter().any(|call| call["transport"] == "http")
                && new_calls.iter().any(|call| call["transport"] == "sse")
                && new_calls.iter().any(|call| call.get("transport").is_none())
        };
        let directories = session_mcp_directories(root.path());
        assert_eq!(
            directories.len(),
            1,
            "expected one private MCP lease per connection"
        );
        if *mode == "reuse" {
            assert_eq!(directories, previous_directories);
        }
        let pids = process_family(p.connection.pid.unwrap()).await;
        assert!(
            pids.len() >= 4,
            "expected adapter, launcher, Pi and stdio tool processes"
        );
        if let Some(id) = &resume {
            assert_eq!(&*p.thread.lock().await, id, "native thread changed");
        }
        assert!(p.approvals.lock().await.is_empty());
        eprintln!(
            "Pi (ACP) {mode}: completed={completed}, approvals={approvals}, reused={}, answerMatches={}, receipts={new_calls:?}",
            p.connection_reused,
            text.contains(&nonce)
        );
        if !passed || turn == modes.len() - 1 {
            stop_and_verify_cleanup(&p, &directories, &pids).await;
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
        previous_directories = directories;
        previous_pids = pids;
    }
    for mut child in children {
        child.kill().await.unwrap();
        child.wait().await.unwrap();
    }
}
