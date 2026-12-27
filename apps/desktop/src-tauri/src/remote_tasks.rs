//! Trusted paired phones submit durable work without a renderer. Remote
//! arguments select saved configuration; they never supply executable paths.
mod composer;

use crate::{
    host_queue,
    host_queue_runtime::PreparedTurn,
    host_sessions,
    host_store::{self, HostStore},
    Hub,
};
use rusqlite::{params, OptionalExtension, TransactionBehavior};
use serde_json::{json, Value};
use tauri::{AppHandle, Manager};
pub fn initialize(store: &HostStore) -> Result<(), String> {
    let mut db = store.connection()?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| error.to_string())?;
    tx.execute_batch("CREATE TABLE IF NOT EXISTS remote_tasks(id TEXT PRIMARY KEY,room TEXT NOT NULL,fingerprint TEXT NOT NULL,session_id TEXT NOT NULL,message_id TEXT NOT NULL,run_id TEXT NOT NULL,text TEXT NOT NULL,created INTEGER NOT NULL,result TEXT,project TEXT); CREATE INDEX IF NOT EXISTS remote_tasks_room ON remote_tasks(room,created);").map_err(|error| error.to_string())?;
    let has_project: bool = tx
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('remote_tasks') WHERE name='project')",
            [],
            |row| row.get(0),
        )
        .map_err(|error| error.to_string())?;
    if !has_project {
        tx.execute("ALTER TABLE remote_tasks ADD COLUMN project TEXT", [])
            .map_err(|error| error.to_string())?;
    }
    tx.commit().map_err(|error| error.to_string())
}

fn project_data(raw: Option<String>) -> Value {
    raw.and_then(|value| serde_json::from_str(&value).ok())
        .unwrap_or(Value::Null)
}
fn str_arg<'a>(args: &'a Value, key: &str) -> Result<&'a str, String> {
    args[key]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| format!("缺少 {key}"))
}

