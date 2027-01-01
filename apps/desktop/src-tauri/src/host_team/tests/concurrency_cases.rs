use super::*;

// Exercise the same serialized team settings, durable claims and projected
// wait reasons that the host actor uses. No provider process is launched.
fn independent(count: usize, policy: Option<Value>) -> Spec {
    let mut raw = json!(spec());
    let template = raw["members"][0].clone();
    raw["members"] = Value::Array(
        (0..count)
            .map(|i| {
                let mut member = template.clone();
                member["id"] = json!(format!("role{i}"));
                member["name"] = json!(format!("成员{i}"));
                member["request"]["runId"] = json!(format!("template{i}"));
                member["message"]["id"] = member["request"]["runId"].clone();
                member["message"]["runId"] = member["request"]["runId"].clone();
                member["message"]["roleId"] = member["id"].clone();
                member["message"]["nativeKey"] = json!(format!("codex/default/role{i}"));
                member
            })
            .collect(),
    );
    if let Some(policy) = policy {
        raw["team"]["concurrency"] = policy;
    } else {
        raw["team"].as_object_mut().unwrap().remove("concurrency");
    }
    let mut s: Spec = serde_json::from_value(raw).unwrap();
    s.team.tasks = (0..count)
        .map(|i| {
            task(
                &format!("work{i}"),
                &format!("role{i}"),
                "write",
                &[&format!("src/{i}")],
                &[],
            )
        })
        .collect();
    s
}

#[test]
fn automatic_and_legacy_teams_fill_all_ready_roles_without_an_intermediate_finish() {
    for count in [4, 6, 10, 20] {
        let f = Fixture::new();
        let policy = (count != 4).then(|| json!({"mode":"auto"}));
        let s = independent(count, policy);
        let expected: HashSet<_> = s.team.tasks.iter().map(|t| t.id.clone()).collect();
        submit(&f.store, s).unwrap();
        let claims: HashSet<_> = (0..count).map(|_| launch(&f).attempt.task_id).collect();
        assert_eq!(claims, expected);
        assert!(dispatch(&f.store, "team").unwrap().is_none());
        assert_eq!(get(&f.store, "team").unwrap().active.len(), count);
    }
}

#[test]
fn custom_limits_survive_reopen_and_a_single_completion_refills_one_slot() {
    for limit in [1, 2, 4] {
        let f = Fixture::new();
        let policy = json!({"mode":"custom","limit":limit});
        submit(&f.store, independent(6, Some(policy.clone()))).unwrap();
        let first: Vec<_> = (0..limit).map(|_| launch(&f)).collect();
        let reopened = HostStore::open(&f.root).unwrap();
        assert!(dispatch(&reopened, "team").unwrap().is_none());
        let view = get(&reopened, "team").unwrap().view();
        assert_eq!(view["teamRun"]["concurrency"], policy);
        let waiting = view["teamRun"]["tasks"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|t| {
                t["status"] == "pending"
                    && t["waitingReason"]
                        .as_str()
                        .is_some_and(|s| s.contains("并发"))
            })
            .count();
        assert_eq!(waiting, 6 - limit);
        finish_launch(&f, &first[0], result("complete", vec![]));
        let next = dispatch(&reopened, "team").unwrap().unwrap();
        assert!(!first
            .iter()
            .any(|l| l.attempt.task_id == next.attempt.task_id));
        assert!(dispatch(&reopened, "team").unwrap().is_none());
        assert_eq!(get(&reopened, "team").unwrap().active.len(), limit);
    }
}

#[test]
fn unlimited_respects_running_locks_and_starts_unblocked_tasks_before_slow_siblings_finish() {
    let f = Fixture::new();
    let mut s = independent(6, Some(json!({"mode":"unlimited"})));
    s.team.tasks.extend([
        task("same-role", "role1", "write", &["docs"], &["work0"]),
        task("same-path", "role0", "read", &["src/1/index"], &["work0"]),
    ]);
    submit(&f.store, s).unwrap();
    let running: Vec<_> = (0..6).map(|_| launch(&f)).collect();
    let find = |id: &str| running.iter().find(|l| l.attempt.task_id == id).unwrap();
    assert!(dispatch(&f.store, "team").unwrap().is_none());
    finish_launch(&f, find("work0"), result("complete", vec![]));
    assert!(dispatch(&f.store, "team").unwrap().is_none());
    let view = get(&f.store, "team").unwrap().view();
    let tasks = &view["teamRun"]["tasks"];
    assert!(tasks[6]["waitingReason"].as_str().unwrap().contains("成员"));
    assert!(tasks[7]["waitingReason"]
        .as_str()
        .unwrap()
        .contains("文件范围"));
    finish_launch(&f, find("work1"), result("complete", vec![]));
    let resumed = [launch(&f).attempt.task_id, launch(&f).attempt.task_id];
    assert_eq!(
        HashSet::from(resumed),
        HashSet::from(["same-role".into(), "same-path".into()])
    );
    assert_eq!(get(&f.store, "team").unwrap().active.len(), 6);
}

