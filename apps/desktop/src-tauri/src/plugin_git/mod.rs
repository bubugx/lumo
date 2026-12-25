//! Native Git primitives for the installable code-hosting plugin.
mod command;
mod draft;
mod forge;
pub(crate) mod history;
mod operations;
mod repository;
pub(crate) use repository::worktree_git_directory;

use crate::{
    host_store::{fingerprint, Claim, HostStore},
    Hub,
};
use serde_json::{json, Value};
use std::{path::{Path, PathBuf}, sync::LazyLock};
use tauri::{AppHandle, State};

pub(crate) const PLUGIN: &str = "lumo.git-workspace";
const READ: &str = "git.read";
const WRITE: &str = "git.write";

pub(crate) fn permitted(data: &Value, id: &str, permission: &str) -> bool {
    id == PLUGIN
        && data["plugins"]
            .as_array()
            .into_iter()
            .flatten()
            .any(|plugin| {
                plugin["id"] == id
                    && plugin["enabled"] == true
                    && plugin["manifest"]["permissions"]
                        .as_array()
                        .is_some_and(|p| p.contains(&json!(permission)))
            })
}

pub(crate) const AGENT_ACTIONS: &[&str] = &[
    "context",
    "refs",
    "graph",
    "diff",
    "compare",
    "commitDiff",
    "stashes",
    "history",
    "write",
];

fn session<'a>(data: &'a Value, id: &str) -> Option<&'a Value> {
    data["sessions"]
        .as_array()?
        .iter()
        .find(|s| s["id"] == id && !s["archivedAt"].is_number())
}

pub(crate) fn agent_availability(data: &Value, session_id: &str) -> (bool, bool) {
    let Some(s) = session(data, session_id) else {
        return (false, false);
    };
    (true, agent_can_write(s))
}

fn project<'a>(data: &'a Value, session: Option<&Value>) -> Option<&'a Value> {
    let id = if let Some(session) = session {
        session["workspaceId"].as_str()?
    } else {
        data["activeWorkspace"].as_str()?
    };
    data["workspaces"]
        .as_array()?
        .iter()
        .find(|w| w["id"] == id)
}

fn task_directory(session: Option<&Value>) -> Option<&str> {
    session.filter(|s| s["inboxId"].is_string())
        .and_then(|s| s["directory"].as_str()).filter(|path| !path.is_empty())
}

fn binding_key(project: Option<&Value>, session: Option<&Value>) -> String {
    let scope = if task_directory(session).is_some() {
        json!(["session", session.unwrap()["id"]])
    } else if let Some(project) = project {
        json!(["project", project["id"]])
    } else if let Some(session) = session {
        json!(["session", session["id"]])
    } else {
        json!(["global"])
    };
    fingerprint(&scope)
}

fn binding(root: &Path, key: &str, action: &str, path: Option<&Path>) -> Result<Value, String> {
    crate::client_storage::records(
        root,
        PLUGIN,
        action,
        &json!({"collection":"git-bindings","key":key,"value":path}),
    )
}

fn agent_can_write(session: &Value) -> bool {
    matches!(
        session["permissionMode"].as_str(),
        None | Some("auto" | "full")
    )
}

fn write_args(args: &Value) -> Result<&str, String> {
    args["operation"]
        .as_str()
        .filter(|operation| *operation == "discard" || operations::WRITES.contains(operation))
        .ok_or("未知的 Git 写操作".into())
}

static WRITERS: LazyLock<[tokio::sync::Mutex<()>; 32]> =
    LazyLock::new(|| std::array::from_fn(|_| tokio::sync::Mutex::new(())));

/// Collaboration finalization runs on a blocking host worker. Share the same
/// repository lock as user Git operations so branch/HEAD validation and the
/// final fast-forward cannot race the Git workspace's own writes.
pub(crate) fn collaboration_writer(common: &str) -> tokio::sync::MutexGuard<'static, ()> {
    let hash = fingerprint(&json!(common.trim_end()));
    let index = usize::from_str_radix(&hash[..2], 16).unwrap_or_default() % WRITERS.len();
    WRITERS[index].blocking_lock()
}

