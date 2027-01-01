//! Ordinary queued turns run independently of WebView callbacks. A committed
//! launch intent is reconciled after restart, never blindly launched twice.
use crate::{
    git_change_watch::Watch,
    host_execution::{self, TurnResult},
    host_queue::{database, entry_query, event, now, valid, QueueEntry},
    host_store::{fingerprint, HostStore, StoredEvent},
    types::RunRequest,
};
use futures_util::{stream::FuturesUnordered, StreamExt};
use rusqlite::{params, OptionalExtension, Transaction, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    sync::Arc,
    time::{Duration, Instant},
};
#[cfg(feature = "desktop")]
use tauri::{AppHandle, Emitter, Manager, State};
use crate::worker_host::{Host, Services};
use tokio::sync::{Mutex, Notify};

/// Explicit immediate sends supplement the current task, including on resume.
pub(crate) fn guidance_prompt(text: &str, objective: &str) -> String {
    format!("[执行中补充引导]\n继续完成正在执行的原任务及尚未完成的验收项。以下补充是当前工作的引导和追加要求；除非用户明确取消、替换目标或要求只做某项，不得将原任务缩减为只处理最新消息。有冲突时按用户明确的新要求调整，保留已完成的修改，已完成且验证通过的事项不要重复执行；根据实际进展完成剩余内容并报告整体进展。\n\n原任务：\n{objective}\n\n用户补充：\n{text}")
}

