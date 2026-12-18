//! Isolated, read-only web previews. Each viewer owns a loopback listener and an
//! unguessable URL; closing the viewer revokes the listener and its workspace grant.
use axum::{
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::get,
    Router,
};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{Arc, Mutex},
};

#[derive(Default)]
pub struct Previews(Mutex<HashMap<String, tokio::task::JoinHandle<()>>>);
impl Drop for Previews {
    fn drop(&mut self) {
        for (_, task) in self.0.get_mut().unwrap().drain() {
            task.abort();
        }
    }
}
#[derive(Clone)]
struct Site {
    root: PathBuf,
    file: PathBuf,
    content: String,
    token: String,
    origin: String,
}
impl Previews {
    /// Transferred HTML has no grant to read files on the viewing computer.
    pub async fn open_document(&self, content: String) -> Result<Value, String> {
        if content.len() > 20 * 1024 * 1024 {
            return Err("HTML 展开后的资源超过 20 MB，无法预览".into());
        }
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.map_err(|error| error.to_string())?;
        let origin = format!("http://{}", listener.local_addr().map_err(|error| error.to_string())?);
        let token = uuid::Uuid::new_v4().simple().to_string();
        let path = format!("/{token}/index.html");
        let router = Router::new().route(&path, get(move || async move {
            (
                [
                    ("content-type", "text/html; charset=utf-8"),
                    ("content-security-policy", "default-src 'none'; script-src https: data: blob: 'unsafe-inline' 'unsafe-eval'; style-src https: data: 'unsafe-inline'; img-src https: data: blob:; font-src https: data:; media-src https: data: blob:; connect-src https: data:; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"),
                    ("cache-control", "no-store"),
                    ("x-content-type-options", "nosniff"),
                    ("referrer-policy", "no-referrer"),
                ],
                content,
            )
        }));
        let task = tokio::spawn(async move { let _ = axum::serve(listener, router).await; });
        let mut entries = self.0.lock().unwrap();
        if entries.len() >= 16 {
            if let Some(id) = entries.keys().next().cloned() {
                if let Some(old) = entries.remove(&id) { old.abort(); }
            }
        }
        entries.insert(token.clone(), task);
        Ok(json!({"id":token,"url":format!("{origin}{path}")}))
    }

