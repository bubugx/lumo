use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Provider {
    Github,
    Gitlab,
    Gitee,
}
impl Provider {
    pub fn host(self) -> &'static str {
        match self {
            Self::Github => "github.com",
            Self::Gitlab => "gitlab.com",
            Self::Gitee => "gitee.com",
        }
    }
    pub fn id(self) -> &'static str {
        match self {
            Self::Github => "github",
            Self::Gitlab => "gitlab",
            Self::Gitee => "gitee",
        }
    }
    pub fn api(self) -> &'static str {
        match self {
            Self::Github => "https://api.github.com",
            Self::Gitlab => "https://gitlab.com/api/v4",
            Self::Gitee => "https://gitee.com/api/v5",
        }
    }
    pub fn parse(value: &str) -> Result<Self, String> {
        match value {
            "github" => Ok(Self::Github),
            "gitlab" => Ok(Self::Gitlab),
            "gitee" => Ok(Self::Gitee),
            _ => Err("暂不支持此代码托管服务".into()),
        }
    }
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Repository {
    pub provider: Provider,
    pub host: String,
    pub owner: String,
    pub name: String,
    pub web_url: String,
}
impl Repository {
    pub fn parse(value: &str) -> Result<Self, String> {
        // Validate before URL normalisation: normalisation could hide traversal
        // components. Repository paths are slugs, not API route fragments.
        let raw = value.trim().trim_end_matches('/');
        let rest = raw
            .strip_prefix("https://")
            .ok_or("仓库链接必须使用 HTTPS")?;
        let (host, _path) = rest.split_once('/').ok_or("仓库链接需要包含组织和仓库名")?;
        let host = host.to_ascii_lowercase();
        let provider = match host.as_str() {
            "github.com" => Provider::Github,
            "gitlab.com" => Provider::Gitlab,
            "gitee.com" => Provider::Gitee,
            _ => return Err("此仓库需先配置自建托管服务".into()),
        };
        Self::parse_at(raw, provider, &host)
    }
    pub fn parse_at(value: &str, provider: Provider, expected_host: &str) -> Result<Self, String> {
        let raw = value.trim().trim_end_matches('/');
        let rest = raw
            .strip_prefix("https://")
            .ok_or("仓库链接必须使用 HTTPS")?;
        let (host, path) = rest.split_once('/').ok_or("仓库链接需要包含组织和仓库名")?;
        let host = host.to_ascii_lowercase();
        if host != expected_host {
            return Err("仓库地址与配置的托管服务不匹配".into());
        }
        let mut parts = path.split('/').map(str::to_string).collect::<Vec<_>>();
        if let Some(name) = parts.last_mut() {
            *name = name.strip_suffix(".git").unwrap_or(name).to_string();
        }
        if parts.len() < 2
            || (provider != Provider::Gitlab && parts.len() != 2)
            || parts.iter().any(|part| {
                part.is_empty()
                    || part.len() > 200
                    || part == "."
                    || part == ".."
                    || !part
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
            })
        {
            return Err(
                "仓库路径无效，请粘贴仓库首页链接，不要包含分支、请求编号或查询参数".into(),
            );
        }
        let name = parts.pop().unwrap();
        let owner = parts.join("/");
        Ok(Self {
            provider,
            host: host.clone(),
            web_url: format!("https://{host}/{owner}/{name}"),
            owner,
            name,
        })
    }
    pub fn api_path(&self) -> String {
        match self.provider {
            Provider::Github | Provider::Gitee => format!("/repos/{}/{}", self.owner, self.name),
            Provider::Gitlab => format!(
                "/projects/{}",
                encode(&format!("{}/{}", self.owner, self.name))
            ),
        }
    }
    pub fn request_path(&self, number: u64) -> Result<String, String> {
        if number == 0 || number > 9_007_199_254_740_991 {
            return Err("合并请求编号无效".into());
        }
        Ok(format!(
            "{}/{}/{number}",
            self.api_path(),
            if self.provider != Provider::Gitlab {
                "pulls"
            } else {
                "merge_requests"
            }
        ))
    }
}
pub fn encode(value: &str) -> String {
    value
        .bytes()
        .map(|b| {
            if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) {
                (b as char).to_string()
            } else {
                format!("%{b:02X}")
            }
        })
        .collect()
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Connection {
    pub provider: Provider,
    pub host: String,
    pub connected: bool,
    pub account: Option<String>,
    pub identity: Option<String>,
    pub source: Option<&'static str>,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page<T> {
    pub items: Vec<T>,
    pub page: u32,
    pub has_next: bool,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PullRequest {
    pub id: String,
    pub number: u64,
    pub title: String,
    pub state: String,
    pub author: String,
    pub source_branch: String,
    pub target_branch: String,
    pub head_sha: Option<String>,
    pub web_url: String,
    pub updated_at: Option<String>,
    pub repository_url: String,
    pub draft: bool,
    pub body: String,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Check {
    pub id: String,
    pub name: String,
    pub status: String,
    pub conclusion: Option<String>,
    pub url: Option<String>,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Comment {
    pub id: String,
    pub author: String,
    pub body: String,
    pub created_at: Option<String>,
    pub url: Option<String>,
    pub path: Option<String>,
    pub line: Option<u64>,
    pub kind: String,
    pub state: Option<String>,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangedFile {
    pub path: String,
    pub previous_path: Option<String>,
    pub status: String,
    pub additions: Option<u64>,
    pub deletions: Option<u64>,
    pub patch: Option<String>,
    pub truncated: bool,
}