/// Manual renames and compacted title events live in the saved projection.
pub(crate) fn refresh_title_request(request: &mut RunRequest, snapshot: &Value) {
    if request.request_title == Some(true)
        && snapshot["sessions"].as_array().is_some_and(|sessions| {
            sessions.iter().any(|s| {
                s["id"] == request.session_id
                    && (s["renamed"] == true || s["titleStatus"] == "generated" || s["scheduleId"].is_string())
            })
        })
    {
        request.request_title = None;
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreparedTurn {
    pub request: RunRequest,
    pub assistant: Value,
    /// Prompt containing only this user's command, used after native resume.
    pub resume_prompt: String,
    #[serde(default)]
    pub context_runs: Vec<String>,
    #[serde(default)]
    pub predecessor: Option<String>,
    #[serde(default)]
    pub allow_failure: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub immediate: bool,
    /// Imported renderer-owned queues never run without explicit confirmation.
    #[serde(default)]
    pub require_confirmation: bool,
    #[serde(default)]
    pub replay: bool,
}
impl PreparedTurn {
    pub(crate) fn validate(&self, session: &str) -> Result<(), String> {
        crate::engine::validate_request(&self.request)?;
        valid(&self.request.run_id, "运行标识")?;
        let id = self.assistant["id"]
            .as_str()
            .ok_or("队列缺少助手消息标识")?;
        valid(id, "助手消息标识")?;
        if self.request.session_id != session
            || self.request.goal.is_some()
            || self.assistant["role"] != "assistant"
            || self.assistant["runId"] != self.request.run_id
            || self.assistant["nativeKey"].as_str().is_none()
            || self.predecessor.as_deref() == Some(&self.request.run_id)
            || serde_json::to_vec(self).map_err(database)?.len() > 4 * 1024 * 1024
        {
            return Err("队列执行配置无效".into());
        }
        if let Some(reference) = &self.request.logical_turn {
            if reference.assistant_message_id != id
                || self.assistant["nativeKey"] != reference.native_key
                || !["queue", "single"].contains(&reference.kind.as_str())
            {
                return Err("队列的会话消息边界与执行配置不一致".into());
            }
        }
        if let Some(id) = &self.predecessor {
            valid(id, "前序运行标识")?;
        }
        Ok(())
    }
    pub(crate) fn identity(&self) -> String {
        let r = &self.request;
        fingerprint(
            &json!({"agent":r.agent,"profile":r.profile,"cwd":r.cwd,"additionalDirectories":r.additional_directories,"permission":r.permission_mode,"model":r.native_model,"effort":r.reasoning_effort,"mcp":r.mcp_servers,"knowledge":r.knowledge_paths,"instructions":r.instructions,"nativeKey":self.assistant["nativeKey"]}),
        )
    }
}

pub(crate) fn set_pending_permission_on(
    tx: &Transaction<'_>,
    session: &Value,
    mode: crate::types::PermissionMode,
) -> Result<(), String> {
    let mut query = tx.prepare(
        "SELECT j.message_id,j.document FROM host_queue_jobs j JOIN host_queue q USING(message_id)
         WHERE q.session_id=?1 AND q.status='queued' AND j.state='pending'
         AND COALESCE(json_extract(j.document,'$.request.permissionMode'),'auto')!=?2",
    ).map_err(database)?;
    let jobs = query.query_map(params![session["id"].as_str(), mode.as_str()], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
    }).map_err(database)?;
    for job in jobs {
        let (id, document) = job.map_err(database)?;
        let mut spec: PreparedTurn = serde_json::from_str(&document).map_err(database)?;
        spec.request.permission_mode = mode;
        crate::host_preparation::reset_pending_resume(&mut spec.request, &spec.assistant, session);
        // The old native key must not map to a turn with different permissions.
        let key = format!("queue-permission/{}/{}", mode.as_str(), spec.request.run_id);
        spec.assistant["nativeKey"] = json!(key);
        if let Some(reference) = spec.request.logical_turn.as_mut() {
            reference.native_key = key;
        }
        tx.execute(
            "UPDATE host_queue_jobs SET document=?2 WHERE message_id=?1",
            params![id, serde_json::to_string(&spec).map_err(database)?],
        ).map_err(database)?;
    }
    Ok(())
}

#[derive(Clone)]
struct Job {
    entry: QueueEntry,
    spec: PreparedTurn,
    run: Option<String>,
    baseline: Option<Value>,
}
fn job(tx: &Transaction<'_>, id: &str) -> Result<Job, String> {
    let entry = entry_query(tx, id)?.ok_or("队列消息不存在")?;
    let (raw, run, baseline): (String, Option<String>, Option<String>) = tx
        .query_row(
            "SELECT document,run_id,baseline FROM host_queue_jobs WHERE message_id=?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .map_err(database)?;
    Ok(Job {
        entry,
        spec: serde_json::from_str(&raw).map_err(database)?,
        run,
        baseline: baseline
            .map(|v| serde_json::from_str(&v).map_err(database))
            .transpose()?,
    })
}
fn receipt(
    tx: &Transaction<'_>,
    session: &str,
    kind: &str,
    data: Value,
) -> Result<Vec<StoredEvent>, String> {
    let id = format!("queue:{}", uuid::Uuid::new_v4());
    let time = now();
    tx.execute("INSERT INTO host_commands(command_id,session_id,kind,fingerprint,status,result,created_at,updated_at) VALUES(?1,?2,?3,?4,'succeeded',?5,?6,?6)",params![id,session,kind,fingerprint(&data),data.to_string(),time as i64]).map_err(database)?;
    Ok(vec![event(tx, &id, session, kind, data, time)?])
}
fn paused(tx: &Transaction<'_>, session: &str) -> Result<bool, String> {
    tx.query_row(
        "SELECT paused FROM host_queue_sessions WHERE session_id=?1",
        [session],
        |r| r.get(0),
    )
    .optional()
    .map(|v| v.unwrap_or(false))
    .map_err(database)
}
fn pause(tx: &Transaction<'_>, session: &str, reason: &str) -> Result<(), String> {
    tx.execute("INSERT INTO host_queue_sessions(session_id,paused,reason) VALUES(?1,1,?2) ON CONFLICT(session_id) DO UPDATE SET paused=1,reason=excluded.reason",params![session,reason]).map_err(database)?;
    Ok(())
}
/// Read only after the CLI receipt is terminal. It is written with the done
/// event, so a completed result cannot race an unpublished last text delta.
fn result(store: &HostStore, run: &str) -> Result<Option<TurnResult>, String> {
    store.execution_result(run)
}
enum Step {
    Idle,
    Wait,
    WaitUntil(u64),
    Paused(Vec<StoredEvent>),
    Removed(Vec<StoredEvent>),
    Launch(Job, Vec<StoredEvent>),
    ValidatePlugin,
}
fn claim_candidate(db: &rusqlite::Connection, session: &str) -> Result<Result<String, Step>, String> {
    let (paused, own_active, agent_active): (bool, bool, bool) = db.query_row(
        "SELECT COALESCE((SELECT paused FROM host_queue_sessions WHERE session_id=?1),0),
            EXISTS(SELECT 1 FROM host_queue q JOIN host_queue_jobs j ON j.message_id=q.message_id WHERE q.session_id=?1 AND j.state='running'),
            EXISTS(SELECT 1 FROM host_commands WHERE session_id=?1 AND kind='agent.run' AND status IN ('accepted','running'))",
        [session], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    ).map_err(database)?;
    if own_active {
        return Ok(Err(Step::Wait));
    }
    if paused {
        return Ok(Err(Step::Paused(vec![])));
    }
    if agent_active {
        return Ok(Err(Step::Wait));
    }
    let id:Option<String>=db.query_row("SELECT q.message_id FROM host_queue q JOIN host_queue_jobs j ON j.message_id=q.message_id WHERE q.session_id=?1 AND q.status='queued' AND j.state='pending' AND NOT EXISTS (
            SELECT 1 FROM host_queue earlier LEFT JOIN host_queue_jobs job ON job.message_id=earlier.message_id
            WHERE earlier.session_id=q.session_id AND earlier.status='queued'
            AND earlier.position<q.position AND job.message_id IS NULL
            AND json_extract(earlier.message,'$.queuePreparation') IS NOT NULL
            AND j.priority=0
        ) ORDER BY j.priority DESC,q.position LIMIT 1",[session],|r|r.get(0)).optional().map_err(database)?;
    let Some(id) = id else { return Ok(Err(Step::Idle)) };
    let lease: i64 = db
        .query_row(
            "SELECT lease_until FROM host_queue_jobs WHERE message_id=?1",
            [&id],
            |r| r.get(0),
        )
        .map_err(database)?;
    if lease > now() as i64 {
        return Ok(Err(Step::WaitUntil(lease as u64)));
    }
    Ok(Ok(id))
}
#[cfg(test)]
fn claim_next(store: &HostStore, session: &str) -> Result<Step, String> {
    claim_next_for_workspace(store, session, Some(std::path::Path::new("")))
}

fn claim_next_for_workspace(
    store: &HostStore,
    session: &str,
    workspace_file: Option<&std::path::Path>,
) -> Result<Step, String> {
    let mut db = store.connection()?;
    // Checking an active or idle queue only needs WAL reads. Recheck readiness
    // inside the write transaction to serialize actual claims.
    {
        let read = db.transaction().map_err(database)?;
        if let Err(step) = claim_candidate(&read, session)? {
            return Ok(step);
        }
        if !crate::task_inbox::automation::can_claim_on(&read, session)? {
            return Ok(Step::Wait);
        }
    }
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate).map_err(database)?;
    let id = match claim_candidate(&tx, session)? {
        Ok(id) => id,
        Err(step) => return Ok(step),
    };
    if !crate::task_inbox::automation::can_claim_on(&tx, session)? { return Ok(Step::Wait); }
    let mut next = job(&tx, &id)?;
    let push = &next.entry.message["pluginPush"];
    let revoked = if push["mode"] == "wake" {
        let Some(file) = workspace_file else { return Ok(Step::ValidatePlugin); };
        match push["pluginId"].as_str() {
            Some(plugin) => !crate::task_inbox::concierge::plugin_push::wake_allowed(file, plugin)?,
            _ => true,
        }
    } else {
        false
    };
    let revoked = revoked || crate::task_inbox::concierge::runtime::closed_run(&tx, &next.spec.request.run_id)?.is_some();
    if revoked {
        let (_, records) = crate::host_queue::mutate_on(
            &tx,
            &format!("queue:discard:{}", fingerprint(&json!([session, id]))),
            session,
            crate::host_queue::Mutation::Remove { message_id: id, revision: next.entry.revision },
        )?;
        tx.commit().map_err(database)?;
        return Ok(Step::Removed(records));
    }
    let team_table: bool = tx
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='host_teams')",
            [],
            |r| r.get(0),
        )
        .map_err(database)?;
    if team_table {
        let owns:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM host_teams WHERE session_id=?1 AND (json_array_length(document,'$.active')>0 OR (json_extract(document,'$.spec.team.status')='active' AND json_extract(document,'$.cleared')=0)))",[session],|r|r.get(0)).map_err(database)?;
        if owns {
            return Ok(Step::Wait);
        }
    }
    // Goals/loops own their continuation; normal queued work waits behind it.
    let execution_table:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='host_executions')",[],|r|r.get(0)).map_err(database)?;
    if execution_table {
        let active:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM host_executions WHERE session_id=?1 AND json_extract(document,'$.spec.execution.status')='active' AND COALESCE(json_extract(document,'$.cleared'),0)=0)",[session],|r|r.get(0)).map_err(database)?;
        if active {
            return Ok(Step::Wait);
        }
    }
    // Outcomes already included in the prepared transcript must never replace
    // a newer native thread/context. Compare unseen queue dispatches with the
    // external predecessor's terminal event before selecting a continuation.
    let context_runs: HashSet<_> = next.spec.context_runs.iter().map(String::as_str).collect();
    let mut latest = None;
    let mut predecessor_sequence = 0;
    // Ordinary work may finish after admission (for example while a queue is
    // paused). Discover it from host receipts rather than only the stale
    // renderer-supplied predecessor. Queue outcomes are compared below.
    let external_runs = if next.spec.replay {
        vec![]
    } else {
        let mut query = tx.prepare("SELECT c.command_id,(SELECT MAX(e.sequence) FROM host_events e WHERE e.command_id=c.command_id) AS sequence FROM host_commands c WHERE c.session_id=?1 AND c.kind='agent.run' AND c.status NOT IN ('accepted','running') AND NOT EXISTS(SELECT 1 FROM host_queue_jobs j WHERE j.run_id=c.command_id) AND sequence IS NOT NULL ORDER BY sequence").map_err(database)?;
        let rows = query
            .query_map([session], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))
            })
            .map_err(database)?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(database)?
            .into_iter()
            .filter(|(id, _)| !context_runs.contains(id.as_str()))
            .collect::<Vec<_>>()
    };
    if let Some(run) =
        next.spec.predecessor.as_deref().filter(|id| {
            !next.spec.replay && !context_runs.contains(id)
        })
    {
        let predecessor: Option<(String, String)> = tx.query_row(
            "SELECT session_id,kind FROM host_commands WHERE command_id=?1", [run],
            |r| Ok((r.get(0)?, r.get(1)?))).optional().map_err(database)?;
        if predecessor
            .as_ref()
            .is_some_and(|(owner, kind)| owner != session || kind != "agent.run")
        {
            return Err("前序运行不属于当前会话任务，未继续执行".into());
        }
        if predecessor.is_none() {
            let due = next.entry.created_at.saturating_add(30_000);
            if now() >= due {
                let reason = "前序任务未登记，队列已暂停；请检查会话后点击继续";
                pause(&tx, session, reason)?;
                let records = receipt(&tx, session, "queue.paused", json!({"reason":reason}))?;
                tx.commit().map_err(database)?;
                return Ok(Step::Paused(records));
            }
            return Ok(Step::WaitUntil(due));
        }
        let Some(outcome) = HostStore::execution_result_in(&tx, run)? else {
            return Ok(Step::Wait);
        };
        predecessor_sequence = tx
            .query_row(
                "SELECT COALESCE(MAX(sequence),0) FROM host_events WHERE command_id=?1",
                [run],
                |r| r.get::<_, i64>(0),
            )
            .map_err(database)?;
        latest = Some((false, outcome));
    }
    if let Some((run, sequence)) = external_runs
        .last()
        .filter(|(_, sequence)| *sequence > predecessor_sequence)
    {
        if let Some(outcome) = HostStore::execution_result_in(&tx, run)? {
            predecessor_sequence = *sequence;
            latest = Some((false, outcome));
        }
    }
    let prior = if next.spec.replay {
        None
    } else {
        let mut q=tx.prepare("SELECT j.document,j.outcome,j.run_id,j.dispatch_sequence FROM host_queue_jobs j JOIN host_queue q ON q.message_id=j.message_id WHERE q.session_id=?1 AND j.outcome IS NOT NULL AND j.dispatch_sequence>0 ORDER BY j.dispatch_sequence DESC").map_err(database)?;
        let rows = q
            .query_map([session], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, Option<String>>(2)?,
                    r.get::<_, i64>(3)?,
                ))
            })
            .map_err(database)?;
        let mut prior = None;
        for row in rows {
            let (raw, outcome, run, sequence) = row.map_err(database)?;
            if sequence <= predecessor_sequence {
                break;
            }
            if run
                .as_ref()
                .is_some_and(|id| context_runs.contains(id.as_str()))
            {
                continue;
            }
            prior = Some((raw, outcome));
            break;
        }
        prior
    };
    if let Some((raw, outcome)) = prior {
        let spec: PreparedTurn = serde_json::from_str(&raw).map_err(database)?;
        latest = Some((
            spec.identity() == next.spec.identity(),
            serde_json::from_str::<TurnResult>(&outcome).map_err(database)?,
        ));
    }
    if let Some((same_identity, outcome)) = latest {
        if outcome.status != "succeeded" && !next.spec.allow_failure {
            pause(&tx, session, "前序任务未成功，待执行任务已保留，请手动继续")?;
            let records = receipt(
                &tx,
                session,
                "queue.paused",
                json!({"reason":"前序任务未成功，待执行任务已保留，请手动继续"}),
            )?;
            tx.commit().map_err(database)?;
            // The durable pause event is picked up by replay even if no view exists.
            return Ok(Step::Paused(records));
        }
        let bounded_context = next.spec.assistant["lumoContext"] == true;
        if !bounded_context && same_identity && outcome.thread.is_some() {
            next.spec.request.resume_id = outcome.thread;
            next.spec.request.prompt = next.spec.resume_prompt.clone();
        } else if !bounded_context {
            next.spec.request.resume_id = None;
            let summaries = {
                let mut q=tx.prepare("SELECT j.run_id,j.outcome,q.message,j.document FROM host_queue_jobs j JOIN host_queue q ON q.message_id=j.message_id WHERE q.session_id=?1 AND j.outcome IS NOT NULL ORDER BY j.dispatch_sequence").map_err(database)?;
                let values = q
                    .query_map([session], |r| {
                        Ok((
                            r.get::<_, Option<String>>(0)?,
                            r.get::<_, String>(1)?,
                            r.get::<_, String>(2)?,
                            r.get::<_, String>(3)?,
                        ))
                    })
                    .map_err(database)?
                    .collect::<Result<Vec<_>, _>>()
                    .map_err(database)?;
                let mut texts = vec![];
                let mut included = HashSet::new();
                for (run, raw, message, document) in values {
                    if run
                        .as_ref()
                        .is_some_and(|id| context_runs.contains(id.as_str()))
                    {
                        continue;
                    }
                    let result: TurnResult = serde_json::from_str(&raw).map_err(database)?;
                    let prior: PreparedTurn = serde_json::from_str(&document).map_err(database)?;
                    let message: Value = serde_json::from_str(&message).map_err(database)?;
                    let prompt = if prior.resume_prompt.is_empty() {
                        message["blocks"]
                            .as_array()
                            .into_iter()
                            .flatten()
                            .filter_map(|b| b["text"].as_str())
                            .collect::<Vec<_>>()
                            .join("\n")
                    } else {
                        prior.resume_prompt
                    };
                    texts.push(format!(
                        "用户要求：\n{prompt}\n\n执行结果（{}）：\n{}",
                        result.status, result.text
                    ));
                    if let Some(run) = run {
                        included.insert(run);
                    }
                }
                let mut ordinary: Vec<&str> =
                    external_runs.iter().map(|(run, _)| run.as_str()).collect();
                if let Some(run) = next.spec.predecessor.as_deref() {
                    ordinary.push(run);
                }
                for run in ordinary {
                    if !included.insert(run.to_owned())
                        || context_runs.contains(run)
                    {
                        continue;
                    }
                    if let Some(outcome) = HostStore::execution_result_in(&tx, run)? {
                        if let Some(prompt) =
                            crate::checkpoints::context::continuation_prompt(&tx, run, session)?
                        {
                            texts.push(format!("前序任务实际输入（可能包含已有历史）：\n{prompt}\n\n执行结果（{}）：\n{}",outcome.status,outcome.text));
                        } else if !outcome.text.is_empty() {
                            texts.push(format!(
                                "前序任务执行结果（旧任务未保存输入）：\n{}",
                                outcome.text
                            ));
                        }
                    }
                }
                texts.join("\n\n")
            };
            next.spec.request.prompt = format!(
                "前序任务最新结果（历史背景）：\n{}\n\n当前待执行请求（以此为准）：\n{}",
                tail(&summaries, 32000),
                next.spec.request.prompt
            );
        }
    } else {
        crate::remote_tasks::local_acp::prepare_replay(&tx, &mut next.spec)?;
    }
    // A title can commit after preparation but before the renderer saves it.
    if next.spec.request.request_title == Some(true)
        && tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM host_events WHERE session_id=?1 AND kind='agent.session_title')",
            [session],
            |row| row.get::<_, bool>(0),
        ).map_err(database)?
    {
        next.spec.request.request_title = None;
    }
    next.entry.status = "running".into();
    next.entry.revision += 1;
    next.entry.updated_at = now();
    next.run = Some(next.spec.request.run_id.clone());
    next.spec.assistant["time"] = json!(now());
    crate::checkpoints::turns::rebind(
        &mut next.spec.request,
        &next.spec.assistant,
        Some(&next.entry.message),
    )?;
    if next.spec.replay {
        next.spec.assistant["retryOf"] = json!(next.entry.message_id);
    }
    tx.execute(
        "UPDATE host_queue SET status='running',revision=?2,updated_at=?3 WHERE message_id=?1",
        params![id, next.entry.revision as i64, next.entry.updated_at as i64],
    )
    .map_err(database)?;
    let records = receipt(
        &tx,
        session,
        "queue.turn",
        json!({"entry":next.entry,"message":next.spec.assistant}),
    )?;
    tx.execute("UPDATE host_queue_jobs SET state='running',run_id=?2,document=?3,dispatch_sequence=?4,lease_until=0,lease_owner=NULL WHERE message_id=?1",params![id,next.run,serde_json::to_string(&next.spec).map_err(database)?,records[0].sequence as i64]).map_err(database)?;
    tx.commit().map_err(database)?;
    Ok(Step::Launch(next, records))
}
fn finish(store: &HostStore, id: &str, outcome: TurnResult) -> Result<Vec<StoredEvent>, String> {
    let mut db = store.connection()?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(database)?;
    let Some(entry) = entry_query(&tx, id)? else {
        return Ok(vec![]);
    };
    if entry.status != "running" {
        return Ok(vec![]);
    }
    let mut value = job(&tx, id)?;
    value.entry.revision += 1;
    value.entry.updated_at = now();
    value.entry.status = match outcome.status.as_str() {
        "succeeded" => "completed",
        "cancelled" => "cancelled",
        "interrupted" => "interrupted",
        _ => "error",
    }
    .into();
    tx.execute(
        "UPDATE host_queue SET status=?2,revision=?3,updated_at=?4 WHERE message_id=?1",
        params![
            id,
            value.entry.status,
            value.entry.revision as i64,
            value.entry.updated_at as i64
        ],
    )
    .map_err(database)?;
    tx.execute(
        "UPDATE host_queue_jobs SET state=?2,outcome=?3 WHERE message_id=?1",
        params![
            id,
            value.entry.status,
            serde_json::to_string(&outcome).map_err(database)?
        ],
    )
    .map_err(database)?;
    let mut records = receipt(
        &tx,
        &value.entry.session_id,
        "queue.finished",
        json!({"entry":value.entry,"runId":value.run,"status":value.entry.status}),
    )?;
    if let Some(run) = &value.run {
        crate::task_inbox::concierge::runtime::record_child_result_on(&tx, run)?;
    }
    let urgent:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM host_queue q JOIN host_queue_jobs j ON j.message_id=q.message_id WHERE q.session_id=?1 AND q.status='queued' AND j.priority>0)",[&value.entry.session_id],|r|r.get(0)).map_err(database)?;
    if outcome.status != "succeeded" && !urgent {
        let reason = "任务未完成，后续队列已暂停；可以检查结果后继续";
        pause(&tx, &value.entry.session_id, reason)?;
        records.extend(receipt(
            &tx,
            &value.entry.session_id,
            "queue.paused",
            json!({"reason":reason}),
        )?);
    }
    tx.commit().map_err(database)?;
    Ok(records)
}
fn running(store: &HostStore, session: Option<&str>) -> Result<Vec<Job>, String> {
    let mut db = store.connection()?;
    let tx = db.transaction().map_err(database)?;
    let ids = {
        let mut q=tx.prepare("SELECT q.message_id FROM host_queue q JOIN host_queue_jobs j ON j.message_id=q.message_id WHERE j.state='running' AND (?1 IS NULL OR q.session_id=?1)").map_err(database)?;
        let rows = q
            .query_map([session], |r| r.get::<_, String>(0))
            .map_err(database)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(database)?;
        rows
    };
    ids.into_iter().map(|id| job(&tx, &id)).collect()
}
/// Pausing dispatch does not revoke an unrelated ordinary turn. Only a queued
/// immediate send may interrupt it; a paused queue can stop its own claimed run.
fn interruption_runs(store: &HostStore, session: &str) -> Result<Vec<String>, String> {
    let db = store.connection()?;
    let mut query = db.prepare(
        "WITH flags AS (
            SELECT COALESCE((SELECT paused FROM host_queue_sessions WHERE session_id=?1),0) AS paused,
                EXISTS(SELECT 1 FROM host_queue q JOIN host_queue_jobs j USING(message_id)
                    WHERE q.session_id=?1 AND q.status='queued' AND j.priority>0) AS urgent
        )
        SELECT command_id FROM host_commands,flags
            WHERE session_id=?1 AND kind='agent.run' AND status IN ('accepted','running')
                AND flags.urgent AND NOT flags.paused
        UNION
        SELECT j.run_id FROM host_queue q JOIN host_queue_jobs j USING(message_id),flags
            WHERE q.session_id=?1 AND j.state='running' AND j.run_id IS NOT NULL
                AND (flags.paused OR flags.urgent)",
    ).map_err(database)?;
    let runs = query.query_map([session], |row| row.get(0)).map_err(database)?
        .collect::<Result<Vec<_>, _>>().map_err(database)?;
    Ok(runs)
}
pub fn recover(store: &HostStore) -> Result<(), String> {
    for value in running(store, None)? {
        let outcome = match value.run.as_deref() {
            Some(run) => result(store, run)?,
            None => None,
        }
        .unwrap_or(TurnResult {
            status: "interrupted".into(),
            thread: None,
            goal: None,
            text: String::new(),
        });
        finish(store, &value.entry.message_id, outcome)?;
    }
    // Editing leases are transient UI ownership; a process restart releases them.
    store
        .connection()?
        .execute(
            "UPDATE host_queue_jobs SET lease_until=0,lease_owner=NULL",
            [],
        )
        .map_err(database)?;
    Ok(())
}
fn sessions(store: &HostStore) -> Result<Vec<String>, String> {
    let db = store.connection()?;
    let mut q=db.prepare("SELECT DISTINCT q.session_id FROM host_queue q JOIN host_queue_jobs j ON j.message_id=q.message_id WHERE q.status IN ('queued','running')").map_err(database)?;
    let values = q
        .query_map([], |r| r.get(0))
        .map_err(database)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(database);
    values
}
fn needs_worker(store: &HostStore, session: &str) -> Result<bool, String> {
    store.connection()?.query_row("SELECT COALESCE((SELECT paused FROM host_queue_sessions WHERE session_id=?1),0)=0 AND EXISTS(SELECT 1 FROM host_queue q JOIN host_queue_jobs j ON q.message_id=j.message_id WHERE q.session_id=?1 AND (q.status='running' OR (q.status='queued' AND NOT EXISTS (
        SELECT 1 FROM host_queue earlier LEFT JOIN host_queue_jobs job ON job.message_id=earlier.message_id
        WHERE earlier.session_id=q.session_id AND earlier.status='queued' AND earlier.position<q.position
        AND job.message_id IS NULL AND json_extract(earlier.message,'$.queuePreparation') IS NOT NULL
        AND j.priority=0
    ))))",[session],|r|r.get(0)).map_err(database)
}
fn tail(value: &str, max: usize) -> String {
    value
        .chars()
        .rev()
        .take(max)
        .collect::<String>()
        .chars()
        .rev()
        .collect()
}
#[derive(Default)]
pub struct Runtime {
    workers: Mutex<HashSet<String>>,
    pub changed: Notify,
}
// Retry reads and rolled-back transactions, never an already committed CLI launch.
fn storage_busy(error: &str) -> bool {
    error.contains("database is locked") || error.contains("database is busy")
        || error.contains("database table is locked") || error.contains("database schema is locked")
}
fn retry_storage<T>(mut action: impl FnMut() -> Result<T, String>) -> Result<T, String> {
    match action() {
        Err(error) if storage_busy(&error) => {
            std::thread::sleep(Duration::from_millis(120));
            action()
        }
        result => result,
    }
}
fn worker_failure(error: &str) -> Value {
    let (stage, source) = error.split_once('|').unwrap_or(("scheduler", error));
    let stage = match stage {
        "interrupt" | "cancelled" | "running" | "result" | "finish" | "claim" | "baseline" | "launch" | "after_launch" => stage,
        _ => "scheduler",
    };
    // Public events contain only an allowlisted diagnosis, never arbitrary
    // errors which could include prompts, paths or provider credentials.
    let (code, detail) = if storage_busy(source) {
        ("storage_busy", "本地任务存储持续被占用")
    } else if source.contains("完整性") || source.contains("前序任务输入不属于") {
        ("context_integrity", "前序任务上下文校验未通过")
    } else if source.contains("轮次") || source.contains("当前用户消息") || source.contains("前序运行不属于") {
        ("message_boundary", "任务与会话消息的关联未通过校验")
    } else if source.contains("存储") {
        ("storage", "本地任务记录读写失败")
    } else {
        ("scheduler", "本地队列调度未完成")
    };
    json!({"code":code,"stage":stage,"reason":format!("{detail}。任务已暂停并保留，请检查结果后继续；如再次出现，请导出诊断日志（{stage}/{code}）。")})
}
fn fail_worker(store: &HostStore, session: &str, error: &str) -> Result<Vec<StoredEvent>, String> {
    let mut records = vec![];
    for value in running(store, Some(session))? {
        records.extend(finish(
            store,
            &value.entry.message_id,
            TurnResult {
                status: "interrupted".into(),
                text: String::new(),
                thread: None,
                goal: None,
            },
        )?);
    }
    let mut db = store.connection()?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(database)?;
    let diagnosis = worker_failure(error);
    let reason = diagnosis["reason"].as_str().unwrap();
    pause(&tx, session, reason)?;
    records.extend(receipt(
        &tx,
        session,
        "queue.paused",
        json!({"reason":reason,"diagnostic":diagnosis}),
    )?);
    tx.commit().map_err(database)?;
    Ok(records)
}
pub fn start(app: Host, session: String) {
    let runtime = app.queue();
    crate::worker_host::spawn(async move {
        if !runtime.workers.lock().await.insert(session.clone()) {
            runtime.changed.notify_waiters();
            return;
        }
        let started = Instant::now();
        let ended = drive(&app, &session).await;
        if let Err(error) = &ended {
            let diagnosis = worker_failure(error);
            app.diagnostics().outcome(
                &format!("queue_{}_{}", diagnosis["stage"].as_str().unwrap(), diagnosis["code"].as_str().unwrap()),
                started,
                false,
            );
            let failure = error.clone();
            let db = app.store();
            let key = session.clone();
            let runs = tokio::task::spawn_blocking(move || {
                retry_storage(|| running(&db, Some(&key)))
            }).await;
            let runs = match runs {
                Ok(Ok(jobs)) => jobs.into_iter().filter_map(|job| job.run).collect::<Vec<_>>(),
                _ => vec![],
            };
            for run in runs {
                let _ = app.stop(run).await;
            }
            let db = app.store();
            let key = session.clone();
            match tokio::task::spawn_blocking(move || retry_storage(|| fail_worker(&db, &key, &failure))).await {
                Ok(Ok(records)) => host_execution::publish(&app, records),
                _ => eprintln!("队列持久化失败，已停止当前会话执行；重启后将按中断任务恢复"),
            }
        }
        runtime.workers.lock().await.remove(&session);
        if ended.is_ok() {
            // Close the registration/worker-exit race without polling idle chats.
            let store = app.store();
            let key = session.clone();
            let pending =
                tokio::task::spawn_blocking(move || needs_worker(&store, &key)).await;
            if matches!(pending, Ok(Ok(true))) {
                start(app, session);
            }
        }
    });
}
pub fn start_all(app: Host) {
    let store = app.store();
    crate::worker_host::spawn(async move {
        if let Ok(Ok(values)) = tokio::task::spawn_blocking(move || sessions(&store)).await
        {
            for id in values {
                start(app.clone(), id);
            }
        }
    });
}
async fn drive(app: &Host, session: &str) -> Result<bool, String> {
    let store = app.store();
    let runtime = app.queue();
    let mut file_samples: HashMap<String, (Option<Watch>, Option<String>)> = HashMap::new();
    let mut claim_busy = false;
    loop {
        let changed = runtime.changed.notified();
        tokio::pin!(changed);
        changed.as_mut().enable();
        let db = store.clone();
        let key = session.to_owned();
        let interrupts = tokio::task::spawn_blocking(move || {
            retry_storage(|| interruption_runs(&db, &key)).map_err(|e| format!("interrupt|{e}"))
        }).await.map_err(database)??;
        // Repeat targeted stops while a claimed run is still registering its child.
        for run in interrupts {
            let _ = app.stop(run).await;
        }
        {
            let db = store.clone();
            let key = session.to_owned();
            let cancelled = tokio::task::spawn_blocking(move || retry_storage(|| {
                crate::host_authority::cancelled_runs(&db.connection()?, &key)
            }).map_err(|e| format!("cancelled|{e}")))
            .await
            .map_err(database)??;
            for run in cancelled {
                let _ = app.stop(run).await;
            }
        }
        let db = store.clone();
        let key = session.to_owned();
        let active = tokio::task::spawn_blocking(move || retry_storage(|| running(&db, Some(&key))).map_err(|e| format!("running|{e}")))
            .await
            .map_err(database)??;
        file_samples.retain(|id, _| active.iter().any(|value| value.entry.message_id == *id));
        let mut tracking = Vec::new();
        for value in active {
            let db = store.clone();
            let run = value.run.clone().ok_or("队列运行意图缺少标识")?;
            let outcome = tokio::task::spawn_blocking(move || retry_storage(|| result(&db, &run)).map_err(|e| format!("result|{e}")))
                .await
                .map_err(database)??;
            if let Some(outcome) = outcome {
                let finishing = Instant::now();
                capture_files(
                    app,
                    &store,
                    &value,
                    file_samples
                        .get(&value.entry.message_id)
                        .and_then(|v| v.1.as_deref()),
                    Instant::now(),
                )
                .await;
                file_samples.remove(&value.entry.message_id);
                let db = store.clone();
                let id = value.entry.message_id;
                let records =
                    tokio::task::spawn_blocking(move || retry_storage(|| finish(&db, &id, outcome.clone())).map_err(|e| format!("finish|{e}")))
                        .await
                        .map_err(database)??;
                host_execution::publish(app, records);
                app.diagnostics().phase("queue_finalize_turn", finishing);
            } else if value.baseline.is_some() {
                if let std::collections::hash_map::Entry::Vacant(slot) =
                    file_samples.entry(value.entry.message_id.clone())
                {
                    slot.insert((Watch::new(value.spec.request.cwd.clone()).await, None));
                }
                if file_samples[&value.entry.message_id].0.is_some() {
                    tracking.push(value);
                }
            }
        }
        let db = store.clone();
        let key = session.to_owned();
        // Share task capacity checks with launches that bypass the queue.
        let automation = app.task_automation();
        let admission = automation.gate.lock().await;
        let started = Instant::now();
        let next = tokio::task::spawn_blocking(move || {
            retry_storage(|| claim_next_for_workspace(&db, &key, None))
        })
            .await
            .map_err(database)?;
        let next = if matches!(next, Ok(Step::ValidatePlugin)) {
            // Only a plugin wake checks permissions in the workspace file.
            // It revalidates the current queue candidate after taking the lock.
            let save = app.save_mutex().lock_owned().await;
            let file = app.workspace_file();
            let db = store.clone();
            let key = session.to_owned();
            tokio::task::spawn_blocking(move || {
                let _save = save;
                retry_storage(|| claim_next_for_workspace(&db, &key, Some(&file)))
            }).await.map_err(database)?
        } else {
            next
        };
        drop(admission);
        let next = match next {
            Ok(step) => {
                claim_busy = false;
                step
            }
            Err(error) if storage_busy(&error) => {
                // No intent was committed. Leave the queue pending and try
                // again after the competing writer has had time to finish.
                if !claim_busy {
                    app.diagnostics()
                        .outcome("queue_claim_storage_busy_retry", Instant::now(), false);
                    claim_busy = true;
                }
                tokio::time::sleep(Duration::from_secs(1)).await;
                continue;
            }
            Err(error) => return Err(format!("claim|{error}")),
        };
        let due = match next {
            Step::ValidatePlugin => unreachable!("plugin claim already checked the workspace"),
            Step::Idle => return Ok(true),
            Step::Paused(records) => {
                host_execution::publish(app, records);
                return Ok(false);
            }
            Step::Removed(records) => {
                host_execution::publish(app, records);
                continue;
            }
            Step::Wait => None,
            Step::WaitUntil(due) => Some(due),
            Step::Launch(mut value, records) => {
                app.diagnostics().phase("queue_claim", started);
                host_execution::publish(app, records);
                let watch = Watch::new(value.spec.request.cwd.clone()).await;
                value.baseline = crate::git_change_baseline(value.spec.request.cwd.clone())
                    .await
                    .ok();
                if value.baseline.is_some() {
                    file_samples.insert(value.entry.message_id.clone(), (watch, None));
                }
                let db = store.clone();
                let id = value.entry.message_id.clone();
                let baseline = value.baseline.clone();
                tokio::task::spawn_blocking(move || retry_storage(|| {
                    db.connection()?
                        .execute(
                            "UPDATE host_queue_jobs SET baseline=?2 WHERE message_id=?1",
                            params![id, baseline.as_ref().map(|v| v.to_string())],
                        )
                        .map_err(database)
                }).map_err(|e| format!("baseline|{e}")))
                .await
                .map_err(database)??;
                let run = value.spec.request.run_id.clone();
                let launching = Instant::now();
                let result = app.run(value.spec.request).await;
                app.diagnostics().outcome("queue_launch_executor", launching, result.is_ok());
                result
                    // Admission can fail before run_agent creates a receipt.
                    // Release the queue intent and pause via fail_worker;
                    // otherwise this unlaunched turn occupies a slot forever.
                    .map_err(|error| format!("launch|{error}"))?;
                let db = store.clone();
                let key = session.to_owned();
                let stopped = tokio::task::spawn_blocking(move || retry_storage(|| {
                    let mut db = db.connection()?;
                    let tx = db.transaction().map_err(database)?;
                    paused(&tx, &key)
                }).map_err(|e| format!("after_launch|{e}")))
                .await
                .map_err(database)??;
                if stopped {
                    let _ = app.stop(run).await;
                } else {
                    crate::task_inbox::roles::match_after_launch(app, session, &run);
                }
                continue;
            }
        };
        let expiry = async {
            if let Some(due) = due {
                tokio::time::sleep(Duration::from_millis(due.saturating_sub(now()))).await;
            } else {
                std::future::pending::<()>().await;
            }
        };
        tokio::pin!(expiry);
        loop {
            tokio::select! {
                biased;
                _ = &mut changed => break,
                _ = &mut expiry => break,
                _ = async {
                    let mut watches: FuturesUnordered<_> = tracking.iter().filter_map(|run| {
                        let watch = file_samples.get(&run.entry.message_id)?.0.as_ref()?;
                        Some(watch.wait_due())
                    }).collect();
                    if watches.next().await.is_none() {
                        std::future::pending::<()>().await;
                    }
                } => {},
            }
            for run in &tracking {
                if let Some((Some(watch), digest)) = file_samples.get_mut(&run.entry.message_id) {
                    if let Some(since) = watch.take_due() {
                        *digest = capture_files(app, &store, run, digest.as_deref(), since).await;
                    }
                }
            }
        }
    }
}

