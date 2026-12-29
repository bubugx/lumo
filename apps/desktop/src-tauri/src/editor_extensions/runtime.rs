use super::*;
use sha2::{Digest, Sha256};
use tokio::io::{AsyncWriteExt, BufWriter};

pub(super) fn manifest() -> Value {
    serde_json::from_str(include_str!("runtime.json")).expect("pinned editor runtime")
}

pub(super) fn platform() -> String {
    format!("{}-{}", std::env::consts::OS, std::env::consts::ARCH)
}

pub(super) fn node(root: &Path) -> PathBuf {
    root.join(if cfg!(windows) {
        "lib/node.exe"
    } else {
        "lib/node"
    })
}

pub(super) fn installed(base: &Path) -> Option<PathBuf> {
    #[cfg(debug_assertions)]
    if let Some(root) = std::env::var_os("LUMO_EDITOR_RUNTIME").map(PathBuf::from) {
        if node(&root).is_file() && root.join("out/node/entry.js").is_file() {
            return Some(root);
        }
    }
    let config = manifest();
    let root = base.join("runtime").join(config["version"].as_str()?);
    (node(&root).is_file()
        && root.join("out/node/entry.js").is_file()
        && root.join(".verified").is_file())
    .then_some(root)
}

fn progress(app: &AppHandle, phase: &str, bytes: u64, total: Option<u64>) {
    let _ = app.emit_to(
        "main",
        "editor-extensions-progress",
        json!({"phase":phase,"bytes":bytes,"total":total}),
    );
}

pub(super) async fn ensure(app: &AppHandle, state: &Hosts, base: &Path) -> Result<PathBuf, String> {
    let _permit = state.install.lock().await;
    if let Some(root) = installed(base) {
        return Ok(root);
    }
    state.cancel.store(false, Ordering::Relaxed);
    let config = manifest();
    let asset = &config["assets"][platform()];
    let name = asset["name"]
        .as_str()
        .ok_or("当前系统尚无可用的编辑器扩展环境")?;
    let expected = asset["sha256"].as_str().unwrap().to_owned();
    let version = config["version"].as_str().unwrap();
    let destination = base.join("runtime").join(version);
    let stage = base
        .join("runtime")
        .join(format!(".prepare-{}", uuid::Uuid::new_v4().simple()));
    tokio::fs::create_dir_all(&stage)
        .await
        .map_err(|e| e.to_string())?;
    let archive = stage.join("runtime.tar.gz");
    let result = async {
        let url = reqwest::Url::parse(&format!(
            "https://github.com/coder/code-server/releases/download/v{version}/{name}"
        ))
        .unwrap();
        let client = crate::network::builder(&url)
            .connect_timeout(Duration::from_secs(20))
            .build()
            .map_err(|e| e.to_string())?;
        progress(app, "download", 0, None);
        let mut response = tokio::time::timeout(Duration::from_secs(45), client.get(url).send())
            .await
            .map_err(|_| "连接编辑器下载服务超时，请重试")?
            .map_err(|e| format!("下载编辑器环境失败：{e}"))?
            .error_for_status()
            .map_err(|e| e.to_string())?;
        let total = response.content_length();
        if total.is_some_and(|length| length > 400 * 1024 * 1024) {
            return Err("编辑器环境超过下载大小限制".into());
        }
        let file = tokio::fs::File::create(&archive)
            .await
            .map_err(|e| e.to_string())?;
        let mut file = BufWriter::with_capacity(1024 * 1024, file);
        let mut hash = Sha256::new();
        let mut bytes = 0;
        let mut last = Instant::now() - Duration::from_secs(1);
        progress(app, "download", bytes, total);
        while let Some(chunk) = tokio::time::timeout(Duration::from_secs(45), response.chunk())
            .await
            .map_err(|_| "下载编辑器环境超时，请重试")?
            .map_err(|e| e.to_string())?
        {
            if state.cancel.load(Ordering::Relaxed) {
                return Err("已取消准备编辑器环境".into());
            }
            bytes += chunk.len() as u64;
            if bytes > 400 * 1024 * 1024 {
                return Err("编辑器环境超过下载大小限制".into());
            }
            hash.update(&chunk);
            file.write_all(&chunk).await.map_err(|e| e.to_string())?;
            if last.elapsed() >= Duration::from_millis(200) {
                progress(app, "download", bytes, total);
                last = Instant::now();
            }
        }
        file.flush().await.map_err(|e| e.to_string())?;
        drop(file);
        if format!("{:x}", hash.finalize()) != expected {
            return Err("编辑器环境完整性校验失败，请重新下载".into());
        }
        progress(app, "extract", bytes, total);
        let source = archive.clone();
        let unpack = stage.join("unpack");
        let unpack_target = unpack.clone();
        let progress_app = app.clone();
        tokio::task::spawn_blocking(move || {
            extract(&source, &unpack_target, |files| {
                let _ = progress_app.emit_to(
                    "main",
                    "editor-extensions-progress",
                    json!({"phase":"extract","bytes":bytes,"total":total,"files":files}),
                );
            })
        })
        .await
        .map_err(|e| e.to_string())??;
        if state.cancel.load(Ordering::Relaxed) {
            return Err("已取消准备编辑器环境".into());
        }
        let mut entries = tokio::fs::read_dir(&unpack)
            .await
            .map_err(|e| e.to_string())?;
        let root = entries
            .next_entry()
            .await
            .map_err(|e| e.to_string())?
            .ok_or("编辑器环境缺少目录")?
            .path();
        if entries
            .next_entry()
            .await
            .map_err(|e| e.to_string())?
            .is_some()
            || !node(&root).is_file()
            || !root.join("out/node/entry.js").is_file()
        {
            return Err("编辑器环境格式无效".into());
        }
        tokio::fs::write(root.join(".verified"), expected)
            .await
            .map_err(|e| e.to_string())?;
        if destination.exists() {
            tokio::fs::remove_dir_all(&destination)
                .await
                .map_err(|e| e.to_string())?;
        }
        tokio::fs::rename(&root, &destination)
            .await
            .map_err(|e| e.to_string())?;
        progress(app, "ready", bytes, total);
        Ok(destination)
    }
    .await;
    let _ = tokio::fs::remove_dir_all(stage).await;
    result
}

