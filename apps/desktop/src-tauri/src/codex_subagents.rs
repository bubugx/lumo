//! Read the Codex history owned by a Lumo conversation. The spawn index also
//! covers collaboration calls whose app-server notifications were absent.
use crate::Hub;
use rusqlite::{Connection, OpenFlags};
use serde::Serialize;
use serde_json::Value;
use std::{
    collections::{HashSet, VecDeque},
    fs::{self, File},
    io::{BufRead, BufReader, Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    time::Duration,
};
use tauri::State;

const MAX_ROLLOUT_SCAN: u64 = 48 * 1024 * 1024;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Child {
    id: String,
    name: String,
    agent_role: String,
    model: String,
    reasoning_effort: String,
    state: &'static str,
    task: String,
    result: String,
    activity: VecDeque<Activity>,
}

#[derive(Serialize)]
struct Activity {
    kind: &'static str,
    text: String,
}

fn account_databases(root: &Path) -> Vec<PathBuf> {
    let mut homes = vec![root.join("codex")];
    homes.extend(
        fs::read_dir(root.join("instances"))
            .into_iter()
            .flatten()
            .filter_map(Result::ok)
            .filter(|entry| {
                entry.file_type().is_ok_and(|kind| kind.is_dir())
                    && uuid::Uuid::parse_str(&entry.file_name().to_string_lossy()).is_ok()
            })
            .map(|entry| entry.path().join("codex")),
    );
    homes
        .iter()
        .filter_map(|home| {
            fs::read_dir(home)
                .ok()?
                .filter_map(Result::ok)
                .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_file()))
                .filter_map(|entry| {
                    let name = entry.file_name();
                    let version: u32 = name
                        .to_str()?
                        .strip_prefix("state_")?
                        .strip_suffix(".sqlite")?
                        .parse()
                        .ok()?;
                    Some((version, entry.path()))
                })
                .max_by_key(|(version, _)| *version)
                .map(|(_, path)| path)
        })
        .collect()
}

fn string<'a>(value: &'a Value, key: &str) -> &'a str {
    value[key].as_str().unwrap_or_default()
}

fn content_text(value: &Value, limit: usize) -> String {
    let mut text = String::new();
    for part in value.as_array().into_iter().flatten() {
        let content = string(part, "text");
        if !content.is_empty() && text.len() < limit {
            if !text.is_empty() {
                text.push('\n');
            }
            text.push_str(&bounded(content, limit - text.len()));
        }
    }
    text
}

fn bounded(value: &str, limit: usize) -> String {
    value[..value.floor_char_boundary(value.len().min(limit))].to_owned()
}

fn read_line(reader: &mut impl BufRead, line: &mut Vec<u8>, limit: u64) -> std::io::Result<bool> {
    line.clear();
    let read = reader.take(limit).read_until(b'\n', line)?;
    if read as u64 == limit && !line.ends_with(b"\n") {
        reader.skip_until(b'\n')?;
        line.clear();
    }
    Ok(read != 0)
}

fn read_rollout(
    home: &Path,
    path: &Path,
    parent: &str,
    agent_path: &str,
    child: &mut Child,
    detail: bool,
) {
    let Some(mut reader) = path
        .canonicalize()
        .ok()
        .filter(|path| {
            ["sessions", "archived_sessions"]
                .iter()
                .any(|name| path.starts_with(home.join(name)))
                && path.extension().is_some_and(|ext| ext == "jsonl")
                && path.is_file()
        })
        .and_then(|path| File::open(path).ok())
        .map(BufReader::new)
    else {
        return;
    };

    let mut line = Vec::new();
    if !read_line(&mut reader, &mut line, 256 * 1024).unwrap_or(false) {
        return;
    }
    let Ok(meta) = serde_json::from_slice::<Value>(&line) else {
        return;
    };
    let meta = &meta["payload"];
    let spawn = &meta["source"]["subagent"]["thread_spawn"];
    if meta["id"] != child.id || spawn["parent_thread_id"] != parent {
        return;
    }
    child.agent_role = bounded(string(spawn, "agent_role").trim(), 120);

    // Most roster reads only need the latest portion of each child's history.
    const TAIL: u64 = 768 * 1024;
    let length = reader.get_ref().metadata().map_or(0, |meta| meta.len());
    let from_tail = !detail && length > TAIL && reader.seek(SeekFrom::End(-(TAIL as i64))).is_ok();
    if from_tail {
        let _ = reader.skip_until(b'\n');
    }
    read_turns(&mut reader, &mut line, agent_path, child, detail);
    // A long turn can start before the tail and finish within it.
    if from_tail
        && length <= MAX_ROLLOUT_SCAN
        && child.state == "unknown"
        && reader.rewind().is_ok()
    {
        read_turns(&mut reader, &mut line, agent_path, child, false);
    }
}

