//! Forge boundary. Credentials stay native; provider mappings and
//! transport are independent from Tauri commands and from conversation state.
mod api;
mod services;
use services::Service;
mod http;
mod types;
mod writes;
use crate::{credentials, host_store::HostStore};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::Path;
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{Mutex, OnceLock},
};
use types::*;
type AccountKey = (PathBuf, String);
static ACCOUNT_OPERATIONS: OnceLock<Mutex<HashMap<AccountKey, u64>>> = OnceLock::new();
fn operations() -> &'static Mutex<HashMap<AccountKey, u64>> {
    ACCOUNT_OPERATIONS.get_or_init(|| Mutex::new(HashMap::new()))
}
#[cfg(test)]
fn begin(root: &Path, p: Provider) -> Result<u64, String> {
    begin_at(root, &Service::default_for(p))
}
fn begin_at(root: &Path, service: &Service) -> Result<u64, String> {
    let mut all = operations().lock().map_err(|_| "账号连接锁不可用")?;
    let version = all.entry((root.to_path_buf(), service.key())).or_default();
    *version = version.checked_add(1).ok_or("账号连接版本超限")?;
    Ok(*version)
}
#[cfg(test)]
fn revoke(root: &Path, p: Provider) -> Result<(), String> {
    revoke_at(root, &Service::default_for(p))
}
fn revoke_at(root: &Path, service: &Service) -> Result<(), String> {
    let mut all = operations().lock().map_err(|_| "账号连接锁不可用")?;
    let version = all.entry((root.to_path_buf(), service.key())).or_default();
    *version = version.checked_add(1).ok_or("账号连接版本超限")?;
    credentials::write(root, &service.key(), None)?;
    services::forget(root, service)
}
#[derive(Deserialize, Serialize)]
struct Credential {
    token: String,
    account: String,
    #[serde(default)]
    identity: String,
}
fn credential_identity(auth: &Credential) -> String {
    if !auth.identity.is_empty() {
        return auth.identity.clone();
    }
    crate::host_store::fingerprint(&serde_json::json!([
        "legacy-forge",
        auth.account,
        auth.token
    ]))
}
#[cfg(test)]
fn key(provider: Provider) -> String {
    format!("forge:{}:{}", provider.id(), provider.host())
}
#[cfg(test)]
fn credential(root: &Path, provider: Provider) -> Result<Option<Credential>, String> {
    credentials::read(root, &key(provider))?
        .map(|s| serde_json::from_str(&s).map_err(|_| "代码托管凭据格式无效，请重新连接".into()))
        .transpose()
}
#[cfg(test)]
fn provider(raw: &str, host: &str) -> Result<Provider, String> {
    let p = Provider::parse(raw)?;
    if host.trim().trim_end_matches('/').to_ascii_lowercase() != p.host() {
        return Err("服务地址与代码托管服务不匹配".into());
    }
    Ok(p)
}
fn validate_token(token: &str) -> Result<(), String> {
    if token.trim().is_empty()
        || token.len() > 1024
        || token
            .bytes()
            .any(|b| b.is_ascii_control() || b.is_ascii_whitespace())
    {
        Err("访问令牌无效，请粘贴完整令牌".into())
    } else {
        Ok(())
    }
}
async fn system_token(service: &Service, repo: &Repository, search_path: &str) -> Option<String> {
    let home = crate::user_home::directory().ok()?;
    let cli = match service.provider {
        Provider::Github => Some(("gh", ["auth", "token", "--hostname", service.host.as_str()])),
        Provider::Gitlab | Provider::Gitee => None,
    };
    // Only use provider environment credentials for the matching public host.
    let variables: &[&str] = match (service.provider, service.host == service.provider.host()) {
        (Provider::Github, true) => &["GH_TOKEN", "GITHUB_TOKEN"],
        (Provider::Gitlab, true) => &["GITLAB_TOKEN"],
        _ => &[],
    };
    for variable in variables {
        if let Ok(token) = std::env::var(variable) {
            if validate_token(&token).is_ok() {
                return Some(token);
            }
        }
    }
    if let Some((program, args)) = cli {
        let mut command = tokio::process::Command::new(program);
        command
            .args(args)
            .env("PATH", search_path)
            .env("GH_PROMPT_DISABLED", "1");
        if service.host != service.provider.host() {
            command
                .env_remove("GH_ENTERPRISE_TOKEN")
                .env_remove("GITHUB_ENTERPRISE_TOKEN");
        }
        if let Ok(output) = tokio::time::timeout(
            std::time::Duration::from_secs(3),
            command
                .current_dir(&home)
                .kill_on_drop(true)
                .stdin(std::process::Stdio::null())
                .output(),
        )
        .await
        {
            if let Ok(output) = output {
                if output.status.success() {
                    let token = String::from_utf8_lossy(&output.stdout).trim().to_owned();
                    if validate_token(&token).is_ok() {
                        return Some(token);
                    }
                }
            }
        }
    }
    let address = reqwest::Url::parse(&repo.web_url).ok()?;
    let path = address.path().trim_start_matches('/');
    for path in [format!("{path}.git"), path.to_owned()] {
        let query = format!("protocol=https\nhost={}\npath={path}\n\n", service.host);
        if let Some(output) = super::command::credential_fill(&home, search_path, &query).await {
            if let Some(token) = output
                .lines()
                .find_map(|line| line.strip_prefix("password="))
            {
                if validate_token(token).is_ok() {
                    return Some(token.to_owned());
                }
            }
        }
    }
    None
}

