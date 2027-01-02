//! Team chat is stored at the team edge and synchronized over its member channel.
use super::{chat_files, client, domain, host, notify, projection::context_excerpt, require_enabled};
use crate::{host_store, host_store::HostStore, task_inbox};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager, Webview};

const PAGE: i64 = 60;
const SYNC_BYTES: usize = 64 * 1024;

fn db_error(error: rusqlite::Error) -> String {
    error.to_string()
}

pub(super) fn schema(store: &HostStore) -> Result<(), String> {
    let db = store.connection()?;
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS team_chat_messages(
            team TEXT NOT NULL, seq INTEGER NOT NULL, id TEXT NOT NULL, author TEXT NOT NULL,
            body TEXT NOT NULL, at INTEGER NOT NULL, reply_to TEXT, mentions TEXT NOT NULL,
            PRIMARY KEY(team,seq), UNIQUE(team,id));
         CREATE TABLE IF NOT EXISTS team_chat_members(
            team TEXT NOT NULL, member TEXT NOT NULL, after_seq INTEGER NOT NULL,
            PRIMARY KEY(team,member));
         CREATE TABLE IF NOT EXISTS team_chat_read(
            team TEXT NOT NULL, member TEXT NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY(team,member));
         CREATE TABLE IF NOT EXISTS team_chat_outbox(
            id TEXT PRIMARY KEY, team TEXT NOT NULL, author TEXT NOT NULL, command TEXT NOT NULL,
            at INTEGER NOT NULL, error TEXT, accepted INTEGER NOT NULL DEFAULT 0);
         CREATE TABLE IF NOT EXISTS team_chat_recalls(
            team TEXT NOT NULL, revision INTEGER NOT NULL, message TEXT NOT NULL, seq INTEGER NOT NULL,
            PRIMARY KEY(team,revision), UNIQUE(team,message));
         CREATE INDEX IF NOT EXISTS team_chat_recalls_seq ON team_chat_recalls(team,seq);
         CREATE INDEX IF NOT EXISTS team_chat_replies ON team_chat_messages(team,reply_to,seq);"
    ).map_err(db_error)?;
    super::chat_reply::schema(&db)?;
    chat_files::schema(&db)
}

pub(super) fn latest(db: &Connection, team: &str) -> Result<i64, String> {
    db.query_row(
        "SELECT coalesce(max(seq),0) FROM team_chat_messages WHERE team=?1",
        [team],
        |row| row.get(0),
    )
    .map_err(db_error)
}

pub(super) fn boundary(db: &Connection, team: &str, member: &str) -> Result<i64, String> {
    db.query_row(
        "SELECT after_seq FROM team_chat_members WHERE team=?1 AND member=?2",
        params![team, member],
        |row| row.get(0),
    )
    .optional()
    .map_err(db_error)
    .map(|value| value.unwrap_or(0))
}

