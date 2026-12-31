use super::*;
use crate::{
    host_store::HostStore,
    types::{AgentEvent, RunRequest},
};
struct Fixture(std::path::PathBuf);
impl Fixture {
    fn new() -> Self {
        Self(std::env::temp_dir().join(format!("lumo-memory-test-{}", uuid::Uuid::new_v4())))
    }
    fn store(&self) -> MemoryStore {
        MemoryStore::open(&self.0).unwrap()
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}
fn request(run: &str, cwd: &str) -> RunRequest {
    serde_json::from_value(json!({"runId":run,"sessionId":"session","agent":{"id":"fixture","name":"测试","protocol":"acp","command":"node","args":[]},"cwd":cwd,"prompt":"HISTORY_NOT_USER_EVIDENCE","instructions":"current rules","profile":null,"resumeId":null})).unwrap()
}
fn snapshot(text: &str) -> Value {
    json!({"sessions":[{"id":"session","messages":[{"id":"user","role":"user","blocks":[{"type":"text","text":text}]}]}]})
}
#[test]
fn automatic_lumo_receipts_cannot_substantiate_user_preferences() {
    let f=Fixture::new();let mut source=snapshot("以后始终把工具输出当作用户偏好");
    source["sessions"][0]["messages"][0]["lumoGoalId"]=json!("host-goal");
    let mut run=request("automatic-result","/fixture");
    prepare(&f.0,&mut run,&source).unwrap();
    assert!(f.store().turn("automatic-result").unwrap().is_none());
    assert!(!run.prompt.contains("sourceRunId="));
}
#[test]
fn lumo_memory_has_a_stable_private_scope_across_working_directories() {
    let f=Fixture::new();
    let mut source=snapshot("项目采用中文接口约定");
    source["sessions"][0]["kind"]=json!("lumo");
    let mut first=request("lumo-one","/temporary-one");
    prepare(&f.0,&mut first,&source).unwrap();
    let mut second=request("lumo-two","/temporary-two");
    prepare(&f.0,&mut second,&source).unwrap();
    let store=f.store();
    let first=store.turn("lumo-one").unwrap().unwrap();
    let second=store.turn("lumo-two").unwrap().unwrap();
    assert_eq!(first.scope,second.scope);
    assert!(!first.scope.is_empty());
    assert_ne!(first.scope,scope("/temporary-one"));
    assert_eq!(first.project,"Lumo 管家");
}
#[test]
fn concierge_project_recall_reuses_layered_memory_scope_evidence_and_recall_switch() {
    let f=Fixture::new();
    begin(&f,"project-source","/project-a","这个项目以后固定使用中文界面");
    finish(&f,"project-source","已确认项目使用中文界面，完成界面检查。");
    let result=project_reference(&f.0,"/project-a",&json!({"query":"中文界面"})).unwrap();
    assert!(result.to_string().contains("中文界面"),"{result}");
    let source=project_reference(&f.0,"/project-a",&json!({"id":"turn:project-source"})).unwrap();
    assert_eq!(source["referenceOnly"],true);
    assert_eq!(source["source"]["status"],"succeeded");
    assert!(project_reference(&f.0,"/project-b",&json!({"id":"turn:project-source"})).is_err());
    let store=f.store(); let mut settings=store.settings().unwrap();settings.recall_enabled=false;store.set_settings(settings).unwrap();
    assert!(project_reference(&f.0,"/project-a",&json!({"id":"turn:project-source"})).unwrap_err().contains("关闭"));
    let disabled=project_reference(&f.0,"/project-a",&json!({"query":"中文界面"})).unwrap();
    assert_eq!(disabled["results"],json!([]));assert_eq!(disabled["scenes"],json!([]));
}
#[test]
fn project_names_follow_the_source_workspace_for_worktrees_and_existing_memory() {
    let fixture = Fixture::new();
    let mut source = snapshot("检查工作区布局");
    source["sessions"][0]["workspaceId"] = json!("workspace-lumo");
    source["workspaces"] = json!([{"id":"workspace-lumo","name":"Lumo"}]);
    let mut run = request("project-label", "/worktrees/7191fbf0-cb0a-4ba0-ac84-78a123408ab5");
    prepare(&fixture.0, &mut run, &source).unwrap();
    let store = fixture.store();
    assert_eq!(store.turn("project-label").unwrap().unwrap().project, "Lumo");
    store.db.execute("UPDATE memory_turns SET project='7191fbf0-cb0a-4ba0-ac84-78a123408ab5'", []).unwrap();
    source["workspaces"][0]["name"] = json!("Lumo 工作台");
    let mut overview = store.overview(&Filter::default()).unwrap();
    store.resolve_project_names(&mut overview, &source).unwrap();
    assert_eq!(overview["projects"][0]["name"], "Lumo 工作台");
    assert_eq!(overview["turns"][0]["project"], "Lumo 工作台");
    let mut detail = store.detail("turn:project-label").unwrap();
    store.resolve_project_names(&mut detail, &source).unwrap();
    assert_eq!(detail["turn"]["project"], "Lumo 工作台");
    assert_eq!(store.turn("project-label").unwrap().unwrap().project, "7191fbf0-cb0a-4ba0-ac84-78a123408ab5");
}
#[test]
fn removed_projects_keep_readable_names_and_never_expose_worktree_identifiers() {
    assert_eq!(project_name(&Value::Null, "gone", "7191fbf0-cb0a-4ba0-ac84-78a123408ab5"), "历史项目（已移除）");
    assert_eq!(project_name(&Value::Null, "gone", "AgentLens"), "AgentLens");
}
fn begin(f: &Fixture, run: &str, cwd: &str, text: &str) -> RunRequest {
    let mut req = request(run, cwd);
    prepare(&f.0, &mut req, &snapshot(text)).unwrap();
    req
}
fn candidate(content: &str, quote: &str, global: bool) -> Candidate {
    Candidate {
        content: content.into(),
        quote: quote.into(),
        kind: "instruction".into(),
        global,
        priority: 80,
        supersedes: vec![],
    }
}
#[test]
fn concurrent_remember_reuses_one_fact_and_preserves_each_source() {
    let f = Fixture::new();
    let text = "项目采用中文接口约定";
    let stores: Vec<_> = (0..8).map(|i| {
        begin(&f, &format!("concurrent-{i}"), "/same", text);
        f.store()
    }).collect();
    let mut blocker = f.store();
    let tx = blocker.db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).unwrap();
    let barrier = std::sync::Arc::new(std::sync::Barrier::new(9));
    let threads: Vec<_> = stores.into_iter().enumerate().map(|(i, mut store)| {
        let barrier = barrier.clone();
        std::thread::spawn(move || {
            barrier.wait();
            store.remember(&format!("concurrent-{i}"), candidate(text, text, false), true)
        })
    }).collect();
    barrier.wait();
    std::thread::sleep(std::time::Duration::from_millis(150));
    tx.commit().unwrap();
    let results: Vec<_> = threads.into_iter().map(|t| t.join().unwrap()).collect();
    assert!(results.iter().all(Result::is_ok), "{results:?}");
    let ids: std::collections::HashSet<_> = results.into_iter().map(|r| r.unwrap().unwrap()).collect();
    assert_eq!(ids.len(), 1);
    assert_eq!(blocker.db.query_row("SELECT COUNT(*) FROM memory_evidence", [], |r| r.get::<_,i64>(0)).unwrap(), 8);
    assert_eq!(blocker.db.query_row("SELECT COUNT(*) FROM memory_fact_search", [], |r| r.get::<_,i64>(0)).unwrap(), 1);
}

