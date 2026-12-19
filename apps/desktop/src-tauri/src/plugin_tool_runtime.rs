//! Durable relay between the MCP subprocess and a sandboxed plugin runtime.
//! Claimed jobs are never silently re-executed after a timeout or app restart.
use crate::{plugin_api, Hub};
use notify::{Event, RecursiveMode, Watcher};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde_json::{json, Value};
use std::{path::{Path, PathBuf}, sync::Mutex, time::Duration};
use tauri::{AppHandle, Emitter, Manager, State};

const QUEUE_WAKE: &str = "plugin-tool-queue.wake";

fn queue_directory(root: &Path) -> PathBuf {
    root.join("host-runtime").join("plugin-tool-queue")
}

fn queue_watcher(directory: &Path, wake: impl Fn() + Send + 'static) -> notify::Result<notify::RecommendedWatcher> {
    let mut watcher = notify::recommended_watcher(move |event: notify::Result<Event>| {
        if event.is_ok_and(|event| event.need_rescan() || (
            (event.kind.is_create() || event.kind.is_modify())
            && event.paths.iter().any(|path| path.file_name().is_some_and(|name| name == QUEUE_WAKE))
        )) {
            wake();
        }
    })?;
    watcher.watch(directory, RecursiveMode::NonRecursive)?;
    Ok(watcher)
}