async fn write(
    store: &HostStore,
    cwd: &Path,
    repo: &str,
    session_id: &str,
    args: &Value,
) -> Result<Value, String> {
    let operation = write_args(args)?;
    let command_id = args["commandId"]
        .as_str()
        .filter(|v| !v.is_empty() && v.len() <= 160)
        .ok_or("Git 写操作需要命令 ID")?;
    // Linked worktrees share refs. Serialize operations against the common
    // directory while letting unrelated repositories proceed independently.
    let common = command::value(
        cwd,
        &["rev-parse", "--path-format=absolute", "--git-common-dir"],
    )
    .await?;
    let hash = fingerprint(&json!(common.trim_end()));
    let index = usize::from_str_radix(&hash[..2], 16).unwrap_or_default() % WRITERS.len();
    let _guard = WRITERS[index].lock().await;
    let id = format!("git-{}", fingerprint(&json!([session_id, command_id])));
    let owner = if session_id.is_empty() {
        "git-workspace"
    } else {
        session_id
    };
    let request = json!([repo, args]);
    if let Claim::Existing(receipt) = store.claim(&id, owner, "git.write", &request)? {
        return match receipt.status.as_str() {
            "succeeded" => Ok(receipt.result),
            "failed" => Err(receipt.result["error"]
                .as_str()
                .unwrap_or("Git 操作失败")
                .into()),
            _ => Err("此 Git 操作已开始，结果待核对。请刷新后查看实际状态".into()),
        };
    }
    store.transition(&id, "running", &Value::Null)?;
    let result = async {
        let state = repository::summary(cwd).await?;
        if args["expectedHead"] != state["head"]
            || !args
                .as_object()
                .is_some_and(|v| v.contains_key("expectedHead"))
            || args["expectedBranch"] != state["branch"]
            || !args
                .as_object()
                .is_some_and(|v| v.contains_key("expectedBranch"))
            || !args["expectedVersion"].is_string()
            || args["expectedVersion"] != state["version"]
        {
            return Err("工作区或分支已变化，请刷新 Git 状态后重试".into());
        }
        if operation == "discard" {
            operations::discard(cwd, &state["files"], args).await
        } else {
            operations::write(cwd, operation, args).await
        }
    }
    .await;
    match &result {
        Ok(value) => store.transition(&id, "succeeded", value),
        Err(error) => store.transition(&id, "failed", &json!({"error":error})),
    }
    .map_err(|_| "无法保存 Git 操作回执，请刷新仓库核对结果")?;
    result
}

