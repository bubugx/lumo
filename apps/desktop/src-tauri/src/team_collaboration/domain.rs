//! Team rules run at the team owner's edge. A command mutates a single aggregate.
use serde_json::{json, Value};
use uuid::Uuid;

const MAX_TEAM_BYTES: usize = 600_000;

pub(super) fn id() -> String {
    Uuid::new_v4().to_string()
}

pub(super) fn field<'a>(input: &'a Value, key: &str) -> Result<&'a str, String> {
    input[key]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| format!("缺少字段 {key}"))
}

fn text<'a>(value: &'a Value, max: usize, label: &str, required: bool) -> Result<&'a str, String> {
    let value = value
        .as_str()
        .map(str::trim)
        .ok_or_else(|| format!("{label}无效"))?;
    if value.chars().count() > max || value.contains('\0') || (required && value.is_empty()) {
        return Err(format!("{label}无效"));
    }
    Ok(value)
}

fn array<'a>(doc: &'a mut Value, key: &str) -> &'a mut Vec<Value> {
    doc[key].as_array_mut().expect("team document collection")
}

fn values<'a>(doc: &'a Value, key: &str) -> &'a [Value] {
    doc[key].as_array().map(Vec::as_slice).unwrap_or_default()
}

fn message(actor: &str, text: &str, at: u64) -> Value {
    json!({"id":id(),"author":actor,"text":text,"at":at})
}

fn event(task: &mut Value, actor: &str, action: &str, at: u64) {
    array(task, "events").push(message(actor, action, at));
    task["revision"] = json!(task["revision"].as_u64().unwrap_or(0) + 1);
    task["updatedAt"] = json!(at);
}

pub(super) fn new_team(input: &Value, actor: &str, at: u64) -> Result<Value, String> {
    let name = text(&input["name"], 80, "团队名称", true)?;
    let mut doc = json!({
        "team":{"id":id(),"name":name,"members":[],"groups":["默认分组"],"types":["功能开发","缺陷修复","设计","文档","测试","交付"]},
        "tasks":[]
    });
    add_member(&mut doc, actor, &input["memberName"], "owner", at)?;
    Ok(doc)
}

pub(super) fn role<'a>(doc: &'a Value, actor: &str) -> Option<&'a str> {
    member(&doc["team"], actor)?["role"].as_str()
}

fn member<'a>(team: &'a Value, actor: &str) -> Option<&'a Value> {
    values(team, "members").iter().find(|m| m["id"] == actor)
}

pub(super) fn has_access(team: &Value, actor: &str) -> bool {
    member(team, actor).is_some_and(|member| member["accessDisabled"] != true)
}

pub(super) fn admin(doc: &Value, actor: &str) -> Result<&'static str, String> {
    if !has_access(&doc["team"], actor) {
        return Err("团队访问权限已停用".into());
    }
    match role(doc, actor) {
        Some("owner") => Ok("owner"),
        Some("admin") => Ok("admin"),
        _ => Err("需要团队管理员权限".into()),
    }
}

pub(super) fn add_member(
    doc: &mut Value,
    actor: &str,
    name: &Value,
    role_name: &str,
    at: u64,
) -> Result<(), String> {
    if role(doc, actor).is_some() {
        return Err("此节点已经加入团队".into());
    }
    let name = text(name, 80, "成员名称", true)?;
    let members = array(&mut doc["team"], "members");
    if members.len() >= 100 {
        return Err("团队成员数量已达上限".into());
    }
    members.push(json!({"id":actor,"name":name,"role":role_name,"updatedAt":at}));
    Ok(())
}

pub(super) fn profile(input: &Value) -> Result<Value, String> {
    let name = text(&input["name"], 80, "显示名称", true)?;
    let avatar = &input["avatar"];
    if let Some(avatar) = avatar.as_str() {
        use base64::{engine::general_purpose::STANDARD, Engine};
        use std::io::Cursor;
        if avatar.len() > 4096 {
            return Err("头像图片过大".into());
        }
        let bytes = STANDARD.decode(avatar).map_err(|_| "头像图片无效")?;
        let reader = image::ImageReader::with_format(Cursor::new(bytes), image::ImageFormat::Jpeg);
        if reader.into_dimensions().ok() != Some((64, 64)) {
            return Err("请使用 64 × 64 JPEG 头像".into());
        }
    } else if !avatar.is_null() {
        return Err("头像图片无效".into());
    }
    Ok(json!({"name":name,"avatar":avatar}))
}

