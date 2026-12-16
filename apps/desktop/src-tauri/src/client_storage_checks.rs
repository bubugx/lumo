use super::*;

struct Fixture(PathBuf);
impl Fixture {
    fn new() -> Self {
        Self(std::env::temp_dir().join(format!("lumo-storage-check-{}", uuid::Uuid::new_v4())))
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[test]
fn concurrent_quota_checks_roll_back_only_the_excess_write() {
    let fixture = Fixture::new();
    let host = crate::host_store::HostStore::open(&fixture.0.join("host-runtime")).unwrap();
    records(&fixture.0, "quota.plugin", "stats", &json!({})).unwrap();
    let barrier = std::sync::Barrier::new(10);
    let results = std::thread::scope(|scope| {
        let threads: Vec<_> = (0..10)
            .map(|i| {
                let root = &fixture.0;
                let barrier = &barrier;
                scope.spawn(move || {
                    let value = json!({"key":format!("item-{i}"),"value":"x".repeat(900_000)});
                    barrier.wait();
                    records(root, "quota.plugin", "set", &value)
                })
            })
            .collect();
        threads
            .into_iter()
            .map(|t| t.join().unwrap())
            .collect::<Vec<_>>()
    });
    assert_eq!(
        results.iter().filter(|r| r.is_ok()).count(),
        9,
        "{results:?}"
    );
    assert!(results
        .iter()
        .filter_map(|r| r.as_ref().err())
        .all(|e| e.contains("8 MB")));
    let stats = records(&fixture.0, "quota.plugin", "stats", &json!({})).unwrap();
    assert_eq!(stats["records"], 9);
    assert_eq!(stats["bytes"], 9 * 900_002);
    drop(host);
}

#[test]
fn metadata_reads_and_invalid_batches_do_not_wait_for_the_writer() {
    let fixture = Fixture::new();
    records(
        &fixture.0,
        "read.plugin",
        "set",
        &json!({"key":"original","value":{"saved":true}}),
    )
    .unwrap();
    let mut blocker = open(&fixture.0).unwrap();
    let plan: String = blocker.query_row(
        "EXPLAIN QUERY PLAN SELECT key_name,key_hash,bytes,updated FROM plugin_records WHERE plugin=?1 AND collection=?2 AND (?3='' OR substr(key_name,1,length(?3))=?3) ORDER BY key_hash LIMIT 50",
        params!["read.plugin","default",""], |r|r.get(3),
    ).unwrap();
    assert!(
        plan.contains("COVERING INDEX plugin_records_metadata"),
        "{plan}"
    );
    let tx = blocker
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .unwrap();
    let (send, receive) = std::sync::mpsc::channel();
    let root = fixture.0.clone();
    let thread = std::thread::spawn(move || {
        let list = records(&root, "read.plugin", "list", &json!({"includeValues":true}));
        let invalid = records(
            &root,
            "read.plugin",
            "batch",
            &json!({"operations":[{"type":"delete","key":"original"},{"type":"set","key":""}]}),
        );
        send.send((list, invalid)).unwrap();
    });
    let result = receive.recv_timeout(std::time::Duration::from_secs(1));
    tx.commit().unwrap();
    let result = match result {
        Ok(result) => result,
        Err(error) => {
            let _ = receive.recv_timeout(std::time::Duration::from_secs(10));
            thread.join().unwrap();
            panic!("read or validation waited for a writer: {error}");
        }
    };
    thread.join().unwrap();
    assert_eq!(result.0.unwrap()["items"][0]["value"]["saved"], true);
    assert!(result.1.unwrap_err().contains("存储键"));
    assert_eq!(
        records(&fixture.0, "read.plugin", "get", &json!({"key":"original"})).unwrap()["saved"],
        true
    );
}

#[test]
#[ignore = "manual storage benchmark; run with --ignored --nocapture --test-threads=1"]
fn storage_performance_probe() {
    let fixture = Fixture::new();
    let host = crate::host_store::HostStore::open(&fixture.0.join("host-runtime")).unwrap();
    let payload = "x".repeat(900_000);
    let operations: Vec<_> = (0..8)
        .map(|i| json!({"type":"set","key":format!("large-{i}"),"value":payload}))
        .collect();
    records(
        &fixture.0,
        "probe.plugin",
        "batch",
        &json!({"operations":operations}),
    )
    .unwrap();
    let mut samples = Vec::new();
    for _ in 0..101 {
        let start = std::time::Instant::now();
        let list = records(&fixture.0, "probe.plugin", "list", &json!({})).unwrap();
        samples.push(start.elapsed().as_secs_f64() * 1000.0);
        assert_eq!(list["items"].as_array().unwrap().len(), 8);
        assert!(list["items"][0].get("value").is_none());
    }
    samples.sort_by(f64::total_cmp);
    let start = std::time::Instant::now();
    let barrier = std::sync::Barrier::new(8);
    std::thread::scope(|scope| {
        let threads: Vec<_> = (0..8)
            .map(|worker| {
                let barrier = &barrier;
                let root = &fixture.0;
                scope.spawn(move || {
                    barrier.wait();
                    for i in 0..40 {
                        records(
                            root,
                            "writers.plugin",
                            "set",
                            &json!({"key":format!("{worker}-{i}"),"value":i}),
                        )
                        .unwrap();
                    }
                })
            })
            .collect();
        for thread in threads {
            thread.join().unwrap();
        }
    });
    let elapsed = start.elapsed().as_secs_f64() * 1000.0;
    assert_eq!(
        records(&fixture.0, "writers.plugin", "stats", &json!({})).unwrap()["records"],
        320
    );
    let db = open(&fixture.0).unwrap();
    assert_eq!(
        db.query_row("PRAGMA integrity_check", [], |r| r.get::<_, String>(0))
            .unwrap(),
        "ok"
    );
    assert!(!db
        .prepare("PRAGMA foreign_key_check")
        .unwrap()
        .exists([])
        .unwrap());
    println!(
        "STORAGE_PROBE {}",
        json!({"sqlite":rusqlite::version(),"profile":"debug","metadataList":{"rows":8,"payloadBytesPerRow":900002,"samples":101,"medianMs":samples[50],"p95Ms":samples[95]},"concurrentWrites":{"workers":8,"stored":320,"errors":0,"elapsedMs":elapsed},"integrity":"ok"})
    );
    drop(host);
}
