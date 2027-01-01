//! Stateless protocol adapters. The engine owns processes, cancellation,
//! durable publication and credential redaction; adapters own wire details.
use super::{json_to_toml_provider, Process};
use crate::{model_selection::codex_default_model, types::*};
use serde_json::{json, Value};
use std::{
    future::Future,
    pin::Pin,
    sync::{atomic::Ordering, Arc},
};
use tokio::{
    process::Command,
    sync::oneshot,
    time::{timeout, Duration},
};
mod a2a;
mod acp;
mod acp_models;
mod approval;
mod claude;
pub(super) use claude::ClaudeStream;
mod codex;
pub(super) mod codex_files;
mod codex_fork;
mod codex_head;
pub(super) mod opencode_models;
mod zcode;
mod zcode_protocol;
pub(super) type ModelFuture = Pin<Box<dyn Future<Output = Result<Vec<Value>, String>> + Send>>;
pub(super) type QuotaFuture = Pin<Box<dyn Future<Output = Result<Value, String>> + Send>>;
pub(super) type EventFuture = Pin<Box<dyn Future<Output = ()> + Send>>;
pub(super) type ProviderFuture = Pin<Box<dyn Future<Output = Result<(), String>> + Send>>;
pub(super) type ContextForkFuture =
    Pin<Box<dyn Future<Output = Result<super::context::PreparedFork, String>> + Send>>;

pub(super) fn valid_effort(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() <= 64
        && bytes.first().is_some_and(u8::is_ascii_alphanumeric)
        && bytes.iter().all(|byte| byte.is_ascii_alphanumeric() || b"_.-".contains(byte))
}

async fn start_with_optional_mcp<F>(
    p: &Process,
    mut params: Value,
    mut start: impl FnMut(Value) -> F,
) -> Result<Value, String>
where
    F: Future<Output = Result<Value, String>>,
{
    loop {
        let error = match start(params.clone()).await {
            Ok(result) => return Ok(result),
            Err(error) => error,
        };
        let Ok(response) = serde_json::from_str::<Value>(&error) else {
            return Err(error);
        };
        let Some(servers) = params["mcpServers"].as_array_mut() else {
            return Err(error);
        };
        let message = response["message"].as_str().unwrap_or_default().to_lowercase();
        let mcp_error = message.contains("mcp");
        let server_name = response["data"]["mcpServer"].as_str().or_else(|| {
            response["data"]["serverName"].as_str().filter(|_| mcp_error)
        });
        let Some(index) = servers.iter().position(|server| {
            let name = server["name"].as_str().unwrap_or_default();
            let lower_name = name.to_lowercase();
            server_name == Some(name)
                || (!name.is_empty() && mcp_error && [
                    format!("\"{lower_name}\""),
                    format!("'{lower_name}'"),
                    format!("[{lower_name}]"),
                ].iter().any(|named| message.contains(named)))
        }) else {
            return Err(error);
        };
        let server = servers.remove(index);
        let message = if p.request.agent.id == "kimi" {
            "Kimi 聊天版不支持自定义 MCP。请切换到 Kimi Code（kimi acp），Lumo 会在 Kimi Code 中接入 MCP 和 Skill。"
        } else {
            "当前 Agent 无法连接此服务"
        };
        p.emit("notice", json!({"message":crate::mcp::unavailable(&server, message)}));
    }
}
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Capabilities {
    pub account_limits: bool,
    pub custom_models: bool,
    pub live_steering: bool,
    pub native_goals: bool,
    pub context_fork: bool,
}
pub(super) trait ProviderAdapter: Send + Sync {
    /// Opt in only for protocols with a tested multi-turn streaming lifetime.
    fn reusable(&self) -> bool {
        false
    }
    fn incoming(&self, p: Arc<Process>, v: Value) -> EventFuture;
    fn capabilities(&self) -> Capabilities;
    fn models(&self, _p: Arc<Process>) -> ModelFuture {
        Box::pin(async { Ok(vec![]) })
    }
    fn read_quota(&self, _p: Arc<Process>) -> QuotaFuture {
        Box::pin(async {
            Err("此 CLI 暂未提供可读取的账号剩余额度；可查看任务返回的用量，或到供应商账号页面查询。".into())
        })
    }
    fn wire_message(&self, _value: &mut Value) {}
    fn approval_response(
        &self,
        record: &Value,
        allow: bool,
        answer: Option<String>,
    ) -> Result<Value, String> {
        approval::rpc_response(record, allow, answer)
    }
    fn configure_prefix(&self, _cmd: &mut Command, _req: &RunRequest) -> Result<(), String> {
        Ok(())
    }
    fn configure_storage(
        &self,
        _cmd: &mut Command,
        _directory: &std::path::Path,
    ) -> Result<(), String> {
        Ok(())
    }
    fn configure(&self, cmd: &mut Command, req: &RunRequest) -> Result<(), String>;
    fn configure_model(
        &self,
        cmd: &mut Command,
        req: &RunRequest,
        profile: &Profile,
        secret: &str,
    ) -> Result<(), String>;
    fn execute(&self, p: Arc<Process>) -> ProviderFuture;
    /// A protocol capability is only a candidate: implementations must verify
    /// the resulting history, including CLIs which silently ignore parameters.
    fn fork_context(
        &self,
        _p: Arc<Process>,
        _boundary: super::context::NativeBoundary,
    ) -> ContextForkFuture {
        Box::pin(async {
            Err("当前 Agent 尚未提供经过验证的精确会话分支，不能联合恢复文件与会话。".into())
        })
    }
    fn steer(
        &self,
        _p: Arc<Process>,
        _text: String,
        _attachments: Vec<Attachment>,
    ) -> ProviderFuture {
        Box::pin(async { Err("当前协议需要中断后接续任务".into()) })
    }
    fn control_goal(&self, _p: Arc<Process>, _action: String) -> ProviderFuture {
        Box::pin(async { Err("当前 Agent 不支持原生目标控制".into()) })
    }
}
pub(super) fn adapter(protocol: &str) -> Result<&'static dyn ProviderAdapter, String> {
    match protocol {
        "codex" => Ok(&codex::Codex),
        "claude" => Ok(&claude::Claude),
        "a2a" => Ok(&a2a::A2a),
        #[cfg(feature = "desktop")]
        super::skydive_direct::ID => Ok(&super::skydive_direct::Adapter),
        "acp" => Ok(&acp::Acp),
        "zcode" => Ok(&zcode::Zcode),
        _ => Err("不支持的 Agent 协议".into()),
    }
}

