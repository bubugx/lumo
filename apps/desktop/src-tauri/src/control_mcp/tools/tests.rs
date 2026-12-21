use super::super::http::Tools;
use super::*;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use sha2::{Digest, Sha256};
use std::sync::Mutex;
mod execution;
const RESOURCE: &str = "http://127.0.0.1:3773/mcp";
#[test]
fn large_transcripts_and_event_pages_are_bounded_without_advancing_past_unreturned_events() {
    let s = Sandbox::new("lumo:read");
    {
        let mut snapshot = s.snapshot.lock().unwrap();
        snapshot["sessions"][0]["messages"]=json!((0..100).map(|i|json!({"id":format!("m{i}"),"role":"assistant","blocks":(0..8).map(|_|json!({"type":"text","text":"中".repeat(10_000)})).collect::<Vec<_>>()})).collect::<Vec<_>>());
    }
    s.tools
        .store
        .claim("large", "sa", "agent.run", &json!({}))
        .unwrap();
    for i in 0..25 {
        s.tools
            .store
            .append(
                "large",
                "agent.text",
                &json!({"id":format!("text{i}"),"text":"中".repeat(16_384),"delta":false}),
            )
            .unwrap();
    }
    let first = s
        .call("lumo_thread", json!({"threadId":"sa","limit":100}))
        .unwrap();
    assert!(first.to_string().len() < 300_000);
    assert_eq!(first["messagesTruncated"], true);
    assert_eq!(first["messages"][0]["contentTruncated"], true);
    let earlier = s
        .call(
            "lumo_thread",
            json!({"threadId":"sa","beforeMessageId":first["olderMessagesBefore"]}),
        )
        .unwrap();
    assert_ne!(first["messages"][0]["id"], earlier["messages"][0]["id"]);
    let mut page = first;
    let mut sequences = std::collections::BTreeSet::new();
    let mut pages = 0;
    loop {
        for event in page["events"].as_array().unwrap() {
            assert!(sequences.insert(event["sequence"].as_u64().unwrap()));
        }
        pages += 1;
        assert!(pages < 30);
        if page["hasMore"] != true {
            break;
        }
        let next = page["nextCursor"].as_u64().unwrap();
        page = s
            .call(
                "lumo_thread",
                json!({"threadId":"sa","cursor":next,"limit":100}),
            )
            .unwrap();
        assert!(page["nextCursor"].as_u64().unwrap() > next);
    }
    assert_eq!(sequences.len(), 25);
}
struct Sandbox {
    root: PathBuf,
    tools: HostTools,
    snapshot: Arc<Mutex<Value>>,
    context: auth::Context,
    refresh_token: String,
}
impl Sandbox {
    fn new(scopes: &str) -> Self {
        let root =
            std::env::temp_dir().join(format!("lumo-control-tools-{}", uuid::Uuid::new_v4()));
        for dir in ["project-a", "project-b", "private"] {
            std::fs::create_dir_all(root.join(dir)).unwrap()
        }
        let root = std::fs::canonicalize(root).unwrap();
        let store = HostStore::open(&root.join("private/host")).unwrap();
        auth::initialize(&store).unwrap();
        let callback = "http://127.0.0.1:5555/callback";
        let client = auth::register(&store, "工具验收", vec![callback.into()]).unwrap();
        let verifier = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~";
        let p = auth::begin(
            &store,
            &client.id,
            callback,
            RESOURCE,
            scopes,
            &URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes())),
            "S256",
            "test",
        )
        .unwrap();
        auth::approve(
            &store,
            &p.id,
            vec![auth::Project {
                id: "a".into(),
                name: "项目 A".into(),
                root: root.join("project-a").to_string_lossy().into(),
                file_path: None,
            }],
            scopes,
            "ask",
        )
        .unwrap();
        let code = match auth::poll(&store, &p.id, &p.poll_secret).unwrap() {
            auth::Poll::Ready { code, .. } => code,
            _ => panic!(),
        };
        let tokens =
            auth::exchange(&store, &code, &client.id, callback, RESOURCE, verifier).unwrap();
        let context = auth::authenticate(&store, &tokens.access_token, RESOURCE).unwrap();
        let snapshot = Arc::new(Mutex::new(
            json!({"version":1,"workspaces":[{"id":"a","name":"项目 A","path":root.join("project-a")},{"id":"b","name":"未授权 B","path":root.join("project-b")}],"sessions":[{"id":"sa","name":"允许的会话","workspaceId":"a","messages":[{"id":"m","role":"assistant","time":42,"blocks":[{"type":"text","text":"保存的回答"},{"type":"tool","input":{"key":"SECRET_TOOL_INPUT"}}]}],"nativeIds":{"codex":"SECRET_RESUME"}},{"id":"sb","workspaceId":"b","messages":[],"name":"SECRET_OTHER_THREAD"}],"agents":[{"id":"codex","name":"编程助手","command":"SECRET_COMMAND","env":{"API_KEY":"SECRET_ENV"}}],"profiles":[{"id":"model","name":"模型","model":"example","baseUrl":"SECRET_ENDPOINT","apiKey":"SECRET_API_KEY"}],"roles":[],"resources":[],"plugins":[],"hostEventCursor":0}),
        ));
        let source = snapshot.clone();
        let tools = HostTools {
            store,
            snapshot: Arc::new(move || Ok(source.lock().unwrap().clone())),
            private_roots: vec![root.join("private")],
            write: None,
        };
        Self {
            root,
            tools,
            snapshot,
            context,
            refresh_token: tokens.refresh_token,
        }
    }
    fn call(&self, name: &str, args: Value) -> Result<Value, String> {
        self.tools.call(&self.context, name, args)
    }
}
impl Drop for Sandbox {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}
#[test]
fn scoped_views_omit_secrets_and_foreign_sessions_and_reject_arbitrary_launch_arguments() {
    let s = Sandbox::new("lumo:read");
    let projects = s.call("lumo_projects", json!({})).unwrap();
    assert_eq!(projects["projects"].as_array().unwrap().len(), 1);
    assert_eq!(projects["projects"][0]["id"], "a");
    assert!(projects["projects"][0].get("root").is_none());
    let threads = s.call("lumo_threads", json!({"projectId":"a"})).unwrap();
    assert_eq!(threads["threads"][0]["id"], "sa");
    for (name, args) in [
        ("lumo_threads", json!({"projectId":"b"})),
        ("lumo_thread", json!({"threadId":"sb"})),
        ("lumo_thread", json!({"threadId":"sa","cwd":"/"})),
        ("lumo_providers", json!({"env":{}})),
        ("lumo_run", json!({"command":"echo unsafe"})),
    ] {
        assert!(s.call(name, args).is_err());
    }
    let providers = s.call("lumo_providers", json!({})).unwrap();
    let thread = s.call("lumo_thread", json!({"threadId":"sa"})).unwrap();
    assert_eq!(thread["messages"][0]["createdAt"], 42);
    assert_eq!(thread["messages"][0]["blocks"], json!(["保存的回答"]));
    assert!(!format!("{projects}{threads}{providers}{thread}").contains("SECRET"));
}
#[test]
fn live_events_and_receipts_are_read_from_host_and_not_stale_projection() {
    let s = Sandbox::new("lumo:read");
    s.tools
        .store
        .claim("run", "sa", "agent.run", &json!({"key":"SECRET_REQUEST"}))
        .unwrap();
    s.tools
        .store
        .append(
            "run",
            "agent.text",
            &json!({"id":"t","text":"实时输出","delta":true}),
        )
        .unwrap();
    s.tools.store.append("run","agent.tool",&json!({"id":"tool","name":"terminal","input":"SECRET_INPUT","output":"SECRET_OUTPUT","status":"running"})).unwrap();
    s.tools
        .store
        .append("run", "agent.log", &json!({"text":"SECRET_LOG"}))
        .unwrap();
    let thread = s
        .call("lumo_thread", json!({"threadId":"sa","limit":100}))
        .unwrap();
    assert_eq!(thread["events"].as_array().unwrap().len(), 2);
    assert_eq!(thread["events"][0]["data"]["text"], "实时输出");
    assert_eq!(thread["nextCursor"], s.tools.store.head().unwrap());
    assert!(!thread.to_string().contains("SECRET"));
    let next = s
        .call(
            "lumo_thread",
            json!({"threadId":"sa","cursor":thread["nextCursor"]}),
        )
        .unwrap();
    assert_eq!(next["events"], json!([]));
    let receipt = s
        .call("lumo_task", json!({"threadId":"sa","commandId":"run"}))
        .unwrap();
    assert_eq!(receipt["status"], "accepted");
    s.tools
        .store
        .transition("run", "running", &Value::Null)
        .unwrap();
    s.tools
        .store
        .transition("run", "succeeded", &json!({"key":"SECRET_RESULT"}))
        .unwrap();
    let receipt = s
        .call("lumo_task", json!({"threadId":"sa","commandId":"run"}))
        .unwrap();
    assert_eq!(receipt["status"], "succeeded");
    assert!(!receipt.to_string().contains("SECRET"));
    assert!(s
        .call("lumo_task", json!({"threadId":"sb","commandId":"run"}))
        .is_err());
    assert!(s
        .call("lumo_thread", json!({"threadId":"sa","cursor":999999}))
        .is_err());
}
#[test]
fn pagination_limits_and_project_root_changes_are_enforced() {
    let s = Sandbox::new("lumo:read");
    {
        let mut snap = s.snapshot.lock().unwrap();
        for i in 0..5 {
            snap["sessions"]
                .as_array_mut()
                .unwrap()
                .push(json!({"id":format!("s{i}"),"workspaceId":"a","messages":[]}));
        }
    }
    let first = s
        .call("lumo_threads", json!({"projectId":"a","limit":2}))
        .unwrap();
    assert_eq!(first["hasMore"], true);
    let second = s
        .call(
            "lumo_threads",
            json!({"projectId":"a","limit":2,"offset":first["nextOffset"]}),
        )
        .unwrap();
    assert_ne!(first["threads"][0]["id"], second["threads"][0]["id"]);
    for args in [
        json!({"threadId":"sa","limit":0}),
        json!({"threadId":"sa","limit":101}),
        json!({"threadId":"sa","cursor":-1}),
    ] {
        assert!(s.call("lumo_thread", args).is_err());
    }
    s.snapshot.lock().unwrap()["workspaces"][0]["path"] = json!(s.root.join("project-b"));
    assert_eq!(
        s.call("lumo_projects", json!({})).unwrap()["projects"],
        json!([])
    );
    assert!(s.call("lumo_thread", json!({"threadId":"sa"})).is_err());
}
#[test]
fn fresh_grant_scope_and_revoke_are_checked_even_for_existing_context() {
    let s = Sandbox::new("lumo:files");
    assert!(s.call("lumo_projects", json!({})).is_err());
    assert!(!s.tools.list(&s.context).to_string().contains("lumo_thread"));
    auth::revoke(&s.tools.store, &s.context.grant.id).unwrap();
    assert!(s
        .call("lumo_read_file", json!({"projectId":"a","path":"test.txt"}))
        .unwrap_err()
        .contains("撤销"));
}
#[test]
#[cfg(unix)]
fn file_reads_reject_escape_symlink_hardlink_private_binary_fifo_and_oversize() {
    use std::os::unix::fs::symlink;
    let s = Sandbox::new("lumo:files");
    let root = s.root.join("project-a");
    std::fs::write(root.join("readme.md"), "# 真实文件\n").unwrap();
    let read = |p: &str| s.call("lumo_read_file", json!({"projectId":"a","path":p}));
    assert_eq!(read("readme.md").unwrap()["text"], "# 真实文件\n");
    std::fs::write(s.root.join("project-b/secret.txt"), "outside").unwrap();
    symlink(s.root.join("project-b/secret.txt"), root.join("link.txt")).unwrap();
    symlink(s.root.join("project-b"), root.join("linked-dir")).unwrap();
    std::fs::hard_link(s.root.join("project-b/secret.txt"), root.join("hard.txt")).unwrap();
    std::fs::write(root.join("big.txt"), vec![b'x'; 128 * 1024 + 1]).unwrap();
    std::fs::write(root.join("binary"), [0, 1, 2]).unwrap();
    let fifo = std::ffi::CString::new(root.join("pipe").as_os_str().as_encoded_bytes()).unwrap();
    assert_eq!(unsafe { libc::mkfifo(fifo.as_ptr(), 0o600) }, 0);
    for p in [
        "../project-b/secret.txt",
        "/etc/passwd",
        "a\\b",
        "C:/file",
        "link.txt",
        "linked-dir/secret.txt",
        "hard.txt",
        "big.txt",
        "binary",
        "pipe",
    ] {
        assert!(read(p).is_err(), "{p}");
    }
    // A private root nested within a project is still excluded.
    std::fs::create_dir(root.join("private")).unwrap();
    std::fs::write(root.join("private/key"), "hidden").unwrap();
    assert!(files::read(
        &s.context.grant.projects[0],
        "private/key",
        &[root.join("private")]
    )
    .is_err());
    let mut pinned = s.context.grant.projects[0].clone();
    pinned.file_path = Some(root.join("readme.md").to_string_lossy().into());
    assert!(files::read(&pinned, "binary", &[]).is_err());
    assert!(files::read(&pinned, "readme.md", &[]).is_ok());
}

