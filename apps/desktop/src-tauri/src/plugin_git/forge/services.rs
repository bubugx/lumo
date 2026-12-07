//! Explicit host-scoped service registration. Private company hosts are allowed
//! only after configuration; credentials never follow repository-supplied hosts.
use super::{types::*, Credential};
use crate::credentials;
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Service {
    pub provider: Provider,
    pub host: String,
}
impl Service {
    pub fn new(provider: Provider, raw: &str) -> Result<Self, String> {
        let raw = raw.trim().trim_end_matches('/');
        let raw = raw.strip_prefix("https://").unwrap_or(raw);
        let url = reqwest::Url::parse(&format!("https://{raw}")).map_err(|_| "托管服务地址无效")?;
        if raw.is_empty()
            || raw.len() > 253
            || raw.contains(['/', '?', '#', '@', '\\'])
            || raw.chars().any(|c| c.is_control() || c.is_whitespace())
            || url.host_str().is_none()
            || !url.username().is_empty()
            || url.password().is_some()
        {
            return Err("请输入托管服务域名或 HTTPS 地址，可包含端口，不包含仓库路径".into());
        }
        let host = url
            .as_str()
            .trim_start_matches("https://")
            .trim_end_matches('/')
            .to_string();
        for p in [Provider::Github, Provider::Gitlab, Provider::Gitee] {
            if host == p.host() && p != provider {
                return Err("服务地址与接口类型不匹配".into());
            }
        }
        Ok(Self { provider, host })
    }
    pub fn default_for(provider: Provider) -> Self {
        Self {
            provider,
            host: provider.host().into(),
        }
    }
    pub fn key(&self) -> String {
        format!("forge:{}:{}", self.provider.id(), self.host)
    }
    pub fn api(&self) -> String {
        if self.host == self.provider.host() {
            return self.provider.api().into();
        }
        format!(
            "https://{}/{}",
            self.host,
            match self.provider {
                Provider::Github => "api/v3",
                Provider::Gitlab => "api/v4",
                Provider::Gitee => "api/v5",
            }
        )
    }
}
pub fn registered(root: &Path) -> Result<Vec<Service>, String> {
    let data = credentials::read(root, "forge:services")?;
    let services: Vec<Service> = data
        .map(|s| serde_json::from_str(&s).map_err(|_| "托管服务配置无效"))
        .transpose()?
        .unwrap_or_default();
    services
        .into_iter()
        .map(|s| Service::new(s.provider, &s.host))
        .collect()
}
pub fn remember(root: &Path, service: &Service) -> Result<(), String> {
    let mut services = registered(root)?;
    if services
        .iter()
        .any(|s| s.host == service.host && s.provider != service.provider)
    {
        return Err("此域名已配置为另一种托管服务，请先断开原连接".into());
    }
    if !services.iter().any(|s| s.key() == service.key()) {
        if services.len() >= 40 {
            return Err("托管服务配置已达上限".into());
        }
        services.push(service.clone());
        credentials::write(
            root,
            "forge:services",
            Some(&serde_json::to_string(&services).map_err(|_| "无法保存托管服务")?),
        )?;
    }
    Ok(())
}
pub fn forget(root: &Path, service: &Service) -> Result<(), String> {
    let mut services = registered(root)?;
    services.retain(|s| s.key() != service.key());
    credentials::write(
        root,
        "forge:services",
        Some(&serde_json::to_string(&services).map_err(|_| "无法保存托管服务")?),
    )
}
pub fn credential(root: &Path, service: &Service) -> Result<Option<Credential>, String> {
    credentials::read(root, &service.key())?
        .map(|s| serde_json::from_str(&s).map_err(|_| "代码托管凭据格式无效，请重新连接".into()))
        .transpose()
}
pub fn repository(root: &Path, url: &str) -> Result<(Service, Repository), String> {
    if let Ok(repo) = Repository::parse(url) {
        return Ok((Service::default_for(repo.provider), repo));
    }
    for service in registered(root)? {
        if let Ok(repo) = Repository::parse_at(url, service.provider, &service.host) {
            return Ok((service, repo));
        }
    }
    Err("仓库链接无效或尚未配置该自建服务，请先添加托管服务并验证令牌".into())
}