pub(super) fn set_member_profile(
    doc: &mut Value,
    actor: &str,
    profile: &Value,
) -> Result<bool, String> {
    let Some(member) = array(&mut doc["team"], "members")
        .iter_mut()
        .find(|member| member["id"] == actor)
    else {
        return Ok(false);
    };
    if member["name"] == profile["name"] && member["avatar"] == profile["avatar"] {
        return Ok(false);
    }
    member["name"] = profile["name"].clone();
    if profile["avatar"].is_null() {
        member
            .as_object_mut()
            .expect("team member")
            .remove("avatar");
    } else {
        member["avatar"] = profile["avatar"].clone();
    }
    if doc.to_string().len() > MAX_TEAM_BYTES {
        return Err("团队同步容量已满".into());
    }
    Ok(true)
}

fn classification<'a>(doc: &Value, input: &'a Value) -> Result<(&'a str, &'a str), String> {
    let read = |key, label| {
        input
            .get(key)
            .map(|value| text(value, 80, label, false))
            .transpose()
            .map(Option::unwrap_or_default)
    };
    let group = read("group", "分组")?;
    let kind = read("type", "类型")?;
    if !group.is_empty() && !values(&doc["team"], "groups").iter().any(|g| g == group) {
        return Err("请选择团队已有的分组".into());
    }
    if !kind.is_empty() && !values(&doc["team"], "types").iter().any(|t| t == kind) {
        return Err("请选择团队已有的类型".into());
    }
    Ok((group, kind))
}

pub(super) fn participant(task: &Value, actor: &str) -> bool {
    ["assignee", "assigner", "reviewer", "createdBy"]
        .iter()
        .any(|field| task[*field] == actor)
}

/// Only the source and explicitly named reader receive the grant address.
pub(super) fn scoped_document(document: &Value, actor: &str) -> Value {
    let team = &document["team"];
    if !has_access(team, actor) {
        return json!({
            "team": {
                "id": team["id"], "name": team["name"],
                "members": member(team, actor).into_iter().collect::<Vec<_>>(),
                "groups": [], "types": []
            },
            "tasks": []
        });
    }
    let mut document = document.clone();
    for task in document["tasks"].as_array_mut().into_iter().flatten() {
        if !participant(task, actor) {
            task["summaryOnly"] = json!(true);
            task["instruction"] = json!("");
            for field in ["threads", "deliveries", "events"] {
                task[field] = json!([]);
            }
            if let Some(task) = task.as_object_mut() {
                task.remove("progress");
                task.remove("contexts");
            }
        } else if let Some(grants) = task.get_mut("contexts").and_then(Value::as_array_mut) {
            grants.retain(|grant| grant["source"] == actor || grant["reader"] == actor);
        }
    }
    document
}

pub(super) fn task_index(doc: &Value, id: &str) -> Option<usize> {
    values(doc, "tasks")
        .iter()
        .position(|task| task["id"] == id)
}

fn open_children(doc: &Value, id: &str) -> bool {
    values(doc, "tasks")
        .iter()
        .any(|t| t["parentId"] == id && t["stage"] != "done")
}

fn blocked(task: &Value) -> bool {
    values(task, "threads")
        .iter()
        .any(|t| t["blocking"] == true && t["resolved"] != true)
}

pub(super) fn apply(doc: &mut Value, actor: &str, input: &Value, at: u64) -> Result<Value, String> {
    let role = role(doc, actor).ok_or("没有该团队的访问权限")?;
    let action = field(input, "action")?;
    if action != "leave-team" && !has_access(&doc["team"], actor) {
        return Err("团队访问权限已停用".into());
    }
    let team_id = doc["team"]["id"].clone();
    let mut result = json!({"teamId":team_id});
    match action {
        "member-role" | "member-access" | "remove-member" => {
            update_member(doc, actor, input, action, at)?
        }
        "leave-team" => {
            if role == "owner" {
                return Err("团队所在节点的所有者不能退出团队".into());
            }
            remove_member(doc, actor, actor, at)?;
        }
        "classification" => {
            admin(doc, actor)?;
            let kind = field(input, "kind")?;
            if !matches!(kind, "groups" | "types") {
                return Err("分类无效".into());
            }
            let name = text(&input["name"], 80, "分类名称", true)?;
            let list = array(&mut doc["team"], kind);
            if !list.iter().any(|v| v == name) {
                if list.len() >= 100 {
                    return Err("分类数量已达上限".into());
                }
                list.push(json!(name));
            }
        }
        "create-task" => result["taskId"] = json!(create_task(doc, actor, input, at)?),
        _ => {
            let task_id = field(input, "taskId")?;
            update_task(doc, actor, input, action, task_id, at)?;
            result["taskId"] = json!(task_id);
        }
    }
    if doc.to_string().len() > MAX_TEAM_BYTES {
        return Err("团队同步容量已满".into());
    }
    Ok(result)
}

