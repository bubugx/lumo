//! Official Hermes CLI stages and stable profile ownership.
use super::*;

#[cfg(any(windows, test))]
fn long_paths_enabled(output: &[u8], succeeded: bool) -> bool {
    succeeded && std::str::from_utf8(output).is_ok_and(|value| value.trim() == "1")
}

#[cfg(windows)]
pub(super) async fn prerequisites(path: &str, plan: &mut Plan) {
    let Some(powershell) = plan.dependencies.get("powershell.exe") else {
        return;
    };
    let mut command = Command::new(powershell);
    command
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "$ErrorActionPreference='Stop'; [Console]::Write((Get-ItemPropertyValue -LiteralPath 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\FileSystem' -Name LongPathsEnabled))",
        ])
        .current_dir(std::env::temp_dir())
        .env("PATH", path);
    let enabled = crate::cli_process::output(&mut command, Duration::from_secs(8))
        .await
        .is_ok_and(|output| long_paths_enabled(&output.stdout, output.status.success()));
    if !enabled {
        plan.blockers.push("Hermes 官方源码安装需要 Windows 的 Win32 长路径支持，当前未开启或无法确认。请由管理员在组策略“计算机配置 → 管理模板 → 系统 → 文件系统”中启用“启用 Win32 长路径”，重新启动电脑后重试。官方说明：https://learn.microsoft.com/windows/win32/fileio/maximum-file-path-limitation".into());
    }
}

