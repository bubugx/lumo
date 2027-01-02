//! Authoritative team state and member replicas both live in the local Host database.
use super::{client, domain};
use crate::host_store::{self, HostStore};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};

pub(super) const INVITE_TTL: u64 = 7 * 24 * 60 * 60 * 1000;

pub(super) fn schema(store: &HostStore) -> Result<(), String> {
    store.connection()?.execute_batch(
        "CREATE TABLE IF NOT EXISTS team_edge_owned(id TEXT PRIMARY KEY, document TEXT NOT NULL);
         CREATE TABLE IF NOT EXISTS team_edge_channels(
            route TEXT PRIMARY KEY, listener TEXT NOT NULL, invite_key TEXT NOT NULL,
            team_id TEXT NOT NULL REFERENCES team_edge_owned(id), expires INTEGER NOT NULL,
            member_id TEXT, member_key TEXT, active INTEGER NOT NULL DEFAULT 1);
         CREATE TABLE IF NOT EXISTS team_edge_joined(
            team_id TEXT PRIMARY KEY, route TEXT NOT NULL UNIQUE, member_key TEXT NOT NULL, document TEXT NOT NULL);
         CREATE TABLE IF NOT EXISTS team_edge_profile(id INTEGER PRIMARY KEY CHECK(id=1), document TEXT NOT NULL);
         CREATE TABLE IF NOT EXISTS team_edge_receipts(
            actor TEXT NOT NULL, id TEXT NOT NULL, fingerprint TEXT NOT NULL, result TEXT NOT NULL,
            PRIMARY KEY(actor,id));"
    ).map_err(db_error)
}

fn db_error(error: impl std::fmt::Display) -> String {
    format!("团队节点：{error}")
}
fn parse(raw: String) -> Result<Value, String> {
    serde_json::from_str(&raw).map_err(db_error)
}

#[derive(Clone)]
pub(super) struct Peer {
    pub team: String,
    pub route: String,
    pub key: String,
}

pub(super) fn profile(store: &HostStore) -> Result<Option<Value>, String> {
    let db = store.connection()?;
    db.query_row(
        "SELECT document FROM team_edge_profile WHERE id=1",
        [],
        |row| row.get(0),
    )
    .optional()
    .map_err(db_error)?
    .map(parse)
    .transpose()
}

pub(super) fn save_profile(
    store: &HostStore,
    actor: &str,
    value: &Value,
) -> Result<Vec<String>, String> {
    let profile = domain::profile(value)?;
    let db = store.connection()?;
    let tx = crate::task_inbox::write_transaction(&db)?;
    let mut docs = tx
        .prepare("SELECT id,document FROM team_edge_owned")
        .map_err(db_error)?;
    let rows = docs
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(db_error)?;
    let mut changed_teams = Vec::new();
    for row in rows {
        let (id, document) = row.map_err(db_error)?;
        let mut document = parse(document)?;
        if domain::set_member_profile(&mut document, actor, &profile)? {
            tx.execute(
                "UPDATE team_edge_owned SET document=?2 WHERE id=?1",
                params![id, document.to_string()],
            )
            .map_err(db_error)?;
            changed_teams.push(id);
        }
    }
    drop(docs);
    tx.execute("INSERT INTO team_edge_profile VALUES(1,?1) ON CONFLICT(id) DO UPDATE SET document=excluded.document",
        [profile.to_string()]).map_err(db_error)?;
    tx.commit().map_err(db_error)?;
    Ok(changed_teams)
}

pub(super) fn listeners(store: &HostStore) -> Result<Vec<(String, String)>, String> {
    let db = store.connection()?;
    let mut query = db.prepare("SELECT route,listener FROM team_edge_channels WHERE member_id IS NOT NULL OR expires>?1").map_err(db_error)?;
    let rows = query
        .query_map([host_store::now() as i64], |r| Ok((r.get(0)?, r.get(1)?)))
        .map_err(db_error)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(db_error)
}