    pub async fn open(&self, cwd: &str, path: &str, content: String) -> Result<Value, String> {
        if content.len() > 4 * 1024 * 1024 {
            return Err("HTML 文件超过 4 MB，无法预览".into());
        }
        let file = crate::file_access::preview_path(cwd, path)?;
        if let Some(project) = vite_project(&file, &content) {
            return self.open_vite(project, &file).await;
        }
        let root = std::fs::canonicalize(cwd).ok().filter(|root|file.starts_with(root))
            .unwrap_or_else(||file.parent().unwrap().to_path_buf());
        if !matches!(
            file.extension().and_then(|s| s.to_str()),
            Some("html" | "htm")
        ) {
            return Err("请选择 HTML 文件".into());
        }
        let relative = file
            .strip_prefix(&root)
            .map_err(|_| "文件不在工作区内")?
            .to_string_lossy()
            .replace('\\', "/");
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .map_err(|e| e.to_string())?;
        let origin = format!(
            "http://{}",
            listener.local_addr().map_err(|e| e.to_string())?
        );
        let token = uuid::Uuid::new_v4().simple().to_string();
        let mut url = reqwest::Url::parse(&origin).map_err(|e| e.to_string())?;
        url.set_path(&format!("/{token}/{relative}"));
        let site = Site {
            root,
            file,
            content,
            token: token.clone(),
            origin,
        };
        let router = Router::new()
            .route("/{token}/{*path}", get(serve))
            .with_state(Arc::new(site));
        let task = tokio::spawn(async move {
            let _ = axum::serve(listener, router).await;
        });
        let mut entries = self.0.lock().unwrap();
        // A viewer normally revokes its lease on unmount; bound abandoned leases too.
        if entries.len() >= 16 {
            if let Some(id) = entries.keys().next().cloned() {
                if let Some(old) = entries.remove(&id) {
                    old.abort();
                }
            }
        }
        entries.insert(token.clone(), task);
        Ok(json!({"id":token,"url":url.as_str()}))
    }
    pub async fn open_media(&self, cwd: &str, path: &str) -> Result<Value, String> {
        let file = crate::file_access::preview_path(cwd, path)?;
        self.stream_media(file, false).await
    }
    pub async fn stream_media(&self, file: PathBuf, image_only: bool) -> Result<Value, String> {
        let mime = match file.extension().and_then(|ext| ext.to_str()).unwrap_or("").to_ascii_lowercase().as_str() {
            "pdf" => "application/pdf",
            "jpg" | "jpeg" => "image/jpeg",
            "png" => "image/png",
            "webp" => "image/webp",
            "gif" => "image/gif",
            "avif" => "image/avif",
            "bmp" => "image/bmp",
            "mp4" => "video/mp4",
            "mov" => "video/quicktime",
            "webm" => "video/webm",
            "mp3" => "audio/mpeg",
            "m4a" => "audio/mp4",
            "ogg" => "audio/ogg",
            "wav" => "audio/wav",
            _ => return Err("此格式不支持流式预览".into()),
        };
        if image_only && !mime.starts_with("image/") {
            return Err("请选择图片附件".into());
        }
        if !tokio::fs::metadata(&file).await.map_err(|e| e.to_string())?.is_file() {
            return Err("请选择文件".into());
        }
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.map_err(|e| e.to_string())?;
        let origin = format!("http://{}", listener.local_addr().map_err(|e| e.to_string())?);
        let id = uuid::Uuid::new_v4().simple().to_string();
        let route = format!("/{id}");
        let router = Router::new().route(&route, get(media_response)).with_state((file, mime));
        let task = tokio::spawn(async move { let _ = axum::serve(listener, router).await; });
        let mut entries = self.0.lock().unwrap();
        if entries.len() >= 16 {
            if let Some(key) = entries.keys().next().cloned() {
                if let Some(old) = entries.remove(&key) { old.abort(); }
            }
        }
        entries.insert(id.clone(), task);
        Ok(json!({"id":id,"url":format!("{origin}{route}")}))
    }
    async fn open_vite(&self, project: PathBuf, file: &std::path::Path) -> Result<Value, String> {
        // Run the installed Vite CLI directly: no shell, package scripts, install,
        // or project mutation. The child belongs to this preview lease.
        let cli = project.ancestors().map(|p| p.join("node_modules/vite/bin/vite.js"))
            .find(|p| p.is_file()).ok_or("此源码页面需要 Vite；请先在项目中安装依赖后重试")?;
        let listener = std::net::TcpListener::bind("127.0.0.1:0").map_err(|e|e.to_string())?;
        let port = listener.local_addr().map_err(|e|e.to_string())?.port();
        drop(listener);
        let token = uuid::Uuid::new_v4().simple().to_string();
        let base = format!("/{token}/");
        let mut child = tokio::process::Command::new("node")
            .arg(cli).arg(&project).args(["--host", "127.0.0.1", "--port", &port.to_string(), "--strictPort", "--base", &base])
            .current_dir(&project).stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null())
            .kill_on_drop(true).spawn().map_err(|e|format!("无法启动源码预览，请检查 Node.js：{e}"))?;
        let relative = file.strip_prefix(&project).map_err(|e|e.to_string())?.to_string_lossy();
        let mut url = reqwest::Url::parse(&format!("http://127.0.0.1:{port}")).map_err(|e|e.to_string())?;
        url.set_path(&format!("{base}{relative}"));
        // The preview is loopback-only; probing it through an environment proxy can never reach this child.
        let client = reqwest::Client::builder().no_proxy().timeout(std::time::Duration::from_secs(1)).build().map_err(|e|e.to_string())?;
        let mut ready = false;
        let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(15);
        while tokio::time::Instant::now() < deadline {
            if let Some(status) = child.try_wait().map_err(|e|e.to_string())? {
                return Err(format!("Vite 源码预览启动失败（{status}），请检查项目依赖与 vite.config"));
            }
            if let Ok(response) = client.get(url.clone()).send().await {
                if response.status().is_success() { ready = true; break; }
                if response.status().is_server_error() {
                    return Err("源码页面编译失败，请检查项目依赖与 vite.config 后重试".into());
                }
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
        if !ready { return Err("源码预览服务启动超时，请检查项目依赖后重试".into()); }
        let task = tokio::spawn(async move { let _ = child.wait().await; });
        let mut entries = self.0.lock().unwrap();
        if entries.len() >= 16 {
            if let Some(id) = entries.keys().next().cloned() {
                if let Some(old) = entries.remove(&id) { old.abort(); }
            }
        }
        entries.insert(token.clone(), task);
        Ok(json!({"id":token,"url":url.as_str()}))
    }
    pub fn close(&self, id: &str) {
        if let Some(task) = self.0.lock().unwrap().remove(id) {
            task.abort();
        }
    }
}
fn media_range(header: &str, size: u64) -> Option<(u64, u64)> {
    if size == 0 { return None; }
    let (start, end) = header.strip_prefix("bytes=")?.split_once('-')?;
    if start.is_empty() {
        let length = end.parse::<u64>().ok()?.min(size);
        return (length > 0).then_some((size - length, size - 1));
    }
    let start = start.parse::<u64>().ok()?;
    let end = if end.is_empty() { size - 1 } else { end.parse::<u64>().ok()?.min(size - 1) };
    (start <= end).then_some((start, end))
}

async fn media_response(State((path, mime)): State<(PathBuf, &'static str)>, headers: HeaderMap) -> Response {
    use axum::{body::{Body, Bytes}, http::header};
    use tokio::io::{AsyncReadExt, AsyncSeekExt, SeekFrom};
    if tokio::fs::canonicalize(&path).await.ok().as_ref() != Some(&path) {
        return StatusCode::NOT_FOUND.into_response();
    }
    let Ok(mut file) = tokio::fs::File::open(path).await else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let Ok(metadata) = file.metadata().await else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let size = metadata.len();
    let mut response = Response::builder()
        .header(header::CONTENT_TYPE, mime)
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CACHE_CONTROL, "no-store")
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header(header::CONTENT_SECURITY_POLICY, "default-src 'none'; sandbox")
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(header::ACCESS_CONTROL_EXPOSE_HEADERS, "Accept-Ranges, Content-Length, Content-Range");
    let (start, count) = if let Some(range) = headers.get(header::RANGE) {
        let Some((start, end)) = range.to_str().ok().and_then(|value| media_range(value, size)) else {
            return response.status(StatusCode::RANGE_NOT_SATISFIABLE)
                .header(header::CONTENT_RANGE, format!("bytes */{size}"))
                .body(Body::empty()).unwrap();
        };
        response = response.status(StatusCode::PARTIAL_CONTENT)
            .header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{size}"));
        (start, end - start + 1)
    } else { (0, size) };
    if file.seek(SeekFrom::Start(start)).await.is_err() {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    }
    let stream = futures_util::stream::try_unfold(file.take(count), |mut file| async {
        let mut buffer = vec![0; 64 * 1024];
        let read = file.read(&mut buffer).await?;
        buffer.truncate(read);
        Ok::<_, std::io::Error>((read > 0).then_some((Bytes::from(buffer), file)))
    });
    response.header(header::CONTENT_LENGTH, count)
        .body(Body::from_stream(stream)).unwrap()
}

// Source HTML is a program entry, not a compiled static site. Keep arbitrary
// standalone HTML on the isolated read-only server, even inside a repository.
fn vite_project(file: &std::path::Path, content: &str) -> Option<PathBuf> {
    if !content.contains("type=\"module\"") && !content.contains("type='module'") { return None; }
    let parent = file.parent()?;
    let package: Value = serde_json::from_slice(&std::fs::read(parent.join("package.json")).ok()?).ok()?;
    let vite = package.get("devDependencies").and_then(|d|d.get("vite"))
        .or_else(||package.get("dependencies").and_then(|d|d.get("vite")));
    if vite.is_none() { return None; }
    // Compiled output uses /assets; only source entries need transformation.
    if !(content.contains("/src/") || content.contains(".jsx") || content.contains(".tsx") || content.contains(".ts\"")) { return None; }
    Some(parent.to_path_buf())
}
fn mime(path: &std::path::Path) -> Option<&'static str> {
    Some(
        match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
            "html" | "htm" => "text/html; charset=utf-8",
            "css" => "text/css; charset=utf-8",
            "js" | "mjs" => "text/javascript; charset=utf-8",
            "json" => "application/json",
            "svg" => "image/svg+xml",
            "png" => "image/png",
            "jpg" | "jpeg" => "image/jpeg",
            "gif" => "image/gif",
            "webp" => "image/webp",
            "avif" => "image/avif",
            "ico" => "image/x-icon",
            "woff" => "font/woff",
            "woff2" => "font/woff2",
            "ttf" => "font/ttf",
            "otf" => "font/otf",
            "mp4" => "video/mp4",
            "webm" => "video/webm",
            "mp3" => "audio/mpeg",
            "wav" => "audio/wav",
            _ => return None,
        },
    )
}
async fn serve(
    State(site): State<Arc<Site>>,
    Path((token, path)): Path<(String, String)>,
    headers: HeaderMap,
) -> Response {
    let host = site.origin.trim_start_matches("http://");
    if token != site.token || headers.get("host").and_then(|v| v.to_str().ok()) != Some(host) {
        return StatusCode::NOT_FOUND.into_response();
    }
    if path
        .split(['/', '\\'])
        .any(|p| (p.starts_with('.') && p != ".lumo") || p.contains(':'))
    {
        return StatusCode::NOT_FOUND.into_response();
    }
    let root = site.root.clone();
    let result = tokio::task::spawn_blocking(move || {
        let file = crate::storage::within(root.to_str().ok_or("目录无效")?, &path)?;
        let mime = mime(&file).ok_or("此文件不是网页资源")?;
        if !file.is_file()
            || std::fs::metadata(&file).map_err(|e| e.to_string())?.len() > 50 * 1024 * 1024
        {
            return Err("资源不可读或过大".into());
        }
        Ok::<_, String>((file, mime))
    })
    .await;
    let Ok(Ok((file, mime))) = result else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let data = if file == site.file {
        site.content.as_bytes().to_vec()
    } else {
        match tokio::fs::read(file).await {
            Ok(v) => v,
            Err(_) => return StatusCode::NOT_FOUND.into_response(),
        }
    };
    // Preserve normal document-relative resolution, and scope root-relative
    // literals in HTML/CSS/modules to this preview's capability URL as well.
    let data = if mime.starts_with("text/") {
        match String::from_utf8(data) {
            Ok(text) => {
                rooted_resources(&text, &format!("{}/{}", site.origin, site.token)).into_bytes()
            }
            Err(_) => return StatusCode::UNPROCESSABLE_ENTITY.into_response(),
        }
    } else {
        data
    };
    let csp=format!("default-src 'none'; script-src {} https: 'unsafe-inline' 'unsafe-eval' blob:; style-src {} https: 'unsafe-inline'; img-src {} https: data: blob:; font-src {} https: data:; media-src {} https: data: blob:; connect-src {} https:; base-uri {}; object-src 'none'; frame-src 'none'; form-action 'none'",site.origin,site.origin,site.origin,site.origin,site.origin,site.origin,site.origin);
    (
        [
            ("content-type", mime),
            ("content-security-policy", csp.as_str()),
            ("cache-control", "no-store"),
            ("x-content-type-options", "nosniff"),
            ("referrer-policy", "no-referrer"),
            ("access-control-allow-origin", "null"),
        ],
        data,
    )
        .into_response()
}

