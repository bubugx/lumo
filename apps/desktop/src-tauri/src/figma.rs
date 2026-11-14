//! A read-only, Figma-specific plugin bridge. Credentials never leave this module.
use crate::figma_cache::FetchError;
use crate::{credentials, plugin_api, Hub};
use base64::{engine::general_purpose::STANDARD, Engine};
use futures_util::StreamExt;
use reqwest::{Client, Url};
use serde_json::{json, Value};
use std::{path::Path, time::Duration};
use tauri::State;

struct FigmaClient {
    client: Client,
    origin: Url,
    token: String,
}
impl FigmaClient {
    fn new(token: &str) -> Result<Self, String> {
        if token.len() < 8 || token.len() > 2048 || token.chars().any(char::is_whitespace) {
            return Err("请输入有效的 Figma 个人访问令牌".into());
        }
        Ok(Self {
            client: Client::builder()
                .timeout(Duration::from_secs(40))
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .map_err(|_| "无法初始化设计连接")?,
            origin: Url::parse("https://api.figma.com/").unwrap(),
            token: token.into(),
        })
    }
    async fn body(response: reqwest::Response, limit: usize) -> Result<Vec<u8>, FetchError> {
        match response.status().as_u16() {
            200..=299 => (),
            401 | 403 => {
                return Err(
                    "Figma 访问被拒绝，请检查令牌是否过期、读取权限以及设计稿的共享权限".into(),
                )
            }
            404 => return Err("找不到设计稿或节点，请检查链接以及当前账号的访问权限".into()),
            429 => {
                let seconds = response
                    .headers()
                    .get("retry-after")
                    .and_then(|v| v.to_str().ok())
                    .and_then(|v| v.parse::<u64>().ok())
                    .unwrap_or(60)
                    .clamp(1, 86400 * 30);
                let header = |name: &str| {
                    response
                        .headers()
                        .get(name)
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("")
                        .to_string()
                };
                return Err(FetchError::Limited {
                    seconds,
                    plan: header("x-figma-plan-tier"),
                    seat: header("x-figma-rate-limit-type"),
                });
            }
            code => return Err(format!("Figma 服务暂不可用（HTTP {code}），请稍后重试").into()),
        }
        if response.content_length().is_some_and(|n| n > limit as u64) {
            return Err("设计内容过大，请选择更小的画框后重试".into());
        }
        let mut bytes = Vec::new();
        let mut stream = response.bytes_stream();
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.map_err(|_| "设计内容下载中断，请重新同步")?;
            if bytes.len() + chunk.len() > limit {
                return Err("设计内容过大，请选择更小的画框后重试".into());
            }
            bytes.extend_from_slice(&chunk);
        }
        Ok(bytes)
    }
    async fn get(&self, path: &str, query: &[(&str, String)]) -> Result<Value, FetchError> {
        let url = self.origin.join(path).map_err(|_| "设计接口无效")?;
        let response = self
            .client
            .get(url)
            .query(query)
            .header("X-Figma-Token", &self.token)
            .send()
            .await
            .map_err(|_| "无法连接 Figma，请检查网络后重试")?;
        serde_json::from_slice(&Self::body(response, 12 * 1024 * 1024).await?)
            .map_err(|_| "Figma 返回了无法识别的设计数据".into())
    }
    async fn download_image(
        &self,
        value: &str,
        id: &str,
        format: &str,
    ) -> Result<Value, FetchError> {
        let url = Url::parse(value).map_err(|_| "Figma 图片地址无效")?;
        if !image_url_allowed(&url) {
            return Err("Figma 返回了不受支持的图片来源".into());
        }
        // A signed image URL is never sent the API credential.
        let response = self
            .client
            .get(url)
            .send()
            .await
            .map_err(|_| "设计预览下载失败，请重试")?;
        let bytes = Self::body(response, 8 * 1024 * 1024).await?;
        let mime = if format == "svg" {
            let text = std::str::from_utf8(&bytes).map_err(|_| "设计矢量文件无效")?;
            if !text.contains("<svg") {
                return Err("设计矢量文件无效".into());
            }
            "image/svg+xml"
        } else {
            if image::guess_format(&bytes).ok() != Some(image::ImageFormat::Png) {
                return Err("设计预览不是有效的 PNG 图片".into());
            }
            "image/png"
        };
        Ok(json!({"data":STANDARD.encode(bytes),"mime":mime,"nodeId":id,"format":format}))
    }
    async fn render_one(
        &self,
        url: Option<String>,
        id: String,
        format: String,
    ) -> (String, Result<Value, FetchError>) {
        let image = match url {
            Some(url) => self.download_image(&url, &id, &format).await,
            None => Err("此节点无法生成预览，请选择一个可见画框或图层".into()),
        };
        (id, image)
    }
    async fn render(&self, key: &str, id: &str, format: &str) -> Result<Value, FetchError> {
        let result = self.renders(key, &[id], format, None).await?;
        result["images"].get(id).cloned().ok_or_else(|| {
            result["errors"][id]
                .as_str()
                .unwrap_or("预览无法生成")
                .into()
        })
    }
    async fn renders(
        &self,
        key: &str,
        ids: &[&str],
        format: &str,
        version: Option<&str>,
    ) -> Result<Value, FetchError> {
        let mut query = vec![
            ("ids", ids.join(",")),
            ("format", format.into()),
            ("scale", "1".into()),
            ("use_absolute_bounds", "true".into()),
        ];
        if let Some(version) = version {
            query.push(("version", version.into()));
        }
        let result = self.get(&format!("v1/images/{key}"), &query).await?;
        // Image downloads are signed asset reads, not additional Tier 1 API
        // calls. Bound concurrent downloads and allow one bad layer to fail alone.
        let jobs = ids
            .iter()
            .map(|id| {
                (
                    id.to_string(),
                    result["images"][*id].as_str().map(str::to_owned),
                )
            })
            .collect::<Vec<_>>();
        let mut images = vec![];
        for pair in jobs.chunks(2) {
            let one = self.render_one(pair[0].1.clone(), pair[0].0.clone(), format.to_string());
            if let Some(two) = pair.get(1) {
                let (a, b) = tokio::join!(
                    one,
                    self.render_one(two.1.clone(), two.0.clone(), format.to_string())
                );
                images.extend([a, b]);
            } else {
                images.push(one.await);
            }
        }
        let mut output = json!({"images":{},"errors":{}});
        for (id, image) in images {
            match image {
                Ok(image) => output["images"][&id] = image,
                Err(error) => output["errors"][&id] = json!(error.to_string()),
            }
        }
        Ok(output)
    }
}
fn image_url_allowed(url: &Url) -> bool {
    let host = url.host_str().unwrap_or("");
    url.scheme() == "https"
        && url.username().is_empty()
        && url.password().is_none()
        && url.port_or_known_default() == Some(443)
        && ((host == "figma.com" || host.ends_with(".figma.com"))
            || (host.starts_with("figma-alpha-api.s3.") && host.ends_with(".amazonaws.com")))
}
fn file_key(args: &Value) -> Result<&str, String> {
    args["fileKey"]
        .as_str()
        .filter(|s| !s.is_empty() && s.len() <= 128 && s.chars().all(|c| c.is_ascii_alphanumeric()))
        .ok_or("设计稿标识无效，请粘贴 Figma 文件链接".into())
}
fn node_id(value: &Value) -> Result<&str, String> {
    value
        .as_str()
        .filter(|s| {
            !s.is_empty()
                && s.len() <= 256
                && s.chars()
                    .all(|c| c.is_ascii_alphanumeric() || ":;-_".contains(c))
        })
        .ok_or("设计节点标识无效".into())
}
fn credential_id(plugin_id: &str) -> String {
    format!("plugin:{plugin_id}:figma")
}

