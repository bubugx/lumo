//! Official Pi Roam is a native Chord service, separate from the pi-acp CLI.
use crate::types::Agent;
use std::path::{Path, PathBuf};

pub(super) const NODE: &str = "Contents/Resources/runtime/node/bin/node";
const PACKAGE: &str = "Contents/Resources/runtime/pi-roam/node_modules/@earendil-works/pi-roam";
const BRIDGE: &str = include_str!("scripts/pi-roam-bridge.mjs");
const MCP: &str = include_str!("scripts/mcp-proxy.mjs");

pub(super) fn locate_in(root: &Path) -> Option<PathBuf> {
    let root = std::fs::canonicalize(root).ok()?;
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
        if !file.is_file() || !std::fs::canonicalize(&file).ok()?.starts_with(&root) {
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
    Some(dunce::simplified(&root).join(NODE))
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

// The two scripts together exceed CreateProcessW's 32,767 UTF-16 limit.
// Keep the ACP pipes free and the scripts in memory for the lifetime of Node.
#[cfg(windows)]
fn windows_scripts() -> Result<(String, String), String> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    use flate2::{read::ZlibEncoder, Compression};
    use std::io::Read;

    fn pack(source: &str) -> Result<String, String> {
        let mut compressed = Vec::new();
        ZlibEncoder::new(source.as_bytes(), Compression::fast())
            .read_to_end(&mut compressed)
            .map_err(|_| "无法准备 Pi Roam 连接脚本。")?;
        Ok(STANDARD.encode(compressed))
    }
    // node -e keeps the bridge marker at argv[1] and the MCP source at argv[5].
    let bootstrap = format!(
        r#"import {{ inflateSync }} from 'node:zlib';
const unpack = value => inflateSync(Buffer.from(value, 'base64'));
process.argv[5] = unpack(process.argv[5]).toString('utf8');
await import('data:text/javascript;base64,' + unpack('{}').toString('base64'));"#,
        pack(BRIDGE)?
    );
    Ok((bootstrap, pack(MCP)?))
}

pub(super) fn apply_runtime(
    agent: &mut Agent,
    node: &str,
    package: &Path,
    socket: PathBuf,
) -> Result<(), String> {
    let home = crate::user_home::directory()?;
    #[cfg(windows)]
    let (bridge, mcp) = windows_scripts()?;
    #[cfg(not(windows))]
    let (bridge, mcp) = (BRIDGE.to_owned(), MCP.to_owned());
    agent.command = node.into();
    agent.args = vec![
        "--input-type=module".into(),
        "-e".into(),
        bridge,
        "--".into(),
        "--lumo-pi-roam".into(),
        package.to_string_lossy().into_owned(),
        socket.to_string_lossy().into_owned(),
        home.join(".lumo/agent-state/pi-roam")
            .to_string_lossy()
            .into_owned(),
        mcp,
    ];
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    fn windows_bridge_fits_create_process_and_loads_both_modules_without_temp_files() {
        let mut agent: Agent = serde_json::from_value(serde_json::json!({
            "id":"pi-roam","name":"Pi Roam","command":"pi-roam","args":[],"protocol":"acp"
        }))
        .unwrap();
        let package = Path::new(r"C:\测试 Pi\node_modules\@earendil-works\pi-roam");
        let socket = PathBuf::from(r"C:\测试 Pi\data\server.sock");
        apply_runtime(&mut agent, "node", package, socket).unwrap();
        assert!(is_bridge(&agent));
        let mut command = std::process::Command::new(&agent.command);
        // Import the actual modules, but avoid starting an ACP session on stdin.
        agent.args[4] = "--test-import".into();
        agent.args[2].push_str(
            "\nawait import('data:text/javascript;base64,' + Buffer.from(process.argv[5]).toString('base64')); process.stdout.write(process.argv[2]);",
        );
        let output = command.args(&agent.args).output().unwrap();
        assert!(output.status.success());
        assert_eq!(output.stdout, package.to_str().unwrap().as_bytes());
    }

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
        #[cfg(windows)]
        let root = dunce::canonicalize(&root).unwrap();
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
