use super::*;

fn fixture() -> (RunRequest, Value, NativeBoundary, PreparedFork) {
    let data: Value = serde_json::from_str(include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../packages/protocol/fixtures/logical-turn-v1.json"
    )))
    .unwrap();
    let request:RunRequest=serde_json::from_value(json!({"runId":"run","sessionId":"session",
        "cwd":std::env::temp_dir(),"prompt":"PRIVATE_ORIGINAL_USER_PROMPT",
        "instructions":"PRIVATE_RULE_CONTENT","permissionMode":"full","nativeModel":"original-model",
        "reasoningEffort":"high","agent":{"id":"codex","name":"Codex","protocol":"codex",
            "command":"codex","args":[],"env":{"TOKEN":"PRIVATE_ENV_VALUE"}},
        "mcpServers":[{"name":"server","env":{"TOKEN":"PRIVATE_MCP_VALUE"}}],
        "logicalTurn":data["reference"]})).unwrap();
    let mut messages = data["prefix"].as_array().unwrap().clone();
    messages.push(data["user"].clone());
    messages.push(data["assistant"].clone());
    messages.push(json!({"id":"future-user","role":"user","blocks":[],"time":100}));
    let source = json!({"id":"session","workspaceId":"w","name":"原会话",
        "agentId":"later-agent","profileId":"later-profile","nativeModel":"later-model",
        "permissionMode":"ask","mode":"single","messages":messages,
        "nativeIds":{"codex/default/full":"old-head","another-key":"later-head"},
        "queuedMessages":[{"id":"pending"}],"queueVersions":{"pending":10},
        "execution":{"status":"active"},"teamRun":{"status":"active"},"scheduleId":"timer",
        "pinnedAt":1,"archivedAt":2,"pluginContexts":[{"dataKey":"future-data"}],"contextIds":["future-rule"]});
    let boundary = NativeBoundary {
        protocol: "codex".into(),
        thread_id: "source-thread".into(),
        turn_id: "target-turn".into(),
    };
    let fork = PreparedFork {
        protocol: "codex".into(),
        source_thread_id: "source-thread".into(),
        before_turn_id: "target-turn".into(),
        thread_id: "verified-branch".into(),
        retained_turns: 1,
        history_digest: "a".repeat(64),
        goal_detached: true,
    };
    (request, source, boundary, fork)
}

#[test]
fn branch_requires_verified_detachment_of_native_goal() {
    let (request, source, boundary, mut fork) = fixture();
    fork.goal_detached = false;
    assert!(build(
        &request,
        &source,
        None,
        &boundary,
        &fork,
        "restore",
        "new-session",
        123
    )
    .unwrap_err()
    .contains("继承目标"));
}

#[test]
fn branch_uses_original_configuration_and_only_verified_prefix_and_native_id() {
    let (request, source, boundary, fork) = fixture();
    let unchanged = source.clone();
    let draft = build(
        &request,
        &source,
        None,
        &boundary,
        &fork,
        "restore",
        "new-session",
        123,
    )
    .unwrap();
    let session = &draft.session;
    assert_eq!(source, unchanged);
    assert_eq!(session["agentId"], "codex");
    assert_eq!(session["profileId"], "");
    assert_eq!(session["nativeModel"], "original-model");
    assert_eq!(session["reasoningEffort"], "high");
    assert_eq!(session["permissionMode"], "full");
    assert_eq!(session["directory"], request.cwd);
    assert_eq!(session["forkedFrom"], "session");
    assert_eq!(session["status"], "idle");
    assert_eq!(
        session["nativeIds"],
        json!({"codex/default/full":"verified-branch"})
    );
    let messages = session["messages"].as_array().unwrap();
    assert_eq!(messages.len(), 2);
    assert_ne!(messages[0]["id"], source["messages"][0]["id"]);
    assert_ne!(messages[0]["id"], messages[1]["id"]);
    assert_eq!(messages[0]["blocks"], source["messages"][0]["blocks"]);
    assert!(messages
        .iter()
        .all(|m| m.get("runId").is_none() && m.get("approval").is_none()));
    for field in [
        "execution",
        "teamRun",
        "queuedMessages",
        "queueVersions",
        "teamVersions",
        "scheduleId",
        "pinnedAt",
        "archivedAt",
        "pluginContexts",
        "contextIds",
    ] {
        assert!(session.get(field).is_none(), "inherited {field}");
    }
    let serialized = serde_json::to_string(&draft).unwrap();
    assert!(!serialized.contains("PRIVATE_"));
    assert!(!serialized.contains("future-user"));
    assert_eq!(
        draft.turn_fingerprint,
        turns::prepare(&request, &source).unwrap().fingerprint
    );
    let mut corrupt = draft.clone();
    corrupt.session["agentId"] = json!("other");
    assert!(corrupt.validate().is_err());
    assert_eq!(
        build(
            &request,
            &source,
            None,
            &boundary,
            &fork,
            "restore",
            "new-session",
            123
        )
        .unwrap()
        .session,
        *session
    );
}

