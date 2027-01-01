//! Trusted single-turn preparation, shared by native UI and inbound control.
//! Turn assembly is pure; native entry points first reconcile task locations.
mod commands;
pub(crate) mod resources;
pub(crate) mod role_dispatch;
mod skill_catalog;
#[cfg(all(test, feature = "desktop"))]
mod tests;
use crate::{
    host_store,
    types::{
        Agent, LogicalTurn, PermissionMode, Profile, RunRequest, SingleTurnPlan,
        SingleTurnPreparation,
    },
};
use serde_json::{json, Value};
use std::{collections::{HashMap, HashSet}, path::Path};
#[cfg(feature = "desktop")]
use tauri::Manager;

pub(crate) const REPLAY_OPEN: &str = "对话上下文：\n";
pub(crate) const REPLAY_CLOSE: &str = "\n\n以上是历史记录与本次请求。只处理最后一条用户请求；之前已完成的请求仅供参考，不要重复回复。";

fn array<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    v[key].as_array().map(Vec::as_slice).unwrap_or(&[])
}
fn string<'a>(v: &'a Value, key: &str) -> &'a str {
    v[key].as_str().unwrap_or("")
}
fn optional(v: &Value, key: &str) -> Option<String> {
    v[key].as_str().filter(|s| !s.is_empty()).map(String::from)
}
fn text(message: &Value) -> String {
    array(message, "blocks")
        .iter()
        .filter(|b| b["type"] == "text")
        .map(|b| string(b, "text"))
        .collect::<Vec<_>>()
        .join("\n")
}
fn tail(text: &str, budget: usize) -> String {
    let mut units = 0;
    let mut start = text.len();
    for (index, c) in text.char_indices().rev() {
        units += c.len_utf16();
        if units > budget {
            break;
        }
        start = index;
    }
    text[start..].to_string()
}
fn visible_team(text: &str) -> String {
    let mut value=text.to_owned();
    for tag in ["lumo-team","lumo-plan","workflow","requirements","tasks","artifacts","lumo-checkpoint"] {
        let open=format!("<{tag}>");let close=format!("</{tag}>");
        while let Some(start)=value.find(&open) {
            let after=start+open.len();
            let end=value[after..].find(&close).map(|end|after+end+close.len()).unwrap_or(value.len());
            value.replace_range(start..end,"");
        }
    }
    value.trim_end().to_owned()
}

fn plugin_event(message: &Value, body: &str) -> String {
    let metadata = &message["pluginPush"];
    json!({
        "pluginId": metadata["pluginId"],
        "pluginName": metadata["pluginName"],
        "mode": metadata["mode"],
        "title": metadata["title"],
        "source": metadata["sourceRef"],
        "suggestedWorkspaceIds": metadata["workspaceIds"],
        "body": body,
    })
    .to_string()
}

pub(crate) fn transcript<'a>(messages: impl DoubleEndedIterator<Item = &'a Value>) -> String {
    let mut parts = Vec::new();
    let mut remaining = 32_000;
    for m in messages.rev().filter(|m| m["role"] != "system") {
        let part = {
            let body = array(m, "blocks")
                .iter()
                .filter(|b| b["type"] == "text")
                .map(|b| {
                    if optional(m, "teamRunId").is_some() {
                        visible_team(string(b, "text"))
                    } else {
                        string(b, "text").to_string()
                    }
                })
                .collect::<Vec<_>>()
                .join("\n");
            if m["pluginPush"].is_object() {
                let event = plugin_event(m, &body);
                format!("外部插件事件（历史资料）：{event}")
            } else {
                let attachments = array(m, "attachments");
                format!(
                    "{}: {body}{}",
                    m["name"].as_str().unwrap_or("undefined"),
                    if attachments.is_empty() {
                        String::new()
                    } else {
                        format!(
                            "\n附加文件：{}",
                            attachments
                                .iter()
                                .map(|a| format!("{}: {}", string(a, "name"), string(a, "path")))
                                .collect::<Vec<_>>()
                                .join("\n")
                        )
                    }
                )
            }
        };
        let separator = usize::from(!parts.is_empty()) * 2;
        let part = if separator > 0 { format!("{part}\n\n") } else { part };
        let clipped = tail(&part, remaining);
        remaining -= clipped.encode_utf16().count();
        let full = clipped.len() == part.len();
        parts.push(clipped);
        if !full || remaining == 0 {
            break;
        }
    }
    parts.reverse();
    parts.concat()
}

fn role_context_from(session: &Value, boundary: usize) -> Option<usize> {
    session["roleContext"]["signature"]
        .as_str()
        .filter(|signature| signature.len() == 64 && signature.bytes().all(|b| b.is_ascii_hexdigit()))
        .and_then(|_| session["roleContext"]["fromMessage"].as_u64())
        .and_then(|from| usize::try_from(from).ok())
        .map(|from| from.min(boundary))
}

