//! Download validation and reviewed prefix policy for official installers.
use crate::cli_catalog::Method;
use base64::Engine;
use sha1::{Digest, Sha1};
use std::{collections::BTreeMap, path::Path};

const SCRIPT_LIMIT: usize = 2 * 1024 * 1024;
/// GitHub's content API is another transport for the exact same reviewed file,
/// not a search or a third-party mirror. Never infer a repository from an error
/// page or accept a download URL supplied by that response.
fn content_api(raw: &str) -> Option<reqwest::Url> {
    let raw = reqwest::Url::parse(raw).ok()?;
    if raw.scheme() != "https"
        || raw.host_str()? != "raw.githubusercontent.com"
        || raw.port().is_some()
        || !raw.username().is_empty()
        || raw.password().is_some()
        || raw.query().is_some()
        || raw.fragment().is_some()
    {
        return None;
    }
    let parts: Vec<_> = raw.path_segments()?.collect();
    if parts.len() < 4
        || parts
            .iter()
            .any(|p| p.is_empty() || *p == "." || *p == "..")
    {
        return None;
    }
    let mut api = reqwest::Url::parse("https://api.github.com/").ok()?;
    api.path_segments_mut().ok()?.extend(
        ["repos", parts[0], parts[1], "contents"]
            .into_iter()
            .chain(parts[3..].iter().copied()),
    );
    api.query_pairs_mut().append_pair("ref", parts[2]);
    Some(api)
}
fn decode_content(body: &[u8]) -> Result<Vec<u8>, String> {
    let value: serde_json::Value =
        serde_json::from_slice(body).map_err(|_| "GitHub 官方脚本响应格式无效")?;
    if value["type"] != "file" || value["encoding"] != "base64" {
        return Err("GitHub 官方脚本响应不是文件内容".into());
    }
    let size = value["size"].as_u64().ok_or("GitHub 未提供脚本大小")?;
    if size == 0 || size > SCRIPT_LIMIT as u64 {
        return Err("GitHub 官方脚本大小无效".into());
    }
    let encoded = value["content"]
        .as_str()
        .ok_or("GitHub 未提供脚本内容")?
        .bytes()
        .filter(|b| !b.is_ascii_whitespace())
        .collect::<Vec<_>>();
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .map_err(|_| "GitHub 官方脚本编码无效")?;
    let mut hash = Sha1::new();
    hash.update(format!("blob {}\0", bytes.len()));
    hash.update(&bytes);
    let actual = format!("{:x}", hash.finalize());
    if bytes.len() as u64 != size || value["sha"].as_str() != Some(actual.as_str()) {
        return Err("GitHub 官方脚本大小或 Git 内容摘要不匹配".into());
    }
    Ok(bytes)
}
async fn download_one(url: &str, windows: bool) -> Result<Vec<u8>, String> {
    let direct = match super::bytes(url, SCRIPT_LIMIT).await {
        Ok(bytes) => validate_script(&bytes, windows).map(|_| bytes),
        Err(error) => Err(error),
    };
    if direct.is_ok() {
        return direct;
    }
    let Some(api) = content_api(url) else {
        return direct;
    };
    let body = super::bytes(api.as_str(), SCRIPT_LIMIT * 2).await?;
    let bytes = decode_content(&body)?;
    validate_script(&bytes, windows)?;
    Ok(bytes)
}
pub(super) async fn download_script(
    primary: &str,
    fallbacks: &[String],
    windows: bool,
) -> Result<Vec<u8>, String> {
    let mut errors = Vec::new();
    for url in std::iter::once(primary).chain(fallbacks.iter().map(String::as_str)) {
        match download_one(url, windows).await {
            Ok(bytes) => return Ok(bytes),
            Err(error) => errors.push(error),
        }
    }
    Err(format!(
        "无法获取已审核的官方安装脚本：{}",
        errors.join("；")
    ))
}

pub(super) fn validate_script(bytes: &[u8], windows: bool) -> Result<(), String> {
    let text = std::str::from_utf8(bytes)
        .map_err(|_| "官方安装源返回的内容不是 UTF-8 脚本，请尝试其他安装方式。")?
        .trim_start_matches('\u{feff}')
        .trim_start();
    let prefix = text
        .chars()
        .take(512)
        .collect::<String>()
        .to_ascii_lowercase();
    if text.is_empty()
        || text.contains('\0')
        || (prefix.starts_with('<') && !(windows && prefix.starts_with("<#")))
        || prefix.starts_with('{')
        || (!windows && prefix.starts_with('['))
        || prefix.contains("<!doctype html")
        || prefix.contains("<html")
    {
        return Err("官方安装地址返回了网页或错误内容，可能存在地区限制或网络拦截；未执行该内容，请尝试其他安装方式。".into());
    }
    if !windows
        && !text.lines().next().is_some_and(|line| {
            line.starts_with("#!") && (line.contains("bash") || line.contains("/sh"))
        })
    {
        return Err(
            "官方安装源未返回预期的 Shell 脚本，未执行；请检查网络或选择其他安装方式。".into(),
        );
    }
    // PowerShell scripts can start with a block comment, ordinary comment,
    // param() or a statement. Content checks reject common HTML/JSON error
    // responses; they are not a sandbox or proof that a vendor script is safe.
    Ok(())
}