pub(super) fn begin_membership(db: &Connection, team: &str, member: &str) -> Result<(), String> {
    db.execute("INSERT INTO team_chat_members VALUES (?1,?2,?3) ON CONFLICT(team,member) DO UPDATE SET after_seq=excluded.after_seq",
        params![team,member,latest(db,team)?]).map_err(db_error)?;
    Ok(())
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Draft {
    command_id: String,
    text: String,
    reply_to: Option<String>,
    mentions: Vec<String>,
    #[serde(default)]
    task_refs: Vec<String>,
    #[serde(default)]
    message_refs: Vec<String>,
    agent_target: Option<String>,
    #[serde(default)]
    files: Vec<chat_files::Upload>,
}

impl Draft {
    fn validate(&self, has_files: bool) -> Result<(), String> {
        host_store::valid_id(&self.command_id)?;
        if (self.text.trim().is_empty() && !has_files)
            || self.text.chars().count() > 4000
            || self.mentions.len() > 20
            || self.task_refs.len() > 12
            || self.message_refs.len() > 12
        {
            return Err("请输入有效的群消息（最多 4000 字、20 位成员和 12 项任务）".into());
        }
        for id in self
            .reply_to
            .iter()
            .chain(&self.mentions)
            .chain(&self.task_refs)
            .chain(&self.message_refs)
            .chain(&self.agent_target)
        {
            host_store::valid_id(id)?;
        }
        Ok(())
    }
}

pub(super) fn send(
    db: &Connection,
    doc: &Value,
    actor: &str,
    input: &Value,
    at: u64,
) -> Result<Value, String> {
    send_message(db, doc, actor, input, at, None)
}

pub(super) fn recall_revision(db: &Connection, team: &str) -> Result<i64, String> {
    db.query_row(
        "SELECT coalesce(max(revision),0) FROM team_chat_recalls WHERE team=?1",
        [team],
        |row| row.get(0),
    )
    .map_err(db_error)
}

fn redact(db: &Connection, team: &str, id: &str) -> Result<(), String> {
    db.execute(
        "UPDATE team_chat_messages SET body='',mentions='[]' WHERE team=?1 AND id=?2",
        params![team, id],
    ).map_err(db_error)?;
    chat_files::save_details(db, team, id, &json!({"recalled":true}))?;
    db.execute(
        "DELETE FROM team_chat_files WHERE team=?1 AND message=?2",
        params![team, id],
    ).map_err(db_error)?;
    Ok(())
}

pub(super) fn recall(
    db: &Connection,
    doc: &Value,
    actor: &str,
    input: &Value,
) -> Result<Value, String> {
    let team = domain::field(&doc["team"], "id")?;
    let id = domain::field(input, "messageId")?;
    host_store::valid_id(id)?;
    let target = message(db, team, actor, id)?.ok_or("群消息不可访问")?;
    if target["author"] != actor || target["agent"].is_string() {
        return Err("只能撤回自己发送的群消息".into());
    }
    if target["discussion"].is_object() || domain::chat_topic(doc, id).is_some() {
        return Err("请在讨论中管理话题状态".into());
    }
    let seq = target["seq"].as_i64().ok_or("群消息序号无效")?;
    let revision = if target["recalled"] == true {
        db.query_row(
            "SELECT revision FROM team_chat_recalls WHERE team=?1 AND message=?2",
            params![team, id],
            |row| row.get(0),
        ).map_err(db_error)?
    } else {
        let revision = recall_revision(db, team)? + 1;
        db.execute(
            "INSERT INTO team_chat_recalls VALUES (?1,?2,?3,?4)",
            params![team, revision, id, seq],
        ).map_err(db_error)?;
        redact(db, team, id)?;
        revision
    };
    Ok(json!({"teamId":team,"messageId":id,"recallRevision":revision}))
}

pub(super) fn send_topic(
    db: &Connection,
    doc: &Value,
    actor: &str,
    input: &Value,
    at: u64,
) -> Result<Value, String> {
    let task_id = domain::field(input, "taskId")?;
    let task = &doc["tasks"][domain::task_index(doc, task_id).ok_or("团队任务不存在")?];
    let title = domain::field(input, "title")?.trim();
    let content = input["text"].as_str().unwrap_or_default().trim();
    let text = if content.is_empty() {
        title.to_owned()
    } else {
        format!("{title}\n\n{content}")
    };
    send_message(
        db,
        doc,
        actor,
        &json!({
            "commandId": input["commandId"],"text":text,"mentions":[],"taskRefs":[task_id],
        }),
        at,
        Some(json!({"taskId":task_id,"taskTitle":task["title"],"title":title,"text":content})),
    )
}

fn send_message(
    db: &Connection,
    doc: &Value,
    actor: &str,
    input: &Value,
    at: u64,
    discussion: Option<Value>,
) -> Result<Value, String> {
    let draft: Draft = serde_json::from_value(input.clone()).map_err(|_| "群消息格式无效")?;
    let mut files = chat_files::parse(&input["attachments"])?;
    draft.validate(!files.is_empty())?;
    let team = &doc["team"];
    if draft
        .task_refs
        .iter()
        .any(|id| domain::task_index(doc, id).is_none())
    {
        return Err("引用的任务不属于本团队".into());
    }
    let team_id = domain::field(team, "id")?;
    for member in &draft.mentions {
        if !domain::has_access(team, member) {
            return Err("提及的成员已不可访问".into());
        }
    }
    if let Some(target) = &draft.agent_target {
        if target != "lumo" && !domain::has_access(team, target) {
            return Err("提及的智能体已不可访问".into());
        }
    }
    for reply_id in draft.reply_to.iter().chain(&draft.message_refs) {
        if message(db, team_id, actor, reply_id)?.is_none_or(|item| item["recalled"] == true) {
            return Err("引用的群消息不可访问".into());
        }
    }
    if let Some(reply) = &draft.reply_to {
        require_open_topic(db, doc, team_id, actor, reply)?;
    }
    let agent = input["agent"].as_str();
    if let Some(agent) = agent {
        let source_id = draft.reply_to.as_deref().ok_or("智能体回复需要来源消息")?;
        let source = message(db, team_id, actor, source_id)?.ok_or("群消息不可访问")?;
        if !domain::has_access(team, domain::field(&source, "author")?)
            || super::chat_reply::route(&source, actor) != Some(agent)
            || draft.agent_target.is_some()
            || !draft.mentions.is_empty()
            || !draft.message_refs.is_empty()
            || !files.is_empty()
        {
            return Err("无效的智能体回复".into());
        }
    }
    chat_files::verify(db, team_id, &draft.command_id, actor, &mut files)?;
    let seq = latest(db, team_id)? + 1;
    db.execute(
        "INSERT INTO team_chat_messages VALUES (?1,?2,?3,?4,?5,?6,?7,?8)",
        params![
            team_id,
            seq,
            draft.command_id,
            actor,
            draft.text.trim(),
            at as i64,
            draft.reply_to,
            json!(draft.mentions).to_string()
        ],
    )
    .map_err(db_error)?;
    if !files.is_empty()
        || !draft.task_refs.is_empty()
        || !draft.message_refs.is_empty()
        || draft.agent_target.is_some()
        || agent.is_some()
        || discussion.is_some()
    {
        let mut details = json!({"attachments":files,"taskRefs":draft.task_refs,"messageRefs":draft.message_refs,
            "agentTarget":draft.agent_target,"agent":agent});
        if let Some(discussion) = discussion {
            details["discussion"] = discussion;
        }
        chat_files::save_details(db, team_id, &draft.command_id, &details)?;
    }
    Ok(json!({"teamId":team_id,"messageId":draft.command_id,"seq":seq}))
}

fn require_open_topic(
    db: &Connection,
    doc: &Value,
    team: &str,
    actor: &str,
    reply: &str,
) -> Result<(), String> {
    let root: (String, i64, bool) = db
        .query_row(
            "WITH RECURSIVE chain(id,seq,reply_to) AS (
            SELECT id,seq,reply_to FROM team_chat_messages WHERE team=?1 AND id=?2
            UNION ALL
            SELECT m.id,m.seq,m.reply_to FROM chain c JOIN team_chat_messages m
            ON m.team=?1 AND m.id=c.reply_to AND m.seq<c.seq
        ) SELECT c.id,c.seq,coalesce(json_type(d.details,'$.discussion')='object',0)
          FROM chain c LEFT JOIN team_chat_details d ON d.team=?1 AND d.message=c.id
          ORDER BY c.seq LIMIT 1",
            params![team, reply],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .map_err(db_error)?;
    if let Some(thread) = domain::chat_topic(doc, &root.0) {
        if root.1 <= boundary(db, team, actor)? {
            return Err("群聊讨论不可访问".into());
        }
        match domain::topic_status(thread) {
            "paused" => return Err("讨论已暂停，恢复后可以回复".into()),
            "closed" => return Err("讨论已结束".into()),
            _ => {}
        }
    } else if root.2 {
        return Err("讨论关联的任务已删除".into());
    }
    Ok(())
}

fn read_message(row: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
    let mentions: String = row.get(6)?;
    let mut item = row
        .get::<_, Option<String>>(7)?
        .and_then(|value| serde_json::from_str::<Value>(&value).ok())
        .filter(Value::is_object)
        .unwrap_or_else(|| json!({}));
    item["seq"] = json!(row.get::<_, i64>(0)?);
    item["id"] = json!(row.get::<_, String>(1)?);
    item["author"] = json!(row.get::<_, String>(2)?);
    item["text"] = json!(row.get::<_, String>(3)?);
    item["at"] = json!(row.get::<_, i64>(4)?);
    item["replyTo"] = json!(row.get::<_, Option<String>>(5)?);
    item["mentions"] = json!(serde_json::from_str::<Vec<String>>(&mentions).unwrap_or_default());
    Ok(item)
}

pub(super) fn message(
    db: &Connection,
    team: &str,
    actor: &str,
    id: &str,
) -> Result<Option<Value>, String> {
    db.query_row(
        "SELECT m.seq,m.id,m.author,m.body,m.at,m.reply_to,m.mentions,d.details FROM team_chat_messages m
        LEFT JOIN team_chat_details d ON d.team=m.team AND d.message=m.id
        WHERE m.team=?1 AND m.id=?2 AND m.seq>?3",
        params![team, id, boundary(db, team, actor)?], read_message,
    ).optional().map_err(db_error)
}

pub(super) fn messages(
    db: &Connection,
    team: &str,
    after: i64,
    before: i64,
    newest: bool,
) -> Result<Vec<Value>, String> {
    let order = if newest { "DESC" } else { "ASC" };
    let mut query = db
        .prepare(&format!(
            "SELECT m.seq,m.id,m.author,m.body,m.at,m.reply_to,m.mentions,d.details FROM team_chat_messages m
        LEFT JOIN team_chat_details d ON d.team=m.team AND d.message=m.id
        WHERE m.team=?1 AND m.seq>?2 AND m.seq<?3 ORDER BY m.seq {order} LIMIT ?4"
        ))
        .map_err(db_error)?;
    let rows = query
        .query_map(params![team, after, before, PAGE], read_message)
        .map_err(db_error)?;
    let mut items = rows.collect::<Result<Vec<_>, _>>().map_err(db_error)?;
    if newest {
        items.reverse();
    }
    Ok(items)
}

pub(super) fn sync_page(
    db: &Connection,
    team: &str,
    actor: &str,
    after: i64,
    recall_after: Option<i64>,
) -> Result<Value, String> {
    let base = boundary(db, team, actor)?;
    let mut bytes = 0;
    let items: Vec<_> = messages(db, team, after.max(base), i64::MAX, false)?
        .into_iter()
        .take_while(|item| {
            bytes += item.to_string().len();
            bytes <= SYNC_BYTES
        })
        .collect();
    let cursor = items
        .last()
        .and_then(|item| item["seq"].as_i64())
        .unwrap_or(after.max(base));
    let mut result = json!({"base":base,"messages":items,"more":cursor < latest(db, team)?});
    if let Some(after) = recall_after {
        let mut query = db.prepare(
            "SELECT revision,message,seq FROM team_chat_recalls
             WHERE team=?1 AND revision>?2 AND seq>?3 ORDER BY revision LIMIT ?4",
        ).map_err(db_error)?;
        let rows = query.query_map(params![team, after, base, PAGE+1], |row| {
            Ok(json!({"revision":row.get::<_,i64>(0)?,"id":row.get::<_,String>(1)?,
                "seq":row.get::<_,i64>(2)?}))
        }).map_err(db_error)?;
        let mut recalls = rows.collect::<Result<Vec<_>, _>>().map_err(db_error)?;
        result["more"] = json!(result["more"] == true || recalls.len() > PAGE as usize);
        recalls.truncate(PAGE as usize);
        result["recalls"] = json!(recalls);
    }
    Ok(result)
}

pub(super) fn apply_page(
    store: &HostStore,
    team: &str,
    actor: &str,
    page: &Value,
) -> Result<bool, String> {
    let Some(items) = page["messages"].as_array() else {
        return Ok(false);
    };
    let base = page["base"]
        .as_i64()
        .filter(|seq| *seq >= 0)
        .ok_or("群消息同步边界无效")?;
    let db = store.connection()?;
    let tx = task_inbox::write_transaction(&db)?;
    tx.execute("INSERT INTO team_chat_members VALUES (?1,?2,?3) ON CONFLICT(team,member) DO UPDATE SET after_seq=excluded.after_seq",
        params![team,actor,base]).map_err(db_error)?;
    let removed = tx
        .execute(
            "DELETE FROM team_chat_messages WHERE team=?1 AND seq<=?2",
            params![team, base],
        )
        .map_err(db_error)?;
    tx.execute("DELETE FROM team_chat_recalls WHERE team=?1 AND seq<=?2", params![team,base])
        .map_err(db_error)?;
    let previous = latest(&tx, team)?.max(base);
    let mut cursor = previous;
    for item in items {
        let seq = item["seq"].as_i64().ok_or("群消息序号无效")?;
        if seq <= cursor {
            continue;
        }
        if seq != cursor + 1 {
            return Err("群消息不连续，稍后重试".into());
        }
        tx.execute(
            "INSERT INTO team_chat_messages VALUES (?1,?2,?3,?4,?5,?6,?7,?8)",
            params![
                team,
                seq,
                domain::field(item, "id")?,
                domain::field(item, "author")?,
                item["text"].as_str().ok_or("群消息内容无效")?,
                item["at"].as_i64().ok_or("群消息时间无效")?,
                item["replyTo"].as_str(),
                item["mentions"].to_string()
            ],
        )
        .map_err(db_error)?;
        if item["recalled"] == true ||
            tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM team_chat_recalls WHERE team=?1 AND message=?2)",
                params![team, domain::field(item, "id")?],
                |row| row.get::<_, bool>(0),
            ).map_err(db_error)?
        {
            redact(&tx, team, domain::field(item, "id")?)?;
        } else if item["attachments"].is_array()
            || item["taskRefs"].is_array()
            || item["messageRefs"].is_array()
            || item["agentTarget"].is_string()
            || item["agent"].is_string()
            || item["discussion"].is_object()
        {
            let mut details = json!({"attachments":item["attachments"],"taskRefs":item["taskRefs"],
                "messageRefs":item["messageRefs"],"agentTarget":item["agentTarget"],"agent":item["agent"]});
            if item["discussion"].is_object() {
                details["discussion"] = item["discussion"].clone();
            }
            chat_files::save_details(&tx, team, domain::field(item, "id")?, &details)?;
        }
        cursor = seq;
    }
    let mut recalled = false;
    for item in page["recalls"].as_array().into_iter().flatten() {
        let revision = item["revision"].as_i64().filter(|n| *n > 0).ok_or("撤回版本无效")?;
        let seq = item["seq"].as_i64().filter(|n| *n > base).ok_or("撤回消息序号无效")?;
        let id = domain::field(item, "id")?;
        host_store::valid_id(id)?;
        if tx.execute(
            "INSERT OR IGNORE INTO team_chat_recalls VALUES (?1,?2,?3,?4)",
            params![team,revision,id,seq],
        ).map_err(db_error)? > 0 {
            redact(&tx, team, id)?;
            recalled = true;
        }
    }
    clear_confirmed(&tx, team)?;
    tx.commit().map_err(db_error)?;
    Ok(removed > 0 || cursor != previous || recalled)
}

