//! Comment images use the team attachment transport. Only metadata enters the task snapshot.
use super::{chat, chat_files, domain, edge, projection};
use crate::host_store::{valid_id, HostStore};
use base64::{engine::general_purpose::STANDARD, Engine};
use chat_files::{CHUNK, COUNT, LIMIT};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};

pub(super) fn schema(db: &Connection) -> Result<(), String> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS team_task_comment_images(
            team TEXT NOT NULL, task TEXT NOT NULL, comment TEXT NOT NULL,
            author TEXT NOT NULL, upload TEXT NOT NULL,
            PRIMARY KEY(team,task,comment), UNIQUE(team,author,upload));",
    )
    .map_err(db_error)
}

fn db_error(error: rusqlite::Error) -> String {
    error.to_string()
}

fn upload_key(command: &str) -> String {
    // External chat and command IDs reject control characters.
    format!("\0comment:{command}")
}

fn attachment_list(
    doc: &Value,
    task: &str,
    comment: &str,
) -> Result<Vec<chat_files::File>, String> {
    let task = projection::task(doc, task).ok_or("团队任务不存在或不可访问")?;
    let entry = task["comments"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|entry| entry["id"] == comment)
        .ok_or("评论图片不可访问")?;
    chat_files::parse(&entry["attachments"])
}

pub(super) fn wire(
    db: &Connection,
    doc: &Value,
    actor: &str,
    input: &Value,
) -> Result<Value, String> {
    if !domain::has_access(&doc["team"], actor) {
        return Err("团队访问权限已停用".into());
    }
    let team = domain::field(&doc["team"], "id")?;
    let task = domain::field(input, "taskId")?;
    let id = domain::field(input, "messageId")?;
    valid_id(id)?;
    let file = chat_files::integer(input, "file", COUNT)?;
    let part = chat_files::integer(input, "part", LIMIT / CHUNK)?;
    match input["action"].as_str() {
        Some("put") => {
            projection::task(doc, task).ok_or("团队任务不存在或不可访问")?;
            let upload = upload_key(id);
            let submitted: Option<String> = db.query_row(
                "SELECT task FROM team_task_comment_images WHERE team=?1 AND author=?2 AND upload=?3",
                params![team,actor,upload], |row| row.get(0),
            ).optional().map_err(db_error)?;
            if let Some(submitted) = submitted {
                let prior = chat_files::bytes(db, team, &upload, actor, file, part)?;
                if submitted != task
                    || !prior.is_some_and(|bytes| STANDARD.encode(bytes) == input["data"])
                {
                    return Err("评论图片已发布".into());
                }
                return Ok(json!({"stored":true}));
            }
            chat_files::put(db, team, &upload, actor, file, part, input)
        }
        Some("get") => {
            let files = attachment_list(doc, task, id)?;
            let spec = files.get(file).ok_or("评论图片不可访问")?;
            if part >= spec.size.div_ceil(CHUNK) {
                return Err("附件编号无效".into());
            }
            let (author, upload): (String, String) = db.query_row(
                "SELECT author,upload FROM team_task_comment_images WHERE team=?1 AND task=?2 AND comment=?3",
                params![team,task,id], |row| Ok((row.get(0)?, row.get(1)?)),
            ).optional().map_err(db_error)?.ok_or("评论图片不可访问")?;
            let data = chat_files::bytes(db, team, &upload, &author, file, part)?
                .ok_or("评论图片不可用")?;
            Ok(json!({"data":STANDARD.encode(data)}))
        }
        _ => Err("未知的评论图片操作".into()),
    }
}

pub(super) fn publish(
    db: &Connection,
    doc: &Value,
    actor: &str,
    input: &Value,
) -> Result<(), String> {
    let mut files = chat_files::parse(&input["attachments"])?;
    if files.is_empty() {
        return Ok(());
    }
    let team = domain::field(&doc["team"], "id")?;
    let task = domain::field(input, "taskId")?;
    let upload = upload_key(domain::field(input, "commandId")?);
    chat_files::verify(db, team, &upload, actor, &mut files)?;
    if files.iter().any(|file| !file.mime.starts_with("image/"))
        || json!(files) != input["attachments"]
    {
        return Err("请发送 PNG、JPEG、WebP 或 GIF 图片".into());
    }
    let comment = projection::task(doc, task)
        .and_then(|task| task["comments"].as_array())
        .and_then(|comments| comments.last())
        .ok_or("任务评论不存在")?;
    db.execute(
        "INSERT INTO team_task_comment_images VALUES (?1,?2,?3,?4,?5)",
        params![team, task, domain::field(comment, "id")?, actor, upload],
    )
    .map_err(db_error)?;
    Ok(())
}

