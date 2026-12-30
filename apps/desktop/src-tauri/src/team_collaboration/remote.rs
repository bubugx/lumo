//! Team operations made by a paired controller acting on this Host.
use super::{chat, chat_files, chat_reply, private_context};
use crate::{remote_tasks, Hub};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::{
    collections::VecDeque,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager};

const PAGE_BYTES: usize = 192 * 1024;
const MAX_BYTES: usize = 16 * 1024 * 1024;

struct Response {
    id: String,
    room: String,
    access: String,
    team_id: Option<String>,
    created: Instant,
    body: Vec<u8>,
}

#[derive(Default)]
pub(super) struct Responses(std::sync::Mutex<VecDeque<Response>>);

fn page(body: &[u8], offset: usize, id: &str) -> Result<Value, String> {
    if offset >= body.len() || offset % PAGE_BYTES != 0 {
        return Err("团队响应分页位置无效".into());
    }
    let end = body.len().min(offset + PAGE_BYTES);
    Ok(json!({"page":STANDARD.encode(&body[offset..end]), "id":id,
        "next":(end < body.len()).then_some(end)}))
}

pub(crate) async fn dispatch(
    app: &AppHandle,
    room: &str,
    access: &str,
    request: Value,
) -> Result<Value, String> {
    let operation = super::text(&request, "operation")?;
    let args = &request["args"];
    let runtime = app.state::<super::Runtime>();
    if operation == "page" {
        super::require_enabled(&app.state::<Hub>().host)?;
        let id = super::text(args, "id")?;
        let offset = args["offset"]
            .as_u64()
            .and_then(|n| usize::try_from(n).ok())
            .ok_or("团队响应分页位置无效")?;
        let entries = runtime
            .remote_responses
            .0
            .lock()
            .map_err(|_| "团队响应不可用")?;
        let entry = entries
            .iter()
            .find(|entry| {
                entry.id == id
                    && entry.room == room
                    && entry.access == access
                    && entry.created.elapsed() < Duration::from_secs(60)
            })
            .ok_or("团队响应已失效，请重新读取")?;
        if let Some(team_id) = &entry.team_id {
            let (store, actor) = chat::identity(app)?;
            chat::require_member(&store, &actor, team_id)?;
        }
        return page(&entry.body, offset, &entry.id);
    }

    let result = run(app, room, operation, args).await?;
    let body = serde_json::to_vec(&result).map_err(|error| error.to_string())?;
    // Delivery reads already have an application-level offset and revalidate
    // access for every chunk. Keep these bytes out of the response cache.
    if operation == "team_collaboration_delivery_access" {
        if body.len() > 320 * 1024 {
            return Err("团队交付响应超过远程读取上限".into());
        }
        return Ok(json!({"value":result}));
    }
    if body.len() <= PAGE_BYTES {
        return Ok(json!({"value":result}));
    }
    if body.len() > MAX_BYTES {
        return Err("团队数据超过远程读取上限".into());
    }
    let id = uuid::Uuid::new_v4().to_string();
    let first = page(&body, 0, &id)?;
    let mut entries = runtime
        .remote_responses
        .0
        .lock()
        .map_err(|_| "团队响应不可用")?;
    entries.retain(|entry| entry.created.elapsed() < Duration::from_secs(60));
    while entries.len() >= 8
        || entries.iter().map(|entry| entry.body.len()).sum::<usize>() + body.len() > MAX_BYTES
    {
        entries.pop_front();
    }
    entries.push_back(Response {
        id,
        room: room.into(),
        access: access.into(),
        team_id: args["teamId"].as_str().map(str::to_owned),
        created: Instant::now(),
        body,
    });
    Ok(first)
}

async fn run(app: &AppHandle, room: &str, operation: &str, args: &Value) -> Result<Value, String> {
    let hub = app.state::<Hub>();
    if operation == "team_collaboration_state" {
        let state = if args["refreshNow"] == true && super::enabled(app)? {
            super::refresh(app).await?
        } else {
            super::state(app)?
        };
        let version = crate::host_store::fingerprint(&state);
        return Ok(
            json!({"version":version,"snapshot":(args["version"] != version).then_some(state)}),
        );
    }
    super::require_enabled(&hub.host)?;
    let team_id = || super::text(args, "teamId");
    match operation {
        "team_collaboration_command" => {
            let local = args["localId"].as_str().map(str::to_owned);
            super::command(app, args["request"].clone(), local).await
        }
        "team_collaboration_set_profile" => super::set_profile(app, &args["profile"]).await,
        "team_collaboration_context_access" => {
            private_context::dispatch(app, &args["request"]).await
        }
        "team_collaboration_delivery_access" => super::delivery_access(app, &args["request"]).await,
        "team_chat_state" => chat::state(
            app,
            args["teamId"].as_str().map(str::to_owned),
            args["before"].as_i64(),
        ),
        "team_chat_send" => {
            let team = team_id()?;
            let mut draft = args["draft"].clone();
            let fields = draft.as_object_mut().ok_or("群消息格式无效")?;
            fields.remove("files");
            if let Some(files) = args.get("uploads") {
                let files = files
                    .as_array()
                    .filter(|files| files.len() <= 4)
                    .ok_or("群附件列表无效")?;
                let mut remaining = 2 * 1024 * 1024;
                let mut prepared = Vec::new();
                for file in files {
                    let id = super::text(file, "id")?;
                    let name = super::text(file, "name")?;
                    let data =
                        remote_tasks::uploads::read_complete(&hub.file, room, id, remaining)?;
                    remaining -= data.len();
                    prepared.push(json!({"name":name,"data":STANDARD.encode(data)}));
                }
                fields.insert("files".into(), json!(prepared));
            }
            chat::enqueue(
                app,
                team,
                serde_json::from_value(draft).map_err(|_| "群消息格式无效")?,
            )?;
            Ok(Value::Null)
        }
        "team_chat_file" => {
            let index = args["file"]
                .as_u64()
                .and_then(|n| usize::try_from(n).ok())
                .ok_or("群附件无效")?;
            Ok(json!(
                chat_files::fetch(app, team_id()?, super::text(args, "messageId")?, index).await?
            ))
        }
        "team_chat_read" => {
            chat::mark_read(
                app,
                team_id()?,
                args["seq"].as_i64().ok_or("群消息序号无效")?,
            )?;
            Ok(Value::Null)
        }
        "team_chat_reply_settings" => {
            let settings = chat_reply::configure(app, team_id()?, args.get("settings")).await?;
            let profiles: Vec<_> = crate::host_snapshot::load(&hub.file, &hub.host)?["profiles"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|profile| {
                    Some(json!({"id":profile["id"].as_str()?,"name":profile["name"].as_str()?}))
                })
                .collect();
            Ok(json!({"settings":settings,"profiles":profiles}))
        }
        _ => Err("不支持的团队远程操作".into()),
    }
}