async fn execute(
    root: &Path,
    store: &HostStore,
    data: &Value,
    id: &str,
    session_id: &str,
    action: &str,
    args: &Value,
    agent: bool,
) -> Result<Value, String> {
    let write_permission = matches!(action, "write" | "recordingSet" | "bind" | "unbind");
    if !permitted(data, id, if write_permission { WRITE } else { READ }) {
        return Err("代码托管插件未启用或缺少 Git 权限".into());
    }
    let s = session(data, session_id);
    if !session_id.is_empty() && s.is_none() {
        return Err("会话已移除或归档".into());
    }
    let project = project(data, s);
    let key = binding_key(project, s);
    let isolated = task_directory(s);
    if isolated.is_some() && action == "unbind" {
        return Err("任务代码托管固定使用独立工作区，请在任务现场操作".into());
    }
    if !agent && action == "unbind" {
        binding(root, &key, "delete", None)?;
        return Ok(Value::Null);
    }
    // A project-level binding must never redirect an isolated task to the source repository.
    let manual = if isolated.is_some() || project.is_some_and(|p|p["roots"].is_array()) { Value::Null } else { binding(root, &key, "get", None)? };
    let auto = isolated.or_else(|| project
        .and_then(|p| p["path"].as_str())
        .or_else(|| s.and_then(|s| s["directory"].as_str())));
    let source = if manual.is_string() { "manual" } else { "auto" };
    let configured = manual.as_str().or(auto).map(Path::new);
    let directory = configured.and_then(|path| dunce::canonicalize(path).ok());
    let project_directories: Option<Vec<std::path::PathBuf>> = if project.is_some_and(|p| p["roots"].is_array()) && manual.is_null() {
        let members = s.filter(|session| session["inboxId"].is_string() || session["deviceTask"].is_object())
            .and_then(|session| session["projectDirectories"].as_array())
            .cloned().unwrap_or_else(|| crate::projects::roots(project.unwrap()));
        let mut paths = Vec::new();
        for member in members {
            let path = dunce::canonicalize(member["path"].as_str().ok_or("关联目录不可用")?)
                .map_err(|_| "项目关联目录不可用，请编辑项目重新定位")?;
            if !paths.contains(&path) { paths.push(path); }
        }
        Some(paths)
    } else { None };
    let selection = |action, value: Option<&Path>| {
        crate::client_storage::records(
            root,
            PLUGIN,
            action,
            &json!({
                "collection":"git-repository-selection",
                "key":if project_directories.is_some() {fingerprint(&json!([key, directory, project_directories]))} else {fingerprint(&json!([key, directory]))},
                "value":value
            }),
        )
    };
    let all = if let Some(paths) = &project_directories {
        let mut repositories = Vec::new();
        for path in paths {
            for repo in repository::discover_context(path, action == "selectRepository" || args["refresh"] == true).await? {
                if !repositories.contains(&repo) { repositories.push(repo); }
            }
        }
        Some(repositories)
    } else { match &directory {
        Some(path) if matches!(action, "context" | "selectRepository") => {
            Some(repository::discover_context(path, action == "selectRepository" || args["refresh"] == true).await?)
        }
        _ => None,
    }};
    if action == "selectRepository" && !agent {
        let target = all
            .as_ref()
            .into_iter()
            .flatten()
            .find(|path| args["repositoryId"] == repository::identity(path))
            .ok_or("未在当前项目中找到 Git 仓库")?;
        selection("set", Some(target))?;
        return Ok(Value::Null);
    }
    let selected = selection("get", None)?;
    let selected = selected.as_str().map(Path::new);
    let repo = match (&directory, &all) {
        (_, Some(repos)) => repos
            .iter()
            .find(|path| Some(path.as_path()) == selected)
            .or(repos.first())
            .cloned(),
        (Some(path), None) => {
            let saved = selected
                .filter(|selected| selected.starts_with(path) || path.starts_with(selected));
            let saved = match saved {
                Some(saved) if repository::discover(saved).await?.as_deref() == Some(saved) => {
                    Some(saved.to_owned())
                }
                _ => None,
            };
            match saved.or(repository::discover(path).await?) {
                Some(repo) => Some(repo),
                None => repository::discover_all(path).await?.into_iter().next(),
            }
        }
        _ => None,
    };
    if action == "context" {
        return Ok(json!({
            "repository":if let Some(cwd) = &repo {repository::summary(cwd).await?} else {Value::Null},
            "source":source,"configuredPath":configured,"sessionId":s.map(|s|&s["id"]),
            "repositories":if !agent { all.as_ref().into_iter().flatten().map(|path| json!({
                "id":repository::identity(path),"root":path,
                "name":repository::name(path),
                "label":directory.as_ref().and_then(|dir| path.strip_prefix(dir).ok())
                    .filter(|relative| !relative.as_os_str().is_empty())
                    .map(|relative| relative.to_string_lossy().into_owned()).unwrap_or_else(|| repository::name(path).into())
            })).collect::<Vec<_>>() } else { Vec::new() },
            "sessionName":s.map(|s|&s["name"]),
            "canWrite":permitted(data,id,WRITE),
            "projects":if !agent { data["workspaces"].as_array().into_iter().flatten()
                .filter(|project| project["path"].is_string() && project["id"].is_string())
                .map(|project| json!({"id":project["id"],"name":project["name"],"path":project["path"]})).collect::<Vec<_>>() } else { Vec::new() },
            "recording":if let Some(cwd) = &repo {history::recording(root,cwd,None)?} else {false},
        }));
    }
    let cwd = repo.ok_or("请先在代码托管中选择 Git 仓库")?;
    let repo_id = repository::identity(&cwd);
    if (args["repositoryId"].is_string() && args["repositoryId"] != repo_id)
        || (!agent && args["repositoryId"] != repo_id)
    {
        return Err("Git 仓库已切换，请刷新后重试".into());
    }
    match action {
        "write" => {
            if args["repositoryId"] != repo_id
                || (agent && (args["operation"] == "discard" || !s.is_some_and(agent_can_write)))
            {
                return Err("当前会话的审批模式或仓库范围不允许此操作".into());
            }
            write(store, &cwd, &repo_id, session_id, args).await
        }
        "history" => history::list(&cwd).await,
        "commitDraft" if !agent => draft::staged_context(&cwd, args).await,
        "recordingSet" if !agent => Ok(json!(history::recording(
            root,
            &cwd,
            Some(args["enabled"].as_bool().ok_or("记录设置无效")?)
        )?)),
        _ => operations::read(&cwd, action, args).await,
    }
}

pub(crate) async fn agent(
    root: &Path,
    data: &Value,
    session_id: &str,
    action: &str,
    args: &Value,
) -> Result<Value, String> {
    let store = HostStore::open(&root.join("host-runtime"))?;
    isolated_agent_guard(&store,session_id)?;
    execute(root, &store, data, PLUGIN, session_id, action, args, true).await
}

