//! Logical projects and their optional, ordered directory mounts.
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
#[cfg(feature = "desktop")]
use tauri::Manager;

pub(crate) fn roots(project: &Value) -> Vec<Value> {
    if let Some(roots) = project["roots"].as_array() {
        return roots.clone();
    }
    project["path"].as_str().filter(|path| !path.is_empty()).map(|path|
        vec![json!({"id":project["id"],"name":project["name"],"path":path,"filePath":project["filePath"]})]
    ).unwrap_or_default()
}

pub(crate) fn memory_path(project: &Value) -> Option<&str> {
    project["legacyPath"]
        .as_str()
        .or_else(|| project["homePath"].as_str())
        .or_else(|| project["path"].as_str())
        .filter(|path| !path.is_empty())
}

pub(crate) fn managed_home(base: &Path, id: &str) -> Result<PathBuf, String> {
    if id.is_empty()
        || id.len() > 128
        || !id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err("项目标识无效".into());
    }
    let base = base.canonicalize().map_err(|e| e.to_string())?;
    let mut home = base.clone();
    for component in ["projects", id] {
        home.push(component);
        if home.is_symlink() {
            return Err("项目数据目录不能通过符号链接重定向".into());
        }
        std::fs::create_dir_all(&home).map_err(|e| e.to_string())?;
        if !home
            .canonicalize()
            .map_err(|e| e.to_string())?
            .starts_with(&base)
        {
            return Err("项目数据目录超出应用范围".into());
        }
    }
    Ok(home)
}

pub(crate) fn prepare(base: &Path, id: &str, name: &str, input: &[Value]) -> Result<Value, String> {
    crate::host_store::valid_id(id)?;
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 120 {
        return Err("项目名称需为 1–120 个字符".into());
    }
    if input.len() > 10 {
        return Err("一个项目最多关联 10 个目录".into());
    }
    let mut roots = Vec::<Value>::new();
    for entry in input {
        let root_id = entry["id"].as_str().ok_or("关联目录缺少标识")?;
        crate::host_store::valid_id(root_id)?;
        if roots.iter().any(|root| root["id"] == root_id) {
            return Err("关联目录标识重复".into());
        }
        let requested = entry["path"].as_str().ok_or("请选择关联目录")?;
        if !Path::new(requested).is_absolute() {
            return Err("关联目录需要绝对路径".into());
        }
        let path =
            dunce::canonicalize(requested).map_err(|_| format!("关联目录不可用：{requested}"))?;
        if !path.is_dir() {
            return Err("请选择文件夹作为关联目录".into());
        }
        if roots
            .iter()
            .any(|root| root["path"].as_str() == path.to_str())
        {
            continue;
        }
        let label = entry["name"]
            .as_str()
            .filter(|s| !s.trim().is_empty())
            .map(str::to_owned)
            .unwrap_or_else(|| {
                path.file_name()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .into()
            });
        let mut root = json!({"id":root_id,"name":label,"path":path});
        if let Some(file) = entry["filePath"].as_str().filter(|s| !s.is_empty()) {
            let file = dunce::canonicalize(file).map_err(|_| "项目入口文件不可用")?;
            if !file.is_file() || !file.starts_with(&path) {
                return Err("入口文件必须位于关联目录内".into());
            }
            root["filePath"] = json!(file);
        }
        roots.push(root);
    }
    let home = managed_home(base, id)?;
    Ok(
        json!({"id":id,"name":name,"path":roots.first().map(|r|r["path"].clone()).unwrap_or(json!(home)),
        "filePath":roots.first().and_then(|r|r.get("filePath")),"roots":roots,"homePath":home}),
    )
}

#[cfg(feature = "desktop")]
#[tauri::command]
pub(crate) async fn prepare_project(
    app: tauri::AppHandle,
    view: tauri::Webview,
    id: String,
    name: String,
    roots: Vec<Value>,
) -> Result<Value, String> {
    if view.label() != "main" {
        return Err("只有客户端可以编辑项目".into());
    }
    let base = app
        .state::<crate::Hub>()
        .file
        .parent()
        .ok_or("应用目录不可用")?
        .to_owned();
    tauri::async_runtime::spawn_blocking(move || prepare(&base, &id, &name, &roots))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn virtual_and_mounted_projects_keep_the_same_home_and_identity() {
        let base = std::env::temp_dir().join(format!("lumo-project-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(base.join("web")).unwrap();
        std::fs::create_dir_all(base.join("api")).unwrap();
        let empty = prepare(&base, "project", "研究计划", &[]).unwrap();
        assert!(roots(&empty).is_empty());
        assert_eq!(empty["path"], empty["homePath"]);
        let input = vec![
            json!({"id":"web","path":base.join("web")}),
            json!({"id":"api","path":base.join("api")}),
        ];
        let mounted = prepare(&base, "project", "新名称", &input).unwrap();
        assert_eq!(mounted["homePath"], empty["homePath"]);
        assert_eq!(roots(&mounted).len(), 2);
        assert_eq!(
            mounted["path"],
            json!(dunce::canonicalize(base.join("web")).unwrap())
        );
        let removed = prepare(&base, "project", "新名称", &[]).unwrap();
        assert_eq!(removed["homePath"], empty["homePath"]);
        assert!(base.join("web").is_dir() && base.join("api").is_dir());
        assert!(prepare(&base, "project", " ", &[]).is_err());
        assert!(prepare(&base, "../escape", "name", &[]).is_err());
        assert!(prepare(
            &base,
            "project",
            "name",
            &[json!({"id":"web","path":base.join("missing")})]
        )
        .is_err());
        assert_eq!(
            roots(&json!({"id":"legacy","name":"旧项目","path":"/old"})).len(),
            1
        );
        std::fs::remove_dir_all(base).unwrap();
    }
}
