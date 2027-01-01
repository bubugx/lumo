//! A read-only projection of the current task run and its local host receipts.
use super::{error, HostStore, Item};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Site {
    #[serde(skip_serializing_if = "Option::is_none")]
    run_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    directory: Option<String>,
    additional_directories: Vec<String>,
    isolation: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    location_source: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    verification: Option<Verification>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Verification {
    status: String,
    at: i64,
    source: String,
}

impl Verification {
    fn new(source: &str, status: impl Into<String>, at: i64) -> Self {
        Self {
            status: status.into(),
            at,
            source: source.into(),
        }
    }
}

struct QueueReceipt {
    status: String,
    at: i64,
    cwd: Option<String>,
    additional: Option<String>,
}

fn queue_receipt(
    db: &Connection,
    session: &str,
    run: &str,
    directory: bool,
) -> Result<Option<QueueReceipt>, String> {
    db.query_row(
        "SELECT q.status,q.updated_at,
            CASE WHEN ?3 THEN json_extract(j.document,'$.request.cwd') END,
            CASE WHEN ?3 THEN json_extract(j.document,'$.request.additionalDirectories') END
         FROM host_queue q JOIN host_queue_jobs j USING(message_id)
         WHERE q.session_id=?1 AND COALESCE(j.run_id,json_extract(j.document,'$.request.runId'))=?2
         ORDER BY q.position DESC LIMIT 1",
        params![session, run, directory],
        |row| {
            Ok(QueueReceipt {
                status: row.get(0)?,
                at: row.get(1)?,
                cwd: row.get(2)?,
                additional: row.get(3)?,
            })
        },
    )
    .optional()
    .map_err(error)
}

fn launch_directory(
    db: &Connection,
    session: &str,
    run: &str,
) -> Result<Option<(String, Option<String>)>, String> {
    let exists: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='task_checkpoint_context')", [], |row| row.get(0),
    ).map_err(error)?;
    if !exists {
        return Ok(None);
    }
    // The run context contains credentials and prompts. The only fields read
    // here are the two directory fields, bound to both the run and session IDs.
    let saved: Option<(Option<String>, Option<String>)> = db.query_row(
        "SELECT json_extract(document,'$.request.cwd'), json_extract(document,'$.request.additionalDirectories')
         FROM task_checkpoint_context
         WHERE run_id=?1 AND session_id=?2 AND json_valid(document)
           AND json_extract(document,'$.request.runId')=?1 AND json_extract(document,'$.request.sessionId')=?2",
        params![run, session], |row| Ok((row.get(0)?, row.get(1)?)),
    ).optional().map_err(error)?;
    Ok(saved.and_then(|(cwd, additional)| {
        cwd.filter(|path| usable_path(path))
            .map(|path| (path, additional))
    }))
}

fn usable_path(path: &str) -> bool {
    Path::new(path).is_absolute() && path.len() <= 16000 && !path.chars().any(char::is_control)
}

fn apply_directory(
    site: &mut Site,
    directory: String,
    additional: impl IntoIterator<Item = String>,
    source: &str,
) {
    if !usable_path(&directory) {
        return;
    }
    for path in additional.into_iter().take(64) {
        if usable_path(&path) && path != directory && !site.additional_directories.contains(&path) {
            site.additional_directories.push(path);
        }
    }
    site.directory = Some(directory);
    site.location_source = Some(source.into());
}

fn apply_json_directory(
    site: &mut Site,
    directory: String,
    additional: Option<&str>,
    source: &str,
) {
    let paths: Vec<String> = additional
        .and_then(|raw| serde_json::from_str(raw).ok())
        .unwrap_or_default();
    apply_directory(site, directory, paths, source);
}