async fn capture_files(
    app: &Host,
    store: &HostStore,
    value: &Job,
    previous: Option<&str>,
    since: Instant,
) -> Option<String> {
    let before = value.baseline.as_ref()?;
    let cwd = &value.spec.request.cwd;
    let after = crate::git_changes_since(cwd.clone(), since).await.ok()?;
    app.observed_git(cwd);
    let files = host_execution::file_delta(before, &after);
    let db = store.clone();
    let session = value.entry.session_id.clone();
    let data = json!({"runId":value.run,"files":files});
    let digest = fingerprint(&data);
    if previous == Some(digest.as_str()) {
        return Some(digest);
    }
    if let Ok(Ok(records)) = tokio::task::spawn_blocking(move || {
        let mut db = db.connection()?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate).map_err(database)?;
        let records = receipt(&tx, &session, "queue.files", data)?;
        tx.commit().map_err(database)?;
        Ok::<_, String>(records)
    })
    .await
    {
        host_execution::publish(app, records);
        return Some(digest);
    }
    None
}

fn control(
    store: &HostStore,
    command: &str,
    session: &str,
    action: &str,
    message_id: Option<&str>,
    revision: Option<u64>,
) -> Result<(Value, Vec<StoredEvent>), String> {
    control_prepared(store, command, session, action, message_id, revision, None)
}
fn control_prepared(
    store: &HostStore,
    command: &str,
    session: &str,
    action: &str,
    message_id: Option<&str>,
    revision: Option<u64>,
    prepared: Option<PreparedTurn>,
) -> Result<(Value, Vec<StoredEvent>), String> {
    valid(command, "队列命令标识")?;
    valid(session, "会话标识")?;
    if !["pause", "resume", "send", "retry"].contains(&action)
        || (action == "retry") != prepared.is_some()
    {
        return Err("队列操作无效".into());
    }
    if let Some(spec) = prepared.as_ref() {
        spec.validate(session)?;
    }
    let payload =
        json!({"action":action,"messageId":message_id,"revision":revision,"prepared":prepared});
    let hash = fingerprint(&payload);
    let mut db = store.connection()?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(database)?;
    let old: Option<(String, String, String, String)> = tx
        .query_row(
            "SELECT session_id,kind,fingerprint,result FROM host_commands WHERE command_id=?1",
            [command],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()
        .map_err(database)?;
    if let Some((owner, kind, prior, result)) = old {
        if owner != session || kind != "queue.control" || prior != hash {
            return Err("该命令 ID 已用于不同操作".into());
        }
        return Ok((serde_json::from_str(&result).map_err(database)?, vec![]));
    }
    let mut changed = None;
    if action == "pause" {
        if let Some(run) = message_id {
            let applies: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM host_queue WHERE session_id=?1 AND status='queued')
                  AND (EXISTS(SELECT 1 FROM host_commands WHERE session_id=?1 AND command_id=?2 AND kind='agent.run' AND status IN ('accepted','running'))
                    OR EXISTS(SELECT 1 FROM host_queue q JOIN host_queue_jobs j USING(message_id) WHERE q.session_id=?1 AND j.run_id=?2 AND j.state='running'))",
                params![session, run], |row| row.get(0),
            ).map_err(database)?;
            if !applies {
                return Ok((json!({"entry":null,"skipped":true}), vec![]));
            }
        }
        pause(&tx, session, "已停止当前任务，待执行任务已保留。")?;
    } else {
        let id = message_id.ok_or("请选择要执行的队列任务")?;
        let mut value = job(&tx, id)?;
        if value.entry.session_id != session {
            return Err("队列消息不属于当前会话".into());
        }
        if Some(value.entry.revision) != revision {
            return Err("队列消息已经更新，请刷新后操作".into());
        }
        if !["queued", "interrupted", "error", "cancelled"].contains(&value.entry.status.as_str()) {
            return Err("此队列任务无法重新执行".into());
        }
        if prepared.is_some() && value.entry.status == "queued" {
            return Err("待执行任务请使用编辑操作".into());
        }
        let lease: i64 = tx
            .query_row(
                "SELECT lease_until FROM host_queue_jobs WHERE message_id=?1",
                [id],
                |r| r.get(0),
            )
            .map_err(database)?;
        if lease > now() as i64 {
            return Err("任务正在编辑，请先保存或取消编辑".into());
        }
        if let Some(spec) = prepared {
            let used:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM host_commands WHERE command_id=?1) OR EXISTS(SELECT 1 FROM host_queue_jobs WHERE json_extract(document,'$.request.runId')=?1)",[&spec.request.run_id],|r|r.get(0)).map_err(database)?;
            if used {
                return Err("此运行标识已存在，请重新准备任务".into());
            }
            value.spec = spec;
            value.spec.replay = true;
        } else if value.entry.status != "queued" {
            value.spec.request.run_id = uuid::Uuid::new_v4().to_string();
            value.spec.assistant["id"] = json!(uuid::Uuid::new_v4().to_string());
            value.spec.assistant["runId"] = json!(value.spec.request.run_id);
        }
        if action == "send"
            && value.entry.message["pluginPush"].is_null()
            && !value.spec.resume_prompt.starts_with("[执行中补充引导]")
        {
            // This also covers a queued message promoted to immediate later.
            let prior: Option<String> = tx.query_row(
                "SELECT j.document FROM host_queue_jobs j JOIN host_queue q ON q.message_id=j.message_id WHERE q.session_id=?1 AND j.state='running' ORDER BY j.dispatch_sequence DESC LIMIT 1",
                [session], |r| r.get(0),
            ).optional().map_err(database)?;
            if let Some(prior) = prior {
                let prior: PreparedTurn = serde_json::from_str(&prior).map_err(database)?;
                let objective = if prior.resume_prompt.is_empty() { &prior.request.prompt } else { &prior.resume_prompt };
                value.spec.request.prompt = guidance_prompt(&value.spec.request.prompt, objective);
                value.spec.resume_prompt = guidance_prompt(&value.spec.resume_prompt, objective);
            }
        }
        value.spec.predecessor = None;
        crate::checkpoints::turns::rebind(
            &mut value.spec.request,
            &value.spec.assistant,
            Some(&value.entry.message),
        )?;
        value.spec.allow_failure = true;
        value.entry.status = "queued".into();
        value.entry.revision += 1;
        value.entry.updated_at = now();
        tx.execute(
            "UPDATE host_queue SET status='queued',revision=?2,updated_at=?3 WHERE message_id=?1",
            params![
                id,
                value.entry.revision as i64,
                value.entry.updated_at as i64
            ],
        )
        .map_err(database)?;
        tx.execute("UPDATE host_queue_jobs SET state='pending',run_id=NULL,document=?2,priority=?3,baseline=NULL,outcome=NULL,dispatch_sequence=0 WHERE message_id=?1",params![id,serde_json::to_string(&value.spec).map_err(database)?, i64::from(action == "send")]).map_err(database)?;
        tx.execute("INSERT INTO host_queue_sessions(session_id,paused) VALUES(?1,0) ON CONFLICT(session_id) DO UPDATE SET paused=0,reason=NULL",[session]).map_err(database)?;
        changed = Some(value.entry);
    }
    let data = json!({"entry":changed,"paused":action=="pause","reason":if action=="pause"{Some("已停止当前任务，待执行任务已保留。")}else{None}});
    tx.execute("INSERT INTO host_commands(command_id,session_id,kind,fingerprint,status,result,created_at,updated_at) VALUES(?1,?2,'queue.control',?3,'succeeded',?4,?5,?5)",params![command,session,hash,data.to_string(),now() as i64]).map_err(database)?;
    let mut records = vec![event(
        &tx,
        command,
        session,
        if action == "pause" {
            "queue.paused"
        } else {
            "queue.resumed"
        },
        data.clone(),
        now(),
    )?];
    if let Some(entry) = changed {
        records.push(event(
            &tx,
            command,
            session,
            "queue.updated",
            json!({"entry":entry}),
            now(),
        )?);
    }
    tx.commit().map_err(database)?;
    Ok((data, records))
}
#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn host_queue_control(
    app: AppHandle,
    state: State<'_, crate::Hub>,
    command_id: String,
    session_id: String,
    action: String,
    message_id: Option<String>,
    revision: Option<u64>,
) -> Result<Value, String> {
    let _ = state;
    queue_control(app, command_id, session_id, action, message_id, revision).await
}

