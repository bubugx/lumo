use super::*;
use std::os::unix::fs::{symlink, PermissionsExt};
use std::path::{Path, PathBuf};

fn agent() -> Agent {
    serde_json::from_value(json!({
        "id":"pi-roam", "name":"Pi Roam", "command":"pi-roam", "args":[], "protocol":"acp"
    }))
    .unwrap()
}

fn write_runtime(node: &Path, data: &Path) {
    let python = std::env::var("LUMO_QA_PATH_PYTHON").unwrap();
    let peer = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/agent.py");
    std::fs::create_dir_all(node.parent().unwrap()).unwrap();
    // Exercise real ACP pipes without a native account or shell profile edits.
    std::fs::write(node, format!(
        "#!{python}\nimport os,sys,json\nif len(sys.argv)>1 and sys.argv[1].endswith('/dist/pi-roam.js'):\n print(json.dumps({{'data':{}}}))\nelse:\n request=json.loads(sys.stdin.readline())\n result=dict(protocolVersion=1,agentInfo=dict(name='path-fixture',version='1.0.0'),agentCapabilities=dict(loadSession=True))\n print(json.dumps(dict(jsonrpc='2.0',id=request['id'],result=result)),flush=True)\n os.execv(sys.executable,[sys.executable,{},'acp','plain'])\n",
        serde_json::to_string(data).unwrap(), serde_json::to_string(&peer).unwrap()
    )).unwrap();
    std::fs::set_permissions(node, std::fs::Permissions::from_mode(0o755)).unwrap();
}

fn install_cli(prefix: &Path) -> (PathBuf, PathBuf) {
    let package = prefix.join("lib/node_modules/@earendil-works/pi-roam");
    std::fs::create_dir_all(package.join("dist/src/api/v1")).unwrap();
    std::fs::write(
        package.join("package.json"),
        r#"{"name":"@earendil-works/pi-roam"}"#,
    )
    .unwrap();
    let entry = package.join("dist/pi-roam.js");
    std::fs::write(&entry, "fixture CLI entry").unwrap();
    std::fs::write(package.join("dist/src/api/v1/index.js"), "fixture API").unwrap();
    let node = prefix.join("bin/node");
    write_runtime(&node, &prefix.join("data"));
    symlink(entry, prefix.join("bin/pi-roam")).unwrap();
    (node, package)
}

fn install_desktop(home: &Path) -> (PathBuf, PathBuf) {
    let app = home.join("Applications/Pi Roam.app");
    let resources = app.join("Contents/Resources/runtime");
    let package = resources.join("pi-roam/node_modules/@earendil-works/pi-roam");
    for file in [
        app.join("Contents/MacOS/Pi Roam"),
        package.join("package.json"),
        package.join("dist/src/api/v1/index.js"),
        package.join("dist/plugins/sessions/contract.js"),
        package.join("dist/plugins/providers/own.js"),
        package.join("dist/plugins/environments/contract.js"),
        package.join("../chord/dist/context/index.js"),
    ] {
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(file, "fixture").unwrap();
    }
    let node = resources.join("node/bin/node");
    write_runtime(&node, &home.join("desktop-data"));
    (node, package)
}

async fn verify_case(name: &str, root: &Path) {
    let home = root.join("用户 目录");
    let prefix = home.join(".nvm/versions/node/v99.0.0");
    let mut startup = crate::agent_launch_path::local_search_path("/usr/bin:/bin");
    assert!(!std::env::split_paths(&startup).any(|path| path == prefix.join("bin")));
    let mut original = agent();
    let (node, package) = if name == "desktop_fallback_keeps_its_bundle" {
        install_desktop(&home)
    } else {
        install_cli(&prefix)
    };
    if name == "restart_discovers_a_cli_installed_since_the_previous_start" {
        startup = crate::agent_launch_path::local_search_path("/usr/bin:/bin");
    }
    if name == "explicit_path_wins_over_new_user_node_directories" {
        let (node, package) = install_cli(&root.join("explicit-install"));
        original.env.insert(
            "PATH".into(),
            node.parent().unwrap().to_str().unwrap().into(),
        );
        verify_preparation(original, &startup, &node, &package, root, false).await;
        return;
    }
    if name == "custom_acp_entry_keeps_its_path_and_arguments" {
        let custom = root.join("custom-acp");
        write_runtime(&custom, &root.join("custom-data"));
        original.command = custom.to_str().unwrap().into();
        original.args = vec!["--custom-acp".into(), "two words".into()];
        let mut prepared = original.clone();
        let search = crate::prepare_agent_launch(&mut prepared, &startup)
            .await
            .unwrap();
        assert_eq!(prepared.command, original.command);
        assert_eq!(prepared.args, original.args);
        run_task(prepared, search, root).await;
        return;
    }
    verify_preparation(
        original,
        &startup,
        &node,
        &package,
        root,
        name == "desktop_fallback_keeps_its_bundle",
    )
    .await;
}

