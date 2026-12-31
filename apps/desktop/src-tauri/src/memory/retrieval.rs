use super::*;
use std::collections::{HashMap, HashSet};

impl MemoryStore {
    pub fn scenes(&self, scope: &str, query: &str) -> Result<Vec<Value>, String> {
        self.scene_matches(scope, query, "", None)
    }
    fn scene_matches(
        &self,
        scope: &str,
        query: &str,
        exclude: &str,
        session: Option<&str>,
    ) -> Result<Vec<Value>, String> {
        if !self.settings()?.recall_enabled {
            return Ok(vec![]);
        }
        let terms = query_terms(query, 40);
        if terms.is_empty() {
            return Ok(vec![]);
        }
        let expression = terms
            .iter()
            .map(|s| format!("\"{}\"", s.replace('"', "")))
            .collect::<Vec<_>>()
            .join(" OR ");
        let mut q=self.db.prepare("SELECT t.id,t.user_text,COALESCE(m.content,t.assistant_text),t.status,COALESCE(m.method,'excerpt'),t.created_at,t.session_id FROM memory_scene_search s JOIN memory_turns t ON s.id=t.id LEFT JOIN memory_summaries m ON m.turn_id=t.id WHERE memory_scene_search MATCH ?1 AND t.scope=?2 AND t.status!='pending' AND t.id!=?3 AND (?4 IS NULL OR t.session_id=?4) AND NOT EXISTS(SELECT 1 FROM memory_scene_exclusions x WHERE x.turn_id=t.id) AND NOT EXISTS(SELECT 1 FROM memory_evidence e JOIN memory_facts f ON f.id=e.fact_id WHERE e.turn_id=t.id AND f.state='disabled') ORDER BY bm25(memory_scene_search),t.created_at DESC LIMIT 3").map_err(err)?;
        let results=q.query_map(params![expression,scope,exclude,session],|r|Ok(json!({"id":format!("turn:{}",r.get::<_,String>(0)?),"request":r.get::<_,String>(1)?.chars().take(120).collect::<String>(),"summary":r.get::<_,String>(2)?.chars().take(300).collect::<String>(),"status":r.get::<_,String>(3)?,"summaryMethod":r.get::<_,String>(4)?,"createdAt":r.get::<_,i64>(5)?,"sessionId":r.get::<_,String>(6)?,"referenceOnly":true}))).map_err(err)?.collect::<Result<_,_>>().map_err(err);
        results
    }

    pub fn search(
        &self,
        scope: &str,
        query: &str,
        limit: usize,
        root: Option<&Path>,
    ) -> Result<Vec<Fact>, String> {
        if !self.settings()?.recall_enabled {
            return Ok(vec![]);
        }
        let query = sanitize(query, 500);
        let terms = query_terms(&query, 60);
        if terms.is_empty() {
            return Ok(vec![]);
        }
        let expression = terms
            .iter()
            .map(|s| format!("\"{}\"", s.replace('"', "")))
            .collect::<Vec<_>>()
            .join(" OR ");
        let keyword: Vec<String> = {
            let mut q=self.db.prepare("SELECT f.id FROM memory_fact_search s JOIN memory_facts f ON f.id=s.id WHERE memory_fact_search MATCH ?1 AND f.scope IN ('',?2) AND f.state='active' ORDER BY bm25(memory_fact_search),f.priority DESC LIMIT 40").map_err(err)?;
            let collected = q
                .query_map(params![expression, scope], |r| r.get(0))
                .map_err(err)?
                .collect::<Result<_, _>>()
                .map_err(err)?;
            collected
        };
        let mut lists = vec![keyword];
        // Optional local semantic search is requested through tools, never blocks Agent startup.
        if let Some(root) = root.filter(|r| crate::embeddings::ready(r)) {
            if let Ok(Some(vector)) = crate::embeddings::try_embed_query(root, &query) {
                let mut q=self.db.prepare("SELECT f.id,v.embedding FROM memory_vectors v JOIN memory_facts f ON f.id=v.id WHERE f.scope IN ('',?1) AND f.state='active' AND v.version=?2 LIMIT 10000").map_err(err)?;
                let rows = q
                    .query_map(params![scope, crate::embeddings::VERSION], |r| {
                        Ok((r.get::<_, String>(0)?, r.get::<_, Vec<u8>>(1)?))
                    })
                    .map_err(err)?;
                let mut scores = vec![];
                for row in rows {
                    let (id, bytes) = row.map_err(err)?;
                    if let Some(other) = crate::embeddings::decode(&bytes) {
                        let score = vector.iter().zip(&other).map(|(a, b)| a * b).sum::<f32>();
                        if score > 0.78 {
                            scores.push((id, score));
                        }
                    }
                }
                scores.sort_by(|a, b| b.1.total_cmp(&a.1));
                lists.push(scores.into_iter().take(40).map(|x| x.0).collect());
            }
        }
        // Port of TencentDB Agent Memory src/core/store/search-utils.ts, MIT, RRF_K=60.
        let mut ranked: HashMap<String, f64> = HashMap::new();
        for list in lists {
            for (rank, id) in list.into_iter().enumerate() {
                *ranked.entry(id).or_default() += 1.0 / (60.0 + rank as f64 + 1.0);
            }
        }
        let mut ranked: Vec<_> = ranked.into_iter().collect();
        ranked.sort_by(|a, b| b.1.total_cmp(&a.1).then(a.0.cmp(&b.0)));
        ranked
            .into_iter()
            .take(limit.clamp(1, 12))
            .filter_map(|(id, _)| self.fact(&id).transpose())
            .collect()
    }
    #[cfg(test)]
    pub fn recall(&self, scope: &str, query: &str, run: &str, session: &str) -> Result<String, String> {
        self.recall_for_prompt(scope, query, run, session, "")
    }