#[test]
fn ready_consumer_immediately_takes_the_slot_freed_by_its_dependency() {
    let f = Fixture::new();
    let mut s = independent(5, Some(json!({"mode":"custom","limit":4})));
    s.team.tasks[4].depends_on.push("work0".into());
    submit(&f.store, s).unwrap();
    let running: Vec<_> = (0..4).map(|_| launch(&f)).collect();
    assert!(dispatch(&f.store, "team").unwrap().is_none());
    let input = running
        .iter()
        .find(|l| l.attempt.task_id == "work0")
        .unwrap();
    finish_launch(&f, input, result("complete", vec![]));
    assert_eq!(launch(&f).attempt.task_id, "work4");
    assert_eq!(get(&f.store, "team").unwrap().active.len(), 4);
}

#[test]
fn isolated_workcopies_relax_file_locks_but_keep_roles_serial() {
    let f = Fixture::new();
    let mut s = independent(6, Some(json!({"mode":"unlimited"})));
    s.workcopy_policy = Some(collaboration::POLICY.into());
    for t in &mut s.team.tasks {
        t.paths.clear();
    }
    s.team.tasks.push(task("more", "role1", "write", &[], &[]));
    submit(&f.store, s).unwrap();
    for _ in 0..6 {
        launch(&f);
    }
    assert!(dispatch(&f.store, "team").unwrap().is_none());
    let value = get(&f.store, "team").unwrap();
    let roles: HashSet<_> = value
        .spec
        .team
        .tasks
        .iter()
        .filter(|t| t.status == "running")
        .map(|t| &t.role_id)
        .collect();
    assert_eq!(roles.len(), 6);
}

#[test]
fn racing_dispatchers_neither_duplicate_claims_nor_exceed_the_limit() {
    for (policy, expected) in [
        (json!({"mode":"custom","limit":4}), 4),
        (json!({"mode":"auto"}), 6),
    ] {
        let f = Fixture::new();
        submit(&f.store, independent(6, Some(policy))).unwrap();
        let barrier = std::sync::Barrier::new(8);
        let claims = std::thread::scope(|scope| {
            let jobs: Vec<_> = (0..8)
                .map(|_| {
                    scope.spawn(|| {
                        barrier.wait();
                        dispatch(&f.store, "team")
                            .unwrap()
                            .map(|l| l.attempt.task_id)
                    })
                })
                .collect();
            jobs.into_iter()
                .filter_map(|job| job.join().unwrap())
                .collect::<Vec<_>>()
        });
        assert_eq!(claims.len(), expected);
        assert_eq!(claims.into_iter().collect::<HashSet<_>>().len(), expected);
        assert_eq!(get(&f.store, "team").unwrap().active.len(), expected);
    }
}

#[test]
fn malformed_policies_never_start_a_workflow() {
    for policy in [
        json!({"mode":"custom","limit":0}),
        json!({"mode":"custom","limit":257}),
        json!({"mode":"custom"}),
        json!({"mode":"unknown"}),
    ] {
        let f = Fixture::new();
        let mut raw = json!(spec());
        raw["team"]["concurrency"] = policy;
        if let Ok(parsed) = serde_json::from_value(raw) {
            assert!(submit(&f.store, parsed).is_err());
        }
        assert!(list(&f.store).unwrap().is_empty());
    }
}

fn assign_account(s: &mut Spec, i: usize, id: &str) {
    s.members[i].request.profile = Some(
        serde_json::from_value(json!({
            "id":id,"name":"test","model":"fixture","protocol":"openai","baseUrl":"http://127.0.0.1"
        }))
        .unwrap(),
    );
}

