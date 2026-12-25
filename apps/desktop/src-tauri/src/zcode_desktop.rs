//! Windows ZCode Desktop v4 ships a private Electron/Node agent bundle.
//! Only use a complete installation for the unmodified built-in agent.
use crate::types::Agent;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use tokio::process::Command;

const GUIDE: &str = "ZCode 桌面版内置组件不可用。请打开安装管理，选择 ZCode → 官方源码构建，检查独立 CLI 安装计划。";

pub(crate) fn default_agent(a: &Agent) -> bool {
    a.id == "zcode"
        && a.protocol == "zcode"
        && a.command == "zcode"
        && a.args == ["app-server"]
        && a.instance_id.is_none()
}

struct Bundle {
    exe: String,
    entry: String,
    config: String,
}

fn roots() -> impl Iterator<Item = PathBuf> {
    [
        std::env::var_os("LOCALAPPDATA").map(|p| PathBuf::from(p).join("Programs/ZCode")),
        std::env::var_os("ProgramFiles").map(|p| PathBuf::from(p).join("ZCode")),
    ]
    .into_iter()
    .flatten()
    .filter(|p| p.is_absolute())
}

fn bundle(root: &Path) -> Option<Bundle> {
    let root = dunce::canonicalize(root).ok()?;
    let file = |name: &str| {
        let path = root.join(name);
        (path.is_file() && dunce::canonicalize(&path).ok()? == path).then_some(path)
    };
    file("resources/app.asar")?;
    let meta = file("resources/glm/.node-bundle-meta.json")?;
    if meta.metadata().ok()?.len() > 4096 {
        return None;
    }
    let info: Value = serde_json::from_slice(&std::fs::read(meta).ok()?).ok()?;
    if info["runtime"] != "electron-node"
        || info["entry"] != "zcode.cjs"
        || !matches!(info["platform"].as_str(), Some("win32-x64" | "win32-arm64"))
    {
        return None;
    }
    Some(Bundle {
        exe: file("ZCode.exe")?.to_str()?.into(),
        entry: file("resources/glm/zcode.cjs")?.to_str()?.into(),
        config: file("resources/config/provider/zcode-builtin.json")?
            .to_str()?
            .into(),
    })
}

// A GUI directory on PATH must not mask a later standalone CLI.
pub(crate) fn standalone(path: &str) -> Option<String> {
    std::env::split_paths(path)
        .filter(|dir| dir.is_absolute())
        .filter_map(|dir| crate::executable_candidate(&dir.join("zcode")))
        .find(|candidate| !desktop_exe(candidate))
}

fn desktop_exe(path: &str) -> bool {
    let p = Path::new(path);
    p.file_name()
        .is_some_and(|f| f.eq_ignore_ascii_case("ZCode.exe"))
        && p.parent()
            .is_some_and(|dir| dir.join("resources/app.asar").is_file())
}

fn locate() -> Result<Option<Bundle>, String> {
    let mut seen = false;
    for root in roots() {
        if root.join("ZCode.exe").is_file() {
            seen = true;
            if let Some(b) = bundle(&root) {
                return Ok(Some(b));
            }
        }
    }
    if seen {
        Err(GUIDE.into())
    } else {
        Ok(None)
    }
}

impl Bundle {
    fn apply(self, a: &mut Agent) {
        a.command = self.exe;
        a.args.insert(0, self.entry);
        a.env.insert("ELECTRON_RUN_AS_NODE".into(), "1".into());
        a.env
            .insert("ZCODE_BUILTIN_PROVIDER_CONFIG_FILE".into(), self.config);
    }
}

pub(crate) fn prepare(a: &mut Agent) -> Result<(), String> {
    locate()?.ok_or(GUIDE)?.apply(a);
    Ok(())
}

