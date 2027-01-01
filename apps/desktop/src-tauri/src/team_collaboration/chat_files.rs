//! File chunks are transferred on the existing authenticated team route.
use super::{chat, client, domain, edge};
use base64::{engine::general_purpose::STANDARD, Engine};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

// Base64 and the draft must fit in the local Host's 4 MiB frame.
pub(super) const LIMIT: usize = 2 * 1024 * 1024;
pub(super) const CHUNK: usize = 128 * 1024;
pub(super) const COUNT: usize = 4;
const RETENTION: i64 = 24 * 60 * 60 * 1000;

#[derive(Clone, Deserialize, Serialize)]
pub(super) struct File {
    name: String,
    pub(super) size: usize,
    pub(super) mime: String,
}

#[derive(Deserialize)]
pub(super) struct Upload {
    name: String,
    data: String,
}

fn err(error: rusqlite::Error) -> String {
    error.to_string()
}

pub(super) fn schema(db: &Connection) -> Result<(), String> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS team_chat_details(
            team TEXT NOT NULL,message TEXT NOT NULL,details TEXT NOT NULL,PRIMARY KEY(team,message));
         CREATE TABLE IF NOT EXISTS team_chat_files(
            team TEXT NOT NULL,message TEXT NOT NULL,author TEXT NOT NULL,
            file INTEGER NOT NULL,part INTEGER NOT NULL,bytes BLOB NOT NULL,at INTEGER NOT NULL,
            PRIMARY KEY(team,message,author,file,part));",
    ).map_err(err)?;
    super::comment_files::schema(db)
}

pub(super) fn save_details(
    db: &Connection,
    team: &str,
    message: &str,
    details: &Value,
) -> Result<(), String> {
    db.execute("INSERT INTO team_chat_details VALUES(?1,?2,?3) ON CONFLICT(team,message) DO UPDATE SET details=excluded.details",
        params![team,message,details.to_string()]).map_err(err)?;
    Ok(())
}

fn name_valid(name: &str) -> bool {
    !name.trim().is_empty()
        && name != "."
        && name != ".."
        && name.chars().count() <= 200
        && !name
            .chars()
            .any(|ch| ch.is_control() || matches!(ch, '/' | '\\'))
}

fn image_mime(bytes: &[u8]) -> &'static str {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        "image/png"
    } else if bytes.starts_with(b"\xff\xd8\xff") {
        "image/jpeg"
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        "image/gif"
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        "image/webp"
    } else {
        "application/octet-stream"
    }
}

pub(super) fn prepare(uploads: Vec<Upload>) -> Result<(Vec<File>, Vec<Vec<u8>>), String> {
    if uploads.len() > COUNT {
        return Err("一条消息最多发送 4 个附件".into());
    }
    let mut files = Vec::new();
    let mut bytes = Vec::new();
    let mut available = LIMIT;
    for upload in uploads {
        if !name_valid(&upload.name) || upload.data.len() > available.div_ceil(3) * 4 {
            return Err("附件名称无效或超过 2 MiB".into());
        }
        let content = STANDARD.decode(upload.data).map_err(|_| "附件数据无效")?;
        available = available
            .checked_sub(content.len())
            .ok_or("附件总量超过 2 MiB")?;
        if content.is_empty() {
            return Err("无法发送空附件".into());
        }
        files.push(File {
            name: upload.name,
            size: content.len(),
            mime: image_mime(&content).into(),
        });
        bytes.push(content);
    }
    Ok((files, bytes))
}

pub(super) fn bytes(
    db: &Connection,
    team: &str,
    message: &str,
    author: &str,
    file: usize,
    part: usize,
) -> Result<Option<Vec<u8>>, String> {
    db.query_row("SELECT bytes FROM team_chat_files WHERE team=?1 AND message=?2 AND author=?3 AND file=?4 AND part=?5",
        params![team,message,author,file as i64,part as i64], |row| row.get(0)).optional().map_err(err)
}