pub async fn queue_control(
    app: Host,
    command_id: String,
    session_id: String,
    action: String,
    message_id: Option<String>,
    revision: Option<u64>,
) -> Result<Value, String> {
    let store = app.store();
    let key = session_id.clone();
    let operation = action.clone();
    let target = message_id.clone();
    let (value, events) = tokio::task::spawn_blocking(move || {
        control(
            &store,
            &command_id,
            &key,
            &operation,
            target.as_deref(),
            revision,
        )
    })
    .await
    .map_err(database)??;
    let fresh = !events.is_empty();
    host_execution::publish(&app, events);
    if fresh && action == "pause" {
        let runs = app
            .runs()
            .lock()
            .await
            .values()
            .filter(|p| p.request.session_id == session_id &&
                message_id.as_ref().is_none_or(|run| p.request.run_id == *run))
            .map(|p| p.request.run_id.clone())
            .collect::<Vec<_>>();
        for run in runs {
            let _ = app.stop(run).await;
        }
    }
    start(app, session_id);
    Ok(value)
}
#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn host_queue_retry(
    app: AppHandle,
    state: State<'_, crate::Hub>,
    command_id: String,
    session_id: String,
    message_id: String,
    revision: u64,
    spec: PreparedTurn,
) -> Result<Value, String> {
    let store = state.host.clone();
    let key = session_id.clone();
    let (value, records) = tokio::task::spawn_blocking(move || {
        control_prepared(
            &store,
            &command_id,
            &key,
            "retry",
            Some(&message_id),
            Some(revision),
            Some(spec),
        )
    })
    .await
    .map_err(database)??;
    host_execution::publish(&app, records);
    start(app, session_id);
    Ok(value)
}
fn lease(
    store: &HostStore,
    session: &str,
    id: &str,
    owner: &str,
    editing: bool,
) -> Result<(), String> {
    valid(owner, "编辑租约标识")?;
    let mut db = store.connection()?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(database)?;
    let value = job(&tx, id)?;
    if value.entry.session_id != session || value.entry.status != "queued" {
        return Err("任务已经执行或不属于当前会话".into());
    }
    let (previous, expiry): (Option<String>, i64) = tx
        .query_row(
            "SELECT lease_owner,lease_until FROM host_queue_jobs WHERE message_id=?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(database)?;
    if previous.as_deref() != Some(owner) && expiry > now() as i64 {
        return Err("其他窗口正在编辑此任务".into());
    }
    tx.execute(
        "UPDATE host_queue_jobs SET lease_owner=?2,lease_until=?3 WHERE message_id=?1",
        params![
            id,
            if editing { Some(owner) } else { None },
            if editing { now() + 120_000 } else { 0 } as i64
        ],
    )
    .map_err(database)?;
    tx.commit().map_err(database)
}
#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn host_queue_lease(
    app: AppHandle,
    state: State<'_, crate::Hub>,
    session_id: String,
    message_id: String,
    owner: String,
    editing: bool,
) -> Result<(), String> {
    let store = state.host.clone();
    let key = session_id.clone();
    tokio::task::spawn_blocking(move || lease(&store, &key, &message_id, &owner, editing))
        .await
        .map_err(database)??;
    start(app, session_id);
    Ok(())
}
#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn host_queue_snapshot(state: State<'_, crate::Hub>) -> Result<Value, String> {
    let store = state.host.clone();
    tokio::task::spawn_blocking(move||{
        let mut db=store.connection()?;let tx=db.transaction().map_err(database)?;
        let mut q=tx.prepare("SELECT message_id FROM host_queue ORDER BY position").map_err(database)?;
        let ids=q.query_map([],|r|r.get::<_,String>(0)).map_err(database)?.collect::<Result<Vec<_>,_>>().map_err(database)?;
        drop(q);let entries=ids.into_iter().map(|id|entry_query(&tx,&id)).collect::<Result<Vec<_>,_>>()?.into_iter().flatten().collect::<Vec<_>>();
        let mut q=tx.prepare("SELECT session_id,paused,reason FROM host_queue_sessions").map_err(database)?;
        let flags=q.query_map([],|r|Ok(json!({"sessionId":r.get::<_,String>(0)?,"paused":r.get::<_,bool>(1)?,"reason":r.get::<_,Option<String>>(2)?}))).map_err(database)?.collect::<Result<Vec<_>,_>>().map_err(database)?;
        let cursor:i64=tx.query_row("SELECT MAX(COALESCE((SELECT MAX(sequence) FROM host_events),0),(SELECT value FROM host_meta WHERE key='retained_after'))",[],|r|r.get(0)).map_err(database)?;
        Ok(json!({"entries":entries,"sessions":flags,"cursor":cursor}))
    }).await.map_err(database)?
}

