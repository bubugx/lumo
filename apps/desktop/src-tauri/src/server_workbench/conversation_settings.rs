use super::{lookup, read};
use crate::{
    host_execution, host_sessions, host_snapshot, host_team,
    remote_tasks::{composer, str_arg},
    types::{Agent, PermissionMode},
    worker_host::{Host, Services},
};
use rusqlite::TransactionBehavior;
use serde_json::{json, Value};

pub(crate) const MODEL_FIELDS: [&str; 5] = [
    "agentId",
    "providerInstanceId",
    "profileId",
    "nativeModel",
    "reasoningEffort",
];

fn optional<'a>(args: &'a Value, key: &str) -> Result<Option<&'a str>, String> {
    let Some(value) = args.get(key).filter(|value| !value.is_null()) else {
        return Ok(None);
    };
    let value = value
        .as_str()
        .filter(|text| text.encode_utf16().count() <= 200 && !text.chars().any(char::is_control))
        .ok_or_else(|| format!("{key} 格式无效，请重新选择"))?;
    Ok((!value.is_empty()).then_some(value))
}

fn exists(snapshot: &Value, collection: &str, field: &str, value: &str) -> bool {
    snapshot[collection]
        .as_array()
        .is_some_and(|items| items.iter().any(|item| item[field] == value))
}

fn effort_format(text: &str) -> bool {
    text.len() <= 64
        && text
            .as_bytes()
            .first()
            .is_some_and(u8::is_ascii_alphanumeric)
        && text
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"_.-".contains(&byte))
}

pub(super) fn selection(
    snapshot: &Value,
    current: &Value,
    args: &Value,
) -> Result<(Value, bool), String> {
    if crate::host_preparation::role_dispatch::bound_role(snapshot, current).is_some() {
        return Err("单角色会话沿用角色的执行设置，请在角色配置中调整".into());
    }
    let agent_id = str_arg(args, "agentId")?;
    let agent = composer::agent(snapshot, agent_id)?;
    let account = optional(args, "providerInstanceId")?;
    let profile = optional(args, "profileId")?;
    let model = optional(args, "nativeModel")?;
    let effort = optional(args, "reasoningEffort")?;
    let protocol = agent["protocol"].as_str().unwrap_or_default();
    if account.is_some_and(|id| {
        !matches!(agent_id, "codex" | "claude")
            || !matches!(protocol, "codex" | "claude")
            || !snapshot["providerInstances"]
                .as_array()
                .is_some_and(|items| {
                    items
                        .iter()
                        .any(|item| item["id"] == id && item["agentId"] == agent_id)
                })
    }) {
        return Err("账号实例不可用，请重新选择账号".into());
    }
    if profile.is_some_and(|id| {
        !exists(snapshot, "profiles", "id", id)
            || !crate::engine::provider_capabilities(protocol).is_ok_and(|caps| caps.custom_models)
    }) {
        return Err("当前 Agent 的自定义模型不可用，请重新选择".into());
    }
    if profile.is_some() && model.is_some() {
        return Err("请选择一个模型".into());
    }
    if model.is_some() && protocol == "a2a" {
        return Err("当前 Agent 不支持选择原生模型".into());
    }
    if effort.is_some_and(|value| !effort_format(value)) {
        return Err("思考深度无效，请重新选择".into());
    }
    let mut selected = json!({
        "agentId":agent_id,"providerInstanceId":account,"profileId":profile.unwrap_or_default(),
        "nativeModel":model,"reasoningEffort":effort,
    });
    let changed = MODEL_FIELDS[..4].iter().any(|field| {
        current[*field].as_str().unwrap_or_default()
            != selected[*field].as_str().unwrap_or_default()
    });
    if !changed && args.get("reasoningEffort").is_none() {
        selected["reasoningEffort"] = current["reasoningEffort"].clone();
    }
    Ok((selected, changed))
}

