use crate::{
    credentials,
    types::{Profile, Resource},
};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
};
pub(crate) fn model_credentials(root: &Path, id: &str) -> Result<credentials::Entry, String> {
    credentials::read_entry(root, &format!("model:{id}"))?.ok_or("没有保存 API Key".into())
}
pub(crate) fn load_model_credentials(root: &Path, profile: &mut Profile) -> Result<String, String> {
    let entry = model_credentials(root, &profile.id)?;
    profile.headers = entry.headers;
    Ok(entry.value)
}
#[cfg(test)]
pub fn set_key(root: &Path, id: &str, key: &str) -> Result<(), String> {
    set_model_credentials(root, id, Some(key), None)
}
pub(crate) fn model_headers(root: &Path, id: &str) -> Result<BTreeMap<String, String>, String> {
    Ok(credentials::read_entry(root, &format!("model:{id}"))?
        .map(|entry| entry.headers)
        .unwrap_or_default())
}
pub(crate) fn set_model_credentials(
    root: &Path,
    id: &str,
    key: Option<&str>,
    headers: Option<BTreeMap<String, String>>,
) -> Result<(), String> {
    static WRITES: Mutex<()> = Mutex::new(());
    let _write = WRITES.lock().map_err(|_| "模型凭据存储不可用")?;
    let id = format!("model:{id}");
    if key == Some("") {
        return credentials::write_entry(root, &id, None);
    }
    let mut entry = if key.is_some() && headers.is_some() {
        // A complete replacement can also repair a damaged credential file.
        credentials::Entry::default()
    } else {
        credentials::read_entry(root, &id)?.unwrap_or_default()
    };
    if let Some(key) = key {
        entry.value = key.into();
    }
    if let Some(headers) = headers {
        crate::model_gateway::configured_headers(&headers)?;
        entry.headers = headers;
    }
    if entry.value.is_empty() {
        return Err("没有保存 API Key".into());
    }
    credentials::write_entry(root, &id, Some(&entry))
}
pub fn save(path: &Path, value: &Value) -> Result<(), String> {
    prepare_save(path, value)?.commit(value)
}

pub(crate) struct PreparedSave {
    temporary: PathBuf,
    path: PathBuf,
    written: fs::File,
    committed: bool,
}

impl PreparedSave {
    pub(crate) fn commit(mut self, value: &Value) -> Result<(), String> {
        fs::rename(&self.temporary, &self.path).map_err(|e| e.to_string())?;
        self.committed = true;
        #[cfg(unix)]
        if let Some(parent) = self.path.parent() {
            fs::File::open(parent)
                .and_then(|file| file.sync_all())
                .map_err(|e| format!("文件已替换，但目录同步失败，请重新载入后确认保存状态：{e}"))?;
        }
        // fstat the owned file after rename: rename can update ctime. A later
        // atomic writer has a different inode, so remember still rejects it.
        if let Ok(metadata) = self.written.metadata() {
            crate::host_snapshot::remember_saved(&self.path, &metadata, value);
            crate::plugin_authorization::remember(&self.path, &metadata, value);
        }
        Ok(())
    }
}

impl Drop for PreparedSave {
    fn drop(&mut self) {
        if !self.committed {
            let _ = fs::remove_file(&self.temporary);
        }
    }
}

