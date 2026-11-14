use super::*;

fn fixture() -> (RunRequest, Value, Value) {
    let data: Value = serde_json::from_str(include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../packages/protocol/fixtures/logical-turn-v1.json"
    )))
    .unwrap();
    let request = serde_json::from_value(json!({"runId":"run","sessionId":"session",
        "cwd":"/tmp","prompt":"task","agent":{"id":"codex","name":"Codex",
            "command":"codex","args":[],"protocol":"codex"},"logicalTurn":data["reference"]}))
    .unwrap();
    let mut messages = data["prefix"].as_array().unwrap().clone();
    messages.push(data["user"].clone());
    messages.push(data["assistant"].clone());
    let session = json!({"id":"session","mode":"single","messages":messages});
    (request, session, data)
}

#[test]
fn shared_utf8_record_matches_browser_digest_and_preserves_exact_prefix() {
    let (request, session, data) = fixture();
    let records = session["messages"].as_array().unwrap()[..3]
        .iter()
        .map(semantic)
        .collect::<Result<Vec<_>, _>>()
        .unwrap();
    assert_eq!(json!(records), data["semantic"]);
    let plan = prepare(&request, &session).unwrap();
    assert_eq!(plan.prefix, data["prefix"].as_array().unwrap().clone());
    assert_eq!(plan.user_message_id, "user");
    assert_eq!(plan.native_key, "codex/default/full");
    assert_eq!(fingerprint(&records[2]), data["reference"]["userDigest"]);
    assert_eq!(
        fingerprint(&json!(&records[..2])),
        data["reference"]["historyDigest"]
    );
}

#[test]
fn steering_segments_never_move_the_restore_boundary() {
    let (request, mut session, _) = fixture();
    let original = prepare(&request, &session).unwrap();
    let mut segment = session["messages"][3].clone();
    segment["id"] = json!("new-segment");
    session["messages"].as_array_mut().unwrap().extend([
        json!({"id":"guidance","role":"user","blocks":[{"id":"g","type":"text","text":"new guidance"}]}),
        segment,
    ]);
    let plan = prepare(&request, &session).unwrap();
    assert_eq!(plan.fingerprint, original.fingerprint);
    assert_eq!(plan.prefix.len(), 2);
    let mut wrong = request.clone();
    wrong.logical_turn.as_mut().unwrap().assistant_message_id = "new-segment".into();
    assert!(prepare(&wrong, &session).unwrap_err().contains("位置"));
}

#[test]
fn changed_history_order_source_or_original_identity_rejects_without_mutation() {
    let (request, session, _) = fixture();
    let mut changes = vec![];
    for (pointer, replacement) in [
        ("/messages/0/blocks/0/text", json!("changed history")),
        ("/messages/2/blocks/0/text", json!("changed request")),
        ("/messages/2/attachments/0/path", json!("/different.png")),
        ("/messages/2/contextIds/0", json!("another rule")),
        (
            "/messages/2/commands/0/prompt",
            json!("another instruction"),
        ),
        ("/messages/3/runId", json!("different-run")),
        ("/messages/3/nativeKey", json!("another-key")),
        ("/messages/3/agentId", json!("another-agent")),
        ("/messages/3/profileId", json!("another-model")),
        ("/id", json!("other-session")),
        ("/mode", json!("team")),
    ] {
        let mut value = session.clone();
        *value.pointer_mut(pointer).unwrap() = replacement;
        changes.push(value);
    }
    let mut duplicate = session.clone();
    duplicate["messages"]
        .as_array_mut()
        .unwrap()
        .push(session["messages"][3].clone());
    changes.push(duplicate);
    let mut moved = session.clone();
    moved["messages"].as_array_mut().unwrap().swap(0, 1);
    changes.push(moved);
    let mut removed = session.clone();
    removed["messages"].as_array_mut().unwrap().remove(2);
    changes.push(removed);
    let mut wrong_account = session.clone();
    wrong_account["messages"][3]["providerInstanceId"] = json!("other-account");
    changes.push(wrong_account);
    let mut wrong_team = session.clone();
    wrong_team["messages"][3]["teamRunId"] = json!("team");
    changes.push(wrong_team);
    let mut wrong_goal = session.clone();
    wrong_goal["messages"][3]["executionId"] = json!("goal");
    changes.push(wrong_goal);
    for changed in changes {
        let before = changed.clone();
        assert!(
            prepare(&request, &changed).is_err(),
            "accepted changed session {changed}"
        );
        assert_eq!(changed, before);
    }
}