#[cfg(test)]
#[path = "host_queue_runtime/tests/kimi_headless_tests.rs"]
mod kimi_headless_tests;

#[cfg(test)]
#[path = "host_queue_runtime/tests/local_acp_tests.rs"]
mod local_acp_tests;

#[cfg(all(test, feature = "desktop"))]
mod tests {
    use super::*;
    #[path = "task_admission_tests.rs"]
    mod task_admission_tests;
    use crate::host_queue::{list, mutate, read_edit_source, schema, Mutation};
    struct Fixture {
        root: std::path::PathBuf,
        store: HostStore,
    }
    impl Fixture {
        fn new() -> Self {
            let root =
                std::env::temp_dir().join(format!("lumo-queue-runtime-{}", uuid::Uuid::new_v4()));
            let store = HostStore::open(&root).unwrap();
            schema(&store).unwrap();
            Self { root, store }
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }
    fn spec(id: &str) -> PreparedTurn {
        serde_json::from_value(json!({"request":{"runId":format!("run-{id}"),"sessionId":"s","agent":{"id":"codex","name":"Codex","protocol":"codex","command":"codex","args":[]},"cwd":"/tmp","prompt":format!("history and {id}"),"mcpServers":[{"name":"fixture","env":{"TOKEN":"PRIVATE_MCP_SECRET"}}]},"assistant":{"id":format!("assistant-{id}"),"role":"assistant","runId":format!("run-{id}"),"nativeKey":"codex/default","blocks":[],"status":"thinking"},"resumePrompt":id})).unwrap()
    }
    fn add(s: &HostStore, id: &str, spec: PreparedTurn) -> QueueEntry {
        mutate(s,&format!("schedule-{id}"),"s",Mutation::Schedule{message:json!({"id":id,"role":"user","blocks":[{"id":"b","type":"text","text":id}]}),spec}).unwrap().0
    }
    fn claimed(store: &HostStore) -> Job {
        match claim_next(store, "s").unwrap() {
            Step::Launch(job, _) => job,
            _ => panic!("expected launch"),
        }
    }
    fn outcome(status: &str, text: &str) -> TurnResult {
        TurnResult {
            status: status.into(),
            text: text.into(),
            thread: Some("new-thread".into()),
            goal: None,
        }
    }
    #[test]
    fn changing_pending_permission_rebuilds_the_turn_without_the_old_native_thread() {
        let f = Fixture::new();
        let mut queued = spec("pending");
        queued.request.permission_mode = crate::types::PermissionMode::Full;
        queued.request.resume_id = Some("old-thread".into());
        queued.request.prompt = "latest request".into();
        add(&f.store, "pending", queued);
        let session = json!({"id":"s","messages":[{
            "id":"history","role":"user","name":"User",
            "blocks":[{"type":"text","text":"previous request"}]
        }]});
        let mut db = f.store.connection().unwrap();
        let tx = db.transaction().unwrap();
        set_pending_permission_on(&tx, &session, crate::types::PermissionMode::Ask).unwrap();
        tx.commit().unwrap();

        let launched = claimed(&f.store);
        assert_eq!(launched.spec.request.permission_mode, crate::types::PermissionMode::Ask);
        assert!(launched.spec.request.resume_id.is_none());
        assert!(launched.spec.request.prompt.contains("previous request"));
        assert!(launched.spec.request.prompt.ends_with("latest request"));
    }
    #[test]
    fn plugin_push_rechecks_persisted_authorization_and_keeps_the_queue_moving() {
        for (allow, enabled, permission) in [
            (true, true, true),
            (false, true, true),
            (true, false, true),
            (true, true, false),
        ] {
            let f = Fixture::new();
            let file = f.root.join("workspace.json");
            let snapshot = |allow, enabled, permission| json!({
                "lumoSettings":{"allowPluginWake":allow},
                "plugins":[{"id":"example.plugin","enabled":enabled,"manifest":{
                    "permissions":if permission { vec!["concierge.push"] } else { vec![] }
                }}]
            });
            crate::storage::save(&file, &snapshot(true, true, true)).unwrap();
            control(&f.store, "pause-empty", "s", "pause", None, None).unwrap();
            mutate(&f.store, "schedule-plugin", "s", Mutation::Schedule {
                message: json!({"id":"plugin","role":"user","blocks":[{"id":"body","type":"text","text":"检查构建结果"}],"pluginPush":{"mode":"wake","pluginId":"example.plugin"}}),
                spec: spec("plugin"),
            }).unwrap();
            assert!(matches!(claim_next_for_workspace(&f.store, "s", Some(&file)).unwrap(), Step::Paused(_)));
            let edited = mutate(&f.store, "edit-plugin", "s", Mutation::Edit {
                message_id: "plugin".into(),
                revision: 0,
                content_version: None,
                text: "修改来源内容".into(),
                spec: None,
            });
            assert!(edited.unwrap_err().contains("插件事件保留原始内容"));
            add(&f.store, "user-request", spec("user-request"));
            crate::storage::save(&file, &snapshot(allow, enabled, permission)).unwrap();
            control(&f.store, "resume-plugin", "s", "resume", Some("plugin"), Some(0)).unwrap();

            assert!(matches!(
                claim_next_for_workspace(&f.store, "s", None).unwrap(),
                Step::ValidatePlugin
            ));
            let result = claim_next_for_workspace(&f.store, "s", Some(&file)).unwrap();
            if allow && enabled && permission {
                assert!(matches!(result, Step::Launch(job, _) if job.entry.message_id == "plugin"));
            } else {
                assert!(matches!(result, Step::Removed(events) if events.iter().any(|e| e.kind == "queue.removed")));
                let result = claim_next_for_workspace(&f.store, "s", Some(&file)).unwrap();
                assert!(matches!(result, Step::Launch(job, _) if job.entry.message_id == "user-request"));
            }
        }
    }
    #[test]
    fn a_closed_concierge_receipt_does_not_pause_subsequent_user_work() {
        for state in ["completed", "stopped"] {
            let f = Fixture::new();
            let db = f.store.connection().unwrap();
            crate::task_inbox::concierge::runtime::schema(&db).unwrap();
            db.execute("INSERT INTO lumo_goals VALUES('old-goal','s',?1,1,'{}',0)", [state]).unwrap();
            db.execute("INSERT INTO lumo_runs(run_id,goal_id) VALUES('run-receipt','old-goal')", []).unwrap();
            add(&f.store, "receipt", spec("receipt"));
            add(&f.store, "user-request", spec("user-request"));

            let Step::Removed(events) = claim_next(&f.store, "s").unwrap() else {
                panic!("expected the closed goal's receipt to be removed");
            };
            assert!(events.iter().any(|event| event.kind == "queue.removed"));
            assert!(events.iter().all(|event| event.kind != "queue.paused"));
            assert_eq!(claimed(&f.store).spec.request.run_id, "run-user-request");
        }
    }
    #[test]
    fn immediate_admission_is_prioritized_in_the_enqueue_transaction() {
        let f = Fixture::new();
        add(&f.store, "first", spec("first"));
        let first = claimed(&f.store);
        add(&f.store, "waiting", spec("waiting"));
        let mut guide = spec("immediate");
        guide.immediate = true;
        guide.allow_failure = true;
        add(&f.store, "immediate", guide);
        finish(&f.store, &first.entry.message_id, outcome("interrupted", "partial work")).unwrap();
        assert_eq!(claimed(&f.store).entry.message_id, "immediate");
    }

    #[test]
    fn lumo_queue_neither_resumes_native_history_nor_reinjects_old_results() {
        let f=Fixture::new();
        let mut one=spec("one");
        one.assistant["nativeKey"]=json!("codex/default/lumo");
        one.assistant["lumoContext"]=json!(true);
        add(&f.store,"one",one);
        claimed(&f.store);
        finish(&f.store,"one",outcome("succeeded",&"OLD_HUGE_RESULT".repeat(5000))).unwrap();
        let mut two=spec("two");
        two.assistant["nativeKey"]=json!("codex/default/lumo");
        two.assistant["lumoContext"]=json!(true);
        two.request.prompt="BOUNDED_LUMO_CONTEXT".into();
        add(&f.store,"two",two);
        let second=claimed(&f.store);
        assert!(second.spec.request.resume_id.is_none());
        assert_eq!(second.spec.request.prompt,"BOUNDED_LUMO_CONTEXT");
    }

    #[test]
    fn ordinary_role_named_lumo_keeps_native_continuation() {
        let f=Fixture::new();
        let mut first=spec("one");
        first.assistant["nativeKey"]=json!("codex/default/lumo");
        add(&f.store,"one",first);
        claimed(&f.store);
        finish(&f.store,"one",outcome("succeeded","ordinary role output")).unwrap();
        let mut second=spec("two");
        second.assistant["nativeKey"]=json!("codex/default/lumo");
        add(&f.store,"two",second);
        let resumed=claimed(&f.store);
        assert_eq!(resumed.spec.request.resume_id.as_deref(),Some("new-thread"));
    }

