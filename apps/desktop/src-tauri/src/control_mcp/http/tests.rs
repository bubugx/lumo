use super::*;
use crate::control_mcp::tools::{writes, HostTools};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use sha2::{Digest, Sha256};
#[test]
fn repeated_resource_is_allowed_only_for_the_same_exact_audience() {
    assert_eq!(parameters("resource=http%3A%2F%2F127.0.0.1%3A3773%2Fmcp&resource=http%3A%2F%2F127.0.0.1%3A3773%2Fmcp").unwrap()["resource"],"http://127.0.0.1:3773/mcp");
    assert!(parameters("resource=first&resource=second").is_err());
    assert!(parameters("client_id=first&client_id=first").is_err());
}
const VERIFIER: &str = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~";
const CALLBACK: &str = "http://127.0.0.1:54321/callback?existing=1";

#[tokio::test]
async fn configured_proxy_identity_binds_discovery_pkce_tokens_and_mcp_without_trusting_headers() {
    // This exercises the HTTP side of TLS termination, not a certificate test.
    let s = Sandbox::with_origin(Some("https://agent.example:8443/")).await;
    assert_eq!(s.running.resource, "https://agent.example:8443/mcp");
    assert!(s.running.local_address.starts_with("127.0.0.1:"));
    let metadata: Value = s
        .http
        .get(s.url("/.well-known/oauth-protected-resource/mcp"))
        .header("Forwarded", "host=evil.example;proto=http")
        .header("X-Forwarded-Host", "evil.example")
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(metadata["resource"], s.running.resource);
    assert_eq!(metadata["authorization_servers"], json!([s.issuer()]));
    assert_eq!(metadata["lumo_instance_id"].as_str().unwrap().len(), 32);
    let discovery: Value = s
        .http
        .get(s.url("/.well-known/oauth-authorization-server"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(discovery["issuer"], s.issuer());
    assert_eq!(
        discovery["token_endpoint"],
        "https://agent.example:8443/token"
    );
    for host in [&s.running.local_address, "evil.example", "agent.example"] {
        assert_eq!(
            s.http
                .get(s.url("/.well-known/oauth-protected-resource/mcp"))
                .header(header::HOST, host)
                .header("X-Forwarded-Host", "agent.example:8443")
                .send()
                .await
                .unwrap()
                .status(),
            StatusCode::FORBIDDEN
        );
    }
    let response = s.http.post(s.url("/mcp")).send().await.unwrap();
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    assert!(response.headers()[header::WWW_AUTHENTICATE]
        .to_str()
        .unwrap()
        .contains("https://agent.example:8443/.well-known/oauth-protected-resource/mcp"));
    let tokens = s.tokens().await;
    let access = tokens["access_token"].as_str().unwrap();
    assert!(auth::authenticate(
        &s.store,
        access,
        &format!("http://{}/mcp", s.running.local_address)
    )
    .is_err());
    let result: Value = s.rpc(access, json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"fixture_read","arguments":{}}}))
        .header(header::ORIGIN, s.issuer()).send().await.unwrap().json().await.unwrap();
    assert_eq!(result["result"]["structuredContent"]["projectId"], "p");
    assert_eq!(
        s.rpc(
            access,
            json!({"jsonrpc":"2.0","id":1,"method":"tools/list"})
        )
        .header(
            header::ORIGIN,
            format!("http://{}", s.running.local_address)
        )
        .send()
        .await
        .unwrap()
        .status(),
        StatusCode::FORBIDDEN
    );
    let refreshed = s
        .http
        .post(s.url("/token"))
        .form(&[
            ("grant_type", "refresh_token"),
            ("client_id", &s.client.id),
            ("resource", &s.running.resource),
            ("refresh_token", tokens["refresh_token"].as_str().unwrap()),
        ])
        .send()
        .await
        .unwrap();
    assert_eq!(refreshed.status(), StatusCode::OK);
    let refreshed: Value = refreshed.json().await.unwrap();
    let grant = auth::list_grants(&s.store).unwrap().remove(0);
    auth::revoke(&s.store, &grant.id).unwrap();
    assert_eq!(
        s.rpc(
            refreshed["access_token"].as_str().unwrap(),
            json!({"jsonrpc":"2.0","id":2,"method":"tools/list"})
        )
        .send()
        .await
        .unwrap()
        .status(),
        StatusCode::UNAUTHORIZED
    );
}
struct FixtureTools {
    store: HostStore,
}
impl Tools for FixtureTools {
    fn list(&self, _: &auth::Context) -> Value {
        json!([{"name":"fixture_read","description":"协议验收读取","inputSchema":{"type":"object"}}])
    }
    fn call(&self, context: &auth::Context, name: &str, _: Value) -> Result<Value, String> {
        let db = self.store.connection()?;
        let g = auth::recheck_on(&db, context, "lumo:read").map_err(|e| e.error_description)?;
        if name != "fixture_read" {
            return Err("工具不存在".into());
        }
        Ok(json!({"projectId":g.projects[0].id,"result":"真实 HTTP 调用"}))
    }
}
struct Sandbox {
    root: std::path::PathBuf,
    store: HostStore,
    client: auth::Client,
    project: auth::Project,
    http: reqwest::Client,
    running: Running,
}
impl Sandbox {
    async fn new() -> Self {
        Self::with_origin(None).await
    }
    async fn with_origin(origin: Option<&str>) -> Self {
        Self::with_tools(origin, |_, store, _| {
            Arc::new(FixtureTools {
                store: store.clone(),
            })
        })
        .await
    }
    async fn with_proposals() -> Self {
        Self::with_tools(None, |root, store, project| {
            crate::host_queue::schema(store).unwrap();
            crate::task_inbox::schema(store).unwrap();
            let file = root.join("host/workspace.json");
            let mut snapshot = json!({
                "version": 1, "hostEventCursor": 0,
                "workspaces": [{"id": project.id, "name": project.name, "path": project.root}],
                "sessions": [], "agents": [], "profiles": [], "roles": [], "resources": [], "plugins": []
            });
            crate::host_snapshot::save(&file, store, &mut snapshot).unwrap();
            let write_store = store.clone();
            Arc::new(HostTools {
                store: store.clone(),
                snapshot: Arc::new(move || Ok(snapshot.clone())),
                private_roots: vec![root.join("host")],
                write: Some(Arc::new(move |context, name, args| {
                    assert_eq!(name, "lumo_propose_task");
                    writes::propose(&write_store, &file, context, args)
                })),
            })
        })
        .await
    }
    async fn with_tools(
        origin: Option<&str>,
        tools: impl FnOnce(&std::path::Path, &HostStore, &auth::Project) -> Arc<dyn Tools>,
    ) -> Self {
        let root = std::env::temp_dir().join(format!("lumo-control-http-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(root.join("project")).unwrap();
        let root = std::fs::canonicalize(root).unwrap();
        let store = HostStore::open(&root.join("host")).unwrap();
        auth::initialize(&store).unwrap();
        let client = auth::register(&store, "本机协议验收", vec![CALLBACK.into()]).unwrap();
        let project = auth::Project {
            id: "p".into(),
            name: "项目".into(),
            root: root.join("project").to_string_lossy().into(),
            file_path: None,
        };
        let running = start_with_origin(store.clone(), 0, tools(&root, &store, &project), origin)
            .await
            .unwrap();
        let mut headers = reqwest::header::HeaderMap::new();
        let parsed = reqwest::Url::parse(&running.resource).unwrap();
        headers.insert(
            header::HOST,
            HeaderValue::from_str(
                parsed
                    .origin()
                    .ascii_serialization()
                    .split_once("://")
                    .unwrap()
                    .1,
            )
            .unwrap(),
        );
        Self {
            root,
            store,
            client,
            project,
            running,
            http: reqwest::Client::builder()
                .no_proxy()
                .default_headers(headers)
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .unwrap(),
        }
    }
    fn issuer(&self) -> &str {
        self.running.resource.strip_suffix("/mcp").unwrap()
    }
    fn url(&self, path: &str) -> String {
        format!("http://{}{path}", self.running.local_address)
    }
    async fn begin(&self, scope: &str) -> auth::Started {
        let response = self
            .http
            .get(self.url("/authorize"))
            .query(&[
                ("response_type", "code"),
                ("client_id", &self.client.id),
                ("redirect_uri", CALLBACK),
                ("resource", &self.running.resource),
                ("scope", scope),
                ("state", "state-with-&-#-中"),
                (
                    "code_challenge",
                    &URL_SAFE_NO_PAD.encode(Sha256::digest(VERIFIER.as_bytes())),
                ),
                ("code_challenge_method", "S256"),
            ])
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
        let csp = response.headers()[header::CONTENT_SECURITY_POLICY]
            .to_str()
            .unwrap()
            .to_string();
        assert!(csp.contains("script-src 'nonce-"));
        let html = response.text().await.unwrap();
        assert!(!html.contains("state-with"));
        let config = html
            .split("const c=")
            .nth(1)
            .unwrap()
            .split(";let stopped")
            .next()
            .unwrap();
        let v: Value = serde_json::from_str(config).unwrap();
        auth::Started {
            id: v["id"].as_str().unwrap().into(),
            poll_secret: v["pollSecret"].as_str().unwrap().into(),
            expires_at: v["expiresAt"].as_u64().unwrap(),
        }
    }
    async fn poll(&self, p: &auth::Started) -> reqwest::Response {
        self.http
            .post(self.url("/consent/poll"))
            .form(&[("id", &p.id), ("secret", &p.poll_secret)])
            .send()
            .await
            .unwrap()
    }
    async fn tokens(&self) -> Value {
        self.tokens_for("lumo:read").await
    }
    async fn tokens_for(&self, scope: &str) -> Value {
        let p = self.begin(scope).await;
        assert_eq!(
            self.poll(&p).await.json::<Value>().await.unwrap()["status"],
            "waiting"
        );
        auth::approve(
            &self.store,
            &p.id,
            vec![self.project.clone()],
            scope,
            "ask",
        )
        .unwrap();
        let result = self.poll(&p).await.json::<Value>().await.unwrap();
        let callback = reqwest::Url::parse(result["url"].as_str().unwrap()).unwrap();
        let params: BTreeMap<_, _> = callback.query_pairs().into_owned().collect();
        assert_eq!(params["existing"], "1");
        assert_eq!(params["state"], "state-with-&-#-中");
        assert_eq!(self.poll(&p).await.status(), StatusCode::BAD_REQUEST);
        let response = self
            .http
            .post(self.url("/token"))
            .form(&[
                ("grant_type", "authorization_code"),
                ("client_id", &self.client.id),
                ("redirect_uri", CALLBACK),
                ("resource", &self.running.resource),
                ("code", &params["code"]),
                ("code_verifier", VERIFIER),
            ])
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        response.json().await.unwrap()
    }
    fn rpc(&self, token: &str, value: Value) -> reqwest::RequestBuilder {
        self.http
            .post(self.url("/mcp"))
            .bearer_auth(token)
            .header(header::ACCEPT, "application/json, text/event-stream")
            .header("MCP-Protocol-Version", "2025-11-25")
            .json(&value)
    }
    fn propose(&self, token: &str, value: &Value) -> reqwest::RequestBuilder {
        self.http
            .post(self.url("/v1/task-inbox/items"))
            .bearer_auth(token)
            .header(header::ACCEPT, "application/json")
            .json(value)
    }
}
impl Drop for Sandbox {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}
#[tokio::test]
async fn discovery_consent_pkce_mcp_refresh_and_revoke_over_real_loopback_http() {
    let s = Sandbox::new().await;
    let metadata: Value = s
        .http
        .get(s.url("/.well-known/oauth-protected-resource/mcp"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(metadata["resource"], s.running.resource);
    let discovery: Value = s
        .http
        .get(s.url("/.well-known/oauth-authorization-server"))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(discovery["issuer"], s.issuer());
    assert!(discovery.get("registration_endpoint").is_none());
    let unauthorized = s.http.post(&s.running.resource).send().await.unwrap();
    assert_eq!(unauthorized.status(), StatusCode::UNAUTHORIZED);
    assert!(unauthorized.headers()[header::WWW_AUTHENTICATE]
        .to_str()
        .unwrap()
        .contains("oauth-protected-resource/mcp"));
    let tokens = s.tokens().await;
    let token = tokens["access_token"].as_str().unwrap();
    let initialized:Value=s.rpc(token,json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"QA","version":"1"}}})).send().await.unwrap().json().await.unwrap();
    assert_eq!(initialized["result"]["protocolVersion"], "2025-11-25");
    assert!(initialized["result"]["capabilities"]
        .get("resources")
        .is_none());
    assert_eq!(
        s.rpc(
            token,
            json!({"jsonrpc":"2.0","method":"notifications/initialized"})
        )
        .send()
        .await
        .unwrap()
        .status(),
        StatusCode::ACCEPTED
    );
    let tools: Value = s
        .rpc(token, json!({"jsonrpc":"2.0","id":2,"method":"tools/list"}))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(tools["result"]["tools"][0]["name"], "fixture_read");
    let result:Value=s.rpc(token,json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"fixture_read","arguments":{}}})).send().await.unwrap().json().await.unwrap();
    assert_eq!(result["result"]["structuredContent"]["projectId"], "p");
    let refreshed = s
        .http
        .post(s.url("/token"))
        .form(&[
            ("grant_type", "refresh_token"),
            ("client_id", &s.client.id),
            ("resource", &s.running.resource),
            ("refresh_token", tokens["refresh_token"].as_str().unwrap()),
        ])
        .send()
        .await
        .unwrap()
        .json::<Value>()
        .await
        .unwrap();
    assert!(refreshed["access_token"].is_string());
    assert_ne!(refreshed["refresh_token"], tokens["refresh_token"]);
    let family = auth::authenticate(
        &s.store,
        refreshed["access_token"].as_str().unwrap(),
        &s.running.resource,
    )
    .unwrap()
    .grant
    .id;
    auth::revoke(&s.store, &family).unwrap();
    assert_eq!(
        s.rpc(
            refreshed["access_token"].as_str().unwrap(),
            json!({"jsonrpc":"2.0","id":4,"method":"ping"})
        )
        .send()
        .await
        .unwrap()
        .status(),
        StatusCode::UNAUTHORIZED
    );
}

