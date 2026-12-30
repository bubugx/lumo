use super::*;

#[test]
fn explicit_roam_entry_names_follow_platform_case_rules_and_preserve_custom_acp() {
    let root = std::env::temp_dir().join("Pi install/bin");
    let mut agent: Agent = serde_json::from_value(json!({
        "id":"pi-roam", "name":"Pi Roam", "protocol":"acp",
        "command":root.join("pi-roam.cmd"), "args":["--pi", "work"]
    }))
    .unwrap();
    assert!(Path::new(&agent.command).is_absolute());
    assert!(native_agent(&agent));
    for name in [
        "PI-ROAM.CMD",
        "Pi-Roam.Cmd",
        "PI-ROAM.EXE",
        "Pi-Roam.Js",
        "PI-ROAM",
    ] {
        agent.command = root.join(name).to_string_lossy().into_owned();
        assert_eq!(native_agent(&agent), cfg!(windows), "{name}");
    }
    agent.command = root
        .join("custom-pi-roam.cmd")
        .to_string_lossy()
        .into_owned();
    assert!(!native_agent(&agent));
    agent.command = root.join("pi-roam.cmd").to_string_lossy().into_owned();
    agent.args = vec!["acp".into()];
    assert!(!native_agent(&agent));
    agent.args.clear();
    agent.instance_id = Some("custom".into());
    assert!(!native_agent(&agent));
}

#[cfg(windows)]
#[test]
fn windows_installer_pairs_the_selected_build_with_its_private_node() {
    let tmp = crate::data_paths::scratch(&format!("roam-win-{}", uuid::Uuid::new_v4())).unwrap();
    let install = tmp.path().join("中文 Pi/install");
    check_selected_build(&install);
    // Put a short launcher and the deepest service files on opposite sides
    // of the Windows long-path boundary in an ordinary temporary directory.
    let len = install.to_string_lossy().encode_utf16().count();
    let long = install.join("x".repeat(192usize.saturating_sub(len).max(1)));
    check_selected_build(&long);
}

#[cfg(windows)]
fn check_selected_build(install: &Path) {
    let bin = install.join("bin");
    let launcher = bin.join("pi-roam.cmd");
    std::fs::create_dir_all(&bin).unwrap();
    let select = |id: &str| {
        std::fs::write(
            &launcher,
            format!("@echo off\r\nset \"build=%~dp0..\\pi-roam\\{id}\"\r\nexit /b 1"),
        )
        .unwrap();
    };
    let make_build = |id: &str| {
        let build = install.join("pi-roam").join(id);
        let package = build.join("node_modules/@earendil-works/pi-roam");
        let node = build.join("node/bin/node.exe");
        std::fs::create_dir_all(node.parent().unwrap()).unwrap();
        std::fs::write(&node, "private").unwrap();
        std::fs::create_dir_all(package.join("dist/src/api/v1")).unwrap();
        std::fs::write(
            package.join("package.json"),
            r#"{"name":"@earendil-works/pi-roam"}"#,
        )
        .unwrap();
        for file in [
            "dist/pi-roam.js",
            "dist/src/local-socket.js",
            "dist/src/api/v1/index.js",
        ] {
            std::fs::write(package.join(file), "fixture").unwrap();
        }
        (package, node)
    };
    std::fs::write(bin.join("node.exe"), "wrong version").unwrap();
    let path = bin.to_str().unwrap();
    select("202612251826");
    let command = crate::resolve_command("pi-roam", path).unwrap();
    let old = make_build("202612251826");
    let new = make_build("202612291213");
    for (id, (package, node)) in [("202612251826", old), ("202612291213", new)] {
        select(id);
        let (resolved, exe) = runtime_for(&command, path).unwrap();
        let explicit = bin.join("PI-ROAM.CMD");
        assert_eq!(
            runtime_for(explicit.to_str().unwrap(), path).unwrap(),
            (resolved.clone(), exe.clone())
        );
        assert_eq!(resolved, dunce::canonicalize(&package).unwrap());
        assert_eq!(Path::new(&exe), dunce::canonicalize(&node).unwrap());
        std::fs::remove_file(node).unwrap();
        assert!(runtime_for(&command, path).is_err());
    }
    make_build("202612251826");
    select(r"..\pi-roam\202612251826");
    assert!(runtime_for(&command, path).is_err());
    select("202612251826");
    std::fs::remove_file(install.join(
        "pi-roam/202612251826/node_modules/@earendil-works/pi-roam/dist/src/local-socket.js",
    ))
    .unwrap();
    assert!(runtime_for(&command, path).is_err());
}

