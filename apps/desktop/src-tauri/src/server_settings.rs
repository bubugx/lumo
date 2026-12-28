use crate::{
    a2a, credentials, host_snapshot,
    server_remote::workbench::read,
    types::{Agent, Profile},
    worker_host::{Host, Services},
};
use serde::Deserialize;
use serde_json::{json, Value};

pub(crate) fn discover(path: &str) -> Vec<Value> {
    [("codex", "Codex"), ("claude", "Claude Code")]
        .into_iter()
        .filter_map(|(id, name)| {
            let command = crate::resolve_command(id, path)?;
            Some(json!({"id":id,"name":name,"command":command,"protocol":id,"args":[],"env":{}}))
        })
        .collect()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct AgentInput {
    agent: Agent,
    token: Option<String>,
    headers: Option<Vec<(String, String)>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ProfileInput {
    profile: Profile,
    api_key: Option<String>,
    headers: Option<std::collections::BTreeMap<String, String>>,
}

fn validate_name(id: &str, name: &str) -> Result<(), String> {
    crate::host_store::valid_id(id)?;
    if name.trim().is_empty() || name.chars().count() > 120 {
        return Err("名称需为 1–120 个字符".into());
    }
    Ok(())
}

fn replace(
    snapshot: &mut Value,
    collection: &str,
    id: &str,
    mut value: Value,
) -> Result<(), String> {
    let items = snapshot[collection]
        .as_array_mut()
        .ok_or("配置列表不可用")?;
    if let Some(existing) = items.iter_mut().find(|entry| entry["id"] == id) {
        let changes = value.as_object_mut().ok_or("配置格式无效")?;
        let existing = existing.as_object_mut().ok_or("配置格式无效")?;
        existing.extend(std::mem::take(changes));
        if collection == "profiles" {
            existing.remove("headers");
        }
    } else {
        items.push(value);
    }
    Ok(())
}

pub(crate) async fn local(app: &Host, method: &str, input: Value) -> Result<Value, String> {
    let method = method.to_owned();
    let path = app.agent_path().to_owned();
    let result = read(app, move |file, store| {
        let root = file.parent().ok_or("应用目录不可用")?;
        let mut snapshot = host_snapshot::load_compact(file, store)?;
        if method == "agent.discover" {
            let path = crate::agent_launch_path::local_search_path(
                input["path"].as_str().unwrap_or(&path),
            );
            let path = crate::cli_install::managed_path(root, &path);
            let configured = snapshot["agents"]
                .as_array_mut()
                .ok_or("Agent 列表不可用")?;
            let mut added = Vec::new();
            for agent in discover(&path) {
                if !configured
                    .iter()
                    .any(|current| current["id"] == agent["id"])
                {
                    added.push(json!({"id":agent["id"],"name":agent["name"]}));
                    configured.push(agent);
                }
            }
            if !added.is_empty() {
                host_snapshot::save(file, store, &mut snapshot)?;
            }
            return Ok(json!({"added":added}));
        }

        let (result, credential, change) = if method == "agent.save" {
            let AgentInput {
                mut agent,
                token,
                headers,
            } = serde_json::from_value(input).map_err(|_| "Agent 配置格式无效")?;
            validate_name(&agent.id, &agent.name)?;
            let a2a = agent.protocol == "a2a";
            let has_auth = token.is_some() || headers.is_some();
            if agent.instance_id.is_some() || (!a2a && (agent.a2a.is_some() || has_auth)) {
                return Err("Agent 配置与协议不匹配".into());
            }
            if a2a {
                crate::a2a::validate(crate::a2a::config(&agent)?)?;
                agent.command.clear();
                agent.args.clear();
                agent.env.clear();
            } else {
                if !matches!(
                    agent.protocol.as_str(),
                    "codex" | "claude" | "acp" | "zcode"
                ) {
                    return Err("不支持的 Agent 协议".into());
                }
                let search = crate::cli_install::managed_path(root, &path);
                agent.command = crate::resolve_command(&agent.command, &search)
                    .ok_or("找不到 Agent 命令，请填写可执行文件的绝对路径")?;
                if !agent.env.is_empty() {
                    return Err("请通过执行账户的 Agent 配置或系统服务环境提供环境变量".into());
                }
            }
            let mut value = serde_json::to_value(&agent).map_err(|error| error.to_string())?;
            if !a2a {
                value["a2a"] = Value::Null;
            }
            replace(&mut snapshot, "agents", &agent.id, value)?;
            let credential = if a2a && has_auth {
                Some(crate::a2a::key_id(&agent)?)
            } else {
                None
            };
            let result = json!({"id":agent.id,"name":agent.name,"protocol":agent.protocol});
            (
                result,
                credential,
                Change::Agent {
                    agent,
                    token,
                    headers,
                },
            )
        } else {
            let ProfileInput {
                mut profile,
                api_key,
                headers,
            } = serde_json::from_value(input).map_err(|_| "模型配置格式无效")?;
            validate_name(&profile.id, &profile.name)?;
            let url = reqwest::Url::parse(&profile.base_url).map_err(|_| "模型地址无效")?;
            if !matches!(url.scheme(), "http" | "https")
                || !url.has_host()
                || !url.username().is_empty()
                || url.password().is_some()
                || url.query().is_some()
                || url.fragment().is_some()
                || !matches!(
                    profile.protocol.as_str(),
                    "auto" | "responses" | "anthropic" | "openai"
                )
                || profile.model.trim().is_empty()
            {
                return Err("模型地址、协议或名称无效".into());
            }
            let credential = format!("model:{}", profile.id);
            let existing = credentials::read_entry(root, &credential)?;
            let endpoint_changed = snapshot["profiles"].as_array().into_iter().flatten()
                .find(|item| item["id"] == profile.id)
                .and_then(|item| item["baseUrl"].as_str())
                .and_then(|previous| reqwest::Url::parse(previous).ok())
                .is_some_and(|previous| previous != url);
            if endpoint_changed && existing.is_some() && api_key.is_none() {
                return Err("更改模型地址时，请明确填写新地址的 API Key，或传空字符串清除凭据".into());
            }
            profile.has_key = api_key.as_deref().map_or_else(
                || {
                    existing
                        .as_ref()
                        .is_some_and(|entry| !entry.value.is_empty())
                },
                |key| !key.is_empty(),
            );
            let legacy_headers = std::mem::take(&mut profile.headers);
            let headers = headers.or_else(|| (!legacy_headers.is_empty()).then_some(legacy_headers))
                .or_else(|| endpoint_changed.then(Default::default));
            let value = serde_json::to_value(&profile).map_err(|error| error.to_string())?;
            replace(&mut snapshot, "profiles", &profile.id, value)?;
            let result = json!({"id":profile.id,"name":profile.name,"hasKey":profile.has_key});
            let credential = (api_key.is_some() || headers.is_some()).then_some(credential);
            (
                result,
                credential,
                Change::Profile {
                    id: profile.id,
                    api_key,
                    headers,
                },
            )
        };
        let prepared = host_snapshot::prepare_save(file, &mut snapshot)?;
        let previous = credential
            .as_deref()
            .map(|id| credentials::read_entry(root, id))
            .transpose()?
            .flatten();
        if credential.is_some() {
            match change {
                Change::Agent {
                    agent,
                    token,
                    headers,
                } => a2a::save_auth(root, &agent, token, headers, false)?,
                Change::Profile {
                    id,
                    api_key,
                    headers,
                } => crate::storage::set_model_credentials(
                    root,
                    &id,
                    api_key.as_deref(),
                    headers,
                )?,
            }
        }
        if let Err(error) = host_snapshot::commit_save(file, store, &snapshot, prepared) {
            if let Some(id) = credential {
                credentials::write_entry(root, &id, previous.as_ref())?;
            }
            return Err(error);
        }
        Ok(result)
    })
    .await?;
    app.publish(vec![]);
    Ok(result)
}

enum Change {
    Agent {
        agent: Agent,
        token: Option<String>,
        headers: Option<Vec<(String, String)>>,
    },
    Profile {
        id: String,
        api_key: Option<String>,
        headers: Option<std::collections::BTreeMap<String, String>>,
    },
}
