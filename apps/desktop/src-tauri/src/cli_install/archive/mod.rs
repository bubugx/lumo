pub(in crate::cli_install) mod extract;
mod resolve;
mod zip;
use crate::installations::{Context, Phase};
use futures_util::StreamExt;
pub(super) use resolve::prerequisites;
pub(super) use resolve::resolve;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

const MAX_DOWNLOAD: u64 = 1024 * 1024 * 1024;
#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(in crate::cli_install) enum Format {
    TarGz,
    Zip,
    Executable,
}
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Resolved {
    pub format: Format,
    pub version: String,
    pub url: String,
    pub sha256: Option<String>,
    pub size: Option<u64>,
    pub prefix: String,
    pub entry: String,
    pub metadata_sha256: String,
}
fn unpack(file: &Path, target: &Path, plan: &Resolved, context: &Context) -> Result<(), String> {
    match plan.format {
        Format::TarGz => extract::extract(file, target, &plan.prefix, Some(context)),
        Format::Zip => zip::extract(file, target, &plan.prefix, Some(context)),
        Format::Executable => {
            use std::io::Read;
            let mut magic = [0; 2];
            std::fs::File::open(file)
                .map_err(|e| e.to_string())?
                .read_exact(&mut magic)
                .map_err(|e| e.to_string())?;
            if magic != *b"MZ" {
                return Err("官方 Windows 程序格式无效".into());
            }
            if context.cancelled() {
                return Err("安装已取消".into());
            }
            std::fs::create_dir_all(target).map_err(|e| e.to_string())?;
            std::fs::copy(file, target.join(&plan.entry)).map_err(|e| e.to_string())?;
            Ok(())
        }
    }
}
async fn digest(file: &Path, context: &Context) -> Result<(String, u64), String> {
    let mut file = tokio::fs::File::open(file)
        .await
        .map_err(|e| e.to_string())?;
    let mut hash = Sha256::new();
    let mut size = 0u64;
    let mut buffer = vec![0; 64 * 1024];
    loop {
        if context.cancelled() {
            return Err("安装已取消".into());
        }
        let n = file.read(&mut buffer).await.map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        size += n as u64;
        if size > MAX_DOWNLOAD {
            return Err("官方压缩包超过下载限制".into());
        }
        hash.update(&buffer[..n]);
    }
    Ok((format!("{:x}", hash.finalize()), size))
}
fn verify(plan: &Resolved, sha: &str, size: u64) -> Result<(), String> {
    if size == 0
        || size > MAX_DOWNLOAD
        || plan.size.is_some_and(|n| n != size)
        || plan.sha256.as_ref().is_some_and(|expected| expected != sha)
    {
        return Err("官方压缩包大小或 SHA-256 不匹配，未解压和激活".into());
    }
    Ok(())
}
async fn download_once(
    plan: &Resolved,
    url: &str,
    file: &Path,
    context: &Context,
    progress: Phase,
    timeout: u64,
) -> Result<(String, u64), String> {
    let builder = reqwest::Client::builder()
        .user_agent(concat!("Lumo/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(timeout))
        .redirect(reqwest::redirect::Policy::custom(|a| {
            if a.previous().len() > 5 || a.url().scheme() != "https" {
                a.error("官方压缩包重定向无效")
            } else {
                a.follow()
            }
        }));
    let builder = if reqwest::Url::parse(url)
        .is_ok_and(|u| matches!(u.host_str(), Some("127.0.0.1" | "[::1]" | "localhost")))
    {
        builder.no_proxy()
    } else {
        builder
    };
    let client = builder.build().map_err(|e| e.to_string())?;
    let mut cancel = context.clone();
    let response = tokio::select! {
        _ = cancel.wait_cancelled() => return Err("安装已取消".into()),
        result = client.get(url).send() => result.map_err(|e| format!("官方压缩包连接失败：{e}"))?,
    };
    if !response.status().is_success()
        || response.content_length().is_some_and(|n| n > MAX_DOWNLOAD)
    {
        return Err(format!("官方压缩包响应无效：{}", response.status()));
    }
    let mut stream = response.bytes_stream();
    let mut out = tokio::fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(file)
        .await
        .map_err(|e| e.to_string())?;
    let mut hash = Sha256::new();
    let mut size = 0u64;
    let mut updated = std::time::Instant::now();
    loop {
        let chunk = tokio::select! {
            _ = cancel.wait_cancelled() => return Err("安装已取消".into()),
            item = stream.next() => item,
        };
        let Some(chunk) = chunk else {
            break;
        };
        let chunk = chunk.map_err(|e| format!("官方压缩包下载失败：{e}"))?;
        size += chunk.len() as u64;
        if size > MAX_DOWNLOAD || plan.size.is_some_and(|expected| size > expected) {
            return Err("官方压缩包超过审核大小".into());
        }
        out.write_all(&chunk).await.map_err(|e| e.to_string())?;
        hash.update(&chunk);
        if updated.elapsed() >= Duration::from_secs(1) {
            context
                .step(
                    progress,
                    &format!(
                        "正在下载官方压缩包：{} MB{}",
                        size / 1024 / 1024,
                        plan.size
                            .map(|n| format!(" / {} MB", n / 1024 / 1024))
                            .unwrap_or_default()
                    ),
                )
                .await?;
            updated = std::time::Instant::now();
        }
    }
    out.flush().await.map_err(|e| e.to_string())?;
    let sha = format!("{:x}", hash.finalize());
    Ok((sha, size))
}
async fn download(
    plan: &Resolved,
    file: &Path,
    context: &Context,
    progress: Phase,
    fallback: Option<&str>,
) -> Result<String, String> {
    let mut last = String::new();
    for (index, url) in std::iter::once(plan.url.as_str())
        .chain(fallback)
        .enumerate()
    {
        match download_once(
            plan,
            url,
            file,
            context,
            progress,
            if index == 0 && fallback.is_some() {
                45
            } else {
                900
            },
        )
        .await
        {
            Ok((sha, size)) => {
                verify(plan, &sha, size)?;
                return Ok(sha);
            }
            Err(error) => {
                last = error;
                if context.cancelled() {
                    return Err("安装已取消".into());
                }
                match tokio::fs::remove_file(file).await {
                    Ok(()) => {}
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                    Err(e) => return Err(e.to_string()),
                }
                if index == 0 && fallback.is_some() {
                    context.log("官方压缩包传输未完成，正在尝试已审核的同摘要官方备用源。")?;
                }
            }
        }
    }
    Err(last)
}
async fn payload(
    plan: &Resolved,
    stage: &Path,
    root: &Path,
    context: &Context,
    progress: Phase,
    fallback: Option<&str>,
) -> Result<(PathBuf, String), String> {
    let cache = root.join("cli-downloads");
    tokio::fs::create_dir_all(&cache)
        .await
        .map_err(|e| e.to_string())?;
    if let Some(sha) = &plan.sha256 {
        let cached = cache.join(format!("{sha}.tar.gz"));
        if cached.is_file() {
            let (actual, size) = digest(&cached, context).await?;
            if verify(plan, &actual, size).is_ok() {
                return Ok((cached, actual));
            }
            tokio::fs::remove_file(&cached)
                .await
                .map_err(|e| e.to_string())?;
        }
    }
    let file = stage.join("download.tar.gz");
    let sha = download(plan, &file, context, progress, fallback).await?;
    if plan.sha256.is_some() {
        let cached = cache.join(format!("{sha}.tar.gz"));
        tokio::fs::rename(&file, &cached)
            .await
            .map_err(|e| e.to_string())?;
        return Ok((cached, sha));
    }
    Ok((file, sha))
}
/// Reuse checked download/cache/extraction for a vendor recipe's pinned
/// bootstrap dependency without moving a running installation back a phase.
pub(super) async fn dependency(
    plan: &Resolved,
    stage: &Path,
    root: &Path,
    target: &Path,
    mirror: &str,
    context: &Context,
) -> Result<(), String> {
    if plan.sha256.is_none() {
        return Err("依赖备用源必须绑定官方内容摘要".into());
    }
    let (file, _) = payload(plan, stage, root, context, Phase::Executing, Some(mirror)).await?;
    let target = target.to_owned();
    let plan = plan.clone();
    let ctx = context.clone();
    tauri::async_runtime::spawn_blocking(move || unpack(&file, &target, &plan, &ctx))
        .await
        .map_err(|e| e.to_string())?
}

pub(super) async fn node_dependency(
    plan: &Resolved,
    stage: &Path,
    root: &Path,
    target: &Path,
    context: &Context,
) -> Result<(), String> {
    if plan.sha256.is_none() {
        return Err("Node.js 运行环境缺少官方内容摘要".into());
    }
    let (file, _) = payload(plan, stage, root, context, Phase::Executing, None).await?;
    let target = target.to_owned();
    let plan = plan.clone();
    let ctx = context.clone();
    tauri::async_runtime::spawn_blocking(move || match plan.format {
        Format::TarGz => extract::extract_node(&file, &target, &plan.prefix, Some(&ctx)),
        Format::Zip => zip::extract(&file, &target, &plan.prefix, Some(&ctx)),
        _ => Err("Node.js 运行环境压缩格式无效".into()),
    })
    .await
    .map_err(|e| e.to_string())?
}
pub(super) async fn install(
    plan: &Resolved,
    stage: &Path,
    root: &Path,
    bins: &[String],
    context: &Context,
) -> Result<String, String> {
    let (file, sha) = payload(plan, stage, root, context, Phase::Downloading, None).await?;
    context
        .step(Phase::Executing, "正在安全解压官方独立压缩包…")
        .await?;
    let target = stage.join("payload");
    let extract_target = target.clone();
    let extract_plan = plan.clone();
    let ctx = context.clone();
    tauri::async_runtime::spawn_blocking(move || {
        unpack(&file, &extract_target, &extract_plan, &ctx)
    })
    .await
    .map_err(|e| e.to_string())??;
    if context.cancelled() {
        return Err("安装已取消".into());
    }
    if !target.join(&plan.entry).is_file() {
        return Err("官方压缩包没有生成预期入口".into());
    }
    tokio::fs::create_dir_all(stage.join("bin"))
        .await
        .map_err(|e| e.to_string())?;
    for bin in bins {
        #[cfg(unix)]
        std::os::unix::fs::symlink(
            Path::new("../payload").join(&plan.entry),
            stage.join("bin").join(bin),
        )
        .map_err(|e| e.to_string())?;
        #[cfg(windows)]
        {
            tokio::fs::write(
                stage.join("bin").join(format!("{bin}.cmd")),
                format!(
                    "@echo off\r\n\"%~dp0..\\payload\\{}\" %*\r\n",
                    plan.entry.replace('/', "\\")
                ),
            )
            .await
            .map_err(|e| e.to_string())?;
        }
    }
    context.log(&format!("官方压缩包实际 SHA-256：{sha}"))?;
    Ok(sha)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn unavailable_transport_can_use_mirror_but_integrity_failure_cannot() {
        use axum::{routing::get, Router};
        use std::sync::{
            atomic::{AtomicUsize, Ordering},
            Arc,
        };
        let root =
            std::env::temp_dir().join(format!("lumo-download-fallback-{}", uuid::Uuid::new_v4()));
        let manager = crate::installations::Installations::open(&root).unwrap();
        let crate::installations::Begin::New(lease) = manager
            .begin(
                &uuid::Uuid::new_v4().to_string(),
                crate::installations::Target {
                    kind: crate::installations::TargetKind::Cli,
                    id: "bootstrap".into(),
                },
                &serde_json::json!({}),
            )
            .unwrap()
        else {
            panic!()
        };
        let count = Arc::new(AtomicUsize::new(0));
        let calls = count.clone();
        let routes = Router::new()
            .route(
                "/unavailable",
                get(|| async { axum::http::StatusCode::SERVICE_UNAVAILABLE }),
            )
            .route("/corrupt", get(|| async { "corrupt bytes" }))
            .route(
                "/mirror",
                get(move || {
                    let calls = calls.clone();
                    async move {
                        calls.fetch_add(1, Ordering::SeqCst);
                        "verified bytes"
                    }
                }),
            );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let server = tokio::spawn(async move { axum::serve(listener, routes).await.unwrap() });
        let sha = format!("{:x}", Sha256::digest(b"verified bytes"));
        let mut plan = Resolved {
            format: Format::TarGz,
            version: "1".into(),
            url: format!("{base}/unavailable"),
            sha256: Some(sha.clone()),
            size: None,
            prefix: "root".into(),
            entry: "entry".into(),
            metadata_sha256: "a".repeat(64),
        };
        let file = root.join("download.tar.gz");
        let mirror = format!("{base}/mirror");
        assert_eq!(
            download(
                &plan,
                &file,
                &lease.context(),
                Phase::Downloading,
                Some(&mirror)
            )
            .await
            .unwrap(),
            sha
        );
        assert_eq!(count.load(Ordering::SeqCst), 1);
        tokio::fs::remove_file(&file).await.unwrap();
        plan.url = format!("{base}/corrupt");
        assert!(download(
            &plan,
            &file,
            &lease.context(),
            Phase::Downloading,
            Some(&mirror)
        )
        .await
        .unwrap_err()
        .contains("SHA-256"));
        assert_eq!(count.load(Ordering::SeqCst), 1);
        server.abort();
        lease.complete(Ok(())).await.unwrap();
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn digest_mismatch_incomplete_and_empty_archives_cannot_be_accepted() {
        let plan = Resolved {
            format: Format::TarGz,
            version: "1".into(),
            url: "https://example.com/official.tar.gz".into(),
            sha256: Some("a".repeat(64)),
            size: Some(10),
            prefix: "root".into(),
            entry: "bin/tool".into(),
            metadata_sha256: "b".repeat(64),
        };
        assert!(verify(&plan, &"a".repeat(64), 10).is_ok());
        for (hash, size) in [
            ("a".repeat(64), 9),
            ("b".repeat(64), 10),
            ("a".repeat(64), 0),
        ] {
            assert!(verify(&plan, &hash, size).is_err());
        }
    }
}