#[cfg(windows)]
#[test]
fn windows_local_npm_shim_uses_only_its_own_pi_roam_package() {
    let tmp = crate::data_paths::scratch(&format!("roam-bin-{}", uuid::Uuid::new_v4())).unwrap();
    let project = tmp.path().join("本地 Pi Roam");
    let modules = project.join("node_modules");
    let bin = modules.join(".bin");
    std::fs::create_dir_all(&bin).unwrap();
    std::fs::write(bin.join("PI-ROAM.CMD"), "npm shim").unwrap();
    let command = crate::resolve_command("pi-roam", bin.to_str().unwrap()).unwrap();
    let package = modules.join("@earendil-works/pi-roam");
    let make_package = |root: &Path| {
        std::fs::create_dir_all(root.join("dist/src/api/v1")).unwrap();
        std::fs::write(
            root.join("package.json"),
            r#"{"name":"@earendil-works/pi-roam","bin":{"pi-roam":"dist/pi-roam.js"}}"#,
        )
        .unwrap();
        std::fs::write(root.join("dist/pi-roam.js"), "cli").unwrap();
        std::fs::write(root.join("dist/src/api/v1/index.js"), "api").unwrap();
    };
    // A checkout of Pi Roam itself must not mask a missing local dependency.
    make_package(&project);
    assert!(package_for(&command).is_none());
    make_package(&package);
    assert_eq!(package_for(&command), Some(dunce::canonicalize(&package).unwrap()));
    std::fs::remove_file(package.join("dist/src/api/v1/index.js")).unwrap();
    assert!(package_for(&command).is_none());
}

#[test]
fn windows_npm_shim_finds_the_sibling_official_package() {
    let root = crate::data_paths::scratch(&format!("roam-npm-{}", uuid::Uuid::new_v4())).unwrap();
    let command = root.path().join("pi-roam.cmd");
    let package = root.path().join("node_modules/@earendil-works/pi-roam");
    std::fs::create_dir_all(package.join("dist/src/api/v1")).unwrap();
    std::fs::write(&command, "npm shim").unwrap();
    std::fs::write(
        package.join("package.json"),
        r#"{"name":"@earendil-works/pi-roam"}"#,
    )
    .unwrap();
    std::fs::write(package.join("dist/pi-roam.js"), "cli").unwrap();
    assert!(package_for(command.to_str().unwrap()).is_none());
    std::fs::write(package.join("dist/src/api/v1/index.js"), "api").unwrap();
    assert_eq!(
        package_for(command.to_str().unwrap()).map(|root| dunce::canonicalize(root).unwrap()),
        Some(dunce::canonicalize(package).unwrap())
    );
}

#[cfg(unix)]
#[tokio::test]
async fn cli_only_installation_resolves_package_node_and_named_pi_without_a_desktop() {
    use std::os::unix::fs::{symlink, PermissionsExt};
    let temp = crate::data_paths::scratch(&format!("roam-cli-{}", uuid::Uuid::new_v4())).unwrap();
    let bin = temp.path().join("bin");
    let package = temp.path().join("lib/node_modules/@earendil-works/pi-roam");
    std::fs::create_dir_all(&bin).unwrap();
    std::fs::create_dir_all(package.join("dist/src/api/v1")).unwrap();
    std::fs::write(
        package.join("package.json"),
        r#"{"name":"@earendil-works/pi-roam"}"#,
    )
    .unwrap();
    std::fs::write(package.join("dist/pi-roam.js"), "native-cli").unwrap();
    std::fs::write(package.join("dist/src/api/v1/index.js"), "api").unwrap();
    symlink(package.join("dist/pi-roam.js"), bin.join("pi-roam")).unwrap();
    std::fs::write(bin.join("node"), format!("#!/usr/bin/env python3\nimport sys,json\nassert sys.argv[2:] == ['paths','--json','--pi','work']\nprint(json.dumps({{'data':{}}}))\n", serde_json::to_string(&temp.path().join("data")).unwrap())).unwrap();
    std::fs::set_permissions(bin.join("node"), std::fs::Permissions::from_mode(0o755)).unwrap();
    std::fs::set_permissions(
        package.join("dist/pi-roam.js"),
        std::fs::Permissions::from_mode(0o755),
    )
    .unwrap();
    let mut agent: Agent =
        serde_json::from_value(json!({"id":"pi-roam","name":"Pi Roam","protocol":"acp",
        "command":bin.join("pi-roam"),"args":["--pi","work"]}))
        .unwrap();
    assert!(native_agent(&agent));
    prepare(&mut agent, &std::env::var("PATH").unwrap())
        .await
        .unwrap();
    assert_eq!(agent.command, bin.join("node").to_str().unwrap());
    assert!(super::super::pi_roam::is_bridge(&agent));
    assert_eq!(agent.args[5], package.to_str().unwrap());
    assert_eq!(
        agent.args[6],
        temp.path().join("data/server.sock").to_str().unwrap()
    );
    assert!(agent.args[8].contains("class McpProxy"));
    let mut custom = agent;
    custom.command = "pi-roam".into();
    custom.args = vec!["--acp".into()];
    assert!(
        !native_agent(&custom),
        "custom ACP entry must retain its own protocol args"
    );
}
