//! Forge boundary. Credentials stay native; provider mappings and
//! transport are independent from Tauri commands and from conversation state.
mod api;
mod services;
use services::Service;
mod http;
mod types;
mod writes;
use crate::{credentials, Hub};
use serde::{Deserialize, Serialize};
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
fn directory(state: &Hub) -> Result<&Path, String> {
    state.file.parent().ok_or("应用目录不存在".into())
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
fn reader(state: &Hub, url: &str) -> Result<(http::Reader, Repository), String> {
    let (service, repo) = services::repository(directory(state)?, url)?;
    let token = services::credential(directory(state)?, &service)?
        .map(|auth| auth.token)
        .unwrap_or_default();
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
    Ok(Connection {
        provider: service.provider,
        host: service.host.clone(),
        connected: stored.is_some(),
        identity: stored.as_ref().map(credential_identity),
        account: stored.map(|c| c.account),
    })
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
#[tauri::command]
pub async fn forge_connect(
    state: tauri::State<'_, Hub>,
    provider: String,
    raw_host: String,
    token: String,
) -> Result<Connection, String> {
    connect_at(
        directory(&state)?,
        &Service::new(Provider::parse(&provider)?, &raw_host)?,
        token,
    )
    .await
}
#[tauri::command]
pub fn forge_disconnect(
    state: tauri::State<'_, Hub>,
    provider: String,
    raw_host: String,
) -> Result<(), String> {
    let service = Service::new(Provider::parse(&provider)?, &raw_host)?;
    revoke_at(directory(&state)?, &service)
}
#[tauri::command]
pub fn forge_status(
    state: tauri::State<'_, Hub>,
    provider: String,
    raw_host: String,
) -> Result<Connection, String> {
    status_at(
        directory(&state)?,
        &Service::new(Provider::parse(&provider)?, &raw_host)?,
    )
}
#[tauri::command]
pub async fn forge_pull_requests(
    state: tauri::State<'_, Hub>,
    repository_url: String,
    state_filter: Option<String>,
    page: Option<u32>,
) -> Result<Page<PullRequest>, String> {
    let (read, repo) = reader(&state, &repository_url)?;
    api::requests(
        &read,
        &repo,
        state_filter.as_deref().unwrap_or("open"),
        page.unwrap_or(1),
    )
    .await
}
#[tauri::command]
pub async fn forge_pull_request(
    state: tauri::State<'_, Hub>,
    repository_url: String,
    number: u64,
) -> Result<PullRequest, String> {
    let (read, repo) = reader(&state, &repository_url)?;
    api::detail(&read, &repo, number).await
}
#[tauri::command]
pub async fn forge_pull_request_checks(
    state: tauri::State<'_, Hub>,
    repository_url: String,
    number: u64,
    page: Option<u32>,
) -> Result<Page<Check>, String> {
    let (read, repo) = reader(&state, &repository_url)?;
    api::checks(&read, &repo, number, page.unwrap_or(1)).await
}
#[tauri::command]
pub async fn forge_pull_request_comments(
    state: tauri::State<'_, Hub>,
    repository_url: String,
    number: u64,
    page: Option<u32>,
    kind: Option<String>,
) -> Result<Page<Comment>, String> {
    let (read, repo) = reader(&state, &repository_url)?;
    api::comments(
        &read,
        &repo,
        number,
        page.unwrap_or(1),
        kind.as_deref().unwrap_or("discussion"),
    )
    .await
}
#[tauri::command]
pub async fn forge_pull_request_files(
    state: tauri::State<'_, Hub>,
    repository_url: String,
    number: u64,
    page: Option<u32>,
) -> Result<Page<ChangedFile>, String> {
    let (read, repo) = reader(&state, &repository_url)?;
    api::files(&read, &repo, number, page.unwrap_or(1)).await
}
#[cfg(test)]
mod tests;

#[tauri::command]
pub async fn forge_write(
    state: tauri::State<'_, Hub>,
    request: writes::WriteRequest,
) -> Result<writes::WriteReceipt, String> {
    writes::execute(directory(&state)?, &state.host, request).await
}
#[tauri::command]
pub fn forge_write_history(
    state: tauri::State<'_, Hub>,
    repository_url: String,
) -> Result<Vec<writes::WriteReceipt>, String> {
    writes::history(
        &state.host,
        &services::repository(directory(&state)?, &repository_url)?.1,
    )
}
#[tauri::command]
pub fn forge_write_acknowledge(
    state: tauri::State<'_, Hub>,
    command_id: String,
) -> Result<writes::WriteReceipt, String> {
    writes::acknowledge(&state.host, &command_id)
}

#[tauri::command]
pub fn forge_connections(state: tauri::State<'_, Hub>) -> Result<Vec<Connection>, String> {
    services::registered(directory(&state)?)?
        .iter()
        .map(|s| status_at(directory(&state)?, s))
        .collect()
}
