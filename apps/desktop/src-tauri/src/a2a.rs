use crate::types::{A2aConnection, Agent};
use reqwest::header::{HeaderMap, HeaderName, HeaderValue, AUTHORIZATION};
use reqwest::{Client, Method, RequestBuilder, Response, Url};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{path::Path, time::Duration};

pub(crate) const MAX_RESPONSE: usize = 8 * 1024 * 1024;

fn url(value: &str) -> Result<Url, String> {
    Url::parse(value)
        .ok()
        .filter(|url| {
            matches!(url.scheme(), "http" | "https")
                && url.has_host()
                && url.username().is_empty()
                && url.password().is_none()
                && url.query().is_none()
                && url.fragment().is_none()
        })
        .ok_or_else(|| "请输入有效的 HTTP(S) 地址，凭证请填写在连接表单中".into())
}

pub(crate) fn validate(config: &A2aConnection) -> Result<Url, String> {
    if !matches!(config.version.as_str(), "0.3" | "1.0")
        || !matches!(config.binding.as_str(), "JSONRPC" | "HTTP+JSON")
        || config.tenant.as_ref().is_some_and(|s| {
            config.version != "1.0" || s.len() > 1000 || s.chars().any(char::is_control)
        })
    {
        return Err("当前支持 A2A 0.3 / 1.0 的 JSON-RPC 和 HTTP+JSON 接口".into());
    }
    url(&config.url)
}

pub(crate) fn configured(agent: &Value) -> bool {
    if agent["protocol"] == "a2a" {
        serde_json::from_value::<A2aConnection>(agent["a2a"].clone())
            .is_ok_and(|config| validate(&config).is_ok())
    } else {
        agent["command"]
            .as_str()
            .is_some_and(|command| !command.is_empty())
    }
}

pub(crate) fn config(agent: &Agent) -> Result<&A2aConnection, String> {
    agent
        .a2a
        .as_ref()
        .ok_or_else(|| "A2A 连接配置已移除".into())
}

fn client(url: &Url) -> Result<Client, String> {
    crate::network::builder(url)
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(10))
        .build()
        .map_err(|_| "无法建立 A2A HTTP 客户端".into())
}

fn key_id(agent: &Agent) -> Result<String, String> {
    let endpoint = validate(config(agent)?)?;
    Ok(format!(
        "a2a:{}:{}",
        agent.id,
        crate::host_store::fingerprint(&json!(endpoint.as_str()))
    ))
}

pub(crate) fn stored_credentials(root: &Path, agent: &Agent) -> Result<Option<String>, String> {
    crate::credentials::read(root, &key_id(agent)?)
}

type HeaderPairs = Vec<(String, String)>;

#[derive(Default, Deserialize, Serialize)]
struct Credentials {
    token: Option<String>,
    headers: HeaderPairs,
}

impl Credentials {
    fn decode(stored: Option<String>) -> Result<Self, String> {
        match stored {
            // Legacy Bearer tokens contain only ASCII graphic characters.
            Some(value) if value.starts_with("{\n") => {
                serde_json::from_str(&value).map_err(|_| "A2A 凭证格式无效，请重新保存配置".into())
            }
            token => Ok(Self {
                token,
                headers: Vec::new(),
            }),
        }
    }

    fn encode(&self) -> Result<Option<String>, String> {
        if self.headers.is_empty() {
            return Ok(self.token.clone());
        }
        serde_json::to_string_pretty(self)
            .map(Some)
            .map_err(|_| "无法保存 A2A 凭证".into())
    }