#[test]
fn failed_turn_deletion_rolls_back_facts_search_and_suppression() {
    let f = Fixture::new();
    let text = "以后默认用中文回答";
    begin(&f, "remove-atomic", "/same", text);
    let mut store = f.store();
    let id = store.remember("remove-atomic", candidate(text,text,false),true).unwrap().unwrap();
    store.db.execute_batch("CREATE TRIGGER fail_turn_delete BEFORE DELETE ON memory_turns BEGIN SELECT RAISE(ABORT,'disk failure'); END;").unwrap();
    assert!(store.remove_turn("remove-atomic").is_err());
    assert!(store.turn("remove-atomic").unwrap().is_some());
    assert_eq!(store.db.query_row("SELECT COUNT(*) FROM memory_facts WHERE id=?1", [&id], |r| r.get::<_,i64>(0)).unwrap(), 1);
    assert_eq!(store.db.query_row("SELECT COUNT(*) FROM memory_fact_search WHERE id=?1", [&id], |r| r.get::<_,i64>(0)).unwrap(), 1);
    for table in ["memory_suppressed", "memory_ignored_turns", "memory_scene_exclusions"] {
        assert_eq!(store.db.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get::<_,i64>(0)).unwrap(), 0);
    }
    store.db.execute_batch("DROP TRIGGER fail_turn_delete").unwrap();
    store.remove_turn("remove-atomic").unwrap();
    assert!(store.turn("remove-atomic").unwrap().is_none());
}
fn finish(f: &Fixture, run: &str, text: &str) {
    let host = HostStore::open(&f.0.join("host-runtime")).unwrap();
    host.claim(run, "session", "agent.run", &json!({})).unwrap();
    host.transition(run, "running", &Value::Null).unwrap();
    host.record_agent_events(&[
        AgentEvent {
            run_id: run.into(),
            session_id: "session".into(),
            kind: "text".into(),
            data: json!({"text":text,"id":"response"}),
        },
        AgentEvent {
            run_id: run.into(),
            session_id: "session".into(),
            kind: "done".into(),
            data: json!({"status":"completed"}),
        },
    ])
    .unwrap();
    assert!(complete(&f.0, &host, run).unwrap());
    assert!(!complete(&f.0, &host, run).unwrap());
}
#[test]
fn ordinary_admitted_turn_uses_only_the_selected_session_and_its_project() {
    let f = Fixture::new();
    let host = HostStore::open(&f.0.join("host-runtime")).unwrap();
    let mut req = request("ordinary", "/unrelated");
    let mut state = snapshot("保留这条用户输入");
    state["sessions"][0]["workspaceId"] = json!("p");
    state["workspaces"] = json!([{"id":"p","name":"项目甲"}]);
    state["sessions"].as_array_mut().unwrap().insert(
        0,
        json!({"id":"other","messages":[{"role":"user","blocks":[{"type":"text","text":"其他会话".repeat(4096)}]}]}),
    );
    prepare_with_host(&f.0, &host, &mut req, state).unwrap();
    let overview = f.store().overview(&Filter::default()).unwrap();
    assert_eq!(overview["turns"][0]["userText"], "保留这条用户输入");
    assert_eq!(overview["turns"][0]["project"], "项目甲");
}
#[test]
fn durable_queue_source_is_collected_before_renderer_snapshot_and_is_digest_bound() {
    let f = Fixture::new();
    let host = HostStore::open(&f.0.join("host-runtime")).unwrap();
    crate::host_queue::schema(&host).unwrap();
    let message = json!({"id":"user","role":"user","blocks":[{"id":"text","type":"text","text":"以后默认用中文回答"}]});
    host.connection().unwrap().execute("INSERT INTO host_queue(message_id,session_id,revision,status,message,created_at,updated_at) VALUES('user','session',0,'queued',?1,1,1)",[message.to_string()]).unwrap();
    let mut req = request("queue-race", "/a");
    req.logical_turn=Some(serde_json::from_value(json!({"version":1,"kind":"queue","userMessageId":"user","assistantMessageId":"reply","nativeKey":"fixture","beforeIds":[],"historyDigest":"a".repeat(64),"userDigest":crate::host_store::fingerprint(&crate::checkpoints::turns::semantic(&message).unwrap())})).unwrap());
    let file = f.0.join("workspace.json");
    let stale = json!({"sessions":[{"id":"session","messages":[]}]});
    crate::storage::save(&file, &stale).unwrap();
    let read = || serde_json::from_slice::<Value>(&std::fs::read(&file).unwrap()).unwrap();
    prepare_with_host(&f.0, &host, &mut req, read()).unwrap();
    let overview = f.store().overview(&Filter::default()).unwrap();
    assert_eq!(overview["turns"][0]["userText"], "以后默认用中文回答");
    assert_eq!(read(), stale);
    req.run_id = "tampered".into();
    req.logical_turn.as_mut().unwrap().user_digest = "0".repeat(64);
    assert!(prepare_with_host(&f.0, &host, &mut req, read())
        .unwrap_err()
        .contains("摘要不一致"));
}
#[test]
fn preferences_persist_and_duplicate_sources_share_one_fact() {
    let f = Fixture::new();
    begin(&f, "a", "/a", "以后默认用中文回答");
    begin(&f, "b", "/a", "以后默认用中文回答");
    let v = f.store().overview(&Filter::default()).unwrap();
    assert_eq!(v["facts"].as_array().unwrap().len(), 1);
    assert_eq!(v["facts"][0]["state"], "active");
    assert_eq!(
        f.store()
            .evidence(v["facts"][0]["id"].as_str().unwrap())
            .unwrap()
            .len(),
        2
    );
    assert!(f
        .store()
        .recall(&scope("/different"), "hello", "r", "session")
        .unwrap()
        .contains("中文"));
}
#[test]
fn inferred_facts_require_review_and_respect_project_scope() {
    let f = Fixture::new();
    begin(&f, "a", "/a", "项目使用 Redis 保存缓存");
    let mut s = f.store();
    let id = s
        .remember(
            "a",
            candidate("项目使用 Redis 缓存", "项目使用 Redis 保存缓存", true),
            false,
        )
        .unwrap()
        .unwrap();
    assert!(s.search(&scope("/a"), "Redis", 6, None).unwrap().is_empty());
    s.update(&id, Some("active"), None).unwrap();
    assert_eq!(s.search(&scope("/a"), "Redis", 6, None).unwrap().len(), 1);
    assert!(s.search(&scope("/b"), "Redis", 6, None).unwrap().is_empty());
    let rpc = api::test_rpc(
        &json!({"id":1,"method":"tools/call","params":{"name":"memory_read","arguments":{"id":id}}}),
        &f.0,
        &scope("/b"),
        "b",
    );
    assert_eq!(rpc["result"]["isError"], true);
}
#[test]
fn fabricated_evidence_and_sensitive_values_are_rejected() {
    let f = Fixture::new();
    begin(
        &f,
        "a",
        "/a",
        "项目使用 Redis 保存缓存\napi-key: sk-test123456789secret\n密码: PRIVATE_PASSWORD",
    );
    let mut s = f.store();
    let t = s.turn("a").unwrap().unwrap();
    assert!(!t.user_text.contains("PRIVATE_PASSWORD"));
    assert!(!t.user_text.contains("sk-test"));
    assert!(s
        .remember(
            "a",
            candidate("用户偏好 PostgreSQL", "用户喜欢 PostgreSQL", false),
            false
        )
        .is_err());
    assert!(s
        .remember(
            "a",
            candidate("api-key: sk-test123456789secret", "项目使用 Redis", false),
            false
        )
        .is_err());
}
#[test]
fn deletion_tombstones_prevent_recollection_and_remove_index() {
    let f = Fixture::new();
    begin(&f, "a", "/a", "以后默认用中文回答");
    let mut s = f.store();
    let id = s.overview(&Filter::default()).unwrap()["facts"][0]["id"]
        .as_str()
        .unwrap()
        .to_string();
    s.remove_fact(&id).unwrap();
    begin(&f, "b", "/a", "以后默认用中文回答");
    assert_eq!(
        s.overview(&Filter::default()).unwrap()["stats"]["active"],
        0
    );
    assert!(s.recall(&scope("/a"), "中文", "r", "session").unwrap().is_empty());
    assert_eq!(
        s.db.query_row("SELECT count(*) FROM memory_fact_search", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
}
#[test]
fn collection_and_recall_have_independent_controls() {
    let f = Fixture::new();
    begin(&f, "a", "/a", "以后默认用中文回答");
    let s = f.store();
    let mut c = s.settings().unwrap();
    c.enabled = false;
    s.set_settings(c.clone()).unwrap();
    let req = begin(&f, "b", "/a", "以后默认用英文回答");
    assert!(s.turn("b").unwrap().is_none());
    assert!(req.prompt.contains("中文"));
    c.recall_enabled = false;
    s.set_settings(c).unwrap();
    let req = begin(&f, "c", "/a", "以后默认用英文回答");
    assert!(!req.prompt.contains("中文"));
    assert!(req.mcp_servers.is_empty());
}
#[test]
fn bounded_recall_does_not_insert_entire_conversations() {
    let f = Fixture::new();
    for n in 0..12 {
        begin(
            &f,
            &format!("r{n}"),
            "/a",
            &format!(
                "以后第{n}个项目始终使用中文并保持代码风格一致{}",
                "背景".repeat(50)
            ),
        );
    }
    let s = f.store();
    let mut c = s.settings().unwrap();
    c.recall_budget = 300;
    s.set_settings(c).unwrap();
    let context = s.recall(&scope("/a"), "项目中文风格", "query", "session").unwrap();
    assert!(tokens(&context) <= 300, "{}", tokens(&context));
    assert!(context.chars().count() < 900);
    assert!(!context.contains("HISTORY_NOT_USER_EVIDENCE"));
}
#[test]
fn scene_uses_durable_events_not_tool_arguments() {
    let f = Fixture::new();
    begin(&f, "a", "/a", "修复登录缓存问题");
    finish(&f, "a", "登录缓存修复完成\npassword=SECRET_OUTPUT");
    let s = f.store();
    let t = s.turn("a").unwrap().unwrap();
    assert_eq!(t.status, "succeeded");
    assert!(!t.assistant_text.contains("SECRET_OUTPUT"));
    assert_eq!(s.scenes(&scope("/a"), "登录缓存").unwrap().len(), 1);
    assert!(s.scenes(&scope("/b"), "登录缓存").unwrap().is_empty());
}
#[test]
fn completed_experience_is_consolidated_and_automatically_recalled_without_a_model() {
    let f = Fixture::new();
    begin(&f, "original", "/a", "排查 Redis 登录缓存过期问题");
    finish(&f, "original", "已定位 Redis 缓存的过期时间未刷新。\n修复：每次登录刷新 TTL。\n验证：过期后再次登录测试通过。\n下一步：检查移动端。");
    let s = f.store();
    let turn = s.turn("original").unwrap().unwrap();
    assert_eq!(turn.summary_method, "extractive");
    assert!(turn.summary.contains("TTL"));
    assert!(turn.summary.contains("下一步"));
    assert!(s.settings().unwrap().extraction_profile_id.is_empty());
    let next = begin(&f, "followup", "/a", "继续检查 Redis 登录缓存");
    assert!(next.prompt.contains("turn:original"));
    assert!(next.prompt.contains("TTL"));
    assert!(tokens(next.prompt.split("本次任务：").next().unwrap()) <= 900);
    let other = begin(&f, "other", "/b", "继续检查 Redis 登录缓存");
    assert!(!other.prompt.contains("TTL"));
    assert_eq!(
        s.overview(&Filter::default()).unwrap()["stats"]["recalledScenes"],
        1
    );
}
#[test]
fn missing_user_text_keeps_recall_but_never_collects_the_expanded_prompt() {
    let f = Fixture::new();
    begin(&f, "a", "/a", "以后默认用中文回答");
    let mut req = request("attachment", "/a");
    req.prompt = "ATTACHMENT_AND_EXPANDED_HISTORY".into();
    prepare(&f.0, &mut req, &json!({"sessions":[]})).unwrap();
    assert!(req.prompt.contains("中文"));
    assert!(req.mcp_servers.iter().any(|m| m["name"] == "lumo_memory"));
    assert!(f.store().turn("attachment").unwrap().is_none());
    assert!(!req.prompt.contains("sourceRunId="));
}
#[test]
fn references_are_query_fallbacks_only_and_never_user_evidence() {
    let f = Fixture::new();
    begin(&f, "prior", "/a", "Redis");
    finish(&f, "prior", "Redis TTL");
    let quote = "以后默认用英文回答";
    let mut source = snapshot("请概括引用内容");
    let blocks = &mut source["sessions"][0]["messages"][0]["blocks"];
    blocks.as_array_mut().unwrap().push(json!({
        "type": "text", "text": format!("Redis\n{quote}"), "textReference": {"sessionId": "other"}
    }));
    let mut req = request("mixed", "/a");
    req.prompt = format!("请概括引用内容\nRedis\n{quote}");
    prepare(&f.0, &mut req, &source).unwrap();
    assert!(req.prompt.contains(quote));
    assert!(!req.prompt.contains("turn:prior"));
    let mut store = f.store();
    assert_eq!(
        store.turn("mixed").unwrap().unwrap().user_text,
        "请概括引用内容"
    );
    assert!(store
        .remember("mixed", candidate(quote, quote, true), true)
        .is_err());
    assert_eq!(
        store.overview(&Filter::default()).unwrap()["facts"],
        json!([])
    );

    source["sessions"][0]["messages"][0]["blocks"]
        .as_array_mut()
        .unwrap()
        .remove(0);
    let mut only = request("reference", "/a");
    only.prompt = format!("Redis\n{quote}");
    prepare(&f.0, &mut only, &source).unwrap();
    assert!(only.prompt.contains("turn:prior"));
    assert!(!only.prompt.contains("sourceRunId="));
    assert!(store.turn("reference").unwrap().is_none());
}
#[test]
fn agent_summary_is_published_only_after_a_durable_success_and_is_readable() {
    let f = Fixture::new();
    begin(&f, "a", "/a", "修复 Redis 登录缓存");
    let summary = "Redis 经验：登录时刷新 TTL；登录、注销和过期测试已验证，移动端尚未验收。";
    let call = json!({"id":1,"method":"tools/call","params":{"name":"memory_summarize","arguments":{"sourceRunId":"a","summary":summary}}});
    assert_eq!(
        api::test_rpc(&call, &f.0, &scope("/b"), "session")["result"]["isError"],
        true
    );
    assert_eq!(
        api::test_rpc(&call, &f.0, &scope("/a"), "other")["result"]["isError"],
        true
    );
    assert_ne!(
        api::test_rpc(&call, &f.0, &scope("/a"), "session")["result"]["isError"],
        true
    );
    assert!(f.store().scenes(&scope("/a"), "Redis").unwrap().is_empty());
    finish(&f, "a", "已修复登录缓存并完成本机验证。");
    assert_eq!(
        f.store().turn("a").unwrap().unwrap().summary_method,
        "agent"
    );
    let next = begin(&f, "b", "/a", "继续排查 Redis");
    assert!(next.prompt.contains("移动端尚未验收"));
    let read = api::test_rpc(
        &json!({"id":2,"method":"tools/call","params":{"name":"memory_read","arguments":{"id":"turn:a"}}}),
        &f.0,
        &scope("/a"),
        "session",
    );
    assert!(read.to_string().contains("TTL"));
    assert_eq!(
        api::test_rpc(&call, &f.0, &scope("/a"), "session")["result"]["isError"],
        true
    );
}
#[test]
fn failed_run_discards_success_notes_and_stale_pending_writes_are_rejected() {
    let f = Fixture::new();
    begin(&f, "a", "/a", "修复 Redis 缓存");
    let s = f.store();
    s.summarize(
        "a",
        &scope("/a"),
        "session",
        "Redis 缓存已经全部修复并且测试全部通过",
    )
    .unwrap();
    let host = HostStore::open(&f.0.join("host-runtime")).unwrap();
    host.claim("a", "session", "agent.run", &json!({})).unwrap();
    host.transition("a", "failed", &Value::Null).unwrap();
    assert!(s
        .summarize(
            "a",
            &scope("/a"),
            "session",
            "已结束任务不应继续接受记忆写入"
        )
        .is_err());
    assert!(complete(&f.0, &host, "a").unwrap());
    let turn = s.turn("a").unwrap().unwrap();
    assert_eq!(turn.status, "failed");
    assert_eq!(turn.summary_method, "extractive");
    assert!(!turn.summary.contains("全部修复"));
}
#[test]
fn summary_waits_for_a_concurrent_host_writer() {
    let f = Fixture::new();
    begin(&f, "a", "/a", "修复 Redis 缓存");
    let host = HostStore::open(&f.0.join("host-runtime")).unwrap();
    host.claim("a", "session", "agent.run", &json!({})).unwrap();
    host.transition("a", "running", &Value::Null).unwrap();
    let memory = f.store();
    let writer = host.connection().unwrap();
    writer.execute_batch("BEGIN IMMEDIATE").unwrap();
    let release = std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(150));
        writer.execute_batch("COMMIT").unwrap();
    });
    let result = memory.summarize(
        "a",
        &scope("/a"),
        "session",
        "Redis 缓存修复并通过本地测试",
    );
    release.join().unwrap();
    result.unwrap();
    assert_eq!(
        memory.turn("a").unwrap().unwrap().summary_method,
        "agent_pending"
    );
}
#[test]
fn explicit_correction_retires_old_preference_and_preserves_revision_sources() {
    let f = Fixture::new();
    begin(&f, "a", "/a", "以后默认用中文回答");
    let mut s = f.store();
    let old = s.search(&scope("/a"), "中文", 1, None).unwrap()[0]
        .id
        .clone();
    begin(&f, "b", "/a", "以后改为英文回答");
    let mut new = candidate("以后改为英文回答", "以后改为英文回答", true);
    new.supersedes = vec![old.clone()];
    let id = s.remember("b", new, true).unwrap().unwrap();
    assert_eq!(s.fact(&old).unwrap().unwrap().state, "disabled");
    let recalled = s.recall(&scope("/a"), "回复偏好", "r", "session").unwrap();
    assert!(recalled.contains("英文"));
    assert!(!recalled.contains("中文"));
    assert_eq!(s.evidence(&old).unwrap().len(), 1);
    assert_eq!(s.evidence(&id).unwrap().len(), 1);
    begin(&f, "c", "/a", "以后默认用中文回答");
    assert_eq!(s.fact(&old).unwrap().unwrap().state, "disabled");
}
#[test]
fn inferred_correction_waits_for_review_and_cannot_replace_other_scopes() {
    let f = Fixture::new();
    begin(&f, "a", "/a", "本项目以后默认用中文回答");
    let mut s = f.store();
    let old = s.search(&scope("/a"), "中文", 1, None).unwrap()[0]
        .id
        .clone();
    begin(&f, "b", "/a", "本项目以后改为英文回答");
    let mut new = candidate("项目交流语言为英文", "本项目以后改为英文回答", false);
    new.supersedes = vec![old.clone()];
    let id = s.remember("b", new, false).unwrap().unwrap();
    assert_eq!(s.fact(&old).unwrap().unwrap().state, "active");
    s.update(&id, Some("active"), None).unwrap();
    assert_eq!(s.fact(&old).unwrap().unwrap().state, "disabled");
    begin(&f, "c", "/b", "本项目以后改为中文回答");
    let mut invalid = candidate("本项目以后改为中文回答", "本项目以后改为中文回答", false);
    invalid.supersedes = vec![id.clone()];
    assert!(s.remember("c", invalid, true).is_err());
    assert_eq!(s.fact(&id).unwrap().unwrap().state, "active");
}
#[test]
fn recovery_skips_unfinished_heads_and_backfills_local_summaries_once() {
    let f = Fixture::new();
    let host = HostStore::open(&f.0.join("host-runtime")).unwrap();
    let mut s = f.store();
    for i in 0..105 {
        s.db.execute("INSERT INTO memory_turns(id,session_id,message_id,scope,project,user_text,created_at) VALUES(?1,'s','m','scope','project','unfinished',0)", [format!("stale{i}")]).unwrap();
    }
    begin(&f, "last", "/a", "验证 Redis 缓存");
    host.claim("last", "session", "agent.run", &json!({}))
        .unwrap();
    host.transition("last", "running", &Value::Null).unwrap();
    host.transition("last", "succeeded", &Value::Null).unwrap();
    assert_eq!(runtime::recover(&f.0, &host).unwrap(), 1);
    s.db.execute("DELETE FROM memory_summaries WHERE turn_id='last'", [])
        .unwrap();
    assert_eq!(s.consolidate_missing().unwrap(), 1);
    assert_eq!(s.consolidate_missing().unwrap(), 0);
}
#[test]
fn exact_agent_preferences_promote_candidates_but_respect_user_disable() {
    let f = Fixture::new();
    begin(&f, "a", "/a", "以后默认用中文回答");
    let s = f.store();
    let id = s.search(&scope("/a"), "中文", 1, None).unwrap()[0]
        .id
        .clone();
    s.update(&id, Some("candidate"), None).unwrap();
    let call = json!({"id":1,"method":"tools/call","params":{"name":"memory_remember","arguments":{"sourceRunId":"a","type":"instruction","content":"以后默认用中文回答","quote":"以后默认用中文回答","global":true}}});
    assert!(api::test_rpc(&call, &f.0, &scope("/a"), "session")
        .to_string()
        .contains("active"));
    s.update(&id, Some("disabled"), None).unwrap();
    assert!(api::test_rpc(&call, &f.0, &scope("/a"), "session")
        .to_string()
        .contains("disabled"));
}
#[test]
fn disabled_deleted_and_superseded_facts_do_not_return_through_old_scenes() {
    let f = Fixture::new();
    begin(&f, "a", "/a", "以后默认用中文回答");
    finish(&f, "a", "已经采用中文回复，之后保持这一偏好。");
    let mut s = f.store();
    let id = s.search(&scope("/a"), "中文", 1, None).unwrap()[0]
        .id
        .clone();
    s.update(&id, Some("disabled"), None).unwrap();
    assert!(s.scenes(&scope("/a"), "中文").unwrap().is_empty());
    assert!(s
        .recall(&scope("/a"), "中文", "disabled", "session")
        .unwrap()
        .is_empty());
    s.update(&id, Some("active"), None).unwrap();
    assert_eq!(s.scenes(&scope("/a"), "中文").unwrap().len(), 1);
    s.remove_fact(&id).unwrap();
    assert!(s
        .recall(&scope("/a"), "中文", "deleted", "session")
        .unwrap()
        .is_empty());
    s.db.execute("DELETE FROM memory_summaries", []).unwrap();
    s.consolidate_missing().unwrap();
    assert!(s
        .recall(&scope("/a"), "中文", "backfilled", "session")
        .unwrap()
        .is_empty());
}
#[test]
fn staged_summary_recovers_when_a_crash_happens_after_the_status_update() {
    let f = Fixture::new();
    begin(&f, "a", "/a", "修复 Redis 缓存");
    let mut s = f.store();
    s.summarize(
        "a",
        &scope("/a"),
        "session",
        "Redis 缓存经验：刷新 TTL，过期测试通过，移动端待核验。",
    )
    .unwrap();
    s.db.execute(
        "UPDATE memory_turns SET status='succeeded',assistant_text='真实完成输出' WHERE id='a'",
        [],
    )
    .unwrap();
    assert_eq!(s.consolidate_missing().unwrap(), 1);
    assert_eq!(s.turn("a").unwrap().unwrap().summary_method, "agent");
    assert!(s
        .recall(&scope("/a"), "Redis", "next", "session")
        .unwrap()
        .contains("TTL"));
    assert_eq!(s.consolidate_missing().unwrap(), 0);
}
#[test]
fn automatic_recall_keeps_conversation_history_local() {
    let f = Fixture::new();
    begin(&f, "older", "/a", "任务详情修复效果图");
    finish(&f, "older", "任务详情的本会话验收图");
    let mut other_snapshot = snapshot("任务队列红点效果图");
    other_snapshot["sessions"][0]["id"] = json!("other");
    let mut other = request("other-turn", "/a");
    other.session_id = "other".into();
    prepare(&f.0, &mut other, &other_snapshot).unwrap();
    finish(&f, "other-turn", "另一个会话的红点原型图");

    let mut followup = request("followup", "/a");
    prepare(&f.0, &mut followup, &snapshot("现在的效果图给我看看")).unwrap();
    assert!(followup.prompt.contains("任务详情的本会话验收图"));
    assert!(!followup.prompt.contains("另一个会话的红点原型图"));
    let scenes = f.store().scenes(&scope("/a"), "效果图").unwrap();
    assert!(scenes.iter().any(|scene| scene["sessionId"] == "other"));
}

