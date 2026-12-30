//! Prepare delivery drafts from the assigned Host's current execution and retain
//! only confirmed files. File bytes travel over the existing private context relay.
use super::{client, domain, edge, private_context, projection};
use crate::{
    data_paths,
    host_store::{self, HostStore},
    task_inbox,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use percent_encoding::percent_decode_str;
use pulldown_cmark::{Event, Parser, Tag};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
};

pub(super) const FILE_SOURCE: &str = "delivery-files:";
pub(super) const FILE_LINK: &str = "lumo-team-file:";
pub(super) const GRANT_EXPIRY: u64 = i64::MAX as u64;
const MAX_FILE_BYTES: u64 = 20 * 1024 * 1024;
const MAX_DELIVERY_BYTES: u64 = 40 * 1024 * 1024;
const CHUNK_BYTES: u64 = 192 * 1024;

fn error(value: impl std::fmt::Display) -> String {
    value.to_string()
}

pub(super) fn schema(store: &HostStore) -> Result<(), String> {
    store
        .connection()?
        .execute_batch(
            "CREATE TABLE IF NOT EXISTS team_delivery_prepared(
            id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, command TEXT NOT NULL);
         CREATE TABLE IF NOT EXISTS team_delivery_files(
            delivery_id TEXT NOT NULL, artifact_id TEXT NOT NULL, name TEXT NOT NULL,
            contents BLOB NOT NULL, PRIMARY KEY(delivery_id,artifact_id));",
        )
        .map_err(error)
}

struct Candidate {
    id: String,
    name: String,
    url: Option<String>,
    path: Option<PathBuf>,
    size: u64,
}

fn task_for<'a>(
    snapshot: &'a Value,
    actor: &str,
    task_id: &str,
) -> Result<(&'a Value, &'a Value), String> {
    let task = projection::task(snapshot, task_id)
        .filter(|task| task["summaryOnly"] != true && domain::participant(task, actor))
        .ok_or("当前成员无法访问此任务的交付")?;
    let team = snapshot["teams"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|team| team["id"] == task["teamId"] && domain::has_access(team, actor))
        .ok_or("当前成员无法访问此任务的交付")?;
    Ok((task, team))
}

fn local_task(
    store: &HostStore,
    task: &Value,
    actor: &str,
) -> Result<Option<task_inbox::Item>, String> {
    if task["assignee"] != actor
        || !matches!(
            task["stage"].as_str(),
            Some("clarify" | "ready" | "running")
        )
    {
        return Err("当前阶段或成员角色无法准备交付".into());
    }
    let binding = projection::bindings(store)?
        .into_iter()
        .find(|binding| task["id"] == binding.task_id && binding.mode == "execution");
    let Some(binding) = binding else {
        return Ok(None);
    };
    let db = store.connection()?;
    let item = task_inbox::team_projection::item_on(&db, &binding.local_id)?;
    task_inbox::team_projection::ensure_delivery_ready(&db, &item)?;
    Ok(Some(item))
}

fn final_reply(
    file: &Path,
    store: &HostStore,
    session: &str,
    run: &str,
) -> Result<(String, Option<String>), String> {
    let snapshot = crate::host_snapshot::load_compact(file, store)?;
    let Some(session) = snapshot["sessions"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|candidate| candidate["id"] == session)
    else {
        return Ok((String::new(), None));
    };
    let mut fragments = Vec::new();
    for message in session["messages"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|message| {
            message["role"] == "assistant"
                && message["runId"] == run
                && !matches!(message["status"].as_str(), Some("thinking" | "approval"))
        })
    {
        let blocks: Vec<_> = message["blocks"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|block| block["type"] == "text")
            .cloned()
            .collect();
        let mut reply = json!({"blocks":blocks});
        crate::transcript_payload::expand_message(
            file.parent().ok_or("会话目录不存在")?,
            &mut reply,
        )?;
        fragments.extend(
            reply["blocks"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|block| block["text"].as_str().map(str::trim))
                .filter(|text| !text.is_empty())
                .map(str::to_owned),
        );
    }
    Ok((
        fragments.join("\n\n"),
        session["directory"].as_str().map(str::to_owned),
    ))
}

