use super::*;
use crate::host_team::governance::{self, CatalogRole, Policy, Response};

fn fixture() -> Fixture {
    configured_fixture(false, false)
}
fn configured_fixture(automatic: bool, solo: bool) -> Fixture {
    let f = Fixture::new();
    let mut s = spec();
    if automatic {
        s.team.selection_mode = Some("auto".into());
    }
    if solo {
        s.members.truncate(1);
    }
    for m in &mut s.members {
        m.request.cwd = f.root.to_string_lossy().into_owned();
    }
    let catalog = s
        .members
        .iter()
        .map(|m| CatalogRole {
            id: m.id.clone(),
            name: m.name.clone(),
            identity: m.identity.clone(),
        })
        .collect();
    s.governance = Some(Policy {
        catalog,
        reviewer_id: if solo { "role0" } else { "role3" }.into(),
        reason: "产品统筹，质量独立复核".into(),
        expected_kind: None,
    });
    submit(&f.store, s).unwrap();
    f
}
#[test]
fn automatic_development_selects_only_needed_stages_and_keeps_review_independent() {
    let f = configured_fixture(true, false);
    let mut code = work("fix", "role1", "implementation", &[]);
    code.access = "write".into();
    code.paths = vec!["src/fix.rs".into()];
    plan(&f, vec![code, work("check", "role2", "testing", &["fix"])], "development");
    let first = launch(&f);
    assert_eq!(first.attempt.task_id, "fix");
    assert_eq!(get(&f.store, "team").unwrap().requirements.len(), 2);
    assert!(dispatch(&f.store, "team").unwrap().is_none());

    let invalid = configured_fixture(true, false);
    let mut reviewer_write = work("self-review", "role3", "custom", &[]);
    reviewer_write.access = "write".into();
    reviewer_write.paths = vec!["result.md".into()];
    plan(&invalid, vec![reviewer_write], "general");
    let value = get(&invalid.store, "team").unwrap();
    assert!(!value.spec.team.tasks.iter().any(|t| t.id == "self-review"));
    assert!(launch(&invalid).request.prompt.contains("独立复核者不能同时承担本轮写入任务"));
}
#[test]
fn single_available_role_can_execute_and_self_check_without_claiming_independence() {
    let f = configured_fixture(true, true);
    let planning = launch(&f);
    assert_eq!(planning.request.reasoning_effort.as_deref(),Some("medium"));
    finish_json(&f, &planning, json!({"state":"continue","tasks":[work("solo", "role0", "inspection", &[])],"requirements":[{"id":"r","description":"检查项目","taskIds":["solo"]}],"workflow":{"kind":"general","complexity":"simple","brief":"检查项目；保留现有文件，完成后如实自查。","managerId":"role0","reviewerId":"role0","reason":"只有一个可用角色，执行后如实自查"}}));
    let worker = launch(&f);
    assert_eq!(worker.attempt.task_id, "solo");
    finish_json(&f, &worker, json!({"state":"continue","tasks":[]}));
    let review = launch(&f);
    assert!(review.request.prompt.contains("属于自查"));
    assert!(review.request.prompt.contains("不具备独立复核"));
    let value = get(&f.store, "team").unwrap();
    finish_json(&f, &review, json!({"state":"complete","tasks":[],"review":{"snapshot":review::snapshot(&value),"verdict":"pass","evidence":["已实际检查项目"],"checks":[{"requirementId":"r","passed":true,"evidence":"读取实际文件"}]}}));
    let delivery = launch(&f);
    assert!(delivery.request.prompt.contains("你的阶段：deliver"));
    finish_json(&f, &delivery, json!({"state":"complete","tasks":[]}));
    assert_eq!(get(&f.store, "team").unwrap().spec.team.status, "complete");
}
#[test]
fn automatic_mode_repairs_join_requests_without_asking_the_user_to_build_a_roster() {
    let f = configured_fixture(true, false);
    let planning = launch(&f);
    finish_json(&f, &planning, json!({"state":"waiting","tasks":[],"interaction":{"kind":"add_role","roleIds":["role1"],"question":"请把执行角色加入"}}));
    let value = get(&f.store, "team").unwrap();
    assert_eq!(value.spec.team.status, "active");
    assert!(value.governance.as_ref().unwrap().interaction.is_none());
    assert!(launch(&f).request.prompt.contains("无需用户确认已有角色加入"));
}

#[test]
fn automatic_planning_does_not_assign_an_unsupported_acp_effort() {
    let f = Fixture::new();
    let mut s = spec();
    s.team.selection_mode = Some("auto".into());
    s.members[0].request.agent.protocol = "acp".into();
    for member in &mut s.members {
        member.request.cwd = f.root.to_string_lossy().into_owned();
    }
    s.governance = Some(Policy {
        catalog: s.members.iter().map(|member| CatalogRole {
            id: member.id.clone(),
            name: member.name.clone(),
            identity: member.identity.clone(),
        }).collect(),
        reviewer_id: "role3".into(),
        reason: "产品统筹，质量独立复核".into(),
        expected_kind: None,
    });
    submit(&f.store, s).unwrap();
    let planning = launch(&f);
    assert!(planning.request.prompt.contains("你的阶段：plan"));
    assert_eq!(planning.request.agent.protocol, "acp");
    assert_eq!(planning.request.reasoning_effort, None);
}
#[test]
fn automatic_pipeline_recruits_later_specialist_with_shared_global_orientation() {
    let f = configured_fixture(true, false);
    let planning = launch(&f);
    assert!(planning.request.prompt.contains("任务类型、复杂度"));
    finish_json(&f, &planning, json!({"state":"continue","tasks":[work("analysis", "role1", "analysis", &[])],
        "requirements":[{"id":"r","description":"按统一中文城市口径交付统计及说明","taskIds":["analysis"]}],
        "workflow":{"kind":"general","complexity":"standard","brief":"业务背景：汇总城市销售。全局约定：城市名保持中文，金额按整数求和。","managerId":"role0","reviewerId":"role3","reason":"统计任务先由分析角色核算；按后续交付需要调入文档角色；质量角色独立复核"}}));
    let worker = launch(&f);
    assert_eq!(worker.attempt.task_id, "analysis");
    assert_eq!(worker.request.reasoning_effort,None);
    assert_eq!(worker.request.resume_id, None);
    assert!(worker.request.prompt.contains("城市名保持中文"));
    assert!(worker.request.prompt.contains("全局工作简报 [brief]"));
    finish_json(&f, &worker, json!({"state":"continue","tasks":[],"brief":"成员擅改全局口径"}));
    let manager = launch(&f);
    assert!(manager.request.prompt.contains("你的阶段：coordinate"));
    assert!(get(&f.store,"team").unwrap().spec.team.tasks.iter().find(|t|t.id == manager.attempt.task_id).unwrap().handoff_from.contains(&"analysis".into()));
    assert!(!get(&f.store,"team").unwrap().governance.unwrap().brief.contains("擅改"));
    finish_json(&f, &manager, json!({"state":"continue","tasks":[work("explain", "role2", "documentation", &["analysis"])],
        "brief":"业务背景：汇总城市销售。共同约定：城市名保持中文，整数求和；文档注明输入和核算方法。"}));
    let writer = launch(&f);
    assert_eq!(writer.attempt.task_id, "explain");
    assert_eq!(writer.request.resume_id, None);
    assert!(writer.request.prompt.contains("文档注明输入和核算方法"));
    assert!(writer.request.prompt.contains("analysis · role1 · 已完成"));
    let value = get(&f.store,"team").unwrap();
    assert_eq!(value.view()["teamRun"]["governance"]["complexity"], "standard");
    let task = value.spec.team.tasks.iter().find(|t| t.id == "explain").unwrap();
    assert!(task.context_sources.contains(&"brief".into()));
    let recalled = context::dispatch(&f.store,"session",&writer.attempt.run_id,"team_context_read",&json!({"id":"brief"})).unwrap();
    assert!(recalled["text"].as_str().unwrap().contains("文档注明输入和核算方法"));
    assert!(value.view()["teamRun"]["memberIds"].as_array().unwrap().iter().any(|id| id == "role2"));
}

