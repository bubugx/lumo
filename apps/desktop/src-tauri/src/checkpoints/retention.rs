//! Conservative mark/expire/sweep for abandoned task snapshots. The caller
//! holds checkpoint_ops -> lifecycle -> save_lock while expiring. Ref sweeping
//! runs after releasing those locks. No CLI-owned history or
//! restore staging directory is ever removed here. The private pending plan
//! bridges SQLite expiry and Git's compare-and-delete across a process crash.
use super::*;
use crate::host_store::{fingerprint, projection_cursor};
use rusqlite::{Connection, TransactionBehavior};
use serde_json::Value;
use std::{collections::BTreeSet, path::Path};

const RETAIN_MS: u64 = 30 * 24 * 60 * 60 * 1000;
const BATCH: usize = 16;

#[derive(Serialize, Deserialize)]
struct Ref {
    id: String,
    root: String,
    git_dir: String,
    common_dir: String,
    reference: String,
    commit: String,
    format: String,
}
#[derive(Serialize, Deserialize)]
struct Plan {
    version: u8,
    run: String,
    refs: Vec<Ref>,
}

// Conservatively pin exact identifiers anywhere in a projection or durable
// workflow. This includes copied history and future/new reference fields.
fn strings(value: &Value, into: &mut BTreeSet<String>) {
    match value {
        Value::String(s) => {
            // Task/session/checkpoint IDs are capped at 200 bytes. Do not copy
            // potentially megabytes of transcript bodies into the mark set.
            if s.len() <= 200 {
                into.insert(s.clone());
            }
        }
        Value::Array(items) => items.iter().for_each(|v| strings(v, into)),
        Value::Object(items) => items.values().for_each(|v| strings(v, into)),
        _ => (),
    }
}
fn pins(db: &Connection, snapshot: &Value) -> Result<BTreeSet<String>, String> {
    let mut pinned = BTreeSet::new();
    strings(snapshot, &mut pinned);
    // The fallback projection may still contain a deleted session. Keep its
    // snapshots until compaction has also advanced that recovery source.
    for sql in [
        "SELECT snapshot FROM host_checkpoint",
        "SELECT document FROM task_checkpoint_restores",
        "SELECT document FROM task_checkpoint_seeds",
        "SELECT document FROM host_executions",
        "SELECT document FROM host_teams",
        "SELECT j.document FROM host_queue_jobs j JOIN host_queue q ON q.message_id=j.message_id WHERE q.status IN ('queued','running')",
        "SELECT message FROM host_queue WHERE status IN ('queued','running')",
        "SELECT message FROM host_queue_imports",
        "SELECT document FROM host_team_imports",
    ] {
        let mut query = db.prepare(sql).map_err(failure)?;
        let rows = query.query_map([], |r| r.get::<_, String>(0)).map_err(failure)?;
        for row in rows {
            // Invalid recovery evidence prevents collection, never weakens pins.
            let value:Value=serde_json::from_str(&row.map_err(failure)?).map_err(failure)?;
            if !value.is_object() {return Err("检查点保留依据格式无效".into());}
            if sql=="SELECT snapshot FROM host_checkpoint" {crate::host_snapshot::valid_workspace(&value)?;}
            strings(&value,&mut pinned);
        }
    }
    let mut q = db.prepare("SELECT session_id FROM host_commands WHERE status IN ('accepted','running') UNION SELECT session_id FROM host_queue WHERE status IN ('queued','running')").map_err(failure)?;
    for row in q
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(failure)?
    {
        pinned.insert(row.map_err(failure)?);
    }
    Ok(pinned)
}