fn reply_outputs(reply: &str) -> (String, Vec<String>, Vec<String>) {
    let mut summary = String::new();
    let mut links = Vec::new();
    let mut paths = Vec::new();
    for event in Parser::new(reply) {
        match event {
            Event::Start(Tag::Link { dest_url, .. }) => {
                if let Ok(url) = reqwest::Url::parse(&dest_url) {
                    if matches!(url.scheme(), "http" | "https")
                        && url.username().is_empty()
                        && url.password().is_none()
                        && dest_url.len() <= 1000
                    {
                        links.push(dest_url.into_string());
                    } else if url.scheme() == "file" && url.host_str().is_none() {
                        if let Ok(path) = url.to_file_path() {
                            paths.push(path.to_string_lossy().into_owned());
                        }
                    } else if matches!(dest_url.as_bytes().get(1..3), Some(b":/" | b":\\")) {
                        paths.push(dest_url.into_string());
                    }
                } else if !dest_url.starts_with(['#', '?']) {
                    if let Ok(path) = percent_decode_str(&dest_url).decode_utf8() {
                        paths.push(path.into_owned());
                    }
                }
            }
            Event::Text(text) | Event::Code(text) => summary.push_str(&text),
            Event::HardBreak | Event::SoftBreak => summary.push('\n'),
            Event::End(
                pulldown_cmark::TagEnd::Paragraph
                | pulldown_cmark::TagEnd::Item
                | pulldown_cmark::TagEnd::Heading(_),
            ) => summary.push_str("\n\n"),
            _ => {}
        }
    }
    (summary.trim().chars().take(16000).collect(), links, paths)
}

fn artifact_id(
    run: &str,
    path: &Path,
    size: u64,
    modified: Option<std::time::SystemTime>,
) -> String {
    client::digest(&format!("{run}:{path:?}:{size}:{modified:?}"))
}

fn candidates(
    file: &Path,
    store: &HostStore,
    task: &Value,
    actor: &str,
) -> Result<(String, Vec<Candidate>, usize), String> {
    let item = local_task(store, task, actor)?;
    let fallback = item
        .as_ref()
        .and_then(|item| item.recorded_evidence.as_deref())
        .or_else(|| task["progress"].as_str())
        .unwrap_or("")
        .chars()
        .take(16000)
        .collect::<String>();
    let Some((item, session, run)) = item
        .as_ref()
        .and_then(|item| Some((item, item.session_id.as_deref()?, item.run_id.as_deref()?)))
    else {
        return Ok((fallback, Vec::new(), 0));
    };
    let (reply, directory) = final_reply(file, store, session, run)?;
    let (summary, links, paths) = reply_outputs(&reply);
    let mut outputs = Vec::new();
    let mut omitted = 0;
    // The current run's output directory is scoped by the Host. Explicit links
    // may also name files in its workspace, but not internal project metadata.
    if let Some(root) = item
        .management
        .workspace
        .as_ref()
        .map(|workspace| workspace.path.as_str())
        .or(directory.as_deref())
    {
        let paths: Vec<_> = paths
            .into_iter()
            .filter(|link| {
                crate::storage::within(root, link).ok().and_then(|path| {
                    path.strip_prefix(Path::new(root).canonicalize().ok()?)
                        .ok()
                        .map(|relative| {
                            relative
                                .components()
                                .all(|part| !part.as_os_str().to_string_lossy().starts_with('.'))
                        })
                }) == Some(true)
            })
            .collect();
        let mut total = 0;
        for candidate in data_paths::list_artifacts(root, session, Some(run), &paths)? {
            let Some(path) = candidate["path"].as_str() else {
                continue;
            };
            let Ok(path) = crate::storage::within(root, path) else {
                continue;
            };
            let Ok(metadata) = path.metadata() else {
                continue;
            };
            let size = metadata.len();
            let Some(name) = path.file_name().and_then(|name| name.to_str()) else {
                continue;
            };
            if name.starts_with('.') || name.len() > 255 || name.contains(['\r', '\n', '\\']) {
                continue;
            }
            if outputs.len() >= 30 || size > MAX_FILE_BYTES || total + size > MAX_DELIVERY_BYTES {
                omitted += 1;
                continue;
            }
            total += size;
            outputs.push(Candidate {
                id: artifact_id(run, &path, size, metadata.modified().ok()),
                name: name.to_owned(),
                url: None,
                path: Some(path),
                size,
            });
        }
    }
    let mut seen = HashSet::new();
    let remaining = 30 - outputs.len();
    outputs.extend(
        links
            .into_iter()
            .filter(|url| seen.insert(url.clone()))
            .take(remaining)
            .map(|url| Candidate {
                id: client::digest(&format!("{run}:{url}")),
                name: url.clone(),
                url: Some(url),
                path: None,
                size: 0,
            }),
    );
    Ok((
        if summary.is_empty() {
            fallback
        } else {
            summary
        },
        outputs,
        omitted,
    ))
}

