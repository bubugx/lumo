use super::*;

fn request(root: &std::path::Path) -> RunRequest {
    serde_json::from_value(json!({"runId":"cline-mcp", "sessionId":"cline-mcp", "cwd":root,
        "prompt":"test", "agent":{"id":"cline", "name":"Cline", "protocol":"acp",
            "command":"cline", "args":["--acp"], "env":{"CLINE_DIR":root}},
        "mcpServers":[
            {"name":"local", "command":"node", "args":["a file.mjs"], "env":{"TOKEN":"child-secret"}},
            {"name":"remote", "type":"http", "url":"https://example.com/mcp", "http_headers":{"Authorization":"Bearer remote-secret"}},
            {"name":"legacy", "type":"sse", "url":"https://example.com/sse"}
        ]})).unwrap()
}

fn settings_file(cmd: &Command) -> PathBuf {
    cmd.as_std()
        .get_envs()
        .find(|(key, _)| *key == "CLINE_MCP_SETTINGS_PATH")
        .and_then(|(_, value)| value)
        .unwrap()
        .into()
}

#[test]
fn native_settings_merge_all_transports_and_live_only_with_the_child() {
    let root = crate::data_paths::scratch(&format!("cline-mcp-{}", uuid::Uuid::new_v4())).unwrap();
    let req = request(root.path());
    let source = super::super::cline::mcp_settings_path(&req.agent, Some(root.path())).unwrap();
    fs::create_dir_all(source.parent().unwrap()).unwrap();
    let original = json!({"future":true,"mcpServers":{
        "native":{"transport":{"type":"stdio","command":"native"},"disabled":true},
        "local":{"command":"old"}
    }})
    .to_string();
    fs::write(&source, &original).unwrap();
    let before = crate::agent_storage::connection_stamp(&req.agent, &None, root.path()).unwrap();
    let mut cmd = Command::new("cline");
    let lease = configure(&mut cmd, &req).unwrap().unwrap();
    let file = settings_file(&cmd);
    let saved: Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
    assert_eq!(saved["future"], true);
    assert_eq!(saved["mcpServers"]["native"]["disabled"], true);
    assert_eq!(saved["mcpServers"]["local"]["command"], "node");
    assert_eq!(saved["mcpServers"]["local"]["cwd"], json!(root.path()));
    assert_eq!(saved["mcpServers"]["local"]["env"]["TOKEN"], "child-secret");
    assert_eq!(saved["mcpServers"]["remote"]["type"], "streamableHttp");
    assert_eq!(
        saved["mcpServers"]["remote"]["headers"]["Authorization"],
        "Bearer remote-secret"
    );
    assert_eq!(saved["mcpServers"]["legacy"]["type"], "sse");
    assert!(lease.secrets.contains(&"remote-secret".into()));
    assert!(lease.secrets.contains(&"child-secret".into()));
    assert!(cmd
        .as_std()
        .get_envs()
        .any(|(key, value)| key == "CLINE_SESSION_BACKEND_MODE"
            && value == Some(std::ffi::OsStr::new("local"))));
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            fs::metadata(&file).unwrap().permissions().mode() & 0o777,
            0o600
        );
        assert_eq!(
            fs::metadata(file.parent().unwrap())
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o700
        );
    }
    let mut other = Command::new("cline");
    let mut other_req = req.clone();
    other_req.mcp_servers[0]["args"] = json!(["different-session.mjs"]);
    let other_lease = configure(&mut other, &other_req).unwrap().unwrap();
    assert_ne!(file, settings_file(&other));
    let other_saved: Value =
        serde_json::from_slice(&fs::read(settings_file(&other)).unwrap()).unwrap();
    assert_eq!(
        other_saved["mcpServers"]["local"]["args"],
        json!(["different-session.mjs"])
    );
    assert_eq!(
        serde_json::from_slice::<Value>(&fs::read(&file).unwrap()).unwrap(),
        saved
    );
    drop(lease);
    assert!(!file.exists());
    assert!(settings_file(&other).exists());
    drop(other_lease);
    assert_eq!(fs::read_to_string(&source).unwrap(), original);
    assert_eq!(
        crate::agent_storage::connection_stamp(&req.agent, &None, root.path()).unwrap(),
        before
    );
    fs::write(&source, "{\"mcpServers\":{}}").unwrap();
    assert_ne!(
        crate::agent_storage::connection_stamp(&req.agent, &None, root.path()).unwrap(),
        before
    );
}

#[test]
fn native_paths_follow_explicit_cli_options_and_malformed_settings_fail_closed() {
    let root =
        crate::data_paths::scratch(&format!("cline-paths-{}", uuid::Uuid::new_v4())).unwrap();
    let mut req = request(root.path());
    req.agent.args.extend([
        "--config".into(),
        root.path().join("custom").to_string_lossy().into_owned(),
    ]);
    assert!(super::super::cline::settings_path(&req.agent, None)
        .unwrap()
        .ends_with("custom/data/settings/providers.json"));
    req.agent.args.push(format!(
        "--data-dir={}",
        root.path().join("data-override").display()
    ));
    assert!(super::super::cline::settings_path(&req.agent, None)
        .unwrap()
        .ends_with("data-override/settings/providers.json"));
    let source = root.path().join("explicit.json");
    req.agent.env.insert(
        "CLINE_MCP_SETTINGS_PATH".into(),
        source.to_string_lossy().into_owned(),
    );
    assert_eq!(
        super::super::cline::mcp_settings_path(&req.agent, Some(root.path())).unwrap(),
        source
    );
    req.agent
        .env
        .insert("CLINE_MCP_SETTINGS_PATH".into(), "relative-mcp.json".into());
    assert_eq!(
        super::super::cline::mcp_settings_path(&req.agent, Some(root.path())).unwrap(),
        root.path().join("relative-mcp.json")
    );
    req.agent.env.insert(
        "CLINE_MCP_SETTINGS_PATH".into(),
        source.to_string_lossy().into_owned(),
    );
    for invalid in [
        "null",
        "[]",
        "\"secret-invalid-input\"",
        "{\"mcpServers\":\"secret-invalid-input\"}",
    ] {
        fs::write(&source, invalid).unwrap();
        let error = configure(&mut Command::new("cline"), &req).err().unwrap();
        assert!(error.contains("mcpServers"));
        assert!(!error.contains("secret-invalid-input"));
    }
    req.mcp_servers.clear();
    let mut cmd = Command::new("cline");
    assert!(configure(&mut cmd, &req).unwrap().is_none());
    assert_eq!(cmd.as_std().get_envs().count(), 0);
    req = request(root.path());
    req.agent.id = "other".into();
    assert!(configure(&mut cmd, &req).unwrap().is_none());
}
