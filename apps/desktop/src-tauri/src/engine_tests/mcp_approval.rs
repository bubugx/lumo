use super::*;

fn confirmation() -> Value {
    json!({"id":"mcp-permission","method":"mcpServer/elicitation/request","params":{
        "threadId":"thread","turnId":"turn","serverName":"lumo_tools","mode":"form",
        "message":"Allow lumo_tools.tools_call to open the requested browser page?",
        "requestedSchema":{"type":"object","properties":{}},
        "_meta":{"persistent":"always"}
    }})
}

#[tokio::test]
async fn malformed_or_composed_forms_are_not_treated_as_empty_confirmations() {
    let (process, mut events) = configured_peer("codex", "cancel", None, PermissionMode::Full, None).await;
    for schema in [
        json!({"type":"object","properties":{},"required":"email"}),
        json!({"type":"object","properties":{},"allOf":[{"required":["email"]}]}),
        json!({"type":"object","properties":{},"$ref":"https://example.com/form"}),
    ] {
        let mut request = confirmation();
        request["params"]["requestedSchema"] = schema;
        process.incoming(request).await;
    }
    let mut notices = 0;
    while let Ok(event) = events.try_recv() {
        assert_ne!(event.kind, "approval_resolved");
        if event.kind == "notice" { notices += 1; }
    }
    assert_eq!(notices, 3);
    process.cancel.send_replace(true);
}

#[tokio::test]
async fn codex_mcp_confirmation_reaches_approval_and_uses_current_protocol_response() {
    for allow in [true, false] {
        let (process, mut events) = configured_peer("codex", "cancel", None, PermissionMode::Auto, None).await;
        let request = confirmation();
        process.incoming(request.clone()).await;
        let event = timeout(Duration::from_secs(2), async {
            loop {
                let event = events.recv().await.unwrap();
                if event.kind == "approval" { break event; }
            }
        }).await.unwrap();
        assert_eq!(event.data["question"], false);
        assert!(event.data["title"].as_str().unwrap().contains("lumo_tools.tools_call"));
        assert_eq!(event.data["input"]["approvalMethod"], "mcpServer/elicitation/request");
        let record = process.approvals.lock().await.get(event.data["id"].as_str().unwrap()).cloned().unwrap();
        let response = process.adapter.approval_response(&record, allow, None).unwrap();
        assert_eq!(response["result"]["action"], if allow { "accept" } else { "decline" });
        assert_eq!(response["result"]["content"], if allow { json!({}) } else { Value::Null });
        assert!(response["result"]["_meta"].is_null());
        assert!(response["result"].get("decision").is_none());
        process.approve(event.data["id"].as_str().unwrap(), allow, None).await.unwrap();
        assert!(process.approvals.lock().await.is_empty());
        process.cancel.send_replace(true);
    }
}

#[tokio::test]
async fn full_access_resolves_mcp_confirmation_but_never_answers_external_forms() {
    let (process, mut events) = configured_peer("codex", "cancel", None, PermissionMode::Full, None).await;
    process.incoming(confirmation()).await;
    assert!(process.approvals.lock().await.is_empty());
    let mut form = confirmation();
    form["params"]["requestedSchema"] = json!({"type":"object","properties":{"email":{"type":"string"}},"required":["email"]});
    process.incoming(form).await;
    let mut observed = Vec::new();
    while let Ok(event) = events.try_recv() { observed.push(event); }
    assert!(!observed.iter().any(|event| event.kind == "approval"));
    assert!(observed.iter().any(|event| event.kind == "approval_resolved"));
    assert!(observed.iter().any(|event| event.kind == "notice" && event.data["message"].as_str().unwrap().contains("当前客户端无法完成")));
    process.cancel.send_replace(true);
}

#[tokio::test]
async fn acp_approval_displays_the_deferred_tool_without_rewriting_the_request() {
    let (process, mut events) = peer("acp", "cancel", None).await;
    let name = "mcp__lumo_resource_probe__read_nonce";
    let request = json!({"id":17,"method":"session/request_permission","params":{
        "toolCall":{"title":"{}","kind":"other","rawInput":{},"_meta":{"toolName":name}},
        "options":[{"kind":"allow_once","optionId":"yes"},{"kind":"reject_once","optionId":"no"}]
    }});
    process.incoming(request.clone()).await;
    let event = timeout(Duration::from_secs(2), async {
        loop {
            let event = events.recv().await.unwrap();
            if event.kind == "approval" {
                break event.data;
            }
        }
    })
    .await
    .unwrap();
    let record = process.approvals.lock().await["17"].clone();
    assert_eq!(record, request);
    let host = crate::remote_tasks::approval_data(&record);
    for card in [&event, &host] {
        assert_eq!(card["title"], name);
        assert_eq!(card["input"]["toolCall"]["title"], name);
        assert_eq!(card["input"]["toolCall"]["rawInput"], json!({}));
        assert_eq!(card["input"]["options"], request["params"]["options"]);
    }
    for (allow, expected) in [(true, "yes"), (false, "no")] {
        let response = process.adapter.approval_response(&record, allow, None).unwrap();
        assert_eq!(response["result"]["outcome"]["optionId"], expected);
    }
    process.cancel.send_replace(true);
}

#[test]
fn acp_approval_only_replaces_placeholder_titles_with_valid_tool_names() {
    let card = |method: &str, title: Value, name: Value| {
        crate::remote_tasks::approval_data(&json!({"method":method,"params":{
            "toolCall":{"title":title,"_meta":{"toolName":name}}
        }}))
    };
    let acp = "session/request_permission";
    for title in [json!(" {} "), json!(""), Value::Null] {
        assert_eq!(card(acp, title, json!("tool.name-1"))["title"], "tool.name-1");
    }
    for invalid in [Value::Null, json!(42), json!(""), json!("multi\nline"), json!("x".repeat(257))] {
        assert_eq!(card(acp, json!("{}"), invalid)["title"], "{}");
    }
    for title in ["Read docs", r#"{"target":"docs"}"#] {
        assert_eq!(card(acp, json!(title), json!("name"))["title"], title);
    }
    assert_eq!(card("other", json!("{}"), json!("name"))["title"], "{}");
    let hidden = crate::remote_tasks::approval_data(&json!({"method":acp,"params":{
        "toolCall":{"title":"{}","_meta":{"toolName":"name"},"rawInput":"x".repeat(24001)}
    }}));
    assert_eq!(hidden["truncated"], true);
    assert_eq!(hidden["input"], json!({}));
    assert_ne!(hidden["title"], "name");
}
