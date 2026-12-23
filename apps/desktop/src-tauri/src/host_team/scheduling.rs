//! Choose one reservation per transaction. The actor dispatches again with
//! the new reservation already counted and its conflicts filtered out.
use super::{Task, Workflow};
use std::cell::OnceCell;
use std::cmp::Reverse;
use std::collections::{HashMap, HashSet};

#[cfg(test)]
pub(super) fn conflict(a: &Task, b: &Task) -> bool {
    Scope::new(a).conflicts(&Scope::new(b))
}

// A scope lives for one selection only. Normalise each candidate's paths
// once, even when it is compared with hundreds of other candidates.
struct Scope<'a> {
    task: &'a Task,
    roots: OnceCell<Vec<String>>,
}

impl<'a> Scope<'a> {
    fn new(task: &'a Task) -> Self {
        Self {
            task,
            roots: OnceCell::new(),
        }
    }

    fn roots(&self) -> &[String] {
        self.roots.get_or_init(|| {
            let mut roots = self
                .task
                .paths
                .iter()
                .map(|path| {
                    let mut root = path
                        .split(['/', '\\'])
                        .filter(|part| !part.is_empty() && *part != ".")
                        .collect::<Vec<_>>()
                        .join("/")
                        .to_lowercase();
                    // Literal paths match whole components. A glob may start
                    // mid-component: "src/ui*.ts" also covers "src/ui2.ts".
                    if let Some(index) = root.find(['?', '*', '[', '{']) {
                        root.truncate(index);
                    } else if !root.is_empty() {
                        root.push('/');
                    }
                    root
                })
                .collect::<Vec<_>>();
            roots.sort_unstable();
            roots
        })
    }

    fn conflicts(&self, other: &Self) -> bool {
        let (a, b) = (self.task, other.task);
        if a.role_id == b.role_id {
            return true;
        }
        // Host-authored planners/coordination consume metadata only.
        // Reviews still require stable files.
        if (a.access == "read" && b.access == "read")
            || [a, b]
                .iter()
                .any(|t| t.access == "read" && matches!(t.phase.as_str(), "plan" | "coordinate"))
        {
            return false;
        }
        if a.paths.is_empty() || b.paths.is_empty() {
            return true;
        }
        // Descendants of a prefix form a contiguous sorted range. When two
        // roots don't overlap, the smaller can never overlap a later root.
        let (mut left, mut right) = (self.roots(), other.roots());
        while let (Some((x, xs)), Some((y, ys))) = (left.split_first(), right.split_first()) {
            if x.starts_with(y) || y.starts_with(x) {
                return true;
            }
            if x < y {
                left = xs;
            } else {
                right = ys;
            }
        }
        false
    }
}

// Reuse the same normalised running scopes while testing all pending tasks,
// both for admission and for the public projection of wait reasons.
pub(super) struct Running<'a> {
    scopes: Vec<Scope<'a>>,
    isolated: bool,
}

impl<'a> Running<'a> {
    pub(super) fn new(value: &'a Workflow) -> Self {
        Self {
            scopes: value
                .spec
                .team
                .tasks
                .iter()
                .filter(|task| task.status == "running")
                .map(Scope::new)
                .collect(),
            isolated: value.collaboration.is_some(),
        }
    }

    pub(super) fn blocker(&self, task: &Task) -> Option<&'a Task> {
        // Different Git workcopies share no filesystem locks. Git checks
        // their combined tree on integration. A role always runs serially.
        let candidate = Scope::new(task);
        self.scopes
            .iter()
            .find(|other| {
                if self.isolated {
                    task.role_id == other.task.role_id
                } else {
                    candidate.conflicts(other)
                }
            })
            .map(|scope| scope.task)
    }
}

pub(super) fn select<'a>(value: &Workflow, mut candidates: Vec<&'a Task>) -> Option<&'a Task> {
    let slots = value.remaining_slots();
    if slots == 0 || candidates.is_empty() {
        return None;
    }
    if let Some(control) = candidates
        .iter()
        .find(|t| matches!(t.phase.as_str(), "plan" | "coordinate" | "deliver"))
    {
        return Some(*control);
    }
    if candidates.len() == 1 {
        return Some(candidates[0]);
    }

    // Prefer the last missing input of a pending task, preserving the plan's
    // order on ties. Only rank the ready set, never remove a dependency.
    let tasks = &value.spec.team.tasks;
    let completed: HashSet<_> = tasks
        .iter()
        .filter(|t| t.status == "completed")
        .map(|t| t.id.as_str())
        .collect();
    let mut unlocks = HashMap::new();
    for task in tasks.iter().filter(|t| t.status == "pending") {
        let mut missing = task
            .depends_on
            .iter()
            .filter(|id| !completed.contains(id.as_str()));
        if let (Some(input), None) = (missing.next(), missing.next()) {
            *unlocks.entry(input.as_str()).or_insert(0usize) += 1;
        }
    }
    candidates.sort_by_key(|t| Reverse(unlocks.get(t.id.as_str()).copied().unwrap_or(0)));
    if slots == 1 || value.collaboration.is_some() || candidates.iter().all(|t| t.access == "read")
    {
        // Only a shared role can conflict here. Any first choice leaves the
        // same number of other roles available.
        return Some(candidates[0]);
    }

    Some(choose_for_shared_scope(&candidates, slots))
}

