use super::{Capabilities, EventFuture, Process, ProviderAdapter, ProviderFuture};
use crate::{
    a2a::{self, Endpoint},
    types::*,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::{collections::HashSet, sync::Arc, time::Duration};
use tokio::process::Command;

const PROGRESS_BLOCK_BYTES: usize = 16 * 1024;

pub(super) struct A2a;

impl ProviderAdapter for A2a {
    fn incoming(&self, _: Arc<Process>, _: Value) -> EventFuture {
        Box::pin(async {})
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

    fn configure(&self, _: &mut Command, _: &RunRequest) -> Result<(), String> {
        Err("A2A 通过 HTTP 连接".into())
    }

    fn configure_model(
        &self,
        _: &mut Command,
        _: &RunRequest,
        _: &Profile,
        _: &str,
    ) -> Result<(), String> {
        Err("A2A Agent 使用服务端配置的模型".into())
    }

    fn execute(&self, p: Arc<Process>) -> ProviderFuture {
        Box::pin(async move {
            let endpoint = p.a2a_endpoint()?;
            let message = message(&p.request, endpoint.modern()).await?;
            p.authorize_dispatch().await?;
            let mut cancel = p.cancel.subscribe();
            let mut turn = Turn::default();
            let result = tokio::select! {
                biased;
                _ = cancel.wait_for(|value| *value) => None,
                result = run(endpoint, &p, &mut turn, message) => Some(result),
            };
            match result {
                Some(Ok(())) => {}
                outcome => {
                    if let Some(id) = &turn.task {
                        // A dropped stream only stops local reception. Ask the
                        // remote executor to stop its task before releasing it.
                        let stopped =
                            tokio::time::timeout(Duration::from_secs(6), endpoint.task(id, true))
                                .await;
                        if !matches!(stopped, Ok(Ok(_))) {
                            p.emit("notice", json!({"message":"A2A 服务未确认远端任务停止"}));
                        }
                    } else if outcome.is_none() {
                        p.emit(
                            "notice",
                            json!({"message":"A2A 服务尚未返回任务 ID，远端停止状态未知"}),
                        );
                    }
                    return match outcome {
                        Some(Err(error)) => Err(error),
                        _ => {
                            p.finish(json!({"status":"cancelled"}));
                            Ok(())
                        }
                    };
                }
            }
            Ok(())
        })
    }
}

#[derive(Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct Resume {
    context_id: String,
    task_id: Option<String>,
}

async fn message(req: &RunRequest, modern: bool) -> Result<Value, String> {
    let text = [req.instructions.as_str(), req.prompt.as_str()]
        .into_iter()
        .filter(|s| !s.trim().is_empty())
        .collect::<Vec<_>>()
        .join("\n\n");
    let mut parts = vec![if modern {
        json!({"text":text})
    } else {
        json!({"kind":"text","text":text})
    }];
    let mut total = 0;
    for file in &req.attachments {
        let bytes = tokio::task::spawn_blocking({
            let file = file.clone();
            move || crate::attachments::read(&file)
        })
        .await
        .map_err(|_| "读取 A2A 附件失败")??;
        total += bytes.len();
        if total > 50 * 1024 * 1024 {
            return Err("附件总大小不能超过 50 MB".into());
        }
        let data = STANDARD.encode(bytes);
        parts.push(if modern {
            json!({"filename":file.name,"mediaType":file.mime,"raw":data})
        } else {
            json!({"kind":"file","file":{"name":file.name,"mimeType":file.mime,"bytes":data}})
        });
    }
    let mut message = json!({"role":if modern {"ROLE_USER"} else {"user"},
        "parts":parts,"messageId":req.run_id});
    if !modern {
        message["kind"] = json!("message");
    }
    if let Some(resume) = req
        .resume_id
        .as_deref()
        .and_then(|s| serde_json::from_str::<Resume>(s).ok())
    {
        message["contextId"] = json!(resume.context_id);
        if let Some(task) = resume.task_id {
            message["taskId"] = json!(task);
        }
    }
    Ok(message)
}

async fn run(
    endpoint: &Endpoint,
    p: &Process,
    turn: &mut Turn,
    message: Value,
) -> Result<(), String> {
    let mut response = endpoint.message(message).await?;
    let sse = response
        .headers()
        .get("content-type")
        .and_then(|s| s.to_str().ok())
        .is_some_and(|mime| mime.starts_with("text/event-stream"));
    if sse {
        let mut pending = Vec::new();
        let mut event = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| "A2A 流式连接已中断")? {
            pending.extend_from_slice(&chunk);
            let mut start = 0;
            while let Some(offset) = pending[start..].iter().position(|b| *b == b'\n') {
                let end = start + offset;
                let line = &pending[start..end];
                start = end + 1;
                let line = line.strip_suffix(b"\r").unwrap_or(line);
                if line.is_empty() && !event.is_empty() {
                    let value =
                        serde_json::from_slice(&event).map_err(|_| "A2A 流返回了无效事件")?;
                    event.clear();
                    turn.update(p, a2a::response_value(value)?)?;
                } else if let Some(data) = line.strip_prefix(b"data:") {
                    if !event.is_empty() {
                        event.push(b'\n');
                    }
                    event.extend_from_slice(data.strip_prefix(b" ").unwrap_or(data));
                }
                if event.len() > a2a::MAX_RESPONSE {
                    return Err("A2A 流事件超过 8 MiB".into());
                }
            }
            pending.drain(..start);
            if pending.len() > a2a::MAX_RESPONSE {
                return Err("A2A 流事件超过 8 MiB".into());
            }
            // Wait until the server closes or marks the stream final. Some
            // servers send final artifact chunks after a completed task snapshot.
            if turn.final_event {
                break;
            }
        }
    } else {
        turn.update(p, a2a::response_value(a2a::read_json(response).await?)?)?;
    }
    while !turn.terminal() {
        let id = turn.task.clone().ok_or("A2A 服务未返回任务或回复")?;
        tokio::time::sleep(Duration::from_secs(2)).await;
        turn.update(p, endpoint.task(&id, false).await?)?;
    }
    turn.finish(p).await
}