fn extract(source: &Path, destination: &Path, mut update: impl FnMut(usize)) -> Result<(), String> {
    std::fs::create_dir_all(destination).map_err(|e| e.to_string())?;
    let input = std::io::BufReader::with_capacity(
        256 * 1024,
        std::fs::File::open(source).map_err(|e| e.to_string())?,
    );
    let mut archive = tar::Archive::new(flate2::read::GzDecoder::new(input));
    let mut total = 0u64;
    let mut count = 0usize;
    let mut last = Instant::now();
    for entry in archive.entries().map_err(|e| e.to_string())? {
        let mut entry = entry.map_err(|e| e.to_string())?;
        count += 1;
        total = total.saturating_add(entry.size());
        if count > 100_000 || total > 2 * 1024 * 1024 * 1024 {
            return Err("编辑器环境解压超过大小限制".into());
        }
        if !entry.unpack_in(destination).map_err(|e| e.to_string())? {
            return Err("编辑器环境包含工作目录外的路径".into());
        }
        if last.elapsed() >= Duration::from_millis(200) {
            update(count);
            last = Instant::now();
        }
    }
    update(count);
    Ok(())
}

pub(super) fn write_if_changed(path: PathBuf, content: &str) -> Result<(), String> {
    if std::fs::read(&path).ok().as_deref() != Some(content.as_bytes()) {
        // Replacing the file also invalidates the upstream extension directory scan cache.
        let temporary = path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
        let result =
            std::fs::write(&temporary, content).and_then(|_| std::fs::rename(&temporary, path));
        if let Err(error) = result {
            let _ = std::fs::remove_file(temporary);
            return Err(error.to_string());
        }
    }
    Ok(())
}