#[test]
fn explicit_role_effort_is_preserved_and_full_employee_roles_are_recallable() {
    let f=Fixture::new();let mut s=spec();s.team.selection_mode=Some("auto".into());
    s.members[0].request.reasoning_effort=Some("high".into());
    s.members[1].identity=format!("{}唯一能力：跨区成本核算", "普通职责".repeat(60));
    for member in &mut s.members { member.request.cwd=f.root.to_string_lossy().into_owned(); }
    s.governance=Some(Policy{catalog:s.members.iter().map(|m|CatalogRole{id:m.id.clone(),name:m.name.clone(),identity:m.identity.clone()}).collect(),reviewer_id:"role3".into(),reason:"能力匹配".into(),expected_kind:None});
    submit(&f.store,s).unwrap();let planning=launch(&f);
    assert_eq!(planning.request.reasoning_effort.as_deref(),Some("high"));
    let full=context::dispatch(&f.store,"session",&planning.attempt.run_id,"team_context_read",&json!({"id":"roles"})).unwrap();
    assert!(full["text"].as_str().unwrap().contains("唯一能力：跨区成本核算"));
}
#[test]
fn global_brief_is_bounded_and_invalid_complexity_does_not_schedule_work() {
    let missing = configured_fixture(true, false);
    let l = launch(&missing);
    finish_json(&missing, &l, json!({"state":"continue","tasks":[work("missing", "role1", "analysis", &[])],
        "requirements":[{"id":"r","description":"交付统计","taskIds":["missing"]}],
        "workflow":{"kind":"general","managerId":"role0","reviewerId":"role3","reason":"统计"}}));
    assert!(!get(&missing.store,"team").unwrap().spec.team.tasks.iter().any(|t|t.id == "missing"));
    assert!(launch(&missing).request.prompt.contains("需要 complexity 复杂度评估和 brief 全局工作简报"));
    let f = configured_fixture(true, false);
    let planning = launch(&f);
    finish_json(&f, &planning, json!({"state":"continue","tasks":[work("bad", "role1", "analysis", &[])],
        "requirements":[{"id":"r","description":"交付统计","taskIds":["bad"]}],
        "workflow":{"kind":"general","complexity":"infinite","managerId":"role0","reviewerId":"role3","reason":"统计"}}));
    let mut value = get(&f.store,"team").unwrap();
    assert!(!value.spec.team.tasks.iter().any(|t| t.id == "bad"));
    value.governance.as_mut().unwrap().brief = "业务约束".repeat(750);
    value.governance.as_mut().unwrap().reason = "匹配依据".repeat(500);
    let task = work("input", "role1", "analysis", &[]);
    assert!(context::orientation(&value,&task).chars().count() < 4100);
    assert!(context::orientation(&value,&task).contains("按需召回"));
}
fn finish_json(f: &Fixture, l: &Launch, control: Value) {
    finish(
        &f.store,
        "team",
        &l.attempt.run_id,
        TurnResult {
            status: "succeeded".into(),
            text: format!("实际结果\n<lumo-team>{control}</lumo-team>"),
            thread: Some("thread".into()),
            goal: None,
        },
    )
    .unwrap();
}
fn plan(f: &Fixture, tasks: Vec<Task>, kind: &str) {
    let l = launch(f);
    assert!(l.request.prompt.contains("你的阶段：plan"));
    let requirements: Vec<_> = tasks
        .iter()
        .map(|t| json!({"id":t.id,"description":t.instruction,"taskIds":[t.id]}))
        .collect();
    finish_json(
        f,
        &l,
        json!({"state":"continue","tasks":tasks,"requirements":requirements,"workflow":{"kind":kind,"complexity":"standard","brief":"围绕用户目标，按明确输入、交付、依赖与验收推进。","managerId":"role0","reviewerId":"role3","reason":"产品统筹，质量独立复核"}}),
    );
}
fn work(id: &str, role: &str, stage: &str, deps: &[&str]) -> Task {
    let mut t = task(id, role, "read", &[], deps);
    t.stage = stage.into();
    t
}

fn plan_simple_read(f: &Fixture, role: &str) -> Launch {
    let planning = launch(f);
    finish_json(
        f,
        &planning,
        json!({"state":"continue","tasks":[work("inspect", role, "analysis", &[])],
            "requirements":[{"id":"inspect","description":"核对项目说明并给出结论","taskIds":["inspect"]}],
            "workflow":{"kind":"general","complexity":"simple","brief":"阅读说明、核对细节并回答。","managerId":"role0","reviewerId":"role3","reason":"一次只读检查，由质量角色核验"}}),
    );
    let worker = launch(f);
    assert_eq!(worker.attempt.task_id, "inspect");
    worker
}

