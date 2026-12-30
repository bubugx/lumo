//! A reader can ask for one explicitly shared note or recorded result. The
//! source resolves every read against its own task and checks the current team
//! authorization before releasing a signed, end-to-end encrypted response.
use super::{client, delivery, domain, edge, projection};
use crate::{
    host_store::{self, HostStore},
    task_inbox,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use ring::{agreement, hkdf, rand::SystemRandom};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use tauri::AppHandle;

const MAX_CONTEXT: usize = 24_000;

fn error(value: impl std::fmt::Display) -> String {
    value.to_string()
}

pub(super) fn schema(store: &HostStore) -> Result<(), String> {
    store.connection()?.execute_batch(
        "CREATE TABLE IF NOT EXISTS team_context_grants(
            id TEXT PRIMARY KEY, route TEXT UNIQUE NOT NULL, listener TEXT NOT NULL,
            channel_key TEXT NOT NULL, task_id TEXT NOT NULL, local_id TEXT NOT NULL,
            reader TEXT NOT NULL, source_id TEXT NOT NULL, source_revision INTEGER NOT NULL,
            expires INTEGER NOT NULL, active INTEGER NOT NULL);
         CREATE INDEX IF NOT EXISTS team_context_grants_task ON team_context_grants(task_id);
         CREATE TABLE IF NOT EXISTS team_context_reads(
            grant_id TEXT NOT NULL, request_id TEXT NOT NULL, reader TEXT NOT NULL, at INTEGER NOT NULL,
            PRIMARY KEY(grant_id,request_id));"
    ).map_err(error)
}

pub(super) fn listeners(store: &HostStore, actor: &str) -> Result<Vec<(String, String)>, String> {
    let db = store.connection()?;
    let snapshot = edge::reassemble(store, actor)?;
    let published: std::collections::HashSet<_> = snapshot["tasks"]
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|task| task["contexts"].as_array().into_iter().flatten())
        .filter(|grant| !grant["deliveryId"].is_null() && grant["source"] == actor)
        .filter_map(|grant| grant["id"].as_str())
        .collect();
    let mut query = db
        .prepare("SELECT route,listener,id,source_id FROM team_context_grants WHERE active=1 AND expires>?1")
        .map_err(error)?;
    let rows = query
        .query_map([host_store::now() as i64], |row| {
            Ok((
                row.get(0)?,
                row.get(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
            ))
        })
        .map_err(error)?;
    Ok(rows
        .collect::<Result<Vec<_>, _>>()
        .map_err(error)?
        .into_iter()
        .filter(|(_, _, id, source)| {
            !source.starts_with(delivery::FILE_SOURCE) || published.contains(id.as_str())
        })
        .map(|(route, listener, _, _)| (route, listener))
        .collect())
}

pub(super) fn stage_delivery_grants(
    db: &Connection,
    task: &str,
    delivery_id: &str,
    readers: Vec<&str>,
) -> Result<Value, String> {
    let mut grants = Vec::new();
    for reader in readers {
        let listener = client::secret()?;
        let route = client::digest(&listener);
        let key = client::random_key()?;
        let id = domain::id();
        let expires = delivery::GRANT_EXPIRY;
        db.execute(
            "INSERT INTO team_context_grants VALUES(?1,?2,?3,?4,?5,'',?6,?7,0,?8,1)",
            params![
                id,
                route,
                listener,
                key,
                task,
                reader,
                format!("{}{delivery_id}", delivery::FILE_SOURCE),
                expires as i64
            ],
        )
        .map_err(error)?;
        grants.push(json!({"id":id,"reader":reader,"route":route,"key":key}));
    }
    Ok(json!(grants))
}

struct Source {
    id: String,
    revision: u64,
    text: String,
}

