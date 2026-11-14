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
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct State {
    pub kind: String,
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
}

pub fn initialize(policy: &Policy, spec: &Spec) -> Result<State, String> {
    if policy.catalog.len() > 256
        || policy.reason.chars().count() > 1000
        || policy.expected_kind.as_ref().is_some_and(|kind| {
            !["general", "presentation", "development"].contains(&kind.as_str())
        })
        || !policy.reviewer_id.is_empty()
            && (!spec.members.iter().any(|m| m.id == policy.reviewer_id)
                || policy.reviewer_id == spec.team.coordinator_id)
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
    if !g.proposals.is_empty() || g.coordinated_through.as_deref() != Some(&work_snapshot(value)) {
        "coordinate"
    } else {
        "review"
    }
}
fn report(text: &str) -> Result<Report, String> {
    let raw = control_block(text)?;
    serde_json::from_str(raw).map_err(|_| "团队交接不是有效 JSON".into())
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
    let root = std::path::Path::new(&value.spec.members[0].request.cwd)
        .canonicalize()
        .map_err(|_| "项目目录不可访问")?;
    let mut out = vec![];
    for mut a in proposed {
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
        let full = root
            .join(path)
            .canonicalize()
            .map_err(|_| format!("声明的产物不存在：{}", a.path))?;
        if !full.starts_with(&root) || !full.is_file() {
            return Err("产物不属于当前项目文件".into());
        }
        a.task_id = task.id.clone();
        a.role_id = task.role_id.clone();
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
fn validate_pipeline(value: &Workflow, tasks: &[Task], p: &Plan) -> Result<(), String> {
    if let Some(expected) = value
        .spec
        .governance
        .as_ref()
        .and_then(|p| p.expected_kind.as_deref())
        .filter(|k| *k != "general")
    {
        if p.kind != expected {
            return Err(format!(
                "本次明确请求 {expected}，不能改用简化流程跳过必要分工"
            ));
        }
    }
    if !["general", "presentation", "development"].contains(&p.kind.as_str())
        || p.reason.trim().is_empty()
        || !value.spec.members.iter().any(|m| m.id == p.manager_id)
        || p.manager_id == p.reviewer_id
        || !value.spec.members.iter().any(|m| m.id == p.reviewer_id)
    {
        return Err("需要从团队成员中推选管理者和不同的独立复核者；缺少角色时请申请加入".into());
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
        .any(|stage| !tasks.iter().any(|t| t.stage == *stage))
    {
        return Err(format!("流程缺少必要分工：{}", required.join("、")));
    }
    if tasks.iter().any(|t| {
        t.role_id == p.reviewer_id && ["implementation", "integration"].contains(&t.stage.as_str())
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
        for t in tasks.iter().filter(|t| t.stage == *stage) {
            for dependency in *dependencies {
                for prior in tasks.iter().filter(|p| p.stage == *dependency) {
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
                .filter(|t| ["architecture", "implementation"].contains(&t.stage.as_str()))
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
            .filter(|w| ["implementation", "integration"].contains(&w.stage.as_str()))
            .collect();
        if authors.iter().any(|a| a.role_id == t.role_id) {
            return Err("测试与审核角色应独立于实现或整合角色，缺少成员时请先申请补充".into());
        }
    }
    Ok(())
}
pub fn finish(value: &mut Workflow, task: &Task, text: &str, active: bool) -> Result<(), String> {
    // A member's prose is a valid report. It cannot allocate work or declare
    // the whole team done, even if its model emits an unsolicited directive.
    let r = if task.phase == "work" && !text.contains("<lumo-team>") {
        Report {
            interaction: None,
            artifacts: vec![],
            workflow: None,
        }
    } else {
        report(text)?
    };
    let produced = artifacts(value, task, r.artifacts)?;
    if task.phase == "work" {
        if let Ok((_, tasks, _, _, _)) = directive(text, value) {
            if !tasks.is_empty() {
                value
                    .governance
                    .as_mut()
                    .unwrap()
                    .proposals
                    .push(json!({"from":task.role_id,"taskId":task.id,"suggestedTasks":tasks}));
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
    let (state, mut tasks, reason, receipt, requirements) = directive(text, value)?;
    if state == "waiting" {
        return Err("需要用户参与时请提供可回答的问题或明确的角色加入请求，而非只停止执行".into());
    }
    if task.phase == "plan" {
        review::validate_plan(value, &tasks, &requirements)?;
        let p = r
            .workflow
            .ok_or("规划需说明任务类型、管理者、独立复核者及推选依据")?;
        validate_pipeline(value, &tasks, &p)?;
        value.spec.team.coordinator_id = p.manager_id;
        let g = value.governance.as_mut().unwrap();
        g.kind = p.kind;
        g.reviewer_id = p.reviewer_id;
        g.reason = p.reason;
        value.requirements = requirements;
        value.last_review = None;
    } else if task.phase == "review" {
        review::validate(value, task, &state, &tasks, receipt.as_ref())?;
        let r = receipt.as_ref().unwrap();
        if r.verdict == "changes_requested" {
            if value.rework_rounds >= review::MAX_REWORK_ROUNDS {
                if active {
                    value.spec.team.status = "waiting".into();
                    value.spec.team.detail =
                        Some("自动返工已达五轮，未通过的验收项已保留，请调整要求后继续".into());
                }
                tasks.clear();
            } else {
                value.rework_rounds += 1;
                value
                    .governance
                    .as_mut()
                    .unwrap()
                    .proposals
                    .push(json!({"from":task.role_id,"review":r,"suggestedTasks":tasks}));
                tasks = vec![];
            }
        }
        value.last_review = receipt;
    } else if task.phase == "coordinate" {
        if tasks.is_empty()
            && !value.governance.as_ref().unwrap().proposals.is_empty()
            && value
                .last_review
                .as_ref()
                .is_some_and(|r| r.verdict == "changes_requested")
        {
            return Err("复核尚未通过，管理者需要安排具体返工任务".into());
        }
        let through = if tasks.is_empty() {
            Some(work_snapshot(value))
        } else {
            None
        };
        let g = value.governance.as_mut().unwrap();
        g.proposals.clear();
        g.coordinated_through = through;
    } else if task.phase == "deliver" {
        if state != "complete"
            || !tasks.is_empty()
            || visible(text).trim().is_empty()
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
    let catalog = value
        .spec
        .governance
        .as_ref()
        .filter(|_| ["plan", "coordinate"].contains(&task.phase.as_str()))
        .map(|p| {
            p.catalog
                .iter()
                .map(|r| {
                    format!(
                        "{} · {}：{}{}",
                        r.id,
                        r.name,
                        r.identity.chars().take(240).collect::<String>(),
                        if value.spec.members.iter().any(|m| m.id == r.id) {
                            "（已入群）"
                        } else {
                            "（需用户确认后加入）"
                        }
                    )
                })
                .collect::<Vec<_>>()
                .join("\n")
        })
        .unwrap_or_default();
    let phase=match task.phase.as_str(){
        "plan"=>"你是临时统筹者。先理解原始要求；必要的偏好、范围、交付格式不清楚时向用户提问确认，不要擅自假定，也不要为了普通实现决策反复询问。按成员身份推选真正适合的管理者与不同的独立复核者；缺能力先查角色目录申请加入。规划所有分工和依赖，之后成员可在不冲突的范围并发执行。先用简短可见文本说明正在核对什么、准备交给谁；及时报告真实进展。优先产出最小完整且可执行的计划，避免长篇重复解释；验收项与任务说明保持简洁。控制块只在最终答复输出一次，不在中途输出草稿。规划只使用需求和成员回执，不读取正在变更的工作区文件；必要的文件核查另派任务。",
        "coordinate"=>"你是管理者。汇总实际成员交付与建议，核对需求覆盖和待复核问题。协调期间只读取成员回执和需求/设计记录，不读取正在变更的工作区文件，也不修改项目文件；需要核对文件则另派有明确范围的复核任务。只有你可分配下一批任务或返工；需要整合则指派整合角色（也可自己承担）。有返工意见必须安排具体补齐，不得将错就错。若已有产物完整整合且无待解决问题，返回 continue 且 tasks=[]，宿主自动安排独立复核。",
        "review"=>"你是独立复核者。对照原始需求、当前完整清单与真实文件/测试证据复核；不能只相信自报完成。不足时提出具体返工建议，宿主交管理者安排。通过后宿主还会安排管理者正式交付，不能替代最终交付。",
        "deliver"=>"你是管理者。独立复核已通过。给用户总结完整结果、实际产物、验证和使用/运行/部署方法；列出最终 artifacts。仅此阶段才可 complete。不得把中间资料冒充用户要的 PPT 或代码交付。",
        _=>"你是被指派的团队成员，只完成本次职责、执行自测，输出简洁结果、证据和实际产物。不能自行分配其他成员或宣布全团队完成；发现问题或能力缺口向管理者提出建议，由管理者统筹。不要做别人的任务。",
    };
    format!("你正在一个由宿主调度的真实工作团队中协作。用户最新补充优先。\n成员：\n{roles}\n管理者：{}；独立复核者：{}；推选依据：{}\n本轮分工：\n{tasks}\n你的阶段：{}\n{phase}\n原有任务职责：{duty}\n本次要求：{}\n成员建议/待返工：{}\n已登记产物：{}\n用户配置的角色目录（只含身份，不含凭据；只能在确认后加入）：\n{catalog}\n协议：末尾 <lumo-team>{{\"state\":\"continue\",\"tasks\":[],\"artifacts\":[{{\"path\":\"项目内相对文件路径\",\"title\":\"产物标题\",\"summary\":\"用途与验证\"}}]}}</lumo-team>。不存在的文件不能登记。成员的 tasks 仅作为建议，不直接执行。管理者 plan 必须提供 workflow:{{\"kind\":\"presentation 或 development 或 general\",\"managerId\":\"成员ID\",\"reviewerId\":\"不同成员ID\",\"reason\":\"根据身份与能力推选的依据\"}}，requirements:[{{\"id\":\"req-1\",\"description\":\"逐项完整验收要求\",\"taskIds\":[\"实际任务ID\"]}}]，及 tasks:[{{\"id\":\"唯一ID\",\"roleId\":\"已入群成员ID\",\"title\":\"任务\",\"instruction\":\"具体交付及验收\",\"stage\":\"阶段\",\"dependsOn\":[],\"access\":\"read 或 write\",\"paths\":[]}}]。\n并发规划规则：access 仅描述项目文件读写，不描述需求空间评论或 Design 插件编辑。只读分析、在需求空间撰写/评论/流转但不修改本地文件时用 read；需要输出本地架构/评审文档时用 write，并为每个角色声明互不重叠的文档或证据目录。write 配 paths=[] 表示独占整个工作区，会使其他文件任务排队，只在确实无法确定写入范围时使用。仅给实际消费该产出的任务添加 dependsOn；设计与架构、各角色技术评审、独立测试与代码审阅应尽量并行，禁止为了发言顺序建立串行依赖。需求阶段必须通过需求工具创建或更新真实文档并绑定会话，返回 requirementId、number、revision、documentRevision 以及范围、验收覆盖和未解决问题，不能只在聊天里列需求。制作 PPT 的阶段为 research（有来源的资料）、design（风格设计）、integration（真实演示文件）、validation（检查页数、布局、内容与导出）；整合依赖资料和设计，验证依赖整合。开发任务阶段为 requirements、design、architecture、technical_review、implementation、testing、code_review、documentation；设计和架构依赖需求，所有承担 architecture 或 implementation 的成员（包括界面实现成员）都必须各有自己的 technical_review 任务，评审依赖设计和架构，开发依赖全部技术评审，测试/代码审核依赖开发，运行部署文档依赖测试和审核。测试审核不能都由实现角色自审。非此类任务可 general，仍需实际执行和独立复核。\n需要用户确认时返回 state=waiting,tasks=[],interaction:{{\"kind\":\"question\",\"question\":\"清晰问题\",\"options\":[\"可选答案\"]}}。缺角色先查目录，使用 kind=add_role,roleIds:[\"现有角色ID\"]；目录无适合角色才使用 kind=create_role,draft:{{\"name\":\"中文角色名\",\"identity\":\"身份、能力、边界、交付要求\"}}。均需 question 说明原因，用户明确确认前不得自行加入。管理者收到用户拒绝后应调整方案或说明具体阻塞，不能重复假设同意。普通完成不等待用户确认，自动推进执行→汇总→复核→返工→交付。{}",value.spec.team.coordinator_id,g.reviewer_id,g.reason,task.phase,task.instruction,serde_json::to_string(&g.proposals).unwrap(),serde_json::to_string(&g.artifacts).unwrap(),if task.phase=="review"{review::prompt(value)}else{format!("\n当前必须逐项覆盖的验收清单：{}",serde_json::to_string(&value.requirements).unwrap())})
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
        if v.spec.members.len() >= 32 || v.spec.members.iter().any(|m| m.id == member.id) {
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