async fn verify_preparation(
    original: Agent,
    startup: &str,
    node: &Path,
    package: &Path,
    root: &Path,
    bundled: bool,
) {
    let detection_path = crate::refreshed_agent_path(startup).await;
    let detected = crate::desktop_agents::pi_roam_cli::detect(&original, &detection_path).await;
    assert_eq!(detected["installed"], true, "{detected}");
    assert_eq!(detected["desktopBundle"], bundled);
    assert_ne!(detected["readiness"], "unavailable", "{detected}");
    for phase in ["models", "task"] {
        let mut prepared = original.clone();
        let search = crate::prepare_agent_launch(&mut prepared, startup)
            .await
            .unwrap_or_else(|error| {
                panic!("{phase} could not use the CLI found by detection: {error}")
            });
        assert_eq!(Path::new(&prepared.command), node, "{phase}");
        assert_eq!(Path::new(&prepared.args[5]), package, "{phase}");
        if let Some(explicit) = original.env.get("PATH") {
            assert_eq!(
                &search, explicit,
                "an explicit PATH must stay authoritative"
            );
        } else {
            assert_eq!(
                search, detection_path,
                "{phase} used a different search path"
            );
        }
        if phase == "models" {
            let models = discover_models(
                prepared,
                root.to_string_lossy().into_owned(),
                search,
                None,
                None,
            )
            .await
            .unwrap();
            assert!(models.iter().any(|model| model["id"] == "fixture-model"));
        } else {
            run_task(prepared, search, root).await;
        }
    }
}

async fn run_task(agent: Agent, search: String, root: &Path) {
    let request: RunRequest = serde_json::from_value(json!({
        "runId":uuid::Uuid::new_v4().to_string(),"sessionId":"pi-path-fixture", "cwd":root,
        "agent":agent,"prompt":"fixture task", "mcpServers":[]
    }))
    .unwrap();
    let (tx, rx) = mpsc::unbounded_channel();
    let process = launch_with_sink(
        request,
        None,
        search,
        Arc::new(move |event| {
            let _ = tx.send(event);
        }),
    )
    .await
    .unwrap();
    let running = process.clone();
    let driver = tokio::spawn(async move {
        if let Err(error) = execute(running.clone()).await {
            running.finish(json!({"status":"error","error":error}));
        }
    });
    let events = collect(&process, rx, true).await;
    driver.await.unwrap();
    process.stop_probe().await;
    assert_eq!(
        events.last().unwrap().data["status"],
        "completed",
        "{events:?}"
    );
    assert!(events.iter().any(|event| event.kind == "text"));
}

async fn isolated(name: &str) {
    if std::env::var("LUMO_QA_PI_PATH_CASE").as_deref() == Ok(name) {
        verify_case(
            name,
            Path::new(&std::env::var("LUMO_QA_PI_PATH_ROOT").unwrap()),
        )
        .await;
        return;
    }
    let root =
        crate::data_paths::scratch(&format!("pi-roam-path-{}", uuid::Uuid::new_v4())).unwrap();
    let home = root.path().join("用户 目录");
    std::fs::create_dir_all(&home).unwrap();
    let python = crate::resolve_command("python3", &std::env::var("PATH").unwrap()).unwrap();
    let output = Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            &format!("engine::tests::pi_roam_path::{name}"),
            "--nocapture",
        ])
        .env("HOME", &home)
        .env("LUMO_QA_PI_PATH_CASE", name)
        .env("LUMO_QA_PI_PATH_ROOT", root.path())
        .env("LUMO_QA_PATH_PYTHON", python)
        .output()
        .await
        .unwrap();
    assert!(
        output.status.success(),
        "{}\n{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
}

#[tokio::test]
async fn cli_installed_after_start_is_shared_by_detection_models_and_tasks() {
    isolated("cli_installed_after_start_is_shared_by_detection_models_and_tasks").await;
}
#[tokio::test]
async fn restart_discovers_a_cli_installed_since_the_previous_start() {
    isolated("restart_discovers_a_cli_installed_since_the_previous_start").await;
}
#[tokio::test]
async fn explicit_path_wins_over_new_user_node_directories() {
    isolated("explicit_path_wins_over_new_user_node_directories").await;
}
#[tokio::test]
async fn custom_acp_entry_keeps_its_path_and_arguments() {
    isolated("custom_acp_entry_keeps_its_path_and_arguments").await;
}
#[cfg(target_os = "macos")]
#[tokio::test]
async fn desktop_fallback_keeps_its_bundle() {
    isolated("desktop_fallback_keeps_its_bundle").await;
}