#[test]
fn simple_read_only_answer_goes_straight_to_independent_review_and_delivery() {
    let f = configured_fixture(true, false);
    let worker = plan_simple_read(&f, "role0");
    finish_json(&f, &worker, json!({"state":"continue","tasks":[]}));

    let reviewer = launch(&f);
    assert!(reviewer.request.prompt.contains("你的阶段：review"));
    assert!(reviewer.request.prompt.contains("inspect · role0 · 已完成"));
    assert!(reviewer.request.prompt.contains("实际结果"));
    assert_eq!(reviewer.request.prompt.matches("当前验收清单：").count(), 1);
    assert!(!reviewer.request.prompt.contains("当前验收：["));
    let value = get(&f.store, "team").unwrap();
    let task = value.spec.team.tasks.last().unwrap();
    assert_eq!(task.role_id, "role3");
    assert!(task.handoff_from.iter().any(|id| id == "inspect"));
    assert_eq!(value.spec.team.status, "active");

    let receipt = json!({"snapshot":review::snapshot(&value),"verdict":"pass",
        "evidence":["读取项目说明并核对结论"],"checks":[
            {"requirementId":"inspect","passed":true,"evidence":"读取项目说明并核对结论"}]});
    finish_json(&f, &reviewer, json!({"state":"complete","tasks":[],"review":receipt}));
    let delivery = launch(&f);
    assert!(delivery.request.prompt.contains("你的阶段：deliver"));
    assert!(delivery.request.prompt.contains("读取项目说明并核对结论"));
    finish_json(&f, &delivery, json!({"state":"complete","tasks":[]}));
    let value = get(&f.store, "team").unwrap();
    assert_eq!(value.spec.team.status, "complete");
    assert_eq!(
        value.spec.team.tasks.iter().map(|t| t.phase.as_str()).collect::<Vec<_>>(),
        ["plan", "work", "review", "deliver"]
    );
}

#[test]
fn simple_read_with_a_member_question_still_goes_to_the_manager() {
    let f = configured_fixture(true, false);
    let worker = plan_simple_read(&f, "role1");
    finish_json(&f, &worker, json!({"state":"waiting","tasks":[],
        "interaction":{"kind":"question","question":"应该以哪个版本的说明为准？"}}));
    let manager = launch(&f);
    assert!(manager.request.prompt.contains("你的阶段：coordinate"));
    assert!(manager.request.prompt.contains("应该以哪个版本的说明为准？"));
    assert!(get(&f.store, "team").unwrap().last_review.is_none());
}

#[test]
fn simple_read_reported_as_waiting_keeps_coordination_without_a_question_envelope() {
    let f = configured_fixture(true, false);
    let worker = plan_simple_read(&f, "role1");
    finish_json(
        &f,
        &worker,
        json!({"state":"waiting","tasks":[],"reason":"还需确定资料版本"}),
    );
    let manager = launch(&f);
    assert!(manager.request.prompt.contains("你的阶段：coordinate"));
    assert!(manager.request.prompt.contains("还需确定资料版本"));
}

#[test]
fn simple_read_with_only_a_control_block_keeps_coordination() {
    let f = configured_fixture(true, false);
    let worker = plan_simple_read(&f, "role1");
    finish(
        &f.store,
        "team",
        &worker.attempt.run_id,
        TurnResult {
            status: "succeeded".into(),
            text: "<lumo-team>{\"state\":\"continue\",\"tasks\":[]}</lumo-team>".into(),
            thread: None,
            goal: None,
        },
    )
    .unwrap();
    assert!(launch(&f).request.prompt.contains("你的阶段：coordinate"));
}

#[test]
fn simple_read_assigned_to_the_reviewer_keeps_coordination() {
    let f = configured_fixture(true, false);
    let worker = plan_simple_read(&f, "role3");
    finish_json(&f, &worker, json!({"state":"continue","tasks":[]}));
    assert!(launch(&f).request.prompt.contains("你的阶段：coordinate"));
}

