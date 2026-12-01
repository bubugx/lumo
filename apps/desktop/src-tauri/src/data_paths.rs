//! One policy for user-owned deliverables and disposable execution scratch space.
use std::path::{Path, PathBuf};

fn valid_id(id: &str) -> Result<(), String> {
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
pub fn session_content(cwd: &Path, session_id: &str) -> Result<PathBuf, String> {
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
    for component in [".lumo", "sessions", session_id] {
        path.push(component);
        if path.exists() {
            let canonical = path.canonicalize().map_err(|e| e.to_string())?;
            if !canonical.starts_with(&base) {
                return Err("项目 Lumo 目录不能指向项目外部".into());
            }
        } else {
            std::fs::create_dir(&path).map_err(|e| e.to_string())?;
        }
    }
    Ok(path)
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
pub fn scratch(session_id: &str) -> Result<PathBuf, String> {
    valid_id(session_id)?;
    let path = std::env::temp_dir()
        .join("lumo")
        .join(std::process::id().to_string())
        .join(session_id);
    std::fs::create_dir_all(&path).map_err(|e| e.to_string())?;
    Ok(path)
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
        .and_then(|items| items.iter().find(|w| w["id"] == session["workspaceId"]))
        .and_then(|w| w["path"].as_str());
    if let Some(cwd) = project {
        return session_content(Path::new(cwd), id);
    }
    let directory = root.join("chats").join(id);
    std::fs::create_dir_all(&directory).map_err(|e| e.to_string())?;
    Ok(directory)
}

#[cfg(test)]
mod artifact_tests {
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