    pub(super) fn recall_for_prompt(
        &self,
        scope: &str,
        query: &str,
        run: &str,
        session: &str,
        replayed_history: &str,
    ) -> Result<String, String> {
        let settings = self.settings()?;
        if !settings.recall_enabled {
            return Ok(String::new());
        }
        let stable: Vec<String> = {
            let mut q=self.db.prepare("SELECT id FROM memory_facts WHERE scope IN ('',?1) AND state='active' AND kind IN ('persona','instruction') ORDER BY pinned DESC,priority DESC,updated_at DESC LIMIT 4").map_err(err)?;
            let ids = q
                .query_map([scope], |r| r.get(0))
                .map_err(err)?
                .collect::<Result<_, _>>()
                .map_err(err)?;
            ids
        };
        let mut facts = vec![];
        for id in stable {
            if let Some(f) = self.fact(&id)? {
                facts.push(f);
            }
        }
        facts.extend(self.search(scope, query, 6, None)?);
        let mut scenes = self.scene_matches(scope, query, run, Some(session))?;
        scenes.retain(|scene| {
            // Keep synthesized summaries and failure evidence. Skip only an
            // extractive success with both excerpts already in the replay.
            !(scene["status"] == "succeeded"
                && scene["summaryMethod"] == "extractive"
                && ["request", "summary"].into_iter().all(|key| {
                    scene[key].as_str().is_some_and(|excerpt| {
                        !excerpt.is_empty() && replayed_history.contains(excerpt)
                    })
                }))
        });
        let prefix = RECALL_HEADER;
        let suffix = "</lumo-memory-data>\n";
        let overhead = tokens(prefix) + tokens(suffix);
        let available = settings.recall_budget.saturating_sub(overhead);
        // Reserve room for relevant experience even when many stable preferences exist.
        let fact_budget = if scenes.is_empty() {
            available
        } else {
            available * 2 / 3
        };
        let mut seen = HashSet::new();
        let mut output = String::new();
        let mut selected = vec![];
        let mut entries = vec![];
        let mut source_tokens = 0usize;
        for fact in facts {
            if !seen.insert(fact.id.clone()) {
                continue;
            }
            let row=serde_json::to_string(&json!({"id":fact.id,"type":fact.kind,"content":fact.content,"scope":if fact.scope.is_empty(){"用户偏好"}else{"当前项目"},"updatedAt":fact.updated_at})).map_err(err)?;
            if tokens(&output) + tokens(&row) + 1 > fact_budget {
                continue;
            }
            output.push_str(&row);
            output.push('\n');
            entries.push((fact.id.clone(), "fact"));
            selected.push(fact.id);
        }
        for mut scene in scenes {
            // Keep the status and source even when a smaller budget needs a shorter excerpt.
            let mut row = scene.to_string();
            if tokens(&output) + tokens(&row) + 1 > available {
                scene["summary"] = json!(scene["summary"]
                    .as_str()
                    .unwrap_or("")
                    .chars()
                    .take(100)
                    .collect::<String>());
                scene["request"] = json!(scene["request"]
                    .as_str()
                    .unwrap_or("")
                    .chars()
                    .take(60)
                    .collect::<String>());
                row = scene.to_string();
            }
            if tokens(&output) + tokens(&row) + 1 > available {
                continue;
            }
            output.push_str(&row);
            output.push('\n');
            let id = scene["id"].as_str().unwrap_or("").to_owned();
            if let Some(turn) = self.turn(id.trim_start_matches("turn:"))? {
                source_tokens += tokens(&turn.user_text) + tokens(&turn.assistant_text);
            }
            entries.push((id, "scene"));
        }
        for id in &selected {
            self.db
                .execute(
                    "UPDATE memory_facts SET uses=uses+1,last_used=?2 WHERE id=?1",
                    params![id, now()],
                )
                .map_err(err)?;
            let mut q=self.db.prepare("SELECT t.user_text,t.assistant_text FROM memory_evidence e JOIN memory_turns t ON t.id=e.turn_id WHERE e.fact_id=?1 LIMIT 5").map_err(err)?;
            for row in q
                .query_map([id], |r| {
                    Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
                })
                .map_err(err)?
            {
                let (a, b) = row.map_err(err)?;
                source_tokens += tokens(&a) + tokens(&b);
            }
        }
        let context = if output.is_empty() {
            String::new()
        } else {
            format!("{prefix}{output}{suffix}")
        };
        self.db.execute("INSERT INTO memory_recall_log(run_id,at,facts,estimated_tokens,source_tokens) VALUES(?1,?2,?3,?4,?5)",params![run,now(),selected.len() as i64,tokens(&context) as i64,source_tokens as i64]).map_err(err)?;
        let recall_id = self.db.last_insert_rowid();
        for (id, kind) in entries {
            self.db
                .execute(
                    "INSERT INTO memory_recall_entries VALUES(?1,?2,?3)",
                    params![recall_id, id, kind],
                )
                .map_err(err)?;
        }
        self.db.execute("DELETE FROM memory_recall_log WHERE id NOT IN(SELECT id FROM memory_recall_log ORDER BY id DESC LIMIT 1000)",[]).map_err(err)?;
        Ok(context)
    }

