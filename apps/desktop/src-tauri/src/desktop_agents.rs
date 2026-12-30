//! Reuse native ACP entry points shipped with desktop applications.
//! Keep this separate from PATH resolution: a GUI binary is not an Agent CLI.
use crate::types::Agent;
use serde_json::{json, Value};
use std::path::PathBuf;
pub(crate) mod pi_roam;
pub(crate) mod pi_roam_cli;

pub(crate) mod pi_mcp;
pub(crate) mod cline;
pub(crate) mod cline_mcp;
pub(crate) mod kimi;
pub(crate) use cline::configure;
pub(crate) use cline::settings_path as cline_settings_path;

pub(crate) fn default_agent(agent: &Agent) -> bool {
    let (command, args): (&str, &[&str]) = match agent.id.as_str() {
        #[cfg(target_os = "macos")]
        "opencode" if agent.env.is_empty() && agent.a2a.is_none() => ("opencode", &["acp"]),
        "pi-roam" => ("pi-roam", &[]),
        "pi" => ("pi-acp", &[]),
        "omp" => ("omp", &["acp"]),
        "hermes" => ("hermes", &["acp"]),
        "cline" => ("cline", &["--acp"]),
        "kimi" => ("kimi", &["acp"]),
        "kimi-code" => ("kimi", &["acp"]),
        _ => return false,
    };
    agent.protocol == "acp"
        && agent.instance_id.is_none()
        && agent.command == command
        && agent.args == args
}

pub(crate) fn guide(agent: &Agent) -> String {
    if agent.id == "kimi" {
        return "请安装并打开 Kimi 聊天桌面版，在其中登录并打开一次本地 Agent。独立 CLI 请在「安装管理」中选择 Kimi Code；同名 kimi CLI 不代表已安装聊天桌面运行时。".into();
    }
    if agent.id == "pi-roam" { return "请安装并打开官方 Pi Roam，在其中配置模型并启动本地服务，再回到 Lumo 重新检测。Pi Roam 与独立 Pi (ACP) 是不同连接。".into(); }
    format!("未找到兼容的本地 Agent 运行时。可在「安装管理」中选择 {} 安装独立 CLI，或在「配置」中指定兼容入口。", agent.name)
}

pub(crate) fn is_bridge(agent: &Agent) -> bool {
    agent.protocol == "acp"
        && matches!((agent.id.as_str(), agent.args.get(4).map(String::as_str)),
            ("kimi", Some("--lumo-kimi")) | ("pi-roam", Some("--lumo-pi-roam")))
}

struct Candidate {
    root: PathBuf,
    entry: &'static str,
    marker: &'static str,
}

#[cfg(target_os = "macos")]
fn opencode_candidate(root: PathBuf) -> Candidate {
    Candidate {
        root,
        entry: "Contents/Resources/opencode-cli",
        marker: "Contents/MacOS/OpenCode",
    }
}

#[cfg(target_os = "macos")]
fn applications() -> impl Iterator<Item = PathBuf> {
    crate::user_home::directory()
        .ok()
        .map(|home| home.join("Applications"))
        .into_iter()
        .chain([PathBuf::from("/Applications")])
}

fn candidates(agent: &Agent) -> Vec<Candidate> {
    #[cfg(target_os = "macos")]
    if agent.id == "opencode" {
        return applications()
            .map(|root| opencode_candidate(root.join("OpenCode.app")))
            .collect();
    }
    #[cfg(target_os = "macos")]
    if agent.id == "pi-roam" { return applications().map(|root| pi_roam::candidate(root.join("Pi Roam.app"))).collect(); }
    let mut candidates = Vec::new();
    #[cfg(target_os = "macos")]
    if agent.id == "kimi" {
        return applications()
            .map(|applications| kimi::candidate(applications.join("Kimi.app")))
            .collect();
    }
    #[cfg(target_os = "macos")]
    if agent.id == "hermes" {
        return applications().map(|applications| Candidate {
            root: applications.join("Hermes Agent.app"),
            entry: "Contents/Resources/agent-payload/bin/hermes",
            marker: "Contents/Resources/app.asar",
        }).collect();
    }
    #[cfg(target_os = "macos")]
    if agent.id == "cline" {
        for applications in applications() {
            candidates.push(Candidate {
                root: applications.join("Cline.app"),
                entry: "Contents/MacOS/cline-cli",
                marker: "Contents/MacOS/cline-app",
            });
        }
    }
    #[cfg(windows)]
    if agent.id == "cline" {
        for (key, suffix) in [
            ("LOCALAPPDATA", "Cline"),
            ("LOCALAPPDATA", "Programs/Cline"),
            ("ProgramFiles", "Cline"),
        ] {
            if let Some(root) = std::env::var_os(key)
                .map(PathBuf::from)
                .filter(|root| root.is_absolute())
            {
                candidates.push(Candidate {
                    root: root.join(suffix),
                    entry: "cline-cli.exe",
                    marker: "cline-app.exe",
                });
            }
        }
    }
    #[cfg(target_os = "linux")]
    if agent.id == "cline" {
        candidates.push(Candidate {
            root: PathBuf::from("/usr/bin"),
            entry: "cline-cli",
            marker: "cline-app",
        });
    }
    candidates
}