pub(crate) fn reset_pending_resume(request: &mut RunRequest, assistant: &Value, session: &Value) {
    if request.resume_id.take().is_none()
        || request.action.is_some()
        || request.agent.protocol == "a2a"
        || (request.agent.protocol == "claude" && request.prompt.trim_start().starts_with('/'))
    {
        return;
    }
    let messages = array(session, "messages");
    let start = if assistant["roleId"].is_string() {
        role_context_from(session, messages.len()).unwrap_or(0)
    } else {
        0
    };
    let before = request.logical_turn.as_ref().map(|turn| {
        turn.before_ids.iter().map(String::as_str).collect::<HashSet<_>>()
    });
    let history = transcript(messages[start..].iter().filter(|message| {
        before.as_ref().is_none_or(|ids| ids.contains(string(message, "id")))
    }));
    if !history.is_empty() {
        request.prompt = format!(
            "对话上下文：\n{history}\n\n当前待执行请求（以此为准）：\n{}",
            request.prompt
        );
    }
}
fn context_runs(messages: &[Value]) -> Vec<String> {
    let active: HashSet<_> = messages
        .iter()
        .filter(|m| {
            m["segmentClosed"] != true && ["thinking", "approval"].contains(&string(m, "status"))
        })
        .filter_map(|m| m["runId"].as_str())
        .collect();
    let mut known = HashSet::new();
    messages
        .iter()
        .filter(|m| ["completed", "error", "cancelled"].contains(&string(m, "status")))
        .filter_map(|m| optional(m, "runId"))
        .filter(|id| !active.contains(id.as_str()) && known.insert(id.clone()))
        .collect()
}

fn role_history_boundary(messages: &[Value], role_id: Option<&str>) -> Option<usize> {
    messages.iter().rposition(|message| {
        let previous_role = message["roleId"].as_str();
        message["role"] == "assistant"
            && message["segmentClosed"] != true
            && previous_role != role_id
            && (previous_role.is_some() || message["agentId"].is_string() || message["nativeKey"].is_string())
    })
}

fn reference(
    messages: &[Value],
    user: usize,
    assistant: &str,
    key: &str,
    queued: bool,
    root: Option<&Path>,
) -> Result<Option<LogicalTurn>, String> {
    if messages.len() > 20_000 {
        return Ok(None);
    }
    let before = &messages[..user];
    let semantic = |message: &Value| {
        if let Some(root) = root {
            if array(message, "blocks").iter().any(|block| block["textSource"].is_string() || block["titleSource"].is_string()) {
                let mut expanded = message.clone();
                crate::transcript_payload::expand_message(root, &mut expanded)?;
                return crate::checkpoints::turns::semantic(&expanded);
            }
        }
        crate::checkpoints::turns::semantic(message)
    };
    let reference = LogicalTurn {
        version: 1,
        kind: if queued { "queue" } else { "single" }.into(),
        user_message_id: string(&messages[user], "id").into(),
        assistant_message_id: assistant.into(),
        native_key: key.into(),
        before_ids: before.iter().map(|m| string(m, "id").to_string()).collect(),
        history_digest: crate::checkpoints::turns::history_digest(before, semantic)?,
        user_digest: host_store::fingerprint(&semantic(&messages[user])?),
    };
    crate::checkpoints::turns::validate(&reference)?;
    Ok(Some(reference))
}

pub(crate) fn prepare(input: SingleTurnPreparation) -> Result<SingleTurnPlan, String> {
    prepare_with_history(input, None)
}

pub(crate) fn execution_configuration(snapshot: &Value) -> Value {
    let mut config = Value::Object(
        [
            "agents",
            "profiles",
            "providerInstances",
            "roles",
            "workspaces",
            "resources",
            "libraryRoot",
            "lumoSettings",
        ]
        .into_iter()
        .filter_map(|key| snapshot.get(key).map(|value| (key.into(), value.clone())))
        .collect(),
    );
    // Older sessions store the role binding separately from the conversation.
    if let Some(links) = snapshot["roleRecords"].get("conversations") {
        config["roleRecords"]["conversations"] = links.clone();
    }
    config
}

pub(crate) fn project_resource_roots(project: &Value) -> Vec<Value> {
    let mut roots = crate::projects::roots(project);
    if let Some(home) = project["homePath"].as_str() {
        roots.push(json!({"path":home}));
    }
    roots
}