fn source(db: &Connection, local_id: &str, source_id: &str) -> Result<Source, String> {
    let item = task_inbox::team_projection::item_on(db, local_id)?;
    let (revision, text) = if source_id == "delivery" {
        (
            item.revision,
            item.recorded_evidence.ok_or("本任务没有已登记的交付依据")?,
        )
    } else {
        let note = db.query_row(
            "SELECT document FROM task_inbox_timeline WHERE task_id=?1 AND id=?2 AND kind='note'",
            params![local_id,source_id],|r|r.get::<_,String>(0))
            .optional().map_err(error)?.ok_or("笔记不属于当前任务或已移除")?;
        let note: Value = serde_json::from_str(&note).map_err(error)?;
        let revision = note["revision"].as_u64().ok_or("笔记版本无效")?;
        (revision, domain::field(&note, "text")?.to_owned())
    };
    if text.is_empty() || text.len() > MAX_CONTEXT {
        return Err("此记录为空或超过 24 KB，请先整理为单独的任务笔记".into());
    }
    Ok(Source {
        id: source_id.into(),
        revision,
        text,
    })
}

fn bound_local(store: &HostStore, task: &str) -> Result<String, String> {
    projection::bindings(store)?
        .into_iter()
        .find(|binding| binding.task_id == task && binding.mode == "execution")
        .map(|binding| binding.local_id)
        .ok_or("仅当前任务的本机执行节点可以授权上下文".into())
}

fn sources(store: &HostStore, task_id: &str) -> Result<Value, String> {
    let db = store.connection()?;
    let local_id = bound_local(store, task_id)?;
    let mut query = db.prepare(
        "SELECT id FROM task_inbox_timeline WHERE task_id=?1 AND kind='note' ORDER BY at DESC,id DESC LIMIT 60"
    ).map_err(error)?;
    let rows = query
        .query_map([&local_id], |row| row.get::<_, String>(0))
        .map_err(error)?;
    let mut sources = vec![];
    for id in rows {
        if let Ok(source) = source(&db, &local_id, &id.map_err(error)?) {
            sources.push(json!({"id":source.id,"revision":source.revision,"text":source.text}));
        }
    }
    if let Ok(source) = source(&db, &local_id, "delivery") {
        sources.insert(
            0,
            json!({"id":source.id,"revision":source.revision,"text":source.text}),
        );
    }
    Ok(json!({"sources":sources}))
}

struct Grant {
    id: String,
    key: String,
    task_id: String,
    local_id: String,
    reader: String,
    source_id: String,
    source_revision: u64,
    expires: u64,
    active: bool,
}

fn grant_on(db: &Connection, route: &str) -> Result<Option<Grant>, String> {
    db.query_row(
        "SELECT id,channel_key,task_id,local_id,reader,source_id,source_revision,expires,active
        FROM team_context_grants WHERE route=?1",
        [route],
        |r| {
            Ok(Grant {
                id: r.get(0)?,
                key: r.get(1)?,
                task_id: r.get(2)?,
                local_id: r.get(3)?,
                reader: r.get(4)?,
                source_id: r.get(5)?,
                source_revision: r.get::<_, i64>(6)? as u64,
                expires: r.get::<_, i64>(7)? as u64,
                active: r.get(8)?,
            })
        },
    )
    .optional()
    .map_err(error)
}

fn signature_bytes(value: &Value, field: &str) -> Result<Vec<u8>, String> {
    let value = domain::field(value, field)?;
    if value.len() > 100 {
        return Err("上下文签名材料无效".into());
    }
    STANDARD
        .decode(value)
        .map_err(|_| "上下文签名材料无效".into())
}

struct KeyBytes;
impl hkdf::KeyType for KeyBytes {
    fn len(&self) -> usize {
        32
    }
}

fn content_key(
    private: agreement::EphemeralPrivateKey,
    remote: Vec<u8>,
    request_id: &str,
) -> Result<String, String> {
    let peer = agreement::UnparsedPublicKey::new(&agreement::X25519, remote);
    let shared = agreement::agree_ephemeral(private, &peer, |shared| {
        let salt = hkdf::Salt::new(hkdf::HKDF_SHA256, request_id.as_bytes());
        let secret = salt.extract(shared);
        let info = [b"lumo-team-context-v1".as_slice()];
        let mut key = [0; 32];
        secret
            .expand(&info, KeyBytes)
            .and_then(|okm| okm.fill(&mut key))
            .map(|()| STANDARD.encode(key))
    })
    .map_err(|_| "无法协商上下文传输密钥")?;
    shared.map_err(|_| "无法派生上下文传输密钥".into())
}

