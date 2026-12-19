use super::*;
pub(super) struct Acp;
impl ProviderAdapter for Acp {
    fn reusable(&self) -> bool { true }
    fn direct_models(&self, agent: &Agent, cwd: &str, path: &str) -> Option<ModelFuture> {
        if !crate::cursor_models::is_cursor(agent) {
            return None;
        }
        let agent = agent.clone();
        let cwd = cwd.to_string();
        let path = path.to_string();
        Some(Box::pin(async move {
            crate::cursor_models::discover(&agent, &cwd, &path).await
        }))
    }
    fn models(&self, p: Arc<Process>) -> ModelFuture {
        Box::pin(async move {
            let models = {
                let init=p.rpc("initialize",json!({"protocolVersion":1,"clientInfo":{"name":"lumo","version":"0.1.0"},"clientCapabilities":{}})).await?;
                let response = acp_session(
                    &p,
                    &init,
                    "session/new",
                    json!({"cwd":p.request.cwd,"mcpServers":[]}),
                )
                .await?;
                if let Some(models) = response["models"]["availableModels"].as_array() {
                    models.clone()
                } else {
                    response["configOptions"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter(|o| o["category"] == "model" || o["id"] == "model")
                        .flat_map(|o| o["options"].as_array().cloned().unwrap_or_default())
                        .collect()
                }
            };
            Ok(models)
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
            let prompt = format!("{}\n\n{}", r.instructions, r.prompt);
            let init = p.initialize_acp().await?;
            if init["protocolVersion"] != 1 {
                return Err("ACP 版本不兼容".into());
            }
            let mcp = crate::mcp::normalize(
                &r.mcp_servers,
                "acp",
                Some(&init["agentCapabilities"]["mcpCapabilities"]),
                |message| p.emit("notice", json!({"message":message})),
            );
            let mut params = json!({"cwd":r.cwd,"mcpServers":mcp});
            let method = if let Some(id) = &r.resume_id {
                if p.reused_thread.is_none() && init["agentCapabilities"]["loadSession"] != true {
                    return Err("该 ACP Agent 不支持恢复，请新建会话".into());
                }
                params["sessionId"] = json!(id);
                "session/load"
            } else {
                "session/new"
            };
            let result = if let Some(id) = &p.reused_thread { json!({"sessionId":id}) } else { start_with_optional_mcp(&p, params, |params| {
                acp_session(&p, &init, method, params)
            }).await? };
            if r.agent.id == "deveco"
                && result["configOptions"].as_array().is_some_and(|options| {
                    options.iter().any(|option| {
                        option["category"] == "model"
                            && option["currentValue"] == "unknown/unknown"
                            && option["options"].as_array().is_some_and(Vec::is_empty)
                    })
                })
            {
                return Err("DevEco Code 没有可用模型。请在终端运行 deveco auth login 登录华为账号，或在 DevEco Code 中配置其他模型后重试。".into());
            }
            if let (Some(expected), Some(actual)) =
                (r.resume_id.as_deref(), result["sessionId"].as_str())
            {
                if expected != actual {
                    return Err("ACP 返回的原生会话与请求的恢复 ID 不一致，已停止任务。".into());
                }
            }
            let id = r
                .resume_id
                .clone()
                .or_else(|| result["sessionId"].as_str().map(str::to_string))
                .ok_or("ACP 未返回 sessionId")?;
            p.bind_native_thread(&id).await?;
            p.emit("session", json!({"id":id}));
            if let Some(model) = r
                .profile
                .as_ref()
                .map(|p| &p.model)
                .or(r.native_model.as_ref())
            {
                if !crate::cursor_models::is_cursor(&r.agent) {
                    p.rpc("session/set_model", json!({"sessionId":id,"modelId":model}))
                        .await?;
                }
            }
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
            p.finish(json!({"status":if result["stopReason"]=="end_turn"{"completed"}else if result["stopReason"]=="cancelled"{"cancelled"}else{"error"},"error":if result["stopReason"]=="end_turn"{Value::Null}else{result.clone()}}));
            Ok(())
        })
    }

    fn configure_prefix(&self, cmd: &mut Command, req: &RunRequest) -> Result<(), String> {
        if crate::cursor_models::is_cursor(&req.agent) {
            if let Some(model) = &req.native_model {
                cmd.args(["--model", model]);
            }
        }
        Ok(())
    }

    fn incoming(&self, p: Arc<Process>, v: Value) -> EventFuture {
        Box::pin(async move {
            if handle_client_request(&p, &v).await {
                return;
            }
            let method = v["method"].as_str().unwrap_or("");
            let data = &v["params"];
            match method {
                "session/update" => {
                    let u = &data["update"];
                    let update = u["sessionUpdate"].as_str().unwrap_or("");
                    let thread = p.thread.lock().await.clone();
                    let expected = (!thread.is_empty()).then_some(thread.as_str()).or(p.reused_thread.as_deref());
                    if expected.is_some_and(|id| data["sessionId"].as_str() != Some(id)) {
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
                        "agent_message_chunk" => p.emit(
                            "text",
                            json!({"id":"acp","text":u["content"]["text"],"delta":true}),
                        ),
                        "agent_thought_chunk" => {
                            p.emit("thought", json!({"text":u["content"]["text"]}))
                        }
                        "tool_call" | "tool_call_update" => p.emit("tool", u.clone()),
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

// Discover model identifiers from the CLI itself, without starting a user turn.
async fn authenticate_acp(p: &Process, init: &Value) -> Result<(), String> {
    // Called only after an explicit authentication-required protocol error.
    if init["authMethods"]
        .as_array()
        .is_some_and(|methods| methods.iter().any(|method| method["id"] == "cursor_login"))
    {
        p.rpc("authenticate", json!({"methodId":"cursor_login"})).await.map_err(|_| "Cursor 认证未完成，请先在终端运行 cursor-agent login，再重新检测；若已登录，请检查网络连接。".to_string())?;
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