#[test]
fn workbench_cannot_override_task_or_delegated_role_models() {
    let snapshot = json!({"agents":[{"id":"codex","protocol":"codex"}]});
    let args = json!({"agentId":"codex","nativeModel":"another-model"});
    assert!(selection(&snapshot, &Value::Null, &args).is_ok());
    for session in [
        json!({"mode":"single","inboxId":"task","roleIds":["reviewer"]}),
        json!({"mode":"single","lumoDelegation":{"kind":"session","roleId":"reviewer"}}),
    ] {
        assert!(selection(&snapshot, &session, &args).unwrap_err().contains("角色"));
    }
}

fn session<'a>(snapshot: &'a Value, id: &str) -> Result<&'a Value, String> {
    let current = lookup(snapshot, id)?;
    if current["archivedAt"].is_number() {
        return Err("请先恢复归档会话".into());
    }
    Ok(current)
}

pub(super) fn permission(value: &Value) -> Result<PermissionMode, String> {
    serde_json::from_value(value.clone()).map_err(|_| "访问权限无效".into())
}

pub(super) async fn set_mode(app: &Host, id: String, args: Value) -> Result<(), String> {
    let events = read(app, move |file, store| {
        let mode = str_arg(&args, "mode")?;
        if !matches!(mode, "single" | "team") {
            return Err("会话模式无效".into());
        }
        let snapshot = host_snapshot::load_compact(file, store)?;
        let current = session(&snapshot, &id)?;
        let changed = current["mode"] != mode;
        if mode == "team" && current["kind"] == "lumo" {
            return Err("Lumo 会在独立任务中安排协作，请直接描述目标".into());
        }
        if !changed && args.get("roleIds").is_none() {
            return Ok(vec![]);
        }
        if crate::host_preparation::role_dispatch::bound_role(&snapshot, current).is_some() {
            return Err("此会话已绑定角色，请新建会话以切换执行方式".into());
        }
        let mut db = store.connection()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|error| error.to_string())?;
        if crate::remote_tasks::conversation::active(&tx, &id)? {
            return Err("请先停止任务再切换模式".into());
        }
        let roles: Vec<_> = composer::roles(&snapshot)
            .filter_map(|role| role["id"].as_str())
            .collect();
        if mode == "team" && roles.is_empty() {
            return Err("请先配置至少一个可用角色".into());
        }
        let mut patch = json!({"mode":mode});
        if let Some(ids) = args.get("roleIds") {
            let ids = ids
                .as_array()
                .filter(|ids| {
                    ids.len() <= 100
                        && ids.iter().all(|id| {
                            id.as_str().is_some_and(|id| {
                                roles.contains(&id)
                                    || current["roleIds"].as_array().is_some_and(|values| {
                                        values.iter().any(|value| value == id)
                                    })
                            })
                        })
                })
                .ok_or("角色已移除，请重新选择")?;
            patch["roleIds"] = json!(ids);
        }
        if changed {
            patch["execution"] = Value::Null;
        }
        let result = host_sessions::commit_session_settings(
            &tx,
            &uuid::Uuid::new_v4().to_string(),
            &id,
            &snapshot,
            patch,
            changed,
        )?;
        tx.commit().map_err(|error| error.to_string())?;
        Ok(result.event.into_iter().collect())
    })
    .await?;
    app.publish(events);
    Ok(())
}

pub(super) async fn set_permission(
    app: &Host,
    id: String,
    mode: PermissionMode,
) -> Result<(), String> {
    let _update = host_sessions::PERMISSION_UPDATE.lock().await;
    let target = id.clone();
    let (events, task_changed) = read(app, move |file, store| {
        let snapshot = host_snapshot::load_compact(file, store)?;
        let mut db = store.connection()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|error| error.to_string())?;
        let (event, changed) = host_sessions::set_permission_on(&tx, &target, &snapshot, mode)?;
        tx.commit().map_err(|error| error.to_string())?;
        let mut events: Vec<_> = event.into_iter().collect();
        events.extend(store.execution_permission(&target, mode)?);
        events.extend(host_team::permission(store, &target, mode)?);
        Ok((events, changed))
    })
    .await?;
    host_execution::publish(app, events);
    if task_changed {
        crate::task_inbox::changed(app);
    }
    let running: Vec<_> = app
        .runs()
        .lock()
        .await
        .values()
        .filter(|process| process.request.session_id == id && !*process.done.borrow())
        .cloned()
        .collect();
    crate::engine::update_permissions(running, mode).await
}

