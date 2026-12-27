//! A per-process, authenticated loopback gateway. Upstream keys stay in the host;
//! no user CLI configuration or globally listening proxy is modified.
pub(crate) mod backoff;
use crate::{
    diagnostics::Diagnostics,
    model_formats::{self, Api, Tool},
    model_stream::{Emitter, Reply},
    types::{model_header_secrets, Profile},
};
use axum::{
    body::{Body, Bytes},
    extract::{DefaultBodyLimit, OriginalUri, State},
    http::{header::HeaderName, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use futures_util::stream;
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashMap},
    convert::Infallible,
    sync::{Arc, OnceLock},
    time::{Duration, Instant},
};
use tokio::{
    net::TcpListener,
    sync::{mpsc, watch, Mutex},
    task::JoinHandle,
};
const LIMIT: usize = 32 * 1024 * 1024;
const UPSTREAM_APIS: [Api; 3] = [Api::Chat, Api::Responses, Api::Messages];
#[derive(Clone, Copy)]
struct UpstreamRoute {
    api: Api,
    bearer: bool,
}

// A successful route is reusable across CLI processes. No prompts,
// credentials or responses are retained, and failures are never cached.
fn capability_key(profile: &Profile, key: &str) -> String {
    crate::host_store::fingerprint(&json!([
        profile.base_url,
        profile.model,
        profile.protocol,
        key,
        profile.headers,
    ]))
}
fn capabilities() -> &'static std::sync::Mutex<HashMap<String, (UpstreamRoute, Instant)>> {
    static CACHE: OnceLock<std::sync::Mutex<HashMap<String, (UpstreamRoute, Instant)>>> =
        OnceLock::new();
    CACHE.get_or_init(Default::default)
}
fn cached_route(profile: &Profile, key: &str) -> Option<UpstreamRoute> {
    let mut cache = capabilities().lock().unwrap();
    cache.retain(|_, (_, at)| at.elapsed() < Duration::from_secs(300));
    cache
        .get(&capability_key(profile, key))
        .map(|(route, _)| *route)
}
fn remember_route(profile: &Profile, key: &str, route: UpstreamRoute) {
    let mut cache = capabilities().lock().unwrap();
    if cache.len() >= 128 {
        cache.clear();
    }
    cache.insert(capability_key(profile, key), (route, Instant::now()));
}
fn http_client(base_url: &str) -> Result<reqwest::Client, String> {
    static CLIENT: OnceLock<Result<reqwest::Client, String>> = OnceLock::new();
    static LOCAL: OnceLock<Result<reqwest::Client, String>> = OnceLock::new();
    let local = reqwest::Url::parse(base_url)
        .ok()
        .and_then(|url| url.host_str().map(str::to_owned))
        .is_some_and(|host| {
            host.eq_ignore_ascii_case("localhost")
                || host
                    .trim_matches(['[', ']'])
                    .parse::<std::net::IpAddr>()
                    .is_ok_and(|ip| ip.is_loopback())
        });
    let cache = if local { &LOCAL } else { &CLIENT };
    cache
        .get_or_init(|| {
            let builder = reqwest::Client::builder();
            // macOS/Windows system proxies may intercept loopback even with no
            // proxy environment variables. Local models must stay on this host.
            let builder = if local { builder.no_proxy() } else { builder };
            builder
                .connect_timeout(Duration::from_secs(20))
                .timeout(Duration::from_secs(600))
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .map_err(|e| e.to_string())
        })
        .clone()
}
struct Shared {
    profile: Profile,
    headers: HeaderMap,
    key: String,
    token: String,
    client: reqwest::Client,
    selected: Mutex<Option<UpstreamRoute>>,
    stop: watch::Receiver<bool>,
    diagnostics: Option<Diagnostics>,
    thinking_disabled: bool,
}

pub(crate) fn configured_headers(config: &BTreeMap<String, String>) -> Result<HeaderMap, String> {
    let mut headers = HeaderMap::new();
    for (index, (name, value)) in config.iter().enumerate() {
        let row = index + 1;
        let name = HeaderName::from_bytes(name.as_bytes())
            .map_err(|_| format!("第 {row} 个请求头的名称无效"))?;
        if matches!(
            name.as_str(),
            // The gateway negotiates uncompressed upstream responses.
            "accept-encoding"
                | "connection"
                | "content-length"
                | "host"
                | "http2-settings"
                | "keep-alive"
                | "proxy-authenticate"
                | "proxy-authorization"
                | "proxy-connection"
                | "te"
                | "trailer"
                | "transfer-encoding"
                | "upgrade"
        ) {
            return Err(format!("请求头 {name} 由模型网关管理，不可自定义"));
        }
        if headers.contains_key(&name) {
            return Err(format!("请求头 {name} 重复"));
        }
        let mut value = HeaderValue::from_str(value)
            .map_err(|_| format!("第 {row} 个请求头的值无效"))?;
        value.set_sensitive(true);
        headers
            .try_insert(name, value)
            .map_err(|_| "自定义请求头数量过多")?;
    }
    Ok(headers)
}

pub(crate) fn is_official_deepseek(profile: &Profile) -> bool {
    reqwest::Url::parse(&profile.base_url).ok().is_some_and(|url| {
        url.scheme() == "https" && url.host_str() == Some("api.deepseek.com")
    })
}