// Some ACP bridges use the empty arguments object as their permission title.
// Only change the presentation copy. Replies must use the original request.
pub(crate) fn display_acp_tool_name(method: &str, input: &mut Value) {
    if method != "session/request_permission" {
        return;
    }
    let Some(tool) = input.get_mut("toolCall") else {
        return;
    };
    if !tool["title"].is_null() && !matches!(tool["title"].as_str().map(str::trim), Some("" | "{}")) {
        return;
    }
    if let Some(name) = tool["_meta"]["toolName"].as_str().filter(|name| {
        !name.is_empty()
            && name.len() <= 256
            && name.bytes().all(|c| c.is_ascii_alphanumeric() || b"_.-".contains(&c))
    }) {
        tool["title"] = json!(name);
    }
}

async fn handle_client_request(p: &Arc<Process>, v: &Value) -> bool {
    let method = v["method"].as_str().unwrap_or("");
    let params = &v["params"];
    if v.get("id").is_some() {
        if p.request.action.as_deref() == Some("textDraft") {
            // Draft generation has no interactive approval owner or tool scope.
            let response = if matches!(method, "item/commandExecution/requestApproval" | "item/fileChange/requestApproval" | "item/permissions/requestApproval" | "item/tool/requestUserInput" | "session/request_permission" | "mcpServer/elicitation/request") {
                approval::rpc_response(v, false, None).ok()
            } else { None }.unwrap_or_else(|| json!({"jsonrpc":"2.0","id":v["id"],"error":{"code":-32601,"message":"Draft generation cannot use client tools"}}));
            let _ = p.write(response).await;
            return true;
        }
        if matches!(
            method,
            "item/commandExecution/requestApproval"
                | "item/fileChange/requestApproval"
                | "item/permissions/requestApproval"
                | "item/tool/requestUserInput"
                | "session/request_permission"
                | "mcpServer/elicitation/request"
        ) {
            if method == "mcpServer/elicitation/request" && !approval::mcp_confirmation(params) {
                p.emit("notice", json!({"message":"此 MCP 请求需要表单、外部登录或身份验证，当前客户端无法完成；已取消，请在服务原生界面处理后重试。","server":params["serverName"]}));
                let _ = p.reply(v["id"].clone(), json!({"action":"cancel","content":null,"_meta":null})).await;
                return true;
            }
            let id = v["id"].to_string();
            let mut input = params.clone();
            if let Some(fields) = input.as_object_mut() {
                fields.insert("approvalMethod".into(), json!(method));
            }
            display_acp_tool_name(method, &mut input);
            let title = params["reason"].as_str()
                .or(input["toolCall"]["title"].as_str())
                .or(params["message"].as_str())
                .or(params["title"].as_str())
                .unwrap_or(method);
            p.register_protocol_approval(id.clone(), v.clone(), json!({
                "id":id, "title":title, "input":input, "question":method=="item/tool/requestUserInput"
            })).await;
        } else {
            let _=p.write(json!({"jsonrpc":"2.0","id":v["id"],"error":{"code":-32601,"message":"Lumo does not implement this client capability"}})).await;
        }
        return true;
    }
    false
}
