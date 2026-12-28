//! Cline 3.0.77 stores ACP mcpServers without using them. Supply the native
//! settings file and keep execution local: an existing Hub has its own env.
//! https://github.com/cline/cline/blob/main/docs/mcp/mcp-overview.mdx
//! https://github.com/cline/cline/blob/main/docs/getting-started/config.mdx
use crate::types::RunRequest;
use serde_json::{json, Value};
use std::{fs, io::Write, path::PathBuf};
use tokio::process::Command;

pub(crate) struct Settings {
    directory: PathBuf,
    pub(crate) secrets: Vec<String>,
}

impl Drop for Settings {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.directory);
    }
}

pub(crate) fn uses_settings(req: &RunRequest) -> bool {
    super::cline::is_acp(&req.agent) && !req.mcp_servers.is_empty()
}

pub(crate) fn configure(cmd: &mut Command, req: &RunRequest) -> Result<Option<Settings>, String> {
    if !uses_settings(req) {
        return Ok(None);
    }
    let source = super::cline::mcp_settings_path(&req.agent, cmd.as_std().get_current_dir())?;
    let mut saved = match fs::read(source) {
        Ok(bytes) => serde_json::from_slice::<Value>(&bytes)
            .map_err(|_| "Cline MCP 配置无效，请检查原生 MCP 设置。")?,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => json!({"mcpServers":{}}),
        Err(_) => return Err("无法读取 Cline MCP 配置，请检查访问权限。".into()),
    };
    let servers = saved
        .get_mut("mcpServers")
        .and_then(Value::as_object_mut)
        .ok_or("Cline MCP 配置缺少 mcpServers 对象，请检查原生 MCP 设置。")?;
    // Normalize inherited env_vars and header aliases using the existing map
    // format. Cline calls streamable HTTP `streamableHttp`.
    for mut server in crate::mcp::normalize(&req.mcp_servers, "claude", None, |_| {}) {
        let name = server["name"].as_str().unwrap().to_owned();
        server.as_object_mut().unwrap().remove("name");
        if server["type"] == "http" {
            server["type"] = json!("streamableHttp");
        }
        if server["type"] == "stdio" {
            server["cwd"] = json!(req.cwd);
        }
        servers.insert(name, server);
    }
    let mut secrets = Vec::new();
    for server in servers.values() {
        for config in [server, &server["transport"]] {
            for field in ["env", "headers"] {
                for (key, value) in config[field].as_object().into_iter().flatten() {
                    if ["authorization", "token", "key", "secret"]
                        .iter()
                        .any(|part| key.to_lowercase().contains(part))
                    {
                        if let Some(value) = value.as_str().filter(|value| !value.is_empty()) {
                            secrets.push(value.to_owned());
                            if let Some(token) = value.strip_prefix("Bearer ") {
                                secrets.push(token.to_owned());
                            }
                        }
                    }
                }
            }
        }
    }
    let parent = crate::data_paths::scratch_root();
    fs::create_dir_all(&parent).map_err(|_| "无法创建 Cline MCP 临时目录。")?;
    let mut builder = fs::DirBuilder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    let directory = parent.join(format!("cline-mcp-{}", uuid::Uuid::new_v4()));
    builder
        .create(&directory)
        .map_err(|_| "无法创建 Cline MCP 临时目录。")?;
    let settings = Settings { directory, secrets };
    let file = settings.directory.join("cline_mcp_settings.json");
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let bytes = serde_json::to_vec(&saved).map_err(|_| "无法生成 Cline MCP 配置。")?;
    options
        .open(&file)
        .and_then(|mut file| file.write_all(&bytes))
        .map_err(|_| "无法写入 Cline MCP 临时配置。")?;
    cmd.env("CLINE_MCP_SETTINGS_PATH", file)
        .env("CLINE_SESSION_BACKEND_MODE", "local");
    Ok(Some(settings))
}

#[cfg(test)]
#[path = "cline_mcp_tests.rs"]
mod tests;