#[test]
fn manager_coordinates_during_member_work_and_preserves_late_proposals() {
    let f = fixture();
    let mut a = work("a", "role1", "general", &[]);
    a.access = "write".into(); a.paths = vec!["a.md".into()];
    let mut b = work("b", "role2", "general", &[]);
    b.access = "write".into(); b.paths = vec!["b.md".into()];
    plan(&f, vec![a, b], "general");
    let a = launch(&f); let b = launch(&f);
    finish_json(&f, &a, json!({"state":"continue","tasks":[task("next-a","role1","read",&[],&[])]}));
    let manager = launch(&f);
    assert!(manager.request.prompt.contains("你的阶段：coordinate"));
    assert!(get(&f.store,"team").unwrap().active.iter().any(|a|a.run_id==b.attempt.run_id));
    assert!(dispatch(&f.store,"team").unwrap().is_none(), "must not start a duplicate coordination turn");
    finish_json(&f, &b, json!({"state":"continue","tasks":[task("next-b","role2","read",&[],&[])]}));
    finish_json(&f, &manager, json!({"state":"continue","tasks":[]}));
    let value=get(&f.store,"team").unwrap();
    let proposals=&value.governance.as_ref().unwrap().proposals;
    assert_eq!(proposals.len(),1);
    assert_eq!(proposals[0]["taskId"],"b");
    let manager=launch(&f);
    assert!(manager.request.prompt.contains("next-b"));
}
#[test]
fn unscoped_document_reports_get_separate_folders_while_unknown_code_writes_stay_exclusive() {
    let f=fixture();
    let mut tasks=vec![work("arch","role1","architecture",&[]),work("report","role2","technical_review",&[]),work("code","role0","implementation",&[])];
    for task in &mut tasks {task.access="write".into();}
    plan(&f,tasks,"general");
    let a=launch(&f);let b=launch(&f);
    let value=get(&f.store,"team").unwrap();
    assert_ne!(a.attempt.task_id,b.attempt.task_id);
    let docs=value.spec.team.tasks.iter().filter(|t|["arch","report"].contains(&t.id.as_str())).collect::<Vec<_>>();
    assert!(docs.iter().all(|t|t.paths.len()==1 && t.paths[0].starts_with("artifacts/team/")));
    assert!(!conflict(docs[0],docs[1]));
    assert!(value.spec.team.tasks.iter().find(|t|t.id=="code").unwrap().paths.is_empty());
    assert!(dispatch(&f.store,"team").unwrap().is_none());
}
#[test]
fn final_corrected_plan_replaces_abandoned_stream_draft_and_unlocks_parallel_work() {
    let f = fixture();
    let l = launch(&f);
    let tasks = vec![work("a", "role1", "general", &[]), work("b", "role2", "general", &[])];
    let control = json!({"state":"continue", "tasks":tasks,
        "requirements":[{"id":"r", "description":"完成两项交付", "taskIds":["a", "b"]}],
        "workflow":{"kind":"general","managerId":"role0","reviewerId":"role3","reason":"独立复核"}});
    finish(&f.store, "team", &l.attempt.run_id, TurnResult {
        status: "succeeded".into(), thread: None, goal: None,
        text: format!("计划草稿\n<lumo-team>{{\"requirements\":[{{\n\n已修正，准备分工\n<lumo-team>{control}</lumo-team>")
    }).unwrap();
    let value = get(&f.store, "team").unwrap();
    assert_eq!(value.stalled, 0);
    let a = launch(&f);
    let b = launch(&f);
    assert_eq!(a.attempt.task_id, "a");
    assert_eq!(b.attempt.task_id, "b");
    assert!(dispatch(&f.store, "team").unwrap().is_none());
}
#[test]
fn invalid_final_control_never_falls_back_to_old_allocation() {
    let text = "<lumo-team>{\"state\":\"complete\",\"tasks\":[]}</lumo-team>\n<lumo-team>{broken}</lumo-team>";
    let f = fixture();
    assert!(directive(text, &get(&f.store, "team").unwrap()).is_err());
    assert!(control_block("<lumo-team>{}</lumo-team>\n<lumo-team>{").is_err());
}
#[test]
fn presentation_pipeline_is_parallel_then_integrates_and_independently_reviews_before_delivery() {
    let f = fixture();
    plan(
        &f,
        vec![
            work("research", "role1", "research", &[]),
            work("design", "role2", "design", &[]),
            work("deck", "role0", "integration", &["research", "design"]),
            work("check", "role3", "validation", &["deck"]),
        ],
        "presentation",
    );
    let a = launch(&f);
    let b = launch(&f);
    assert_ne!(a.attempt.task_id, b.attempt.task_id);
    assert!(dispatch(&f.store, "team").unwrap().is_none());
    finish_json(
        &f,
        &a,
        json!({"state":"complete","tasks":[task("rogue","role2","read",&[],&[])]}),
    );
    finish_json(&f, &b, json!({"state":"complete","tasks":[]}));
    // Unsolicited work is a proposal; it never becomes an executable task.
    assert!(!get(&f.store, "team")
        .unwrap()
        .spec
        .team
        .tasks
        .iter()
        .any(|t| t.id == "rogue"));
    let checkpoint = launch(&f);
    assert!(checkpoint.request.prompt.contains("你的阶段：coordinate"));
    finish_json(&f, &checkpoint, json!({"state":"continue","tasks":[]}));
    for expected in ["deck", "check"] {
        let l = launch(&f);
        assert_eq!(l.attempt.task_id, expected);
        finish_json(&f, &l, json!({"state":"complete","tasks":[]}));
    }
    let aggregate = launch(&f);
    assert!(aggregate.request.prompt.contains("你的阶段：coordinate"));
    finish_json(&f, &aggregate, json!({"state":"continue","tasks":[]}));
    let review = launch(&f);
    let v = get(&f.store, "team").unwrap();
    assert_eq!(v.spec.team.tasks.last().unwrap().role_id, "role3");
    let checks: Vec<_> = v
        .requirements
        .iter()
        .map(|r| json!({"requirementId":r.id,"passed":true,"evidence":"读取产物并验证"}))
        .collect();
    finish_json(
        &f,
        &review,
        json!({"state":"complete","tasks":[],"review":{"snapshot":review::snapshot(&v),"verdict":"pass","evidence":["已验证文件"],"checks":checks}}),
    );
    assert_eq!(get(&f.store, "team").unwrap().spec.team.status, "active");
    let delivery = launch(&f);
    assert!(delivery.request.prompt.contains("你的阶段：deliver"));
    std::fs::write(f.root.join("slides.pptx"), b"test artifact").unwrap();
    let reply = "最终交付\n<lumo-team>{\"state\":\"complete\",\"tasks\":[],\"artifacts\":[{\"path\":\"slides.pptx\",\"title\":\"最终演示文稿\"}]}</lumo-team>";
    let mut outstanding = get(&f.store, "team").unwrap();
    let attempt = outstanding.active.pop().unwrap();
    let delivery_task = outstanding.spec.team.tasks.last_mut().unwrap();
    delivery_task.status = "completed".into();
    let delivery_task = delivery_task.clone();
    for status in ["pending", "running", "error", "cancelled"] {
        let task = outstanding.spec.team.tasks.iter_mut().find(|t| t.id == "check").unwrap();
        task.status = status.into();
        assert!(governance::finish(&mut outstanding, &delivery_task, reply, true)
            .unwrap_err().contains("未完成任务"));
    }
    outstanding.spec.team.tasks.iter_mut().find(|t| t.id == "check").unwrap().status = "completed".into();
    outstanding.active.push(attempt);
    assert!(governance::finish(&mut outstanding, &delivery_task, reply, true)
        .unwrap_err().contains("收齐回执"));
    outstanding.active.clear();
    outstanding.governance.as_mut().unwrap().proposals.push(json!({"taskId":"check","issue":"还有未处理的检查结果"}));
    assert!(governance::finish(&mut outstanding, &delivery_task, reply, true)
        .unwrap_err().contains("待处理的建议"));
    assert_eq!(outstanding.spec.team.status, "active");
    assert!(outstanding.governance.unwrap().final_artifacts.is_empty());
    finish_json(
        &f,
        &delivery,
        json!({"state":"complete","tasks":[],"artifacts":[{"path":"slides.pptx","title":"最终演示文稿"}]}),
    );
    let v = get(&f.store, "team").unwrap();
    assert_eq!(v.spec.team.status, "complete");
    assert_eq!(v.governance.unwrap().final_artifacts, vec!["slides.pptx"]);
}
#[test]
fn development_plan_requires_complete_dependency_gates_and_independent_testing() {
    let f = fixture();
    let tasks = vec![
        work("req", "role0", "requirements", &[]),
        work("design", "role2", "design", &["req"]),
        work("arch", "role0", "architecture", &["req"]),
        work("tech", "role1", "technical_review", &["design", "arch"]),
        work(
            "tech-arch",
            "role0",
            "technical_review",
            &["design", "arch"],
        ),
        work("code", "role1", "implementation", &["tech", "tech-arch"]),
        work("test", "role3", "testing", &["code"]),
        work("review", "role3", "code_review", &["code"]),
        work("docs", "role0", "documentation", &["test", "review"]),
    ];
    plan(&f, tasks, "development");
    assert_eq!(get(&f.store, "team").unwrap().requirements.len(), 9);
    let invalid = fixture();
    plan(
        &invalid,
        vec![work("code", "role1", "implementation", &[])],
        "development",
    );
    let v = get(&invalid.store, "team").unwrap();
    assert_eq!(v.stalled, 1);
    assert_eq!(v.spec.team.tasks.last().unwrap().phase, "plan");
    assert!(v.spec.team.detail.unwrap().contains("必要分工"));
}
#[test]
fn human_question_survives_reload_and_requires_an_exact_response_without_replaying_work() {
    let f = fixture();
    let l = launch(&f);
    finish_json(
        &f,
        &l,
        json!({"state":"waiting","tasks":[],"interaction":{"kind":"question","question":"面向什么用户？","options":["企业用户","个人用户"]}}),
    );
    let v = get(&f.store, "team").unwrap();
    let interaction = v.governance.unwrap().interaction.unwrap();
    assert!(control(&f.store, "bypass", "team", "session", "resume", None).is_err());
    let mut response = Response {
        interaction_id: "stale".into(),
        answer: "企业用户".into(),
        approve: true,
        member: None,
    };
    assert!(governance::respond(&f.store, "stale", "team", "session", response.clone()).is_err());
    response.interaction_id = interaction.id;
    let (v, _) =
        governance::respond(&f.store, "answer", "team", "session", response.clone()).unwrap();
    assert_eq!(v.spec.team.status, "active");
    assert!(
        governance::respond(&f.store, "answer", "team", "session", response)
            .unwrap()
            .1
            .is_empty()
    );
    let next = launch(&f);
    assert!(next.request.prompt.contains("企业用户"));
    assert_eq!(
        get(&f.store, "team")
            .unwrap()
            .spec
            .team
            .tasks
            .last()
            .unwrap()
            .phase,
        "plan"
    );
}
#[test]
fn joining_roles_is_explicit_content_bound_and_cannot_change_project_or_permissions() {
    let f = fixture();
    let mut v = get(&f.store, "team").unwrap();
    let extra = Member {
        id: "extra".into(),
        name: "资料研究员".into(),
        identity: "检索并核验资料来源".into(),
        ..v.spec.members[1].clone()
    };
    v.spec
        .governance
        .as_mut()
        .unwrap()
        .catalog
        .push(CatalogRole {
            id: extra.id.clone(),
            name: extra.name.clone(),
            identity: extra.identity.clone(),
        });
    let mut db = f.store.connection().unwrap();
    let tx = db.transaction().unwrap();
    save(&tx, &mut v, None).unwrap();
    tx.commit().unwrap();
    let l = launch(&f);
    finish_json(
        &f,
        &l,
        json!({"state":"waiting","tasks":[],"interaction":{"kind":"add_role","question":"需要资料研究员补全来源，是否加入？","roleIds":["extra"]}}),
    );
    let pending = get(&f.store, "team")
        .unwrap()
        .governance
        .unwrap()
        .interaction
        .unwrap();
    let mut extra = extra;
    extra.message["roleId"] = json!("extra");
    let mut wrong = extra.clone();
    wrong.request.cwd = "/".into();
    assert!(governance::respond(
        &f.store,
        "wrong",
        "team",
        "session",
        Response {
            interaction_id: pending.id.clone(),
            answer: "".into(),
            approve: true,
            member: Some(wrong)
        }
    )
    .is_err());
    let (v, _) = governance::respond(
        &f.store,
        "join",
        "team",
        "session",
        Response {
            interaction_id: pending.id,
            answer: "只负责资料，不写代码".into(),
            approve: true,
            member: Some(extra),
        },
    )
    .unwrap();
    assert_eq!(v.spec.members.len(), 5);
    assert!(v.view()["teamRun"]["memberIds"]
        .as_array()
        .unwrap()
        .iter()
        .any(|r| r == "extra"));
    let serialized = v.view().to_string();
    assert!(!serialized.contains("PRIVATE_TOKEN"));
    assert!(!serialized.contains("PRIVATE_RULES"));
}
#[test]
fn nonexistent_or_outside_project_artifacts_cannot_be_published() {
    let f = fixture();
    let v = get(&f.store, "team").unwrap();
    let t = work("file", "role1", "research", &[]);
    let base = governance::Artifact {
        path: "missing.md".into(),
        title: "不存在".into(),
        summary: "".into(),
        task_id: "forged".into(),
        role_id: "forged".into(),
        working_directory: None,
        attempt_id: None,
        version: None,
        manifest_id: None,
    };
    // Validate via the same finish boundary used by real CLI results.
    let mut v = v;
    assert!(governance::finish(
        &mut v,
        &t,
        &format!(
            "<lumo-team>{}</lumo-team>",
            json!({"state":"complete","tasks":[],"artifacts":[base]})
        ),
        true
    )
    .is_err());
}

