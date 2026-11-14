use super::*;
struct Guard {
    log: std::path::PathBuf,
    deny: bool,
    called: Arc<AtomicU64>,
}
impl context::DispatchGuard for Guard {
    fn authorize(
        &self,
        _: RunRequest,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<(), String>> + Send>> {
        let log = self.log.clone();
        let deny = self.deny;
        let called = self.called.clone();
        Box::pin(async move {
            let wire = std::fs::read_to_string(log).unwrap();
            assert!(
                !wire.is_empty(),
                "gate must run after protocol initialization"
            );
            assert_eq!(
                called.fetch_add(1, Ordering::SeqCst),
                0,
                "one permit per task"
            );
            if deny {
                Err("授权在初始化期间撤销，未发送任务".into())
            } else {
                Ok(())
            }
        })
    }
}
#[tokio::test]
async fn every_adapter_checks_host_dispatch_after_handshake_before_sending_task() {
    let root = std::env::temp_dir().join(format!("lumo-dispatch-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(root.join("empty")).unwrap();
    let fixture = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../tests/fixtures/native-context-peer.mjs");
    for protocol in ["codex", "claude", "acp", "zcode"] {
        for deny in [true, false] {
            let log = root.join(format!("{protocol}-{deny}.jsonl"));
            let called = Arc::new(AtomicU64::new(0));
            let req:RunRequest=serde_json::from_value(json!({"runId":uuid::Uuid::new_v4().to_string(),"sessionId":uuid::Uuid::new_v4().to_string(),"cwd":root,"prompt":"HOST_DISPATCH_TEST","permissionMode":"ask","agent":{"id":protocol,"name":protocol,"command":"node","args":[fixture],"protocol":protocol,"env":{"LUMO_QA_NATIVE_WIRE_LOG":log,"CODEX_HOME":root.join("empty"),"CLAUDE_CONFIG_DIR":root.join("empty")}}})).unwrap();
            let (tx, rx) = mpsc::unbounded_channel();
            let p = launch_with_sink(
                req,
                None,
                std::env::var("PATH").unwrap(),
                Arc::new(move |e| {
                    let _ = tx.send(e);
                }),
            )
            .await
            .unwrap();
            assert!(p
                .dispatch_guard
                .set(Arc::new(Guard {
                    log: log.clone(),
                    deny,
                    called: called.clone()
                }))
                .is_ok());
            let result = execute(p.clone()).await;
            assert_eq!(result.is_err(), deny, "{protocol}");
            if let Err(e) = result {
                p.finish(json!({"status":"error","error":e}));
            }
            collect(&p, rx, true).await;
            let wire = std::fs::read_to_string(log).unwrap();
            let tasks = wire
                .lines()
                .map(|line| serde_json::from_str::<Value>(line).unwrap())
                .filter(|v| {
                    v["type"] == "user"
                        || matches!(
                            v["method"].as_str(),
                            Some("turn/start" | "session/prompt" | "session/send")
                        )
                })
                .count();
            assert_eq!(tasks, if deny { 0 } else { 1 }, "{protocol}");
            assert_eq!(called.load(Ordering::SeqCst), 1, "{protocol}");
        }
    }
    let _ = std::fs::remove_dir_all(root);
}