pub(super) async fn receive(
    store: &HostStore,
    route: &str,
    token: &str,
    encrypted: &Value,
) -> Result<Option<Value>, String> {
    let grant = {
        let db = store.connection()?;
        grant_on(&db, route)?
    };
    let Some(grant) = grant else { return Ok(None) };
    let Ok(request) = client::open(&grant.key, route, "request", encrypted) else {
        return Ok(None);
    };
    let payload = &request["proof"];
    let id = domain::field(&request, "id")?;
    if payload["purpose"] != "read-task-context"
        || payload["id"] != id
        || payload["contextId"] != grant.id
        || payload["taskId"] != grant.task_id
        || payload["route"] != route
        || payload["reader"] != grant.reader
        || client::verify(
            &grant.reader,
            payload,
            domain::field(&request, "signature")?,
        )
        .is_err()
    {
        return Ok(None);
    }
    let remote_key = signature_bytes(payload, "ephemeral")?;
    let ephemeral =
        agreement::EphemeralPrivateKey::generate(&agreement::X25519, &SystemRandom::new())
            .map_err(|_| "无法生成上下文传输密钥")?;
    let public_key = ephemeral
        .compute_public_key()
        .map_err(|_| "无法生成上下文传输公钥")?;
    let key = content_key(ephemeral, remote_key, id)?;
    let result = read_at_source(store, token, route, &grant, id, payload).await;
    let content = match result {
        Ok(content) => content,
        Err(error) => json!({"error":error}),
    };
    let payload = json!({"id":id,"contextId":grant.id,"taskId":grant.task_id,"reader":grant.reader,"route":route,
        "ephemeral":STANDARD.encode(public_key.as_ref()),
        "content":client::seal(&key,route,"task-context",content)?});
    let response = json!({"id":id,"proof":payload,"signature":client::sign(token,&payload)?});
    client::seal(&grant.key, route, "response", response).map(Some)
}

pub(super) async fn current_snapshot(
    store: &HostStore,
    actor: &str,
    task_id: &str,
) -> Result<Value, String> {
    let snapshot = edge::reassemble(store, actor)?;
    let task = projection::task(&snapshot, task_id).ok_or("任务已不可访问")?;
    let team = domain::field(task, "teamId")?;
    let remote = edge::peers(store)?
        .into_iter()
        .find(|peer| peer.team == team);
    if let Some(peer) = remote {
        // Current membership is mandatory for context access. A cached team
        // cannot authorize a private read when the team edge is offline.
        client::pull(store, actor, &peer, None)
            .await
            .map_err(|e| e.message)?;
    }
    edge::reassemble(store, actor)
}

async fn read_at_source(
    store: &HostStore,
    token: &str,
    route: &str,
    grant: &Grant,
    request_id: &str,
    proof: &Value,
) -> Result<Value, String> {
    if !grant.active || grant.expires <= host_store::now() {
        return Err("授权已撤销或过期".into());
    }
    let actor = client::actor(token)?;
    let delivery_id = grant.source_id.strip_prefix(delivery::FILE_SOURCE);
    let snapshot = current_snapshot(store, &actor, &grant.task_id).await?;
    let task = projection::task(&snapshot, &grant.task_id).ok_or("任务已不可访问")?;
    let team = snapshot["teams"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|team| team["id"] == task["teamId"])
        .ok_or("任务团队不可访问")?;
    if !domain::has_access(team, &actor)
        || !domain::participant(task, &actor)
        || !domain::has_access(team, &grant.reader)
        || !domain::participant(task, &grant.reader)
        || descriptor(task, &grant.id).is_none_or(|d| {
            d["route"] != route
                || d["reader"] != grant.reader
                || d["source"] != actor
                || d["deliveryId"].as_str() != delivery_id
        })
        || (delivery_id.is_none()
            && (task["assignee"] != actor || bound_local(store, &grant.task_id)? != grant.local_id))
    {
        return Err("当前任务或成员授权已变更".into());
    }
    let db = store.connection()?;
    let tx = task_inbox::write_transaction(&db)?;
    if grant_on(&tx, route)?
        .is_none_or(|current| !current.active || current.expires <= host_store::now())
    {
        return Err("授权已撤销或过期".into());
    }
    let content = if let Some(delivery_id) = delivery_id {
        delivery::page(
            &tx,
            task,
            delivery_id,
            domain::field(proof, "artifactId")?,
            &actor,
            proof["offset"].as_u64().ok_or("交付文件读取位置无效")?,
        )?
    } else {
        let source = source(&tx, &grant.local_id, &grant.source_id)?;
        if source.revision != grant.source_revision {
            return Err("来源内容已更新，需要重新授权".into());
        }
        json!({"text":source.text,"sourceId":source.id,"revision":source.revision})
    };
    let recorded = tx
        .execute(
            "INSERT OR IGNORE INTO team_context_reads VALUES (?1,?2,?3,?4)",
            params![grant.id, request_id, grant.reader, host_store::now() as i64],
        )
        .map_err(error)?;
    if recorded == 0 {
        return Err("此上下文请求已处理".into());
    }
    tx.commit().map_err(error)?;
    Ok(content)
}