fn entry(candidate: &Candidate) -> Option<PathBuf> {
    if candidate.entry == kimi::NODE {
        return kimi::entry(candidate);
    }
    if candidate.entry == pi_roam::NODE { return pi_roam::locate_in(&candidate.root); }
    let root = dunce::canonicalize(&candidate.root).ok()?;
    let path = root.join(candidate.entry);
    // App updates may remove or replace a bundle. Never follow a private entry
    // out of the selected installation or launch its GUI as a fallback.
    if !root.join(candidate.marker).is_file()
        || !path.is_file()
        || !dunce::canonicalize(&path).ok()?.starts_with(&root)
    {
        return None;
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if path.metadata().ok()?.permissions().mode() & 0o111 == 0 {
            return None;
        }
    }
    Some(path)
}

fn locate_in(agent: &Agent, candidates: &[Candidate]) -> Result<Option<String>, String> {
    if !default_agent(agent) {
        return Ok(None);
    }
    let mut seen = false;
    for candidate in candidates {
        seen |= candidate.root.join(candidate.marker).is_file();
        if let Some(path) = entry(candidate).and_then(|path| path.to_str().map(str::to_owned)) {
            return Ok(Some(path));
        }
    }
    if seen {
        Err(guide(agent))
    } else {
        Ok(None)
    }
}

pub(crate) fn locate(agent: &Agent) -> Result<Option<String>, String> {
    locate_in(agent, &candidates(agent))
}

// Automatic role selection must not start one ACP process per candidate.
// Retain only the latest desktop probe per built-in, never its environment.
#[derive(PartialEq)]
struct BundleEntry {
    id: String,
    path: String,
    modified: std::time::SystemTime,
    size: u64,
}

impl BundleEntry {
    fn for_probe(agent: &Agent, path: &str) -> Option<Self> {
        if !matches!(agent.id.as_str(), "cline" | "hermes") || !agent.env.is_empty() {
            return None;
        }
        let file = std::fs::metadata(path).ok()?;
        Some(Self {
            id: agent.id.clone(),
            path: path.to_owned(),
            modified: file.modified().ok()?,
            size: file.len(),
        })
    }
}

struct BundleProbe {
    entry: BundleEntry,
    started: std::time::Instant,
    failed: bool,
}

static PROBES: std::sync::Mutex<Vec<BundleProbe>> = std::sync::Mutex::new(Vec::new());

pub(crate) fn automatic_candidate(agent: &Agent) -> bool {
    let Ok(Some(path)) = locate(agent) else {
        return false;
    };
    let Some(entry) = BundleEntry::for_probe(agent, &path) else {
        return true;
    };
    !PROBES.lock().is_ok_and(|probes| {
        probes.iter().any(|probe| {
            probe.failed
                && probe.entry == entry
                && probe.started.elapsed() < std::time::Duration::from_secs(60)
        })
    })
}

fn apply(agent: &mut Agent, command: String) -> Result<(), String> {
    if agent.id == "kimi" {
        return kimi::apply(agent, &command);
    }
    if agent.id == "pi-roam" { return pi_roam::apply(agent, &command); }
    if agent.id == "hermes" {
        // Match the desktop's backend environment so bundled Node and other
        // tools remain available, without overriding an explicit tools root.
        let entry = PathBuf::from(&command);
        if let Some(payload) = entry.parent().and_then(|bin| bin.parent()) {
            agent
                .env
                .entry("HERMES_RUNTIME_DIR".into())
                .or_insert_with(|| payload.join("tools").to_string_lossy().into_owned());
        }
    }
    agent.command = command;
    Ok(())
}