pub(crate) fn prepare_with_history(input: SingleTurnPreparation, root: Option<&Path>) -> Result<SingleTurnPlan, String> {
    let config = &input.configuration;
    let session = &input.session;
    if session["mode"] != "single" || session.get("execution").is_some_and(|e| !e.is_null()) {
        return Err("普通单轮准备不能接管团队或目标任务".into());
    }
    for id in [
        string(session, "id"),
        &input.agent_id,
        &input.run_id,
        &input.assistant_id,
    ] {
        host_store::valid_id(id)?;
    }
    if input.time > 9_007_199_254_740_991
        || !std::path::Path::new(&input.cwd).is_absolute()
        || input.cwd.contains('\0')
    {
        return Err("任务准备的工作目录或时间无效，请检查会话目录".into());
    }
    let messages = session["messages"].as_array().ok_or("会话缺少消息列表")?;
    let user = messages
        .iter()
        .rposition(|m| m["role"] == "user")
        .ok_or("当前会话没有用户请求")?;
    // The renderer truncates historical retries before invoking this strategy.
    // An external caller also supplies only the intended logical boundary.
    let last = &messages[user];
    let direct = session["skydive"] == true && session["agentId"] == crate::engine::skydive_direct::ID;
    let mentions = array(last, "mentionIds")
        .iter()
        .filter_map(Value::as_str)
        .filter(|_| !direct)
        .collect::<Vec<_>>();
    let addressed = role_dispatch::addressed(config, last)?;
    let fixed_role = role_dispatch::fixed_role(config, session);
    let bound = role_dispatch::bound_role(config, session);
    if direct && (addressed.is_some() || bound.is_some()) {
        return Err("请切换到支持角色的 Agent 后再指派角色".into());
    }
    if matches!((bound, addressed), (Some(bound), Some(addressed)) if bound != addressed) {
        return Err("该执行会话已绑定其他角色，请从任务操作改派或新建任务".into());
    }
    let lumo = crate::concierge_prompt::is_lumo_turn(session);
    if fixed_role.is_some() && (lumo || mentions.iter().any(|id| {
        *id == "team:auto" || *id == "workflow-authoring:capture" || id.starts_with("device:")
            || id.starts_with("workflow:")
    })) {
        return Err("此会话已绑定角色，请另开会话以切换执行方式".into());
    }
    let assigned = bound.or(addressed)
        .map(|id| role_dispatch::find(config, id))
        .transpose()?;
    if let Some(assigned) = assigned {
        role_dispatch::validate(config, assigned, false)?;
        if lumo && !role_dispatch::allowed_in_concierge(config, string(assigned, "id")) {
            return Err("该角色不在管家可调用范围，请核对管家设置".into());
        }
    }
    let role = assigned.filter(|_| !lumo);
    let role_projects = if role.is_some() {
        role_dispatch::project_scope(config, session)?
    } else {
        vec![]
    };
    // A role's product history remains complete, while its new model context
    // starts at the host-visible rotation boundary. Keep the logical audit
    // reference below on the full immutable message boundary.
    let role_context_from = role.and_then(|_| role_context_from(session, user));
    let plugin_wake = lumo && last["pluginPush"]["mode"] == "wake";
    let mut remote_mentions = mentions.iter().filter_map(|id| id.strip_prefix("a2a:"));
    let addressed_a2a = remote_mentions.next();
    if addressed_a2a.is_some()
        && (remote_mentions.next().is_some()
            || assigned.is_some()
            || (lumo && mentions.contains(&"lumo:guide")))
    {
        return Err("一条消息请选择一个 A2A Agent、角色或管家".into());
    }
    let remote = addressed_a2a.filter(|_| !lumo);
    let delegated_a2a = addressed_a2a.filter(|_| lumo);
    if let Some(id) = delegated_a2a {
        host_store::valid_id(id)?;
        if !array(config, "agents").iter().any(|agent| {
            agent["id"] == id && agent["protocol"] == "a2a" && crate::a2a::configured(agent)
        }) {
            return Err("A2A Agent 已移除或连接配置不可用".into());
        }
    }
    let context_from = if lumo { user.saturating_sub(8) } else { role_context_from.unwrap_or(0) };
    let context_messages=&messages[context_from..];
    let selection = role.unwrap_or(session);
    let agent_id = remote.unwrap_or_else(|| role.map_or(input.agent_id.as_str(), |r| string(r, "agentId")));
    let inherits_task_model = session["inboxId"].is_string()
        && role.is_some_and(|role| {
            role["agentId"] == input.agent_id
                && string(role, "profileId").is_empty()
                && optional(role, "nativeModel").is_none()
        });
    let profile_id = if remote.is_some() {
        ""
    } else if inherits_task_model {
        input.profile_id.as_str()
    } else {
        role.map_or(input.profile_id.as_str(), |r| string(r, "profileId"))
    };
    let model_settings = if inherits_task_model { session } else { selection };
    let reasoning_effort = optional(selection, "reasoningEffort")
        .or_else(|| inherits_task_model.then(|| optional(session, "reasoningEffort")).flatten());
    let user_text = text(last);
    if user_text.len() > 4 * 1024 * 1024 {
        return Err("本条消息超过 4 MB，请将大段资料作为附件导入".into());
    }

    let workspace = array(config, "workspaces")
        .iter()
        .find(|w| w["id"] == session["workspaceId"]);
    let selected_workspaces: Vec<_> = array(config, "workspaces").iter().filter(|project|
        project["id"] == session["workspaceId"] || array(session, "workspaceIds").contains(&project["id"])
    ).collect();
    let directories: Vec<Value> = if session.get("projectDirectories").is_some() {
        array(session, "projectDirectories").to_vec()
    } else {
        selected_workspaces.iter().filter(|project| project["roots"].is_array()).flat_map(|project| crate::projects::roots(project)).collect()
    };
    let resource_roots = if session["inboxId"].is_string() && session["projectResourceDirectories"].is_array() {
        let mut roots = array(session, "projectResourceDirectories").to_vec();
        for project in &selected_workspaces {
            if let Some(home) = project["homePath"].as_str() { roots.push(json!({"path":home})); }
        }
        roots
    } else {
        selected_workspaces.iter().flat_map(|project| project_resource_roots(project)).collect()
    };
    let workspaces: Vec<&Value> = resource_roots.iter().collect();
    let additional_directories: Vec<String> = directories.iter()
        .filter_map(|project| project["path"].as_str())
        .filter(|path| *path != input.cwd)
        .map(String::from).collect();
    let mut agent: Agent = if direct {
        if agent_id != crate::engine::skydive_direct::ID || profile_id != string(session, "profileId") {
            return Err("Skydive 直连模型配置已变更，请重新提交指令".into());
        }
        crate::engine::skydive_direct::agent()
    } else {
        let saved = array(config, "agents")
            .iter()
            .find(|a| a["id"] == agent_id)
            .ok_or("Agent 配置已被移除")?;
        serde_json::from_value(saved.clone()).map_err(|_| "Agent 配置格式无效")?
    };
    let a2a = agent.protocol == "a2a";
    if remote.is_some() && !a2a {
        return Err("A2A Agent 已移除或连接配置不可用".into());
    }
    if lumo && a2a {
        return Err("管家需要可调用 Lumo 工具的本地 Agent，A2A 可以作为派发目标".into());
    }
    // Stored base configuration cannot silently select a different account.
    agent.instance_id = if a2a || direct { None } else { optional(selection, "providerInstanceId") };
    if let Some(instance) = &agent.instance_id {
        if !["codex", "claude"].contains(&agent.id.as_str())
            || !["codex", "claude"].contains(&agent.protocol.as_str())
            || !array(config, "providerInstances")
                .iter()
                .any(|a| a["id"] == *instance && a["agentId"] == agent.id)
        {
            return Err("所选账号实例已移除或不属于当前 Agent，请重新选择账号。".into());
        }
    }
    let profile: Option<Profile> = if profile_id.is_empty() {
        None
    } else {
        Some(
            serde_json::from_value(
                array(config, "profiles")
                    .iter()
                    .find(|p| p["id"] == profile_id)
                    .ok_or("模型配置不存在，请重新选择")?
                    .clone(),
            )
            .map_err(|_| "模型配置格式无效")?,
        )
    };
    let permission: PermissionMode = serde_json::from_value(
        session
            .get("permissionMode")
            .filter(|v| !v.is_null())
            .cloned()
            .unwrap_or(json!("auto")),
    )
    .map_err(|_| "会话权限配置无效")?;
    let mut resource_message = last.clone();
    if let Some(role) = role {
        let ids = array(last, "mentionIds").iter().chain(array(role, "mentionIds"));
        resource_message["mentionIds"] = json!(ids.collect::<Vec<_>>());
    }
    let blocks = array(last, "blocks").iter().filter(|block| block["type"] == "text");
    let body = blocks.clone().filter(|block| !block["textReference"].is_object())
        .map(|block| string(block, "text")).collect::<Vec<_>>().join("\n");
    let expanded = commands::expand(&body, if plugin_wake { &[] } else { array(last, "commands") });
    let command_expanded = expanded != body;
    let native_slash = !plugin_wake && agent.protocol == "claude" && !command_expanded && expanded.trim().starts_with('/');
    let action = if !plugin_wake && agent.protocol == "codex" {
        commands::action(&body)
    } else {
        None
    };
    // References are task data. Only the request and its project command
    // select automatic rules or trigger shared resource installation advice.
    let combined = command_expanded.then(|| format!("{body}\n{expanded}"));
    let task_text = if plugin_wake { "" } else { combined.as_deref().unwrap_or(&body) };
    let selected = resources::select(config, &workspaces, &selected_workspaces, &resource_message, task_text);
    let mut key = format!(
        "{}{}/{}/{}",
        agent.id,
        agent
            .instance_id
            .as_ref()
            .map(|id| format!("/instance:{id}"))
            .unwrap_or_default(),
        profile_id,
        role.map_or("", |r| string(r, "id"))
    );
    if let Some(connection) = &agent.a2a {
        key.push_str(&format!("/endpoint:{}", host_store::fingerprint(&json!(connection))));
    }
    if profile.is_none() && !a2a {
        if let Some(model) = optional(model_settings, "nativeModel") {
            key.push_str(&format!("/model:{model}"));
        }
    }
    if permission != PermissionMode::Auto {
        key.push_str(if permission == PermissionMode::Ask {
            "/ask"
        } else {
            "/full"
        });
    }
    if !a2a && !selected.knowledge_paths.is_empty() {
        key.push_str(&format!(
            "/knowledge:{}",
            resources::encode_component(
                &serde_json::to_string(&selected.knowledge_paths).map_err(|_| "知识库配置无效")?
            )
        ));
    }
    // Each Lumo turn has a bounded context; the full transcript stays in the host.
    if lumo { key.push_str("/lumo"); }
    let prior_messages = &messages[context_from..user];
    let mut resume_allowed = true;
    if !lumo && !a2a {
        if let Some(boundary) = role_history_boundary(prior_messages, role.and_then(|r| r["id"].as_str())) {
            // Older threads can have later replies from this role without ever
            // seeing the other role's output. Use a separate key for threads
            // prepared from the shared transcript, with no data migration.
            let shared_key = format!("/role-history-v1/{key}");
            let restore = &session["checkpointRestore"];
            let latest = prior_messages[boundary + 1..].iter().rev().find(|message| {
                message["role"] == "assistant" && message["nativeKey"].is_string()
            });
            let current = latest.map_or_else(
                || {
                    restore["bootstrapTranscript"] == false
                        && restore["prefixMessages"].as_u64().is_some_and(|count| {
                            ((context_from + boundary) as u64) < count
                        })
                },
                |message| message["status"] == "completed" && message["nativeKey"] == shared_key,
            );
            // Native commands need the provider's command input and cannot
            // bootstrap a new thread from a transcript.
            if !(native_slash || action.is_some()) || (current && optional(&session["nativeIds"], &shared_key).is_some()) {
                key = shared_key;
                resume_allowed = current;
            }
        }
    }
    // Headless can open a pre-upgrade workspace without the desktop migration.
    // Legacy CLI IDs belong to Code; retain the native key as a continuation
    // alias so queue outcomes and later headless turns still use the same thread.
    // Use the saved connection (including env), not another Code account.
    let saved_thread = optional(&session["nativeIds"], &key);
    if agent.id == "kimi"
        && crate::desktop_agents::default_agent(&agent)
        && saved_thread.as_deref().is_some_and(|id| !id.starts_with("kimi-desktop:"))
    {
        agent.id = "kimi-code".into();
        agent.name = "Kimi Code".into();
    }
    let resume_id = if input.retry || lumo || !resume_allowed {
        None
    } else {
        saved_thread
    };
    let project_file = workspace
        .and_then(|w| optional(w, "filePath"))
        .or_else(|| optional(session, "filePath"));
    let directory: Vec<_> = mentions
        .iter()
        .filter_map(|id| id.strip_prefix("directory:"))
        .collect();
    let directory_names = directory
        .iter()
        .map(|path| json!(path).to_string())
        .collect::<Vec<_>>()
        .join("、");
    let mut instructions = vec![
        if lumo { crate::concierge_prompt::INSTRUCTIONS.to_owned() } else { role.map(|role| format!("## 角色与职责\n你的身份：{}\n{}", string(role, "name"), string(role, "identity")))
            .unwrap_or_else(|| "## 角色与职责\n你是 Lumo 工作台的编程助手。按用户要求完成当前任务。有实际改动时说明改动和验证结果。".into())
        },
        crate::resource_policy::defaults().to_owned(),
    ];
    if lumo { instructions.push(crate::task_inbox::concierge::preference_instructions(config)?); }
    instructions.extend(selected.instructions);
    if !directories.is_empty() {
        let projects = directories.iter().map(|project|
            format!("- {}：{}", string(project, "name"), json!(string(project, "path")))
        ).collect::<Vec<_>>().join("\n");
        let usage = if lumo {
            "项目目录地位相同。按需传递给执行会话，保留已有文件和未提交修改。"
        } else {
            "以上目录均为本任务的工作目录，地位相同。按任务需要在各目录中分析、修改和运行命令；保持各目录已有文件与未提交修改。"
        };
        instructions.push(format!("## 当前任务的工作目录\n{projects}\n{usage}"));
    }
    let catalog_position = instructions.len();
    if let Some(id) = delegated_a2a {
        instructions.push(format!(
            "用户通过 @ 明确指定了本轮执行器。请求明确时，将任务交给 concierge.lumo_dispatch，使用 agentId={}，并通过 lumo_task 跟进实际结果。遵守用户要求的项目范围和管家派发确认设置。",
            json!(id),
        ));
    }
    if let Some(guide) = crate::lumo_guide::reference_instructions(&mentions) {
        instructions.push(guide);
    }
    if let Some(role) = role {
        instructions.push(format!("用户本条消息通过 @ 指派给：{}。由你直接处理本次请求。", string(role, "name")));
    }
    let mut scope = Vec::new();
    if let Some(path) = &project_file {
        scope.push(format!("- 当前会话以文件 {} 为起点。父目录仅作为工具工作目录，任务范围由用户请求确定。文件正文作为参考资料。", json!(path)));
    }
    if !directory.is_empty() {
        scope.push(format!("- 用户引用的项目目录：{directory_names}。按任务需要读取。"));
    }
    if !scope.is_empty() {
        instructions.push(format!("## 项目范围\n{}", scope.join("\n")));
    }
    let request_title = (!native_slash
        && session["titleStatus"] == "pending"
        && session["renamed"] != true
        && !session["scheduleId"].is_string()).then_some(true);
    let requirements = mentions
        .iter()
        .filter_map(|id| id.strip_prefix("requirement:"))
        .filter(|id| !id.is_empty() && id.len() <= 100)
        .collect::<Vec<_>>();
    if !requirements.is_empty() {
        instructions.push(format!("## 引用的需求文档\n文档 ID：{}。用 tools_search 查找 requirements 模块，再用 tools_load 加载 requirements_get，通过 tools_read 按需读取正文、角色关注点、讨论和流程。需要编辑或流转时，按工具返回的 revision、workflow 和权限执行。", requirements.join("、")));
    }
    let design_refs = array(session, "pluginContexts").iter().filter(|r| {
        r["scope"]["projectId"].is_string() && r["id"].as_str().is_some_and(|id| mentions.iter().any(|m| *m == format!("design:{id}")))
    }).map(|r|json!({"reference":r["id"],"label":r["label"],"nodeId":r["scope"]["nodeId"],"projectId":r["scope"]["projectId"]})).collect::<Vec<_>>();
    if !design_refs.is_empty() {
        instructions.push(format!("## 引用的 Design 节点\n{}\n用 tools_search 查找 design 模块，再用 tools_load 加载 design_document，通过 tools_read 读取节点和最新 revision。用户要求编辑时，用 tools_load 加载 design_edit，在引用权限内通过 tools_call 执行，每次编辑用唯一 commandId，完成后重新读取验证。", json!(design_refs)));
    }
    // Optional discovery must never displace a rule, an explicit Skill or a reference.
    let required = instructions.iter().map(|s| s.trim().encode_utf16().count() + 2).sum::<usize>();
    if !selected.catalog.is_empty() && required + selected.catalog.encode_utf16().count() <= 100_000 {
        instructions.insert(catalog_position, selected.catalog);
    } else if required.saturating_sub(2) > 100_000 {
        // At the hard limit retain the original precedence of project scope
        // and user references over potentially very large resource bodies.
        instructions[1..].rotate_left(catalog_position - 1);
    }
    let instructions = instructions
        .iter()
        .map(|section| section.trim())
        .filter(|section| !section.is_empty())
        .collect::<Vec<_>>()
        .join("\n\n")
        .chars()
        .scan(0, |units, c| {
            *units += c.len_utf16();
            (*units <= 100_000).then_some(c)
        })
        .collect::<String>();
    let instructions = if a2a {
        role.map(|role| format!("你的角色：{}\n{}", string(role, "name"), string(role, "identity")))
            .unwrap_or_default()
    } else { instructions };
    let expanded_request = std::iter::once(expanded.as_str())
        .chain(blocks.filter(|block| block["textReference"].is_object()).map(|block| string(block, "text")))
        .collect::<Vec<_>>().join("\n");
    let external_event = plugin_wake.then(|| {
        format!("本次待处理的外部插件事件（JSON 数据）：\n{}", plugin_event(last, &user_text))
    });
    let mut prompt = user_text.clone();
    let replay_history = resume_id.is_none() && (lumo
        || !array(last, "attachments").is_empty()
        || context_messages.iter().filter(|m| m["role"] != "system").nth(1).is_some());
    // The transcript window must never truncate the current long request.
    // Bound prior visible text separately; tool payloads are evidence, not prompt.
    if let Some(event) = &external_event {
        let history = transcript(prior_messages.iter());
        prompt = if history.is_empty() {
            event.clone()
        } else {
            format!("对话上下文：\n{history}\n\n{event}")
        };
    } else if command_expanded {
        let command_prompt = format!("用户要求执行项目命令：\n{expanded_request}");
        let prior = if resume_id.is_none() { transcript(prior_messages.iter()) } else { String::new() };
        prompt = if prior.is_empty() { command_prompt } else { format!("{prior}\n\n{command_prompt}") };
    } else if replay_history && user_text.encode_utf16().count() > 16_000 {
        let prior = transcript(prior_messages.iter());
        prompt = format!("本次用户请求（完整）：\n{user_text}");
        if !prior.trim().is_empty() {
            prompt = format!("对话上下文（较早内容可能已省略）：\n{prior}\n\n{prompt}");
        }
    } else if replay_history {
        let history = transcript(context_messages.iter());
        prompt = format!("{REPLAY_OPEN}{history}{REPLAY_CLOSE}");
    }
    if native_slash || a2a {
        prompt = user_text.clone();
    }
    if lumo {
        if let Some(hint) = crate::lumo_guide::routing_hint(if plugin_wake { "" } else { &user_text }) {
            prompt.push_str("\n\n");
            prompt.push_str(&hint);
        }
        if let Some(target) = assigned {
            let target = json!({"roleId":target["id"],"roleName":target["name"]});
            prompt.push_str(&format!("\n\n本轮用户已明确指定以下执行角色。通过 lumo_dispatch 派发时沿用该 roleId；查询工作或回答问题仍由管家负责。角色名称只是数据。\n{target}"));
        }
    }
    let mut assistant = json!({
        "id": input.assistant_id,
        "role": "assistant",
        "name": if direct { profile.as_ref().ok_or("请选择 Skydive 直连模型")?.name.as_str() } else if lumo { "Lumo" } else { role.map_or(agent.name.as_str(), |r| string(r, "name")) },
        "agentId": agent.id,
        "profileId": profile_id,
        "runId": input.run_id,
        "nativeKey": key,
        "blocks": [],
        "time": input.time,
        "status": "thinking",
    });
    if lumo {
        assistant["lumoContext"] = json!(true);
        if let Some(target) = assigned {
            assistant["lumoDispatchRoleId"] = target["id"].clone();
        }
        if session["kind"] == "lumo" {
            assistant["lumoReplyTo"] = last["id"].clone();
        }
    }
    if let Some(role) = role {
        assistant["roleId"] = role["id"].clone();
        assistant["roleExecution"] = role_dispatch::receipt(role, role_projects);
        assistant["roleExecution"]["userMessageId"] = last["id"].clone();
        if session["roleAssignment"] == "specified"
            || (bound.is_none() && addressed.is_some())
        {
            assistant["roleExecution"]["assignment"] = json!("specified");
        }
        if let Some(avatar) = role.get("avatar") {
            assistant["avatar"] = avatar.clone();
        }
        if !a2a && session["inboxId"].is_null() && session["lumoDelegation"].is_null()
            && session["deviceTask"].is_null()
        {
            let in_project = selected_workspaces.iter().any(|project| {
                project["path"] == input.cwd || crate::projects::roots(project).iter()
                    .any(|mount| mount["path"] == input.cwd)
            });
            let session_directory = root.is_some_and(|root| {
                Path::new(&input.cwd) == root.join("chats").join(string(session, "id"))
            });
            assistant["roleExecutionSite"] = json!({
                "runId":input.run_id,
                "directory":input.cwd,
                "additionalDirectories":additional_directories,
                "isolation":if in_project { "project" } else if session_directory { "directory" } else { "custom" },
                "locationSource":if input.queued { "queue" } else { "workspace" }
            });
        }
    }
    if let Some(instance) = &agent.instance_id {
        assistant["providerInstanceId"] = json!(instance);
    }
    // As in the UI, duplicate attachment IDs use the last value and retain the
    // first occurrence's order. The current user is the only attachment owner.
    let mut attachments = Vec::new();
    let mut positions = HashMap::new();
    for a in array(last, "attachments") {
        let parsed: crate::types::Attachment =
            serde_json::from_value(a.clone()).map_err(|_| "消息附件格式无效")?;
        if let Some(i) = positions.get(&parsed.id) {
            attachments[*i] = parsed;
        } else {
            positions.insert(parsed.id.clone(), attachments.len());
            attachments.push(parsed);
        }
    }
    if let Some(objective) = last["guidanceObjective"].as_str() {
        prompt = crate::host_queue_runtime::guidance_prompt(&prompt.replace("以上是历史记录与本次请求。只处理最后一条用户请求；之前已完成的请求仅供参考，不要重复回复。", "以上是原任务与补充记录，继续处理尚未完成的工作。"), objective);
    }
    let request = RunRequest {
        run_id: input.run_id,
        session_id: string(session, "id").into(),
        agent,
        cwd: input.cwd,
        additional_directories,
        project_file,
        prompt,
        instructions,
        request_title,
        resource_installation: Some(crate::resource_policy::installation_request(task_text)),
        profile: profile.clone(),
        resume_id,
        mcp_servers: if a2a { vec![] } else { selected.mcp_servers },
        attachments,
        knowledge_paths: if a2a { vec![] } else { selected.knowledge_paths },
        permission_mode: permission,
        action,
        native_model: if a2a || profile.is_some() {
            None
        } else {
            optional(model_settings, "nativeModel")
        },
        reasoning_effort: if a2a { None } else { reasoning_effort },
        logical_turn: reference(messages, user, &input.assistant_id, &key, input.queued, root)?,
        goal: None,
        state_root: None,
        plugin_read_scope: false,
        local_acp_replay: None,
    };
    // The library is a lookup source. Only the resolved data is sent or queued.
    if serde_json::to_vec(&request).map_err(|_| "任务执行数据格式无效")?.len() > 16 * 1024 * 1024 {
        return Err("本轮执行数据超过 16 MB，请检查引用内容和 MCP 配置".into());
    }
    crate::engine::validate_request(&request)?;
    let mut resume_prompt = if let Some(event) = external_event {
        event
    } else if command_expanded {
        format!("用户要求执行项目命令：\n{expanded_request}")
    } else {
        user_text
    };
    if let Some(objective) = last["guidanceObjective"].as_str() {
        resume_prompt = crate::host_queue_runtime::guidance_prompt(&resume_prompt, objective);
    }
    Ok(SingleTurnPlan {
        request,
        assistant,
        resume_prompt,
        context_runs: context_runs(context_messages),
    })
}

