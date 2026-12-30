use super::*;

#[cfg(target_os = "macos")]
#[path = "opencode_tests.rs"]
mod opencode;

#[cfg(target_os = "macos")]
#[tokio::test]
#[ignore = "requires an installed OpenCode desktop app; ACP initialize only, no model request"]
async fn installed_opencode_desktop_detects_and_prepares_the_same_acp_entry() {
    let original: Agent = serde_json::from_value(json!({
        "id":"opencode","name":"OpenCode","command":"opencode","args":["acp"],"protocol":"acp"
    }))
    .unwrap();
    let detection = detect(&original, "/usr/bin:/bin:/usr/sbin:/sbin").await;
    assert_eq!(detection["installed"], true, "{detection}");
    assert_eq!(detection["desktopBundle"], true, "{detection}");
    let mut launch = original;
    crate::prepare_agent_launch(&mut launch, "/usr/bin:/bin:/usr/sbin:/sbin")
        .await
        .unwrap();
    assert_eq!(
        dunce::canonicalize(launch.command).unwrap(),
        dunce::canonicalize(detection["path"].as_str().unwrap()).unwrap()
    );
    assert_eq!(launch.args, ["acp"]);
}

fn agent(id: &str) -> Agent {
    let (command, args) = match id {
        "pi-roam" => ("pi-roam", vec![]),
        "pi" => ("pi-acp", vec![]),
        "cline" => ("cline", vec!["--acp"]),
        "omp" => ("omp", vec!["acp"]),
        "hermes" => ("hermes", vec!["acp"]),
        "kimi" => ("kimi", vec!["acp"]),
        "kimi-code" => ("kimi", vec!["acp"]),
        _ => unreachable!(),
    };
    serde_json::from_value(
        json!({"id":id,"name":id,"command":command,"args":args,"protocol":"acp"}),
    )
    .unwrap()
}

#[test]
fn only_unmodified_builtin_launches_can_reuse_a_desktop_runtime() {
    for id in [
        "pi",
        "pi-roam",
        "omp",
        "hermes",
        "cline",
        "kimi",
        "kimi-code",
    ] {
        let original = agent(id);
        assert!(default_agent(&original));
        let mut custom = original.clone();
        custom.command = "/custom/agent".into();
        assert!(!default_agent(&custom));
        let mut custom = original.clone();
        custom.args.push("--custom".into());
        assert!(!default_agent(&custom));
        let mut custom = original.clone();
        custom.protocol = "zcode".into();
        assert!(!default_agent(&custom));
        let mut custom = original.clone();
        custom.instance_id = Some(uuid::Uuid::new_v4().to_string());
        assert!(!default_agent(&custom));
        let mut custom = original;
        custom.env.insert("CUSTOM_HOME".into(), "/account".into());
        assert!(default_agent(&custom));
        assert!(guide(&custom).contains(if id == "pi-roam" { "官方 Pi Roam" } else { "安装管理" }));
    }
}

#[tokio::test]
async fn standalone_cli_precedes_installed_desktop_and_custom_commands_never_fall_back() {
    let temp =
        crate::data_paths::scratch(&format!("desktop-cli-priority-{}", uuid::Uuid::new_v4()))
            .unwrap();
    let path = temp.path().to_str().unwrap();
    for id in ["pi", "omp", "hermes", "cline", "kimi-code"] {
        let mut a = agent(id);
        let file = temp.path().join(format!(
            "{}{}",
            a.command,
            if cfg!(windows) { ".cmd" } else { "" }
        ));
        std::fs::write(&file, "path resolution fixture").unwrap();
        let original_args = a.args.clone();
        crate::prepare_agent_launch(&mut a, path).await.unwrap();
        assert_eq!(
            dunce::canonicalize(a.command).unwrap(),
            dunce::canonicalize(file).unwrap()
        );
        assert_eq!(a.args, original_args);

        let mut a = agent(id);
        a.command = temp
            .path()
            .join("missing-custom-agent")
            .to_str()
            .unwrap()
            .into();
        assert!(crate::prepare_agent_launch(&mut a, path).await.is_err());
    }
}