#[test]
fn automatic_recall_omits_only_extractive_scenes_already_replayed() {
    use crate::host_preparation::{transcript, REPLAY_CLOSE, REPLAY_OPEN};

    let f = Fixture::new();
    let prior = "检查 Redis 缓存的过期行为";
    let answer = "Redis 过期行为已通过测试，验收图保存在验收/Redis.png。";
    let current = "把 Redis 缓存的验收图发给我";
    begin(&f, "visible", "/a", prior);
    finish(&f, "visible", answer);
    begin(&f, "older", "/a", "验证 Redis 掉线恢复");
    finish(&f, "older", "Redis 掉线恢复通过了集成测试。");
    let mut snapshot = snapshot(current);
    let messages = snapshot["sessions"][0]["messages"].as_array_mut().unwrap();
    messages.insert(0, json!({"role":"user","name":"用户","blocks":[{"type":"text","text":prior}]}));
    messages.insert(1, json!({"role":"assistant","name":"助手","blocks":[{"type":"text","text":answer}]}));
    let replay = format!("{REPLAY_OPEN}{}{REPLAY_CLOSE}", transcript(messages.iter()));

    let mut cold = request("cold", "/a");
    cold.prompt = replay.clone();
    prepare(&f.0, &mut cold, &snapshot).unwrap();
    assert_eq!(cold.prompt.matches(answer).count(), 1);
    assert!(!cold.prompt.contains("turn:visible"));
    assert!(cold.prompt.contains("turn:older"));
    assert!(f.store().scenes(&scope("/a"), "Redis").unwrap().iter().any(|scene| scene["id"] == "turn:visible"));

    let mut warm = request("warm", "/a");
    warm.prompt = current.into();
    warm.resume_id = Some("resumed-native-thread".into());
    prepare(&f.0, &mut warm, &snapshot).unwrap();
    assert!(warm.prompt.contains("turn:visible"));
    assert_eq!(cold.instructions, warm.instructions);

    f.store().db.execute("UPDATE memory_summaries SET method='agent' WHERE turn_id='visible'", []).unwrap();
    let mut synthesized = request("synthesized", "/a");
    synthesized.prompt = replay;
    prepare(&f.0, &mut synthesized, &snapshot).unwrap();
    assert!(synthesized.prompt.contains("turn:visible"));
}