fn store(
    db: &Connection,
    team: &str,
    message: &str,
    author: &str,
    file: usize,
    part: usize,
    content: &[u8],
) -> Result<(), String> {
    if let Some(prior) = bytes(db, team, message, author, file, part)? {
        return if prior == content {
            Ok(())
        } else {
            Err("附件编号已用于其他内容".into())
        };
    }
    db.execute(
        "INSERT INTO team_chat_files VALUES(?1,?2,?3,?4,?5,?6,?7)",
        params![
            team,
            message,
            author,
            file as i64,
            part as i64,
            content,
            crate::host_store::now() as i64
        ],
    )
    .map_err(err)?;
    Ok(())
}

pub(super) fn stage(
    db: &Connection,
    team: &str,
    message: &str,
    author: &str,
    files: &[Vec<u8>],
) -> Result<(), String> {
    for (file, data) in files.iter().enumerate() {
        for (part, content) in data.chunks(CHUNK).enumerate() {
            store(db, team, message, author, file, part, content)?;
        }
    }
    Ok(())
}

pub(super) fn parse(value: &Value) -> Result<Vec<File>, String> {
    if value.is_null() {
        return Ok(Vec::new());
    }
    let files: Vec<File> = serde_json::from_value(value.clone()).map_err(|_| "附件记录无效")?;
    if files.len() > COUNT
        || files
            .iter()
            .any(|file| !name_valid(&file.name) || file.size == 0 || file.size > LIMIT)
        || files.iter().map(|file| file.size).sum::<usize>() > LIMIT
    {
        return Err("附件名称、数量或大小无效".into());
    }
    Ok(files)
}

pub(super) fn verify(
    db: &Connection,
    team: &str,
    message: &str,
    author: &str,
    files: &mut [File],
) -> Result<(), String> {
    for (index, file) in files.iter_mut().enumerate() {
        let mut query = db
            .prepare(
                "SELECT part, length(bytes) FROM team_chat_files
            WHERE team=?1 AND message=?2 AND author=?3 AND file=?4 ORDER BY part",
            )
            .map_err(err)?;
        let parts = query
            .query_map(params![team, message, author, index as i64], |row| {
                Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?))
            })
            .map_err(err)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(err)?;
        if parts.len() != file.size.div_ceil(CHUNK)
            || parts.iter().enumerate().any(|(part, (position, length))| {
                *position != part as i64 || *length != (file.size - part * CHUNK).min(CHUNK) as i64
            })
        {
            return Err("附件尚未完整上传".into());
        }
        let first = bytes(db, team, message, author, index, 0)?.ok_or("附件尚未完整上传")?;
        file.mime = image_mime(&first).into();
    }
    Ok(())
}

pub(super) fn integer(input: &Value, field: &str, upper: usize) -> Result<usize, String> {
    input[field]
        .as_u64()
        .and_then(|v| usize::try_from(v).ok())
        .filter(|v| *v < upper)
        .ok_or_else(|| "附件编号无效".into())
}

pub(super) fn wire(
    db: &Connection,
    team: &str,
    actor: &str,
    input: &Value,
) -> Result<Value, String> {
    let message = domain::field(input, "messageId")?;
    crate::host_store::valid_id(message)?;
    let file = integer(input, "file", COUNT)?;
    let part = integer(input, "part", LIMIT / CHUNK)?;
    if input["action"] == "put" {
        if db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM team_chat_messages WHERE team=?1 AND id=?2)",
                params![team, message],
                |row| row.get::<_, bool>(0),
            )
            .map_err(err)?
        {
            // A lost acknowledgement can replay the identical staged chunk.
            let previous = bytes(db, team, message, actor, file, part)?.ok_or("消息已经发布")?;
            if STANDARD.encode(previous) != input["data"] {
                return Err("消息已经发布".into());
            }
            return Ok(json!({"stored":true}));
        }
        return put(db, team, message, actor, file, part, input);
    }
    if input["action"] != "get" {
        return Err("未知的群文件操作".into());
    }
    let (author, details) = metadata(db, team, actor, message)?;
    let spec = details.get(file).ok_or("附件不可访问")?;
    if part >= spec.size.div_ceil(CHUNK) {
        return Err("附件编号无效".into());
    }
    let data = bytes(db, team, message, &author, file, part)?.ok_or("附件尚不可用")?;
    Ok(json!({"data":STANDARD.encode(data)}))
}

