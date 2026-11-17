//! Monotonic, local turn telemetry. Provider heartbeats/usage/retry logs are
//! not productive progress, and a silent model is different from a long tool.
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    time::{Duration, Instant},
};
const WARN: Duration = Duration::from_secs(120);
const IDLE_LIMIT: Duration = Duration::from_secs(15 * 60);

pub struct Progress {
    started: Instant,
    last: Instant,
    tools: HashMap<String, String>,
    retrying: bool,
    compacting: bool,
    checkpoint: bool,
    context: Option<(u64, u64)>,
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
    }
    #[cfg(test)]
    pub(super) fn elapse_for_test(&mut self, seconds: u64) {
        self.started -= Duration::from_secs(seconds);
        self.last -= Duration::from_secs(seconds);
    }
    pub fn checkpoint_safe(&self) -> bool {
        self.tools.is_empty() && !self.compacting
    }
    pub fn checkpoint_due(&self, at: Instant) -> bool {
        self.tools.is_empty()
            && !self.compacting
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
        } else if self.checkpoint {
            (
                "checkpoint",
                "已请求安全收束当前阶段，正在等待成员交接".to_owned(),
            )
        } else if self.retrying {
            (
                "retrying",
                "模型连接中断，提供方正在重试；尚未收到新的执行进展".to_owned(),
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
