use crate::host_preparation::{project_resource_roots, resources};
use serde_json::{json, Value};
use std::{collections::HashSet, path::Path};

fn items<'a>(snapshot: &'a Value, key: &str) -> impl Iterator<Item = &'a Value> {
    snapshot[key].as_array().into_iter().flatten()
}

pub(super) fn workspace<'a>(snapshot: &'a Value, project: &str) -> Result<&'a Value, String> {
    items(snapshot, "workspaces")
        .find(|workspace| workspace["id"] == project && workspace["hidden"] != true)
        .ok_or_else(|| "项目已移除，请重新选择".into())
}

pub(super) fn workspace_directory(workspace: &Value) -> Result<std::path::PathBuf, String> {
    let path = workspace["path"].as_str().ok_or("项目目录不可用")?;
    let cwd = dunce::canonicalize(path).map_err(|_| "项目目录不存在")?;
    if !cwd.is_dir() {
        return Err("项目目录不可用".into());
    }
    Ok(cwd)
}

fn agent<'a>(snapshot: &'a Value, id: &str) -> Result<&'a Value, String> {
    items(snapshot, "agents")
        .find(|agent| agent["id"] == id && agent["hidden"] != true)
        .ok_or_else(|| "Agent 已移除，请重新选择".into())
}

fn roles(snapshot: &Value) -> impl Iterator<Item = &Value> {
    items(snapshot, "roles").filter(|role| {
        role["archivedAt"].is_null()
            && role["agentId"]
                .as_str()
                .is_some_and(|id| agent(snapshot, id).is_ok())
    })
}

fn resource_items<'a>(snapshot: &'a Value, workspace: &Value) -> impl Iterator<Item = &'a Value> {
    let roots = project_resource_roots(workspace);
    let project_roots: Vec<_> = roots.iter().collect();
    resources::in_scope(snapshot, &project_roots, &[workspace], |resource| {
        matches!(
            resource["kind"].as_str(),
            Some("rule" | "skill" | "mcp" | "knowledge")
        )
    })
    .into_iter()
    .map(|(resource, _)| resource)
}

fn builtin_command(protocol: &str, name: &str) -> bool {
    matches!(name, "new" | "status" | "goal" | "loop")
        || (name == "compact" && matches!(protocol, "codex" | "claude"))
        || (name == "review" && protocol == "codex")
}

fn public_name(value: &Value) -> String {
    value["name"]
        .as_str()
        .unwrap_or_default()
        .chars()
        .take(120)
        .collect()
}

pub(super) fn catalog(snapshot: &Value, args: &Value) -> Result<Value, String> {
    let workspace = workspace(snapshot, super::str_arg(args, "workspaceId")?)?;
    let cwd = workspace_directory(workspace)?;
    let agent = agent(snapshot, super::str_arg(args, "agentId")?)?;
    let protocol = agent["protocol"].as_str().unwrap_or_default();
    let mut names = HashSet::new();
    let commands: Vec<_> = crate::project_commands(&cwd.to_string_lossy(), protocol, None, false)
        .into_iter()
        .filter_map(|command| {
            let name = command["name"].as_str()?;
            (!builtin_command(protocol, name) && names.insert(name.to_owned())).then(
                || json!({"id":command["id"],"name":name,"description":command["description"]}),
            )
        })
        .take(100)
        .collect();
    let mentions: Vec<_> = roles(snapshot)
        .take(50)
        .map(|role| json!({"id":role["id"],"name":public_name(role),"kind":"role"}))
        .chain(resource_items(snapshot, workspace).filter_map(|resource| {
            let id = resource["id"].as_str()?;
            (id.len() <= 2048 && !id.chars().any(char::is_control)).then(||
                json!({"id":format!("resource:{id}"),"name":public_name(resource),"kind":resource["kind"]}))
        }).take(100))
        .collect();
    Ok(json!({"mentions":mentions,"commands":commands}))
}

pub(super) fn prepare_message(
    snapshot: &Value,
    workspace: &Value,
    cwd: &Path,
    agent_id: &str,
    args: &Value,
    text: &str,
    user: &mut Value,
) -> Result<bool, String> {
    let mut executing = agent(snapshot, agent_id)?;
    if args.get("nativeModel").is_some() && executing["protocol"] == "a2a" {
        return Err("A2A Agent 使用服务端配置的模型".into());
    }
    let mut addressed = false;
    if let Some(raw) = args.get("mentionIds") {
        let ids = raw
            .as_array()
            .filter(|ids| ids.len() <= 30)
            .ok_or("每条任务最多支持 30 项引用")?;
        let mut seen = HashSet::new();
        let mut mentions = Vec::new();
        let scope: HashSet<_> = if ids
            .iter()
            .any(|id| id.as_str().is_some_and(|id| id.starts_with("resource:")))
        {
            resource_items(snapshot, workspace)
                .filter_map(|res| res["id"].as_str())
                .collect()
        } else {
            HashSet::new()
        };
        for id in ids {
            let id = id
                .as_str()
                .filter(|id| {
                    !id.is_empty() && id.len() <= 2057 && !id.chars().any(char::is_control)
                })
                .ok_or("任务引用格式无效")?;
            if !seen.insert(id) {
                continue;
            }
            if let Some(resource) = id.strip_prefix("resource:") {
                if !scope.contains(resource) {
                    return Err("项目资源已移除或不属于当前项目，请重新选择".into());
                }
            } else {
                if addressed {
                    return Err("后台单 Agent 任务每次可指定一个角色".into());
                }
                let role = roles(snapshot)
                    .find(|role| role["id"] == id)
                    .ok_or("后台任务目前支持项目资源与单个已保存角色引用，请重新选择")?;
                executing = agent(snapshot, role["agentId"].as_str().unwrap_or_default())?;
                addressed = true;
            }
            mentions.push(id);
        }
        user["mentionIds"] = json!(mentions);
    }
    if let Some(command) = text
        .trim_start()
        .strip_prefix('/')
        .and_then(|text| text.split_whitespace().next())
    {
        if matches!(
            command.to_ascii_lowercase().as_str(),
            "goal" | "loop" | "new" | "status"
        ) {
            return Err(
                "这个会话命令需要桌面会话入口；后台任务支持项目自定义命令及执行器原生命令".into(),
            );
        }
        let protocol = executing["protocol"].as_str().unwrap_or_default();
        if !builtin_command(protocol, command) {
            user["commands"] = json!(crate::project_commands(
                &cwd.to_string_lossy(),
                protocol,
                Some(command),
                true
            ));
        }
    }
    Ok(addressed)
}
