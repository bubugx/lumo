use super::*;
use crate::checkpoints::restore::continuation::tests::{prepared, published};

fn ready() -> (crate::checkpoints::tests::Repo, RunRequest) {
    let (repo, request) = prepared();
    published(&repo.store);
    repo.store
        .claim(
            &request.run_id,
            &request.session_id,
            "agent.run",
            &json!({}),
        )
        .unwrap();
    (repo, request)
}
fn next(store: &HostStore, request: &RunRequest, id: &str) -> RunRequest {
    let mut request = request.clone();
    request.run_id = id.into();
    request.prompt = format!("current request {id}");
    store
        .claim(id, &request.session_id, "agent.run", &json!({}))
        .unwrap();
    request
}
fn input(request: &RunRequest) -> Vec<Value> {
    vec![
        json!({"type":"text","text":request.prompt}),
        json!({"type":"localImage","path":"/fixture/imported.png"}),
        json!({"type":"text","text":"current attachment text"}),
    ]
}
fn hook(store: &HostStore, request: &RunRequest) -> Arc<dyn InputGuard> {
    input_guard(store, request)
        .unwrap()
        .expect("missing history guard")
}
fn fail(store: &HostStore, request: &RunRequest) {
    store
        .transition(
            &request.run_id,
            "failed",
            &json!({"reason":"isolated fixture"}),
        )
        .unwrap();
}

#[test]
fn first_input_seeds_once_preserving_expanded_request_and_attachments_and_atomic_done_confirms() {
    let (repo, request) = ready();
    let original = input(&request);
    let guard = hook(&repo.store, &request);
    let sent = guard
        .prepare("verified-fork", FirstInput::Empty, original.clone())
        .unwrap();
    assert!(sent[0]["text"]
        .as_str()
        .unwrap()
        .contains("Agent: 保留历史"));
    assert!(sent[0]["text"]
        .as_str()
        .unwrap()
        .contains("当前用户请求：\nnew request"));
    assert_eq!(&sent[1..], &original[1..]);
    assert!(!sent[0]["text"].as_str().unwrap().contains("{\"ok\":true}"));
    assert!(guard
        .prepare("verified-fork", FirstInput::Empty, original)
        .is_err());
    repo.store.record_agent_events(&[crate::types::AgentEvent{run_id:request.run_id.clone(),session_id:request.session_id.clone(),kind:"done".into(),data:json!({"status":"completed","nativeBoundary":{"protocol":"codex","threadId":"verified-fork","turnId":"seeded-turn"}})}]).unwrap();
    let reopened = HostStore::open(repo.store.identity().parent().unwrap()).unwrap();
    let request = next(&reopened, &request, "after-success");
    assert!(input_guard(&reopened, &request).unwrap().is_none());
}

#[test]
fn lost_native_ack_reconciles_exact_first_user_input_without_repeating_history() {
    let (repo, request) = ready();
    let sent = hook(&repo.store, &request)
        .prepare("verified-fork", FirstInput::Empty, input(&request))
        .unwrap();
    fail(&repo.store, &request);
    let reopened = HostStore::open(repo.store.identity().parent().unwrap()).unwrap();
    let request = next(&reopened, &request, "after-crash");
    let current = input(&request);
    let actual = hook(&reopened, &request)
        .prepare(
            "verified-fork",
            FirstInput::Turn {
                id: "native-first".into(),
                texts: texts(&sent).unwrap(),
            },
            current.clone(),
        )
        .unwrap();
    assert_eq!(actual, current);
    let later = next(&reopened, &request, "later");
    assert!(input_guard(&reopened, &later).unwrap().is_none());
    let saved = attempt(
        &reopened.connection().unwrap(),
        &read(&reopened.connection().unwrap(), "continue")
            .unwrap()
            .unwrap(),
    )
    .unwrap()
    .unwrap();
    assert_eq!(saved.confirmed_turn.as_deref(), Some("native-first"));
    assert_eq!(saved.run_id, "next-run");
}

#[test]
fn failure_before_dispatch_can_retry_but_uncertain_empty_thread_never_replays_task() {
    let (repo, request) = ready();
    let _unstarted = hook(&repo.store, &request);
    fail(&repo.store, &request);
    let second = next(&repo.store, &request, "failed-before-dispatch");
    hook(&repo.store, &second)
        .prepare("verified-fork", FirstInput::Empty, input(&second))
        .unwrap();
    fail(&repo.store, &second);
    let retry = next(&repo.store, &request, "uncertain-retry");
    assert!(hook(&repo.store, &retry)
        .prepare("verified-fork", FirstInput::Empty, input(&retry))
        .unwrap_err()
        .contains("尚未确认"));
    let run: String = repo
        .store
        .connection()
        .unwrap()
        .query_row("SELECT command_id FROM task_checkpoint_seeds", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(run, "failed-before-dispatch");
}

#[test]
fn native_divergence_wrong_thread_and_cancelled_request_do_not_seed_or_dispatch() {
    let (repo, request) = ready();
    assert!(hook(&repo.store, &request)
        .prepare("different-fork", FirstInput::Empty, input(&request))
        .is_err());
    assert!(hook(&repo.store, &request)
        .prepare(
            "verified-fork",
            FirstInput::Turn {
                id: "unrelated".into(),
                texts: vec!["someone else's input".into()]
            },
            input(&request)
        )
        .is_err());
    repo.store
        .transition(&request.run_id, "cancelled", &Value::Null)
        .unwrap();
    assert!(hook(&repo.store, &request)
        .prepare("verified-fork", FirstInput::Empty, input(&request))
        .unwrap_err()
        .contains("已停止"));
    let count: i64 = repo
        .store
        .connection()
        .unwrap()
        .query_row("SELECT count(*) FROM task_checkpoint_seeds", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(count, 0);
}

#[test]
fn concurrent_first_tasks_cannot_both_dispatch_history() {
    let (repo, first) = ready();
    let second = next(&repo.store, &first, "concurrent");
    let barrier = Arc::new(std::sync::Barrier::new(2));
    let handles = [first, second]
        .into_iter()
        .map(|request| {
            let guard = hook(&repo.store, &request);
            let barrier = barrier.clone();
            std::thread::spawn(move || {
                barrier.wait();
                guard.prepare("verified-fork", FirstInput::Empty, input(&request))
            })
        })
        .collect::<Vec<_>>();
    let results = handles
        .into_iter()
        .map(|h| h.join().unwrap())
        .collect::<Vec<_>>();
    assert_eq!(results.iter().filter(|r| r.is_ok()).count(), 1);
    assert!(results
        .into_iter()
        .find_map(Result::err)
        .unwrap()
        .contains("正在执行"));
}

#[test]
fn history_and_seed_integrity_fail_closed_without_silently_truncating() {
    assert!(transcript(&json!({"messages":[{"role":"user","blocks":[{"type":"text","text":"x".repeat(MAX_TEXT+1)}]}]})).is_err());
    let (repo, request) = ready();
    hook(&repo.store, &request)
        .prepare("verified-fork", FirstInput::Empty, input(&request))
        .unwrap();
    fail(&repo.store, &request);
    repo.store.connection().unwrap().execute("UPDATE task_checkpoint_seeds SET document=replace(document,'new request','tampered request')",[]).unwrap();
    let retry = next(&repo.store, &request, "corrupt-seed");
    assert!(input_guard(&repo.store, &retry)
        .err()
        .unwrap()
        .contains("完整性"));
}