pub(crate) async fn dispatch(
    root: &Path,
    plugin_id: &str,
    action: &str,
    args: &Value,
) -> Result<Value, String> {
    let id = credential_id(plugin_id);
    if action == "disconnect" {
        credentials::write(root, &id, None)?;
        return Ok(json!({"connected":false}));
    }
    let saved = credentials::read(root, &id)?.and_then(|s| serde_json::from_str::<Value>(&s).ok());
    if action == "status" {
        return Ok(
            json!({"connected":saved.is_some(),"name":saved.as_ref().and_then(|v|v["name"].as_str())}),
        );
    }
    // Explicit settings UI only; status, model context and agent tools never expose credentials.
    if action == "credential" {
        return Ok(json!({"token":saved.as_ref().and_then(|v|v["token"].as_str()).unwrap_or("")}));
    }
    if action == "connect" {
        let token = args["token"].as_str().unwrap_or("").trim();
        let client = FigmaClient::new(token)?;
        let user = client.get("v1/me", &[]).await.map_err(|e| e.to_string())?;
        let name = user["handle"]
            .as_str()
            .or_else(|| user["name"].as_str())
            .unwrap_or("Figma 用户");
        credentials::write(
            root,
            &id,
            Some(&json!({"token":token,"name":name}).to_string()),
        )?;
        return Ok(json!({"connected":true,"name":name}));
    }
    let token = saved
        .as_ref()
        .and_then(|v| v["token"].as_str())
        .ok_or("请先连接 Figma 账号")?;
    let client = FigmaClient::new(token)?;
    let key = file_key(args)?;
    crate::figma_cache::get(root, token, action, args, async {
        match action {
            "file" => {
                client
                    .get(&format!("v1/files/{key}"), &[("depth", "2".into())])
                    .await
            }
            "nodes" => {
                let ids = args["ids"]
                    .as_array()
                    .filter(|a| !a.is_empty() && a.len() <= 12)
                    .ok_or("请选择 1 至 12 个设计节点")?;
                let ids = ids.iter().map(node_id).collect::<Result<Vec<_>, _>>()?;
                let mut query = vec![("ids", ids.join(","))];
                if let Some(version) = args["version"].as_str() {
                    query.push(("version", version.into()));
                }
                client.get(&format!("v1/files/{key}/nodes"), &query).await
            }
            "render" => {
                let node = node_id(&args["nodeId"])?;
                let format = args["format"].as_str().unwrap_or("png");
                if !["png", "svg"].contains(&format) {
                    return Err("仅支持 PNG 或 SVG 导出".into());
                }
                if let Some(version) = args["version"].as_str() {
                    let result = client.renders(key, &[node], format, Some(version)).await?;
                    result["images"].get(node).cloned().ok_or_else(|| {
                        result["errors"][node]
                            .as_str()
                            .unwrap_or("预览无法生成")
                            .into()
                    })
                } else {
                    client.render(key, node, format).await
                }
            }
            "renders" => {
                let ids = args["ids"]
                    .as_array()
                    .filter(|ids| !ids.is_empty() && ids.len() <= 12)
                    .ok_or("请选择 1 至 12 个设计节点")?;
                let ids = ids.iter().map(node_id).collect::<Result<Vec<_>, _>>()?;
                let format = args["format"].as_str().unwrap_or("png");
                if !["png", "svg"].contains(&format) {
                    return Err("仅支持 PNG 或 SVG 导出".into());
                }
                client
                    .renders(key, &ids, format, args["version"].as_str())
                    .await
            }
            _ => Err("不支持的 Figma 操作".into()),
        }
    })
    .await
}

