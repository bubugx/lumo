//! Loopback-only, stateless MCP HTTP transport. Consent decisions are never
//! HTTP operations; the native application owns approval and project binding.
mod endpoint;
mod protocol;
#[cfg(test)]
mod tests;
use super::auth;
use crate::host_store::HostStore;
use axum::{
    body::Bytes,
    extract::{DefaultBodyLimit, Request, State},
    http::{header, HeaderMap, HeaderValue, Method, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::{
    net::TcpListener,
    sync::{oneshot, Semaphore},
    task::JoinHandle,
};

const BODY_LIMIT: usize = 256 * 1024;
const RESPONSE_LIMIT: usize = 1024 * 1024;

/// The transport does not construct CLI requests or run commands. The host
/// adapter must enforce fresh grants and project ownership for every call.
pub trait Tools: Send + Sync + 'static {
    fn list(&self, context: &auth::Context) -> Value;
    fn call(&self, context: &auth::Context, name: &str, arguments: Value) -> Result<Value, String>;
}
#[derive(Clone)]
struct Server {
    store: HostStore,
    issuer: String,
    resource: String,
    authority: String,
    instance: String,
    tools: Arc<dyn Tools>,
    workers: Arc<Semaphore>,
    rate: Arc<Mutex<(Instant, u32)>>,
}
pub struct Running {
    pub resource: String,
    pub local_address: String,
    pub public_origin: Option<String>,
    verification: Option<endpoint::Verification>,
    stop: Option<oneshot::Sender<()>>,
    job: JoinHandle<()>,
}
impl Running {
    pub fn verification(&self) -> Result<endpoint::Verification, String> {
        self.verification
            .clone()
            .ok_or("当前接口未配置 HTTPS 入口".into())
    }
    pub async fn stop(mut self) {
        if let Some(stop) = self.stop.take() {
            let _ = stop.send(());
        }
        if tokio::time::timeout(Duration::from_secs(3), &mut self.job)
            .await
            .is_err()
        {
            self.job.abort();
        }
    }
}
impl Drop for Running {
    fn drop(&mut self) {
        if let Some(stop) = self.stop.take() {
            let _ = stop.send(());
        }
        // Explicit stop awaits graceful shutdown; drop must not leave a listener.
        self.job.abort();
    }
}
/// A caller must explicitly enable this listener. No wildcard bind, automatic
/// startup, proxy headers or caller-chosen audience are supported here.
#[cfg(test)]
pub async fn start(store: HostStore, port: u16, tools: Arc<dyn Tools>) -> Result<Running, String> {
    start_with_origin(store, port, tools, None).await
}
pub async fn start_with_origin(
    store: HostStore,
    port: u16,
    tools: Arc<dyn Tools>,
    public_origin: Option<&str>,
) -> Result<Running, String> {
    let public_origin = endpoint::public_origin(public_origin)?;
    auth::initialize(&store).map_err(|e| e.error_description)?;
    let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, port))
        .await
        .map_err(|e| format!("无法启动本机外部接口：{e}"))?;
    let address = listener.local_addr().map_err(|e| e.to_string())?;
    let issuer = public_origin
        .clone()
        .unwrap_or_else(|| format!("http://{address}"));
    let authority = issuer
        .split_once("://")
        .expect("validated origin")
        .1
        .to_string();
    let instance = uuid::Uuid::new_v4().simple().to_string();
    let verification = public_origin.as_ref().map(|origin| endpoint::Verification {
        origin: origin.clone(),
        instance: instance.clone(),
    });
    let resource = format!("{issuer}/mcp");
    let server = Server {
        store,
        issuer,
        resource: resource.clone(),
        authority,
        instance,
        tools,
        workers: Arc::new(Semaphore::new(8)),
        rate: Arc::new(Mutex::new((Instant::now(), 0))),
    };
    let app = Router::new()
        .route("/.well-known/oauth-protected-resource/mcp", get(metadata))
        .route("/.well-known/oauth-protected-resource", get(metadata))
        .route("/.well-known/oauth-authorization-server", get(discovery))
        .route("/authorize", get(authorize))
        .route("/consent/poll", post(poll))
        .route("/token", post(token))
        .route("/mcp", post(mcp))
        .route("/v1/task-inbox/items", post(propose_task))
        .layer(DefaultBodyLimit::max(BODY_LIMIT))
        .layer(middleware::from_fn_with_state(server.clone(), boundary))
        .with_state(server);
    let (stop, stopped) = oneshot::channel();
    let job = tokio::spawn(async move {
        let _ = axum::serve(listener, app)
            .with_graceful_shutdown(async {
                let _ = stopped.await;
            })
            .await;
    });
    Ok(Running {
        resource,
        local_address: address.to_string(),
        public_origin,
        verification,
        stop: Some(stop),
        job,
    })
}
fn error(status: StatusCode, code: &str, message: &str) -> Response {
    (
        status,
        Json(json!({"error":code,"error_description":message})),
    )
        .into_response()
}
async fn propose_task(State(s):State<Server>,headers:HeaderMap,uri:axum::http::Uri,body:Bytes)->Response {
    let args:Value=match serde_json::from_slice(&body){Ok(v)=>v,Err(_)=>return error(StatusCode::BAD_REQUEST,"invalid_request","提案需要 JSON 正文")};
    let request=json!({"jsonrpc":"2.0","id":"proposal","method":"tools/call","params":{"name":"lumo_propose_task","arguments":args}});
    let response=mcp(State(s),headers,uri,Bytes::from(request.to_string())).await;
    if response.status()!=StatusCode::OK{return response;}
    let bytes=match axum::body::to_bytes(response.into_body(),BODY_LIMIT).await{Ok(v)=>v,Err(_)=>return error(StatusCode::INTERNAL_SERVER_ERROR,"server_error","无法读取提案回执")};
    let value:Value=match serde_json::from_slice(&bytes){Ok(v)=>v,Err(_)=>return error(StatusCode::INTERNAL_SERVER_ERROR,"server_error","提案回执无效")};
    if !value["error"].is_null() || value["result"]["isError"]==true{return error(StatusCode::BAD_REQUEST,"invalid_request","提案未接纳，请检查授权范围、项目和请求标识");}
    match value["result"]["content"][0]["text"].as_str().and_then(|v|serde_json::from_str::<Value>(v).ok()){Some(v)=>json(v),None=>error(StatusCode::INTERNAL_SERVER_ERROR,"server_error","提案回执无效")}
}
fn oauth_error(e: auth::AuthError) -> Response {
    error(
        if e.error == "server_error" {
            StatusCode::INTERNAL_SERVER_ERROR
        } else {
            StatusCode::BAD_REQUEST
        },
        e.error,
        &e.error_description,
    )
}
fn json(value: Value) -> Response {
    Json(value).into_response()
}
async fn boundary(State(s): State<Server>, request: Request, next: Next) -> Response {
    // Exact configured authority prevents rebinding. A public proxy must keep
    // the configured Host. Forwarded/X-Forwarded-* never select an audience.
    let host = request
        .headers()
        .get_all(header::HOST)
        .iter()
        .collect::<Vec<_>>();
    let origins = request
        .headers()
        .get_all(header::ORIGIN)
        .iter()
        .collect::<Vec<_>>();
    let allowed_origin = origins.len() == 1 && origins[0].to_str().ok() == Some(&s.issuer);
    let mut response = if host.len() != 1 || host[0].to_str().ok() != Some(&s.authority) {
        error(StatusCode::FORBIDDEN, "invalid_request", "请求主机不匹配")
    } else if !origins.is_empty() && !allowed_origin {
        error(
            StatusCode::FORBIDDEN,
            "invalid_request",
            "不允许此网页来源访问本机接口",
        )
    } else if request.uri().to_string().len() > 8192 {
        error(StatusCode::URI_TOO_LONG, "invalid_request", "请求地址过长")
    } else if !rate_allowed(&s) {
        let mut r = error(
            StatusCode::TOO_MANY_REQUESTS,
            "temporarily_unavailable",
            "请求过于频繁，请稍后重试",
        );
        r.headers_mut()
            .insert(header::RETRY_AFTER, HeaderValue::from_static("60"));
        r
    } else if request.method() == Method::OPTIONS {
        let mut r = StatusCode::NO_CONTENT.into_response();
        if allowed_origin {
            r.headers_mut().insert(
                header::ACCESS_CONTROL_ALLOW_METHODS,
                HeaderValue::from_static("GET, POST, OPTIONS"),
            );
            r.headers_mut().insert(
                header::ACCESS_CONTROL_ALLOW_HEADERS,
                HeaderValue::from_static("Authorization, Content-Type, MCP-Protocol-Version"),
            );
        }
        r
    } else {
        match tokio::time::timeout(Duration::from_secs(15), next.run(request)).await {
            Ok(response) => response,
            Err(_) => error(
                StatusCode::REQUEST_TIMEOUT,
                "temporarily_unavailable",
                "请求超时，请查询回执后再决定是否重试",
            ),
        }
    };
    let headers = response.headers_mut();
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    if !headers.contains_key(header::CONTENT_SECURITY_POLICY) {
        headers.insert(header::CONTENT_SECURITY_POLICY, HeaderValue::from_static("default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"));
    }
    if allowed_origin {
        headers.insert(
            header::ACCESS_CONTROL_ALLOW_ORIGIN,
            HeaderValue::from_str(&s.issuer).expect("validated origin"),
        );
        headers.insert(
            header::ACCESS_CONTROL_EXPOSE_HEADERS,
            HeaderValue::from_static("WWW-Authenticate, MCP-Protocol-Version"),
        );
        headers.insert(header::VARY, HeaderValue::from_static("Origin"));
    }
    response
}
fn rate_allowed(s: &Server) -> bool {
    let Ok(mut rate) = s.rate.lock() else {
        return false;
    };
    if rate.0.elapsed() >= Duration::from_secs(60) {
        *rate = (Instant::now(), 0);
    }
    rate.1 += 1;
    rate.1 <= 240
}
async fn work<F>(s: &Server, f: F) -> Response
where
    F: FnOnce(Server) -> Response + Send + 'static,
{
    let Ok(permit) = s.workers.clone().try_acquire_owned() else {
        return error(
            StatusCode::SERVICE_UNAVAILABLE,
            "temporarily_unavailable",
            "本机接口繁忙，请稍后重试",
        );
    };
    let server = s.clone();
    match tokio::task::spawn_blocking(move || {
        let _permit = permit;
        f(server)
    })
    .await
    {
        Ok(response) => response,
        Err(_) => error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "server_error",
            "本机接口暂不可用",
        ),
    }
}
async fn metadata(State(s): State<Server>) -> Response {
    json(
        json!({"resource":s.resource,"authorization_servers":[s.issuer],"scopes_supported":super::commands::AVAILABLE_SCOPES,"bearer_methods_supported":["header"],"resource_name":"Lumo 任务接口","lumo_instance_id":s.instance}),
    )
}
async fn discovery(State(s): State<Server>) -> Response {
    json(
        json!({"issuer":s.issuer,"authorization_endpoint":format!("{}/authorize",s.issuer),"token_endpoint":format!("{}/token",s.issuer),"response_types_supported":["code"],"grant_types_supported":["authorization_code","refresh_token"],"code_challenge_methods_supported":["S256"],"token_endpoint_auth_methods_supported":["none"],"scopes_supported":super::commands::AVAILABLE_SCOPES}),
    )
}
fn parameters(raw: &str) -> Result<BTreeMap<String, String>, Response> {
    let mut map = BTreeMap::new();
    let mut url = reqwest::Url::parse("http://localhost/").expect("static URL");
    url.set_query(Some(raw));
    for (k, v) in url.query_pairs() {
        // RFC 8707 permits repeated resource indicators. This service has one
        // fixed audience: identical duplicates are harmless, different ones
        // are rejected rather than choosing a first/last value.
        if k == "resource" && map.get(k.as_ref()).is_some_and(|old| old == v.as_ref()) {
            continue;
        }
        if map.insert(k.into_owned(), v.into_owned()).is_some() {
            return Err(error(
                StatusCode::BAD_REQUEST,
                "invalid_request",
                "不允许重复请求参数",
            ));
        }
    }
    Ok(map)
}
fn field<'a>(p: &'a BTreeMap<String, String>, key: &str) -> &'a str {
    p.get(key).map(String::as_str).unwrap_or("")
}
async fn authorize(State(s): State<Server>, uri: axum::http::Uri) -> Response {
    let p = match parameters(uri.query().unwrap_or("")) {
        Ok(p) => p,
        Err(e) => return e,
    };
    if field(&p, "resource") != s.resource || field(&p, "response_type") != "code" {
        return error(
            StatusCode::BAD_REQUEST,
            "invalid_request",
            "授权资源或响应类型无效",
        );
    }
    if field(&p, "scope")
        .split_whitespace()
        .any(|scope| !super::commands::AVAILABLE_SCOPES.contains(&scope))
    {
        return error(
            StatusCode::BAD_REQUEST,
            "invalid_scope",
            "当前接口未开放所请求的权限",
        );
    }
    work(&s, move |s| {
        match auth::begin(
            &s.store,
            field(&p, "client_id"),
            field(&p, "redirect_uri"),
            &s.resource,
            field(&p, "scope"),
            field(&p, "code_challenge"),
            field(&p, "code_challenge_method"),
            field(&p, "state"),
        ) {
            Ok(started) => consent_page(started),
            Err(e) => oauth_error(e),
        }
    })
    .await
}
fn form(headers: &axum::http::HeaderMap, raw: &str) -> Result<BTreeMap<String, String>, Response> {
    if headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split(';').next())
        .map(str::trim)
        != Some("application/x-www-form-urlencoded")
    {
        return Err(error(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "invalid_request",
            "请使用表单请求",
        ));
    }
    parameters(raw)
}
async fn token(State(s): State<Server>, headers: axum::http::HeaderMap, raw: String) -> Response {
    let p = match form(&headers, &raw) {
        Ok(p) => p,
        Err(e) => return e,
    };
    if headers.contains_key(header::AUTHORIZATION) || field(&p, "resource") != s.resource {
        return error(
            StatusCode::BAD_REQUEST,
            "invalid_request",
            "客户端认证方式或授权资源不匹配",
        );
    }
    work(&s, move |s| {
        let result = match field(&p, "grant_type") {
            "authorization_code" => auth::exchange(
                &s.store,
                field(&p, "code"),
                field(&p, "client_id"),
                field(&p, "redirect_uri"),
                &s.resource,
                field(&p, "code_verifier"),
            ),
            "refresh_token" => auth::refresh(
                &s.store,
                field(&p, "refresh_token"),
                field(&p, "client_id"),
                &s.resource,
                p.get("scope").map(String::as_str),
            ),
            _ => {
                return error(
                    StatusCode::BAD_REQUEST,
                    "unsupported_grant_type",
                    "不支持此授权方式",
                )
            }
        };
        match result {
            Ok(t) => Json(t).into_response(),
            Err(e) => oauth_error(e),
        }
    })
    .await
}
async fn poll(State(s): State<Server>, headers: axum::http::HeaderMap, raw: String) -> Response {
    let p = match form(&headers, &raw) {
        Ok(p) => p,
        Err(e) => return e,
    };
    work(&s, move |s| {
        match auth::poll(&s.store, field(&p, "id"), field(&p, "secret")) {
            Ok(auth::Poll::Waiting) => json(json!({"status":"waiting"})),
            Ok(result) => {
                let (callback, state, value, key) = match result {
                    auth::Poll::Ready {
                        redirect_uri,
                        state,
                        code,
                    } => (redirect_uri, state, code, "code"),
                    auth::Poll::Denied {
                        redirect_uri,
                        state,
                    } => (redirect_uri, state, "access_denied".into(), "error"),
                    _ => unreachable!(),
                };
                let Ok(mut url) = reqwest::Url::parse(&callback) else {
                    return error(
                        StatusCode::INTERNAL_SERVER_ERROR,
                        "server_error",
                        "本机回调记录无效",
                    );
                };
                url.query_pairs_mut()
                    .append_pair(key, &value)
                    .append_pair("state", &state);
                json(json!({"status":"redirect","url":url.as_str()}))
            }
            Err(e) => oauth_error(e),
        }
    })
    .await
}
fn consent_page(started: auth::Started) -> Response {
    // Credential travels only in this no-store response body, not in URL,
    // cookies, localStorage, logs or external subresources. It is ASCII-only.
    let nonce = uuid::Uuid::new_v4().simple().to_string();
    let config = serde_json::to_string(&started)
        .expect("serializable consent")
        .replace('<', "\\u003c");
    let html = format!(
        r#"<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Lumo 授权</title><body><main><h1>请在 Lumo 客户端确认</h1><p id="status" role="status">此网页不能批准访问。请在客户端检查项目与权限后允许或拒绝。</p></main><script nonce="{nonce}">const c={config};let stopped=false;async function poll(){{if(stopped)return;try{{const r=await fetch('/consent/poll',{{method:'POST',headers:{{'Content-Type':'application/x-www-form-urlencoded'}},body:new URLSearchParams({{id:c.id,secret:c.pollSecret}}),cache:'no-store'}});const v=await r.json();if(!r.ok){{stopped=true;document.getElementById('status').textContent=v.error_description||'授权已失效，请重新发起';return}}if(v.status==='redirect'){{stopped=true;location.replace(v.url);return}}}}catch(e){{document.getElementById('status').textContent='连接已中断，正在重试。'}}setTimeout(poll,2000)}}poll();</script></body></html>"#
    );
    let mut response = ([(header::CONTENT_TYPE, "text/html; charset=utf-8")], html).into_response();
    response.headers_mut().insert(header::CONTENT_SECURITY_POLICY,HeaderValue::from_str(&format!("default-src 'none'; script-src 'nonce-{nonce}'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")).unwrap());
    response
}
async fn mcp(
    State(s): State<Server>,
    headers: axum::http::HeaderMap,
    uri: axum::http::Uri,
    body: axum::body::Bytes,
) -> Response {
    if uri.query().is_some() {
        return error(
            StatusCode::BAD_REQUEST,
            "invalid_request",
            "MCP 地址不能包含查询参数",
        );
    }
    let authorization = headers
        .get_all(header::AUTHORIZATION)
        .iter()
        .collect::<Vec<_>>();
    let token = if authorization.len() == 1 {
        authorization[0]
            .to_str()
            .ok()
            .and_then(|h| h.strip_prefix("Bearer "))
            .filter(|t| !t.contains(char::is_whitespace))
            .map(String::from)
    } else {
        None
    };
    let Some(token) = token else {
        return challenge(&s, "invalid_token", "缺少有效访问令牌");
    };
    if headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split(';').next())
        .map(str::trim)
        != Some("application/json")
    {
        return error(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "invalid_request",
            "MCP 请求需要 JSON",
        );
    }
    if !headers
        .get(header::ACCEPT)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| {
            v.split(',')
                .any(|t| t.trim().split(';').next() == Some("application/json"))
        })
    {
        return error(
            StatusCode::NOT_ACCEPTABLE,
            "invalid_request",
            "客户端必须接受 JSON 响应",
        );
    }
    let versions = headers
        .get_all("mcp-protocol-version")
        .iter()
        .collect::<Vec<_>>();
    if versions.len() > 1 {
        return error(
            StatusCode::BAD_REQUEST,
            "invalid_request",
            "不允许重复协议版本",
        );
    }
    let version = versions
        .first()
        .and_then(|v| v.to_str().ok())
        .map(String::from);
    work(&s, move |s| {
        let context = match auth::authenticate(&s.store, &token, &s.resource) {
            Ok(c) => c,
            Err(e) => return challenge(&s, e.error, &e.error_description),
        };
        let request = match serde_json::from_slice::<Value>(&body) {
            Ok(r) => r,
            Err(_) => return json(protocol::failure(Value::Null, -32700, "JSON 请求无法解析")),
        };
        protocol::handle(&s, &context, request, version.as_deref())
    })
    .await
}
fn challenge(s: &Server, code: &str, message: &str) -> Response {
    let mut response = error(StatusCode::UNAUTHORIZED, code, message);
    response.headers_mut().insert(header::WWW_AUTHENTICATE,HeaderValue::from_str(&format!("Bearer resource_metadata=\"{}/.well-known/oauth-protected-resource/mcp\", error=\"invalid_token\"",s.issuer)).unwrap());
    response
}
