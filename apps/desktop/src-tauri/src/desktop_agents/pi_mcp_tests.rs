use super::*;

#[cfg(windows)]
#[test]
fn windows_wrapper_uses_user_temp_only_when_cmd_cannot_reach_the_batch_file() {
    use std::os::windows::ffi::OsStrExt;
    let name = format!("pi-mcp-{}", uuid::Uuid::new_v4());
    let root = PathBuf::from(r"C:\临时 🐈");
    let suffix = root.join("x").join(&name).join("pi.cmd");
    let n = 260 - suffix.as_os_str().encode_wide().count();
    let short = root.join("a".repeat(n));
    let long = root.join("a".repeat(n + 1));
    let local = PathBuf::from(r"C:\本地 用户");
    assert_eq!(wrapper_parent(short.clone(), &name, Some(local.clone())).unwrap(), short);
    assert_eq!(wrapper_parent(long.clone(), &name, Some(local.clone())).unwrap(), local.join("Temp/lumo"));
    assert!(wrapper_parent(long.clone(), &name, None).is_err());
    assert!(wrapper_parent(long.clone(), &name, Some("relative".into())).is_err());
    assert!(wrapper_parent(long.clone(), &name, Some(long)).is_err());
}

#[test]
fn pi_acp_mcp_config_is_private_and_uses_an_explicit_session_extension() {
    #[cfg(unix)]
    use std::os::unix::fs::PermissionsExt;
    let root = crate::data_paths::scratch(&format!("pi-mcp-{}", uuid::Uuid::new_v4())).unwrap();
    let package = root
        .path()
        .join("node_modules/@earendil-works/pi-coding-agent");
    let bin = package.join("bin");
    std::fs::create_dir_all(&bin).unwrap();
    std::fs::create_dir_all(&package).unwrap();
    std::fs::write(
        package.join("package.json"),
        r#"{"name":"@earendil-works/pi-coding-agent"}"#,
    )
    .unwrap();
    let pi = bin.join(if cfg!(windows) { "pi.cmd" } else { "pi" });
    let acp = bin.join(if cfg!(windows) { "pi-acp.cmd" } else { "pi-acp" });
    let node = bin.join(if cfg!(windows) { "node.exe" } else { "node" });
    std::fs::write(&pi, "pi").unwrap();
    std::fs::write(&acp, "pi-acp").unwrap();
    std::fs::write(&node, "node").unwrap();
    for file in [&pi, &acp, &node] {
        #[cfg(unix)]
        std::fs::set_permissions(file, std::fs::Permissions::from_mode(0o755)).unwrap();
        #[cfg(not(unix))]
        let _ = file;
    }
    let req: RunRequest = serde_json::from_value(json!({
        "runId":"pi-mcp", "sessionId":"pi-mcp", "cwd":root.path(), "prompt":"test",
        "agent":{"id":"pi","name":"Pi (ACP)","protocol":"acp","command":acp,"args":[],"env":{"PATH":bin}},
        "mcpServers":[{"name":"probe", "command":"node", "args":["probe.mjs"], "env":{"TOKEN":"secret"}},
            {"name":"remote", "type":"http", "url":"https://example.com/mcp"}]
    })).unwrap();
    let mut command = Command::new("pi-acp");
    let lease = configure(&mut command, &req, bin.to_str().unwrap())
        .unwrap()
        .unwrap();
    let env = command.as_std().get_envs().collect::<Vec<_>>();
    let config = env
        .iter()
        .find(|(key, _)| *key == "LUMO_PI_MCP_CONFIG")
        .and_then(|(_, value)| *value)
        .unwrap();
    let config = PathBuf::from(config);
    let value: Value = serde_json::from_slice(&std::fs::read(&config).unwrap()).unwrap();
    assert_eq!(value["cwd"], json!(root.path()));
    assert_eq!(value["servers"][0]["name"], "probe");
    assert!(value["servers"][0]["env"]
        .as_array()
        .unwrap()
        .iter()
        .any(|pair| pair["name"] == "TOKEN" && pair["value"] == "secret"));
    assert!(value["proxySource"]
        .as_str()
        .unwrap()
        .contains("class McpProxy"));
    let wrapper = env
        .iter()
        .find(|(key, _)| *key == "PI_ACP_PI_COMMAND")
        .and_then(|(_, value)| *value)
        .unwrap();
    assert!(Path::new(wrapper).is_file());
    assert!(std::fs::read_to_string(wrapper)
        .unwrap()
        .contains("pi-launch.mjs"));
    assert!(
        std::fs::read_to_string(lease.directory.join("extension.mjs"))
            .unwrap()
            .contains("registerMcpServer")
    );
    #[cfg(unix)]
    {
        assert_eq!(
            std::fs::metadata(&config).unwrap().permissions().mode() & 0o777,
            0o600
        );
        assert_eq!(
            std::fs::metadata(config.parent().unwrap())
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o700
        );
    }
}