fn uv_artifact(lock: &[u8], script: &str, target: &str) -> Result<archive::Resolved, String> {
    let value: Value = serde_json::from_slice(lock).map_err(|_| "官方依赖锁文件无效")?;
    let package = &value["packages"]["uv"];
    let version = package["version"]
        .as_str()
        .filter(|v| {
            !v.is_empty()
                && v.len() < 60
                && v.split('.')
                    .all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()))
        })
        .ok_or("官方 uv 版本无效")?;
    let pin = if target.starts_with("win32-") {
        format!("$script:UvPinVersion = \"{version}\"")
    } else {
        format!("UV_PIN_VERSION=\"{version}\"")
    };
    if !script.lines().any(|s| s.trim() == pin) {
        return Err("官方安装阶段与依赖锁定的 uv 版本不一致".into());
    }
    let tuple = match target {
        "darwin-arm64" => "aarch64-apple-darwin",
        "darwin-x64" => "x86_64-apple-darwin",
        "linux-arm64" => "aarch64-unknown-linux-gnu",
        "linux-x64" => "x86_64-unknown-linux-gnu",
        "linux-arm64-musl" => "aarch64-unknown-linux-musl",
        "linux-x64-musl" => "x86_64-unknown-linux-musl",
        "win32-arm64" => "aarch64-pc-windows-msvc",
        "win32-x64" => "x86_64-pc-windows-msvc",
        _ => return Err("当前系统没有已适配的官方 uv 引导包".into()),
    };
    let windows = target.starts_with("win32-");
    let archive_name = format!("uv-{tuple}");
    let artifact = &package["artifacts"][target];
    let expected = format!(
        "https://github.com/astral-sh/uv/releases/download/{version}/{archive_name}.{}",
        if windows { "zip" } else { "tar.gz" }
    );
    if artifact["url"] != expected {
        return Err("官方 uv 下载源与锁定版本或平台不一致".into());
    }
    let sha = artifact["sha256"]
        .as_str()
        .filter(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
        .ok_or("官方 uv 包缺少有效 SHA-256")?;
    Ok(archive::Resolved {
        format: if windows {
            archive::Format::Zip
        } else {
            archive::Format::TarGz
        },
        version: version.into(),
        url: expected,
        sha256: Some(sha.to_ascii_lowercase()),
        size: None,
        prefix: if windows { String::new() } else { archive_name },
        entry: if windows { "uv.exe" } else { "uv" }.into(),
        metadata_sha256: format!("{:x}", Sha256::digest(lock)),
    })
}
fn uv_target(plan: &Plan) -> Result<String, String> {
    let arch = match plan.architecture.as_str() {
        "aarch64" => "arm64",
        "x86_64" => "x64",
        _ => return Err("不支持的 uv 架构".into()),
    };
    let os = match plan.system.as_str() {
        "macos" => "darwin",
        "linux" => "linux",
        "windows" => return Ok(format!("win32-{arch}")),
        _ => return Err("此引导流程不支持当前系统".into()),
    };
    let mut musl = false;
    if os == "linux" {
        use std::io::Read;
        for path in ["/bin/sh", "/bin/ls"] {
            let Ok(file) = std::fs::File::open(path) else {
                continue;
            };
            let mut header = Vec::new();
            if file.take(8192).read_to_end(&mut header).is_err() || !header.starts_with(b"\x7fELF")
            {
                continue;
            }
            if header.windows(8).any(|s| s == b"ld-musl-") {
                musl = true;
                break;
            }
            if header.windows(8).any(|s| s == b"ld-linux") {
                return Ok(format!("linux-{arch}"));
            }
        }
        if !musl {
            musl = std::fs::read_dir("/lib").is_ok_and(|mut entries| {
                entries.any(|entry| {
                    entry.is_ok_and(|e| e.file_name().to_string_lossy().starts_with("ld-musl-"))
                })
            });
        }
    }
    Ok(format!("{os}-{arch}{}", if musl { "-musl" } else { "" }))
}
async fn bootstrap_uv(
    stage: &Path,
    target: &Path,
    source: &Path,
    profile: &Path,
    plan: &Plan,
    context: &Context,
) -> Result<(), String> {
    let platform = uv_target(plan)?;
    let lock = tokio::fs::read(source.join("pm/lock.json"))
        .await
        .map_err(|e| e.to_string())?;
    let script = tokio::fs::read_to_string(source.join(if plan.system == "windows" {
        "scripts/install.ps1"
    } else {
        "scripts/install.sh"
    }))
    .await
    .map_err(|e| e.to_string())?;
    let artifact = uv_artifact(&lock, &script, &platform)?;
    let entry = profile
        .join("tools")
        .join(format!("uv-{}-{platform}", artifact.version));
    if entry.join(&artifact.entry).is_file() {
        return Ok(());
    } // Official stage also checks executability/version.
    let scratch = stage.join("bootstrap");
    tokio::fs::create_dir_all(&scratch)
        .await
        .map_err(|e| e.to_string())?;
    let unpacked = scratch.join("uv");
    let mirror = format!(
        "https://hermes-assets.nousresearch.com/upstream/sha256/{}",
        artifact.sha256.as_deref().unwrap()
    );
    archive::dependency(
        &artifact,
        &scratch,
        &target.join("cache"),
        &unpacked,
        &mirror,
        context,
    )
    .await?;
    if !unpacked.join(&artifact.entry).is_file() {
        return Err("官方 uv 包缺少入口".into());
    }
    if context.cancelled() {
        return Err("安装已取消".into());
    }
    tokio::fs::create_dir_all(entry.parent().unwrap())
        .await
        .map_err(|e| e.to_string())?;
    tokio::fs::rename(unpacked, entry)
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}
fn store_python(tools: &Path, facts: &Value) -> Result<PathBuf, String> {
    let entry = facts["packages"]["python"]["entry"]
        .as_str()
        .ok_or("官方依赖事实缺少 Python 入口")?;
    if entry.is_empty()
        || entry.contains('\\')
        || !entry
            .split('/')
            .all(|s| !s.is_empty() && s != "." && s != ".." && !s.contains(':'))
        || Path::new(entry).is_absolute()
    {
        return Err("官方 Python 入口越过管理目录".into());
    }
    let python = tools.join(entry).join(if cfg!(windows) {
        "python.exe"
    } else {
        "bin/python3"
    });
    let resolved = python
        .canonicalize()
        .map_err(|_| "官方 Python 入口不存在")?;
    let boundary = tools.canonicalize().map_err(|e| e.to_string())?;
    if !resolved.starts_with(boundary) || !resolved.is_file() {
        return Err("官方 Python 入口越过管理目录".into());
    }
    Ok(python)
}
async fn profile_config(profile: &Path) -> Result<(), String> {
    use tokio::io::AsyncWriteExt;
    tokio::fs::create_dir_all(profile)
        .await
        .map_err(|e| e.to_string())?;
    match tokio::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(profile.join("config.yaml"))
        .await
    {
        Ok(mut file) => {
            file.write_all(b"cli:\n  expose_on_path: false\n")
                .await
                .map_err(|e| e.to_string())?;
            file.flush().await.map_err(|e| e.to_string())?;
        }
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
        Err(e) => return Err(e.to_string()),
    }
    Ok(())
}
pub(super) async fn install(
    stage: &Path,
    target: &Path,
    path: &str,
    plan: &Plan,
    context: &Context,
) -> Result<(), String> {
    let source = stage.join("source");
    let profile = target.join("profile");
    profile_config(&profile).await?;
    bootstrap_uv(stage, target, &source, &profile, plan, context).await?;
    let environment = BTreeMap::from([
        ("HERMES_HOME".into(), profile.to_string_lossy().into_owned()),
        (
            "HERMES_INSTALL_DIR".into(),
            source.to_string_lossy().into_owned(),
        ),
        (
            "HERMES_RUNTIME_DIR".into(),
            profile.join("tools").to_string_lossy().into_owned(),
        ),
        (
            "UV_CACHE_DIR".into(),
            target.join("cache/uv").to_string_lossy().into_owned(),
        ),
        (
            "UV_PYTHON_INSTALL_DIR".into(),
            target
                .join("bootstrap-python")
                .to_string_lossy()
                .into_owned(),
        ),
    ]);
    let windows = plan.system == "windows";
    let script = source.join(if windows {
        "scripts/install.ps1"
    } else {
        "scripts/install.sh"
    });
    for phase in ["python-deps", "config"] {
        context
            .step(
                Phase::Executing,
                if phase == "python-deps" {
                    "正在安装 Hermes 官方运行依赖…"
                } else {
                    "正在检查 Hermes 独立配置…"
                },
            )
            .await?;
        let args = if windows {
            vec![
                "-NoProfile".into(),
                "-NonInteractive".into(),
                "-ExecutionPolicy".into(),
                "Bypass".into(),
                "-File".into(),
                script.to_string_lossy().into_owned(),
                "-InstallDir".into(),
                source.to_string_lossy().into_owned(),
                "-HermesHome".into(),
                profile.to_string_lossy().into_owned(),
                "-Stage".into(),
                phase.into(),
                "-NonInteractive".into(),
                "-SkipBrowser".into(),
                "-SkipComputerUse".into(),
            ]
        } else {
            vec![
                script.to_string_lossy().into_owned(),
                "--stage".into(),
                phase.into(),
                "--non-interactive".into(),
                "--skip-browser".into(),
                "--skip-computer-use".into(),
            ]
        };
        run_with_environment(
            plan.dependencies
                .get(if windows { "powershell.exe" } else { "bash" })
                .ok_or("缺少官方安装阶段运行器")?,
            &args,
            &source,
            path,
            context,
            &environment,
        )
        .await?;
    }
    let tools = profile.join("tools");
    let facts: Value = serde_json::from_slice(
        &tokio::fs::read(tools.join("facts.json"))
            .await
            .map_err(|e| format!("无法读取官方运行时事实：{e}"))?,
    )
    .map_err(|_| "官方运行时事实格式无效")?;
    let python = store_python(&tools, &facts)?;
    let launchers = stage.join("launchers");
    context
        .step(Phase::Executing, "正在生成 Hermes 官方启动入口…")
        .await?;
    run_with_environment(
        &python.to_string_lossy(),
        &[
            "-I".into(),
            "-B".into(),
            source
                .join("hermes_cli/_launchers.py")
                .to_string_lossy()
                .into_owned(),
            launchers.to_string_lossy().into_owned(),
        ],
        &source,
        path,
        context,
        &environment,
    )
    .await?;
    #[cfg(windows)]
    {
        let launcher = ["hermes.exe", "hermes.cmd"]
            .into_iter()
            .find(|name| launchers.join(name).is_file())
            .ok_or("官方构建未生成 Hermes Windows 启动器")?;
        tokio::fs::write(
            stage.join("bin/hermes.cmd"),
            format!(
                "@echo off\r\nset \"HERMES_HOME=%~dp0..\\..\\..\\profile\"\r\n\"%~dp0..\\launchers\\{launcher}\" %*\r\n"
            ),
        )
        .await
        .map_err(|e| e.to_string())?;
        Ok(())
    }
    #[cfg(unix)]
    {
        if !launchers.join("hermes").is_file() {
            return Err("官方构建未生成 Hermes 启动器".into());
        }
        executable(
            &stage.join("bin/hermes"),
            &format!(
                "#!/bin/sh\nexport HERMES_HOME={}\nexec {} \"$@\"\n",
                shell_quote(&profile),
                shell_quote(&launchers.join("hermes")),
            ),
        )
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn long_path_preflight_requires_a_successful_explicit_enabled_value() {
        assert!(long_paths_enabled(b"1\r\n", true));
        for output in [b"0".as_slice(), b"", b"warning\n1", b"11", &[0xff]] {
            assert!(!long_paths_enabled(output, true));
        }
        assert!(!long_paths_enabled(b"1", false));
    }
    #[test]
    fn bootstrap_artifact_requires_exact_vendor_version_platform_and_digest() {
        let sha = "a".repeat(64);
        let mut lock = json!({"packages":{"uv":{"version":"0.13.5","artifacts":{"darwin-arm64":{
            "sha256":sha,"url":"https://github.com/astral-sh/uv/releases/download/0.13.5/uv-aarch64-apple-darwin.tar.gz"
        }}}}});
        let bytes = |value: &Value| serde_json::to_vec(value).unwrap();
        let script = "#!/bin/bash\nUV_PIN_VERSION=\"0.13.5\"\n";
        let artifact = uv_artifact(&bytes(&lock), script, "darwin-arm64").unwrap();
        assert_eq!(artifact.sha256.as_deref(), Some(sha.as_str()));
        assert!(uv_artifact(&bytes(&lock), script, "linux-x64").is_err());
        assert!(uv_artifact(&bytes(&lock), "UV_PIN_VERSION=\"0.14.0\"", "darwin-arm64").is_err());
        lock["packages"]["uv"]["artifacts"]["darwin-arm64"]["url"] =
            json!("https://example.com/uv.tar.gz");
        assert!(uv_artifact(&bytes(&lock), script, "darwin-arm64").is_err());
        lock["packages"]["uv"]["artifacts"]["win32-arm64"] = json!({"sha256":sha,"url":"https://github.com/astral-sh/uv/releases/download/0.13.5/uv-aarch64-pc-windows-msvc.zip"});
        let windows = uv_artifact(
            &bytes(&lock),
            "$script:UvPinVersion = \"0.13.5\"",
            "win32-arm64",
        )
        .unwrap();
        assert_eq!(windows.entry, "uv.exe");
        assert!(windows.prefix.is_empty());
    }
    #[tokio::test]
    async fn isolated_profile_keeps_user_edits_and_python_must_stay_in_store() {
        let temp =
            std::env::temp_dir().join(format!("lumo-source-profile-{}", uuid::Uuid::new_v4()));
        let profile = temp.join("profile");
        profile_config(&profile).await.unwrap();
        assert!(tokio::fs::read_to_string(profile.join("config.yaml"))
            .await
            .unwrap()
            .contains("expose_on_path: false"));
        tokio::fs::write(profile.join("config.yaml"), "user-setting: retained\n")
            .await
            .unwrap();
        profile_config(&profile).await.unwrap();
        assert_eq!(
            tokio::fs::read_to_string(profile.join("config.yaml"))
                .await
                .unwrap(),
            "user-setting: retained\n"
        );
        let tools = profile.join("tools");
        let python = tools.join("python-1").join(if cfg!(windows) {
            "python.exe"
        } else {
            "bin/python3"
        });
        std::fs::create_dir_all(python.parent().unwrap()).unwrap();
        std::fs::write(python, "fixture").unwrap();
        assert!(store_python(&tools, &json!({"packages":{"python":{"entry":"python-1"}}})).is_ok());
        for entry in [
            "../outside",
            "/tmp/outside",
            "a/../../outside",
            "a\\b",
            "a:bad",
            "",
        ] {
            assert!(store_python(&tools, &json!({"packages":{"python":{"entry":entry}}})).is_err());
        }
        #[cfg(unix)]
        {
            std::fs::create_dir_all(temp.join("bin")).unwrap();
            std::fs::write(temp.join("bin/python3"), "outside fixture").unwrap();
            std::os::unix::fs::symlink(&temp, tools.join("outside")).unwrap();
            assert!(
                store_python(&tools, &json!({"packages":{"python":{"entry":"outside"}}})).is_err()
            );
        }
        std::fs::remove_dir_all(temp).unwrap();
    }
}