/// Exercises the same saved-file/native write adapter as production. The
/// mutex stands in for Hub.save_lock, never a fake OAuth/receipt response.
struct Writing {
    sandbox: Sandbox,
    file: PathBuf,
}

#[test]
fn proposals_require_their_own_scope_and_never_start_an_execution(){
    let s=Writing::new("lumo:propose");let store=&s.sandbox.tools.store;
    crate::host_queue::schema(store).unwrap();crate::task_inbox::schema(store).unwrap();
    let args=json!({"requestId":"proposal-one","projectId":"a","title":"外部检查发现","instruction":"修复并验证","evidence":"检查日志"});
    let first=writes::propose(store,&s.file,&s.sandbox.context,args.clone()).unwrap();
    assert_eq!(first["state"],"pending");assert_eq!(first["stage"],"clarify");assert_eq!(first,writes::propose(store,&s.file,&s.sandbox.context,args.clone()).unwrap());
    let mut outside=args.clone();outside["projectId"]=json!("outside");assert!(writes::propose(store,&s.file,&s.sandbox.context,outside).is_err());
    assert_eq!(store.connection().unwrap().query_row("SELECT COUNT(*) FROM host_queue",[],|r|r.get::<_,i64>(0)).unwrap(),0);
    assert_eq!(store.connection().unwrap().query_row("SELECT COUNT(*) FROM task_inbox",[],|r|r.get::<_,i64>(0)).unwrap(),1);
    let denied=Writing::new("lumo:read");crate::task_inbox::schema(&denied.sandbox.tools.store).unwrap();assert!(writes::propose(&denied.sandbox.tools.store,&denied.file,&denied.sandbox.context,args).is_err());
}

