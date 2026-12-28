use crate::{
    host_preparation,
    host_team::{
        self,
        governance::{CatalogRole, Policy},
    },
    types::SingleTurnPreparation,
};
use serde_json::{json, Value};
use std::path::Path;

pub(super) fn prepare(
    snapshot: &Value,
    logical: &Value,
    user: &Value,
    run: &str,
    cwd: &Path,
) -> Result<host_team::Spec, String> {
    let all_mentions = user["mentionIds"].as_array().cloned().unwrap_or_default();
    let selected_roles = logical["roleIds"].as_array().filter(|ids| !ids.is_empty());
    let roles: Vec<_> = super::composer::roles(snapshot)
        .filter(|role| selected_roles.is_none_or(|ids| ids.contains(&role["id"])))
        .filter(|role| role["automaticPaused"] != true || all_mentions.contains(&role["id"]))
        .take(100)
        .collect();
    if roles.is_empty() {
        return Err("请先创建可用角色并配置 Agent".into());
    }
    let mut members = Vec::new();
    let configuration = host_preparation::execution_configuration(snapshot);
    let sid = logical["id"].as_str().ok_or("缺少会话标识")?;
    let message_id = user["id"].as_str().ok_or("缺少用户消息")?;
    let explicit: Vec<_> = all_mentions
        .iter()
        .filter(|id| roles.iter().any(|r| r["id"] == **id))
        .filter_map(Value::as_str)
        .map(str::to_owned)
        .collect();
    for (index, role) in roles.iter().enumerate() {
        let id = role["id"].as_str().ok_or("角色标识无效")?;
        let mut turn = logical.clone();
        turn["mode"] = json!("single");
        turn.as_object_mut()
            .ok_or("会话格式无效")?
            .remove("execution");
        turn["nativeIds"] = json!({});
        let last = turn["messages"]
            .as_array_mut()
            .and_then(|messages| messages.last_mut())
            .ok_or("缺少用户消息")?;
        let mut mentions: Vec<_> = all_mentions
            .iter()
            .filter(|value| {
                value
                    .as_str()
                    .is_some_and(|id| id.starts_with("resource:") || id.starts_with("directory:"))
            })
            .cloned()
            .collect();
        mentions.push(json!(id));
        last["mentionIds"] = json!(mentions);
        let plan = host_preparation::prepare(SingleTurnPreparation {
            configuration: configuration.clone(),
            session: turn,
            agent_id: role["agentId"].as_str().unwrap_or_default().into(),
            profile_id: role["profileId"].as_str().unwrap_or_default().into(),
            cwd: cwd.to_string_lossy().into_owned(),
            run_id: format!("{run}-member-{index}"),
            assistant_id: format!("{run}-assistant-{index}"),
            time: user["time"].as_u64().unwrap_or_else(crate::host_store::now),
            retry: false,
            queued: false,
        })?;
        let mut request = plan.request;
        request.logical_turn = None;
        request.action = None;
        request.resume_id = None;
        members.push(host_team::Member {
            id: id.into(),
            name: role["name"].as_str().unwrap_or(id).into(),
            identity: role["identity"].as_str().unwrap_or_default().into(),
            request,
            message: plan.assistant,
            role_memory_context: None,
        });
    }
    let score = |member: &host_team::Member, names: &[&str], duties: &[&str]| {
        let name = member.name.to_lowercase();
        let identity = member.identity.to_lowercase();
        (if names.iter().any(|s| name.contains(s)) {
            100
        } else {
            0
        }) + (if duties.iter().any(|s| identity.contains(s)) {
            30
        } else {
            0
        })
    };
    let manager = members
        .iter()
        .find(|member| explicit.first() == Some(&member.id))
        .unwrap_or_else(|| {
            members
                .iter()
                .max_by_key(|member| {
                    score(
                        member,
                        &[
                            "负责人",
                            "项目经理",
                            "统筹",
                            "协调",
                            "lead",
                            "coordinator",
                            "product manager",
                            "架构",
                            "architect",
                        ],
                        &["分配任务", "管理团队", "协调团队", "任务规划", "项目管理"],
                    )
                })
                .unwrap()
        });
    let coordinator_id = manager.id.clone();
    let reviewer_id = members
        .iter()
        .filter(|member| member.id != coordinator_id)
        .max_by_key(|member| {
            score(
                member,
                &[
                    "测试", "质量", "审核", "审查", "复核", "qa", "review", "test",
                ],
                &["独立复核", "质量验收", "测试验收", "代码审查"],
            )
        })
        .map(|member| member.id.clone())
        .unwrap_or_default();
    let catalog = members
        .iter()
        .map(|member| CatalogRole {
            id: member.id.clone(),
            name: member.name.clone(),
            identity: member.identity.clone(),
        })
        .collect();
    let workcopy_policy = if crate::git_worktree::worktree_git_directory(cwd).is_some() {
        host_team::workcopy::root(cwd)?;
        Some("git-task-isolated".into())
    } else {
        None
    };
    Ok(host_team::Spec {
        session_id: sid.into(),
        team: host_team::Team {
            concurrency: host_team::Concurrency::from_settings(snapshot),
            selection_mode: Some("auto".into()),
            id: run.into(),
            user_message_id: message_id.into(),
            coordinator_id,
            status: "active".into(),
            tasks: vec![],
            directed: false,
            revision: 0,
            detail: None,
        },
        members,
        explicit_role_ids: explicit,
        scoped_role_ids: vec![],
        workcopy_policy,
        expected_base_commit: None,
        shared_context: None,
        governance: Some(Policy {
            catalog,
            reviewer_id,
            reason: "根据已保存角色的职责选择协调者和复核者".into(),
            expected_kind: None,
        }),
        legacy_team: None,
        initial_guidance: vec![user.clone()],
        execution: None,
    })
}
