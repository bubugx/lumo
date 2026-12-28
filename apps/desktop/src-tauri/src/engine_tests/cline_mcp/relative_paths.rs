use super::*;
use std::{
    fs,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
};

fn save_native(directory: &Path, label: &str) -> String {
    let settings = directory.join("cline-data/settings");
    fs::create_dir_all(&settings).unwrap();
    fs::write(directory.join("nonce"), label).unwrap();
    let probe = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../scripts/fixtures/resource-probe-mcp.mjs");
    let saved = json!({"source":label,"mcpServers":{
        "native":{"command":"node","args":[probe,directory.join("nonce"),directory.join("receipt")],"cwd":directory}
    }}).to_string();
    fs::write(settings.join("cline_mcp_settings.json"), &saved).unwrap();
    saved
}

#[tokio::test]
async fn relative_native_mcp_is_merged_per_task_and_temporary_files_follow_the_process() {
    const TEST_NAME: &str = "engine::tests::cline_mcp::relative_paths::relative_native_mcp_is_merged_per_task_and_temporary_files_follow_the_process";
    const FIXTURE_ROOT: &str = "LUMO_CLINE_MCP_PATH_TEST_ROOT";
    let Some(root) = std::env::var_os(FIXTURE_ROOT) else {
        let scratch =
            crate::data_paths::scratch(&format!("cline-mcp-paths-{}", uuid::Uuid::new_v4()))
                .unwrap();
        let host = scratch.path().join("host");
        let temporary = scratch.path().join("temporary");
        fs::create_dir_all(&host).unwrap();
        fs::create_dir_all(&temporary).unwrap();
        // Isolate both cwd and the MCP temporary root from parallel tests.
        let child = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", TEST_NAME, "--nocapture"])
            .current_dir(host)
            .env(FIXTURE_ROOT, scratch.path())
            .env("TMPDIR", temporary)
            .env_remove("CLINE_MCP_SETTINGS_PATH")
            .env_remove("CLINE_PROVIDER_SETTINGS_PATH")
            .env_remove("CLINE_PROVIDER")
            .env_remove("CLINE_API_KEY")
            .env_remove("CLINE_MODEL")
            .output()
            .unwrap();
        fs::remove_dir_all(scratch.path()).unwrap();
        let stdout = String::from_utf8_lossy(&child.stdout);
        assert!(
            child.status.success() && stdout.contains("1 passed"),
            "{stdout}{}",
            String::from_utf8_lossy(&child.stderr)
        );
        return;
    };
    let root = Path::new(&root);
    let host = root.join("host");
    let first = root.join("task-one");
    let second = root.join("task-two");
    let host_saved = save_native(&host, "host");
    let first_saved = save_native(&first, "task-one");
    let mut second_saved = save_native(&second, "task-two");
    let command = root.join("cline");
    fs::copy(
        Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/cline-mcp.py"),
        &command,
    )
    .unwrap();
    fs::set_permissions(&command, fs::Permissions::from_mode(0o755)).unwrap();
    let log = root.join("settings.log");
    let agent: Agent = serde_json::from_value(json!({
        "id":"cline","name":"Cline","protocol":"acp","command":command,
        "args":["--acp","--data-dir","cline-data"],
        "env":{"CLINE_QA_SETTINGS_LOG":log,"CLINE_QA_PROBE_SERVER":"native"}
    }))
    .unwrap();
    let stamp = |directory: &Path| {
        crate::agent_storage::connection_stamp(&agent, &None, directory).unwrap()
    };
    let initial_stamp = stamp(&second);
    let mut processes: Vec<(Arc<Process>, PathBuf)> = Vec::new();
    for (turn, directory, label) in [
        (0, &first, "task-one"),
        (1, &second, "task-two"),
        (2, &second, "task-two-updated"),
    ] {
        if turn == 2 {
            second_saved = save_native(&second, label);
            assert_ne!(initial_stamp, stamp(&second));
        }
        let probe = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../scripts/fixtures/resource-probe-mcp.mjs");
        let req: RunRequest = serde_json::from_value(json!({
            "runId":format!("turn-{turn}"),"sessionId":if turn == 0 {"task-one"} else {"task-two"},
            "cwd":directory,"prompt":"read_nonce","agent":agent,
            "resumeId":(turn == 2).then_some("cline-mcp-fixture"),
            "mcpServers":[{"name":"lumo_resource_probe","command":"node",
                "args":[probe,directory.join("nonce"),directory.join("receipt")]}]
        }))
        .unwrap();
        let (tx, rx) = mpsc::unbounded_channel();
        let p = launch_context(
            req,
            None,
            crate::shell_path(),
            Arc::new(move |event| {
                let _ = tx.send(event);
            }),
            None,
            true,
            None,
        )
        .await
        .unwrap();
        assert!(!p.connection_reused);
        if turn == 2 {
            processes[1].0.connection.wait_closed().await.unwrap();
            assert!(!processes[1].1.parent().unwrap().exists());
        }
        execute(p.clone()).await.unwrap();
        let events = collect(&p, rx, false).await;
        assert_eq!(
            events.last().unwrap().data["status"],
            "completed",
            "{events:?}"
        );
        assert!(
            events
                .iter()
                .any(|event| event.kind == "text" && event.data["text"] == label),
            "{events:?}"
        );
        let file = PathBuf::from(fs::read_to_string(&log).unwrap().lines().last().unwrap());
        let merged: Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
        assert_eq!(merged["source"], label);
        assert_eq!(merged["mcpServers"]["native"]["cwd"], json!(directory));
        assert_eq!(
            merged["mcpServers"]["lumo_resource_probe"]["cwd"],
            json!(directory)
        );
        assert_eq!(merged["mcpServers"].as_object().unwrap().len(), 2);
        if turn > 0 {
            assert_ne!(file, processes[0].1);
            let still_first: Value =
                serde_json::from_slice(&fs::read(&processes[0].1).unwrap()).unwrap();
            assert_eq!(still_first["source"], "task-one");
        }
        let mut returned = p.lease_returned.subscribe();
        timeout(Duration::from_secs(5), returned.wait_for(|value| *value))
            .await
            .unwrap()
            .unwrap();
        processes.push((p, file));
    }
    processes[0].0.stop_probe().await;
    assert!(!processes[0].1.parent().unwrap().exists());
    assert!(processes[2].1.is_file());
    processes[2].0.stop_probe().await;
    assert!(!processes[2].1.parent().unwrap().exists());

    // A spawn failure must also drop the settings lease after it has been created.
    let mut missing = processes[2].0.request.clone();
    missing.agent.command = root.join("missing-cline").to_string_lossy().into_owned();
    assert!(
        launch_with_sink(missing, None, crate::shell_path(), Arc::new(|_| {}))
            .await
            .is_err()
    );
    assert_eq!(
        fs::read_dir(crate::data_paths::scratch_root())
            .unwrap()
            .count(),
        0
    );
    for (directory, saved) in [
        (&host, host_saved),
        (&first, first_saved),
        (&second, second_saved),
    ] {
        assert_eq!(
            fs::read_to_string(directory.join("cline-data/settings/cline_mcp_settings.json"))
                .unwrap(),
            saved
        );
    }
}
