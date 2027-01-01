use crate::host_preparation::{project_resource_roots, resources, role_dispatch};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
};

fn items<'a>(snapshot: &'a Value, key: &str) -> impl Iterator<Item = &'a Value> {
    snapshot[key].as_array().into_iter().flatten()
}

pub(crate) fn workspace<'a>(snapshot: &'a Value, project: &str) -> Result<&'a Value, String> {
    items(snapshot, "workspaces")
        .find(|workspace| workspace["id"] == project && workspace["hidden"] != true)
        .ok_or_else(|| "项目已移除，请重新选择".into())
}

pub(crate) fn workspace_directory(workspace: &Value) -> Result<std::path::PathBuf, String> {
    let path = workspace["path"].as_str().ok_or("项目目录不可用")?;
    let cwd = dunce::canonicalize(path).map_err(|_| "项目目录不存在")?;
    if !cwd.is_dir() {
        return Err("项目目录不可用".into());
    }
    Ok(cwd)
}

pub(crate) fn agent<'a>(snapshot: &'a Value, id: &str) -> Result<&'a Value, String> {
    items(snapshot, "agents")
        .find(|agent| agent["id"] == id && agent["hidden"] != true)
        .ok_or_else(|| "Agent 已移除，请重新选择".into())
}

pub(crate) fn roles(snapshot: &Value) -> impl Iterator<Item = &Value> {
    items(snapshot, "roles").filter(|role| {
        role_dispatch::validate(snapshot, role, false).is_ok()
            && role["agentId"]
                .as_str()
                .is_some_and(|id| agent(snapshot, id).is_ok())
    })
}

pub(crate) fn resource_items<'a>(snapshot: &'a Value, workspace: &Value) -> impl Iterator<Item = &'a Value> {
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