pub(crate) fn disables_deepseek_thinking(profile: &Profile, effort: Option<&str>) -> bool {
    matches!(effort, Some("none" | "off")) && is_official_deepseek(profile)
        && (profile.model.starts_with("deepseek-v4-") || matches!(profile.model.as_str(), "deepseek-chat" | "deepseek-reasoner"))
}
impl Shared {
    fn new(
        profile: &Profile,
        key: &str,
        token: String,
        stop: watch::Receiver<bool>,
        diagnostics: Option<Diagnostics>,
        effort: Option<&str>,
    ) -> Result<Self, String> {
        crate::engine::validate_profile("", profile)?;
        Ok(Self {
            profile: profile.clone(),
            headers: configured_headers(&profile.headers)?,
            key: key.into(),
            token,
            client: http_client(&profile.base_url)?,
            selected: Mutex::new(cached_route(profile, key)),
            stop,
            diagnostics,
            thinking_disabled: disables_deepseek_thinking(profile, effort),
        })
    }

    fn log_auth_failure(&self, operation: &'static str, started: Instant) {
        if let Some(diagnostics) = &self.diagnostics {
            diagnostics.outcome(operation, started, false);
        }
    }

    fn invalid_token(&self) -> Response {
        self.log_auth_failure("model_gateway_local_unauthorized", Instant::now());
        error(StatusCode::UNAUTHORIZED, "无效的模型适配令牌")
    }
}
pub struct Gateway {
    pub base_url: String,
    pub token: String,
    stop: watch::Sender<bool>,
    task: JoinHandle<()>,
    state: Arc<Shared>,
}
impl Drop for Gateway {
    fn drop(&mut self) {
        let _ = self.stop.send(true);
        self.task.abort();
    }
}
impl Gateway {
    pub async fn start(profile: &Profile, key: &str) -> Result<Self, String> {
        Self::start_with_diagnostics(profile, key, None).await
    }

    pub async fn start_with_diagnostics(
        profile: &Profile,
        key: &str,
        diagnostics: Option<Diagnostics>,
    ) -> Result<Self, String> {
        Self::start_for_effort(profile, key, diagnostics, None).await
    }

    pub async fn start_for_effort(
        profile: &Profile,
        key: &str,
        diagnostics: Option<Diagnostics>,
        effort: Option<&str>,
    ) -> Result<Self, String> {
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .map_err(|_| "无法启动本地模型适配服务")?;
        let base_url = format!(
            "http://{}/v1",
            listener.local_addr().map_err(|e| e.to_string())?
        );
        let token = format!(
            "lumo-{}-{}",
            uuid::Uuid::new_v4().simple(),
            uuid::Uuid::new_v4().simple()
        );
        let (stop, rx) = watch::channel(false);
        let state = Arc::new(Shared::new(profile, key, token.clone(), rx.clone(), diagnostics, effort)?);
        let router = Router::new()
            .route("/v1/responses", post(handle))
            .route("/v1/messages", post(handle))
            .route("/v1/chat/completions", post(handle))
            .route("/v1/messages/count_tokens", post(count_tokens))
            .route("/v1/models", get(models))
            .layer(DefaultBodyLimit::max(LIMIT))
            .with_state(state.clone());
        let task = tokio::spawn(async move {
            let mut rx = rx;
            let _ = axum::serve(listener, router)
                .with_graceful_shutdown(async move {
                    let _ = rx.changed().await;
                })
                .await;
        });
        Ok(Self {
            base_url,
            token,
            stop,
            task,
            state,
        })
    }
}

pub(crate) struct Direct(Shared);

impl Direct {
    pub(crate) fn new(profile: &Profile, key: &str, stop: watch::Receiver<bool>) -> Result<Self, String> {
        Shared::new(profile, key, String::new(), stop, None, Some("none")).map(Self)
    }

    pub(crate) async fn complete(
        &self,
        request: &Value,
        on_text: &(dyn Fn(&str) + Sync),
    ) -> Result<Value, String> {
        let state = &self.0;
        let mut stop = state.stop.clone();
        let completion = async {
            let started = Instant::now();
            let upstream = connect(state, Api::Chat, request, &HeaderMap::new())
                .await.map_err(|(_, error)| error)?;
            let route = upstream.route;
            let catalog = if upstream.native {
                let mut tools = model_formats::normalize(request, Api::Chat)?.1;
                for tool in &mut tools {
                    tool.name.clone_from(&tool.original);
                }
                tools
            } else {
                upstream.catalog.clone()
            };
            let mut reply = Reply::default();
            consume(upstream, &mut reply, None, None, started, Some(on_text)).await?;
            let response = Emitter::new(Api::Chat, &state.profile.model).json(&reply, &catalog)?;
            remember_success(state, route).await;
            Ok(response)
        };
        tokio::select! {
            biased;
            _ = stop.wait_for(|stopped| *stopped) => Err("模型任务已结束".into()),
            result = completion => result.map_err(|error: String| scrub(state, &error)),
        }
    }
}
fn authorized(headers: &HeaderMap, state: &Shared) -> bool {
    let token = headers
        .get("x-api-key")
        .and_then(|h| h.to_str().ok())
        .or_else(|| {
            headers
                .get("authorization")
                .and_then(|h| h.to_str().ok())
                .and_then(|s| s.strip_prefix("Bearer "))
        })
        .unwrap_or("");
    // Token is random and scoped to one CLI process. Constant-time comparison
    // avoids exposing a useful prefix even to another local process.
    let mut diff = token.len() ^ state.token.len();
    for (a, b) in token.bytes().zip(state.token.bytes()) {
        diff |= (a ^ b) as usize
    }
    diff == 0
}
fn error(status: StatusCode, message: &str) -> Response {
    (
        status,
        Json(json!({"type":"error","error":{"type":"model_bridge_error","message":message}})),
    )
        .into_response()
}
async fn models(State(state): State<Arc<Shared>>, headers: HeaderMap) -> Response {
    if !authorized(&headers, &state) {
        return state.invalid_token();
    }
    Json(json!({"object":"list","data":[{"id":state.profile.model,"object":"model","type":"model","display_name":state.profile.name}],"has_more":false})).into_response()
}
async fn count_tokens(State(state): State<Arc<Shared>>, headers: HeaderMap) -> Response {
    if !authorized(&headers, &state) {
        return state.invalid_token();
    }
    // Do not invent token counts: Claude falls back to its local estimate when
    // the selected model provider does not implement this optional endpoint.
    error(StatusCode::NOT_FOUND, "当前模型不提供远程 token 计数")
}
fn upstream_base(url: &str) -> (&str, Option<Api>) {
    let url = url.trim_end_matches('/');
    let parsed = reqwest::Url::parse(url).ok();
    for api in UPSTREAM_APIS {
        if parsed.as_ref().is_some_and(|url| {
            url.path()
                .strip_suffix(api.path())
                .is_some_and(|prefix| prefix.ends_with('/'))
        }) {
            if let Some(base) = url
                .strip_suffix(api.path())
                .and_then(|base| base.strip_suffix('/'))
            {
                return (base, Some(api));
            }
        }
    }
    (url, None)
}