fn clear_confirmed(db: &Connection, team: &str) -> Result<(), String> {
    db.execute("DELETE FROM team_chat_outbox WHERE team=?1 AND EXISTS(
        SELECT 1 FROM team_chat_messages WHERE team=?1 AND id=team_chat_outbox.id AND author=team_chat_outbox.author)",
        [team]).map_err(db_error)?;
    Ok(())
}

pub(super) fn clear_replica(db: &Connection, team: &str) -> Result<(), String> {
    for table in [
        "team_chat_messages",
        "team_chat_details",
        "team_chat_files",
        "team_chat_members",
        "team_chat_read",
        "team_chat_outbox",
        "team_chat_recalls",
        "team_chat_reply_settings",
    ] {
        db.execute(&format!("DELETE FROM {table} WHERE team=?1"), [team])
            .map_err(db_error)?;
    }
    Ok(())
}

pub(super) fn memberships(db: &Connection, actor: &str) -> Result<Vec<String>, String> {
    let mut query = db.prepare(
        "SELECT team.id FROM (SELECT id,document FROM team_edge_owned UNION ALL
            SELECT team_id,document FROM team_edge_joined) AS team
         WHERE EXISTS (SELECT 1 FROM json_each(team.document,'$.team.members')
            WHERE json_extract(value,'$.id')=?1 AND json_extract(value,'$.accessDisabled') IS NOT 1)"
    ).map_err(db_error)?;
    let rows = query
        .query_map([actor], |row| row.get(0))
        .map_err(db_error)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(db_error)
}

