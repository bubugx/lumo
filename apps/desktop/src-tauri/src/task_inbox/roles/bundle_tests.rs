use super::*;

#[tokio::test]
async fn failed_cline_desktop_probe_only_excludes_the_same_bundle() {
    const FIXTURE: &str = "LUMO_TEST_CLINE_BUNDLE_ROLE";
    let Some(local) = std::env::var_os(FIXTURE) else {
        // Desktop discovery uses process-wide installation roots.
        let tmp =
            crate::data_paths::scratch(&format!("cline-role-{}", uuid::Uuid::new_v4())).unwrap();
        let child = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "task_inbox::roles::bundle_tests::failed_cline_desktop_probe_only_excludes_the_same_bundle",
                "--nocapture",
            ])
            .env(FIXTURE, tmp.path())
            .env("LOCALAPPDATA", tmp.path())
            .env_remove("ProgramFiles")
            .output()
            .unwrap();
        let stdout = String::from_utf8_lossy(&child.stdout);
        assert!(
            child.status.success() && stdout.contains("1 passed"),
            "{stdout}{}",
            String::from_utf8_lossy(&child.stderr)
        );
        return;
    };
    let local = std::path::PathBuf::from(local);
    let path = local.to_str().unwrap();
    let root = local.join("Programs/Cline");
    std::fs::create_dir_all(&root).unwrap();
    std::fs::write(root.join("cline-app.exe"), "marker").unwrap();
    let entry = root.join("cline-cli.exe");
    std::fs::write(&entry, "invalid binary").unwrap();
    let snapshot = json!({
        "agents":[{"id":"cline","name":"Cline","protocol":"acp","command":"cline","args":["--acp"]}],
        "roles":[{"id":"dev","name":"Developer","agentId":"cline"}]
    });
    let agent = serde_json::from_value(snapshot["agents"][0].clone()).unwrap();
    assert_eq!(automatic_candidates(&snapshot, path).len(), 1);
    let result = crate::desktop_agents::detect(&agent, path).await;
    assert_eq!(result["readiness"], "unavailable");
    assert!(automatic_candidates(&snapshot, path).is_empty());

    // An independent CLI is unaffected. Replacing the desktop binary resets
    // the negative observation even before the next explicit probe.
    let cli = local.join("cline.cmd");
    std::fs::write(&cli, "@exit /b 0").unwrap();
    assert_eq!(automatic_candidates(&snapshot, path).len(), 1);
    std::fs::remove_file(cli).unwrap();
    assert!(automatic_candidates(&snapshot, path).is_empty());
    std::fs::write(entry, "new version").unwrap();
    assert_eq!(automatic_candidates(&snapshot, path).len(), 1);
}