pub(super) fn draft(
    store: &HostStore,
    file: &Path,
    actor: &str,
    task_id: &str,
) -> Result<Value, String> {
    let snapshot = edge::reassemble(store, actor)?;
    let (task, _) = task_for(&snapshot, actor, task_id)?;
    let (summary, candidates, omitted) = candidates(file, store, task, actor)?;
    let artifacts: Vec<_> = candidates.iter().map(|entry| json!({
        "id":entry.id,"name":entry.name,"url":entry.url,"size":entry.path.as_ref().map(|_|entry.size)
    })).collect();
    Ok(json!({"summary":summary,"artifacts":artifacts,"omitted":omitted}))
}

pub(super) fn preview(
    store: &HostStore,
    file: &Path,
    actor: &str,
    task_id: &str,
    request: &Value,
) -> Result<Value, String> {
    let snapshot = edge::reassemble(store, actor)?;
    let (task, _) = task_for(&snapshot, actor, task_id)?;
    let (_, candidates, _) = candidates(file, store, task, actor)?;
    let id = domain::field(request, "artifact")?;
    let entry = candidates
        .iter()
        .find(|entry| entry.id == id)
        .ok_or("执行产物已变化，请重新打开交付草稿")?;
    let path = entry.path.as_ref().ok_or("此成果不是本机文件")?;
    let offset = request["offset"]
        .as_u64()
        .filter(|offset| *offset <= entry.size)
        .ok_or("交付文件读取位置无效")?;
    let mut file = std::fs::File::open(path).map_err(error)?;
    file.seek(SeekFrom::Start(offset)).map_err(error)?;
    let mut data = Vec::new();
    let count = CHUNK_BYTES.min(entry.size - offset);
    file.take(count).read_to_end(&mut data).map_err(error)?;
    if data.len() as u64 != count {
        return Err("执行产物已变化，请重新打开交付草稿".into());
    }
    let end = offset + count;
    Ok(
        json!({"name":entry.name,"bytes":entry.size,"data":STANDARD.encode(&data),"nextOffset":(end < entry.size).then_some(end)}),
    )
}

pub(super) fn prepare_command(
    store: &HostStore,
    file: &Path,
    actor: &str,
    mut command: Value,
) -> Result<Value, String> {
    let id = domain::field(&command, "commandId")?.to_owned();
    host_store::valid_id(&id)?;
    let fingerprint = host_store::fingerprint(&command);
    let db = store.connection()?;
    let previous = db
        .query_row(
            "SELECT fingerprint,command FROM team_delivery_prepared WHERE id=?1",
            [&id],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
        )
        .optional()
        .map_err(error)?;
    if let Some((stamp, prepared)) = previous {
        if stamp != fingerprint {
            return Err("这次交付请求已改变，请重新确认".into());
        }
        return serde_json::from_str(&prepared).map_err(error);
    }

    let task_id = domain::field(&command, "taskId")?.to_owned();
    let snapshot = edge::reassemble(store, actor)?;
    let (task, team) = task_for(&snapshot, actor, &task_id)?;
    if task["revision"] != command["revision"] {
        return Err("任务已更新，请重新打开交付草稿".into());
    }
    let selected = command["artifactIds"]
        .as_array()
        .filter(|list| list.len() <= 30)
        .ok_or("交付产物清单无效")?;
    let mut refs = Vec::new();
    let mut files = Vec::new();
    if !selected.is_empty() {
        let (_, outputs, _) = candidates(file, store, task, actor)?;
        let mut unique = HashSet::new();
        for artifact in selected {
            let artifact_id = artifact
                .as_str()
                .filter(|id| unique.insert(*id))
                .ok_or("交付产物清单无效")?;
            let candidate = outputs
                .iter()
                .find(|entry| entry.id == artifact_id)
                .ok_or("执行产物已变化，请重新打开交付草稿")?;
            if let Some(path) = &candidate.path {
                let file = std::fs::File::open(path).map_err(error)?;
                let mut bytes = Vec::new();
                file.take(candidate.size + 1)
                    .read_to_end(&mut bytes)
                    .map_err(error)?;
                if bytes.len() as u64 != candidate.size {
                    return Err("执行产物已变化，请重新打开交付草稿".into());
                }
                refs.push(format!("{FILE_LINK}{id}/{artifact_id}/{}", candidate.name));
                files.push((artifact_id.to_owned(), candidate.name.clone(), bytes));
            } else if let Some(url) = &candidate.url {
                refs.push(url.clone());
            }
        }
    }
    command
        .as_object_mut()
        .ok_or("交付请求无效")?
        .remove("artifactIds");
    command["artifacts"] = json!(refs);
    let tx = task_inbox::write_transaction(&db)?;
    let readers: Vec<_> = ["assigner", "reviewer", "createdBy"]
        .into_iter()
        .filter_map(|field| task[field].as_str())
        .filter(|reader| *reader != actor && domain::has_access(team, reader))
        .collect::<std::collections::BTreeSet<_>>()
        .into_iter()
        .collect();
    if !files.is_empty() {
        command["deliveryGrants"] =
            private_context::stage_delivery_grants(&tx, &task_id, &id, readers)?;
    }
    for (artifact_id, name, bytes) in files {
        tx.execute(
            "INSERT INTO team_delivery_files VALUES(?1,?2,?3,?4)",
            params![id, artifact_id, name, bytes],
        )
        .map_err(error)?;
    }
    tx.execute(
        "INSERT INTO team_delivery_prepared VALUES(?1,?2,?3)",
        params![id, fingerprint, command.to_string()],
    )
    .map_err(error)?;
    tx.commit().map_err(error)?;
    Ok(command)
}