pub(super) fn require_member(store: &HostStore, actor: &str, team: &str) -> Result<(), String> {
    if !memberships(&store.connection()?, actor)?
        .iter()
        .any(|value| value == team)
    {
        return Err("团队群聊不可访问".into());
    }
    Ok(())
}

pub(super) fn main_window(window: &Webview) -> Result<(), String> {
    if window.label() != "main" || window.window().label() != "main" {
        return Err("请在主窗口中打开团队群聊".into());
    }
    Ok(())
}

pub(super) fn identity(app: &AppHandle) -> Result<(HostStore, String), String> {
    let (store, root) = host(app);
    require_enabled(&store)?;
    let actor = client::credential(&root, false)?
        .map(|token| client::actor(&token))
        .transpose()?
        .unwrap_or_default();
    Ok((store, actor))
}

pub(super) fn has_pending(app: &AppHandle) -> Result<bool, String> {
    let (store, actor) = identity(app)?;
    store
        .connection()?
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM team_chat_outbox WHERE author=?1 AND error IS NULL)",
            [&actor],
            |row| row.get(0),
        )
        .map_err(db_error)
}

pub(super) async fn flush(
    app: &AppHandle,
    store: &HostStore,
    token: &str,
    actor: &str,
) -> Result<bool, String> {
    let pending = {
        let db = store.connection()?;
        let mut query = db.prepare("SELECT id,team,command FROM team_chat_outbox WHERE author=?1 AND error IS NULL AND accepted=0 ORDER BY at,rowid LIMIT 8").map_err(db_error)?;
        let rows = query
            .query_map([actor], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            })
            .map_err(db_error)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(db_error)?
    };
    let mut offline = std::collections::HashSet::new();
    let mut changed = false;
    for (id, team, raw) in pending {
        if offline.contains(&team) {
            continue;
        }
        let command = serde_json::from_str(&raw).map_err(|_| "待发送群消息格式无效")?;
        let result = match chat_files::upload(store, &team, actor, &id, &command).await {
            Ok(()) => client::request(app, store, token, &command).await,
            Err(error) => Err(error),
        };
        match result {
            Ok(_) => {
                changed = true;
                let db = store.connection()?;
                let tx = task_inbox::write_transaction(&db)?;
                tx.execute("UPDATE team_chat_outbox SET accepted=1 WHERE id=?1", [&id])
                    .map_err(db_error)?;
                clear_confirmed(&tx, &team)?;
                tx.commit().map_err(db_error)?;
            }
            Err(error) if error.rejected => {
                changed = true;
                store
                    .connection()?
                    .execute(
                        "UPDATE team_chat_outbox SET error=?2 WHERE id=?1",
                        params![id, error.message],
                    )
                    .map_err(db_error)?;
            }
            Err(_) => {
                offline.insert(team);
            }
        }
    }
    Ok(changed)
}

#[tauri::command]
pub async fn team_chat_send(
    window: Webview,
    app: AppHandle,
    team_id: String,
    draft: Draft,
) -> Result<(), String> {
    main_window(&window)?;
    enqueue(&app, &team_id, draft)
}

#[tauri::command]
pub async fn team_chat_recall(
    window: Webview,
    app: AppHandle,
    team_id: String,
    message_id: String,
) -> Result<(), String> {
    main_window(&window)?;
    recall_sent(&app, &team_id, &message_id).await
}

pub(crate) async fn recall_sent(app: &AppHandle, team: &str, id: &str) -> Result<(), String> {
    let runtime = app.state::<super::Runtime>();
    let _gate = runtime.gate.lock().await;
    let (store, root) = host(app);
    require_enabled(&store)?;
    let token = client::credential(&root, false)?.ok_or("请先创建或加入团队")?;
    let actor = client::actor(&token)?;
    require_member(&store, &actor, team)?;
    host_store::valid_id(id)?;
    client::request(app, &store, &token, &json!({
        "action":"chat-recall","teamId":team,"messageId":id,"commandId":domain::id()
    })).await.map_err(|error| error.message)?;
    runtime.chat_wake.notify_one();
    notify(app);
    Ok(())
}

pub(super) fn queue_on(
    db: &Connection,
    team: &str,
    actor: &str,
    command: &Value,
) -> Result<(), String> {
    let id = domain::field(command, "commandId")?;
    let change = db.execute("INSERT INTO team_chat_outbox(id,team,author,command,at,error) VALUES (?1,?2,?3,?4,?5,NULL) ON CONFLICT(id) DO UPDATE SET error=NULL
        WHERE team_chat_outbox.command=excluded.command AND team_chat_outbox.author=excluded.author",
        params![id,team,actor,command.to_string(),host_store::now() as i64]).map_err(db_error)?;
    if change == 0 {
        return Err("消息标识已被其他操作使用".into());
    }
    Ok(())
}