pub(crate) fn prepare_save(path: &Path, value: &Value) -> Result<PreparedSave, String> {
    use std::io::Write;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let tmp = path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
    let result = (|| {
        let mut options = fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&tmp).map_err(|e| e.to_string())?;
        if path.file_name().is_some_and(|name| name == "workspace.json") {
            let mut writer = std::io::BufWriter::with_capacity(64 * 1024, &mut file);
            serde_json::to_writer(&mut writer, value).map_err(|e| e.to_string())?;
            writer.flush().map_err(|e| e.to_string())?;
        } else {
            let bytes = serde_json::to_vec_pretty(value).map_err(|e| e.to_string())?;
            file.write_all(&bytes).map_err(|e| e.to_string())?;
        }
        file.sync_all().map_err(|e| e.to_string())?;
        let written = file;
        Ok(PreparedSave { temporary: tmp.clone(), path: path.to_path_buf(), written, committed: false })
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}
pub fn within(root: &str, relative: &str) -> Result<PathBuf, String> {
    let base = fs::canonicalize(root).map_err(|e| e.to_string())?;
    let path = base.join(relative);
    let resolved = fs::canonicalize(&path)
        .or_else(|_| {
            path.parent()
                .map(fs::canonicalize)
                .unwrap_or_else(|| Err(std::io::Error::other("无效路径")))
                .map(|p| p.join(path.file_name().unwrap_or_default()))
        })
        .map_err(|e| e.to_string())?;
    if !resolved.starts_with(&base) {
        return Err("路径超出了已选择的工作区".into());
    }
    Ok(resolved)
}
pub fn read_text(path: &Path) -> Result<String, String> {
    let meta = fs::metadata(path).map_err(|e| e.to_string())?;
    if meta.len() > crate::plugin_contract::contract().limits.asset_bytes as u64 {
        return Err("文件超过 2 MiB，请在编辑器中打开".into());
    }
    fs::read_to_string(path).map_err(|e| e.to_string())
}
fn resource_label(path: &Path, kind: &str, content: &str) -> String {
    if kind == "knowledge" {
        if let Some(name) = crate::knowledge::label(content) {
            return name;
        }
    }
    let stem = path.file_stem().unwrap_or_default().to_string_lossy();
    if kind == "mcp" {
        if let Some(name) = single_mcp_name(content) {
            return name;
        }
    }
    if let Some((name, _)) = stem.strip_prefix("import-").and_then(|s| {
        s.rsplit_once('-')
            .filter(|(_, hash)| hash.len() == 10 && hash.bytes().all(|c| c.is_ascii_hexdigit()))
    }) {
        return name.into();
    }
    stem.into()
}
fn single_mcp_name(content: &str) -> Option<String> {
    let value: Value = serde_json::from_str(content).ok()?;
    let servers = value.get("mcpServers").unwrap_or(&value).as_object()?;
    if servers.len() != 1 {
        return None;
    }
    let (name, config) = servers.iter().next()?;
    (!name.trim().is_empty() && config.is_object()).then(|| name.clone())
}
pub fn scan(cwd: &str) -> Vec<Resource> {
    let mut result = Vec::new();
    let managed = Path::new(cwd).join(crate::data_home::MARKER).is_file();
    for file in [
        "AGENTS.md",
        "AGENT.md",
        "CLAUDE.md",
        ".mcp.json",
        ".lumo/mcp.json",
        ".cursor/mcp.json",
        ".codebuddy/mcp.json",
        ".lumo/map.json",
        ".bearhub/mcp.json",
        ".bearhub/map.json",
    ] {
        if let Ok(path) = within(cwd, file) {
            if let Ok(content) = read_text(&path) {
                result.push(Resource {
                    id: path.to_string_lossy().into(),
                    name: if file.ends_with("mcp.json") {
                        single_mcp_name(&content).unwrap_or_else(|| file.into())
                    } else {
                        file.into()
                    },
                    kind: if file.ends_with(".md") {
                        "rule"
                    } else if file.contains("map.json") {
                        "map"
                    } else {
                        "mcp"
                    }
                    .into(),
                    path: path.to_string_lossy().into(),
                    content,
                    enabled: true,
                });
            }
        }
    }
    for (directory, kind) in [
        ("mcp", "mcp"),
        (".lumo/rules", "rule"),
        (".lumo/knowledge", "knowledge"),
        (".lumo/mcp", "mcp"),
        (".lumo/maps", "map"),
        (".bearhub/rules", "rule"),
        (".bearhub/mcp", "mcp"),
        (".bearhub/maps", "map"),
    ] {
        let directory = if managed {
            directory.strip_prefix(".lumo/").unwrap_or(directory)
        } else {
            directory
        };
        if let Ok(dir) = within(cwd, directory) {
            if let Ok(entries) = fs::read_dir(dir) {
                for entry in entries.flatten() {
                    let path = entry.path();
                    let expected = if kind == "rule" || kind == "knowledge" {
                        "md"
                    } else {
                        "json"
                    };
                    if path.extension().and_then(|e| e.to_str()) != Some(expected)
                        && !(kind == "knowledge"
                            && path.extension().and_then(|e| e.to_str()) == Some("json"))
                    {
                        continue;
                    }
                    if let Ok(path) = within(cwd, &path.to_string_lossy()) {
                        if let Ok(content) = read_text(&path) {
                            result.push(Resource {
                                id: path.to_string_lossy().into(),
                                name: resource_label(&path, kind, &content),
                                kind: kind.into(),
                                path: path.to_string_lossy().into(),
                                content,
                                enabled: true,
                            });
                        }
                    }
                }
            }
        }
    }
    let mut skill_paths = std::collections::HashSet::new();
    for dir in [
        "skills",
        ".lumo/skills",
        ".bearhub/skills",
        ".agents/skills",
        ".claude/skills",
        ".codex/skills",
        ".codebuddy/skills",
        ".cursor/skills",
        ".github/skills",
    ] {
        let dir = if managed {
            dir.strip_prefix(".lumo/").unwrap_or(dir)
        } else {
            dir
        };
        let Ok(path) = within(cwd, dir) else { continue; };
        let mut directories = std::collections::VecDeque::from([(path, 0)]);
        let mut visited = 0;
        while let Some((directory, depth)) = directories.pop_front() {
            let Ok(entries) = fs::read_dir(directory) else { continue; };
            for entry in entries.flatten() {
                visited += 1;
                if visited > 4_000 { break; }
                let Ok(kind) = entry.file_type() else { continue; };
                if kind.is_dir() && depth < 4 && !entry.file_name().to_string_lossy().starts_with('.') {
                    directories.push_back((entry.path(), depth + 1));
                }
                if entry.file_name() != "SKILL.md" { continue; }
                let Ok(path) = within(cwd, &entry.path().to_string_lossy()) else { continue; };
                if !skill_paths.insert(path.clone()) { continue; }
                let Ok(content) = read_text(&path) else { continue; };
                let name = crate::skills::metadata(&content).ok().and_then(|metadata| metadata.0)
                    .unwrap_or_else(|| path.parent().and_then(Path::file_name).unwrap_or_default().to_string_lossy().into());
                result.push(Resource {
                    id: path.to_string_lossy().into(), name, kind: "skill".into(),
                    path: path.to_string_lossy().into(), content, enabled: true,
                });
            }
            if visited > 4_000 { break; }
        }
    }
    result.sort_by(|a, b| a.path.cmp(&b.path));
    result.dedup_by(|a, b| a.path == b.path);
    result
}
fn plugin_icon_extension(path: &str) -> Result<&str, String> {
    if path.is_empty()
        || !Path::new(path)
            .components()
            .all(|c| matches!(c, std::path::Component::Normal(_)))
    {
        return Err("插件图标必须使用包内相对路径".into());
    }
    match path.rsplit('.').next().unwrap_or("") {
        "svg" => Ok("svg"),
        "png" => Ok("png"),
        "jpg" | "jpeg" => Ok("jpeg"),
        "webp" => Ok("webp"),
        _ => Err("插件图标支持 SVG、PNG、JPEG 和 WebP".into()),
    }
}
fn plugin_icon_data(directory: &str, manifest: &Value) -> Result<Option<String>, String> {
    use base64::Engine;
    let Some(icon) = manifest.get("icon") else {
        return Ok(None);
    };
    let path = icon.as_str().ok_or("插件 icon 必须是文件路径")?;
    let ext = plugin_icon_extension(path)?;
    let file = within(directory, path)?;
    if fs::metadata(&file).map_err(|e| e.to_string())?.len() > crate::plugin_contract::contract().limits.icon_bytes as u64 {
        return Err("插件图标不能超过 128 KiB".into());
    }
    let bytes = fs::read(file).map_err(|e| e.to_string())?;
    if ext == "svg" {
        let svg = std::str::from_utf8(&bytes).map_err(|_| "SVG 图标必须是 UTF-8")?;
        if !svg.contains("<svg") {
            return Err("SVG 图标格式无效".into());
        }
    } else if image::guess_format(&bytes).is_err() {
        return Err("插件图标格式无效".into());
    }
    Ok(Some(format!(
        "data:image/{};base64,{}",
        if ext == "svg" { "svg+xml" } else { ext },
        base64::engine::general_purpose::STANDARD.encode(bytes)
    )))
}
/// Write immutable assets first, then atomically switch the small manifest.
/// An interrupted update cannot mix the old script with the new panel. User
/// data stays at the stable plugins/<id>/data path throughout the update.
pub fn persist_plugin(root: &Path, plugin: &mut Value) -> Result<(), String> {
    use std::io::Write;
    let id = plugin["id"].as_str().ok_or("插件需要 id")?;
    if id.is_empty()
        || !id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '.')
        || id == "."
        || id == ".."
    {
        return Err("插件 ID 无效".into());
    }
    if !plugin["manifest"]["runtime"].is_null() {
        return Err("此版本已移除外部插件运行环境，请安装 JavaScript 版本插件".into());
    }
    let dir = root.join("plugins").join(id);
    let generation = uuid::Uuid::new_v4().to_string();
    let relative = format!("releases/{generation}");
    let releases = dir.join("releases");
    fs::create_dir_all(&releases).map_err(|e| e.to_string())?;
    let stage = releases.join(format!(".stage-{generation}"));
    fs::create_dir(&stage).map_err(|e| e.to_string())?;
    let write_synced = |path: &Path, bytes: &[u8]| -> Result<(), String> {
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(path)
            .map_err(|e| e.to_string())?;
        file.write_all(bytes)
            .and_then(|_| file.sync_all())
            .map_err(|e| e.to_string())
    };
    let result = (|| {
        let mut manifest = plugin["manifest"].clone();
        for (key, name, body) in [
            ("panel", "panel.html", "panelHtml"),
            ("entry", "index.js", "script"),
        ] {
            if manifest[key].is_string() {
                write_synced(
                    &stage.join(name),
                    plugin[body].as_str().unwrap_or("").as_bytes(),
                )?;
                manifest[key] = json!(format!("{relative}/{name}"));
            }
        }
        if let Some(icon) = manifest["icon"].as_str() {
            use base64::Engine;
            let ext = plugin_icon_extension(icon)?;
            let data = plugin["iconData"].as_str().ok_or("缺少插件图标内容")?;
            let encoded = data.split_once(',').ok_or("插件图标数据无效")?.1;
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(encoded)
                .map_err(|_| "插件图标数据无效")?;
            if bytes.len() > crate::plugin_contract::contract().limits.icon_bytes {
                return Err("插件图标不能超过 128 KiB".into());
            }
            let name = format!("icon.{ext}");
            write_synced(&stage.join(&name), &bytes)?;
            manifest["icon"] = json!(format!("{relative}/{name}"));
        }
        // The only visible switch is this manifest rename; older assets remain
        // available for readers that loaded the previous manifest.
        #[cfg(unix)]
        fs::File::open(&stage)
            .and_then(|f| f.sync_all())
            .map_err(|e| e.to_string())?;
        fs::rename(&stage, releases.join(&generation)).map_err(|e| e.to_string())?;
        #[cfg(unix)]
        fs::File::open(&releases)
            .and_then(|f| f.sync_all())
            .map_err(|e| e.to_string())?;
        let manifest_temp = dir.join(format!(".manifest-{generation}.json"));
        write_synced(
            &manifest_temp,
            &serde_json::to_vec_pretty(&manifest).map_err(|e| e.to_string())?,
        )?;
        fs::rename(&manifest_temp, dir.join("lumo.plugin.json")).map_err(|e| e.to_string())?;
        #[cfg(unix)]
        fs::File::open(&dir)
            .and_then(|f| f.sync_all())
            .map_err(|e| e.to_string())?;
        plugin["manifest"] = manifest;
        plugin["path"] = json!(dir);
        Ok(())
    })();
    let _ = fs::remove_dir_all(&stage);
    result
}
pub fn load_plugin(directory: &str) -> Result<Value, String> {
    let manifest_path = within(directory, "lumo.plugin.json")?;
    let manifest: Value =
        serde_json::from_str(&read_text(&manifest_path)?).map_err(|e| e.to_string())?;
    let id = manifest["id"].as_str().ok_or("插件需要 id")?;
    if id == "lumo.office" {
        return Err("协作办公室已停止提供".into());
    }
    if id.is_empty()
        || !id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '.')
    {
        return Err("插件 ID 无效".into());
    }
    if manifest["apiVersion"] != crate::plugin_contract::contract().api_version {
        return Err("插件需要 apiVersion: 1".into());
    }
    if let Some(contributes) = manifest.get("contributes") {
        let object = contributes
            .as_object()
            .ok_or("插件 contributes 必须是对象")?;
        for surface in ["sidebar", "tool"] {
            if let Some(value) = object.get(surface) {
                let contribution = value
                    .as_object()
                    .ok_or(format!("插件 contributes.{surface} 必须是对象"))?;
                let contribution_id = contribution["id"]
                    .as_str()
                    .ok_or(format!("插件 contributes.{surface} 需要 id"))?;
                if contribution_id.is_empty()
                    || contribution_id.len() > 80
                    || !contribution_id
                        .chars()
                        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.')
                {
                    return Err(format!("插件 contributes.{surface} 的 id 无效"));
                }
                let label = contribution["label"]
                    .as_str()
                    .ok_or(format!("插件 contributes.{surface} 需要 label"))?;
                if label.trim().is_empty() || label.len() > 80 {
                    return Err(format!("插件 contributes.{surface} 的 label 无效"));
                }
            }
        }
        if (object.contains_key("sidebar") || object.contains_key("tool"))
            && !manifest["panel"].is_string()
        {
            return Err("插件界面扩展需要 panel 文件".into());
        }
    }
    validate_plugin_compatibility(&manifest)?;
    crate::plugin_tools::validate(&manifest)?;
    crate::composer_references::validate(&manifest)?;
    if !manifest["panel"].is_string() && !manifest["entry"].is_string() {
        return Err("插件需要 panel 或 entry 文件".into());
    }
    let icon_data = plugin_icon_data(directory, &manifest)?;
    let panel = manifest["panel"]
        .as_str()
        .map(|s| within(directory, s).and_then(|p| read_text(&p)))
        .transpose()?
        .unwrap_or_default();
    let entry = manifest["entry"]
        .as_str()
        .map(|s| within(directory, s).and_then(|p| read_text(&p)))
        .transpose()?
        .unwrap_or_default();
    Ok(
        json!({"id":id,"path":fs::canonicalize(directory).map_err(|e|e.to_string())?,"manifest":manifest,"iconData":icon_data,"panelHtml":panel,"script":entry,"enabled":false}),
    )
}

