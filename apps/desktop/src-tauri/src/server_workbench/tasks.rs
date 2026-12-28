use super::{read, str_arg};
use crate::{remote_tasks, task_inbox, worker_host::Host};
use serde::{de::DeserializeOwned, Serialize};
use serde_json::{json, Value};

fn field<T: DeserializeOwned>(args: &Value, name: &str) -> Result<T, String> {
    serde_json::from_value(args[name].clone()).map_err(|error| format!("{name}: {error}"))
}

fn wire(value: impl Serialize) -> Result<Value, String> {
    serde_json::to_value(value).map_err(|error| error.to_string())
}

pub(super) async fn dispatch(
    app: &Host,
    room: &str,
    method: &str,
    args: Value,
) -> Result<Value, String> {
    use task_inbox::{automation, defaults, timeline};
    let id = || str_arg(&args, "id").map(str::to_owned);
    match method {
        "task_inbox_list" => wire(
            task_inbox::task_inbox_list(
                app.clone(),
                field(&args, "state")?,
                field(&args, "offset")?,
                Some(30),
            )
            .await?,
        ),
        "task_inbox_get" => wire(task_inbox::task_inbox_get(app.clone(), id()?, None).await?),
        "task_inbox_submit" => {
            let proposal = if args["proposal"].is_object() {
                field(&args, "proposal")?
            } else {
                field(
                    &json!({"proposal":{"idempotencyKey":args["idempotencyKey"],"draft":args["draft"]}}),
                    "proposal",
                )?
            };
            wire(task_inbox::task_inbox_submit(app.clone(), proposal).await?)
        }
        "task_inbox_update" => wire(
            task_inbox::task_inbox_update(
                app.clone(),
                id()?,
                field(&args, "revision")?,
                field(&args, "action")?,
                field(&args, "draft")?,
            )
            .await?,
        ),
        "task_inbox_start" => wire(
            task_inbox::task_inbox_start(
                app.clone(),
                id()?,
                field(&args, "revision")?,
                field(&args, "draft")?,
            )
            .await?,
        ),
        "task_inbox_action" if args["request"].is_object() => {
            wire(task_inbox::task_inbox_action(app.clone(), field(&args, "request")?).await?)
        }
        "task_inbox_action" => {
            let id = id()?;
            let revision = field(&args, "revision")?;
            let action = str_arg(&args, "action")?;
            if action == "start" {
                let draft: task_inbox::Draft = field(&args, "draft")?;
                let item = task_inbox::task_inbox_get(app.clone(), id.clone(), None).await?;
                let revision = if item.state == "pending"
                    && (item.clarification_required || item.stage.as_deref() == Some("clarify"))
                {
                    task_inbox::task_inbox_update(
                        app.clone(),
                        id.clone(),
                        revision,
                        "ready".into(),
                        Some(draft.clone()),
                    )
                    .await?
                    .revision
                } else {
                    revision
                };
                return wire(task_inbox::task_inbox_start(app.clone(), id, revision, draft).await?);
            }
            if matches!(action, "edit" | "dismiss" | "restore") {
                return wire(
                    task_inbox::task_inbox_update(
                        app.clone(),
                        id,
                        revision,
                        action.into(),
                        field(&args, "draft")?,
                    )
                    .await?,
                );
            }
            Err("任务操作无效".into())
        }
        "task_inbox_record" => wire(
            task_inbox::task_inbox_record(
                app.clone(),
                field(&args, "proposal")?,
                field(&args, "stage")?,
                field(&args, "evidence")?,
            )
            .await?,
        ),
        "task_inbox_from_session" => {
            let item = read(app, move |file, store| {
                let mut snapshot = crate::host_snapshot::load_compact(file, store)?;
                let sid = str_arg(&args, "sessionId")?;
                super::lookup(&snapshot, sid)?;
                let session = snapshot["sessions"]
                    .as_array_mut()
                    .unwrap()
                    .iter_mut()
                    .find(|session| session["id"] == sid)
                    .ok_or("会话不存在")?;
                remote_tasks::conversation::hydrate(&store.connection()?, session)?;
                task_inbox::connections::from_session(
                    store,
                    &snapshot,
                    sid,
                    args["messageId"].as_str(),
                    args["linked"] == true,
                    field(&args, "proposal")?,
                )
            })
            .await?;
            task_inbox::changed(app);
            wire(item)
        }
        "task_inbox_note_catalog" | "task_inbox_note_mentions" => {
            let catalog = method == "task_inbox_note_catalog";
            read(app, move |file, store| {
                note_references(file, store, &args, catalog)
            })
            .await
        }
        "task_inbox_timeline" => {
            wire(timeline::task_inbox_timeline(app.clone(), id()?, field(&args, "before")?).await?)
        }
        "task_inbox_note_save" => {
            wire(timeline::task_inbox_note_save(app.clone(), id()?, field(&args, "note")?).await?)
        }
        "task_inbox_note_attachment" => {
            timeline::task_inbox_note_attachment(
                app.clone(),
                id()?,
                field(&args, "noteId")?,
                field(&args, "attachmentId")?,
                field(&args, "offset")?,
            )
            .await
        }
        "task_inbox_import_attachment" => {
            let room = room.to_owned();
            read(app, move |file, _| {
                let mut note = json!({});
                let target = crate::data_paths::attachment_root(file, None)?;
                let id = str_arg(&args, "uploadId")?;
                remote_tasks::uploads::import(
                    file,
                    &room,
                    &json!({"uploadIds":[id]}),
                    &mut note,
                    &target,
                )?;
                Ok(note["attachments"][0].clone())
            })
            .await
        }
        "task_automation_settings" => {
            wire(automation::task_automation_settings(app.clone()).await?)
        }
        "task_automation_save" => {
            wire(automation::task_automation_save(app.clone(), field(&args, "settings")?).await?)
        }
        "task_defaults_settings" => wire(defaults::task_defaults_settings(app.clone()).await?),
        "task_defaults_save" => {
            wire(defaults::task_defaults_save(app.clone(), field(&args, "settings")?).await?)
        }
        _ => Err("此 Server 暂未提供此任务中心操作".into()),
    }
}

