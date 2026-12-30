//! pi-acp accepts but ignores mcpServers. Explicit Pi extensions can register
//! session-scoped MCP and its UI confirmations are translated to ACP permissions.
use crate::types::{Agent, RunRequest};
use serde_json::{json, Value};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};
use tokio::process::Command;

const EXTENSION: &str = include_str!("scripts/pi-mcp-extension.mjs");
const PROXY: &str = include_str!("scripts/mcp-proxy.mjs");
pub(crate) struct Lease {
    directory: PathBuf,
}
impl Drop for Lease {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.directory);
    }
}

pub(crate) fn supported(agent: &Agent) -> bool {
    agent.id == "pi"
        && agent.protocol == "acp"
        && agent.instance_id.is_none()
        && agent.args.is_empty()
        && Path::new(&agent.command)
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| {
                // The Windows resolver appends the extension as spelled in PATHEXT.
                ["pi-acp", "pi-acp.cmd", "pi-acp.exe"].iter().any(|expected| {
                    name == *expected || (cfg!(windows) && name.eq_ignore_ascii_case(expected))
                })
            })
}
pub(crate) fn uses_settings(req: &RunRequest) -> bool {
    supported(&req.agent) && !req.mcp_servers.is_empty()
}

fn installation_for(command: &str) -> Option<(PathBuf, PathBuf)> {
    // Compare canonical paths before simplifying them. On Windows only the
    // longer child path may need the extended-length prefix.
    let command = fs::canonicalize(command).ok()?;
    let parent = command.parent()?;
    let candidates = command.ancestors().skip(1).map(Path::to_owned).chain([
        parent.join("node_modules/@earendil-works/pi-coding-agent"),
        parent.parent()?.join("lib/node_modules/@earendil-works/pi-coding-agent"),
    ]);
    // Unlike Unix symlinks, Windows npm shims canonicalize to the wrapper
    // itself. Resolve only the package in the corresponding installation.
    #[cfg(windows)]
    let candidates = candidates.chain(if parent.ends_with("node_modules/.bin") {
        Some(parent.parent()?.join("@earendil-works/pi-coding-agent"))
    } else if parent.ends_with(".lumo-bin") {
        Some(parent.parent()?.join("node_modules/@earendil-works/pi-coding-agent"))
    } else {
        None
    });
    for root in candidates {
        let Some(metadata) = fs::read(root.join("package.json")).ok()
            .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok()) else { continue; };
        if metadata["name"] != "@earendil-works/pi-coding-agent" { continue; }
        let root = fs::canonicalize(root).ok()?;
        let resolved = |file: &Path| (dunce::simplified(&root).to_owned(), dunce::simplified(file).to_owned());
        if command.starts_with(&root) { return Some(resolved(&command)); }
        let bin = metadata["bin"].as_str().or_else(|| metadata["bin"]["pi"].as_str())?;
        let entry = fs::canonicalize(root.join(bin)).ok()?;
        if entry.is_file() && entry.starts_with(&root) { return Some(resolved(&entry)); }
    }
    None
}

fn node_for(pi: &Path, search: &str) -> Option<String> {
    let bin = pi.parent()?;
    // This lookup runs before the managed shim can prepend its private Node
    // to PATH. Do not silently switch to an incompatible system installation.
    #[cfg(windows)]
    if bin
        .file_name()
        .is_some_and(|name| name.eq_ignore_ascii_case(".lumo-bin"))
    {
        return crate::executable_candidate(&bin.parent()?.join(".lumo-node").join("node.exe"));
    }
    crate::executable_candidate(&bin.join(if cfg!(windows) { "node.exe" } else { "node" }))
        .or_else(|| crate::resolve_command("node", search))
}

fn private_write(path: &Path, bytes: &[u8], executable: bool) -> Result<(), String> {
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(if executable { 0o700 } else { 0o600 });
    }
    #[cfg(not(unix))]
    let _ = executable;
    options
        .open(path)
        .and_then(|mut file| file.write_all(bytes))
        .map_err(|_| "无法写入 Pi MCP 临时配置。".into())
}

// cmd.exe cannot start a batch file at MAX_PATH, even when Node and Rust
// can open the script beside it. Keep normal sessions under the chosen TEMP.
#[cfg(windows)]
fn wrapper_parent(parent: PathBuf, session: &str, local: Option<PathBuf>) -> Result<PathBuf, String> {
    use std::os::windows::ffi::OsStrExt;
    let fits = |root: &Path| {
        root.join(session).join("pi.cmd").as_os_str().encode_wide().count() < 260
    };
    if fits(&parent) {
        return Ok(parent);
    }
    local
        .filter(|path| path.is_absolute())
        .map(|path| path.join("Temp").join("lumo"))
        .filter(|path| fits(path))
        .ok_or_else(|| "Pi MCP 启动路径过长，请缩短 Windows 临时目录路径。".into())
}

