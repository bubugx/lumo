//! One policy for user-owned deliverables and disposable execution scratch space.
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{LazyLock, Mutex},
};

pub(crate) fn valid_id(id: &str) -> Result<(), String> {
    if id.is_empty()
        || id.len() > 128
        || !id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err("会话标识无效".into());
    }
    Ok(())
}
pub(crate) fn managed_directory(file: &Path, group: &str, id: &str) -> Result<String, String> {
    if id.is_empty() || id.len() > 128 || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
    {
        return Err("目录标识无效".into());
    }
    let root = file
        .parent()
        .ok_or("应用目录不可用")?
        .join(group)
        .join(id);
    std::fs::create_dir_all(&root).map_err(|e| e.to_string())?;
    Ok(root.to_string_lossy().into())
}
pub fn session_content(cwd: &Path, session_id: &str) -> Result<PathBuf, String> {
    session_content_path(cwd, session_id, true)
}

pub(crate) fn existing_session_content(cwd: &Path, session_id: &str) -> Result<PathBuf, String> {
    session_content_path(cwd, session_id, false)
}

fn session_content_path(cwd: &Path, session_id: &str, create: bool) -> Result<PathBuf, String> {
    valid_id(session_id)?;
    // Resolve every intermediate directory to reject symlinks escaping the project.
    let base = cwd.canonicalize().map_err(|e| e.to_string())?;
    if base.file_name().and_then(|n| n.to_str()) == Some(session_id)
        && base
            .parent()
            .and_then(|p| p.file_name())
            .and_then(|n| n.to_str())
            == Some("chats")
    {
        return Ok(base);
    }
    let mut path = base.clone();
    let mut resolved = base.clone();
    for component in [".lumo", "sessions", session_id] {
        path.push(component);
        if create && !path.exists() {
            std::fs::create_dir(&path).map_err(|e| e.to_string())?;
        } else {
            resolved = path.canonicalize().map_err(|e| e.to_string())?;
            if !resolved.starts_with(&base) {
                return Err("项目 Lumo 目录不能指向项目外部".into());
            }
        }
    }
    Ok(if create { path } else { resolved })
}
pub fn artifacts(cwd: &Path, session_id: &str) -> Result<PathBuf, String> {
    let root = session_content(cwd, session_id)?;
    let path = root.join("artifacts");
    if path.exists() {
        let canonical = path.canonicalize().map_err(|e| e.to_string())?;
        if !canonical.starts_with(root.canonicalize().map_err(|e| e.to_string())?) {
            return Err("产物目录不能指向会话目录外部".into());
        }
    } else {
        std::fs::create_dir(&path).map_err(|e| e.to_string())?;
    }
    Ok(path)
}
pub fn run_artifacts(cwd: &Path, session_id: &str, run_id: &str) -> Result<PathBuf, String> {
    valid_id(run_id)?;
    let root = artifacts(cwd, session_id)?;
    let path = root.join(run_id);
    if path.exists() {
        let actual = path.canonicalize().map_err(|e| e.to_string())?;
        if !actual.starts_with(root.canonicalize().map_err(|e| e.to_string())?) {
            return Err("执行产物目录不能指向会话目录外部".into());
        }
    } else {
        std::fs::create_dir(&path).map_err(|e| e.to_string())?;
    }
    Ok(path)
}
static SCRATCH_USERS: LazyLock<Mutex<HashMap<PathBuf, usize>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

pub(crate) struct Scratch(PathBuf);

impl Scratch {
    pub(crate) fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let mut users = SCRATCH_USERS.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(count) = users.get_mut(&self.0) {
            *count -= 1;
            if *count == 0 {
                users.remove(&self.0);
            }
        }
    }
}

pub(crate) fn scratch_root() -> PathBuf {
    let temp = std::env::temp_dir();
    dunce::canonicalize(&temp).unwrap_or(temp).join("lumo")
}

pub(crate) fn scratch(session_id: &str) -> Result<Scratch, String> {
    scratch_at(&scratch_root(), session_id)
}

pub(crate) fn scratch_at(root: &Path, session_id: &str) -> Result<Scratch, String> {
    valid_id(session_id)?;
    let path = root.join(std::process::id().to_string()).join(session_id);
    let mut users = SCRATCH_USERS.lock().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&path).map_err(|e| e.to_string())?;
    *users.entry(path.clone()).or_default() += 1;
    Ok(Scratch(path))
}

