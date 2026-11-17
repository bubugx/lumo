//! Bounded task handoffs, not repeated copies of the team's entire transcript.
use super::{Outcome, Task, Workflow};
use std::collections::HashSet;

pub(super) fn excerpt(text: &str, limit: usize) -> String {
    if text.chars().count() <= limit {
        return text.to_owned();
    }
    let head: String = text.chars().take(limit * 2 / 3).collect();
    let tail: String = text
        .chars()
        .rev()
        .take(limit / 3)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect();
    format!("{head}\n…（交接摘要已节选，完整结果保留在对应任务消息/产物中，按需读取核验）…\n{tail}")
}
pub(super) fn shared(value: &Workflow, task: &Task) -> String {
    let dependencies: HashSet<_> = task
        .depends_on
        .iter()
        .chain(task.handoff_from.iter())
        .map(String::as_str)
        .collect();
    let management = task.phase != "work";
    let mut selected: Vec<(usize, &Outcome)> = value.outcomes.iter().enumerate().collect();
    selected.sort_by_key(|(index, o)| {
        (
            if o.task_id == task.id || dependencies.contains(o.task_id.as_str()) {
                0
            } else if management {
                1
            } else if o.role_id == task.role_id {
                2
            } else {
                3
            },
            std::cmp::Reverse(*index),
        )
    });
    let mut remaining = 24000usize;
    let mut parts = Vec::new();
    for (_, o) in selected {
        if remaining < 300 {
            break;
        }
        let budget = remaining.min(
            if dependencies.contains(o.task_id.as_str()) || o.task_id == task.id {
                6000
            } else {
                2400
            },
        );
        let part = format!(
            "{} · {} · {}\n{}",
            o.task_id,
            o.role_id,
            if o.succeeded {
                "已完成"
            } else {
                "部分结果/未完成"
            },
            excerpt(super::visible(&o.text), budget)
        );
        remaining = remaining.saturating_sub(part.chars().count());
        parts.push(part);
    }
    parts.join("\n\n")
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::host_team::tests::{spec, task};
    #[test]
    fn relevant_handoff_survives_large_unrelated_results() {
        let mut s = spec();
        s.team.tasks = vec![task("target", "role1", "read", &[], &["evidence"])];
        let mut value = Workflow {
            governance: None,
            spec: s,
            revision: 0,
            active: vec![],
            outcomes: vec![],
            guidance: vec![],
            stalled: 0,
            rework_rounds: 0,
            last_review: None,
            requirements: vec![],
            cleared: false,
        };
        value.outcomes.push(Outcome {
            identity: String::new(),
            task_id: "evidence".into(),
            role_id: "role2".into(),
            text: "CRITICAL_EVIDENCE artifacts/real.pdf VERIFIED".into(),
            thread: None,
            succeeded: true,
            checkpoint: false,
        });
        for i in 0..50 {
            value.outcomes.push(Outcome {
                identity: String::new(),
                task_id: format!("noise-{i}"),
                role_id: "role3".into(),
                text: "无关".repeat(50000),
                thread: None,
                succeeded: true,
                checkpoint: false,
            });
        }
        let text = shared(&value, &value.spec.team.tasks[0]);
        assert!(text.contains("CRITICAL_EVIDENCE artifacts/real.pdf VERIFIED"));
        assert!(text.chars().count() < 25000);
        let text = excerpt(&format!("START{}END", "中".repeat(10000)), 600);
        assert!(text.starts_with("START"));
        assert!(text.ends_with("END"));
    }
}
