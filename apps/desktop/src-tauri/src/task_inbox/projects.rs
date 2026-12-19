use super::*;
use std::path::Path;

pub(super) fn ids(draft: &Draft) -> Vec<&str> {
    let mut ids = Vec::new();
    for id in std::iter::once(&draft.workspace_id).chain(draft.workspace_ids.iter()) {
        if !id.is_empty() && !ids.contains(&id.as_str()) { ids.push(id.as_str()); }
    }
    ids
}

pub(super) fn resolve(snapshot: &Value, draft: &Draft) -> Result<Vec<Value>, String> {
    let mut projects = Vec::new();
    for id in ids(draft) {
        let project = snapshot["workspaces"].as_array().into_iter().flatten()
            .find(|project| project["id"] == id && project["hidden"] != true)
            .ok_or("执行项目已移除，请重新选择")?;
        let mut members = crate::projects::roots(project);
        if members.is_empty() {
            if draft.workspace_mode.as_deref() == Some("worktree") { return Err("未关联代码目录的项目不能创建 Git worktree".into()); }
            members.push(json!({"id":id,"name":project["name"],"path":project["path"]}));
        }
        for member in members {
            let root = dunce::canonicalize(member["path"].as_str().ok_or("项目目录不可用")?).map_err(error)?;
            if !root.is_dir() { return Err("项目目录不可用，请在编辑项目中重新选择文件夹".into()); }
            let path = root.to_string_lossy().into_owned();
            if !projects.iter().any(|project: &Value| project["path"] == path) {
                projects.push(json!({"id":member["id"],"projectId":id,"name":member["name"],"path":path,"revision":project["revision"],"homePath":project["homePath"]}));
            }
        }
    }
    Ok(projects)
}

pub(super) fn prepare(file: &Path, item: &Item, projects: &[Value], session: &str) -> Result<workspace::Workspace, String> {
    let source = projects.first().and_then(|p| p["path"].as_str()).unwrap_or("");
    let mut main = workspace::prepare(file, item, source, session)?;
    let previous = item.management.workspace.as_ref().map(|work| work.additional.as_slice()).unwrap_or(&[]);
    main.additional.clear();
    for (index, project) in projects.iter().skip(1).enumerate() {
        let child = companion(item, previous.get(index), index);
        let work = workspace::prepare(file, &child, project["path"].as_str().unwrap(), session)?;
        main.additional.push(work);
    }
    workspace::save_manifest(file, item, &main)?;
    Ok(main)
}

pub(super) fn companion(item: &Item, work: Option<&workspace::Workspace>, index: usize) -> Item {
    let mut child = item.clone();
    child.id = format!("{}-project-{}", item.id, index + 1);
    child.draft.workspace_path.clear();
    child.management.workspace = work.cloned();
    child
}

pub(super) fn directories(projects: &[Value], work: &workspace::Workspace) -> Vec<Value> {
    projects.iter().zip(std::iter::once(work).chain(work.additional.iter()))
        .map(|(project, work)| json!({"id":project["id"],"name":project["name"],"path":work.path})).collect()
}