pub(super) fn configure(base: &Path, workspace: &Path) -> Result<PathBuf, String> {
    let profile = base.join("workspaces").join(format!(
        "{:x}",
        Sha256::digest(workspace.to_string_lossy().as_bytes())
    ));
    let user = profile.join("User");
    std::fs::create_dir_all(&user).map_err(|e| e.to_string())?;
    let settings = user.join("settings.json");
    let gitlens_installed = std::fs::read_dir(base.join("extensions"))
        .into_iter()
        .flatten()
        .filter_map(Result::ok)
        .any(|entry| {
            entry.file_name().to_string_lossy().starts_with("eamodio.gitlens-")
                && entry.path().join("package.json").is_file()
        });
    if !settings.exists() {
        crate::storage::save(
            &settings,
            &json!({
                "workbench.startupEditor":"none", "workbench.editor.showTabs":"none",
                "workbench.activityBar.location":"hidden", "workbench.statusBar.visible":false,
                "window.menuBarVisibility":"hidden", "window.commandCenter":false,
                "window.customTitleBarVisibility":"never", "workbench.editor.editorActionsLocation":"hidden",
                "workbench.layoutControl.enabled":false, "workbench.tips.enabled":false,
                "workbench.secondarySideBar.defaultVisibility":"hidden",
                "workbench.colorTheme":"Lumo Light",
                "editor.minimap.enabled":false, "editor.fontSize":13, "editor.scrollBeyondLastLine":false,
                "telemetry.telemetryLevel":"off", "update.mode":"none", "extensions.autoCheckUpdates":false,
                "extensions.autoUpdate":false, "typescript.tsserver.maxTsServerMemory":1024,
                "chat.disableAIFeatures":true, "chat.agent.enabled":false,
                "task.allowAutomaticTasks":"off", "git.enabled":gitlens_installed,
                "files.watcherExclude":{"**/.git/**":true,"**/node_modules/**":true,"**/target/**":true},
                "search.exclude":{"**/node_modules":true,"**/target":true,"**/.git":true}
            }),
        )?;
    } else if gitlens_installed {
        // GitLens activates during startup, before the file viewer can open its view.
        let current = std::fs::read(&settings)
            .ok()
            .and_then(|contents| serde_json::from_slice::<Value>(&contents).ok());
        if let Some(mut current) = current.filter(|value| value["git.enabled"] == false) {
            current["git.enabled"] = json!(true);
            crate::storage::save(&settings, &current)?;
        }
    }
    let extension = base.join("extensions/lumo.lumo-editor-bridge-1.0.0");
    std::fs::create_dir_all(&extension).map_err(|e| e.to_string())?;
    std::fs::create_dir_all(extension.join("themes")).map_err(|e| e.to_string())?;
    write_if_changed(extension.join("themes/light.json"), include_str!("../../../../../packages/design-tokens/editor-light.json"))?;
    write_if_changed(extension.join("themes/dark.json"), include_str!("../../../../../packages/design-tokens/editor-dark.json"))?;
    write_if_changed(
        extension.join("package.json"),
        include_str!("extension.json"),
    )?;
    write_if_changed(
        extension.join("extension.cjs"),
        include_str!(concat!(env!("OUT_DIR"), "/editor_extensions/extension.cjs")),
    )?;
    write_if_changed(profile.join("config.yaml"), "auth: password\n")?;
    write_if_changed(
        profile.join("launcher.cjs"),
        include_str!(concat!(env!("OUT_DIR"), "/editor_extensions/launcher.cjs")),
    )?;
    super::localization::configure(base, &profile)?;
    Ok(profile)
}

pub(super) fn command(runtime: &Path, base: &Path, profile: &Path) -> tokio::process::Command {
    let mut command = tokio::process::Command::new(node(runtime));
    // code-server's PORT overrides --bind-addr; parent editor IPC/auth settings must not leak in.
    for (key, _) in std::env::vars_os() {
        if key
            .to_str()
            .is_some_and(|name| name.starts_with("CODE_SERVER_") || name.starts_with("VSCODE_"))
        {
            command.env_remove(key);
        }
    }
    let no_proxy = format!(
        "{},127.0.0.1,localhost",
        std::env::var("NO_PROXY")
            .or_else(|_| std::env::var("no_proxy"))
            .unwrap_or_default()
    );
    command
        .arg(profile.join("launcher.cjs"))
        .arg(runtime.join("out/node/entry.js"))
        .arg("--user-data-dir")
        .arg(profile)
        .arg("--extensions-dir")
        .arg(base.join("extensions"))
        .arg("--config")
        .arg(profile.join("config.yaml"))
        .arg("--disable-telemetry")
        .arg("--disable-update-check")
        .arg("--locale").arg("zh-cn")
        .env("NODE_OPTIONS", "--max-old-space-size=1024")
        .env("NO_PROXY", &no_proxy)
        .env("no_proxy", &no_proxy)
        .env_remove("VSCODE_IPC_HOOK_CLI")
        .env_remove("VSCODE_IPC_HOOK")
        .env_remove("CODE_SERVER_PARENT_PID")
        .env_remove("CODE_SERVER_HOST")
        .env_remove("PORT")
        .env_remove("HASHED_PASSWORD")
        .env_remove("LUMO_EDITOR_CLI")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    #[cfg(unix)]
    {
        command.process_group(0);
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.as_std_mut().creation_flags(0x08004000);
    }
    command
}

