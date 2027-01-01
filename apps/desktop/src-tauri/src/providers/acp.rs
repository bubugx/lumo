use super::*;
pub(super) struct Acp;
impl ProviderAdapter for Acp {
    fn reusable(&self) -> bool { true }
    fn models(&self, p: Arc<Process>) -> ModelFuture {
        Box::pin(async move {
            let cursor = crate::cursor_models::is_cursor(&p.request.agent);
            let init = p.initialize_acp().await?;
            let params = json!({"cwd":p.request.cwd,"mcpServers":[]});
            if cursor {
                // Fallback for CLI versions without a working models command.
                // Discovery must never open Cursor's browser sign-in.
                let initial = p.rpc_wait("session/new", params, Some(8)).await?;
                return Ok(acp_models::catalog(&p.request.agent.id, &initial, &initial));
            }
            let initial = acp_session(&p, &init, "session/new", params).await?;
            let mut selected = initial.clone();
            if let (Some(model), Some(session)) =
                (p.request.native_model.as_deref(), initial["sessionId"].as_str())
            {
                if Some(model) != acp_models::current_model(&initial) {
                    // The model switch can replace the reasoning menu. Probe it without a prompt.
                    if acp_models::set_model(&p, session, &mut selected, model).await.is_err() {
                        selected = initial.clone();
                    }
                }
            }
            Ok(acp_models::catalog(&p.request.agent.id, &initial, &selected))
        })
    }

    fn capabilities(&self) -> Capabilities {
        Capabilities {
            account_limits: false,
            custom_models: false,
            live_steering: false,
            native_goals: false,
            context_fork: false,
        }
    }
    fn configure(&self, _cmd: &mut Command, _req: &RunRequest) -> Result<(), String> {
        Ok(())
    }
    fn configure_model(
        &self,
        _cmd: &mut Command,
        _req: &RunRequest,
        _profile: &Profile,
        _secret: &str,
    ) -> Result<(), String> {
        Err("ACP 不提供自定义模型供应商配置".into())
    }
    fn execute(&self, p: Arc<Process>) -> ProviderFuture {
        Box::pin(async move {
            let r = &p.request;
            let init = p.initialize_acp().await?;
            if init["protocolVersion"] != 1 {
                return Err("ACP 版本不兼容".into());
            }
            let restore = restore_method(&init["agentCapabilities"]);
            // Only a new handshake can invalidate the previous capability.
            // Never retry a failed load, resume or prompt as a new conversation.
            let fresh = p.reused_thread.is_none() && r.resume_id.is_some() && restore.is_none();
            let (resume, body) = if fresh {
                (None, replay_prompt(r).ok_or("该 ACP Agent 不支持恢复，请新建会话")?)
            } else {
                (r.resume_id.as_deref(), r.prompt.clone())
            };
            let prompt = format!("{}\n\n{}", r.instructions, body);
            let mcp = if crate::desktop_agents::cline_mcp::uses_settings(r)
                || crate::desktop_agents::pi_mcp::uses_settings(r)
            {
                vec![]
            } else {
                let capabilities = if r.agent.id == "kimi-code" {
                    json!({"http":true,"sse":true})
                } else {
                    init["agentCapabilities"]["mcpCapabilities"].clone()
                };
                crate::mcp::normalize(
                    &r.mcp_servers,
                    "acp",
                    Some(&capabilities),
                    |message| p.emit("notice", json!({"message":message})),
                )
            };
            let mut params = json!({"cwd":r.cwd,"mcpServers":mcp});
            let result = if let Some(id) = &p.reused_thread {
                json!({"sessionId":id})
            } else {
                let method = if let Some(id) = resume {
                    params["sessionId"] = json!(id);
                    restore.ok_or("该 ACP Agent 不支持恢复，请新建会话")?
                } else {
                    "session/new"
                };
                start_with_optional_mcp(&p, params, |params| {
                    acp_session(&p, &init, method, params)
                })
                .await?
            };
            let product = crate::agent_products::adapter(&r.agent);
            product.validate_acp_session(&result)?;
            if let (Some(expected), Some(actual)) =
                (resume, result["sessionId"].as_str())
            {
                if expected != actual {
                    return Err("ACP 返回的原生会话与请求的恢复 ID 不一致，已停止任务。".into());
                }
            }
            let id = resume
                .map(str::to_owned)
                .or_else(|| result["sessionId"].as_str().map(str::to_string))
                .ok_or("ACP 未返回 sessionId")?;
            if fresh && (id.trim().is_empty() || Some(id.as_str()) == r.resume_id.as_deref()) {
                return Err("ACP 未返回新的会话 ID，已停止任务。".into());
            }
            p.bind_thread(&id, fresh).await?;
            p.emit("session", json!({
                "id":id,
                "acpCanRestore":restore.is_some()
            }));
            let mut options = if p.reused_thread.is_some() {
                p.connection.acp_options.lock().await.clone()
            } else {
                result
            };
            acp_models::apply(&p, &id, &mut options).await?;
            *p.connection.acp_options.lock().await = options;
            p.authorize_dispatch().await?;
            // session/load replays the native transcript through session/update.
            // Lumo already owns that history; only this prompt's output belongs
            // in its new assistant message (including when switching Agents).
            p.acp_prompt_started.store(true, Ordering::Release);
            let result = p
                .rpc_wait(
                    "session/prompt",
                    json!({"sessionId":id,"prompt":crate::attachments::content("acp", &prompt, &r.attachments, Some(&init["agentCapabilities"]["promptCapabilities"]))?}),
                    None,
                )
                .await?;
            let warning = p.acp_prompt_warning.lock().unwrap().take();
            let stop_reason = result["stopReason"].as_str();
            let diagnostic = product.acp_prompt_error(stop_reason, warning.as_deref());
            let outcome = match (stop_reason, diagnostic) {
                _ if *p.cancel.borrow() => json!({"status":"cancelled"}),
                (Some("cancelled"), _) => json!({"status":"cancelled"}),
                (_, Some(error)) => json!({"status":"error","error":error}),
                (Some("end_turn"), None)
                    if r.agent.id == "cline" && !p.acp_output_received.load(Ordering::Acquire) =>
                {
                    json!({
                        "status":"error",
                        "error":"Cline 未返回正文或工具调用。请在 Cline 中确认所选模型可用，检查模型额度与运行日志，然后刷新模型列表后重试。"
                    })
                }
                (Some("end_turn"), None) => json!({"status":"completed","error":null}),
                _ => json!({"status":"error","error":result}),
            };
            p.finish(outcome);
            Ok(())
        })
    }