async fn local_credential(
    service: &Service,
    repo: &Repository,
    search_path: &str,
) -> Result<Option<Credential>, String> {
    let Some(token) = system_token(service, repo, search_path).await else {
        return Ok(None);
    };
    let user = http::Reader::at(service.provider, service.api(), token.clone())?
        .get("/user", &[])
        .await?
        .value;
    let account = user["login"]
        .as_str()
        .or(user["username"].as_str())
        .filter(|account| !account.is_empty())
        .ok_or("托管服务未返回账号名称")?
        .to_owned();
    let identity =
        crate::host_store::fingerprint(&json!(["system-forge", service.key(), account, token]));
    Ok(Some(Credential {
        token,
        account,
        identity,
    }))
}

async fn reader(
    root: &Path,
    url: &str,
    search_path: &str,
) -> Result<(http::Reader, Repository), String> {
    let (service, repo) = services::repository(root, url)?;
    let token = match services::credential(root, &service)? {
        Some(auth) => auth.token,
        None => system_token(&service, &repo, search_path)
            .await
            .unwrap_or_default(),
    };
    Ok((
        http::Reader::at(service.provider, service.api(), token)?,
        repo,
    ))
}

#[cfg(test)]
fn status(root: &Path, p: Provider) -> Result<Connection, String> {
    status_at(root, &Service::default_for(p))
}
fn status_at(root: &Path, service: &Service) -> Result<Connection, String> {
    let stored = services::credential(root, service)?;
    Ok(connection(service, stored, "saved"))
}
fn connection(service: &Service, auth: Option<Credential>, source: &'static str) -> Connection {
    Connection {
        provider: service.provider,
        host: service.host.clone(),
        connected: auth.is_some(),
        identity: auth.as_ref().map(credential_identity),
        source: auth.as_ref().map(|_| source),
        account: auth.map(|c| c.account),
    }
}
async fn connect_at(root: &Path, service: &Service, token: String) -> Result<Connection, String> {
    validate_token(&token)?;
    let version = begin_at(root, service)?;
    let read = http::Reader::at(service.provider, service.api(), token.clone())?;
    let user = read.get("/user", &[]).await?.value;
    commit_credential_at(root, service, version, token, &user)?;
    status_at(root, service)
}
#[cfg(test)]
fn commit_credential(
    root: &Path,
    p: Provider,
    version: u64,
    token: String,
    user: &serde_json::Value,
) -> Result<(), String> {
    commit_credential_at(root, &Service::default_for(p), version, token, user)
}
fn commit_credential_at(
    root: &Path,
    service: &Service,
    version: u64,
    token: String,
    user: &serde_json::Value,
) -> Result<(), String> {
    let all = operations().lock().map_err(|_| "账号连接锁不可用")?;
    if all.get(&(root.to_path_buf(), service.key())) != Some(&version) {
        return Err("账号连接已取消或被更新，请重新连接".into());
    }
    save_credential_at(root, service, token, user)
}
#[cfg(test)]
fn save_credential(
    root: &Path,
    p: Provider,
    token: String,
    user: &serde_json::Value,
) -> Result<(), String> {
    save_credential_at(root, &Service::default_for(p), token, user)
}
fn save_credential_at(
    root: &Path,
    service: &Service,
    token: String,
    user: &serde_json::Value,
) -> Result<(), String> {
    let account = user[if service.provider != Provider::Gitlab {
        "login"
    } else {
        "username"
    }]
    .as_str()
    .filter(|s| !s.is_empty())
    .ok_or("账号验证响应无效，未保存令牌")?
    .to_string();
    services::remember(root, service)?;
    credentials::write(
        root,
        &service.key(),
        Some(
            &serde_json::to_string(&Credential {
                token,
                account,
                identity: uuid::Uuid::new_v4().to_string(),
            })
            .map_err(|_| "无法保存代码托管凭据")?,
        ),
    )
}
#[cfg(test)]
mod tests;

