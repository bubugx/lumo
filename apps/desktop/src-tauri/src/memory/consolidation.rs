//! Local consolidation always runs; an optional model may suggest facts later.
//! Agent notes are historical claims, never independently verified project facts.
use super::*;

impl MemoryStore {
    pub(super) fn collect_preferences(&mut self, run: &str, text: &str) -> Result<(), String> {
        for sentence in text.split(['\n', '。', '；']) {
            let sentence = sentence.trim();
            if explicit_preference(sentence)
                && !sentence.contains("[已移除敏感信息]")
                && sentence.chars().count() <= 600
            {
                self.remember(
                    run,
                    Candidate {
                        content: sentence.into(),
                        quote: sentence.into(),
                        kind: "instruction".into(),
                        global: true,
                        priority: 80,
                        supersedes: vec![],
                    },
                    true,
                )?;
            }
        }
        Ok(())
    }

    /// Both collection tools use the same source fence, including the host receipt.
    /// A missed completion callback must not leave an old run writable forever.
    pub(super) fn writable_turn(
        &self,
        run: &str,
        scope: &str,
        session: &str,
    ) -> Result<Turn, String> {
        if !self.settings()?.enabled {
            return Err("会话记忆已关闭".into());
        }
        let turn = self
            .turn(run)?
            .filter(|t| t.scope == scope && t.session_id == session && t.status == "pending")
            .ok_or("记忆写入来源未绑定到当前任务")?;
        let receipts: bool = self
            .db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE name='host_commands')",
                [],
                |r| r.get(0),
            )
            .map_err(err)?;
        if receipts {
            let status: Option<String> = self
                .db
                .query_row(
                    "SELECT status FROM host_commands WHERE command_id=?1",
                    [run],
                    |r| r.get(0),
                )
                .optional()
                .map_err(err)?;
            if status
                .as_deref()
                .is_none_or(|s| !["accepted", "running"].contains(&s))
            {
                return Err("记忆来源任务已经结束或未在宿主执行".into());
            }
        }
        Ok(turn)
    }

    pub(super) fn summarize(
        &self,
        run: &str,
        scope: &str,
        session: &str,
        text: &str,
    ) -> Result<(), String> {
        let summary = sanitize(text, 700);
        if summary.trim().chars().count() < 10 || summary.contains("[已移除敏感信息]") {
            return Err("执行摘要须包含实际结果、可复用经验及待核验事项，且不能含敏感配置".into());
        }
        // A deferred reader can fail immediately when another connection holds the writer lock.
        let tx = rusqlite::Transaction::new_unchecked(
            &self.db,
            rusqlite::TransactionBehavior::Immediate,
        )
        .map_err(err)?;
        self.writable_turn(run, scope, session)?;
        tx.execute("INSERT INTO memory_summaries VALUES(?1,?2,'agent_pending',?3) ON CONFLICT(turn_id) DO UPDATE SET content=excluded.content,method='agent_pending',updated_at=excluded.updated_at",params![run,summary,now()]).map_err(err)?;
        tx.commit().map_err(err)
    }

    /// Rebuild the index and summary atomically from the durable result. Failed
    /// or cancelled runs discard staged success notes and retain their real status.
    pub(super) fn consolidate(&mut self, run: &str, reply: Option<&str>) -> Result<(), String> {
        let Some(turn) = self.turn(run)?.filter(|t| t.status != "pending") else {
            return Ok(());
        };
        let (summary, method) = if ["agent", "agent_pending"]
            .contains(&turn.summary_method.as_str())
            && turn.status == "succeeded"
        {
            (turn.summary.clone(), "agent")
        } else {
            (
                extractive_summary(reply.unwrap_or(&turn.assistant_text)),
                "extractive",
            )
        };
        let search_terms = crate::search_terms::terms(&format!(
            "{} {} {}",
            turn.user_text, summary, turn.assistant_text
        ))
        .join(" ");
        let tx = self.db.transaction().map_err(err)?;
        tx.execute("INSERT INTO memory_summaries VALUES(?1,?2,?3,?4) ON CONFLICT(turn_id) DO UPDATE SET content=excluded.content,method=excluded.method,updated_at=excluded.updated_at", params![run,summary,method,now()]).map_err(err)?;
        tx.execute("DELETE FROM memory_scene_search WHERE id=?1", [run])
            .map_err(err)?;
        tx.execute(
            "INSERT INTO memory_scene_search(id,terms) VALUES(?1,?2)",
            params![run, search_terms],
        )
        .map_err(err)?;
        tx.commit().map_err(err)?;
        self.collect_preferences(run, &turn.user_text)
    }

    /// Bounded local backfill covers scenes created before consolidation existed.
    pub(super) fn consolidate_missing(&mut self) -> Result<usize, String> {
        if !self.settings()?.enabled {
            return Ok(0);
        }
        let ids: Vec<String> = {
            let mut q = self.db.prepare("SELECT id FROM memory_turns WHERE status!='pending' AND (NOT EXISTS(SELECT 1 FROM memory_summaries WHERE turn_id=memory_turns.id) OR EXISTS(SELECT 1 FROM memory_summaries WHERE turn_id=memory_turns.id AND method='agent_pending')) ORDER BY created_at LIMIT 32").map_err(err)?;
            let rows = q
                .query_map([], |r| r.get(0))
                .map_err(err)?
                .collect::<Result<_, _>>()
                .map_err(err)?;
            rows
        };
        for id in &ids {
            self.consolidate(id, None)?;
        }
        Ok(ids.len())
    }
}

/// Extract complete, informative lines from both ends of the actual reply. This
/// is deliberately labelled extractive, rather than claiming model synthesis.
fn extractive_summary(text: &str) -> String {
    let text = sanitize(text, 12000);
    let lines: Vec<_> = text
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with("```"))
        .collect();
    let mut selected = std::collections::BTreeSet::new();
    if !lines.is_empty() {
        selected.insert(0);
    }
    for (i, line) in lines.iter().enumerate() {
        let lower = line.to_lowercase();
        if [
            "验证",
            "测试",
            "原因",
            "修复",
            "约定",
            "注意",
            "失败",
            "未完成",
            "下一步",
            "结果",
            "test",
            "fix",
            "verified",
            "failed",
        ]
        .iter()
        .any(|word| lower.contains(word))
        {
            selected.insert(i);
        }
    }
    // The tail often holds actual validation and limitations, after a long preamble.
    let tail = lines.len().saturating_sub(3);
    let mut order: Vec<_> = (tail..lines.len()).chain(selected).collect();
    order.dedup();
    let mut kept = std::collections::BTreeMap::new();
    let mut used = 0;
    for i in order {
        if kept.contains_key(&i) {
            continue;
        }
        let line: String = lines[i].chars().take(220).collect();
        if used + line.chars().count() + 1 > 650 {
            continue;
        }
        used += line.chars().count() + 1;
        kept.insert(i, line);
    }
    kept.into_values().collect::<Vec<_>>().join("\n")
}
