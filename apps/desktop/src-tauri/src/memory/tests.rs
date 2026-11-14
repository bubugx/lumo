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
    }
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
fn durable_queue_source_is_collected_before_renderer_snapshot_and_is_digest_bound() {
    let f = Fixture::new();
    let host = HostStore::open(&f.0.join("host-runtime")).unwrap();
    crate::host_queue::schema(&host).unwrap();
    let message = json!({"id":"user","role":"user","blocks":[{"id":"text","type":"text","text":"以后默认用中文回答"}]});
    host.connection().unwrap().execute("INSERT INTO host_queue(message_id,session_id,revision,status,message,created_at,updated_at) VALUES('user','session',0,'queued',?1,1,1)",[message.to_string()]).unwrap();
    let mut req = request("queue-race", "/a");
    req.logical_turn=Some(serde_json::from_value(json!({"version":1,"kind":"queue","userMessageId":"user","assistantMessageId":"reply","nativeKey":"fixture","beforeIds":[],"historyDigest":"a".repeat(64),"userDigest":crate::host_store::fingerprint(&crate::checkpoints::turns::semantic(&message).unwrap())})).unwrap());
    let stale = json!({"sessions":[{"id":"session","messages":[]}]});
    prepare_with_host(&f.0, &host, &mut req, &stale).unwrap();
    let overview = f.store().overview(&Filter::default()).unwrap();
    assert_eq!(overview["turns"][0]["userText"], "以后默认用中文回答");
    assert_eq!(stale["sessions"][0]["messages"], json!([]));
    req.run_id = "tampered".into();
    req.logical_turn.as_mut().unwrap().user_digest = "0".repeat(64);
    assert!(prepare_with_host(&f.0, &host, &mut req, &stale)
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
        .recall(&scope("/different"), "hello", "r")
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
    assert!(s.recall(&scope("/a"), "中文", "r").unwrap().is_empty());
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
    let context = s.recall(&scope("/a"), "项目中文风格", "query").unwrap();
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
    s.db.execute("UPDATE memory_turns SET created_at=1", []).unwrap();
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
    f.store().remove_turn("run0").unwrap();
    let mut req = before.clone();
    runtime::compact_history(&f.store(), &mut req, &session).unwrap();
    assert_eq!(req.prompt, before.prompt);
}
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
        .recall(&scope("/b"), "Redis", "b")
        .unwrap()
        .is_empty());
    assert!(!f
        .store()
        .recall(&scope("/a"), "Redis", "c")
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
