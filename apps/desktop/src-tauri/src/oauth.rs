//! MCP Streamable HTTP discovery, PKCE loopback authorization and application-local token refresh.
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use reqwest::{Client, Response, Url};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    path::Path,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpListener,
};
mod inventory_sse;
#[cfg(not(test))]
fn token_read(root: &Path, id: &str) -> Option<String> {
    crate::credentials::read(root, &format!("oauth:{id}"))
        .ok()
        .flatten()
}
#[cfg(not(test))]
fn token_write(root: &Path, id: &str, value: &str) -> Result<(), String> {
    crate::credentials::write(root, &format!("oauth:{id}"), Some(value))
}
#[cfg(test)]
static TOKENS: std::sync::LazyLock<std::sync::Mutex<std::collections::HashMap<String, String>>> =
    std::sync::LazyLock::new(Default::default);
#[cfg(test)]
fn token_read(root: &Path, id: &str) -> Option<String> {
    let _ = root;
    TOKENS.lock().unwrap().get(id).cloned()
}
#[cfg(test)]
fn token_write(root: &Path, id: &str, value: &str) -> Result<(), String> {
    let _ = root;
    TOKENS.lock().unwrap().insert(id.into(), value.into());
    Ok(())
}
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}
fn random() -> String {
    format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    )
}
fn client(url: &str) -> Result<Client, String> {
    crate::network::builder(&checked(url)?)
        .timeout(Duration::from_secs(25))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|e| e.to_string())
}
fn checked(url: &str) -> Result<Url, String> {
    let u = Url::parse(url).map_err(|_| "OAuth URL 无效")?;
    if u.scheme() != "https"
        && !(u.scheme() == "http"
            && matches!(u.host_str(), Some("127.0.0.1" | "localhost" | "[::1]")))
    {
        return Err("OAuth 端点需要 HTTPS（本机回调除外）".into());
    }
    Ok(u)
}
fn account(server: &Value) -> String {
    format!(
        "mcp:{}",
        URL_SAFE_NO_PAD.encode(Sha256::digest(
            format!("{}|{}", server["url"], server["oauth"]["clientId"]).as_bytes()
        ))
    )
}
async fn json_response(r: Response) -> Result<Value, String> {
    if !r.status().is_success() {
        return Err(format!(
            "MCP / OAuth 请求失败：HTTP {}",
            r.status().as_u16()
        ));
    }
    r.json().await.map_err(|_| "服务未返回有效 JSON".into())
}
async fn metadata(c: &Client, url: &str) -> Result<Value, String> {
    json_response(
        c.get(checked(url)?)
            .send()
            .await
            .map_err(|e| e.to_string())?,
    )
    .await
}
fn well_known(u: &Url, kind: &str) -> String {
    let mut v = u.clone();
    v.set_path(&format!(
        "/.well-known/{kind}{}",
        u.path().trim_end_matches('/')
    ));
    v.set_query(None);
    v.set_fragment(None);
    v.to_string()
}
async fn discover(c: &Client, server: &Value, challenge: &str) -> Result<(Value, String), String> {
    let url = checked(server["url"].as_str().ok_or("MCP 缺少 URL")?)?;
    let advertised = challenge
        .split(',')
        .filter_map(|p| p.trim().split_once('='))
        .find(|(k, _)| *k == "resource_metadata" || k.ends_with(" resource_metadata"))
        .map(|(_, v)| v.trim_matches('"').to_string());
    let resource = if let Some(u) = advertised {
        metadata(c, &u).await?
    } else {
        match metadata(c, &well_known(&url, "oauth-protected-resource")).await {
            Ok(v) => v,
            Err(_) => {
                let mut root = url.clone();
                root.set_path("/");
                metadata(c, &well_known(&root, "oauth-protected-resource")).await?
            }
        }
    };
    let resource_id = resource["resource"]
        .as_str()
        .ok_or("资源元数据缺少 resource")?
        .to_string();
    let declared = checked(&resource_id)?;
    if declared.origin() != url.origin() {
        return Err("OAuth resource 与 MCP 服务来源不匹配".into());
    }
    let issuer = resource["authorization_servers"][0]
        .as_str()
        .ok_or("资源未声明 OAuth 授权服务器")?;
    let issuer_url = checked(issuer)?;
    let auth = match metadata(c, &well_known(&issuer_url, "oauth-authorization-server")).await {
        Ok(v) => v,
        Err(_) => metadata(c, &well_known(&issuer_url, "openid-configuration")).await?,
    };
    if auth["issuer"].as_str().map(|s| s.trim_end_matches('/'))
        != Some(issuer.trim_end_matches('/'))
    {
        return Err("OAuth issuer 与发现地址不匹配".into());
    }
    if !auth["code_challenge_methods_supported"]
        .as_array()
        .is_some_and(|a| a.contains(&json!("S256")))
    {
        return Err("OAuth 服务未声明 PKCE S256 支持".into());
    }
    Ok((auth, resource_id))
}
async fn callback(listener: TcpListener, expected: &str) -> Result<String, String> {
    tokio::time::timeout(Duration::from_secs(180),async{
 loop{let(mut stream,_)=listener.accept().await.map_err(|e|e.to_string())?;let mut bytes=vec![0;8192];let n=tokio::time::timeout(Duration::from_secs(5),stream.read(&mut bytes)).await.map_err(|_|"OAuth 回调读取超时")?.map_err(|e|e.to_string())?;
 let request=String::from_utf8_lossy(&bytes[..n]);let target=request.lines().next().and_then(|l|l.split_whitespace().nth(1)).unwrap_or("/");
 let u=Url::parse(&format!("http://127.0.0.1{target}")).map_err(|_|"OAuth 回调无效")?;
 if u.path()!="/callback"{let _=stream.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await;continue}
 let pairs=u.query_pairs().collect::<std::collections::HashMap<_,_>>();
 let valid=pairs.get("state").is_some_and(|s|s==expected);
 let code=pairs.get("code").map(|s|s.to_string());let denied=pairs.contains_key("error");
 let body=if valid&&!denied&&code.is_some(){"Authorization received. You can return to Lumo."}else{"Authorization was not accepted. Return to Lumo to retry."};
 let answer=format!("HTTP/1.1 200 OK\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",body.len());let _=stream.write_all(answer.as_bytes()).await;
 if !valid{continue}if denied{return Err("用户取消了 OAuth 授权".into())}return code.ok_or("OAuth 回调缺少 code".into())
 }
 }).await.map_err(|_|"OAuth 授权超时，请重新连接")?
}
async fn exchange(
    c: &Client,
    endpoint: &str,
    fields: &[(String, String)],
    secret: Option<&str>,
    id: &str,
    method: &str,
) -> Result<Value, String> {
    let mut fields = fields.to_vec();
    let mut request = c.post(checked(endpoint)?);
    if let Some(secret) = secret.filter(|s| !s.is_empty()) {
        if method == "client_secret_basic" {
            request = request.basic_auth(id, Some(secret));
        } else {
            fields.push(("client_secret".into(), secret.into()));
        }
    }
    json_response(
        request
            .form(&fields)
            .send()
            .await
            .map_err(|e| e.to_string())?,
    )
    .await
}
fn save_token(root: &Path, id: &str, mut token: Value, previous: &Value) -> Result<Value, String> {
    if !token["access_token"].is_string()
        || token["token_type"]
            .as_str()
            .is_none_or(|t| !t.eq_ignore_ascii_case("bearer"))
    {
        return Err("OAuth 未返回 Bearer access_token".into());
    }
    for field in [
        "refresh_token",
        "client_id",
        "client_secret",
        "token_endpoint",
        "auth_method",
        "resource",
    ] {
        if token[field].is_null() {
            token[field] = previous[field].clone()
        }
    }
    token["expires_at"] = json!(now() + token["expires_in"].as_u64().unwrap_or(3600));
    token_write(root, id, &token.to_string())?;
    Ok(token)
}
async fn stored_token(root: &Path, c: &Client, server: &Value) -> Result<Option<Value>, String> {
    let id = account(server);
    let Some(mut token) =
        token_read(root, &id).and_then(|s| serde_json::from_str::<Value>(&s).ok())
    else {
        return Ok(None);
    };
    if token["expires_at"].as_u64().unwrap_or(0) > now() + 45 {
        return Ok(Some(token));
    }
    if let (Some(refresh), Some(endpoint), Some(cid)) = (
        token["refresh_token"].as_str(),
        token["token_endpoint"].as_str(),
        token["client_id"].as_str(),
    ) {
        let fields = vec![
            ("grant_type".into(), "refresh_token".into()),
            ("refresh_token".into(), refresh.into()),
            ("client_id".into(), cid.into()),
            (
                "resource".into(),
                token["resource"].as_str().unwrap_or("").into(),
            ),
        ];
        if let Ok(next) = exchange(
            c,
            endpoint,
            &fields,
            token["client_secret"].as_str(),
            cid,
            token["auth_method"].as_str().unwrap_or("none"),
        )
        .await
        {
            token = save_token(root, &id, next, &token)?;
            return Ok(Some(token));
        }
    }
    Ok(None)
}
async fn authorize<F: Fn(String) -> Result<(), String>>(
    root: &Path,
    c: &Client,
    server: &Value,
    challenge: &str,
    open: F,
) -> Result<Value, String> {
    let (auth, resource) = discover(c, server, challenge).await?;
    let port = server["oauth"]["redirectPort"].as_u64().unwrap_or(0);
    if port > 65535 {
        return Err("OAuth 回调端口无效".into());
    }
    let listener = TcpListener::bind(("127.0.0.1", port as u16))
        .await
        .map_err(|e| e.to_string())?;
    let redirect = format!(
        "http://127.0.0.1:{}/callback",
        listener.local_addr().map_err(|e| e.to_string())?.port()
    );
    let mut registration = if let Some(cid) = server["oauth"]["clientId"].as_str() {
        json!({"client_id":cid,"client_secret":server["oauth"]["clientSecret"],"token_endpoint_auth_method":server["oauth"]["authMethod"].as_str().unwrap_or("none")})
    } else {
        let endpoint = auth["registration_endpoint"]
            .as_str()
            .ok_or("此服务不支持动态客户端注册，请在 oauth.clientId 中填写已注册客户端")?;
        json_response(c.post(checked(endpoint)?).json(&json!({"client_name":"Lumo","redirect_uris":[redirect],"grant_types":["authorization_code","refresh_token"],"response_types":["code"],"token_endpoint_auth_method":"none"})).send().await.map_err(|e|e.to_string())?).await?
    };
    let cid = registration["client_id"]
        .as_str()
        .ok_or("OAuth 注册未返回 client_id")?
        .to_string();
    let verifier = random();
    let state = random();
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let mut url = checked(
        auth["authorization_endpoint"]
            .as_str()
            .ok_or("缺少 authorization_endpoint")?,
    )?;
    {
        let mut q = url.query_pairs_mut();
        q.append_pair("response_type", "code")
            .append_pair("client_id", &cid)
            .append_pair("redirect_uri", &redirect)
            .append_pair("code_challenge", &challenge)
            .append_pair("code_challenge_method", "S256")
            .append_pair("state", &state)
            .append_pair("resource", &resource);
        if let Some(scopes) = server["oauth"]["scopes"].as_array() {
            q.append_pair(
                "scope",
                &scopes
                    .iter()
                    .filter_map(Value::as_str)
                    .collect::<Vec<_>>()
                    .join(" "),
            );
        }
    }
    open(url.into())?;
    let code = callback(listener, &state).await?;
    let endpoint = auth["token_endpoint"]
        .as_str()
        .ok_or("缺少 token_endpoint")?;
    let fields = vec![
        ("grant_type".into(), "authorization_code".into()),
        ("client_id".into(), cid.clone()),
        ("redirect_uri".into(), redirect),
        ("code".into(), code),
        ("code_verifier".into(), verifier),
        ("resource".into(), resource.clone()),
    ];
    let next = exchange(
        c,
        endpoint,
        &fields,
        registration["client_secret"].as_str(),
        &cid,
        registration["token_endpoint_auth_method"]
            .as_str()
            .unwrap_or("none"),
    )
    .await?;
    registration["token_endpoint"] = json!(endpoint);
    registration["auth_method"] = registration["token_endpoint_auth_method"].clone();
    registration["resource"] = json!(resource);
    save_token(root, &account(server), next, &registration)
}
async fn post(
    c: &Client,
    server: &Value,
    body: &Value,
    token: Option<&str>,
    session: Option<&str>,
) -> Result<Response, String> {
    let mut req = c
        .post(checked(server["url"].as_str().ok_or("MCP 缺少 url")?)?)
        .header("Accept", "application/json, text/event-stream")
        .header("MCP-Protocol-Version", "2025-03-26");
    if let Some(h) = server["headers"]
        .as_object()
        .or_else(|| server["http_headers"].as_object())
    {
        for (k, v) in h {
            req = req.header(k, v.as_str().ok_or("MCP header 必须是字符串")?)
        }
    }
    if let Some(t) = token {
        req = req.bearer_auth(t)
    }
    if let Some(s) = session {
        req = req.header("Mcp-Session-Id", s)
    }
    req.json(body).send().await.map_err(|e| e.to_string())
}
async fn rpc_value(mut response: Response) -> Result<Value, String> {
    if !response.status().is_success() {
        return Err(format!("MCP 请求返回 HTTP {}", response.status().as_u16()));
    }
    let sse = response
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.contains("text/event-stream"));
    let mut bytes = Vec::new();
    let mut cursor = 0;
    while let Some(chunk) = response.chunk().await.map_err(|e| e.to_string())? {
        bytes.extend_from_slice(&chunk);
        if bytes.len() > 2 * 1024 * 1024 {
            return Err("MCP 响应超过 2 MiB".into());
        }
        if sse {
            while let Some(n) = bytes[cursor..].iter().position(|b| *b == b'\n') {
                let end = cursor + n;
                let line = String::from_utf8_lossy(&bytes[cursor..end]);
                cursor = end + 1;
                if let Some(data) = line.strip_prefix("data:") {
                    if let Ok(value) = serde_json::from_str::<Value>(data.trim()) {
                        if value.get("id").is_some() {
                            if value.get("error").is_some() {
                                return Err("MCP 返回协议错误".into());
                            }
                            return Ok(value);
                        }
                    }
                }
            }
        }
    }
    let value: Value =
        serde_json::from_slice(&bytes).map_err(|_| "MCP 未返回有效 JSON-RPC 响应")?;
    if value.get("error").is_some() {
        return Err("MCP 返回协议错误，请检查服务配置".into());
    }
    Ok(value)
}
/// Detect an HTTP authentication challenge without opening a browser.
pub async fn authorization_status(root: &Path, server: &Value) -> Result<Value, String> {
    if server["command"].is_string() || server["type"] == "stdio" || server["type"] == "sse" {
        return Ok(json!({"required":false}));
    }
    let c = client(server["url"].as_str().ok_or("缺少 MCP 服务地址")?)?;
    let token = stored_token(root, &c, server).await?;
    let init = json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"Lumo","version":"0.1.0"}}});
    let response = post(
        &c,
        server,
        &init,
        token.as_ref().and_then(|t| t["access_token"].as_str()),
        None,
    )
    .await?;
    Ok(json!({"required":response.status()==401,"authenticated":token.is_some()}))
}
pub async fn connect<F: Fn(String) -> Result<(), String>>(
    root: &Path,
    server: &Value,
    open: F,
) -> Result<Value, String> {
    if server["command"].is_string() {
        return Err("本地 stdio 服务在 Agent 启动时连接；此按钮用于远程 HTTP 服务".into());
    }
    if server["type"] == "sse" {
        return inventory_sse::inventory(root,server).await;
    }
    let c = client(server["url"].as_str().ok_or("缺少 MCP 服务地址")?)?;
    let mut token = stored_token(root, &c, server).await?;
    let init = json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"Lumo","version":"0.1.0"}}});
    let mut response = post(
        &c,
        server,
        &init,
        token.as_ref().and_then(|t| t["access_token"].as_str()),
        None,
    )
    .await?;
    if response.status() == 401 {
        let challenge = response
            .headers()
            .get("www-authenticate")
            .and_then(|h| h.to_str().ok())
            .unwrap_or("")
            .to_string();
        token = Some(authorize(root, &c, server, &challenge, open).await?);
        response = post(
            &c,
            server,
            &init,
            token.as_ref().and_then(|t| t["access_token"].as_str()),
            None,
        )
        .await?;
    }
    let session = response
        .headers()
        .get("mcp-session-id")
        .and_then(|h| h.to_str().ok())
        .map(str::to_string);
    let _ = rpc_value(response).await?;
    let access = token.as_ref().and_then(|t| t["access_token"].as_str());
    let _ = post(
        &c,
        server,
        &json!({"jsonrpc":"2.0","method":"notifications/initialized"}),
        access,
        session.as_deref(),
    )
    .await?;
    let mut tools = Vec::new();
    let mut cursor = None;
    let mut seen = std::collections::HashSet::new();
    for page in 0..32 {
        let params = cursor.as_ref().map_or(json!({}), |value|json!({"cursor":value}));
        let response = post(&c,server,&json!({"jsonrpc":"2.0","id":page+2,"method":"tools/list","params":params}),access,session.as_deref()).await?;
        let value = rpc_value(response).await?;
        let result = &value["result"];
        let list = result["tools"].as_array().ok_or("MCP 未返回工具列表")?;
        tools.extend(list.iter().map(|tool|json!({"name":tool["name"],"description":tool["description"]})));
        if tools.len() > 5000 { return Err("MCP 工具数量超过 5000，请精简服务".into()); }
        cursor = result["nextCursor"].as_str().map(str::to_owned);
        let Some(next) = &cursor else { return Ok(json!({"tools":tools.len(),"toolList":tools,"authenticated":token.is_some()})); };
        if !seen.insert(next.clone()) { return Err("MCP 工具分页游标重复".into()); }
    }
    Err("MCP 工具分页超过读取上限".into())
}
pub async fn inject(root: &Path, servers: &mut [Value]) -> Result<(), String> {
    for server in servers {
        if let Some(url) = server["url"].as_str() {
            let c = client(url)?;
            if let Some(token) = stored_token(root, &c, server).await? {
                let mut headers = server["headers"]
                    .as_object()
                    .or_else(|| server["http_headers"].as_object())
                    .cloned()
                    .unwrap_or_default();
                headers.retain(|k, _| !k.eq_ignore_ascii_case("authorization"));
                headers.insert(
                    "Authorization".into(),
                    json!(format!(
                        "Bearer {}",
                        token["access_token"].as_str().unwrap_or("")
                    )),
                );
                server["headers"] = Value::Object(headers);
            }
        }
    }
    Ok(())
}
#[cfg(test)]
mod tests;