    #[test]
    fn immediate_guidance_retains_original_work_across_native_resume() {
        let f = Fixture::new();
        let mut original = spec("one");
        original.resume_prompt = "修复页面切换并验证导航、安全区".into();
        add(&f.store, "one", original);
        claimed(&f.store);
        let next = add(&f.store, "two", spec("two"));
        control(&f.store, "guide", "s", "send", Some("two"), Some(next.revision)).unwrap();
        let updated = {
            let mut db = f.store.connection().unwrap();
            let tx = db.transaction().unwrap();
            job(&tx, "two").unwrap()
        };
        for prompt in [&updated.spec.request.prompt, &updated.spec.resume_prompt] {
            assert!(prompt.contains("修复页面切换并验证导航、安全区"));
            assert!(prompt.contains("不得将原任务缩减为只处理最新消息"));
            assert!(prompt.contains("two"));
        }
        assert_eq!(updated.entry.message["blocks"][0]["text"], "two");
        finish(&f.store, "one", outcome("interrupted", "页面切换已修复，导航待验证")).unwrap();
        let resumed = claimed(&f.store);
        assert!(resumed.spec.request.prompt.contains("原任务：\n修复页面切换"));
        assert_eq!(resumed.spec.request.resume_id.as_deref(), Some("new-thread"));
    }
    #[test]
    fn claim_commits_turn_and_intent_together_and_hides_request_credentials() {
        let f = Fixture::new();
        add(&f.store, "one", spec("one"));
        let value = claimed(&f.store);
        assert_eq!(value.entry.status, "running");
        assert_eq!(value.entry.revision, 1);
        assert_eq!(running(&f.store, None).unwrap().len(), 1);
        assert!(matches!(claim_next(&f.store, "s").unwrap(), Step::Wait));
        let events = f.store.replay(0, None, 100).unwrap().events;
        assert_eq!(events.last().unwrap().kind, "queue.turn");
        assert!(!serde_json::to_string(&events)
            .unwrap()
            .contains("PRIVATE_MCP_SECRET"));
        assert_eq!(events.last().unwrap().data["message"]["runId"], "run-one");
    }
    #[test]
    fn dispatch_failure_rolls_back_intent_and_claim_event() {
        let f = Fixture::new();
        add(&f.store, "one", spec("one"));
        let before = f.store.head().unwrap();
        f.store.connection().unwrap().execute_batch("CREATE TRIGGER fail_claim BEFORE INSERT ON host_events WHEN NEW.kind='queue.turn' BEGIN SELECT RAISE(ABORT,'fixture'); END;").unwrap();
        assert!(claim_next(&f.store, "s").is_err());
        assert_eq!(list(&f.store, None).unwrap()[0].revision, 0);
        assert!(running(&f.store, None).unwrap().is_empty());
        assert_eq!(f.store.head().unwrap(), before);
    }
    #[test]
    fn concurrent_claimers_can_reserve_only_one_turn() {
        let f = Fixture::new();
        add(&f.store, "one", spec("one"));
        add(&f.store, "two", spec("two"));
        let b = Arc::new(std::sync::Barrier::new(3));
        let jobs = (0..2)
            .map(|_| {
                let s = f.store.clone();
                let b = b.clone();
                std::thread::spawn(move || {
                    b.wait();
                    matches!(claim_next(&s, "s").unwrap(), Step::Launch(..))
                })
            })
            .collect::<Vec<_>>();
        b.wait();
        assert_eq!(
            jobs.into_iter()
                .map(|t| t.join().unwrap() as usize)
                .sum::<usize>(),
            1
        );
        assert_eq!(running(&f.store, None).unwrap().len(), 1);
    }
    #[test]
    fn completion_is_idempotent_and_native_resume_uses_latest_queue_result() {
        let f = Fixture::new();
        let mut first = spec("one");
        first.request.request_title = Some(true);
        first.request.resource_installation = Some(true);
        add(&f.store, "one", first);
        let mut waiting = spec("two");
        waiting.request.request_title = Some(true);
        add(&f.store, "two", waiting);
        assert_eq!(claimed(&f.store).spec.request.request_title, Some(true));
        f.store.claim("run-one", "s", "agent.run", &json!({})).unwrap();
        let event = |kind: &str, data| crate::types::AgentEvent {
            run_id: "run-one".into(), session_id: "s".into(), kind: kind.into(), data,
        };
        f.store.record_agent_events(&[
            event("session_title", json!({"title":"队列标题"})),
            event("done", json!({"status":"completed"})),
        ]).unwrap();
        assert!(
            !finish(&f.store, "one", outcome("succeeded", "first result"))
                .unwrap()
                .is_empty()
        );
        assert!(finish(&f.store, "one", outcome("failed", "late callback"))
            .unwrap()
            .is_empty());
        let second = claimed(&f.store);
        assert_eq!(second.spec.request.request_title, None);
        assert_eq!(second.spec.request.resume_id.as_deref(), Some("new-thread"));
        assert_eq!(second.spec.request.prompt, "two");
    }
    #[test]
    fn changing_an_additional_project_starts_fresh_and_preserves_prior_results() {
        let f = Fixture::new();
        std::fs::create_dir_all(f.root.join("removed-task-worktree")).unwrap();
        std::fs::create_dir_all(f.root.join("original-project")).unwrap();
        let mut first = spec("one");
        first.request.additional_directories = vec![f.root
            .join("removed-task-worktree")
            .to_string_lossy()
            .into()];
        add(&f.store, "one", first);
        claimed(&f.store);
        finish(
            &f.store,
            "one",
            outcome("succeeded", "completed work in the additional project"),
        )
        .unwrap();
        let mut next = spec("two");
        next.request.additional_directories = vec![f.root
            .join("original-project")
            .to_string_lossy()
            .into()];
        add(&f.store, "two", next);
        let next = claimed(&f.store);
        assert!(next.spec.request.resume_id.is_none());
        assert!(next
            .spec
            .request
            .prompt
            .contains("completed work in the additional project"));
        assert!(next.spec.request.prompt.ends_with("history and two"));
    }

    #[test]
    fn a_titleless_turn_keeps_the_next_title_request_even_if_another_session_has_a_title() {
        let f = Fixture::new();
        for id in ["one", "two"] {
            let mut turn = spec(id);
            turn.request.request_title = Some(true);
            add(&f.store, id, turn);
        }
        claimed(&f.store);
        f.store.claim("other", "other-session", "agent.run", &json!({})).unwrap();
        f.store.append("other", "agent.session_title", &json!({"title":"其他会话"})).unwrap();
        finish(&f.store, "one", outcome("succeeded", "strict output")).unwrap();
        assert_eq!(claimed(&f.store).spec.request.request_title, Some(true));
    }