#[test]
fn observed_planning_formats_really_dispatch_workers_and_invalid_plans_do_not() {
    for format in ["xml", "plan", "json"] {
        let f=configured_fixture(true,false);
        let planning=launch(&f);
        let tasks=vec![work("spec","role1","requirements",&[]),work("build","role2","implementation",&["spec"])];
        let p=json!({"workflow":{"kind":"development","complexity":"standard","brief":"交付可运行最小功能；先定义验收再实现。","managerId":"role0","reviewerId":"role3","reason":"规格与实现分工，独立审核"},"requirements":[{"id":"r","description":"运行实际功能","taskIds":["spec","build"]}],"tasks":tasks,"artifacts":[]});
        let text=match format {"xml"=>format!("已安排执行。<workflow>{}</workflow><requirements>{}</requirements><tasks>{}</tasks><artifacts>[]</artifacts>",p["workflow"],p["requirements"],p["tasks"]),"plan"=>format!("已安排执行。<lumo-plan>{p}</lumo-plan>"),_=>format!("已安排执行。\n```json\n{p}\n```")};
        finish(&f.store,"team",&planning.attempt.run_id,TurnResult{status:"succeeded".into(),text,thread:None,goal:None}).unwrap();
        let worker=launch(&f);assert_eq!(worker.attempt.task_id,"spec");assert!(!worker.request.run_id.is_empty());
        assert!(dispatch(&f.store,"team").unwrap().is_none());
        finish_json(&f,&worker,json!({"state":"complete","tasks":[]}));
        let next=launch(&f);assert_eq!(next.attempt.task_id,"build");
        assert_ne!(get(&f.store,"team").unwrap().spec.team.status,"complete");
    }
}

#[test]
fn automatic_ui_work_rejects_missing_design_or_visual_verification() {
    for (with_design, with_review, self_review) in [(false,true,false),(true,false,false),(true,true,true)] {
        let f=configured_fixture(true,false);
        let mut tasks=vec![work("screen","role2","ui_implementation",if with_design { &["design"] } else { &[] })];
        if with_design { tasks.insert(0,work("design","role1","visual_design",&[])); }
        if with_review { tasks.push(work("visual-check",if self_review {"role2"} else {"role1"},"visual_review",&["screen"])); }
        plan(&f,tasks,"development");
        let value=get(&f.store,"team").unwrap();
        assert!(!value.spec.team.tasks.iter().any(|t|t.id=="screen"),"invalid UI graph must not become executable");
        let repair=launch(&f);
        assert!(repair.request.prompt.contains(if !with_design {"设计基线"} else if !with_review {"视觉验收任务"} else {"其他角色"}));
    }
}

