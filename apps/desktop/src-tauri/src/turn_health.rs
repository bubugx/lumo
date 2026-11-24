//! Monotonic, local turn telemetry. Provider heartbeats/usage/retry logs are
//! not productive progress, and a silent model is different from a long tool.
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    time::{Duration, Instant},
};
const WARN: Duration = Duration::from_secs(120);
const IDLE_LIMIT: Duration = Duration::from_secs(15 * 60);
const CONNECTION_LIMIT: Duration = Duration::from_secs(120);

pub struct Progress {
    started: Instant,
    last: Instant,
    tools: HashMap<String, String>,
    retrying: bool,
    compacting: bool,
    checkpoint: bool,
    context: Option<(u64, u64)>,
    connection_failure: Option<(Instant, Option<u64>)>,
}
impl Default for Progress {
    fn default() -> Self {
        Self::new(Instant::now())
    }
}
impl Progress {
    fn new(at: Instant) -> Self {
        Self {
            started: at,
            last: at,
            tools: HashMap::new(),
            retrying: false,
            compacting: false,
            checkpoint: false,
            context: None,
            connection_failure: None,
        }
    }
    pub fn observe(&mut self, kind: &str, data: &Value, at: Instant) {
        match kind {
            "text" | "thought" if data["text"].as_str().is_some_and(|s| !s.is_empty()) => {
                self.advance(at)
            }
            "tool" if data["type"] != "reasoning" => {
                let id = data["id"]
                    .as_str()
                    .or(data["toolCallId"].as_str())
                    .or(data["tool_use_id"].as_str());
                if let Some(id) = id {
                    let status = data["status"].as_str().unwrap_or("");
                    if matches!(
                        status,
                        "completed"
                            | "complete"
                            | "succeeded"
                            | "success"
                            | "done"
                            | "failed"
                            | "error"
                            | "cancelled"
                    ) || !data["completedAtMs"].is_null()
                        || data.get("exitCode").is_some_and(|v| !v.is_null())
                    {
                        self.tools.remove(id);
                    } else {
                        let title = data["title"]
                            .as_str()
                            .or(data["command"].as_str())
                            .or(data["name"].as_str())
                            .or(data["type"].as_str())
                            .unwrap_or("工具");
                        self.tools
                            .insert(id.into(), title.chars().take(180).collect());
                    }
                    self.advance(at);
                }
            }
            "notice" => {
                let raw = data.to_string().to_lowercase();
                if data["willRetry"] == true
                    || raw.contains("stream disconnected")
                    || raw.contains("idle timeout")
                    || raw.contains("retrying")
                {
                    self.retrying = true;
                    let info = &data["error"]["codexErrorInfo"];
                    let status = ["httpConnectionFailed", "responseStreamConnectionFailed", "responseStreamDisconnected", "responseTooManyFailedAttempts"]
                        .iter().find_map(|key| info[*key]["httpStatusCode"].as_u64())
                        .or_else(|| data["httpStatus"].as_u64());
                    // Explicit provider failures have a bounded recovery window.
                    // Repeated retries never reset it or replay any tool.
                    if status.is_some() || !info.is_null() {
                        let failure = self.connection_failure.get_or_insert((at, status));
                        if status.is_some() { failure.1 = status; }
                    }
                }
            }
            "health" if data["state"] == "checkpoint" => self.checkpoint = true,
            "approval_resolved" => self.advance(at),
            "compaction" => {
                self.compacting = data["active"] == true;
                if !self.compacting {
                    self.advance(at);
                }
            }
            "usage" => {
                // Cumulative inputTokens is billing, never context occupancy.
                if let (Some(used), Some(window)) =
                    (data["contextUsed"].as_u64(), data["contextWindow"].as_u64())
                {
                    if window > 0 {
                        self.context = Some((used, window));
                    }
                }
            }
            _ => {}
        }
    }
    fn advance(&mut self, at: Instant) {
        self.last = at;
        self.retrying = false;
        self.connection_failure = None;
    }
    #[cfg(test)]
    pub(super) fn elapse_for_test(&mut self, seconds: u64) {
        self.started -= Duration::from_secs(seconds);
        self.last -= Duration::from_secs(seconds);
        if let Some((at, _)) = self.connection_failure.as_mut() { *at -= Duration::from_secs(seconds); }
    }
    pub fn checkpoint_safe(&self) -> bool {
        self.tools.is_empty() && !self.compacting && !self.retrying
    }
    pub fn checkpoint_due(&self, at: Instant) -> bool {
        self.tools.is_empty()
            && !self.compacting
            && !self.retrying
            && at.duration_since(self.last) < WARN
            && (at.duration_since(self.started) >= Duration::from_secs(8 * 60)
                || self
                    .context
                    .is_some_and(|(used, window)| used >= window.saturating_mul(3) / 4))
    }
    pub fn idle_expired(&self, at: Instant, approval: bool) -> bool {
        !approval
            && self.tools.is_empty()
            && !self.compacting
            && at.duration_since(self.last) >= IDLE_LIMIT
    }
    pub fn timeout_error(&self, at: Instant, approval: bool) -> Option<Value> {
        if !approval && self.tools.is_empty() && !self.compacting {
            if let Some((since, status)) = self.connection_failure {
                if at.duration_since(since) >= CONNECTION_LIMIT && at.duration_since(self.last) >= CONNECTION_LIMIT {
                    let endpoint = status.map(|s| format!("（HTTP {s}）")).unwrap_or_default();
                    return Some(json!({"code":"model_connection_stalled","httpStatus":status,"message":format!("模型服务连接失败{endpoint}，连续 2 分钟重连未恢复进展，本轮已停止。已保留文件和执行记录；请检查模型服务或切换可用配置后继续。不会自动重跑工具或写入。")}));
                }
            }
        }
        self.idle_expired(at, approval).then(|| json!({"code":"model_idle_timeout","message":"模型连续 15 分钟没有返回进展，当前轮次已停止；已保留文件和执行记录，请检查模型连接后继续，不会自动重跑写入。"}))
    }
    pub fn snapshot(&self, at: Instant, approval: bool) -> Value {
        let idle = at.duration_since(self.last);
        let (state, detail) = if approval {
            ("approval", "等待用户确认或授权".to_owned())
        } else if self.compacting {
            (
                "compacting",
                "正在压缩模型上下文，保留当前交付进度".to_owned(),
            )
        } else if !self.tools.is_empty() {
            (
                if idle >= WARN { "tool_wait" } else { "tool" },
                format!(
                    "{}：{}",
                    if idle >= WARN {
                        "工具尚未返回新进展，执行仍保留，可检查工具或暂停"
                    } else {
                        "正在等待工具返回"
                    },
                    self.tools.values().cloned().collect::<Vec<_>>().join("、")
                ),
            )
        } else if self.retrying {
            let status=self.connection_failure.and_then(|(_,status)|status).map(|s|format!("（HTTP {s}）")).unwrap_or_default();
            ("retrying",format!("模型服务连接中断{status}，提供方正在重试；尚未收到新的执行进展"))
        } else if self.checkpoint {
            (
                "checkpoint",
                "已请求安全收束当前阶段，正在等待成员交接".to_owned(),
            )
        } else if idle >= WARN {
            ("model_wait", "工具已结束，正在等待模型后续响应".to_owned())
        } else {
            ("active", "正在处理当前任务".to_owned())
        };
        json!({"state":state,"detail":detail,"elapsedMs":at.duration_since(self.started).as_millis() as u64,"idleMs":idle.as_millis() as u64})
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn explicit_upstream_failure_is_bounded_without_hiding_recovery_or_long_tools() {
        let at=Instant::now();let mut p=Progress::new(at);
        p.observe("text", &json!({"text":"已开始规划"}), at);
        let retry=json!({"willRetry":true,"error":{"message":"Reconnecting... 1/5","codexErrorInfo":{"responseStreamDisconnected":{"httpStatusCode":502}}}});
        p.observe("notice", &retry, at+Duration::from_secs(10));
        p.observe("health", &json!({"state":"checkpoint"}), at+Duration::from_secs(20));
        assert_eq!(p.snapshot(at+Duration::from_secs(21),false)["state"],"retrying");
        assert!(!p.checkpoint_safe());assert!(!p.checkpoint_due(at+Duration::from_secs(500)));
        p.observe("notice", &retry, at+Duration::from_secs(125));
        assert!(p.timeout_error(at+Duration::from_secs(129),false).is_none());
        let error=p.timeout_error(at+Duration::from_secs(131),false).unwrap();
        assert_eq!(error["code"],"model_connection_stalled");assert_eq!(error["httpStatus"],502);
        assert!(p.timeout_error(at+Duration::from_secs(131),true).is_none());
        p.observe("tool", &json!({"id":"long","type":"mcpToolCall","status":"inProgress"}),at+Duration::from_secs(132));
        assert!(p.timeout_error(at+Duration::from_secs(1200),false).is_none());
        p.observe("tool", &json!({"id":"long","status":"completed"}),at+Duration::from_secs(1201));
        assert!(p.timeout_error(at+Duration::from_secs(1400),false).is_none());
    }
    #[test]
    fn silent_thinking_is_not_steered_and_normal_recovery_clears_the_failure_window() {
        let at=Instant::now();let mut p=Progress::new(at);
        assert!(!p.checkpoint_due(at+Duration::from_secs(500)));
        p.observe("notice",&json!({"willRetry":true,"httpStatus":503}),at+Duration::from_secs(10));
        p.observe("thought",&json!({"text":"已恢复"}),at+Duration::from_secs(100));
        assert!(p.timeout_error(at+Duration::from_secs(200),false).is_none());
        p.observe("text",&json!({"text":"阶段结果"}),at+Duration::from_secs(490));
        assert!(p.checkpoint_due(at+Duration::from_secs(500)));
    }
    #[test]
    fn retries_and_billing_do_not_hide_a_silent_model_or_fake_context_pressure() {
        let at = Instant::now();
        let mut p = Progress::new(at);
        p.observe(
            "usage",
            &json!({"inputTokens":5506641,"contextWindow":258400}),
            at + Duration::from_secs(100),
        );
        assert!(!p.checkpoint_due(at + Duration::from_secs(101)));
        p.observe(
            "notice",
            &json!({"willRetry":true}),
            at + Duration::from_secs(890),
        );
        assert_eq!(
            p.snapshot(at + Duration::from_secs(891), false)["state"],
            "retrying"
        );
        assert!(p.idle_expired(at + Duration::from_secs(901), false));
        p.observe(
            "text",
            &json!({"text":"恢复"}),
            at + Duration::from_secs(902),
        );
        assert!(!p.idle_expired(at + Duration::from_secs(903), false));
    }
    #[test]
    fn long_tools_approvals_and_compaction_are_not_killed_or_steered_mid_operation() {
        let at = Instant::now();
        let later = at + Duration::from_secs(3600);
        let mut p = Progress::new(at);
        p.observe(
            "tool",
            &json!({"id":"build","command":"build","status":"inProgress"}),
            at,
        );
        assert!(!p.idle_expired(later, false));
        assert!(!p.checkpoint_due(later));
        p.observe("tool", &json!({"id":"build","status":"completed"}), later);
        assert!(p.checkpoint_due(later));
        assert!(!p.idle_expired(later, false));
        assert!(!p.idle_expired(later + Duration::from_secs(1000), true));
        p.observe("compaction", &json!({"active":true}), later);
        assert!(!p.checkpoint_due(later));
        assert!(!p.idle_expired(later + Duration::from_secs(1000), false));
    }
    #[test]
    fn reasoning_items_are_not_tools_and_measured_context_can_request_a_checkpoint() {
        let at = Instant::now();
        let mut p = Progress::new(at);
        p.observe("tool", &json!({"id":"reason","type":"reasoning"}), at);
        assert!(p.idle_expired(at + Duration::from_secs(1000), false));
        p.observe(
            "usage",
            &json!({"contextUsed":800,"contextWindow":1000}),
            at,
        );
        assert!(p.checkpoint_due(at));
    }
}
