use super::*;
use crate::checkpoints::activity::{self, native};

#[tokio::test]
async fn every_protocol_registers_actual_native_ids_and_rejects_a_different_resumed_thread() {
    let _pool = pool_test_lock().lock().await;
    let root = std::env::temp_dir().join(format!("lumo-native-protocols-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(root.join("empty")).unwrap();
    assert!(std::process::Command::new("git")
        .arg("init")
        .current_dir(&root)
        .output()
        .unwrap()
        .status
        .success());
    let store = crate::host_store::HostStore::open(&root.join("host")).unwrap();
    crate::checkpoints::schema(&store).unwrap();
    let fixture = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../tests/fixtures/native-context-peer.mjs");
    for protocol in ["codex", "claude", "acp", "zcode"] {
        let mut req:RunRequest=serde_json::from_value(json!({"runId":uuid::Uuid::new_v4().to_string(),"sessionId":format!("{protocol}-guarded"),
            "cwd":root,"prompt":"first","permissionMode":"ask","agent":{"id":protocol,"name":protocol,"command":"node","args":[fixture],"protocol":protocol,
                "env":{"CODEX_HOME":root.join("empty"),"CLAUDE_CONFIG_DIR":root.join("empty")}}})).unwrap();
        for round in 0..3 {
            req.run_id = uuid::Uuid::new_v4().to_string();
            if round > 0 {
                req.resume_id = Some("native-context-thread".into());
            }
            if round == 2 {
                req.agent
                    .env
                    .insert("LUMO_QA_NATIVE_THREAD".into(), "unexpected-thread".into());
                crate::provider_connections::invalidate_account(&req.agent);
            }
            let (lease, fence) = start(&store, &req);
            let (p, rx) = launch(req.clone(), fence).await;
            if let Err(error) = execute(p.clone()).await {
                p.finish(json!({"status":"error","error":error}));
            }
            let events = collect(&p, rx, true).await;
            if round < 2 {
                assert_eq!(
                    events.last().unwrap().data["status"],
                    "completed",
                    "{protocol}: {events:?}"
                );
                assert!(events
                    .iter()
                    .any(|e| e.kind == "session" && e.data["id"] == "native-context-thread"));
            } else {
                assert_eq!(
                    events.last().unwrap().data["status"],
                    "error",
                    "{protocol}: {events:?}"
                );
                assert!(events.last().unwrap().data["error"]
                    .as_str()
                    .unwrap()
                    .contains("不一致"));
                assert!(
                    !events.iter().any(|e| e.kind == "session"),
                    "incorrect native ID escaped to UI"
                );
            }
            lease.complete().unwrap();
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        crate::provider_connections::invalidate_account(&req.agent);
    }
    activity::cleanup_test_scope(root.to_str().unwrap());
    let _ = std::fs::remove_dir_all(root);
}

fn start(
    store: &crate::host_store::HostStore,
    request: &RunRequest,
) -> (activity::Lease, Arc<dyn context::NativeContext>) {
    store
        .claim(
            &request.run_id,
            &request.session_id,
            "agent.run",
            &json!({}),
        )
        .unwrap();
    let lease = activity::run(store, &request.cwd, &request.run_id, &request.session_id)
        .unwrap()
        .unwrap();
    let fence = native::admit(Some(&lease), store, request)
        .unwrap()
        .unwrap();
    (lease, fence)
}
async fn launch(
    request: RunRequest,
    fence: Arc<dyn context::NativeContext>,
) -> (Arc<Process>, mpsc::UnboundedReceiver<AgentEvent>) {
    let (tx, rx) = mpsc::unbounded_channel();
    let p = launch_context(
        request,
        None,
        std::env::var("PATH").unwrap(),
        Arc::new(move |e| {
            let _ = tx.send(e);
        }),
        None,
        true,
        Some(fence),
    )
    .await
    .unwrap();
    (p, rx)
}
#[tokio::test]
async fn restore_epochs_close_only_related_idle_connections_and_reject_late_return() {
    let _pool = pool_test_lock().lock().await;
    let root = std::env::temp_dir().join(format!("lumo-native-pool-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(root.join("empty")).unwrap();
    let store = crate::host_store::HostStore::open(&root.join("host")).unwrap();
    crate::checkpoints::schema(&store).unwrap();
    for dir in ["workspace", "other"] {
        std::fs::create_dir_all(root.join(dir)).unwrap();
        assert!(std::process::Command::new("git")
            .arg("init")
            .current_dir(root.join(dir))
            .output()
            .unwrap()
            .status
            .success());
    }
    let fixture = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../tests/fixtures/connection-peer.mjs");
    for protocol in ["codex", "claude"] {
        let mut req:RunRequest=serde_json::from_value(json!({"runId":uuid::Uuid::new_v4().to_string(),"sessionId":format!("{protocol}-source"),
            "cwd":root.join("workspace"),"prompt":"first","permissionMode":"ask",
            "agent":{"id":protocol,"name":protocol,"command":"node","args":[fixture],"protocol":protocol,
                "env":{"CODEX_HOME":root.join("empty"),"CLAUDE_CONFIG_DIR":root.join("empty")}}})).unwrap();
        // The prior protocol's epoch is nonzero: a fresh native context is
        // permitted, while the old native resume ID would not be.
        let (lease, fence) = start(&store, &req);
        let (first, rx) = launch(req.clone(), fence).await;
        execute(first.clone()).await.unwrap();
        assert_eq!(
            collect(&first, rx, true).await.last().unwrap().data["status"],
            "completed"
        );
        lease.complete().unwrap();
        tokio::time::sleep(Duration::from_millis(30)).await;
        let first_id = first.connection.id.clone();
        let mut idle_request = req.clone();
        idle_request.run_id = uuid::Uuid::new_v4().to_string();
        idle_request.session_id = format!("{protocol}-idle");
        let (idle_lease, idle_fence) = start(&store, &idle_request);
        let (idle, rx) = launch(idle_request, idle_fence).await;
        execute(idle.clone()).await.unwrap();
        collect(&idle, rx, true).await;
        idle_lease.complete().unwrap();
        let mut other_request = req.clone();
        other_request.cwd = root.join("other").to_string_lossy().into();
        other_request.session_id = format!("{protocol}-unrelated");
        other_request.run_id = uuid::Uuid::new_v4().to_string();
        let (other_lease, other_fence) = start(&store, &other_request);
        let (other, rx) = launch(other_request, other_fence).await;
        execute(other.clone()).await.unwrap();
        collect(&other, rx, true).await;
        other_lease.complete().unwrap();
        tokio::time::sleep(Duration::from_millis(30)).await;
        req.resume_id = Some(first.thread.lock().await.clone());
        req.run_id = uuid::Uuid::new_v4().to_string();
        req.prompt = "HOLD".into();
        let (held_lease, fence) = start(&store, &req);
        let (held, _) = launch(req.clone(), fence).await;
        assert_eq!(
            held.connection.id, first_id,
            "current epoch should still reuse a connection"
        );
        execute(held.clone()).await.unwrap();
        // On this single-thread executor the supervisor cannot return the
        // finished connection until after the synchronous epoch transition.
        held.finish(json!({"status":"completed"}));
        held_lease.complete().unwrap();
        let branch = format!("{protocol}-branch");
        native::advance_for_protocol_test(
            &store,
            &req,
            &format!("restore-{protocol}"),
            &branch,
            "persistent-thread",
        )
        .unwrap();
        assert!(
            !idle.connection.alive(),
            "old idle worktree connection survived invalidation"
        );
        assert!(
            other.connection.alive(),
            "unrelated worktree was invalidated"
        );
        tokio::time::sleep(Duration::from_millis(30)).await;
        assert!(
            !held.connection.alive(),
            "a late return reintroduced an old epoch connection"
        );
        let mut stale = req.clone();
        stale.run_id = uuid::Uuid::new_v4().to_string();
        store
            .claim(&stale.run_id, &stale.session_id, "agent.run", &json!({}))
            .unwrap();
        let stale_lease = activity::run(&store, &stale.cwd, &stale.run_id, &stale.session_id)
            .unwrap()
            .unwrap();
        assert!(native::admit(Some(&stale_lease), &store, &stale)
            .err()
            .unwrap()
            .contains("已失效"));
        drop(stale_lease);
        let mut next = req.clone();
        next.session_id = branch;
        next.run_id = uuid::Uuid::new_v4().to_string();
        next.prompt = "next".into();
        let (next_lease, fence) = start(&store, &next);
        let (restored, rx) = launch(next, fence).await;
        assert_ne!(restored.connection.id, first_id);
        execute(restored.clone()).await.unwrap();
        assert_eq!(
            collect(&restored, rx, true).await.last().unwrap().data["status"],
            "completed"
        );
        next_lease.complete().unwrap();
        crate::provider_connections::invalidate_account(&req.agent);
    }
    activity::cleanup_test_scope(root.join("workspace").to_str().unwrap());
    activity::cleanup_test_scope(root.join("other").to_str().unwrap());
    let _ = std::fs::remove_dir_all(root);
}
