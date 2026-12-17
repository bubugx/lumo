//! Desktop viewer paths and session-scoped write authorization.
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

/// Search unopened directories too, including session artifacts under .lumo.
/// Never follow links outside the selected workspace or scan dependency trees.
pub fn search_files(cwd: &str, query: &str) -> Result<Vec<Value>, String> {
    let root = std::fs::canonicalize(cwd).map_err(|e| e.to_string())?;
    let query = query.trim().to_lowercase();
    if query.is_empty() { return Ok(vec![]); }
    let mut dirs = std::collections::VecDeque::from([(root.clone(), 0usize)]);
    let mut files = vec![];
    let mut visited = 0;
    while let Some((dir, depth)) = dirs.pop_front() {
        let Ok(entries) = std::fs::read_dir(dir) else { continue; };
        for entry in entries.flatten() {
            visited += 1;
            if visited > 100_000 { break; }
            let Ok(kind) = entry.file_type() else { continue; };
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().to_string();
            if kind.is_symlink() { continue; }
            if kind.is_dir() {
                if depth < 32 && ![".git", "node_modules", "target", ".pnpm-store", ".runtime", "vendor"].contains(&name.as_str()) {
                    dirs.push_back((path, depth + 1));
                }
            } else if kind.is_file() {
                let relative = path.strip_prefix(&root).unwrap().to_string_lossy().replace('\\', "/");
                if relative.to_lowercase().contains(&query) {
                    files.push(json!({"name":name,"path":relative,"directory":false}));
                    if files.len() >= 200 { break; }
                }
            }
        }
        if visited > 100_000 || files.len() >= 200 { break; }
    }
    files.sort_by_key(|v| v["path"].as_str().unwrap_or("").to_lowercase());
    Ok(files)
}

/// Viewing an explicitly opened local file does not grant write access.
pub fn preview_path(cwd: &str, path: &str) -> Result<PathBuf, String> {
    if path.trim().is_empty() {
        return Err("请选择文件".into());
    }
    let target = Path::new(path);
    let target = if target.is_absolute() {
        target.to_path_buf()
    } else {
        if cwd.trim().is_empty() {
            return Err("相对路径需要会话目录，请使用文件的完整路径".into());
        }
        Path::new(cwd).join(target)
    };
    // A dangling link must not fall back to its lexical path and bypass the
    // write boundary when the eventual write follows that link.
    if std::fs::symlink_metadata(&target).is_ok_and(|m| m.file_type().is_symlink()) {
        return std::fs::canonicalize(&target).map_err(|e| e.to_string());
    }
    std::fs::canonicalize(&target)
        .or_else(|_| {
            target
                .parent()
                .ok_or_else(|| std::io::Error::other("文件目录不存在"))?
                .canonicalize()
                .map(|parent| parent.join(target.file_name().unwrap_or_default()))
        })
        .map_err(|e| e.to_string())
}

pub fn operation_path(
    cwd: &str,
    path: &str,
    mode: crate::types::PermissionMode,
) -> Result<PathBuf, String> {
    if mode == crate::types::PermissionMode::Full {
        preview_path(cwd, path)
    } else {
        crate::storage::within(cwd, path)
    }
}

pub fn write_path(
    snapshot: &Value,
    session_id: Option<&str>,
    cwd: &str,
    path: &str,
) -> Result<PathBuf, String> {
    let Some(id) = session_id else {
        return crate::storage::within(cwd, path);
    };
    let session = snapshot["sessions"]
        .as_array()
        .and_then(|items| items.iter().find(|s| s["id"] == id))
        .ok_or("会话不存在")?;
    let project_root = snapshot["workspaces"]
        .as_array()
        .and_then(|items| items.iter().find(|w| w["id"] == session["workspaceId"]))
        .and_then(|w| w["path"].as_str())
        .or_else(|| session["directory"].as_str())
        .filter(|s| !s.is_empty());
    let root = if session["inboxId"].is_string() {
        session["directory"].as_str().filter(|path| !path.is_empty()).or(project_root)
    } else { project_root };
    let base = root.unwrap_or(cwd);
    let target = preview_path(base, path)?;
    if session["permissionMode"] == "full" {
        return Ok(target);
    }
    if session["inboxId"].is_string() {
        for directory in session["projectDirectories"].as_array().into_iter().flatten()
            .filter_map(|project| project["path"].as_str())
            .chain(session["directory"].as_str())
        {
            if let Ok(path) = crate::storage::within(directory, &target.to_string_lossy()) { return Ok(path); }
        }
        return Err("当前任务只能编辑已绑定项目的执行目录内文件".into());
    }
    let root = root.ok_or("编辑文件需要会话目录，或将当前会话设为完全访问")?;
    crate::storage::within(root, &target.to_string_lossy()).map_err(|_| {
        "当前模式只能编辑会话工作区内的文件；查看不受此限制，编辑工作区外文件请切换为完全访问"
            .into()
    })
}

