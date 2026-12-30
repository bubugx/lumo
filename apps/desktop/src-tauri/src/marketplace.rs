use crate::{
    installations::{Begin, Context, Phase, Target, TargetKind},
    storage, Hub,
};
use base64::Engine;
use futures_util::StreamExt;
use serde_json::{json, Value};
use sha2::{Digest, Sha512};
use std::{
    fs,
    path::{Component, Path},
};
use tauri::State;
fn server_url(server: &str) -> Result<reqwest::Url, String> {
    let url = reqwest::Url::parse(server).map_err(|_| "服务地址无效")?;
    if url.scheme() != "https"
        && !(url.scheme() == "http"
            && matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]")))
    {
        return Err("服务需要 HTTPS，本机开发可用 HTTP".into());
    }
    if !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("服务地址格式不正确".into());
    }
    Ok(url)
}
fn client(url: &reqwest::Url) -> Result<reqwest::Client, String> {
    crate::network::builder(url)
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(std::time::Duration::from_secs(15))
        .timeout(std::time::Duration::from_secs(60))
        .build()
        .map_err(|e| e.to_string())
}
fn package_url_allowed(url: &reqwest::Url) -> bool {
    url.scheme() == "https"
        && url.host_str() == Some("registry.npmjs.org")
        && url.port_or_known_default() == Some(443)
        && url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none()
        && url.fragment().is_none()
}
#[cfg(test)]
mod official_url_tests {
    use super::*;
    #[test]
    fn all_downloads_require_npm() {
        let allowed = |url: &str| package_url_allowed(&reqwest::Url::parse(url).unwrap());
        assert!(allowed(
            "https://registry.npmjs.org/@lumo/knowledge/-/knowledge.tgz"
        ));
        assert!(!allowed(
            "https://lumo.example/plugins/knowledge-0.1.1-abc.tgz"
        ));
        for url in [
            "https://other.example/plugins/knowledge.tgz",
            "https://lumo.example:8443/plugins/knowledge.tgz",
            "https://lumo.example/uploads/knowledge.tgz",
            "https://lumo.example/plugins/nested/knowledge.tgz",
            "https://lumo.example/plugins/knowledge.tgz?token=x",
            "https://user@lumo.example/plugins/knowledge.tgz",
            "http://lumo.example/plugins/knowledge.tgz",
        ] {
            assert!(!allowed(url), "{url}");
        }
        assert!(!allowed("https://lumo.example/plugins/knowledge.tgz"));
    }
    #[test]
    fn supported_permissions_install_without_grants_and_unknown_capabilities_request_an_update() {
        assert!(storage::validate_plugin_compatibility(&json!({"permissions":["deploy.read","deploy.manage","storage"]})).is_ok());
        let error=storage::validate_plugin_compatibility(&json!({"permissions":["future.capability"]})).unwrap_err();
        assert!(error.contains("应用更新"));
        assert!(error.contains("不是系统权限"));
        assert!(storage::validate_plugin_compatibility(&json!({"permissions":[42]})).is_err());
        assert!(storage::validate_plugin_compatibility(&json!({"minimumClientVersion":"99.0.0","permissions":["storage"]})).unwrap_err().contains("99.0.0"));
        assert!(storage::validate_plugin_compatibility(&json!({"minimumClientVersion":"0.1.30","permissions":["deploy.read"]})).is_ok());
    }
    #[test]
    fn changing_version_or_permissions_requires_a_new_review() {
        let manifest = json!({"id":"test.plugin","permissions":["storage"]});
        let release = json!({"version":"1.0.0","manifest":manifest});
        assert!(validate_reviewed_release(&release, "1.0.0", &manifest).is_ok());
        assert!(validate_reviewed_release(&release, "2.0.0", &manifest).is_err());
        assert!(validate_reviewed_release(
            &release,
            "1.0.0",
            &json!({"id":"test.plugin","permissions":["storage","workspace.read"]})
        )
        .is_err());
    }
    #[tokio::test]
    async fn cancellation_drops_pending_network_work_without_activating_installation() {
        let root =
            std::env::temp_dir().join(format!("lumo-install-cancel-{}", uuid::Uuid::new_v4()));
        let manager = crate::installations::Installations::open(&root).unwrap();
        let id = uuid::Uuid::new_v4().to_string();
        let Begin::New(lease) = manager
            .begin(
                &id,
                Target {
                    kind: TargetKind::Plugin,
                    id: "cancel.test".into(),
                },
                &json!({}),
            )
            .unwrap()
        else {
            panic!("unexpected existing task")
        };
        let context = lease.context();
        context.advance(Phase::Downloading, "下载中").unwrap();
        manager.cancel(&id).unwrap();
        let result: Result<Value, String> =
            cancellable(Some(&context), std::future::pending()).await;
        assert!(result.is_err());
        assert_eq!(
            lease.finish(result.map(|_| ())).unwrap().phase,
            Phase::Cancelled
        );
        std::fs::remove_dir_all(root).unwrap();
    }
}
async fn get(server: &str, route: &str) -> Result<Value, String> {
    let base = server_url(server)?;
    let url = base.join(route).map_err(|e| e.to_string())?;
    let response = client(&url)?
        .get(url)
        .send()
        .await
        .map_err(|e| format!("无法连接插件服务：{}", crate::network::request_error(&e)))?;
    if !response.status().is_success() {
        return Err(format!("插件服务返回 {}", response.status()));
    }
    let mut stream = response.bytes_stream();
    let mut bytes = Vec::new();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| e.to_string())?;
        if bytes.len() + chunk.len() > 2 * 1024 * 1024 {
            return Err("插件索引过大".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).map_err(|e| e.to_string())
}
#[tauri::command]
pub async fn model_recommendations(server: String) -> Result<Value, String> {
    get(&server, "/v1/recommendations?placement=model").await
}