fn isolated_agent_guard(store:&HostStore,session_id:&str)->Result<(),String> {
    // The legacy plugin capability identifies only the conversation. With
    // several task workcopies it cannot reliably choose the caller's live
    // attempt, so neither writes nor reads may silently use the source repo.
    // User Git workspace operations call execute(agent=false) and keep their
    // existing behavior and permission checks.
    let db=store.connection()?;
    let exists:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='host_teams')",[],|row|row.get(0)).map_err(|_|"无法核对协作工作副本范围")?;
    let isolated=exists&&db.query_row("SELECT EXISTS(SELECT 1 FROM host_teams WHERE session_id=?1 AND json_extract(document,'$.cleared')=0 AND json_type(document,'$.collaboration')='object' AND json_array_length(document,'$.active')>0)",[session_id],|row|row.get::<_,bool>(0)).map_err(|_|"无法核对当前协作执行")?;
    if isolated {
        return Err("当前协作任务使用独立工作副本；此 Git 插件工具只绑定原项目且无法辨认本次执行，已阻止读写。请在本次实际 cwd 使用 Git CLI 检查或修改，验收使用宿主不可变成果，勿写原目录".into());
    }
    Ok(())
}

#[cfg(test)]
mod collaboration_scope_tests {
    use super::*;
    #[test]
    fn session_only_git_capability_cannot_read_or_write_the_source_during_isolated_attempts() {
        let root=std::env::temp_dir().join(format!("lumo-git-collaboration-scope-{}",uuid::Uuid::new_v4()));
        let store=HostStore::open(&root).unwrap();
        crate::host_team::schema(&store).unwrap();
        let db=store.connection().unwrap();
        let value=json!({"spec":{"sessionId":"isolated-session","workcopyPolicy":"git-task-isolated","team":{"id":"team","userMessageId":"u","coordinatorId":"role","status":"active","tasks":[]},"members":[]},"revision":0,"active":[{"identity":"identity","taskId":"task","runId":"attempt","messageId":"message","revision":0}],"outcomes":[],"guidance":[],"stalled":0,"cleared":false,"collaboration":{"policy":"git-task-isolated","sourceRoot":"/source","baseCommit":null,"repositoryId":null,"attempts":[],"manifests":[],"integration":null}});
        db.execute("INSERT INTO host_teams(id,session_id,document) VALUES('team','isolated-session',?1)",[value.to_string()]).unwrap();
        assert!(isolated_agent_guard(&store,"isolated-session").unwrap_err().contains("Git CLI"));
        assert!(isolated_agent_guard(&store,"other-session").is_ok());
        let mut settled=value;settled["active"]=json!([]);
        db.execute("UPDATE host_teams SET document=?1 WHERE id='team'",[settled.to_string()]).unwrap();
        assert!(isolated_agent_guard(&store,"isolated-session").is_ok());
        drop(db);drop(store);let _=std::fs::remove_dir_all(root);
    }
}

/// Read-only project Git state for the remote conversation menu.
#[tauri::command]
pub async fn project_git_info(
    view: tauri::Webview,
    cwd: String,
    branch_only: Option<bool>,
) -> Result<Value, String> {
    if view.label() != "main" {
        return Err("此操作仅供主工作台使用".into());
    }
    if branch_only == Some(true) {
        let path = PathBuf::from(&cwd);
        if let Some(branch) = tokio::task::spawn_blocking(move || repository::branch_label(&path))
            .await
            .map_err(|error| error.to_string())?
        {
            return Ok(json!({"repository":true,"branch":branch}));
        }
    }
    repository::project_info(Path::new(&cwd)).await
}

/// Minimal branch picker for the conversation header, including when the plugin is absent.
#[tauri::command]
pub async fn project_git_branch(
    view: tauri::Webview,
    state: State<'_, Hub>,
    project_id: String,
    session_id: Option<String>,
    list: bool,
    switch_to: Option<String>,
) -> Result<Value, String> {
    if view.label() != "main" {
        return Err("此操作仅供主工作台使用".into());
    }
    let data = crate::plugin_authorization::read(&state.file)?;
    let active = match session_id.as_deref().filter(|id| !id.is_empty()) {
        Some(id) => Some(session(&data, id).ok_or("会话已切换")?),
        None => None,
    };
    let selected = project(&data, active).filter(|p| p["id"] == project_id);
    let Some(path) = selected.and_then(|p| task_directory(active).or_else(|| p["path"].as_str())) else {
        return Ok(Value::Null);
    };
    if !list && switch_to.is_none() {
        let path = PathBuf::from(path);
        if let Some(branch) = tokio::task::spawn_blocking(move || repository::branch_label(&path))
            .await.map_err(|error| error.to_string())?
        {
            return Ok(json!({"branch":branch,"branches":[]}));
        }
    }
    let Some(cwd) = repository::discover(Path::new(path)).await? else {
        return Ok(Value::Null);
    };
    if let Some(branch) = switch_to {
        operations::write(&cwd, "switch", &json!({"branch":branch})).await?;
    }
    let branch = command::git(&cwd, &["symbolic-ref", "--quiet", "--short", "HEAD"]).await?;
    let name = branch.success().then(|| branch.text.trim().to_owned());
    let refs = if list {
        repository::refs(&cwd)
            .await?
            .as_array()
            .into_iter()
            .flatten()
            .filter(|entry| {
                entry["ref"]
                    .as_str()
                    .is_some_and(|r| r.starts_with("refs/heads/"))
            })
            .filter_map(|entry| {
                entry["ref"]
                    .as_str()
                    .and_then(|r| r.strip_prefix("refs/heads/"))
                    .map(str::to_owned)
            })
            .collect::<Vec<_>>()
    } else {
        Vec::new()
    };
    Ok(json!({"branch":name,"branches":refs}))
}

