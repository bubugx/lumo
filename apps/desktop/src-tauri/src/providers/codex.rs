use super::*;
pub(super) struct Codex;
impl ProviderAdapter for Codex {
    fn reusable(&self) -> bool {
        true
    }
    fn models(&self, p: Arc<Process>) -> ModelFuture {
        Box::pin(async move {
            let models = {
                p.initialize_codex().await?;
                let mut models = codex_model_catalog(&p).await?;
                let (config, account) = codex_model_context(&p).await;
                let (default, source) = codex_default_model(&models, &config, &account);
                if let Some(id) = default.as_ref().filter(|id| {
                    !models
                        .iter()
                        .any(|m| m["model"].as_str() == Some(id.as_str()))
                }) {
                    models.push(json!({"model":id,"displayName":id}));
                }
                for model in &mut models {
                    model["isDefault"] = json!(model["model"].as_str() == default.as_deref());
                    model["defaultSource"] = json!(source);
                }
                models
            };
            Ok(models)
        })
    }
    fn read_quota(&self, p: Arc<Process>) -> QuotaFuture {
        Box::pin(async move {
            p.initialize_codex().await?;
            match p.rpc_wait("account/rateLimits/read", json!({}), Some(15)).await {
                Ok(limits) => Ok(crate::agent_usage::codex_limits(&limits)),
                Err(error) => {
                    let lower = error.to_lowercase();
                    if lower.contains("authentication required") {
                        Err("请先登录此 Codex 账号，再查询订阅额度。".into())
                    } else if lower.contains("chatgpt") && lower.contains("rate limit") {
                        Err("当前 Codex 登录方式不提供账号额度，请在对应服务商控制台查看；本地 token 用量仍可记录。".into())
                    } else {
                        Err("无法读取 Codex 订阅额度。请检查 CLI 登录和网络后重试。".into())
                    }
                }
            }
        })
    }

