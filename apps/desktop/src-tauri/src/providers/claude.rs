use super::*;
use std::hash::{DefaultHasher, Hash, Hasher};
pub(super) struct Claude;

pub(in crate::engine) struct ClaudeStream {
    message_id: String,
    text_index: Option<u64>,
}

fn stream_scope(value: &Value) -> &str {
    value["parent_tool_use_id"].as_str().unwrap_or_default()
}

fn disable_thinking(settings: &mut Value) {
    settings["alwaysThinkingEnabled"] = json!(false);
    settings["env"]["MAX_THINKING_TOKENS"] = json!("0");
    settings["env"]["CLAUDE_CODE_DISABLE_ADAPTIVE_THINKING"] = json!("1");
}

fn catalog_model(mut model: Value) -> Option<Value> {
    if !model.is_object() {
        return Some(model);
    }
    if model["disabled"] == true {
        return None;
    }
    if model["value"] == "default" {
        model["isDefault"] = json!(true);
    }
    if model["supportsEffort"] == true {
        model["supportedReasoningEfforts"] = json!(model["supportedEffortLevels"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .filter(|value| valid_effort(value))
            .map(|value| json!({"reasoningEffort":value}))
            .collect::<Vec<_>>());
    }
    Some(model)
}

impl ProviderAdapter for Claude {
    fn reusable(&self) -> bool {
        true
    }
    fn models(&self, p: Arc<Process>) -> ModelFuture {
        Box::pin(async move {
            let models = {
                let init = p.initialize_claude().await?;
                if let Some(models) = init["models"].as_array() {
                    models.clone()
                } else {
                    let (tx, rx) = oneshot::channel();
                    p.pending.lock().await.insert(u64::MAX, tx);
                    p.write(json!({"type":"control_request","request_id":"lumo-models","request":{"subtype":"supported_models"}})).await?;
                    let response = timeout(Duration::from_secs(20), rx)
                        .await
                        .map_err(|_| "当前 Claude CLI 未提供模型列表，请更新 CLI")?
                        .map_err(|_| "Claude 连接已关闭")??;
                    response["models"]
                        .as_array()
                        .or(response.as_array())
                        .cloned()
                        .unwrap_or_default()
                }
            };
            Ok(models.into_iter().filter_map(catalog_model).collect())
        })
    }
    fn read_quota(&self, p: Arc<Process>) -> QuotaFuture {
        Box::pin(async move {
            p.initialize_claude().await?;
            let (tx, rx) = oneshot::channel();
            p.pending.lock().await.insert(u64::MAX - 1, tx);
            p.write(json!({"type":"control_request","request_id":"lumo-usage","request":{"subtype":"get_usage"}})).await?;
            let response = timeout(Duration::from_secs(15), rx)
                .await
                .map_err(|_| "Claude 额度接口未响应；可稍后重试或在供应商页面查看。")?
                .map_err(|_| "Claude 额度查询连接已关闭")?
                .map_err(|_| "当前 Claude CLI 未提供可用的订阅额度查询，请检查登录或更新 CLI。")?;
            Ok(crate::agent_usage::claude_limits(&response))
        })
    }

    fn approval_response(
        &self,
        record: &Value,
        allow: bool,
        answer: Option<String>,
    ) -> Result<Value, String> {
        approval::claude_response(record, allow, answer)
    }
    fn capabilities(&self) -> Capabilities {
        Capabilities {
            account_limits: true,
            custom_models: true,
            live_steering: false,
            native_goals: false,
            context_fork: false,
        }
    }
    fn configure(&self, cmd: &mut Command, req: &RunRequest) -> Result<(), String> {
        // A desktop launched from an existing Claude session must not act
        // as its nested child or inherit that session's messaging socket.
        for variable in [
            "CLAUDECODE",
            "CLAUDE_CODE_SESSION_ID",
            "CLAUDE_CODE_HOST_SESSION_ID",
            "CLAUDE_CODE_CHILD_SESSION",
            "CLAUDE_CODE_SESSION_ATTENDED",
            "CLAUDE_CODE_MESSAGING_SOCKET",
            "CLAUDE_CODE_MESSAGING_TOKEN",
            "CLAUDE_CODE_EXECPATH",
            "CLAUDE_CODE_DESKTOP_APP_VERSION",
            "CLAUDE_EFFORT",
            "CLAUDE_PID",
            "CLAUDE_AGENT_SDK_VERSION",
            "ELECTRON_RUN_AS_NODE",
        ] {
            cmd.env_remove(variable);
        }
        cmd.args([
            "--print",
            "--input-format",
            "stream-json",
            "--output-format",
            "stream-json",
            "--verbose",
            "--include-partial-messages",
            "--permission-prompt-tool",
            "stdio",
        ]);
        cmd.args(["--permission-mode", req.permission_mode.claude()]);
        if req.reasoning_effort.as_deref() == Some("off") {
            cmd.args(["--effort", "low"]);
            if req.profile.is_none() {
                let mut settings = json!({"env": {}});
                disable_thinking(&mut settings);
                cmd.args(["--settings", &settings.to_string()]);
            }
        } else if let Some(effort) = req.reasoning_effort.as_deref() {
            if !valid_effort(effort) {
                return Err("Claude 思考深度标识无效".into());
            }
            cmd.args(["--effort", effort]);
        }
        if req.action.as_deref() != Some("textDraft") {
            for directory in &req.additional_directories { cmd.args(["--add-dir", directory]); }
        }
        if req.action.as_deref() == Some("textDraft") {
            cmd.args(["--tools", "", "--strict-mcp-config", "--no-session-persistence", "--setting-sources", ""]);
        }
        if req.permission_mode == PermissionMode::Full {
            cmd.arg("--dangerously-skip-permissions");
        }
        if !req.mcp_servers.is_empty() {
            let servers = crate::mcp::normalize(&req.mcp_servers, "claude", None, |_| {});
            let config: serde_json::Map<String, Value> = servers
                .into_iter()
                .map(|mut s| {
                    let name = s["name"].as_str().unwrap().to_string();
                    s.as_object_mut().unwrap().remove("name");
                    (name, s)
                })
                .collect();
            cmd.args(["--mcp-config", &json!({"mcpServers":config}).to_string()]);
        }
        if !req.instructions.is_empty() {
            cmd.args(["--append-system-prompt", &req.instructions]);
        }
        if let Some(id) = &req.resume_id {
            cmd.args(["--resume", id]);
        }
        if req.profile.is_none() {
            if let Some(model) = &req.native_model {
                cmd.args(["--model", model]);
            }
        }
        Ok(())
    }
    fn configure_model(
        &self,
        cmd: &mut Command,
        req: &RunRequest,
        profile: &Profile,
        secret: &str,
    ) -> Result<(), String> {
        // Claude currently retries provider failures many times by
        // default. A custom gateway should fail visibly after one
        // transient retry rather than looking stuck for minutes.
        // Preserve an explicit user override.
        if !req.agent.env.contains_key("CLAUDE_CODE_MAX_RETRIES")
            && std::env::var_os("CLAUDE_CODE_MAX_RETRIES").is_none()
        {
            cmd.env("CLAUDE_CODE_MAX_RETRIES", "1");
        }
        cmd.env(
            "ANTHROPIC_BASE_URL",
            profile.base_url.trim_end_matches("/v1"),
        )
        .env("ANTHROPIC_AUTH_TOKEN", &secret)
        // Router mode uses a bearer token. Explicitly clear an
        // inherited API key instead of supplying competing auth modes.
        .env("ANTHROPIC_API_KEY", "")
        // Custom headers belong to the original provider and can override
        // the loopback gateway's Authorization or add a competing x-api-key.
        .env("ANTHROPIC_CUSTOM_HEADERS", "")
        .env("ANTHROPIC_MODEL", &profile.model)
        .env("ANTHROPIC_DEFAULT_SONNET_MODEL", &profile.model)
        .env("ANTHROPIC_DEFAULT_OPUS_MODEL", &profile.model)
        .env("ANTHROPIC_DEFAULT_HAIKU_MODEL", &profile.model)
        .env_remove("CLAUDE_CODE_USE_BEDROCK")
        .env_remove("CLAUDE_CODE_USE_VERTEX")
        .env_remove("CLAUDE_CODE_USE_FOUNDRY")
        .env_remove("CLAUDE_CODE_OAUTH_TOKEN")
        .env_remove("CLAUDE_CODE_OAUTH_TOKEN_FD")
        .env_remove("CLAUDE_CODE_API_KEY_FD");
        // CLI settings.env is applied after the child environment. Supply the
        // selected router at the highest settings precedence as well, so a
        // user's original provider cannot silently replace this selection.
        let mut settings = json!({"env":{
            "ANTHROPIC_BASE_URL":profile.base_url.trim_end_matches("/v1"),
            "ANTHROPIC_AUTH_TOKEN":secret,"ANTHROPIC_API_KEY":"",
            "ANTHROPIC_CUSTOM_HEADERS":"",
            "ANTHROPIC_MODEL":profile.model,
            "ANTHROPIC_DEFAULT_SONNET_MODEL":profile.model,
            "ANTHROPIC_DEFAULT_OPUS_MODEL":profile.model,
            "ANTHROPIC_DEFAULT_HAIKU_MODEL":profile.model,
            "CLAUDE_CODE_USE_BEDROCK":"0","CLAUDE_CODE_USE_VERTEX":"0",
            "CLAUDE_CODE_USE_FOUNDRY":"0","CLAUDE_CODE_OAUTH_TOKEN":""
        }});
        if req.reasoning_effort.as_deref() == Some("off") {
            disable_thinking(&mut settings);
        }
        cmd.args(["--settings", &settings.to_string(), "--model", &profile.model]);
        Ok(())
    }
    fn execute(&self, p: Arc<Process>) -> ProviderFuture {
        Box::pin(async move {
            let r = &p.request;
            let prompt = r.prompt.clone();
            p.initialize_claude().await?;
            p.authorize_dispatch().await?;
            // Stream-json allows an inline MCP config at process launch; ACP/Codex receive structured configuration.
            p.write(json!({"type":"user","session_id":r.resume_id.clone().unwrap_or_default(),"parent_tool_use_id":null,"message":{"role":"user","content":crate::attachments::content("claude", &prompt, &r.attachments, None)?}})).await?;
            Ok(())
        })
    }

    fn incoming(&self, p: Arc<Process>, v: Value) -> EventFuture {
        Box::pin(async move { p.claude_event(v).await })
    }
}

impl Process {
    async fn claude_event(&self, v: Value) {
        match v["type"].as_str().unwrap_or("") {
            "control_response" => {
                if v["response"]["request_id"] == "lumo-init"
                    || v["response"]["request_id"] == "lumo-models"
                    || v["response"]["request_id"] == "lumo-usage"
                {
                    let mut pending = self.pending.lock().await;
                    let request_id = if v["response"]["request_id"] == "lumo-init" {
                        0
                    } else if v["response"]["request_id"] == "lumo-usage" {
                        u64::MAX - 1
                    } else {
                        u64::MAX
                    };
                    if let Some(tx) = pending.remove(&request_id) {
                        let _ = tx.send(if v["response"]["subtype"] == "error" {
                            Err(v["response"]["error"].to_string())
                        } else {
                            Ok(v["response"]["response"].clone())
                        });
                    }
                }
            }
            "rate_limit_event" => {
                if let Some(quota) = crate::agent_usage::claude_stream_limit(&v) {
                    self.emit("quota", quota);
                }
            }
            "control_request" => {
                if v["request"]["subtype"] == "can_use_tool" {
                    let id = v["request_id"].as_str().unwrap_or("").to_string();
                    self.approvals.lock().await.insert(id.clone(), v.clone());
                    if *self.permission_mode.lock().await == PermissionMode::Full
                        && v["request"]["tool_name"] != "AskUserQuestion"
                    {
                        let _ = self.approve(&id, true, None).await;
                        return;
                    }
                    self.emit("approval",json!({"id":id,"title":v["request"]["tool_name"],"input":v["request"]["input"],"question":v["request"]["tool_name"]=="AskUserQuestion"}));
                } else {
                    let _=self.write(json!({"type":"control_response","response":{"subtype":"error","request_id":v["request_id"],"error":"Unsupported request"}})).await;
                }
            }
            "system" => {
                let subtype = v["subtype"].as_str().unwrap_or_default();
                if matches!(subtype, "task_started" | "task_progress" | "task_updated" | "task_notification") {
                    let Some(task) = v["task_id"].as_str().filter(|id| !id.is_empty()) else { return };
                    let started = subtype == "task_started";
                    let agent = matches!(v["task_type"].as_str(), Some("local_agent" | "local_subagent" | "subagent" | "teammate"))
                        || (v["task_type"].is_null() && v["subagent_type"].is_string());
                    if (started && !agent) || v["ambient"] == true || v["skip_transcript"] == true {
                        return;
                    }
                    let status = match v["status"].as_str() {
                        Some("completed") => "completed",
                        Some("failed") => "error",
                        Some("stopped" | "cancelled" | "interrupted") => "interrupted",
                        _ if started => "running",
                        _ => "",
                    };
                    let thread = self.thread.lock().await.clone();
                    let Some(root) = (!thread.is_empty())
                        .then_some(thread.as_str())
                        .or(self.reused_thread.as_deref()) else { return };
                    if v["session_id"].as_str().is_some_and(|id| id != root) { return; }
                    // Sparse lifecycle frames have distinct IDs so earlier identity fields survive.
                    let id = self.next.fetch_add(1, Ordering::Relaxed);
                    self.emit("tool", json!({
                        "id":format!("claude-subagent:{task}:{id}"),"type":"subagentEvent",
                        "childId":format!("claude:{root}:{task}"),"announced":started,
                        "callId":v["tool_use_id"].as_str().or_else(|| v["patch"]["tool_use_id"].as_str()),
                        "name":v["description"],"agentRole":v["subagent_type"],
                        "task":v["prompt"],"result":v["summary"],"state":status,
                    }));
                    return;
                }
                if v["slash_commands"].is_array() {
                    self.emit("commands", json!({"commands":v["slash_commands"]}));
                }
                if let Some(id) = v["session_id"].as_str() {
                    if let Err(error) = self.bind_native_thread(id).await {
                        self.finish(json!({"status":"error","error":error}));
                        self.connection.close();
                        return;
                    }
                    self.emit("session", json!({"id":id}));
                }
            }
            "stream_event" => {
                let scope = stream_scope(&v);
                if !scope.is_empty() {
                    return;
                }
                let e = &v["event"];
                match e["type"].as_str() {
                    Some("message_start") => {
                        let message_id = e["message"]["id"]
                            .as_str()
                            .map(str::to_owned)
                            .unwrap_or_else(|| self.next_claude_message_id());
                        self.claude_streams.lock().await.insert(
                            scope.to_owned(),
                            ClaudeStream { message_id, text_index: None },
                        );
                    }
                    Some("content_block_start") => {
                        let block = &e["content_block"];
                        if block["type"] == "text" {
                            self.claude_text(scope, e, &block["text"], false).await;
                        } else {
                            if let Some(stream) = self.claude_streams.lock().await.get_mut(scope) {
                                stream.text_index = None;
                            }
                            if block["type"] == "tool_use" {
                                self.emit("tool", block.clone());
                            }
                        }
                    }
                    Some("content_block_delta") => {
                        let delta = &e["delta"];
                        if delta["type"] == "text_delta" {
                            self.claude_text(scope, e, &delta["text"], true).await;
                        } else if delta["type"] == "thinking_delta" {
                            self.emit("thought", json!({"text":delta["thinking"]}));
                        }
                    }
                    _ => {}
                }
            }
            "assistant" => {
                let message = &v["message"];
                let scope = stream_scope(&v);
                if !scope.is_empty() {
                    if let (Some(id), Some(content)) = (message["id"].as_str(), message["content"].as_array()) {
                        for block in content {
                            let (kind, value) = match block["type"].as_str() {
                                Some("text") => ("message", &block["text"]),
                                Some("tool_use") => ("tool", &block["name"]),
                                _ => continue,
                            };
                            if let Some(text) = value.as_str().filter(|text| !text.is_empty()) {
                                // Claude can reuse the message ID in consecutive single-block snapshots.
                                let mut block_key = DefaultHasher::new();
                                (kind, block["id"].as_str(), text).hash(&mut block_key);
                                let block_key = block_key.finish();
                                self.emit("tool", json!({
                                    "id":format!("claude-subagent-output:{scope}:{id}:{block_key:x}"),
                                    "type":"subagentEvent","callId":scope,"activity":{"kind":kind,"text":text},
                                }));
                            }
                        }
                    }
                    return;
                }
                if let Some(content) = message["content"].as_array() {
                    let (id, text_index) = {
                        let streams = self.claude_streams.lock().await;
                        let stream = streams.get(stream_scope(&v));
                        let id = message["id"]
                            .as_str()
                            .or_else(|| stream.map(|stream| stream.message_id.as_str()))
                            .map(str::to_owned)
                            .unwrap_or_else(|| self.next_claude_message_id());
                        // Claude Code sends the current block in a singleton assistant
                        // snapshot, even when it has a nonzero index in the stream.
                        let text_index = stream
                            .filter(|stream| stream.message_id == id && content.len() == 1)
                            .and_then(|stream| stream.text_index);
                        (id, text_index)
                    };
                    for (index, b) in content.iter().enumerate() {
                        if b["type"] == "text" {
                            let index = text_index.unwrap_or(index as u64);
                            self.emit("text", json!({"id":format!("claude:{id}:{index}"),"text":b["text"],"delta":false}));
                        } else if b["type"] == "tool_use" {
                            self.emit("tool", b.clone());
                        }
                    }
                }
            }
            "user" => {
                if !stream_scope(&v).is_empty() {
                    return;
                }
                if let Some(content) = v["message"]["content"].as_array() {
                    for b in content {
                        if b["type"] == "tool_result" {
                            let mut result = b.clone();
                            if let Some(metadata) = v.get("tool_use_result").filter(|v| v.is_object()) {
                                result["result"] = metadata.clone();
                            }
                            self.emit("tool", result);
                        }
                    }
                }
            }
            "result" => {
                if !stream_scope(&v).is_empty() {
                    return;
                }
                if let Some(usage) = crate::agent_usage::claude_tokens(&v, &self.request.run_id) {
                    self.emit("usage", usage);
                }
                let failed = v["is_error"] == true;
                let error = if failed {
                    v["errors"]
                        .as_array()
                        .filter(|errors| !errors.is_empty())
                        .map(|_| v["errors"].clone())
                        .or_else(|| {
                            v["result"]
                                .as_str()
                                .filter(|s| !s.trim().is_empty())
                                .map(|s| json!(s))
                        })
                        .unwrap_or_else(|| {
                            json!(format!(
                                "Claude 执行失败（{}），请检查模型配置、网络或账号额度",
                                v["subtype"].as_str().unwrap_or("未返回具体原因")
                            ))
                        })
                } else {
                    Value::Null
                };
                self.finish(json!({"status":if failed{"error"}else{"completed"},"error":error,"result":v["result"]}));
            }
            _ => {}
        }
    }

    fn next_claude_message_id(&self) -> String {
        format!("message-{}", self.next.fetch_add(1, Ordering::Relaxed))
    }

    async fn claude_text(&self, scope: &str, event: &Value, text: &Value, delta: bool) {
        let index = event["index"].as_u64().unwrap_or_default();
        let id = {
            let mut streams = self.claude_streams.lock().await;
            let stream = streams.entry(scope.to_owned()).or_insert_with(|| ClaudeStream {
                message_id: self.next_claude_message_id(),
                text_index: None,
            });
            stream.text_index = Some(index);
            format!("claude:{}:{index}", stream.message_id)
        };
        if let Some(text) = text.as_str().filter(|text| !text.is_empty()) {
            self.emit("text", json!({"id":id,"text":text,"delta":delta}));
        }
    }
}