    fn request_headers(&self, url: &Url) -> Result<HeaderMap, String> {
        if (self.token.is_some() || !self.headers.is_empty())
            && url.scheme() != "https"
            && !crate::network::is_loopback(url)
        {
            return Err("Bearer 令牌和自定义请求头需要 HTTPS 地址或本机回环地址".into());
        }
        let mut headers = HeaderMap::new();
        for (index, (name, value)) in self.headers.iter().enumerate() {
            let row = index + 1;
            let name = HeaderName::from_bytes(name.trim().as_bytes())
                .map_err(|_| format!("第 {row} 个请求头的名称无效"))?;
            if matches!(
                name.as_str(),
                "accept"
                    | "a2a-version"
                    | "connection"
                    | "content-length"
                    | "content-type"
                    | "host"
                    | "proxy-authorization"
                    | "proxy-connection"
                    | "te"
                    | "trailer"
                    | "transfer-encoding"
                    | "upgrade"
            ) {
                return Err(format!("请求头 {name} 由 A2A 客户端设置"));
            }
            if headers.contains_key(&name) {
                return Err(format!("请求头 {name} 重复"));
            }
            let mut value =
                HeaderValue::from_str(value).map_err(|_| format!("第 {row} 个请求头的值无效"))?;
            value.set_sensitive(true);
            headers
                .try_insert(name, value)
                .map_err(|_| "自定义请求头数量过多")?;
        }
        if let Some(token) = &self.token {
            if headers.contains_key(AUTHORIZATION) {
                return Err("Bearer 令牌和自定义 Authorization 请求头只能填写一项".into());
            }
            if token.is_empty()
                || token.len() > 8192
                || !token.bytes().all(|byte| byte.is_ascii_graphic())
            {
                return Err("Bearer 令牌格式无效".into());
            }
            let mut value = HeaderValue::from_str(&format!("Bearer {token}"))
                .map_err(|_| "Bearer 令牌格式无效")?;
            value.set_sensitive(true);
            headers
                .try_insert(AUTHORIZATION, value)
                .map_err(|_| "自定义请求头数量过多")?;
        }
        Ok(headers)
    }
}

#[tauri::command]
pub(crate) fn a2a_load_auth(
    view: tauri::Webview,
    state: tauri::State<'_, crate::Hub>,
    agent: Agent,
) -> Result<Value, String> {
    if view.label() != "main" {
        return Err("只有客户端可以读取 A2A 凭证".into());
    }
    let root = state.file.parent().ok_or("应用目录不存在")?;
    let credentials = Credentials::decode(stored_credentials(root, &agent)?)?;
    Ok(json!({"hasToken": credentials.token.is_some(), "headers": credentials.headers}))
}

#[tauri::command]
pub(crate) fn a2a_save_auth(
    view: tauri::Webview,
    state: tauri::State<'_, crate::Hub>,
    agent: Agent,
    token: Option<String>,
    headers: Option<HeaderPairs>,
    validate_only: Option<bool>,
) -> Result<(), String> {
    if view.label() != "main" {
        return Err("只有客户端可以保存 A2A 凭证".into());
    }
    let endpoint = validate(config(&agent)?)?;
    let root = state.file.parent().ok_or("应用目录不存在")?;
    let key = key_id(&agent)?;
    let current = if token.is_some() && headers.is_some() {
        Credentials::default()
    } else {
        Credentials::decode(crate::credentials::read(root, &key)?)?
    };
    let credentials = Credentials {
        token: match token {
            Some(token) => (!token.is_empty()).then_some(token),
            None => current.token,
        },
        headers: headers.unwrap_or(current.headers),
    };
    credentials.request_headers(&endpoint)?;
    let encoded = credentials.encode()?;
    if validate_only == Some(true) {
        return Ok(());
    }
    crate::credentials::write(root, &key, encoded.as_deref())
}

#[tauri::command]
pub(crate) async fn a2a_discover(address: String) -> Result<Value, String> {
    let mut card_url = url(&address)?;
    if matches!(card_url.path(), "" | "/") {
        card_url.set_path("/.well-known/agent-card.json");
    }
    let response = send(
        client(&card_url)?
            .get(card_url)
            .timeout(Duration::from_secs(12)),
    )
    .await?;
    let card = read_json(check_status(response)?).await?;
    let streaming = card["capabilities"]["streaming"] == true;
    let connection = |interface: &Value| {
        let version = interface["protocolVersion"]
            .as_str()
            .or(card["protocolVersion"].as_str())
            .and_then(|value| {
                if value == "1.0" || value.starts_with("1.0.") {
                    Some("1.0")
                } else if value == "0.3" || value.starts_with("0.3.") {
                    Some("0.3")
                } else {
                    None
                }
            })?;
        let config = A2aConnection {
            url: interface["url"].as_str()?.into(),
            version: version.into(),
            binding: interface["protocolBinding"]
                .as_str()
                .or(interface["transport"].as_str())
                .or_else(|| (version == "0.3").then_some("JSONRPC"))?
                .into(),
            streaming,
            tenant: interface["tenant"].as_str().map(str::to_owned),
        };
        validate(&config).ok().map(|_| config)
    };
    let config = card["supportedInterfaces"]
        .as_array()
        .into_iter()
        .flatten()
        .chain(std::iter::once(&card))
        .chain(
            card["additionalInterfaces"]
                .as_array()
                .into_iter()
                .flatten(),
        )
        .find_map(connection)
        .ok_or("Agent Card 中没有兼容的 A2A 0.3 / 1.0 接口")?;
    let name = card["name"]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .ok_or("Agent Card 缺少名称")?;
    let description = card["description"].as_str().unwrap_or_default();
    Ok(json!({"name":name.chars().take(80).collect::<String>(),
        "description":description.chars().take(500).collect::<String>(), "connection":config}))
}

