//! Listener identity comes only from native configuration, never request or
//! proxy headers. TLS terminates at a user-managed trusted reverse proxy.
use serde_json::Value;
use std::time::Duration;

pub(super) fn public_origin(raw: Option<&str>) -> Result<Option<String>, String> {
    let Some(raw) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    let url = reqwest::Url::parse(raw).map_err(|_| "HTTPS 入口地址无效".to_string())?;
    if raw.contains('\\')
        || url.scheme() != "https"
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("请输入独立 HTTPS 站点地址，不含路径、账号、查询参数或片段".into());
    }
    Ok(Some(url.origin().ascii_serialization()))
}

#[derive(Clone, PartialEq, Eq)]
pub struct Verification {
    pub(super) origin: String,
    pub(super) instance: String,
}
impl Verification {
    pub async fn verify(&self) -> Result<(), String> {
        // No redirects, disabled certificate checks, cookies or bearer token.
        // A route reaching another installation must not be reported as ready.
        let client = reqwest::Client::builder()
            .https_only(true)
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(8))
            .build()
            .map_err(|_| "无法创建 HTTPS 检查连接".to_string())?;
        let mut response = client
            .get(format!(
                "{}/.well-known/oauth-protected-resource/mcp",
                self.origin
            ))
            .header(reqwest::header::CACHE_CONTROL, "no-cache")
            .send()
            .await
            .map_err(|_| "无法通过可信 HTTPS 连接入口，请检查证书、代理和隧道".to_string())?;
        if response.status() != reqwest::StatusCode::OK {
            return Err(format!(
                "HTTPS 入口返回 {}，请检查代理路由",
                response.status().as_u16()
            ));
        }
        let mut body = Vec::new();
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|_| "HTTPS 检查响应中断".to_string())?
        {
            if body.len() + chunk.len() > 16 * 1024 {
                return Err("HTTPS 入口没有返回有效的 Lumo 发现文档".into());
            }
            body.extend_from_slice(&chunk);
        }
        let value: Value = serde_json::from_slice(&body)
            .map_err(|_| "HTTPS 入口没有返回有效的 Lumo 发现文档".to_string())?;
        if value["resource"] != format!("{}/mcp", self.origin)
            || value["authorization_servers"] != serde_json::json!([self.origin])
            || value["lumo_instance_id"] != self.instance
        {
            return Err("HTTPS 入口未连接到当前 Lumo，请检查目标电脑与代理配置".into());
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn identity_is_an_explicit_https_origin_not_a_forwarded_url() {
        assert_eq!(public_origin(None).unwrap(), None);
        assert_eq!(public_origin(Some("  ")).unwrap(), None);
        assert_eq!(
            public_origin(Some("https://LUMO.example:443/"))
                .unwrap()
                .as_deref(),
            Some("https://lumo.example")
        );
        assert_eq!(
            public_origin(Some("https://lumo.example:8443"))
                .unwrap()
                .as_deref(),
            Some("https://lumo.example:8443")
        );
        for raw in [
            "http://lumo.example",
            "https://user@lumo.example",
            "https://lumo.example/path",
            "https://lumo.example/?q=x",
            "https://lumo.example/#x",
            "https://lumo.example\\@other.example",
            "file:///tmp/",
        ] {
            assert!(public_origin(Some(raw)).is_err(), "{raw}");
        }
    }
}
