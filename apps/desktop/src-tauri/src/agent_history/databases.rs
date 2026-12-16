use super::{
    files,
    parse::{self, Transcript},
    Candidate,
};
use crate::types::Agent;
use rusqlite::{params, types::ValueRef, Connection, OpenFlags};
use serde_json::{json, Map, Value};
use std::{
    collections::{HashMap, HashSet},
    path::Path,
};

fn open(path: &Path) -> Result<Connection, String> {
    files::version(path)?;
    let db = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|e| e.to_string())?;
    db.busy_timeout(std::time::Duration::from_millis(500))
        .map_err(|e| e.to_string())?;
    db.execute_batch("BEGIN DEFERRED")
        .map_err(|e| e.to_string())?;
    Ok(db)
}
fn tables(db: &Connection) -> Result<HashSet<String>, String> {
    let mut q = db
        .prepare("SELECT name FROM sqlite_master WHERE type='table'")
        .map_err(|e| e.to_string())?;
    let rows = q.query_map([], |r| r.get(0)).map_err(|e| e.to_string())?;
    rows.collect::<Result<_, _>>().map_err(|e| e.to_string())
}
fn columns(db: &Connection, table: &str) -> Result<HashSet<String>, String> {
    let mut q = db
        .prepare(&format!("PRAGMA table_info(\"{table}\")"))
        .map_err(|e| e.to_string())?;
    let rows = q.query_map([], |r| r.get(1)).map_err(|e| e.to_string())?;
    rows.collect::<Result<_, _>>().map_err(|e| e.to_string())
}
fn query(db: &Connection, sql: &str, id: Option<&str>) -> Result<Vec<Value>, String> {
    let mut statement = db.prepare(sql).map_err(|e| e.to_string())?;
    let names = statement
        .column_names()
        .map(|s| s.to_string())
        .collect::<Vec<_>>();
    let mut rows = if let Some(id) = id {
        statement.query(params![id])
    } else {
        statement.query([])
    }
    .map_err(|e| e.to_string())?;
    let mut result = Vec::new();
    let mut total = 0usize;
    while let Some(row) = rows.next().map_err(|e| e.to_string())? {
        let mut value = Map::new();
        for (i, name) in names.iter().enumerate() {
            let v = match row.get_ref(i).map_err(|e| e.to_string())? {
                ValueRef::Null => Value::Null,
                ValueRef::Integer(n) => json!(n),
                ValueRef::Real(n) => json!(n),
                ValueRef::Text(raw) | ValueRef::Blob(raw) => {
                    total += raw.len();
                    if total > 64 * 1024 * 1024 {
                        return Err(
                            "数据库历史超过单次读取范围，请通过 Agent 会话接口导入。".into()
                        );
                    }
                    if let Ok(s) = std::str::from_utf8(raw) {
                        json!(s)
                    } else {
                        use base64::Engine;
                        json!({"base64":base64::engine::general_purpose::STANDARD.encode(raw)})
                    }
                }
            };
            value.insert(name.clone(), v);
        }
        result.push(Value::Object(value));
        if result.len() > 50_000 {
            return Err("数据库记录过多，请分批导入。".into());
        }
    }
    Ok(result)
}
fn decode(value: &mut Value) {
    for key in ["data", "content", "tool_calls", "value", "conversation"] {
        if let Some(s) = value[key].as_str() {
            if let Ok(v) = serde_json::from_str::<Value>(s) {
                value[key] = v;
            }
        }
    }
}
fn session_table(tables: &HashSet<String>) -> Option<&'static str> {
    ["sessions", "session", "conversations_v2", "conversations"]
        .into_iter()
        .find(|s| tables.contains(*s))
}

fn message_clocks(
    db: &Connection,
    tables: &HashSet<String>,
    id: Option<&str>,
) -> Result<HashMap<String, String>, String> {
    let Some(table) = ["messages", "message"]
        .into_iter()
        .find(|s| tables.contains(*s))
    else {
        return Ok(HashMap::new());
    };
    let cols = columns(db, table)?;
    let key = ["session_id", "sessionID", "conversation_id"]
        .into_iter()
        .find(|s| cols.contains(*s))
        .ok_or("消息表缺少会话标识")?;
    let clock = [
        "updated_at",
        "time_updated",
        "timestamp",
        "time_created",
        "created_at",
        "id",
    ]
    .into_iter()
    .find(|s| cols.contains(*s))
    .unwrap_or("rowid");
    let filter = if id.is_some() {
        format!("WHERE \"{key}\"=?1")
    } else {
        String::new()
    };
    let active = if cols.contains("is_active") {
        ",SUM(is_active) AS active"
    } else {
        ""
    };
    let rows=query(db,&format!("SELECT \"{key}\" AS owner,COUNT(*) AS count,MAX(\"{clock}\") AS updated{active} FROM \"{table}\" {filter} GROUP BY \"{key}\""),id)?;
    Ok(rows
        .into_iter()
        .filter_map(|row| {
            row["owner"]
                .as_str()
                .map(|owner| (owner.to_owned(), row.to_string()))
        })
        .collect())
}
fn revision(row: &Value, id: &str, clocks: &HashMap<String, String>) -> String {
    // shortcut: native metadata and append clocks track CLI writes; direct SQL edits need content digests.
    super::hash(&format!(
        "{}\0{}",
        row,
        clocks.get(id).map(String::as_str).unwrap_or("")
    ))
}

