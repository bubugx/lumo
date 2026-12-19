//! The existing role library owns executor capabilities; Lumo only selects it.
use super::*;

pub(super) fn pool(snapshot: &Value) -> Vec<Value> {
    snapshot["roles"].as_array().into_iter().flatten()
        .filter(|role| roles::usable(snapshot,role,true))
        .filter(|role| snapshot["lumoSettings"]["roleIds"].as_array().is_none_or(|ids|ids.contains(&role["id"])))
        .map(|r|json!({"id":r["id"],"name":r["name"],"responsibilities":r["identity"].as_str().unwrap_or("").chars().take(2400).collect::<String>(),"agentId":r["agentId"],"profileId":r["profileId"],"nativeModel":r["nativeModel"],"reasoningEffort":r["reasoningEffort"]})).take(100).collect()
}
pub(super) fn select(
    snapshot: &Value,
    parent: &Value,
    args: &Value,
    draft: &mut Draft,
) -> Result<(), String> {
    if let Some(id) = args["roleId"].as_str() {
        if !pool(snapshot).iter().any(|r| r["id"] == id) {
            return Err("所选角色不在管家可调用范围、已暂停或配置不可用".into());
        }
        if ["agentId", "profileId", "nativeModel", "reasoningEffort"]
            .iter()
            .any(|k| args.get(k).is_some())
        {
            return Err("选择角色后使用该角色的 Agent 与模型，不要同时指定另一套执行器".into());
        }
        let role = snapshot["roles"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["id"] == id)
            .unwrap();
        draft.agent_id = role["agentId"].as_str().unwrap_or("").into();
        draft.profile_id = role["profileId"].as_str().unwrap_or("").into();
        draft.native_model = role["nativeModel"].as_str().map(String::from);
        draft.reasoning_effort = role["reasoningEffort"].as_str().map(String::from);
        draft.mention_ids = vec![id.into()];
        draft.automation = Some(automation::Policy {
            role_mode: "specified".into(),
            role_id: Some(id.into()),
            ..Default::default()
        });
    } else {
        if let Some(agent) = args["agentId"].as_str() {
            if agent != draft.agent_id {
                draft.profile_id.clear();
                draft.native_model = None;
                draft.reasoning_effort = None;
            }
            draft.agent_id = agent.into();
        }
        if let Some(profile) = args["profileId"].as_str() {
            draft.profile_id = profile.into();
            draft.native_model = None;
        }
        if let Some(model) = args["nativeModel"].as_str() {
            draft.native_model = Some(model.into());
            draft.profile_id.clear();
        }
        if let Some(effort) = args["reasoningEffort"].as_str() {
            draft.reasoning_effort = Some(effort.into());
        }
    }
    if !snapshot["agents"]
        .as_array()
        .into_iter()
        .flatten()
        .any(|a| a["id"] == draft.agent_id && a["command"].as_str().is_some_and(|c| !c.is_empty()))
    {
        return Err("执行 Agent 未配置或已移除".into());
    }
    if !draft.profile_id.is_empty()
        && !snapshot["profiles"]
            .as_array()
            .into_iter()
            .flatten()
            .any(|p| p["id"] == draft.profile_id)
    {
        return Err("执行模型配置已移除".into());
    }
    // A role cannot increase the originating user's permission.
    draft.permission_mode = parent["permissionMode"].as_str().unwrap_or("auto").into();
    Ok(())
}
pub(crate) fn account(snapshot: &Value, parent: &Value, role: Option<&str>, agent: &str) -> Value {
    if let Some(role) = role {
        return snapshot["roles"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|r| r["id"] == role)
            .map(|r| r["providerInstanceId"].clone())
            .unwrap_or(Value::Null);
    }
    if parent["agentId"] == agent {
        parent["providerInstanceId"].clone()
    } else {
        Value::Null
    }
}