pub(crate) fn resolved(agent: &mut Agent, command: String) -> Result<(), String> {
    // Resolve aliases to the validated bundle entry before preparing its environment.
    if locate(agent).ok().flatten().is_some_and(|bundled| {
        dunce::canonicalize(&bundled)
            .ok()
            .zip(dunce::canonicalize(&command).ok())
            .is_some_and(|(bundled, command)| bundled == command)
    }) {
        let entry = dunce::canonicalize(&command).unwrap_or_else(|_| PathBuf::from(&command));
        apply(agent, entry.to_string_lossy().into_owned())?;
    } else {
        agent.command = command;
    }
    Ok(())
}

pub(crate) fn prepare(agent: &mut Agent) -> Result<(), String> {
    let command = locate(agent)?.ok_or_else(|| guide(agent))?;
    apply(agent, command)
}

pub(crate) async fn detect(agent: &Agent, path: &str) -> Value {
    detect_in(agent, path, &candidates(agent)).await
}

async fn detect_in(agent: &Agent, path: &str, candidates: &[Candidate]) -> Value {
    let failed = |detail: String| json!({"id":agent.id,"installed":false,"desktopBundle":true,"readiness":"unavailable","detail":detail});
    let command = match locate_in(agent, candidates) {
        Ok(Some(command)) => command,
        Ok(None) => {
            #[cfg(target_os = "macos")]
            for (id, app, binary) in [
                ("kimi", "Kimi", "Kimi"),
                ("kimi-code", "Kimi Code", "Kimi Code"),
            ] {
                if agent.id == id
                    && applications().any(|root| {
                        root.join(format!("{app}.app/Contents/MacOS/{binary}"))
                            .is_file()
                    })
                {
                    let mut result = failed(format!(
                        "已找到 {app} 桌面版，此安装包没有可独立启动的 ACP 入口。{}",
                        guide(agent)
                    ));
                    result["version"] = json!(format!("{app} 桌面版"));
                    return result;
                }
            }
            return json!({"id":agent.id,"installed":false,"detail":guide(agent)});
        }
        Err(detail) => return failed(detail),
    };
    let mut launch = agent.clone();
    if let Err(error) = apply(&mut launch, command.clone()) {
        return failed(error);
    }
    let entry = BundleEntry::for_probe(agent, &command);
    let started = std::time::Instant::now();
    let result = crate::cli_install::probe::verify_acp(&launch, path).await;
    if let (Some(entry), Ok(mut probes)) = (entry, PROBES.lock()) {
        // A late response cannot overwrite a newer manual recheck. A timeout
        // alone doesn't prove the installed entry is broken.
        if !probes.iter().any(|p| p.entry.id == entry.id && p.started > started) {
            probes.retain(|p| p.entry.id != entry.id);
            probes.push(BundleProbe {
                entry,
                started,
                failed: matches!(&result, Err(reason) if reason != crate::cli_install::probe::TIMEOUT_ERROR),
            });
        }
    }
    match result {
        // The OpenCode settings row supplies its own bundled-ACP label and guidance.
        Ok(version) if agent.id == "opencode" => json!({
            "id":agent.id,"installed":true,"desktopBundle":true,"path":command,
            "version":version,"readiness":"unknown"
        }),
        Ok(version) => json!({
            "id":agent.id,"installed":true,"desktopBundle":true,"path":command,
            "version":format!("{} 桌面版 · 内置 Agent {version}",if agent.id == "kimi" { "Kimi 聊天" } else { &agent.name }),
            "readiness":"unknown",
            "detail":"已验证桌面版内置 Agent 的 ACP 入口；沿用其账号与模型配置，首次对话将验证模型访问。也可安装独立 CLI。"
        }),
        Err(_) => failed(format!(
            "桌面版内置 Agent 未通过 ACP 初始化检查。{}",
            guide(agent)
        )),
    }
}

#[cfg(test)]
mod tests;