pub(super) fn delete_task(db: &Connection, team: &str, task: &str) -> Result<(), String> {
    db.execute(
        "DELETE FROM team_chat_files WHERE team=?1 AND EXISTS(
            SELECT 1 FROM team_task_comment_images WHERE team=?1 AND task=?2
            AND author=team_chat_files.author AND upload=team_chat_files.message)",
        params![team, task],
    )
    .map_err(db_error)?;
    db.execute(
        "DELETE FROM team_task_comment_images WHERE team=?1 AND task=?2",
        params![team, task],
    )
    .map_err(db_error)?;
    Ok(())
}

pub(super) async fn prepare(
    store: &HostStore,
    actor: &str,
    command: &mut Value,
) -> Result<(), String> {
    if !command["attachments"].is_null() {
        return Err("评论图片必须由发送节点准备".into());
    }
    let Some(images) = command
        .as_object_mut()
        .and_then(|fields| fields.remove("images"))
    else {
        return Ok(());
    };
    let images = serde_json::from_value(images).map_err(|_| "评论图片格式无效")?;
    let (files, bytes) = chat_files::prepare(images)?;
    if files.is_empty() {
        return Ok(());
    }
    if files.iter().any(|file| !file.mime.starts_with("image/")) {
        return Err("请发送 PNG、JPEG、WebP 或 GIF 图片".into());
    }
    let team = edge::team_for(store, actor, command)?;
    let task = domain::field(command, "taskId")?;
    let id = domain::field(command, "commandId")?;
    let chunks: Vec<_> = bytes.iter().enumerate().flat_map(|(file, data)| {
        data.chunks(CHUNK).enumerate().map(move |(part, bytes)| {
            json!({"action":"put","taskId":task,"messageId":id,"file":file,"part":part,"size":data.len(),"data":STANDARD.encode(bytes)})
        })
    }).collect();
    if let Some(peer) = edge::peers(store)?
        .into_iter()
        .find(|peer| peer.team == team)
    {
        let replies = chat_files::remote(&peer, "commentFile", chunks)
            .await
            .map_err(|error| error.message)?;
        if replies.iter().any(|reply| reply["stored"] != true) {
            return Err("团队节点不支持评论图片".into());
        }
    } else {
        let db = store.connection()?;
        let tx = crate::task_inbox::write_transaction(&db)?;
        let doc = edge::owned(&tx, &team)?.ok_or("团队不存在或不可访问")?;
        for chunk in chunks {
            wire(&tx, &doc, actor, &chunk)?;
        }
        tx.commit().map_err(db_error)?;
    }
    command["attachments"] = json!(files);
    Ok(())
}

pub(crate) async fn fetch(
    app: &tauri::AppHandle,
    team: &str,
    task: &str,
    comment: &str,
    file: usize,
) -> Result<String, String> {
    let (store, actor) = chat::identity(app)?;
    chat::require_member(&store, &actor, team)?;
    let snapshot = edge::reassemble(&store, &actor)?;
    if projection::task(&snapshot, task).is_none_or(|task| task["teamId"] != team) {
        return Err("团队任务不存在或不可访问".into());
    }
    let files = attachment_list(&snapshot, task, comment)?;
    let spec = files.get(file).ok_or("评论图片不可访问")?;
    let requests: Vec<_> = (0..spec.size.div_ceil(CHUNK)).map(|part|
        json!({"action":"get","taskId":task,"messageId":comment,"file":file,"part":part})
    ).collect();
    let chunks = if let Some(peer) = edge::peers(&store)?
        .into_iter()
        .find(|peer| peer.team == team)
    {
        chat_files::remote(&peer, "commentFile", requests)
            .await
            .map_err(|error| error.message)?
    } else {
        let db = store.connection()?;
        let doc = edge::owned(&db, team)?.ok_or("团队不存在或不可访问")?;
        requests
            .iter()
            .map(|request| wire(&db, &doc, &actor, request))
            .collect::<Result<Vec<_>, _>>()?
    };
    let mut image = Vec::with_capacity(spec.size);
    for chunk in chunks {
        let bytes = STANDARD
            .decode(domain::field(&chunk, "data")?)
            .map_err(|_| "附件数据无效")?;
        if bytes.len() != (spec.size - image.len()).min(CHUNK) {
            return Err("附件长度与评论记录不符".into());
        }
        image.extend(bytes);
    }
    chat::require_member(&store, &actor, team)?;
    Ok(STANDARD.encode(image))
}

#[tauri::command]
pub async fn team_task_comment_image(
    window: tauri::Webview,
    app: tauri::AppHandle,
    team_id: String,
    task_id: String,
    message_id: String,
    file: usize,
) -> Result<String, String> {
    chat::main_window(&window)?;
    fetch(&app, &team_id, &task_id, &message_id, file).await
}