pub(super) fn list(agent: &Agent, path: &Path) -> Result<Vec<Candidate>, String> {
    let db = open(path)?;
    let tables = tables(&db)?;
    let version = files::version(path)?;
    if tables.contains("meta") && tables.contains("blobs") {
        let rows = query(&db, "SELECT value FROM meta WHERE key='0'", None)?;
        let raw = rows
            .first()
            .and_then(|v| v["value"].as_str())
            .ok_or("Cursor 历史缺少元数据")?;
        let meta = serde_json::from_str::<Value>(raw)
            .ok()
            .or_else(|| {
                let bytes = (0..raw.len())
                    .step_by(2)
                    .map(|i| {
                        raw.get(i..i + 2)
                            .and_then(|s| u8::from_str_radix(s, 16).ok())
                    })
                    .collect::<Option<Vec<_>>>()?;
                serde_json::from_slice(&bytes).ok()
            })
            .ok_or("Cursor 历史元数据格式无效")?;
        let id = parse::string(&meta, &["agentId", "id"]);
        return Ok(vec![Candidate::database(
            agent,
            path,
            if id.is_empty() { "cursor" } else { id },
            parse::string(&meta, &["name", "title"]).into(),
            String::new(),
            files::modified(path),
            version,
        )]);
    }
    let table = session_table(&tables).ok_or("未识别到可导入的会话表，可使用 Agent 会话接口。")?;
    let clocks = message_clocks(&db, &tables, None)?;
    let mut out = Vec::new();
    for mut row in query(&db, &format!("SELECT * FROM \"{table}\" LIMIT 5001"), None)? {
        decode(&mut row);
        let nested = row
            .get("value")
            .filter(|v| v.is_object())
            .or_else(|| row.get("conversation").filter(|v| v.is_object()));
        let meta = nested.unwrap_or(&row);
        let id = parse::string(&row, &["id", "session_id", "conversation_id", "key"]);
        if id.is_empty() {
            continue;
        }
        let title = parse::string(meta, &["title", "name", "summary"]);
        let cwd = parse::string(meta, &["cwd", "directory", "working_directory"]);
        let time = ["updated_at", "time_updated", "created_at", "time_created"]
            .iter()
            .find_map(|k| parse::timestamp(&meta[*k]))
            .unwrap_or_else(|| files::modified(path));
        out.push(Candidate::database(
            agent,
            path,
            id,
            if title.is_empty() {
                id.into()
            } else {
                title.into()
            },
            cwd.into(),
            time,
            revision(&row, id, &clocks),
        ));
    }
    if out.len() > 5000 {
        return Err("数据库包含超过 5000 个会话，请通过 Agent 的分页接口导入。".into());
    }
    Ok(out)
}

pub(super) fn read(
    path: &Path,
    id: &str,
    expected: Option<&str>,
    parser: &mut Transcript,
) -> Result<(), String> {
    let db = open(path)?;
    let tables = tables(&db)?;
    if tables.contains("meta") && tables.contains("blobs") {
        let before = files::version(path)?;
        if expected.is_some_and(|v| v != before) {
            return Err("来源历史已变化，请重新扫描。".into());
        }
        cursor(&db, parser)?;
        if before != files::version(path)? {
            return Err("读取期间来源历史发生变化，请重新扫描。".into());
        }
        return Ok(());
    }
    let table = session_table(&tables).ok_or("会话表不存在")?;
    let cols = columns(&db, table)?;
    let key = ["id", "session_id", "conversation_id", "key"]
        .into_iter()
        .find(|s| cols.contains(*s))
        .ok_or("会话表缺少标识")?;
    let mut session = query(
        &db,
        &format!("SELECT * FROM \"{table}\" WHERE \"{key}\"=?1"),
        Some(id),
    )?
    .into_iter()
    .next()
    .ok_or("会话已不存在")?;
    decode(&mut session);
    let clocks = message_clocks(&db, &tables, Some(id))?;
    if expected.is_some_and(|v| v != revision(&session, id, &clocks)) {
        return Err("来源会话已变化，请重新扫描后导入。".into());
    }
    for key in ["value", "conversation", "data"] {
        if session[key].is_object() {
            parser.push(session[key].clone())?;
        }
    }
    let message_table = ["messages", "message"]
        .into_iter()
        .find(|s| tables.contains(*s));
    let Some(message_table) = message_table else {
        return Ok(());
    };
    let cols = columns(&db, message_table)?;
    let key = ["session_id", "sessionID", "conversation_id"]
        .into_iter()
        .find(|s| cols.contains(*s))
        .ok_or("消息表缺少会话标识")?;
    let order = ["time_created", "timestamp", "created_at", "id"]
        .into_iter()
        .find(|s| cols.contains(*s))
        .unwrap_or("rowid");
    let active = if cols.contains("is_active") {
        " AND is_active=1"
    } else {
        ""
    };
    let mut parts = HashMap::<String, Vec<Value>>::new();
    if tables.contains("part") {
        for mut part in query(&db,&format!("SELECT p.* FROM part p JOIN \"{message_table}\" m ON p.message_id=m.id WHERE m.\"{key}\"=?1 ORDER BY p.time_created,p.id"),Some(id))?{
            decode(&mut part);let owner=parse::string(&part,&["message_id"]).to_owned();parts.entry(owner).or_default().push(part["data"].clone());
        }
    }
    for mut row in query(
        &db,
        &format!(
            "SELECT * FROM \"{message_table}\" WHERE \"{key}\"=?1{active} ORDER BY \"{order}\""
        ),
        Some(id),
    )? {
        decode(&mut row);
        let mut value = if row["data"].is_object() {
            row["data"].clone()
        } else {
            row.clone()
        };
        if value.get("timestamp").is_none() {
            for key in ["time_created", "timestamp", "created_at"] {
                if parse::timestamp(&row[key]).is_some() {
                    value["timestamp"] = row[key].clone();
                    break;
                }
            }
        }
        if tables.contains("part") {
            let id = parse::string(&row, &["id"]);
            value["parts"] = json!(parts.remove(id).unwrap_or_default());
        }
        parser.push(value)?;
    }
    Ok(())
}

