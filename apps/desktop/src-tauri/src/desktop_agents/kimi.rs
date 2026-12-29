//! The Kimi chat desktop app ships a native Daimon control service, not `kimi acp`.
//! Adapt that service with the app's own Node runtime and existing account config.
use crate::types::Agent;
use std::path::{Path, PathBuf};

pub(super) const NODE: &str = "Contents/Resources/resources/runtime/node";
const BRIDGE: &str = include_str!("scripts/kimi-bridge.mjs");

pub(super) fn locate_in(root: &Path) -> Option<PathBuf> {
    let root = dunce::canonicalize(root).ok()?;
    for relative in [
        "Contents/MacOS/Kimi",
        NODE,
        "Contents/Resources/resources/daimon-bundle/bin/kimi-daimon",
        "Contents/Resources/resources/daimon-bundle/bundle.json",
        "Contents/Resources/resources/daimon-bundle/app/daimon/dist/src/runner/cli.js",
        "Contents/Resources/resources/daimon-bundle/app/daimon/dist/kimi-code-v2/kernel-bundle.mjs",
    ] {
        let file = root.join(relative);
        if !file.is_file() || !dunce::canonicalize(&file).ok()?.starts_with(&root) {
            return None;
        }
        #[cfg(unix)]
        if matches!(
            relative,
            NODE | "Contents/Resources/resources/daimon-bundle/bin/kimi-daimon"
        ) {
            use std::os::unix::fs::PermissionsExt;
            if file.metadata().ok()?.permissions().mode() & 0o111 == 0 {
                return None;
            }
        }
    }
    Some(root.join(NODE))
}

pub(crate) fn is_bridge(agent: &Agent) -> bool {
    agent.id == "kimi"
        && agent.protocol == "acp"
        && agent.args.get(4).is_some_and(|arg| arg == "--lumo-kimi")
}

pub(crate) fn config_path(agent: &Agent) -> Option<PathBuf> {
    is_bridge(agent)
        .then(|| agent.args.get(6).map(PathBuf::from))
        .flatten()
}

pub(super) fn apply(agent: &mut Agent, node: &str) -> Result<(), String> {
    let path = Path::new(node);
    if path.file_name().and_then(|s| s.to_str()) != Some("node")
        || path
            .parent()
            .and_then(|p| p.file_name())
            .and_then(|s| s.to_str())
            != Some("runtime")
    {
        return Err("Kimi 桌面运行时路径无效".into());
    }
    let resources = path
        .parent()
        .and_then(Path::parent)
        .ok_or("Kimi 桌面运行时不完整")?;
    let root = resources
        .ancestors()
        .nth(3)
        .ok_or("Kimi 桌面安装路径无效")?;
    if locate_in(root).as_deref() != Some(path) {
        return Err("Kimi 桌面运行时不完整，请更新 Kimi 聊天版".into());
    }
    let home = crate::user_home::directory()?;
    let config =
        home.join("Library/Application Support/kimi-desktop/daimon-share/daimon/config.json");
    let state = home.join(".lumo/agent-state/kimi-desktop");
    agent.command = node.into();
    agent.args = vec![
        "--input-type=module".into(),
        "-e".into(),
        BRIDGE.into(),
        "--".into(),
        "--lumo-kimi".into(),
        resources.to_string_lossy().into_owned(),
        config.to_string_lossy().into_owned(),
        state.to_string_lossy().into_owned(),
    ];
    Ok(())
}

pub(super) fn candidate(root: PathBuf) -> super::Candidate {
    super::Candidate {
        root,
        entry: NODE,
        marker: "Contents/MacOS/Kimi",
    }
}

pub(super) fn entry(candidate: &super::Candidate) -> Option<PathBuf> {
    if candidate.entry != NODE {
        return None;
    }
    locate_in(&candidate.root)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn complete_chat_bundle_is_required_and_links_cannot_escape_it() {
        let temp =
            crate::data_paths::scratch(&format!("kimi-bundle-{}", uuid::Uuid::new_v4())).unwrap();
        let root = temp.path().join("Kimi.app");
        for relative in ["Contents/MacOS/Kimi", NODE,
            "Contents/Resources/resources/daimon-bundle/bin/kimi-daimon",
            "Contents/Resources/resources/daimon-bundle/bundle.json",
            "Contents/Resources/resources/daimon-bundle/app/daimon/dist/src/runner/cli.js",
            "Contents/Resources/resources/daimon-bundle/app/daimon/dist/kimi-code-v2/kernel-bundle.mjs"] {
            assert!(locate_in(&root).is_none());
            let file = root.join(relative);
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(&file, "fixture").unwrap();
            #[cfg(unix)] { use std::os::unix::fs::PermissionsExt; std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755)).unwrap(); }
        }
        assert_eq!(locate_in(&root), Some(root.join(NODE)));
        #[cfg(unix)]
        {
            std::fs::remove_file(root.join(NODE)).unwrap();
            std::os::unix::fs::symlink("/bin/sh", root.join(NODE)).unwrap();
            assert!(locate_in(&root).is_none());
        }
    }
    #[test]
    fn bridge_marker_is_specific_to_kimi_acp() {
        let mut agent: Agent = serde_json::from_value(serde_json::json!({"id":"kimi","name":"Kimi","command":"kimi","args":["acp"],"protocol":"acp"})).unwrap();
        assert!(!is_bridge(&agent));
        agent.args = vec![
            "--input-type=module",
            "-e",
            "script",
            "--",
            "--lumo-kimi",
            "/resources",
            "/config",
            "/state",
        ]
        .into_iter()
        .map(str::to_owned)
        .collect();
        assert!(is_bridge(&agent));
        assert_eq!(config_path(&agent), Some(PathBuf::from("/config")));
        agent.id = "cline".into();
        assert!(!is_bridge(&agent));
    }
}
