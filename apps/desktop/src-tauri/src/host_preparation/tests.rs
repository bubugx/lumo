use super::*;

#[test]
fn only_linked_task_sessions_require_preparation_reconciliation() {
    use crate::task_inbox::automation::preparation_owner;
    let db = rusqlite::Connection::open_in_memory().unwrap();
    assert_eq!(preparation_owner(&db, Some("ordinary")).unwrap(), None);
    db.execute_batch(
        r#"
        CREATE TABLE task_inbox(id TEXT, document TEXT, state TEXT);
        INSERT INTO task_inbox VALUES
            ('task','{"sessionId":"linked"}','started'),
            ('old','{"sessionId":"removed"}','dismissed');
        "#,
    )
    .unwrap();
    assert_eq!(preparation_owner(&db, Some("ordinary")).unwrap(), None);
    assert_eq!(preparation_owner(&db, Some("removed")).unwrap(), None);
    assert_eq!(
        preparation_owner(&db, Some("linked")).unwrap().as_deref(),
        Some("task")
    );
}
fn fixture() -> Value {
    let source =
        include_str!("../../../../../packages/protocol/fixtures/single-turn-preparation-v1.json");
    // The shared corpus uses a POSIX fixture root; keep its complete expected
    // plan while giving Windows the absolute drive-qualified equivalent.
    let source = if cfg!(windows) {
        source
            .replace("/fixture", "C:/fixture")
            .replace("%2Ffixture", "C%3A%2Ffixture")
            // Path-bearing semantic messages have different UTF-8 digests.
            // Expected Windows values come from turn-reference.ts, independently
            // of the Rust preparation implementation being tested here.
            .replace(
                "e97e2040b0fbba2e28e390e1bc33b049fa97260302519366339a3279426366cc",
                "74904c80ff68b55afca9ed35ade5caf18fb99c333f087a2a8ac41db4b9cbc058",
            )
            .replace(
                "399b72f779648820b8a18dd1b60c544d8952bc9e849714dc0f72f28118b55b17",
                "304c36576219a8d8244f1ef04a8002cd7a21ec3a0f5a503b9926b94f0dcaa208",
            )
    } else {
        source.to_owned()
    };
    serde_json::from_str(&source).unwrap()
}
fn normalize(mut plan: Value) -> Value {
    let request = plan["request"].as_object_mut().unwrap();
    request.entry("projectFile").or_insert(Value::Null);
    request
        .get_mut("mcpServers")
        .unwrap()
        .as_array_mut()
        .unwrap()
        .sort_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));
    plan
}
#[test]
fn production_renderer_parity_corpus() {
    let fixture = fixture();
    for case in fixture["samples"].as_array().unwrap() {
        let input = serde_json::from_value(case["input"].clone()).unwrap();
        let result = prepare(input).unwrap_or_else(|e| panic!("{}: {e}", case["name"]));
        assert_eq!(
            normalize(serde_json::to_value(result).unwrap()),
            case["expected"],
            "{}",
            case["name"]
        );
    }
}
fn input() -> SingleTurnPreparation {
    serde_json::from_value(fixture()["samples"][0]["input"].clone()).unwrap()
}

#[test]
fn skydive_direct_prepares_without_an_agent_and_binds_the_saved_model() {
    let mut input = input();
    let id = crate::engine::skydive_direct::ID;
    input.configuration["agents"] = json!([]);
    input.configuration["profiles"] = json!([{"id":"direct","name":"QA 模型","baseUrl":"http://localhost:8080/v1","protocol":"openai","model":"test"}]);
    input.session["skydive"] = json!(true);
    input.session["agentId"] = json!(id);
    input.session["profileId"] = json!("direct");
    input.session["nativeIds"] = json!({});
    input.agent_id = id.into();
    input.profile_id = "direct".into();
    input.queued = true;
    let plan = prepare(input.clone()).unwrap();
    assert_eq!(plan.request.agent.protocol, id);
    assert_eq!(plan.assistant["name"], "QA 模型");
    assert_eq!(plan.request.logical_turn.as_ref().unwrap().kind, "queue");
    let mut snapshot = json!({"sessions":[input.session],"profiles":input.configuration["profiles"]});
    assert!(crate::engine::skydive_direct::authorize(&plan.request, &snapshot, true).is_ok());
    assert!(crate::engine::skydive_direct::authorize(&plan.request, &snapshot, false).is_err());
    snapshot["profiles"][0]["baseUrl"] = json!("http://localhost:9090/v1");
    assert!(crate::engine::skydive_direct::authorize(&plan.request, &snapshot, true).is_err());
}

#[test]
fn large_catalog_keeps_discovery_and_explicit_resources_available() {
    let mut request = input();
    let root = fixture_path("/library");
    request.configuration["libraryRoot"] = json!(root);
    let library = request.configuration["resources"].as_array_mut().unwrap();
    for index in 0..17 {
        library.push(json!({
            "id": format!("catalog-{index}"), "kind": "skill", "enabled": true,
            "name": format!("catalog-skill-{index}"),
            "path": format!("{root}/skills/catalog-{index}/SKILL.md"),
            "content": "LIBRARY_BODY ".repeat(87_400)
        }));
    }
    library.push(json!({
        "id": "selected", "kind": "skill", "enabled": false, "name": "selected",
        "path": format!("{root}/skills/selected/SKILL.md"), "content": "SELECTED_SKILL_BODY"
    }));
    let last = request.session["messages"].as_array_mut().unwrap().last_mut().unwrap();
    last["mentionIds"] = json!(["resource:selected"]);
    assert!(serde_json::to_vec(&request.configuration).unwrap().len() > 16 * 1024 * 1024);
    let plan = prepare(request).unwrap();
    assert!(plan.request.instructions.contains("catalog-skill-0"));
    assert!(plan.request.instructions.contains("SELECTED_SKILL_BODY"));
    assert!(!plan.request.instructions.contains("LIBRARY_BODY"));
}