fn prepare(store: &HostStore, snapshot: &Value, at: u64) -> Result<usize, String> {
    if at > i64::MAX as u64 {
        return Err("检查点清理时间无效".into());
    }
    crate::host_snapshot::valid_workspace(snapshot)?;
    let mut db = store.connection()?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(failure)?;
    crate::host_store::validate_projection_on(&tx, snapshot)?;
    let head: i64 = tx.query_row("SELECT MAX(COALESCE((SELECT MAX(sequence) FROM host_events),0),(SELECT value FROM host_meta WHERE key='retained_after'))",[],|r|r.get(0)).map_err(failure)?;
    if projection_cursor(snapshot)? != Some(head as u64) {
        // An unsynchronized projection is not proof of unreachability.
        return Ok(0);
    }
    let pinned = serde_json::to_string(&pins(&tx, snapshot)?).map_err(failure)?;
    tx.execute("DELETE FROM task_checkpoint_retention WHERE document IS NULL AND run_id IN (
      SELECT c.run_id FROM task_checkpoints c WHERE EXISTS(SELECT 1 FROM json_each(?1) p WHERE p.value IN (c.run_id,c.session_id,c.id)))", [&pinned]).map_err(failure)?;
    let candidates = {
        let mut q = tx.prepare("SELECT c.run_id,MAX(CAST(json_extract(c.document,'$.createdAt') AS INTEGER)),r.observed_at
          FROM task_checkpoints c JOIN host_commands h ON h.command_id=c.run_id AND h.session_id=c.session_id
          LEFT JOIN task_checkpoint_retention r ON r.run_id=c.run_id
          WHERE h.kind='agent.run' AND h.status IN ('succeeded','failed','cancelled','interrupted')
          AND json_extract(c.document,'$.state') IN ('captured','unavailable')
          AND NOT EXISTS(SELECT 1 FROM task_checkpoints other JOIN json_each(?1) p ON p.value IN (other.run_id,other.session_id,other.id) WHERE other.run_id=c.run_id)
          AND (r.document IS NULL)
          GROUP BY c.run_id ORDER BY COALESCE(r.observed_at,0),c.run_id LIMIT ?2").map_err(failure)?;
        let rows = q
            .query_map(params![pinned, BATCH as i64], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, Option<i64>>(2)?,
                ))
            })
            .map_err(failure)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(failure)?
    };
    let mut expired = 0;
    for (run, created, observed) in candidates {
        let Some(observed) = observed else {
            tx.execute(
                "INSERT INTO task_checkpoint_retention(run_id,observed_at) VALUES(?1,?2)",
                params![run, at as i64],
            )
            .map_err(failure)?;
            continue;
        };
        if observed < 0
            || created < 0
            || at.saturating_sub(observed as u64) < RETAIN_MS
            || at.saturating_sub(created as u64) < RETAIN_MS
        {
            continue;
        }
        let records = {
            let mut q = tx
                .prepare("SELECT document,manifest FROM task_checkpoints WHERE run_id=?1")
                .map_err(failure)?;
            let rows = q
                .query_map([&run], |r| {
                    Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?))
                })
                .map_err(failure)?;
            rows.collect::<Result<Vec<_>, _>>().map_err(failure)?
        };
        let mut plan = Plan {
            version: 1,
            run: run.clone(),
            refs: vec![],
        };
        for (raw, manifest) in records {
            let mut c: Checkpoint = serde_json::from_str(&raw).map_err(failure)?;
            if c.run_id != run || !matches!(c.state.as_str(), "captured" | "unavailable") {
                return Err("检查点清理身份或状态不一致，已保留原记录".into());
            }
            if c.state == "captured" {
                let m = manifests::location(&c, &manifest.ok_or("检查点清理缺少原清单")?)?;
                if c.root.as_deref() != Some(&m.root) {
                    return Err("检查点清理目录不一致".into());
                }
                plan.refs.push(Ref {
                    id: c.id.clone(),
                    root: m.root,
                    git_dir: m.git_dir,
                    common_dir: m.common_dir,
                    reference: c.reference.take().ok_or("检查点清理缺少引用")?,
                    commit: c.commit.take().ok_or("检查点清理缺少提交")?,
                    format: m.format,
                });
            }
            c.state = "expired".into();
            c.reason = Some(
                "会话移除后连续 30 天未被引用，此任务的文件检查点已过期；原任务回执仍保留。".into(),
            );
            c.root = None;
            c.commit = None;
            c.reference = None;
            c.file_count = 0;
            c.total_bytes = 0;
            tx.execute(
                "UPDATE task_checkpoints SET document=?2,manifest=NULL WHERE id=?1",
                params![c.id, serde_json::to_string(&c).map_err(failure)?],
            )
            .map_err(failure)?;
        }
        let value = serde_json::to_value(&plan).map_err(failure)?;
        tx.execute(
            "UPDATE task_checkpoint_retention SET document=?2,fingerprint=?3 WHERE run_id=?1",
            params![run, value.to_string(), fingerprint(&value)],
        )
        .map_err(failure)?;
        tx.execute(
            "DELETE FROM task_checkpoint_context WHERE run_id=?1",
            [&run],
        )
        .map_err(failure)?;
        tx.execute(
            "DELETE FROM task_checkpoint_activities WHERE run_id=?1",
            [&run],
        )
        .map_err(failure)?;
        expired += 1;
    }
    tx.commit().map_err(failure)?;
    Ok(expired)
}