pub(crate) fn retire_scratch(path: &Path, retired: &Path) -> std::io::Result<bool> {
    let users = SCRATCH_USERS.lock().map_err(|_| std::io::Error::other("临时目录忙碌"))?;
    if users.contains_key(path) {
        return Ok(false);
    }
    std::fs::rename(path, retired)?;
    Ok(true)
}
pub fn instructions(artifacts: &Path, scratch: &Path) -> String {
    format!("[Lumo 文件归属]\n本次任务的需求文档、设计稿、PPT、PDF、表格等新交付物默认保存到 {}。用户指定路径优先；对项目已有文件的修改保留原位置，不要复制或搬迁。中间脚本、转换图片、下载缓存等可丢弃文件放到 {}，不要把唯一交付物放在临时目录。最终回复用 Markdown 链接列出实际生成的交付文件；未生成的文件不要宣称完成。", artifacts.display(), scratch.display())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn output_is_scoped_and_rejects_traversal() {
        let root = std::env::temp_dir().join(format!("lumo-layout-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        assert_eq!(
            artifacts(&root, "session-1").unwrap(),
            root.canonicalize()
                .unwrap()
                .join(".lumo/sessions/session-1/artifacts")
        );
        assert!(artifacts(&root, "../escape").is_err());
        std::fs::remove_dir_all(root).unwrap();
    }
    #[cfg(unix)]
    #[test]
    fn output_rejects_external_symlink() {
        let root = std::env::temp_dir().join(format!("lumo-layout-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        std::os::unix::fs::symlink(std::env::temp_dir(), root.join(".lumo")).unwrap();
        assert!(artifacts(&root, "session-1").is_err());
        std::fs::remove_dir_all(root).unwrap();
    }
}

/// Inspect explicit links and the current session's output folder; never crawl the project.
pub fn list_artifacts(
    cwd: &str,
    session_id: &str,
    run_id: Option<&str>,
    paths: &[String],
) -> Result<Vec<serde_json::Value>, String> {
    valid_id(session_id)?;
    let mut candidates: std::collections::BTreeSet<String> =
        paths.iter().take(200).cloned().collect();
    let base = Path::new(cwd);
    let output = if base.file_name().and_then(|n| n.to_str()) == Some(session_id)
        && base
            .parent()
            .and_then(|p| p.file_name())
            .and_then(|n| n.to_str())
            == Some("chats")
    {
        "artifacts".into()
    } else {
        format!(".lumo/sessions/{session_id}/artifacts")
    };
    fn walk(
        base: &str,
        relative: &str,
        depth: usize,
        candidates: &mut std::collections::BTreeSet<String>,
    ) {
        if depth > 4 || candidates.len() >= 200 {
            return;
        }
        let Ok(path) = crate::storage::within(base, relative) else {
            return;
        };
        let Ok(entries) = std::fs::read_dir(path) else {
            return;
        };
        for entry in entries.flatten().take(200) {
            if candidates.len() >= 200 {
                break;
            }
            let Ok(meta) = entry.file_type() else {
                continue;
            };
            if meta.is_symlink() {
                continue;
            }
            let next = format!("{relative}/{}", entry.file_name().to_string_lossy());
            if meta.is_dir() {
                walk(base, &next, depth + 1, candidates);
            } else if meta.is_file() {
                candidates.insert(next);
            }
        }
    }
    if let Some(run) = run_id {
        valid_id(run)?;
        walk(cwd, &format!("{output}/{run}"), 0, &mut candidates);
    }
    // Explicit Markdown links can be absolute while Git and the run inventory
    // report the same file relative to the workspace. Keep the relative entry.
    let mut candidates: Vec<_> = candidates.into_iter().collect();
    candidates.sort_by_key(|path| Path::new(path).is_absolute());
    let mut seen = std::collections::HashSet::new();
    Ok(candidates.into_iter().filter_map(|path| {
        let resolved = crate::storage::within(cwd, &path).ok()?;
        let meta = std::fs::metadata(&resolved).ok()?;
        if !meta.is_file() || !seen.insert(resolved) {
            return None;
        }
        let modified = meta.modified().ok()
            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|time| time.as_millis() as u64);
        Some(serde_json::json!({"path": path, "size": meta.len(), "modified": modified}))
    }).collect())
}

pub fn attachment_root(state_file: &Path, session_id: Option<&str>) -> Result<PathBuf, String> {
    let root = state_file.parent().ok_or("用户数据目录不存在")?;
    let Some(id) = session_id else {
        return Ok(root.to_path_buf());
    };
    valid_id(id)?;
    let state: serde_json::Value =
        serde_json::from_slice(&std::fs::read(state_file).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?;
    let Some(session) = state["sessions"]
        .as_array()
        .and_then(|items| items.iter().find(|s| s["id"] == id))
    else {
        return Ok(root.to_path_buf());
    };
    let project = state["workspaces"]
        .as_array()
        .and_then(|items| items.iter().find(|w| w["id"] == session["workspaceId"]));
    if let Some(home) = project.filter(|project| project["roots"].is_array()) {
        return session_content(&crate::projects::managed_home(root, home["id"].as_str().ok_or("项目标识无效")?)?, id);
    }
    if let Some(cwd) = project.and_then(|project| project["path"].as_str()) {
        return session_content(Path::new(cwd), id);
    }
    let directory = root.join("chats").join(id);
    std::fs::create_dir_all(&directory).map_err(|e| e.to_string())?;
    Ok(directory)
}

pub(crate) fn project_home_for_session(
    state_file: &Path,
    session_id: &str,
) -> Result<Option<PathBuf>, String> {
    let state = crate::plugin_authorization::read(state_file)?;
    let Some(project) = project_for_session(&state, session_id) else {
        return Ok(None);
    };
    managed_project_home(state_file, project)
}

fn project_for_session<'a>(
    state: &'a serde_json::Value,
    session_id: &str,
) -> Option<&'a serde_json::Value> {
    let session = state["sessions"]
        .as_array()?
        .iter()
        .find(|session| session["id"] == session_id)?;
    state["workspaces"]
        .as_array()?
        .iter()
        .find(|project| project["id"] == session["workspaceId"])
}

fn managed_project_home(
    state_file: &Path,
    project: &serde_json::Value,
) -> Result<Option<PathBuf>, String> {
    if !project["roots"].is_array() {
        return Ok(None);
    }
    let root = state_file.parent().ok_or("应用目录不可用")?;
    let id = project["id"].as_str().ok_or("项目标识无效")?;
    crate::projects::managed_home(root, id).map(Some)
}

pub(crate) fn project_content_roots(
    state_file: &Path,
    session_id: &str,
) -> Result<Vec<PathBuf>, String> {
    // Artifact lookups only need saved project metadata, even on large histories.
    let state = crate::plugin_authorization::read(state_file)?;
    let Some(project) = project_for_session(&state, session_id) else {
        return Ok(vec![]);
    };
    let mut roots: Vec<_> = managed_project_home(state_file, project)?.into_iter().collect();
    if let Some(legacy) = project["legacyPath"].as_str().map(PathBuf::from) {
        if legacy.is_absolute() && !roots.contains(&legacy) {
            roots.push(legacy);
        }
    }
    Ok(roots)
}

#[cfg(test)]
mod artifact_tests {
    #[test]
    fn logical_project_content_locations_keep_legacy_deliveries_after_mount_removal() {
        let root = std::env::temp_dir().join(format!("lumo-project-content-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let legacy = root.join("legacy");
        std::fs::create_dir_all(&legacy).unwrap();
        let file = root.join("workspace.json");
        std::fs::write(&file, serde_json::json!({"workspaces":[{"id":"project","path":"/unused","roots":[],"legacyPath":legacy}],"sessions":[{"id":"chat","workspaceId":"project"}]}).to_string()).unwrap();
        let home = super::project_home_for_session(&file, "chat").unwrap().unwrap();
        assert_eq!(super::project_content_roots(&file, "chat").unwrap(), vec![home.clone(), legacy.clone()]);
        for base in [&home, &legacy] {
            let output = super::run_artifacts(base, "chat", "run").unwrap();
            std::fs::write(output.join("report.md"), "retained").unwrap();
            assert_eq!(super::list_artifacts(base.to_str().unwrap(), "chat", Some("run"), &[]).unwrap().len(), 1);
        }
        let replacement = root.join("new-legacy");
        crate::storage::save(&file, &serde_json::json!({
            "workspaces": [{"id":"project","roots":[],"legacyPath":replacement}],
            "sessions": [{"id":"chat","workspaceId":"project"}],
        })).unwrap();
        assert_eq!(
            super::project_content_roots(&file, "chat").unwrap(),
            vec![home, replacement]
        );
        assert!(super::project_content_roots(&file, "unknown").unwrap().is_empty());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn discovers_only_requested_run_and_confines_explicit_links() {
        let root = std::env::temp_dir().join(format!("lumo-artifact-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        let a = super::run_artifacts(&root, "s", "a").unwrap();
        let b = super::run_artifacts(&root, "s", "b").unwrap();
        std::fs::write(a.join("brief.md"), "hello").unwrap();
        std::fs::write(b.join("deck.pptx"), "other").unwrap();
        std::fs::write(root.join("brief.md"), "different file, same name").unwrap();
        let list = super::list_artifacts(
            root.to_str().unwrap(),
            "s",
            Some("a"),
            &[
                "../escape.pdf".into(),
                "missing.pdf".into(),
                a.join("brief.md").to_string_lossy().into_owned(),
                "brief.md".into(),
            ],
        )
        .unwrap();
        assert_eq!(list.len(), 2);
        assert!(list[0]["path"].as_str().unwrap().ends_with("a/brief.md"));
        assert_eq!(list[1]["path"], "brief.md");
        std::fs::remove_dir_all(root).unwrap();
    }
}