pub(crate) fn sync_dev_plugins(file: &Path, host: &crate::host_store::HostStore, paths: &[String]) -> Result<(), String> {
    let local: Vec<_> = paths.iter().filter_map(|path| {
        match load_plugin(path) {
            Ok(plugin) => Some(plugin),
            Err(error) => {
                eprintln!("[Lumo] Skipped local development plugin {path}: {error}");
                None
            }
        }
    }).collect();
    let loaded = local.len();
    if loaded == 0 { return Ok(()); }
    let root = file.parent().ok_or("应用目录不存在")?;
    let mut snapshot = crate::host_snapshot::load_compact(file, host)?;
    if snapshot.is_null() {
        snapshot = json!({"version":1,"sessions":[],"workspaces":[],"agents":[],"profiles":[],"roles":[],"resources":[],"plugins":[]});
    }
    let installed = snapshot["plugins"].as_array_mut().ok_or("插件列表格式无效")?;
    let mut changed = false;
    for mut plugin in local {
        let existing = installed.iter_mut().find(|item| item["id"] == plugin["id"]);
        if existing.as_ref().is_some_and(|previous| {
            !permissions_already_installed(&previous["manifest"], &plugin["manifest"])
        }) {
            continue;
        }
        let dir = root.join("plugins").join(plugin["id"].as_str().ok_or("插件 ID 无效")?);
        let current = load_plugin(&dir.to_string_lossy()).ok();
        let matches = current.as_ref().is_some_and(|current| {
            let mut manifest = current["manifest"].clone();
            for asset in ["entry", "panel", "icon"] {
                if let Some(path) = manifest[asset].as_str() {
                    manifest[asset] = json!(path.rsplit('/').next());
                }
            }
            manifest == plugin["manifest"] && ["script", "panelHtml", "iconData"].iter().all(|key| current[*key] == plugin[*key])
        });
        if let Some(current) = current.filter(|_| matches) {
            plugin = current;
        } else {
            persist_plugin(root, &mut plugin)?;
        }
        if let Some(existing) = existing {
            for key in ["manifest", "path", "iconData"] {
                if existing[key] != plugin[key] {
                    existing[key] = plugin[key].clone();
                    changed = true;
                }
            }
        } else {
            plugin["enabled"] = json!(true);
            installed.push(plugin);
            changed = true;
        }
    }
    if changed {
        defer_managed_plugin_assets(file, &mut snapshot);
        let prepared = crate::host_snapshot::prepare_save(file, &mut snapshot)?;
        crate::host_snapshot::publish_save(file, host, &snapshot, prepared)?;
    }
    eprintln!("[Lumo] Loaded {loaded} local development plugins.");
    Ok(())
}
pub(crate) fn validate_plugin_compatibility(manifest: &Value) -> Result<(), String> {
    if let Some(required) = manifest.get("minimumClientVersion") {
        let required = required.as_str().ok_or("插件 minimumClientVersion 必须是版本号")?;
        let minimum = semver::Version::parse(required).map_err(|_| "插件最低客户端版本格式无效")?;
        let current = semver::Version::parse(env!("CARGO_PKG_VERSION")).expect("client version");
        if current < minimum {
            return Err(format!("此插件需要客户端 {required} 或更高版本，当前为 {current}。请先在设置 → 应用更新中更新客户端。"));
        }
    }
    let known = &crate::plugin_contract::contract().permissions;
    let permissions = manifest["permissions"].as_array().ok_or("插件需要 permissions 数组")?;
    for permission in permissions {
        let permission = permission.as_str().ok_or("插件权限必须为字符串")?;
        if !known.iter().any(|known| known == permission) {
            return Err(format!("当前客户端 {} 尚不支持插件能力「{permission}」。请先在设置 → 应用更新中更新客户端。这不是系统权限未开启，重新下载无法解决。", env!("CARGO_PKG_VERSION")));
        }
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    #[test]
    fn model_headers_are_private_and_survive_credential_updates() {
        let root = std::env::temp_dir().join(format!("lumo-model-headers-{}", uuid::Uuid::new_v4()));
        let mut profile: Profile = serde_json::from_value(json!({
            "id":"model","name":"Model","protocol":"openai","model":"test",
            "baseUrl":"https://example.test/v1","hasKey":true
        })).unwrap();
        assert!(profile.headers.is_empty());
        assert!(model_headers(&root, &profile.id).unwrap().is_empty());
        credentials::write(&root, "model:model", Some("legacy-key")).unwrap();
        assert_eq!(load_model_credentials(&root, &mut profile).unwrap(), "legacy-key");
        assert!(profile.headers.is_empty());

        let configured = BTreeMap::from([
            ("X-Api-Key".into(), "fixture-private-header".into()),
            ("User-Agent".into(), "fixture-user-agent".into()),
        ]);
        set_model_credentials(&root, &profile.id, None, Some(configured.clone())).unwrap();
        assert_eq!(load_model_credentials(&root, &mut profile).unwrap(), "legacy-key");
        assert_eq!(profile.headers, configured);
        assert_eq!(model_headers(&root, &profile.id).unwrap(), configured);
        assert_eq!(credentials::read(&root, "model:model").unwrap().as_deref(), Some("legacy-key"));
        let wire = serde_json::to_value(&profile).unwrap();
        let round_trip: Profile = serde_json::from_value(wire.clone()).unwrap();
        assert_eq!(round_trip.headers, configured);
        assert!(!format!("{profile:?}").contains("fixture-private-header"));

        let execution: crate::types::RunRequest = serde_json::from_value(json!({
            "runId":"run","sessionId":"session","cwd":"/tmp","prompt":"test",
            "agent":{"id":"codex","name":"Codex","command":"codex","args":[],"protocol":"codex"},
            "profile":wire,
        })).unwrap();
        let snapshot = serde_json::to_value(&execution).unwrap();
        assert!(snapshot["profile"].get("headers").is_none());
        assert_eq!(snapshot["profile"]["id"], "model");
        assert!(set_model_credentials(&root, &profile.id, Some("new-key"), Some(BTreeMap::from([
            ("invalid header name".into(), "hidden-value".into())
        ]))).is_err());
        assert_eq!(load_model_credentials(&root, &mut profile).unwrap(), "legacy-key");
        assert_eq!(profile.headers, configured);

        set_model_credentials(&root, &profile.id, Some("new-key"), Some(BTreeMap::new())).unwrap();
        assert_eq!(load_model_credentials(&root, &mut profile).unwrap(), "new-key");
        assert!(profile.headers.is_empty());
        set_model_credentials(&root, &profile.id, None, Some(configured)).unwrap();
        set_model_credentials(&root, &profile.id, Some(""), None).unwrap();
        assert!(model_credentials(&root, &profile.id).is_err());
        assert!(model_headers(&root, &profile.id).unwrap().is_empty());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn finds_nested_project_skills_and_standard_mcp_locations() {
        let root = std::env::temp_dir().join(format!("lumo-resource-scan-{}", uuid::Uuid::new_v4()));
        let skill = root.join("skills/tools/code-review");
        fs::create_dir_all(&skill).unwrap();
        fs::create_dir_all(root.join(".cursor")).unwrap();
        fs::write(skill.join("SKILL.md"), "---\nname: review\ndescription: Code review\n---\nReview").unwrap();
        fs::write(root.join(".cursor/mcp.json"), r#"{"mcpServers":{"example":{"command":"node"}}}"#).unwrap();
        let resources = scan(root.to_str().unwrap());
        assert!(resources.iter().any(|item| item.kind == "skill" && item.name == "review"));
        assert!(resources.iter().any(|item| item.kind == "mcp" && item.name == "example"));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn mcp_title_follows_the_saved_server_name() {
        let path = Path::new("old-name.json");
        assert_eq!(
            resource_label(path, "mcp", r#"{"mcpServers":{"new-name":{"command":"node"}}}"#),
            "new-name"
        );
        assert_eq!(
            resource_label(path, "mcp", r#"{"mcpServers":{"a":{},"b":{}}}"#),
            "old-name"
        );
    }


    use super::*;
    #[test]
    fn dev_plugins_skip_incompatible_or_missing_plugins_without_overwriting_installed_assets() {
        let root = std::env::temp_dir().join(format!("lumo-dev-plugins-{}", uuid::Uuid::new_v4()));
        let app = root.join("app");
        let good = root.join("good");
        let future = root.join("future");
        fs::create_dir_all(&app).unwrap();
        let host = crate::host_store::HostStore::open(&app.join("host-runtime")).unwrap();
        let file = app.join("workspace.json");
        for (directory, id, minimum) in [
            (&good, "test.ready", env!("CARGO_PKG_VERSION")),
            (&future, "test.future", "9999.0.0"),
        ] {
            fs::create_dir_all(directory).unwrap();
            fs::write(directory.join("index.js"), "console.log('latest')").unwrap();
            save(&directory.join("lumo.plugin.json"), &json!({
                "apiVersion":1,"id":id,"name":id,"version":"1.0.0",
                "minimumClientVersion":minimum,"permissions":[],"entry":"index.js"
            })).unwrap();
        }
        assert!(load_plugin(future.to_str().unwrap()).is_err());
        let paths = [&future, &root.join("missing"), &good].map(|path| path.to_string_lossy().into_owned());
        sync_dev_plugins(&file, &host, &paths).unwrap();
        let snapshot = crate::host_snapshot::load_compact(&file, &host).unwrap();
        assert_eq!(snapshot["plugins"].as_array().unwrap().len(), 1);
        assert_eq!(snapshot["plugins"][0]["id"], "test.ready");
        assert_eq!(snapshot["plugins"][0]["enabled"], true);
        let installed = app.join("plugins/test.ready");
        assert_eq!(load_plugin(installed.to_str().unwrap()).unwrap()["script"], "console.log('latest')");
        let previous = fs::read(&file).unwrap();
        let mut manifest: Value = serde_json::from_slice(&fs::read(good.join("lumo.plugin.json")).unwrap()).unwrap();
        manifest["minimumClientVersion"] = json!("9999.0.0");
        save(&good.join("lumo.plugin.json"), &manifest).unwrap();
        sync_dev_plugins(&file, &host, &paths).unwrap();
        assert_eq!(fs::read(&file).unwrap(), previous);
        assert_eq!(load_plugin(installed.to_str().unwrap()).unwrap()["script"], "console.log('latest')");
        manifest["minimumClientVersion"] = json!(env!("CARGO_PKG_VERSION"));
        manifest["version"] = json!("1.0.1");
        manifest["permissions"] = json!(["storage"]);
        save(&good.join("lumo.plugin.json"), &manifest).unwrap();
        sync_dev_plugins(&file, &host, &paths).unwrap();
        assert_eq!(fs::read(&file).unwrap(), previous);
        assert_eq!(load_plugin(installed.to_str().unwrap()).unwrap()["manifest"]["version"], "1.0.0");
        drop(host);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn rejects_traversal_and_symlinks() {
        let root = std::env::temp_dir().join(format!("lumo-path-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        fs::write(root.join("ok.md"), "safe").unwrap();
        assert!(within(root.to_str().unwrap(), "ok.md").is_ok());
        assert!(within(root.to_str().unwrap(), "../outside").is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink("/etc", root.join("escape")).unwrap();
            assert!(within(root.to_str().unwrap(), "escape/hosts").is_err());
        }
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn old_tool_registration_requires_plugin_upgrade() {
        let root = std::env::temp_dir().join(format!("lumo-plugin-upgrade-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        fs::write(root.join("index.js"), "console.log('old')").unwrap();
        save(
            &root.join("lumo.plugin.json"),
            &json!({
                "apiVersion": 1,
                "id": "old.tools",
                "name": "旧工具",
                "version": "1.0.0",
                "permissions": ["agent.tools"],
                "entry": "index.js",
                "contributes": {"agentTools": [{"name": "old", "method": "storage.get", "description": "old"}]}
            }),
        )
        .unwrap();
        let error = load_plugin(root.to_str().unwrap()).unwrap_err();
        assert!(error.contains("contributes.agentTools"));
        assert!(error.contains("升级"));
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn plugin_icon_persists_and_logic_needs_no_panel() {
        let root = std::env::temp_dir().join(format!("lumo-plugin-{}", uuid::Uuid::new_v4()));
        let source = root.join("source");
        let dest = root.join("app");
        fs::create_dir_all(&source).unwrap();
        let mut manifest = json!({"apiVersion":1,"id":"test.logic","name":"Logic","entry":"index.js","permissions":[],"icon":"logo.svg"});
        fs::write(source.join("index.js"), "console.log('ready')").unwrap();
        fs::write(source.join("logo.svg"),r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M1 1h20v20H1z"/></svg>"#).unwrap();
        save(&source.join("lumo.plugin.json"), &manifest).unwrap();
        let mut plugin = load_plugin(source.to_str().unwrap()).unwrap();
        assert!(plugin["iconData"]
            .as_str()
            .unwrap()
            .starts_with("data:image/svg+xml;base64,"));
        persist_plugin(&dest, &mut plugin).unwrap();
        let reloaded = load_plugin(dest.join("plugins/test.logic").to_str().unwrap()).unwrap();
        assert_eq!(reloaded["iconData"], plugin["iconData"]);
        for invalid in [
            "../logo.svg",
            "https://host/icon.png",
            "/tmp/icon.svg",
            "bad.txt",
        ] {
            manifest["icon"] = json!(invalid);
            save(&source.join("lumo.plugin.json"), &manifest).unwrap();
            assert!(load_plugin(source.to_str().unwrap()).is_err());
        }
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn plugin_update_commits_complete_generation_and_preserves_user_data() {
        let root =
            std::env::temp_dir().join(format!("lumo-plugin-atomic-{}", uuid::Uuid::new_v4()));
        let mut plugin = json!({"id":"test.atomic","manifest":{"id":"test.atomic","name":"测试","apiVersion":1,"version":"1.0.0","panel":"panel.html","entry":"index.js","permissions":[]},"panelHtml":"old panel","script":"old script"});
        persist_plugin(&root, &mut plugin).unwrap();
        let dir = root.join("plugins/test.atomic");
        let old = load_plugin(dir.to_str().unwrap()).unwrap();
        fs::create_dir_all(dir.join("data")).unwrap();
        fs::write(dir.join("data/notes.json"), "user notes").unwrap();
        let old_script = dir.join(old["manifest"]["entry"].as_str().unwrap());
        let mut broken = plugin.clone();
        broken["script"] = json!("partial script");
        broken["manifest"]["icon"] = json!("icon.svg");
        broken["iconData"] = json!("data:base64,invalid!");
        assert!(persist_plugin(&root, &mut broken).is_err());
        assert_eq!(
            load_plugin(dir.to_str().unwrap()).unwrap()["script"],
            "old script"
        );
        plugin["manifest"]["version"] = json!("2.0.0");
        plugin["script"] = json!("new script");
        plugin["panelHtml"] = json!("new panel");
        persist_plugin(&root, &mut plugin).unwrap();
        let new = load_plugin(dir.to_str().unwrap()).unwrap();
        assert_eq!(new["script"], "new script");
        assert_eq!(new["panelHtml"], "new panel");
        assert_eq!(new["manifest"]["version"], "2.0.0");
        assert_ne!(old["manifest"]["entry"], new["manifest"]["entry"]);
        assert_eq!(fs::read_to_string(old_script).unwrap(), "old script");
        assert_eq!(
            fs::read_to_string(dir.join("data/notes.json")).unwrap(),
            "user notes"
        );
        fs::remove_dir_all(root).unwrap();
    }
}

/// The installed generation is authoritative for code. A still-running older
/// window may save its previous script into workspace.json after installation.
/// Refresh only managed installations and never silently expand permissions.
/// Managed code already has a durable installation on disk. Keep only its
/// catalog metadata in the frontend snapshot; legacy external plugins retain
/// their embedded assets until explicitly installed into managed storage.
pub fn defer_managed_plugin_assets(file: &Path, snapshot: &mut Value) {
    let Some(root) = file.parent() else { return };
    let Some(plugins) = snapshot["plugins"].as_array_mut() else { return };
    for plugin in plugins {
        let Some(id) = plugin["id"].as_str() else { continue };
        if id.is_empty() || id=="." || id==".." || !id.chars().all(|c|c.is_ascii_alphanumeric()||c=='-'||c=='.') { continue; }
        let dir=root.join("plugins").join(id);
        let Ok(canonical)=fs::canonicalize(&dir) else {continue};
        if plugin["path"].as_str().and_then(|p|fs::canonicalize(p).ok()).as_ref()!=Some(&canonical) {continue;}
        let Ok(raw)=fs::read(dir.join("lumo.plugin.json")) else {continue};
        let Ok(manifest)=serde_json::from_slice::<Value>(&raw) else {continue};
        // Never discard an embedded fallback if its matching installed assets
        // are missing, unreadable, or belong to an unapproved newer manifest.
        if manifest!=plugin["manifest"] {continue;}
        let assets= ["entry","panel"].into_iter().filter_map(|key|manifest[key].as_str()).collect::<Vec<_>>();
        if assets.is_empty() || !assets.into_iter().all(|name|within(&dir.to_string_lossy(),name).ok().is_some_and(|path|path.is_file()&&fs::File::open(path).is_ok())) {continue;}
        plugin["script"]=json!(""); plugin["panelHtml"]=json!(""); plugin["assetsDeferred"]=json!(true);
    }
}

fn permissions_already_installed(previous: &Value, next: &Value) -> bool {
    previous["permissions"].as_array().is_some_and(|granted| {
        next["permissions"].as_array().is_some_and(|required| {
            required.iter().all(|permission| granted.contains(permission))
        })
    })
}

pub fn refresh_installed_plugins(file: &Path, snapshot: &mut Value) {
    let Some(root) = file.parent() else { return };
    let Some(plugins) = snapshot["plugins"].as_array_mut() else { return };
    // Remove the retired office panel from existing installations on startup.
    plugins.retain(|plugin| plugin["id"] != "lumo.office");
    for plugin in plugins {
        let Some(id) = plugin["id"].as_str() else { continue };
        if id.is_empty() || !id.chars().all(|c|c.is_ascii_alphanumeric() || c=='-' || c=='.') || id=="." || id==".." {continue;}
        let dir=root.join("plugins").join(id);
        let Ok(canonical)=fs::canonicalize(&dir) else {continue};
        if plugin["path"].as_str().and_then(|p|fs::canonicalize(p).ok()).as_ref()!=Some(&canonical){continue;}
        let Ok(raw)=fs::read(dir.join("lumo.plugin.json")) else {continue};
        let Ok(manifest)=serde_json::from_slice::<Value>(&raw) else {continue};
        if manifest==plugin["manifest"] {continue;}
        if !permissions_already_installed(&plugin["manifest"], &manifest) {continue;}
        let Ok(latest)=load_plugin(&canonical.to_string_lossy()) else {continue};
        if latest["id"]!=plugin["id"] {continue;}
        for key in ["manifest","script","panelHtml","iconData"] {plugin[key]=latest[key].clone();}
    }
}

#[cfg(test)]
mod installed_generation_tests {
    use super::*;
    #[test]
    fn retired_office_is_removed_from_saved_plugins() {
        let mut snapshot = json!({"plugins":[{"id":"lumo.office","enabled":true},{"id":"lumo.team-console","enabled":true}]});
        refresh_installed_plugins(Path::new("/unused/workspace.json"), &mut snapshot);
        assert_eq!(snapshot["plugins"], json!([{"id":"lumo.team-console","enabled":true}]));
    }
    #[test]
    fn installed_update_survives_old_window_save_without_enabling_or_expanding_permissions(){
        let root=std::env::temp_dir().join(format!("lumo-installed-generation-{}",uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        let mut plugin=json!({"id":"test.generation","manifest":{"id":"test.generation","name":"Test","apiVersion":1,"version":"1.0.0","entry":"index.js","permissions":["storage"]},"script":"old code","enabled":false});
        plugin["settings"]=json!({"backgroundOnly":true,"backgroundOnlyRevision":"user-choice"});
        persist_plugin(&root,&mut plugin).unwrap();let old=plugin.clone();plugin["manifest"]["version"]=json!("2.0.0");plugin["script"]=json!("new code");persist_plugin(&root,&mut plugin).unwrap();
        let mut snapshot=json!({"plugins":[old]});refresh_installed_plugins(&root.join("workspace.json"),&mut snapshot);
        assert_eq!(snapshot["plugins"][0]["script"],"new code");assert_eq!(snapshot["plugins"][0]["enabled"],false);
        assert_eq!(snapshot["plugins"][0]["settings"],json!({"backgroundOnly":true,"backgroundOnlyRevision":"user-choice"}));
        plugin["manifest"]["permissions"]=json!(["storage","design.write"]);plugin["script"]=json!("expanded permissions");persist_plugin(&root,&mut plugin).unwrap();
        refresh_installed_plugins(&root.join("workspace.json"),&mut snapshot);assert_eq!(snapshot["plugins"][0]["script"],"new code");
        fs::remove_dir_all(root).unwrap();
    }
}

#[cfg(test)]
mod deferred_plugin_tests {
    use super::*;
    #[test]
    fn defers_only_managed_installations_and_preserves_durable_code() {
        let root=std::env::temp_dir().join(format!("lumo-defer-{}",uuid::Uuid::new_v4()));
        let dir=root.join("plugins/demo.plugin"); fs::create_dir_all(&dir).unwrap();
        let manifest=json!({"entry":"index.js","panel":"panel.html"});
        fs::write(dir.join("lumo.plugin.json"),manifest.to_string()).unwrap();
        fs::write(dir.join("index.js"),"durable code").unwrap();
        fs::write(dir.join("panel.html"),"durable panel").unwrap();
        let mut snapshot=json!({"plugins":[
          {"id":"demo.plugin","path":dir,"manifest":manifest,"script":"durable code","panelHtml":"panel"},
          {"id":"external.plugin","path":root,"script":"legacy only copy","panelHtml":"legacy panel"},
          {"id":"../demo.plugin","path":root,"script":"invalid"}
        ]});
        defer_managed_plugin_assets(&root.join("workspace.json"),&mut snapshot);
        assert_eq!(snapshot["plugins"][0]["assetsDeferred"],true);
        assert_eq!(snapshot["plugins"][0]["script"],"");
        assert_eq!(snapshot["plugins"][1]["script"],"legacy only copy");
        assert_eq!(snapshot["plugins"][2]["script"],"invalid");
        assert_eq!(fs::read_to_string(dir.join("index.js")).unwrap(),"durable code");
        snapshot["plugins"][0]["script"]=json!("embedded fallback");
        snapshot["plugins"][0]["assetsDeferred"]=json!(false);
        fs::remove_file(dir.join("panel.html")).unwrap();
        defer_managed_plugin_assets(&root.join("workspace.json"),&mut snapshot);
        assert_eq!(snapshot["plugins"][0]["script"],"embedded fallback");
        fs::write(dir.join("panel.html"),"restored panel").unwrap();
        fs::write(dir.join("lumo.plugin.json"),json!({"entry":"index.js","panel":"panel.html","permissions":["new.permission"]}).to_string()).unwrap();
        defer_managed_plugin_assets(&root.join("workspace.json"),&mut snapshot);
        assert_eq!(snapshot["plugins"][0]["script"],"embedded fallback");
        fs::remove_dir_all(root).unwrap();
    }
}
