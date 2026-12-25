//! Team authority: members report, the manager assigns, an independent member
//! reviews, and the manager delivers. Human decisions are durable and explicit.
use super::*;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogRole {
    pub id: String,
    pub name: String,
    pub identity: String,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Policy {
    pub catalog: Vec<CatalogRole>,
    pub reviewer_id: String,
    pub reason: String,
    #[serde(default)]
    pub expected_kind: Option<String>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoleDraft {
    pub name: String,
    pub identity: String,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Interaction {
    #[serde(default)]
    pub id: String,
    pub kind: String,
    pub question: String,
    #[serde(default)]
    pub options: Vec<String>,
    #[serde(default)]
    pub role_ids: Vec<String>,
    #[serde(default)]
    pub draft: Option<RoleDraft>,
    #[serde(default)]
    pub requested_by: String,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Artifact {
    pub path: String,
    pub title: String,
    #[serde(default)]
    pub summary: String,
    #[serde(default)]
    pub task_id: String,
    #[serde(default)]
    pub role_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub working_directory: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attempt_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub manifest_id: Option<String>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct State {
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub complexity: Option<String>,
    /// Public working orientation, subordinate to the objective and guidance.
    #[serde(default)]
    pub brief: String,
    pub reviewer_id: String,
    pub reason: String,
    pub proposals: Vec<Value>,
    pub coordinated_through: Option<String>,
    pub interaction: Option<Interaction>,
    pub artifacts: Vec<Artifact>,
    #[serde(default)]
    pub final_artifacts: Vec<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Plan {
    kind: String,
    #[serde(default)]
    complexity: Option<String>,
    #[serde(default)]
    brief: String,
    manager_id: String,
    reviewer_id: String,
    reason: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Report {
    #[serde(default)]
    interaction: Option<Interaction>,
    #[serde(default)]
    artifacts: Vec<Artifact>,
    #[serde(default)]
    workflow: Option<Plan>,
    #[serde(default)]
    brief: Option<String>,
}

pub fn initialize(policy: &Policy, spec: &Spec) -> Result<State, String> {
    if policy.catalog.len() > 256
        || policy.reason.chars().count() > 1000
        || policy.expected_kind.as_ref().is_some_and(|kind| {
            !["general", "presentation", "development"].contains(&kind.as_str())
        })
        || !policy.reviewer_id.is_empty()
            && (!spec.members.iter().any(|m| m.id == policy.reviewer_id)
                || policy.reviewer_id == spec.team.coordinator_id && spec.members.len() > 1)
        || policy.catalog.iter().any(|r| {
            r.id.is_empty() || r.name.is_empty() || r.name.len() > 200 || r.identity.len() > 16000
        })
        || policy
            .catalog
            .iter()
            .map(|r| &r.id)
            .collect::<HashSet<_>>()
            .len()
            != policy.catalog.len()
    {
        return Err("团队管理者、独立复核者或可用角色目录无效".into());
    }
    Ok(State {
        kind: "general".into(),
        complexity: None,
        brief: String::new(),
        reviewer_id: policy.reviewer_id.clone(),
        reason: policy.reason.clone(),
        proposals: vec![],
        coordinated_through: None,
        interaction: None,
        artifacts: vec![],
        final_artifacts: vec![],
    })
}
pub fn asks_for_teamwork(text: &str) -> bool {
    static DIRECT: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    if DIRECT.get_or_init(||regex::Regex::new(r"直接(?:回答|回复)|仅(?:由|让).{0,10}(?:回答|回复)|不要.{0,8}(?:其他角色|其他成员)").unwrap()).is_match(text){return false;}
    static PATTERN: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    PATTERN.get_or_init(||regex::Regex::new(r"(?:组织|带领|协调|安排|分配).{0,16}(?:团队|成员|大家|角色|分工)|(?:团队|大家|各位|所有成员).{0,10}(?:协作|一起|共同).{0,8}(?:完成|执行|开发|制作)|(?:团队|各位|所有成员).{0,6}(?:参与执行|进行分工)|(?:一起|协作).{0,10}(?:完成|执行|开发|制作)").unwrap()).is_match(text)
}
pub(super) fn work_snapshot(value: &Workflow) -> String {
    fingerprint(&json!(value
        .spec
        .team
        .tasks
        .iter()
        .filter(|t| t.phase == "work" && t.status != "superseded")
        .map(|t| (&t.id, &t.status))
        .collect::<Vec<_>>()))
}

fn simple_text_ready(value: &Workflow, g: &State, current: &[&Task]) -> bool {
    let [task] = current else {
        return false;
    };
    // Review can receive a complete text result directly. Keep the manager
    // involved for plans that need to combine outputs or make a new decision.
    g.kind == "general"
        && g.complexity.as_deref() == Some("simple")
        && task.status == "completed"
        && task.access == "read"
        && task.depends_on.is_empty()
        && (value.spec.members.len() == 1 || task.role_id != g.reviewer_id)
        && !g.artifacts.iter().any(|a| a.task_id == task.id)
        && !value.collaboration.as_ref().is_some_and(|c| {
            c.remote_executions
                .iter()
                .any(|r| r.local_task_id == task.id)
        })
        && !value.requirements.is_empty()
        && value
            .requirements
            .iter()
            .all(|r| r.task_ids.as_slice() == [task.id.as_str()])
        && value
            .outcomes
            .iter()
            .rev()
            .find(|o| o.task_id == task.id)
            .is_some_and(|o| o.succeeded && !o.checkpoint && !visible(&o.text).trim().is_empty())
}

pub fn next_phase(value: &Workflow) -> &'static str {
    let Some(g) = &value.governance else {
        return "review";
    };
    if value
        .last_review
        .as_ref()
        .is_some_and(|r| r.verdict == "pass" && r.snapshot == review::snapshot(value))
    {
        return "deliver";
    }
    if !g.proposals.is_empty() {
        return "coordinate";
    }
    // A staged investigation may still need another round of coordination.
    let ready_for_review = if value.spec.team.selection_mode.as_deref() == Some("auto") {
        let current: Vec<_> = value.spec.team.tasks.iter().rev().take_while(|t| t.phase != "plan")
            .filter(|t| t.phase == "work").collect();
        let mut writes = current.iter().filter(|t| t.status == "completed" && t.access == "write").peekable();
        let file_delivery = writes.peek().is_some()
            && writes.all(|t| g.artifacts.iter().any(|a| a.task_id == t.id)
                || value.collaboration.as_ref().is_some_and(|c| c.manifests.iter().any(|m| {
                    m.task_id == t.id && m.succeeded && !m.checkpoint && !m.files.is_empty()
                })));
        file_delivery || simple_text_ready(value, g, &current)
    } else {
        false
    };
    if ready_for_review || value.progress.extensions >= progress::MAX_EXTENSIONS
        || value.last_review.is_some()
        || g.coordinated_through.as_deref() == Some(&work_snapshot(value))
    {
        "review"
    } else {
        "coordinate"
    }
}

// Repair work starts from the combination actually reviewed. In isolated Git
// workcopies, handoff_from alone does not transfer any files. Only depend on
// already completed work, never on sibling fixes or a management task.
fn bind_repairs(value: &Workflow, tasks: &mut [Task]) {
    let inputs: Vec<_> = value.spec.team.tasks.iter()
        .filter(|t| t.phase == "work" && t.status == "completed")
        .map(|t| &t.id).collect();
    for task in tasks {
        for id in &inputs {
            if !task.depends_on.contains(id) {
                task.depends_on.push((*id).clone());
            }
        }
    }
}

fn report(text: &str, registered: &[Artifact]) -> Result<Report, String> {
    let mut raw = control_block(text)?;
    // A reviewer may reference an existing file by path. Restore only its
    // display title, never a path, version, manifest or acceptance evidence.
    if let Some(items) = raw.get_mut("artifacts").and_then(Value::as_array_mut) {
        for item in items {
            if item.get("title").is_none() {
                if let Some(known) = registered.iter().rev().find(|a| item["path"] == a.path) {
                    item["title"] = json!(known.title);
                }
            }
        }
    }
    serde_json::from_value(raw).map_err(|_| {
        "团队交接字段无效，artifacts 每项需包含 path、title 的对象，无新增文件时可用空数组".into()
    })
}
fn validate_interaction(
    value: &Workflow,
    mut request: Interaction,
    role: &str,
) -> Result<Interaction, String> {
    if request.question.trim().is_empty()
        || request.question.chars().count() > 3000
        || request.options.len() > 8
        || request
            .options
            .iter()
            .any(|s| s.trim().is_empty() || s.chars().count() > 300)
        || !["question", "add_role", "create_role"].contains(&request.kind.as_str())
    {
        return Err("用户确认请求不完整".into());
    }
    if request.kind == "add_role" && value.spec.team.selection_mode.as_deref() == Some("auto") {
        return Err("角色模式直接通过 tasks 向可用目录派工，无需用户确认已有角色加入；请改为具体任务分配".into());
    }
    let catalog = &value
        .spec
        .governance
        .as_ref()
        .ok_or("缺少角色目录")?
        .catalog;
    if request.kind == "add_role"
        && (request.role_ids.is_empty()
            || request.role_ids.len() > 8
            || request.role_ids.iter().any(|id| {
                !catalog.iter().any(|r| r.id == *id)
                    || value.spec.members.iter().any(|m| m.id == *id)
            }))
    {
        return Err("只能请求加入目录中尚未入群的角色".into());
    }
    if request.kind == "create_role"
        && request.draft.as_ref().is_none_or(|r| {
            r.name.trim().is_empty()
                || r.name.chars().count() > 80
                || r.identity.trim().is_empty()
                || r.identity.chars().count() > 4000
        })
    {
        return Err("新角色需要完整的名称、身份与能力定义".into());
    }
    request.id = uuid::Uuid::new_v4().to_string();
    request.requested_by = role.to_owned();
    Ok(request)
}
fn artifacts(
    value: &Workflow,
    task: &Task,
    proposed: Vec<Artifact>,
) -> Result<Vec<Artifact>, String> {
    if proposed.len() > 32 {
        return Err("单次产物过多，请提供汇总索引".into());
    }
    let root = std::path::Path::new(collaboration::task_root(value, task))
        .canonicalize()
        .map_err(|_| "项目目录不可访问")?;
    let mut out = vec![];
    for mut a in proposed {
        let requested_manifest=a.manifest_id.take();
        a.working_directory=None;a.attempt_id=None;a.version=None;
        let path = std::path::Path::new(&a.path);
        if a.path.len() > 500
            || a.title.trim().is_empty()
            || a.title.chars().count() > 200
            || a.summary.chars().count() > 1500
            || path.is_absolute()
            || a.path.contains('\\')
            || path
                .components()
                .any(|p| !matches!(p, std::path::Component::Normal(_)))
        {
            return Err("产物需要项目内真实文件及简短标题".into());
        }
        // A delegated task can publish a verified imported deliverable even
        // though its original local execution directory has no remote files.
        // Never resolve that path against sourceRoot or invent a local file.
        let own_changed=value.collaboration.as_ref().and_then(|c|c.attempts.iter().rev().find(|e|e.task_id==task.id)
            .and_then(|e|c.manifests.iter().find(|m|m.attempt_id==e.attempt_id)))
            .is_some_and(|m|m.files.iter().any(|f|f.path==a.path));
        if !own_changed {
            let imported=value.collaboration.as_ref().map(|c|c.imports.iter().filter(|i|i.task_id==task.id&&i.manifest.succeeded&&!i.manifest.checkpoint
                && requested_manifest.as_ref().is_none_or(|wanted|*wanted==i.manifest.id)
                && i.manifest.files.iter().any(|f|f.path==a.path&&f.object_id.is_some()&&matches!(f.mode.as_deref(),Some("100644"|"100755"))))
                .collect::<Vec<_>>()).unwrap_or_default();
            if imported.len()>1 && imported.iter().any(|i|i.manifest.commit!=imported[0].manifest.commit) {
                return Err(format!("产物 {} 存在多个远端版本，请提供准确 manifestId 后再登记",a.path));
            }
            if let Some(imported)=imported.first() {
                a.task_id=task.id.clone();a.role_id=task.role_id.clone();
                a.working_directory=Some(imported.working_directory.clone());
                a.attempt_id=Some(imported.source.attempt_id.clone());
                a.version=Some(imported.manifest.commit.clone());a.manifest_id=Some(imported.manifest.id.clone());
                out.push(a);continue;
            }
        }
        let full = root
            .join(path)
            .canonicalize()
            .map_err(|_| format!("声明的产物不存在：{}", a.path))?;
        if !full.starts_with(&root) || !full.is_file() {
            return Err("产物不属于当前项目文件".into());
        }
        a.task_id = task.id.clone();
        a.role_id = task.role_id.clone();
        if let Some(target) = value.collaboration.as_ref().and_then(|c| c.attempts.iter().rev().find(|a|a.task_id==task.id)) {
            if target.workcopy_id.starts_with("source-readonly-") {
                a.working_directory=Some(target.working_directory.clone());a.attempt_id=Some(target.attempt_id.clone());a.version=None;a.manifest_id=None;
                out.push(a);continue;
            }
            a.working_directory=Some(target.working_directory.clone());
            a.attempt_id=Some(target.attempt_id.clone());
            a.version=value.collaboration.as_ref().and_then(|c|c.manifests.iter().find(|m|m.attempt_id==target.attempt_id)).map(|m|m.commit.clone());
            a.manifest_id=value.collaboration.as_ref().and_then(|c|c.manifests.iter().find(|m|m.attempt_id==target.attempt_id)).map(|m|m.id.clone());
            if let Some(version)=&a.version {
                let entry=super::workcopy::git(std::path::Path::new(&target.working_directory),&["--literal-pathspecs","ls-tree",version,"--",&a.path])?;
                if !entry.starts_with("100644 blob ")&&!entry.starts_with("100755 blob ") {
                    return Err(format!("产物 {} 未包含在本次不可变文件快照中，请检查忽略规则或输出位置",a.path));
                }
            } else {
                return Err("执行尚未形成可核验的不可变成果快照".into());
            }
        }
        if requested_manifest.is_some()&&requested_manifest!=a.manifest_id {
            return Err("声明的成果版本不属于该任务的实际输出".into());
        }
        out.push(a);
    }
    Ok(out)
}
fn add_artifacts(value: &mut Workflow, incoming: Vec<Artifact>) {
    let g = value.governance.as_mut().unwrap();
    for a in incoming {
        g.artifacts
            .retain(|old| old.path != a.path || old.role_id != a.role_id);
        g.artifacts.push(a);
    }
    // Bound public projection independently of the transcript/source files.
    if g.artifacts.len() > 256 {
        g.artifacts.drain(..g.artifacts.len() - 256);
    }
}
fn predecessor(tasks: &[Task], task: &Task, target: &str) -> bool {
    let mut stack = task.depends_on.clone();
    let mut seen = HashSet::new();
    while let Some(id) = stack.pop() {
        if !seen.insert(id.clone()) {
            continue;
        }
        if id == target {
            return true;
        }
        if let Some(t) = tasks.iter().find(|t| t.id == id) {
            stack.extend(t.depends_on.clone());
        }
    }
    false
}
// Detect a pre-booked author → final reviewer → same author rewrite.
// Specialist tests, design feedback and separate outputs remain schedulable.
// A real review failure goes through the receipt and manager instead.
fn validate_review_boundaries(tasks: &[Task], reviewer: &str) -> Result<(), String> {
    for gate in tasks.iter().filter(|t| {
        t.role_id == reviewer && t.access == "read"
            && !matches!(t.stage.as_str(), "technical_review" | "testing" | "visual_review" | "validation" | "code_review")
    }) {
        for writer in tasks.iter().filter(|t| t.access == "write" && predecessor(tasks, gate, &t.id)) {
            if tasks.iter().any(|later| {
                later.access == "write" && later.role_id == writer.role_id
                    && later.paths.iter().any(|path| writer.paths.contains(path))
                    && predecessor(tasks, later, &gate.id)
            }) {
                return Err(format!("不要预排复核返工循环。保留 {} 的首版交付和其他独立分支，移除 {} 及预排的修复、复查。由宿主自动调度最终复核，收到真实未通过项后才安排返工。", writer.id, gate.id));
            }
        }
    }
    Ok(())
}

fn validate_pipeline(value: &Workflow, tasks: &[Task], p: &Plan) -> Result<(), String> {
    if p.complexity.as_deref().is_some_and(|level| !["simple", "standard", "complex"].contains(&level))
        || p.brief.chars().count() > 3000
        || p.reason.chars().count() > 2000
    {
        return Err("复杂度应为 simple/standard/complex，全局简报不超过 3000 字，选人依据不超过 2000 字".into());
    }
    if let Some(expected) = value
        .spec
        .governance
        .as_ref()
        .and_then(|p| p.expected_kind.as_deref())
        .filter(|k| *k != "general")
    {
        if p.kind != expected && value.spec.team.selection_mode.as_deref() != Some("auto") {
            return Err(format!(
                "本次明确请求 {expected}，不能改用简化流程跳过必要分工"
            ));
        }
    }
    if !["general", "presentation", "development"].contains(&p.kind.as_str())
        || p.reason.trim().is_empty()
        || !value.spec.members.iter().any(|m| m.id == p.manager_id)
        || p.manager_id == p.reviewer_id && !(value.spec.members.len() == 1 && (p.kind == "general" || value.spec.team.selection_mode.as_deref() == Some("auto")))
        || !value.spec.members.iter().any(|m| m.id == p.reviewer_id)
    {
        return Err(if value.spec.team.selection_mode.as_deref() == Some("auto") {
            "请从可用角色目录选择管理者和不同的复核者；仅一个可用角色时允许同一角色明确自查"
        } else {
            "需要从团队成员中推选管理者和不同的独立复核者；缺少角色时请申请加入"
        }.into());
    }
    if value.spec.team.selection_mode.as_deref() == Some("auto") {
        if p.complexity.is_none() || p.brief.trim().is_empty() {
            return Err("角色模式规划需要 complexity 复杂度评估和 brief 全局工作简报，再按匹配能力分派任务".into());
        }
        if value.spec.members.len() > 1 && tasks.iter().any(|t| t.role_id == p.reviewer_id && t.access == "write") {
            return Err("独立复核者不能同时承担本轮写入任务，请选择其他可用角色复核".into());
        }
        if value.spec.members.len() > 1 {
            validate_review_boundaries(tasks, &p.reviewer_id)?;
        }
        return Ok(());
    }
    let required: &[&str] = match p.kind.as_str() {
        "presentation" => &["research", "design", "integration", "validation"],
        "development" => &[
            "requirements",
            "design",
            "architecture",
            "technical_review",
            "implementation",
            "testing",
            "code_review",
            "documentation",
        ],
        _ => &[],
    };
    if required
        .iter()
        .any(|stage| !tasks.iter().any(|t| super::visual::stage_is(t, stage)))
    {
        return Err(format!("流程缺少必要分工：{}", required.join("、")));
    }
    if !(value.spec.members.len() == 1 && p.kind == "general") && tasks.iter().any(|t| {
        t.role_id == p.reviewer_id && ["implementation", "ui_implementation", "integration"].contains(&t.stage.as_str())
    }) {
        return Err("独立复核者不能同时承担本次实现或产物整合".into());
    }
    let gates: &[(&str, &[&str])] = match p.kind.as_str() {
        "presentation" => &[
            ("integration", &["research", "design"]),
            ("validation", &["integration"]),
        ],
        "development" => &[
            ("design", &["requirements"]),
            ("architecture", &["requirements"]),
            ("technical_review", &["design", "architecture"]),
            ("implementation", &["technical_review"]),
            ("testing", &["implementation"]),
            ("code_review", &["implementation"]),
            ("documentation", &["testing", "code_review"]),
        ],
        _ => &[],
    };
    for (stage, dependencies) in gates {
        for t in tasks.iter().filter(|t| super::visual::stage_is(t, stage)) {
            for dependency in *dependencies {
                for prior in tasks.iter().filter(|p| super::visual::stage_is(p, dependency)) {
                    if !predecessor(tasks, t, &prior.id) {
                        return Err(format!("{} 必须在全部 {} 交付之后执行", stage, dependency));
                    }
                }
            }
        }
    }
    if p.kind == "development" {
        let technical: HashSet<_> = tasks
            .iter()
            .filter(|t| t.stage == "technical_review")
            .map(|t| &t.role_id)
            .collect();
        if technical.len() < 2
            || tasks
                .iter()
                .filter(|t| ["architecture", "implementation", "ui_implementation"].contains(&t.stage.as_str()))
                .any(|t| !technical.contains(&t.role_id))
        {
            return Err("技术评审需要架构与开发角色共同参与，并在全部意见汇总后开始开发".into());
        }
    }
    // Testing/review must actually be assigned to another role than the author.
    for t in tasks
        .iter()
        .filter(|t| ["testing", "code_review", "validation"].contains(&t.stage.as_str()))
    {
        let authors: Vec<_> = tasks
            .iter()
            .filter(|w| ["implementation", "ui_implementation", "integration"].contains(&w.stage.as_str()))
            .collect();
        if authors.iter().any(|a| a.role_id == t.role_id) {
            return Err("测试与审核角色应独立于实现或整合角色，缺少成员时请先申请补充".into());
        }
    }
    Ok(())
}
pub fn finish(value: &mut Workflow, task: &Task, text: &str, active: bool) -> Result<(), String> {
    if ["review","deliver"].contains(&task.phase.as_str()) {
        if let Some(blocker)=collaboration::remote_blocker(value) {return Err(blocker);}
    }
    // A member's prose is a valid report. It cannot allocate work or declare
    // the whole team done, even if its model emits an unsolicited directive.
    let r = if task.phase == "work" && !text.contains("<lumo-team>") {
        Report {
            interaction: None,
            artifacts: vec![],
            workflow: None,
            brief: None,
        }
    } else {
        let registered = if task.phase == "review" {
            value.governance.as_ref().unwrap().artifacts.as_slice()
        } else {
            &[]
        };
        report(text, registered)?
    };
    if r.brief.as_ref().is_some_and(|brief| brief.trim().is_empty() || brief.chars().count() > 3000) {
        return Err("全局简报需要非空内容且不超过 3000 字".into());
    }
    let produced = artifacts(value, task, r.artifacts)?;
    if task.phase == "work" {
        if let Ok((state, tasks, reason, _, _)) = directive(text, value) {
            let proposals = &mut value.governance.as_mut().unwrap().proposals;
            if !tasks.is_empty() {
                proposals.push(json!({"from":task.role_id,"taskId":task.id,"suggestedTasks":tasks}));
            }
            if state == "waiting" && r.interaction.is_none() {
                let issue = reason
                    .filter(|reason| !reason.trim().is_empty())
                    .unwrap_or_else(|| "成员报告需要等待，请核对交付并明确阻塞原因".into());
                proposals.push(json!({"from":task.role_id,"taskId":task.id,"issue":issue}));
            }
        }
        if let Some(request) = r.interaction {
            let request = validate_interaction(value, request, &task.role_id)?;
            value
                .governance
                .as_mut()
                .unwrap()
                .proposals
                .push(json!({"from":task.role_id,"interaction":request}));
        }
        add_artifacts(value, produced);
        return Ok(());
    }
    if let Some(request) = r.interaction {
        if task.phase == "deliver" {
            return Err("最终交付阶段不能跳过验收后再更改需求；请先说明需要重新规划".into());
        }
        let request = validate_interaction(value, request, &task.role_id)?;
        if active {
            value.spec.team.status = "waiting".into();
            value.spec.team.detail = Some(request.question.clone());
            value.governance.as_mut().unwrap().interaction = Some(request);
        }
        add_artifacts(value, produced);
        return Ok(());
    }
    // A review is a receipt, not an allocation. Older reviewers also send
    // suggested tasks. Keep well-formed suggestions, but do not discard a
    // verified failure because a non-executable hint had a bad role or scope.
    let (state, mut tasks, reason, receipt, requirements) = if task.phase == "review" {
        let d: Directive = serde_json::from_value(control_block(text)?)
            .map_err(|_| "复核需提供有效的 state、tasks 和 review")?;
        if d.tasks.len() > 32 || (!d.tasks.is_empty()
            && d.review.as_ref().is_none_or(|r| r.verdict != "changes_requested"))
        {
            return Err("复核通过或阻塞时 tasks 必须为空，返工建议不能超过 32 项".into());
        }
        let suggestions = if d.tasks.is_empty() {
            vec![]
        } else {
            directive(text, value).map(|(_, tasks, ..)| tasks).unwrap_or_default()
        };
        (d.state, suggestions, d.reason.map(|s| tail(&s, 2000)), d.review, d.requirements)
    } else {
        directive(text, value)?
    };
    if state == "waiting" && task.phase != "review" {
        return Err("需要用户参与时请提供可回答的问题或明确的角色加入请求，而非只停止执行".into());
    }
    if task.phase == "plan" {
        review::validate_plan(value, &tasks, &requirements)?;
        let p = r
            .workflow
            .ok_or("规划需说明任务类型、管理者、独立复核者及推选依据")?;
        validate_pipeline(value, &tasks, &p)?;
        super::visual::validate(value, &tasks)?;
        value.spec.team.coordinator_id = p.manager_id;
        let g = value.governance.as_mut().unwrap();
        g.kind = p.kind;
        g.complexity = p.complexity;
        g.brief = p.brief;
        g.reviewer_id = p.reviewer_id;
        g.reason = p.reason;
        value.requirements = requirements;
        value.last_review = None;
        if active {
            value.spec.team.detail = None;
        }
    } else if task.phase == "review" {
        review::validate(value, task, &state, &tasks, receipt.as_ref())?;
        let r = receipt.as_ref().unwrap();
        if active {
            value.spec.team.detail = None;
        }
        if r.verdict == "blocked" {
            let detail = reason.filter(|s| !s.trim().is_empty())
                .ok_or("外部阻塞需要说明具体原因和解除条件")?;
            if active {
                value.spec.team.status = "waiting".into();
                value.spec.team.detail = Some(detail);
            }
        } else if r.verdict == "changes_requested" {
            let stop = value.review_stop(r);
            // At the limit preserve the repair request for explicit resume,
            // without scheduling anything while the team is waiting.
            value.governance.as_mut().unwrap().proposals.push(
                json!({"from":task.role_id,"review":r,"suggestedTasks":tasks})
            );
            if let Some(stop) = stop {
                if active {
                    value.spec.team.status = "waiting".into();
                    value.spec.team.detail = Some(format!("{stop}。已保留失败证据与成果，请检查后继续或补充要求"));
                }
            } else {
                value.rework_rounds += 1;
            }
            tasks.clear();
        }
        value.last_review = receipt;
    } else if task.phase == "coordinate" {
        let g = value.governance.as_ref().unwrap();
        let repairing = g.proposals.iter().any(|p| p["review"]["verdict"] == "changes_requested");
        if value.spec.members.len() > 1 && tasks.iter().any(|t| t.role_id == g.reviewer_id && t.access == "write") {
            return Err("独立复核者不能承担增派或返工写入，请指派原作者或其他执行者".into());
        }
        if value.spec.members.len() > 1 {
            validate_review_boundaries(&tasks, &g.reviewer_id)?;
        }
        if repairing {
            if tasks.is_empty() {
                return Err("复核尚未通过，管理者需要安排具体返工任务".into());
            }
            bind_repairs(value, &mut tasks);
        }
        super::visual::validate(value, &tasks)?;
        if !repairing && !tasks.is_empty() {
            if value.progress.extensions >= progress::MAX_EXTENSIONS {
                if active {
                    value.spec.team.status = "waiting".into();
                    value.spec.team.detail = Some(format!(
                        "已追加 {} 批分工，仍有成员报告新缺口。保留待处理建议及成果，请检查后继续",
                        progress::MAX_EXTENSIONS
                    ));
                }
                return Ok(());
            }
            value.progress.extensions += 1;
        }
        let through = if tasks.is_empty() {
            Some(work_snapshot(value))
        } else {
            None
        };
        let g = value.governance.as_mut().unwrap();
        if !repairing {
            // The plan is the baseline. Coordination can add execution facts,
            // never silently replace agreed scope or acceptance criteria.
            if let Some(note) = r.brief.filter(|b| !g.brief.contains(b.trim())) {
                let addition = format!("\n执行补充（不改变原始约定）：{}", note.trim());
                let room = 3000usize.saturating_sub(g.brief.chars().count());
                if addition.chars().count() <= room {
                    g.brief.push_str(&addition);
                }
            }
        }
        g.proposals.clear();
        g.coordinated_through = through;
        if active {
            value.spec.team.detail = None;
        }
    } else if task.phase == "deliver" {
        if !value.tasks_settled() || !value.governance.as_ref().unwrap().proposals.is_empty() {
            return Err("成员仍有未完成任务或待处理的建议，需收齐回执并处理后才能交付".into());
        }
        if visible(text).trim().is_empty() {
            return Err("请在控制块之前写出用户可见的交付结果、文件和验证依据，无需重跑验证".into());
        }
        if state != "complete"
            || !tasks.is_empty()
            || value
                .last_review
                .as_ref()
                .is_none_or(|r| r.verdict != "pass" || r.snapshot != review::snapshot(value))
        {
            return Err("必须在当前成果独立复核通过后，汇总最终结果并交付".into());
        }
        if value.governance.as_ref().unwrap().kind != "general" && produced.is_empty() {
            return Err("最终交付需要列出真实的演示文件或代码、运行部署文档等产物".into());
        }
        if value.governance.as_ref().unwrap().kind == "presentation"
            && !produced
                .iter()
                .any(|a| a.path.to_lowercase().ends_with(".pptx"))
        {
            return Err("演示文稿交付需要真实的 PPTX 文件，不能只交中间资料".into());
        }
        if value.governance.as_ref().unwrap().kind == "development"
            && (!produced.iter().any(|a| {
                ["md", "pdf", "docx", "txt"].contains(&a.path.rsplit('.').next().unwrap_or(""))
            }) || !produced.iter().any(|a| {
                !["md", "pdf", "docx", "txt", "png", "svg", "jpg"]
                    .contains(&a.path.rsplit('.').next().unwrap_or(""))
            }))
        {
            return Err("开发交付需包含实际代码和运行部署文档".into());
        }
        value.governance.as_mut().unwrap().final_artifacts =
            produced.iter().map(|a| a.path.clone()).collect();
        if active {
            value.spec.team.status = "complete".into();
            value.spec.team.detail = reason;
        }
    }
    for t in &mut tasks {
        t.handoff_from = vec![task.id.clone()];
    }
    value.spec.team.tasks.extend(tasks);
    value.stalled = 0;
    add_artifacts(value, produced);
    Ok(())
}
pub fn instructions(value: &Workflow, task: &Task, roles: &str, tasks: &str, duty: &str) -> String {
    let g = value.governance.as_ref().unwrap();
    if ["coordinate","review","deliver"].contains(&task.phase.as_str()) {
        let phase=match task.phase.as_str() {
            "coordinate"=>"只按回执处理阻碍验收的具体缺口，同批安排所有独立修正。沿用原始需求、已通过项和共同契约，拒绝纯润色、重复分析或互评建议。收到复核退回时仅分配未通过项，优先原负责人，注明对应编号、失败证据和复验方法，宿主提供被复核的组合版本，复核者不可写入。tasks 只包含尚未完成的新缺口或返工，使用新编号；不要重新列出已完成的任务，不改写 workflow 或 requirements。没有新工作时返回 state=continue、tasks=[]，宿主自动安排独立复核。需要真正修改或整合文件时另派明确的 work 任务，本轮不修改文件。",
            "review" if value.spec.members.len()==1=>"当前只有一个可用角色，本轮属于自查，必须明确说明不具备独立复核。逐项检查实际组合版本，不得将自报完成当证据。通过后由宿主安排交付，不重新规划工作流。",
            "review"=>"逐项检查当前验收。文件成果以实际组合版本为准；文本成果从成员交付结果或共享 outcome 读取，并和用户要求、原始资料独立核对。不得将成员自报完成当证据。通过后宿主安排正式交付，本轮不要重新规划工作流或重复已完成任务。",
            _=>"当前组合版本已通过复核。依据随附的复核证据与已登记产物直接交付，不重复运行已通过的检查。只汇总最终结果、实际成果、使用方法、验证证据和限制，不重新派工，不重列已完成任务，不输出 workflow、requirements 或新review。必须 state=complete 且 tasks=[]，artifacts 必须列出真实最终文件对象；没有文件的纯回答才可为空。",
        };
        let schema=match task.phase.as_str() {
            "review"=>review::prompt(value),
            "deliver"=>"先写给用户看的交付正文，列出结果、文件和验证。控制块会被隐藏，不能充当正文。正文结束后仅附一个完整控制块：<lumo-team>{\"state\":\"complete\",\"tasks\":[],\"artifacts\":[{\"path\":\"实际成果的项目内相对路径\",\"title\":\"成果标题\",\"summary\":\"用途与验证\"}]}</lumo-team>。tasks字段必须存在且为空，artifacts逐项必须为对象，绝不把完成的任务放入tasks。".into(),
            _=>"最终仅一个完整控制块：<lumo-team>{\"state\":\"continue\",\"tasks\":[],\"artifacts\":[]}</lumo-team>。确有新缺口时 tasks 才填新任务对象：{\"id\":\"全新编号\",\"roleId\":\"可用角色ID\",\"title\":\"新工作\",\"instruction\":\"输入、交付与验收\",\"dependsOn\":[],\"access\":\"read或write\",\"paths\":[]}。只能从当前目录选角色；brief 只能补充新发现的执行事实，不能覆盖已确认的约定，返工时省略。".into(),
        };
        let requirements = if task.phase == "review" {
            String::new()
        } else {
            format!("当前验收：{}\n", serde_json::to_string(&value.requirements).unwrap())
        };
        return format!("你在 Lumo 团队中执行独立上下文任务。管理者：{}；复核者：{}。\n你的阶段：{}\n{phase}\n本次要求：{}\n当前公开任务与状态：\n{tasks}\n可用角色职责摘要：\n{roles}\n{requirements}待处理建议：{}\n已登记成果：{}\n完整资料按需用team_context召回；用户最新要求优先。所有调度字段只能放在同一个<lumo-team> JSON对象中，不输出其他阶段的schema或草稿。\n{schema}",value.spec.team.coordinator_id,g.reviewer_id,task.phase,task.instruction,serde_json::to_string(&g.proposals).unwrap(),serde_json::to_string(&g.artifacts).unwrap());
    }
    if value.spec.team.selection_mode.as_deref() == Some("auto") {
        return format!(r#"你在 Lumo 角色模式中担任本轮调度，用户已授权调用以下已有角色。
可用角色目录（候选）：
{roles}
管理者：{}；独立复核者：{}；推选依据：{}
本轮分工：
{tasks}
你的阶段：plan
本次要求：{}
评估任务类型、复杂度和能力匹配，直接提交覆盖全部交付的可执行计划。用户已明确的目标、约束、验收口径写进简短 brief，作为共同基线。并行成员共用的接口、字段类型、路径和样例先在 brief 一次约定，避免各自猜测对方输出。验收项保留用户明确的字段类型和异常语义。示例占位符与明确类型不同时按明确类型写真实样例。无须另派角色重述、互评需求。除非缺少用户指定的必要契约，本轮不用工具调查文件、检查环境或实施，核查工作并入实际负责人的任务。
对于能在同一上下文中完成的简单只读回答，用 general/simple 和一个 read 任务，把查找、分析、核对和回答交给同一个角色，统筹具备所需能力时可自己承担。全部验收项关联该任务；可用角色多于一人时执行者与复核者分开。完成正文且没有待处理建议时由宿主直接安排复核。用户明确指定的分工和独立证据要求仍须纳入计划。
按最终产物反推输入和职责，每项交付只有一个写入负责人。首批一次列全可独立开工的分支和后续依赖。宿主会按可用资源和本轮设置自动安排并发，不要分批等待或为限制并发添加依赖。多份独立成果优先交给不同合适角色，各项 dependsOn 均为空，paths 精确到独立文件或目录。只给必须读取前序成果的任务填写依赖，例如整合依赖两个输入。只读检查用 read，写文件用 write，未知范围 paths=[] 在共享目录独占。确实不可分或缺合适角色时允许单人执行，不为凑数派工。若复杂任务只有一个起点，在 reason 说明真正的前置约束。
每个验收项关联实际工作，开发要有实现和自测，整合与专项验证按需要安排。宿主收齐首版后自动进行独立复核。计划只写首版交付与必要的专项测试。即使用户要求复核、发现缺陷后修正再验收，也禁止在 tasks 预排复核、返工、再复核链，只有收到真实失败回执才能派修复。多个角色时 reviewerId 与 managerId 不同，复核者不得写入；仅一人时明确自查。
简述分工，末尾只输出一个完整控制块。替换示例中的全部占位符，按交付数量扩展数组，不输出草稿。
<lumo-team>{{"state":"continue","workflow":{{"kind":"general","complexity":"standard","brief":"目标、范围、共享输入与约定","managerId":"管理者ID","reviewerId":"复核者ID","reason":"分工依据"}},"requirements":[{{"id":"r1","description":"可验证的用户诉求","taskIds":["a"]}}],"tasks":[{{"id":"a","roleId":"执行者ID","title":"交付名称","instruction":"输入、边界、产出及验证方法","stage":"execution","dependsOn":[],"access":"write","paths":["相对路径"]}}],"artifacts":[]}}</lumo-team>
kind 取 general、development（代码和运行文档）或 presentation（真实 PPTX）；complexity 取 simple、standard 或 complex。任务 id 仅用字母数字、横线及下划线。只有缺少无法自行获得的必要信息才用 state=waiting、tasks=[] 和 interaction:{{"kind":"question","question":"明确问题","options":[]}}。确无可用能力时使用 kind=create_role、question 和 draft:{{"name":"角色名称","identity":"职责与边界"}}，新建配置由用户决定。"#,value.spec.team.coordinator_id,g.reviewer_id,g.reason,task.instruction);
    }
    let catalog = "以上成员列表即当前可用目录；直接按 roleId 指派，其他角色不会自动发言。";
    let phase=match task.phase.as_str(){
        "plan"=>"你是临时统筹者。先理解原始要求；必要的偏好、范围、交付格式不清楚时向用户提问确认，不要擅自假定，也不要为了普通实现决策反复询问。按成员身份推选真正适合的管理者与不同的独立复核者；按任务需要从可用目录直接选择最少必要角色，无需用户拉群或确认已有角色加入；确实没有可用能力时再说明缺口。规划所有分工和依赖，之后成员可在不冲突的范围并发执行。先用简短可见文本说明正在核对什么、准备交给谁；及时报告真实进展。优先产出最小完整且可执行的计划，避免长篇重复解释；验收项与任务说明保持简洁。控制块只在最终答复输出一次，不在中途输出草稿。规划只使用需求和成员回执，不读取正在变更的工作区文件；必要的文件核查另派任务。",
        "coordinate"=>"你是管理者。汇总实际成员交付与建议，核对需求覆盖和待复核问题。协调期间只读取成员回执和需求/设计记录，不读取正在变更的工作区文件，也不修改项目文件；需要核对文件则另派有明确范围的复核任务。只有你可分配下一批任务或返工。若已有产物完整整合且无待解决问题，返回 continue 且 tasks=[]，宿主自动安排独立复核。",
        "review" if value.spec.members.len() == 1 => "当前只有你一个角色，本轮属于自查，不能宣称独立复核。按原始要求执行真实验证，清晰说明验证范围。",
        "review"=>"你是独立复核者。对照原始需求、当前完整清单与真实文件/测试证据复核；不能只相信自报完成。不足时提出具体返工建议，宿主交管理者安排。通过后宿主还会安排管理者正式交付，不能替代最终交付。",
        "deliver"=>"你是管理者。独立复核已通过。给用户总结完整结果、实际产物、验证和使用/运行/部署方法；列出最终 artifacts。仅此阶段才可 complete。不得把中间资料冒充用户要的 PPT 或代码交付。",
        _=>"你是被指派的团队成员，只完成本次职责、执行自测，输出简洁结果、证据和实际产物。不能自行分配其他成员或宣布全团队完成；发现问题或能力缺口向管理者提出建议，由管理者统筹。不要做别人的任务。",
    };
    format!("共享上下文按需召回：tools_search 查询 team_context；完整目标、历史、验收、产物及成员公开结果通过 team_context_search / team_context_read 读取。不要猜测节选中遗漏的证据。你正在一个由宿主调度的真实工作团队中协作。用户最新补充优先。\n成员：\n{roles}\n管理者：{}；独立复核者：{}；推选依据：{}\n本轮分工：\n{tasks}\n你的阶段：{}\n{phase}\n原有任务职责：{duty}\n本次要求：{}\n成员建议/待返工：{}\n已登记产物：{}\n可直接调度的角色目录（按职责选择，未分配不代表参与）：\n{catalog}\n协议：末尾 <lumo-team>{{\"state\":\"continue\",\"tasks\":[],\"artifacts\":[{{\"path\":\"项目内相对文件路径\",\"title\":\"产物标题\",\"summary\":\"用途与验证\"}}]}}</lumo-team>。不存在的文件不能登记。成员的 tasks 仅作为建议，不直接执行。管理者 plan 必须提供 workflow:{{\"kind\":\"presentation 或 development 或 general\",\"managerId\":\"成员ID\",\"reviewerId\":\"不同成员ID\",\"reason\":\"根据身份与能力推选的依据\"}}，requirements:[{{\"id\":\"req-1\",\"description\":\"逐项完整验收要求\",\"taskIds\":[\"实际任务ID\"]}}]，及 tasks:[{{\"id\":\"唯一ID\",\"roleId\":\"可用角色ID\",\"title\":\"任务\",\"instruction\":\"具体交付及验收\",\"stage\":\"阶段\",\"dependsOn\":[],\"access\":\"read 或 write\",\"paths\":[]}}]。\n并发规划规则：access 仅描述项目文件读写，不描述需求空间评论或 Design 插件编辑。只读分析、在需求空间撰写/评论/流转但不修改本地文件时用 read；需要输出本地架构/评审文档时用 write，并为每个角色声明互不重叠的文档或证据目录。write 配 paths=[] 表示独占整个工作区，会使其他文件任务排队，只在确实无法确定写入范围时使用。仅给实际消费该产出的任务添加 dependsOn；设计与架构、各角色技术评审、独立测试与代码审阅应尽量并行，禁止为了发言顺序建立串行依赖。需求阶段必须通过需求工具创建或更新真实文档并绑定会话，返回 requirementId、number、revision、documentRevision 以及范围、验收覆盖和未解决问题，不能只在聊天里列需求。制作 PPT 的阶段为 research（有来源的资料）、design（风格设计）、integration（真实演示文件）、validation（检查页数、布局、内容与导出）；整合依赖资料和设计，验证依赖整合。开发任务阶段为 requirements、design、architecture、technical_review、implementation、testing、code_review、documentation；设计和架构依赖需求，所有承担 architecture 或 implementation 的成员（包括界面实现成员）都必须各有自己的 technical_review 任务，评审依赖设计和架构，开发依赖全部技术评审，测试/代码审核依赖开发，运行部署文档依赖测试和审核。测试审核不能都由实现角色自审。非此类任务可 general，按需要选择最少角色，仍需实际执行和复核。只有一个可用角色时允许 general 自查，必须明确缺少独立复核，不得虚构其他角色。\n需要用户确认时返回 state=waiting,tasks=[],interaction:{{\"kind\":\"question\",\"question\":\"清晰问题\",\"options\":[\"可选答案\"]}}。目录中已有可用角色直接派工，不要请求加入。确实缺少能力时使用 kind=create_role,draft:{{\"name\":\"中文角色名\",\"identity\":\"身份、能力、边界、交付要求\"}}。创建新角色需 question 说明原因并由用户确认；目录中可用角色可直接通过 tasks 指派，不要请求加入。管理者收到用户拒绝后应调整方案或说明具体阻塞，不能重复假设同意。普通完成不等待用户确认，自动推进执行→汇总→复核→返工→交付。{}",value.spec.team.coordinator_id,g.reviewer_id,g.reason,task.phase,task.instruction,serde_json::to_string(&g.proposals).unwrap(),serde_json::to_string(&g.artifacts).unwrap(),if task.phase=="review"{review::prompt(value)}else{format!("\n当前必须逐项覆盖的验收清单：{}",serde_json::to_string(&value.requirements).unwrap())})
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Response {
    pub interaction_id: String,
    pub answer: String,
    #[serde(default)]
    pub approve: bool,
    #[serde(default)]
    pub member: Option<Member>,
}
pub fn respond(
    store: &HostStore,
    command_id: &str,
    id: &str,
    session: &str,
    response: Response,
) -> Result<(Workflow, Vec<StoredEvent>), String> {
    if response.answer.chars().count() > 12000 {
        return Err("回答过长".into());
    }
    let mut db = store.connection()?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(database)?;
    let mut v = read(&tx, id)?;
    if v.spec.session_id != session {
        return Err("确认请求不属于当前会话".into());
    }
    if !command(
        &tx,
        command_id,
        session,
        "team.respond",
        &serde_json::to_value(&response).map_err(database)?,
    )? {
        return Ok((v, vec![]));
    }
    let pending = v
        .governance
        .as_ref()
        .and_then(|g| g.interaction.clone())
        .filter(|r| r.id == response.interaction_id)
        .ok_or("此确认已处理或过期，请刷新当前问题")?;
    if v.cleared || v.spec.team.status != "waiting" || !v.active.is_empty() {
        return Err("请等待当前成员结束，再处理团队确认".into());
    }
    if pending.kind == "question" {
        if response.answer.trim().is_empty() || response.member.is_some() {
            return Err("请回答当前需求问题".into());
        }
    } else if response.approve {
        let member = response.member.ok_or("确认加入角色前需要选择执行 Agent")?;
        if pending.kind == "add_role"
            && (!pending.role_ids.contains(&member.id)
                || !v.spec.governance.as_ref().unwrap().catalog.iter().any(|r| {
                    r.id == member.id && r.name == member.name && r.identity == member.identity
                }))
        {
            return Err("加入的角色与用户确认的请求不一致".into());
        }
        if v.spec.members.len() >= 256 || v.spec.members.iter().any(|m| m.id == member.id) {
            return Err("角色已入群或人数达到上限".into());
        }
        valid(&member.id, "成员标识")?;
        crate::engine::validate_request(&member.request)?;
        if member.name.trim().is_empty()
            || member.name.chars().count() > 80
            || member.identity.trim().is_empty()
            || member.identity.chars().count() > 4000
        {
            return Err("角色名称、身份与能力定义无效或过长".into());
        }
        let base = &v.spec.members[0].request;
        if member.request.cwd != base.cwd
            || member.request.session_id != session
            || member.request.goal.is_some()
            || member.request.permission_mode != base.permission_mode
            || member.message["role"] != "assistant"
            || member.message["roleId"] != member.id
            || member.message["nativeKey"].as_str().is_none()
        {
            return Err("新增成员配置必须保持当前项目、权限和会话边界".into());
        }
        v.spec.members.push(member);
    } else if response.member.is_some() {
        return Err("拒绝加入时不能提交成员配置".into());
    }
    let answer = format!(
        "针对团队问题「{}」的回答：{}{}",
        pending.question,
        if pending.kind == "question" {
            ""
        } else if response.approve {
            "已确认加入。"
        } else {
            "不同意加入，请使用现有成员调整方案。"
        },
        response.answer
    );
    let user = json!({"id":format!("team-answer-{}",response.interaction_id),"role":"user","name":"你","time":now(),"blocks":[{"id":"answer","type":"text","text":answer}]});
    v.guidance.push(user.clone());
    v.governance.as_mut().unwrap().interaction = None;
    v.progress.extensions = 0;
    v.spec.team.status = "active".into();
    v.spec.team.detail = None;
    v.stalled = 0;
    // Continue the same planning stage; never re-run completed effectful work.
    let phase = if v.requirements.is_empty() {
        "plan"
    } else {
        "coordinate"
    };
    coordinator(&mut v, phase, answer);
    sync_execution(&mut v);
    let events = save(
        &tx,
        &mut v,
        Some(("team.guidance", json!({"message":user}))),
    )?;
    tx.commit().map_err(database)?;
    Ok((v, events))
}