#[test]
fn external_task_stage_requires_the_matching_scope_and_evidence() {
    let s = Writing::new("lumo:propose lumo:task-record");
    let store = &s.sandbox.tools.store;
    crate::host_queue::schema(store).unwrap();
    crate::task_inbox::schema(store).unwrap();
    let submit = |args| writes::propose(store, &s.file, &s.sandbox.context, args);
    let payload = json!({
        "requestId": "external-1",
        "projectId": "a",
        "title": "自建流程结果",
        "instruction": "核对每次导入结果",
    });
    for stage in ["clarify", "ready", "running", "review", "done"] {
        let mut body = payload.clone();
        body["requestId"] = json!(format!("external-{stage}"));
        body["stage"] = json!(stage);
        if stage == "ready" {
            assert!(submit(body.clone()).is_err());
            body["agentId"] = json!("missing");
            assert!(submit(body.clone()).is_err());
            body["agentId"] = json!("codex");
        }
        if matches!(stage, "running" | "review" | "done") {
            assert!(submit(body.clone()).is_err());
            body["evidence"] = json!("自建服务报告 #17");
        }
        let receipt = submit(body.clone()).unwrap();
        assert_eq!(receipt["stage"], stage);
        assert_eq!(submit(body.clone()).unwrap()["id"], receipt["id"]);
        body["title"] = json!("同一请求更改标题");
        assert!(submit(body).is_err());
    }

    for (scope, stage) in [("lumo:propose", "done"), ("lumo:task-record", "clarify")] {
        let restricted = Writing::new(scope);
        let store = &restricted.sandbox.tools.store;
        crate::task_inbox::schema(store).unwrap();
        let mut body = payload.clone();
        body["stage"] = json!(stage);
        body["evidence"] = json!("自建服务报告 #17");
        assert!(writes::propose(store, &restricted.file, &restricted.sandbox.context, body).is_err());
    }

    let db = store.connection().unwrap();
    assert_eq!(db.query_row("SELECT COUNT(*) FROM task_inbox", [], |row| row.get::<_, i64>(0)).unwrap(), 5);
    assert_eq!(db.query_row("SELECT COUNT(*) FROM host_queue", [], |row| row.get::<_, i64>(0)).unwrap(), 0);
}
impl Writing {
    fn new(scopes: &str) -> Self {
        let sandbox = Sandbox::new(scopes);
        writes::initialize(&sandbox.tools.store).unwrap();
        let file = sandbox.root.join("private/workspace.json");
        let snapshot = sandbox.snapshot.lock().unwrap();
        crate::host_snapshot::save(&file, &sandbox.tools.store, &mut snapshot.clone()).unwrap();
        drop(snapshot);
        Self { sandbox, file }
    }
    fn create(&self, args: Value) -> Result<writes::Created, String> {
        let mut saved = self.sandbox.snapshot.lock().unwrap();
        let created = writes::create(
            &self.sandbox.tools.store,
            &self.file,
            &self.sandbox.context,
            args,
        )?;
        *saved = crate::host_snapshot::load(&self.file, &self.sandbox.tools.store)?;
        Ok(created)
    }
    fn args(&self, id: &str) -> Value {
        json!({"requestId":id,"projectId":"a","agentId":"codex","profileId":"model","name":"外部验收任务"})
    }
}