pub(super) fn peers(store: &HostStore) -> Result<Vec<Peer>, String> {
    let db = store.connection()?;
    let mut query = db
        .prepare("SELECT team_id,route,member_key FROM team_edge_joined")
        .map_err(db_error)?;
    let rows = query
        .query_map([], |r| {
            Ok(Peer {
                team: r.get(0)?,
                route: r.get(1)?,
                key: r.get(2)?,
            })
        })
        .map_err(db_error)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(db_error)
}

pub(super) fn subscribers(store: &HostStore) -> Result<Vec<Peer>, String> {
    let db = store.connection()?;
    let mut query = db
        .prepare(
            "SELECT team_id,route,member_key FROM team_edge_channels WHERE member_key IS NOT NULL",
        )
        .map_err(db_error)?;
    let rows = query
        .query_map([], |r| {
            Ok(Peer {
                team: r.get(0)?,
                route: r.get(1)?,
                key: r.get(2)?,
            })
        })
        .map_err(db_error)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(db_error)
}

pub(super) fn channel_active(store: &HostStore, route: &str) -> Result<bool, String> {
    store
        .connection()?
        .query_row(
            "SELECT active FROM team_edge_channels WHERE route=?1",
            [route],
            |r| r.get(0),
        )
        .optional()
        .map_err(db_error)
        .map(|active| active.unwrap_or(false))
}

pub(super) fn owned(db: &Connection, team: &str) -> Result<Option<Value>, String> {
    db.query_row(
        "SELECT document FROM team_edge_owned WHERE id=?1",
        [team],
        |r| r.get(0),
    )
    .optional()
    .map_err(db_error)?
    .map(parse)
    .transpose()
}

pub(super) fn reassemble(store: &HostStore, actor: &str) -> Result<Value, String> {
    let db = store.connection()?;
    let mut query = db
        .prepare(
            "SELECT document, 1 FROM team_edge_owned UNION ALL SELECT document, 0 FROM team_edge_joined",
        )
        .map_err(db_error)?;
    let docs = query
        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, bool>(1)?)))
        .map_err(db_error)?;
    let profile = profile(store)?;
    let mut teams = vec![];
    let mut tasks = vec![];
    for doc in docs {
        let (document, authoritative) = doc.map_err(db_error)?;
        let doc = parse(document)?;
        if domain::role(&doc, actor).is_none() {
            continue;
        }
        let mut doc = domain::scoped_document(&doc, actor, authoritative);
        if let Some(profile) = &profile {
            domain::set_member_profile(&mut doc, actor, profile)?;
        }
        teams.push(doc["team"].clone());
        tasks.extend(doc["tasks"].as_array().into_iter().flatten().cloned());
    }
    teams.sort_by(|a, b| a["id"].as_str().cmp(&b["id"].as_str()));
    tasks.sort_by(|a, b| a["id"].as_str().cmp(&b["id"].as_str()));
    Ok(json!({"memberId":actor,"teams":teams,"tasks":tasks}))
}

pub(super) fn team_for(store: &HostStore, actor: &str, input: &Value) -> Result<String, String> {
    if let Some(task_id) = input["taskId"].as_str() {
        let snapshot = reassemble(store, actor)?;
        if input["action"] == "delete-task" && super::projection::task(&snapshot, task_id).is_none()
        {
            // A lost deletion receipt still needs to reach the same team owner.
            return Ok(domain::field(input, "teamId")?.into());
        }
        let team = super::projection::task(&snapshot, task_id).ok_or("团队任务不存在或不可访问")?;
        return Ok(domain::field(team, "teamId")?.into());
    }
    Ok(domain::field(input, "teamId")?.into())
}

pub(super) fn apply_owned(
    store: &HostStore,
    team: &str,
    actor: &str,
    input: &Value,
) -> Result<Option<(Value, bool)>, String> {
    let db = store.connection()?;
    let tx = crate::task_inbox::write_transaction(&db)?;
    let mut doc = if input["action"] == "create-team" {
        None
    } else {
        let Some(doc) = owned(&tx, team)? else {
            return Ok(None);
        };
        Some(doc)
    };
    let before = doc.clone();
    let chat_after = chat_change_cursor(&tx, team, input)?;
    let result = command(&tx, &mut doc, actor, input)?;
    let chat_changed = chat_changed(chat_after, &result);
    tx.commit().map_err(db_error)?;
    Ok(Some((result, doc != before || chat_changed)))
}