    fn capabilities(&self) -> Capabilities {
        Capabilities {
            account_limits: true,
            custom_models: true,
            live_steering: true,
            native_goals: true,
            context_fork: true,
        }
    }
    fn configure(&self, cmd: &mut Command, req: &RunRequest) -> Result<(), String> {
        if !req.agent.args.iter().any(|s| s == "app-server") {
            cmd.arg("app-server");
        }
        Ok(())
    }
    fn fork_context(
        &self,
        p: Arc<Process>,
        boundary: super::super::context::NativeBoundary,
    ) -> ContextForkFuture {
        Box::pin(super::codex_fork::prepare(p, boundary))
    }
    fn configure_model(
        &self,
        cmd: &mut Command,
        _req: &RunRequest,
        profile: &Profile,
        secret: &str,
    ) -> Result<(), String> {
        cmd.env("LUMO_MODEL_KEY", secret);
        // Recent Codex validates the process provider against thread
        // overrides. Configure both at launch rather than only in RPC.
        let provider = json!({"name":profile.name,"base_url":profile.base_url,"env_key":"LUMO_MODEL_KEY","wire_api":"responses","supports_websockets":false});
        cmd.args([
            "-c",
            "model_provider=\"lumo\"",
            "-c",
            &format!("model_providers.lumo={}", json_to_toml_provider(&provider)?),
        ]);
        Ok(())
    }
    fn execute(&self, p: Arc<Process>) -> ProviderFuture {
        Box::pin(async move {
            let r = &p.request;
            let prompt = r.prompt.clone();
            if let Some(effort) = &r.reasoning_effort {
                if ![
                    "none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra",
                ]
                .contains(&effort.as_str())
                {
                    return Err("不支持的思考深度".into());
                }
            }
            p.initialize_codex().await?;
            let draft = r.action.as_deref() == Some("textDraft");
            let (approval_policy, sandbox) = if draft { ("never", "read-only") } else { r.permission_mode.codex() };
            let mut params = json!({"cwd":r.cwd,"approvalPolicy":approval_policy,"sandbox":sandbox,"developerInstructions":r.instructions});
            if r.native_model.is_none() && r.profile.is_none() {
                let (config, account) = codex_model_context(&p).await;
                if account["account"]["planType"] == "free" {
                    let models = codex_model_catalog(&p).await.unwrap_or_default();
                    let (model, source) = codex_default_model(&models, &config, &account);
                    if source == "免费账号适配" {
                        params["model"] = json!(model);
                    }
                }
            }
            if let Some(model) = &r.native_model {
                params["model"] = json!(model);
            }
            if let Some(profile) = &r.profile {
                params["model"] = json!(profile.model);
                params["config"] = json!({"model_provider":"lumo","model_providers":{"lumo":{"name":profile.name,"base_url":profile.base_url,"env_key":"LUMO_MODEL_KEY","wire_api":"responses","supports_websockets":false}}});
            }
            if !r.mcp_servers.is_empty() {
                let mut config = params["config"].as_object().cloned().unwrap_or_default();
                let mut mcp = serde_json::Map::new();
                for mut s in crate::mcp::normalize(&r.mcp_servers, "codex", None, |_| {}) {
                    let name = s["name"].as_str().unwrap_or("resource").to_string();
                    s.as_object_mut().map(|o| {
                        o.remove("name");
                        o.remove("type");
                    });
                    mcp.insert(name, s);
                }
                config.insert("mcp_servers".into(), Value::Object(mcp));
                params["config"] = Value::Object(config);
            }
            if draft {
                params["ephemeral"] = json!(true);
                params["config"]["mcp_servers"] = json!({});
                params["config"]["web_search"] = json!("disabled");
            }
            let plugin_profile = r.plugin_read_scope.then(|| format!("lumo-plugin-{}", r.run_id));
            if let Some(name) = &plugin_profile {
                params.as_object_mut().expect("thread params").remove("sandbox");
                params["permissions"] = json!(name);
                params["config"]["permissions"][name] = json!({
                    "filesystem": {":minimal": "read", (r.cwd.as_str()): "read"},
                    "network": {"enabled": false}
                });
            }
            if !draft && !r.additional_directories.is_empty() {
                params["config"]["sandbox_workspace_write"]["writable_roots"] = json!(r.additional_directories);
            }
            let method = if let Some(id) = &r.resume_id {
                params["threadId"] = json!(id);
                // The UI already owns its history. Hydrating all native turns
                // can exceed the protocol frame limit on long/image-heavy chats.
                params["excludeTurns"] = json!(true);
                "thread/resume"
            } else {
                "thread/start"
            };
            let result = if let Some(thread) = &p.reused_thread {
                json!({"thread":{"id":thread}})
            } else {
                let request = async {
                    for attempt in 0..5 {
                        let response = p.rpc_wait(method, params.clone(), Some(120)).await;
                        match &response {
                            Err(error) if method == "thread/resume" && active_writer_conflict(error) && attempt < 4 => {
                                // This explicit rejection proves that no turn
                                // was submitted. A just-finished prior writer
                                // may still be releasing its native lock.
                                if attempt == 0 { p.emit("notice", json!({"message":"正在等待上一轮 Codex 会话释放连接，本轮任务尚未发送…"})); }
                                tokio::time::sleep(Duration::from_millis(250)).await;
                            }
                            _ => return response,
                        }
                    }
                    unreachable!()
                };
                tokio::pin!(request);
                let result = tokio::select! {
                    result = &mut request => result,
                    _ = tokio::time::sleep(Duration::from_secs(10)) => {
                        p.emit("notice", json!({"message":if method == "thread/resume" {
                            "正在恢复 Codex 会话并初始化工具，任务尚未发送，请稍候…"
                        } else { "正在初始化 Codex 会话与工具，任务尚未发送，请稍候…" }}));
                        request.await
                    }
                };
                match result {
                    Ok(result) => result,
                    Err(error) => {
                        // Never retry or start a fresh thread after an ambiguous
                        // resume; retain history and retire the unfinished CLI.
                        p.connection.close();
                        if active_writer_conflict(&error) {
                            return Err("此 Codex 会话仍被另一个执行进程占用，本轮任务尚未发送。请结束该会话的其他执行后重试；已有会话与历史已保留。".into());
                        }
                        return Err(format!("Codex 会话初始化失败，本轮任务尚未发送。{error}"));
                    }
                }
            };
            if let Some(name) = &plugin_profile {
                // Older CLIs can silently ignore an unknown request field.
                // Never submit the turn until the exact profile is confirmed.
                if result["activePermissionProfile"]["id"] != *name
                    || !result["activePermissionProfile"]["extends"].is_null()
                    || result["sandbox"]["type"] != "readOnly"
                    || result["sandbox"]["networkAccess"] != false
                {
                    return Err("当前 Codex 未确认后台插件的项目读取限制，请更新 Codex".into());
                }
            }
            let id = result["thread"]["id"]
                .as_str()
                .ok_or("Codex 未返回 thread.id")?
                .to_string();
            p.emit("configuration", json!({"model":result["model"],"provider":result["modelProvider"],"reasoningEffort":r.reasoning_effort.as_ref().map(|s|json!(s)).unwrap_or_else(||result["reasoningEffort"].clone())}));
            p.bind_native_thread(&id).await?;
            let mut input = if r.action.is_none() || draft {
                crate::attachments::content("codex", &prompt, &r.attachments, None)?
            } else {
                vec![]
            };
            if let Some(guard) = p.input_guard.get().cloned() {
                if r.action.is_some() {
                    return Err("恢复历史尚未确认，请先发送任务消息再执行原生控制操作。".into());
                }
                if *p.done.borrow() || *p.cancel.borrow() {
                    return Err("任务已停止，未补入历史。".into());
                }
                let head = super::codex_head::read(&p, &id).await?;
                let thread = id.clone();
                input = tokio::task::spawn_blocking(move || guard.prepare(&thread, head, input))
                    .await
                    .map_err(|_| "恢复历史准备任务中断")??;
            }
            if *p.done.borrow() || *p.cancel.borrow() {
                return Err("任务已停止，未继续发送原生请求。".into());
            }
            p.emit("session", json!({"id":id}));
            p.authorize_dispatch().await?;
            if let Some(goal) = &r.goal {
                let result = p.rpc("thread/goal/set", json!({"threadId":id,"objective":goal["objective"],"status":"active","origin":goal["origin"],"tokenBudget":goal["tokenBudget"]})).await.map_err(|e| format!("当前 Codex 不支持目标模式，请更新 CLI：{e}"))?;
                p.emit("goal", result["goal"].clone());
            }
            if r.action.as_deref() == Some("compact") {
                p.rpc("thread/compact/start", json!({"threadId":id}))
                    .await?;
                return Ok(());
            }
            if r.action.as_deref() == Some("review") {
                let turn = p.rpc("review/start", json!({"threadId":id,"target":{"type":"uncommittedChanges"},"delivery":"inline"})).await?;
                *p.turn.lock().await = turn["turn"]["id"].as_str().unwrap_or("").into();
                return Ok(());
            }
            let mut turn_params = json!({"threadId":id,"input":input,"effort":r.reasoning_effort});
            if !draft && !r.additional_directories.is_empty() && r.permission_mode != PermissionMode::Full {
                let roots: Vec<_> = std::iter::once(&r.cwd).chain(r.additional_directories.iter()).collect();
                turn_params["sandboxPolicy"] = json!({"type":"workspaceWrite","writableRoots":roots,"networkAccess":false,"excludeTmpdirEnvVar":false,"excludeSlashTmp":false});
            }
            let turn = p
                .rpc(
                    "turn/start",
                    turn_params,
                )
                .await?;
            *p.turn.lock().await = turn["turn"]["id"].as_str().unwrap_or("").into();
            Ok(())
        })
    }

