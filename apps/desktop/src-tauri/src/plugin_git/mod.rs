//! Native Git primitives for the installable code-hosting plugin.
mod command;
mod draft;
mod forge;
pub(crate) mod history;
mod operations;
mod repository;

use crate::{
    host_store::{fingerprint, Claim, HostStore},
    Hub,
};
use serde_json::{json, Value};
use std::{path::Path, sync::LazyLock};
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

fn binding_key(project: Option<&Value>, session: Option<&Value>) -> String {
    let scope = if let Some(project) = project {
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
    if !agent && action == "unbind" {
        binding(root, &key, "delete", None)?;
        return Ok(Value::Null);
    }
    let manual = binding(root, &key, "get", None)?;
    let auto = project
        .and_then(|p| p["path"].as_str())
        .or_else(|| s.and_then(|s| s["directory"].as_str()));
    let source = if manual.is_string() { "manual" } else { "auto" };
    let configured = manual.as_str().or(auto).map(Path::new);
    let directory = configured.and_then(|path| dunce::canonicalize(path).ok());
    let selection = |action, value: Option<&Path>| {
        crate::client_storage::records(
            root,
            PLUGIN,
            action,
            &json!({
                "collection":"git-repository-selection",
                "key":fingerprint(&json!([key, directory])),
                "value":value
            }),
        )
    };
    let all = match &directory {
        Some(path) if matches!(action, "context" | "selectRepository") => {
            Some(repository::discover_context(path, action == "selectRepository" || args["refresh"] == true).await?)
        }
        _ => None,
    };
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
                .map(|project| json!({"id":project["id"],"name":project["name"]})).collect::<Vec<_>>() } else { Vec::new() },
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
    execute(root, &store, data, PLUGIN, session_id, action, args, true).await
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
    let Some(path) = selected.and_then(|p| p["path"].as_str()) else {
        return Ok(Value::Null);
    };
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