fn read_turns(
    reader: &mut impl BufRead,
    line: &mut Vec<u8>,
    agent_path: &str,
    child: &mut Child,
    detail: bool,
) {
    // A forked rollout can contain a copy of the parent's conversation.
    // Only a turn attributed to this child may establish the start of its work.
    let parent_path = agent_path.rsplit_once('/').map_or("", |(path, _)| path);
    let mut own = false;
    let mut turn = String::new();
    let mut reader = reader.take(MAX_ROLLOUT_SCAN);
    while read_line(&mut reader, line, 1024 * 1024).unwrap_or(false) {
        let lifecycle = std::str::from_utf8(line).is_ok_and(|line| line.contains("\"event_msg\""));
        if !detail && !lifecycle {
            continue;
        }
        let Ok(row) = serde_json::from_slice::<Value>(line) else {
            continue;
        };
        let value = &row["payload"];
        let kind = string(value, "type");
        if lifecycle && row["type"] == "event_msg" {
            match kind {
                "task_started" => {
                    let from = string(&value["turn_attribution"], "initiating_agent_path");
                    own |= !parent_path.is_empty()
                        && from == parent_path
                        && value["turn_attribution"]["parent_turn_id"].is_string();
                    if own {
                        turn = string(value, "turn_id").into();
                        child.state = "running";
                        child.result.clear();
                    }
                }
                "task_complete" | "turn_aborted"
                    if own && !turn.is_empty() && value["turn_id"] == turn =>
                {
                    child.state = if kind == "task_complete" {
                        "completed"
                    } else {
                        "interrupted"
                    };
                    if detail && value["last_agent_message"].is_string() {
                        child.result = bounded(string(value, "last_agent_message"), 24 * 1024);
                    }
                }
                _ => {}
            }
        }
        if !detail || !own || row["type"] != "response_item" {
            continue;
        }
        match kind {
            "agent_message"
                if child.task.is_empty()
                    && value["author"] == parent_path
                    && value["recipient"] == agent_path =>
            {
                child.task = content_text(&value["content"], 24 * 1024);
            }
            "message" if value["role"] == "assistant" => {
                let text = content_text(&value["content"], 24 * 1024);
                if value["phase"] == "final_answer" {
                    child.result = text;
                } else {
                    push_activity(&mut child.activity, "message", bounded(&text, 2500));
                }
            }
            "function_call" | "custom_tool_call" => {
                push_activity(
                    &mut child.activity,
                    "tool",
                    bounded(string(value, "name"), 180),
                );
            }
            _ => {}
        }
    }
    if reader.limit() == 0 {
        child.state = "unknown";
        child.result.clear();
    }
}

fn push_activity(activity: &mut VecDeque<Activity>, kind: &'static str, text: String) {
    if !text.is_empty() {
        if activity.len() == 24 {
            activity.pop_front();
        }
        activity.push_back(Activity { kind, text });
    }
}