fn rooted_resources(text: &str, base: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for (i, ch) in text.char_indices() {
        out.push(ch);
        if matches!(ch, '\'' | '"' | '`' | '(')
            && text.as_bytes().get(i + 1) == Some(&b'/')
            && text.as_bytes().get(i + 2) != Some(&b'/')
        {
            // Parentheses occur in CSS url(); other quoted literals include
            // HTML attributes, CSS imports and ES module/fetch resource paths.
            let prefix = text[..i].trim_end();
            let resource = if ch == '(' {
                prefix.ends_with("url")
            } else {
                let attribute = prefix.strip_suffix('=').is_some_and(|before| {
                    matches!(
                        before
                            .trim_end()
                            .rsplit(|c: char| !c.is_ascii_alphanumeric())
                            .next()
                            .unwrap_or("")
                            .to_ascii_lowercase()
                            .as_str(),
                        "src" | "href" | "poster" | "data"
                    )
                });
                attribute
                    || ["url(", "@import", "from", "import(", "fetch(", "URL("]
                        .iter()
                        .any(|end| prefix.ends_with(end))
            };
            if resource {
                out.push_str(base);
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn transferred_html_has_an_isolated_document_and_no_local_file_routes() {
        let previews = Previews::default();
        let lease = previews.open_document("<h1>remote</h1>".into()).await.unwrap();
        let url = lease["url"].as_str().unwrap();
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let response = client.get(url).send().await.unwrap();
        assert!(response.status().is_success());
        assert!(response.headers()["content-security-policy"].to_str().unwrap().contains("script-src https: data:"));
        assert_eq!(response.text().await.unwrap(), "<h1>remote</h1>");
        assert_eq!(client.get(url.replace("index.html", "Cargo.toml")).send().await.unwrap().status(), StatusCode::NOT_FOUND);
        previews.close(lease["id"].as_str().unwrap());
        assert!(previews.0.lock().unwrap().is_empty());
    }
    #[tokio::test]
    async fn vite_compile_errors_fail_promptly_instead_of_leaving_the_viewer_loading() {
        let root=std::env::temp_dir().join(format!("lumo-vite-error-{}",uuid::Uuid::new_v4()));
        let cli=root.join("node_modules/vite/bin/vite.js");
        std::fs::create_dir_all(cli.parent().unwrap()).unwrap();
        std::fs::write(&cli,"const http=require('node:http');http.createServer((req,res)=>{res.writeHead(500);res.end('compile failed')}).listen(Number(process.argv[process.argv.indexOf('--port')+1]),'127.0.0.1');").unwrap();
        let file=root.join("index.html");std::fs::write(&file,"<html></html>").unwrap();
        let previews=Previews::default();
        let result=tokio::time::timeout(std::time::Duration::from_secs(3),previews.open_vite(root.clone(),&file)).await.expect("HTTP 500 must fail without waiting for the startup deadline");
        assert!(result.unwrap_err().contains("编译失败"));
        assert!(previews.0.lock().unwrap().is_empty());
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn root_paths_keep_relative_and_external_resources_intact() {
        let src = r#"<link href="/assets/site.css"><script src="./app.js"></script><img src="https://example.com/a"><img src="//example.com/b"><style>x{background:url(/images/a.svg)} y{background:url('../b.png')}</style><script>import('/app.js');fetch('/data.json')</script>"#;
        let result = rooted_resources(src, "http://127.0.0.1:123/cap");
        assert!(result.contains("href=\"http://127.0.0.1:123/cap/assets/site.css\""));
        assert!(result.contains("src=\"./app.js\""));
        assert!(result.contains("url(http://127.0.0.1:123/cap/images/a.svg)"));
        assert!(result.contains("url('../b.png')"));
        assert!(result.contains("src=\"//example.com/b\""));
        assert!(result.contains("fetch('http://127.0.0.1:123/cap/data.json')"));
        assert_eq!(
            rooted_resources(
                "const separator='/'; parts.join('/'); const route='/home';",
                "http://local/cap"
            ),
            "const separator='/'; parts.join('/'); const route='/home';"
        );
    }
    #[tokio::test]
    async fn large_media_is_served_in_ranges_with_a_single_file_lease() {
        use std::io::{Seek, SeekFrom, Write};
        let root = std::env::temp_dir().join(format!("lumo-range-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let mut file = std::fs::File::create(root.join("large.pdf")).unwrap();
        file.seek(SeekFrom::Start(56 * 1024 * 1024)).unwrap();
        file.write_all(b"tail").unwrap();
        let previews = Previews::default();
        let lease = previews.open_media(root.to_str().unwrap(), "large.pdf").await.unwrap();
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let url = lease["url"].as_str().unwrap();
        let response = client.get(url).header("Range", "bytes=-4").send().await.unwrap();
        assert_eq!(response.status(), 206);
        assert_eq!(response.headers()["content-type"], "application/pdf");
        assert_eq!(response.bytes().await.unwrap().as_ref(), b"tail");
        assert_eq!(client.get(format!("{url}/other")).send().await.unwrap().status(), 404);
        assert_eq!(client.get(url).header("Range", "bytes=9999999999-").send().await.unwrap().status(), 416);
        previews.close(lease["id"].as_str().unwrap());
        std::fs::remove_dir_all(root).unwrap();
    }
    #[tokio::test]
    async fn session_artifacts_in_hidden_lumo_directory_are_previewable() {
        let root = std::env::temp_dir().join(format!("lumo-hidden-preview-{}",uuid::Uuid::new_v4()));
        let dir = root.join(".lumo/sessions/example/artifacts");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("index.html"), "<h1>artifact</h1>").unwrap();
        std::fs::write(dir.join("style.css"), "body{color:red}").unwrap();
        let previews = Previews::default();
        let lease = previews.open(root.to_str().unwrap(), ".lumo/sessions/example/artifacts/index.html", "<h1>artifact</h1>".into()).await.unwrap();
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let url = lease["url"].as_str().unwrap();
        assert_eq!(client.get(url).send().await.unwrap().status(), 200);
        assert_eq!(client.get(url.replace("index.html", "style.css")).send().await.unwrap().status(), 200);
        assert_eq!(client.get(url.replace("index.html", ".env")).send().await.unwrap().status(), 404);
        previews.close(lease["id"].as_str().unwrap());
        std::fs::remove_dir_all(root).unwrap();
    }
    #[tokio::test]
    async fn external_html_preview_uses_its_directory_without_a_workspace() {
        let root=std::env::temp_dir().join(format!("lumo-external-html-{}",uuid::Uuid::new_v4()));
        std::fs::create_dir_all(root.join("workspace")).unwrap();
        std::fs::create_dir_all(root.join("external")).unwrap();
        let html=root.join("external/index.html");std::fs::write(&html,"<h1>external</h1>").unwrap();
        std::fs::write(root.join("external/site.css"),"body{color:red}").unwrap();
        let previews=Previews::default();let client=reqwest::Client::builder().no_proxy().build().unwrap();
        for cwd in ["".to_owned(),root.join("workspace").to_string_lossy().into_owned()] {
            let lease=previews.open(&cwd,html.to_str().unwrap(),"<h1>external</h1>".into()).await.unwrap();
            let url=lease["url"].as_str().unwrap();
            assert_eq!(client.get(url).send().await.unwrap().status(),200);
            assert_eq!(client.get(url.replace("index.html","site.css")).send().await.unwrap().status(),200);
            previews.close(lease["id"].as_str().unwrap());
        }
        std::fs::remove_dir_all(root).unwrap();
    }
    #[tokio::test]
    async fn preview_loads_resources_limits_workspace_and_revokes_on_close() {
        let root = std::env::temp_dir().join(format!("lumo-preview-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(root.join("assets")).unwrap();
        std::fs::write(root.join("index.html"), "disk content").unwrap();
        std::fs::write(root.join("assets/site.css"), "body{color:rgb(12,34,56)}").unwrap();
        std::fs::write(root.join(".env"), "private").unwrap();
        std::fs::write(root.join("private.txt"), "private").unwrap();
        let previews = Previews::default();
        let lease = previews
            .open(
                root.to_str().unwrap(),
                "index.html",
                "<link rel=\"stylesheet\" href=\"/assets/site.css\"><h1>unsaved</h1>".into(),
            )
            .await
            .unwrap();
        let url = lease["url"].as_str().unwrap();
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let html = client.get(url).send().await.unwrap();
        assert_eq!(html.status(), 200, "preview document: {url}");
        assert!(html.headers()["content-security-policy"]
            .to_str()
            .unwrap()
            .contains("https:"));
        let text = html.text().await.unwrap();
        assert!(text.contains("unsaved"));
        let base = url.trim_end_matches("index.html");
        assert!(text.contains(&format!("{base}assets/site.css")));
        let css = client
            .get(format!("{base}assets/site.css"))
            .send()
            .await
            .unwrap();
        assert_eq!(css.status(), 200);
        assert!(css.text().await.unwrap().contains("rgb(12,34,56)"));
        for path in [".env", "private.txt", "%2e%2e/Cargo.toml", "%2fetc/passwd"] {
            assert_eq!(
                client
                    .get(format!("{base}{path}"))
                    .send()
                    .await
                    .unwrap()
                    .status(),
                404
            );
        }
        let parsed = reqwest::Url::parse(url).unwrap();
        assert_eq!(
            client
                .get(format!(
                    "{}://{}/assets/site.css",
                    parsed.scheme(),
                    parsed.authority()
                ))
                .send()
                .await
                .unwrap()
                .status(),
            404
        );
        assert_eq!(
            client
                .get(url)
                .header("Host", "attacker.example")
                .send()
                .await
                .unwrap()
                .status(),
            404
        );
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink("/etc/hosts", root.join("assets/escape.css")).unwrap();
            assert_eq!(
                client
                    .get(format!("{base}assets/escape.css"))
                    .send()
                    .await
                    .unwrap()
                    .status(),
                404
            );
        }
        previews.close(lease["id"].as_str().unwrap());
        tokio::task::yield_now().await;
        assert!(client.get(url).send().await.is_err());
        let _ = std::fs::remove_dir_all(root);
    }
}