fn endpoint(base: &str, configured_api: Option<Api>, api: Api) -> String {
    // A root URL is common for Anthropic; OpenAI-compatible gateways usually
    // include /v1 (or a custom prefix) already.
    if configured_api.is_none()
        && reqwest::Url::parse(base)
            .ok()
            .is_some_and(|u| u.path().is_empty() || u.path() == "/")
    {
        return format!("{base}/v1/{}", api.path());
    }
    format!("{base}/{}", api.path())
}
fn explicit(profile: &Profile) -> Option<Api> {
    match profile.protocol.as_str() {
        "responses" => Some(Api::Responses),
        "anthropic" => Some(Api::Messages),
        "openai" => Some(Api::Chat),
        _ => None,
    }
}
fn scrub(state: &Shared, message: &str) -> String {
    let mut text = message.to_owned();
    let mut secrets = model_header_secrets(Some(&state.profile))
        .into_iter()
        .chain([state.key.clone(), state.token.clone()])
        .filter(|secret| !secret.is_empty())
        .collect::<Vec<_>>();
    secrets.sort_unstable_by(|left, right| right.len().cmp(&left.len()).then(left.cmp(right)));
    secrets.dedup();
    for secret in secrets {
        text = text.replace(&secret, "[已隐藏]");
    }
    text.chars().take(2000).collect()
}
struct Upstream {
    response: reqwest::Response,
    route: UpstreamRoute,
    catalog: Vec<Tool>,
    native: bool,
}

fn valid_json_reply(api: Api, value: &Value) -> bool {
    if value.get("error").is_some_and(|error| !error.is_null()) {
        return false;
    }
    match api {
        Api::Messages => value["type"] == "message" && value["content"].is_array(),
        Api::Chat => value["choices"]
            .as_array()
            .is_some_and(|choices| choices.iter().any(|choice| choice["message"].is_object())),
        Api::Responses => value["output"].is_array() && value["object"] == "response",
    }
}

fn provider_message(value: &Value) -> Option<&str> {
    value["error"]["message"]
        .as_str()
        .or(value["error"].as_str())
        .or(value["message"].as_str())
        .or(value["error_msg"].as_str())
}

fn provider_codes(value: &Value) -> [&Value; 5] {
    [
        &value["error"]["code"],
        &value["error"]["type"],
        &value["code"],
        &value["status"],
        &value["status_code"],
    ]
}

fn credential_rejected(value: &Value) -> bool {
    provider_codes(value)
        .into_iter()
        .chain([&value["error"]])
        .filter_map(Value::as_str)
        .any(|code| {
            code.eq_ignore_ascii_case("invalid_api_key")
                || code.eq_ignore_ascii_case("invalid_token")
        })
}

// Some compatible gateways encode endpoint/auth errors inside HTTP 200. Only
// an explicit endpoint rejection permits another API attempt; an unrecognized
// response may already represent a paid generation and must never be replayed.
fn reported_status(value: &Value) -> StatusCode {
    if credential_rejected(value) {
        return StatusCode::UNAUTHORIZED;
    }
    for code in provider_codes(value) {
        if let Some(number) = code.as_u64().and_then(|n| u16::try_from(n).ok()) {
            if let Ok(status) = StatusCode::from_u16(number) {
                if status.is_client_error() || status.is_server_error() {
                    return status;
                }
            }
        }
        match code.as_str().unwrap_or("").to_ascii_lowercase().as_str() {
            "404" | "not_found" | "not_found_error" | "model_not_found" => {
                return StatusCode::NOT_FOUND
            }
            "405" | "method_not_allowed" => return StatusCode::METHOD_NOT_ALLOWED,
            "501" | "not_implemented" => return StatusCode::NOT_IMPLEMENTED,
            "401" | "authentication_error" => return StatusCode::UNAUTHORIZED,
            "403" | "permission_error" => return StatusCode::FORBIDDEN,
            "429" | "rate_limit_error" => return StatusCode::TOO_MANY_REQUESTS,
            _ => {}
        }
    }
    if provider_message(value).is_some_and(|message| {
        let message = message.to_ascii_lowercase();
        message == "not found"
            || message.starts_with("not found.")
            || message.contains("endpoint not found")
            || message.contains("route not found")
    }) {
        return StatusCode::NOT_FOUND;
    }
    StatusCode::BAD_GATEWAY
}

async fn remember_success(state: &Shared, route: UpstreamRoute) {
    *state.selected.lock().await = Some(route);
    remember_route(&state.profile, &state.key, route);
}