#[derive(Default)]
struct Turn {
    task: Option<String>,
    context: Option<String>,
    state: String,
    final_event: bool,
    messages: HashSet<String>,
    last_progress: Option<(Option<String>, String)>,
    progress_count: usize,
    progress_block_bytes: usize,
    artifacts: Vec<(String, String)>,
    artifact_bytes: usize,
    printed: bool,
}

impl Turn {
    fn terminal(&self) -> bool {
        matches!(
            self.state.as_str(),
            "completed"
                | "failed"
                | "canceled"
                | "cancelled"
                | "rejected"
                | "input-required"
                | "auth-required"
        )
    }

    fn update(&mut self, p: &Process, value: Value) -> Result<(), String> {
        let (kind, item) = ["task", "message", "statusUpdate", "artifactUpdate"]
            .into_iter()
            .find_map(|kind| value.get(kind).map(|item| (kind, item)))
            .unwrap_or((value["kind"].as_str().unwrap_or("task"), &value));
        let task = if kind == "task" {
            item["id"].as_str()
        } else {
            item["taskId"].as_str()
        };
        if let Some(task) = task {
            crate::host_store::valid_id(task)?;
            if self.task.as_deref().is_some_and(|id| id != task) {
                return Err("A2A 返回了另一个任务的事件".into());
            }
            self.task = Some(task.into());
        }
        if let Some(context) = item["contextId"].as_str() {
            crate::host_store::valid_id(context)?;
            if self.context.as_deref().is_some_and(|id| id != context) {
                return Err("A2A 返回了另一个上下文的事件".into());
            }
            self.context = Some(context.into());
        }
        match kind {
            "message" => {
                self.emit_message(p, item);
                self.state = "completed".into();
                self.final_event = true;
            }
            "artifactUpdate" | "artifact-update" => {
                self.artifact(
                    p,
                    &item["artifact"],
                    item["append"] == true,
                    item["lastChunk"] == true,
                )?;
            }
            "task" | "statusUpdate" | "status-update" => {
                for artifact in item["artifacts"].as_array().into_iter().flatten() {
                    self.artifact(p, artifact, false, true)?;
                }
                if let Some(state) = item["status"]["state"].as_str() {
                    let state = state
                        .trim_start_matches("TASK_STATE_")
                        .to_ascii_lowercase()
                        .replace('_', "-");
                    if self.state != state {
                        self.state = state;
                        if matches!(self.state.as_str(), "submitted" | "working") {
                            p.emit("notice", json!({"message":if self.state == "working" {"A2A 正在执行"} else {"A2A 已接收任务"}}));
                        }
                    }
                    let message = &item["status"]["message"];
                    if self.terminal() {
                        self.emit_message(p, message);
                    } else {
                        self.emit_progress(p, message);
                    }
                }
                self.final_event =
                    item["final"] == true || (item.get("final").is_none() && self.terminal());
            }
            _ => return Err("A2A 返回了无法识别的事件".into()),
        }
        Ok(())
    }

    fn emit_progress(&mut self, p: &Process, item: &Value) {
        let text = p.redact_response_text(parts(item));
        if text.trim().is_empty() {
            return;
        }
        let id = item["messageId"].as_str();
        // A poll may repeat a snapshot, and streams may grow or replace a
        // status message under the same ID. Keep the newly published text.
        let suffix = self
            .last_progress
            .as_ref()
            .filter(|(previous_id, _)| previous_id.as_deref() == id)
            .and_then(|(_, previous)| text.strip_prefix(previous));
        let update = suffix.unwrap_or(&text);
        for (index, chunk) in text_chunks(update, PROGRESS_BLOCK_BYTES).enumerate() {
            // Cumulative updates share a bounded record with the previous text.
            if index > 0
                || suffix.is_none()
                || self.progress_block_bytes + chunk.len() > PROGRESS_BLOCK_BYTES
            {
                self.progress_count += 1;
                self.progress_block_bytes = 0;
            }
            self.progress_block_bytes += chunk.len();
            p.emit(
                "thought",
                json!({"id":format!("a2a-progress-{}", self.progress_count),"title":"A2A 执行进度","text":chunk}),
            );
        }
        self.last_progress = Some((id.map(str::to_owned), text));
    }