pub(crate) fn configure(
    cmd: &mut Command,
    req: &RunRequest,
    path: &str,
) -> Result<Option<Lease>, String> {
    if !uses_settings(req) {
        return Ok(None);
    }
    let search = req
        .agent
        .env
        .get("PATH")
        .map(String::as_str)
        .unwrap_or(path);
    let requested = req
        .agent
        .env
        .get("PI_ACP_PI_COMMAND")
        .cloned()
        .or_else(|| std::env::var("PI_ACP_PI_COMMAND").ok())
        .unwrap_or_else(|| if cfg!(windows) { "pi.cmd" } else { "pi" }.into());
    let pi = crate::resolve_command(&requested, search)
        .ok_or("Pi (ACP) 使用 MCP 需要安装 Pi CLI，请检查 pi 与 PI_ACP_PI_COMMAND。")?;
    let (package, entry) = installation_for(&pi)
        .ok_or("此 Pi CLI 安装方式尚未验证会话级 MCP，请使用官方 npm 安装的 Pi。")?;
    let node = node_for(Path::new(&pi), search).ok_or("Pi MCP 需要 Node.js。")?;
    let parent = crate::data_paths::scratch_root();
    let session = format!("pi-mcp-{}", uuid::Uuid::new_v4());
    #[cfg(windows)]
    let parent = wrapper_parent(parent, &session, std::env::var_os("LOCALAPPDATA").map(PathBuf::from))?;
    fs::create_dir_all(&parent).map_err(|_| "无法创建 Pi MCP 临时目录。")?;
    let directory = parent.join(session);
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder
        .create(&directory)
        .map_err(|_| "无法创建 Pi MCP 临时目录。")?;
    let lease = Lease { directory };
    let config = lease.directory.join("mcp.json");
    private_write(&config, &serde_json::to_vec(&json!({"packageRoot":package,"cwd":req.cwd,
        "servers":crate::mcp::normalize(&req.mcp_servers,"acp",Some(&json!({"http":true,"sse":true})), |_| {}),"proxySource":PROXY})).unwrap(),false)?;
    let extension = lease.directory.join("extension.mjs");
    private_write(&extension, EXTENSION.as_bytes(), false)?;
    let launcher = lease.directory.join("pi-launch.mjs");
    // Node 22 can fail its second realpath pass on a Windows extended-length
    // path (EISDIR on the drive). The main file was already canonicalized
    // and checked against the package above. Keep dependency resolution intact.
    let main_option = if cfg!(windows) && entry.to_string_lossy().starts_with(r"\\?\") {
        "'--preserve-symlinks-main',"
    } else {
        ""
    };
    let source = format!("import {{spawn}} from 'node:child_process';\nconst args=process.argv.slice(2);\nif(args.includes('--mode'))args.push('--extension',{});\nconst child=spawn({},[{main_option}{},...args],{{stdio:'inherit',env:process.env}});\nfor(const signal of ['SIGTERM','SIGINT','SIGHUP'])process.on(signal,()=>child.kill(signal));\nchild.on('error',()=>process.exit(1));\nchild.on('exit',(code)=>process.exit(code??1));\n",serde_json::to_string(&extension).unwrap(),serde_json::to_string(&node).unwrap(),serde_json::to_string(&entry).unwrap());
    private_write(&launcher, source.as_bytes(), false)?;
    #[cfg(unix)]
    let wrapper = {
        let file = lease.directory.join("pi");
        let quote = |value: &str| format!("'{}'", value.replace('\'', "'\\''"));
        let source = format!("#!/bin/sh\nexec {} {} \"$@\"\n", quote(&node), quote(&launcher.to_string_lossy()));
        private_write(&file, source.as_bytes(), true)?;
        file
    };
    #[cfg(windows)]
    let wrapper = {
        let file = lease.directory.join("pi.cmd");
        // Paths come from local program resolution and a generated directory.
        if node.contains(['%', '\r', '\n', '"'])
            || launcher.to_string_lossy().contains(['%', '\r', '\n', '"'])
        {
            return Err("Pi MCP 启动路径包含不支持的字符。".into());
        }
        // pi-acp launches .cmd via cross-spawn. Keep batch text ASCII even
        // when the Windows account or the installation path is non-ASCII.
        cmd.env("LUMO_PI_MCP_NODE", &node);
        private_write(
            &file,
            b"@echo off\r\nsetlocal DisableDelayedExpansion\r\n\"%LUMO_PI_MCP_NODE%\" \"%~dp0pi-launch.mjs\" %*\r\n",
            false,
        )?;
        file
    };
    cmd.env("PI_ACP_PI_COMMAND", wrapper)
        .env("LUMO_PI_MCP_CONFIG", config);
    Ok(Some(lease))
}

#[cfg(test)]
#[path = "pi_mcp_tests.rs"]
mod tests;