pub(crate) fn enqueue(app: &AppHandle, team_id: &str, draft: Draft) -> Result<(), String> {
    let (store, actor) = identity(app)?;
    require_member(&store, &actor, team_id)?;
    draft.validate(!draft.files.is_empty())?;
    let (attachments, files) = chat_files::prepare(draft.files)?;
    if draft.agent_target.as_deref() == Some("lumo") {
        super::chat_reply::require_model(app, team_id)?;
    }
    let command = json!({"action":"chat-send","teamId":team_id,"commandId":draft.command_id,
        "text":draft.text.trim(),"replyTo":draft.reply_to,"mentions":draft.mentions,"taskRefs":draft.task_refs,"attachments":attachments,"messageRefs":draft.message_refs,"agentTarget":draft.agent_target});
    let db = store.connection()?;
    let tx = task_inbox::write_transaction(&db)?;
    queue_on(&tx, team_id, &actor, &command)?;
    chat_files::stage(&tx, team_id, &draft.command_id, &actor, &files)?;
    tx.commit().map_err(db_error)?;
    app.state::<super::Runtime>().chat_wake.notify_one();
    notify(app);
    Ok(())
}

#[tauri::command]
pub fn team_chat_state(
    window: Webview,
    app: AppHandle,
    team_id: Option<String>,
    before: Option<i64>,
    recall_from: Option<i64>,
) -> Result<Value, String> {
    main_window(&window)?;
    state(&app, team_id, before, recall_from)
}

pub(crate) fn state(
    app: &AppHandle,
    team_id: Option<String>,
    before: Option<i64>,
    recall_from: Option<i64>,
) -> Result<Value, String> {
    let (store, actor) = identity(app)?;
    let db = store.connection()?;
    let teams = memberships(&db, &actor)?;
    let mut unread = serde_json::Map::new();
    for id in &teams {
        let seen = db
            .query_row(
                "SELECT seq FROM team_chat_read WHERE team=?1 AND member=?2",
                params![id, actor],
                |row| row.get::<_, i64>(0),
            )
            .optional()
            .map_err(db_error)?
            .unwrap_or(0)
            .max(boundary(&db, id, &actor)?);
        let count: i64 = db
            .query_row(
                "SELECT count(*) FROM team_chat_messages m WHERE m.team=?1 AND m.seq>?2 AND m.author!=?3
                 AND NOT EXISTS(SELECT 1 FROM team_chat_recalls r WHERE r.team=m.team AND r.message=m.id)",
                params![id, seen, actor],
                |row| row.get(0),
            )
            .map_err(db_error)?;
        unread.insert(id.clone(), json!(count));
    }
    let Some(team) = team_id else {
        return Ok(json!({"unread":unread,"messages":[],"pending":[]}));
    };
    if !unread.contains_key(&team) {
        return Err("团队群聊不可访问".into());
    }
    let items = messages(
        &db,
        &team,
        boundary(&db, &team, &actor)?,
        before.unwrap_or(i64::MAX),
        true,
    )?;
    let mut query = db.prepare("SELECT id,command,at,error FROM team_chat_outbox WHERE team=?1 AND author=?2 ORDER BY at,rowid").map_err(db_error)?;
    let pending = query.query_map(params![team,actor],|row| {
        let raw:String = row.get(1)?;
        let command:Value = serde_json::from_str(&raw).unwrap_or_default();
        Ok(json!({"id":row.get::<_,String>(0)?,"author":actor,"text":command["text"],"at":row.get::<_,i64>(2)?,
                "replyTo":command["replyTo"],"mentions":command["mentions"],"taskRefs":command["taskRefs"],"attachments":command["attachments"],"messageRefs":command["messageRefs"],"agentTarget":command["agentTarget"],"agent":command["agent"],"error":row.get::<_,Option<String>>(3)?}))
    }).map_err(db_error)?.collect::<Result<Vec<_>,_>>().map_err(db_error)?;
    let mut result = json!({"unread":unread,"messages":items,"pending":pending,"hasOlder":items.len()==PAGE as usize});
    append_recalled(&db, &team, &actor, recall_from, &mut result)?;
    Ok(result)
}

fn append_recalled(
    db: &Connection,
    team: &str,
    actor: &str,
    from: Option<i64>,
    result: &mut Value,
) -> Result<(), String> {
    let Some(from) = from else { return Ok(()); };
    let mut query = db
        .prepare("SELECT message FROM team_chat_recalls WHERE team=?1 AND seq>=?2")
        .map_err(db_error)?;
    let rows = query
        .query_map(params![team, from.max(boundary(db, team, actor)? + 1)], |row| {
            row.get::<_, String>(0)
        })
        .map_err(db_error)?;
    result["recalledIds"] = json!(rows.collect::<Result<Vec<_>, _>>().map_err(db_error)?);
    Ok(())
}

pub(super) fn history(
    app: &AppHandle,
    team: &str,
    around: Option<&str>,
    after: Option<i64>,
) -> Result<Value, String> {
    let (store, actor) = identity(app)?;
    let db = store.connection()?;
    if !memberships(&db, &actor)?.iter().any(|id| id == team) {
        return Err("团队群聊不可访问".into());
    }
    history_page(&db, team, &actor, around, after)
}

#[tauri::command]
pub async fn team_chat_history(
    window: Webview,
    app: AppHandle,
    team_id: String,
    around: Option<String>,
    after: Option<i64>,
) -> Result<Value, String> {
    main_window(&window)?;
    history(&app, &team_id, around.as_deref(), after)
}

fn history_page(
    db: &Connection,
    team: &str,
    actor: &str,
    around: Option<&str>,
    after: Option<i64>,
) -> Result<Value, String> {
    let base = boundary(db, team, actor)?;
    let cursor = match (around, after) {
        (Some(id), None) => {
            host_store::valid_id(id)?;
            let Some(target) = message(db, team, actor, id)? else {
                return Ok(json!({"messages":[],"hasOlder":false,"hasNewer":false}));
            };
            target["seq"].as_i64().ok_or("群消息位置无效")? - 1
        }
        (None, Some(cursor)) if cursor >= 0 => cursor,
        _ => return Err("群消息位置无效".into()),
    };
    let items = messages(db, team, cursor.max(base), i64::MAX, false)?;
    let end = items
        .last()
        .and_then(|item| item["seq"].as_i64())
        .unwrap_or(cursor);
    let has_older: bool = db
        .query_row(
            "SELECT EXISTS (SELECT 1 FROM team_chat_messages WHERE team=?1 AND seq>?2 AND seq<=?3)",
            params![team, base, cursor],
            |row| row.get(0),
        )
        .map_err(db_error)?;
    let has_newer = latest(db, team)? > end;
    Ok(json!({"messages":items,"hasOlder":has_older,"hasNewer":has_newer}))
}