pub(super) fn port(profile: &Path) -> Result<u16, String> {
    let file = profile.join("port.json");
    let saved = std::fs::read(&file)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        .and_then(|value| value["port"].as_u64())
        .filter(|port| *port > 0 && *port <= u16::MAX as u64);
    let socket = tokio::net::TcpSocket::new_v4().map_err(|e| e.to_string())?;
    #[cfg(unix)]
    socket.set_reuseaddr(true).map_err(|e| e.to_string())?;
    socket
        .bind(std::net::SocketAddr::from((
            [127, 0, 0, 1],
            saved.unwrap_or(0) as u16,
        )))
        .map_err(|error| format!("扩展编辑器的本地端口暂被占用，请稍后重试：{error}"))?;
    let listener = socket.listen(1).map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    // A stable authority keeps VS Code's workspace identity and unsaved backups across restarts.
    if saved.is_none() {
        crate::storage::save(&file, &json!({"port":port}))?;
    }
    Ok(port)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[ignore = "requires the pinned official runtime archive"]
    fn official_archive_extracts_with_progress_and_an_executable_runtime() {
        let source = PathBuf::from(
            std::env::var_os("LUMO_EDITOR_QA_ARCHIVE").expect("official archive path"),
        );
        let temp =
            std::env::temp_dir().join(format!("lumo-editor-extract-{}", uuid::Uuid::new_v4()));
        let started = Instant::now();
        let mut previous = 0;
        let mut updates = 0;
        extract(&source, &temp, |count| {
            assert!(count >= previous);
            previous = count;
            updates += 1;
        })
        .unwrap();
        let elapsed = started.elapsed().as_secs_f64();
        let root = std::fs::read_dir(&temp)
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .path();
        let output = std::process::Command::new(node(&root))
            .arg("--version")
            .output()
            .unwrap();
        assert!(output.status.success());
        assert!(root.join("out/node/entry.js").is_file());
        assert!(previous > 1000 && updates > 1);
        println!("official archive extraction: {elapsed:.3}s, {previous} entries, {updates} progress updates");
        std::fs::remove_dir_all(temp).unwrap();
    }
    #[tokio::test]
    async fn workspace_port_is_stable_and_another_listener_cannot_silently_change_backup_identity()
    {
        let temp = std::env::temp_dir().join(format!("lumo-editor-port-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&temp).unwrap();
        let selected = port(&temp).unwrap();
        assert_eq!(port(&temp).unwrap(), selected);
        let occupied = std::net::TcpListener::bind(("127.0.0.1", selected)).unwrap();
        assert!(port(&temp).is_err());
        drop(occupied);
        assert_eq!(port(&temp).unwrap(), selected);
        std::fs::remove_dir_all(temp).unwrap();
    }
    #[test]
    fn pinned_runtime_has_every_supported_release_and_keeps_user_settings() {
        let config = manifest();
        for platform in [
            "macos-aarch64",
            "macos-x86_64",
            "linux-aarch64",
            "linux-x86_64",
            "windows-x86_64",
        ] {
            assert_eq!(
                config["assets"][platform]["sha256"].as_str().unwrap().len(),
                64
            );
        }
        let temp =
            std::env::temp_dir().join(format!("lumo-editor-config-{}", uuid::Uuid::new_v4()));
        let profile = configure(&temp, Path::new("/example")).unwrap();
        let bridge = temp.join("extensions/lumo.lumo-editor-bridge-1.0.0/package.json");
        let modified = std::fs::metadata(&bridge).unwrap().modified().unwrap();
        let settings = profile.join("User/settings.json");
        std::fs::write(&settings, "{\"editor.fontSize\":17}").unwrap();
        configure(&temp, Path::new("/example")).unwrap();
        assert_eq!(
            std::fs::metadata(&bridge).unwrap().modified().unwrap(),
            modified
        );
        std::fs::write(&bridge, "outdated manifest").unwrap();
        configure(&temp, Path::new("/example")).unwrap();
        assert_eq!(
            std::fs::read_to_string(&bridge).unwrap(),
            include_str!("extension.json")
        );
        assert_eq!(
            std::fs::read_to_string(settings).unwrap(),
            "{\"editor.fontSize\":17}"
        );
        std::fs::remove_dir_all(temp).unwrap();
    }
    #[test]
    fn extraction_rejects_oversized_archive_entries() {
        let temp =
            std::env::temp_dir().join(format!("lumo-editor-archive-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&temp).unwrap();
        let archive = temp.join("test.tgz");
        let output = flate2::write::GzEncoder::new(
            std::fs::File::create(&archive).unwrap(),
            flate2::Compression::fast(),
        );
        let mut tar = tar::Builder::new(output);
        let mut header = tar::Header::new_gnu();
        header.set_size(3 * 1024 * 1024 * 1024);
        header.set_mode(0o644);
        header.set_cksum();
        // Only the declared header is needed: extraction must reject it before reading payload.
        let _ = tar.append_data(&mut header, "runtime/large", &[][..]);
        tar.into_inner().unwrap().finish().unwrap();
        assert!(extract(&archive, &temp.join("out"), |_| {}).is_err());
        std::fs::remove_dir_all(temp).unwrap();
    }
    #[test]
    fn launcher_ignores_parent_port_host_and_password_overrides() {
        let command = command(
            Path::new("/runtime"),
            Path::new("/data"),
            Path::new("/profile"),
        );
        let environment: HashMap<_, _> = command.as_std().get_envs().collect();
        for key in [
            "PORT",
            "CODE_SERVER_HOST",
            "HASHED_PASSWORD",
            "CODE_SERVER_PARENT_PID",
            "VSCODE_IPC_HOOK_CLI",
        ] {
            assert_eq!(
                environment.get(std::ffi::OsStr::new(key)),
                Some(&None),
                "{key}"
            );
        }
    }
}
