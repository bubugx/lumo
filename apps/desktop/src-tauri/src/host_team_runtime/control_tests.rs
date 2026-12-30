use super::*;

#[test]
fn delayed_pause_replay_does_not_stop_the_resumed_attempt() {
    let root =
        crate::data_paths::scratch(&format!("team-replay-{}", uuid::Uuid::new_v4())).unwrap();
    let db = HostStore::open(root.path()).unwrap();
    host_team::schema(&db).unwrap();
    let spec = serde_json::from_value(json!({
        "sessionId":"session",
        "team":{"id":"team","userMessageId":"user","coordinatorId":"lead","status":"active","tasks":[]},
        "members":[{
            "id":"lead","name":"Lead","identity":"fixture",
            "request":{
                "runId":"template","sessionId":"session","prompt":"Plan work","cwd":root.path(),
                "agent":{"id":"codex","name":"Codex","protocol":"codex","command":"codex","args":[]}
            },
            "message":{"id":"template","runId":"template","role":"assistant","roleId":"lead",
                       "nativeKey":"codex/default/lead","blocks":[]}
        }]
    }))
    .unwrap();
    host_team::submit(&db, spec).unwrap();
    let dispatch = || {
        host_team::dispatch(&db, "team")
            .unwrap()
            .unwrap()
            .attempt
            .run_id
    };
    let control = |command, action| {
        apply_team_control(&db, command, "team", "session", action, None).unwrap()
    };
    let first = dispatch();
    let (paused, _, stop) = control("pause-a", "pause");
    assert!(stop);
    assert_eq!(paused.active[0].run_id, first);
    host_team::finish(
        &db,
        "team",
        &first,
        TurnResult {
            status: "cancelled".into(),
            text: String::new(),
            thread: None,
            goal: None,
        },
    )
    .unwrap();
    assert!(!control("resume-b", "resume").2);
    let second = dispatch();
    assert_ne!(first, second);
    let (current, events, stop) = control("pause-a", "pause");
    assert!(events.is_empty());
    assert_eq!(current.spec.team.status, "active");
    assert_eq!(current.active[0].run_id, second);
    assert!(!stop);
    let (paused, _, stop) = control("pause-c", "pause");
    assert!(stop);
    assert_eq!(paused.active[0].run_id, second);
    assert!(control("clear-d", "clear").2);
    assert!(!control("clear-d", "clear").2);
}