    fn configure_storage(
        &self,
        cmd: &mut Command,
        directory: &std::path::Path,
    ) -> Result<(), String> {
        cmd.env("CODEX_SQLITE_HOME", directory);
        for (name, value) in [
            ("sqlite_home", directory.to_path_buf()),
            ("log_dir", directory.join("log")),
        ] {
            let value =
                serde_json::to_string(&value.to_string_lossy()).map_err(|e| e.to_string())?;
            cmd.args(["-c", &format!("{name}={value}")]);
        }
        Ok(())
    }
    fn steer(&self, p: Arc<Process>, text: String, attachments: Vec<Attachment>) -> ProviderFuture {
        Box::pin(async move {
            let thread = p.thread.lock().await.clone();
            let turn = p.turn.lock().await.clone();
            if thread.is_empty() || turn.is_empty() || *p.done.borrow() {
                return Err("当前轮次尚未就绪或已结束".into());
            }
            p.rpc("turn/steer",json!({"threadId":thread,"expectedTurnId":turn,"input":crate::attachments::content("codex",&text,&attachments,None)?})).await?;
            Ok(())
        })
    }
    fn control_goal(&self, p: Arc<Process>, action: String) -> ProviderFuture {
        Box::pin(async move {
            let thread = p.thread.lock().await.clone();
            if thread.is_empty() {
                return Ok(());
            }
            match action.as_str() {
                "pause" => {
                    p.rpc(
                        "thread/goal/set",
                        json!({"threadId":thread,"status":"paused","origin":"user"}),
                    )
                    .await?;
                }
                "clear" => {
                    p.rpc(
                        "thread/goal/clear",
                        json!({"threadId":thread,"origin":"user"}),
                    )
                    .await?;
                }
                _ => return Err("未知目标操作".into()),
            }
            Ok(())
        })
    }

