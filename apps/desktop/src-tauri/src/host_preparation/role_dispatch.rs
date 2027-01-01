use serde_json::{json, Value};

pub(crate) fn allowed_in_concierge(config: &Value, id: &str) -> bool {
    config["lumoSettings"]["roleIds"]
        .as_array()
        .is_none_or(|ids| ids.iter().any(|allowed| allowed == id))
}

pub(crate) fn project_ids(session: &Value) -> Vec<&str> {
    let mut projects = Vec::new();
    for id in std::iter::once(&session["workspaceId"])
        .chain(super::array(session, "workspaceIds"))
        .filter_map(Value::as_str)
        .filter(|id| !id.is_empty())
    {
        if !projects.contains(&id) {
            projects.push(id);
        }
    }
    projects
}

pub(super) fn project_scope<'a>(
    config: &Value,
    session: &'a Value,
) -> Result<Vec<&'a str>, String> {
    let projects = project_ids(session);
    if projects.iter().any(|id| {
        !super::array(config, "workspaces")
            .iter()
            .any(|project| project["id"] == *id && project["hidden"] != true)
    }) {
        return Err("指定角色的执行项目已移除或不可用，请重新选择项目".into());
    }
    Ok(projects)
}

pub(crate) fn receipt(role: &Value, projects: Vec<&str>) -> Value {
    let mut receipt = json!({
        "configurationVersion":version(role),
        "workspaceIds":projects,
    });
    for key in ["allowedDeviceIds", "preferredDeviceId"] {
        if let Some(value) = role["execution"].get(key).filter(|value| !value.is_null()) {
            receipt[key] = value.clone();
        }
    }
    receipt
}

pub(crate) fn version(role: &Value) -> u64 {
    role["configurationVersion"].as_u64().unwrap_or(1)
}

pub(crate) fn find<'a>(config: &'a Value, id: &str) -> Result<&'a Value, String> {
    super::array(config, "roles")
        .iter()
        .find(|role| role["id"] == id)
        .ok_or_else(|| "负责角色已移除，请重新选择".into())
}

pub(crate) fn validate(config: &Value, role: &Value, automatic: bool) -> Result<(), String> {
    let name = role["name"].as_str().unwrap_or("未命名角色");
    if role["archivedAt"].is_number() {
        return Err(format!("角色「{name}」已归档，请先恢复或重新选择"));
    }
    if automatic && role["automaticPaused"] == true {
        return Err(format!("角色「{name}」已暂停自动调用"));
    }
    let agent = super::array(config, "agents")
        .iter()
        .find(|agent| agent["id"] == role["agentId"] && crate::a2a::configured(agent))
        .ok_or_else(|| format!("角色「{name}」的执行器未配置或已移除"))?;
    if let Some(profile) = super::optional(role, "profileId") {
        if !super::array(config, "profiles")
            .iter()
            .any(|item| item["id"] == profile)
        {
            return Err(format!("角色「{name}」的模型配置已移除"));
        }
    }
    if agent["protocol"] != "a2a" {
        if let Some(account) = super::optional(role, "providerInstanceId") {
            let supported = matches!(agent["id"].as_str(), Some("codex" | "claude"))
                && matches!(agent["protocol"].as_str(), Some("codex" | "claude"));
            if !supported
                || !super::array(config, "providerInstances")
                    .iter()
                    .any(|item| item["id"] == account && item["agentId"] == agent["id"])
            {
                return Err(format!("角色「{name}」的账号实例已移除或不属于该执行器"));
            }
        }
    }
    Ok(())
}

/// Old messages encode role assignment as an ordinary mention. New messages
/// also persist the selected ID so a removed role cannot silently fall back.
pub(crate) fn addressed<'a>(config: &'a Value, user: &'a Value) -> Result<Option<&'a str>, String> {
    if !user["directRoleIds"].is_null() && !user["directRoleIds"].is_array() {
        return Err("角色指派数据无效".into());
    }
    let explicit = super::array(user, "directRoleIds");
    let mentions = super::array(user, "mentionIds");
    let mut selected = None;
    for value in explicit.iter().chain(mentions.iter().filter(|value| {
        super::array(config, "roles")
            .iter()
            .any(|role| role["id"] == **value && role["agentId"].is_string())
    })) {
        let id = value
            .as_str()
            .filter(|id| !id.is_empty())
            .ok_or("角色指派数据无效")?;
        if selected.is_some_and(|previous| previous != id) {
            return Err("本次执行只能指定一个角色，多角色协作请单独安排".into());
        }
        selected = Some(id);
    }
    Ok(selected)
}

pub(crate) fn fixed_role<'a>(config: &'a Value, session: &'a Value) -> Option<&'a str> {
    if session["mode"] != "single" || !session["kind"].is_null() || session["inboxId"].is_string()
        || session["lumoDelegation"].is_object()
    {
        return None;
    }
    session["fixedRoleId"].as_str().or_else(|| {
        super::array(&config["roleRecords"], "conversations").iter()
            .find(|link| link["sessionId"] == session["id"] && link["workspaceId"] == session["workspaceId"])
            .and_then(|link| link["roleId"].as_str())
    })
}

pub(crate) fn bound_role<'a>(config: &'a Value, session: &'a Value) -> Option<&'a str> {
    if session["inboxId"].is_string() {
        super::array(session, "roleIds")
            .first()
            .and_then(Value::as_str)
    } else if session["lumoDelegation"]["kind"] == "session" {
        session["lumoDelegation"]["roleId"].as_str()
    } else {
        fixed_role(config, session)
    }
}