fn children(
    db: &Path,
    parents: &HashSet<String>,
    selected: Option<&str>,
) -> rusqlite::Result<Vec<Child>> {
    let Ok(db) = db.canonicalize() else {
        return Ok(Vec::new());
    };
    let home = db.parent().unwrap_or_else(|| Path::new(""));
    let connection = Connection::open_with_flags(&db, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    connection.busy_timeout(Duration::from_millis(150))?;
    let mut query = connection.prepare(
        "SELECT e.child_thread_id, e.status, t.agent_path, t.agent_nickname, t.model,
                t.reasoning_effort, t.rollout_path
         FROM thread_spawn_edges e LEFT JOIN threads t ON t.id=e.child_thread_id
         WHERE e.parent_thread_id=?1 AND (?2 IS NULL OR e.child_thread_id=?2)
         ORDER BY e.rowid",
    )?;
    let mut result = Vec::new();
    let mut parents = parents.iter().collect::<Vec<_>>();
    parents.sort_unstable();
    for parent in parents {
        let mut rows = query.query((parent, selected))?;
        while let Some(row) = rows.next()? {
            let id: String = row.get(0)?;
            if parent == &id {
                continue;
            }
            let path: Option<String> = row.get(2)?;
            let name: Option<String> = row.get(3)?;
            let model: Option<String> = row.get(4)?;
            let effort: Option<String> = row.get(5)?;
            let rollout: Option<String> = row.get(6)?;
            let path = path.unwrap_or_default();
            let label = path
                .rsplit('/')
                .next()
                .filter(|label| !label.is_empty())
                .or(name.as_deref())
                .unwrap_or("Codex");
            let mut child = Child {
                id,
                name: label.into(),
                agent_role: String::new(),
                model: model.unwrap_or_default(),
                reasoning_effort: effort.unwrap_or_default(),
                state: "unknown",
                task: String::new(),
                result: String::new(),
                activity: VecDeque::new(),
            };
            if let Some(rollout) = rollout {
                read_rollout(
                    home,
                    Path::new(&rollout),
                    parent,
                    &path,
                    &mut child,
                    selected.is_some(),
                );
            }
            if matches!(child.state, "unknown" | "running") && row.get::<_, String>(1)? == "closed"
            {
                child.state = "closed";
            }
            result.push(child);
        }
    }
    Ok(result)
}

#[tauri::command]
pub(crate) async fn read_codex_subagents(
    state: State<'_, Hub>,
    session_id: String,
    child_id: Option<String>,
) -> Result<Vec<Child>, String> {
    crate::data_paths::valid_id(&session_id)?;
    let root = state
        .file
        .parent()
        .ok_or("应用目录不存在")?
        .join("agent-state");
    let host = state.host.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let db = host.connection()?;
        // Live receipts cover in-flight runs. Command outcomes survive event prefix compaction.
        let mut query = db
            .prepare(
                "SELECT json_extract(data,'$.id') FROM host_events
             WHERE session_id=?1 AND kind='agent.session'
             UNION SELECT json_extract(result,'$.nativeBoundary.threadId') FROM host_commands
             WHERE session_id=?1 AND kind='agent.run'
               AND json_extract(result,'$.nativeBoundary.protocol')='codex'",
            )
            .map_err(|err| err.to_string())?;
        let parents: HashSet<String> = query
            .query_map([session_id], |row| row.get::<_, Option<String>>(0))
            .map_err(|err| err.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|err| err.to_string())?
            .into_iter()
            .flatten()
            .filter(|id| uuid::Uuid::parse_str(id).is_ok())
            .collect();
        if parents.is_empty() {
            return Ok(Vec::new());
        }
        let mut seen = HashSet::new();
        let mut result = Vec::new();
        for db in account_databases(&root) {
            // Older databases may predate the spawn index.
            match children(&db, &parents, child_id.as_deref()) {
                Ok(children) => result.extend(
                    children
                        .into_iter()
                        .filter(|child| seen.insert(child.id.clone())),
                ),
                Err(rusqlite::Error::SqliteFailure(failure, _))
                    if matches!(
                        failure.code,
                        rusqlite::ErrorCode::DatabaseBusy | rusqlite::ErrorCode::DatabaseLocked
                    ) =>
                {
                    return Err("Codex 子智能体记录正在更新，请稍后重试。".into());
                }
                Err(_) => {}
            }
        }
        Ok(result)
    })
    .await
    .map_err(|err| err.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::io::Write;

    #[test]
    fn roster_keeps_a_terminal_state_when_child_turn_exceeds_the_tail_window() {
        let root = crate::data_paths::scratch("codex-subagent-long-turn").unwrap();
        let sessions = root.path().join("sessions");
        fs::create_dir(&sessions).unwrap();
        let rollout = sessions.join("long.jsonl");
        let mut file = File::create(&rollout).unwrap();
        for row in [
            json!({"type":"session_meta","payload":{"id":"child","source":{"subagent":{
                "thread_spawn":{"parent_thread_id":"parent","agent_role":"reviewer"}
            }}}}),
            json!({"type":"event_msg","payload":{"type":"task_started","turn_id":"child-turn",
                "turn_attribution":{"parent_turn_id":"parent-turn","initiating_agent_path":"/root"}}}),
            json!({"type":"response_item","payload":{"type":"function_call_output","output":"a".repeat(800 * 1024)}}),
            json!({"type":"event_msg","payload":{"type":"task_complete","turn_id":"child-turn","last_agent_message":"Reviewed"}}),
        ] {
            writeln!(&mut file, "{row}").unwrap();
        }
        drop(file);

        let db = root.path().join("state_5.sqlite");
        let connection = Connection::open(&db).unwrap();
        connection.execute_batch(
            "CREATE TABLE thread_spawn_edges(parent_thread_id TEXT, child_thread_id TEXT, status TEXT);
             CREATE TABLE threads(id TEXT PRIMARY KEY, agent_path TEXT, agent_nickname TEXT,
                model TEXT, reasoning_effort TEXT, rollout_path TEXT);
             INSERT INTO thread_spawn_edges VALUES ('parent', 'child', 'open');",
        ).unwrap();
        connection.execute(
            "INSERT INTO threads (id, agent_path, rollout_path) VALUES ('child', '/root/review', ?1)",
            [rollout.to_str().unwrap()],
        ).unwrap();

        let parents = HashSet::from(["parent".into()]);
        let roster = children(&db, &parents, None).unwrap();
        let detail = children(&db, &parents, Some("child")).unwrap();
        assert_eq!(detail[0].result, "Reviewed");
        assert_eq!(roster[0].state, detail[0].state);
        assert_eq!(roster[0].state, "completed");
    }
}