fn chat_change_cursor(db: &Connection, team: &str, input: &Value) -> Result<Option<(&'static str, i64)>, String> {
    Ok(match input["action"].as_str() {
        Some("chat-send") => Some(("seq", super::chat::latest(db, team)?)),
        Some("chat-recall") => Some(("recallRevision", super::chat::recall_revision(db, team)?)),
        _ => None,
    })
}

fn chat_changed(cursor: Option<(&str, i64)>, result: &Value) -> bool {
    cursor.is_some_and(|(field, before)| result[field].as_i64().is_some_and(|n| n > before))
}

fn command(
    db: &Connection,
    doc: &mut Option<Value>,
    actor: &str,
    input: &Value,
) -> Result<Value, String> {
    let command_id = domain::field(input, "commandId")?;
    host_store::valid_id(command_id)?;
    let action = domain::field(input, "action")?;
    let stamp = host_store::fingerprint(input);
    if let Some(doc) = doc {
        if domain::role(doc, actor).is_none() {
            return Err("没有该团队的访问权限".into());
        }
        if action != "leave-team" && !domain::has_access(&doc["team"], actor) {
            return Err("团队访问权限已停用".into());
        }
    }
    let prior = db
        .query_row(
            "SELECT fingerprint,result FROM team_edge_receipts WHERE actor=?1 AND id=?2",
            params![actor, command_id],
            |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
        )
        .optional()
        .map_err(db_error)?;
    if let Some((previous, result)) = prior {
        if stamp != previous {
            return Err("命令标识已被其他操作使用".into());
        }
        return parse(result);
    }
    let at = host_store::now();
    let result = if action == "create-team" {
        let count:i64 = db.query_row("SELECT (SELECT count(*) FROM team_edge_owned)+(SELECT count(*) FROM team_edge_joined)",[],|r|r.get(0)).map_err(db_error)?;
        if count >= 20 {
            return Err("团队数量已达上限".into());
        }
        let team = domain::new_team(input, actor, at)?;
        let id = domain::field(&team["team"], "id")?;
        db.execute(
            "INSERT INTO team_edge_owned VALUES (?1,?2)",
            params![id, team.to_string()],
        )
        .map_err(db_error)?;
        json!({"teamId":id})
    } else {
        let doc = doc.as_mut().ok_or("团队不存在")?;
        let team = domain::field(&doc["team"], "id")?.to_owned();
        if action == "chat-send" {
            super::chat::send(db, doc, actor, input, at)?
        } else if action == "chat-recall" {
            super::chat::recall(db, doc, actor, input)?
        } else if action == "invite" {
            domain::admin(doc, actor)?;
            let pending:i64 = db.query_row("SELECT count(*) FROM team_edge_channels WHERE team_id=?1 AND member_id IS NULL AND expires>?2",params![team,at as i64],|r|r.get(0)).map_err(db_error)?;
            if pending >= 20 {
                return Err("有效邀请数量已达上限".into());
            }
            let listener = client::secret()?;
            let route = client::digest(&listener);
            let key = client::random_key()?;
            let expires = at + INVITE_TTL;
            db.execute(
                "DELETE FROM team_edge_channels WHERE member_id IS NULL AND expires<=?1",
                [at as i64],
            )
            .map_err(db_error)?;
            db.execute("INSERT INTO team_edge_channels(route,listener,invite_key,team_id,expires) VALUES (?1,?2,?3,?4,?5)",
                params![route,listener,key,team,expires as i64]).map_err(db_error)?;
            json!({"teamId":team,"expires":expires,"inviteCode":client::invite_code(&route,&key)})
        } else {
            if action == "discussion-status" {
                let task_id = domain::field(input, "taskId")?;
                let task =
                    &doc["tasks"][domain::task_index(doc, task_id).ok_or("团队任务不存在")?];
                let root = task["threads"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .find(|thread| thread["id"] == input["threadId"])
                    .and_then(|thread| thread["chatMessageId"].as_str())
                    .ok_or("群聊讨论不存在")?;
                super::chat::message(db, &team, actor, root)?.ok_or("群聊讨论不可访问")?;
            }
            let mut result = if action == super::chat_reply::CREATE_TASKS_ACTION {
                super::chat_reply::create_tasks(db, doc, actor, input, at)?
            } else {
                domain::apply(doc, actor, input, at)?
            };
            if matches!(action, "comment" | "reply-comment") {
                super::comment_files::publish(db, doc, actor, input)?;
            }
            if action == "delete-task" {
                super::comment_files::delete_task(db, &team, domain::field(input, "taskId")?)?;
            }
            if action == "discuss-in-chat" {
                let posted = super::chat::send_topic(db, doc, actor, input, at)?;
                result["messageId"] = posted["messageId"].clone();
            }
            db.execute(
                "UPDATE team_edge_owned SET document=?2 WHERE id=?1",
                params![team, doc.to_string()],
            )
            .map_err(db_error)?;
            if matches!(action, "remove-member" | "leave-team") {
                let removed = if action == "leave-team" {
                    actor
                } else {
                    domain::field(input, "memberId")?
                };
                db.execute(
                    "UPDATE team_edge_channels SET active=0 WHERE team_id=?1 AND member_id=?2",
                    params![team, removed],
                )
                .map_err(db_error)?;
            }
            result
        }
    };
    db.execute(
        "INSERT INTO team_edge_receipts VALUES (?1,?2,?3,?4)",
        params![actor, command_id, stamp, result.to_string()],
    )
    .map_err(db_error)?;
    Ok(result)
}

pub(super) fn apply_replica(
    store: &HostStore,
    peer: &Peer,
    actor: &str,
    doc: &Value,
) -> Result<(), String> {
    let id = domain::field(&doc["team"], "id")?;
    if (!peer.team.is_empty() && id != peer.team)
        || domain::role(doc, actor).is_none()
        || !doc["tasks"].is_array()
    {
        return Err("团队节点返回的快照无效".into());
    }
    let db = store.connection()?;
    let existing: Option<String> = db
        .query_row(
            "SELECT route FROM team_edge_joined WHERE team_id=?1",
            [id],
            |r| r.get(0),
        )
        .optional()
        .map_err(db_error)?;
    if existing.is_some_and(|route| route != peer.route) || owned(&db, id)?.is_some() {
        return Err("此节点已经加入团队".into());
    }
    let tx = crate::task_inbox::write_transaction(&db)?;
    if !domain::has_access(&doc["team"], actor) {
        super::chat::clear_replica(&tx, id)?;
    }
    tx.execute("INSERT INTO team_edge_joined VALUES (?1,?2,?3,?4) ON CONFLICT(team_id) DO UPDATE SET document=excluded.document",
        params![id,peer.route,peer.key,doc.to_string()]).map_err(db_error)?;
    tx.commit().map_err(db_error)
}

pub(super) fn replica_check(
    store: &HostStore,
    peer: &Peer,
    actor: &str,
) -> Result<(Option<String>, Option<Value>), String> {
    let raw: Option<String> = store
        .connection()?
        .query_row(
            "SELECT document FROM team_edge_joined WHERE route=?1",
            [&peer.route],
            |row| row.get(0),
        )
        .optional()
        .map_err(db_error)?;
    let version = raw.as_deref().map(client::digest);
    let mut profile = profile(store)?;
    if let (Some(raw), Some(current)) = (&raw, &profile) {
        let document: Value = serde_json::from_str(raw).map_err(db_error)?;
        if document["team"]["members"]
            .as_array()
            .into_iter()
            .flatten()
            .any(|member| {
                member["id"] == actor
                    && member["name"] == current["name"]
                    && member["avatar"] == current["avatar"]
            })
        {
            profile = None;
        }
    }
    Ok((version, profile))
}

pub(super) fn remove_replica(store: &HostStore, peer: &Peer) -> Result<(), String> {
    let db = store.connection()?;
    let tx = crate::task_inbox::write_transaction(&db)?;
    tx.execute("DELETE FROM team_edge_joined WHERE route=?1", [&peer.route])
        .map_err(db_error)?;
    super::chat::clear_replica(&tx, &peer.team)?;
    tx.commit().map_err(db_error)
}

/// Returns a response only for an authenticated packet. The key used to
/// decrypt the packet selects its authorization scope independently of JSON.
pub(super) struct Response {
    pub packet: Value,
    pub changed_team: Option<String>,
}

pub(super) fn receive(
    store: &HostStore,
    route: &str,
    packet: &Value,
) -> Result<Option<Response>, String> {
    let db = store.connection()?;
    let tx = crate::task_inbox::write_transaction(&db)?;
    let channel = tx.query_row("SELECT team_id,invite_key,expires,member_id,member_key,active FROM team_edge_channels WHERE route=?1",
        [route], |r| Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,i64>(2)? as u64,r.get::<_,Option<String>>(3)?,r.get::<_,Option<String>>(4)?,r.get::<_,bool>(5)?)))
        .optional().map_err(db_error)?;
    let Some((team, invite_key, expires, member, member_key, active)) = channel else {
        return Ok(None);
    };
    let decode = |key| client::open(key, route, "request", packet);
    let authenticated = member_key
        .as_deref()
        .and_then(|key| decode(key).ok().map(|request| (key, request)));
    let (key, request, joining) = match authenticated {
        Some((key, request)) => (key, request, false),
        None if expires > host_store::now() => {
            let Ok(request) = decode(&invite_key) else {
                return Ok(None);
            };
            if request["command"]["action"] != "join" {
                return Ok(None);
            }
            (invite_key.as_str(), request, true)
        }
        _ => return Ok(None),
    };
    let request_id = domain::field(&request, "id")?;
    let mut doc = owned(&tx, &team)?;
    let before = doc.clone();
    let chat_after = chat_change_cursor(&tx, &team, &request["command"])?;
    let mut snapshot = false;
    let outcome = if !active {
        json!({"revoked":true})
    } else if joining {
        let result = join(
            &tx,
            &team,
            route,
            &mut doc,
            member.as_deref(),
            member_key.as_deref(),
            &request,
        );
        snapshot = result.is_ok();
        reply(result)
    } else {
        let actor = member.as_deref().ok_or("成员身份无效")?;
        if doc
            .as_ref()
            .and_then(|doc| domain::role(doc, actor))
            .is_none()
        {
            json!({"revoked":true})
        } else if request["commentFile"].is_object() {
            let doc = doc.as_ref().ok_or("团队不存在")?;
            reply(super::comment_files::wire(
                &tx,
                doc,
                actor,
                &request["commentFile"],
            ))
        } else if request["chatFile"].is_object() {
            let doc = doc.as_ref().ok_or("团队不存在")?;
            if domain::has_access(&doc["team"], actor) {
                reply(super::chat_files::wire(
                    &tx,
                    &team,
                    actor,
                    &request["chatFile"],
                ))
            } else {
                json!({"error":"团队访问权限已停用"})
            }
        } else if request["command"]["action"] == "create-team"
            || request["command"]["action"] == "join"
        {
            json!({"error":"此连接仅能操作其所属团队"})
        } else {
            let result = if request["command"].is_null() {
                (|| {
                    if let Some(profile) =
                        request.get("profile").filter(|profile| !profile.is_null())
                    {
                        let profile = domain::profile(profile)?;
                        let document = doc.as_mut().ok_or("团队不存在")?;
                        if domain::has_access(&document["team"], actor)
                            && domain::set_member_profile(document, actor, &profile)?
                        {
                            tx.execute(
                                "UPDATE team_edge_owned SET document=?2 WHERE id=?1",
                                params![team, document.to_string()],
                            )
                            .map_err(db_error)?;
                        }
                    }
                    Ok(json!({"teamId":team}))
                })()
            } else {
                // Roll back all writes on domain failure, including partial operation receipts.
                tx.execute_batch("SAVEPOINT team_command")
                    .map_err(db_error)?;
                let result = if request["command"]
                    .get("teamId")
                    .is_some_and(|id| id != &team)
                {
                    Err("此连接仅能操作其所属团队".into())
                } else {
                    command(&tx, &mut doc, actor, &request["command"])
                };
                if result.is_err() {
                    tx.execute_batch("ROLLBACK TO team_command")
                        .map_err(db_error)?;
                }
                tx.execute_batch("RELEASE team_command").map_err(db_error)?;
                result
            };
            snapshot = result.is_ok();
            reply(result)
        }
    };
    let mut response = outcome;
    response["id"] = json!(request_id);
    response["taskConversationForAllMembers"] = json!(true);
    let chat_changed = chat_changed(chat_after, &response["result"]);
    let changed_team = (snapshot && (doc != before || chat_changed)).then(|| team.clone());
    if snapshot {
        let actor = if joining {
            domain::field(&request, "member")?
        } else {
            member.as_deref().ok_or("成员身份无效")?
        };
        let doc = doc.ok_or("团队不存在")?;
        if domain::role(&doc, actor).is_none() {
            response["revoked"] = json!(true);
        } else {
            if let Some(after) = request["chatAfter"].as_i64().filter(|after| *after >= 0) {
                if domain::has_access(&doc["team"], actor) {
                    let recalls = request["chatRecallAfter"].as_i64().filter(|n| *n >= 0);
                    response["chat"] = super::chat::sync_page(&tx, &team, actor, after, recalls)?;
                }
            }
            let document = domain::scoped_document(&doc, actor, true);
            let version = client::digest(&document.to_string());
            if !joining && request["command"].is_null() && request["knownVersion"] == version {
                response["unchanged"] = json!(true);
            } else {
                response["document"] = document;
            }
        }
    }
    // Older team documents can approach the relay frame limit. The next
    // unchanged pull still carries the chat page without the document.
    if response["document"].is_object()
        && response["chat"].is_object()
        && response.to_string().len() > crate::relay_io::MAX_MESSAGE_BYTES * 2 / 3
    {
        response["chatPending"] = json!(["messages", "recalls"].iter().any(|key| {
            response["chat"][*key].as_array().is_some_and(|items| !items.is_empty())
        }));
        response
            .as_object_mut()
            .expect("edge response is an object")
            .remove("chat");
    }
    let encrypted = client::seal(key, route, "response", response)?;
    tx.commit().map_err(db_error)?;
    Ok(Some(Response {
        packet: encrypted,
        changed_team,
    }))
}

