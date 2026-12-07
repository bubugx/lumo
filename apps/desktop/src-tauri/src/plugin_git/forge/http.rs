use super::types::Provider;
use reqwest::{
    header::{HeaderValue, AUTHORIZATION, LINK, RETRY_AFTER},
    Client, Url,
};
use serde_json::Value;
use std::{sync::OnceLock, time::Duration};
const LIMIT: usize = 8 * 1024 * 1024;
static CLIENT: OnceLock<Client> = OnceLock::new();

pub struct Reader {
    client: Client,
    pub provider: Provider,
    base: String,
    token: String,
}
pub struct Response {
    pub value: Value,
    pub has_next: bool,
}
#[derive(Debug)]
pub struct WriteFailure {
    pub uncertain: bool,
    pub message: String,
}
impl WriteFailure {
    pub fn uncertain(message: &str) -> Self {
        Self {
            uncertain: true,
            message: format!("{message}；操作结果待核对，请先在平台确认，勿重复提交"),
        }
    }
    pub fn rejected(message: &str) -> Self {
        Self {
            uncertain: false,
            message: message.into(),
        }
    }
}
impl Reader {
    #[cfg(test)]
    pub fn new(provider: Provider, token: String) -> Result<Self, String> {
        Self::at(provider, provider.api().into(), token)
    }
    pub fn at(provider: Provider, base: String, token: String) -> Result<Self, String> {
        let client = if let Some(client) = CLIENT.get() {
            client.clone()
        } else {
            let client = Client::builder()
                .connect_timeout(Duration::from_secs(8))
                .timeout(Duration::from_secs(25))
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .map_err(|_| "无法初始化代码托管连接")?;
            let _ = CLIENT.set(client.clone());
            client
        };
        Ok(Self {
            client,
            provider,
            base,
            token,
        })
    }
    #[cfg(test)]
    pub fn fixture(provider: Provider, base: String, token: String) -> Self {
        Self {
            client: Client::builder()
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .unwrap(),
            provider,
            base,
            token,
        }
    }
    pub async fn get(&self, path: &str, query: &[(&str, String)]) -> Result<Response, String> {
        if !path.starts_with('/') || path.contains('?') || path.contains('#') {
            return Err("代码托管请求路径无效".into());
        }
        let url =
            Url::parse(&format!("{}{path}", self.base)).map_err(|_| "代码托管请求地址无效")?;
        let mut request = self
            .client
            .get(url)
            .query(query)
            .header("Accept", "application/json")
            .header("User-Agent", "Lumo");
        if !self.token.is_empty() {
            let mut secret = HeaderValue::from_str(&if self.provider != Provider::Gitlab {
                format!("Bearer {}", self.token)
            } else {
                self.token.clone()
            })
            .map_err(|_| "访问令牌无效")?;
            secret.set_sensitive(true);
            request = request.header(
                if self.provider != Provider::Gitlab {
                    AUTHORIZATION.as_str()
                } else {
                    "PRIVATE-TOKEN"
                },
                secret,
            );
        }
        let response = request.send().await.map_err(|e| {
            if e.is_timeout() {
                "代码托管请求超时，请检查网络后重试".to_string()
            } else {
                "无法连接代码托管服务，请检查网络后重试".into()
            }
        })?;
        let code = response.status().as_u16();
        if !response.status().is_success() {
            let wait = response
                .headers()
                .get(RETRY_AFTER)
                .and_then(|v| v.to_str().ok())
                .and_then(|v| v.parse::<u64>().ok());
            return Err(match code {
                401 => "托管账号登录已失效，请更新本机登录后重试".into(),
                403 | 429 => format!(
                    "访问受限，请检查仓库读取权限或请求额度{}",
                    wait.map(|s| format!("，{s} 秒后重试")).unwrap_or_default()
                ),
                404 if self.token.is_empty() => {
                    "无法公开访问此仓库或请求，请检查地址和托管账号".into()
                }
                404 => "当前账号无法访问此仓库或请求，请检查地址和账号权限".into(),
                300..=399 => "服务返回跳转，已停止请求；请使用受支持的仓库首页链接".into(),
                _ => format!("代码托管服务返回 HTTP {code}，请稍后重试"),
            });
        }
        let has_next = response
            .headers()
            .get(LINK)
            .and_then(|v| v.to_str().ok())
            .is_some_and(|v| v.split(',').any(|part| part.contains("rel=\"next\"")))
            || response
                .headers()
                .get("x-next-page")
                .and_then(|v| v.to_str().ok())
                .is_some_and(|v| v.parse::<u32>().is_ok_and(|p| p > 0));
        if response
            .content_length()
            .is_some_and(|len| len > LIMIT as u64)
        {
            return Err("代码托管响应超过 8 MiB，请缩小查询范围".into());
        }
        let mut body = Vec::new();
        let mut response = response;
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|_| "代码托管响应读取失败，请重试")?
        {
            if body.len() + chunk.len() > LIMIT {
                return Err("代码托管响应超过 8 MiB，请缩小查询范围".into());
            }
            body.extend_from_slice(&chunk);
        }
        Ok(Response {
            value: serde_json::from_slice(&body)
                .map_err(|_| "代码托管返回了无效 JSON，请稍后重试")?,
            has_next,
        })
    }
    /// No retries. Once dispatch intent is persisted, any transport failure is
    /// ambiguous even if the client thinks that connecting failed.
    pub async fn write(
        &self,
        method: reqwest::Method,
        path: &str,
        body: &Value,
    ) -> Result<Value, WriteFailure> {
        if !matches!(method, reqwest::Method::POST | reqwest::Method::PUT)
            || !path.starts_with('/')
            || path.contains('?')
            || path.contains('#')
            || self.token.is_empty()
        {
            return Err(WriteFailure::rejected("写操作参数或认证无效"));
        }
        let url = Url::parse(&format!("{}{path}", self.base))
            .map_err(|_| WriteFailure::rejected("写操作地址无效"))?;
        let mut secret = HeaderValue::from_str(&if self.provider != Provider::Gitlab {
            format!("Bearer {}", self.token)
        } else {
            self.token.clone()
        })
        .map_err(|_| WriteFailure::rejected("访问令牌无效"))?;
        secret.set_sensitive(true);
        let response = self
            .client
            .request(method, url)
            .header("Accept", "application/json")
            .header("User-Agent", "Lumo")
            .header(
                if self.provider != Provider::Gitlab {
                    AUTHORIZATION.as_str()
                } else {
                    "PRIVATE-TOKEN"
                },
                secret,
            )
            .json(body)
            .send()
            .await
            .map_err(|_| WriteFailure::uncertain("写操作连接中断或超时"))?;
        let code = response.status().as_u16();
        if !response.status().is_success() {
            let wait = response
                .headers()
                .get(RETRY_AFTER)
                .and_then(|v| v.to_str().ok())
                .and_then(|v| v.parse::<u64>().ok());
            return Err(match code {
                401 => WriteFailure::rejected("访问令牌无效或已过期，请重新连接账号"),
                403 => WriteFailure::rejected("平台拒绝写入，请检查仓库写权限、审批资格或分支保护；需要重新认证的审批请在平台完成"),
                404 => WriteFailure::rejected("仓库或请求不存在，或当前账号没有写入权限"),
                405 => WriteFailure::rejected("平台拒绝合并，请检查冲突、必需检查、审批或合并策略"),
                409 | 412 => WriteFailure::rejected("远端版本发生冲突，请刷新请求后重新核对提交版本"),
                400 | 422 => WriteFailure::rejected("平台未接受此操作，请检查分支、重复请求、评审资格、必需检查和输入内容"),
                429 => WriteFailure::rejected(&format!("请求额度受限{}，请等待后重新确认", wait.map(|s| format!("，需等待 {s} 秒")).unwrap_or_default())),
                // Unexpected status, gateway failures and redirects cannot prove
                // absence of side effects. Never echo their raw body.
                _ => WriteFailure::uncertain(&format!("平台返回 HTTP {code}，未得到可靠回执")),
            });
        }
        if code == 202 {
            return Err(WriteFailure::uncertain(
                "平台已接受异步操作，但尚未确认完成",
            ));
        }
        if response.content_length().is_some_and(|n| n > LIMIT as u64) {
            return Err(WriteFailure::uncertain("写入回执超过 8 MiB"));
        }
        let mut bytes = Vec::new();
        let mut response = response;
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|_| WriteFailure::uncertain("写入回执读取中断"))?
        {
            if bytes.len() + chunk.len() > LIMIT {
                return Err(WriteFailure::uncertain("写入回执超过 8 MiB"));
            }
            bytes.extend_from_slice(&chunk);
        }
        serde_json::from_slice(&bytes)
            .map_err(|_| WriteFailure::uncertain("平台返回了无法核验的写入回执"))
    }
}
