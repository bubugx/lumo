//! Official Pi Roam is a native Chord service, separate from the pi-acp CLI.
use crate::types::Agent;
use std::path::{Path, PathBuf};

pub(super) const NODE: &str = "Contents/Resources/runtime/node/bin/node";
const PACKAGE: &str = "Contents/Resources/runtime/pi-roam/node_modules/@earendil-works/pi-roam";
const BRIDGE: &str = include_str!("scripts/pi-roam-bridge.mjs");
const MCP: &str = include_str!("scripts/mcp-proxy.mjs");

pub(super) fn locate_in(root: &Path) -> Option<PathBuf> {
    let root = dunce::canonicalize(root).ok()?;
    for relative in [
        "Contents/MacOS/Pi Roam".to_owned(),
        NODE.to_owned(),
        format!("{PACKAGE}/package.json"),
        format!("{PACKAGE}/dist/src/api/v1/index.js"),
        format!("{PACKAGE}/dist/plugins/sessions/contract.js"),
        format!("{PACKAGE}/dist/plugins/providers/own.js"),
        format!("{PACKAGE}/dist/plugins/environments/contract.js"),
        format!("{PACKAGE}/../chord/dist/context/index.js"),
    ] {
        let file = root.join(&relative);
        if !file.is_file() || !dunce::canonicalize(&file).ok()?.starts_with(&root) {
            return None;
        }
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if root.join(NODE).metadata().ok()?.permissions().mode() & 0o111 == 0 {
            return None;
        }
    }
    Some(root.join(NODE))
}

pub(crate) fn is_bridge(agent: &Agent) -> bool {
    agent.id == "pi-roam"
        && agent.protocol == "acp"
        && agent.args.get(4).is_some_and(|arg| arg == "--lumo-pi-roam")
}

pub(super) fn candidate(root: PathBuf) -> super::Candidate {
    super::Candidate {
        root,
        entry: NODE,
        marker: "Contents/MacOS/Pi Roam",
    }
}

pub(super) fn apply(agent: &mut Agent, node: &str) -> Result<(), String> {
    let path = Path::new(node);
    let root = path.ancestors().nth(6).ok_or("Pi Roam 安装路径无效")?;
    if locate_in(root).as_deref() != Some(path) {
        return Err("Pi Roam 内置运行时不完整，请更新 Pi Roam。".into());
    }
    let home = crate::user_home::directory()?;
    apply_runtime(
        agent,
        node,
        &root.join(PACKAGE),
        home.join("Library/Application Support/Pi/pis/default/server.sock"),
    )
}

pub(super) fn apply_runtime(
    agent: &mut Agent,
    node: &str,
    package: &Path,
    socket: PathBuf,
) -> Result<(), String> {
    let home = crate::user_home::directory()?;
    agent.command = node.into();
    agent.args = vec![
        "--input-type=module".into(),
        "-e".into(),
        BRIDGE.into(),
        "--".into(),
        "--lumo-pi-roam".into(),
        package.to_string_lossy().into_owned(),
        socket.to_string_lossy().into_owned(),
        home.join(".lumo/agent-state/pi-roam")
            .to_string_lossy()
            .into_owned(),
        MCP.into(),
    ];
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn incomplete_bundles_and_links_outside_the_app_are_rejected() {
        let temp =
            crate::data_paths::scratch(&format!("roam-bundle-{}", uuid::Uuid::new_v4())).unwrap();
        let root = temp.path().join("Pi Roam.app");
        for relative in [
            "Contents/MacOS/Pi Roam".to_owned(),
            NODE.to_owned(),
            format!("{PACKAGE}/package.json"),
            format!("{PACKAGE}/dist/src/api/v1/index.js"),
            format!("{PACKAGE}/dist/plugins/sessions/contract.js"),
            format!("{PACKAGE}/dist/plugins/providers/own.js"),
            format!("{PACKAGE}/dist/plugins/environments/contract.js"),
            format!("{PACKAGE}/../chord/dist/context/index.js"),
        ] {
            assert!(locate_in(&root).is_none());
            let file = root.join(relative);
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(&file, "fixture").unwrap();
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755)).unwrap();
            }
        }
        assert_eq!(locate_in(&root), Some(root.join(NODE)));
        let mut agent: Agent = serde_json::from_value(serde_json::json!({"id":"pi-roam","name":"Pi Roam","command":"pi-roam","args":[],"protocol":"acp"})).unwrap();
        apply(&mut agent, root.join(NODE).to_str().unwrap()).unwrap();
        assert!(is_bridge(&agent));
        assert_eq!(agent.args[5], root.join(PACKAGE).to_str().unwrap());
        agent.id = "pi".into();
        assert!(!is_bridge(&agent));
        #[cfg(unix)]
        {
            std::fs::remove_file(root.join(NODE)).unwrap();
            std::os::unix::fs::symlink("/bin/sh", root.join(NODE)).unwrap();
            assert!(locate_in(&root).is_none());
        }
    }
}