pub(crate) fn watch_queue(app: AppHandle, root: PathBuf) {
    tauri::async_runtime::spawn_blocking(move || {
        let directory = queue_directory(&root);
        if std::fs::create_dir_all(&directory).is_err() {
            return;
        }
        let (send, mut receive) = tokio::sync::mpsc::channel::<()>(1);
        let Ok(watcher) = queue_watcher(&directory, move || {
            let _ = send.try_send(());
        }) else {
            return;
        };
        app.manage(Mutex::new(watcher));
        tauri::async_runtime::spawn(async move {
            while receive.recv().await.is_some() {
                tokio::time::sleep(Duration::from_millis(25)).await;
                let _ = receive.try_recv();
                let _ = app.emit_to("main", "plugin-tool-queued", ());
            }
        });
    });
}
fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}
pub(crate) fn db(root: &Path) -> Result<Connection, String> {
    let mut db = crate::client_storage::open(root)?;
    for attempt in 0..40 {
        match db.execute_batch("
            CREATE TABLE IF NOT EXISTS plugin_jobs(plugin TEXT, session TEXT, command TEXT, hash TEXT, request TEXT, state TEXT, result TEXT, deadline INTEGER, claim TEXT, PRIMARY KEY(plugin,session,command));
            CREATE INDEX IF NOT EXISTS plugin_jobs_queued ON plugin_jobs(plugin,deadline) WHERE state='queued';") {
            Ok(())=>break,
            Err(rusqlite::Error::SqliteFailure(error,_)) if attempt<39 && matches!(error.code,rusqlite::ErrorCode::DatabaseBusy|rusqlite::ErrorCode::DatabaseLocked)=>std::thread::sleep(std::time::Duration::from_millis(10)),
            Err(error)=>return Err(error.to_string()),
        }
    }
    crate::client_storage::migrate(root,&mut db,"plugin-jobs-v1",&root.join("plugin-tools.sqlite"),&[("jobs","plugin_jobs")],None)?;
    Ok(db)
}
pub fn enqueue(
    root: &Path,
    plugin: &str,
    session: &str,
    command: &str,
    request: &Value,
) -> Result<(), String> {
    let raw = request.to_string();
    if command.is_empty() || command.len() > 160 || raw.len() > 1024 * 1024 {
        return Err("工具命令 ID 或参数无效".into());
    }
    let hash = crate::host_store::fingerprint(request);
    let mut db = db(root)?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    let prior: Option<String> = tx
        .query_row(
            "SELECT hash FROM plugin_jobs WHERE plugin=?1 AND session=?2 AND command=?3",
            params![plugin, session, command],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    if let Some(prior) = prior {
        return if prior == hash {
            Ok(())
        } else {
            Err("工具 commandId 已用于其他参数".into())
        };
    }
    let time = now();
    tx.execute(
        "DELETE FROM plugin_jobs WHERE deadline<?1 AND state IN ('queued','done','failed','expired')",
        [time - 7 * 24 * 60 * 60 * 1000],
    )
    .map_err(|e| e.to_string())?;
    let count: i64 = tx
        .query_row("SELECT COUNT(*) FROM plugin_jobs", [], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    if count >= 1000 {
        return Err("工具回执存储已满，请先核对未完成的调用".into());
    }
    tx.execute(
        "INSERT INTO plugin_jobs VALUES(?1,?2,?3,?4,?5,'queued',NULL,?6,NULL)",
        params![plugin, session, command, hash, raw, time + 45000],
    )
    .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    // The MCP producer can be in another process. The queue remains durable if the wake fails.
    let directory = queue_directory(root);
    if std::fs::create_dir_all(&directory).is_ok() {
        let _ = std::fs::write(directory.join(QUEUE_WAKE), b"1");
    }
    Ok(())
}
pub fn receipt(
    root: &Path,
    plugin: &str,
    session: &str,
    command: &str,
) -> Result<Option<Value>, String> {
    let db = db(root)?;
    let row: (String, Option<String>, i64) = db
        .query_row(
            "SELECT state,result,deadline FROM plugin_jobs WHERE plugin=?1 AND session=?2 AND command=?3",
            params![plugin, session, command],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .map_err(|e| e.to_string())?;
    if row.0 == "done" {
        return Ok(Some(
            serde_json::from_str(&row.1.unwrap_or("null".into())).map_err(|e| e.to_string())?,
        ));
    }
    if row.0 == "failed" {
        return Err(row.1.unwrap_or("插件工具执行失败".into()));
    }
    if row.0 == "expired" {
        return Err("插件运行时未接纳本次调用；请打开客户端并使用新的 commandId 发起".into());
    }
    if now() > row.2 {
        if row.0 == "queued" {
            db.execute("UPDATE plugin_jobs SET state='expired' WHERE plugin=?1 AND session=?2 AND command=?3 AND state='queued'",params![plugin,session,command]).map_err(|e|e.to_string())?;
            return receipt(root, plugin, session, command);
        }
        return Err("插件已接纳调用但回执尚未返回，结果待核对。使用相同 commandId 和参数查询回执，不要新建调用重复执行。".into());
    }
    Ok(None)
}
pub fn runtime(root: &Path, plugin: &str, action: &str, args: &Value) -> Result<Value, String> {
    let mut db = db(root)?;
    match action {
        "authorize" => {
            let raw:String=db.query_row("SELECT request FROM plugin_jobs WHERE plugin=?1 AND session=?2 AND command=?3 AND claim=?4 AND state='running'",params![plugin,args["sessionId"].as_str(),args["commandId"].as_str(),args["claim"].as_str()],|r|r.get(0)).map_err(|_|"没有匹配的运行中工具调用")?;
            let request:Value=serde_json::from_str(&raw).map_err(|e|e.to_string())?;
            if request!=args["request"] {return Err("工具范围与已接纳请求不一致".into());}
            let data=crate::plugin_tools::snapshot(root)?;
            let session_scope=request["scope"]["toolScope"]=="session";
            let authorized=data["sessions"].as_array().into_iter().flatten().filter(|s|s["id"]==args["sessionId"] && !s["archivedAt"].is_number()).flat_map(|s|s["pluginContexts"].as_array().into_iter().flatten()).any(|g|g["id"]==request["reference"] && g["pluginId"]==plugin && g["scope"]==request["scope"]);
            let session_authorized=session_scope && data["sessions"].as_array().into_iter().flatten().any(|s|s["id"]==args["sessionId"] && !s["archivedAt"].is_number())
                && data["plugins"].as_array().into_iter().flatten().any(|p|p["id"]==plugin && p["enabled"]==true && p["manifest"]["contributes"]["tools"].as_array().into_iter().flatten().any(|t|t["method"]=="plugin.command" && t["scope"]=="session" && t["command"]==request["tool"] && (t["readOnly"]==true)==(request["readOnly"]==true)));
            if !(authorized || session_authorized) {return Err("插件会话授权已撤销".into());}
            Ok(json!({"authorized":true}))
        }
        "claim" => {
            let queued: bool = db.query_row(
                "SELECT EXISTS(SELECT 1 FROM plugin_jobs WHERE plugin=?1 AND state='queued' AND deadline>?2)",
                params![plugin, now()],
                |row| row.get(0),
            ).map_err(|e| e.to_string())?;
            if !queued {
                return Ok(Value::Null);
            }
            let claim = uuid::Uuid::new_v4().to_string();
            let tx = db
                .transaction_with_behavior(TransactionBehavior::Immediate)
                .map_err(|e| e.to_string())?;
            let job: Option<(String, String, String)> = tx
                .query_row(
                    "UPDATE plugin_jobs SET state='running',claim=?3 WHERE rowid=(
                        SELECT rowid FROM plugin_jobs WHERE plugin=?1 AND state='queued' AND deadline>?2 ORDER BY rowid LIMIT 1
                     ) RETURNING session,command,request",
                    params![plugin, now(), claim],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            let Some((session, command, request)) = job else {
                return Ok(Value::Null);
            };
            let request = serde_json::from_str::<Value>(&request).map_err(|e| e.to_string())?;
            tx.commit().map_err(|e| e.to_string())?;
            Ok(json!({"sessionId":session,"commandId":command,"claim":claim,"request":request}))
        }
        "respond" => {
            let result = args["result"].to_string();
            if result.len() > 8 * 1024 * 1024 {
                return Err("工具结果超过 8 MB，请返回摘要或拆分读取".into());
            }
            let error = args["error"]
                .as_str()
                .map(|s| s.chars().take(4000).collect::<String>());
            let count=db.execute("UPDATE plugin_jobs SET state=?5,result=?6 WHERE plugin=?1 AND session=?2 AND command=?3 AND claim=?4 AND state='running'",params![plugin,args["sessionId"].as_str(),args["commandId"].as_str(),args["claim"].as_str(),if error.is_some(){"failed"}else{"done"},error.unwrap_or(result)]).map_err(|e|e.to_string())?;
            if count != 1 {
                return Err("工具回执不匹配或已提交".into());
            }
            Ok(json!({"ok":true}))
        }
        _ => Err("不支持的运行时操作".into()),
    }
}
/// Read pending work on startup, after a queue notification, or on the fallback timer.
#[tauri::command]
pub async fn plugin_tool_pending(view: tauri::Webview, state: State<'_, Hub>) -> Result<Vec<String>, String> {
    if view.label() != "main" { return Err("只有主工作台能查询插件任务".into()); }
    let host = state.host.clone();
    tokio::task::spawn_blocking(move || {
        let db = host.connection()?;
        let mut query = db.prepare("SELECT DISTINCT plugin FROM plugin_jobs WHERE state='queued' AND deadline>?1").map_err(|e|e.to_string())?;
        let rows = query.query_map([now()], |row|row.get::<_,String>(0)).map_err(|e|e.to_string())?;
        rows.collect::<Result<Vec<_>,_>>().map_err(|e|e.to_string())
    }).await.map_err(|e|e.to_string())?
}

#[tauri::command]
pub async fn plugin_tool_runtime(
    state: State<'_, Hub>,
    plugin_id: String,
    action: String,
    args: Value,
) -> Result<Value, String> {
    plugin_api::authorize(&state, &plugin_id, "agent.tools")?;
    if action=="authorize" {
        if let Some(run_id)=args["request"]["gateway"]["runId"].as_str() {
            let runs=state.runs.lock().await;
            if !runs.get(run_id).is_some_and(|r|r.request.session_id==args["sessionId"].as_str().unwrap_or("") && !*r.done.borrow() && !*r.cancel.borrow()) {return Err("来源执行已结束，插件不能继续调用工具".into());}
        }
    }
    let root = state.file.parent().ok_or("应用目录不存在")?.to_owned();
    tokio::task::spawn_blocking(move || runtime(&root, &plugin_id, &action, &args))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn queue_watch_uses_committed_marker_for_new_jobs() {
        let root = std::env::temp_dir().join(format!("lumo-tools-{}", uuid::Uuid::new_v4()));
        let directory = queue_directory(&root);
        std::fs::create_dir_all(&directory).unwrap();
        let (send, receive) = std::sync::mpsc::channel();
        let watcher = queue_watcher(&directory, move || { let _ = send.send(()); }).unwrap();
        let request = json!({"tool":"sum"});
        enqueue(&root, "demo.plugin", "session", "one", &request).unwrap();
        receive.recv_timeout(Duration::from_secs(5)).unwrap();
        let job = runtime(&root, "demo.plugin", "claim", &json!({})).unwrap();
        assert_eq!(job["commandId"], "one");
        drop(watcher);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn durable_claims_and_exact_receipts() {
        let root = std::env::temp_dir().join(format!("lumo-tools-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let request = json!({"tool":"sum","input":{"a":1}});
        enqueue(&root, "demo.plugin", "session", "id", &request).unwrap();
        enqueue(&root, "demo.plugin", "session", "id", &request).unwrap();
        assert!(enqueue(&root, "demo.plugin", "session", "id", &json!({"input":2})).is_err());
        assert!(receipt(&root, "demo.plugin", "session", "id")
            .unwrap()
            .is_none());
        assert!(runtime(&root, "another.plugin", "claim", &json!({}))
            .unwrap()
            .is_null());
        let job = runtime(&root, "demo.plugin", "claim", &json!({})).unwrap();
        assert_eq!(job["request"], request);
        assert!(runtime(&root, "demo.plugin", "claim", &json!({}))
            .unwrap()
            .is_null());
        assert!(runtime(
            &root,
            "demo.plugin",
            "respond",
            &json!({"sessionId":"session","commandId":"id","claim":"forged","result":2})
        )
        .is_err());
        let mut response = job.clone();
        response["result"] = json!({"sum":2});
        runtime(&root, "demo.plugin", "respond", &response).unwrap();
        assert_eq!(
            receipt(&root, "demo.plugin", "session", "id").unwrap(),
            Some(json!({"sum":2}))
        );
        assert!(runtime(&root, "demo.plugin", "respond", &response).is_err());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn concurrent_claims_only_pick_live_jobs_once() {
        let root = std::env::temp_dir().join(format!("lumo-tools-{}", uuid::Uuid::new_v4()));
        let host = crate::host_store::HostStore::open(&root.join("host-runtime")).unwrap();
        let request = json!({"tool":"sum"});
        for id in ["expired", "live"] {
            enqueue(&root, "demo.plugin", "session", id, &request).unwrap();
        }
        let db = host.connection().unwrap();
        db.execute(
            "UPDATE plugin_jobs SET deadline=0 WHERE command='expired'",
            [],
        )
        .unwrap();
        let start = std::sync::Barrier::new(2);
        std::thread::scope(|scope| {
            let claim = || {
                start.wait();
                runtime(&root, "demo.plugin", "claim", &json!({})).unwrap()
            };
            let first = scope.spawn(claim);
            let second = claim();
            let claims = [first.join().unwrap(), second];
            assert_eq!(
                claims.iter().filter(|job| job["commandId"] == "live").count(),
                1
            );
            assert_eq!(claims.iter().filter(|job| job.is_null()).count(), 1);
        });
        db.execute(
            "UPDATE plugin_jobs SET deadline=0 WHERE command='live'",
            [],
        )
        .unwrap();
        enqueue(&root, "demo.plugin", "session", "new", &request).unwrap();
        let commands: String = db
            .query_row(
                "SELECT group_concat(command,',') FROM (SELECT command FROM plugin_jobs ORDER BY command)",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(commands, "live,new");
        drop(db);
        drop(host);
        std::fs::remove_dir_all(root).unwrap();
    }
}