#[test]
fn native_creation_persists_safe_empty_thread_without_consuming_unread_events_or_navigation() {
    let s = Writing::new("lumo:create lumo:read");
    let store = &s.sandbox.tools.store;
    store.claim("live", "sa", "agent.run", &json!({})).unwrap();
    store
        .append(
            "live",
            "agent.text",
            &json!({"id":"reply","text":"实时输出","delta":true}),
        )
        .unwrap();
    let created = s.create(s.args("one")).unwrap();
    assert!(created.event.is_some());
    let saved = crate::host_snapshot::load(&s.file, store).unwrap();
    assert_eq!(saved["hostEventCursor"], 0);
    assert_eq!(saved["hostSessionRevision"], 1);
    let session = array(&saved, "sessions")
        .iter()
        .find(|v| v["id"] == created.value["threadId"])
        .unwrap();
    assert_eq!(session["permissionMode"], "ask");
    assert_eq!(session["mode"], "single");
    assert_eq!(session["messages"], json!([]));
    assert_eq!(session["nativeIds"], json!({}));
    assert_eq!(session["workspaceId"], "a");
    assert!(!session.to_string().contains("SECRET"));
    assert_eq!(
        saved["sessions"][0],
        s.sandbox.snapshot.lock().unwrap()["sessions"][0]
    );
    assert!(store.checkpoint().unwrap().is_none());
    assert_eq!(
        store
            .replay(0, None, 100)
            .unwrap()
            .events
            .iter()
            .filter(|e| e.kind == "agent.text")
            .count(),
        1
    );
    assert_eq!(
        store
            .connection()
            .unwrap()
            .query_row(
                "SELECT COUNT(*) FROM host_commands WHERE kind='agent.run'",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
        1,
        "creation did not start another Agent"
    );
    assert_eq!(
        auth::audit(store)
            .unwrap()
            .iter()
            .filter(|v| v.action == "thread.created")
            .count(),
        1
    );
    assert_eq!(s.create(s.args("one")).unwrap().value, created.value);
}

#[test]
fn creation_retry_never_resurrects_a_deleted_thread_and_receipts_survive_compaction() {
    let s = Writing::new("lumo:create");
    let result = s.create(s.args("one")).unwrap().value;
    {
        let mut snapshot = s.sandbox.snapshot.lock().unwrap();
        snapshot["sessions"]
            .as_array_mut()
            .unwrap()
            .retain(|v| v["id"] != result["threadId"]);
        snapshot["hostEventCursor"] = json!(s.sandbox.tools.store.head().unwrap());
        crate::host_snapshot::save(&s.file, &s.sandbox.tools.store, &mut snapshot.clone()).unwrap();
        crate::host_snapshot::compact(&s.file, &s.sandbox.tools.store, 0).unwrap();
    }
    let retried = s.create(s.args("one")).unwrap();
    assert!(retried.event.is_none());
    assert_eq!(retried.value["threadId"], result["threadId"]);
    assert_eq!(retried.value["threadExists"], false);
    let mut different = s.args("one");
    different["name"] = json!("其他任务");
    assert!(s.create(different).unwrap_err().contains("不同内容"));
    let mut different = s.args("one");
    different["agentId"] = json!("removed");
    assert!(s.create(different).is_err());
}

#[test]
fn creation_scope_project_config_and_unknown_launch_fields_are_enforced() {
    let read = Writing::new("lumo:read");
    assert!(read.create(read.args("forbidden")).is_err());
    assert_eq!(read.sandbox.tools.store.head().unwrap(), 0);
    let s = Writing::new("lumo:create");
    let base = s.args("bad");
    for (key, value) in [
        ("projectId", json!("b")),
        ("agentId", json!("removed")),
        ("profileId", json!("removed")),
        ("name", json!(" ")),
        ("permissionMode", json!("full")),
        ("cwd", json!("/")),
        ("request", json!({"command":"unsafe"})),
        ("env", json!({"API_KEY":"secret"})),
    ] {
        let mut bad = base.clone();
        bad[key] = value;
        assert!(s.create(bad).is_err(), "{key}");
    }
    assert_eq!(s.sandbox.tools.store.head().unwrap(), 0);
    auth::revoke(&s.sandbox.tools.store, &s.sandbox.context.grant.id).unwrap();
    assert!(s.create(base).unwrap_err().contains("撤销"));
}

#[test]
fn creation_audit_failure_rolls_back_receipt_revision_event_and_delta_together() {
    let s = Writing::new("lumo:create");
    s.sandbox.tools.store.connection().unwrap().execute_batch("CREATE TRIGGER fail_creation_audit BEFORE INSERT ON control_oauth_audit WHEN NEW.action='thread.created' BEGIN SELECT RAISE(ABORT,'QA disk failure'); END;").unwrap();
    assert!(s.create(s.args("one")).is_err());
    assert_eq!(s.sandbox.tools.store.head().unwrap(), 0);
    let db = s.sandbox.tools.store.connection().unwrap();
    for table in [
        "control_requests",
        "host_commands",
        "host_session_creations",
    ] {
        assert_eq!(
            db.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
    }
    assert!(crate::host_snapshot::load(&s.file, &s.sandbox.tools.store)
        .unwrap()
        .get("hostSessionRevision")
        .is_none());
    db.execute("DROP TRIGGER fail_creation_audit", []).unwrap();
    assert!(s.create(s.args("one")).is_ok());
}

#[test]
fn simultaneous_duplicate_creations_are_serialized_at_the_native_save_boundary() {
    let s = Arc::new(Writing::new("lumo:create"));
    let gate = Arc::new(std::sync::Barrier::new(8));
    let threads: Vec<_> = (0..8)
        .map(|_| {
            let s = s.clone();
            let gate = gate.clone();
            std::thread::spawn(move || {
                gate.wait();
                s.create(s.args("same")).unwrap()
            })
        })
        .collect();
    let results: Vec<_> = threads.into_iter().map(|t| t.join().unwrap()).collect();
    assert_eq!(results.iter().filter(|v| v.event.is_some()).count(), 1);
    assert!(results.iter().all(|v| v.value == results[0].value));
    assert_eq!(s.sandbox.tools.store.head().unwrap(), 1);
    let snapshot = crate::host_snapshot::load(&s.file, &s.sandbox.tools.store).unwrap();
    assert_eq!(array(&snapshot, "sessions").len(), 3);
}

#[test]
fn refreshed_access_keeps_creation_identity_and_scope_reduction_blocks_old_contexts() {
    let s = Writing::new("lumo:create lumo:read");
    let first = s.create(s.args("refresh")).unwrap().value;
    let token = auth::refresh(
        &s.sandbox.tools.store,
        &s.sandbox.refresh_token,
        &s.sandbox.context.grant.client_id,
        RESOURCE,
        None,
    )
    .unwrap();
    let context =
        auth::authenticate(&s.sandbox.tools.store, &token.access_token, RESOURCE).unwrap();
    let retried =
        writes::create(&s.sandbox.tools.store, &s.file, &context, s.args("refresh")).unwrap();
    assert_eq!(first, retried.value);
    assert!(retried.event.is_none());
    auth::refresh(
        &s.sandbox.tools.store,
        &token.refresh_token,
        &context.grant.client_id,
        RESOURCE,
        Some("lumo:read"),
    )
    .unwrap();
    assert!(s.create(s.args("next")).is_err());
    assert!(writes::create(&s.sandbox.tools.store, &s.file, &context, s.args("next")).is_err());
    assert_eq!(s.sandbox.tools.store.head().unwrap(), 1);
}

#[test]
fn creation_rejects_an_authorized_directory_replaced_by_an_ordinary_file() {
    let s = Writing::new("lumo:create");
    let directory = s.sandbox.root.join("project-a");
    std::fs::remove_dir(&directory).unwrap();
    std::fs::write(&directory, "目录已替换").unwrap();
    assert!(s
        .create(s.args("not-directory"))
        .unwrap_err()
        .contains("目录已不可用"));
    assert_eq!(s.sandbox.tools.store.head().unwrap(), 0);
}
