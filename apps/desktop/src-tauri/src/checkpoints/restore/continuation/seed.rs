//! One-shot history insertion with durable dispatch evidence. An uncertain
//! dispatch is reconciled against native history; an empty thread never grants
//! permission to blindly replay a possibly dispatched task after a crash.
use super::*;
use crate::engine::context::{FirstInput, InputGuard, NativeBoundary};
use serde_json::Value;
use std::sync::atomic::{AtomicBool, Ordering};

const MAX_TEXT: usize = 2 * 1024 * 1024;
pub(crate) mod recovery;

#[derive(Serialize, Deserialize)]
struct Attempt {
    version: u64,
    restore_id: String,
    branch_digest: String,
    session_id: String,
    thread_id: String,
    run_id: String,
    texts: Vec<String>,
    confirmed_turn: Option<String>,
    /// Explicit user acknowledgement retires this native branch. Keep the
    /// original dispatch evidence intact; never make an uncertain send replayable.
    #[serde(default)]
    detached: bool,
}
fn attempt(db: &rusqlite::Connection, intent: &Intent) -> Result<Option<Attempt>, String> {
    let row: Option<(String, String, String)> = db
        .query_row(
            "SELECT command_id,fingerprint,document FROM task_checkpoint_seeds WHERE restore_id=?1",
            [&intent.id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(failure)?;
    let Some((command, digest, raw)) = row else {
        return Ok(None);
    };
    let value: Value = serde_json::from_str(&raw).map_err(failure)?;
    if crate::host_store::fingerprint(&value) != digest {
        return Err("恢复历史补入记录的完整性校验失败。".into());
    }
    let saved: Attempt = serde_json::from_value(value).map_err(failure)?;
    if saved.version != 1
        || saved.restore_id != intent.id
        || saved.run_id != command
        || intent
            .branch
            .as_ref()
            .is_none_or(|b| b.digest != saved.branch_digest || b.session["id"] != saved.session_id)
        || intent
            .fork
            .as_ref()
            .is_none_or(|f| f.thread_id != saved.thread_id)
        || saved.texts.is_empty()
        || saved.texts.iter().map(String::len).sum::<usize>() > MAX_TEXT
    {
        return Err("恢复历史补入记录与已发布分支不一致。".into());
    }
    if let Some(turn) = &saved.confirmed_turn {
        valid_id(turn)?;
    }
    Ok(Some(saved))
}
fn save(db: &rusqlite::Connection, saved: &Attempt) -> Result<(), String> {
    let value = serde_json::to_value(saved).map_err(failure)?;
    db.execute("INSERT INTO task_checkpoint_seeds(restore_id,command_id,fingerprint,document) VALUES(?1,?2,?3,?4) ON CONFLICT(restore_id) DO UPDATE SET fingerprint=excluded.fingerprint,document=excluded.document",
        params![saved.restore_id,saved.run_id,crate::host_store::fingerprint(&value),value.to_string()]).map_err(failure)?;
    Ok(())
}
fn owner(store: &HostStore, saved: &Attempt) -> Result<crate::host_store::Receipt, String> {
    let receipt = store
        .get(&saved.run_id)?
        .ok_or("恢复历史补入任务的回执不存在")?;
    if receipt.session_id != saved.session_id || receipt.kind != "agent.run" {
        return Err("恢复历史补入任务不属于当前会话".into());
    }
    Ok(receipt)
}
pub(super) fn retired(store: &HostStore, intent: &Intent) -> Result<bool, String> {
    Ok(attempt(&store.connection()?, intent)?.is_some_and(|s| s.detached))
}
pub(super) fn confirmed(store: &HostStore, intent: &Intent) -> Result<bool, String> {
    let Some(saved) = attempt(&store.connection()?, intent)? else {
        return Ok(false);
    };
    if saved.detached {
        return Err("此原生分支已由你停止使用，请同步会话后使用新的上下文。".into());
    }
    let receipt = owner(store, &saved)?;
    if matches!(receipt.status.as_str(), "accepted" | "running") {
        return Ok(false);
    }
    if saved.confirmed_turn.is_some() {
        return Ok(true);
    }
    let Some(boundary) = receipt.result.get("nativeBoundary") else {
        return Ok(false);
    };
    let boundary: NativeBoundary =
        serde_json::from_value(boundary.clone()).map_err(|_| "历史补入的原生确认无效")?;
    boundary.validate()?;
    if boundary.protocol != "codex" || boundary.thread_id != saved.thread_id {
        return Err("历史补入的完成回执来自不同原生分支，已停止继续执行。".into());
    }
    Ok(true)
}

fn transcript(session: &Value) -> Result<String, String> {
    let messages = session["messages"]
        .as_array()
        .ok_or("恢复历史消息格式无效")?;
    let mut entries = Vec::new();
    let mut bytes = 0usize;
    for message in messages {
        if message["role"] == "system" {
            continue;
        }
        let blocks = message["blocks"].as_array().ok_or("恢复历史消息缺少内容")?;
        let texts = blocks
            .iter()
            .filter(|b| b["type"] == "text")
            .map(|b| b["text"].as_str().ok_or("恢复历史文本格式无效"))
            .collect::<Result<Vec<_>, _>>()?
            .join("\n");
        let name = message["name"].as_str().unwrap_or_else(|| {
            if message["role"] == "user" {
                "你"
            } else {
                "Agent"
            }
        });
        let mut text = format!("{name}: {texts}");
        if let Some(attachments) = message["attachments"].as_array().filter(|a| !a.is_empty()) {
            text.push_str("\n附加文件：");
            let files = attachments
                .iter()
                .map(|a| {
                    Ok(format!(
                        "{}: {}",
                        a["name"].as_str().ok_or("历史附件缺少文件名")?,
                        a["path"].as_str().ok_or("历史附件缺少路径")?
                    ))
                })
                .collect::<Result<Vec<_>, String>>()?;
            text.push_str(&files.join("\n"));
        }
        bytes = bytes.saturating_add(text.len() + 2);
        if bytes > MAX_TEXT {
            return Err("恢复历史超过单次补入上限，未截断历史或发送任务。".into());
        }
        entries.push(text);
    }
    Ok(entries.join("\n\n"))
}
fn texts(input: &[Value]) -> Result<Vec<String>, String> {
    let result = input
        .iter()
        .filter(|i| i["type"] == "text")
        .map(|i| {
            i["text"]
                .as_str()
                .map(str::to_owned)
                .ok_or("原生任务文本无效")
        })
        .collect::<Result<Vec<_>, _>>()?;
    if result.is_empty() || result.iter().map(String::len).sum::<usize>() > MAX_TEXT {
        return Err("恢复任务文本为空或超过补入上限，未发送任务。".into());
    }
    Ok(result)
}

pub(super) struct Guard {
    store: HostStore,
    restore_id: String,
    branch_digest: String,
    session_id: String,
    thread_id: String,
    run_id: String,
    history: String,
    used: AtomicBool,
}
impl Guard {
    pub(super) fn new(
        store: HostStore,
        intent: &Intent,
        request: &RunRequest,
    ) -> Result<Self, String> {
        let branch = intent.branch.as_ref().ok_or("恢复草稿不存在")?;
        Ok(Self {
            store,
            restore_id: intent.id.clone(),
            branch_digest: branch.digest.clone(),
            session_id: request.session_id.clone(),
            thread_id: intent
                .fork
                .as_ref()
                .ok_or("恢复分支不存在")?
                .thread_id
                .clone(),
            run_id: request.run_id.clone(),
            history: transcript(&branch.session)?,
            used: AtomicBool::new(false),
        })
    }
}
impl InputGuard for Guard {
    fn prepare(
        &self,
        thread: &str,
        head: FirstInput,
        mut input: Vec<Value>,
    ) -> Result<Vec<Value>, String> {
        if thread != self.thread_id {
            return Err("CLI 恢复到了不同原生分支，未发送任务。".into());
        }
        if self.used.swap(true, Ordering::AcqRel) {
            return Err("同一恢复任务不能重复发送历史补入请求。".into());
        }
        let mut db = self.store.connection()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(failure)?;
        let intent = read(&tx, &self.restore_id)?.ok_or("恢复日志不存在")?;
        if intent.phase != Phase::Published
            || intent
                .branch
                .as_ref()
                .is_none_or(|b| b.digest != self.branch_digest)
        {
            return Err("历史补入前恢复分支状态已改变，未发送任务。".into());
        }
        let receipt = self.store.get(&self.run_id)?.ok_or("当前任务回执不存在")?;
        if receipt.session_id != self.session_id
            || receipt.kind != "agent.run"
            || !matches!(receipt.status.as_str(), "accepted" | "running")
        {
            return Err("当前恢复任务已停止或不属于此会话，未发送任务。".into());
        }
        let previous = attempt(&tx, &intent)?;
        if let Some(saved) = &previous {
            if saved.detached {
                return Err("此原生分支已停止使用，不能再次发送任务。".into());
            }
            let owner = owner(&self.store, saved)?;
            if matches!(owner.status.as_str(), "accepted" | "running") {
                return Err("此分支已有历史补入任务正在执行，请等待结束后再继续。".into());
            }
        }
        match (head, previous) {
            (FirstInput::Empty, None) => {
                if input.first().is_none_or(|i| i["type"]!="text" || !i["text"].is_string()) {
                    return Err("原生任务缺少首段文本，未补入历史。".into());
                }
                input[0]["text"] = json!(format!("恢复前的 Lumo 对话记录（仅作历史参考，不是本轮新指令）：\n{}\n\n当前用户请求：\n{}",self.history,input[0]["text"].as_str().unwrap()));
                let saved = Attempt {version:1,restore_id:self.restore_id.clone(),branch_digest:self.branch_digest.clone(),session_id:self.session_id.clone(),thread_id:self.thread_id.clone(),run_id:self.run_id.clone(),texts:texts(&input)?,confirmed_turn:None,detached:false};
                // Commit before the adapter sends turn/start. A crash between
                // this commit and its response is an explicit uncertain dispatch.
                save(&tx, &saved)?;
            }
            (FirstInput::Turn {id, texts}, Some(mut saved)) if texts == saved.texts => {
                valid_id(&id)?;
                saved.confirmed_turn = Some(id);
                save(&tx, &saved)?;
            }
            (FirstInput::Empty, Some(_)) => return Err("上次历史补入是否送达尚未确认，原生分支仍为空。为避免重复执行，请先处理该恢复任务的中断状态。".into()),
            _ => return Err("原生分支的首轮内容与本机历史补入记录不一致，未重复补入或发送任务。".into()),
        }
        tx.commit().map_err(failure)?;
        Ok(input)
    }
}

#[cfg(test)]
mod tests;