#[test]
fn oversized_resolved_mcp_configuration_still_rejects_the_turn() {
    let mut request = input();
    let root = fixture_path("/library");
    request.configuration["libraryRoot"] = json!(root);
    let mcp = json!({"qa": {"command": "fixture", "args": ["x".repeat(16 * 1024 * 1024)]}});
    request.configuration["resources"] = json!([{
        "id": "mcp", "kind": "mcp", "enabled": true, "name": "qa",
        "path": format!("{root}/mcp/qa.json"), "content": mcp.to_string()
    }]);
    assert!(prepare(request).unwrap_err().contains("本轮执行数据超过 16 MB"));
}

#[test]
fn logical_project_loads_mounts_for_conversations_and_keeps_explicit_execution_scope() {
    let mut request = input();
    let primary = request.cwd.clone();
    let second = fixture_path("/api");
    request.configuration["workspaces"][0]["roots"] = json!([
        {"id":"web","name":"web","path":primary}, {"id":"api","name":"api","path":second}
    ]);
    let plan = prepare(request.clone()).unwrap();
    assert!(plan.request.additional_directories.contains(&second));
    assert!(plan.request.instructions.contains(&second));
    assert!(plan.request.instructions.contains("地位相同"));
    request.session["projectDirectories"] = json!([{"id":"web","name":"web","path":request.cwd}]);
    let pinned = prepare(request).unwrap();
    assert!(!pinned.request.additional_directories.contains(&second));
}

#[test]
fn logical_project_resources_do_not_leak_from_sibling_homes_under_the_global_root() {
    let mut value = input();
    value.configuration["libraryRoot"] = json!(fixture_path("/data"));
    value.configuration["workspaces"][0]["homePath"] = json!(fixture_path("/data/projects/p"));
    value.configuration["workspaces"].as_array_mut().unwrap().push(json!({"id":"other","path":fixture_path("/other"),"homePath":fixture_path("/data/projects/q"),"roots":[]}));
    value.configuration["resources"] = json!([
        {"id":"own","kind":"rule","name":"own","path":fixture_path("/data/projects/p/.lumo/rules/own.md"),"content":"OWN_PROJECT_RULE","enabled":true},
        {"id":"private","kind":"rule","name":"private","path":fixture_path("/data/projects/q/.lumo/rules/private.md"),"content":"OTHER_PROJECT_PRIVATE_RULE","enabled":true},
        {"id":"global","kind":"rule","name":"global","path":fixture_path("/data/rules/global.md"),"content":"GLOBAL_RULE","enabled":true}
    ]);
    let plan = prepare(value).unwrap();
    assert!(plan.request.instructions.contains("OWN_PROJECT_RULE"));
    assert!(plan.request.instructions.contains("GLOBAL_RULE"));
    assert!(!plan.request.instructions.contains("OTHER_PROJECT_PRIVATE_RULE"));
}

#[test]
fn lumo_keeps_a_bounded_visible_window_and_complete_audit_history() {
    let mut input=input();
    input.session["kind"]=json!("lumo");
    input.session["messages"]=json!((0..30).map(|i|json!({"id":format!("message-{i}"),"role":if i%2==0{"user"}else{"assistant"},"name":"你","status":"completed","blocks":[{"id":format!("block-{i}"),"type":"text","text":format!("VISIBLE_{i}_{}", "界".repeat(2000))}]})).collect::<Vec<_>>());
    input.session["messages"].as_array_mut().unwrap().push(json!({"id":"current-user","role":"user","name":"你","blocks":[{"id":"current-body","type":"text","text":"CURRENT_REQUEST"}]}));
    input.session["nativeIds"]=json!({"codex///lumo":"stale-provider-thread"});
    let plan=prepare(input).unwrap();
    assert!(plan.request.resume_id.is_none());
    assert!(plan.request.prompt.contains("CURRENT_REQUEST"));
    assert!(plan.request.prompt.contains("VISIBLE_28_"));
    assert!(!plan.request.prompt.contains("VISIBLE_0_"));
    assert!(plan.request.prompt.chars().count()<33000);
    assert_eq!(plan.request.logical_turn.unwrap().before_ids.len(),30);
    assert_eq!(plan.assistant["name"],"Lumo");
    assert_eq!(plan.assistant["lumoContext"],true);
    assert!(plan.assistant["nativeKey"].as_str().unwrap().ends_with("/lumo"));
    assert!(plan.request.instructions.contains("lumo_dispatch"));
}

#[test]
fn lumo_routes_project_implementation_before_native_file_tools_for_both_entry_points() {
    for standalone in [true, false] {
        let mut input = input();
        input.configuration["lumoSettings"] = json!({"instructions":"PREF_USER_WORK_STYLE"});
        if standalone {
            input.session["kind"] = json!("lumo");
            input.session["workspaceId"] = json!("");
        } else {
            input.session["messages"].as_array_mut().unwrap().last_mut().unwrap()["mentionIds"] = json!(["lumo:guide"]);
        }
        let plan = prepare(input).unwrap();
        assert!(plan.request.instructions.contains("先用 lumo_dispatch kind=task"));
        assert!(plan.request.instructions.contains("项目文件的检查、修改及命令执行交给执行会话"));
        assert!(plan.request.instructions.contains("lumo_task 核对已有工作"));
        assert_eq!(plan.request.instructions.matches("PREF_USER_WORK_STYLE").count(), 1);
        assert!(!plan.request.prompt.contains("lumo_dispatch"));
        assert!(!plan.request.prompt.contains("[Lumo 管家执行边界]"));
        assert!(!plan.request.instructions.contains("按任务需要在各目录中分析、修改和运行命令"));
        assert!(!plan.request.instructions.contains("一次性的项目问题在当前会话直接完成"));
    }
    let mut child = input();
    child.session["lumoDelegation"] = json!({"parentSessionId":"manager","kind":"task"});
    child.session["messages"].as_array_mut().unwrap().last_mut().unwrap()["mentionIds"] = json!(["lumo:guide"]);
    let plan = prepare(child).unwrap();
    assert!(!plan.request.instructions.contains("你是 Lumo 管家"));
    assert!(!plan.request.prompt.contains("[Lumo 管家执行边界]"));
    assert_ne!(plan.assistant["lumoContext"], true);
}