fn next_worker(f:&Fixture,id:&str)->Launch {
    for _ in 0..8 {
        let next=launch(f);
        if next.attempt.task_id==id { return next; }
        let value=get(&f.store,"team").unwrap();
        let task=value.spec.team.tasks.iter().find(|t|t.id==next.attempt.task_id).unwrap();
        assert_eq!(task.phase,"coordinate","unexpected task while awaiting {id}");
        finish_json(f,&next,json!({"state":"continue","tasks":[]}));
    }
    panic!("worker not dispatched: {id}");
}
#[test]
fn visual_baseline_survives_an_intermediate_handoff_and_reaches_actual_ui_review() {
    let f=configured_fixture(true,false);
    plan(&f,vec![
        work("design","role1","visual_design",&[]),
        work("contract","role0","technical_review",&["design"]),
        work("screen","role2","ui_implementation",&["contract"]),
        work("visual-check","role1","visual_review",&["screen"]),
    ],"development");
    let design=next_worker(&f,"design");
    assert!(design.request.prompt.contains("设计创作"));
    assert!(design.request.prompt.contains("design_document") || design.request.prompt.contains("Design 插件"));
    finish(&f.store,"team",&design.attempt.run_id,TurnResult{status:"succeeded".into(),text:"DESIGN_BASELINE: use 8px spacing, 16px title, blue action token; open the saved Design reference before implementation.".into(),thread:None,goal:None}).unwrap();
    let contract=next_worker(&f,"contract");
    finish_json(&f,&contract,json!({"state":"continue","tasks":[]}));
    let screen=next_worker(&f,"screen");
    assert!(screen.request.prompt.contains("DESIGN_BASELINE"));
    assert!(screen.request.prompt.contains("design_preview"));
    let value=get(&f.store,"team").unwrap();
    let design_record=value.outcomes.iter().position(|o|o.task_id=="design"&&o.succeeded).unwrap();
    let source=format!("outcome:{design_record}");
    let task=value.spec.team.tasks.iter().find(|t|t.id=="screen").unwrap();
    assert!(task.context_sources.contains(&source),"transitive design input must be attributable");
    let recalled=context::dispatch(&f.store,"session",&screen.attempt.run_id,"team_context_read",&json!({"id":source})).unwrap();
    assert!(recalled["text"].as_str().unwrap().contains("DESIGN_BASELINE"));
    finish_json(&f,&screen,json!({"state":"continue","tasks":[]}));
    let visual=next_worker(&f,"visual-check");
    assert!(visual.request.prompt.contains("DESIGN_BASELINE"));
    assert!(visual.request.prompt.contains("实际浏览器/客户端"));
    assert!(visual.request.prompt.contains("不能替代画面验收"));
    let final_state=get(&f.store,"team").unwrap();
    assert_ne!(final_state.spec.team.tasks.iter().find(|t|t.id=="visual-check").unwrap().role_id,final_state.spec.team.tasks.iter().find(|t|t.id=="screen").unwrap().role_id);
}

#[test]
fn new_ui_work_after_initial_delivery_is_checked_during_coordination_too() {
    let f=configured_fixture(true,false);
    plan(&f,vec![work("backend","role1","implementation",&[])],"development");
    let backend=next_worker(&f,"backend");
    finish_json(&f,&backend,json!({"state":"continue","tasks":[]}));
    let manager=launch(&f);
    finish_json(&f,&manager,json!({"state":"continue","tasks":[work("unreviewed-screen","role2","ui_implementation",&[])]}));
    assert!(!get(&f.store,"team").unwrap().spec.team.tasks.iter().any(|t|t.id=="unreviewed-screen"));
    assert!(launch(&f).request.prompt.contains("设计基线"));
}

fn write_and_review(f: &Fixture) -> Launch {
    let mut writer = work("original", "role1", "implementation", &[]);
    writer.access = "write".into();
    writer.paths = vec!["data.json".into()];
    plan(f, vec![writer], "general");
    let first = launch(f);
    std::fs::write(f.root.join("data.json"), b"{}").unwrap();
    finish_json(
        f,
        &first,
        json!({"state":"continue","tasks":[],"artifacts":[{"path":"data.json","title":"文件"}]}),
    );
    let reviewer = launch(f);
    assert!(reviewer.request.prompt.contains("你的阶段：review"));
    reviewer
}

fn receipt_for(f: &Fixture, verdict: &str, passed: bool, evidence: &str) -> Value {
    let v = get(&f.store, "team").unwrap();
    json!({"snapshot":review::snapshot(&v),"verdict":verdict,"evidence":[evidence],
        "checks":[{"requirementId":"original","passed":passed,"evidence":evidence}]})
}

#[test]
fn actual_delivery_skips_empty_coordination_but_keeps_review_and_fix_inputs() {
    let f = configured_fixture(true, false);
    let reviewer = write_and_review(&f);
    let fix = task("repair", "role1", "write", &["data.json"], &[]);
    let receipt = receipt_for(&f, "changes_requested", false, "rows 缺失，应为 4");
    finish_json(
        &f,
        &reviewer,
        json!({"state":"continue","tasks":[fix],"review":receipt}),
    );
    let manager = launch(&f);
    assert!(manager.request.prompt.contains("rows 缺失"));
    assert!(manager.request.prompt.contains("你的阶段：coordinate"));
    finish_json(
        &f,
        &manager,
        json!({"state":"continue","tasks":[fix],"brief":"改成新的要求"}),
    );
    let repair = launch(&f);
    assert_eq!(repair.attempt.task_id, "repair");
    assert!(repair.request.prompt.contains("rows 缺失，应为 4"));
    assert!(repair.request.prompt.contains("execute original"));
    assert!(!repair.request.prompt.contains("改成新的要求"));
    let v = get(&f.store, "team").unwrap();
    let actual = v.spec.team.tasks.iter().find(|t| t.id == "repair").unwrap();
    assert_eq!(actual.depends_on, ["original"]);
    assert!(actual.context_sources.contains(&"review".into()));
    assert_eq!(v.requirements[0].task_ids, ["original"]);
    finish_json(&f, &repair, json!({"state":"continue","tasks":[]}));
    let recheck = launch(&f);
    assert!(recheck.request.prompt.contains("你的阶段：review"));
    assert!(recheck.request.prompt.contains("rows 缺失，应为 4"));
    let receipt = receipt_for(&f, "pass", true, "复查 JSON rows=4");
    finish_json(
        &f,
        &recheck,
        json!({"state":"complete","tasks":[],"review":receipt}),
    );
    let deliver = launch(&f);
    assert!(deliver.request.prompt.contains("你的阶段：deliver"));
    assert!(deliver.request.prompt.contains("复查 JSON rows=4"));
}