#[test]
fn branch_does_not_redirect_original_file_scope_after_project_moves_or_changes() {
    let (mut request, source, boundary, fork) = fixture();
    request.project_file = Some(
        std::env::temp_dir()
            .join("original.ts")
            .to_string_lossy()
            .into(),
    );
    let mut workspace = json!({"id":"w","path":request.cwd,"filePath":request.project_file});
    let make = |workspace: &Value| {
        build(
            &request,
            &source,
            Some(workspace),
            &boundary,
            &fork,
            "restore",
            "new",
            1,
        )
        .unwrap()
    };
    assert_eq!(make(&workspace).session["workspaceId"], "w");
    workspace["filePath"] = json!("/different-file.ts");
    let changed = make(&workspace);
    assert_eq!(changed.session["workspaceId"], "");
    assert_eq!(
        changed.session["filePath"],
        request.project_file.as_deref().unwrap()
    );
    assert_eq!(changed.session["directory"], request.cwd);
    workspace["filePath"] = json!(request.project_file);
    workspace["path"] = json!("/missing-project");
    assert_eq!(make(&workspace).session["workspaceId"], "");
}

#[test]
fn empty_native_fork_marks_required_transcript_bootstrap_instead_of_losing_lumo_prefix() {
    let (request, source, boundary, mut fork) = fixture();
    let normal = build(
        &request, &source, None, &boundary, &fork, "restore", "new", 1,
    )
    .unwrap();
    assert_eq!(
        normal.session["checkpointRestore"]["bootstrapTranscript"],
        false
    );
    fork.retained_turns = 0;
    let empty = build(
        &request, &source, None, &boundary, &fork, "restore", "new", 1,
    )
    .unwrap();
    assert_eq!(
        empty.session["checkpointRestore"]["bootstrapTranscript"],
        true
    );
    assert_eq!(empty.session["checkpointRestore"]["prefixMessages"], 2);
}

#[test]
fn branch_rejects_unverified_provider_boundary_and_keeps_account_and_custom_profile() {
    let (mut request, mut source, boundary, mut fork) = fixture();
    request.agent.instance_id = Some(uuid::Uuid::new_v4().to_string());
    source["messages"][3]["providerInstanceId"] = json!(request.agent.instance_id);
    request.profile = Some(
        serde_json::from_value(json!({"id":"original-profile","name":"original",
        "model":"custom-model","protocol":"openai","baseUrl":"http://localhost:1234/v1"}))
        .unwrap(),
    );
    source["messages"][3]["profileId"] = json!("original-profile");
    let draft = build(
        &request, &source, None, &boundary, &fork, "restore", "new", 1,
    )
    .unwrap();
    assert_eq!(
        draft.session["providerInstanceId"],
        request.agent.instance_id.as_deref().unwrap()
    );
    assert_eq!(draft.session["profileId"], "original-profile");
    assert!(draft.session.get("nativeModel").is_none());
    assert!(!draft.session.to_string().contains("localhost:1234"));
    fork.before_turn_id = "another-turn".into();
    assert!(build(&request, &source, None, &boundary, &fork, "restore", "new", 1).is_err());
    fork.before_turn_id = boundary.turn_id.clone();
    fork.thread_id = boundary.thread_id.clone();
    assert!(build(&request, &source, None, &boundary, &fork, "restore", "new", 1).is_err());
    assert!(build(&request, &source, None, &boundary, &fork, "restore", "session", 1).is_err());
}
