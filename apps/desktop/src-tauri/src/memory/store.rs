//! Private, independently versioned memory repository. Host transcripts remain the source of truth.
use super::*;
use rusqlite::{params, Connection, OptionalExtension};

pub struct MemoryStore {
    pub(super) db: Connection,
}
impl MemoryStore {
    pub fn open(root: &Path) -> Result<Self, String> {
        let mut db = crate::client_storage::open(root)?;
        db.execute_batch("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON;
        CREATE TABLE IF NOT EXISTS memory_settings(id INTEGER PRIMARY KEY CHECK(id=1), body TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS memory_turns(id TEXT PRIMARY KEY,session_id TEXT NOT NULL,message_id TEXT NOT NULL,scope TEXT NOT NULL,project TEXT NOT NULL,user_text TEXT NOT NULL,assistant_text TEXT NOT NULL DEFAULT '',tools TEXT NOT NULL DEFAULT '[]',status TEXT NOT NULL DEFAULT 'pending',created_at INTEGER NOT NULL,analyzed INTEGER NOT NULL DEFAULT 0,detail TEXT NOT NULL DEFAULT '');
        CREATE INDEX IF NOT EXISTS turns_scope ON memory_turns(scope,created_at);
        CREATE TABLE IF NOT EXISTS memory_facts(id TEXT PRIMARY KEY,scope TEXT NOT NULL,kind TEXT NOT NULL,content TEXT NOT NULL,priority INTEGER NOT NULL,confidence REAL NOT NULL,state TEXT NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,last_used INTEGER NOT NULL DEFAULT 0,uses INTEGER NOT NULL DEFAULT 0,pinned INTEGER NOT NULL DEFAULT 0,fingerprint TEXT NOT NULL,UNIQUE(scope,fingerprint));
        CREATE INDEX IF NOT EXISTS facts_scope ON memory_facts(scope,state,updated_at);
        CREATE VIRTUAL TABLE IF NOT EXISTS memory_fact_search USING fts5(id UNINDEXED,terms,tokenize='unicode61');
        CREATE TABLE IF NOT EXISTS memory_evidence(fact_id TEXT NOT NULL REFERENCES memory_facts(id) ON DELETE CASCADE,turn_id TEXT NOT NULL REFERENCES memory_turns(id) ON DELETE CASCADE,quote TEXT NOT NULL,PRIMARY KEY(fact_id,turn_id));
        CREATE TABLE IF NOT EXISTS memory_suppressed(scope TEXT NOT NULL,fingerprint TEXT NOT NULL,PRIMARY KEY(scope,fingerprint));
        CREATE TABLE IF NOT EXISTS memory_ignored_turns(id TEXT PRIMARY KEY);
        CREATE TABLE IF NOT EXISTS memory_summaries(turn_id TEXT PRIMARY KEY REFERENCES memory_turns(id) ON DELETE CASCADE,content TEXT NOT NULL,method TEXT NOT NULL,updated_at INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS memory_revisions(fact_id TEXT NOT NULL REFERENCES memory_facts(id) ON DELETE CASCADE,previous_id TEXT NOT NULL REFERENCES memory_facts(id) ON DELETE CASCADE,PRIMARY KEY(fact_id,previous_id));
        CREATE TABLE IF NOT EXISTS memory_scene_exclusions(turn_id TEXT NOT NULL REFERENCES memory_turns(id) ON DELETE CASCADE,fact_id TEXT NOT NULL,reason TEXT NOT NULL,PRIMARY KEY(turn_id,fact_id));
        CREATE TABLE IF NOT EXISTS memory_vectors(id TEXT PRIMARY KEY REFERENCES memory_facts(id) ON DELETE CASCADE,version TEXT NOT NULL,embedding BLOB NOT NULL);
        CREATE VIRTUAL TABLE IF NOT EXISTS memory_scene_search USING fts5(id UNINDEXED,terms,tokenize='unicode61');
        CREATE TABLE IF NOT EXISTS memory_recall_log(id INTEGER PRIMARY KEY AUTOINCREMENT,run_id TEXT NOT NULL,at INTEGER NOT NULL,facts INTEGER NOT NULL,estimated_tokens INTEGER NOT NULL,source_tokens INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS memory_recall_entries(recall_id INTEGER NOT NULL REFERENCES memory_recall_log(id) ON DELETE CASCADE,source_id TEXT NOT NULL,kind TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS memory_recall_entries_log ON memory_recall_entries(recall_id);").map_err(err)?;
        crate::client_storage::migrate(
            root,
            &mut db,
            "memory-v1",
            &root.join("memory/memory.sqlite"),
            &[
                ("settings", "memory_settings"),
                ("turns", "memory_turns"),
                ("facts", "memory_facts"),
                ("fact_search", "memory_fact_search"),
                ("evidence", "memory_evidence"),
                ("suppressed", "memory_suppressed"),
                ("ignored_turns", "memory_ignored_turns"),
                ("vectors", "memory_vectors"),
                ("scene_search", "memory_scene_search"),
                ("recall_log", "memory_recall_log"),
            ],
            None,
        )?;
        Ok(Self { db })
    }
    pub fn settings(&self) -> Result<Settings, String> {
        let raw: Option<String> = self
            .db
            .query_row("SELECT body FROM memory_settings WHERE id=1", [], |r| {
                r.get(0)
            })
            .optional()
            .map_err(err)?;
        raw.map(|s| serde_json::from_str(&s).map_err(err))
            .unwrap_or_else(|| Ok(Settings::default()))
    }
    pub fn set_settings(&self, mut settings: Settings) -> Result<Settings, String> {
        settings.recall_budget = settings.recall_budget.clamp(128, 2000);
        settings.retention_days = settings.retention_days.clamp(7, 365);
        if settings.extraction_profile_id.len() > 200 {
            return Err("分析模型编号无效".into());
        }
        self.db.execute("INSERT INTO memory_settings VALUES(1,?1) ON CONFLICT(id) DO UPDATE SET body=excluded.body",[serde_json::to_string(&settings).map_err(err)?]).map_err(err)?;
        Ok(settings)
    }
    pub fn turn(&self, id: &str) -> Result<Option<Turn>, String> {
        self.db
            .query_row(
                &format!("SELECT {} FROM memory_turns WHERE id=?1", Turn::COLUMNS),
                [id],
                Turn::row,
            )
            .optional()
            .map_err(err)
    }
    pub fn fact(&self, id: &str) -> Result<Option<Fact>, String> {
        self.db.query_row("SELECT id,scope,kind,content,priority,confidence,state,created_at,updated_at,last_used,uses,pinned FROM memory_facts WHERE id=?1",[id],Fact::row).optional().map_err(err)
    }
    pub fn evidence(&self, id: &str) -> Result<Vec<Value>, String> {
        let mut query = self.db.prepare("SELECT t.id,t.session_id,t.message_id,t.project,t.user_text,t.assistant_text,e.quote,t.created_at,t.status FROM memory_evidence e JOIN memory_turns t ON t.id=e.turn_id WHERE e.fact_id=?1 ORDER BY t.created_at DESC LIMIT 20").map_err(err)?;
        let rows = query.query_map([id],|r|Ok(json!({"id":r.get::<_,String>(0)?,"sessionId":r.get::<_,String>(1)?,"messageId":r.get::<_,String>(2)?,"project":r.get::<_,String>(3)?,"userText":r.get::<_,String>(4)?,"assistantText":r.get::<_,String>(5)?,"quote":r.get::<_,String>(6)?,"createdAt":r.get::<_,i64>(7)?,"status":r.get::<_,String>(8)?}))).map_err(err)?.collect::<Result<Vec<_>,_>>().map_err(err);
        rows
    }
    pub fn remember(
        &mut self,
        turn_id: &str,
        candidate: Candidate,
        automatic: bool,
    ) -> Result<Option<String>, String> {
        let content = sanitize(&candidate.content, 600);
        let quote = sanitize(&candidate.quote, 600);
        // Fence source validation, suppression and deduplication with the write itself.
        let tx = rusqlite::Transaction::new_unchecked(
            &self.db, rusqlite::TransactionBehavior::Immediate,
        ).map_err(err)?;
        let Some(turn) = self.turn(turn_id)? else {
            return Err("记忆来源已清理或不属于当前任务".into());
        };
        if !self.settings()?.enabled {
            return Err("会话记忆已关闭".into());
        }
        if content.chars().count() < 5
            || quote.chars().count() < 4
            || !turn.user_text.contains(&quote)
            || content.contains("[已移除敏感信息]")
            || quote.contains("[已移除敏感信息]")
        {
            return Err("记忆需要可追溯的用户原话，且不能包含密钥或敏感配置".into());
        }
        if !["persona", "instruction", "episodic"].contains(&candidate.kind.as_str()) {
            return Err("记忆类型无效".into());
        }
        let global = candidate.global && global_preference(&quote);
        let scope = if global { "" } else { turn.scope.as_str() };
        let fp = fingerprint(&content);
        if candidate.supersedes.len() > 4
            || (!candidate.supersedes.is_empty() && !explicit_correction(&quote))
        {
            return Err("替换旧记忆需要明确的用户修正原话，每次最多替换 4 条".into());
        }
        if self
            .db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM memory_suppressed WHERE scope=?1 AND fingerprint=?2)",
                params![scope, fp],
                |r| r.get::<_, bool>(0),
            )
            .map_err(err)?
        {
            return Ok(None);
        }
        let time = now();
        let existing: Option<String> = self
            .db
            .query_row(
                "SELECT id FROM memory_facts WHERE scope=?1 AND fingerprint=?2",
                params![scope, fp],
                |r| r.get(0),
            )
            .optional()
            .map_err(err)?;
        let search_terms = crate::search_terms::terms(&content).join(" ");
        let id = existing.unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        // Inferred facts require review. Only directly quoted, persistent user preferences auto-activate.
        let trusted = automatic && explicit_preference(&quote) && content == quote;
        tx.execute("INSERT INTO memory_facts(id,scope,kind,content,priority,confidence,state,created_at,updated_at,fingerprint) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?8,?9) ON CONFLICT(scope,fingerprint) DO UPDATE SET updated_at=excluded.updated_at,state=CASE WHEN memory_facts.state='candidate' AND excluded.state='active' THEN 'active' ELSE memory_facts.state END,confidence=max(memory_facts.confidence,excluded.confidence)",params![id,scope,candidate.kind,content,candidate.priority.clamp(0,100),if trusted{1.0}else{0.7},if trusted{"active"}else{"candidate"},time,fp]).map_err(err)?;
        for previous in &candidate.supersedes {
            let previous = previous.trim_start_matches("fact:");
            let valid: bool = tx
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM memory_facts WHERE id=?1 AND scope=?2 AND id!=?3)",
                    params![previous, scope, id],
                    |r| r.get(0),
                )
                .map_err(err)?;
            if !valid {
                return Err("只能替换同一范围内的其他记忆".into());
            }
            tx.execute(
                "INSERT OR IGNORE INTO memory_revisions VALUES(?1,?2)",
                params![id, previous],
            )
            .map_err(err)?;
        }
        // A disabled preference stays disabled. Only an active replacement retires old facts.
        tx.execute("UPDATE memory_facts SET state='disabled',updated_at=?2 WHERE id IN(SELECT previous_id FROM memory_revisions WHERE fact_id=?1) AND EXISTS(SELECT 1 FROM memory_facts WHERE id=?1 AND state='active')",params![id,time]).map_err(err)?;
        tx.execute(
            "INSERT OR IGNORE INTO memory_evidence VALUES(?1,?2,?3)",
            params![id, turn_id, quote],
        )
        .map_err(err)?;
        sync_scene_exclusions(&tx)?;
        tx.execute("DELETE FROM memory_fact_search WHERE id=?1", [&id])
            .map_err(err)?;
        tx.execute(
            "INSERT INTO memory_fact_search(id,terms) VALUES(?1,?2)",
            params![id, search_terms],
        )
        .map_err(err)?;
        tx.commit().map_err(err)?;
        Ok(Some(id))
    }
    pub fn remove_fact(&mut self, id: &str) -> Result<(), String> {
        let tx = self.db.transaction().map_err(err)?;
        Self::remove_fact_on(&tx, id)?;
        tx.commit().map_err(err)
    }
    fn remove_fact_on(tx: &Connection, id: &str) -> Result<(), String> {
        // A deleted/disabled preference must not return through its old scene.
        tx.execute("INSERT INTO memory_scene_exclusions SELECT turn_id,fact_id,'deleted' FROM memory_evidence WHERE fact_id=?1 ON CONFLICT(turn_id,fact_id) DO UPDATE SET reason='deleted'", [id]).map_err(err)?;
        tx.execute(
            "INSERT OR IGNORE INTO memory_suppressed SELECT scope,fingerprint FROM memory_facts WHERE id=?1",
            [id],
        )
        .map_err(err)?;
        tx.execute("DELETE FROM memory_fact_search WHERE id=?1", [id])
            .map_err(err)?;
        tx.execute("DELETE FROM memory_facts WHERE id=?1", [id])
            .map_err(err)?;
        Ok(())
    }
    pub fn update(
        &self,
        id: &str,
        state: Option<&str>,
        pinned: Option<bool>,
    ) -> Result<(), String> {
        let tx = self.db.unchecked_transaction().map_err(err)?;
        if let Some(state) = state {
            if !["active", "disabled", "candidate"].contains(&state) {
                return Err("记忆状态无效".into());
            }
            tx.execute(
                "UPDATE memory_facts SET state=?2,updated_at=?3 WHERE id=?1",
                params![id, state, now()],
            )
            .map_err(err)?;
            if state == "active" {
                tx.execute("UPDATE memory_facts SET state='disabled',updated_at=?2 WHERE id IN(SELECT previous_id FROM memory_revisions WHERE fact_id=?1)",params![id,now()]).map_err(err)?;
            }
        }
        if let Some(pinned) = pinned {
            tx.execute(
                "UPDATE memory_facts SET pinned=?2 WHERE id=?1",
                params![id, pinned],
            )
            .map_err(err)?;
        }
        sync_scene_exclusions(&tx)?;
        tx.commit().map_err(err)
    }
    pub fn remove_turn(&mut self, id: &str) -> Result<(), String> {
        let tx = self.db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate).map_err(err)?;
        let orphaned: Vec<String> = {
            let mut q=tx.prepare("SELECT f.id FROM memory_facts f JOIN memory_evidence e ON e.fact_id=f.id WHERE e.turn_id=?1 AND (SELECT count(*) FROM memory_evidence WHERE fact_id=f.id)=1").map_err(err)?;
            let collected = q
                .query_map([id], |r| r.get(0))
                .map_err(err)?
                .collect::<Result<_, _>>()
                .map_err(err)?;
            collected
        };
        for fact in orphaned {
            Self::remove_fact_on(&tx, &fact)?;
        }
        tx.execute(
            "INSERT OR IGNORE INTO memory_ignored_turns VALUES(?1)",
            [id],
        )
        .map_err(err)?;
        tx.execute("DELETE FROM memory_scene_search WHERE id=?1", [id])
            .map_err(err)?;
        tx.execute("DELETE FROM memory_turns WHERE id=?1", [id])
            .map_err(err)?;
        tx.commit().map_err(err)?;
        Ok(())
    }
    pub fn prune(&mut self, apply: bool) -> Result<Value, String> {
        let cutoff = now().saturating_sub(self.settings()?.retention_days as i64 * 86400000);
        let facts: Vec<String> = {
            let mut q = self.db.prepare("SELECT id FROM memory_facts WHERE pinned=0 AND max(updated_at,last_used)<?1 AND (state!='active' OR kind='episodic')").map_err(err)?;
            let collected = q
                .query_map([cutoff], |r| r.get(0))
                .map_err(err)?
                .collect::<Result<_, _>>()
                .map_err(err)?;
            collected
        };
        let turns: Vec<String> = {
            let mut q=self.db.prepare("SELECT id FROM memory_turns WHERE created_at<?1 AND NOT EXISTS(SELECT 1 FROM memory_evidence e JOIN memory_facts f ON f.id=e.fact_id WHERE e.turn_id=memory_turns.id AND (f.pinned=1 OR f.state='active' AND f.kind!='episodic'))").map_err(err)?;
            let collected = q
                .query_map([cutoff], |r| r.get(0))
                .map_err(err)?
                .collect::<Result<_, _>>()
                .map_err(err)?;
            collected
        };
        if apply {
            for id in &facts {
                self.remove_fact(id)?;
            }
            for id in &turns {
                self.remove_turn(id)?;
            }
            // The same WAL serves live host events, so maintenance yields to other connections.
            self.db
                .execute_batch("PRAGMA wal_checkpoint(PASSIVE);")
                .map_err(err)?;
        }
        Ok(json!({"facts":facts.len(),"turns":turns.len(),"applied":apply}))
    }
}

fn sync_scene_exclusions(db: &Connection) -> Result<(), String> {
    db.execute("INSERT OR IGNORE INTO memory_scene_exclusions SELECT e.turn_id,e.fact_id,'disabled' FROM memory_evidence e JOIN memory_facts f ON f.id=e.fact_id WHERE f.state='disabled'", []).map_err(err)?;
    db.execute("DELETE FROM memory_scene_exclusions WHERE reason='disabled' AND fact_id IN(SELECT id FROM memory_facts WHERE state='active')", []).map_err(err)?;
    Ok(())
}