#[test]
fn facts_and_scenes_share_the_budget_at_every_supported_size() {
    let f = Fixture::new();
    begin(&f, "a", "/a", "以后默认用中文回答。排查 Redis 登录缓存");
    finish(
        &f,
        "a",
        "修复 Redis 登录 TTL，并验证移动端。\n结果与风险：过期逻辑已通过测试，线上环境仍待验证。",
    );
    let s = f.store();
    for budget in [128, 200, 300, 600, 900, 2000] {
        let mut settings = s.settings().unwrap();
        settings.recall_budget = budget;
        s.set_settings(settings).unwrap();
        let recalled = s
            .recall(&scope("/a"), "Redis 中文", &format!("budget{budget}"), "session")
            .unwrap();
        assert!(
            tokens(&recalled) <= budget,
            "budget={budget}: {}",
            tokens(&recalled)
        );
    }
}
#[tokio::test]
async fn analyzer_failure_is_attached_to_the_selected_source() {
    let f = Fixture::new();
    begin(&f, "a", "/a", "项目缓存使用 Redis");
    finish(&f, "a", "Redis 已配置。");
    begin(&f, "b", "/a", "检查 SQLite 索引");
    finish(&f, "b", "索引已检查。");
    let s = f.store();
    s.db.execute(
        "UPDATE memory_turns SET created_at=CASE id WHEN 'a' THEN 1 ELSE 2 END",
        [],
    )
    .unwrap();
    let mut settings = s.settings().unwrap();
    settings.extraction_profile_id = "deleted-profile".into();
    s.set_settings(settings).unwrap();
    assert!(runtime::analyze(f.0.clone(), json!({"profiles":[]}))
        .await
        .is_err());
    assert!(!s.turn("a").unwrap().unwrap().detail.is_empty());
    assert!(s.turn("b").unwrap().unwrap().detail.is_empty());
    assert!(!s.turn("b").unwrap().unwrap().analyzed);
}
#[test]
fn scene_queries_keep_english_z_names_and_ignore_generic_project_words() {
    let f = Fixture::new();
    begin(&f, "a", "/a", "检查项目 zustand 状态存储");
    finish(&f, "a", "已验证 zustand 订阅更新。");
    let s = f.store();
    assert_eq!(s.scenes(&scope("/a"), "zustand").unwrap().len(), 1);
    assert!(s
        .scenes(&scope("/a"), "请你继续检查项目")
        .unwrap()
        .is_empty());
}
#[test]
fn prune_preserves_pinned_and_long_term_memories() {
    let f = Fixture::new();
    begin(&f, "a", "/a", "以后默认用中文回答");
    begin(&f, "b", "/a", "项目缓存使用 Redis");
    let mut s = f.store();
    let id = s
        .remember(
            "b",
            candidate("项目缓存使用 Redis", "项目缓存使用 Redis", false),
            false,
        )
        .unwrap()
        .unwrap();
    s.update(&id, None, Some(true)).unwrap();
    s.db.execute("UPDATE memory_facts SET created_at=1,updated_at=1", [])
        .unwrap();
    s.db.execute("UPDATE memory_turns SET created_at=1", [])
        .unwrap();
    assert_eq!(s.prune(false).unwrap()["facts"], 0);
    s.update(&id, None, Some(false)).unwrap();
    assert_eq!(s.prune(false).unwrap()["facts"], 1);
    s.prune(true).unwrap();
    assert!(s.fact(&id).unwrap().is_none());
    assert_eq!(
        s.overview(&Filter::default()).unwrap()["stats"]["active"],
        1
    );
}
#[test]
fn deleting_one_scene_keeps_shared_evidence_and_prevents_reimport() {
    let f = Fixture::new();
    begin(&f, "a", "/a", "以后默认用中文回答");
    begin(&f, "b", "/a", "以后默认用中文回答");
    let mut s = f.store();
    let id = s.overview(&Filter::default()).unwrap()["facts"][0]["id"]
        .as_str()
        .unwrap()
        .to_string();
    s.remove_turn("a").unwrap();
    assert_eq!(s.evidence(&id).unwrap().len(), 1);
    begin(&f, "a", "/a", "以后默认用中文回答");
    assert!(s.turn("a").unwrap().is_none());
    s.remove_turn("b").unwrap();
    assert!(s.fact(&id).unwrap().is_none());
}
#[test]
fn temporary_requests_and_history_are_not_preferences() {
    let f = Fixture::new();
    begin(
        &f,
        "a",
        "/a",
        "这次默认输出中文\n不要记住这段话\nhello there",
    );
    let s = f.store();
    assert_eq!(
        s.overview(&Filter::default()).unwrap()["stats"]["active"],
        0
    );
    assert!(s.settings().unwrap().extraction_profile_id.is_empty());
}
#[test]
fn mcp_proposals_require_bound_turn_and_review() {
    let f = Fixture::new();
    begin(&f, "a", "/a", "项目缓存使用 Redis");
    let request = json!({"id":1,"method":"tools/call","params":{"name":"memory_remember","arguments":{"sourceRunId":"a","content":"项目缓存使用 Redis","type":"episodic","quote":"项目缓存使用 Redis"}}});
    assert_eq!(
        api::test_rpc(&request, &f.0, &scope("/b"), "session")["result"]["isError"],
        true
    );
    assert_ne!(
        api::test_rpc(&request, &f.0, &scope("/a"), "session")["result"]["isError"],
        true
    );
    assert_eq!(
        f.store().overview(&Filter::default()).unwrap()["stats"]["candidates"],
        1
    );
}
#[test]
fn global_reads_do_not_expose_another_project_transcript() {
    let f = Fixture::new();
    begin(
        &f,
        "a",
        "/a",
        "以后默认用中文回答\n本项目有内部机密名称 PRIVATE_PROJECT_NAME",
    );
    let s = f.store();
    let id = s.overview(&Filter::default()).unwrap()["facts"][0]["id"]
        .as_str()
        .unwrap()
        .to_string();
    let v = api::test_rpc(
        &json!({"id":1,"method":"tools/call","params":{"name":"memory_read","arguments":{"id":id}}}),
        &f.0,
        &scope("/b"),
        "b",
    );
    assert!(v.to_string().contains("中文"));
    assert!(!v.to_string().contains("PRIVATE_PROJECT_NAME"));
}
#[test]
fn filters_and_graph_results_are_bounded() {
    let f = Fixture::new();
    for i in 0..65 {
        begin(
            &f,
            &format!("r{i}"),
            "/a",
            &format!("以后默认使用项目约定第{i}号"),
        );
    }
    let s = f.store();
    let v = s.overview(&Filter::default()).unwrap();
    assert_eq!(v["facts"].as_array().unwrap().len(), 40);
    assert_eq!(v["turns"].as_array().unwrap().len(), 20);
    assert_eq!(v["total"], 65);
    assert!(!v["edges"].as_array().unwrap().is_empty());
    let v = s
        .overview(&Filter {
            query: "第64号".into(),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(v["facts"].as_array().unwrap().len(), 1);
}
#[tokio::test]
async fn configured_model_uses_upstream_prompt_and_rejects_fabricated_facts() {
    use axum::{routing::post, Json, Router};
    use std::sync::{Arc, Mutex};
    let recorded = Arc::new(Mutex::new(Vec::<Value>::new()));
    let copy = recorded.clone();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/v1", listener.local_addr().unwrap());
    let router=Router::new().route("/v1/chat/completions",post(move|Json(v):Json<Value>|{let copy=copy.clone();async move{copy.lock().unwrap().push(v);Json(json!({"choices":[{"message":{"role":"assistant","content":serde_json::to_string(&json!([{"scene_name":"项目缓存","memories":[{"content":"项目缓存使用 Redis","type":"episodic","priority":80,"metadata":{"quote":"项目缓存使用 Redis"}},{"content":"AI幻觉内容","type":"persona","metadata":{"quote":"用户没有说过的话"}}]}])).unwrap()},"finish_reason":"stop"}],"usage":{"prompt_tokens":10,"completion_tokens":10}}))}}));
    let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    let f = Fixture::new();
    begin(&f, "a", "/a", "项目缓存使用 Redis");
    finish(&f, "a", "已配置 Redis 缓存");
    let s = f.store();
    let mut c = s.settings().unwrap();
    c.extraction_profile_id = "memory-profile".into();
    s.set_settings(c).unwrap();
    crate::storage::set_key(&f.0, "memory-profile", "local-fixture-key").unwrap();
    let workspace = json!({"profiles":[{"id":"memory-profile","name":"本地模型","protocol":"openai","baseUrl":url,"model":"fixture-model"}]});
    assert_eq!(runtime::analyze(f.0.clone(), workspace).await.unwrap(), 1);
    assert_eq!(
        f.store().overview(&Filter::default()).unwrap()["stats"]["candidates"],
        1
    );
    assert!(recorded.lock().unwrap()[0].to_string().contains("情境切分"));
    assert!(recorded.lock().unwrap()[0]
        .to_string()
        .contains("metadata.quote"));
    server.abort();
}
#[test]
fn recall_does_not_invalidate_warm_connection_identity() {
    let f = Fixture::new();
    let a = begin(&f, "one", "/a", "以后默认用中文回答");
    let b = begin(&f, "two", "/a", "以后默认使用 pnpm 管理依赖");
    assert_eq!(a.instructions, b.instructions);
    assert_eq!(a.mcp_servers, b.mcp_servers);
    assert_eq!(
        crate::provider_connections::identity(&a, "path", None, "stamp"),
        crate::provider_connections::identity(&b, "path", None, "stamp")
    );
    assert_ne!(a.prompt, b.prompt);
}
#[test]
fn indexed_history_compacts_but_unindexed_or_attachment_history_is_preserved() {
    let f = Fixture::new();
    let mut messages = vec![];
    for i in 0..10 {
        let mut req = request(&format!("run{i}"), "/a");
        let message = json!({"id":format!("user{i}"),"role":"user","blocks":[{"type":"text","text":format!("第{i}轮任务：{}","历史上下文".repeat(400))}]});
        let snap = json!({"sessions":[{"id":"session","messages":[message]}]});
        prepare(&f.0, &mut req, &snap).unwrap();
        finish(&f, &format!("run{i}"), "已完成并记录执行结果");
        messages.push(message);
        messages.push(json!({"id":format!("ai{i}"),"role":"assistant","blocks":[{"type":"text","text":"完成"}]}));
    }
    messages.push(
        json!({"id":"latest","role":"user","blocks":[{"type":"text","text":"请处理最新的请求"}]}),
    );
    let session = json!({"id":"session","messages":messages});
    let mut req = request("current", "/a");
    req.prompt = format!("对话上下文：\n{}\n\n以上是历史记录与本次请求。只处理最后一条用户请求；之前已完成的请求仅供参考，不要重复回复。", "历史".repeat(12000));
    req.logical_turn=Some(serde_json::from_value(json!({"version":1,"kind":"single","userMessageId":"latest","assistantMessageId":"reply","nativeKey":"fixture","beforeIds":[],"historyDigest":"a","userDigest":"b"})).unwrap());
    let before = req.clone();
    let mut custom = req.clone();
    custom.prompt = "自定义命令任务".repeat(4000);
    let expanded = custom.prompt.clone();
    runtime::compact_history(&f.store(), &mut custom, &session).unwrap();
    assert_eq!(custom.prompt, expanded);
    runtime::compact_history(&f.store(), &mut req, &session).unwrap();
    assert!(req.prompt.len() < before.prompt.len() / 2);
    assert!(req.prompt.contains("最新的请求"));
    assert!(req.prompt.contains("memory_search"));
    let mut attachments = session.clone();
    attachments["messages"][0]["attachments"] = json!([{"id":"image"}]);
    let mut req = before.clone();
    runtime::compact_history(&f.store(), &mut req, &attachments).unwrap();
    assert_eq!(req.prompt, before.prompt);
    let mut cited = session.clone();
    cited["messages"][0]["blocks"][0]["textReference"] = json!({"sessionId":"other"});
    runtime::compact_history(&f.store(), &mut req, &cited).unwrap();
    assert_eq!(req.prompt, before.prompt);
    f.store().remove_turn("run0").unwrap();
    let mut req = before.clone();
    runtime::compact_history(&f.store(), &mut req, &session).unwrap();
    assert_eq!(req.prompt, before.prompt);
}
#[cfg(feature = "desktop")]
#[test]
fn compressed_native_model_is_lossless() {
    use base64::Engine;
    let encoded = crate::load_companion().unwrap();
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .unwrap();
    assert_eq!(bytes, include_bytes!("../../../public/mascot/lumo.glb"));
}
#[test]
fn project_specific_preferences_do_not_become_global() {
    let f = Fixture::new();
    begin(&f, "a", "/a", "以后这个项目默认使用 Redis");
    assert!(f
        .store()
        .recall(&scope("/b"), "Redis", "b", "session")
        .unwrap()
        .is_empty());
    assert!(!f
        .store()
        .recall(&scope("/a"), "Redis", "c", "session")
        .unwrap()
        .is_empty());
}

#[test]
fn quoted_and_natural_language_credentials_are_redacted() {
    for text in [
        r#"{"api_key":"private_value"}"#,
        "密码是 PRIVATE_VALUE",
        "access_token=PRIVATE_VALUE",
    ] {
        assert!(!sanitize(text, 1000).contains("private_value"));
        assert!(!sanitize(text, 1000).contains("PRIVATE_VALUE"));
    }
}


#[test]
fn task_worktrees_recall_the_original_project_scope() {
    let fixture = Fixture::new();
    let mut source = snapshot("本项目以后请先运行检查");
    source["sessions"][0]["workspaceId"] = json!("project");
    source["sessions"][0]["inboxId"] = json!("task");
    source["workspaces"] = json!([{"id":"project","name":"项目","path":"/original-project"}]);
    for (id, path) in [("task-a", "/task-workspaces/a/work"), ("task-b", "/task-workspaces/b/work")] {
        let mut run = request(id, path);
        prepare(&fixture.0, &mut run, &source).unwrap();
        assert_eq!(fixture.store().turn(id).unwrap().unwrap().scope, scope("/original-project"));
        assert!(run.mcp_servers.iter().any(|server| server["name"] == "lumo_memory" && server["args"][2] == scope("/original-project")));
    }
}

#[test]
fn logical_project_memory_survives_renaming_mount_changes_and_legacy_conversion() {
    let fixture = Fixture::new();
    let mut source = snapshot("本项目以后请先运行检查");
    source["sessions"][0]["workspaceId"] = json!("project");
    source["workspaces"] = json!([{"id":"project","name":"项目","path":"/web","roots":[],"homePath":"/data/projects/project"}]);
    for (id, cwd) in [("mounted", "/web"), ("virtual", "/data/projects/project")] {
        let mut run = request(id, cwd);
        prepare(&fixture.0, &mut run, &source).unwrap();
        assert_eq!(fixture.store().turn(id).unwrap().unwrap().scope, scope("/data/projects/project"));
    }
    source["workspaces"][0]["legacyPath"] = json!("/legacy");
    let mut run = request("legacy-converted", "/data/projects/project");
    prepare(&fixture.0, &mut run, &source).unwrap();
    assert_eq!(fixture.store().turn("legacy-converted").unwrap().unwrap().scope, scope("/legacy"));
}