    fn incoming(&self, p: Arc<Process>, v: Value) -> EventFuture {
        Box::pin(async move {
            let data = &v["params"];
            let method = v["method"].as_str().unwrap_or("");
            let thread = p.thread.lock().await.clone();
            let expected_thread = (!thread.is_empty()).then_some(thread.as_str())
                .or(p.reused_thread.as_deref()).or(p.request.resume_id.as_deref());
            let event_thread = data["threadId"].as_str()
                .or_else(|| data["thread"]["id"].as_str());
            // A pooled draft creates an independent thread. Late or unscoped
            // output from its predecessor must not bind or finish this thread.
            if p.connection_reused && p.request.action.as_deref() == Some("textDraft")
                && v.get("id").is_none()
                && (method.starts_with("turn/") || method.starts_with("item/") || method == "thread/tokenUsage/updated")
                && (expected_thread.is_none() || event_thread != expected_thread)
            {
                return;
            }
            // The CLI also streams native subagents on this connection. Their
            // turn IDs and text must not replace the active parent's boundary.
            if event_thread.is_some_and(|id| expected_thread.is_some_and(|thread| id != thread)) {
                // Server requests still need a reply and the current run's
                // approval policy; silently dropping one strands the agent.
                if v.get("id").is_some() { handle_client_request(&p, &v).await; }
                return;
            }
            // Notifications from an old turn must not finish or append to the
            // next turn when a completed connection is borrowed.
            let expected = p.turn.lock().await.clone();
            let event_turn = v["params"]["turnId"]
                .as_str()
                .or_else(|| v["params"]["turn"]["id"].as_str());
            if event_turn.is_some_and(|turn| !expected.is_empty() && turn != expected)
            {
                return;
            }
            if p.reused_thread.is_some() && expected.is_empty() && v["method"] == "turn/completed" {
                return;
            }
            // Only correlate notifications after the thread and turn filters.
            // Keep the same display metadata on the pending host request and UI event.
            if method == "item/fileChange/requestApproval" && v.get("id").is_some() {
                let preview = p.codex_file_previews.lock().unwrap().take(data);
                if let Some(mut preview) = preview {
                    let mut request = v;
                    for secret in &p.model_header_secrets {
                        preview = preview.replace(secret, "[redacted]");
                    }
                    request["params"]["fileChangePreview"] = json!(p.redact_response_text(preview));
                    request["params"]["approvalMethod"] = json!("item/fileChange/requestApproval");
                    handle_client_request(&p, &request).await;
                    return;
                }
            }
            if handle_client_request(&p, &v).await {
                return;
            }
            let method = v["method"].as_str().unwrap_or("");
            match method {
                "item/agentMessage/delta" => {
                    let phase = data["itemId"].as_str().and_then(|id| {
                        p.codex_message_phases.lock().unwrap().get(id).cloned()
                    });
                    p.emit(
                        "text",
                        json!({"id":data["itemId"],"text":data["delta"],"delta":true,"phase":phase}),
                    );
                }
                "item/reasoning/summaryTextDelta" | "item/reasoning/textDelta" => {
                    p.emit("thought", json!({"id":data["itemId"],"text":data["delta"]}))
                }
                "item/started" | "item/completed" => {
                    let item = &data["item"];
                    if item["type"] == "fileChange" {
                        p.codex_file_previews.lock().unwrap().observe(method, data, &p.request.cwd);
                    }
                    if item["type"] == "contextCompaction" {
                        p.emit("compaction", json!({"active":method=="item/started"}));
                    }
                    if item["type"] == "agentMessage" {
                        let id = item["id"].as_str();
                        let phase = item["phase"].as_str();
                        if method == "item/completed" {
                            let started_phase = id.and_then(|id| {
                                p.codex_message_phases.lock().unwrap().remove(id)
                            });
                            p.emit(
                                "text",
                                json!({
                                    "id":item["id"],"text":item["text"],"delta":false,
                                    "phase":phase.or(started_phase.as_deref()),
                                }),
                            );
                        } else if let (Some(id), Some(phase)) = (id, phase) {
                            p.codex_message_phases.lock().unwrap().insert(id.into(), phase.into());
                        }
                    } else if item["type"] != "userMessage" {
                        let mut item = item.clone();
                        if item["status"].is_null() {
                            item["status"] = json!(if method == "item/completed" {
                                "completed"
                            } else {
                                "inProgress"
                            });
                        }
                        p.emit("tool", item);
                    }
                }
                "item/fileChange/patchUpdated" => {
                    p.codex_file_previews.lock().unwrap().observe(method, data, &p.request.cwd);
                }
                "turn/started" => {
                    *p.turn.lock().await = data["turn"]["id"].as_str().unwrap_or("").into();
                    p.emit("status", json!({"status":"thinking"}));
                }
                "thread/compacted" if p.request.action.as_deref() != Some("compact") => {
                    p.emit("compaction", json!({"active":false}))
                }
                "thread/compacted" if p.request.action.as_deref() == Some("compact") => {
                    p.emit(
                    "text",
                    json!({"id":"compact","text":"上下文已压缩。可以继续当前会话。","delta":false}),
                );
                    p.finish(json!({"status":"completed"}));
                }
                "turn/completed" => {
                    let turn = &data["turn"];
                    let status = turn["status"].as_str().unwrap_or("failed");
                    if status == "completed" && p.request.action.as_deref() == Some("compact") {
                        p.emit("text", json!({"id":"compact","text":"上下文已压缩。可以继续当前会话。","delta":false}));
                    }
                    let thread = p.thread.lock().await.clone();
                    let turn_id = turn["id"].as_str().unwrap_or("");
                    let event_thread = data["threadId"].as_str();
                    if event_thread.is_some_and(|id| !thread.is_empty() && id != thread) {
                        return;
                    }
                    let mut outcome = json!({"status":if status=="completed"{"completed"}else if status=="interrupted"{"cancelled"}else{"error"},"error":turn["error"]});
                    if !thread.is_empty() && !turn_id.is_empty() {
                        // The durable done receipt retains the exact native
                        // boundary even after event-prefix compaction.
                        outcome["nativeBoundary"] =
                            json!({"protocol":"codex","threadId":thread,"turnId":turn_id});
                    }
                    p.finish(outcome);
                }
                "thread/tokenUsage/updated" => {
                    if let Some(usage) = crate::agent_usage::codex_tokens(data) {
                        p.emit("usage", usage);
                    }
                }
                "thread/settings/updated" => {
                    let settings = &data["threadSettings"];
                    p.emit("configuration",json!({"model":settings["model"],"provider":settings["modelProviderId"],"reasoningEffort":settings["reasoningEffort"]}));
                }
                "account/rateLimits/updated" => {
                    p.emit("quota", crate::agent_usage::codex_limits(data))
                }
                "turn/diff/updated" => p.emit("diff", json!({"diff":data["diff"]})),
                "turn/plan/updated" => p.emit("plan", data.clone()),
                "thread/goal/updated" => p.emit("goal", data["goal"].clone()),
                "thread/goal/cleared" => p.emit("goal-cleared", json!({})),
                "error" => p.emit("notice", data.clone()),

                _ => {}
            }
        })
    }
}