#[test]
fn limits_delay_only_the_affected_account_without_emitting_duplicate_waits() {
    use crate::model_gateway::backoff::{self, Account};
    for policy in [
        json!({"mode":"auto"}),
        json!({"mode":"custom","limit":4}),
        json!({"mode":"unlimited"}),
    ] {
        let f = Fixture::new();
        let mut s = independent(3, Some(policy.clone()));
        s.team.directed = true;
        let id = uuid::Uuid::new_v4().to_string();
        assign_account(&mut s, 0, &id);
        assign_account(&mut s, 1, &id);
        backoff::record(Account::Profile(id.clone()), Some(300));
        submit(&f.store, s).unwrap();
        let first = launch(&f);
        if policy["mode"] == "unlimited" {
            assert_eq!(first.attempt.task_id, "work0");
            assert_eq!(launch(&f).attempt.task_id, "work1");
            assert_eq!(launch(&f).attempt.task_id, "work2");
            continue;
        }
        assert_eq!(first.attempt.task_id, "work2");
        finish_launch(&f, &first, result("complete", vec![]));
        let value = get(&f.store, "team").unwrap();
        assert_eq!(value.spec.team.status, "active");
        assert!(value.view()["teamRun"]["tasks"][0]["waitingReason"]
            .as_str()
            .unwrap()
            .contains("限流"));
        let head = f.store.head().unwrap();
        assert!(dispatch(&f.store, "team").unwrap().is_none());
        assert_eq!(f.store.head().unwrap(), head);
        backoff::expire_for_test(Account::Profile(id));
        assert_eq!(launch(&f).attempt.task_id, "work0");
        assert_eq!(launch(&f).attempt.task_id, "work1");
    }
}

#[test]
fn definitive_rate_limit_failure_preserves_siblings_without_replaying_the_failed_turn() {
    let f = Fixture::new();
    let mut s = independent(3, None);
    s.team.directed = true;
    assign_account(&mut s, 0, &uuid::Uuid::new_v4().to_string());
    submit(&f.store, s).unwrap();
    let limited = launch(&f);
    let sibling = launch(&f);
    let run = &limited.attempt.run_id;
    f.store
        .claim(run, "session", "agent.run", &Value::Null)
        .unwrap();
    f.store.transition(run, "running", &Value::Null).unwrap();
    f.store
        .record_agent_events(&[crate::types::AgentEvent {
            run_id: run.clone(),
            session_id: "session".into(),
            kind: "done".into(),
            data: json!({"status":"error","error":"provider HTTP 429 Too Many Requests"}),
        }])
        .unwrap();
    let failed = f.store.execution_result(run).unwrap().unwrap();
    finish_launch(&f, &limited, failed);
    let last = launch(&f);
    assert_eq!(last.attempt.task_id, "work2");
    for l in [sibling, last] {
        finish_launch(&f, &l, result("complete", vec![]));
    }
    assert!(launch(&f).attempt.run_id.is_empty());
    let v = get(&f.store, "team").unwrap();
    assert_eq!(v.spec.team.status, "waiting");
    assert_eq!(v.spec.team.tasks[0].status, "pending");
    assert!(v.spec.team.detail.unwrap().contains("限流"));
    assert_eq!(v.spec.team.tasks[1].status, "completed");
    assert_eq!(v.spec.team.tasks[2].status, "completed");
    assert!(dispatch(&f.store, "team").unwrap().is_none());
}