    #[test]
    fn saved_title_or_manual_rename_supersedes_a_pending_queue_request() {
        let f = Fixture::new();
        let mut waiting = spec("one");
        waiting.request.request_title = Some(true);
        add(&f.store, "one", waiting);
        let file = f.root.join("workspace.json");
        for (status, renamed, expected) in [
            ("pending", false, Some(true)),
            ("pending", true, None),
            ("generated", false, None),
        ] {
            let mut snapshot = json!({
                "version":1, "hostEventCursor":f.store.head().unwrap(),
                "sessions":[
                    {"id":"other","messages":[],"renamed":true},
                    {"id":"s","messages":[],"titleStatus":status,"renamed":renamed}
                ],
                "workspaces":[],"agents":[],"profiles":[],"roles":[],"resources":[],"plugins":[]
            });
            crate::host_snapshot::save(&file, &f.store, &mut snapshot).unwrap();
            let saved = crate::host_snapshot::load_compact(&file, &f.store).unwrap();
            let mut db = f.store.connection().unwrap();
            let tx = db.transaction().unwrap();
            let mut request = job(&tx, "one").unwrap().spec.request;
            refresh_title_request(&mut request, &saved);
            assert_eq!(request.request_title, expected);
        }
    }
    #[test]
    fn changed_identity_uses_complete_results_instead_of_another_providers_thread() {
        let f = Fixture::new();
        add(&f.store, "one", spec("one"));
        let mut next = spec("two");
        next.request.agent.instance_id = Some(uuid::Uuid::new_v4().to_string());
        add(&f.store, "two", next);
        claimed(&f.store);
        finish(
            &f.store,
            "one",
            outcome("succeeded", "actual complete first output"),
        )
        .unwrap();
        let second = claimed(&f.store);
        assert!(second.spec.request.resume_id.is_none());
        assert!(second
            .spec
            .request
            .prompt
            .contains("actual complete first output"));
        assert!(second.spec.request.prompt.ends_with("history and two"));
        assert!(second.spec.request.prompt.contains("用户要求：\none"));
    }
    fn ordinary_completed(store: &HostStore, id: &str, prompt: &str, output: &str) {
        crate::checkpoints::schema(store).unwrap();
        let mut request = spec(id).request;
        request.run_id = id.into();
        request.prompt = prompt.into();
        store.claim(id, "s", "agent.run", &json!({})).unwrap();
        crate::checkpoints::context::record(store, &request).unwrap();
        store
            .append(
                id,
                "agent.text",
                &json!({"id":"reply","text":output,"delta":false}),
            )
            .unwrap();
        store.transition(id, "running", &Value::Null).unwrap();
        store.transition(id, "succeeded", &json!({})).unwrap();
    }
    #[test]
    fn ordinary_work_completed_after_queue_admission_keeps_its_real_input_and_result() {
        let f = Fixture::new();
        add(&f.store, "one", spec("one"));
        claimed(&f.store);
        finish(&f.store, "one", outcome("succeeded", "older queue answer")).unwrap();
        let mut next = spec("two");
        next.request.resume_id = Some("stale-queue-thread".into());
        add(&f.store, "two", next);
        ordinary_completed(
            &f.store,
            "later",
            "new requirement added after admission",
            "actual ordinary answer",
        );
        let launched = claimed(&f.store);
        assert!(launched.spec.request.resume_id.is_none());
        assert!(launched
            .spec
            .request
            .prompt
            .contains("new requirement added after admission"));
        assert!(launched
            .spec
            .request
            .prompt
            .contains("actual ordinary answer"));
        assert!(launched.spec.request.prompt.contains("older queue answer"));
        assert!(launched.spec.request.prompt.ends_with("history and two"));
    }
    #[test]
    fn consumed_ordinary_context_is_not_reinserted_and_corrupt_context_stops_dispatch() {
        let f = Fixture::new();
        ordinary_completed(
            &f.store,
            "seen",
            "already seen requirement",
            "already seen result",
        );
        let mut next = spec("one");
        next.context_runs.push("seen".into());
        next.request.resume_id = Some("current-thread".into());
        add(&f.store, "one", next);
        let launched = claimed(&f.store);
        assert_eq!(launched.spec.request.prompt, "history and one");
        assert_eq!(
            launched.spec.request.resume_id.as_deref(),
            Some("current-thread")
        );
        finish(&f.store, "one", outcome("succeeded", "queue output")).unwrap();
        add(&f.store, "two", spec("two"));
        ordinary_completed(&f.store, "bad", "must remain intact", "answer");
        f.store.connection().unwrap().execute("UPDATE task_checkpoint_context SET document=json_set(document,'$.request.prompt','tampered') WHERE run_id='bad'",[]).unwrap();
        assert!(claim_next(&f.store, "s").err().unwrap().contains("完整性"));
        assert_eq!(list(&f.store, None).unwrap().len(), 1);
    }
    #[test]
    fn predecessor_cannot_belong_to_another_session_or_command_kind() {
        for (session, kind) in [("other", "agent.run"), ("s", "queue.control")] {
            let f = Fixture::new();
            f.store.claim("foreign", session, kind, &json!({})).unwrap();
            f.store
                .transition("foreign", "running", &Value::Null)
                .unwrap();
            f.store
                .transition("foreign", "succeeded", &json!({}))
                .unwrap();
            let mut next = spec("one");
            next.predecessor = Some("foreign".into());
            add(&f.store, "one", next);
            assert!(claim_next(&f.store, "s").err().unwrap().contains("不属于"));
        }
    }
    #[test]
    fn predecessor_registration_completion_and_errors_are_observed_from_receipts() {
        let f = Fixture::new();
        let mut first = spec("one");
        first.predecessor = Some("before".into());
        add(&f.store, "one", first);
        assert!(matches!(claim_next(&f.store, "s").unwrap(), Step::WaitUntil(due) if due > now()));
        f.store
            .claim("before", "s", "agent.run", &json!({}))
            .unwrap();
        assert!(matches!(claim_next(&f.store, "s").unwrap(), Step::Wait));
        f.store
            .transition("before", "failed", &Value::Null)
            .unwrap();
        assert!(matches!(
            claim_next(&f.store, "s").unwrap(),
            Step::Paused(_)
        ));
        assert_eq!(list(&f.store, None).unwrap().len(), 1);
        control(&f.store, "resume", "s", "resume", Some("one"), Some(0)).unwrap();
        assert_eq!(claimed(&f.store).entry.message_id, "one");
    }
    #[test]
    fn delayed_stop_cannot_pause_a_queue_for_an_unrelated_run() {
        let f = Fixture::new();
        add(&f.store, "one", spec("one"));
        let (response, events) = control(&f.store, "old-stop", "s", "pause", Some("old-run"), None).unwrap();
        assert_eq!(response["skipped"], true);
        assert!(events.is_empty());
        assert_eq!(claimed(&f.store).entry.message_id, "one");
        add(&f.store, "two", spec("two"));
        let (_, events) = control(&f.store, "new-stop", "s", "pause", Some("run-one"), None).unwrap();
        assert_eq!(events[0].kind, "queue.paused");
    }
    #[test]
    fn worker_exit_rechecks_a_concurrent_resume_without_spinning_paused_queues() {
        let f = Fixture::new();
        add(&f.store, "one", spec("one"));
        assert!(needs_worker(&f.store, "s").unwrap());
        control(&f.store, "pause-exit", "s", "pause", None, None).unwrap();
        assert!(matches!(
            claim_next(&f.store, "s").unwrap(),
            Step::Paused(_)
        ));
        assert!(!needs_worker(&f.store, "s").unwrap());
        control(&f.store, "resume-exit", "s", "resume", Some("one"), Some(0)).unwrap();
        assert!(needs_worker(&f.store, "s").unwrap());
        claimed(&f.store);
        finish(&f.store, "one", outcome("succeeded", "done")).unwrap();
        assert!(!needs_worker(&f.store, "s").unwrap());
    }
    #[test]
    fn edit_lease_blocks_the_head_and_expires_without_skipping_fifo() {
        let f = Fixture::new();
        add(&f.store, "one", spec("one"));
        add(&f.store, "two", spec("two"));
        lease(&f.store, "s", "one", "editor", true).unwrap();
        assert!(lease(&f.store, "s", "one", "other", true).is_err());
        assert!(matches!(claim_next(&f.store, "s").unwrap(), Step::WaitUntil(due) if due > now()));
        f.store
            .connection()
            .unwrap()
            .execute(
                "UPDATE host_queue_jobs SET lease_until=1 WHERE message_id='one'",
                [],
            )
            .unwrap();
        assert_eq!(claimed(&f.store).entry.message_id, "one");
        assert!(lease(&f.store, "s", "one", "editor", false).is_err());
    }
    #[test]
    fn queue_error_pauses_remaining_work_until_explicit_send() {
        let f = Fixture::new();
        add(&f.store, "one", spec("one"));
        add(&f.store, "two", spec("two"));
        claimed(&f.store);
        finish(&f.store, "one", outcome("failed", "quota unavailable")).unwrap();
        assert!(matches!(
            claim_next(&f.store, "s").unwrap(),
            Step::Paused(_)
        ));
        assert!(control(&f.store, "bad", "other", "send", Some("two"), Some(0)).is_err());
        control(&f.store, "send", "s", "send", Some("two"), Some(0)).unwrap();
        let repeat = control(&f.store, "send", "s", "send", Some("two"), Some(0)).unwrap();
        assert!(repeat.1.is_empty());
        assert_eq!(claimed(&f.store).entry.message_id, "two");
    }
    #[test]
    fn a_new_queue_after_a_failure_waits_for_the_current_ordinary_turn() {
        let f = Fixture::new();
        add(&f.store, "failed", spec("failed"));
        claimed(&f.store);
        finish(&f.store, "failed", outcome("failed", "old failure")).unwrap();
        f.store.claim("ordinary", "s", "agent.run", &json!({})).unwrap();
        f.store.transition("ordinary", "running", &Value::Null).unwrap();
        let message = json!({"id":"new","role":"user","blocks":[{"type":"text","text":"next task"}],"queuePreparation":{"predecessor":"ordinary"}});
        let (_, records) = mutate(&f.store, "admit-new", "s", Mutation::Enqueue {
            message: message.clone(),
        }).unwrap();
        assert!(records.iter().any(|event| event.kind == "queue.resumed"));
        let mut next = spec("new");
        next.predecessor = Some("ordinary".into());
        mutate(&f.store, "prepare-new", "s", Mutation::Schedule { message, spec: next }).unwrap();
        assert!(interruption_runs(&f.store, "s").unwrap().is_empty());
        assert!(matches!(claim_next(&f.store, "s").unwrap(), Step::Wait));
        f.store.transition("ordinary", "succeeded", &json!({"text":"ordinary result"})).unwrap();
        assert_eq!(claimed(&f.store).entry.message_id, "new");
    }
    #[test]
    fn resuming_a_paused_queue_does_not_interrupt_an_ordinary_turn() {
        let f = Fixture::new();
        let mut imported = spec("one");
        imported.require_confirmation = true;
        add(&f.store, "one", imported);
        f.store.claim("ordinary", "s", "agent.run", &json!({})).unwrap();
        f.store.transition("ordinary", "running", &Value::Null).unwrap();
        assert!(interruption_runs(&f.store, "s").unwrap().is_empty());
        control(&f.store, "continue", "s", "resume", Some("one"), Some(0)).unwrap();
        assert!(interruption_runs(&f.store, "s").unwrap().is_empty());
        assert!(matches!(claim_next(&f.store, "s").unwrap(), Step::Wait));
        control(&f.store, "send-now", "s", "send", Some("one"), Some(1)).unwrap();
        assert_eq!(interruption_runs(&f.store, "s").unwrap(), vec!["ordinary"]);
        f.store.transition("ordinary", "cancelled", &Value::Null).unwrap();
        assert_eq!(claimed(&f.store).entry.message_id, "one");
    }
    #[test]
    fn a_pause_stops_only_the_queues_own_claimed_run() {
        let f = Fixture::new();
        add(&f.store, "one", spec("one"));
        claimed(&f.store);
        add(&f.store, "two", spec("two"));
        control(&f.store, "stop", "s", "pause", Some("run-one"), None).unwrap();
        // A newer ordinary run can appear while the old stop is being delivered.
        f.store.claim("new-ordinary", "s", "agent.run", &json!({})).unwrap();
        assert_eq!(interruption_runs(&f.store, "s").unwrap(), vec!["run-one"]);
        finish(&f.store, "one", outcome("cancelled", "stopped")).unwrap();
        assert!(interruption_runs(&f.store, "s").unwrap().is_empty());
        assert!(matches!(claim_next(&f.store, "s").unwrap(), Step::Paused(_)));
    }
    #[test]
    fn new_messages_preserve_a_pause_while_earlier_work_is_waiting() {
        let f = Fixture::new();
        add(&f.store, "one", spec("one"));
        add(&f.store, "two", spec("two"));
        claimed(&f.store);
        finish(&f.store, "one", outcome("failed", "quota unavailable")).unwrap();
        add(&f.store, "three", spec("three"));
        assert!(matches!(claim_next(&f.store, "s").unwrap(), Step::Paused(_)));
        assert_eq!(list(&f.store, Some("s")).unwrap().len(), 2);
        assert!(interruption_runs(&f.store, "s").unwrap().is_empty());
    }
    #[test]
    fn restart_of_a_reserved_but_unlaunched_turn_requires_explicit_resume_and_new_run_id() {
        let f = Fixture::new();
        add(&f.store, "one", spec("one"));
        claimed(&f.store);
        recover(&f.store).unwrap();
        assert!(running(&f.store, None).unwrap().is_empty());
        assert!(matches!(
            claim_next(&f.store, "s").unwrap(),
            Step::Paused(_)
        ));
        control(&f.store, "resume", "s", "resume", Some("one"), Some(2)).unwrap();
        let resumed = claimed(&f.store);
        assert_ne!(resumed.spec.request.run_id, "run-one");
        assert_eq!(resumed.entry.message_id, "one");
    }
    #[test]
    fn restart_reconciles_a_committed_completion_without_relaunching_it() {
        let f = Fixture::new();
        add(&f.store, "one", spec("one"));
        claimed(&f.store);
        f.store.claim("run-one", "s", "agent.run", &json!({})).unwrap();
        f.store
            .transition("run-one", "running", &Value::Null)
            .unwrap();
        f.store
            .transition("run-one", "succeeded", &Value::Null)
            .unwrap();
        recover(&f.store).unwrap();
        assert!(running(&f.store, None).unwrap().is_empty());
        assert!(matches!(claim_next(&f.store, "s").unwrap(), Step::Idle));
        let head = f.store.head().unwrap();
        recover(&f.store).unwrap();
        assert_eq!(f.store.head().unwrap(), head);
    }
    #[test]
    fn scheduled_edit_requires_updated_execution_config_and_retains_revision_cas() {
        let f = Fixture::new();
        add(&f.store, "one", spec("one"));
        assert!(mutate(
            &f.store,
            "missing",
            "s",
            Mutation::Edit {
                message_id: "one".into(),
                revision: 0,
                content_version: None,
                text: "changed".into(),
                spec: None
            }
        )
        .is_err());
        let mut changed = spec("one");
        changed.resume_prompt = "changed".into();
        changed.request.prompt = "changed".into();
        mutate(
            &f.store,
            "edit",
            "s",
            Mutation::Edit {
                message_id: "one".into(),
                revision: 0,
                content_version: None,
                text: "changed".into(),
                spec: Some(changed),
            },
        )
        .unwrap();
        assert_eq!(claimed(&f.store).spec.request.prompt, "changed");
    }

    #[test]
    fn queue_edit_source_survives_preparation_but_rejects_a_concurrent_change() {
        let f = Fixture::new();
        let message = json!({"id":"one","role":"user","blocks":[{"id":"body","type":"text","text":"original"}],"queuePreparation":{}});
        mutate(&f.store, "admit", "s", Mutation::Enqueue { message: message.clone() }).unwrap();
        let before = read_edit_source(&f.store, "s", "one").unwrap().unwrap();
        let prepared = mutate(&f.store, "prepare", "s", Mutation::Schedule { message, spec: spec("one") }).unwrap().0;
        assert!(before.entry.preparing && !prepared.preparing);
        assert_eq!(prepared.revision, before.entry.revision + 1);
        assert!(read_edit_source(&f.store, "other-session", "one").unwrap().is_none());
        let edit = |text: &str| {
            let mut config = spec("one");
            config.request.prompt = text.into();
            Mutation::Edit {
                message_id: "one".into(), revision: before.entry.revision,
                content_version: Some(before.content_version.clone()),
                text: text.into(), spec: Some(config),
            }
        };
        mutate(&f.store, "save", "s", edit("new draft")).unwrap();
        assert!(mutate(&f.store, "stale-editor", "s", edit("stale draft"))
            .unwrap_err().contains("任务正文已被更新"));
        let job = claimed(&f.store);
        assert_eq!(job.entry.message["blocks"][0]["text"], "new draft");
        assert_eq!(job.spec.request.prompt, "new draft");
        assert!(read_edit_source(&f.store, "s", "one").unwrap().is_none());
    }

    #[test]
    fn editing_a_prepared_immediate_send_keeps_its_failure_policy() {
        let f = Fixture::new();
        add(&f.store, "current", spec("current"));
        claimed(&f.store);
        let mut guide = spec("guide");
        guide.immediate = true;
        guide.allow_failure = true;
        let pending = add(&f.store, "guide", guide);
        let source = read_edit_source(&f.store, "s", "guide").unwrap().unwrap();

        mutate(&f.store, "edit-guide", "s", Mutation::Edit {
            message_id: "guide".into(),
            revision: pending.revision,
            content_version: Some(source.content_version),
            text: "updated guidance".into(),
            spec: Some(spec("edited-guide")),
        }).unwrap();
        finish(&f.store, "current", outcome("cancelled", "interrupted")).unwrap();

        let launched = claimed(&f.store);
        assert_eq!(launched.entry.message_id, "guide");
        assert_eq!(launched.entry.message["blocks"][0]["text"], "updated guidance");
        assert_eq!(launched.spec.request.run_id, "run-edited-guide");
    }

    #[test]
    fn taking_the_task_uses_the_committed_body_and_respects_edit_leases() {
        let f = Fixture::new();
        let message = json!({"id":"one","role":"user","blocks":[{"id":"body","type":"text","text":"original"}],"queuePreparation":{}});
        mutate(&f.store, "admit", "s", Mutation::Enqueue { message: message.clone() }).unwrap();
        let before = read_edit_source(&f.store, "s", "one").unwrap().unwrap();
        let mut config = spec("one");
        config.request.prompt = "updated".into();
        let edited = mutate(&f.store, "edit-before-prepare", "s", Mutation::Edit {
            message_id: "one".into(), revision: before.entry.revision,
            content_version: Some(before.content_version), text: "updated".into(), spec: Some(config),
        }).unwrap().0;
        assert!(!edited.preparing);
        assert!(mutate(&f.store, "old-preparation", "s", Mutation::Schedule { message, spec: spec("one") }).is_err());
        let take = || Mutation::Take { message_id: "one".into() };
        lease(&f.store, "s", "one", "editor", true).unwrap();
        assert!(mutate(&f.store, "blocked-take", "s", take()).unwrap_err().contains("其他窗口"));
        lease(&f.store, "s", "one", "editor", false).unwrap();
        let removed = mutate(&f.store, "take", "s", take()).unwrap().0;
        assert_eq!(removed.status, "removed");
        assert_eq!(removed.message["blocks"][0]["text"], "updated");
        assert_eq!(mutate(&f.store, "take", "s", take()).unwrap().0, removed);
        assert!(matches!(claim_next(&f.store, "s").unwrap(), Step::Idle));
    }