pub(crate) struct Endpoint {
    client: Client,
    config: A2aConnection,
    url: Url,
    headers: HeaderMap,
}

impl Endpoint {
    fn new(config: &A2aConnection, credentials: &Credentials) -> Result<Self, String> {
        let url = validate(config)?;
        let headers = credentials.request_headers(&url)?;
        Ok(Self {
            client: client(&url)?,
            config: config.clone(),
            url,
            headers,
        })
    }

    pub(crate) fn for_run(
        agent: &Agent,
        stored: Option<String>,
    ) -> Result<(Self, Vec<String>), String> {
        let credentials = Credentials::decode(stored)?;
        let endpoint = Self::new(config(agent)?, &credentials)?;
        let mut secrets = credentials.token.into_iter().collect::<Vec<_>>();
        for (name, value) in credentials.headers {
            let value = value.trim_matches([' ', '\t']);
            if !value.is_empty() {
                secrets.push(value.to_owned());
            }
            if name.trim().eq_ignore_ascii_case("authorization") {
                if let Some((scheme, secret)) = value.split_once(' ') {
                    if (scheme.eq_ignore_ascii_case("Bearer")
                        || scheme.eq_ignore_ascii_case("Basic"))
                        && !secret.is_empty()
                    {
                        secrets.push(secret.to_owned());
                    }
                }
            }
        }
        secrets.sort_by_key(|value| std::cmp::Reverse(value.len()));
        Ok((endpoint, secrets))
    }

    pub(crate) fn modern(&self) -> bool {
        self.config.version == "1.0"
    }

    pub(crate) fn streaming(&self) -> bool {
        self.config.streaming
    }

    pub(crate) async fn message(&self, message: Value) -> Result<Response, String> {
        let (modern, legacy, path) = if self.streaming() {
            ("SendStreamingMessage", "message/stream", "message:stream")
        } else {
            ("SendMessage", "message/send", "message:send")
        };
        let configuration = if self.modern() {
            json!({"returnImmediately":true})
        } else {
            json!({"blocking":false})
        };
        let params = json!({"message":message,"configuration":configuration});
        let req = self.request(modern, legacy, Method::POST, &[path], params);
        check_status(send(req).await?)
    }

    fn request(
        &self,
        modern: &str,
        legacy: &str,
        method: Method,
        segments: &[&str],
        mut params: Value,
    ) -> RequestBuilder {
        if let Some(tenant) = &self.config.tenant {
            params["tenant"] = json!(tenant);
        }
        let timeout = if matches!(modern, "SendMessage" | "SendStreamingMessage") {
            Duration::from_secs(16 * 60)
        } else {
            Duration::from_secs(10)
        };
        let req = if self.config.binding == "JSONRPC" {
            self.client.post(self.url.clone()).json(
                &json!({"jsonrpc":"2.0", "id":uuid::Uuid::new_v4().to_string(),
                "method":if self.modern() {modern} else {legacy}, "params":params}),
            )
        } else {
            let mut url = self.url.clone();
            url.path_segments_mut()
                .expect("validated HTTP URL")
                .pop_if_empty()
                .extend(segments);
            let req = self.client.request(method.clone(), url);
            if method == Method::GET {
                if let Some(tenant) = &self.config.tenant {
                    req.query(&[("tenant", tenant)])
                } else {
                    req
                }
            } else {
                if modern == "CancelTask" {
                    params.as_object_mut().unwrap().remove("id");
                }
                let req = req.json(&params);
                if self.modern() {
                    req.header("Content-Type", "application/a2a+json")
                } else {
                    req
                }
            }
        };
        let req = req.timeout(timeout).header(
            "Accept",
            "application/json, application/a2a+json, text/event-stream",
        );
        let req = if self.modern() {
            req.header("A2A-Version", "1.0")
        } else {
            req
        };
        req.headers(self.headers.clone())
    }