#[tauri::command]
pub async fn plugin_git(
    app: AppHandle,
    state: State<'_, Hub>,
    plugin_id: String,
    session_id: String,
    action: String,
    args: Value,
) -> Result<Value, String> {
    if args["expectedSession"]
        .as_str()
        .is_some_and(|id| id != session_id)
    {
        return Err("会话已切换，请重新打开".into());
    }
    let root = state.file.parent().ok_or("应用数据目录不存在")?;
    let data = crate::plugin_authorization::read(&state.file)?;
    if action.starts_with("forge.") {
        let method = action.trim_start_matches("forge.");
        let permission = match method {
            "connect" | "disconnect" | "write" | "write_acknowledge" | "associate" => WRITE,
            _ => READ,
        };
        if !permitted(&data, &plugin_id, permission) {
            return Err("插件未启用或缺少代码托管权限".into());
        }
        if method == "association" || method == "associate" {
            let Some(s) = session(&data, &session_id) else {
                return if method == "association" {
                    Ok(Value::Null)
                } else {
                    Err("请先选择会话".into())
                };
            };
            let key = fingerprint(&json!(session_id));
            let record =
                json!({"collection":"forge-links","key":key,"value":{"link":args["link"]}});
            if method == "associate" {
                return crate::client_storage::records(root, PLUGIN, "set", &record);
            }
            let raw = crate::client_storage::records(root, PLUGIN, "get", &record)?;
            return Ok(if raw.is_null() {
                s["forge"].clone()
            } else {
                raw["link"].clone()
            });
        }
        return forge::dispatch(&app, root, &state.host, &state.path, method, &args).await;
    }
    if action == "bind" {
        if !permitted(&data, &plugin_id, WRITE) {
            return Err("插件未启用或缺少 Git 写入权限".into());
        }
        let s = session(&data, &session_id);
        if !session_id.is_empty() && s.is_none() {
            return Err("会话已移除或归档".into());
        }
        if task_directory(s).is_some() {
            return Err("任务代码托管固定使用独立工作区，请在任务现场操作".into());
        }
        let key = binding_key(project(&data, s), s);
        let path = if let Some(project_id) = args["projectId"].as_str() {
            data["workspaces"]
                .as_array()
                .into_iter()
                .flatten()
                .find(|p| p["id"] == project_id)
                .and_then(|p| p["path"].as_str())
                .map(std::path::PathBuf::from)
                .ok_or("所选项目已移除")?
        } else {
            let selected = tokio::task::spawn_blocking(move || {
                use tauri_plugin_dialog::DialogExt;
                app.dialog()
                    .file()
                    .set_title("选择 Git 仓库目录")
                    .blocking_pick_folder()
            })
            .await
            .map_err(|e| e.to_string())?;
            let Some(selected) = selected else {
                return Ok(Value::Null);
            };
            selected.into_path().map_err(|e| e.to_string())?
        };
        let directory = dunce::canonicalize(&path).map_err(|_| "所选目录不存在")?;
        if repository::discover_all(&directory).await?.is_empty() {
            return Err("所选目录中没有 Git 仓库".into());
        }
        if !permitted(
            &crate::plugin_authorization::read(&state.file)?,
            &plugin_id,
            WRITE,
        ) {
            return Err("目录选择期间插件权限已撤销".into());
        }
        binding(root, &key, "set", Some(&directory))?;
        return Ok(json!({"bound":true}));
    }
    let result = execute(
        root,
        &state.host,
        &data,
        &plugin_id,
        &session_id,
        &action,
        &args,
        false,
    )
    .await?;
    if action != "commitDraft" {
        return Ok(result);
    }
    let message = draft::generate(&state, root, &session_id, result).await?;
    Ok(json!({"message":message}))
}

#[cfg(test)]
mod tests;