    #[test]
    fn queue_boundaries_follow_actual_edited_user_and_host_generated_retry_id() {
        let f = Fixture::new();
        let mut original = spec("one");
        original.request.logical_turn=Some(serde_json::from_value(json!({
            "version":1,"kind":"queue","userMessageId":"one","assistantMessageId":"assistant-one",
            "nativeKey":"codex/default","beforeIds":[],
            "historyDigest":fingerprint(&json!([])),"userDigest":"a".repeat(64)
        })).unwrap());
        add(&f.store, "one", original.clone());
        let mut changed = original.clone();
        changed.request.prompt = "edited".into();
        mutate(
            &f.store,
            "edit-boundary",
            "s",
            Mutation::Edit {
                message_id: "one".into(),
                revision: 0,
                content_version: None,
                text: "edited".into(),
                spec: Some(changed),
            },
        )
        .unwrap();
        let first = claimed(&f.store);
        let boundary = first.spec.request.logical_turn.as_ref().unwrap();
        assert_eq!(
            boundary.user_digest,
            fingerprint(&crate::checkpoints::turns::semantic(&first.entry.message).unwrap())
        );
        assert_eq!(boundary.history_digest, fingerprint(&json!([])));
        finish(&f.store, "one", outcome("interrupted", "")).unwrap();
        let entry = {
            let mut db = f.store.connection().unwrap();
            let tx = db.transaction().unwrap();
            entry_query(&tx, "one").unwrap().unwrap()
        };
        control(
            &f.store,
            "resume-boundary",
            "s",
            "resume",
            Some("one"),
            Some(entry.revision),
        )
        .unwrap();
        let second = claimed(&f.store);
        assert_ne!(second.spec.request.run_id, first.spec.request.run_id);
        assert_ne!(second.spec.assistant["id"], first.spec.assistant["id"]);
        assert_eq!(
            second
                .spec
                .request
                .logical_turn
                .as_ref()
                .unwrap()
                .assistant_message_id,
            second.spec.assistant["id"].as_str().unwrap()
        );
        let mut foreign = original;
        foreign
            .request
            .logical_turn
            .as_mut()
            .unwrap()
            .user_message_id = "foreign".into();
        assert!(mutate(
            &f.store,
            "foreign-boundary",
            "s",
            Mutation::Schedule {
                message: json!({"id":"two","role":"user","blocks":[]}),
                spec: foreign
            }
        )
        .is_err());
    }

    #[test]
    fn prepared_history_is_not_replaced_with_an_older_queued_thread() {
        let f = Fixture::new();
        add(&f.store, "one", spec("one"));
        claimed(&f.store);
        finish(
            &f.store,
            "one",
            outcome("succeeded", "already visible output"),
        )
        .unwrap();
        let mut next = spec("two");
        next.context_runs = vec!["run-one".into()];
        next.request.resume_id = Some("fresh-thread".into());
        add(&f.store, "two", next);
        let second = claimed(&f.store);
        assert_eq!(
            second.spec.request.resume_id.as_deref(),
            Some("fresh-thread")
        );
        assert_eq!(second.spec.request.prompt, "history and two");
    }

    #[test]
    fn newer_external_predecessor_wins_over_old_unseen_queue_outcome() {
        let f = Fixture::new();
        add(&f.store, "one", spec("one"));
        claimed(&f.store);
        finish(&f.store, "one", outcome("succeeded", "old queued result")).unwrap();
        f.store
            .claim("external", "s", "agent.run", &json!({}))
            .unwrap();
        f.store
            .transition("external", "failed", &json!({}))
            .unwrap();
        let mut next = spec("two");
        next.predecessor = Some("external".into());
        add(&f.store, "two", next);
        assert!(matches!(
            claim_next(&f.store, "s").unwrap(),
            Step::Paused(_)
        ));
    }

    #[test]
    fn missing_predecessor_eventually_pauses_and_requires_explicit_continue() {
        let f = Fixture::new();
        let mut next = spec("one");
        next.predecessor = Some("missing".into());
        add(&f.store, "one", next);
        assert!(matches!(claim_next(&f.store, "s").unwrap(), Step::WaitUntil(due) if due > now()));
        f.store
            .connection()
            .unwrap()
            .execute(
                "UPDATE host_queue SET created_at=0 WHERE message_id='one'",
                [],
            )
            .unwrap();
        assert!(matches!(
            claim_next(&f.store, "s").unwrap(),
            Step::Paused(_)
        ));
        control(&f.store, "continue", "s", "resume", Some("one"), Some(0)).unwrap();
        assert_eq!(claimed(&f.store).entry.message_id, "one");
    }

    #[test]
    fn editing_cannot_reuse_a_run_owned_by_another_job_or_command() {
        let f = Fixture::new();
        add(&f.store, "one", spec("one"));
        add(&f.store, "two", spec("two"));
        let mut changed = spec("two");
        assert!(mutate(
            &f.store,
            "collision",
            "s",
            Mutation::Edit {
                message_id: "one".into(),
                revision: 0,
                content_version: None,
                text: "new".into(),
                spec: Some(changed.clone())
            }
        )
        .is_err());
        changed.request.run_id = "ordinary-run".into();
        changed.assistant["runId"] = json!("ordinary-run");
        f.store
            .claim("ordinary-run", "s", "agent.run", &json!({}))
            .unwrap();
        assert!(mutate(
            &f.store,
            "command-collision",
            "s",
            Mutation::Edit {
                message_id: "one".into(),
                revision: 0,
                content_version: None,
                text: "new".into(),
                spec: Some(changed)
            }
        )
        .is_err());
        assert_eq!(list(&f.store, None).unwrap()[0].revision, 0);
        assert_eq!(
            list(&f.store, None).unwrap()[0].message["blocks"][0]["text"],
            "one"
        );
    }

    #[test]
    fn worker_failure_is_visible_and_does_not_relaunch_reserved_work() {
        let f = Fixture::new();
        add(&f.store, "one", spec("one"));
        claimed(&f.store);
        add(&f.store, "two", spec("two"));
        let records = fail_worker(&f.store, "s", "claim|local scheduler failure").unwrap();
        assert_eq!(records.last().unwrap().kind, "queue.paused");
        assert!(running(&f.store, Some("s")).unwrap().is_empty());
        assert!(matches!(
            claim_next(&f.store, "s").unwrap(),
            Step::Paused(_)
        ));
        let mut db = f.store.connection().unwrap();
        let tx = db.transaction().unwrap();
        assert_eq!(
            entry_query(&tx, "one").unwrap().unwrap().status,
            "interrupted"
        );
    }

    #[test]
    fn claim_poll_reads_idle_and_running_queues_while_another_writer_is_locked() {
        let f = Fixture::new();
        add(&f.store, "one", spec("one"));
        claimed(&f.store);
        let writer = f.store.connection().unwrap();
        writer.execute_batch("BEGIN IMMEDIATE").unwrap();
        assert!(matches!(claim_next(&f.store, "s").unwrap(), Step::Wait));
        assert!(matches!(claim_next(&f.store, "idle").unwrap(), Step::Idle));
        writer.execute_batch("ROLLBACK").unwrap();
    }

    #[test]
    fn blocked_task_poll_does_not_wait_for_the_sqlite_writer_or_dispatch_twice() {
        let f = Fixture::new();
        crate::task_inbox::schema(&f.store).unwrap();
        add(&f.store, "one", spec("one"));
        let document = json!({"id":"task","revision":1,"state":"started","title":"Pending task","instruction":"Run once","source":{"kind":"manual","id":"manual","name":"Manual","eventId":"one"},"projectRequired":false,"requiredParameters":[],"createdAt":1,"updatedAt":1,"sessionId":"s","executionLinked":true,"management":{"archivedAt":1}});
        let writer = f.store.connection().unwrap();
        writer.execute("INSERT INTO task_inbox VALUES('task','manual','one','hash','started',1,?1,1,1)", [document.to_string()]).unwrap();
        writer.execute_batch("BEGIN IMMEDIATE").unwrap();
        assert!(matches!(claim_next(&f.store, "s").unwrap(), Step::Wait));
        writer.execute_batch("ROLLBACK").unwrap();
        assert!(running(&f.store, Some("s")).unwrap().is_empty());
        writer.execute("UPDATE task_inbox SET document=json_remove(document,'$.management.archivedAt') WHERE id='task'", []).unwrap();
        assert!(matches!(claim_next(&f.store, "s").unwrap(), Step::Launch(..)));
        assert!(matches!(claim_next(&f.store, "s").unwrap(), Step::Wait));
        assert_eq!(running(&f.store, Some("s")).unwrap().len(), 1);
        assert_eq!(f.store.replay(0, None, 100).unwrap().events.iter().filter(|event| event.kind == "queue.turn").count(), 1);
    }

    #[test]
    fn brief_storage_contention_retries_without_duplicate_dispatch() {
        let f = Fixture::new();
        add(&f.store, "one", spec("one"));
        let db = f.store.connection().unwrap();
        db.execute_batch("BEGIN IMMEDIATE").unwrap();
        let store = f.store.clone();
        let worker = std::thread::spawn(move || retry_storage(|| claim_next(&store, "s")));
        // Exceed the connection's busy timeout so the bounded retry is exercised.
        std::thread::sleep(Duration::from_millis(5100));
        db.execute_batch("ROLLBACK").unwrap();
        assert!(matches!(worker.join().unwrap().unwrap(), Step::Launch(..)));
        assert_eq!(running(&f.store, Some("s")).unwrap().len(), 1);
        assert_eq!(f.store.replay(0, None, 100).unwrap().events.iter().filter(|e| e.kind == "queue.turn").count(), 1);
    }

    #[test]
    fn diagnostic_is_actionable_without_exposing_raw_errors_or_bypassing_integrity() {
        let f = Fixture::new();
        add(&f.store, "one", spec("one"));
        let records = fail_worker(&f.store, "s", "claim|前序任务输入记录完整性校验失败 PRIVATE_TOKEN /private/path").unwrap();
        let event = records.last().unwrap();
        assert_eq!(event.data["diagnostic"]["stage"], "claim");
        assert_eq!(event.data["diagnostic"]["code"], "context_integrity");
        assert!(!event.data.to_string().contains("PRIVATE_TOKEN"));
        assert!(!event.data.to_string().contains("/private/path"));
        let mut attempts = 0;
        assert!(retry_storage::<()>(|| { attempts += 1; Err("完整性校验失败".into()) }).is_err());
        assert_eq!(attempts, 1);
        assert!(matches!(claim_next(&f.store, "s").unwrap(), Step::Paused(_)));
    }

    #[test]
    fn import_and_new_enqueues_cannot_silently_resume_a_paused_queue() {
        let f = Fixture::new();
        let mut imported = spec("one");
        imported.require_confirmation = true;
        add(&f.store, "one", imported);
        assert!(matches!(
            claim_next(&f.store, "s").unwrap(),
            Step::Paused(_)
        ));
        add(&f.store, "two", spec("two"));
        assert!(matches!(
            claim_next(&f.store, "s").unwrap(),
            Step::Paused(_)
        ));
        let raw:String=f.store.connection().unwrap().query_row("SELECT message FROM host_queue_imports WHERE message_id='one' AND migration_version=1",[],|r|r.get(0)).unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&raw).unwrap()["blocks"][0]["text"],
            "one"
        );
        control(&f.store, "confirm", "s", "resume", Some("one"), Some(0)).unwrap();
        assert_eq!(claimed(&f.store).entry.message_id, "one");
    }

    #[test]
    fn historical_retry_uses_fresh_prepared_context_and_never_later_queue_threads() {
        let f = Fixture::new();
        add(&f.store, "one", spec("one"));
        claimed(&f.store);
        finish(&f.store, "one", outcome("failed", "failed first turn")).unwrap();
        add(&f.store, "two", spec("two"));
        control(&f.store, "continue-two", "s", "send", Some("two"), Some(0)).unwrap();
        claimed(&f.store);
        finish(
            &f.store,
            "two",
            outcome("succeeded", "later output must not leak"),
        )
        .unwrap();
        let mut retry = spec("retry");
        retry.request.prompt = "only original context".into();
        control_prepared(
            &f.store,
            "retry-one",
            "s",
            "retry",
            Some("one"),
            Some(2),
            Some(retry.clone()),
        )
        .unwrap();
        let repeated = control_prepared(
            &f.store,
            "retry-one",
            "s",
            "retry",
            Some("one"),
            Some(2),
            Some(retry),
        )
        .unwrap();
        assert!(repeated.1.is_empty());
        let next = claimed(&f.store);
        assert!(next.spec.replay);
        assert_eq!(next.entry.message_id, "one");
        assert!(next.spec.request.resume_id.is_none());
        assert_eq!(next.spec.request.prompt, "only original context");
    }
}
