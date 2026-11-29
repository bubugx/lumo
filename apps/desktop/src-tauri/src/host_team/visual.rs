//! UI work has a design → implementation → visual verification loop. Stages
//! are opt-in task semantics, not a fixed roster or a pipeline for backend work.
use super::{Task, Workflow};
use std::collections::HashSet;

pub(super) fn stage_is(task: &Task, stage: &str) -> bool {
    task.stage == stage
        || stage == "design" && task.stage == "visual_design"
        || stage == "implementation" && task.stage == "ui_implementation"
}
pub(super) fn management(value: &Workflow, task: &Task) -> &'static str {
    match task.phase.as_str() {
        "plan" => planning(),
        "coordinate" => "\n界面任务续接保持设计创作→ui_implementation→visual_review闭环。优先使用有创作能力的设计角色提供 visual_design 基线，由工程消费、设计者对实际实现验收；设计评审/状态语义说明不能替代创作。后台可独立并行。复用已完成设计与实现，只派实际缺口，避免反复修改契约、评论、回执却没有落地画面。没有打开产品画面不可声称视觉通过。",
        "review" if value.spec.team.tasks.iter().any(|t| ["visual_design","ui_implementation","visual_review"].contains(&t.stage.as_str())) => "\n本次含界面工作。确认工程消费的设计基线/版本与真实画面一致，读取视觉验收的窗口尺寸、实际截图和问题复看记录；测试夹具页、默认控件、静态语义核对、构建/单测不能替代产品画面验收。缺少画面证据或仍有视觉偏差时逐项标记未通过并安排修正，不凭成员自报通过交付。",
        _ => "",
    }
}
pub(super) fn design_ancestors(value: &Workflow, task: &Task) -> HashSet<String> {
    let mut pending = task.depends_on.clone();
    let mut seen = HashSet::new();
    let mut designs = HashSet::new();
    while let Some(id) = pending.pop() {
        if !seen.insert(id.clone()) {
            continue;
        }
        if let Some(prior) = value.spec.team.tasks.iter().find(|t| {
            t.id == id && !["superseded", "error", "cancelled"].contains(&t.status.as_str())
        }) {
            if ["design", "visual_design"].contains(&prior.stage.as_str()) {
                designs.insert(id);
            }
            pending.extend(prior.depends_on.clone());
        }
    }
    designs
}
fn ancestor(tasks: &[&Task], task: &Task, target: &str) -> bool {
    let mut pending = task.depends_on.clone();
    let mut seen = HashSet::new();
    while let Some(id) = pending.pop() {
        if !seen.insert(id.clone()) {
            continue;
        }
        if id == target {
            return true;
        }
        if let Some(prior) = tasks.iter().find(|t| t.id == id) {
            pending.extend(prior.depends_on.clone());
        }
    }
    false
}
pub(super) fn validate(value: &Workflow, incoming: &[Task]) -> Result<(), String> {
    // A replan may reuse a completed design, but never a cancelled baseline.
    let all: Vec<_> = value
        .spec
        .team
        .tasks
        .iter()
        .chain(incoming)
        .filter(|t| {
            t.phase == "work" && !["superseded", "error", "cancelled"].contains(&t.status.as_str())
        })
        .collect();
    for ui in incoming.iter().filter(|t| t.stage == "ui_implementation") {
        if !all
            .iter()
            .any(|d| d.stage == "visual_design" && ancestor(&all, ui, &d.id))
        {
            return Err(format!("界面实现 {} 需要依赖 visual_design 设计基线；后台任务可使用 implementation 并行执行",ui.id));
        }
        let reviews: Vec<_> = all
            .iter()
            .filter(|r| r.stage == "visual_review" && ancestor(&all, r, &ui.id))
            .collect();
        if reviews.is_empty() {
            return Err(format!(
                "界面实现 {} 缺少消费实际实现的 visual_review 视觉验收任务，不能以功能测试替代",
                ui.id
            ));
        }
        if value.spec.members.len() > 1 && reviews.iter().all(|r| r.role_id == ui.role_id) {
            return Err(format!(
                "界面实现 {} 的视觉验收应交给其他角色，优先选择能对照设计基线的设计者",
                ui.id
            ));
        }
    }
    Ok(())
}
pub(super) fn planning() -> &'static str {
    "\n界面交付闭环：先按实际交付判断是否包含用户可见界面。网站、前端、可视化、桌面/移动界面和带面板插件需要设计创作，不能把交互语义或静态评审文档视为视觉方案。按完整角色职责区分设计创作者与评审者，优先调用有布局、设计系统、视觉创作能力的角色产出可实现方案；角色名相近时按需召回 roles 核对能力，不必让所有设计角色参与。界面任务使用 visual_design（设计基线）、ui_implementation（界面实现）、visual_review（实际画面验收）标记各自职责，ui_implementation 必须依赖设计基线，visual_review 必须依赖实际界面并由实现者以外的角色执行；可由原设计者验收。阶段不代表固定人数，单角色时如实自查。后台、采集和分析任务仍可用 implementation 或其他阶段，与独立设计并行，不为凑流程增加设计任务。\n设计基线要给出产品语境、视觉方向、布局比例、字体/间距/色彩令牌、关键组件与空/加载/错误/窄屏状态；有已启用且授权的 Design 插件时使用真实画布、节点、revision 和预览，交接具体引用及关键决策，无插件时交付项目内可查看的原型/设计文件。工程必须读取并实现该基线，交接实际预览入口及实现差异；设计修改需同步版本与消费者。验收项必须包含设计一致性与视觉质量，设计者/视觉评审实际打开实现的关键页面和窗口尺寸，对照基线检查排版、密度、对齐、状态、溢出和交互，登记截图、具体问题或通过依据，安排修正后复看。测试夹具的故障注入、原始哈希、调试按钮与说明放在测试页/开发入口，不挤入产品主路径。没有打开真实画面不得声称视觉验收通过；工具不可用如实保留未验证项，不能用静态语义核对替代。\n总调度续接只补缺口，保留有效设计和已验证实现，不反复重写契约/评论/回执而让产品迟迟不落地。只在前序结果会被实际消费时添加依赖，并写清设计基线、工程消费者与视觉验收人。"
}
pub(super) fn task_instructions(task: &Task) -> &'static str {
    match task.stage.as_str() {
        "visual_design" => "\n本任务负责设计创作。先核对已有界面和用户风格要求，形成明确视觉方向与可实现的布局、字体、间距、色彩、组件、交互和关键状态。已有有效设计就增量改进，不循环重写说明。按能力搜索并使用已启用授权的 Design 插件，读取文档/节点/令牌并真实编辑后预览回读；无插件时交付可查看的项目内原型/设计文件。公开交接给出准确设计引用/版本或文件、预览、关键令牌、页面状态和实现消费者。实际生成画面并检查，不能只交语义评审或会议式建议。",
        "ui_implementation" => "\n本任务负责消费设计基线并实现实际界面。上下文包含前置设计摘要，完整基线按 outcome 来源或 team_context 按需读取；有 Design 引用时读取 design_document/design_annotations/design_preview，按真实节点、布局和令牌实现，不根据截断摘要另起一套默认样式。测试夹具和调试控件隔离到开发入口。启动实际产品页面检查关键状态与窄屏，向视觉验收人交接预览入口、页面、设计基线版本、截图及已知偏差，不能仅用编译/单测通过声称设计已落实。",
        "visual_review" => "\n本任务负责真实画面的视觉验收。读取原设计的引用/版本、预览和实现入口，通过实际浏览器/客户端查看页面，对照设计检查整体层次、布局、字体、密度、间距、色彩、组件/状态、溢出、窄屏及关键交互。记录实际窗口尺寸、画面证据、具体位置与设计差距，形成可执行返工建议；修复后针对问题复看。文档、静态代码、哈希与功能测试不能替代画面验收。无法打开实际界面时明确未验证，不宣称视觉通过。只报告本任务结果，整体交付由总调度和独立复核决定。",
        _ => "",
    }
}
