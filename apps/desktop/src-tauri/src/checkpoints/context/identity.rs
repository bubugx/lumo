//! Local restore admission identity. Only opaque digests are persisted; this
//! never exports auth documents or interprets a JWT as proof of authorization.
use crate::types::RunRequest;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{fs, io::Read, path::Path};

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Stamp {
    digest: Option<String>,
    reason: Option<String>,
}

pub(super) fn capture(request: &RunRequest, key: Option<&str>) -> Stamp {
    match material(request, key) {
        Ok(value) => Stamp {
            digest: Some(crate::host_store::fingerprint(&value)),
            reason: None,
        },
        Err(reason) => Stamp {
            digest: None,
            reason: Some(reason),
        },
    }
}

pub(super) fn verify(saved: &Stamp, request: &RunRequest, key: Option<&str>) -> Result<(), String> {
    let previous = saved.digest.as_ref().ok_or_else(|| {
        saved
            .reason
            .clone()
            .unwrap_or("原任务没有可靠的账号与 CLI 身份记录".into())
    })?;
    let current = material(request, key)?;
    if previous != &crate::host_store::fingerprint(&current) {
        return Err(
            "账号、CLI 文件、模型密钥或有效配置已改变，无法使用原任务身份联合恢复。".into(),
        );
    }
    Ok(())
}

fn read(path: &Path) -> Result<Option<Vec<u8>>, String> {
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NONBLOCK | libc::O_CLOEXEC);
    }
    let file = match options.open(path) {
        Ok(file) => file,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err("无法读取原任务的账号或 CLI 配置，未执行恢复。".into()),
    };
    if !file
        .metadata()
        .map_err(|_| "无法校验账号配置文件")?
        .is_file()
    {
        return Err("账号配置不是普通文件，无法验证恢复身份。".into());
    }
    let mut bytes = vec![];
    file.take(4 * 1024 * 1024 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "无法读取账号配置")?;
    if bytes.len() > 4 * 1024 * 1024 {
        return Err("账号配置超过恢复身份校验的读取上限。".into());
    }
    Ok(Some(bytes))
}

fn file_identity(path: &Path) -> Result<Value, String> {
    let path = fs::canonicalize(path).map_err(|_| "原任务的 CLI 文件已不存在，无法恢复。")?;
    let m = fs::metadata(&path).map_err(|_| "无法校验 CLI 文件身份")?;
    if !m.is_file() {
        return Err("原任务 CLI 路径不是文件".into());
    }
    let time = m
        .modified()
        .and_then(|t| {
            t.duration_since(std::time::UNIX_EPOCH)
                .map_err(std::io::Error::other)
        })
        .map_err(|_| "无法校验 CLI 修改时间")?
        .as_nanos()
        .to_string();
    #[cfg(unix)]
    let native = {
        use std::os::unix::fs::MetadataExt;
        json!([m.dev(), m.ino(), m.mode(), m.ctime(), m.ctime_nsec()])
    };
    #[cfg(not(unix))]
    let native = Value::Null;
    Ok(json!({"path":path,"size":m.len(),"modified":time,"native":native}))
}

fn account(bytes: &[u8]) -> Result<Value, String> {
    let value: Value =
        serde_json::from_slice(bytes).map_err(|_| "Codex 登录文件无法解析，无法验证账号身份。")?;
    if let Some(key) = value
        .get("OPENAI_API_KEY")
        .and_then(Value::as_str)
        .filter(|k| !k.is_empty())
    {
        return Ok(json!({"kind":"api-key","key":key}));
    }
    // Codex refreshes token bytes and timestamps in-place. Its persisted account
    // identifier remains stable across these refreshes; do not bind to expiry.
    if let Some(id) = value
        .pointer("/tokens/account_id")
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty())
    {
        return Ok(json!({"kind":"subscription","account":id,"mode":value.get("auth_mode")}));
    }
    // Unknown auth formats must never compare equal just because fields were
    // discarded. Exact content remains a conservative compatibility boundary.
    if value.is_object() && value.as_object().is_some_and(|o| !o.is_empty()) {
        return Ok(json!({"kind":"opaque","document":value}));
    }
    Err("Codex 登录记录没有可识别的账号身份，请先登录后创建新任务。".into())
}

fn material(request: &RunRequest, key: Option<&str>) -> Result<Value, String> {
    if request.agent.protocol != "codex" {
        return Err("此 Agent 尚未提供经过验证的联合恢复身份。".into());
    }
    let root = request
        .state_root
        .as_ref()
        .ok_or("原任务缺少私有 CLI 配置目录")?;
    let prepared = crate::agent_storage::prepare_agent(Path::new(root), &request.agent)?
        .ok_or("当前 CLI 没有可校验的私有配置目录")?;
    let mut files = vec![file_identity(Path::new(&request.agent.command))?];
    for arg in &request.agent.args {
        let path = Path::new(arg);
        // Record launcher scripts without treating flags or nonexistent values
        // as filesystem paths. Relative script arguments resolve in task cwd.
        let path = if path.is_absolute() {
            path.to_path_buf()
        } else {
            Path::new(&request.cwd).join(path)
        };
        if path.is_file() {
            files.push(file_identity(&path)?);
        }
    }
    let mut inherited = serde_json::Map::new();
    if request.agent.instance_id.is_none() {
        for name in crate::agent_storage::AUTH_ENV {
            if let Ok(value) = std::env::var(name) {
                inherited.insert((*name).into(), Value::String(value));
            }
        }
    }
    let auth = if request.profile.is_some() {
        json!({"kind":"configured-model","key":key.filter(|k| !k.is_empty()).ok_or("原任务的模型密钥不可用，请检查模型设置。")?})
    } else if let Some(key) = request
        .agent
        .env
        .get("CODEX_API_KEY")
        .or(request.agent.env.get("OPENAI_API_KEY"))
        .filter(|key| request.agent.instance_id.is_none() && !key.is_empty())
    {
        // Explicit environment takes precedence over the native login file.
        json!({"kind":"environment","key":key})
    } else if let Some(key) = inherited
        .get("OPENAI_API_KEY")
        .or(inherited.get("CODEX_API_KEY"))
    {
        json!({"kind":"environment","key":key})
    } else {
        let bytes = read(&prepared.1.join("auth.json"))?
            .ok_or("未找到可验证的 Codex 登录文件；钥匙串登录暂不支持联合恢复身份校验。")?;
        account(&bytes)?
    };
    let config =
        read(&prepared.1.join("config.toml"))?.map(|b| crate::host_store::fingerprint(&json!(b)));
    Ok(
        json!({"version":1,"agent":request.agent,"profile":request.profile,"auth":auth,"inherited":inherited,"config":config,"directory":fs::canonicalize(prepared.1).map_err(|_| "私有 CLI 目录已改变")?,"files":files}),
    )
}

#[cfg(test)]
mod tests;