fn active_writer_conflict(error: &str) -> bool {
    serde_json::from_str::<Value>(error).is_ok_and(|error| {
        error["code"] == -32600 && error["message"].as_str().is_some_and(|message| message.contains("already has an active writer"))
    })
}

async fn codex_model_catalog(p: &Process) -> Result<Vec<Value>, String> {
    let mut models = vec![];
    let mut cursor = Value::Null;
    let mut seen = std::collections::HashSet::new();
    loop {
        let response = p
            .rpc(
                "model/list",
                json!({"limit":100,"includeHidden":false,"cursor":cursor}),
            )
            .await?;
        if let Some(data) = response["data"].as_array() {
            models.extend(data.iter().cloned());
        }
        cursor = response["nextCursor"].clone();
        if cursor.is_null() || !seen.insert(cursor.to_string()) {
            break;
        }
    }
    Ok(models)
}
async fn codex_model_context(p: &Process) -> (Value, Value) {
    let (config, account) = tokio::join!(
        p.rpc_wait(
            "config/read",
            json!({"includeLayers":false,"cwd":p.request.cwd}),
            Some(8)
        ),
        p.rpc_wait("account/read", json!({"refreshToken":false}), Some(8))
    );
    (
        config.unwrap_or(Value::Null),
        account.unwrap_or(Value::Null),
    )
}
