use crate::types::{A2aConnection, Agent};
use reqwest::header::{HeaderMap, HeaderName, HeaderValue, AUTHORIZATION};
use reqwest::{Client, Method, RequestBuilder, Response, Url};
use semver::Version;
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

fn protocol_version(value: &str) -> Result<Version, String> {
    if value.len() <= 64 {
        let parsed = if value.split('.').count() == 2 {
            Version::parse(&format!("{value}.0"))
        } else {
            Version::parse(value)
        };
        if let Ok(version) = parsed {
            return Ok(version);
        }
    }
    Err("请输入有效的 A2A 协议版本，例如 0.3、0.3.2 或 1.1".into())
}

pub(crate) fn validate(config: &A2aConnection) -> Result<(Url, Version), String> {
    let version = protocol_version(&config.version)?;
    if !matches!(config.binding.as_str(), "JSONRPC" | "HTTP+JSON") {
        return Err("A2A 接口类型须为 JSON-RPC 或 HTTP+JSON".into());
    }
    if config
        .tenant
        .as_ref()
        .is_some_and(|s| version.major == 0 || s.len() > 1000 || s.chars().any(char::is_control))
    {
        return Err("A2A 租户无效，租户仅适用于 1.x 及更高版本格式".into());
    }
    Ok((url(&config.url)?, version))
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

pub(crate) fn key_id(agent: &Agent) -> Result<String, String> {
    let endpoint = url(&config(agent)?.url)?;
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
            if name == "a2a-version" {
                protocol_version(value.to_str().map_err(|_| "A2A-Version 请求头格式无效")?)?;
            }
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

#[cfg(feature = "desktop")]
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

#[cfg(feature = "desktop")]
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
    let root = state.file.parent().ok_or("应用目录不存在")?;
    save_auth(root, &agent, token, headers, validate_only == Some(true))
}

pub(crate) fn save_auth(
    root: &Path,
    agent: &Agent,
    token: Option<String>,
    headers: Option<HeaderPairs>,
    validate_only: bool,
) -> Result<(), String> {
    let (endpoint, _) = validate(config(agent)?)?;
    let key = key_id(agent)?;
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
    if validate_only {
        return Ok(());
    }
    crate::credentials::write(root, &key, encoded.as_deref())
}

#[cfg_attr(feature = "desktop", tauri::command)]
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
            .or(card["protocolVersion"].as_str())?;
        let preferred = interface["preferredTransport"]
            .as_str()
            .unwrap_or("JSONRPC");
        let config = A2aConnection {
            url: interface["url"].as_str()?.into(),
            version: version.into(),
            binding: interface["protocolBinding"]
                .as_str()
                .or(interface["transport"].as_str())
                .or_else(|| version.starts_with("0.").then_some(preferred))?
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
        .ok_or("Agent Card 中没有有效的 A2A JSON-RPC 或 HTTP+JSON 接口")?;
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
    modern: bool,
}

impl Endpoint {
    fn new(config: &A2aConnection, credentials: &Credentials) -> Result<Self, String> {
        let (url, version) = validate(config)?;
        let mut headers = credentials.request_headers(&url)?;
        // A2A 0.3 is the default when the service parameter is absent.
        if (version.major, version.minor) != (0, 3) {
            headers.entry("a2a-version").or_insert(
                HeaderValue::from_str(&format!("{}.{}", version.major, version.minor))
                    .map_err(|_| "A2A-Version 请求头格式无效")?,
            );
        }
        Ok(Self {
            client: client(&url)?,
            config: config.clone(),
            url,
            headers,
            modern: version.major > 0,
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
            if name.trim().eq_ignore_ascii_case("a2a-version") {
                continue;
            }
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
        self.modern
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
                let req = if self.modern() {
                    req.header("Content-Type", "application/a2a+json")
                } else {
                    req
                };
                req.json(&params)
            }
        };
        let req = req.timeout(timeout).header(
            "Accept",
            "application/json, application/a2a+json, text/event-stream",
        );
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

#[cfg(feature = "desktop")]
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

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{extract::Request, routing::get, Json, Router};

    #[tokio::test]
    async fn legacy_card_respects_preferred_transport_and_falls_back_to_compatible_interfaces() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let root = base.clone();
        let router = Router::new().fallback(move |request: Request| async move {
            Json(json!({
                "name": "Legacy fixture", "protocolVersion": "0.3.2",
                "url": format!("{root}/primary"),
                "preferredTransport": if request.uri().path() == "/http" { "HTTP+JSON" } else { "GRPC" },
                "additionalInterfaces": [{"transport":"HTTP+JSON","url":format!("{root}/alternate")}]
            }))
        });
        let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        for (card, path) in [("http", "primary"), ("grpc", "alternate")] {
            let result = a2a_discover(format!("{base}/{card}")).await.unwrap();
            assert_eq!(result["connection"]["binding"], "HTTP+JSON");
            assert_eq!(result["connection"]["url"], format!("{base}/{path}"));
        }
        server.abort();
    }

    #[tokio::test]
    async fn custom_versions_survive_discovery_and_reach_the_server() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let url = format!("{base}/rpc");
        let card = move || async move {
            Json(json!({
                "name":"Version fixture",
                "supportedInterfaces":[{
                    "url":url,"protocolVersion":"1.1.2","protocolBinding":"JSONRPC"
                }]
            }))
        };
        let router = Router::new()
            .route("/.well-known/agent-card.json", get(card))
            .fallback(|request: Request| async move {
                let (parts, body) = request.into_parts();
                let body = axum::body::to_bytes(body, 8192).await.unwrap();
                let headers = parts.headers;
                Json(json!({
                    "versions":headers.get_all("a2a-version").iter()
                        .map(|value| value.to_str().unwrap()).collect::<Vec<_>>(),
                    "contentTypes":headers.get_all("content-type").iter()
                        .map(|value| value.to_str().unwrap()).collect::<Vec<_>>(),
                    "path":parts.uri.path(),
                    "body":serde_json::from_slice::<Value>(&body).unwrap_or(Value::Null)
                }))
            });
        let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        let card = a2a_discover(base.clone()).await.unwrap();
        let mut config: A2aConnection = serde_json::from_value(card["connection"].clone()).unwrap();
        assert_eq!(config.version, "1.1.2");

        let endpoint = Endpoint::new(&config, &Credentials::default()).unwrap();
        let message = read_json(endpoint.message(json!({})).await.unwrap())
            .await
            .unwrap();
        assert_eq!(message["versions"], json!(["1.1"]));
        assert_eq!(message["body"]["method"], "SendMessage");
        let task = endpoint.task("test", false).await.unwrap();
        assert_eq!(task["versions"], json!(["1.1"]));
        assert_eq!(task["body"]["method"], "GetTask");

        config.binding = "HTTP+JSON".into();
        let credentials = Credentials {
            headers: vec![("A2A-Version".into(), "1.1.2".into())],
            ..Default::default()
        };
        let endpoint = Endpoint::new(&config, &credentials).unwrap();
        let message = read_json(endpoint.message(json!({})).await.unwrap())
            .await
            .unwrap();
        assert_eq!(message["versions"], json!(["1.1.2"]));
        assert_eq!(message["path"], "/rpc/message:send");
        assert_eq!(message["contentTypes"], json!(["application/a2a+json"]));
        let task = endpoint.task("test", true).await.unwrap();
        assert_eq!(task["versions"], json!(["1.1.2"]));
        assert_eq!(task["path"], "/rpc/tasks/test:cancel");

        config.binding = "JSONRPC".into();
        for (version, header) in [("0.3", json!([])), ("0.2.5", json!(["0.2"]))] {
            config.version = version.into();
            let endpoint = Endpoint::new(&config, &Credentials::default()).unwrap();
            let message = read_json(endpoint.message(json!({})).await.unwrap())
                .await
                .unwrap();
            assert_eq!(message["versions"], header);
            assert_eq!(message["body"]["method"], "message/send");
        }
        config.version = "1.0".into();
        let endpoint = Endpoint::new(&config, &Credentials::default()).unwrap();
        assert_eq!(endpoint.headers["a2a-version"], "1.0");
        server.abort();
    }

    #[test]
    fn invalid_protocol_versions_and_duplicate_overrides_are_rejected() {
        for invalid in ["", "1", "latest", "1..2", "1.0\r\nX-Foo: nope"] {
            assert!(protocol_version(invalid).is_err());
        }
        let url = url("http://127.0.0.1:18080").unwrap();
        let credentials = Credentials {
            headers: vec![
                ("A2A-Version".into(), "1.1".into()),
                ("a2a-version".into(), "1.2".into()),
            ],
            ..Default::default()
        };
        assert!(credentials
            .request_headers(&url)
            .unwrap_err()
            .contains("重复"));
    }
}