    pub fn backfill(&self, root: &Path) -> Result<usize, String> {
        if !crate::embeddings::ready(root) {
            return Err("请先在知识库中准备本地语义模型；记忆全文检索仍然可用".into());
        }
        let mut q=self.db.prepare("SELECT id,content FROM memory_facts WHERE state='active' AND id NOT IN(SELECT id FROM memory_vectors WHERE version=?1) LIMIT 100").map_err(err)?;
        let rows: Vec<(String, String)> = q
            .query_map([crate::embeddings::VERSION], |r| Ok((r.get(0)?, r.get(1)?)))
            .map_err(err)?
            .collect::<Result<_, _>>()
            .map_err(err)?;
        let mut count = 0;
        for (id, content) in rows {
            let vector = crate::embeddings::embed_passage(root, &content)?;
            self.db.execute("INSERT INTO memory_vectors(id,version,embedding) SELECT id,?2,?3 FROM memory_facts WHERE id=?1 AND content=?4 AND state='active' ON CONFLICT(id) DO UPDATE SET version=excluded.version,embedding=excluded.embedding",params![id,crate::embeddings::VERSION,crate::embeddings::encode(&vector),content]).map_err(err)?;
            count += 1;
        }
        Ok(count)
    }
}

/// Drop encoded single characters and generic task words, while preserving
/// English names such as zustand/zip that also start with z.
fn query_terms(query: &str, limit: usize) -> Vec<String> {
    const GENERIC: &str = "项目 检查 帮我 一下 目前 请你 进行 继续 如何 工作 任务 需要 实现 the this please project check continue";
    static STOP: std::sync::OnceLock<HashSet<String>> = std::sync::OnceLock::new();
    let stop = STOP.get_or_init(|| crate::search_terms::terms(GENERIC).into_iter().collect());
    let mut query = sanitize(query, 500);
    // Remove Chinese phrases before producing bigrams, including their boundaries.
    for phrase in GENERIC.split_whitespace().filter(|p| !p.is_ascii()) {
        query = query.replace(phrase, " ");
    }
    let singles: HashSet<_> = query
        .chars()
        .filter(|c| *c as u32 >= 0x2e80)
        .map(|c| format!("z{:x}", c as u32))
        .collect();
    let mut terms = crate::search_terms::terms(&query);
    terms.retain(|s| !singles.contains(s) && !stop.contains(s));
    terms.sort();
    terms.dedup();
    terms.truncate(limit);
    terms
}