// Compare a greedy group in priority order with one that takes the
// least conflicting tasks first. Keep the priority group on ties. This
// bounds selection to quadratic work rather than enumerating subsets.
fn choose_for_shared_scope<'a>(candidates: &[&'a Task], slots: usize) -> &'a Task {
    let n = candidates.len();
    let scopes = candidates
        .iter()
        .copied()
        .map(Scope::new)
        .collect::<Vec<_>>();
    let mut conflicts = vec![Vec::new(); n];
    let mut blocked = vec![false; n];
    let mut priority_width = 0;
    // Scoped comparisons run inside the dispatch transaction. If a large
    // imported plan exhausts this budget, skip the ranking optimisation.
    // The host still checks every active conflict on each reservation.
    let mut budget = 1_048_576usize;
    for i in 0..n {
        if !blocked[i] {
            priority_width += 1;
            if priority_width == slots {
                return candidates[0];
            }
        }
        let a = candidates[i];
        for j in i + 1..n {
            let b = candidates[j];
            if a.role_id != b.role_id && (a.access == "write" || b.access == "write") {
                let Some(left) = budget.checked_sub(a.paths.len() + b.paths.len()) else {
                    return candidates[0];
                };
                budget = left;
            }
            if scopes[i].conflicts(&scopes[j]) {
                conflicts[i].push(j);
                conflicts[j].push(i);
                if !blocked[i] {
                    blocked[j] = true;
                }
            }
        }
        // No competing role needs the first task's scope. Starting it now
        // cannot reduce width, so skip the rest of the graph.
        if i == 0
            && conflicts[i]
                .iter()
                .all(|&j| candidates[j].role_id == a.role_id)
        {
            return a;
        }
    }
    let mut order = (0..n).collect::<Vec<_>>();
    order.sort_by_key(|&i| conflicts[i].len());
    blocked.fill(false);
    let mut first = n;
    let mut width = 0;
    for i in order {
        if blocked[i] {
            continue;
        }
        first = first.min(i);
        width += 1;
        if width == slots {
            break;
        }
        for &j in &conflicts[i] {
            blocked[j] = true;
        }
    }
    candidates[if width > priority_width { first } else { 0 }]
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::host_team::{
        empty_attempt,
        tests::{spec, task},
        Concurrency,
    };
    use serde_json::json;

    fn workflow() -> Workflow {
        serde_json::from_value(json!({
            "spec": spec(), "revision": 0, "active": [], "outcomes": [],
            "guidance": [], "stalled": 0, "cleared": false
        }))
        .unwrap()
    }

    fn custom(limit: usize) -> Workflow {
        let mut value = workflow();
        value.spec.team.concurrency = Concurrency::Custom { limit };
        value
    }

    // Match the actor's dispatch loop: each successful reservation makes
    // its scope and role unavailable before the next selection.
    fn reserve(value: &mut Workflow, tasks: &[Task]) -> Vec<String> {
        let mut ready = tasks.iter().collect::<Vec<_>>();
        let mut reserved = vec![];
        while let Some(next) = select(value, ready.clone()) {
            reserved.push(next.id.clone());
            value.active.push(empty_attempt());
            let running = Running {
                scopes: vec![Scope::new(next)],
                isolated: value.collaboration.is_some(),
            };
            ready.retain(|other| running.blocker(other).is_none());
        }
        reserved
    }

    fn writers(count: usize) -> Vec<Task> {
        (0..count)
            .map(|i| {
                task(
                    &format!("n{i}"),
                    &format!("role{i}"),
                    "write",
                    &[&format!("src/{i}")],
                    &[],
                )
            })
            .collect()
    }

    #[test]
    fn scoped_locks_compare_whole_normalised_roots_in_both_directions() {
        for (left, right, overlap) in [
            ("src/ui", "src/ui-kit", false),
            ("src/UI", "./src//ui", true),
            (r"src\ui\.\icons", "SRC/ui", true),
            ("src/*/tests", "src/lib", true),
            ("src/ui*.ts", "src/ui2.ts", true),
            ("src/ui?.ts", "src/api.ts", false),
            ("src/ui[12].ts", "src/ui1.ts", true),
            ("src/ui{1,2}.ts", "src/ui2.ts", true),
            ("src/parts/[abc]", "src/parts/b", true),
            ("src/{lib,ui}", "srcOther", false),
            ("docs/?", "docs/intro", true),
            ("*.ts", "README.md", true),
            (".", "README.md", true),
            ("文档/说明", "文档/说明书", false),
        ] {
            // Unordered arrays force traversal past unrelated entries.
            let a = task("a", "one", "write", &["z", left, "b"], &[]);
            let b = task("b", "two", "read", &["y", right, "a"], &[]);
            assert_eq!(conflict(&a, &b), overlap, "{left} vs {right}");
            assert_eq!(conflict(&b, &a), overlap, "{right} vs {left}");
        }
    }

    #[test]
    fn metadata_only_phases_still_respect_roles_and_reviewers_need_stable_files() {
        let writer = task("a", "one", "write", &[], &[]);
        let mut reader = task("b", "two", "read", &["docs"], &[]);
        for phase in ["plan", "coordinate"] {
            reader.phase = phase.into();
            assert!(!conflict(&writer, &reader));
        }
        reader.role_id = writer.role_id.clone();
        assert!(conflict(&writer, &reader));
        reader.role_id = "two".into();
        reader.phase = "review".into();
        assert!(conflict(&writer, &reader));
    }

    #[test]
    fn full_size_path_lists_still_allow_all_independent_writers() {
        let mut tasks = writers(20);
        for t in &mut tasks {
            t.paths = (0..128).map(|i| format!("src/{}/{i}", t.id)).collect();
        }
        tasks.insert(0, task("wide", "owner", "write", &["src"], &[]));
        assert_eq!(reserve(&mut workflow(), &tasks).len(), 20);
    }

    #[test]
    fn every_independent_role_can_start_despite_an_earlier_broad_writer() {
        for count in [4, 6, 10, 20] {
            let mut tasks = writers(count);
            let expected = tasks.iter().map(|t| t.id.clone()).collect::<Vec<_>>();
            tasks.insert(0, task("wide", "wide-role", "write", &["src"], &[]));
            assert_eq!(reserve(&mut workflow(), &tasks), expected);
        }
    }

    #[test]
    fn custom_capacity_counts_active_work_and_prefers_plan_order_on_tied_width() {
        let wide = task("wide", "role0", "write", &["src"], &[]);
        let a = task("a", "role1", "write", &["src/a"], &[]);
        let b = task("b", "role2", "write", &["src/b"], &[]);
        let docs = task("docs", "role3", "write", &["docs"], &[]);
        let ready = vec![&wide, &a, &b, &docs];
        let mut value = custom(3);
        assert_eq!(select(&value, ready.clone()).unwrap().id, "a");
        value.active.push(empty_attempt());
        assert_eq!(select(&value, ready.clone()).unwrap().id, "wide");
        assert_eq!(select(&value, vec![&wide, &a, &b]).unwrap().id, "a");
        value.active.push(empty_attempt());
        assert_eq!(select(&value, ready.clone()).unwrap().id, "wide");
        value.active.push(empty_attempt());
        assert!(select(&value, ready).is_none());
        assert_eq!(reserve(&mut custom(6), &writers(20)).len(), 6);
    }

    #[test]
    fn shared_reads_can_all_start_while_an_unscoped_writer_waits() {
        let mut tasks = vec![task("exclusive", "owner", "write", &[], &[])];
        for i in 0..10 {
            tasks.push(task(
                &format!("read{i}"),
                &format!("reader{i}"),
                "read",
                &["docs"],
                &[],
            ));
        }
        let batch = reserve(&mut workflow(), &tasks);
        assert_eq!(batch.len(), 10);
        assert!(!batch.iter().any(|id| id == "exclusive"));
    }

    #[test]
    fn isolated_writers_share_paths_but_not_the_same_role() {
        let mut tasks = writers(6);
        for task in &mut tasks {
            task.paths = vec!["shared".into()];
        }
        tasks.push(task("duplicate", "role1", "write", &["other"], &[]));
        let mut value = workflow();
        value.collaboration = Some(Default::default());
        assert_eq!(
            reserve(&mut value, &tasks),
            ["n0", "n1", "n2", "n3", "n4", "n5"]
        );
    }

    #[test]
    fn a_shared_role_does_not_count_as_two_parallel_workers() {
        let value = workflow();
        let wide = task("wide", "role1", "write", &["src"], &[]);
        let docs = task("docs", "role1", "write", &["docs"], &[]);
        let code = task("code", "role2", "write", &["src/a"], &[]);
        assert_eq!(
            select(&value, vec![&wide, &docs, &code]).unwrap().id,
            "docs"
        );
    }

    #[test]
    fn controls_then_unblocked_consumers_then_stable_plan_order() {
        let mut value = workflow();
        let a = task("a", "role1", "read", &[], &[]);
        let b = task("b", "role2", "read", &[], &[]);
        let mut control = task("manage", "role0", "read", &[], &[]);
        control.phase = "coordinate".into();
        assert_eq!(select(&value, vec![&a, &b]).unwrap().id, "a");
        value
            .spec
            .team
            .tasks
            .push(task("consumer", "role3", "read", &[], &["b"]));
        assert_eq!(select(&value, vec![&a, &b]).unwrap().id, "b");
        assert_eq!(select(&value, vec![&a, &b, &control]).unwrap().id, "manage");
    }
}
