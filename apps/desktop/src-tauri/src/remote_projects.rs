use rusqlite::TransactionBehavior;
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
fn select(path: &str) -> Result<Value, String> {
    let root = std::fs::canonicalize(home()?).map_err(|e| e.to_string())?;
    let selected = std::fs::canonicalize(path).map_err(|e| e.to_string())?;
    if !selected.starts_with(root) {
        return Err("只能选择电脑用户目录中的项目".into());
    }
    target(&selected)
}

pub(crate) fn select_host(
    file: &Path,
    store: &crate::host_store::HostStore,
    path: &str,
) -> Result<(Value, Vec<crate::host_store::StoredEvent>), String> {
    let mut project = select(path)?;
    let snapshot = crate::host_snapshot::load(file, store)?;
    if let Some(existing) = snapshot["workspaces"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|entry| entry["path"] == project["path"] && entry["filePath"] == project["filePath"])
    {
        return Ok((existing.clone(), vec![]));
    }
    let id = uuid::Uuid::new_v4().to_string();
    project["id"] = json!(id);
    commit_project(
        store,
        &snapshot,
        project,
        &format!("remote.project.{id}"),
        &id,
    )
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

fn project_name(value: &str) -> Result<String, String> {
    let value = value.trim();
    if value.is_empty() || value.chars().count() > 120 || value.chars().any(char::is_control) {
        return Err("项目名称无效".into());
    }
    Ok(value.to_owned())
}

fn project_path(value: &str) -> Result<PathBuf, String> {
    let path = std::fs::canonicalize(value).map_err(|_| "项目目录不存在")?;
    if !path.is_dir() {
        return Err("项目路径必须是文件夹".into());
    }
    Ok(path)
}

/// Lists projects from the host-owned projection. Callers must not read
/// workspace.json directly because structural changes may still be in the
/// SQLite event journal awaiting projection rebase.
pub(crate) fn list_host(
    file: &Path,
    store: &crate::host_store::HostStore,
    include_paths: bool,
) -> Result<Value, String> {
    let snapshot = crate::host_snapshot::load(file, store)?;
    let projects = snapshot["workspaces"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|project| project["hidden"] != true)
        .map(|project| {
            if include_paths {
                project.clone()
            } else {
                json!({"id":project["id"],"name":project["name"]})
            }
        })
        .collect::<Vec<_>>();
    Ok(json!({
        "projects": projects,
    }))
}

/// Atomically adds a project to the host projection and event journal. The
/// request ID is the command identity, so retrying a lost response is safe.
pub(crate) fn create_host(
    file: &Path,
    store: &crate::host_store::HostStore,
    room: &str,
    request_id: &str,
    name: &str,
    path: &str,
) -> Result<(Value, Vec<crate::host_store::StoredEvent>), String> {
    crate::host_store::valid_id(request_id)?;
    crate::host_store::valid_id(room)?;
    let name = project_name(name)?;
    let path = project_path(path)?;
    let snapshot = crate::host_snapshot::load(file, store)?;
    let project_id = format!("remote-project-{}", &crate::host_store::fingerprint(
        &json!({"room": room, "requestId": request_id}),
    )[..24]);
    let existing = snapshot["workspaces"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|project| project["id"] == project_id)
        .cloned();
    if let Some(project) = existing {
        if project["name"] == name && project["path"] == path.to_string_lossy().as_ref() {
            return Ok((project, vec![]));
        }
        return Err("该项目请求标识已用于其他项目".into());
    }
    let project = json!({
        "id": project_id,
        "name": name,
        "path": path,
        "homePath": path,
        "roots": [],
    });
    let command = format!(
        "remote.project-{}",
        &crate::host_store::fingerprint(&json!({"room": room, "requestId": request_id}))[..48]
    );
    let session = format!(
        "remote-project-{}",
        &crate::host_store::fingerprint(&json!({"room": room}))[..24]
    );
    commit_project(store, &snapshot, project, &command, &session)
}

fn commit_project(
    store: &crate::host_store::HostStore,
    snapshot: &Value,
    project: Value,
    command: &str,
    session: &str,
) -> Result<(Value, Vec<crate::host_store::StoredEvent>), String> {
    let project_id = project["id"].as_str().ok_or("项目标识无效")?.to_owned();
    let mut db = store.connection()?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| error.to_string())?;
    let committed = crate::host_sessions::commit_change(
        &tx,
        command,
        session,
        snapshot,
        crate::host_sessions::Change {
            collection: crate::host_sessions::Collection::Workspaces,
            id: project_id,
            value: project.clone(),
        },
    )?;
    tx.commit().map_err(|error| error.to_string())?;
    Ok((project, committed.event.into_iter().collect()))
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

    #[test]
    fn host_project_creation_is_idempotent_and_publishes_one_event() {
        let root = std::env::temp_dir().join(format!("lumo-host-project-{}", uuid::Uuid::new_v4()));
        let project = root.join("project");
        std::fs::create_dir_all(&project).unwrap();
        let store = crate::host_store::HostStore::open(&root.join("host-runtime")).unwrap();
        let file = root.join("workspace.json");
        std::fs::write(
            &file,
            serde_json::json!({
                "version": 1,
                "sessions": [],
                "workspaces": [],
                "agents": [],
                "profiles": [],
                "roles": [],
                "resources": [],
                "plugins": [],
                "hostEventCursor": 0,
                "hostSessionRevision": 0,
                "activeSession": "",
                "activeWorkspace": ""
            })
            .to_string(),
        )
        .unwrap();
        let path = project.to_str().unwrap();
        let (first, events) =
            create_host(&file, &store, "room", "request", "Project", path).unwrap();
        assert_eq!(events.len(), 1);
        assert_eq!(
            first["path"],
            json!(std::fs::canonicalize(&project).unwrap())
        );
        let (second, replayed) =
            create_host(&file, &store, "room", "request", "Project", path).unwrap();
        assert_eq!(first, second);
        assert!(replayed.is_empty());
        assert!(create_host(&file, &store, "room", "request", "Different", path).is_err());
        assert_eq!(store.replay(0, None, 10).unwrap().events.len(), 1);
        let remote_view = list_host(&file, &store, false).unwrap();
        assert!(remote_view["projects"][0].get("path").is_none());
        drop(store);
        std::fs::remove_dir_all(root).unwrap();
    }
}