fn note_references(
    file: &std::path::Path,
    store: &crate::host_store::HostStore,
    args: &Value,
    catalog: bool,
) -> Result<Value, String> {
    use crate::{host_snapshot, host_store, projects, remote_tasks::composer};
    let db = store.connection()?;
    let item = task_inbox::get_on(&db, str_arg(args, "id")?)?;
    let mut snapshot = host_snapshot::load_compact(file, store)?;
    let mut ids = item.draft.workspace_ids.clone();
    if ids.is_empty() && !item.draft.workspace_id.is_empty() {
        ids.push(item.draft.workspace_id);
    }
    let mut directories = std::collections::BTreeMap::new();
    let mut resources = std::collections::BTreeMap::new();
    for id in ids {
        if composer::workspace(&snapshot, &id).is_err() {
            continue;
        }
        if catalog {
            composer::refresh_resources(&mut snapshot, &id)?;
        }
        let project = composer::workspace(&snapshot, &id)?;
        let mut roots = projects::roots(project);
        if roots.is_empty() && project["path"].is_string() {
            roots.push(json!({"path":project["path"]}));
        }
        for directory in roots {
            let Some(path) = directory["path"]
                .as_str()
                .filter(|path| std::path::Path::new(path).is_dir())
            else {
                continue;
            };
            let label = std::path::Path::new(path)
                .file_name()
                .and_then(|name| name.to_str())
                .unwrap_or("项目文件与目录");
            directories.insert(
                format!("workspace-files:{}", host_store::fingerprint(&json!(path))),
                (path.to_owned(), label.to_owned()),
            );
        }
        if catalog {
            for resource in composer::resource_items(&snapshot, project) {
                let Some(id) = resource["id"].as_str() else {
                    continue;
                };
                resources.insert(id.to_owned(), json!({"id":format!("resource:{id}"),"name":resource["name"],"kind":resource["kind"]}));
            }
        }
    }

    if catalog {
        let members: Vec<_> = composer::roles(&snapshot)
            .take(100)
            .map(|role| {
                json!({
                    "id":role["id"],"name":role["name"],"kind":"role","color":role["color"],
                })
            })
            .collect();
        let mut sources = vec![json!({"id":"existing-sessions","label":"会话"})];
        sources.extend(
            directories
                .iter()
                .map(|(id, (_, label))| json!({"id":id,"label":label})),
        );
        let resources: Vec<_> = resources.into_values().take(100).collect();
        return Ok(json!({"members":members,"resources":resources,"sources":sources}));
    }

    let source = str_arg(args, "sourceId")?;
    let query = args["query"]
        .as_str()
        .filter(|query| query.len() <= 500)
        .ok_or("搜索内容无效")?;
    let offset = args["offset"]
        .as_u64()
        .filter(|offset| *offset <= 100_000)
        .ok_or("分页位置无效")? as usize;
    let limit = args["limit"]
        .as_u64()
        .filter(|limit| (1..=100).contains(limit))
        .ok_or("分页大小无效")? as usize;
    if source == "existing-sessions" {
        let parts: Vec<_> = query.split_whitespace().map(str::to_lowercase).collect();
        let mut sessions: Vec<_> = snapshot["sessions"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|session| remote_tasks::conversation::is_workbench_session(session))
            .collect();
        sessions.sort_by_key(|session| std::cmp::Reverse(session["created"].as_u64()));
        let results = sessions.into_iter().filter_map(|session| {
            let id = session["id"].as_str()?;
            let name = session["name"].as_str().filter(|name| !name.trim().is_empty()).unwrap_or("未命名会话");
            let project = session["workspaceId"].as_str().and_then(|id| composer::workspace(&snapshot,id).ok());
            let project = project.and_then(|project| project["name"].as_str()).unwrap_or("");
            let terms = format!("{name} {project} {id}").to_lowercase();
            if !parts.iter().all(|piece| terms.contains(piece)) { return None; }
            Some(json!({"id":format!("session:{id}"),"name":name,"kind":"session","description":project}))
        }).skip(offset).take(limit).collect::<Vec<_>>();
        return Ok(json!(results));
    }
    let (directory, _) = directories.get(source).ok_or("引用来源不可用")?;
    crate::project_composer::project_file_matches(directory, query, offset, limit)
        .map(|results| json!(results))
}