#[test]
fn cosmetic_updates_are_ignored_but_legacy_and_unverified_modes_are_not_restorable() {
    let (mut request, mut session, _) = fixture();
    let before = prepare(&request, &session).unwrap();
    session["messages"][0]["time"] = json!(123);
    session["messages"][1]["fileChanges"] = json!([{"path":"late.ts","status":"M"}]);
    session["messages"][1]["blocks"][1]["status"] = json!("completed");
    session["messages"][2]["attachments"][0]["preview"] = json!("data:another-preview");
    assert_eq!(
        prepare(&request, &session).unwrap().fingerprint,
        before.fingerprint
    );
    for kind in ["team", "goal", "loop"] {
        request.logical_turn.as_mut().unwrap().kind = kind.into();
        assert!(prepare(&request, &session).is_err());
    }
    request.logical_turn = None;
    assert!(prepare(&request, &session).unwrap_err().contains("旧任务"));
}

#[test]
fn invalid_references_and_malformed_semantics_are_rejected() {
    let (request, session, _) = fixture();
    let reference = request.logical_turn.unwrap();
    let mut variants = vec![];
    let mut r = reference.clone();
    r.kind = "unknown".into();
    variants.push(r);
    let mut r = reference.clone();
    r.before_ids.push("user".into());
    variants.push(r);
    let mut r = reference.clone();
    r.before_ids.push("old-user".into());
    variants.push(r);
    let mut r = reference.clone();
    r.history_digest = "x".repeat(64);
    variants.push(r);
    let mut r = reference.clone();
    r.user_digest = "a".repeat(63);
    variants.push(r);
    let mut r = reference.clone();
    r.native_key = String::new();
    variants.push(r);
    let mut r = reference.clone();
    r.assistant_message_id = "user".into();
    variants.push(r);
    let mut r = reference.clone();
    r.user_message_id = "bad\n".into();
    variants.push(r);
    for r in variants {
        assert!(validate(&r).is_err());
    }
    for (field, value) in [
        ("blocks", Value::Null),
        ("commands", json!([{"id":"c"}])),
        ("mentionIds", json!([10])),
        ("attachments", json!([{"size":1.5}])),
    ] {
        let mut m = session["messages"][2].clone();
        m[field] = value;
        assert!(semantic(&m).is_err());
    }
}

#[test]
fn host_rebinds_generated_reply_and_edited_queue_user_but_preserves_history_digest() {
    let (mut request, session, _) = fixture();
    let history = request
        .logical_turn
        .as_ref()
        .unwrap()
        .history_digest
        .clone();
    let mut answer = session["messages"][3].clone();
    answer["id"] = json!("new-answer");
    answer["runId"] = json!("new-run");
    request.run_id = "new-run".into();
    let mut user = session["messages"][2].clone();
    user["blocks"] = json!([{"id":"host-generated-edit","type":"text","text":"edited queue task"}]);
    rebind(&mut request, &answer, Some(&user)).unwrap();
    let r = request.logical_turn.as_ref().unwrap();
    assert_eq!(r.assistant_message_id, "new-answer");
    assert_eq!(r.history_digest, history);
    assert_eq!(r.user_digest, fingerprint(&semantic(&user).unwrap()));
    user["id"] = json!("foreign-user");
    assert!(rebind(&mut request, &answer, Some(&user)).is_err());
    answer["nativeKey"] = json!("foreign-key");
    assert!(rebind(&mut request, &answer, None).is_err());
}