#[test]
fn explicit_a2a_target_keeps_lumo_as_the_local_executor() {
    let mut request = input();
    request.configuration["agents"].as_array_mut().unwrap().push(json!({
        "id": "merlin-a2a",
        "name": "Merlin",
        "protocol": "a2a",
        "command": "",
        "args": [],
        "env": {},
        "a2a": {"url": "https://example.com/a2a", "version": "1.1.2", "binding": "JSONRPC", "streaming": false}
    }));
    let user = request.session["messages"].as_array_mut().unwrap().last_mut().unwrap();
    user["mentionIds"] = json!(["a2a:merlin-a2a"]);
    let ordinary = prepare(request.clone()).unwrap();
    assert_eq!(ordinary.request.agent.id, "merlin-a2a");
    assert_eq!(ordinary.request.agent.a2a.unwrap().version, "1.1.2");
    assert_ne!(ordinary.assistant["lumoContext"], true);

    request.session["kind"] = json!("lumo");
    let manager = prepare(request.clone()).unwrap();
    assert_eq!(manager.request.agent.id, request.agent_id);
    assert_eq!(manager.assistant["lumoContext"], true);
    assert!(manager.request.instructions.contains("concierge.lumo_dispatch"));
    assert!(manager.request.instructions.contains("agentId=\"merlin-a2a\""));

    request.agent_id = "merlin-a2a".into();
    assert!(prepare(request).unwrap_err().contains("管家需要可调用 Lumo 工具的本地 Agent"));
}