#[test]
fn same_failed_checks_stop_even_when_ids_and_feedback_change() {
    let f = configured_fixture(true, false);
    let mut reviewer = write_and_review(&f);
    for round in 0..=2 {
        let fix = task(
            &format!("fix-{round}"),
            "role1",
            "write",
            &["data.json"],
            &[],
        );
        let receipt = receipt_for(&f, "changes_requested", false, &format!("结果错误 {round}"));
        finish_json(
            &f,
            &reviewer,
            json!({"state":"continue","tasks":[fix],"review":receipt}),
        );
        if round == 2 {
            break;
        }
        let manager = launch(&f);
        finish_json(&f, &manager, json!({"state":"continue","tasks":[fix]}));
        let repair = launch(&f);
        assert_eq!(repair.attempt.task_id, fix.id);
        if round == 1 {
            let v = get(&f.store, "team").unwrap();
            let actual = v.spec.team.tasks.iter().find(|t| t.id == fix.id).unwrap();
            assert!(actual.depends_on.contains(&"fix-0".to_string()));
        }
        finish_json(&f, &repair, json!({"state":"continue","tasks":[]}));
        reviewer = launch(&f);
    }
    let v = get(&f.store, "team").unwrap();
    assert_eq!(v.spec.team.status, "waiting");
    assert_eq!(v.rework_rounds, 2);
    assert!(v.spec.team.detail.unwrap().contains("original"));
    assert_eq!(v.last_review.unwrap().checks[0].evidence, "结果错误 2");
    assert!(dispatch(&f.store, "team").unwrap().is_none());
}

#[test]
fn optional_suggestions_cannot_force_rework_and_blockers_suspend_without_protocol_retries() {
    let f = configured_fixture(true, false);
    let reviewer = write_and_review(&f);
    let fix = task("polish", "role1", "write", &["data.json"], &[]);
    let all_pass = receipt_for(&f, "changes_requested", true, "只希望调整文风");
    finish_json(
        &f,
        &reviewer,
        json!({"state":"continue","tasks":[fix],"review":all_pass}),
    );
    let retry = launch(&f);
    assert!(retry.request.prompt.contains("至少一项未通过"));
    let blocked = receipt_for(&f, "blocked", false, "无法取得外部样本");
    finish_json(
        &f,
        &retry,
        json!({"state":"waiting","reason":"需要外部样本","tasks":[],"review":blocked}),
    );
    let v = get(&f.store, "team").unwrap();
    assert_eq!(v.spec.team.status, "waiting");
    assert_eq!(v.spec.team.detail.as_deref(), Some("需要外部样本"));
    assert_eq!(v.last_review.unwrap().verdict, "blocked");
    assert_eq!(v.rework_rounds, 0);
    assert!(!v.spec.team.tasks.iter().any(|t| t.id == "polish"));
}

#[test]
fn coordination_cannot_turn_reviewer_into_writer_or_refill_planning_forever() {
    let f = configured_fixture(true, false);
    plan(
        &f,
        vec![work("analysis", "role1", "analysis", &[])],
        "general",
    );
    let worker = launch(&f);
    finish_json(&f, &worker, json!({"state":"continue","tasks":[]}));
    let manager = launch(&f);
    let rogue = task("self", "role3", "write", &["data.json"], &[]);
    finish_json(&f, &manager, json!({"state":"continue","tasks":[rogue]}));
    for i in 0..progress::MAX_EXTENSIONS {
        let manager = launch(&f);
        assert!(manager.request.prompt.contains("你的阶段：coordinate"));
        let id = format!("new-{i}");
        finish_json(
            &f,
            &manager,
            json!({"state":"continue","tasks":[work(&id,"role1","analysis",&[])]}),
        );
        let worker = launch(&f);
        assert_eq!(worker.attempt.task_id, id);
        finish_json(&f, &worker, json!({"state":"continue","tasks":[]}));
    }
    let review = launch(&f);
    assert!(review.request.prompt.contains("你的阶段：review"));
    let v = get(&f.store, "team").unwrap();
    assert!(!v.spec.team.tasks.iter().any(|t| t.id == "self"));
    assert_eq!(v.requirements[0].id, "analysis");
}

#[test]
fn checkpoint_limit_parks_only_the_unfinished_branch_and_resume_keeps_the_graph() {
    let f = configured_fixture(true, false);
    plan(
        &f,
        vec![
            work("long", "role1", "analysis", &[]),
            work("sibling", "role2", "execution", &[]),
            work("end", "role3", "testing", &["long", "sibling"]),
        ],
        "general",
    );
    let mut current = launch(&f);
    let sibling = launch(&f);
    for i in 1..=6 {
        assert_eq!(current.attempt.task_id, "long");
        assert!(request_checkpoint(&f.store, "team", &current.attempt.run_id, 0).unwrap());
        finish_launch(
            &f,
            &current,
            TurnResult {
                status: "succeeded".into(),
                text: format!("保存阶段 {i} <lumo-checkpoint>partial</lumo-checkpoint>"),
                thread: None,
                goal: None,
            },
        );
        if i < 6 {
            current = launch(&f);
        }
    }
    let v = get(&f.store, "team").unwrap();
    assert_eq!(v.spec.team.status, "active");
    assert_eq!(v.spec.team.revision, 0);
    assert_eq!(v.spec.team.tasks.len(), 4);
    assert_eq!(v.requirements.len(), 3);
    assert!(dispatch(&f.store, "team").unwrap().is_none());
    finish_json(&f, &sibling, json!({"state":"continue","tasks":[]}));
    let parked = launch(&f);
    assert!(parked.attempt.run_id.is_empty());
    assert_eq!(get(&f.store, "team").unwrap().spec.team.status, "waiting");
    control(&f.store, "resume", "team", "session", "resume", None).unwrap();
    let resume = launch(&f);
    assert_eq!(resume.attempt.task_id, "long");
    assert!(resume.request.prompt.contains("保存阶段 6"));
    finish_json(&f, &resume, json!({"state":"continue","tasks":[]}));
    assert_eq!(launch(&f).attempt.task_id, "end");
}

#[test]
fn prearranged_review_rewrite_cycle_is_rejected_before_starting_the_writer() {
    let f = configured_fixture(true, false);
    let tasks = vec![
        task("v1", "role1", "write", &["summary.json"], &[]),
        work("check", "role3", "execution", &["v1"]),
        task("v2", "role1", "write", &["summary.json"], &["check"]),
        work("again", "role3", "execution", &["v2"]),
    ];
    plan(&f, tasks.clone(), "general");
    let value = get(&f.store, "team").unwrap();
    assert!(!value.spec.team.tasks.iter().any(|t| t.phase == "work"));
    assert!(launch(&f).request.prompt.contains("不要预排复核返工循环"));

    let different = configured_fixture(true, false);
    let mut scoped = tasks;
    scoped[2].paths = vec!["other.json".into()];
    plan(&different, scoped, "general");
    assert_eq!(launch(&different).attempt.task_id, "v1");
}