fn descriptor<'a>(task: &'a Value, id: &str) -> Option<&'a Value> {
    task["contexts"]
        .as_array()?
        .iter()
        .find(|grant| grant["id"] == id)
}

pub(super) async fn read(
    store: &HostStore,
    token: &str,
    task_id: &str,
    context_id: &str,
) -> Result<Value, String> {
    let actor = client::actor(token)?;
    let snapshot = edge::reassemble(store, &actor)?;
    let task = projection::task(&snapshot, task_id).ok_or("团队任务不可访问")?;
    let grant = descriptor(task, context_id)
        .filter(|grant| {
            grant["deliveryId"].is_null()
                && grant["reader"] == actor
                && grant["expires"].as_u64().unwrap_or(0) > host_store::now()
        })
        .ok_or("此内容未授权给当前成员，或已过期")?;
    exchange_read(token, domain::field(task, "teamId")?, task_id, grant, None).await
}

pub(super) async fn exchange_read(
    token: &str,
    team_id: &str,
    task_id: &str,
    grant: &Value,
    file: Option<(&str, u64)>,
) -> Result<Value, String> {
    let context_id = domain::field(grant, "id")?;
    let actor = client::actor(token)?;
    let peer = edge::Peer {
        team: team_id.into(),
        route: domain::field(grant, "route")?.into(),
        key: domain::field(grant, "key")?.into(),
    };
    let id = domain::id();
    let ephemeral =
        agreement::EphemeralPrivateKey::generate(&agreement::X25519, &SystemRandom::new())
            .map_err(|_| "无法生成上下文传输密钥")?;
    let public_key = ephemeral
        .compute_public_key()
        .map_err(|_| "无法生成上下文传输公钥")?;
    let mut proof = json!({"id":id,"contextId":context_id,"taskId":task_id,"reader":actor,"route":peer.route,
        "purpose":"read-task-context","ephemeral":STANDARD.encode(public_key.as_ref())});
    if let Some((artifact, offset)) = file {
        proof["artifactId"] = json!(artifact);
        proof["offset"] = json!(offset);
    }
    let response = client::exchange(
        &peer,
        &peer.key,
        json!({"id":id,"proof":proof,"signature":client::sign(token,&proof)?}),
    )
    .await
    .map_err(|error| error.message)?;
    let proof = &response["proof"];
    if proof["id"] != id
        || proof["contextId"] != context_id
        || proof["taskId"] != task_id
        || proof["route"] != peer.route
        || proof["reader"] != actor
    {
        return Err("上下文回执与请求不匹配".into());
    }
    client::verify(
        domain::field(grant, "source")?,
        proof,
        domain::field(&response, "signature")?,
    )?;
    let key = content_key(ephemeral, signature_bytes(proof, "ephemeral")?, &id)?;
    let content = client::open(&key, &peer.route, "task-context", &proof["content"])?;
    if let Some(error) = content["error"].as_str() {
        return Err(error.into());
    }
    Ok(content)
}