pub(crate) async fn detect() -> Value {
    let failed = || json!({"id":"zcode","installed":false,"desktopBundle":true,"detail":GUIDE});
    let b = match locate() {
        Ok(Some(b)) => b,
        Ok(None) => return json!({"id":"zcode","installed":false}),
        Err(_) => return failed(),
    };
    let mut c = Command::new(&b.exe);
    c.arg(&b.entry)
        .arg("--version")
        .env("ELECTRON_RUN_AS_NODE", "1")
        .env("ZCODE_BUILTIN_PROVIDER_CONFIG_FILE", &b.config)
        .env_remove("NODE_OPTIONS");
    let Ok(out) = crate::cli_process::output(&mut c, std::time::Duration::from_secs(7)).await
    else {
        return failed();
    };
    let version = String::from_utf8_lossy(&out.stdout);
    let version = version.trim();
    if !out.status.success()
        || version.is_empty()
        || version.len() > 80
        || version.contains(char::is_control)
    {
        return failed();
    }
    json!({
        "id":"zcode", "installed":true, "desktopBundle":true,
        "version":format!("ZCode 桌面版 · 内置 Agent {version}"),
        "readiness":"unknown",
        "detail":"已找到桌面版内置 Agent。请在 ZCode 中确认账号和模型可用，首次对话将验证连接。也可单独安装 CLI。"
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_default_zcode_can_use_desktop() {
        let mut a: Agent = serde_json::from_value(json!({"id":"zcode","protocol":"zcode","command":"zcode","args":["app-server"],"name":"ZCode"})).unwrap();
        assert!(default_agent(&a));
        a.command = "C:\\custom\\zcode.cmd".into();
        assert!(!default_agent(&a));
        a.command = "zcode".into();
        a.args.push("--other".into());
        assert!(!default_agent(&a));
        a.args.pop();
        a.protocol = "acp".into();
        assert!(!default_agent(&a));
    }

    #[test]
    fn incomplete_or_wrong_runtime_is_not_a_cli() {
        let tmp = crate::data_paths::scratch(&format!("zcode-{}", uuid::Uuid::new_v4())).unwrap();
        let root = tmp.path().join("桌面 安装");
        std::fs::create_dir_all(root.join("resources/glm")).unwrap();
        std::fs::create_dir_all(root.join("resources/config/provider")).unwrap();
        for name in ["ZCode.exe", "resources/app.asar", "resources/glm/zcode.cjs"] {
            std::fs::write(root.join(name), "").unwrap();
        }
        assert!(desktop_exe(root.join("ZCode.exe").to_str().unwrap()));
        let other = tmp.path().join("independent CLI");
        std::fs::create_dir(&other).unwrap();
        let cli = other.join("zcode.cmd");
        std::fs::write(&cli, "@exit /b 0").unwrap();
        let search = std::env::join_paths([&root, &other]).unwrap();
        assert!(crate::resolve_command("zcode", root.to_str().unwrap()).is_none());
        let selected = crate::resolve_command("zcode", search.to_str().unwrap()).unwrap();
        assert_eq!(
            dunce::canonicalize(selected).unwrap(),
            dunce::canonicalize(cli).unwrap()
        );
        let meta = root.join("resources/glm/.node-bundle-meta.json");
        let info = json!({"runtime":"electron-node","entry":"zcode.cjs","platform":"win32-x64"});
        std::fs::write(&meta, info.to_string()).unwrap();
        assert!(bundle(&root).is_none());
        std::fs::write(
            root.join("resources/config/provider/zcode-builtin.json"),
            "{}",
        )
        .unwrap();
        let mut agent: Agent = serde_json::from_value(json!({"id":"zcode","protocol":"zcode","command":"zcode","args":["app-server"],"name":"ZCode"})).unwrap();
        bundle(&root).unwrap().apply(&mut agent);
        assert!(desktop_exe(&agent.command));
        assert_eq!(agent.args.len(), 2);
        assert!(Path::new(&agent.args[0]).ends_with("resources/glm/zcode.cjs"));
        assert_eq!(agent.args[1], "app-server");
        assert_eq!(agent.env["ELECTRON_RUN_AS_NODE"], "1");
        assert!(Path::new(&agent.env["ZCODE_BUILTIN_PROVIDER_CONFIG_FILE"]).is_file());
        std::fs::write(meta, "{}").unwrap();
        assert!(bundle(&root).is_none());
    }
}
