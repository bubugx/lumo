//! Cline 3's ACP auth restoration only considers its OAuth providers. Borrow
//! a saved API provider for the child without putting credentials in Agent or
//! RunRequest (both may be persisted). Cline continues to own its config files.
use crate::types::Agent;
use serde_json::Value;
use std::path::{Path, PathBuf};
use tokio::process::Command;

pub(crate) fn settings_path(agent: &Agent, cwd: Option<&Path>) -> Result<PathBuf, String> {
    resolve_path(
        settings_file(agent, "CLINE_PROVIDER_SETTINGS_PATH", "providers.json")?,
        cwd,
    )
}

pub(crate) fn mcp_settings_path(agent: &Agent, cwd: Option<&Path>) -> Result<PathBuf, String> {
    resolve_path(
        settings_file(agent, "CLINE_MCP_SETTINGS_PATH", "cline_mcp_settings.json")?,
        cwd,
    )
}

fn resolve_path(path: PathBuf, cwd: Option<&Path>) -> Result<PathBuf, String> {
    if path.is_absolute() {
        return Ok(path);
    }
    // Match Command::current_dir, including when the launch directory is relative.
    std::path::absolute(cwd.unwrap_or_else(|| Path::new(".")))
        .map(|cwd| cwd.join(path))
        .map_err(|_| "无法解析 Cline 配置目录，请检查 Agent 启动目录。".into())
}

fn settings_file(agent: &Agent, override_key: &str, filename: &str) -> Result<PathBuf, String> {
    if let Some(path) = variable(agent, override_key) {
        return Ok(PathBuf::from(path));
    }
    let option = |name: &str| {
        agent
            .args
            .iter()
            .enumerate()
            .rev()
            .find_map(|(index, arg)| {
                arg.strip_prefix(&format!("{name}="))
                    .map(str::to_owned)
                    .or_else(|| {
                        (arg == name)
                            .then(|| agent.args.get(index + 1).cloned())
                            .flatten()
                    })
            })
    };
    let data =
        if let Some(path) = option("--data-dir").or_else(|| variable(agent, "CLINE_DATA_DIR")) {
            PathBuf::from(path)
        } else {
            option("--config")
                .or_else(|| variable(agent, "CLINE_DIR"))
                .map(PathBuf::from)
                .unwrap_or(crate::user_home::directory()?.join(".cline"))
                .join("data")
        };
    Ok(data.join("settings").join(filename))
}

fn variable(agent: &Agent, name: &str) -> Option<String> {
    agent
        .env
        .get(name)
        .cloned()
        .or_else(|| std::env::var(name).ok())
        .filter(|value| !value.trim().is_empty())
}

pub(super) fn is_acp(agent: &Agent) -> bool {
    agent.id == "cline"
        && agent.protocol == "acp"
        && agent.args.iter().any(|arg| arg == "--acp")
        && agent.instance_id.is_none()
}

fn supported(agent: &Agent) -> bool {
    if !is_acp(agent) {
        return false;
    }
    // Borrow saved credentials only for the native launch with storage
    // overrides. Other custom flags can select their own account or model.
    let mut args = agent.args.iter();
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--acp" => {}
            "--config" | "--data-dir" if args.next().is_some() => {}
            arg if arg.starts_with("--config=") || arg.starts_with("--data-dir=") => {}
            _ => return false,
        }
    }
    true
}

fn read_settings(agent: &Agent, cwd: Option<&Path>) -> Result<Value, String> {
    let path = settings_path(agent, cwd)?;
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Value::Null),
        Err(_) => {
            return Err("无法读取 Cline 的供应商配置，请检查 Cline 配置目录的访问权限。".into())
        }
    };
    serde_json::from_slice(&bytes)
        .map_err(|_| "Cline 的供应商配置无效，请在 Cline 中重新保存模型设置。".into())
}

pub(crate) fn split_model(id: &str) -> Option<(&str, &str)> {
    let (provider, model) = id.strip_prefix("cline/")?.split_once('/')?;
    (!provider.is_empty() && !model.is_empty()).then_some((provider, model))
}