async fn grant(
    app: &AppHandle,
    store: &HostStore,
    token: &str,
    actor: &str,
    task: &Value,
    input: &Value,
) -> Result<Value, String> {
    if task["assignee"] != actor {
        return Err("仅任务执行人可以授权本机任务记录".into());
    }
    let task_id = domain::field(task, "id")?;
    let local_id = bound_local(store, task_id)?;
    let reader = domain::field(input, "reader")?;
    if reader == actor || !domain::participant(task, reader) {
        return Err("请选择同一任务的其他参与人".into());
    }
    let source_id = domain::field(input, "sourceId")?;
    let source = source(&store.connection()?, &local_id, source_id)?;
    if input["sourceRevision"].as_u64() != Some(source.revision) {
        return Err("来源内容已更新，请重新预览".into());
    }
    let expires = host_store::now()
        + input["hours"]
            .as_u64()
            .filter(|h| (1..=168).contains(h))
            .ok_or("授权期限无效")?
            * 3_600_000;
    let title = domain::field(input, "title")?;
    let listener = client::secret()?;
    let route = client::digest(&listener);
    let key = client::random_key()?;
    let id = domain::id();
    store
        .connection()?
        .execute(
            "INSERT INTO team_context_grants VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,1)",
            params![
                id,
                route,
                listener,
                key,
                task_id,
                local_id,
                reader,
                source_id,
                source.revision as i64,
                expires as i64
            ],
        )
        .map_err(error)?;
    let command = json!({"action":"share-context","commandId":id,"taskId":task_id,"revision":task["revision"],
        "grant":{"id":id,"reader":reader,"route":route,"key":key,"title":title,"expires":expires}});
    match client::request(app, store, token, &command).await {
        Ok(result) => Ok(result),
        Err(error) => {
            // Keep an uncertain grant disabled. A lost receipt must never
            // silently enable disclosure after the local user sees a failure.
            store
                .connection()?
                .execute("UPDATE team_context_grants SET active=0 WHERE id=?1", [id])
                .map_err(self::error)?;
            Err(error.message)
        }
    }
}

async fn revoke(
    app: &AppHandle,
    store: &HostStore,
    token: &str,
    actor: &str,
    task: &Value,
    input: &Value,
) -> Result<Value, String> {
    let task_id = domain::field(task, "id")?;
    let context_id = domain::field(input, "contextId")?;
    if descriptor(task, context_id).is_none_or(|grant| grant["source"] != actor) {
        return Err("仅来源节点可以撤销授权".into());
    }
    store
        .connection()?
        .execute(
            "UPDATE team_context_grants SET active=0 WHERE id=?1 AND task_id=?2",
            params![context_id, task_id],
        )
        .map_err(error)?;
    let command = json!({"action":"revoke-context","commandId":domain::id(),"taskId":task_id,"revision":task["revision"],"contextId":context_id});
    client::request(app, store, token, &command)
        .await
        .map_err(|error| format!("本机授权已撤销。团队状态同步待重试。{}", error.message))
}

pub(crate) async fn dispatch(app: &AppHandle, request: &Value) -> Result<Value, String> {
    let runtime = app.state::<super::Runtime>();
    let _gate = runtime.gate.lock().await;
    let (store, root) = super::host(app);
    super::require_enabled(&store)?;
    let token = client::credential(&root, false)?.ok_or("请先加入团队")?;
    let actor = client::actor(&token)?;
    let task_id = domain::field(request, "taskId")?;
    let action = domain::field(request, "action")?;
    if action == "read" {
        return read(
            &store,
            &token,
            task_id,
            domain::field(request, "contextId")?,
        )
        .await;
    }
    let snapshot = edge::reassemble(&store, &actor)?;
    let task = projection::task(&snapshot, task_id).ok_or("团队任务不可访问")?;
    let response = match action {
        "sources" if task["assignee"] == actor => return sources(&store, task_id),
        "grant" => grant(app, &store, &token, &actor, task, request).await,
        "revoke" => revoke(app, &store, &token, &actor, task, request).await,
        _ => return Err("当前操作不在此任务的上下文授权范围内".into()),
    };
    super::ensure_listeners(app, &store, &token)?;
    let response = response?;
    projection::cache(&store, &response["snapshot"])?;
    super::notify(app);
    Ok(response["result"].clone())
}

use tauri::Manager;