pub(super) fn put(
    db: &Connection,
    team: &str,
    message: &str,
    actor: &str,
    file: usize,
    part: usize,
    input: &Value,
) -> Result<Value, String> {
    let raw = domain::field(input, "data")?;
    if raw.len() > CHUNK.div_ceil(3) * 4 {
        return Err("附件分段过大".into());
    }
    let content = STANDARD.decode(raw).map_err(|_| "附件数据无效")?;
    let size = integer(input, "size", LIMIT + 1)?;
    let expected = size.saturating_sub(part * CHUNK).min(CHUNK);
    if expected == 0 || content.len() != expected {
        return Err("附件分段长度无效".into());
    }
    db.execute("DELETE FROM team_chat_files WHERE team=?1 AND author=?2 AND at<?3 AND NOT EXISTS(
            SELECT 1 FROM team_chat_messages WHERE team=?1 AND id=team_chat_files.message)
            AND NOT EXISTS(SELECT 1 FROM team_chat_outbox WHERE team=?1 AND id=team_chat_files.message)
            AND NOT EXISTS(SELECT 1 FROM team_task_comment_images WHERE team=?1 AND author=?2 AND upload=team_chat_files.message)",
            params![team,actor,crate::host_store::now() as i64 - RETENTION]).map_err(err)?;
    let staged: i64 = db.query_row("SELECT coalesce(sum(length(bytes)),0) FROM team_chat_files WHERE team=?1 AND author=?2
        AND NOT EXISTS(SELECT 1 FROM team_chat_messages WHERE team=?1 AND id=team_chat_files.message)
        AND NOT EXISTS(SELECT 1 FROM team_task_comment_images WHERE team=?1 AND author=?2 AND upload=team_chat_files.message)",params![team,actor],|row| row.get(0)).map_err(err)?;
    if staged as usize + content.len() > 4 * LIMIT
        && bytes(db, team, message, actor, file, part)?.is_none()
    {
        return Err("待上传附件超过团队成员的暂存限额".into());
    }
    store(db, team, message, actor, file, part, &content)?;
    Ok(json!({"stored":true}))
}