#[test]
fn gui_only_installations_fail_and_later_complete_installations_can_be_used() {
    let temp =
        crate::data_paths::scratch(&format!("desktop-agents-{}", uuid::Uuid::new_v4())).unwrap();
    let candidates: Vec<_> = ["用户 安装", "system"]
        .map(|folder| Candidate {
            root: temp.path().join(folder),
            entry: "native-agent",
            marker: "desktop-app",
        })
        .into();
    let mut a = agent("cline");
    assert_eq!(locate_in(&a, &candidates).unwrap(), None);
    for c in &candidates {
        std::fs::create_dir_all(&c.root).unwrap();
        std::fs::write(c.root.join(c.marker), "GUI").unwrap();
    }
    assert!(locate_in(&a, &candidates).unwrap_err().contains("独立 CLI"));
    let runtime = candidates[1].root.join(candidates[1].entry);
    std::fs::write(&runtime, "test runtime").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert!(entry(&candidates[1]).is_none());
        std::fs::set_permissions(&runtime, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    let found = locate_in(&a, &candidates).unwrap().unwrap();
    assert_eq!(
        dunce::canonicalize(found).unwrap(),
        dunce::canonicalize(runtime).unwrap()
    );
    a.command = "/configured/cline".into();
    assert_eq!(locate_in(&a, &candidates).unwrap(), None);
}

#[cfg(unix)]
#[test]
fn private_entry_cannot_escape_its_app_bundle() {
    let temp = crate::data_paths::scratch(&format!("desktop-agent-link-{}", uuid::Uuid::new_v4()))
        .unwrap();
    let c = Candidate {
        root: temp.path().join("app"),
        entry: "agent",
        marker: "gui",
    };
    std::fs::create_dir(&c.root).unwrap();
    std::fs::write(c.root.join(c.marker), "GUI").unwrap();
    std::os::unix::fs::symlink("/bin/sh", c.root.join(c.entry)).unwrap();
    assert!(entry(&c).is_none());
}

#[cfg(unix)]
#[tokio::test]
async fn bundled_acp_probe_preserves_flags_and_environment_without_creating_sessions() {
    use std::os::unix::fs::PermissionsExt;
    let temp =
        crate::data_paths::scratch(&format!("desktop-agent-acp-{}", uuid::Uuid::new_v4())).unwrap();
    let script = temp.path().join("内置 Agent");
    std::fs::write(&script, "#!/bin/sh\n[ \"$1\" = --acp ] && [ \"$CUSTOM_ACCOUNT\" = existing ] || exit 4\nread request\ncase \"$request\" in *'\"method\":\"initialize\"'*) ;; *) exit 5 ;; esac\nprintf '%s\\n' '{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{\"protocolVersion\":1,\"agentInfo\":{\"version\":\"3.0.77\"}}}'\nif read unexpected; then printf '%s' \"$unexpected\" > \"$EXTRA_REQUEST\"; fi\n").unwrap();
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
    let unexpected = temp.path().join("unexpected");
    let mut a = agent("cline");
    a.command = script.to_str().unwrap().into();
    a.env.insert("CUSTOM_ACCOUNT".into(), "existing".into());
    a.env
        .insert("EXTRA_REQUEST".into(), unexpected.to_str().unwrap().into());
    assert_eq!(
        crate::cli_install::probe::verify_acp(&a, "/usr/bin:/bin")
            .await
            .unwrap(),
        "3.0.77"
    );
    assert!(!unexpected.exists());
    a.args = vec!["app-server".into()];
    assert!(crate::cli_install::probe::verify_acp(&a, "/usr/bin:/bin")
        .await
        .is_err());
}

#[cfg(target_os = "macos")]
#[tokio::test]
#[ignore = "requires an installed Pi Roam desktop application"]
async fn installed_pi_roam_uses_its_native_bridge_without_an_acp_adapter() {
    let original = agent("pi-roam");
    let command = locate(&original).unwrap().expect("installed Pi Roam");
    let mut launch = original.clone();
    apply(&mut launch, command).unwrap();
    assert!(pi_roam::is_bridge(&launch));
    assert!(launch.command.ends_with(pi_roam::NODE));
    let detection = detect(&original, "/usr/bin:/bin").await;
    assert_eq!(detection["installed"], true, "{detection}");
    assert_eq!(detection["desktopBundle"], true);
    assert_ne!(detection["readiness"], "unavailable", "{detection}");
    assert!(!launch.args.iter().any(|arg| arg == "pi-acp"));
}

#[test]
fn cline_acp_borrows_saved_api_provider_without_changing_the_agent_or_files() {
    let temp =
        crate::data_paths::scratch(&format!("cline-config-{}", uuid::Uuid::new_v4())).unwrap();
    let settings = temp.path().join("data/settings");
    std::fs::create_dir_all(&settings).unwrap();
    let file = settings.join("providers.json");
    let saved = json!({"version":1,"lastUsedProvider":"gemini","providers":{
        "gemini":{"settings":{"provider":"gemini","apiKey":"fixture-saved-key","model":"fixture-model"}},
        "openai":{"settings":{"provider":"openai","apiKey":"other-key"}}
    }}).to_string();
    std::fs::write(&file, &saved).unwrap();
    let mut a = agent("cline");
    a.env
        .insert("CLINE_DIR".into(), temp.path().to_str().unwrap().into());
    let original = serde_json::to_value(&a).unwrap();
    let mut command = tokio::process::Command::new("cline");
    let secrets = super::configure(&mut command, &a, None).unwrap();
    let environment: std::collections::HashMap<_, _> = command
        .as_std()
        .get_envs()
        .map(|(key, value)| {
            (
                key.to_string_lossy().into_owned(),
                value.unwrap().to_string_lossy().into_owned(),
            )
        })
        .collect();
    assert_eq!(
        environment.get("CLINE_PROVIDER").map(String::as_str),
        Some("gemini")
    );
    assert_eq!(
        environment.get("CLINE_API_KEY").map(String::as_str),
        Some("fixture-saved-key")
    );
    assert_eq!(
        environment.get("CLINE_MODEL").map(String::as_str),
        Some("fixture-model")
    );
    assert!(secrets.contains(&"fixture-saved-key".to_string()));
    assert_eq!(serde_json::to_value(&a).unwrap(), original);
    assert_eq!(std::fs::read_to_string(file).unwrap(), saved);
}


#[test]
fn cline_config_respects_explicit_settings_and_never_guesses_between_accounts() {
    let temp =
        crate::data_paths::scratch(&format!("cline-selection-{}", uuid::Uuid::new_v4())).unwrap();
    let file = temp.path().join("custom-providers.json");
    let mut a = agent("cline");
    a.env.insert(
        "CLINE_PROVIDER_SETTINGS_PATH".into(),
        file.to_str().unwrap().into(),
    );
    let saved = json!({"version":1,"providers":{
        "gemini":{"settings":{"apiKey":"gemini-key","model":"saved-model"}},
        "openai":{"settings":{"apiKey":"openai-key"}}
    }});
    std::fs::write(&file, saved.to_string()).unwrap();
    let mut command = tokio::process::Command::new("cline");
    assert!(configure(&mut command, &a, None).unwrap().is_empty());
    assert_eq!(command.as_std().get_envs().count(), 0);
    a.env.insert("CLINE_PROVIDER".into(), "gemini".into());
    a.env.insert("CLINE_MODEL".into(), "explicit-model".into());
    let before = crate::agent_storage::connection_stamp(&a, &None, temp.path()).unwrap();
    assert_eq!(configure(&mut command, &a, None).unwrap(), ["gemini-key"]);
    assert!(!command
        .as_std()
        .get_envs()
        .any(|(key, _)| key == "CLINE_MODEL"));
    let mut changed = saved;
    changed["providers"]["gemini"]["settings"]["apiKey"] = json!("rotated-key");
    std::fs::write(&file, changed.to_string()).unwrap();
    assert_ne!(
        before,
        crate::agent_storage::connection_stamp(&a, &None, temp.path()).unwrap()
    );
    a.env.insert("CLINE_API_KEY".into(), "explicit-key".into());
    let mut command = tokio::process::Command::new("cline");
    assert_eq!(configure(&mut command, &a, None).unwrap(), ["explicit-key"]);
    assert_eq!(command.as_std().get_envs().count(), 0);
    a.env.remove("CLINE_API_KEY");
    a.args.push("--custom".into());
    assert!(configure(&mut command, &a, None).unwrap().is_empty());
}


#[test]
fn cline_syncs_multiple_saved_providers_and_routes_qualified_models_to_their_own_credentials() {
    let temp =
        crate::data_paths::scratch(&format!("cline-providers-{}", uuid::Uuid::new_v4())).unwrap();
    let file = temp.path().join("providers.json");
    std::fs::write(&file, json!({"version":1,"providers":{
        "gemini":{"settings":{"provider":"gemini","apiKey":"gemini-only"},"updatedAt":"2026-12-26T04:35:46Z"},
        "deepseek":{"settings":{"provider":"deepseek","apiKey":"deepseek-only"},"updatedAt":"2026-12-26T05:25:36Z"}
    }}).to_string()).unwrap();
    let mut a = agent("cline");
    a.env.insert(
        "CLINE_PROVIDER_SETTINGS_PATH".into(),
        file.to_str().unwrap().into(),
    );
    let catalog = super::cline::catalog(&a, None).unwrap().unwrap();
    assert_eq!(catalog.providers, ["deepseek", "gemini"]);
    assert_eq!(catalog.default.as_deref(), Some("deepseek"));
    for (model, provider, key) in [
        (None, "deepseek", "deepseek-only"),
        (
            Some("cline/deepseek/shared-model"),
            "deepseek",
            "deepseek-only",
        ),
        (Some("cline/gemini/shared-model"), "gemini", "gemini-only"),
    ] {
        let mut command = tokio::process::Command::new("cline");
        assert_eq!(configure(&mut command, &a, model).unwrap(), [key]);
        let env: std::collections::HashMap<_, _> = command.as_std().get_envs().collect();
        assert_eq!(
            env[std::ffi::OsStr::new("CLINE_PROVIDER")],
            Some(std::ffi::OsStr::new(provider))
        );
    }
    a.env.insert("CLINE_PROVIDER".into(), "gemini".into());
    assert!(super::cline::catalog(&a, None).unwrap().is_none());
    assert!(configure(
        &mut tokio::process::Command::new("cline"),
        &a,
        Some("cline/deepseek/model")
    )
    .is_err());
}

#[test]
fn cline_does_not_guess_a_default_when_another_provider_has_no_saved_timestamp() {
    let temp = crate::data_paths::scratch(&format!("cline-undated-{}", uuid::Uuid::new_v4())).unwrap();
    let file = temp.path().join("providers.json");
    let mut a = agent("cline");
    a.env.insert("CLINE_PROVIDER_SETTINGS_PATH".into(), file.to_string_lossy().into_owned());
    std::fs::write(&file, json!({"providers":{
        "dated":{"settings":{"apiKey":"fixture-dated-key"},"updatedAt":"2026-12-26T04:35:46Z"},
        "undated":{"settings":{"apiKey":"fixture-undated-key"}}
    }}).to_string()).unwrap();
    let catalog = cline::catalog(&a, None).unwrap().unwrap();
    assert!(catalog.default.is_none());
    let mut command = tokio::process::Command::new("cline");
    assert!(configure(&mut command, &a, None).unwrap().is_empty());
    assert_eq!(command.as_std().get_envs().count(), 0);
}

#[test]
fn cline_relative_settings_sources_use_the_launch_directory() {
    let task = std::env::temp_dir().join("lumo-cline-relative-task");
    let host = std::env::current_dir().unwrap();
    for (args, variable, relative) in [
        (
            vec!["--data-dir", "relative"],
            None,
            "relative/settings/providers.json",
        ),
        (
            vec!["--data-dir=relative"],
            None,
            "relative/settings/providers.json",
        ),
        (
            vec!["--config", "relative"],
            None,
            "relative/data/settings/providers.json",
        ),
        (
            vec!["--config=relative"],
            None,
            "relative/data/settings/providers.json",
        ),
        (
            vec![],
            Some("CLINE_DATA_DIR"),
            "relative/settings/providers.json",
        ),
        (
            vec![],
            Some("CLINE_DIR"),
            "relative/data/settings/providers.json",
        ),
        (vec![], Some("CLINE_PROVIDER_SETTINGS_PATH"), "relative"),
    ] {
        let mut a = agent("cline");
        for key in [
            "CLINE_DATA_DIR",
            "CLINE_DIR",
            "CLINE_PROVIDER_SETTINGS_PATH",
        ] {
            a.env.insert(key.into(), String::new());
        }
        a.args.extend(args.into_iter().map(str::to_owned));
        if let Some(key) = variable {
            a.env.insert(key.into(), "relative".into());
        }
        assert_eq!(
            cline::settings_path(&a, Some(&task)).unwrap(),
            task.join(relative)
        );
        assert_eq!(cline::settings_path(&a, None).unwrap(), host.join(relative));
        assert_eq!(
            cline::settings_path(&a, Some(std::path::Path::new("task"))).unwrap(),
            host.join("task").join(relative)
        );
        let absolute = task.join("explicit-providers.json");
        a.env.insert(
            "CLINE_PROVIDER_SETTINGS_PATH".into(),
            absolute.to_string_lossy().into_owned(),
        );
        assert_eq!(cline::settings_path(&a, Some(&host)).unwrap(), absolute);
    }
}

#[test]
fn hermes_bundled_tools_match_desktop_and_explicit_overrides_are_preserved() {
    let mut a = agent("hermes");
    let entry = PathBuf::from("/apps/Hermes Agent.app/agent-payload/bin/hermes");
    apply(&mut a, entry.to_str().unwrap().into()).unwrap();
    assert_eq!(
        PathBuf::from(&a.env["HERMES_RUNTIME_DIR"]),
        entry.parent().unwrap().parent().unwrap().join("tools")
    );
    a.env
        .insert("HERMES_RUNTIME_DIR".into(), "/custom/tools".into());
    apply(&mut a, entry.to_str().unwrap().into()).unwrap();
    assert_eq!(a.env["HERMES_RUNTIME_DIR"], "/custom/tools");
}

/// Opt-in checks against installed vendor apps; no model request or real credentials.
#[cfg(target_os = "macos")]
#[tokio::test]
#[ignore = "requires an installed Cline desktop app"]
async fn installed_cline_desktop_uses_the_same_entry_for_detection_and_launch() {
    check_installed_desktop("cline").await;
}

#[cfg(target_os = "macos")]
#[tokio::test]
#[ignore = "requires an installed Hermes Agent desktop app"]
async fn installed_hermes_desktop_uses_the_same_entry_for_detection_and_launch() {
    check_installed_desktop("hermes").await;
}

#[cfg(target_os = "macos")]
async fn check_installed_desktop(id: &str) {
    let temp =
        crate::data_paths::scratch(&format!("desktop-real-{}", uuid::Uuid::new_v4())).unwrap();
    let mut a = agent(id);
    for (variable, suffix) in [
        ("CLINE_DIR", "config"),
        ("CLINE_DATA_DIR", "data"),
        ("CLINE_HUB_DISCOVERY_PATH", "hub.json"),
        ("HERMES_HOME", "hermes"),
        ("PYTHONPYCACHEPREFIX", "pycache"),
    ] {
        a.env.insert(
            variable.into(),
            temp.path().join(suffix).to_str().unwrap().into(),
        );
    }
    let path = "/usr/bin:/bin:/usr/sbin:/sbin";
    // Exercise the fallback directly without changing any installed CLI links.
    // The ordinary launch path still gives a previously registered CLI priority.
    let mut bundled = a.clone();
    prepare(&mut bundled).unwrap();
    let mut launch = a.clone();
    let search = crate::prepare_agent_launch(&mut launch, path)
        .await
        .unwrap();
    let detection = detect(&a, path).await;
    assert_eq!(detection["installed"], true, "{detection}");
    assert_eq!(detection["desktopBundle"], true);
    assert_eq!(detection["readiness"], "unknown");
    assert_eq!(Some(bundled.command.as_str()), detection["path"].as_str());
    assert_eq!(
        dunce::canonicalize(&launch.command).unwrap(),
        dunce::canonicalize(&bundled.command).unwrap(),
        "a desktop-created CLI alias must resolve to the same bundled runtime"
    );
    assert_eq!(launch.args, a.args);
    for (key, value) in &a.env {
        assert_eq!(launch.env.get(key), Some(value));
    }
    if id == "hermes" {
        assert!(PathBuf::from(&bundled.env["HERMES_RUNTIME_DIR"]).is_dir());
        assert_eq!(
            launch.env.get("HERMES_RUNTIME_DIR"),
            bundled.env.get("HERMES_RUNTIME_DIR")
        );
    }
    assert!(!search.is_empty());
}

#[tokio::test]
#[ignore = "requires the installed official Kimi Code CLI; no model inference"]
async fn installed_kimi_code_initializes_and_preserves_native_login_errors() {
    let root = crate::data_paths::scratch(&format!("kimi-code-live-{}", uuid::Uuid::new_v4())).unwrap();
    let mut launch = agent("kimi-code");
    let path = crate::prepare_agent_launch(&mut launch, &crate::shell_path()).await.unwrap();
    assert!(!is_bridge(&launch));
    assert!(!crate::cli_install::probe::verify_acp(&launch, &path).await.unwrap().is_empty());
    match crate::engine::discover_models(launch, root.path().to_string_lossy().into_owned(), path, None, None).await {
        Ok(items) => { eprintln!("Kimi Code native catalog: {} models", items.len()); assert!(!items.is_empty(), "the authenticated CLI must expose its native model catalog"); },
        Err(error) => { assert!(error.to_lowercase().contains("auth") || error.contains("登录"), "native login must remain explicit: {error}"); eprintln!("Kimi Code requires native login; no model inference requested"); },
    }
}

#[tokio::test]
#[ignore = "requires an installed Kimi chat desktop with a configured native Agent; no model inference"]
async fn installed_kimi_chat_uses_its_own_runtime_and_detects_without_a_cli() {
    let original = agent("kimi");
    let detected = detect(&original, "/usr/bin:/bin").await;
    assert_eq!(detected["installed"], true, "{detected}");
    assert_eq!(detected["desktopBundle"], true);
    assert!(detected["version"].as_str().unwrap().contains("Kimi 聊天"));
    let mut launch = original;
    prepare(&mut launch).unwrap();
    assert!(kimi::is_bridge(&launch));
    assert_eq!(detected["path"], launch.command);
    assert!(kimi::config_path(&launch)
        .unwrap()
        .ends_with("kimi-desktop/daimon-share/daimon/config.json"));
}

#[tokio::test]
async fn default_kimi_chat_does_not_launch_a_kimi_code_cli_with_the_same_name() {
    let temp = crate::data_paths::scratch(&format!("kimi-cli-shadow-{}", uuid::Uuid::new_v4())).unwrap();
    let cli = temp.path().join(if cfg!(windows) { "kimi.cmd" } else { "kimi" });
    std::fs::write(&cli, "CLI discovery fixture").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&cli, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    let mut launch = agent("kimi");
    let bundle = locate(&launch).ok().flatten();
    let result = crate::prepare_agent_launch(&mut launch, &temp.path().to_string_lossy()).await;
    if bundle.is_some() {
        result.unwrap();
        assert!(kimi::is_bridge(&launch));
    } else {
        assert!(result.is_err(), "a Code CLI must not masquerade as the chat desktop");
    }
    assert_ne!(launch.command, cli.to_string_lossy());
    let mut custom = agent("kimi");
    custom.command = cli.to_string_lossy().into_owned();
    crate::prepare_agent_launch(&mut custom, &temp.path().to_string_lossy()).await.unwrap();
    assert_eq!(dunce::canonicalize(custom.command).unwrap(), dunce::canonicalize(cli).unwrap());
}
