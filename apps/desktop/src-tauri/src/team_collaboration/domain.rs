//! Team rules run at the team owner's edge. A command mutates a single aggregate.
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use uuid::Uuid;

const MAX_TEAM_BYTES: usize = 600_000;
pub(super) const TASK_ACTION_DENIED: &str = "当前阶段或成员角色不允许此操作";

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

fn manages_assignment<'a>(
    mut task: &'a Value,
    actor: &str,
    parent_task: impl Fn(&str) -> Option<&'a Value>,
) -> bool {
    let mut visited = HashSet::new();
    while task["assigner"] != actor {
        let Some(parent_id) = task["parentId"].as_str() else {
            return false;
        };
        if !visited.insert(parent_id) {
            return false;
        }
        let Some(parent) =
            parent_task(parent_id).filter(|parent| parent["teamId"] == task["teamId"])
        else {
            return false;
        };
        task = parent;
    }
    true
}

/// Only the source and explicitly named reader receive the grant address.
pub(super) fn scoped_document(document: &Value, actor: &str, authoritative: bool) -> Value {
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
    // Joined replicas already carry the permission issued by the authoritative peer.
    let authoritative_tasks = authoritative.then(|| {
        values(document, "tasks")
            .iter()
            .filter_map(|task| task["id"].as_str().map(|id| (id, task)))
            .collect::<HashMap<_, _>>()
    });
    let mut document = document.clone();
    for task in document["tasks"].as_array_mut().into_iter().flatten() {
        // Assignment management is scoped independently of the task's private content.
        if let Some(tasks) = &authoritative_tasks {
            if task["assigner"] != actor
                && manages_assignment(task, actor, |id| tasks.get(id).copied())
            {
                task["canManageAssignment"] = json!(true);
            } else if let Some(fields) = task.as_object_mut() {
                fields.remove("canManageAssignment");
            }
        }
        if !participant(task, actor) {
            task["summaryOnly"] = json!(true);
            task["instruction"] = json!("");
            task["deliveries"] = json!([]);
            if let Some(task) = task.as_object_mut() {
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

#[cfg(test)]
mod assignment_tests {
    use super::*;

    #[test]
    fn ancestor_assigner_can_manage_descendants_without_reading_private_content() {
        let mut doc =
            new_team(&json!({"name": "Team", "memberName": "Owner"}), "owner", 1).unwrap();
        for member in ["parent-sender", "child-sender", "worker"] {
            add_member(&mut doc, member, &json!(member), "member", 1).unwrap();
        }
        let team_id = doc["team"]["id"].clone();
        doc["tasks"] = json!([
            {"id":"root","teamId":team_id,"assigner":"parent-sender","assignee":"child-sender","stage":"ready","revision":1},
            {"id":"parent","teamId":team_id,"parentId":"root","assigner":"child-sender","assignee":"worker","stage":"ready","revision":1},
            {"id":"leaf","teamId":team_id,"parentId":"parent","assigner":"worker","reviewer":"worker",
             "createdBy":"worker","assignee":"child-sender","stage":"offered","revision":1,
             "instruction":"Private details","comments":[{"text":"Team comment"}],"events":[]},
        ]);
        let projected = scoped_document(&doc, "parent-sender", true);
        let leaf = &projected["tasks"][2];
        assert_eq!(leaf["canManageAssignment"], true);
        assert_eq!(leaf["summaryOnly"], true);
        assert_eq!(leaf["instruction"], "");
        assert_eq!(leaf["comments"][0]["text"], "Team comment");
        assert!(scoped_document(&doc, "owner", true)["tasks"][2]
            .get("canManageAssignment")
            .is_none());
        assert!(scoped_document(&doc, "parent-sender", false)["tasks"][2]
            .get("canManageAssignment")
            .is_none());
        assert_eq!(
            scoped_document(&projected, "parent-sender", false)["tasks"][2]["canManageAssignment"],
            true,
        );

        let withdraw = json!({"action":"withdraw","taskId":"leaf","revision":1});
        assert!(apply(&mut doc, "owner", &withdraw, 2).is_err());
        assert!(apply(
            &mut doc,
            "parent-sender",
            &json!({"action":"delete-task","teamId":team_id,"taskId":"parent","revision":1}),
            2,
        )
        .is_err());
        apply(&mut doc, "parent-sender", &withdraw, 2).unwrap();
        assert_eq!(doc["tasks"][2]["assignee"], "");
        apply(
            &mut doc,
            "parent-sender",
            &json!({"action":"assign","taskId":"leaf","assignee":"worker","revision":2}),
            3,
        )
        .unwrap();
        assert_eq!(doc["tasks"][2]["assignee"], "worker");
        apply(
            &mut doc,
            "parent-sender",
            &json!({"action":"delete-task","teamId":team_id,"taskId":"leaf","revision":3}),
            4,
        )
        .unwrap();
        assert!(task_index(&doc, "leaf").is_none());
        assert!(task_index(&doc, "parent").is_some());
    }
}

fn blocked(task: &Value) -> bool {
    values(task, "threads")
        .iter()
        .any(|t| t["blocking"] == true && t["resolved"] != true)
}

#[cfg(test)]
mod comment_tests {
    use super::*;

    #[test]
    fn replies_keep_the_original_thread_and_cannot_target_another_task() {
        let mut doc = new_team(&json!({"name":"Team","memberName":"Owner"}), "owner", 1).unwrap();
        add_member(&mut doc, "member", &json!("Member"), "member", 1).unwrap();
        add_member(&mut doc, "observer", &json!("Other member"), "member", 1).unwrap();
        let team = doc["team"]["id"].clone();
        let create = json!({
            "action":"create-task","teamId":team,"title":"Task","instruction":"Verify comments",
            "assignee":"member"
        });
        let task = apply(&mut doc, "owner", &create, 2).unwrap()["taskId"].clone();
        let other = apply(&mut doc, "owner", &create, 2).unwrap()["taskId"].clone();
        apply(
            &mut doc,
            "owner",
            &json!({"action":"comment","taskId":task,"text":"Existing comment"}),
            3,
        )
        .unwrap();
        let top = doc["tasks"][0]["comments"][0]["id"].clone();
        let reply = |task: &Value, target: &Value| json!({"action":"reply-comment","taskId":task,"replyTo":target,"text":"Reply"});
        assert!(apply(&mut doc, "member", &reply(&other, &top), 4).is_err());
        assert!(apply(&mut doc, "outsider", &reply(&task, &top), 4).is_err());
        apply(&mut doc, "observer", &reply(&task, &top), 4).unwrap();
        let second = doc["tasks"][0]["comments"][1]["id"].clone();
        apply(&mut doc, "owner", &reply(&task, &second), 5).unwrap();
        let comments = &doc["tasks"][0]["comments"];
        assert!(comments[0].get("threadId").is_none());
        assert_eq!(comments[1]["threadId"], top);
        assert_eq!(comments[1]["replyTo"], top);
        assert_eq!(comments[2]["threadId"], top);
        assert_eq!(comments[2]["replyTo"], second);
        let visible = scoped_document(&doc, "observer", true);
        assert_eq!(visible["tasks"][0]["comments"], *comments);
        assert_eq!(visible["tasks"][0]["instruction"], "");
        assert_eq!(visible["tasks"][0]["summaryOnly"], true);
        let replica = scoped_document(&visible, "observer", false);
        assert_eq!(replica["tasks"][0]["comments"], *comments);
        doc["team"]["members"][2]["accessDisabled"] = json!(true);
        assert!(apply(&mut doc, "observer", &reply(&task, &top), 6).is_err());
        assert_eq!(scoped_document(&doc, "observer", true)["tasks"], json!([]));
    }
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
    // Posts append to the current task without replacing any existing work.
    if !matches!(action, "comment" | "reply-comment" | "discuss-in-chat")
        && input["revision"].as_u64() != task["revision"].as_u64()
    {
        return Err("任务版本已更新，请刷新后重试".into());
    }
    let assignee = task["assignee"] == actor;
    let assigner = task["assigner"] == actor;
    let reviewer = task["reviewer"] == actor;
    let stage = field(&task, "stage")?;
    let can_block_discussion = stage != "done" && (assignee || assigner || reviewer);
    let working = matches!(stage, "clarify" | "ready" | "running");
    let can_manage = matches!(action, "assign" | "withdraw" | "delete-task")
        && manages_assignment(&task, actor, |parent| {
            task_index(doc, parent).map(|index| &doc["tasks"][index])
        });
    if action == "delete-task" && can_manage {
        if input["teamId"] != task["teamId"] {
            return Err("任务不属于指定团队".into());
        }
        if values(doc, "tasks")
            .iter()
            .any(|child| child["parentId"] == id)
        {
            return Err("请先处理此任务的子任务".into());
        }
        array(doc, "tasks").remove(index);
        return Ok(());
    }
    let activity = match action {
        "assign" | "withdraw" if can_manage && (stage == "offered" || working) => {
            if open_children(doc, id) {
                return Err("请先处理尚未完成的子任务".into());
            }
            let target = if action == "assign" {
                field(input, "assignee")?
            } else {
                ""
            };
            if !target.is_empty() && !has_access(&doc["team"], target) {
                return Err("请选择同一团队中已启用的成员".into());
            }
            if task["assignee"] == target {
                return Err("任务的分派没有变化".into());
            }
            change_assignment(&mut task, target, actor);
            if action == "withdraw" {
                "撤回任务分派"
            } else {
                "调整任务分派"
            }
        }
        "accept" if assignee && stage == "offered" => {
            task["stage"] = json!("ready");
            "接收任务"
        }
        "decline" if assignee && stage == "offered" && !assigner => {
            let note = text(&input["note"], 2000, "退回原因", true)?;
            let sender = field(&task, "assigner")?.to_owned();
            change_assignment(&mut task, &sender, actor);
            task["progress"] = json!(note);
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
        "comment" | "reply-comment" => {
            let attachments = input["attachments"]
                .as_array()
                .filter(|files| !files.is_empty());
            let content = text(&input["text"], 8000, "评论内容", attachments.is_none())?;
            let mut comment = message(actor, content, at);
            if let Some(attachments) = attachments {
                comment["attachments"] = json!(attachments);
            }
            if action == "reply-comment" {
                let reply_to = field(input, "replyTo")?;
                let target = values(&task, "comments")
                    .iter()
                    .find(|entry| entry["id"] == reply_to)
                    .ok_or("要回复的评论不在此任务中")?;
                comment["replyTo"] = json!(reply_to);
                comment["threadId"] = json!(target["threadId"].as_str().unwrap_or(reply_to));
            }
            if !task["comments"].is_array() {
                task["comments"] = json!([]);
            }
            array(&mut task, "comments").push(comment);
            if action == "reply-comment" {
                "回复任务评论"
            } else {
                "发表任务评论"
            }
        }
        "discussion-status" => set_topic_status(
            &mut task,
            actor,
            input,
            matches!(role(doc, actor), Some("owner" | "admin")),
        )?,
        "discuss-in-chat" => discuss(
            &mut task,
            actor,
            input,
            action,
            can_block_discussion,
            false,
            at,
        )?,
        "discuss" | "reply" | "resolve"
            if stage != "done"
                || action == "resolve"
                    && values(&task, "threads").iter().any(|thread| {
                        thread["id"] == input["threadId"] && thread["chatMessageId"].is_string()
                    }) =>
        {
            discuss(
                &mut task,
                actor,
                input,
                action,
                assignee || assigner || reviewer,
                matches!(role(doc, actor), Some("owner" | "admin")),
                at,
            )?
        }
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
        "classify-task" if assignee || assigner => {
            let (group, kind) = classification(doc, input)?;
            task["group"] = json!(group);
            task["type"] = json!(kind);
            "调整任务分类"
        }
        _ => return Err(TASK_ACTION_DENIED.into()),
    };
    event(&mut task, actor, activity, at);
    doc["tasks"][index] = task;
    Ok(())
}

fn change_assignment(task: &mut Value, target: &str, actor: &str) {
    let previous = task["assignee"].as_str().unwrap_or_default().to_owned();
    // A repeated assignment to the same member must never resume a revoked run.
    task["assignmentRevision"] = json!(task["revision"].as_u64().unwrap_or(0) + 1);
    task["assignee"] = json!(target);
    task["stage"] = json!(if target == actor { "ready" } else { "offered" });
    if let Some(task) = task.as_object_mut() {
        task.remove("progress");
        if let Some(grants) = task.get_mut("contexts").and_then(Value::as_array_mut) {
            grants.retain(|grant| grant["source"] != previous && grant["reader"] != previous);
        }
    }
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

pub(super) fn chat_topic<'a>(doc: &'a Value, message_id: &str) -> Option<&'a Value> {
    values(doc, "tasks")
        .iter()
        .flat_map(|task| values(task, "threads"))
        .find(|thread| thread["chatMessageId"] == message_id)
}

fn topic_manager(thread: &Value, actor: &str, admin: bool) -> bool {
    admin || thread["messages"][0]["author"] == actor
}

pub(super) fn topic_status(thread: &Value) -> &'static str {
    if thread["resolved"] == true || thread["status"] == "closed" {
        "closed"
    } else if thread["status"] == "paused" {
        "paused"
    } else {
        "active"
    }
}

fn set_topic_status(
    task: &mut Value,
    actor: &str,
    input: &Value,
    admin: bool,
) -> Result<&'static str, String> {
    let id = field(input, "threadId")?;
    let status = field(input, "status")?;
    let thread = array(task, "threads")
        .iter_mut()
        .find(|thread| thread["id"] == id && thread["chatMessageId"].is_string())
        .ok_or("群聊讨论不存在")?;
    if !topic_manager(thread, actor, admin) {
        return Err("仅话题发起人或团队管理员可以管理讨论状态".into());
    }
    if topic_status(thread) == "closed" {
        return Err("讨论已结束".into());
    }
    let activity = match status {
        "active" => "恢复讨论",
        "paused" => "暂停讨论",
        "closed" => "结束讨论",
        _ => return Err("讨论状态无效".into()),
    };
    if topic_status(thread) == status {
        return Err("讨论已处于该状态".into());
    }
    thread["status"] = json!(status);
    thread["resolved"] = json!(status == "closed");
    Ok(activity)
}

fn discuss(
    task: &mut Value,
    actor: &str,
    input: &Value,
    action: &str,
    can_manage: bool,
    team_admin: bool,
    at: u64,
) -> Result<&'static str, String> {
    let group_chat = action == "discuss-in-chat";
    let content = text(&input["text"], 8000, "讨论内容", !group_chat)?;
    let anchor = if group_chat {
        field(task, "title")?.to_owned()
    } else if action == "discuss" {
        text(&input["anchor"], 200, "讨论位置", true)?.to_owned()
    } else {
        String::new()
    };
    let threads = array(task, "threads");
    if action == "discuss" || group_chat {
        if threads.len() >= 100 {
            return Err("讨论数量已达上限".into());
        }
        let title = text(&input["title"], 200, "讨论主题", true)?;
        let blocking = input["blocking"].as_bool().ok_or("阻塞标记无效")?;
        if blocking && !can_manage {
            return Err("仅任务分派人、执行人或验收人可以设置阻塞讨论".into());
        }
        let mut thread = json!({"id":id(),"title":title,"anchor":anchor,"blocking":blocking,
            "resolved":false,"messages":[message(actor,content,at)]});
        if group_chat {
            thread["chatMessageId"] = json!(field(input, "commandId")?);
            thread["status"] = json!("active");
        }
        threads.push(thread);
        return Ok("发起讨论");
    }
    let thread = threads
        .iter_mut()
        .find(|t| t["id"] == input["threadId"] && t["resolved"] == false)
        .ok_or("讨论已解决或不存在")?;
    if action == "resolve" {
        let group_chat = thread["chatMessageId"].is_string();
        let can_resolve = if group_chat {
            topic_manager(thread, actor, team_admin)
        } else {
            can_manage || (thread["blocking"] != true && thread["messages"][0]["author"] == actor)
        };
        if !can_resolve {
            return Err("没有确认讨论权限".into());
        }
        thread["resolved"] = json!(true);
        if group_chat {
            thread["status"] = json!("closed");
        }
        thread["conclusion"] = json!(content);
        return Ok("确认讨论结论");
    }
    if topic_status(thread) == "paused" {
        return Err("讨论已暂停".into());
    }
    let messages = array(thread, "messages");
    if messages.len() >= 200 {
        return Err("讨论回复数量已达上限".into());
    }
    messages.push(message(actor, content, at));
    Ok("回复讨论")
}