fn reply(result: Result<Value, String>) -> Value {
    match result {
        Ok(result) => json!({"result":result}),
        Err(error) => json!({"error":error}),
    }
}

fn join(
    db: &Connection,
    team: &str,
    route: &str,
    doc: &mut Option<Value>,
    member: Option<&str>,
    member_key: Option<&str>,
    input: &Value,
) -> Result<Value, String> {
    let actor = domain::field(input, "member")?;
    let key = domain::field(input, "memberKey")?;
    if !client::is_digest(actor) || !client::valid_key(key) {
        return Err("成员身份无效".into());
    }
    let proof = &input["proof"];
    if proof["purpose"] != "join-team"
        || proof["route"] != route
        || proof["member"] != actor
        || proof["memberKey"] != key
        || proof["memberName"] != input["command"]["memberName"]
    {
        return Err("邀请身份与请求不匹配".into());
    }
    client::verify(actor, proof, domain::field(input, "signature")?)?;
    if let Some(member) = member {
        if actor != member || Some(key) != member_key {
            return Err("邀请已被使用".into());
        }
        return Ok(json!({"teamId":team}));
    }
    let doc = doc.as_mut().ok_or("团队不存在")?;
    super::chat::begin_membership(db, team, actor)?;
    domain::add_member(
        doc,
        actor,
        &input["command"]["memberName"],
        "member",
        host_store::now(),
    )?;
    db.execute(
        "UPDATE team_edge_owned SET document=?2 WHERE id=?1",
        params![team, doc.to_string()],
    )
    .map_err(db_error)?;
    db.execute(
        "UPDATE team_edge_channels SET member_id=?2,member_key=?3 WHERE route=?1",
        params![route, actor, key],
    )
    .map_err(db_error)?;
    Ok(json!({"teamId":team}))
}