fn serialize(value: impl Serialize) -> Result<Value, String> {
    serde_json::to_value(value).map_err(|error| error.to_string())
}

#[cfg(feature = "desktop")]
pub(crate) async fn dispatch(
    app: &tauri::AppHandle,
    root: &Path,
    store: &HostStore,
    search_path: &str,
    method: &str,
    args: &Value,
) -> Result<Value, String> {
    let text = |key| {
        args[key]
            .as_str()
            .ok_or_else(|| format!("代码托管参数 {key} 无效"))
    };
    let service = || Service::new(Provider::parse(text("provider")?)?, text("rawHost")?);
    let repo = || async { reader(root, text("repositoryUrl")?, search_path).await };
    let number = || {
        args["number"]
            .as_u64()
            .ok_or("合并请求编号无效".to_string())
    };
    let page = args["page"].as_u64().unwrap_or(1).clamp(1, u32::MAX as u64) as u32;
    match method {
        "connections" => serialize(
            services::registered(root)?
                .iter()
                .map(|s| status_at(root, s))
                .collect::<Result<Vec<_>, _>>()?,
        ),
        "connect" => serialize(connect_at(root, &service()?, text("token")?.into()).await?),
        "disconnect" => {
            revoke_at(root, &service()?)?;
            Ok(Value::Null)
        }
        "status" => {
            let service = service()?;
            let saved = status_at(root, &service)?;
            if saved.connected {
                return serialize(saved);
            }
            if let Some(url) = args["repositoryUrl"].as_str() {
                let repo = Repository::parse_at(url, service.provider, &service.host)?;
                if service.host == service.provider.host()
                    || services::registered(root)?
                        .iter()
                        .any(|item| item.key() == service.key())
                {
                    return serialize(connection(
                        &service,
                        local_credential(&service, &repo, search_path).await?,
                        "system",
                    ));
                }
            }
            serialize(saved)
        }
        "pull_requests" => {
            let (read, repo) = repo().await?;
            serialize(
                api::requests(
                    &read,
                    &repo,
                    args["stateFilter"].as_str().unwrap_or("open"),
                    page,
                )
                .await?,
            )
        }
        "pull_request" => {
            let (read, repo) = repo().await?;
            serialize(api::detail(&read, &repo, number()?).await?)
        }
        "pull_request_checks" => {
            let (read, repo) = repo().await?;
            serialize(api::checks(&read, &repo, number()?, page).await?)
        }
        "pull_request_comments" => {
            let (read, repo) = repo().await?;
            serialize(
                api::comments(
                    &read,
                    &repo,
                    number()?,
                    page,
                    args["kind"].as_str().unwrap_or("discussion"),
                )
                .await?,
            )
        }
        "pull_request_files" => {
            let (read, repo) = repo().await?;
            serialize(api::files(&read, &repo, number()?, page).await?)
        }
        "write" => {
            let request = serde_json::from_value(args["request"].clone())
                .map_err(|_| "代码托管写入参数无效")?;
            serialize(writes::execute(root, store, request, search_path).await?)
        }
        "write_history" => serialize(writes::history(
            store,
            &services::repository(root, text("repositoryUrl")?)?.1,
        )?),
        "write_acknowledge" => serialize(writes::acknowledge(store, text("commandId")?)?),
        "open" => {
            use tauri_plugin_opener::OpenerExt;
            let url = reqwest::Url::parse(text("url")?).map_err(|_| "网页地址无效")?;
            if url.scheme() != "https"
                || url.host_str().is_none()
                || !url.username().is_empty()
                || url.password().is_some()
            {
                return Err("请选择 HTTPS 托管网页".into());
            }
            app.opener()
                .open_url(url.as_str(), None::<&str>)
                .map_err(|e| e.to_string())?;
            Ok(json!({"opened":true}))
        }
        _ => Err("未知的代码托管操作".into()),
    }
}