// Windows compiles and internally tests the same plan/CAS policy with its
// protected ledger. Public collection stays gated until native acceptance.
#[cfg(any(target_os = "macos", target_os = "linux", windows))]
#[cfg_attr(windows, allow(dead_code))]
fn sweep(store: &HostStore) -> Result<usize, String> {
    let deadline = Instant::now() + TIME_LIMIT;
    let db = store.connection()?;
    let mut q = db.prepare("SELECT run_id,document,fingerprint FROM task_checkpoint_retention WHERE document IS NOT NULL ORDER BY observed_at LIMIT ?1").map_err(failure)?;
    let plans = q
        .query_map([BATCH as i64], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
            ))
        })
        .map_err(failure)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(failure)?;
    drop(q);
    let namespace = fingerprint(&serde_json::json!({"database":store.identity()}));
    let mut finished = 0;
    for (run, raw, hash) in plans {
        if Instant::now() >= deadline {
            break;
        }
        let value: Value = serde_json::from_str(&raw).map_err(failure)?;
        let plan: Plan = serde_json::from_value(value.clone()).map_err(failure)?;
        if hash != fingerprint(&value)
            || plan.version != 1
            || plan.run != run
            || plan.refs.len() > 2
        {
            return Err("检查点清理日志校验失败，未删除 Git 引用".into());
        }
        let result = (|| -> Result<(), String> {
            for reference in &plan.refs {
                let id = uuid::Uuid::parse_str(&reference.id).map_err(failure)?;
                let expected = format!("refs/lumo/checkpoints/{}/{id}", &namespace[..16]);
                let oid_len = match reference.format.as_str() {
                    "sha1" => 40,
                    "sha256" => 64,
                    _ => return Err("检查点对象格式无效".into()),
                };
                if reference.reference != expected
                    || reference.commit.len() != oid_len
                    || !reference.commit.bytes().all(|b| b.is_ascii_hexdigit())
                {
                    return Err("检查点清理引用身份无效".into());
                }
                let _maintenance = activity::maintenance(&reference.root, &reference.git_dir)?;
                let git = git::Git {
                    cwd: Path::new(&reference.root).into(),
                    deadline,
                };
                let common =
                    git.text(&["rev-parse", "--path-format=absolute", "--git-common-dir"])?;
                if std::fs::canonicalize(common).map_err(failure)?
                    != std::fs::canonicalize(&reference.common_dir).map_err(failure)?
                {
                    return Err("检查点清理的共享仓库已改变".into());
                }
                // Missing is an acknowledged previous deletion, while a changed
                // ref is kept. The final Git CAS closes the inspection race.
                let found = git.text(&[
                    "for-each-ref",
                    "--format=%(refname) %(objectname)",
                    &expected,
                ])?;
                if found.is_empty() {
                    continue;
                }
                if found != format!("{expected} {}", reference.commit) {
                    return Err("检查点引用已改变，保留并等待检查".into());
                }
                git.output(&["update-ref", "-d", &expected, &reference.commit], &[])?;
            }
            Ok(())
        })();
        if result.is_ok() {
            db.execute(
                "DELETE FROM task_checkpoint_retention WHERE run_id=?1 AND fingerprint=?2",
                params![run, hash],
            )
            .map_err(failure)?;
            finished += 1;
        }
        // Unavailable repos, busy worktrees and changed refs retain their plan
        // for a later sweep. One offline checkout does not prevent others.
    }
    Ok(finished)
}

pub(crate) fn maintain(file: &Path, store: &HostStore) -> Result<(), String> {
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        let _ = (file, store);
        return Ok(());
    }
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    {
        // A live capture wins over background maintenance.
        let Ok(_capture) = CAPTURE_LOCK.try_lock() else {
            return Ok(());
        };
        let raw = match std::fs::read(file) {
            Ok(raw) => raw,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
            Err(e) => return Err(failure(e)),
        };
        let snapshot: Value = serde_json::from_slice(&raw).map_err(failure)?;
        prepare(store, &snapshot, now())?;
        Ok(())
    }
}

/// Finish already-expired owned refs without holding UI or launch locks.
pub(crate) fn collect(store: &HostStore) -> Result<(), String> {
    manifests::compact(store)?;
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    {
        sweep(store)?;
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    let _ = store;
    Ok(())
}

#[cfg(all(test, any(target_os = "macos", target_os = "linux", windows)))]
mod tests;