#[test]
fn npm_shims_resolve_the_official_js_entry_and_reject_package_escapes() {
    let root = crate::data_paths::scratch(&format!("pi-npm-{}", uuid::Uuid::new_v4())).unwrap();
    let command = root.path().join("pi.cmd");
    let package = root.path().join("node_modules/@earendil-works/pi-coding-agent");
    std::fs::create_dir_all(package.join("dist")).unwrap();
    std::fs::write(&command, "npm shim").unwrap();
    std::fs::write(package.join("package.json"), r#"{"name":"@earendil-works/pi-coding-agent","bin":{"pi":"dist/cli.js"}}"#).unwrap();
    let entry = package.join("dist/cli.js");
    std::fs::write(&entry, "console.log('fixture')").unwrap();
    assert_eq!(installation_for(command.to_str().unwrap()), Some((dunce::canonicalize(&package).unwrap(), dunce::canonicalize(&entry).unwrap())));
    std::fs::write(package.join("package.json"), r#"{"name":"@earendil-works/pi-coding-agent","bin":{"pi":"../../../pi.cmd"}}"#).unwrap();
    assert!(installation_for(command.to_str().unwrap()).is_none());
}

#[cfg(windows)]
#[test]
fn long_pi_entry_keeps_package_boundary_checks() {
    let tmp = crate::data_paths::scratch(&format!("pi-path-{}", uuid::Uuid::new_v4())).unwrap();
    let shim = tmp.path().join("pi.cmd");
    let package = tmp.path().join("node_modules/@earendil-works/pi-coding-agent");
    let bin = format!("本地 安装/{}/{}/cli.js", "a".repeat(100), "b".repeat(100));
    let entry = package.join(&bin);
    assert!(entry.to_string_lossy().encode_utf16().count() > 260);
    fs::create_dir_all(entry.parent().unwrap()).unwrap();
    fs::write(&shim, "npm shim").unwrap();
    fs::write(&entry, "fixture").unwrap();
    let resolve = |relative: &str| {
        fs::write(package.join("package.json"), json!({
            "name": "@earendil-works/pi-coding-agent", "bin": {"pi": relative}
        }).to_string()).unwrap();
        installation_for(shim.to_str().unwrap())
    };
    assert_eq!(resolve(&bin), Some((dunce::canonicalize(&package).unwrap(), dunce::canonicalize(&entry).unwrap())));
    // Actually run the generated launcher. A successful path check alone
    // does not prove Node can load the main module on Windows.
    let search = std::env::var("PATH").unwrap();
    let node = crate::resolve_command("node", &search).unwrap();
    fs::write(entry.parent().unwrap().join("fixture.mjs"), "export const value = 'pi-ok';").unwrap();
    fs::write(&entry, "import('./fixture.mjs').then(m => process.stdout.write(m.value + ':' + process.argv[2]))").unwrap();
    let request: RunRequest = serde_json::from_value(json!({
        "runId":"pi-path", "sessionId":"pi-path", "cwd":tmp.path(), "prompt":"test",
        "agent":{"id":"pi","name":"Pi","protocol":"acp","command":"pi-acp","args":[],"env":{"PI_ACP_PI_COMMAND":shim}},
        "mcpServers":[{"name":"probe","command":"node","args":[]}]
    })).unwrap();
    let mut command = Command::new("unused");
    let lease = configure(&mut command, &request, &search).unwrap().unwrap();
    let mut launch = std::process::Command::new(node);
    crate::cli_process::hide_console_std(&mut launch);
    let output = launch.arg(lease.directory.join("pi-launch.mjs")).arg("带空格的 参数").output().unwrap();
    assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
    assert_eq!(output.stdout, "pi-ok:带空格的 参数".as_bytes());
    assert!(resolve("../../../pi.cmd").is_none());
}

#[cfg(unix)]
#[tokio::test]
async fn wrapper_runs_the_official_js_entry_with_spaced_paths_and_preserves_arguments() {
    use std::os::unix::fs::{symlink, PermissionsExt};
    let root = crate::data_paths::scratch(&format!("pi-wrapper-{}", uuid::Uuid::new_v4())).unwrap();
    let package = root.path().join("a space/package");
    let bin = package.join("bin");
    std::fs::create_dir_all(&bin).unwrap();
    std::fs::write(package.join("package.json"), r#"{"name":"@earendil-works/pi-coding-agent"}"#).unwrap();
    let entry = bin.join("pi");
    std::fs::write(&entry, "process.stdout.write(JSON.stringify(process.argv.slice(2)))").unwrap();
    std::fs::set_permissions(&entry, std::fs::Permissions::from_mode(0o755)).unwrap();
    let search = std::env::var("PATH").unwrap();
    symlink(crate::resolve_command("node", &search).unwrap(), bin.join("node")).unwrap();
    let request: RunRequest = serde_json::from_value(json!({
        "runId":"pi-wrapper", "sessionId":"pi-wrapper", "cwd":root.path(), "prompt":"test",
        "agent":{"id":"pi","name":"Pi","protocol":"acp","command":"pi-acp","args":[],"env":{"PI_ACP_PI_COMMAND":entry}},
        "mcpServers":[{"name":"probe","command":"node","args":[]}]
    })).unwrap();
    let mut command = Command::new("unused");
    let lease = configure(&mut command, &request, &search).unwrap().unwrap();
    let wrapper = command.as_std().get_envs().find(|(key,_)| *key == "PI_ACP_PI_COMMAND").unwrap().1.unwrap();
    let output = Command::new(wrapper).args(["--mode","rpc","two words"]).output().await.unwrap();
    assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
    let args: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(args, json!(["--mode","rpc","two words","--extension",lease.directory.join("extension.mjs")]));
    let directory = lease.directory.clone();
    drop(lease);
    assert!(!directory.exists());
}

#[cfg(windows)]
#[test]
fn windows_pi_mcp_resolves_both_managed_layouts_and_their_node_runtime() {
    let root = crate::data_paths::scratch(&format!("pi-managed-{}", uuid::Uuid::new_v4())).unwrap();
    let release = root.path().join("隔离 安装");
    let package = release.join("node_modules/@earendil-works/pi-coding-agent");
    fs::create_dir_all(package.join("dist")).unwrap();
    fs::write(package.join("package.json"), r#"{"name":"@earendil-works/pi-coding-agent","bin":{"pi":"dist/cli.js"}}"#).unwrap();
    let entry = package.join("dist/cli.js");
    fs::write(&entry, "").unwrap();
    let system = release.join("system");
    fs::create_dir(&system).unwrap();
    fs::write(system.join("node.exe"), "").unwrap();
    for private in [false, true] {
        let bin = release.join(if private { ".lumo-bin" } else { "node_modules/.bin" });
        fs::create_dir_all(&bin).unwrap();
        let pi = bin.join("pi.cmd");
        fs::write(&pi, "").unwrap();
        fs::write(bin.join("pi-acp.cmd"), "").unwrap();
        let search = std::env::join_paths([&bin, &system]).unwrap();
        let search = search.to_str().unwrap();
        let node = if private {
            // A missing private runtime must not silently pick the system one.
            assert!(node_for(&pi, search).is_none());
            let uppercase_pi = release.join(".LUMO-BIN/pi.CMD");
            assert!(node_for(&uppercase_pi, search).is_none());
            let runtime = release.join(".lumo-node");
            fs::create_dir(&runtime).unwrap();
            fs::write(runtime.join("node.exe"), "").unwrap();
            let node = runtime.join("node.exe");
            assert_eq!(node_for(&uppercase_pi, search).as_deref(), node.to_str());
            node
        } else {
            system.join("node.exe")
        };
        let mut request: RunRequest = serde_json::from_value(json!({
            "runId":"pi-managed", "sessionId":"pi-managed", "cwd":root.path(), "prompt":"test",
            "agent":{"id":"pi","name":"Pi","protocol":"acp","command":crate::resolve_command("pi-acp",search).unwrap(),
                "args":[],"env":{"PI_ACP_PI_COMMAND":"pi.cmd"}},
            "mcpServers":[{"name":"probe","command":"node","args":[]}]
        })).unwrap();
        assert!(uses_settings(&request));
        request.agent.command = bin.join("pi-acp.CMD").to_string_lossy().into_owned();
        let mut cmd = Command::new(&request.agent.command);
        let lease = configure(&mut cmd, &request, search).unwrap().unwrap();
        let runtime = cmd.as_std().get_envs().find(|(k, _)| *k == "LUMO_PI_MCP_NODE").unwrap().1.unwrap();
        assert_eq!(dunce::canonicalize(runtime).unwrap(), dunce::canonicalize(node).unwrap());
        let source = fs::read_to_string(lease.directory.join("pi-launch.mjs")).unwrap();
        assert!(source.contains(&serde_json::to_string(&dunce::canonicalize(&entry).unwrap()).unwrap()));
        assert!(fs::read(lease.directory.join("pi.cmd")).unwrap().is_ascii());
        request.agent.args.push("--custom".into());
        assert!(!uses_settings(&request));
        request.agent.args.clear();
        request.agent.command = "other-pi-acp.CMD".into();
        assert!(!uses_settings(&request));
    }
}