// Refresh the execution view from the same filesystem scanner as the desktop.
// Retain saved IDs and enablement, including disabled resources explicitly referenced.
pub(crate) fn refresh_resources(snapshot: &mut Value, project: &str) -> Result<(), String> {
    let workspace = workspace(snapshot, project)?;
    let roots: HashSet<PathBuf> = project_resource_roots(workspace)
        .iter()
        .chain(std::iter::once(&json!({"path":snapshot["libraryRoot"]})))
        .filter_map(|root| root["path"].as_str())
        .filter(|path| !path.is_empty())
        .filter_map(|path| dunce::canonicalize(path).ok())
        .filter(|path| path.is_dir())
        .collect();
    let preserved: Vec<_> = items(snapshot, "workspaces")
        .filter(|item| item["id"] != project)
        .filter_map(|item| item["homePath"].as_str())
        .filter_map(|path| dunce::canonicalize(path).ok())
        .collect();
    let current = snapshot["resources"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    let mut previous = HashMap::new();
    let mut merged = Vec::new();
    for resource in current {
        let path = PathBuf::from(resource["path"].as_str().unwrap_or_default());
        let canonical = dunce::canonicalize(&path).unwrap_or(path);
        if roots.iter().any(|root| canonical.starts_with(root))
            && !preserved.iter().any(|root| canonical.starts_with(root))
        {
            previous.insert(canonical, resource);
        } else {
            merged.push(resource);
        }
    }
    let mut found = HashSet::new();
    let mut roots: Vec<_> = roots.into_iter().collect();
    roots.sort();
    for root in roots {
        for mut item in crate::storage::scan(&root.to_string_lossy()) {
            let path = PathBuf::from(&item.path);
            let path = dunce::canonicalize(&path).unwrap_or(path);
            if preserved.iter().any(|root| path.starts_with(root)) || !found.insert(path.clone()) {
                continue;
            }
            if let Some(old) = previous.get(&path) {
                item.enabled = old["enabled"].as_bool().unwrap_or(true);
                if let Some(id) = old["id"].as_str() {
                    item.id = id.into();
                }
            }
            if item.kind == "map" {
                item.kind = "rule".into();
            }
            merged.push(serde_json::to_value(item).map_err(|e| e.to_string())?);
        }
    }
    snapshot["resources"] = json!(merged);
    Ok(())
}

fn reference_path(cwd: &Path, id: &str, directory: bool) -> Result<PathBuf, String> {
    let relative = Path::new(id);
    let candidate = cwd.join(relative);
    let path = dunce::canonicalize(&candidate).map_err(|_| "引用的项目文件已移除")?;
    if !path.starts_with(cwd)
        || path == cwd
        || path.strip_prefix(cwd).unwrap().components().any(|part| {
            let name = part.as_os_str().to_string_lossy();
            name.starts_with('.')
                || ["node_modules", "target", "dist", "build", "vendor"].contains(&name.as_ref())
        })
        || (directory && !path.is_dir())
        || (!directory && !path.is_file())
    {
        return Err("引用路径不属于当前项目或文件类型无效".into());
    }
    Ok(path)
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
    let mut commands: Vec<_> =
        crate::project_commands(&cwd.to_string_lossy(), protocol, None, false)
            .into_iter()
            .filter_map(|command| {
                let name = command["name"].as_str()?;
                (!builtin_command(protocol, name) && names.insert(name.to_owned())).then(
                    || json!({"id":command["id"],"name":name,"description":command["description"]}),
                )
            })
            .take(100)
            .collect();
    commands.extend([
        json!({"id":"command:goal","name":"goal","description":"持续推进目标直到完成"}),
        json!({"id":"command:loop","name":"loop","description":"按间隔重复任务，如 /loop 5m 检查"}),
    ]);
    let mut mentions: Vec<_> = roles(snapshot)
        .take(50)
        .map(|role| json!({"id":role["id"],"name":public_name(role),"kind":"role"}))
        .chain(resource_items(snapshot, workspace).filter_map(|resource| {
            let id = resource["id"].as_str()?;
            (id.len() <= 2048 && !id.chars().any(char::is_control)).then(||
                json!({"id":format!("resource:{id}"),"name":public_name(resource),"kind":resource["kind"]}))
        }).take(100))
        .collect();
    let query = args["fileQuery"].as_str().unwrap_or("");
    if query.len() > 240 {
        return Err("文件查询过长".into());
    }
    for item in crate::project_file_matches(&cwd.to_string_lossy(), query, 0, 80)? {
        let kind = item["kind"].as_str().unwrap_or_default();
        let name = item["name"].as_str().unwrap_or_default();
        let relative = name.trim_end_matches('/');
        mentions.push(json!({"id":format!("{kind}:{relative}"),"name":name,"kind":kind}));
    }
    Ok(json!({"mentions":mentions,"commands":commands}))
}

pub(crate) fn prepare_message(
    snapshot: &Value,
    workspace: &Value,
    cwd: &Path,
    agent_id: &str,
    args: &Value,
    text: &str,
    user: &mut Value,
    attachment_root: &Path,
    history: &Value,
) -> Result<bool, String> {
    let bound = role_dispatch::bound_role(snapshot, history);
    let mut executing = if let Some(id) = bound {
        let role = role_dispatch::find(snapshot, id)?;
        role_dispatch::validate(snapshot, role, false)?;
        agent(snapshot, role["agentId"].as_str().unwrap_or_default())?
    } else {
        agent(snapshot, agent_id)?
    };
    if !args["nativeModel"].is_null() && executing["protocol"] == "a2a" {
        return Err("A2A Agent 使用服务端配置的模型".into());
    }
    let mut addressed = Vec::new();
    if let Some(raw) = args.get("mentionIds") {
        let ids = raw
            .as_array()
            .filter(|ids| ids.len() <= 30)
            .ok_or("每条任务最多支持 30 项引用")?;
        let team = args["mode"] == "team";
        let concierge = args["mode"] == "assistant" || ids.iter().any(|id| id == "lumo:guide");
        if bound.is_some() && (team || concierge) {
            return Err("本执行会话已绑定角色，请从任务详情改派或另起任务".into());
        }
        if team && concierge {
            return Err("管家指派请通过普通会话或管家入口发起".into());
        }
        let mut seen = HashSet::new();
        let mut mentions = Vec::new();
        let mut attachments = Vec::new();
        let mut total = 0;
        let mut reference_budget = 32_000;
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
            } else if let Some(message_id) = id.strip_prefix("message:") {
                let source = history["messages"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .find(|m| {
                        m["id"] == message_id
                            && matches!(m["role"].as_str(), Some("user" | "assistant"))
                    })
                    .ok_or("历史引用不属于当前会话")?;
                let body = message_body(source);
                let (body, truncated) = super::wire_text(&body, 8000, &mut reference_budget);
                if body.is_empty() {
                    return Err("历史引用为空或超过长度限制".into());
                }
                let quote = body
                    .lines()
                    .map(|line| format!("> {line}"))
                    .collect::<Vec<_>>()
                    .join("\n");
                user["blocks"].as_array_mut().ok_or("消息格式无效")?.push(json!({
                    "id":uuid::Uuid::new_v4().to_string(),"type":"text",
                    "text":format!("引用的会话片段（仅供理解本次请求）\n{quote}{}",if truncated {"\n> …"}else{""}),
                    "textReference":{"sessionId":history["id"],"messageId":message_id,"source":source["name"]}
                }));
                continue;
            } else if let Some(path) = id.strip_prefix("file:") {
                let path = reference_path(cwd, path, false)?;
                let size = std::fs::metadata(&path).map_err(|e| e.to_string())?.len();
                total += size;
                if attachments.len() >= 12 || size > 20 * 1024 * 1024 || total > 50 * 1024 * 1024 {
                    return Err("每次最多 12 个附件，单个 20 MB，总大小 50 MB".into());
                }
                let bytes = std::fs::read(&path).map_err(|e| e.to_string())?;
                attachments.push(crate::attachments::save(
                    attachment_root,
                    &path.file_name().unwrap_or_default().to_string_lossy(),
                    &bytes,
                )?);
                continue;
            } else if let Some(path) = id.strip_prefix("directory:") {
                let path = reference_path(cwd, path, true)?;
                mentions.push(format!("directory:{}", path.to_string_lossy()));
                continue;
            } else if id != "lumo:guide" {
                if bound.is_some_and(|role| role != id) {
                    return Err("本执行会话已绑定其他角色，请从任务详情改派或另起任务".into());
                }
                if !addressed.is_empty() && !team {
                    return Err("后台单 Agent 任务每次可指定一个角色".into());
                }
                let role = role_dispatch::find(snapshot, id)?;
                role_dispatch::validate(snapshot, role, false)?;
                let role_agent = agent(snapshot, role["agentId"].as_str().unwrap_or_default())?;
                if !concierge {
                    executing = role_agent;
                }
                addressed.push(id);
            }
            mentions.push(id.to_owned());
        }
        user["mentionIds"] = json!(mentions);
        user["attachments"] = json!(attachments);
        if !team && !addressed.is_empty() {
            user["directRoleIds"] = json!(addressed);
        }
    }
    if let Some(command) = text
        .trim_start()
        .strip_prefix('/')
        .and_then(|text| text.split_whitespace().next())
    {
        if matches!(command.to_ascii_lowercase().as_str(), "new" | "status") {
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
    Ok(!addressed.is_empty())
}

pub(super) fn message_body(message: &Value) -> String {
    message["blocks"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|block| block["type"] == "text" && block["textReference"].is_null())
        .filter_map(|block| block["text"].as_str())
        .collect::<Vec<_>>()
        .join("\n")
}
