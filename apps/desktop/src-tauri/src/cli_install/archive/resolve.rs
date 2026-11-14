//! Vendor metadata adapters. They never execute metadata or accept a URL from
//! the renderer; the shared executor only consumes their normalized result.
use super::{Format, Resolved};
use crate::cli_catalog::ArchiveSource;
use sha2::{Digest, Sha256};

// Vendor runtime requirements belong to their metadata adapter. Missing
// shared system runtimes must be reported before downloading a CLI; Lumo
// never silently elevates or changes the machine's shared runtime.
pub(in crate::cli_install) fn prerequisites(
    source: &ArchiveSource,
    os: &str,
    arch: &str,
) -> Vec<String> {
    if !cfg!(windows) || os != "windows" || !matches!(source, ArchiveSource::Cursor) {
        return vec![];
    }
    let runtime = std::env::var_os("SystemRoot")
        .map(std::path::PathBuf::from)
        .map(|root| root.join("System32/vcruntime140.dll"));
    if runtime.is_some_and(|path| path.is_file()) {
        return vec![];
    }
    let platform = if arch == "aarch64" { "arm64" } else { "x64" };
    vec![format!(
        "Cursor 官方 Windows 包需要 Microsoft Visual C++ v14 {platform} 运行库。请从微软官方下载并安装后重新检查：https://aka.ms/vc14/vc_redist.{platform}.exe（可能需要系统授权）。"
    )]
}

