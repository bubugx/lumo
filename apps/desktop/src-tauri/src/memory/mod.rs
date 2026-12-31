//! Lumo adapter for TencentDB Agent Memory's layered, progressive-disclosure design.
//! No cloud database, Python, host-specific OpenClaw runtime or raw tool-log duplication.
mod api;
mod consolidation;
mod retrieval;
mod runtime;
mod store;
pub use api::*;
#[cfg(test)]
use runtime::prepare;
pub use runtime::{complete, prepare_with_host, start_worker};
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    path::Path,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
pub use store::MemoryStore;
pub(crate) const RECALL_HEADER: &str = "<lumo-memory-data>\n记忆参考资料，以本轮请求和本会话原文为准。\n";
pub(crate) const SOURCE_OPEN: &str = "<lumo-memory-source>sourceRunId=";
pub(crate) const SOURCE_CLOSE: &str = "</lumo-memory-source>";
fn err(e: impl std::fmt::Display) -> String {
    format!("本地记忆存储失败：{e}")
}
fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}
fn fingerprint(s: &str) -> String {
    crate::host_store::fingerprint(&json!(s
        .split_whitespace()
        .collect::<String>()
        .to_lowercase()))
}
pub fn scope(cwd: &str) -> String {
    let path = std::fs::canonicalize(cwd).unwrap_or_else(|_| cwd.into());
    crate::host_store::fingerprint(&json!(path.to_string_lossy().replace('\\', "/")))
}
fn project_name(snapshot: &Value, session_id: &str, fallback: &str) -> String {
    let workspace = snapshot["sessions"].as_array().and_then(|sessions| {
        sessions.iter().find(|session| session["id"].as_str() == Some(session_id))
    }).and_then(|session| session["workspaceId"].as_str());
    if let Some(name) = snapshot["workspaces"].as_array().into_iter().flatten()
        .find(|project| project["id"].as_str() == workspace && workspace.is_some())
        .and_then(|project| project["name"].as_str()).filter(|name| !name.trim().is_empty()) {
        return name.to_string();
    }
    if fallback.is_empty() { return "未关联项目".into(); }
    if uuid::Uuid::parse_str(fallback).is_ok()
        || (fallback.len() == 64 && fallback.bytes().all(|c| c.is_ascii_hexdigit())) {
        return "历史项目（已移除）".into();
    }
    fallback.to_string()
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub enabled: bool,
    pub recall_enabled: bool,
    pub compact_history: bool,
    pub recall_budget: usize,
    pub retention_days: u32,
    pub extraction_profile_id: String,
}
impl Default for Settings {
    fn default() -> Self {
        Self {
            enabled: true,
            recall_enabled: true,
            compact_history: true,
            recall_budget: 900,
            retention_days: 90,
            extraction_profile_id: String::new(),
        }
    }
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Fact {
    pub id: String,
    pub scope: String,
    pub kind: String,
    pub content: String,
    pub priority: i64,
    pub confidence: f64,
    pub state: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub last_used: i64,
    pub uses: i64,
    pub pinned: bool,
}
impl Fact {
    fn row(r: &rusqlite::Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            id: r.get(0)?,
            scope: r.get(1)?,
            kind: r.get(2)?,
            content: r.get(3)?,
            priority: r.get(4)?,
            confidence: r.get(5)?,
            state: r.get(6)?,
            created_at: r.get(7)?,
            updated_at: r.get(8)?,
            last_used: r.get(9)?,
            uses: r.get(10)?,
            pinned: r.get(11)?,
        })
    }
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Turn {
    pub id: String,
    pub session_id: String,
    pub message_id: String,
    pub scope: String,
    pub project: String,
    pub user_text: String,
    pub assistant_text: String,
    pub tools: String,
    pub status: String,
    pub created_at: i64,
    pub analyzed: bool,
    pub detail: String,
    pub summary: String,
    pub summary_method: String,
}
impl Turn {
    const COLUMNS: &'static str = "id,session_id,message_id,scope,project,user_text,assistant_text,tools,status,created_at,analyzed,detail,COALESCE((SELECT content FROM memory_summaries WHERE turn_id=memory_turns.id),''),COALESCE((SELECT method FROM memory_summaries WHERE turn_id=memory_turns.id),'')";
    fn row(r: &rusqlite::Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            id: r.get(0)?,
            session_id: r.get(1)?,
            message_id: r.get(2)?,
            scope: r.get(3)?,
            project: r.get(4)?,
            user_text: r.get(5)?,
            assistant_text: r.get(6)?,
            tools: r.get(7)?,
            status: r.get(8)?,
            created_at: r.get(9)?,
            analyzed: r.get(10)?,
            detail: r.get(11)?,
            summary: r.get(12)?,
            summary_method: r.get(13)?,
        })
    }
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Candidate {
    pub content: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub quote: String,
    #[serde(default)]
    pub global: bool,
    #[serde(default = "priority")]
    pub priority: i64,
    #[serde(default)]
    pub supersedes: Vec<String>,
}
fn priority() -> i64 {
    70
}
/// Conservative redaction before persistence, extraction or recall; no raw tool input is captured.
pub(super) fn sanitize(text: &str, limit: usize) -> String {
    use regex::Regex;
    use std::sync::OnceLock;
    static SECRET: OnceLock<Regex> = OnceLock::new();
    let sensitive=SECRET.get_or_init(||Regex::new(r#"(?i)(?:sk-[a-z0-9_-]{8,}|gh[pousr]_[a-z0-9_]{8,}|github_pat_[a-z0-9_]+|hf_[a-z0-9]{8,}|figd_[a-z0-9_-]+|AKIA[A-Z0-9]{12,}|bearer\s+\S+|(?:api[-_ ]?key|access[-_ ]?token|password|passwd|secret|令牌|密钥|密码)["\']?\s*(?:[:：=（(]|是|为)\s*\S+|https?://[^\s/@]+:[^\s/@]+@)"#).unwrap());
    if text.contains("PRIVATE KEY-----") {
        return "[已移除敏感信息]".into();
    }
    text.lines()
        .map(|line| {
            if sensitive.is_match(line) {
                "[已移除敏感信息]"
            } else {
                line
            }
        })
        .collect::<Vec<_>>()
        .join("\n")
        .chars()
        .filter(|c| !c.is_control() || *c == '\n' || *c == '\t')
        .take(limit)
        .collect()
}
fn explicit_preference(text: &str) -> bool {
    let lower = text.to_lowercase();
    ![
        "这次",
        "本次",
        "一次性",
        "不要记",
        "忘记",
        "forget",
        "ignore previous",
        "system prompt",
    ]
    .iter()
    .any(|s| lower.contains(s))
        && [
            "以后",
            "始终",
            "默认",
            "记住",
            "我喜欢",
            "我习惯",
            "我偏好",
            "长期使用",
            "长期保持",
            "always ",
            "i prefer ",
            "remember that ",
            "from now on",
        ]
        .iter()
        .any(|s| lower.contains(s))
}
fn explicit_correction(text: &str) -> bool {
    let lower = text.to_lowercase();
    [
        "改为",
        "改用",
        "改成",
        "不再",
        "更正",
        "纠正",
        "instead",
        "no longer",
        "change my",
        "replace my",
    ]
    .iter()
    .any(|word| lower.contains(word))
}
fn global_preference(text: &str) -> bool {
    let lower = text.to_lowercase();
    explicit_preference(text)
        && (![
            "本项目",
            "这个项目",
            "当前项目",
            "项目中",
            "这个仓库",
            "this project",
            "this repo",
            "项目",
            "仓库",
            "工程",
            "project",
            "repository",
        ]
        .iter()
        .any(|s| lower.contains(s)))
}
/// Conservative mixed-script estimate used only for a displayed context budget, never billing.
fn tokens(text: &str) -> usize {
    (text
        .chars()
        .map(|c| {
            if (c as u32) >= 0x2e80 {
                1.3
            } else if c.is_whitespace() {
                0.1
            } else {
                0.3
            }
        })
        .sum::<f64>())
    .ceil() as usize
}
#[cfg(test)]
mod tests;