#[test]
fn review_can_reuse_a_registered_title_but_still_needs_the_real_file() {
    for remove in [true, false] {
        let f = configured_fixture(true, false);
        let reviewer = write_and_review(&f);
        let receipt = receipt_for(&f, "pass", true, "已检查文件");
        if remove {
            std::fs::remove_file(f.root.join("data.json")).unwrap();
        }
        finish_json(
            &f,
            &reviewer,
            json!({"state":"complete","tasks":[],
            "artifacts":[{"path":"data.json","summary":"复查数据"}],"review":receipt}),
        );
        let next = launch(&f);
        if remove {
            assert!(next.request.prompt.contains("声明的产物不存在"));
            assert!(get(&f.store, "team").unwrap().last_review.is_none());
        } else {
            assert!(next.request.prompt.contains("你的阶段：deliver"));
            let v = get(&f.store, "team").unwrap();
            assert_eq!(
                v.governance.unwrap().artifacts.last().unwrap().title,
                "文件"
            );
        }
    }
}

#[test]
fn disjoint_ready_triple_precedes_a_whole_project_lock_and_still_finishes_it() {
    let f = Fixture::new();
    let mut s = spec();
    s.team.tasks = vec![
        task("all", "role0", "write", &[], &[]),
        task("first", "role1", "write", &["a.json"], &[]),
        task("second", "role2", "write", &["b.json"], &[]),
        task("third", "role3", "write", &["c.json"], &[]),
    ];
    submit(&f.store, s).unwrap();
    let launches = [launch(&f), launch(&f), launch(&f)];
    assert_eq!(
        launches.each_ref().map(|l| l.attempt.task_id.as_str()),
        ["first", "second", "third"]
    );
    assert!(dispatch(&f.store, "team").unwrap().is_none());
    for l in &launches {
        finish_launch(&f, l, result("complete", vec![]));
    }
    assert_eq!(launch(&f).attempt.task_id, "all");
}

#[test]
fn review_evidence_reaches_manager_without_authorizing_a_malformed_task() {
    for suggestions in [
        json!([]),
        json!([task("wrong", "role1", "read-write", &["data.json"], &[])]),
    ] {
        let f = configured_fixture(true, false);
        let reviewer = write_and_review(&f);
        let receipt = receipt_for(
            &f,
            "changes_requested",
            false,
            "实测 rows=99，预期 4，修正后复算",
        );
        finish_json(
            &f,
            &reviewer,
            json!({"state":"continue","tasks":suggestions,"review":receipt}),
        );
        let manager = launch(&f);
        assert!(manager.request.prompt.contains("你的阶段：coordinate"));
        assert!(manager.request.prompt.contains("实测 rows=99"));
        let v = get(&f.store, "team").unwrap();
        assert!(!v.spec.team.tasks.iter().any(|t| t.id == "wrong"));
        assert_eq!(
            v.spec
                .team
                .tasks
                .iter()
                .filter(|t| t.phase == "review")
                .count(),
            1
        );
        assert_eq!(v.rework_rounds, 1);
        assert_eq!(v.stalled, 0);
        let bad = task("wrong", "role1", "read-write", &["data.json"], &[]);
        finish_json(&f, &manager, json!({"state":"continue","tasks":[bad]}));
        assert!(launch(&f).request.prompt.contains("你的阶段：coordinate"));
        assert!(!get(&f.store, "team")
            .unwrap()
            .spec
            .team
            .tasks
            .iter()
            .any(|t| t.id == "wrong"));
    }
}

#[test]
fn new_execution_notes_preserve_the_planned_brief_and_requirements() {
    let f = configured_fixture(true, false);
    plan(
        &f,
        vec![work("inspect", "role1", "analysis", &[])],
        "general",
    );
    let before = get(&f.store, "team").unwrap().governance.unwrap().brief;
    let worker = launch(&f);
    finish_json(&f, &worker, json!({"state":"continue","tasks":[]}));
    let manager = launch(&f);
    finish_json(
        &f,
        &manager,
        json!({"state":"continue","tasks":[work("write","role2","documentation",&["inspect"])],
        "brief":"已核对输入路径","requirements":[{"id":"new","description":"范围扩张","taskIds":["write"]}]}),
    );
    let worker = launch(&f);
    assert!(worker.request.prompt.contains(&before));
    assert!(worker.request.prompt.contains("已核对输入路径"));
    let v = get(&f.store, "team").unwrap();
    assert_eq!(v.requirements.len(), 1);
    assert_eq!(v.requirements[0].id, "inspect");
}

#[test]
fn missing_public_delivery_retries_only_the_final_response() {
    let f = configured_fixture(true, false);
    let reviewer = write_and_review(&f);
    let receipt = receipt_for(&f, "pass", true, "文件检查通过");
    finish_json(
        &f,
        &reviewer,
        json!({"state":"complete","tasks":[],"review":receipt}),
    );
    let delivery = launch(&f);
    let files = json!({"state":"complete","tasks":[],"artifacts":[{"path":"data.json","title":"数据文件"}]});
    finish_launch(
        &f,
        &delivery,
        TurnResult {
            status: "succeeded".into(),
            text: format!("<lumo-team>{files}</lumo-team>"),
            thread: None,
            goal: None,
        },
    );
    let corrected = launch(&f);
    assert!(corrected.request.prompt.contains("用户可见的交付结果"));
    assert!(corrected.request.prompt.contains("文件检查通过"));
    finish_json(&f, &corrected, files);
    let v = get(&f.store, "team").unwrap();
    assert_eq!(v.spec.team.status, "complete");
    assert_eq!(
        v.spec
            .team
            .tasks
            .iter()
            .filter(|t| t.phase == "review")
            .count(),
        1
    );
    assert_eq!(
        v.spec
            .team
            .tasks
            .iter()
            .filter(|t| t.phase == "work")
            .count(),
        1
    );
}

#[test]
fn waiting_for_an_answer_does_not_duplicate_a_late_worker_proposal() {
    let f = fixture();
    plan(
        &f,
        vec![
            work("a", "role1", "general", &[]),
            work("b", "role2", "general", &[]),
        ],
        "general",
    );
    let a = launch(&f);
    let b = launch(&f);
    finish_json(
        &f,
        &a,
        json!({"state":"continue","tasks":[work("next-a","role1","analysis",&[])]}),
    );
    let manager = launch(&f);
    finish_json(
        &f,
        &b,
        json!({"state":"continue","tasks":[work("next-b","role2","analysis",&[])]}),
    );
    finish_json(
        &f,
        &manager,
        json!({"state":"waiting","tasks":[],"interaction":{"kind":"question","question":"请确认缺失数据源"}}),
    );
    let v = get(&f.store, "team").unwrap();
    assert_eq!(v.spec.team.status, "waiting");
    let queue = v.governance.unwrap().proposals;
    assert_eq!(queue.len(), 2);
    assert_eq!(queue[1]["taskId"], "b");
}