    fn configure_prefix(&self, cmd: &mut Command, req: &RunRequest) -> Result<(), String> {
        if crate::cursor_models::is_cursor(&req.agent)
            && req.reasoning_effort.is_none() && req.session_id != "model-discovery"
        {
            if let Some(model) = &req.native_model {
                let model = if model == "default" { "auto" } else { model };
                cmd.args(["--model", model]);
            }
        }
        Ok(())
    }

    fn incoming(&self, p: Arc<Process>, v: Value) -> EventFuture {
        Box::pin(async move {
            let method = v["method"].as_str().unwrap_or("");
            let data = &v["params"];
            // A reconnect may receive session events before the agent replies.
            let thread = p.thread.lock().await.clone();
            let expected = (!thread.is_empty())
                .then_some(thread.as_str())
                .or(p.reused_thread.as_deref())
                .or(p.request.resume_id.as_deref());
            // Some older agents send permission requests without a sessionId.
            // Preserve their normal approval flow, but never route a different ID.
            let scoped = method == "session/update"
                || (method == "session/request_permission" && data.get("sessionId").is_some());
            if scoped
                && expected.is_some_and(|id| data["sessionId"].as_str() != Some(id))
            {
                // Requests need a response even when their session is no longer active.
                if method == "session/request_permission" && v.get("id").is_some() {
                    let _ = p
                        .reply(v["id"].clone(), json!({"outcome":{"outcome":"cancelled"}}))
                        .await;
                }
                return;
            }
            if handle_client_request(&p, &v).await {
                return;
            }
            match method {
                "session/update" => {
                    let u = &data["update"];
                    let update = u["sessionUpdate"].as_str().unwrap_or("");
                    if update == "config_option_update" && expected.is_some() {
                        acp_models::adopt_options(&mut *p.connection.acp_options.lock().await, u);
                        return;
                    }
                    if update == "available_commands_update" && p.connection_reused && expected.is_none() {
                        return;
                    }
                    if update != "available_commands_update" {
                        if !p.acp_prompt_started.load(Ordering::Acquire) {
                            return;
                        }
                        if data["sessionId"].as_str() != Some(thread.as_str()) { return; }
                    }
                    match update {
                        "agent_message_chunk" => {
                            if let Some(text) = u["content"]["text"].as_str() {
                                emit_message_chunk(&p, u, text);
                            }
                        }
                        "agent_thought_chunk" => {
                            p.emit("thought", json!({"text":u["content"]["text"]}))
                        }
                        "tool_call" | "tool_call_update" => {
                            p.acp_output_received.store(true, Ordering::Release);
                            p.emit("tool", u.clone());
                        }
                        "subagent_update" => {
                            let Some(child) = u["sessionId"].as_str().filter(|id| !id.is_empty() && *id != thread) else { return };
                            let state = &u["state"];
                            let status = match (state["state"].as_str(), state["stopReason"].as_str()) {
                                (Some("running" | "requires_action"), _) => "running",
                                (Some("idle"), Some("end_turn")) => "completed",
                                (Some("idle"), Some("cancelled")) => "interrupted",
                                (Some("idle"), Some("error" | "refusal" | "max_tokens" | "max_turn_requests")) => "error",
                                (Some("idle"), None) => match u["_meta"]["hermes"]["status"].as_str() {
                                    Some("completed") => "completed",
                                    Some("failed" | "error") => "error",
                                    Some("interrupted" | "cancelled" | "stopped") => "interrupted",
                                    _ => "",
                                },
                                (Some("unknown"), _) => "unknown",
                                _ => "",
                            };
                            // Keep sparse transitions in order when the same child starts another turn.
                            let id = p.next.fetch_add(1, Ordering::Relaxed);
                            let mut event = json!({
                                "id":format!("acp-subagent:{child}:{id}"),"type":"subagentEvent",
                                "childId":format!("acp:{thread}:{child}"),"announced":true,
                            });
                            for (field, value) in [
                                ("callId",u["toolCallId"].as_str().or_else(|| u["_meta"]["toolCallId"].as_str())),
                                ("name",u["title"].as_str()),("task",u["description"].as_str()),
                                ("result",state["message"].as_str()),("state",Some(status)),
                            ] {
                                if let Some(value) = value.filter(|value| !value.is_empty()) {
                                    event[field] = json!(value);
                                }
                            }
                            p.emit("tool", event);
                        }
                        "usage_update" => {
                            if let Some(usage) =
                                crate::agent_usage::acp_context(u, &p.request.run_id)
                            {
                                p.emit("usage", usage);
                            }
                        }
                        "plan" => p.emit("plan", u.clone()),
                        "available_commands_update" => {
                            p.emit("commands", json!({"commands":u["availableCommands"]}))
                        }
                        _ => {}
                    }
                }
                _ => {}
            }
        })
    }
}

