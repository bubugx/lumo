use super::*;
use std::{os::unix::fs::PermissionsExt, path::Path};

fn isolated_home(test: &str, check: impl FnOnce(&Path)) {
    const FIXTURE_HOME: &str = "LUMO_HERMES_ROLE_TEST_HOME";
    if let Some(root) = std::env::var_os(FIXTURE_HOME) {
        check(Path::new(&root));
        return;
    }
    // Keep desktop discovery isolated from the developer's home and other tests.
    let scratch =
        crate::data_paths::scratch(&format!("hermes-role-{}", uuid::Uuid::new_v4())).unwrap();
    let child = std::process::Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            &format!("task_inbox::tests::hermes_role_tests::{test}"),
            "--nocapture",
        ])
        .env(FIXTURE_HOME, scratch.path())
        .env("HOME", scratch.path())
        .output()
        .unwrap();
    std::fs::remove_dir_all(scratch.path()).unwrap();
    let stdout = String::from_utf8_lossy(&child.stdout);
    assert!(
        child.status.success() && stdout.contains("1 passed"),
        "{stdout}{}",
        String::from_utf8_lossy(&child.stderr)
    );
}

fn snapshot() -> Value {
    json!({
        "agents": [{
            "id": "hermes", "name": "Hermes", "protocol": "acp",
            "command": "hermes", "args": ["acp"]
        }],
        "roles": [{"id": "writer", "name": "文档专家", "agentId": "hermes", "identity": "写文档"}]
    })
}

fn expected_candidates() -> Vec<Value> {
    vec![json!({"id": "writer", "name": "文档专家", "responsibilities": "写文档"})]
}

fn bundle(root: &Path) -> std::path::PathBuf {
    let contents = root.join("Applications/Hermes Agent.app/Contents");
    let entry = contents.join("Resources/agent-payload/bin/hermes");
    std::fs::create_dir_all(entry.parent().unwrap()).unwrap();
    std::fs::write(contents.join("Resources/app.asar"), "fixture").unwrap();
    std::fs::write(&entry, "#!/bin/sh\nexit 0\n").unwrap();
    std::fs::set_permissions(&entry, std::fs::Permissions::from_mode(0o755)).unwrap();
    entry
}

#[test]
fn desktop_only_hermes_is_an_automatic_role_candidate() {
    isolated_home(
        "desktop_only_hermes_is_an_automatic_role_candidate",
        |root| {
            let entry = bundle(root);
            let mut snapshot = snapshot();
            let path = root.to_str().unwrap();
            assert!(crate::resolve_command("hermes", path).is_none());
            let mut agent: crate::types::Agent =
                serde_json::from_value(snapshot["agents"][0].clone()).unwrap();
            crate::desktop_agents::prepare(&mut agent).unwrap();
            assert_eq!(
                dunce::canonicalize(&agent.command).unwrap(),
                dunce::canonicalize(&entry).unwrap()
            );
            assert_eq!(
                roles::automatic_candidates(&snapshot, path),
                expected_candidates()
            );

            snapshot["agents"][0]["args"] = json!(["acp", "--custom"]);
            assert!(roles::automatic_candidates(&snapshot, path).is_empty());
            snapshot["agents"][0]["args"] = json!(["acp"]);
            snapshot["agents"][0]["instanceId"] = json!("custom-instance");
            assert!(roles::automatic_candidates(&snapshot, path).is_empty());
        },
    );
}

#[test]
fn incomplete_hermes_desktop_is_not_an_automatic_role_candidate() {
    isolated_home(
        "incomplete_hermes_desktop_is_not_an_automatic_role_candidate",
        |root| {
            let entry = bundle(root);
            let snapshot = snapshot();
            let path = root.to_str().unwrap();
            let mut agent: crate::types::Agent =
                serde_json::from_value(snapshot["agents"][0].clone()).unwrap();
            std::fs::set_permissions(&entry, std::fs::Permissions::from_mode(0o644)).unwrap();
            assert!(crate::desktop_agents::prepare(&mut agent).is_err());
            assert!(roles::automatic_candidates(&snapshot, path).is_empty());

            std::fs::remove_file(entry).unwrap();
            assert!(crate::desktop_agents::prepare(&mut agent).is_err());
            assert!(roles::automatic_candidates(&snapshot, path).is_empty());
        },
    );
}

#[test]
fn standalone_hermes_cli_remains_an_automatic_role_candidate() {
    isolated_home(
        "standalone_hermes_cli_remains_an_automatic_role_candidate",
        |root| {
            let snapshot = snapshot();
            let path = root.to_str().unwrap();
            assert!(roles::automatic_candidates(&snapshot, path).is_empty());
            let cli = root.join("hermes");
            std::fs::write(&cli, "#!/bin/sh\nexit 0\n").unwrap();
            std::fs::set_permissions(&cli, std::fs::Permissions::from_mode(0o755)).unwrap();
            assert!(crate::resolve_command("hermes", path).is_some());
            assert_eq!(
                roles::automatic_candidates(&snapshot, path),
                expected_candidates()
            );

            let entry = bundle(root);
            std::fs::remove_file(entry).unwrap();
            assert_eq!(
                roles::automatic_candidates(&snapshot, path),
                expected_candidates()
            );
        },
    );
}