fn update_member(
    doc: &mut Value,
    actor: &str,
    input: &Value,
    action: &str,
    at: u64,
) -> Result<(), String> {
    let admin = admin(doc, actor)?;
    let target = field(input, "memberId")?;
    let current = role(doc, target).ok_or("成员不存在")?;
    if current == "owner" || target == actor || (current == "admin" && admin != "owner") {
        return Err("不能修改该成员".into());
    }
    if action == "remove-member" {
        return remove_member(doc, actor, target, at);
    }
    let member = array(&mut doc["team"], "members")
        .iter_mut()
        .find(|m| m["id"] == target)
        .ok_or("成员不存在")?;
    if action == "member-access" {
        let enabled = input["enabled"].as_bool().ok_or("成员访问状态无效")?;
        member["accessDisabled"] = json!(!enabled);
        member["updatedAt"] = json!(at);
        if !enabled {
            revoke_member_contexts(doc, actor, target, at);
        }
    } else {
        let next = field(input, "role")?;
        if !matches!(next, "admin" | "member") || (next == "admin" && admin != "owner") {
            return Err("不能设置此成员角色".into());
        }
        member["role"] = json!(next);
        member["updatedAt"] = json!(at);
    }
    Ok(())
}

fn remove_member(doc: &mut Value, actor: &str, target: &str, at: u64) -> Result<(), String> {
    if values(doc, "tasks").iter().any(|task| {
        task["stage"] != "done"
            && ["assignee", "reviewer", "assigner"]
                .iter()
                .any(|field| task[*field] == target)
    }) {
        return Err("请先处理该成员尚未结束的任务".into());
    }
    array(&mut doc["team"], "members").retain(|member| member["id"] != target);
    revoke_member_contexts(doc, actor, target, at);
    Ok(())
}

fn revoke_member_contexts(doc: &mut Value, actor: &str, target: &str, at: u64) {
    for task in array(doc, "tasks") {
        if let Some(grants) = task.get_mut("contexts").and_then(Value::as_array_mut) {
            let before = grants.len();
            grants.retain(|grant| grant["source"] != target && grant["reader"] != target);
            if grants.len() != before {
                event(task, actor, "更新任务上下文权限", at);
            }
        }
    }
}

fn create_task(doc: &mut Value, actor: &str, input: &Value, at: u64) -> Result<String, String> {
    let assignee = field(input, "assignee")?;
    if !has_access(&doc["team"], assignee) {
        return Err("请选择同一团队中已启用的成员".into());
    }
    let (group, kind) = classification(doc, input)?;
    let title = text(&input["title"], 160, "任务名称", true)?;
    let instruction = text(&input["instruction"], 16000, "任务要求", true)?;
    let id = id();
    let mut reviewer = actor.to_owned();
    let parent = input["parentId"].as_str();
    if let Some(parent) = parent {
        let index = task_index(doc, parent).ok_or("团队父任务不存在")?;
        let parent = &mut doc["tasks"][index];
        if matches!(
            parent["stage"].as_str(),
            Some("offered" | "review" | "done")
        ) || (parent["assignee"] != actor && parent["assigner"] != actor)
        {
            return Err("当前成员无法拆分此任务".into());
        }
        reviewer = field(parent, "assignee")?.into();
        event(parent, actor, &format!("拆分子任务：{title}"), at);
    }
    let activity = if parent.is_some() {
        "拆分并分派子任务"
    } else {
        "创建并分派任务"
    };
    let mut task = json!({
        "id":id,"teamId":doc["team"]["id"],"title":title,"instruction":instruction,"group":group,"type":kind,
        "createdBy":actor,"assigner":actor,"assignee":assignee,"reviewer":reviewer,
        "stage":if assignee==actor{"ready"}else{"offered"},"revision":1,"updatedAt":at,
        "threads":[],"deliveries":[],"events":[message(actor,activity,at)]
    });
    if let Some(parent) = parent {
        task["parentId"] = json!(parent);
    }
    array(doc, "tasks").push(task);
    Ok(id)
}