fn metadata(
    db: &Connection,
    team: &str,
    actor: &str,
    message: &str,
) -> Result<(String, Vec<File>), String> {
    let (author, raw): (String, String) = db
        .query_row(
            "SELECT m.author,d.details FROM team_chat_messages m
        JOIN team_chat_details d ON d.team=m.team AND d.message=m.id
        WHERE m.team=?1 AND m.id=?2 AND m.seq>?3",
            params![team, message, chat::boundary(db, team, actor)?],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(err)?
        .ok_or("附件不可访问")?;
    let details: Value = serde_json::from_str(&raw).map_err(|_| "附件记录无效")?;
    Ok((author, parse(&details["attachments"])?))
}

pub(super) async fn remote(
    peer: &edge::Peer,
    operation: &str,
    requests: Vec<Value>,
) -> Result<Vec<Value>, client::ServiceError> {
    let expected = requests.len();
    let responses = client::exchange_many(
        peer,
        &peer.key,
        requests
            .into_iter()
            .map(|request| json!({(operation):request}))
            .collect(),
    )
    .await?;
    let mut results = Vec::with_capacity(expected);
    for response in responses {
        if response["revoked"] == true {
            return Err(client::ServiceError::rejected("团队成员授权已撤销"));
        }
        if let Some(error) = response["error"].as_str() {
            return Err(client::ServiceError::rejected(error));
        }
        results.push(
            response
                .get("result")
                .cloned()
                .ok_or_else(|| client::ServiceError::rejected("团队节点不支持此附件操作"))?,
        );
    }
    if results.len() != expected {
        return Err(client::ServiceError::offline("群附件传输不完整"));
    }
    Ok(results)
}

pub(super) async fn upload(
    store: &crate::host_store::HostStore,
    team: &str,
    actor: &str,
    message: &str,
    command: &Value,
) -> Result<(), client::ServiceError> {
    let files = parse(&command["attachments"]).map_err(client::ServiceError::rejected)?;
    if files.is_empty() {
        return Ok(());
    }
    let Some(peer) = edge::peers(store)
        .map_err(client::ServiceError::offline)?
        .into_iter()
        .find(|p| p.team == team)
    else {
        return Ok(());
    };
    let mut chunks = Vec::new();
    for (file, spec) in files.iter().enumerate() {
        for part in 0..spec.size.div_ceil(CHUNK) {
            let content = bytes(
                &store.connection().map_err(client::ServiceError::offline)?,
                team,
                message,
                actor,
                file,
                part,
            )
            .map_err(client::ServiceError::offline)?
            .ok_or_else(|| client::ServiceError::rejected("本机待发送附件已不可用"))?;
            chunks.push(json!({"action":"put","messageId":message,"file":file,"part":part,"size":spec.size,"data":STANDARD.encode(content)}));
        }
    }
    if remote(&peer, "chatFile", chunks)
        .await?
        .iter()
        .any(|receipt| receipt["stored"] != true)
    {
        return Err(client::ServiceError::rejected("团队节点不支持群附件"));
    }
    Ok(())
}

pub(crate) async fn fetch(
    app: &tauri::AppHandle,
    team: &str,
    message: &str,
    file: usize,
) -> Result<String, String> {
    let (store, actor) = chat::identity(app)?;
    chat::require_member(&store, &actor, team)?;
    let (author, files) = metadata(&store.connection()?, team, &actor, message)?;
    let spec = files.get(file).ok_or("附件不可访问")?;
    let peer = edge::peers(&store)?
        .into_iter()
        .find(|peer| peer.team == team);
    let mut result = Vec::with_capacity(spec.size);
    let parts = spec.size.div_ceil(CHUNK);
    // Fetch all slices on one member channel. The owner rechecks each slice.
    let remote_chunks =
        if let Some(peer) = &peer {
            Some(remote(peer,"chatFile",(0..parts).map(|part|
            json!({"action":"get","messageId":message,"file":file,"part":part})).collect()
        ).await.map_err(|error|error.message)?)
        } else {
            None
        };
    for part in 0..parts {
        let content = if let Some(chunks) = &remote_chunks {
            STANDARD
                .decode(domain::field(&chunks[part], "data")?)
                .map_err(|_| "附件数据无效")?
        } else {
            bytes(&store.connection()?, team, message, &author, file, part)?
                .ok_or("附件尚不可用")?
        };
        if content.len() != (spec.size - result.len()).min(CHUNK) {
            return Err("附件长度与消息记录不符".into());
        }
        result.extend(content);
    }
    chat::require_member(&store, &actor, team)?;
    Ok(STANDARD.encode(result))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn partial_and_replayed_file_chunks_are_validated_before_publication() {
        let db = Connection::open_in_memory().unwrap();
        schema(&db).unwrap();
        let data = vec![b'a'; CHUNK + 12];
        let (mut metadata, _) = prepare(vec![Upload {
            name: "report.txt".into(),
            data: STANDARD.encode(&data),
        }])
        .unwrap();
        store(&db, "t", "m", "owner", 0, 0, &data[..CHUNK]).unwrap();
        assert!(verify(&db, "t", "m", "owner", &mut metadata).is_err());
        store(&db, "t", "m", "owner", 0, 0, &data[..CHUNK]).unwrap();
        assert!(store(&db, "t", "m", "owner", 0, 0, b"changed").is_err());
        store(&db, "t", "m", "owner", 0, 1, &data[CHUNK..]).unwrap();
        verify(&db, "t", "m", "owner", &mut metadata).unwrap();
        assert!(verify(&db, "t", "m", "other", &mut metadata).is_err());
        assert_eq!(metadata[0].mime, "application/octet-stream");
        assert!(prepare(vec![Upload {
            name: "../report.txt".into(),
            data: "YQ==".into()
        }])
        .is_err());
    }
}
