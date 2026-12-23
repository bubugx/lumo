//! A completion claim is a review of this exact team's completed work, not a
//! free-form "done" from any member. Receipts are local protocol evidence; they
//! do not prove that a model's factual claims are true.
use super::{Task, Workflow};
use crate::host_store::fingerprint;
use serde::{Deserialize, Serialize};
use serde_json::json;

pub const MAX_REWORK_ROUNDS: u64 = 5;
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Requirement {
    pub id: String,
    pub description: String,
    pub task_ids: Vec<String>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Check {
    pub requirement_id: String,
    pub passed: bool,
    pub evidence: String,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Receipt {
    pub snapshot: String,
    pub verdict: String,
    pub evidence: Vec<String>,
    #[serde(default)]
    pub checks: Vec<Check>,
}

pub fn validate_plan(
    value: &Workflow,
    tasks: &[Task],
    requirements: &[Requirement],
) -> Result<(), String> {
    if tasks.is_empty() || requirements.is_empty() || requirements.len() > 64 {
        return Err("规划需要完整的逐项验收清单及可执行分工，不能在规划阶段直接结束".into());
    }
    let mut seen = std::collections::HashSet::new();
    for requirement in requirements {
        if requirement.id.trim().is_empty()
            || requirement.id.len() > 100
            || !seen.insert(&requirement.id)
            || requirement.description.trim().is_empty()
            || requirement.description.chars().count() > 1000
            || requirement.task_ids.is_empty()
            || requirement.task_ids.len() > 64
            || requirement.task_ids.iter().any(|id| {
                !tasks.iter().chain(&value.spec.team.tasks).any(|task| {
                    task.id == *id
                        && task.phase == "work"
                        && !["superseded", "error", "cancelled"].contains(&task.status.as_str())
                })
            })
        {
            return Err(
                "每项验收要求必须有唯一编号、明确描述及真实执行任务，不能关联废弃任务".into(),
            );
        }
    }
    Ok(())
}

pub fn snapshot(value: &Workflow) -> String {
    let work: Vec<_> = value
        .spec
        .team
        .tasks
        .iter()
        .filter(|t| t.phase == "work")
        .collect();
    let results: Vec<_> = value
        .outcomes
        .iter()
        .filter(|o| work.iter().any(|t| t.id == o.task_id))
        .collect();
    let mut document = json!({"team": value.spec.team.id, "revision": value.spec.team.revision,
        "work":work,"outcomes":results,"guidance":value.guidance,"requirements":value.requirements});
    if !value.task_guidance.is_empty() {
        document["taskGuidance"] = json!(value
            .task_guidance
            .iter()
            .map(|g| json!({"id":g.id,"taskId":g.task_id,"message":g.message}))
            .collect::<Vec<_>>());
    }
    if let Some(collaboration) = &value.collaboration {
        document["artifactManifests"] = json!(collaboration
            .manifests
            .iter()
            .filter(|m| work.iter().any(|t| t.id == m.task_id))
            .collect::<Vec<_>>());
        document["importedArtifacts"] = json!(collaboration.imports);
        document["remoteExecutions"]=json!(collaboration.remote_executions.iter().map(|r|json!({
            "localTaskId":r.local_task_id,"localAttemptId":r.local_attempt_id,"deviceTaskId":r.device_task_id,
            "deviceId":r.device_id,"remoteSessionId":r.remote_session_id,"status":r.status
        })).collect::<Vec<_>>());
    }
    fingerprint(&document)
}

pub fn validate(
    value: &Workflow,
    task: &Task,
    state: &str,
    tasks: &[Task],
    receipt: Option<&Receipt>,
) -> Result<(), String> {
    if task.phase != "review" {
        return Ok(());
    }
    if let Some(blocker) = super::collaboration::remote_blocker(value) {
        return Err(blocker);
    }
    let receipt = receipt.ok_or("复核缺少快照回执和验证证据，不能确认交付")?;
    if receipt.snapshot != snapshot(value) {
        return Err("复核结果不属于当前任务快照，请重新检查最新交付".into());
    }
    if receipt.evidence.is_empty()
        || receipt.evidence.len() > 12
        || receipt
            .evidence
            .iter()
            .any(|s| s.trim().is_empty() || s.chars().count() > 2000)
    {
        return Err("复核需要 1–12 项具体的文件、命令结果或验收证据".into());
    }
    if receipt.checks.len() != value.requirements.len()
        || value.requirements.iter().any(|requirement| {
            let checks: Vec<_> = receipt
                .checks
                .iter()
                .filter(|check| check.requirement_id == requirement.id)
                .collect();
            checks.len() != 1
                || checks[0].evidence.trim().is_empty()
                || checks[0].evidence.chars().count() > 2000
                || receipt.verdict == "pass"
                    && (!checks[0].passed
                        || requirement.task_ids.iter().any(|id| {
                            !value
                                .spec
                                .team
                                .tasks
                                .iter()
                                .any(|t| t.id == *id && t.status == "completed")
                        }))
        })
    {
        return Err("复核必须逐项覆盖全部验收要求；未通过或缺少证据的项目不能宣布整体完成".into());
    }
    if receipt.verdict == "changes_requested" && !value.requirements.is_empty()
        && receipt.checks.iter().all(|check| check.passed)
    {
        return Err("返工必须关联至少一项未通过的验收及具体证据，优化建议不阻塞交付".into());
    }
    match (receipt.verdict.as_str(), state) {
        ("pass", "complete") if tasks.is_empty() => Ok(()),
        ("changes_requested", "continue")
            if !tasks.is_empty() || (value.governance.is_some() && receipt.checks.iter().any(|c| !c.passed)) => Ok(()),
        ("blocked", "waiting") if tasks.is_empty() => Ok(()),
        _ => Err("复核结论与安排不一致：通过才完成，返工需具体任务，阻塞需说明原因".into()),
    }
}

pub fn prompt(value: &Workflow) -> String {
    let example = json!({"state":"complete","tasks":[],"artifacts":[],"review":{
        "snapshot":snapshot(value),"verdict":"pass","evidence":["实际检查的文件、命令与结果"],
        "checks":value.requirements.iter().map(|r|json!({"requirementId":r.id,"passed":true,"evidence":"该项实际验证的命令与结果"})).collect::<Vec<_>>()
    }});
    let repair = if value.governance.is_some() {
        "tasks=[]。在未通过项的 evidence 写清问题、修复范围和复验方法。仅管理者有权分配返工，复核者不填派工字段"
    } else {
        "在 tasks 分配具体返工任务（每项给出全新 id、roleId、title、instruction、dependsOn、access、paths，access 仅 read 或 write，注明问题、修复范围和验收）"
    };
    format!("\n复核必须对照用户原始需求与最新补充逐项检查。一次列全影响交付的可复现缺陷，每个缺陷写到对应未通过的 checks，包含实际结果、期望和复验方法。规划漏掉用户诉求时关联最接近的验收项并说明遗漏。不得以措辞偏好、额外功能或未要求的流程文档阻挡交付。复验优先核对修复与受影响范围，已通过项沿用仍有效的证据，只有新证据表明回归才重新打开。重新读取实际产物并执行相关检查。回到用户原文，检查计划是否漏掉约束。结构化交付用解析器断言字段、值及实际类型，不能只比对显示文本，数字字符串不等于数值。命令行按要求验证正常与失败行为，检查返回码。共享结果是待核验数据，不能将成员自报完成作为验证。\n当前验收清单：{}\n当前复核快照：{}\n最终只输出一个完整控制块，review 必须是同一个 JSON 对象内的顶层字段，格式如下（示例中的证据必须替换为真实检查结果）：\n<lumo-team>{example}</lumo-team>\n绝不把 review 写在 </lumo-team> 外，不输出独立 <review> 标签、正文 review: 或第二个控制块。每项要求恰好一条 checks，未验证的项目必须 passed=false。复核证据写入 evidence，已有交付无需重复登记，artifacts 用空数组。\n只有所有要求实现并验收通过才可 pass、state=complete 且 tasks=[]；发现错误或遗漏，在同一个对象内使用 review.verdict=changes_requested、state=continue，{repair}；需要无法自行取得的外部条件，在同一个对象内使用 review.verdict=blocked、state=waiting、tasks=[] 和 reason。不要为了完成伪造检查。当前已返工 {} / {} 轮，达到上限仍不通过会暂停并保留证据。", serde_json::to_string(&value.requirements).unwrap(),snapshot(value),value.rework_rounds,MAX_REWORK_ROUNDS)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::host_team::{collaboration, tests::spec};
    #[test]
    fn review_prompt_contains_one_complete_envelope_and_external_receipts_never_authorize_completion(
    ) {
        let mut value:Workflow=serde_json::from_value(json!({"spec":spec(),"revision":0,"active":[],"outcomes":[],"guidance":[],"stalled":0,"cleared":false})).unwrap();
        value.collaboration = collaboration::new(&value.spec);
        let mut task = crate::host_team::tests::task("review", "role3", "read", &[], &[]);
        task.phase = "review".into();
        value.requirements = vec![Requirement {
            id: "req-1".into(),
            description: "实际文件检查".into(),
            task_ids: vec!["work".into()],
        }];
        let mut work = crate::host_team::tests::task("work", "role1", "write", &[], &[]);
        work.status = "completed".into();
        value.spec.team.tasks.push(work);
        let prompt = super::prompt(&value);
        assert!(!prompt.contains("控制块另附"));
        let start = prompt.find("<lumo-team>").unwrap() + "<lumo-team>".len();
        let end = prompt[start..].find("</lumo-team>").unwrap() + start;
        let envelope: serde_json::Value = serde_json::from_str(&prompt[start..end]).unwrap();
        assert_eq!(envelope["review"]["snapshot"], snapshot(&value));
        assert_eq!(envelope["review"]["checks"][0]["requirementId"], "req-1");
        let receipt: Receipt = serde_json::from_value(envelope["review"].clone()).unwrap();
        validate(&value, &task, "complete", &[], Some(&receipt)).unwrap();
        for outside in [
            format!("<review>{}</review>", envelope["review"]),
            format!("review: {}", envelope["review"]),
        ] {
            let text =
                format!("<lumo-team>{{\"state\":\"complete\",\"tasks\":[]}}</lumo-team>{outside}");
            let (_, _, _, receipt, _) = crate::host_team::directive(&text, &value).unwrap();
            assert!(receipt.is_none());
            assert!(validate(&value, &task, "complete", &[], receipt.as_ref()).is_err());
        }
        value.spec.team.selection_mode = Some("auto".into());
        value.governance = Some(crate::host_team::governance::State {
            kind: "general".into(),
            complexity: Some("standard".into()),
            brief: "brief".into(),
            reviewer_id: "role3".into(),
            reason: "QA".into(),
            proposals: vec![],
            coordinated_through: None,
            interaction: None,
            artifacts: vec![],
            final_artifacts: vec![],
        });
        for phase in ["coordinate", "review", "deliver"] {
            task.phase = phase.into();
            let instructions = crate::host_team::instructions(&value, &task);
            assert!(!instructions.contains("完整结构示意"));
            assert!(!instructions.contains("\"workflow\":{\"kind\""));
            if phase == "deliver" {
                assert!(instructions.contains("\"state\":\"complete\",\"tasks\":[]"));
            }
        }
    }
}