fn control_receipt(
    db: &Connection,
    item: &Item,
    session: &str,
) -> Result<Option<Verification>, String> {
    if let Some(command) = &item.control_pending {
        let at: Option<i64> = db.query_row(
            "SELECT updated_at FROM host_commands WHERE command_id=?1 AND session_id=?2 AND kind='task-inbox.control' AND status='accepted'",
            params![command, session], |row| row.get(0),
        ).optional().map_err(error)?;
        if let Some(at) = at {
            return Ok(Some(Verification::new("control", "stopping", at)));
        }
    }
    let receipt: Option<(String, i64)> = db
        .query_row(
            "SELECT status,updated_at FROM host_commands
         WHERE session_id=?1 AND kind='task-inbox.control' AND status IN ('succeeded','failed')
           AND json_extract(result,'$.action')='stop' AND json_extract(result,'$.taskId')=?2
           AND json_extract(result,'$.runId') IS ?3
         ORDER BY updated_at DESC, rowid DESC LIMIT 1",
            params![session, item.id, item.run_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(error)?;
    Ok(receipt.map(|(status, at)| {
        Verification::new(
            "control",
            if status == "succeeded" {
                "stopped"
            } else {
                "stop-unconfirmed"
            },
            at,
        )
    }))
}

fn run_receipt(
    db: &Connection,
    item: &Item,
    session: &str,
    run: &str,
) -> Result<Option<Verification>, String> {
    if let Some(waiting @ ("permission" | "question")) = item.execution_waiting.as_deref() {
        let at: Option<i64> = db.query_row(
            "SELECT a.at FROM host_events a
             WHERE a.command_id=?1 AND a.session_id=?2 AND a.kind='agent.approval'
                 AND NOT EXISTS (SELECT 1 FROM host_events r WHERE r.command_id=a.command_id
                    AND r.kind='agent.approval_resolved' AND json_extract(r.data,'$.id')=json_extract(a.data,'$.id') AND r.sequence>a.sequence)
             ORDER BY a.sequence DESC LIMIT 1",
            params![run, session], |row| row.get(0),
        ).optional().map_err(error)?;
        if let Some(at) = at {
            return Ok(Some(Verification::new("run", waiting, at)));
        }
    }
    db.query_row(
        "SELECT status,updated_at FROM host_commands WHERE command_id=?1 AND session_id=?2 AND kind='agent.run'",
        params![run, session], |row| Ok(Verification::new("run", row.get::<_, String>(0)?, row.get(1)?)),
    ).optional().map_err(error)
}

pub(super) fn project_on(db: &Connection, item: &mut Item, full: bool) -> Result<(), String> {
    item.execution_site = None;
    let Some(session) = item
        .session_id
        .as_deref()
        .filter(|_| item.state == "started" && item.execution_linked)
    else {
        return Ok(());
    };
    let mut site = Site {
        run_id: item.run_id.clone(),
        isolation: "unknown".into(),
        ..Default::default()
    };
    if let Some(run) = item.run_id.as_deref() {
        site.verification = run_receipt(db, item, session, run)?;
        if full {
            if let Some((cwd, additional)) = launch_directory(db, session, run)? {
                apply_json_directory(&mut site, cwd, additional.as_deref(), "launch");
            }
        }
        if site.verification.is_none() || (full && site.directory.is_none()) {
            if let Some(receipt) = queue_receipt(db, session, run, full)? {
                if site.verification.is_none() {
                    site.verification =
                        Some(Verification::new("queue", receipt.status, receipt.at));
                }
                if site.directory.is_none() {
                    if let Some(cwd) = receipt.cwd {
                        apply_json_directory(
                            &mut site,
                            cwd,
                            receipt.additional.as_deref(),
                            "queue",
                        );
                    }
                }
            }
        }
    }
    if let Some(receipt) = control_receipt(db, item, session)? {
        if receipt.status == "stopping"
            || site
                .verification
                .as_ref()
                .is_none_or(|run| run.at <= receipt.at)
        {
            site.verification = Some(receipt);
        }
    }
    if full {
        if let Some(workspace) = item.management.workspace.as_ref() {
            if site.directory.is_none() {
                apply_directory(
                    &mut site,
                    workspace.path.clone(),
                    workspace.additional.iter().map(|entry| entry.path.clone()),
                    "workspace",
                );
            }
            // Compare against the recorded workspace, never a new draft path.
            if site.directory.as_deref() == Some(workspace.path.as_str()) {
                site.isolation = match workspace.kind.as_str() {
                    "project" => "project",
                    "worktree" => "worktree",
                    _ if workspace.custom => "custom",
                    "directory" => "directory",
                    _ => "unknown",
                }
                .into();
            }
        }
    }
    if site.directory.is_some() || site.verification.is_some() {
        item.execution_site = Some(site);
    }
    Ok(())
}

pub(super) async fn after_command(store: HostStore, mut item: Item) -> Item {
    if item.state != "started" || !item.execution_linked || item.source.id == "deleted" {
        return item;
    }
    let mut observed = item.clone();
    // The command has already committed. A read error here must not turn it
    // into a failed operation or lead to another dispatch on user retry.
    if let Ok(Some(site)) = tokio::task::spawn_blocking(move || {
        let mut connection = store.connection().ok()?;
        let db = connection.transaction().ok()?;
        project_on(&db, &mut observed, true).ok()?;
        observed.execution_site
    })
    .await
    {
        item.execution_site = Some(site);
    }
    item
}