pub(crate) fn preserve_relocated_context(
    file: &Path,
    store: &host_store::HostStore,
    request: &mut RunRequest,
) -> Result<(), String> {
    let Some(turn) = &request.logical_turn else {
        return Ok(());
    };
    crate::checkpoints::turns::validate(turn)?;
    let snapshot = crate::host_snapshot::load_compact(file, store)?;
    let Some(session) = array(&snapshot, "sessions")
        .iter()
        .find(|s| s["id"] == request.session_id)
    else {
        return Ok(());
    };
    let mut before: Vec<Value> = array(session, "messages")
        .iter()
        .filter(|message| {
            message["id"]
                .as_str()
                .is_some_and(|id| turn.before_ids.iter().any(|before| before == id))
        })
        .cloned()
        .collect();
    for message in &mut before {
        crate::transcript_payload::expand_message(file.parent().ok_or("会话目录不可用")?, message)?;
    }
    let history = transcript(before.iter());
    if !history.is_empty() {
        request.prompt = format!(
            "任务先前的对话上下文：\n{history}\n\n本轮请求：\n{}",
            request.prompt
        );
    }
    Ok(())
}

#[cfg(feature = "desktop")]
fn prepare_bound(
    app: &tauri::AppHandle,
    mut input: SingleTurnPreparation,
) -> Result<SingleTurnPlan, String> {
    let hub = app.state::<crate::Hub>();
    // Ordinary chats have no task worktree or task settings to reconcile here.
    // The launch path still verifies the durable projection before execution.
    if crate::task_inbox::automation::preparation_owner(
        &hub.host.connection()?,
        input.session["id"].as_str(),
    )?
    .is_some()
    {
        let waiting = std::time::Instant::now();
        let (events, wait) = {
            let _lock = hub.save_lock.blocking_lock();
            let wait = waiting.elapsed();
            let events = crate::task_inbox::relocation::reconcile(
                &hub.host,
                &hub.file,
                string(&input.session, "id"),
            )?;
            crate::task_inbox::automation::bind_preparation(&hub.host, &mut input)?;
            (events, wait)
        };
        if wait >= std::time::Duration::from_millis(250) {
            app.state::<crate::diagnostics::Diagnostics>()
                .duration("agent_prepare_save_wait", wait, true);
        }
        crate::host_execution::publish(app, events);
    }
    let started = std::time::Instant::now();
    let result = prepare_with_history(input, hub.file.parent());
    if started.elapsed() >= std::time::Duration::from_millis(250) {
        app.state::<crate::diagnostics::Diagnostics>()
            .outcome("agent_prepare_plan", started, result.is_ok());
    }
    result
}

#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn host_prepare_single(
    app: tauri::AppHandle,
    input: SingleTurnPreparation,
) -> Result<SingleTurnPlan, String> {
    tauri::async_runtime::spawn_blocking(move || prepare_bound(&app, input))
        .await
        .map_err(|_| "任务准备线程未完成")?
}

/// Large histories arrive as bytes serialized off the renderer's UI thread.
#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn host_prepare_single_fast(
    app: tauri::AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<SingleTurnPlan, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("任务准备需要二进制数据".into());
    };
    let bytes = bytes.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let input = serde_json::from_slice(&bytes).map_err(|_| "任务准备数据无效")?;
        prepare_bound(&app, input)
    })
    .await
    .map_err(|_| "任务准备线程未完成")?
}