    async fn task_request(&self, id: &str, cancel: bool) -> Result<Response, String> {
        let req = if cancel {
            let path = format!("{id}:cancel");
            self.request(
                "CancelTask",
                "tasks/cancel",
                Method::POST,
                &["tasks", &path],
                json!({"id":id}),
            )
        } else {
            self.request(
                "GetTask",
                "tasks/get",
                Method::GET,
                &["tasks", id],
                json!({"id":id}),
            )
        };
        send(req).await
    }

    pub(crate) async fn task(&self, id: &str, cancel: bool) -> Result<Value, String> {
        let response = check_status(self.task_request(id, cancel).await?)?;
        response_value(read_json(response).await?)
    }

    async fn probe(&self) -> Result<(), String> {
        let response = self
            .task_request(&uuid::Uuid::new_v4().to_string(), false)
            .await?;
        let status = response.status();
        if status != reqwest::StatusCode::NOT_FOUND {
            check_status_code(status)?;
        }
        let payload = read_json(response).await?;
        let error = &payload["error"];
        if error["code"] == -32001
            || error["code"] == 5
            || error["status"] == "NOT_FOUND"
            || payload["code"] == 5
            || payload["status"] == "NOT_FOUND"
        {
            return Ok(());
        }
        Err("该地址没有返回可识别的 A2A 任务查询响应，请检查协议版本和接口类型".into())
    }
}

#[tauri::command]
pub(crate) async fn a2a_test(
    state: tauri::State<'_, crate::Hub>,
    agent: Agent,
    token_override: Option<String>,
    headers: Option<HeaderPairs>,
) -> Result<(), String> {
    let root = state.file.parent().ok_or("应用目录不存在")?;
    let mut credentials = Credentials::decode(stored_credentials(root, &agent)?)?;
    if let Some(token) = token_override {
        credentials.token = (!token.is_empty()).then_some(token);
    }
    if let Some(headers) = headers {
        credentials.headers = headers;
    }
    Endpoint::new(config(&agent)?, &credentials)?.probe().await
}

pub(crate) async fn detection(root: &Path, agent: &Agent) -> Value {
    let check = async {
        let credentials = Credentials::decode(stored_credentials(root, agent)?)?;
        Endpoint::new(config(agent)?, &credentials)?.probe().await
    }
    .await;
    let version = agent
        .a2a
        .as_ref()
        .map(|config| format!("A2A {}", config.version));
    match check {
        Ok(()) => json!({"id":agent.id,"installed":true,"readiness":"ready","version":version}),
        Err(error) => {
            json!({"id":agent.id,"installed":true,"readiness":"unavailable","version":version,"detail":error})
        }
    }
}

async fn send(request: RequestBuilder) -> Result<Response, String> {
    request.send().await.map_err(|error| {
        if error.is_timeout() {
            "A2A 请求超时"
        } else if error.is_connect() {
            "无法连接 A2A 服务，请检查地址和网络"
        } else {
            "A2A HTTP 请求失败"
        }
        .into()
    })
}

fn check_status(response: Response) -> Result<Response, String> {
    check_status_code(response.status())?;
    Ok(response)
}

fn check_status_code(status: reqwest::StatusCode) -> Result<(), String> {
    match status.as_u16() {
        200..=299 => Ok(()),
        401 | 403 => Err("A2A 服务拒绝访问，请检查令牌、请求头和权限".into()),
        300..=399 => Err("A2A 地址返回了重定向，请直接填写目标地址".into()),
        code => Err(format!("A2A 服务返回 HTTP {code}")),
    }
}

pub(crate) async fn read_json(mut response: Response) -> Result<Value, String> {
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "读取 A2A 响应失败")? {
        if bytes.len() + chunk.len() > MAX_RESPONSE {
            return Err("A2A 响应超过 8 MiB".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).map_err(|_| "A2A 响应不是有效的 JSON".into())
}

pub(crate) fn response_value(value: Value) -> Result<Value, String> {
    if let Some(error) = value.get("error").filter(|error| !error.is_null()) {
        let details = error["message"].as_str().unwrap_or("未知错误");
        return Err(format!(
            "A2A：{}",
            details.chars().take(1200).collect::<String>()
        ));
    }
    if value["jsonrpc"] == "2.0" {
        return value
            .get("result")
            .cloned()
            .ok_or("A2A JSON-RPC 响应缺少结果".into());
    }
    Ok(value)
}
