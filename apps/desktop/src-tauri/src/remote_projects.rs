use serde_json::{json, Value};
use std::path::{Path, PathBuf};
fn home() -> Result<PathBuf, String> {
    crate::user_home::directory()
}
pub fn validate(root: &Path, path: &str) -> Result<PathBuf, String> {
    let base = std::fs::canonicalize(root).map_err(|e| e.to_string())?;
    let selected = if path.is_empty() {
        base.clone()
    } else {
        std::fs::canonicalize(path).map_err(|e| e.to_string())?
    };
    if !selected.starts_with(&base) || !selected.is_dir() {
        return Err("只能选择电脑用户目录中的项目文件夹".into());
    }
    Ok(selected)
}
pub fn browse(path: &str) -> Result<Value, String> {
    let root = std::fs::canonicalize(home()?).map_err(|e| e.to_string())?;
    let selected = validate(&root, path)?;
    let mut entries = vec![];
    for entry in std::fs::read_dir(&selected)
        .map_err(|e| e.to_string())?
        .flatten()
        .take(2000)
    {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.')
            || matches!(
                name.as_str(),
                "node_modules" | "Library" | "AppData" | "target"
            )
        {
            continue;
        }
        if let Ok(path) = std::fs::canonicalize(entry.path()) {
            if path.starts_with(&root) && (path.is_dir() || path.is_file()) {
                entries.push(json!({"name":name,"kind":if path.is_dir(){"directory"}else{"file"},"path":path}));
            }
        }
    }
    entries.sort_by_key(|entry| {
        (
            entry["kind"] != "directory",
            entry["name"].as_str().unwrap_or("").to_lowercase(),
        )
    });
    let parent = if selected == root {
        None
    } else {
        selected.parent().map(|p| p.to_string_lossy().into_owned())
    };
    Ok(
        json!({"path":selected,"parent":parent,"name":selected.file_name().unwrap_or_default().to_string_lossy(),"entries":entries}),
    )
}
pub fn select(path: &str) -> Result<Value, String> {
    let root = std::fs::canonicalize(home()?).map_err(|e| e.to_string())?;
    let selected = std::fs::canonicalize(path).map_err(|e| e.to_string())?;
    if !selected.starts_with(root) {
        return Err("只能选择电脑用户目录中的项目".into());
    }
    target(&selected)
}
pub fn target(path: &Path) -> Result<Value, String> {
    let selected = std::fs::canonicalize(path).map_err(|e| e.to_string())?;
    let name = selected.file_name().unwrap_or_default().to_string_lossy();
    if selected.is_file() {
        Ok(
            json!({"path":selected.parent().ok_or("文件没有父目录")?,"name":name,"filePath":selected}),
        )
    } else if selected.is_dir() {
        Ok(json!({"path":selected,"name":name}))
    } else {
        Err("请选择普通文件或文件夹".into())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn remote_directory_selection_cannot_escape_user_scope() {
        let root = std::env::temp_dir().join(format!("lumo-projects-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(root.join("project")).unwrap();
        assert!(validate(&root, root.join("project").to_str().unwrap()).is_ok());
        assert!(validate(&root, root.parent().unwrap().to_str().unwrap()).is_err());
        let file = root.join("project/document.pdf");
        std::fs::write(&file, b"fixture").unwrap();
        let selected = target(&file).unwrap();
        assert_eq!(
            selected["filePath"],
            json!(std::fs::canonicalize(&file).unwrap())
        );
        assert_eq!(
            selected["path"],
            json!(std::fs::canonicalize(file.parent().unwrap()).unwrap())
        );
        assert!(validate(&root, file.to_str().unwrap()).is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(root.parent().unwrap(), root.join("escape")).unwrap();
            assert!(validate(&root, root.join("escape").to_str().unwrap()).is_err());
        }
        std::fs::remove_dir_all(root).unwrap();
    }
}