#[cfg(test)]
mod tests {
    #[test]
    fn searches_unexpanded_and_session_artifact_directories() {
        let root = std::env::temp_dir().join(format!("lumo-search-{}",uuid::Uuid::new_v4()));
        for dir in ["docs/nested", ".lumo/sessions/one/artifacts", "node_modules/pkg"] { std::fs::create_dir_all(root.join(dir)).unwrap(); }
        for path in ["docs/nested/方案.html", ".lumo/sessions/one/artifacts/方案.html", "node_modules/pkg/方案.html"] { std::fs::write(root.join(path), "test").unwrap(); }
        let results = super::search_files(root.to_str().unwrap(), "方案.html").unwrap();
        assert_eq!(results.len(), 2);
        assert!(results.iter().any(|r| r["path"].as_str().unwrap().starts_with(".lumo/")));
        std::fs::remove_dir_all(root).unwrap();
    }
    use super::*;
    use serde_json::json;
    #[test]
    fn preview_and_writes_follow_distinct_session_boundaries() {
        let root = std::env::temp_dir().join(format!("lumo-access-{}", uuid::Uuid::new_v4()));
        let workspace = root.join("workspace");
        let outside = root.join("outside");
        std::fs::create_dir_all(&workspace).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        let file = outside.join("notes.md");
        std::fs::write(&file, "read me").unwrap();
        let cwd = workspace.to_str().unwrap();
        let path = file.to_str().unwrap();
        let mut state = json!({"workspaces":[{"id":"w","path":cwd}],"sessions":[{"id":"s","workspaceId":"w","permissionMode":"auto"},{"id":"empty","permissionMode":"full"}]});
        assert_eq!(
            preview_path(cwd, path).unwrap(),
            file.canonicalize().unwrap()
        );
        assert!(preview_path("", path).is_ok());
        assert!(operation_path(cwd, path, crate::types::PermissionMode::Auto).is_err());
        assert!(operation_path("", path, crate::types::PermissionMode::Full).is_ok());
        assert!(
            write_path(&state, Some("s"), outside.to_str().unwrap(), path).is_err(),
            "caller cannot substitute a wider workspace"
        );
        assert!(write_path(&state, Some("s"), cwd, "local.md").is_ok());
        state["sessions"][0]["permissionMode"] = json!("full");
        assert!(write_path(&state, Some("s"), cwd, path).is_ok());
        assert!(write_path(&state, Some("empty"), "", path).is_ok());
        state["sessions"][1]["permissionMode"] = json!("auto");
        assert!(write_path(&state, Some("empty"), outside.to_str().unwrap(), path).is_err());
        assert!(write_path(&state, Some("missing"), cwd, path).is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&file, workspace.join("link.md")).unwrap();
            state["sessions"][0]["permissionMode"] = json!("ask");
            assert!(preview_path(cwd, "link.md").is_ok());
            assert!(write_path(&state, Some("s"), cwd, "link.md").is_err());
            std::os::unix::fs::symlink(outside.join("new.md"), workspace.join("dangling.md"))
                .unwrap();
            assert!(write_path(&state, Some("s"), cwd, "dangling.md").is_err());
            assert!(!outside.join("new.md").exists());
        }
        std::fs::remove_dir_all(root).unwrap();
    }
}