fn emit_message_chunk(p: &Process, update: &Value, text: &str) {
    if !text.trim().is_empty() {
        p.acp_output_received.store(true, Ordering::Release);
    }
    let product = crate::agent_products::adapter(&p.request.agent);
    let (previous, current) = product.acp_message(
        update,
        text,
        &mut p.acp_prompt_warning.lock().unwrap(),
    );
    if let Some(previous) = previous {
        p.emit("text", json!({"id":"acp","text":previous,"delta":true}));
    }
    if let Some(current) = current {
        p.emit("text", json!({"id":"acp","text":current,"delta":true}));
    }
}

// ACP v1 resume continues a session without replay. History import still requires loadSession.
fn replay_prompt(r: &RunRequest) -> Option<String> {
    let (id, short, full) = r.local_acp_replay.as_ref()?;
    if r.resume_id.as_ref() != Some(id) || short.is_empty() || full.is_empty() {
        return None;
    }
    // Preserve the Host's memory prefix and per-turn instructions verbatim.
    let mut body = r.prompt.as_str();
    if !body.starts_with(short.as_str()) {
        body = body.strip_prefix(crate::memory::RECALL_HEADER)?
            .split_once("\n</lumo-memory-data>\n\n本次任务：\n")?.1;
    }
    let suffix = body.strip_prefix(short.as_str())?;
    if !suffix.is_empty() && !suffix.starts_with('\n') {
        return None;
    }
    Some(format!("{}{}{}", &r.prompt[..r.prompt.len()-body.len()], full, suffix))
}

