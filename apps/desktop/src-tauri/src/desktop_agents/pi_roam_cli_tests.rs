use super::*;

#[test]
fn windows_npm_shim_finds_the_sibling_official_package() {
    let root = crate::data_paths::scratch(&format!("roam-npm-{}", uuid::Uuid::new_v4())).unwrap();
    let command = root.path().join("pi-roam.cmd");
    let package = root.path().join("node_modules/@earendil-works/pi-roam");
    std::fs::create_dir_all(package.join("dist/src/api/v1")).unwrap();
    std::fs::write(&command, "npm shim").unwrap();
    std::fs::write(package.join("package.json"), r#"{"name":"@earendil-works/pi-roam"}"#).unwrap();
    std::fs::write(package.join("dist/pi-roam.js"), "cli").unwrap();
    assert!(package_for(command.to_str().unwrap()).is_none());
    std::fs::write(package.join("dist/src/api/v1/index.js"), "api").unwrap();
    assert_eq!(package_for(command.to_str().unwrap()).map(|root|dunce::canonicalize(root).unwrap()), Some(dunce::canonicalize(package).unwrap()));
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
