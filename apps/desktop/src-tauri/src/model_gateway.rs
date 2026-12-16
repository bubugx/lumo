//! A per-process, authenticated loopback gateway. Upstream keys stay in the host;
//! no user CLI configuration or globally listening proxy is modified.
use crate::{
    model_formats::{self, Api, Tool},
    model_stream::{Emitter, Reply},
    types::Profile,
};
use axum::{
    body::{Body, Bytes},
    extract::{DefaultBodyLimit, OriginalUri, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use futures_util::stream;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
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
// A successful API capability is reusable across CLI processes. No prompts,
// credentials or responses are retained, and failures are never cached.
fn capability_key(profile: &Profile, key: &str) -> String {
    format!(
        "{:x}",
        Sha256::digest(format!(
            "{}\0{}\0{}\0{}",
            profile.base_url, profile.model, profile.protocol, key
        ))
    )
}
fn capabilities() -> &'static std::sync::Mutex<HashMap<String, (Api, Instant)>> {
    static CACHE: OnceLock<std::sync::Mutex<HashMap<String, (Api, Instant)>>> = OnceLock::new();
    CACHE.get_or_init(Default::default)
}
fn cached_api(profile: &Profile, key: &str) -> Option<Api> {
    let mut cache = capabilities().lock().unwrap();
    cache.retain(|_, (_, at)| at.elapsed() < Duration::from_secs(300));
    cache
        .get(&capability_key(profile, key))
        .map(|(api, _)| *api)
}
fn remember_api(profile: &Profile, key: &str, api: Api) {
    let mut cache = capabilities().lock().unwrap();
    if cache.len() >= 128 {
        cache.clear();
    }
    cache.insert(capability_key(profile, key), (api, Instant::now()));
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
    key: String,
    token: String,
    client: reqwest::Client,
    selected: Mutex<Option<Api>>,
    stop: watch::Receiver<bool>,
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
        crate::engine::validate_profile("", profile)?;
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
        let state = Arc::new(Shared {
            profile: profile.clone(),
            key: key.into(),
            token: token.clone(),
            client: http_client(&profile.base_url)?,
            selected: Mutex::new(cached_api(profile, key)),
            stop: rx.clone(),
        });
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
        return error(StatusCode::UNAUTHORIZED, "无效的模型适配令牌");
    }
    Json(json!({"object":"list","data":[{"id":state.profile.model,"object":"model","type":"model","display_name":state.profile.name}],"has_more":false})).into_response()
}
async fn count_tokens(State(state): State<Arc<Shared>>, headers: HeaderMap) -> Response {
    if !authorized(&headers, &state) {
        return error(StatusCode::UNAUTHORIZED, "无效的模型适配令牌");
    }
    // Do not invent token counts: Claude falls back to its local estimate when
    // the selected model provider does not implement this optional endpoint.
    error(StatusCode::NOT_FOUND, "当前模型不提供远程 token 计数")
}
fn endpoint(profile: &Profile, api: Api) -> String {
    let mut base = profile.base_url.trim_end_matches('/').to_string();
    for suffix in ["/chat/completions", "/responses", "/messages"] {
        if let Some(b) = base.strip_suffix(suffix) {
            base = b.into();
            break;
        }
    }
    // A root URL is common for Anthropic; OpenAI-compatible gateways usually
    // include /v1 (or a custom prefix) already.
    if reqwest::Url::parse(&base)
        .ok()
        .is_some_and(|u| u.path().is_empty() || u.path() == "/")
    {
        base.push_str("/v1")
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
    for secret in [&state.key, &state.token] {
        if !secret.is_empty() {
            text = text.replace(secret, "[已隐藏]")
        }
    }
    text.chars().take(2000).collect()
}
struct Upstream {
    response: reqwest::Response,
    api: Api,
    catalog: Vec<Tool>,
    native: bool,
}

// Both first-party OpenAI endpoints accept the same routing key. An arbitrary
// compatible server may reject unknown fields, so don't opt it in or retry.
fn forward_cache_key(base: &str, from: Api, to: Api, request: &Value, body: &mut Value) {
    if matches!((from, to), (Api::Responses, Api::Chat) | (Api::Chat, Api::Responses))
        && request["prompt_cache_key"].as_str().is_some_and(|key| !key.is_empty())
        && reqwest::Url::parse(base).is_ok_and(|url|
            url.scheme() == "https" && url.host_str() == Some("api.openai.com")
        )
    {
        body["prompt_cache_key"] = request["prompt_cache_key"].clone();
    }
}
async fn connect(
    state: &Shared,
    from: Api,
    request: &Value,
) -> Result<Upstream, (StatusCode, String)> {
    let pinned = explicit(&state.profile).or(*state.selected.lock().await);
    let candidates = if let Some(api) = explicit(&state.profile) {
        vec![api]
    } else {
        let mut options = vec![pinned.unwrap_or(from)];
        for api in [Api::Chat, Api::Responses, Api::Messages] {
            if !options.contains(&api) {
                options.push(api)
            }
        }
        options
    };
    for (i, api) in candidates.iter().enumerate() {
        #[cfg(test)]
        let request_started = Instant::now();
        let (mut body, catalog) = if *api == from {
            (request.clone(), vec![])
        } else {
            let (chat, tools) = model_formats::normalize(request, from)
                .map_err(|e| (StatusCode::UNPROCESSABLE_ENTITY, e))?;
            (
                model_formats::encode(&chat, *api)
                    .map_err(|e| (StatusCode::UNPROCESSABLE_ENTITY, e))?,
                tools,
            )
        };
        forward_cache_key(&state.profile.base_url, from, *api, request, &mut body);
        body["model"] = json!(state.profile.model);
        #[cfg(test)]
        eprintln!("MODEL_GATEWAY request {:?} bytes={} messages={} tools={} sourceThinking={} sourceEffort={}", api, body.to_string().len(), body["messages"].as_array().map_or(0, Vec::len), body["tools"].as_array().map_or(0, Vec::len), request["thinking"], request["output_config"]["effort"]);
        let mut req = state
            .client
            .post(endpoint(&state.profile, *api))
            .header("accept-encoding", "identity")
            .json(&body);
        if *api == Api::Messages {
            req = req
                .header("x-api-key", &state.key)
                .header("anthropic-version", "2023-06-01")
        } else {
            req = req.bearer_auth(&state.key)
        }
        let response = req.send().await.map_err(|_| {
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
        if status.is_success() {
            *state.selected.lock().await = Some(*api);
            remember_api(&state.profile, &state.key, *api);
            return Ok(Upstream {
                response,
                api: *api,
                catalog,
                native: *api == from,
            });
        }
        let status = StatusCode::from_u16(status.as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
        let bytes = response.bytes().await.unwrap_or_default();
        let details: Value =
            serde_json::from_slice(&bytes[..bytes.len().min(64 * 1024)]).unwrap_or(Value::Null);
        let code = details["error"]["code"].as_str().unwrap_or("");
        // Retry only missing endpoint responses, never authentication failures,
        // rate limits, rejected payloads, or a missing model. No duplicate paid
        // generation is issued after an accepted request.
        if i + 1 < candidates.len()
            && [
                StatusCode::NOT_FOUND,
                StatusCode::METHOD_NOT_ALLOWED,
                StatusCode::NOT_IMPLEMENTED,
            ]
            .contains(&status)
            && !code.contains("model")
        {
            continue;
        }
        let message = details["error"]["message"]
            .as_str()
            .or(details["message"].as_str())
            .unwrap_or("请检查供应商地址、模型 ID 与密钥");
        return Err((
            status,
            scrub(
                state,
                &format!("模型供应商返回 HTTP {}：{message}", status.as_u16()),
            ),
        ));
    }
    Err((
        StatusCode::BAD_GATEWAY,
        "未找到可用的模型接口，可在高级设置中指定供应商接口".into(),
    ))
}
async fn handle(
    State(state): State<Arc<Shared>>,
    OriginalUri(uri): OriginalUri,
    headers: HeaderMap,
    Json(request): Json<Value>,
) -> Response {
    if !authorized(&headers, &state) {
        return error(StatusCode::UNAUTHORIZED, "无效的模型适配令牌");
    }
    let from = if uri.path().ends_with("/responses") {
        Api::Responses
    } else if uri.path().ends_with("/messages") {
        Api::Messages
    } else {
        Api::Chat
    };
    let mut stop = state.stop.clone();
    let upstream = tokio::select! {r=connect(&state,from,&request)=>match r {Ok(r)=>r,Err((status,message))=>return error(status,&message)},_=stop.changed()=>return error(StatusCode::SERVICE_UNAVAILABLE,"模型任务已结束")};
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
                Ok(value) => Json(value).into_response(),
                Err(_) => error(StatusCode::BAD_GATEWAY,&format!("模型供应商返回无效响应（HTTP {status}，{content_type}，{} 字节）：{}。请检查接口地址与代理配置",bytes.len(),if bytes.is_empty(){"正文为空"}else{"正文不是 JSON"})),
            };
        }
        let content_type = if sse {
            "text/event-stream"
        } else {
            "application/json"
        };
        return stream_body(state, upstream, from, requested_stream, true, content_type);
    }
    if requested_stream {
        return stream_body(state, upstream, from, true, false, "text/event-stream");
    }
    let catalog = upstream.catalog.clone();
    let mut reply = Reply::default();
    let result = tokio::select! {r=consume(upstream,&mut reply,None)=>r,_=stop.changed()=>Err("模型任务已结束".into())};
    match result.and_then(|_| Emitter::new(from, &state.profile.model).json(&reply, &catalog)) {
        Ok(v) => Json(v).into_response(),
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
) -> Response {
    let (tx, rx) = mpsc::channel::<Result<Bytes, Infallible>>(16);
    let catalog = upstream.catalog.clone();
    tokio::spawn(async move {
        let mut stop = state.stop.clone();
        let mut emitter = Emitter::new(from, &state.profile.model);
        let mut reply = Reply::default();
        let task = async {
            if passthrough {
                let mut response = upstream.response;
                let mut frames = SseFrames::default();
                let mut size = 0;
                while let Some(chunk) = response.chunk().await.map_err(|_| "模型连接中断")? {
                    size += chunk.len();
                    if size > LIMIT {
                        return Err("模型输出超过 32 MiB 限制".into());
                    }
                    let ended = frames
                        .push(&chunk)?
                        .iter()
                        .any(|data| terminal_event(data, upstream.api));
                    if tx.send(Ok(chunk)).await.is_err() || ended {
                        return Ok(());
                    }
                }
            } else {
                let _ = tx.send(Ok(Bytes::from(emitter.start()))).await;
                consume(upstream, &mut reply, Some((&tx, &mut emitter))).await?;
                match emitter.finish(&reply, &catalog) {
                    Ok(s) => {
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
}
impl SseFrames {
    fn line(event: &mut String, line: &str, frames: &mut Vec<String>) {
        let line = line.trim_end_matches('\r');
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
            if self.pending[end] == b'\n' {
                let line = std::str::from_utf8(&self.pending[start..end])
                    .map_err(|_| "模型流不是有效 UTF-8")?;
                Self::line(&mut self.event, line, &mut frames);
                start = end + 1;
            }
        }
        self.pending.drain(..start);
        Ok(frames)
    }
    fn finish(&mut self) -> Result<Vec<String>, String> {
        let mut frames = vec![];
        if !self.pending.is_empty() {
            let line = std::str::from_utf8(&self.pending).map_err(|_| "模型流不是有效 UTF-8")?;
            Self::line(&mut self.event, line, &mut frames);
            self.pending.clear();
        }
        if !self.event.is_empty() {
            frames.push(std::mem::take(&mut self.event));
        }
        Ok(frames)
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
        #[cfg(test)]
        if total == 0 {
            eprintln!(
                "MODEL_GATEWAY stream {:?} firstChunkMs={}",
                upstream.api,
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
            if process_event(&event, upstream.api, reply, &mut output).await? {
                return Ok(());
            }
        }
    }
    if sse {
        for event in frames.finish()? {
            if process_event(&event, upstream.api, reply, &mut output).await? {
                break;
            }
        }
    } else {
        let value: Value = serde_json::from_slice(&pending).map_err(|_| "模型未返回有效 JSON")?;
        let delta = reply.accept(upstream.api, &value)?;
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
) -> Result<bool, String> {
    if data == "[DONE]" {
        // A provider may keep its HTTP body open after this terminal frame.
        // Never delay tool execution waiting for TCP EOF, and never accept a
        // truncated response merely because it contains a [DONE] sentinel.
        return Ok(api == Api::Chat);
    }
    let value: Value = serde_json::from_str(data).map_err(|_| "模型流包含无效 JSON")?;
    let delta = reply.accept(api, &value)?;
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
    let response = reqwest::Client::builder().no_proxy().timeout(Duration::from_secs(48)).build()
        .map_err(|_| "无法初始化模型连接")?
        .post(format!("{}/chat/completions", gateway.base_url))
        .bearer_auth(&gateway.token)
        .json(&json!({"model":profile.model,"messages":[
            {"role":"system","content":instructions},{"role":"user","content":prompt}
        ],"max_tokens":2048,"stream":false}))
        .send().await.map_err(|_| "生成提交说明时，模型连接失败或超时")?;
    let status = response.status();
    let result: Value = response.json().await.map_err(|_| "模型响应格式无效")?;
    if !status.is_success() {
        return Err(result["error"]["message"].as_str().unwrap_or("模型生成失败").into());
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
        json!({"ok":true,"models":[profile.model],"protocol":selected.map(|api|api.label()),"message":"模型推理成功"}),
    )
}

#[cfg(test)]
#[path = "model_gateway_tests.rs"]
mod tests;