#[tokio::test]
async fn external_task_stages_use_the_same_authorized_receipt_in_http_and_mcp() {
    let s = Sandbox::with_proposals().await;
    let legacy_tokens = s.tokens_for("lumo:propose").await;
    let legacy_access = legacy_tokens["access_token"].as_str().unwrap();
    let recorded_tokens = s.tokens_for("lumo:task-record").await;
    let recorded_access = recorded_tokens["access_token"].as_str().unwrap();

    for stage in ["running", "review"] {
        let args = json!({
            "requestId": format!("external-{stage}"),
            "projectId": s.project.id,
            "title": "导入外部发布任务",
            "instruction": "查看发布记录和检查结果。",
            "stage": stage,
            "evidence": "发布检查 #17"
        });
        assert_eq!(
            s.propose(legacy_access, &args).send().await.unwrap().status(),
            StatusCode::BAD_REQUEST
        );
        let rpc: Value = s
            .rpc(recorded_access, json!({
                "jsonrpc": "2.0", "id": stage, "method": "tools/call",
                "params": {"name": "lumo_propose_task", "arguments": args}
            }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        let receipt = &rpc["result"]["structuredContent"];
        assert_eq!(rpc["result"]["isError"], false);
        assert_eq!(receipt["stage"], stage);
        assert!(receipt["id"].is_string());

        let replay = s.propose(recorded_access, &args).send().await.unwrap();
        assert_eq!(replay.status(), StatusCode::OK);
        assert_eq!(&replay.json::<Value>().await.unwrap(), receipt);

        let mut changed = args;
        changed["evidence"] = json!("不同的发布记录");
        assert_eq!(
            s.propose(recorded_access, &changed).send().await.unwrap().status(),
            StatusCode::BAD_REQUEST
        );
    }

    let items = crate::task_inbox::list(&s.store, None, 0, 10).unwrap();
    assert_eq!(items.total, 2);
    assert!(items.items.iter().all(|item| {
        item.recorded_evidence.as_deref() == Some("发布检查 #17")
            && item.session_id.is_none()
            && item.run_id.is_none()
    }));
}

#[tokio::test]
async fn http_boundary_rejects_rebinding_foreign_origins_duplicate_parameters_and_oversize() {
    let s = Sandbox::new().await;
    assert_eq!(
        s.http
            .get(s.url("/.well-known/oauth-authorization-server"))
            .header(header::HOST, "evil.example")
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::FORBIDDEN
    );
    for origin in ["null", "https://evil.example", "http://localhost:1"] {
        let r = s
            .http
            .get(s.url("/.well-known/oauth-authorization-server"))
            .header(header::ORIGIN, origin)
            .send()
            .await
            .unwrap();
        assert_eq!(r.status(), StatusCode::FORBIDDEN);
        assert!(!r
            .headers()
            .contains_key(header::ACCESS_CONTROL_ALLOW_ORIGIN));
    }
    let cors = s
        .http
        .request(Method::OPTIONS, &s.running.resource)
        .header(header::ORIGIN, s.issuer())
        .send()
        .await
        .unwrap();
    assert_eq!(cors.status(), StatusCode::NO_CONTENT);
    assert_eq!(
        cors.headers()[header::ACCESS_CONTROL_ALLOW_ORIGIN],
        s.issuer()
    );
    let duplicate = s
        .http
        .post(s.url("/token"))
        .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
        .body("resource=x&resource=y")
        .send()
        .await
        .unwrap();
    assert_eq!(duplicate.status(), StatusCode::BAD_REQUEST);
    assert_eq!(
        duplicate.json::<Value>().await.unwrap()["error_description"],
        "不允许重复请求参数"
    );
    assert_eq!(
        s.http
            .post(s.url("/token"))
            .body("x")
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::UNSUPPORTED_MEDIA_TYPE
    );
    assert_eq!(
        s.http
            .post(s.url("/token"))
            .header(header::CONTENT_TYPE, "application/x-www-form-urlencoded")
            .body("x".repeat(BODY_LIMIT + 1))
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::PAYLOAD_TOO_LARGE
    );
    assert_eq!(
        s.http
            .post(s.url("/approve"))
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::NOT_FOUND
    );
    assert_eq!(
        s.http
            .get(&s.running.resource)
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::METHOD_NOT_ALLOWED
    );
}
#[tokio::test]
async fn mcp_protocol_limits_and_token_transport_are_explicit() {
    let s = Sandbox::new().await;
    let tokens = s.tokens().await;
    let token = tokens["access_token"].as_str().unwrap();
    let request = json!({"jsonrpc":"2.0","id":1,"method":"ping"});
    assert_eq!(
        s.rpc(token, request.clone())
            .query(&[("access_token", token)])
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        s.rpc(token, request.clone())
            .header("MCP-Protocol-Version", "unknown")
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        s.http
            .post(&s.running.resource)
            .bearer_auth(token)
            .json(&request)
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::NOT_ACCEPTABLE
    );
    for (request, code) in [
        (json!([request.clone()]), -32600),
        (
            json!({"jsonrpc":"2.0","id":2,"method":"resources/list"}),
            -32601,
        ),
        (
            json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"fixture_read","arguments":[]}}),
            -32602,
        ),
    ] {
        let result: Value = s
            .rpc(token, request)
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(result["error"]["code"], code);
    }
    let result: Value = s
        .rpc(
            token,
            json!({"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"not-installed"}}),
        )
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(result["result"]["isError"], true);
    let malformed = s
        .http
        .post(&s.running.resource)
        .bearer_auth(token)
        .header(header::CONTENT_TYPE, "application/json")
        .header(header::ACCEPT, "application/json")
        .body("{bad")
        .send()
        .await
        .unwrap()
        .json::<Value>()
        .await
        .unwrap();
    assert_eq!(malformed["error"]["code"], -32700);
}
#[tokio::test]
async fn deny_rate_limit_and_shutdown_cannot_leave_access_or_listener() {
    let s = Sandbox::new().await;
    let p = s.begin("lumo:read").await;
    auth::deny(&s.store, &p.id).unwrap();
    let denied = s.poll(&p).await.json::<Value>().await.unwrap();
    assert!(denied["url"]
        .as_str()
        .unwrap()
        .contains("error=access_denied"));
    // No browser/API route can grant access even when it knows poll secret.
    assert!(auth::list_grants(&s.store).unwrap().is_empty());
    for _ in 0..240 {
        let r = s
            .http
            .get(s.url("/.well-known/oauth-authorization-server"))
            .send()
            .await
            .unwrap();
        if r.status() == StatusCode::TOO_MANY_REQUESTS {
            assert_eq!(r.headers()[header::RETRY_AFTER], "60");
            break;
        }
    }
    assert_eq!(
        s.http
            .get(s.url("/.well-known/oauth-authorization-server"))
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::TOO_MANY_REQUESTS
    );
    let url = s.running.resource.clone();
    if let Some(stop) = s.running.stop.as_ref() {
        assert!(!stop.is_closed());
    }
    drop(s);
    tokio::task::yield_now().await;
    assert!(reqwest::Client::new()
        .post(url)
        .timeout(Duration::from_secs(1))
        .send()
        .await
        .is_err());
}
#[tokio::test]
async fn graceful_stop_releases_port_for_explicit_restart() {
    let s = Sandbox::new().await;
    let running = start(
        s.store.clone(),
        0,
        Arc::new(FixtureTools {
            store: s.store.clone(),
        }),
    )
    .await
    .unwrap();
    let port = reqwest::Url::parse(&running.resource)
        .unwrap()
        .port()
        .unwrap();
    running.stop().await;
    let next = start(
        s.store.clone(),
        port,
        Arc::new(FixtureTools {
            store: s.store.clone(),
        }),
    )
    .await
    .unwrap();
    next.stop().await;
}