pub(super) fn link_parts(link: &str) -> Option<(&str, &str)> {
    let (delivery, rest) = link.strip_prefix(FILE_LINK)?.split_once('/')?;
    let (artifact, name) = rest.split_once('/')?;
    host_store::valid_id(delivery).ok()?;
    (client::is_digest(artifact) && !name.is_empty() && !name.contains(['/', '\\']))
        .then_some((delivery, artifact))
}

fn belongs_to(task: &Value, delivery: &str, artifact: &str, author: &str) -> bool {
    task["deliveries"]
        .as_array()
        .into_iter()
        .flatten()
        .any(|entry| {
            entry["author"] == author
                && entry["artifacts"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .any(|value| value.as_str().and_then(link_parts) == Some((delivery, artifact)))
        })
}

pub(super) fn page(
    db: &Connection,
    task: &Value,
    delivery: &str,
    artifact: &str,
    author: &str,
    offset: u64,
) -> Result<Value, String> {
    if !belongs_to(task, delivery, artifact, author) {
        return Err("此文件不属于已提交的交付".into());
    }
    let offset = offset.min(MAX_FILE_BYTES + 1);
    let (name, size, data): (String, i64, Vec<u8>) = db
        .query_row(
            "SELECT name,length(contents),substr(contents,?3,?4) FROM team_delivery_files
         WHERE delivery_id=?1 AND artifact_id=?2",
            params![delivery, artifact, offset as i64 + 1, CHUNK_BYTES as i64],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()
        .map_err(error)?
        .ok_or("来源节点没有保留此交付文件")?;
    let size = size as u64;
    if offset > size {
        return Err("交付文件读取位置无效".into());
    }
    let end = offset + data.len() as u64;
    Ok(
        json!({"name":name,"bytes":size,"data":STANDARD.encode(&data),"nextOffset":(end < size).then_some(end)}),
    )
}

pub(super) async fn read(
    store: &HostStore,
    token: &str,
    task_id: &str,
    request: &Value,
) -> Result<Value, String> {
    let actor = client::actor(token)?;
    let snapshot = private_context::current_snapshot(store, &actor, task_id).await?;
    let (task, _) = task_for(&snapshot, &actor, task_id)?;
    let (delivery, artifact) =
        link_parts(domain::field(request, "artifact")?).ok_or("交付链接无效")?;
    let offset = request["offset"].as_u64().ok_or("交付文件读取位置无效")?;
    if belongs_to(task, delivery, artifact, &actor) {
        return page(
            &store.connection()?,
            task,
            delivery,
            artifact,
            &actor,
            offset,
        );
    }
    let grant = task["contexts"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|grant| {
            grant["deliveryId"] == delivery
                && grant["reader"] == actor
                && grant["source"]
                    .as_str()
                    .is_some_and(|author| belongs_to(task, delivery, artifact, author))
        })
        .ok_or("此交付文件未授权给当前成员")?;
    private_context::exchange_read(
        token,
        domain::field(task, "teamId")?,
        task_id,
        grant,
        Some((artifact, offset)),
    )
    .await
}
