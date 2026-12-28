//! Global SSH connections and session-scoped deployment environments.
mod jobs;
mod store;
#[cfg(test)]
mod tests;
mod transport;
use serde_json::{json, Value};
use std::path::Path;
fn authorization_snapshot(root: &Path) -> Result<Value, String> {
    #[cfg(feature = "desktop")]
    { crate::plugin_tools::snapshot(root) }
    #[cfg(not(feature = "desktop"))]
    { crate::server_plugins::snapshot(root) }
}

pub const READ_ACTIONS: &[&str] = &["catalog", "context", "job", "history"];
pub(crate) fn deliveries(root:&Path,plugin:&str,session:&str)->Result<Vec<Value>,String>{
    let db=store::database(root,plugin)?;
    let mut q=db.prepare("SELECT id,action,status,created,finished,exit_code FROM deployment_jobs WHERE plugin=?1 AND session=?2 ORDER BY created DESC LIMIT 100").map_err(|e|e.to_string())?;
    let rows=q.query_map(rusqlite::params![plugin,session],|r|Ok(json!({"kind":"deployment","id":r.get::<_,String>(0)?,"title":format!("部署任务 · {}",r.get::<_,String>(1)?),"status":r.get::<_,String>(2)?,"createdAt":r.get::<_,i64>(3)?,"updatedAt":r.get::<_,Option<i64>>(4)?.unwrap_or(r.get::<_,i64>(3)?),"exitCode":r.get::<_,Option<i32>>(5)?,"association":"session"}))).map_err(|e|e.to_string())?;
    rows.collect::<Result<Vec<_>,_>>().map_err(|e|e.to_string())
}
pub fn permission(action: &str) -> &'static str {
    if READ_ACTIONS.contains(&action) {
        "deploy.read"
    } else {
        "deploy.manage"
    }
}
pub fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}
pub fn text<'a>(v: &'a Value, k: &str, max: usize) -> Result<&'a str, String> {
    v[k].as_str()
        .filter(|s| !s.trim().is_empty() && s.len() <= max && !s.contains('\0'))
        .ok_or_else(|| format!("{k} 不能为空或超过长度限制"))
}
pub fn id(v: &Value, k: &str) -> Result<String, String> {
    let s = text(v, k, 160)?;
    if !s
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
    {
        return Err(format!("{k} 无效"));
    }
    Ok(s.into())
}
pub fn execute(
    root: &Path,
    plugin: &str,
    action: &str,
    args: &Value,
    session: &str,
    agent: bool,
) -> Result<Value, String> {
    let db = store::database(root, plugin)?;
    if agent
        && ![
            "catalog", "context", "inspect", "exec", "service", "transfer", "job", "history",
            "cancel", "cluster",
        ]
        .contains(&action)
    {
        return Err("Agent 不能修改全局连接、凭据或切换授权环境".into());
    }
    match action {
        "catalog" => store::catalog(&db, plugin),
        "context" => store::context(&db, plugin, session),
        "server_save" => store::save_server(root, &db, plugin, args),
        "server_delete" => store::delete_server(root, &db, plugin, &id(args, "id")?),
        "fingerprint" => transport::fingerprint(args),
        "environment_save" => store::save_environment(&db, plugin, args),
        "environment_delete" => store::delete_environment(&db, plugin, &id(args, "id")?),
        "bind" => store::bind(root, &db, plugin, session, args),
        "cluster" => store::configure_cluster(&db, plugin, session, args),
        "history" => store::history(&db, plugin, if agent { Some(session) } else { None }),
        "job" => store::job(
            &db,
            plugin,
            &id(args, "id")?,
            if agent { Some(session) } else { None },
        ),
        "cancel" => store::cancel(
            &db,
            plugin,
            &id(args, "id")?,
            if agent { Some(session) } else { None },
        ),
        "retry" => {
            let previous_id = id(args, "id")?;
            let previous = store::job(&db, plugin, &previous_id, None)?;
            if ["queued", "running", "cancelling"]
                .iter()
                .any(|s| previous["status"] == *s)
            {
                return Err("任务尚未结束".into());
            }
            let raw: String = db
                .query_row(
                    "SELECT request FROM deployment_jobs WHERE plugin=?1 AND id=?2",
                    rusqlite::params![plugin, previous_id],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())?;
            let mut request: Value = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
            request["commandId"] = json!(uuid::Uuid::new_v4().to_string());
            jobs::start(
                root,
                &db,
                plugin,
                session,
                previous["action"].as_str().unwrap_or(""),
                &request,
                false,
            )
        }
        "inspect" | "exec" | "service" | "transfer" => {
            jobs::start(root, &db, plugin, session, action, args, agent)
        }
        _ => Err("不支持的部署操作".into()),
    }
}
#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn plugin_deploy(
    state: tauri::State<'_, crate::Hub>,
    plugin_id: String,
    action: String,
    args: Value,
    session_id: String,
) -> Result<Value, String> {
    crate::plugin_api::authorize(&state, &plugin_id, permission(&action))?;
    let root = state.file.parent().ok_or("数据目录不存在")?.to_owned();
    tokio::task::spawn_blocking(move || {
        execute(&root, &plugin_id, &action, &args, &session_id, false)
    })
    .await
    .map_err(|e| e.to_string())?
}
pub fn store_session_check(root: &Path, session: &str) -> Result<(), String> {
    store::valid_session(root, session).map(|_| ())
}
pub fn recover(root: &Path) -> Result<(), String> {
    let db = crate::client_storage::open(root)?;
    let exists: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE name='deployment_jobs')",
            [],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    if exists {
        db.execute("UPDATE deployment_jobs SET status='interrupted',detail='客户端已重启；远端状态待核对，不自动重放部署',finished=?1 WHERE status IN ('queued','running','cancelling')",[now()]).map_err(|e|e.to_string())?;
    }
    Ok(())
}
