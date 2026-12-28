use super::{json, valid_effort, Process, Value};
use std::collections::{BTreeMap, HashSet};

const LEVELS: &[&str] = &[
    "off", "none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra",
];

fn selects(options: &Value) -> impl Iterator<Item = &Value> {
    options.as_array().into_iter().flatten().filter(|option| {
        option["type"] == "select" && option["id"].as_str().is_some_and(|id| !id.is_empty())
    })
}

pub(super) fn model_option(options: &Value) -> Option<&Value> {
    selects(options).find(|option| option["category"] == "model" || option["id"] == "model")
}

fn effort_option(options: &Value) -> Option<&Value> {
    selects(options)
        .filter(|option| {
            option["category"] == "thought_level"
                || matches!(
                    option["id"].as_str(),
                    Some(
                        "reasoning_effort"
                            | "reasoningEffort"
                            | "thinking_level"
                            | "thinkingLevel"
                            | "thought_level"
                    )
                )
        })
        .filter(|option| !choices(&option["options"]).is_empty())
        .max_by_key(|option| choices(&option["options"]).len())
}

fn choices(options: &Value) -> Vec<&Value> {
    options
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|item| {
            if let Some(group) = item["options"].as_array() {
                group.iter().collect::<Vec<_>>()
            } else {
                vec![item]
            }
        })
        .filter(|item| item["value"].is_string())
        .collect()
}

fn set_efforts(model: &mut Value, option: &Value) {
    let mut seen = HashSet::new();
    model["supportedReasoningEfforts"] = json!(choices(&option["options"])
        .into_iter()
        .filter_map(|item| {
            let value = item["value"].as_str()?;
            (valid_effort(value) && seen.insert(value)).then(|| {
                json!({
                    "reasoningEffort":value,
                    "label":item["name"],
                    "description":item["description"]
                })
            })
        })
        .collect::<Vec<_>>());
    model["defaultReasoningEffort"] = option["defaultValue"]
        .as_str()
        .or(option["currentValue"].as_str())
        .filter(|value| valid_effort(value) && seen.contains(value))
        .map_or(Value::Null, |value| json!(value));
}

pub(super) fn current_model(state: &Value) -> Option<&str> {
    model_option(&state["configOptions"])
        .and_then(|option| option["currentValue"].as_str())
        .or(state["models"]["currentModelId"].as_str())
        .filter(|id| !id.is_empty())
}

fn session_effort<'a>(id: &str, initial: &'a Value, selected: &'a Value) -> Option<&'a Value> {
    [selected, initial]
        .into_iter()
        .find(|state| current_model(state) == Some(id))
        .and_then(|state| effort_option(&state["configOptions"]))
}

fn model_id(model: &Value) -> Option<&str> {
    model["value"]
        .as_str()
        .or(model["modelId"].as_str())
        .or(model["id"].as_str())
}

fn session_models(state: &Value) -> Vec<Value> {
    let mut models: Vec<Value> = model_option(&state["configOptions"])
        .map(|option| choices(&option["options"]).into_iter().cloned().collect())
        .unwrap_or_default();
    if models.is_empty() {
        models = state["models"]["availableModels"]
            .as_array()
            .cloned()
            .unwrap_or_default();
    }
    models
}

fn variant(id: &str, separator: char) -> Option<(&str, &str)> {
    let (family, level) = id.rsplit_once(separator)?;
    (!family.is_empty() && LEVELS.contains(&level)).then_some((family, level))
}

fn model_variants<'a>(
    agent: &str,
    models: &'a [Value],
) -> BTreeMap<&'a str, BTreeMap<&'a str, &'a str>> {
    let mut by_family: BTreeMap<&str, BTreeMap<&str, &str>> = BTreeMap::new();
    let ids: HashSet<_> = models.iter().filter_map(model_id).collect();
    for id in ids.iter().copied() {
        let candidate = match agent {
            "antigravity" => variant(id, ':')
                .or_else(|| variant(id, '-').filter(|(family, _)| !ids.contains(family))),
            "opencode" => variant(id, '#'),
            _ => None,
        };
        if let Some((family, level)) = candidate {
            by_family.entry(family).or_default().insert(level, id);
        }
    }
    by_family.retain(|_, levels| levels.len() > 1);
    by_family
}