fn update_task(
    doc: &mut Value,
    actor: &str,
    input: &Value,
    action: &str,
    id: &str,
    at: u64,
) -> Result<(), String> {
    let index = task_index(doc, id).ok_or("团队任务不存在")?;
    let mut task = doc["tasks"][index].clone();
    if input["revision"].as_u64() != task["revision"].as_u64() {
        return Err("任务版本已更新，请刷新后重试".into());
    }
    let assignee = task["assignee"] == actor;
    let assigner = task["assigner"] == actor;
    let reviewer = task["reviewer"] == actor;
    let stage = field(&task, "stage")?;
    let working = matches!(stage, "clarify" | "ready" | "running");
    let activity = match action {
        "assign" if assigner && stage == "offered" => {
            let target = field(input, "assignee")?;
            if !has_access(&doc["team"], target) {
                return Err("请选择同一团队中已启用的成员".into());
            }
            task["assignee"] = json!(target);
            if target == actor {
                task["stage"] = json!("ready");
            }
            "调整任务分派"
        }
        "accept" if assignee && stage == "offered" => {
            task["stage"] = json!("ready");
            "接收任务"
        }
        "decline" if assignee && stage == "offered" && !assigner => {
            task["progress"] = json!(text(&input["note"], 2000, "退回原因", true)?);
            task["assignee"] = task["assigner"].clone();
            "退回任务"
        }
        "progress" if assignee && working => {
            let next = field(input, "stage")?;
            if !matches!(next, "clarify" | "ready" | "running") {
                return Err("执行阶段无效".into());
            }
            task["stage"] = json!(next);
            if let Some(summary) = input.get("summary") {
                task["progress"] = json!(text(summary, 4000, "进展", false)?);
            }
            "更新执行进度"
        }
        "deliver" if assignee && working => {
            if open_children(doc, id) || blocked(&task) {
                return Err("请先完成子任务验收并解决阻塞讨论".into());
            }
            let summary = text(&input["summary"], 16000, "交付说明", true)?;
            let artifacts = input["artifacts"]
                .as_array()
                .filter(|v| v.len() <= 30)
                .ok_or("交付资源无效")?;
            let artifacts = artifacts
                .iter()
                .map(|a| text(a, 1000, "交付资源", true))
                .collect::<Result<Vec<_>, _>>()?;
            attach_delivery_grants(doc, &mut task, actor, input, &artifacts)?;
            let deliveries = array(&mut task, "deliveries");
            deliveries.push(json!({"version":deliveries.len()+1,"author":actor,"summary":summary,"artifacts":artifacts,"at":at}));
            task["stage"] = json!("review");
            "提交交付"
        }
        "review" if reviewer && stage == "review" => {
            let verdict = field(input, "verdict")?;
            if !matches!(verdict, "accept" | "rework") {
                return Err("验收结果无效".into());
            }
            if verdict == "accept" && (open_children(doc, id) || blocked(&task)) {
                return Err("还有未完成的协作事项".into());
            }
            let delivery = array(&mut task, "deliveries")
                .last_mut()
                .ok_or("交付不存在")?;
            if delivery["version"] != input["version"] {
                return Err("交付版本已更新".into());
            }
            let empty = json!("");
            let feedback = text(
                input.get("feedback").unwrap_or(&empty),
                4000,
                "验收意见",
                verdict == "rework",
            )?;
            delivery["verdict"] = json!(verdict);
            delivery["feedback"] = json!(feedback);
            if verdict == "accept" {
                task["stage"] = json!("done");
                if let Some(parent) = task["parentId"]
                    .as_str()
                    .and_then(|parent| task_index(doc, parent))
                {
                    event(
                        &mut doc["tasks"][parent],
                        actor,
                        &format!("子任务交付已验收：{}", field(&task, "title")?),
                        at,
                    );
                }
                "通过验收"
            } else {
                task["stage"] = json!("running");
                "请调整交付"
            }
        }
        "discuss" | "reply" | "resolve" if stage != "done" && participant(&task, actor) => discuss(
            &mut task,
            actor,
            input,
            action,
            assignee || assigner || reviewer,
            at,
        )?,
        "share-context" if assignee => {
            let grant = &input["grant"];
            let reader = field(grant, "reader")?;
            if !has_access(&doc["team"], reader) || !participant(&task, reader) || reader == actor {
                return Err("只能向同一任务的指定参与人授权".into());
            }
            let context_id = field(grant, "id")?;
            crate::host_store::valid_id(context_id)?;
            if !super::client::is_digest(field(grant, "route")?)
                || !super::client::valid_key(field(grant, "key")?)
            {
                return Err("上下文地址无效".into());
            }
            let expires = grant["expires"]
                .as_u64()
                .filter(|expires| {
                    *expires > at && expires.saturating_sub(at) <= super::edge::INVITE_TTL
                })
                .ok_or("授权期限无效")?;
            let name = text(&grant["title"], 160, "上下文标题", true)?;
            if !task["contexts"].is_array() {
                task["contexts"] = json!([]);
            }
            let contexts = array(&mut task, "contexts");
            contexts.retain(|existing| existing["expires"].as_u64().unwrap_or(0) > at);
            if contexts
                .iter()
                .filter(|c| c["deliveryId"].is_null())
                .count()
                >= 30
                || contexts.iter().any(|c| c["id"] == context_id)
            {
                return Err("任务有效授权数量已达上限".into());
            }
            contexts.push(json!({"id":context_id,"reader":reader,"source":actor,"title":name,"expires":expires,"route":grant["route"],"key":grant["key"]}));
            // The audit entry deliberately contains no grant, reader or content.
            "更新任务上下文权限"
        }
        "revoke-context" => {
            let context_id = field(input, "contextId")?;
            let contexts = task["contexts"].as_array_mut().ok_or("授权不存在")?;
            let length = contexts.len();
            contexts.retain(|grant| !(grant["source"] == actor && grant["id"] == context_id));
            if length == contexts.len() {
                return Err("仅来源节点可以撤销指定授权".into());
            }
            "更新任务上下文权限"
        }
        "classify-task" if (assignee || assigner) && stage != "done" => {
            let (group, kind) = classification(doc, input)?;
            task["group"] = json!(group);
            task["type"] = json!(kind);
            "调整任务分类"
        }
        _ => return Err("当前阶段或成员角色不允许此操作".into()),
    };
    event(&mut task, actor, activity, at);
    doc["tasks"][index] = task;
    Ok(())
}

