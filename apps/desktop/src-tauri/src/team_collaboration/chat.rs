//! Team chat is stored at the team edge and synchronized over its member channel.
use super::{chat_files, client, domain, host, notify, require_enabled};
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
            at INTEGER NOT NULL, error TEXT, accepted INTEGER NOT NULL DEFAULT 0);"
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
        let exists: bool = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM team_chat_messages WHERE team=?1 AND id=?2 AND seq>?3)",
            params![team_id,reply_id,boundary(db,team_id,actor)?], |row| row.get(0),
        ).map_err(db_error)?;
        if !exists {
            return Err("引用的群消息不可访问".into());
        }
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
    {
        chat_files::save_details(
            db,
            team_id,
            &draft.command_id,
            &json!({"attachments":files,"taskRefs":draft.task_refs,"messageRefs":draft.message_refs,
                "agentTarget":draft.agent_target,"agent":agent}),
        )?;
    }
    Ok(json!({"teamId":team_id,"messageId":draft.command_id,"seq":seq}))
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
    Ok(json!({"base":base,"messages":items,"more":cursor < latest(db, team)?}))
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
        if item["attachments"].is_array()
            || item["taskRefs"].is_array()
            || item["messageRefs"].is_array()
            || item["agentTarget"].is_string()
            || item["agent"].is_string()
        {
            chat_files::save_details(
                &tx,
                team,
                domain::field(item, "id")?,
                &json!({"attachments":item["attachments"],"taskRefs":item["taskRefs"],
                    "messageRefs":item["messageRefs"],"agentTarget":item["agentTarget"],"agent":item["agent"]}),
            )?;
        }
        cursor = seq;
    }
    clear_confirmed(&tx, team)?;
    tx.commit().map_err(db_error)?;
    Ok(removed > 0 || cursor != previous)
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
    let change = tx.execute("INSERT INTO team_chat_outbox(id,team,author,command,at,error) VALUES (?1,?2,?3,?4,?5,NULL) ON CONFLICT(id) DO UPDATE SET error=NULL
        WHERE team_chat_outbox.command=excluded.command AND team_chat_outbox.author=excluded.author",
        params![draft.command_id,team_id,actor,command.to_string(),host_store::now() as i64]).map_err(db_error)?;
    if change == 0 {
        return Err("消息标识已被其他操作使用".into());
    }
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
) -> Result<Value, String> {
    main_window(&window)?;
    state(&app, team_id, before)
}

pub(crate) fn state(
    app: &AppHandle,
    team_id: Option<String>,
    before: Option<i64>,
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
                "SELECT count(*) FROM team_chat_messages WHERE team=?1 AND seq>?2 AND author!=?3",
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
    Ok(
        json!({"unread":unread,"messages":items,"pending":pending,"hasOlder":items.len()==PAGE as usize}),
    )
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
        let page = sync_page(&db, "team", "member", 0).unwrap();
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