    fn emit_message(&mut self, p: &Process, item: &Value) {
        if let Some(id) = item["messageId"].as_str() {
            if !self.messages.insert(id.into()) {
                return;
            }
        }
        self.emit(p, &parts(item));
    }

    fn artifact(
        &mut self,
        p: &Process,
        item: &Value,
        append: bool,
        last_chunk: bool,
    ) -> Result<(), String> {
        let text = parts(item);
        let Some(id) = item["artifactId"].as_str() else {
            self.emit(p, &text);
            return Ok(());
        };
        let marker = format!("artifact:{id}");
        if self.messages.contains(&marker) {
            return Ok(());
        }
        let previous = self.artifacts.iter().position(|(key, _)| key == id);
        let mut content = previous
            .map(|index| std::mem::take(&mut self.artifacts[index].1))
            .unwrap_or_default();
        self.artifact_bytes -= content.len();
        if !append {
            content.clear();
        }
        content.push_str(&text);
        if last_chunk {
            if let Some(index) = previous {
                self.artifacts.remove(index);
            }
            self.messages.insert(marker);
            self.emit(p, &content);
        } else {
            self.artifact_bytes += content.len();
            if self.artifact_bytes > a2a::MAX_RESPONSE || self.artifacts.len() >= 256 {
                return Err("A2A 尚未完成的产物超过可处理大小".into());
            }
            if let Some(index) = previous {
                self.artifacts[index].1 = content;
            } else {
                self.artifacts.push((id.into(), content));
            }
        }
        Ok(())
    }

    fn emit(&mut self, p: &Process, text: &str) {
        if text.is_empty() {
            return;
        }
        let prefix = if self.printed { "\n\n" } else { "" };
        // Keep each durable event comfortably below the storage event limit.
        let content = p.redact_response_text(format!("{prefix}{text}"));
        for chunk in text_chunks(&content, 32 * 1024) {
            p.emit("text", json!({"id":"a2a-answer","delta":true,"text":chunk}));
        }
        self.printed = true;
    }

    async fn finish(&mut self, p: &Process) -> Result<(), String> {
        for (_, content) in std::mem::take(&mut self.artifacts) {
            self.emit(p, &content);
        }
        match self.state.as_str() {
            "completed" | "input-required" => {
                if let Some(context) = self.context.take() {
                    let followup = self.state == "input-required";
                    let resume = serde_json::to_string(&Resume {
                        context_id: context,
                        task_id: followup.then(|| self.task.clone()).flatten(),
                    })
                    .map_err(|_| "无法保存 A2A 上下文")?;
                    p.bind_native_thread(&resume).await?;
                    p.emit("session", json!({"id":resume}));
                    if followup {
                        self.emit(
                            p,
                            "远端任务需要补充信息。请在本会话中再次指派同一 Agent 并发送补充内容。",
                        );
                    }
                } else if self.state == "input-required" {
                    return Err("A2A 任务需要补充信息，但服务未返回可续接的上下文".into());
                }
                p.finish(json!({"status":"completed"}));
            }
            "canceled" | "cancelled" => p.finish(json!({"status":"cancelled"})),
            _ => {
                return Err(match self.state.as_str() {
                    "auth-required" => "A2A 任务要求额外授权，请在服务端完成后重试",
                    "rejected" => "A2A 服务拒绝了任务",
                    _ => "A2A 任务执行失败",
                }
                .into())
            }
        }
        Ok(())
    }
}

fn text_chunks(mut text: &str, limit: usize) -> impl Iterator<Item = &str> {
    std::iter::from_fn(move || {
        if text.is_empty() {
            return None;
        }
        let mut end = limit.min(text.len());
        while !text.is_char_boundary(end) {
            end -= 1;
        }
        let (chunk, remaining) = text.split_at(end);
        text = remaining;
        Some(chunk)
    })
}

fn parts(item: &Value) -> String {
    item["parts"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|part| {
            if let Some(text) = part["text"].as_str() {
                return Some(text.to_owned());
            }
            if let Some(data) = part.get("data") {
                return Some(data.to_string());
            }
            if let Some(url) = part["url"].as_str().or(part["file"]["uri"].as_str()) {
                return Some(url.to_owned());
            }
            if part.get("raw").is_some() || part["file"].get("bytes").is_some() {
                let name = part["filename"]
                    .as_str()
                    .or(part["file"]["name"].as_str())
                    .unwrap_or("附件");
                return Some(format!("A2A 返回了二进制产物「{name}」"));
            }
            None
        })
        .collect::<Vec<_>>()
        .join("\n")
}