pub(super) fn catalog(agent: &str, initial: &Value, selected: &Value) -> Vec<Value> {
    let mut models = session_models(initial);
    let default = current_model(initial);
    if let Some(id) = default.filter(|id| !models.iter().any(|model| model_id(model) == Some(*id)))
    {
        models.push(json!({"id":id,"name":id}));
    }
    for model in &mut models {
        let id = model_id(model).unwrap_or_default();
        let is_default = Some(id) == default;
        if agent != "cursor" {
            if let Some(option) = session_effort(id, initial, selected) {
                set_efforts(model, option);
            } else if let Some(options) = model["_meta"]["effortOptions"].as_array() {
                let option = json!({"options":options});
                set_efforts(model, &option);
            }
        }
        model["isDefault"] = json!(is_default);
    }
    let families = model_variants(agent, &models);
    let mut emitted = HashSet::new();
    models.iter().filter_map(|model| {
        let id = model_id(model)?;
        let family = families.get(id).map(|levels| (id, levels)).or_else(|| {
            families.iter().find(|(_, levels)| levels.values().any(|value| *value == id))
                .map(|(family, levels)| (*family, levels))
        });
        let Some((family, levels)) = family else { return Some(model.clone()); };
        if !emitted.insert(family) {
            return None;
        }
        let base = models.iter().find(|candidate| model_id(candidate) == Some(family));
        let name = base.and_then(|row| row["name"].as_str())
            .or_else(|| model["name"].as_str().map(|name| name.rsplit_once(" (").map_or(name, |(base, _)| base)))
            .unwrap_or(family);
        let default_level = levels.iter().find_map(|(level, id)| (Some(*id) == default).then_some(*level));
        Some(json!({
            "id":family, "name":name, "isDefault": default == Some(family) || default_level.is_some(),
            "defaultReasoningEffort":default_level,
            "supportedReasoningEfforts":LEVELS.iter().filter(|level| levels.contains_key(**level))
                .map(|level| json!({"reasoningEffort":level})).collect::<Vec<_>>()
        }))
    }).collect()
}

pub(super) fn adopt_options(state: &mut Value, reply: &Value) {
    if reply["configOptions"].is_array() {
        state["configOptions"] = reply["configOptions"].clone();
    }
    if reply["models"].is_object() {
        state["models"] = reply["models"].clone();
    }
}

async fn set_option(
    p: &Process,
    session: &str,
    state: &mut Value,
    config: &str,
    value: &str,
) -> Result<(), String> {
    let reply = p
        .rpc(
            "session/set_config_option",
            json!({"sessionId":session,"configId":config,"value":value}),
        )
        .await?;
    if let Some(current) = selects(&reply["configOptions"])
        .find(|option| option["id"] == config)
        .and_then(|option| option["currentValue"].as_str())
    {
        if current != value {
            return Err("Agent 未应用所选的模型或思考深度，请刷新模型列表后重试。".into());
        }
    }
    adopt_options(state, &reply);
    Ok(())
}

pub(super) async fn set_model(
    p: &Process,
    session: &str,
    state: &mut Value,
    model: &str,
) -> Result<(), String> {
    if let Some(config) = model_option(&state["configOptions"])
        .and_then(|option| option["id"].as_str())
        .map(str::to_owned)
    {
        match set_option(p, session, state, &config, model).await {
            Err(error)
                if serde_json::from_str::<Value>(&error)
                    .is_ok_and(|value| value["code"] == -32601) => {}
            result => return result,
        }
    }
    let reply = p
        .rpc(
            "session/set_model",
            json!({"sessionId":session,"modelId":model}),
        )
        .await?;
    adopt_options(state, &reply);
    if !reply["configOptions"].is_array() {
        // Legacy setters do not return a new menu. The old model's effort is no longer valid.
        state["configOptions"] = Value::Null;
    }
    if !reply["models"].is_object() {
        state["models"]["currentModelId"] = json!(model);
    }
    Ok(())
}