fn optional_id<'a>(args: &'a Value, key: &str) -> Result<Option<&'a str>, String> {
    args.get(key)
        .map(|value| {
            let id = value.as_str().ok_or_else(|| format!("{key} 格式无效"))?;
            host_store::valid_id(id)?;
            Ok(id)
        })
        .transpose()
}
pub(crate) fn submit(
    store: &HostStore,
    file: &std::path::Path,
    room: &str,
    args: Value,
) -> Result<(Value, Vec<host_store::StoredEvent>), String> {
    let request = str_arg(&args, "requestId")?;
    host_store::valid_id(request)?;
    let text = str_arg(&args, "text")?;
    if text.trim().is_empty() || text.len() > 80000 || text.contains('\0') {
        return Err("任务内容为空或超过长度限制".into());
    }
    let agent = str_arg(&args, "agentId")?;
    let project = str_arg(&args, "workspaceId")?;
    if args.get("mode").is_some_and(|mode| mode != "single") {
        return Err("后台任务入口目前只支持单 Agent 会话".into());
    }
    let profile_id = optional_id(&args, "profileId")?;
    let native_model = optional_id(&args, "nativeModel")?;
    if profile_id.is_some() && native_model.is_some() {
        return Err("请选择自定义模型配置或原生模型其中一项".into());
    }
    let key = host_store::fingerprint(&json!({"room":room,"request":request}));
    let hash = host_store::fingerprint(&args);
    let snapshot = crate::host_snapshot::load(file, store)?;
    crate::host_snapshot::valid_workspace(&snapshot)?;
    let mut db = store.connection()?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    let old: Option<(String, String, String, Option<String>)> = tx
        .query_row(
            "SELECT fingerprint,session_id,run_id,project FROM remote_tasks WHERE id=?1",
            [&key],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    if let Some((old, session, run, project)) = old {
        if old != hash {
            return Err("此请求已用于其他任务，请勿重复提交".into());
        }
        return Ok((
            json!({"id":key,"sessionId":session,"runId":run,"accepted":true,"replayed":true,"project":project_data(project)}),
            vec![],
        ));
    }
    let workspace = composer::workspace(&snapshot, project)?;
    let cwd = composer::workspace_directory(workspace)?;
    let project_info = json!({"id":project,"name":workspace["name"].as_str().unwrap_or_default().chars().take(120).collect::<String>()});
    let session = format!("remote-session-{key}");
    let run = format!("remote-run-{key}");
    let message = format!("remote.message.{key}");
    let time = host_store::now();
    let mut base = json!({"id":session,"workspaceId":project,"name":text.chars().take(60).collect::<String>(),"renamed":true,"agentId":agent,"profileId":profile_id.unwrap_or_default(),"mode":"single","roleIds":[],"permissionMode":"ask","contextIds":[],"status":"idle","messages":[],"nativeIds":{},"created":time});
    if let Some(model) = native_model {
        base["nativeModel"] = json!(model);
    }
    let mut user = json!({"id":message,"role":"user","name":"你","time":time,"blocks":[{"id":format!("remote.body.{key}"),"type":"text","text":text}],"contextIds":[],"mentionIds":[]});
    let addressed =
        composer::prepare_message(&snapshot, workspace, &cwd, agent, &args, text, &mut user)?;
    if addressed && (profile_id.is_some() || native_model.is_some()) {
        return Err("指定角色时使用该角色的模型配置".into());
    }
    let mut logical = base.clone();
    logical["messages"] = json!([user.clone()]);
    let configuration = crate::host_preparation::execution_configuration(&snapshot);
    let plan = crate::host_preparation::prepare(crate::types::SingleTurnPreparation {
        configuration,
        session: logical,
        agent_id: agent.into(),
        profile_id: profile_id.unwrap_or_default().into(),
        cwd: cwd.to_string_lossy().into(),
        run_id: run.clone(),
        assistant_id: format!("remote.assistant.{key}"),
        time,
        retry: false,
        queued: true,
    })?;
    let created = host_sessions::commit_creation(
        &tx,
        &format!("remote.create.{key}"),
        &session,
        "remote.session.create",
        &snapshot,
        &host_sessions::Mutation {
            changes: vec![],
            create: vec![base],
            invalidate_native: vec![],
            archive: Default::default(),
            relocate: Default::default(),
        },
    )?;
    let spec = PreparedTurn {
        request: plan.request,
        assistant: plan.assistant,
        resume_prompt: plan.resume_prompt,
        context_runs: plan.context_runs,
        predecessor: None,
        allow_failure: false,
        immediate: false,
        require_confirmation: false,
        replay: false,
    };
    let (_, mut events) = host_queue::mutate_on(
        &tx,
        &format!("remote.submit.{key}"),
        &session,
        host_queue::Mutation::Schedule {
            message: user,
            spec,
        },
    )?;
    if let Some(e) = created.event {
        events.insert(0, e);
    }
    tx.execute("INSERT INTO remote_tasks(id,room,fingerprint,session_id,message_id,run_id,text,created,project) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",params![key,room,hash,session,message,run,text,time as i64,project_info.to_string()]).map_err(|e|e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok((
        json!({"id":key,"sessionId":session,"runId":run,"accepted":true,"replayed":false,"project":project_info}),
        events,
    ))
}
pub(crate) fn list(store: &HostStore, room: &str) -> Result<Value, String> {
    let db = store.connection()?;
    let mut q=db.prepare("SELECT t.id,t.session_id,t.run_id,t.text,t.created,COALESCE(q.status,'unavailable'),t.result,t.project FROM remote_tasks t LEFT JOIN host_queue q ON q.message_id=t.message_id WHERE t.room=?1 ORDER BY t.created DESC LIMIT 30").map_err(|e|e.to_string())?;
    let rows = q
        .query_map([room], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, i64>(4)?,
                r.get::<_, String>(5)?,
                r.get::<_, Option<String>>(6)?,
                r.get::<_, Option<String>>(7)?,
            ))
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    let mut tasks = vec![];
    // The relay accepts 1 MiB frames. Keep plaintext well below that after
    // JSON escaping, encryption and base64, including histories with long output.
    let mut remaining = 300_000usize;
    for (id, session, run, text, created, status, cached, project) in rows {
        let mut result = if let Some(cached) = cached {
            serde_json::from_str::<Value>(&cached).unwrap_or(Value::Null)
        } else if let Some(result) = store.execution_result(&run)? {
            let result = json!({"text":result.text.chars().take(64000).collect::<String>(),"status":result.status});
            db.execute(
                "UPDATE remote_tasks SET result=?2 WHERE id=?1",
                params![id, result.to_string()],
            )
            .map_err(|e| e.to_string())?;
            result
        } else {
            Value::Null
        };
        let text = wire_text(&text, 2_000, &mut remaining).0;
        if let Some(body) = result["text"].as_str() {
            let (body, truncated) = wire_text(body, 48_000, &mut remaining);
            result["text"] = json!(body);
            result["truncated"] = json!(truncated);
        }
        tasks.push(json!({"id":id,"sessionId":session,"runId":run,"text":text,"createdAt":created,"status":status,"result":result,"approvals":[],"project":project_data(project)}));
    }
    Ok(json!({"tasks":tasks}))
}
fn wire_text(text: &str, limit: usize, remaining: &mut usize) -> (String, bool) {
    let mut end = text.len().min(limit).min(*remaining / 6);
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    let value = text[..end].to_owned();
    *remaining = remaining.saturating_sub(serde_json::to_vec(&value).map(|v| v.len()).unwrap_or(0));
    (value, end < text.len())
}
fn approval_data(record: &Value) -> Value {
    let input = record
        .get("params")
        .or_else(|| record["request"].get("input"))
        .cloned()
        .unwrap_or(Value::Null);
    let title = input["reason"]
        .as_str()
        .or(input["toolCall"]["title"].as_str())
        .or(record["request"]["tool_name"].as_str())
        .unwrap_or("这项操作需要你确认");
    json!({"title":title,"input":input,"question":input["questions"].is_array()})
}
pub async fn dispatch(
    app: &AppHandle,
    room: &str,
    method: &str,
    args: Value,
) -> Result<Value, String> {
    match method {
        "native_run" => {
            let owner = app.clone();
            let room = room.to_owned();
            let (value, events) = tauri::async_runtime::spawn_blocking(move || {
                let hub = owner.state::<Hub>();
                let _lock = hub.save_lock.blocking_lock();
                submit(&hub.host, &hub.file, &room, args)
            })
            .await
            .map_err(|e| e.to_string())??;
            crate::host_execution::publish(app, events);
            crate::host_queue_runtime::start(
                app.clone(),
                value["sessionId"].as_str().unwrap().into(),
            );
            Ok(value)
        }
        "native_tasks" => {
            let store = app.state::<Hub>().host.clone();
            let room = room.to_owned();
            let mut value = tauri::async_runtime::spawn_blocking(move || list(&store, &room))
                .await
                .map_err(|e| e.to_string())??;
            let runs = app
                .state::<Hub>()
                .runs
                .lock()
                .await
                .values()
                .cloned()
                .collect::<Vec<_>>();
            for task in value["tasks"].as_array_mut().unwrap() {
                if let Some(run) = runs.iter().find(|r| task["runId"] == r.request.run_id) {
                    task["approvals"] = json!(run
                        .approvals
                        .lock()
                        .await
                        .iter()
                        .map(|(id, data)| json!({"id":id,"data":approval_data(data)}))
                        .collect::<Vec<_>>());
                    task["status"] = json!(if task["approvals"]
                        .as_array()
                        .is_some_and(|a| !a.is_empty())
                    {
                        "approval"
                    } else {
                        "running"
                    });
                }
            }
            Ok(value)
        }
        "native_catalog" => {
            let owner = app.clone();
            tauri::async_runtime::spawn_blocking(move || {
                let hub = owner.state::<Hub>();
                let _lock = hub.save_lock.blocking_lock();
                let s = crate::host_snapshot::load(&hub.file, &hub.host)?;
                let select = |key: &str| {
                    s[key]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter(|v| v["hidden"] != true)
                        .take(100)
                        .map(|v| json!({"id":v["id"],"name":v["name"]}))
                        .collect::<Vec<_>>()
                };
                Ok(json!({"agents":select("agents"),"workspaces":select("workspaces"),"profiles":select("profiles"),"composerCatalog":true}))
            })
            .await
            .map_err(|e| e.to_string())?
        }
        "native_composer" => {
            let owner = app.clone();
            tauri::async_runtime::spawn_blocking(move || {
                let hub = owner.state::<Hub>();
                let snapshot = {
                    let _lock = hub.save_lock.blocking_lock();
                    crate::host_snapshot::load(&hub.file, &hub.host)?
                };
                composer::catalog(&snapshot, &args)
            })
            .await
            .map_err(|e| e.to_string())?
        }
        "native_projects" => {
            let owner = app.clone();
            let include_paths = args["includePaths"] == true;
            tauri::async_runtime::spawn_blocking(move || {
                let hub = owner.state::<Hub>();
                let _lock = hub.save_lock.blocking_lock();
                crate::remote_projects::list_host(&hub.file, &hub.host, include_paths)
            })
            .await
            .map_err(|e| e.to_string())?
        }
        "native_project_create" => {
            let request_id = str_arg(&args, "requestId")?.to_owned();
            let name = str_arg(&args, "name")?.to_owned();
            let path = str_arg(&args, "path")?.to_owned();
            let owner = app.clone();
            let room = room.to_owned();
            let (project, events) = tauri::async_runtime::spawn_blocking(move || {
                let hub = owner.state::<Hub>();
                let _lock = hub.save_lock.blocking_lock();
                crate::remote_projects::create_host(
                    &hub.file,
                    &hub.host,
                    &room,
                    &request_id,
                    &name,
                    &path,
                )
            })
            .await
            .map_err(|e| e.to_string())??;
            crate::host_execution::publish(app, events);
            if args["includePath"] == true {
                Ok(project)
            } else {
                Ok(json!({"id":project["id"],"name":project["name"]}))
            }
        }
        "native_stop" | "native_approval" => {
            let id = str_arg(&args, "id")?.to_owned();
            let key = room.to_owned();
            let store = app.state::<Hub>().host.clone();
            let (session, run) = tauri::async_runtime::spawn_blocking(move || {
                store
                    .connection()?
                    .query_row(
                        "SELECT session_id,run_id FROM remote_tasks WHERE id=?1 AND room=?2",
                        params![id, key],
                        |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
                    )
                    .map_err(|_| String::from("任务不属于这台配对设备"))
            })
            .await
            .map_err(|e| e.to_string())??;
            if method == "native_stop" {
                crate::host_queue_runtime::host_queue_control(
                    app.clone(),
                    app.state::<Hub>(),
                    format!("remote.stop.{}", uuid::Uuid::new_v4()),
                    session,
                    "pause".into(),
                    None,
                    None,
                )
                .await?;
                let _ = crate::stop_agent(app.clone(), run).await;
            } else {
                crate::respond_approval(
                    app.clone(),
                    app.state::<Hub>(),
                    run,
                    str_arg(&args, "approvalId")?.into(),
                    args["allow"].as_bool().ok_or("审批结果无效")?,
                    args["answer"].as_str().map(str::to_owned),
                    None,
                )
                .await?;
            }
            Ok(json!({"ok":true}))
        }
        _ => Err("后台任务操作不存在".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn long_results_fit_the_encrypted_relay_and_approval_details_are_visible() {
        let mut remaining = 300_000;
        let source = "很长的结果\n\"".repeat(100_000);
        let values = (0..30)
            .map(|_| wire_text(&source, 48_000, &mut remaining).0)
            .collect::<Vec<_>>();
        assert!(serde_json::to_vec(&values).unwrap().len() < 310_000);
        let data = approval_data(&json!({"params":{"reason":"确认命令","command":"echo ok"}}));
        assert_eq!(data["title"], "确认命令");
        assert_eq!(data["input"]["command"], "echo ok");
    }
    #[test]
    fn durable_admission_is_idempotent_and_uses_valid_execution_paths() {
        let root =
            std::env::temp_dir().join(format!("lumo-native-remote-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let store = HostStore::open(&root.join("host")).unwrap();
        host_queue::schema(&store).unwrap();
        store.connection().unwrap().execute_batch("CREATE TABLE remote_tasks(id TEXT PRIMARY KEY,room TEXT NOT NULL,fingerprint TEXT NOT NULL,session_id TEXT NOT NULL,message_id TEXT NOT NULL,run_id TEXT NOT NULL,text TEXT NOT NULL,created INTEGER NOT NULL,result TEXT); INSERT INTO remote_tasks VALUES('legacy','legacy-room','fingerprint','session','message','run','previous task',0,NULL);").unwrap();
        initialize(&store).unwrap();
        initialize(&store).unwrap();
        assert!(list(&store, "legacy-room").unwrap()["tasks"][0]["project"].is_null());
        let source: Value = serde_json::from_str(include_str!(
            "../../../../packages/protocol/fixtures/single-turn-preparation-v1.json"
        ))
        .unwrap();
        let mut snapshot = source["samples"][0]["input"]["configuration"].clone();
        let agent = snapshot["agents"][0]["id"].as_str().unwrap().to_owned();
        snapshot["version"] = json!(1);
        snapshot["sessions"] = json!([]);
        snapshot["plugins"] = json!([]);
        snapshot["hostEventCursor"] = json!(0);
        snapshot["hostSessionRevision"] = json!(0);
        snapshot["workspaces"] = json!([{"id":"project","name":"QA","path":root}]);
        snapshot["resources"] = json!([]);
        snapshot["roles"] = json!([]);
        let file = root.join("workspace.json");
        crate::storage::save(&file, &snapshot).unwrap();
        let args = json!({"requestId":"request-1","workspaceId":"project","agentId":agent,"text":"verify"});
        let (one, events) = submit(&store, &file, "room", args.clone()).unwrap();
        assert!(!events.is_empty());
        crate::data_paths::run_artifacts(
            &root,
            one["sessionId"].as_str().unwrap(),
            one["runId"].as_str().unwrap(),
        )
        .unwrap();
        let (two, events) = submit(&store, &file, "room", args.clone()).unwrap();
        assert_eq!(one["id"], two["id"]);
        assert_eq!(one["project"], json!({"id":"project","name":"QA"}));
        assert_eq!(two["project"], one["project"]);
        assert_eq!(
            list(&store, "room").unwrap()["tasks"][0]["project"],
            one["project"]
        );
        assert!(events.is_empty());
        let mut changed = args.clone();
        changed["text"] = json!("different");
        assert!(submit(&store, &file, "room", changed).is_err());
        let mut invalid = args;
        invalid["requestId"] = json!("request-2");
        invalid["workspaceId"] = json!("missing");
        assert!(submit(&store, &file, "room", invalid).is_err());
        assert_eq!(
            list(&store, "other-room").unwrap()["tasks"]
                .as_array()
                .unwrap()
                .len(),
            0
        );
        assert_eq!(
            list(&store, "room").unwrap()["tasks"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        drop(store);
        std::fs::remove_dir_all(root).unwrap();
    }
}