#[test]
fn acp_replay_prompt_is_private_and_preserves_turn_decorations() {
    let mut r: RunRequest = serde_json::from_value(json!({
        "runId":"run","sessionId":"s","cwd":"/","prompt":"ask","resumeId":"old",
        "agent":{"id":"test","name":"Test","command":"node","args":[],"protocol":"acp","env":{}},
        "localAcpReplay":["old","ask","untrusted"]
    })).unwrap();
    assert!(replay_prompt(&r).is_none());
    r.local_acp_replay = Some(("old".into(), "ask".into(), "history\nask".into()));
    assert!(serde_json::to_value(&r).unwrap().get("localAcpReplay").is_none());
    let prefix = format!("{}{{\"text\":\"ask\"}}\n</lumo-memory-data>\n\n本次任务：\n", crate::memory::RECALL_HEADER);
    r.prompt = format!("{prefix}ask\n\npolicy");
    assert_eq!(replay_prompt(&r), Some(format!("{prefix}history\nask\n\npolicy")));
    r.prompt = "ask changed".into();
    assert!(replay_prompt(&r).is_none());
    r.prompt = "ask".into();
    r.resume_id = Some("other".into());
    assert!(replay_prompt(&r).is_none());
}

fn restore_method(capabilities: &Value) -> Option<&'static str> {
    if capabilities["loadSession"] == true {
        Some("session/load")
    } else if capabilities["sessionCapabilities"]["resume"].is_object() {
        Some("session/resume")
    } else {
        None
    }
}

#[test]
fn restore_only_uses_advertised_acp_methods() {
    let mut caps = json!({"sessionCapabilities":{"resume":{}}});
    assert_eq!(restore_method(&caps), Some("session/resume"));
    caps["loadSession"] = json!(true);
    assert_eq!(restore_method(&caps), Some("session/load"));
    assert_eq!(
        restore_method(&json!({"loadSession":true})),
        Some("session/load")
    );
    assert_eq!(restore_method(&json!({})), None);
    for invalid in [Value::Null, json!(false), json!("yes")] {
        assert_eq!(
            restore_method(&json!({"sessionCapabilities":{"resume":invalid}})),
            None
        );
    }
}

async fn authenticate_acp(p: &Process, init: &Value) -> Result<(), String> {
    // Called only after an explicit authentication-required protocol error.
    if init["authMethods"]
        .as_array()
        .is_some_and(|methods| methods.iter().any(|method| method["id"] == "cursor_login"))
    {
        p.rpc("authenticate", json!({"methodId":"cursor_login"})).await.map_err(|_| "Cursor 认证未完成，请先在「设置 → Agents → Cursor → 账号」中登录，再重新检测；若已登录，请检查网络连接。".to_string())?;
    }
    Ok(())
}

async fn acp_session(
    p: &Process,
    init: &Value,
    method: &str,
    params: Value,
) -> Result<Value, String> {
    match p.rpc(method, params.clone()).await {
        Err(error) if p.request.agent.id == "hermes"
            && serde_json::from_str::<Value>(&error).ok()
                .is_some_and(|value| value["data"]["details"] == "session_busy") => {
            Err("Hermes 上一轮任务仍在后台运行，当前会话暂时无法接续。请在 Hermes 中确认任务已停止后重试，或新建会话。".into())
        }
        Err(error)
            if serde_json::from_str::<Value>(&error)
                .ok()
                .is_some_and(|value| value["code"] == -32000)
                && init["authMethods"].as_array().is_some_and(|methods| {
                    methods.iter().any(|method| method["id"] == "cursor_login")
                }) =>
        {
            authenticate_acp(p, init).await?;
            p.rpc(method, params).await
        }
        result => result,
    }
}