pub(super) async fn apply(p: &Process, session: &str, state: &mut Value) -> Result<(), String> {
    let request = &p.request;
    let agent = request.agent.id.as_str();
    let effort = request.reasoning_effort.as_deref();
    if effort.is_some_and(|value| !valid_effort(value)) {
        return Err("思考深度标识无效。".into());
    }
    let is_cursor = crate::cursor_models::is_cursor(&request.agent);
    if agent == "cline"
        && request
            .native_model
            .as_deref()
            .is_some_and(|model| crate::desktop_agents::cline::split_model(model).is_none())
        && crate::desktop_agents::cline::catalog(
            &request.agent,
            Some(std::path::Path::new(&request.cwd)),
        )?
        .is_some()
    {
        return Err("Cline 已配置多个供应商，请刷新模型列表并重新选择带供应商名称的模型。".into());
    }
    let explicit = request.native_model.as_deref().map(|model| {
        let model = if agent == "cline" {
            crate::desktop_agents::cline::split_model(model).map_or(model, |(_, model)| model)
        } else {
            model
        };
        if is_cursor && model == "auto" {
            "default"
        } else {
            model
        }
    });
    let models = session_models(state);
    let families = model_variants(agent, &models);
    let current = current_model(state);
    let family = explicit.or(current).and_then(|id| {
        families.get_key_value(id).or_else(|| {
            families
                .iter()
                .find(|(_, levels)| levels.values().any(|value| *value == id))
        })
    });
    if let Some((family, levels)) = family {
        let target = if let Some(effort) = effort {
            Some(
                *levels
                    .get(effort)
                    .ok_or("当前模型不支持所选思考深度，请刷新模型列表。")?,
            )
        } else if explicit == Some(*family)
            && !models.iter().any(|model| model_id(model) == explicit)
        {
            current
                .filter(|id| levels.values().any(|listed| listed == id))
                .or_else(|| {
                    models
                        .iter()
                        .filter_map(model_id)
                        .find(|id| levels.values().any(|listed| listed == id))
                })
        } else {
            explicit
        };
        if let Some(target) = target.filter(|target| Some(*target) != current) {
            let wire = if agent == "opencode" {
                target.replace('#', "/")
            } else {
                target.to_owned()
            };
            set_model(p, session, state, &wire).await?;
        }
        return Ok(());
    }
    if let Some(model) = explicit.filter(|model| {
        (!is_cursor || effort.is_some() || models.iter().any(|row| model_id(row) == Some(*model)))
            && (Some(*model) != current || (agent == "opencode" && effort.is_none()))
    }) {
        set_model(p, session, state, model).await?;
    }
    // A concrete Cursor model ID already determines the effort, including on resume.
    if is_cursor && effort.is_none() {
        return Ok(());
    }
    if agent == "opencode" && effort_option(&state["configOptions"]).is_none() {
        if let Some(effort) = effort {
            let model = explicit
                .or(current_model(state))
                .filter(|model| model.contains('/') && !model.contains('#'))
                .ok_or("请先为 OpenCode 选择支持变体的模型。")?;
            let base = models
                .iter()
                .filter_map(model_id)
                .filter(|id| {
                    model
                        .strip_prefix(*id)
                        .is_some_and(|suffix| suffix.starts_with('/'))
                })
                .max_by_key(|id| id.len())
                .unwrap_or(model);
            return set_model(p, session, state, &format!("{base}/{effort}")).await;
        }
    }
    let option = effort_option(&state["configOptions"]);
    if effort.is_some() && option.is_none() {
        return Err("当前 Agent 或模型没有提供思考深度选项，请刷新模型列表。".into());
    }
    if let Some(option) = option {
        let choices = choices(&option["options"]);
        let value = effort.or_else(|| {
            request.resume_id.as_ref()?;
            choices
                .iter()
                .filter_map(|item| item["value"].as_str())
                .find(|value| option["defaultValue"] == *value)
                .or_else(|| {
                    choices
                        .iter()
                        .filter_map(|item| item["value"].as_str())
                        .find(|value| matches!(*value, "" | "default"))
                })
        });
        if let Some(value) = value {
            if !choices.iter().any(|item| item["value"] == value) {
                return Err("当前模型不支持所选思考深度，请刷新模型列表。".into());
            }
            if option["currentValue"] != value {
                let config = option["id"].as_str().unwrap().to_owned();
                let value = value.to_owned();
                set_option(p, session, state, &config, &value).await?;
            }
        }
    }
    Ok(())
}