#[test]
fn deveco_startup_timeout_retries_once_then_allows_resuming_only_unfinished_work() {
    let f = Fixture::new();
    crate::host_queue::schema(&f.store).unwrap();
    let mut s = independent(2, Some(json!({"mode":"custom","limit":1})));
    s.team.directed = true;
    s.members[1].request.agent.id = "deveco".into();
    s.members[1].request.agent.protocol = "acp".into();
    submit(&f.store, s).unwrap();
    let completed = launch(&f);
    assert_eq!(completed.attempt.task_id, "work0");
    finish_launch(&f, &completed, result("complete", vec![]));

    let report_timeout = |attempt: &Launch| {
        let run = &attempt.attempt.run_id;
        f.store.claim(run, "session", "agent.run", &Value::Null).unwrap();
        f.store.transition(run, "running", &Value::Null).unwrap();
        f.store.record_agent_events(&[crate::types::AgentEvent {
            run_id: run.clone(),
            session_id: "session".into(),
            kind: "done".into(),
            data: json!({"status":"error","code":crate::engine::DEVECO_ACP_STARTUP_TIMEOUT}),
        }]).unwrap();
        assert!(deveco_startup_timed_out(&f.store, run).unwrap());
        let failed = f.store.execution_result(run).unwrap().unwrap();
        let events = finish_deveco_startup_timeout(&f.store, "team", run, failed).unwrap();
        assert!(events.iter().any(|event| event.kind == "team.finished" && event.data["notStarted"] == true));
    };
    let first = launch(&f);
    assert_eq!(first.attempt.task_id, "work1");
    report_timeout(&first);

    let retry = launch(&f);
    assert_eq!(retry.attempt.task_id, first.attempt.task_id);
    assert_eq!(retry.attempt.message_id, first.attempt.message_id);
    assert_ne!(retry.attempt.run_id, first.attempt.run_id);
    report_timeout(&retry);
    let failed = get(&f.store, "team").unwrap();
    assert_eq!(failed.spec.team.status, "error");
    assert!(dispatch(&f.store, "team").unwrap().is_none());

    control(&f.store, "retry-from-message", "team", "session", "resume", None).unwrap();
    let resumed = launch(&f);
    assert_eq!(resumed.attempt.task_id, first.attempt.task_id);
    assert_eq!(resumed.attempt.message_id, retry.attempt.message_id);
    assert_ne!(resumed.attempt.run_id, retry.attempt.run_id);
    let turn = resumed.events.iter().find(|e| e.kind == "team.turn").unwrap();
    let reply = &turn.data["message"];
    assert_eq!(reply["retryOf"], failed.spec.team.user_message_id);
    assert_eq!(reply["blocks"], json!([]));
    let mut session = json!({"id":"session","messages":[
        {"id":retry.attempt.message_id,"role":"assistant","runId":retry.attempt.run_id,
         "teamRunId":"team","teamTaskId":retry.attempt.task_id,"status":"error"}
    ]});
    let db = f.store.connection().unwrap();
    crate::remote_tasks::conversation::hydrate(&db, &mut session).unwrap();
    assert_eq!(session["messages"], json!([reply]));
    finish_launch(&f, &resumed, result("complete", vec![]));
    let complete = get(&f.store, "team").unwrap();
    assert_eq!(complete.spec.team.status, "complete");
    assert_eq!(complete.spec.team.tasks[0].message_id.as_ref(), Some(&completed.attempt.message_id));
}

#[test]
fn concierge_defaults_and_legacy_idempotency_are_compatible() {
    assert_eq!(Concurrency::from_settings(&json!({})), Concurrency::Auto);
    assert_eq!(
        Concurrency::from_settings(&json!({"teamConcurrency":{"mode":"custom","limit":999}})),
        Concurrency::Auto
    );
    let policy =
        Concurrency::from_settings(&json!({"teamConcurrency":{"mode":"custom","limit":7}}));
    assert_eq!(policy, Concurrency::Custom { limit: 7 });
    let f = Fixture::new();
    let s = independent(4, None);
    assert!(json!(s)["team"].get("concurrency").is_none());
    let (value, _) = submit(&f.store, s).unwrap();
    assert_eq!(
        value.view()["teamRun"]["concurrency"],
        json!({"mode":"auto"})
    );
    assert!(
        submit(&f.store, independent(4, Some(json!({"mode":"auto"}))))
            .unwrap()
            .1
            .is_empty()
    );
    assert!(submit(
        &f.store,
        independent(4, Some(json!({"mode":"custom","limit":3})))
    )
    .is_err());
}

#[test]
fn memory_pressure_defers_expansion_without_stopping_running_work_or_blocking_progress() {
    let f = Fixture::new();
    let mut s = independent(4, None);
    s.team.directed = true;
    submit(&f.store, s).unwrap();
    let pressured = || dispatch_with_pressure(&f.store, "team", true).unwrap();
    let first = pressured().unwrap();
    assert_eq!(first.attempt.task_id, "work0");
    assert!(pressured().unwrap().attempt.run_id.is_empty());
    let v = get(&f.store, "team").unwrap();
    assert_eq!(v.active.len(), 1);
    assert!(v.view()["teamRun"]["tasks"][1]["waitingReason"]
        .as_str()
        .unwrap()
        .contains("内存"));
    assert!(pressured().is_none());
    finish_launch(&f, &first, result("complete", vec![]));
    assert_eq!(pressured().unwrap().attempt.task_id, "work1");
    assert_eq!(launch(&f).attempt.task_id, "work2");
    assert_eq!(launch(&f).attempt.task_id, "work3");
    let f = Fixture::new();
    submit(&f.store, independent(4, Some(json!({"mode":"unlimited"})))).unwrap();
    for _ in 0..4 {
        assert!(!dispatch_with_pressure(&f.store, "team", true)
            .unwrap()
            .unwrap()
            .attempt
            .run_id
            .is_empty());
    }
}