#[test]
fn role_context_rotation_limits_model_history_but_preserves_the_full_audit_boundary() {
    let mut input=input();
    input.configuration["roles"]=json!([{"id":"partner","name":"长期伙伴","identity":"职责","agentId":input.agent_id,"profileId":""}]);
    input.session["messages"]=json!([
        {"id":"old-user","role":"user","name":"用户","blocks":[{"id":"old-text","type":"text","text":"old user history"}]},
        {"id":"old-assistant","role":"assistant","name":"伙伴","runId":"old-secret-run","status":"completed","blocks":[{"id":"old-answer","type":"text","text":"OLD_ASSISTANT_MEMORY_SECRET"}]},
        {"id":"current-user","role":"user","name":"用户","mentionIds":["partner"],"blocks":[{"id":"current-text","type":"text","text":"CURRENT_REQUEST_COMPLETE"}]}
    ]);
    input.session["nativeIds"]=json!({});
    input.session["roleContext"]=json!({"signature":"a".repeat(64),"fromMessage":2});
    let result=prepare(input.clone()).unwrap();
    assert!(!result.request.prompt.contains("OLD_ASSISTANT_MEMORY_SECRET"));
    assert!(result.request.prompt.contains("CURRENT_REQUEST_COMPLETE"));
    assert!(!result.context_runs.contains(&"old-secret-run".into()));
    assert!(result.request.logical_turn.unwrap().before_ids.contains(&"old-assistant".into()));
    input.session["roleContext"]["fromMessage"]=json!(99999);
    let long_request="CURRENT_REQUEST_COMPLETE".repeat(1000);
    input.session["messages"][2]["blocks"][0]["text"]=json!(long_request);
    let long=prepare(input.clone()).unwrap();
    assert!(long.request.prompt.contains(&long_request));
    assert!(!long.request.prompt.contains("OLD_ASSISTANT_MEMORY_SECRET"));
    input.session["messages"][2]["mentionIds"]=json!([]);
    let ordinary=prepare(input).unwrap();
    assert!(ordinary.request.prompt.contains("OLD_ASSISTANT_MEMORY_SECRET"));
    assert!(ordinary.context_runs.contains(&"old-secret-run".into()));
}
#[test]
fn resumed_project_command_does_not_repeat_history_but_cold_and_retry_commands_keep_it() {
    for (resumed, retry) in [(true, false), (false, false), (true, true)] {
        let mut input: SingleTurnPreparation = serde_json::from_value(fixture()["samples"].as_array().unwrap()
            .iter().find(|case| case["name"] == "command-expansion").unwrap()["input"].clone()).unwrap();
        let messages = input.session["messages"].as_array_mut().unwrap();
        messages.insert(0, json!({"id":"prior-user","role":"user","name":"用户","blocks":[{"id":"prior-text","type":"text","text":"HISTORY_MARKER"}]}));
        messages.insert(1, json!({"id":"prior-answer","role":"assistant","name":"Agent","status":"completed","blocks":[{"id":"result","type":"text","text":"Prior result"}]}));
        messages.last_mut().unwrap()["blocks"].as_array_mut().unwrap().push(json!({"id":"reference","type":"text","text":"REFERENCED_ACCEPTANCE","textReference":{"title":"Reference"}}));
        input.session["nativeIds"] = if resumed { json!({"codex//":"native-thread"}) } else { json!({}) };
        input.retry = retry;
        let plan = prepare(input).unwrap();
        assert_eq!(plan.request.prompt.contains("HISTORY_MARKER"), !resumed || retry);
        assert!(plan.request.prompt.contains("检查 src：src 安全"));
        assert_eq!(plan.request.prompt.matches("REFERENCED_ACCEPTANCE").count(), 1);
        assert!(plan.resume_prompt.contains("REFERENCED_ACCEPTANCE"));
    }
}
#[test]
fn addressed_role_owns_single_turn_and_keeps_referenced_content() {
    let mut input = input();
    input.queued = true;
    input.configuration["roles"] = json!([{
        "id":"reviewer","name":"架构师","identity":"检查模块依赖",
        "agentId":"claude","profileId":"model","reasoningEffort":"high"
    }]);
    let user = input.session["messages"].as_array_mut().unwrap().last_mut().unwrap();
    user["mentionIds"] = json!(["reviewer", "plugin-ref:example.plugin:briefs:plan"]);
    user["blocks"].as_array_mut().unwrap().push(json!({
        "id":"ref","type":"text","text":"引用正文中包含验收条件",
        "textReference":{"pluginReference":{"id":"plugin-ref:example.plugin:briefs:plan","title":"发布计划"}}
    }));
    let result = prepare(input).unwrap();
    assert_eq!(result.assistant["roleId"], "reviewer");
    assert_eq!(result.assistant["name"], "架构师");
    assert_eq!(result.assistant["nativeKey"], "claude/model/reviewer");
    assert_eq!(result.request.agent.id, "claude");
    assert_eq!(result.request.profile.unwrap().id, "model");
    assert!(result.request.instructions.contains("检查模块依赖"));
    assert!(result.request.prompt.contains("引用正文中包含验收条件"));
    assert!(result.resume_prompt.contains("引用正文中包含验收条件"));
}
fn fixture_path(relative: &str) -> String {
    format!(
        "{}{relative}",
        if cfg!(windows) {
            "C:/fixture"
        } else {
            "/fixture"
        }
    )
}
#[test]
fn guidance_preserves_the_original_objective_in_both_prepared_prompts() {
    let mut request = input();
    let user = request.session["messages"].as_array_mut().unwrap().iter_mut().rev().find(|m|m["role"]=="user").unwrap();
    user["guidanceObjective"] = json!("完成导航、安全区和页面切换全部修复");
    let plan = prepare(request).unwrap();
    for prompt in [&plan.request.prompt, &plan.resume_prompt] {
        assert!(prompt.contains("原任务：\n完成导航、安全区和页面切换全部修复"));
        assert!(prompt.contains("不得将原任务缩减为只处理最新消息"));
        assert!(!prompt.contains("只处理最后一条用户请求"));
    }
}
#[test]
fn automatic_titles_are_requested_only_for_pending_unprotected_sessions() {
    for (renamed, scheduled, expected) in [(false,false,true),(true,false,false),(false,true,false)] {
        let mut request=input();request.session["titleStatus"]=json!("pending");
        request.session["renamed"]=json!(renamed);
        if scheduled {request.session["scheduleId"]=json!("scheduled");}
        let pending = prepare(request.clone()).unwrap().request;
        assert_eq!(pending.request_title == Some(true), expected);
        assert!(!pending.instructions.contains("lumo-title"));
        request.session["titleStatus"] = json!("generated");
        let generated = prepare(request).unwrap().request;
        assert_eq!(generated.request_title, None);
        assert_eq!(pending.instructions, generated.instructions);
    }
}
#[test]
fn resource_guidance_follows_the_command_without_matching_history_or_references() {
    let mut request = input();
    request.session["messages"] = json!([
        {"id":"old","name":"用户","role":"user","blocks":[{"id":"old-text","type":"text","text":"安装技能"}]},
        {"id":"user","name":"用户","role":"user","blocks":[
            {"id":"body","type":"text","text":"/setup"},
            {"id":"ref","type":"text","text":"创建 MCP","textReference":{"sessionId":"thread"}}
        ]}
    ]);
    let first = prepare(request.clone()).unwrap().request;
    assert!(first.prompt.contains("安装技能") && first.prompt.contains("创建 MCP"));
    assert_eq!(first.resource_installation, Some(false));
    request.session["messages"][1]["commands"] = json!([{"id":"setup","name":"setup","description":"setup","prompt":"安装当前项目的 Skill"}]);
    let second = prepare(request).unwrap().request;
    assert_eq!(second.resource_installation, Some(true));
    assert_eq!(first.instructions, second.instructions);
    assert_eq!(second.prompt.matches("创建 MCP").count(), 1);
}
#[test]
fn skill_directory_cannot_push_out_explicit_context_or_scope() {
    let mut request = input();
    request.session["messages"][0]["mentionIds"] = json!(["resource:picked", "requirement:brief", "resource:empty"]);
    request.configuration["resources"] = json!([
        {"id":"picked","kind":"skill","name":"picked","path":fixture_path("/project/picked/SKILL.md"),"content":"SELECTED_BODY"},
        {"id":"empty","kind":"skill","name":"empty","path":fixture_path("/project/custom/SKILL.md"),"content":" \n"},
        {"id":"other","kind":"skill","name":"other","path":fixture_path(&format!("/project/{}/SKILL.md","a".repeat(100_000))),"enabled":true}
    ]);
    let result = prepare(request.clone()).unwrap().request;
    assert!(result.instructions.contains("SELECTED_BODY"));
    assert!(result.instructions.contains(&format!("## 已选 Skill \"empty\" → {}", json!(fixture_path("/project/custom/SKILL.md")))));
    assert!(result.instructions.contains("文档 ID：brief"));
    assert!(!result.instructions.contains("可用 Skills"));
    request.configuration["resources"][0]["content"] = json!("😀".repeat(60_000));
    let oversized = prepare(request).unwrap().request;
    assert!(oversized.instructions.contains("文档 ID：brief"));
    assert!(oversized.instructions.contains(&format!("## 已选 Skill \"empty\" → {}", json!(fixture_path("/project/custom/SKILL.md")))));
    assert!(oversized.instructions.encode_utf16().count() <= 100_000);
}
#[test]
fn large_tool_history_does_not_reject_a_normal_user_turn() {
    let mut request = input();
    let messages = request.session["messages"].as_array_mut().unwrap();
    messages.insert(0, json!({"id":"heavy-tools","role":"assistant","name":"Agent","runId":"old-run","status":"completed","blocks":[{"id":"huge-output","type":"tool","text":"x".repeat(17*1024*1024)}]}));
    let plan = prepare(request).unwrap();
    assert!(!plan.request.prompt.contains(&"x".repeat(1000)));
    assert!(plan.request.prompt.len() < 200_000);
    assert!(plan.request.logical_turn.unwrap().before_ids.contains(&"heavy-tools".into()));
}
#[test]
fn refuses_other_scheduler_ownership_and_removed_configuration() {
    for mode in [json!("team"), json!("unexpected")] {
        let mut input = input();
        input.session["mode"] = mode;
        assert!(prepare(input).unwrap_err().contains("普通单轮"));
    }
    let mut goal = input();
    goal.session["execution"] = json!({"kind":"goal","status":"active"});
    assert!(prepare(goal).is_err());
    let mut removed = input();
    removed.agent_id = "removed".into();
    assert!(prepare(removed).unwrap_err().contains("移除"));
    let mut removed = input();
    removed.profile_id = "removed".into();
    assert!(prepare(removed).unwrap_err().contains("模型配置不存在"));
    let mut account = input();
    account.session["providerInstanceId"] = json!("missing");
    assert!(prepare(account).unwrap_err().contains("账号实例"));
}
#[test]
fn validates_metadata_mcp_and_native_capabilities_without_launching() {
    let mut bad = input();
    bad.cwd = "\0".into();
    assert!(prepare(bad).is_err());
    let mut bad = input();
    bad.session["messages"][0]["id"] = json!("assistant-new");
    assert!(prepare(bad).is_err());
    for content in ["not-json", "[]", "{\"mcpServers\":{\"bad\":null}}"] {
        let mut bad = input();
        bad.configuration["resources"] = json!([
            {"id":"mcp","kind":"mcp","path":fixture_path("/project/mcp.json"),"enabled":true,"content":content},
            {"id":"healthy","kind":"mcp","path":fixture_path("/project/healthy.json"),"enabled":true,"content":r#"{"mcpServers":{"invalid":false,"healthy":{"command":"node"}}}"#}
        ]);
        let plan = prepare(bad).unwrap();
        assert_eq!(plan.request.mcp_servers, vec![json!({"name":"healthy","command":"node"})]);
    }
    let mut bad = input();
    bad.agent_id = "cursor".into();
    bad.profile_id = "model".into();
    assert!(prepare(bad).unwrap_err().contains("不提供自定义模型"));
}
#[test]
fn path_components_cannot_escape_selected_resource_roots() {
    let mut input = input();
    input.configuration["resources"] = json!([{"id":"escape","kind":"rule","path":fixture_path("/project/../other/RULE.md"),"enabled":true,"content":"DO NOT LOAD"}]);
    assert!(!prepare(input)
        .unwrap()
        .request
        .instructions
        .contains("DO NOT LOAD"));
}
#[test]
fn empty_resume_and_legacy_null_permission_keep_cold_context() {
    let mut input = input();
    input.session["nativeIds"] = json!({"codex//":""});
    input.session["permissionMode"] = Value::Null;
    input.session["messages"].as_array_mut().unwrap().insert(0, json!({
        "id":"prior","role":"assistant","name":"Codex","status":"completed",
        "blocks":[{"id":"prior-text","type":"text","text":"保留上一轮执行结果"}]
    }));
    let plan = prepare(input).unwrap();
    assert!(plan.request.resume_id.is_none());
    assert_eq!(plan.request.permission_mode, PermissionMode::Auto);
    assert!(plan.request.prompt.contains("保留上一轮执行结果"));
    assert!(plan.request.prompt.contains(&plan.resume_prompt));
}

fn mixed_role_history() -> SingleTurnPreparation {
    let mut value = input();
    value.configuration["roles"] = json!([
        {"id":"reviewer","name":"需求专家","agentId":"codex","profileId":"","identity":"PRIVATE_ROLE_INSTRUCTIONS"}
    ]);
    value.session["nativeIds"] = json!({
        "codex//":"old-default-thread", "codex//reviewer":"old-role-thread"
    });
    value.session["messages"] = json!([
        {"id":"normal-user","role":"user","name":"你","blocks":[{"id":"a","type":"text","text":"列出需求"}]},
        {"id":"normal-answer","role":"assistant","name":"Codex","nativeKey":"codex//","runId":"ordinary","status":"completed","blocks":[{"id":"b","type":"text","text":"待核对需求列表"}]},
        {"id":"role-user","role":"user","name":"你","mentionIds":["reviewer"],"blocks":[{"id":"c","type":"text","text":"帮我核对需求状态"}]},
        {"id":"role-answer","role":"assistant","name":"需求专家","roleId":"reviewer","nativeKey":"codex//reviewer","runId":"role-run","status":"completed","blocks":[
            {"id":"d","type":"text","text":"需求 A-7319 已同步为待开发"},
            {"id":"private","type":"thought","text":"PRIVATE_REASONING"},
            {"id":"trace","type":"tool","text":"PRIVATE_TOOL_TRANSCRIPT"}
        ]},
        {"id":"follow-up","role":"user","name":"你","blocks":[{"id":"e","type":"text","text":"刚才那个需求现在是什么状态？"}]}
    ]);
    value
}

#[test]
fn ordinary_and_addressed_roles_receive_the_same_public_conversation_on_switch() {
    let value = mixed_role_history();
    for queued in [false, true] {
        let plan = prepare(SingleTurnPreparation { queued, ..value.clone() }).unwrap();
        assert!(plan.request.resume_id.is_none());
        assert_eq!(plan.assistant["nativeKey"], "/role-history-v1/codex//");
        assert!(plan.assistant["roleId"].is_null());
        assert!(plan.request.prompt.contains("需求专家: 需求 A-7319 已同步为待开发"));
        assert!(plan.request.prompt.contains("刚才那个需求现在是什么状态？"));
        assert!(!plan.request.prompt.contains("PRIVATE_"));
        assert!(!plan.request.instructions.contains("PRIVATE_ROLE_INSTRUCTIONS"));
        assert!(plan.context_runs.contains(&"role-run".into()));
    }
    let mut reverse = value;
    reverse.session["messages"].as_array_mut().unwrap().splice(
        4..4,
        [json!({"id":"ordinary-after","role":"assistant","name":"Codex","nativeKey":"codex//","status":"completed","blocks":[{"id":"f","type":"text","text":"用户确认按原状态交付"}]})],
    );
    reverse.session["messages"][5]["mentionIds"] = json!(["reviewer"]);
    let plan = prepare(reverse).unwrap();
    assert!(plan.request.resume_id.is_none());
    assert_eq!(plan.assistant["roleId"], "reviewer");
    assert!(plan.request.prompt.contains("用户确认按原状态交付"));
}

#[test]
fn already_mixed_legacy_threads_are_refreshed_once_and_contiguous_turns_resume() {
    let mut value = mixed_role_history();
    value.session["messages"].as_array_mut().unwrap().insert(
        4,
        json!({"id":"legacy-reply","role":"assistant","name":"Codex","nativeKey":"codex//",
            "status":"completed","blocks":[{"id":"legacy-text","type":"text","text":"我没有看到角色的结果"}]}),
    );
    let first = prepare(value.clone()).unwrap();
    assert!(first.request.resume_id.is_none());
    assert!(first.request.prompt.contains("需求 A-7319 已同步为待开发"));
    let key = first.assistant["nativeKey"].as_str().unwrap();
    value.session["messages"][4]["nativeKey"] = json!(key);
    value.session["nativeIds"][key] = json!("refreshed-thread");
    let next = prepare(value.clone()).unwrap();
    assert_eq!(next.request.resume_id.as_deref(), Some("refreshed-thread"));
    assert_eq!(next.request.prompt, "刚才那个需求现在是什么状态？");
    assert_eq!(next.assistant["nativeKey"], key);

    value.session["messages"].as_array_mut().unwrap().insert(
        5,
        json!({"id":"updated-role-reply","role":"assistant","name":"需求专家","roleId":"reviewer",
            "status":"completed","blocks":[{"id":"updated-text","type":"text","text":"已改为开发中"}]}),
    );
    let switched_again = prepare(value).unwrap();
    assert!(switched_again.request.resume_id.is_none());
    assert!(switched_again.request.prompt.contains("已改为开发中"));
}

#[test]
fn restored_shared_thread_and_native_commands_keep_their_native_context() {
    let mut value = mixed_role_history();
    value.session["nativeIds"]["/role-history-v1/codex//"] = json!("restored-thread");
    value.session["checkpointRestore"] = json!({"bootstrapTranscript":false,"prefixMessages":4});
    let restored = prepare(value.clone()).unwrap();
    assert_eq!(restored.request.resume_id.as_deref(), Some("restored-thread"));

    value.session["messages"][4]["blocks"][0]["text"] = json!("/compact");
    let compact = prepare(value.clone()).unwrap();
    assert_eq!(compact.request.resume_id.as_deref(), Some("restored-thread"));
    assert_eq!(compact.request.action.as_deref(), Some("compact"));

    value.session["messages"][4]["blocks"][0]["text"] = json!("刚才那个需求现在是什么状态？");
    value.session["checkpointRestore"]["bootstrapTranscript"] = Value::Bool(true);
    let empty = prepare(value).unwrap();
    assert!(empty.request.resume_id.is_none());
    assert!(empty.request.prompt.contains("需求 A-7319 已同步为待开发"));
}

#[test]
fn literal_arguments_are_not_reparsed_or_interpreted_as_replacements() {
    let commands = json!([{"name":"inspect","prompt":"$ARGUMENTS / $1 / $2 / $9 / $1x / $1中文"}]);
    assert_eq!(
        commands::expand("/inspect $& $1", commands.as_array().unwrap()),
        "$& $1 / $& / $1 /  / $1x / $&中文"
    );
    assert_eq!(
        commands::expand("/inspect $中文", commands.as_array().unwrap()),
        "$中文 / $中文 /  /  / $1x / $中文中文"
    );
    assert_eq!(
        commands::expand("/inspect $ARGUMENTS", commands.as_array().unwrap()),
        "$ARGUMENTS / $ARGUMENTS /  /  / $1x / $ARGUMENTS中文"
    );
}
#[test]
fn truncation_respects_utf16_budget_without_broken_unicode() {
    assert_eq!(tail("abc😀def", 5), "😀def");
    assert_eq!(tail("abc😀def", 4), "def");
    let mut input = input();
    let request = "😀".repeat(16_001);
    input.session["messages"][0]["blocks"][0]["text"] = json!(request);
    assert_eq!(prepare(input.clone()).unwrap().request.prompt, request);
    input.session["messages"].as_array_mut().unwrap().insert(0, json!({
        "id":"prior","role":"assistant","name":"Codex","status":"completed",
        "blocks":[{"id":"prior-text","type":"text","text":"上一轮执行结果"}]
    }));
    let plan = prepare(input).unwrap();
    assert!(!plan.request.prompt.contains('\u{fffd}'));
    assert!(plan.request.prompt.ends_with(&request), "the current request must remain complete even beyond the history budget");
    assert!(plan.request.prompt.contains("本次用户请求（完整）"));
    assert!(plan.request.prompt.contains("上一轮执行结果"));
}

#[test]
fn scheduled_sessions_preserve_permission_in_native_preparation_request() {
    for (value, expected) in [
        (json!("ask"), PermissionMode::Ask),
        (json!("auto"), PermissionMode::Auto),
        (json!("full"), PermissionMode::Full),
        (Value::Null, PermissionMode::Auto),
    ] {
        let mut scheduled = input();
        scheduled.session["scheduleId"] = json!("isolated-schedule");
        scheduled.session["permissionMode"] = value;
        let plan = prepare(scheduled).unwrap();
        assert_eq!(plan.request.permission_mode, expected);
    }
    let mut missing = input();
    missing.session.as_object_mut().unwrap().remove("permissionMode");
    assert_eq!(prepare(missing).unwrap().request.permission_mode, PermissionMode::Auto);
    let mut invalid = input();
    invalid.session["permissionMode"] = json!("invalid");
    assert!(prepare(invalid).is_err());
}

#[test]
fn selected_design_reference_is_in_instructions_not_visible_user_text() {
    let mut input = input();
    input.session["pluginContexts"] = json!([
        {"id":"picked","label":"选中标题","scope":{"projectId":"project","nodeId":"node"}},
        {"id":"other","scope":{"projectId":"other-project","nodeId":"other-node"}}
    ]);
    let messages = input.session["messages"].as_array_mut().unwrap();
    let user = messages.iter_mut().rev().find(|m|m["role"]=="user").unwrap();
    user["mentionIds"] = json!(["design:picked","design:missing"]);
    let plan = prepare(input).unwrap();
    assert!(plan.request.instructions.contains("design_document"));
    assert!(plan.request.instructions.contains("选中标题"));
    assert!(!plan.request.instructions.contains("other-node"));
    assert!(!plan.request.prompt.contains("唯一 commandId"));
}

#[test]
fn lumo_reference_uses_bounded_concierge_only_for_the_current_turn() {
    let mut request = input();
    let user = request.session["messages"].as_array_mut().unwrap().last_mut().unwrap();
    user["mentionIds"] = json!(["lumo:guide"]);
    let plan = prepare(request.clone()).unwrap();
    assert!(plan.request.instructions.contains("tools_load({module:\"lumo\""));
    assert!(plan.request.instructions.contains("lumo_guide"));
    assert!(plan.request.instructions.contains("lumo_dispatch"));
    assert!(plan.request.instructions.contains("用户只要求分析或设计时"));
    assert_eq!(plan.assistant["name"], "Lumo");
    assert_eq!(plan.assistant["lumoContext"], true);
    assert!(plan.request.resume_id.is_none());
    let mut mixed = request.clone();
    mixed.configuration["roles"] = json!([{"id":"worker","name":"执行者","agentId":mixed.agent_id}]);
    mixed.session["messages"].as_array_mut().unwrap().last_mut().unwrap()["mentionIds"] = json!(["lumo:guide","worker"]);
    let delegated = prepare(mixed).unwrap();
    assert_eq!(delegated.assistant["name"], "Lumo");
    assert_eq!(delegated.assistant["lumoDispatchRoleId"], "worker");
    request.session["messages"].as_array_mut().unwrap().push(json!({
        "id":"next-user","role":"user","name":"用户",
        "blocks":[{"id":"next-text","type":"text","text":"另一个普通问题"}]
    }));
    let ordinary = prepare(request).unwrap();
    assert!(!ordinary.request.instructions.contains("## @lumo 统一管家"));
    assert_ne!(ordinary.assistant["lumoContext"], true);
}


#[test]
fn explicit_role_dispatch_fails_closed_and_receipts_use_the_project_scope() {
    let mut turn = input();
    turn.session["messages"][0]["mentionIds"] = json!(["reviewer"]);
    turn.session["messages"][0]["directRoleIds"] = json!(["reviewer"]);
    turn.session["workspaceId"] = json!("mine");
    turn.session["workspaceIds"] = json!(["mine", "companion"]);
    turn.configuration["roles"] = json!([]);
    assert!(prepare(turn.clone()).err().unwrap().contains("已移除"));
    turn.configuration["roles"] = json!([{
        "id":"reviewer","name":"评审","identity":"仔细复核","configurationVersion":4,
        "automaticPaused":true,"agentId":"", "profileId":""
    }]);
    assert!(prepare(turn.clone()).err().unwrap().contains("执行器未配置"));
    turn.configuration["roles"][0]["agentId"] = json!(turn.agent_id);
    turn.configuration["roles"][0]["providerInstanceId"] = json!("missing-account");
    assert!(prepare(turn.clone()).err().unwrap().contains("账号实例"));
    turn.configuration["roles"][0].as_object_mut().unwrap().remove("providerInstanceId");
    assert!(prepare(turn.clone()).err().unwrap().contains("执行项目"));
    turn.configuration["workspaces"] = json!([{"id":"mine","path":turn.cwd},{"id":"companion"}]);
    let companion = if cfg!(windows) { "C:/fixture/companion" } else { "/fixture/companion" };
    turn.session["projectDirectories"] = json!([{"id":"companion","path":companion}]);
    let plan = prepare(turn.clone()).unwrap();
    assert_eq!(plan.assistant["roleId"], "reviewer");
    assert_eq!(plan.assistant["roleExecution"], json!({
        "configurationVersion":4,"assignment":"specified","workspaceIds":["mine","companion"],
        "userMessageId":turn.session["messages"][0]["id"]
    }));
    assert_eq!(plan.assistant["roleExecutionSite"], json!({
        "runId":turn.run_id,"directory":turn.cwd,"additionalDirectories":[companion],
        "isolation":"project","locationSource":"workspace"
    }));

    turn.session["inboxId"] = json!("task");
    turn.session["roleIds"] = json!(["another-role"]);
    assert!(prepare(turn).err().unwrap().contains("绑定其他角色"));
}

#[test]
fn fixed_role_uses_the_bound_configuration_without_a_mention_and_rejects_rerouting() {
    let mut turn = input();
    turn.configuration["roles"] = json!([
        {"id":"writer","name":"写作者","agentId":turn.agent_id,"nativeModel":"writing-model"},
        {"id":"reviewer","name":"审阅者","agentId":turn.agent_id}
    ]);
    turn.session["fixedRoleId"] = json!("writer");
    turn.session["messages"][0]["mentionIds"] = json!([]);
    let plan = prepare(turn.clone()).unwrap();
    assert_eq!(plan.request.native_model.as_deref(), Some("writing-model"));
    assert_eq!(plan.assistant["roleId"], "writer");
    assert_eq!(plan.assistant["roleExecution"]["userMessageId"], turn.session["messages"][0]["id"]);
    assert!(plan.assistant["roleExecution"]["assignment"].is_null());
    let mut detached = turn.clone();
    let root = Path::new(&turn.cwd).parent().unwrap();
    detached.session["workspaceId"] = json!("");
    detached.cwd = root.join("chats").join("thread").to_string_lossy().into();
    detached.queued = true;
    let plan = prepare_with_history(detached, Some(root)).unwrap();
    assert_eq!(plan.assistant["roleExecutionSite"]["isolation"], "directory");
    assert_eq!(plan.assistant["roleExecutionSite"]["locationSource"], "queue");
    for different in ["reviewer", "lumo:guide", "team:auto", "device:another"] {
        let mut changed = turn.clone();
        changed.session["messages"][0]["mentionIds"] = json!([different]);
        assert!(prepare(changed).err().unwrap().contains("绑定"));
    }
    turn.session.as_object_mut().unwrap().remove("fixedRoleId");
    turn.configuration["roleRecords"] = json!({"conversations":[{
        "sessionId":turn.session["id"],"workspaceId":turn.session["workspaceId"],"roleId":"writer"
    }]});
    assert_eq!(prepare(turn).unwrap().assistant["roleId"], "writer");
}

#[test]
fn concierge_turn_keeps_its_executor_and_carries_the_selected_role() {
    let mut turn = input();
    turn.configuration["roles"] = json!([{
        "id":"reviewer","name":"评审","identity":"不混入管家指令","agentId":turn.agent_id,
        "profileId":"","nativeModel":"role-only-model"
    }]);
    turn.session["messages"][0]["mentionIds"] = json!(["lumo:guide","reviewer"]);
    turn.session["messages"][0]["directRoleIds"] = json!(["reviewer"]);
    let plan = prepare(turn.clone()).unwrap();
    assert_eq!(plan.assistant["name"], "Lumo");
    assert!(plan.assistant["roleId"].is_null());
    assert_ne!(plan.request.native_model.as_deref(), Some("role-only-model"));
    assert_eq!(plan.assistant["lumoDispatchRoleId"], "reviewer");
    assert!(plan.request.prompt.contains("\"roleId\":\"reviewer\""));
    turn.configuration["lumoSettings"] = json!({"roleIds":[]});
    assert!(prepare(turn).err().unwrap().contains("不在管家可调用范围"));
}

#[test]
fn managed_task_role_continues_without_inventing_a_user_mention() {
    let mut value = input();
    value.configuration["roles"] = json!([{"id":"task-writer","name":"任务专家","identity":"TASK_ROLE_CONTINUATION","agentId":value.agent_id,"profileId":"","nativeModel":"specialist"}]);
    value.session["inboxId"] = json!("task"); value.session["roleIds"] = json!(["task-writer"]);
    let original = value.session["messages"].clone();
    let plan = prepare(value.clone()).unwrap();
    assert!(plan.request.instructions.contains("TASK_ROLE_CONTINUATION"));
    assert_eq!(plan.request.native_model.as_deref(), Some("specialist"));
    assert_eq!(plan.assistant["roleId"], "task-writer");
    let user = original.as_array().unwrap().iter().rev().find(|m| m["role"] == "user").unwrap();
    assert_eq!(plan.request.logical_turn.as_ref().unwrap().user_digest, crate::host_store::fingerprint(&crate::checkpoints::turns::semantic(user).unwrap()));

    value.configuration["roles"][0].as_object_mut().unwrap().remove("nativeModel");
    value.configuration["profiles"] = json!([{
        "id":"shared-profile","name":"共享模型","model":"shared-model",
        "protocol":"responses","baseUrl":"http://localhost:8080/v1"
    }]);
    value.profile_id = "shared-profile".into();
    value.session["profileId"] = json!("shared-profile");
    value.session["reasoningEffort"] = json!("high");
    let inherited = prepare(value).unwrap();
    assert_eq!(inherited.request.profile.unwrap().model, "shared-model");
    assert_eq!(inherited.request.reasoning_effort.as_deref(), Some("high"));
    assert_eq!(inherited.assistant["roleId"], "task-writer");
}

#[test]
fn scanned_second_mount_skill_reaches_the_single_turn_request() {
    let root = std::env::temp_dir().join(format!("lumo-mount-{}", uuid::Uuid::new_v4()));
    let first = root.join("first");
    let second = root.join("Second Mount");
    let skill = second.join(".lumo/skills/report");
    std::fs::create_dir_all(&first).unwrap();
    std::fs::create_dir_all(&skill).unwrap();
    std::fs::write(skill.join("SKILL.md"), "# Report\nSECOND_MOUNT_BODY").unwrap();
    let mount = dunce::canonicalize(&second).unwrap();
    let private = second.join("private");
    std::fs::create_dir_all(&private).unwrap();
    let scanned = crate::storage::scan(mount.to_str().unwrap());
    let found = scanned.iter().find(|r| r.kind == "skill").unwrap();
    let mut turn = input();
    turn.cwd = first.to_string_lossy().into_owned();
    turn.session["workspaceId"] = json!("mine");
    turn.session["messages"][0]["mentionIds"] =
        json!([format!("resource:{}", found.id), "resource:foreign", "resource:sibling"]);
    turn.configuration["workspaces"] = json!([
        {"id":"mine","path":first,"roots":[{"path":first},{"path":mount}]},
        {"id":"other","homePath":private}
    ]);
    turn.configuration["resources"] = json!([
        found,
        {"id":"foreign","kind":"skill","name":"foreign","path":mount.join("private/SKILL.md"),"content":"FOREIGN_BODY"},
        {"id":"sibling","kind":"skill","name":"sibling","path":root.join("Second Mount-old/SKILL.md"),"content":"SIBLING_BODY"}
    ]);
    #[cfg(windows)]
    {
        let alternate = root.join("second mount");
        let mut variant = turn.clone();
        variant.configuration["workspaces"][0]["roots"][1]["path"] = json!(alternate);
        // TEMP can have an 8.3 prefix. Keep the original root for this case
        // while both the scan and the foreign resource use long paths.
        let instructions = prepare(variant).unwrap().request.instructions;
        assert!(!instructions.contains("FOREIGN_BODY"));
        assert!(!instructions.contains("SIBLING_BODY"));
        // Respect both default NTFS semantics and case-sensitive test directories.
        assert_eq!(
            instructions.contains("SECOND_MOUNT_BODY"),
            alternate.canonicalize().ok() == second.canonicalize().ok()
        );
        // A persisted task can instead have a long root and short resource
        // paths. Selection uses the snapshot body even if the file is offline.
        let mut saved = turn.clone();
        saved.configuration["resources"][0]["path"] = json!(second.join("saved/SKILL.md"));
        saved.configuration["resources"][1]["path"] = json!(private.join("saved/SKILL.md"));
        let instructions = prepare(saved).unwrap().request.instructions;
        assert!(instructions.contains("SECOND_MOUNT_BODY"));
        assert!(!instructions.contains("FOREIGN_BODY"));
    }
    #[cfg(unix)]
    {
        // Exercise both spellings even when the system temp path has no symlinks.
        let alias = root.join("managed-link");
        std::os::unix::fs::symlink(&private, &alias).unwrap();
        let mut linked = turn.clone();
        linked.configuration["workspaces"][1]["homePath"] = json!(alias);
        let instructions = prepare(linked).unwrap().request.instructions;
        assert!(instructions.contains("SECOND_MOUNT_BODY"));
        assert!(!instructions.contains("FOREIGN_BODY"));
    }
    let plan = prepare(turn).unwrap();
    std::fs::remove_dir_all(root).unwrap();
    assert!(plan.request.instructions.contains("SECOND_MOUNT_BODY"));
    assert!(!plan.request.instructions.contains("FOREIGN_BODY"));
    assert!(!plan.request.instructions.contains("SIBLING_BODY"));
}