#[tauri::command]
pub async fn plugin_figma(
    state: State<'_, Hub>,
    plugin_id: String,
    action: String,
    args: Value,
) -> Result<Value, String> {
    plugin_api::authorize(&state, &plugin_id, "figma.read")?;
    let root = state.file.parent().ok_or("应用目录不存在")?;
    let result = dispatch(root, &plugin_id, &action, &args).await?;
    plugin_api::authorize(&state, &plugin_id, "figma.read")?;
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn real_http_transport_handles_auth_nodes_limits_and_redirects() {
        use axum::{
            extract::OriginalUri,
            http::{HeaderMap, StatusCode},
            response::IntoResponse,
            routing::get,
            Router,
        };
        async fn handler(
            OriginalUri(uri): OriginalUri,
            headers: HeaderMap,
        ) -> axum::response::Response {
            assert_eq!(headers.get("x-figma-token").unwrap(), "synthetic-token");
            match uri.path() {
                "/v1/me" => axum::Json(json!({"handle":"设计师"})).into_response(),
                "/v1/files/abcde/nodes" => {
                    assert_eq!(uri.query(), Some("ids=1%3A2"));
                    axum::Json(json!({"nodes":{"1:2":{"document":{"id":"1:2","name":"卡片"}}}}))
                        .into_response()
                }
                "/limited" => (
                    StatusCode::TOO_MANY_REQUESTS,
                    [("retry-after", "180")],
                    "synthetic-token",
                )
                    .into_response(),
                "/denied" => (StatusCode::FORBIDDEN, "synthetic-token").into_response(),
                "/redirect" => {
                    (StatusCode::FOUND, [("location", "/must-not-follow")], "").into_response()
                }
                "/large" => "x".repeat(2048).into_response(),
                "/v1/images/abcde" => {
                    axum::Json(json!({"images":{"1:2":"https://evil.test/token"}})).into_response()
                }
                _ => panic!("unexpected request {uri}"),
            }
        }
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = Url::parse(&format!("http://{}/", listener.local_addr().unwrap())).unwrap();
        let server = tokio::spawn(async move {
            axum::serve(listener, Router::new().fallback(get(handler)))
                .await
                .unwrap()
        });
        let mut client = FigmaClient::new("synthetic-token").unwrap();
        client.origin = origin;
        client.client = Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap();
        assert_eq!(client.get("v1/me", &[]).await.unwrap()["handle"], "设计师");
        assert_eq!(
            client
                .get("v1/files/abcde/nodes", &[("ids", "1:2".into())])
                .await
                .unwrap()["nodes"]["1:2"]["document"]["name"],
            "卡片"
        );
        let limited = client.get("limited", &[]).await.unwrap_err();
        assert!(matches!(limited, FetchError::Limited { seconds: 180, .. }));
        let limited = limited.to_string();
        assert!(!limited.contains("synthetic-token"));
        let denied = client.get("denied", &[]).await.unwrap_err().to_string();
        assert!(denied.contains("权限"));
        assert!(!denied.contains("synthetic-token"));
        assert!(client
            .get("redirect", &[])
            .await
            .unwrap_err()
            .to_string()
            .contains("302"));
        let response = client
            .client
            .get(client.origin.join("large").unwrap())
            .header("x-figma-token", "synthetic-token")
            .send()
            .await
            .unwrap();
        assert!(FigmaClient::body(response, 1024)
            .await
            .unwrap_err()
            .to_string()
            .contains("过大"));
        assert!(client
            .render("abcde", "1:2", "png")
            .await
            .unwrap_err()
            .to_string()
            .contains("来源"));
        server.abort();
    }
    #[test]
    fn endpoints_and_images_are_scoped() {
        for key in ["../secret", "http://localhost", "a?b", "a/b", ""] {
            assert!(file_key(&json!({"fileKey":key})).is_err());
        }
        assert!(file_key(&json!({"fileKey":"LumoFixtureDesignFile01"})).is_ok());
        assert!(node_id(&json!("I12:34;56:78")).is_ok());
        assert!(node_id(&json!("12/34")).is_err());
        for url in [
            "http://s3-alpha.figma.com/a",
            "https://localhost/a",
            "https://figma.com.evil.test/a",
            "https://figma-alpha-api.s3.evil.test/a",
            "https://user@figma.com/a",
            "https://figma.com:8000/a",
        ] {
            assert!(!image_url_allowed(&Url::parse(url).unwrap()), "{url}");
        }
        for url in [
            "https://figma-alpha-api.s3.us-west-2.amazonaws.com/images/a",
            "https://s3-alpha-sig.figma.com/a?sig=x",
        ] {
            assert!(image_url_allowed(&Url::parse(url).unwrap()));
        }
    }
    #[tokio::test]
    async fn stored_connections_do_not_return_credentials_and_are_isolated() {
        let root = std::env::temp_dir().join(format!("lumo-figma-{}", uuid::Uuid::new_v4()));
        credentials::write(
            &root,
            &credential_id("test.figma"),
            Some(&json!({"token":"secret-token","name":"设计师"}).to_string()),
        )
        .unwrap();
        let result = dispatch(&root, "test.figma", "status", &json!({}))
            .await
            .unwrap();
        assert_eq!(result, json!({"connected":true,"name":"设计师"}));
        assert!(!result.to_string().contains("secret-token"));
        assert_eq!(
            dispatch(&root, "other", "status", &json!({}))
                .await
                .unwrap()["connected"],
            false
        );
        dispatch(&root, "test.figma", "disconnect", &json!({}))
            .await
            .unwrap();
        assert!(
            dispatch(&root, "test.figma", "file", &json!({"fileKey":"a"}))
                .await
                .unwrap_err()
                .to_string()
                .contains("连接")
        );
        std::fs::remove_dir_all(root).unwrap();
    }
}