pub(super) fn environment(method: &Method, stage: &Path, system: &str) -> BTreeMap<String, String> {
    if method.managed_bin_directory_for(system).is_none() {
        return BTreeMap::new();
    }
    method
        .vendor_install
        .as_ref()
        .map(|v| {
            v.environment
                .iter()
                .map(|(name, value)| {
                    (
                        name.clone(),
                        value.replace("{installDir}", &stage.to_string_lossy()),
                    )
                })
                .collect()
        })
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn github_fallback_is_the_same_file_and_rejects_unrelated_origins() {
        assert_eq!(
            content_api(
                "https://raw.githubusercontent.com/can1357/oh-my-pi/main/scripts/install.sh"
            )
            .unwrap()
            .as_str(),
            "https://api.github.com/repos/can1357/oh-my-pi/contents/scripts/install.sh?ref=main"
        );
        for url in [
            "https://example.com/repo/main/install.sh",
            "http://raw.githubusercontent.com/a/b/main/install.sh",
            "https://user:pass@raw.githubusercontent.com/a/b/main/install.sh",
            "https://raw.githubusercontent.com/a/b/main/install.sh?url=other",
            "https://raw.githubusercontent.com/a/b/main",
        ] {
            assert!(content_api(url).is_none(), "{url}");
        }
    }
    #[test]
    fn github_content_requires_matching_size_blob_digest_and_encoding() {
        let script = b"#!/bin/sh\nprintf 'fixture'\n";
        let mut hash = Sha1::new();
        hash.update(format!("blob {}\0", script.len()));
        hash.update(script);
        let valid = serde_json::json!({
            "type":"file", "encoding":"base64", "size":script.len(),
            "sha":format!("{:x}", hash.finalize()),
            "content":base64::engine::general_purpose::STANDARD.encode(script)+"\n",
        });
        assert_eq!(
            decode_content(&serde_json::to_vec(&valid).unwrap()).unwrap(),
            script
        );
        for (key, value) in [
            (
                "sha",
                serde_json::json!("0000000000000000000000000000000000000000"),
            ),
            ("size", serde_json::json!(script.len() + 1)),
            ("encoding", serde_json::json!("utf8")),
            ("type", serde_json::json!("symlink")),
            ("content", serde_json::json!("not base64")),
        ] {
            let mut invalid = valid.clone();
            invalid[key] = value;
            assert!(
                decode_content(&serde_json::to_vec(&invalid).unwrap()).is_err(),
                "{key}"
            );
        }
    }
    #[test]
    fn rejects_successful_web_pages_and_preserves_powershell_comments() {
        for page in [
            "<!DOCTYPE html><html>region unavailable",
            "\u{feff}  <HTML>denied",
            "{\"error\":\"blocked\"}",
            "",
            "#!/bin/bash\n\0",
        ] {
            assert!(validate_script(page.as_bytes(), false).is_err());
            assert!(validate_script(page.as_bytes(), true).is_err());
        }
        assert!(validate_script(b"#!/usr/bin/env bash\nset -eu\n", false).is_ok());
        assert!(validate_script(b"#!/bin/sh\nexit 0", false).is_ok());
        assert!(validate_script(
            b"<#\n.SYNOPSIS\nInstaller\n#>\n$ErrorActionPreference='Stop'",
            true
        )
        .is_ok());
        assert!(validate_script(b"# Windows installer\nparam()", true).is_ok());
        assert!(validate_script(b"unknown response", false).is_err());
    }
    #[test]
    fn isolated_environment_does_not_replace_user_home_or_shell_path() {
        let catalog = crate::cli_catalog::Catalog::bundled().unwrap();
        let (_, method) = catalog
            .select("kimi", "official-installer", "macos", "aarch64")
            .unwrap();
        let env = environment(
            method,
            Path::new("/tmp/space with quote' and $d/stage"),
            "macos",
        );
        assert_eq!(
            env["KIMI_INSTALL_DIR"],
            "/tmp/space with quote' and $d/stage"
        );
        assert_eq!(env["KIMI_CODE_HOME"], env["KIMI_INSTALL_DIR"]);
        assert_eq!(env["KIMI_NO_MODIFY_PATH"], "1");
        assert!(!env.contains_key("HOME"));
        assert!(!env.contains_key("PATH"));
        let (_, omp) = catalog
            .select("omp", "official-installer", "macos", "aarch64")
            .unwrap();
        let env = environment(omp, Path::new("/tmp/independent generation"), "macos");
        assert_eq!(env["PI_INSTALL_DIR"], "/tmp/independent generation/bin");
        assert_eq!(env["PI_BUILD_URL"], "https://build.stencil.so");
        assert!(!env.contains_key("HOME"));
        assert!(!env.contains_key("PATH"));
    }
    #[test]
    fn platform_scoping_keeps_the_windows_official_installer_external() {
        let catalog = crate::cli_catalog::Catalog::bundled().unwrap();
        let (_, method) = catalog
            .select("qwen", "official-installer", "windows", "x86_64")
            .unwrap();
        assert!(environment(method, Path::new("/tmp/test"), "windows").is_empty());
        assert!(method.managed_bin_directory_for("windows").is_none());
        assert_eq!(method.managed_bin_directory_for("macos"), Some("bin"));
        assert_eq!(
            environment(method, Path::new("/tmp/test"), "macos")["QWEN_INSTALL_METHOD"],
            "standalone"
        );
    }
}