#[tauri::command]
pub async fn report_sponsor_click(
    view: tauri::Webview,
    server: String,
    entry_id: u64,
    action: String,
    visitor_id: String,
    event_id: String,
) -> Result<(), String> {
    if view.label() != "main"
        || !matches!(action.as_str(), "setup" | "website" | "docs")
        || !(20..=80).contains(&visitor_id.len())
        || !visitor_id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
        || uuid::Uuid::parse_str(&event_id).is_err()
    {
        return Err("赞助点击统计参数无效".into());
    }
    let url = server_url(&server)?
        .join("/v1/sponsors/clicks")
        .map_err(|e| e.to_string())?;
    let response = client(&url)?
        .post(url)
        .timeout(std::time::Duration::from_secs(5))
        .json(&json!({
            "source": "desktop",
            "action": action,
            "entryId": entry_id,
            "visitorId": visitor_id,
            "eventId": event_id,
        }))
        .send()
        .await
        .map_err(|e| crate::network::request_error(&e))?;
    if !response.status().is_success() {
        return Err(format!("赞助点击统计返回 {}", response.status()));
    }
    Ok(())
}

#[tauri::command]
pub async fn marketplace_catalog(server: String) -> Result<Value, String> {
    get(&server, "/v1/plugins").await
}
#[tauri::command]
pub async fn marketplace_install(
    state: State<'_, Hub>,
    server: String,
    id: String,
    task_id: Option<String>,
    expected_version: String,
    expected_manifest: Value,
) -> Result<Value, String> {
    let root = state.file.parent().ok_or("应用目录不存在")?.to_owned();
    let server = server_url(&server)?.to_string();
    let target = Target {
        kind: TargetKind::Plugin,
        id: id.clone(),
    };
    let lease=match state.installations.start(task_id.unwrap_or_else(||uuid::Uuid::new_v4().to_string()),target,json!({"server":server,"id":id,"version":expected_version,"manifest":expected_manifest})).await? {
        Begin::New(lease)=>lease,
        Begin::Existing(task)=>{
            if task.phase==Phase::Succeeded {
                return tauri::async_runtime::spawn_blocking(move||storage::load_plugin(root.join("plugins").join(id).to_str().ok_or("插件路径无效")?)).await.map_err(|e|e.to_string())?;
            }
            return Err(if task.phase.terminal() {format!("此安装任务已结束：{}。重新安装需要创建新任务。",task.detail)} else {"此安装任务仍在执行，请等待或查看安装进度。".into()});
        }
    };
    let context = lease.context();
    let result = install_package_with_context(
        &root,
        &server,
        &id,
        Some(&context),
        Some((expected_version, expected_manifest)),
    )
    .await;
    lease
        .complete(result.as_ref().map(|_| ()).map_err(Clone::clone))
        .await?;
    result
}
fn validate_reviewed_release(
    release: &Value,
    version: &str,
    manifest: &Value,
) -> Result<(), String> {
    if release["version"] != version || release["manifest"] != *manifest {
        return Err("插件版本或权限清单已更新，请刷新列表并重新确认后安装。".into());
    }
    Ok(())
}
async fn cancellable<T>(
    context: Option<&Context>,
    work: impl std::future::Future<Output = Result<T, String>>,
) -> Result<T, String> {
    if let Some(context) = context {
        let mut cancellation = context.clone();
        tokio::select! {biased;_=cancellation.wait_cancelled()=>Err("安装已取消".into()),result=work=>result}
    } else {
        work.await
    }
}
#[cfg(test)]
async fn install_package(root: &Path, server: &str, id: &str) -> Result<Value, String> {
    install_package_with_context(root, server, id, None, None).await
}
async fn install_package_with_context(
    root: &Path,
    server: &str,
    id: &str,
    context: Option<&Context>,
    expected: Option<(String, Value)>,
) -> Result<Value, String> {
    if id.is_empty()
        || !id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '.')
    {
        return Err("插件 ID 无效".into());
    }
    if let Some(c) = context {
        c.step(Phase::Downloading, "读取 npm 安装信息并下载插件…")
            .await?;
    }
    let data = cancellable(context, get(server, &format!("/v1/plugins/{id}"))).await?;
    let release = data["plugin"].clone();
    if let Some((version, manifest)) = expected {
        validate_reviewed_release(&release, &version, &manifest)?;
    }
    storage::validate_plugin_compatibility(&release["manifest"])?;
    let url = reqwest::Url::parse(release["tarball"].as_str().ok_or("缺少安装包地址")?)
        .map_err(|e| e.to_string())?;
    if !package_url_allowed(&url) {
        return Err("安装包必须来自 npm 官方仓库".into());
    }
    let response = cancellable(context, async {
        client(&url)?
            .get(url)
            .send()
            .await
            .map_err(|e| format!("无法下载插件：{}", crate::network::request_error(&e)))
    })
    .await?;
    if !response.status().is_success() {
        return Err(format!("下载插件失败：{}", response.status()));
    }
    let mut stream = response.bytes_stream();
    let mut bytes = Vec::new();
    while let Some(chunk) = cancellable(context, async {
        stream.next().await.transpose().map_err(|e| e.to_string())
    })
    .await?
    {
        if bytes.len() + chunk.len() > crate::plugin_contract::contract().limits.archive_bytes {
            return Err("插件包超过 12 MB".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    if let Some(c) = context {
        c.step(Phase::Verifying, "验证完整性与插件权限清单…")
            .await?;
    }
    let integrity = format!(
        "sha512-{}",
        base64::engine::general_purpose::STANDARD.encode(Sha512::digest(&bytes))
    );
    if release["integrity"] != integrity {
        return Err("插件包完整性校验失败".into());
    }
    let stage = root.join(format!(".plugin-{}", uuid::Uuid::new_v4()));
    tokio::fs::create_dir_all(&stage)
        .await
        .map_err(|e| e.to_string())?;
    let path = stage.clone();
    let expected_id = id.to_owned();
    let source = server.to_owned();
    let result=async {
        let mut plugin=tauri::async_runtime::spawn_blocking(move||{
            extract(&bytes,&path)?;
            let mut plugin=storage::load_plugin(path.to_str().ok_or("路径无效")?)?;
            if plugin["manifest"]!=release["manifest"] || plugin["id"]!=expected_id {return Err("安装包清单与市场记录不一致".into());}
            plugin["distribution"]=json!({"server":source,"packageName":release["packageName"],"integrity":integrity,"official":release["official"]});
            Ok::<Value,String>(plugin)
        }).await.map_err(|e|e.to_string())??;
        if let Some(c)=context {c.step(Phase::Activating,"切换已验证的插件版本…").await?;}
        let destination=root.to_owned();
        tauri::async_runtime::spawn_blocking(move||{storage::persist_plugin(&destination,&mut plugin)?;Ok(plugin)}).await.map_err(|e|e.to_string())?
    }.await;
    let _ = tokio::fs::remove_dir_all(stage).await;
    result
}
#[cfg(test)]
mod public_install_tests {
    use super::*;
    #[tokio::test]
    #[ignore = "Requires an explicitly selected live deployment"]
    async fn installs_official_plugin_from_live_service() {
        let server =
            std::env::var("LUMO_PLUGIN_SMOKE_SERVER").expect("Set LUMO_PLUGIN_SMOKE_SERVER");
        let root = std::env::temp_dir().join(format!("lumo-plugin-smoke-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        let data = root.join("plugins/lumo.knowledge-studio/data");
        fs::create_dir_all(&data).unwrap();
        fs::write(data.join("notes.json"), "preserved research notes").unwrap();
        let plugin = install_package(&root, &server, "lumo.knowledge-studio")
            .await
            .expect("Live installation failed");
        assert_eq!(plugin["enabled"], false, "install must not grant access");
        assert_eq!(
            fs::read_to_string(data.join("notes.json")).unwrap(),
            "preserved research notes"
        );
        assert!(plugin["manifest"]["contributes"]["tool"].is_null());
        assert!(plugin["manifest"]["contributes"]["sidebar"].is_object());
        assert_eq!(plugin["id"], "lumo.knowledge-studio");
        assert_eq!(plugin["distribution"]["official"], true);
        let installed = root.join("plugins/lumo.knowledge-studio");
        let loaded = storage::load_plugin(installed.to_str().unwrap()).unwrap();
        assert_eq!(loaded["manifest"]["version"], plugin["manifest"]["version"]);
        assert!(!loaded["script"].as_str().unwrap().is_empty());
        assert!(!loaded["panelHtml"].as_str().unwrap().is_empty());
        println!("Installed {} {} from {} into an isolated app directory; manifest and assets reloaded successfully",plugin["id"],plugin["manifest"]["version"],server);
        let visualizer = install_package(&root, &server, "lumo.agentplay")
            .await
            .expect("Live AgentPlay installation failed");
        assert_eq!(visualizer["distribution"]["official"], true);
        assert!(visualizer["manifest"]["runtime"].is_null());
        assert!(visualizer["script"]
            .as_str()
            .is_some_and(|s| s.contains("Worker")));
        let reloaded =
            storage::load_plugin(root.join("plugins/lumo.agentplay").to_str().unwrap()).unwrap();
        assert_eq!(reloaded["id"], "lumo.agentplay");
        println!("AgentPlay installed from public npm with sandboxed JavaScript viewer");
        let deployment = install_package(&root, &server, "lumo.deploy").await.expect("Live deploy installation failed");
        assert_eq!(deployment["enabled"], false);
        assert!(deployment["manifest"]["permissions"].as_array().unwrap().contains(&json!("deploy.read")));
        println!("Deployment plugin installed disabled with deploy.read; no runtime permission grant needed for installation");
        fs::remove_dir_all(root).unwrap();
    }
}
fn extract(bytes: &[u8], target: &Path) -> Result<(), String> {
    let gzip = flate2::read::GzDecoder::new(bytes);
    let mut archive = tar::Archive::new(gzip);
    let mut size = 0u64;
    let mut count = 0usize;
    for entry in archive.entries().map_err(|e| e.to_string())? {
        let mut entry = entry.map_err(|e| e.to_string())?;
        count += 1;
        if count > crate::plugin_contract::contract().limits.entries {
            return Err("插件文件过多".into());
        }
        let path = entry.path().map_err(|e| e.to_string())?.to_path_buf();
        let mut parts = path.components();
        if parts.next() != Some(Component::Normal(std::ffi::OsStr::new("package"))) {
            return Err("npm 包路径无效".into());
        }
        let relative = parts.as_path();
        if relative
            .components()
            .any(|p| !matches!(p, Component::Normal(_)))
            || relative.to_string_lossy().contains('\\')
        {
            return Err("插件包包含不安全路径".into());
        }
        let kind = entry.header().entry_type();
        if !kind.is_file() && !kind.is_dir() {
            return Err("插件包不能包含链接和特殊文件".into());
        }
        size += entry.size();
        if size > crate::plugin_contract::contract().limits.expanded_bytes {
            return Err("插件解压后超过 32 MB".into());
        }
        if relative.as_os_str().is_empty() {
            continue;
        }
        let destination = target.join(relative);
        if kind.is_dir() {
            fs::create_dir_all(destination).map_err(|e| e.to_string())?;
        } else {
            fs::create_dir_all(destination.parent().ok_or("路径无效")?)
                .map_err(|e| e.to_string())?;
            let mut output = fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(destination)
                .map_err(|e| format!("无法解压插件文件：{e}"))?;
            std::io::copy(&mut entry, &mut output).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn archive_cannot_overwrite_a_previously_extracted_executable() {
        let temp = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        fs::create_dir(&temp).unwrap();
        let mut archive = tar::Builder::new(flate2::write::GzEncoder::new(
            Vec::new(),
            flate2::Compression::default(),
        ));
        for bytes in [b"original".as_slice(), b"replacement"] {
            let mut header = tar::Header::new_gnu();
            header.set_size(bytes.len() as u64);
            header.set_mode(0o600);
            archive
                .append_data(&mut header, "package/worker", bytes)
                .unwrap();
        }
        let bytes = archive.into_inner().unwrap().finish().unwrap();
        let result = extract(&bytes, &temp);
        let extracted = fs::read(temp.join("worker")).unwrap();
        fs::remove_dir_all(temp).unwrap();
        assert!(result.unwrap_err().contains("无法解压插件文件"));
        assert_eq!(extracted, b"original");
    }

    #[test]
    fn requires_secure_server_and_npm_layout() {
        assert!(server_url("https://lumo.example").is_ok());
        assert!(server_url("http://127.0.0.1:4545").is_ok());
        assert!(server_url("http://evil.example").is_err());
        assert!(server_url("https://user:pass@example.com").is_err());
        let temp = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        fs::create_dir_all(&temp).unwrap();
        assert!(extract(b"invalid", &temp).is_err());
        fs::remove_dir_all(temp).unwrap();
    }
}