pub(crate) fn topics(
    app: &AppHandle,
    team: &str,
    discussion: Option<&str>,
    before: Option<i64>,
    recall_from: Option<i64>,
) -> Result<Value, String> {
    let (store, actor) = identity(app)?;
    require_member(&store, &actor, team)?;
    let db = store.connection()?;
    let snapshot = super::edge::reassemble(&store, &actor)?;
    let ids: Vec<&str> = snapshot["tasks"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|task| task["teamId"] == team)
        .flat_map(|task| task["threads"].as_array().into_iter().flatten())
        .filter_map(|thread| thread["chatMessageId"].as_str())
        .collect();
    if let Some(discussion) = discussion {
        let root = message(&db, team, &actor, discussion)?.ok_or("群聊讨论不可访问")?;
        if !ids.contains(&discussion) && !root["discussion"].is_object() {
            return Err("群聊讨论不可访问".into());
        }
        let mut result = discussion_replies(
            &db,
            team,
            discussion,
            root["seq"].as_i64().ok_or("群消息序号无效")?,
            before,
            PAGE,
        )?;
        append_recalled(&db, team, &actor, recall_from, &mut result)?;
        return Ok(result);
    }
    let mut query = db
        .prepare(
            "SELECT id FROM team_chat_messages WHERE team=?1 AND seq>?2
        AND id IN (SELECT value FROM json_each(?3))",
        )
        .map_err(db_error)?;
    let visible = query
        .query_map(
            params![team, boundary(&db, team, &actor)?, json!(ids).to_string()],
            |row| row.get::<_, String>(0),
        )
        .map_err(db_error)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_error)?;
    Ok(json!({"messageIds":visible}))
}

fn discussion_replies(
    db: &Connection,
    team: &str,
    discussion: &str,
    root_seq: i64,
    before: Option<i64>,
    limit: i64,
) -> Result<Value, String> {
    let mut query = db.prepare(
        "WITH RECURSIVE replies(id,seq) AS (
            SELECT id,seq FROM team_chat_messages WHERE team=?1 AND reply_to=?2 AND seq>?3 AND seq<?4
            UNION ALL
            SELECT m.id,m.seq FROM replies r JOIN team_chat_messages m
            ON m.team=?1 AND m.reply_to=r.id AND m.seq>r.seq AND m.seq<?4
         ) SELECT m.seq,m.id,m.author,m.body,m.at,m.reply_to,m.mentions,d.details
         FROM replies r JOIN team_chat_messages m ON m.team=?1 AND m.seq=r.seq
         LEFT JOIN team_chat_details d ON d.team=m.team AND d.message=m.id
         ORDER BY m.seq DESC LIMIT ?5",
    ).map_err(db_error)?;
    let mut items = query
        .query_map(
            params![
                team,
                discussion,
                root_seq,
                before.unwrap_or(i64::MAX),
                limit + 1
            ],
            read_message,
        )
        .map_err(db_error)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(db_error)?;
    let older = items.len() > limit as usize;
    items.truncate(limit as usize);
    items.reverse();
    Ok(json!({"messages":items,"hasOlder":older}))
}

pub(super) fn execution_discussions(
    db: &Connection,
    task: &Value,
    actor: &str,
) -> Result<Option<Value>, String> {
    const REPLIES: i64 = 6;
    const CONTEXT_BYTES: usize = 32_000;

    let Some(threads) = task["threads"]
        .as_array()
        .filter(|threads| !threads.is_empty())
    else {
        return Ok(None);
    };
    let team = domain::field(task, "teamId")?;
    let mut summaries = Vec::new();
    let mut bytes = 0;
    let has_conclusion = |thread: &&Value| thread["conclusion"].is_string();
    // Reserve room for confirmed decisions before adding any reply history.
    for thread in threads.iter().rev().filter(has_conclusion).chain(
        threads
            .iter()
            .rev()
            .filter(|thread| !has_conclusion(thread)),
    ) {
        let mut summary = json!({
            "threadId":thread["id"],"title":thread["title"],"status":domain::topic_status(thread),
            "opening":context_excerpt(&thread["messages"][0]["text"], 800),
            "conclusion":thread["conclusion"]
        });
        if summary.to_string().len() + 64 > CONTEXT_BYTES {
            summary["conclusion"] = context_excerpt(&thread["conclusion"], 4000);
        }
        let size = summary.to_string().len() + 64;
        if bytes + size > CONTEXT_BYTES {
            continue;
        }
        bytes += size;
        summaries.push((thread, summary));
    }
    for (thread, summary) in &mut summaries {
        let replies = if let Some(topic) = thread["chatMessageId"].as_str() {
            // The task record is shared independently of the group chat's join boundary.
            let Some(root) = message(db, team, actor, topic)? else {
                continue;
            };
            let seq = root["seq"].as_i64().ok_or("群消息序号无效")?;
            discussion_replies(db, team, topic, seq, None, REPLIES)?
        } else {
            let messages = thread["messages"]
                .as_array()
                .map(Vec::as_slice)
                .unwrap_or_default();
            let start = messages.len().saturating_sub(REPLIES as usize).max(1);
            json!({"messages":messages.get(start..).unwrap_or_default(),"hasOlder":start > 1})
        };
        let mut included = Vec::new();
        let mut has_earlier = replies["hasOlder"] == true;
        for reply in replies["messages"].as_array().into_iter().flatten().rev() {
            if reply["recalled"] == true {
                continue;
            }
            let files: Vec<_> = reply["attachments"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|file| file["name"].as_str())
                .collect();
            let entry = json!({
                "author":reply["author"],"at":reply["at"],
                "text":context_excerpt(&reply["text"], 800),"attachments":files
            });
            let size = entry.to_string().len() + 1;
            if bytes + size > CONTEXT_BYTES {
                has_earlier = true;
                break;
            }
            bytes += size;
            included.push(entry);
        }
        included.reverse();
        if !included.is_empty() || has_earlier {
            summary["recentReplies"] = json!(included);
            summary["hasEarlierReplies"] = json!(has_earlier);
        }
    }
    Ok(Some(json!({
        "taskId":task["id"],"omittedThreads":threads.len() - summaries.len(),
        "threads":summaries.into_iter().map(|(_, summary)| summary).collect::<Vec<_>>()
    })))
}

