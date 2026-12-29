//! Native pi-roam is a server CLI, not an ACP executable. Both native install
//! forms use the same Chord bridge; custom ACP programs retain their own args.
use crate::types::Agent;
use serde_json::{json, Value};
use std::{
    path::{Path, PathBuf},
    process::Stdio,
};
use tokio::process::Command;

pub(crate) fn native_agent(agent: &Agent) -> bool {
    if agent.id != "pi-roam" || agent.protocol != "acp" || agent.instance_id.is_some() {
        return false;
    }
    if super::pi_roam::is_bridge(agent) {
        return true;
    }
    let filename = Path::new(&agent.command)
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("");
    if !["pi-roam", "pi-roam.cmd", "pi-roam.js", "pi-roam.exe"]
        .iter()
        .any(|name| filename == *name || (cfg!(windows) && filename.eq_ignore_ascii_case(name)))
    {
        return false;
    }
    let mut args = agent.args.iter();
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--pi" | "--dir" if args.next().is_some() => {}
            _ => return false,
        }
    }
    true
}

fn valid_package(root: &Path) -> bool {
    let Some(metadata) = std::fs::read(root.join("package.json"))
        .ok()
        .and_then(|data| serde_json::from_slice::<Value>(&data).ok())
    else {
        return false;
    };
    metadata["name"] == "@earendil-works/pi-roam"
        && root.join("dist/pi-roam.js").is_file()
        && root.join("dist/src/api/v1/index.js").is_file()
}

fn package_for(command: &str) -> Option<PathBuf> {
    let command = dunce::canonicalize(command).ok()?;
    let parent = command.parent()?;
    #[cfg(windows)]
    {
        // A local npm shim is a batch file, not a symlink into the package.
        // Only its own node_modules may supply this installation.
        let named = |path: &Path, name: &str| {
            path.file_name().is_some_and(|n| n.eq_ignore_ascii_case(name))
        };
        if named(&command, "pi-roam.cmd") && named(parent, ".bin") {
            let modules = parent.parent()?;
            if named(modules, "node_modules") {
                let package = dunce::canonicalize(modules.join("@earendil-works").join("pi-roam")).ok()?;
                return valid_package(&package).then_some(package);
            }
        }
    }
    command
        .ancestors()
        .skip(1)
        .map(Path::to_owned)
        .chain([
            parent.join("node_modules/@earendil-works/pi-roam"),
            parent
                .parent()?
                .join("lib/node_modules/@earendil-works/pi-roam"),
        ])
        .find(|root| valid_package(root))
}

#[cfg(windows)]
#[path = "pi_roam_windows.rs"]
mod windows;

fn runtime_for(command: &str, search: &str) -> Result<(PathBuf, String), String> {
    #[cfg(windows)]
    if let Some(runtime) = windows::installer_runtime(Path::new(command))? {
        return Ok(runtime);
    }
    let package =
        package_for(command).ok_or("指定入口不是完整的官方 Pi Roam CLI，请检查安装目录。")?;
    let node = Path::new(command)
        .parent()
        .and_then(|parent| {
            crate::executable_candidate(&parent.join(if cfg!(windows) {
                "node.exe"
            } else {
                "node"
            }))
        })
        .or_else(|| crate::resolve_command("node", search))
        .ok_or("Pi Roam CLI 需要 Node.js 26.15.1 或更新版本。")?;
    Ok((package, node))
}

pub(crate) async fn prepare(agent: &mut Agent, base: &str) -> Result<String, String> {
    // Use the same current paths for detection, model discovery and task launch.
    // An explicit PATH stays authoritative, including an intentionally empty one.
    let search = match agent.env.get("PATH") {
        Some(path) => path.clone(),
        None => crate::agent_launch_path::refreshed_agent_path(base).await,
    };
    if super::pi_roam::is_bridge(agent) {
        return Ok(search);
    }
    let Some(command) = crate::resolve_command(&agent.command, &search) else {
        if super::default_agent(agent) {
            super::prepare(agent)?;
            return Ok(search);
        }
        return Err("找不到指定的 Pi Roam CLI，请检查可执行文件路径。".into());
    };
    let (package, node) = runtime_for(&command, &search)?;
    let mut probe = Command::new(&node);
    probe
        .arg(package.join("dist/pi-roam.js"))
        .args(["paths", "--json"])
        .args(&agent.args)
        .env("PATH", &search)
        .envs(&agent.env)
        .stdin(Stdio::null())
        .stderr(Stdio::null());
    let output = crate::cli_process::output(&mut probe, std::time::Duration::from_secs(8))
        .await
        .map_err(|_| "无法读取 Pi Roam CLI 的目录，请检查 Node.js 版本和安装状态。")?;
    if !output.status.success() {
        return Err(
            "Pi Roam CLI 无法运行，请使用 Node.js 26.15.1 或更新版本并检查安装状态。".into(),
        );
    }
    let paths: Value =
        serde_json::from_slice(&output.stdout).map_err(|_| "Pi Roam CLI 返回的目录无效。")?;
    let data = paths["data"]
        .as_str()
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .ok_or("Pi Roam CLI 未返回有效数据目录。")?;
    super::pi_roam::apply_runtime(agent, &node, &package, data.join("server.sock"))?;
    Ok(search)
}

pub(crate) async fn detect(agent: &Agent, path: &str) -> Value {
    let mut launch = agent.clone();
    let search = match prepare(&mut launch, path).await {
        Ok(search) => search,
        Err(error) => {
            return json!({"id":agent.id,"installed":false,"readiness":"unavailable","detail":error})
        }
    };
    let bundled = crate::resolve_command(&agent.command, &search).is_none();
    match crate::cli_install::probe::verify_acp(&launch, &search).await {
        Ok(version) => json!({"id":agent.id,"installed":true,"desktopBundle":bundled,
            "path":launch.command,"version":format!("Pi Roam {version}"),"readiness":"unknown",
            "detail":"已连接 Pi Roam 原生服务，沿用其账号与模型；支持 Lumo MCP。"}),
        Err(_) => {
            json!({"id":agent.id,"installed":true,"desktopBundle":bundled,"path":launch.command,
            "readiness":"unavailable","detail":"请先打开 Pi Roam 或运行 pi-roam 启动原生服务，再重新检测；同时确认 Node.js 与 Pi Roam 版本兼容。"})
        }
    }
}

#[cfg(test)]
#[path = "pi_roam_cli_tests.rs"]
mod tests;