fn attach_delivery_grants(
    doc: &Value,
    task: &mut Value,
    actor: &str,
    input: &Value,
    artifacts: &[&str],
) -> Result<(), String> {
    use super::delivery::{self, FILE_LINK, GRANT_EXPIRY};
    let internal: Vec<_> = artifacts
        .iter()
        .filter(|artifact| artifact.starts_with(FILE_LINK))
        .collect();
    if internal.is_empty() {
        return Ok(());
    }
    let delivery_id = field(input, "commandId")?;
    let grants = input["deliveryGrants"]
        .as_array()
        .filter(|grants| grants.len() <= 3)
        .ok_or("团队交付文件缺少访问权限")?;
    if internal
        .iter()
        .any(|link| delivery::link_parts(link).is_none_or(|(id, _)| id != delivery_id))
    {
        return Err("团队交付文件链接无效".into());
    }
    let mut readers = std::collections::HashSet::new();
    let mut checked = Vec::new();
    for grant in grants {
        let id = field(grant, "id")?;
        let reader = field(grant, "reader")?;
        let route = field(grant, "route")?;
        let key = field(grant, "key")?;
        crate::host_store::valid_id(id)?;
        if reader == actor
            || !participant(task, reader)
            || !has_access(&doc["team"], reader)
            || !readers.insert(reader)
            || !super::client::is_digest(route)
            || !super::client::valid_key(key)
        {
            return Err("团队交付文件的访问权限无效".into());
        }
        checked.push(
            json!({"id":id,"reader":reader,"source":actor,"deliveryId":delivery_id,
            "route":route,"key":key,"expires":GRANT_EXPIRY}),
        );
    }
    if !task["contexts"].is_array() {
        task["contexts"] = json!([]);
    }
    array(task, "contexts").extend(checked);
    Ok(())
}

fn discuss(
    task: &mut Value,
    actor: &str,
    input: &Value,
    action: &str,
    participant: bool,
    at: u64,
) -> Result<&'static str, String> {
    let content = text(&input["text"], 8000, "讨论内容", true)?;
    let threads = array(task, "threads");
    if action == "discuss" {
        if threads.len() >= 100 {
            return Err("讨论数量已达上限".into());
        }
        let title = text(&input["title"], 200, "讨论主题", true)?;
        let anchor = text(&input["anchor"], 200, "讨论位置", true)?;
        let blocking = input["blocking"].as_bool().ok_or("阻塞标记无效")?;
        threads.push(json!({"id":id(),"title":title,"anchor":anchor,"blocking":blocking,"resolved":false,"messages":[message(actor,content,at)]}));
        return Ok("发起讨论");
    }
    let thread = threads
        .iter_mut()
        .find(|t| t["id"] == input["threadId"] && t["resolved"] == false)
        .ok_or("讨论已解决或不存在")?;
    if action == "resolve" {
        if !participant && thread["messages"][0]["author"] != actor {
            return Err("没有确认讨论权限".into());
        }
        thread["resolved"] = json!(true);
        thread["conclusion"] = json!(content);
        return Ok("确认讨论结论");
    }
    let messages = array(thread, "messages");
    if messages.len() >= 200 {
        return Err("讨论回复数量已达上限".into());
    }
    messages.push(message(actor, content, at));
    Ok("回复讨论")
}