fn version(value: &str) -> bool {
    !value.is_empty()
        && value.len() < 100
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b".-_".contains(&b))
}
fn official(url: &str, host: &str, path: &str) -> Result<(), String> {
    let u = reqwest::Url::parse(url).map_err(|_| "官方元数据地址无效")?;
    if u.scheme() != "https"
        || u.host_str() != Some(host)
        || u.path() != path
        || !u.username().is_empty()
        || u.password().is_some()
        || u.port().is_some()
        || u.query().is_some()
        || u.fragment().is_some()
    {
        return Err("元数据不来自已审核的官方地址".into());
    }
    Ok(())
}
pub(in crate::cli_install) async fn resolve(
    source: &ArchiveSource,
    url: &str,
    os: &str,
    arch: &str,
) -> Result<Resolved, String> {
    match source {
        ArchiveSource::Cursor => {
            if os == "windows" {
                if url != "https://cursor.com/install?win32=true" {
                    return Err("Cursor Windows 官方声明地址无效".into());
                }
                let bytes = super::super::vendor::download_script(url, &[], true).await?;
                return cursor_windows(&bytes, arch);
            }
            official(url, "cursor.com", "/install")?;
            let bytes = super::super::vendor::download_script(url, &[], false).await?;
            cursor(&bytes, os, arch)
        }
        ArchiveSource::Kiro => {
            official(
                url,
                "prod.download.cli.kiro.dev",
                "/stable/latest/manifest.json",
            )?;
            let bytes = super::super::bytes(url, 2 * 1024 * 1024).await?;
            kiro(&bytes, os, arch)
        }
        ArchiveSource::Omp => {
            if os != "windows" || !["aarch64", "x86_64"].contains(&arch) {
                return Err("此 OMP 独立程序不支持当前平台".into());
            }
            official(url, "build.stencil.so", "/api/products/omp/latest")?;
            let target = if arch == "aarch64" {
                "windows-arm64"
            } else {
                "windows-x86_64"
            };
            let bytes =
                super::super::bytes(&format!("{url}/{target}?channel=stable"), 2 * 1024 * 1024)
                    .await?;
            omp(&bytes, arch)
        }
    }
}
fn cursor(bytes: &[u8], os: &str, arch: &str) -> Result<Resolved, String> {
    let os = match os {
        "macos" => "darwin",
        "linux" => "linux",
        _ => return Err("此独立压缩包不支持当前系统".into()),
    };
    let arch = match arch {
        "aarch64" => "arm64",
        "x86_64" => "x64",
        _ => return Err("不支持当前架构".into()),
    };
    let text = std::str::from_utf8(bytes).map_err(|_| "官方版本声明编码无效")?;
    let template = text
        .lines()
        .find_map(|s| s.trim().strip_prefix("DOWNLOAD_URL=\"")?.strip_suffix('"'))
        .ok_or("Cursor 官方版本声明格式已改变，请检查安装目录更新")?;
    let url = template.replace("${OS}", os).replace("${ARCH}", arch);
    let parsed = reqwest::Url::parse(&url).map_err(|_| "Cursor 官方包地址无效")?;
    let parts = parsed
        .path_segments()
        .ok_or("官方包路径无效")?
        .collect::<Vec<_>>();
    if parts.len() != 5
        || parts[0] != "lab"
        || !version(parts[1])
        || parts[2] != os
        || parts[3] != arch
        || parts[4] != "agent-cli-package.tar.gz"
    {
        return Err("Cursor 官方包平台或版本路径无效".into());
    }
    official(&url, "downloads.cursor.com", parsed.path())?;
    Ok(Resolved {
        format: Format::TarGz,
        version: parts[1].into(),
        url,
        sha256: None,
        size: None,
        prefix: "dist-package".into(),
        entry: "cursor-agent".into(),
        metadata_sha256: format!("{:x}", Sha256::digest(bytes)),
    })
}
fn kiro(bytes: &[u8], os: &str, arch: &str) -> Result<Resolved, String> {
    if !["macos", "linux"].contains(&os) || !["aarch64", "x86_64"].contains(&arch) {
        return Err("此独立压缩包不支持当前系统或架构".into());
    }
    let value: serde_json::Value =
        serde_json::from_slice(bytes).map_err(|_| "Kiro 官方清单格式无效")?;
    let v = value["version"]
        .as_str()
        .filter(|s| version(s))
        .ok_or("Kiro 官方版本无效")?;
    let packages = value["packages"]
        .as_array()
        .ok_or("Kiro 官方清单缺少压缩包")?;
    let package = packages
        .iter()
        .find(|p| {
            p["os"] == os
                && p["fileType"] == "tarGz"
                && p["channel"] == "stable"
                && if os == "macos" {
                    p["architecture"] == "universal" && p["variant"] == "standalone"
                } else {
                    p["architecture"] == arch
                        && p["variant"] == "headless"
                        && p["targetTriple"]
                            .as_str()
                            .is_some_and(|s| s.ends_with("-unknown-linux-musl"))
                }
        })
        .ok_or("Kiro 官方清单没有对应系统的独立压缩包")?;
    let download = package["download"]
        .as_str()
        .ok_or("Kiro 缺少官方下载地址")?;
    if !download.starts_with(&format!("{v}/"))
        || !download.ends_with(".tar.gz")
        || download
            .split('/')
            .any(|s| s.is_empty() || s == "." || s == "..")
        || !download
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-._/".contains(&b))
    {
        return Err("Kiro 官方压缩包路径无效".into());
    }
    let sha = package["sha256"]
        .as_str()
        .filter(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
        .ok_or("Kiro 官方清单缺少有效 SHA-256")?;
    let size = package["size"]
        .as_u64()
        .filter(|n| *n > 0 && *n <= super::MAX_DOWNLOAD)
        .ok_or("Kiro 官方包大小无效")?;
    Ok(Resolved {
        format: Format::TarGz,
        version: v.into(),
        url: format!("https://prod.download.cli.kiro.dev/stable/{download}"),
        sha256: Some(sha.to_ascii_lowercase()),
        size: Some(size),
        prefix: "kirocli".into(),
        entry: "bin/kiro-cli".into(),
        metadata_sha256: format!("{:x}", Sha256::digest(bytes)),
    })
}

fn cursor_windows(bytes: &[u8], arch: &str) -> Result<Resolved, String> {
    let arch = match arch {
        "aarch64" => "arm64",
        "x86_64" => "x64",
        _ => return Err("不支持当前架构".into()),
    };
    let text = std::str::from_utf8(bytes).map_err(|_| "官方版本声明编码无效")?;
    let literal = |name: &str| {
        text.lines().find_map(|s| {
            s.trim()
                .strip_prefix(&format!("${name} = '"))?
                .strip_suffix('\'')
        })
    };
    let v = literal("version")
        .filter(|s| version(s))
        .ok_or("Cursor Windows 官方版本声明无效")?;
    let base = literal("downloadUrl").ok_or("Cursor Windows 官方地址声明无效")?;
    if base != format!("https://downloads.cursor.com/lab/{v}/") {
        return Err("Cursor Windows 官方平台或版本地址无效".into());
    }
    Ok(Resolved {
        format: Format::Zip,
        version: v.into(),
        url: format!("{base}windows/{arch}/agent-cli-package.zip"),
        sha256: None,
        size: None,
        prefix: "dist-package".into(),
        entry: "cursor-agent.cmd".into(),
        metadata_sha256: format!("{:x}", Sha256::digest(bytes)),
    })
}

fn omp(bytes: &[u8], arch: &str) -> Result<Resolved, String> {
    let v: serde_json::Value =
        serde_json::from_slice(bytes).map_err(|_| "OMP 官方元数据格式无效")?;
    let build = &v["build"];
    let file = &v["file"];
    let id = build["id"]
        .as_str()
        .filter(|s| version(s))
        .ok_or("OMP 官方构建编号无效")?;
    let release = build["version"]
        .as_str()
        .filter(|s| version(s))
        .ok_or("OMP 官方版本无效")?;
    let (name_arch, metadata_arch) = match arch {
        "aarch64" => ("arm64", "arm64"),
        "x86_64" => ("x64", "x86_64"),
        _ => return Err("不支持当前架构".into()),
    };
    let name = format!("omp-windows-{name_arch}.exe");
    let expected = format!("/d/omp/{id}/{name}");
    if build["product"] != "omp"
        || build["channel"] != "stable"
        || file["name"] != name
        || file["platform"] != "windows"
        || file["arch"] != metadata_arch
        || file["url"] != expected
    {
        return Err("OMP 官方包身份、平台或构建不一致".into());
    }
    let sha = file["sha256"]
        .as_str()
        .filter(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
        .ok_or("OMP 官方包缺少有效 SHA-256")?;
    let size = file["size"]
        .as_u64()
        .filter(|n| *n > 0 && *n <= super::MAX_DOWNLOAD)
        .ok_or("OMP 官方包大小无效")?;
    Ok(Resolved {
        format: Format::Executable,
        version: release.into(),
        url: format!("https://build.stencil.so{expected}"),
        sha256: Some(sha.to_ascii_lowercase()),
        size: Some(size),
        prefix: String::new(),
        entry: "omp.exe".into(),
        // The response also contains a short-lived signed transport URL.
        // Bind the reviewed artifact identity, checksum and size; do not make
        // confirmation expire merely because that unrelated URL was renewed.
        metadata_sha256: format!(
            "{:x}",
            Sha256::digest(format!("{id}\0{release}\0{expected}\0{sha}\0{size}"))
        ),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn windows_metadata_pins_platform_and_never_evaluates_installer_text() {
        let script = b"$downloadUrl = 'https://downloads.cursor.com/lab/2026.11.05-abc/'\n$version = '2026.11.05-abc'\n";
        let r = cursor_windows(script, "aarch64").unwrap();
        assert!(r.url.ends_with("/windows/arm64/agent-cli-package.zip"));
        assert!(cursor_windows(
            &String::from_utf8_lossy(script)
                .replace("downloads.cursor.com", "example.com")
                .into_bytes(),
            "aarch64"
        )
        .is_err());
        assert!(cursor_windows(b"$version = '$(command)'", "x86_64").is_err());
        let data = serde_json::json!({"build":{"id":"build-1","version":"1.2.3","product":"omp","channel":"stable"},"file":{"name":"omp-windows-arm64.exe","platform":"windows","arch":"arm64","url":"/d/omp/build-1/omp-windows-arm64.exe","size":100,"sha256":"a".repeat(64)}});
        assert!(omp(&serde_json::to_vec(&data).unwrap(), "aarch64").is_ok());
        let original = omp(&serde_json::to_vec(&data).unwrap(), "aarch64").unwrap();
        let mut renewed = data.clone();
        renewed["download"] = serde_json::json!("https://temporary.example/new-signed-url");
        assert_eq!(
            original.metadata_sha256,
            omp(&serde_json::to_vec(&renewed).unwrap(), "aarch64")
                .unwrap()
                .metadata_sha256
        );
        assert!(omp(&serde_json::to_vec(&data).unwrap(), "x86_64").is_err());
        for (key, bad) in [
            ("url", "https://other.example/file"),
            ("sha256", "bad"),
            ("platform", "linux"),
        ] {
            let mut altered = data.clone();
            altered["file"][key] = serde_json::json!(bad);
            assert!(omp(&serde_json::to_vec(&altered).unwrap(), "aarch64").is_err());
        }
    }
    #[test]
    fn cursor_pins_platform_and_refuses_unreviewed_or_executable_templates() {
        let script = b"#!/bin/bash\nDOWNLOAD_URL=\"https://downloads.cursor.com/lab/2026.11.05-abc/${OS}/${ARCH}/agent-cli-package.tar.gz\"\n";
        let r = cursor(script, "macos", "aarch64").unwrap();
        assert!(r.url.ends_with("/darwin/arm64/agent-cli-package.tar.gz"));
        assert!(r.sha256.is_none());
        for invalid in [
            String::from_utf8_lossy(script).replace("downloads.cursor.com", "example.com"),
            String::from_utf8_lossy(script).replace("2026.11.05-abc", "$(command)"),
            String::from_utf8_lossy(script).replace("${ARCH}", "x64"),
        ] {
            assert!(cursor(invalid.as_bytes(), "macos", "aarch64").is_err());
        }
        assert!(cursor(script, "windows", "aarch64").is_err());
    }
    #[test]
    fn kiro_requires_official_digest_size_and_matching_standalone_platform() {
        let make = |download: &str, sha: &str, size: u64| {
            serde_json::to_vec(&serde_json::json!({"version":"3.1.0", "packages":[{"os":"macos","fileType":"tarGz","channel":"stable","architecture":"universal","variant":"standalone","download":download,"sha256":sha,"size":size}]})).unwrap()
        };
        let sha = "a".repeat(64);
        let r = kiro(
            &make("3.1.0/kirocli-universal-darwin.tar.gz", &sha, 100),
            "macos",
            "x86_64",
        )
        .unwrap();
        assert_eq!(r.sha256, Some(sha.clone()));
        for (path, digest, size) in [
            ("../escape.tar.gz", sha.as_str(), 100),
            ("https://example.com/other.tar.gz", sha.as_str(), 100),
            ("3.1.0/file.tar.gz", "bad", 100),
            ("3.1.0/file.tar.gz", sha.as_str(), 0),
        ] {
            assert!(kiro(&make(path, digest, size), "macos", "aarch64").is_err());
        }
        assert!(kiro(&make("3.1.0/file.tar.gz", &sha, 100), "linux", "x86_64").is_err());
    }
}
