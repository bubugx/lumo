use super::*;
use std::{os::unix::fs::PermissionsExt, path::Path};

fn save_providers(root: &Path, label: &str) {
    let settings = root.join("cline-data/settings");
    std::fs::create_dir_all(&settings).unwrap();
    std::fs::write(
        settings.join("providers.json"),
        json!({"lastUsedProvider":"gemini","providers":{
            "gemini":{"settings":{"apiKey":format!("gemini-{label}-fixture-key"),"model":label}},
            "deepseek":{"settings":{"apiKey":format!("deepseek-{label}-fixture-key"),"model":label}}
        }})
        .to_string(),
    )
    .unwrap();
}

#[tokio::test]
async fn relative_data_dir_keeps_catalog_credentials_and_connections_in_the_task_directory() {
    const TEST_NAME: &str = "engine::tests::desktop_agents::cline_paths::relative_data_dir_keeps_catalog_credentials_and_connections_in_the_task_directory";
    const FIXTURE_ROOT: &str = "LUMO_CLINE_PATH_TEST_ROOT";
    let Some(root) = std::env::var_os(FIXTURE_ROOT) else {
        let scratch =
            crate::data_paths::scratch(&format!("cline-paths-{}", uuid::Uuid::new_v4())).unwrap();
        let host = scratch.path().join("host");
        std::fs::create_dir_all(&host).unwrap();
        // Change only the child process's cwd; the full test suite runs in parallel.
        let child = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", TEST_NAME, "--nocapture"])
            .current_dir(host)
            .env(FIXTURE_ROOT, scratch.path())
            .env_remove("CLINE_PROVIDER_SETTINGS_PATH")
            .env_remove("CLINE_PROVIDER")
            .env_remove("CLINE_API_KEY")
            .env_remove("CLINE_MODEL")
            .output()
            .unwrap();
        std::fs::remove_dir_all(scratch.path()).unwrap();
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
    save_providers(&host, "host-model");
    save_providers(&first, "task-one-model");
    save_providers(&second, "task-two-model");
    let command = root.join("cline");
    std::fs::copy(
        Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/cline-providers.py"),
        &command,
    )
    .unwrap();
    std::fs::set_permissions(&command, std::fs::Permissions::from_mode(0o755)).unwrap();
    let agent: Agent = serde_json::from_value(json!({
        "id":"cline","name":"Cline","protocol":"acp","command":command,
        "args":["--acp","--data-dir","cline-data"]
    }))
    .unwrap();
    let original = serde_json::to_value(&agent).unwrap();
    let path = std::env::var("PATH").unwrap();
    let stamp = |directory: &Path| {
        crate::agent_storage::connection_stamp(&agent, &None, directory).unwrap()
    };
    assert_ne!(stamp(&first), stamp(&second));
    for (directory, label) in [(&first, "task-one-model"), (&second, "task-two-model")] {
        let items = discover_models(
            agent.clone(),
            directory.to_str().unwrap().into(),
            path.clone(),
            None,
            None,
        )
        .await
        .unwrap();
        assert_eq!(items.len(), 2);
        assert!(items
            .iter()
            .any(|model| model["id"] == format!("cline/gemini/{label}")));
        assert!(items
            .iter()
            .any(|model| model["id"] == format!("cline/deepseek/{label}")));

        let mut launch = Command::new(&agent.command);
        launch.current_dir(directory);
        assert_eq!(
            crate::desktop_agents::configure(&mut launch, &agent, None).unwrap(),
            [format!("gemini-{label}-fixture-key")]
        );
    }

    let mut previous: Option<Arc<Process>> = None;
    let first_stamp = stamp(&first);
    for (turn, directory, label, reused) in [
        (0, &first, "task-one-model", false),
        (1, &first, "task-one-model", true),
        (2, &second, "task-two-model", false),
        (3, &second, "task-two-model", false),
    ] {
        if turn == 1 {
            save_providers(&host, "unrelated-host-edit");
            assert_eq!(first_stamp, stamp(&first));
        }
        if turn == 3 {
            let before = stamp(&second);
            let file = second.join("cline-data/settings/providers.json");
            let mut saved: Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
            saved["providers"]["gemini"]["settings"]["apiKey"] = json!("rotated-fixture-key");
            std::fs::write(file, saved.to_string()).unwrap();
            assert_ne!(before, stamp(&second));
        }
        let request: RunRequest = serde_json::from_value(json!({
            "runId":format!("turn-{turn}"),"sessionId":"cline-relative-paths","agent":agent,
            "cwd":directory,"prompt":"fixture","nativeModel":format!("cline/gemini/{label}"),
            "resumeId":if turn == 0 {None} else {Some("cline-fixture")}
        }))
        .unwrap();
        let (tx, rx) = mpsc::unbounded_channel();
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
        assert_eq!(p.connection_reused, reused);
        if let Some(previous) = &previous {
            assert_eq!(previous.connection.id == p.connection.id, reused);
            if !reused {
                previous.connection.wait_closed().await.unwrap();
            }
        }
        execute(p.clone()).await.unwrap();
        let events = collect(&p, rx, false).await;
        assert_eq!(events.last().unwrap().data["status"], "completed");
        let output = serde_json::to_string(&events).unwrap();
        assert!(output.contains("PROVIDER=gemini"));
        assert!(output.contains(&format!("MODEL={label}")));
        assert!(!output.contains("fixture-key"));
        let mut returned = p.lease_returned.subscribe();
        timeout(Duration::from_secs(5), returned.wait_for(|value| *value))
            .await
            .unwrap()
            .unwrap();
        previous = Some(p);
    }
    crate::provider_connections::invalidate_account(&agent);
    previous.unwrap().connection.wait_closed().await.unwrap();
    assert_eq!(serde_json::to_value(&agent).unwrap(), original);
}