async fn read_body(mut response: reqwest::Response) -> Result<Bytes, (StatusCode, String)> {
    let mut bytes = vec![];
    while let Some(chunk) = response.chunk().await.map_err(|_| {
        (
            StatusCode::BAD_GATEWAY,
            "模型供应商响应读取中断，请检查网络连接".into(),
        )
    })? {
        if bytes.len() + chunk.len() > LIMIT {
            return Err((StatusCode::BAD_GATEWAY, "模型响应超过 32 MiB 限制".into()));
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(Bytes::from(bytes))
}

// Both first-party OpenAI endpoints accept the same routing key. An arbitrary
// compatible server may reject unknown fields, so don't opt it in or retry.
fn forward_cache_key(base: &str, from: Api, to: Api, request: &Value, body: &mut Value) {
    if matches!(
        (from, to),
        (Api::Responses, Api::Chat) | (Api::Chat, Api::Responses)
    ) && request["prompt_cache_key"]
        .as_str()
        .is_some_and(|key| !key.is_empty())
        && reqwest::Url::parse(base)
            .is_ok_and(|url| url.scheme() == "https" && url.host_str() == Some("api.openai.com"))
    {
        body["prompt_cache_key"] = request["prompt_cache_key"].clone();
    }
}
async fn connect(
    state: &Shared,
    from: Api,
    request: &Value,
    source_headers: &HeaderMap,
) -> Result<Upstream, (StatusCode, String)> {
    let selected = *state.selected.lock().await;
    let (base_url, configured_api) = upstream_base(&state.profile.base_url);
    let mut candidates = if let Some(api) = explicit(&state.profile) {
        vec![api]
    } else {
        let preferred = selected
            .map(|route| route.api)
            .or(configured_api)
            .unwrap_or(if state.thinking_disabled { Api::Chat } else { from });
        let mut options = vec![preferred];
        for api in UPSTREAM_APIS {
            if !options.contains(&api) {
                options.push(api)
            }
        }
        options
    };
    if state.thinking_disabled {
        candidates.retain(|api| matches!(api, Api::Chat | Api::Messages));
        if candidates.is_empty() {
            return Err((StatusCode::UNPROCESSABLE_ENTITY, "DeepSeek 关闭思考需要 Chat Completions 或 Messages 接口".into()));
        }
    }
    let mut auth_failure = None;
    let mut conversion_failure = None;
    for (i, api) in candidates.iter().copied().enumerate() {
        let (mut body, catalog) = if api == from {
            (request.clone(), vec![])
        } else {
            let converted = model_formats::normalize(request, from).and_then(|(chat, tools)| {
                model_formats::encode(&chat, api).map(|body| (body, tools))
            });
            match converted {
                Ok(converted) => converted,
                Err(error) => {
                    // Another route may accept the original request without conversion.
                    conversion_failure.get_or_insert((StatusCode::UNPROCESSABLE_ENTITY, error));
                    continue;
                }
            }
        };
        forward_cache_key(&state.profile.base_url, from, api, request, &mut body);
        body["model"] = json!(state.profile.model);
        if state.thinking_disabled && matches!(api, Api::Chat | Api::Messages) {
            body["thinking"] = json!({"type":"disabled"});
            if let Some(body) = body.as_object_mut() {
                body.remove("reasoning_effort");
                if let Some(config) = body.get_mut("output_config").and_then(Value::as_object_mut) {
                    config.remove("effort");
                }
            }
        }
        #[cfg(test)]
        eprintln!("MODEL_GATEWAY request {:?} bytes={} messages={} tools={} sourceThinking={} sourceEffort={}", api, body.to_string().len(), body["messages"].as_array().map_or(0, Vec::len), body["tools"].as_array().map_or(0, Vec::len), request["thinking"], request["output_config"]["effort"]);
        let endpoint = endpoint(base_url, configured_api, api);
        let mut route = UpstreamRoute {
            api,
            bearer: api != Api::Messages
                || selected.is_some_and(|route| route.api == api && route.bearer),
        };
        let (mut status, headers, bytes, details, missing_bearer) = loop {
            #[cfg(test)]
            let request_started = Instant::now();
            let mut req = state
                .client
                .post(&endpoint)
                .header("accept-encoding", "identity")
                .json(&body);
            if api == Api::Messages {
                let version = source_headers
                    .get("anthropic-version")
                    .filter(|_| from == Api::Messages)
                    .cloned()
                    .unwrap_or_else(|| HeaderValue::from_static("2023-06-01"));
                req = req.header("anthropic-version", version);
                if from == Api::Messages {
                    for beta in source_headers.get_all("anthropic-beta") {
                        req = req.header("anthropic-beta", beta);
                    }
                }
            }
            req = if route.bearer {
                req.bearer_auth(&state.key)
            } else {
                req.header("x-api-key", &state.key)
            };
            // An allowed custom header replaces a generated header of the same name.
            let response = req
                .headers(state.headers.clone())
                .send()
                .await
                .map_err(|_| {
                    (
                        StatusCode::BAD_GATEWAY,
                        "无法连接模型供应商，请检查地址与网络".into(),
                    )
                })?;
            let status = response.status();
            #[cfg(test)]
            eprintln!(
                "MODEL_GATEWAY upstream {:?} HTTP {} headersMs={}",
                api,
                status,
                request_started.elapsed().as_millis()
            );
            if status.is_success()
                && response
                    .headers()
                    .get("content-type")
                    .and_then(|h| h.to_str().ok())
                    .is_some_and(|h| h.contains("text/event-stream"))
            {
                return Ok(Upstream {
                    response,
                    route,
                    catalog,
                    native: api == from,
                });
            }
            let headers = response.headers().clone();
            let bytes = read_body(response).await?;
            let details: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
            let missing_bearer =
                !state.key.is_empty() && headers_require_bearer(status, &headers, &details);
            // Some gateways authenticate before routing and accept only Bearer.
            // Retry the same URL once after an explicit missing-auth rejection.
            if !route.bearer && missing_bearer {
                route.bearer = true;
                continue;
            }
            break (status, headers, bytes, details, missing_bearer);
        };
        if status.is_success() {
            if valid_json_reply(api, &details) {
                // Keep the validated bytes for the normal response/stream path.
                let mut buffered = axum::http::Response::new(bytes);
                *buffered.status_mut() = status;
                *buffered.headers_mut() = headers;
                remember_success(state, route).await;
                return Ok(Upstream {
                    response: buffered.into(),
                    route,
                    catalog,
                    native: api == from,
                });
            }
            status = reported_status(&details);
        }
        if status == StatusCode::TOO_MANY_REQUESTS {
            let delay = headers.get("retry-after")
                .and_then(|value| value.to_str().ok()?.trim().parse::<u64>().ok());
            backoff::record(backoff::Account::Profile(state.profile.id.clone()), delay);
        }
        let message = provider_message(&details).unwrap_or(if details.is_null() {
            if bytes.is_empty() {
                "模型供应商返回无效响应：正文为空"
            } else {
                "模型供应商返回无效响应：正文不是 JSON，请检查接口地址与代理配置"
            }
        } else {
            "响应不是所选协议的有效模型数据，请检查供应商接口地址与协议设置"
        });
        let code = details["error"]["code"].as_str().unwrap_or("");
        let endpoint_rejected = matches!(
            status,
            StatusCode::NOT_FOUND | StatusCode::METHOD_NOT_ALLOWED | StatusCode::NOT_IMPLEMENTED
        ) && !code.to_ascii_lowercase().contains("model")
            && !provider_codes(&details)
                .iter()
                .filter_map(|code| code.as_str())
                .any(|code| code.eq_ignore_ascii_case("model_not_found"))
            && !message.to_ascii_lowercase().contains("model");
        let has_alternative = i + 1 < candidates.len();
        if has_alternative && endpoint_rejected {
            continue;
        }
        let failure = (
            status,
            format!("模型供应商返回 HTTP {}：{message}", status.as_u16()),
        );
        // A fresh route may issue a missing-auth challenge even after Bearer
        // was sent. Auto mode can check other API paths at this same base URL.
        if has_alternative && missing_bearer && selected.is_none_or(|route| route.api != api) {
            auth_failure.get_or_insert(failure);
            continue;
        }
        return Err(if endpoint_rejected {
            auth_failure.or(conversion_failure).unwrap_or(failure)
        } else {
            failure
        });
    }
    Err(auth_failure.or(conversion_failure).unwrap_or_else(|| {
        (
            StatusCode::BAD_GATEWAY,
            "未找到可用的模型接口，可在高级设置中指定供应商接口".into(),
        )
    }))
}

fn headers_require_bearer(status: StatusCode, headers: &HeaderMap, details: &Value) -> bool {
    if status != StatusCode::UNAUTHORIZED || credential_rejected(details) {
        return false;
    }
    let message = provider_message(details)
        .unwrap_or_default()
        .trim_start()
        .to_ascii_lowercase();
    if message.contains("invalid bearer token") || message.contains("bearer token has expired") {
        return false;
    }
    let mut advertised = message.contains("bearer");
    for header in headers.get_all("www-authenticate") {
        let Ok(value) = header.to_str() else { continue };
        let mut parts = value.trim_start().splitn(2, char::is_whitespace);
        if !parts
            .next()
            .unwrap_or_default()
            .eq_ignore_ascii_case("bearer")
        {
            continue;
        }
        // RFC 6750 distinguishes a rejected token from a missing header.
        if parts.next().unwrap_or_default().split(',').any(|param| {
            param.split_once('=').is_some_and(|(name, value)| {
                name.trim().eq_ignore_ascii_case("error")
                    && value.trim().trim_matches('"') == "invalid_token"
            })
        }) {
            return false;
        }
        advertised = true;
    }
    advertised
        && (message.starts_with("authentication required")
            || message.contains("missing authorization header")
            || message.contains("missing bearer token"))
}

// A provider may ignore stream=true and return a complete Message. Reframe the
// same response, preserving vendor content blocks, instead of making Claude
// retry the generation as a non-streaming request.
fn message_json_stream(message: &Value) -> String {
    fn event(value: Value) -> String {
        format!(
            "event: {}\ndata: {value}\n\n",
            value["type"].as_str().unwrap()
        )
    }
    let mut start = message.clone();
    start["content"] = json!([]);
    start["stop_reason"] = Value::Null;
    start["stop_sequence"] = Value::Null;
    start["usage"]["output_tokens"] = json!(0);
    let mut wire = event(json!({"type":"message_start","message":start}));
    for (index, block) in message["content"].as_array().unwrap().iter().enumerate() {
        wire += &event(json!({"type":"content_block_start","index":index,"content_block":block}));
        wire += &event(json!({"type":"content_block_stop","index":index}));
    }
    wire += &event(json!({"type":"message_delta","delta":{
        "stop_reason":message["stop_reason"],"stop_sequence":message["stop_sequence"]
    },"usage":message["usage"]}));
    wire += &event(json!({"type":"message_stop"}));
    wire
}
async fn handle(
    State(state): State<Arc<Shared>>,
    OriginalUri(uri): OriginalUri,
    headers: HeaderMap,
    Json(request): Json<Value>,
) -> Response {
    if !authorized(&headers, &state) {
        return state.invalid_token();
    }
    let from = if uri.path().ends_with("/responses") {
        Api::Responses
    } else if uri.path().ends_with("/messages") {
        Api::Messages
    } else {
        Api::Chat
    };
    let mut stop = state.stop.clone();
    let started = Instant::now();
    let upstream = tokio::select! {
        result = connect(&state, from, &request, &headers) => match result {
            Ok(upstream) => {
                if let Some(diagnostics) = &state.diagnostics {
                    diagnostics.outcome("model_upstream_headers", started, true);
                }
                upstream
            },
            Err((status, message)) => {
                if let Some(diagnostics) = &state.diagnostics {
                    diagnostics.outcome("model_upstream_headers", started, false);
                }
                match status {
                    StatusCode::UNAUTHORIZED => state.log_auth_failure("model_gateway_upstream_unauthorized", started),
                    StatusCode::FORBIDDEN => state.log_auth_failure("model_gateway_upstream_forbidden", started),
                    _ => {}
                }
                return error(status, &scrub(&state, &message));
            }
        },
        _ = stop.changed() => return error(StatusCode::SERVICE_UNAVAILABLE, "模型任务已结束"),
    };
    let sse = upstream
        .response
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.contains("text/event-stream"));
    let requested_stream = request["stream"].as_bool().unwrap_or(false);
    if upstream.native {
        if !sse {
            let status = upstream.response.status().as_u16();
            let content_type = upstream
                .response
                .headers()
                .get("content-type")
                .and_then(|h| h.to_str().ok())
                .unwrap_or("未提供")
                .to_owned();
            let mut response = upstream.response;
            let mut bytes = vec![];
            loop {
                match response.chunk().await {
                    Ok(Some(chunk)) if bytes.len() + chunk.len() <= LIMIT => {
                        bytes.extend_from_slice(&chunk)
                    }
                    Ok(Some(_)) => {
                        return error(StatusCode::BAD_GATEWAY, "模型响应超过 32 MiB 限制")
                    }
                    Ok(None) => break,
                    Err(_) => {
                        return error(
                            StatusCode::BAD_GATEWAY,
                            "模型供应商响应读取中断，请检查网络连接",
                        )
                    }
                }
            }
            return match serde_json::from_slice::<Value>(&bytes) {
                Ok(value) if from == Api::Messages && requested_stream => (
                    [("content-type", "text/event-stream"), ("cache-control", "no-cache")],
                    message_json_stream(&value),
                ).into_response(),
                Ok(value) => Json(value).into_response(),
                Err(_) => {
                    let reason = if bytes.is_empty() { "正文为空" } else { "正文不是 JSON" };
                    let message = format!(
                        "模型供应商返回无效响应（HTTP {status}，{content_type}，{} 字节）：{reason}。请检查接口地址与代理配置",
                        bytes.len()
                    );
                    error(StatusCode::BAD_GATEWAY, &scrub(&state, &message))
                }
            };
        }
        let content_type = if sse {
            "text/event-stream"
        } else {
            "application/json"
        };
        return stream_body(state, upstream, from, requested_stream, true, content_type, started);
    }
    if requested_stream {
        return stream_body(state, upstream, from, true, false, "text/event-stream", started);
    }
    let catalog = upstream.catalog.clone();
    let route = upstream.route;
    let mut reply = Reply::default();
    let result = tokio::select! {r=consume(upstream,&mut reply,None,state.diagnostics.as_ref(),started,None)=>r,_=stop.changed()=>Err("模型任务已结束".into())};
    match result.and_then(|_| Emitter::new(from, &state.profile.model).json(&reply, &catalog)) {
        Ok(v) => {
            remember_success(&state, route).await;
            Json(v).into_response()
        }
        Err(e) => error(StatusCode::BAD_GATEWAY, &scrub(&state, &e)),
    }
}
fn stream_body(
    state: Arc<Shared>,
    upstream: Upstream,
    from: Api,
    requested_stream: bool,
    passthrough: bool,
    content_type: &str,
    started: Instant,
) -> Response {
    let (tx, rx) = mpsc::channel::<Result<Bytes, Infallible>>(16);
    let catalog = upstream.catalog.clone();
    let route = upstream.route;
    tokio::spawn(async move {
        let mut stop = state.stop.clone();
        let mut emitter = Emitter::new(from, &state.profile.model);
        let mut reply = Reply::default();
        let task = async {
            if passthrough {
                let mut response = upstream.response;
                let mut frames = SseFrames::default();
                // Only relay bytes that belong to complete, validated events.
                // An upstream error may arrive in several chunks before it can be scrubbed.
                let mut pending = Vec::new();
                let mut forwarded = 0;
                let mut size = 0;
                while let Some(chunk) = response.chunk().await.map_err(|_| "模型连接中断")? {
                    if size == 0 && !chunk.is_empty() {
                        if let Some(diagnostics) = &state.diagnostics {
                            diagnostics.outcome("model_upstream_first_bytes", started, true);
                        }
                    }
                    size += chunk.len();
                    if size > LIMIT {
                        return Err("模型输出超过 32 MiB 限制".into());
                    }
                    pending.extend_from_slice(&chunk);
                    let mut ended = false;
                    for data in frames.push(&chunk)? {
                        if data != "[DONE]" {
                            let value: Value =
                                serde_json::from_str(&data).map_err(|_| "模型流包含无效 JSON")?;
                            reply.accept_passthrough(route.api, &value)?;
                        }
                        ended |= terminal_event(&data, route.api);
                    }
                    if ended && !reply.ended {
                        return Err("模型连接在完成事件前中断，请重试".into());
                    }
                    let ready = frames.complete_through - forwarded;
                    let closed = if ready > 0 {
                        let rest = pending.split_off(ready);
                        let bytes = std::mem::replace(&mut pending, rest);
                        forwarded += ready;
                        tx.send(Ok(Bytes::from(bytes))).await.is_err()
                    } else {
                        false
                    };
                    if closed || ended {
                        if ended {
                            remember_success(&state, route).await;
                        }
                        return Ok(());
                    }
                }
                for data in frames.finish()? {
                    if data != "[DONE]" {
                        let value: Value =
                            serde_json::from_str(&data).map_err(|_| "模型流包含无效 JSON")?;
                        reply.accept_passthrough(route.api, &value)?;
                    }
                }
                if !reply.ended {
                    return Err("模型流在完成事件前结束，请检查供应商接口与网络连接".into());
                }
                if !pending.is_empty() {
                    let _ = tx.send(Ok(Bytes::from(pending))).await;
                }
                remember_success(&state, route).await;
            } else {
                let _ = tx.send(Ok(Bytes::from(emitter.start()))).await;
                consume(upstream, &mut reply, Some((&tx, &mut emitter)), state.diagnostics.as_ref(), started, None).await?;
                match emitter.finish(&reply, &catalog) {
                    Ok(s) => {
                        remember_success(&state, route).await;
                        let _ = tx.send(Ok(Bytes::from(s))).await;
                    }
                    Err(e) => return Err(e),
                }
            }
            Ok::<(), String>(())
        };
        let result = tokio::select! {r=task=>r,_=stop.changed()=>return,_=tx.closed()=>return};
        if let Err(e) = result {
            if requested_stream {
                let _ = tx
                    .send(Ok(Bytes::from(emitter.error(&scrub(&state, &e)))))
                    .await;
            }
        }
    });
    let body = Body::from_stream(stream::unfold(rx, |mut rx| async move {
        rx.recv().await.map(|v| (v, rx))
    }));
    (
        [
            ("content-type", content_type),
            ("cache-control", "no-cache"),
        ],
        body,
    )
        .into_response()
}
// Decode complete lines only and compact once per network frame. This keeps
// fragmented UTF-8 intact and avoids repeatedly moving a large chunk per line.
#[derive(Default)]
struct SseFrames {
    pending: Vec<u8>,
    event: String,
    seen_line: bool,
    after_cr: bool,
    consumed: usize,
    complete_through: usize,
}
impl SseFrames {
    fn line(event: &mut String, line: &str, frames: &mut Vec<String>) {
        if line.is_empty() {
            if !event.is_empty() {
                frames.push(std::mem::take(event));
            }
        } else if let Some(data) = line.strip_prefix("data:") {
            if !event.is_empty() {
                event.push('\n');
            }
            event.push_str(data.strip_prefix(' ').unwrap_or(data));
        }
    }
    fn push(&mut self, chunk: &[u8]) -> Result<Vec<String>, String> {
        let scanned = self.pending.len();
        self.pending.extend_from_slice(chunk);
        let mut start = 0;
        let mut frames = vec![];
        for end in scanned..self.pending.len() {
            let byte = self.pending[end];
            let skip_lf = self.after_cr && byte == b'\n';
            self.after_cr = byte == b'\r';
            if skip_lf {
                if self.complete_through == self.consumed + end {
                    self.complete_through += 1;
                }
                start = end + 1;
            } else if matches!(byte, b'\r' | b'\n') {
                let mut line = std::str::from_utf8(&self.pending[start..end])
                    .map_err(|_| "模型流不是有效 UTF-8")?;
                if !self.seen_line {
                    line = line.strip_prefix('\u{feff}').unwrap_or(line);
                    self.seen_line = true;
                }
                Self::line(&mut self.event, line, &mut frames);
                if line.is_empty()
                    || (line.starts_with(':') && self.complete_through == self.consumed + start)
                {
                    self.complete_through = self.consumed + end + 1;
                }
                start = end + 1;
            }
        }
        self.pending.drain(..start);
        self.consumed += start;
        Ok(frames)
    }
    fn finish(&mut self) -> Result<Vec<String>, String> {
        self.push(b"\n\n")
    }
}
fn terminal_event(data: &str, api: Api) -> bool {
    if data == "[DONE]" {
        return api == Api::Chat;
    }
    let Ok(value) = serde_json::from_str::<Value>(data) else {
        return false;
    };
    match api {
        Api::Messages => value["type"] == "message_stop",
        Api::Responses => matches!(
            value["type"].as_str(),
            Some("response.completed" | "response.incomplete" | "response.failed")
        ),
        Api::Chat => false,
    }
}
async fn consume(
    mut upstream: Upstream,
    reply: &mut Reply,
    mut output: Option<(&mpsc::Sender<Result<Bytes, Infallible>>, &mut Emitter)>,
    diagnostics: Option<&Diagnostics>,
    started: Instant,
    on_text: Option<&(dyn Fn(&str) + Sync)>,
) -> Result<(), String> {
    #[cfg(test)]
    let stream_started = Instant::now();
    let sse = upstream
        .response
        .headers()
        .get("content-type")
        .and_then(|h| h.to_str().ok())
        .is_some_and(|s| s.contains("text/event-stream"));
    let mut pending = vec![];
    let mut frames = SseFrames::default();
    let mut total = 0;
    while let Some(chunk) = upstream
        .response
        .chunk()
        .await
        .map_err(|_| "模型流连接中断")?
    {
        if total == 0 && !chunk.is_empty() {
            if let Some(diagnostics) = diagnostics {
                diagnostics.outcome("model_upstream_first_bytes", started, true);
            }
        }
        #[cfg(test)]
        if total == 0 {
            eprintln!(
                "MODEL_GATEWAY stream {:?} firstChunkMs={}",
                upstream.route.api,
                stream_started.elapsed().as_millis()
            );
        }
        total += chunk.len();
        if total > LIMIT {
            return Err("模型输出超过 32 MiB 限制".into());
        }
        if !sse {
            pending.extend_from_slice(&chunk);
            continue;
        }
        for event in frames.push(&chunk)? {
            if process_event(&event, upstream.route.api, reply, &mut output, on_text).await? {
                return Ok(());
            }
        }
    }
    if sse {
        for event in frames.finish()? {
            if process_event(&event, upstream.route.api, reply, &mut output, on_text).await? {
                break;
            }
        }
    } else {
        let value: Value = serde_json::from_slice(&pending).map_err(|_| "模型未返回有效 JSON")?;
        let delta = reply.accept(upstream.route.api, &value)?;
        if let Some(on_text) = on_text.filter(|_| !delta.is_empty()) {
            on_text(&delta);
        }
        if let Some((tx, emitter)) = output.as_mut() {
            tx.send(Ok(Bytes::from(emitter.text(&delta))))
                .await
                .map_err(|_| "Agent 已断开")?
        }
    }
    Ok(())
}
async fn process_event(
    data: &str,
    api: Api,
    reply: &mut Reply,
    output: &mut Option<(&mpsc::Sender<Result<Bytes, Infallible>>, &mut Emitter)>,
    on_text: Option<&(dyn Fn(&str) + Sync)>,
) -> Result<bool, String> {
    if data == "[DONE]" {
        // A provider may keep its HTTP body open after this terminal frame.
        // Never delay tool execution waiting for TCP EOF, and never accept a
        // truncated response merely because it contains a [DONE] sentinel.
        return Ok(api == Api::Chat);
    }
    let value: Value = serde_json::from_str(data).map_err(|_| "模型流包含无效 JSON")?;
    let delta = reply.accept(api, &value)?;
    if let Some(on_text) = on_text.filter(|_| !delta.is_empty()) {
        on_text(&delta);
    }
    if let Some((tx, emitter)) = output.as_mut() {
        let text = emitter.text(&delta);
        if !text.is_empty() {
            tx.send(Ok(Bytes::from(text)))
                .await
                .map_err(|_| "Agent 已断开")?
        }
    }
    Ok(terminal_event(data, api))
}
pub(crate) async fn draft(
    profile: &Profile,
    key: &str,
    instructions: &str,
    prompt: &str,
) -> Result<String, String> {
    let gateway = Gateway::start(profile, key).await?;
    let response = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(48))
        .build()
        .map_err(|_| "无法初始化模型连接")?
        .post(format!("{}/chat/completions", gateway.base_url))
        .bearer_auth(&gateway.token)
        .json(&json!({"model":profile.model,"messages":[
            {"role":"system","content":instructions},{"role":"user","content":prompt}
        ],"max_tokens":2048,"stream":false}))
        .send()
        .await
        .map_err(|_| "生成提交说明时，模型连接失败或超时")?;
    let status = response.status();
    let result: Value = response.json().await.map_err(|_| "模型响应格式无效")?;
    if !status.is_success() {
        return Err(result["error"]["message"]
            .as_str()
            .unwrap_or("模型生成失败")
            .into());
    }
    let mut reply = Reply::default();
    reply.accept(Api::Chat, &result)?;
    let text = reply.text.trim();
    if text.is_empty() {
        return Err("模型没有返回提交说明".into());
    }
    Ok(text.chars().take(10_000).collect())
}

