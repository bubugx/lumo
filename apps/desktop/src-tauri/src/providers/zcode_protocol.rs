//! ZCode Protocol v1 adapter, matching the reference project's app-server contract.
use super::*;
impl Process {
    pub(super) async fn zcode_event(self: &Arc<Self>, v: Value) {
        let method = v["method"].as_str().unwrap_or("");
        let params = &v["params"];
        if v.get("id").is_some() {
            if method == "session/requestRuntimePreferences" {
                let _=self.reply(v["id"].clone(),json!({"nativeSearchEnhancementsEnabled":false,"memoryEnabled":false,"askUserQuestionAutoResolutionEnabled":false})).await;
            } else if matches!(
                method,
                "interaction/requestPermission" | "interaction/requestUserInput"
            ) {
                let id = v["id"].to_string();
                self.approvals.lock().await.insert(id.clone(), v.clone());
                if *self.permission_mode.lock().await == PermissionMode::Full
                    && method != "interaction/requestUserInput"
                {
                    let _ = self.approve(&id, true, None).await;
                    return;
                }
                self.emit("approval",json!({"id":id,"title":params["toolName"].as_str().or(params["prompt"].as_str()).unwrap_or("ZCode 请求确认"),"input":params,"question":method=="interaction/requestUserInput"}));
            } else {
                let _=self.write(json!({"id":v["id"],"error":{"code":-32601,"message":"Unsupported client request"}})).await;
            }
            return;
        }
        if params["sessionId"].as_str() != Some(self.thread.lock().await.as_str()) {
            return;
        }
        if method == "state.updated"
            && matches!(
                params["reason"].as_str(),
                Some("prompt_completed" | "prompt_failed")
            )
        {
            if self.finishing.swap(true, Ordering::SeqCst) {
                return;
            }
            let p = self.clone();
            let failed = params["reason"] == "prompt_failed";
            let task = tokio::spawn(async move {
                match p
                    .rpc(
                        "session/read",
                        json!({"sessionId":p.thread.lock().await.clone(),"contentProfile":"full"}),
                    )
                    .await
                {
                    Ok(snapshot) => {
                        let mut error = snapshot["projection"]["lastError"].clone();
                        if let Some(messages) = snapshot["messages"].as_array() {
                            for message in messages {
                                let info = message.get("info").unwrap_or(message);
                                let id = info["messageId"].as_str().unwrap_or("");
                                if info["role"] != "assistant"
                                    || id.is_empty()
                                    || p.previous.lock().await.contains(id)
                                {
                                    continue;
                                }
                                if !info["error"].is_null() {
                                    error = info["error"].clone()
                                }
                                let text = message["parts"]
                                    .as_array()
                                    .map(|a| {
                                        a.iter()
                                            .filter(|v| v["type"] == "text")
                                            .filter_map(|v| v["text"].as_str())
                                            .collect::<Vec<_>>()
                                            .join("\n")
                                    })
                                    .unwrap_or_default();
                                if !text.is_empty() {
                                    p.emit("text", json!({"id":id,"text":text,"delta":false}));
                                }
                            }
                        }
                        p.finish(json!({"status":if failed||!error.is_null(){"error"}else{"completed"},"error":error}));
                    }
                    Err(e) => p.finish(json!({"status":"error","error":e})),
                }
            });
            *self.finalizer.lock().await = Some(task);
            return;
        }
        if method != "session/event" {
            return;
        }
        if let Some(id) = params["eventId"].as_str() {
            let mut seen = self.event_ids.lock().await;
            if !seen.insert(id.into()) {
                return;
            }
            if seen.len() > 4096 {
                seen.clear();
                seen.insert(id.into());
            }
        }
        let payload = &params["payload"];
        let id = payload["assistantMessageId"]
            .as_str()
            .or(payload["messageId"].as_str())
            .unwrap_or("zcode-response");
        match params["type"].as_str().unwrap_or(""){
            "session.updated" => {
                let call = payload["parentToolCallId"].as_str();
                let child = payload["childSessionId"].as_str().filter(|id| !id.is_empty());
                let agent = payload["agentId"].as_str().filter(|_| call.is_some());
                if let Some(key) = child.or(agent).filter(|id| Some(*id) != params["sessionId"].as_str()) {
                    let status = match payload["status"].as_str() {
                        Some("running") => "running",
                        Some("success" | "completed") => "completed",
                        Some("failed" | "error") => "error",
                        Some("cancelled" | "stopped") => "interrupted",
                        Some(_) => "unknown",
                        None if !payload["stoppedAt"].is_null() || !payload["result"].is_null() => "unknown",
                        None => "running",
                    };
                    let root = params["sessionId"].as_str().unwrap_or_default();
                    let event = self.next.fetch_add(1, Ordering::Relaxed);
                    self.emit("tool", json!({
                        "id":format!("zcode-subagent:{key}:{event}"),"type":"subagentEvent",
                        "childId":format!("zcode:{root}:{key}"),"announced":child.is_some(),
                        "callId":call,"name":payload["description"],"agentRole":payload["agentType"],
                        "task":payload["prompt"],
                        "result":payload["summaryText"].as_str().or_else(|| payload["result"].as_str()).or_else(|| payload["error"].as_str()),
                        "state":status,
                    }));
                }
            },
            "model.streaming"=>match payload["kind"].as_str().unwrap_or(""){
                "text_delta"=>self.emit("text",json!({"id":id,"text":payload["delta"],"delta":true})),
                "reasoning_delta"=>self.emit("thought",json!({"text":payload["delta"]})),_=>{}
            },
            "tool.updated"=>{
                let mut tool = json!({"id":payload["toolCallId"],"status":payload["kind"]});
                // Partial updates must retain the original tool name and input.
                for (source, target) in [("toolName","name"),("toolName","title"),("input","input"),("result","result")] {
                    if let Some(value) = payload.get(source).filter(|value| !value.is_null()) {
                        tool[target] = value.clone();
                    }
                }
                self.emit("tool", tool);
            },
            _=>{}
        }
    }
}
pub(super) async fn execute(p: Arc<Process>, prompt: String) -> Result<(), String> {
    let r = &p.request;
    let mcp = crate::mcp::normalize(
        &r.mcp_servers,
        "acp",
        Some(&json!({"http":true,"sse":true})),
        |_| {},
    );
    let mut params =
        json!({"workspace":{"workspacePath":r.cwd,"workspaceKey":r.cwd},"mcpServers":mcp});
    let method = if let Some(id) = &r.resume_id {
        params["sessionId"] = json!(id);
        "session/resume"
    } else {
        params["mode"] = json!("build");
        params["titleGenerationEnabled"] = json!(false);
        "session/create"
    };
    let snapshot = start_with_optional_mcp(&p, params, |params| p.rpc(method, params)).await?;
    if snapshot["protocol"]["name"] != "ZCode Protocol" || snapshot["protocol"]["version"] != 1 {
        return Err("ZCode 需要支持 ZCode Protocol v1 的 app-server 版本".into());
    }
    let id = snapshot["session"]["sessionId"]
        .as_str()
        .ok_or("ZCode 未返回 sessionId")?
        .to_string();
    p.bind_native_thread(&id).await?;
    p.emit("session", json!({"id":id}));
    if let Some(messages) = snapshot["messages"].as_array() {
        for m in messages {
            if let Some(id) = m["info"]["messageId"].as_str().or(m["messageId"].as_str()) {
                p.previous.lock().await.insert(id.into());
            }
        }
    }
    if let Some(profile) = &r.profile {
        let (provider, model) = profile
            .model
            .split_once('/')
            .ok_or("ZCode 模型需要 providerId/modelId 格式")?;
        p.rpc("session/setModel",json!({"sessionId":id,"model":{"providerId":provider,"modelId":model},"persistAsWorkspaceLastUsed":false})).await?;
    }
    p.rpc(
        "session/subscribe",
        json!({"sessionId":id,"deliveryKind":"desktop-continuous"}),
    )
    .await?;
    let blocks = crate::attachments::content("zcode", &prompt, &p.request.attachments, None)?;
    let content = blocks
        .iter()
        .filter_map(|b| b["text"].as_str())
        .collect::<Vec<_>>()
        .join("\n\n");
    let attachments = blocks
        .into_iter()
        .filter(|b| b["kind"] == "image")
        .collect::<Vec<_>>();
    p.authorize_dispatch().await?;
    p.rpc(
        "session/send",
        json!({"sessionId":id,"content":content,"attachments":attachments}),
    )
    .await?;
    Ok(())
}