#[tauri::command]
pub async fn team_chat_topics(
    window: Webview,
    app: AppHandle,
    team_id: String,
    discussion_id: Option<String>,
    before: Option<i64>,
    recall_from: Option<i64>,
) -> Result<Value, String> {
    main_window(&window)?;
    topics(&app, &team_id, discussion_id.as_deref(), before, recall_from)
}

#[tauri::command]
pub async fn team_chat_file(
    window: Webview,
    app: AppHandle,
    team_id: String,
    message_id: String,
    file: usize,
) -> Result<String, String> {
    main_window(&window)?;
    chat_files::fetch(&app, &team_id, &message_id, file).await
}

#[tauri::command]
pub fn team_chat_read(
    window: Webview,
    app: AppHandle,
    team_id: String,
    seq: i64,
) -> Result<(), String> {
    main_window(&window)?;
    mark_read(&app, &team_id, seq)
}

pub(crate) fn mark_read(app: &AppHandle, team_id: &str, seq: i64) -> Result<(), String> {
    let (store, actor) = identity(app)?;
    require_member(&store, &actor, team_id)?;
    let db = store.connection()?;
    if seq < 0 || seq > latest(&db, team_id)? {
        return Err("群消息序号无效".into());
    }
    db.execute("INSERT INTO team_chat_read VALUES (?1,?2,?3) ON CONFLICT(team,member) DO UPDATE SET seq=max(seq,excluded.seq)",
        params![team_id,actor,seq]).map_err(db_error)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::team_collaboration::edge;

    struct TestRoot(std::path::PathBuf);

    impl Drop for TestRoot {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn store() -> (TestRoot, HostStore) {
        let root = TestRoot(std::env::temp_dir().join(format!("lumo-team-chat-{}", domain::id())));
        let store = HostStore::open(&root.0).unwrap();
        edge::schema(&store).unwrap();
        schema(&store).unwrap();
        (root, store)
    }

    fn draft(team: &str, id: &str, text: &str) -> Value {
        json!({"action":"chat-send","teamId":team,"commandId":id,"text":text,"mentions":[]})
    }

    #[test]
    fn chat_commands_require_team_access_and_do_not_replay_messages() {
        let (_root, store) = store();
        let ack = edge::apply_owned(
            &store,
            "",
            "owner",
            &json!({
                "action":"create-team","commandId":"create","name":"Team","memberName":"Owner"
            }),
        )
        .unwrap()
        .unwrap();
        let team = ack.0["teamId"].as_str().unwrap();
        let first = draft(team, "first", "Hello");
        assert!(edge::apply_owned(&store, team, "stranger", &first).is_err());
        let result = edge::apply_owned(&store, team, "owner", &first)
            .unwrap()
            .unwrap();
        assert_eq!(result.0["seq"], 1);
        assert!(result.1);
        let replay = edge::apply_owned(&store, team, "owner", &first)
            .unwrap()
            .unwrap();
        assert_eq!(replay.0, result.0);
        assert!(!replay.1);
        assert!(
            edge::apply_owned(&store, team, "owner", &draft(team, "first", "Changed")).is_err()
        );
        let mut invalid = draft(team, "wrong-mention", "Hi");
        invalid["mentions"] = json!(["stranger"]);
        assert!(edge::apply_owned(&store, team, "owner", &invalid).is_err());
        let mut reply = draft(team, "reply", "Reply");
        reply["replyTo"] = json!("unknown");
        assert!(edge::apply_owned(&store, team, "owner", &reply).is_err());
        reply["replyTo"] = json!("first");
        assert_eq!(
            edge::apply_owned(&store, team, "owner", &reply)
                .unwrap()
                .unwrap()
                .0["seq"],
            2
        );
        assert!(edge::reassemble(&store, "owner").unwrap()["tasks"]
            .as_array()
            .unwrap()
            .is_empty());
    }

    #[test]
    fn recalling_own_message_syncs_to_existing_replicas_without_changing_chat_positions() {
        let (_root, owner) = store();
        let (_replica_root, replica) = store();
        let created = edge::apply_owned(&owner, "", "owner", &json!({
            "action":"create-team","commandId":"create","name":"Team","memberName":"Owner"
        })).unwrap().unwrap();
        let team = created.0["teamId"].as_str().unwrap();
        let db = owner.connection().unwrap();
        edge::apply_owned(&owner, team, "owner", &draft(team, "old", "Original"))
            .unwrap().unwrap();
        begin_membership(&db, team, "new-member").unwrap();
        let mut reply = draft(team, "reply", "Reply");
        reply["replyTo"] = json!("old");
        edge::apply_owned(&owner, team, "owner", &reply).unwrap().unwrap();
        let first = sync_page(&db, team, "member", 0, Some(0)).unwrap();
        assert!(apply_page(&replica, team, "member", &first).unwrap());

        let command = json!({"action":"chat-recall","teamId":team,"commandId":"recall","messageId":"old"});
        let doc = edge::owned(&db, team).unwrap().unwrap();
        assert!(recall(&db, &doc, "member", &command).is_err());
        assert!(edge::apply_owned(&owner, team, "owner", &command).unwrap().unwrap().1);
        assert!(!edge::apply_owned(&owner, team, "owner", &command).unwrap().unwrap().1);
        let update = sync_page(&db, team, "member", 2, Some(0)).unwrap();
        assert_eq!(update["messages"], json!([]));
        assert_eq!(update["recalls"][0]["id"], "old");
        assert!(apply_page(&replica, team, "member", &update).unwrap());
        assert!(!apply_page(&replica, team, "member", &update).unwrap());
        let copy = replica.connection().unwrap();
        let page = history_page(&copy, team, "member", Some("old"), None).unwrap();
        assert_eq!(page["messages"][0]["recalled"], true);
        assert_eq!(page["messages"][0]["text"], "");
        assert_eq!(page["messages"][0]["seq"], 1);
        assert_eq!(page["messages"][1]["replyTo"], "old");
        assert_eq!(sync_page(&db, team, "new-member", 2, Some(0)).unwrap()["recalls"], json!([]));
        assert!(history_page(&db, team, "new-member", Some("old"), None)
            .unwrap()["messages"].as_array().unwrap().is_empty());
        reply["commandId"] = json!("late-reply");
        assert!(edge::apply_owned(&owner, team, "owner", &reply).is_err());
    }

    #[test]
    fn discussion_receipts_locate_old_topics_and_respect_the_join_boundary() {
        let (_root, store) = store();
        let created = edge::apply_owned(
            &store,
            "",
            "owner",
            &json!({"action":"create-team","commandId":"create","name":"Team","memberName":"Owner"}),
        ).unwrap().unwrap();
        let team = created.0["teamId"].as_str().unwrap();
        let task = edge::apply_owned(
            &store,
            team,
            "owner",
            &json!({"action":"create-task","commandId":"task","teamId":team,
                "title":"Task","instruction":"Discuss it","assignee":"owner"}),
        )
        .unwrap()
        .unwrap()
        .0["taskId"]
            .clone();
        let command = json!({"action":"discuss-in-chat","commandId":"topic","teamId":team,
            "taskId":task,"title":"Topic","text":"Details","blocking":false});
        let receipt = edge::apply_owned(&store, team, "owner", &command)
            .unwrap()
            .unwrap();
        assert_eq!(receipt.0["messageId"], "topic");
        assert_eq!(
            edge::reassemble(&store, "owner").unwrap()["tasks"][0]["threads"][0]["chatMessageId"],
            "topic"
        );
        assert!(
            !edge::apply_owned(&store, team, "owner", &command)
                .unwrap()
                .unwrap()
                .1
        );

        let db = store.connection().unwrap();
        begin_membership(&db, team, "new-member").unwrap();
        for seq in 2..=PAGE + 2 {
            db.execute(
                "INSERT INTO team_chat_messages VALUES (?1,?2,?3,'owner','Later',?2,NULL,'[]')",
                params![team, seq, format!("message-{seq}")],
            )
            .unwrap();
        }
        let history = history_page(&db, team, "owner", Some("topic"), None).unwrap();
        assert_eq!(history["messages"][0]["id"], "topic");
        assert_eq!(history["messages"][0]["text"], "Topic\n\nDetails");
        assert_eq!(
            history["messages"][0]["discussion"],
            json!({"taskId":task,"taskTitle":"Task","title":"Topic","text":"Details"})
        );
        assert_eq!(history["messages"].as_array().unwrap().len(), PAGE as usize);
        assert_eq!(history["hasNewer"], true);
        let newer = history_page(&db, team, "owner", None, Some(PAGE)).unwrap();
        assert_eq!(newer["messages"][0]["seq"], PAGE + 1);
        assert_eq!(newer["hasNewer"], false);
        let hidden = history_page(&db, team, "new-member", Some("topic"), None).unwrap();
        assert!(hidden["messages"].as_array().unwrap().is_empty());
    }

    #[test]
    fn execution_discussions_include_current_task_decisions_and_only_visible_replies() {
        let (_root, store) = store();
        let db = store.connection().unwrap();
        let doc = json!({"team":{"id":"team","members":[{"id":"owner"},{"id":"new-member"}]}});
        send(&db, &doc, "owner", &draft("team", "topic", "Opening"), 1).unwrap();
        let mut reply = draft("team", "reply", "Use the tablet layout");
        reply["replyTo"] = json!("topic");
        send(&db, &doc, "owner", &reply, 2).unwrap();
        begin_membership(&db, "team", "new-member").unwrap();
        let mut nested = draft("team", "nested", "The tablet test passed");
        nested["replyTo"] = json!("reply");
        send(&db, &doc, "owner", &nested, 3).unwrap();
        chat_files::save_details(
            &db,
            "team",
            "nested",
            &json!({"attachments":[{"name":"verification.png","size":30,"mime":"image/png"}]}),
        )
        .unwrap();
        send(
            &db,
            &doc,
            "owner",
            &draft("team", "other", "Unrelated chat"),
            4,
        )
        .unwrap();
        let task = json!({"id":"task","teamId":"team","threads":[
            {"id":"group","title":"Release plan","chatMessageId":"topic","status":"closed",
                "messages":[{"text":"Which layout should we use?"}],"conclusion":"Ship the tablet layout"},
            {"id":"task-thread","title":"Documentation","resolved":true,
                "messages":[{"text":"What to document?"},{"text":"Add a setup example"}],
                "conclusion":"Document setup"}
        ]});

        let context = execution_discussions(&db, &task, "owner").unwrap().unwrap();
        assert_eq!(context["taskId"], "task");
        let group = &context["threads"][1];
        assert_eq!(group["threadId"], "group");
        assert_eq!(group["status"], "closed");
        assert_eq!(group["conclusion"], "Ship the tablet layout");
        assert_eq!(group["recentReplies"][0]["text"], "Use the tablet layout");
        assert_eq!(group["recentReplies"][1]["text"], "The tablet test passed");
        assert_eq!(
            group["recentReplies"][1]["attachments"],
            json!(["verification.png"])
        );
        assert_eq!(group["recentReplies"].as_array().unwrap().len(), 2);
        assert_eq!(
            context["threads"][0]["recentReplies"][0]["text"],
            "Add a setup example"
        );
        assert!(!context.to_string().contains("Unrelated chat"));

        let context = execution_discussions(&db, &task, "new-member")
            .unwrap()
            .unwrap();
        assert_eq!(
            context["threads"][1]["conclusion"],
            "Ship the tablet layout"
        );
        assert!(context["threads"][1].get("recentReplies").is_none());
    }

    #[test]
    fn incremental_replica_skips_prejoin_history_and_retries_atomically() {
        let (_root, owner) = store();
        let db = owner.connection().unwrap();
        let team = json!({"team":{"id":"team","members":[{"id":"owner"}]}});
        send(
            &db,
            &team,
            "owner",
            &draft("team", "before", "Before membership"),
            1,
        )
        .unwrap();
        begin_membership(&db, "team", "member").unwrap();
        for i in 2..=4 {
            let id = format!("message-{i}");
            send(&db, &team, "owner", &draft("team", &id, "Shared"), i).unwrap();
        }
        let page = sync_page(&db, "team", "member", 0, None).unwrap();
        assert_eq!(page["base"], 1);
        let items = page["messages"].as_array().unwrap();
        assert_eq!(items[0]["seq"], 2);
        let (_peer_root, peer) = store();
        let missing = json!({"base":1,"messages":[items[0],items[2]]});
        assert!(apply_page(&peer, "team", "member", &missing).is_err());
        assert_eq!(latest(&peer.connection().unwrap(), "team").unwrap(), 0);
        assert!(apply_page(&peer, "team", "member", &page).unwrap());
        assert!(!apply_page(&peer, "team", "member", &page).unwrap());
        assert_eq!(
            messages(&peer.connection().unwrap(), "team", 1, i64::MAX, false).unwrap(),
            *items
        );
        clear_replica(&peer.connection().unwrap(), "team").unwrap();
        assert_eq!(latest(&peer.connection().unwrap(), "team").unwrap(), 0);
    }
}