pub async fn probe(profile: &Profile, key: &str) -> Result<Value, String> {
    let gateway = Gateway::start(profile, key).await?;
    let request = json!({"model":profile.model,"messages":[{"role":"user","content":"Reply with OK."}],"max_tokens":256,"stream":false});
    let response = reqwest::Client::builder()
        // This is our authenticated loopback listener, never an Internet URL.
        // macOS system proxies can otherwise intercept even 127.0.0.1.
        .no_proxy()
        .timeout(Duration::from_secs(60))
        .build()
        .map_err(|_| "无法初始化模型测试")?
        .post(format!("{}/chat/completions", gateway.base_url))
        .bearer_auth(&gateway.token)
        .json(&request)
        .send()
        .await
        .map_err(|_| "模型测试连接失败")?;
    let status = response.status();
    let content_type = response
        .headers()
        .get("content-type")
        .and_then(|h| h.to_str().ok())
        .unwrap_or("未提供")
        .to_owned();
    let bytes = response
        .bytes()
        .await
        .map_err(|e| format!("模型测试读取响应失败（HTTP {}）：{e}", status.as_u16()))?;
    let value: Value = serde_json::from_slice(&bytes).map_err(|_| {
        let reason = if bytes.is_empty() {
            "响应正文为空"
        } else if bytes.starts_with(b"<") {
            "收到网页而非模型接口数据，请检查代理与接口地址"
        } else {
            "响应不是 JSON，请检查接口协议与网络代理"
        };
        format!(
            "模型测试失败（HTTP {}，{}，{} 字节）：{}",
            status.as_u16(),
            content_type,
            bytes.len(),
            reason
        )
    })?;
    if !status.is_success() {
        return Err(value["error"]["message"]
            .as_str()
            .unwrap_or("模型测试失败")
            .into());
    }
    let mut reply = Reply::default();
    reply.accept(Api::Chat, &value)?;
    if reply.text.trim().is_empty() {
        return Err(if reply.limited {
            "模型已连接，但测试输出额度用尽仍未返回正文，请降低思考深度或检查模型配置"
        } else {
            "模型接口已连接，但没有返回回答正文，请检查模型 ID 和供应商接口协议"
        }
        .into());
    }
    let selected = *gateway.state.selected.lock().await;
    Ok(
        json!({"ok":true,"models":[profile.model],"protocol":selected.map(|route|route.api.label()),"message":"模型推理成功"}),
    )
}

#[cfg(test)]
#[path = "model_gateway_tests.rs"]
mod tests;