fn default_provider(saved: &Value) -> Option<&str> {
    let providers = saved["providers"].as_object()?;
    if let Some(id) = saved["lastUsedProvider"]
        .as_str()
        .filter(|id| providers.contains_key(*id))
    {
        return Some(id);
    }
    if providers.len() == 1 {
        return providers.keys().next().map(String::as_str);
    }
    // Desktop saves provider edits without lastUsedProvider. Prefer a unique
    // latest save; an undated or tied set still requires an explicit selection.
    let mut dated: Vec<_> = providers
        .iter()
        .filter_map(|(id, entry)| {
            let time = chrono::DateTime::parse_from_rfc3339(entry["updatedAt"].as_str()?).ok()?;
            Some((time, id.as_str()))
        })
        .collect();
    if dated.len() != providers.len() {
        return None;
    }
    dated.sort_by(|a, b| b.0.cmp(&a.0));
    let first = dated.first()?;
    (dated.get(1).is_none_or(|next| next.0 != first.0)).then_some(first.1)
}

pub(crate) struct Catalog {
    pub providers: Vec<String>,
    pub default: Option<String>,
}

pub(crate) fn catalog(agent: &Agent, cwd: Option<&Path>) -> Result<Option<Catalog>, String> {
    if !supported(agent)
        || variable(agent, "CLINE_PROVIDER").is_some()
        || variable(agent, "CLINE_API_KEY").is_some()
    {
        return Ok(None);
    }
    let saved = read_settings(agent, cwd)?;
    let providers: Vec<_> = saved["providers"]
        .as_object()
        .into_iter()
        .flatten()
        .filter(|(id, entry)| {
            !id.is_empty()
                && !id.contains('/')
                && !entry["settings"]["auth"].is_object()
                && entry["settings"]["apiKey"]
                    .as_str()
                    .is_some_and(|key| !key.trim().is_empty())
        })
        .map(|(id, _)| id.clone())
        .collect();
    Ok((providers.len() > 1).then(|| Catalog {
        providers,
        default: default_provider(&saved).map(str::to_owned),
    }))
}

pub(crate) fn configure(
    command: &mut Command,
    agent: &Agent,
    model: Option<&str>,
) -> Result<Vec<String>, String> {
    if !supported(agent) {
        return Ok(vec![]);
    }
    let requested = model.and_then(split_model).map(|(provider, _)| provider);
    let explicit = variable(agent, "CLINE_PROVIDER");
    if requested
        .zip(explicit.as_deref())
        .is_some_and(|(requested, explicit)| requested != explicit)
    {
        return Err(
            "所选 Cline 模型与配置中指定的供应商不一致，请重新选择模型或调整 CLINE_PROVIDER。"
                .into(),
        );
    }
    if let Some(key) = variable(agent, "CLINE_API_KEY") {
        if let Some(provider) = requested {
            command.env("CLINE_PROVIDER", provider);
        }
        return Ok(vec![key]);
    }
    let saved = read_settings(agent, command.as_std().get_current_dir())?;
    let Some(providers) = saved["providers"].as_object() else {
        return Ok(vec![]);
    };
    if requested.is_some_and(|provider| !providers.contains_key(provider)) {
        return Err("Cline 已不再保存所选供应商，请刷新模型列表后重新选择。".into());
    }
    let selected = requested
        .or(explicit.as_deref())
        .or_else(|| default_provider(&saved));
    let Some(provider) = selected else {
        return Ok(vec![]);
    };
    let settings = &saved["providers"][provider]["settings"];
    // Let Cline restore and refresh OAuth sessions itself.
    if settings["auth"].is_object() {
        return Ok(vec![]);
    }
    let Some(key) = settings["apiKey"]
        .as_str()
        .filter(|key| !key.trim().is_empty())
    else {
        return Ok(vec![]);
    };
    command
        .env("CLINE_API_KEY", key)
        .env("CLINE_PROVIDER", provider);
    if variable(agent, "CLINE_MODEL").is_none() {
        if let Some(model) = settings["model"]
            .as_str()
            .or(settings["modelId"].as_str())
            .filter(|model| !model.is_empty())
        {
            command.env("CLINE_MODEL", model);
        }
    }
    Ok(vec![key.to_owned()])
}
