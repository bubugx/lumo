//! Desktop viewer paths and session-scoped write authorization.
use serde_json::Value;
use std::path::{Path, PathBuf};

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
    let root = snapshot["workspaces"]
        .as_array()
        .and_then(|items| items.iter().find(|w| w["id"] == session["workspaceId"]))
        .and_then(|w| w["path"].as_str())
        .or_else(|| session["directory"].as_str())
        .filter(|s| !s.is_empty());
    let base = root.unwrap_or(cwd);
    let target = preview_path(base, path)?;
    if session["permissionMode"] == "full" {
        return Ok(target);
    }
    let root = root.ok_or("编辑文件需要会话目录，或将当前会话设为完全访问")?;
    crate::storage::within(root, &target.to_string_lossy()).map_err(|_| {
        "当前模式只能编辑会话工作区内的文件；查看不受此限制，编辑工作区外文件请切换为完全访问"
            .into()
    })
}

#[cfg(test)]
mod tests {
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