fn cursor(db: &Connection, parser: &mut Transcript) -> Result<(), String> {
    let mut meta = query(db, "SELECT value FROM meta WHERE key='0'", None)?
        .into_iter()
        .next()
        .ok_or("Cursor 元数据缺失")?;
    let raw = meta["value"].as_str().ok_or("Cursor 元数据无效")?;
    let decoded = serde_json::from_str::<Value>(raw)
        .ok()
        .or_else(|| {
            let bytes = (0..raw.len())
                .step_by(2)
                .map(|i| {
                    raw.get(i..i + 2)
                        .and_then(|s| u8::from_str_radix(s, 16).ok())
                })
                .collect::<Option<Vec<_>>>()?;
            serde_json::from_slice(&bytes).ok()
        })
        .ok_or("Cursor 元数据无效")?;
    meta["value"] = decoded;
    parser.push(meta["value"].clone())?;
    let root = parse::string(&meta["value"], &["latestRootBlobId"]);
    let blob = query(db, "SELECT data FROM blobs WHERE id=?1", Some(root))?
        .into_iter()
        .next()
        .ok_or("Cursor 历史根节点缺失")?;
    let bytes = if let Some(s) = blob["data"].as_str() {
        s.as_bytes().to_vec()
    } else {
        use base64::Engine;
        base64::engine::general_purpose::STANDARD
            .decode(blob["data"]["base64"].as_str().ok_or("Cursor 根节点无效")?)
            .map_err(|e| e.to_string())?
    };
    for (field, value) in protobuf(&bytes)? {
        if field == 9 {
            if let Ok(uri) = String::from_utf8(value.clone()) {
                if let Ok(uri) = reqwest::Url::parse(&uri) {
                    if let Ok(path) = uri.to_file_path() {
                        parser.cwd = path.to_string_lossy().into();
                    }
                }
            }
        }
        if field != 1 {
            continue;
        }
        let id = value.iter().map(|b| format!("{b:02x}")).collect::<String>();
        let row = query(db, "SELECT data FROM blobs WHERE id=?1", Some(&id))?
            .into_iter()
            .next()
            .ok_or("Cursor 历史消息缺失")?;
        let raw = row["data"].as_str().ok_or("Cursor 消息不是有效文本")?;
        parser.push(serde_json::from_str(raw).map_err(|e| e.to_string())?)?;
    }
    Ok(())
}

fn protobuf(bytes: &[u8]) -> Result<Vec<(u64, Vec<u8>)>, String> {
    fn integer(bytes: &[u8], at: &mut usize) -> Result<u64, String> {
        let mut value = 0;
        for shift in (0..63).step_by(7) {
            let b = *bytes.get(*at).ok_or("历史根节点不完整")?;
            *at += 1;
            value |= ((b & 127) as u64) << shift;
            if b & 128 == 0 {
                return Ok(value);
            }
        }
        Err("历史根节点整数无效".into())
    }
    let mut at = 0;
    let mut out = Vec::new();
    while at < bytes.len() {
        let tag = integer(bytes, &mut at)?;
        let size = match tag & 7 {
            0 => {
                integer(bytes, &mut at)?;
                continue;
            }
            1 => 8,
            2 => usize::try_from(integer(bytes, &mut at)?).map_err(|e| e.to_string())?,
            5 => 4,
            _ => return Err("历史根节点格式不支持".into()),
        };
        let end = at
            .checked_add(size)
            .filter(|n| *n <= bytes.len())
            .ok_or("历史根节点不完整")?;
        if tag & 7 == 2 {
            out.push((tag >> 3, bytes[at..end].to_vec()));
        }
        at = end;
    }
    Ok(out)
}
