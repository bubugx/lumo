//! Bounds on automatic work are local to a task or a planning generation.
//! Keep them in the same transaction as the work and review receipts.
use super::{review, visible, Task, Workflow};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

const MAX_HANDOFFS: u8 = 6;
pub(super) const MAX_EXTENSIONS: u8 = 2;
const MAX_UNCHANGED_REVIEWS: u8 = 2;

#[derive(Default, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct Progress {
    handoffs: HashMap<String, u8>,
    pub(super) parked: HashMap<String, String>,
    #[serde(skip_serializing_if = "HashSet::is_empty")]
    pub(super) startup_retried: HashSet<String>,
    pub(super) extensions: u8,
    unchanged_reviews: u8,
}

impl Workflow {
    pub(super) fn checkpoint_progress(&mut self, task: &Task, text: &str) {
        let count = self.progress.handoffs.entry(task.id.clone()).or_default();
        *count = count.saturating_add(1);
        let repeated = *count >= 3
            && self
                .outcomes
                .iter()
                .rev()
                .filter(|o| o.task_id == task.id && o.checkpoint)
                .take(2)
                .all(|o| visible(&o.text).trim() == visible(text).trim());
        let reason = if repeated {
            "连续 3 次阶段交接没有新增进展".to_owned()
        } else if *count >= MAX_HANDOFFS {
            format!("已连续交接 {MAX_HANDOFFS} 次仍未完成")
        } else {
            self.spec.team.detail = Some(format!("{}已保存阶段交接，将在原任务继续", task.title));
            return;
        };
        let reason = format!(
            "{}{}。已保留产物与依赖，请检查后继续或补充要求",
            task.title, reason
        );
        self.progress.parked.insert(task.id.clone(), reason.clone());
        // Do not stop another running writer or prevent a ready sibling from starting.
        if self.active.is_empty()
            && !self.spec.team.tasks.iter().any(|t| {
                t.status == "pending"
                    && !self.progress.parked.contains_key(&t.id)
                    && t.depends_on.iter().all(|id| {
                        self.spec
                            .team
                            .tasks
                            .iter()
                            .any(|p| p.id == *id && p.status == "completed")
                    })
            })
        {
            self.spec.team.status = "waiting".into();
            self.spec.team.detail = Some(reason);
        }
    }

    pub(super) fn continuation(&self, task: &Task) -> Option<String> {
        let count = self.progress.handoffs.get(&task.id)?;
        Some(format!("本任务已阶段交接 {count} 次。沿用当前任务、验收和已有文件，从最新交接的下一步继续。将剩余事项拆成更小的可验证步骤，优先完成实际交付和自测，不重新整理已确认的需求或重做已完成的写入。"))
    }

    // A reformulated complaint with a fresh task ID is still the same failed
    // acceptance item. Give it two actual repair attempts before escalation.
    pub(super) fn review_stop(&mut self, next: &review::Receipt) -> Option<String> {
        if self.rework_rounds >= review::MAX_REWORK_ROUNDS {
            return Some(format!("已达 {} 轮自动返工上限", review::MAX_REWORK_ROUNDS));
        }
        let failed = |r: &review::Receipt| {
            let mut ids: Vec<_> = r
                .checks
                .iter()
                .filter(|c| !c.passed)
                .map(|c| c.requirement_id.clone())
                .collect();
            ids.sort();
            ids
        };
        let ids = failed(next);
        if self.rework_rounds > 0
            && !ids.is_empty()
            && self
                .last_review
                .as_ref()
                .is_some_and(|r| r.verdict == "changes_requested" && failed(r) == ids)
        {
            self.progress.unchanged_reviews += 1;
        } else {
            self.progress.unchanged_reviews = 0;
        }
        (self.progress.unchanged_reviews >= MAX_UNCHANGED_REVIEWS).then(|| {
            format!(
                "连续 {MAX_UNCHANGED_REVIEWS} 轮修复后仍未通过相同验收项（{}）",
                ids.join("、")
            )
        })
    }
}
