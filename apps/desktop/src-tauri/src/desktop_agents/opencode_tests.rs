use super::*;
use std::os::unix::fs::PermissionsExt;

fn original() -> Agent {
    serde_json::from_value(json!({
        "id":"opencode","name":"OpenCode","command":"opencode","args":["acp"],"protocol":"acp"
    }))
    .unwrap()
}

fn executable(path: &std::path::Path, body: &str) {
    std::fs::write(path, body).unwrap();
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).unwrap();
}

fn bundle(root: PathBuf) -> Candidate {
    let candidate = opencode_candidate(root);
    std::fs::create_dir_all(candidate.root.join("Contents/MacOS")).unwrap();
    std::fs::create_dir_all(candidate.root.join("Contents/Resources")).unwrap();
    std::fs::write(
        candidate.root.join(candidate.marker),
        "GUI fixture, not an ACP entry",
    )
    .unwrap();
    candidate
}

#[test]
fn default_opencode_fallback_preserves_explicit_configuration() {
    assert!(default_agent(&original()));
    let changes: [fn(&mut Agent); 6] = [
        |a| a.id = "custom".into(),
        |a| a.command = "/custom/opencode".into(),
        |a| a.args.push("--custom".into()),
        |a| a.protocol = "claude".into(),
        |a| a.instance_id = Some("other-account".into()),
        |a| {
            a.env.insert("OPENCODE_CONFIG".into(), "custom.json".into());
        },
    ];
    for change in changes {
        let mut agent = original();
        change(&mut agent);
        assert!(!default_agent(&agent));
    }
}

#[tokio::test]
async fn macos_bundle_detection_uses_resources_cli_and_only_initializes_acp() {
    let temp =
        crate::data_paths::scratch(&format!("opencode-macos-{}", uuid::Uuid::new_v4())).unwrap();
    let candidate = bundle(temp.path().join("用户 应用/OpenCode.app"));
    let program = candidate.root.join(candidate.entry);
    let unexpected = temp.path().join("unexpected-session-request");
    executable(&program, &format!(
        "#!/bin/sh\n[ \"$1\" = acp ] || exit 4\nread request\ncase \"$request\" in *'\"method\":\"initialize\"'*) ;; *) exit 5 ;; esac\nprintf '%s\\n' '{{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{{\"protocolVersion\":1,\"agentInfo\":{{\"version\":\"2.6.7\"}}}}}}'\nif read request; then printf '%s' \"$request\" > '{}'; fi\n",
        unexpected.display()
    ));
    let agent = original();
    let selected = locate_in(&agent, std::slice::from_ref(&candidate))
        .unwrap()
        .unwrap();
    assert_eq!(
        dunce::canonicalize(&selected).unwrap(),
        dunce::canonicalize(&program).unwrap()
    );
    let detection = detect_in(&agent, "/usr/bin:/bin", &[candidate]).await;
    assert_eq!(detection["installed"], true, "{detection}");
    assert_eq!(detection["desktopBundle"], true);
    assert_eq!(detection["path"], selected);
    assert_eq!(detection["version"], "2.6.7");
    assert_eq!(detection["readiness"], "unknown");
    assert!(!unexpected.exists());
    let mut launch = agent;
    apply(&mut launch, selected).unwrap();
    assert_eq!(launch.args, ["acp"]);
    assert_eq!(launch.command, detection["path"].as_str().unwrap());
}

#[tokio::test]
async fn incomplete_or_incompatible_macos_bundles_are_not_runnable() {
    let temp = crate::data_paths::scratch(&format!("opencode-incomplete-{}", uuid::Uuid::new_v4()))
        .unwrap();
    let candidate = bundle(temp.path().join("OpenCode.app"));
    let program = candidate.root.join(candidate.entry);
    let missing = detect_in(
        &original(),
        "/usr/bin:/bin",
        std::slice::from_ref(&candidate),
    )
    .await;
    assert_eq!(missing["installed"], false);
    assert_eq!(missing["desktopBundle"], true);
    executable(&program, "#!/bin/sh\nexit 1\n");
    std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o644)).unwrap();
    assert!(entry(&candidate).is_none());
    std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
    let incompatible = detect_in(&original(), "/usr/bin:/bin", &[candidate]).await;
    assert_eq!(incompatible["installed"], false);
    assert_eq!(incompatible["readiness"], "unavailable");
}

#[test]
fn later_complete_app_is_used_and_private_symlinks_cannot_escape() {
    let temp =
        crate::data_paths::scratch(&format!("opencode-installations-{}", uuid::Uuid::new_v4()))
            .unwrap();
    let user = bundle(temp.path().join("user/OpenCode.app"));
    let system = bundle(temp.path().join("system/OpenCode.app"));
    let program = system.root.join(system.entry);
    executable(&program, "#!/bin/sh\nexit 0\n");
    assert_eq!(
        locate_in(&original(), &[user, system]).unwrap().unwrap(),
        program.to_str().unwrap()
    );
    let candidate = bundle(temp.path().join("linked/OpenCode.app"));
    std::os::unix::fs::symlink(&program, candidate.root.join(candidate.entry)).unwrap();
    assert!(entry(&candidate).is_none());
}

#[tokio::test]
async fn standalone_cli_remains_first_and_custom_missing_commands_do_not_fall_back() {
    let temp = crate::data_paths::scratch(&format!("opencode-cli-first-{}", uuid::Uuid::new_v4()))
        .unwrap();
    let program = temp.path().join("opencode");
    executable(&program, "#!/bin/sh\nexit 0\n");
    let mut agent = original();
    crate::prepare_agent_launch(&mut agent, temp.path().to_str().unwrap())
        .await
        .unwrap();
    assert_eq!(
        dunce::canonicalize(agent.command).unwrap(),
        dunce::canonicalize(program).unwrap()
    );
    let mut custom = original();
    custom.command = temp
        .path()
        .join("missing-custom-opencode")
        .to_str()
        .unwrap()
        .into();
    assert!(crate::prepare_agent_launch(&mut custom, "/usr/bin:/bin")
        .await
        .is_err());
}