fn discovery_settings(
    snapshot: &Value,
    current: &Value,
    selected: &Value,
) -> Result<(Agent, Option<String>), String> {
    let id = str_arg(selected, "agentId")?;
    let saved = composer::agent(snapshot, id)?;
    let mut agent: Agent = serde_json::from_value(saved.clone()).map_err(|_| "Agent 配置无效")?;
    agent.instance_id = selected["providerInstanceId"].as_str().map(str::to_owned);
    let cwd = current["directory"]
        .as_str()
        .map(str::to_owned)
        .or_else(|| {
            current["workspaceId"].as_str().and_then(|id| {
                let work = composer::workspace(snapshot, id).ok()?;
                work["path"].as_str().map(str::to_owned)
            })
        });
    Ok((agent, cwd))
}

pub(super) async fn set_agent(app: &Host, id: String, args: Value) -> Result<(), String> {
    let effort = optional(&args, "reasoningEffort")?.map(str::to_owned);
    let mut checked = None;
    if let Some(effort) = effort.as_deref() {
        let request = args.clone();
        let target = id.clone();
        let (agent, cwd, selected) = read(app, move |file, store| {
            let snapshot = host_snapshot::load_compact(file, store)?;
            let current = session(&snapshot, &target)?;
            let (selected, _) = selection(&snapshot, current, &request)?;
            let (agent, cwd) = discovery_settings(&snapshot, current, &selected)?;
            Ok((agent, cwd, selected))
        })
        .await?;
        if agent.id != "cursor" {
            let model_id = selected["nativeModel"].as_str();
            let available = if selected["profileId"] == "" {
                app.discover_models(agent.clone(), cwd.clone(), model_id.map(str::to_owned))
                    .await
                    .unwrap_or_default()
            } else {
                vec![]
            };
            let model = available.iter().find(|model| {
                model_id.map_or_else(|| model["isDefault"] == true, |id| model["id"] == id)
            });
            let allows = matches!(agent.protocol.as_str(), "codex" | "claude" | "acp")
                && match model
                    .and_then(|row| row["supportedReasoningEfforts"].as_array())
                    .filter(|values| !values.is_empty())
                {
                    Some(choices) => choices
                        .iter()
                        .any(|value| value["reasoningEffort"] == effort),
                    None => {
                        agent.protocol == "codex"
                            && matches!(effort, "low" | "medium" | "high" | "xhigh")
                    }
                };
            if !allows {
                return Err("当前模型不支持所选思考深度，请刷新模型列表后重试".into());
            }
        }
        checked = Some((
            serde_json::to_value(agent).map_err(|error| error.to_string())?,
            cwd,
        ));
    }
    let events = read(app, move |file, store| {
        let snapshot = host_snapshot::load_compact(file, store)?;
        let current = session(&snapshot, &id)?;
        let (selected, reset_context) = selection(&snapshot, current, &args)?;
        if let Some((previous, previous_cwd)) = checked {
            let (agent, cwd) = discovery_settings(&snapshot, current, &selected)?;
            if serde_json::to_value(agent).map_err(|error| error.to_string())? != previous
                || cwd != previous_cwd
            {
                return Err("Agent 或执行目录已更改，请重新选择".into());
            }
        }
        if !reset_context && selected["reasoningEffort"] == current["reasoningEffort"] {
            return Ok(vec![]);
        }
        let mut db = store.connection()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|error| error.to_string())?;
        let result = host_sessions::commit_session_settings(
            &tx,
            &uuid::Uuid::new_v4().to_string(),
            &id,
            &snapshot,
            selected,
            reset_context,
        )?;
        tx.commit().map_err(|error| error.to_string())?;
        Ok(result.event.into_iter().collect())
    })
    .await?;
    app.publish(events);
    Ok(())
}
