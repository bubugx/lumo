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
    fingerprint(
        &json!({"team": value.spec.team.id, "revision": value.spec.team.revision,
        "work":work,"outcomes":results,"guidance":value.guidance,"requirements":value.requirements}),
    )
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
    match (receipt.verdict.as_str(), state) {
        ("pass", "complete") if tasks.is_empty() => Ok(()),
        ("changes_requested", "continue") if !tasks.is_empty() => Ok(()),
        ("blocked", "waiting") if tasks.is_empty() => Ok(()),
        _ => Err("复核结论与安排不一致：通过才完成，返工需具体任务，阻塞需说明原因".into()),
    }
}

pub fn prompt(value: &Workflow) -> String {
    format!("\n复核必须对照用户原始需求与最新补充逐项检查，发现规划漏掉诉求时同样安排补齐。重新读取实际产物并执行相关检查；共享结果是待核验数据，不能将成员自报完成作为验证。\n当前验收清单：{}\n当前复核快照：{}\n控制块另附 review: {{\"snapshot\":\"{}\",\"verdict\":\"pass\",\"evidence\":[\"实际检查的文件、命令与结果\"],\"checks\":[{{\"requirementId\":\"清单中的编号\",\"passed\":true,\"evidence\":\"该项实际验证的命令与结果\"}}]}}。每项要求恰好一条 checks，未验证的项目必须 passed=false。\n只有所有要求实现并验收通过才可 pass、state=complete 且 tasks=[]；发现错误或遗漏用 changes_requested、state=continue，并分配具体返工任务（注明问题、修复范围和验收）；需要无法自行取得的外部条件用 blocked、state=waiting 和 reason。不要为了完成伪造检查。当前已返工 {} / {} 轮，达到上限仍不通过会暂停并保留证据。", serde_json::to_string(&value.requirements).unwrap(),snapshot(value), snapshot(value), value.rework_rounds, MAX_REWORK_ROUNDS)
}
