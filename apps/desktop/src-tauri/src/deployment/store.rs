use super::*;
use rusqlite::{params, Connection, OptionalExtension};
pub fn database(root: &Path, plugin: &str) -> Result<Connection, String> {
    crate::client_storage::valid_plugin(plugin)?;
    let db = crate::client_storage::open(root)?;
    db.execute_batch("CREATE TABLE IF NOT EXISTS deployment_servers(plugin TEXT,id TEXT,doc TEXT NOT NULL,PRIMARY KEY(plugin,id));CREATE TABLE IF NOT EXISTS deployment_environments(plugin TEXT,id TEXT,doc TEXT NOT NULL,PRIMARY KEY(plugin,id));CREATE TABLE IF NOT EXISTS deployment_bindings(plugin TEXT,session TEXT,environment TEXT,PRIMARY KEY(plugin,session));CREATE TABLE IF NOT EXISTS deployment_jobs(plugin TEXT,id TEXT,session TEXT,command TEXT,hash TEXT,server TEXT,environment TEXT,action TEXT,request TEXT,status TEXT,output TEXT DEFAULT '',detail TEXT DEFAULT '',exit_code INTEGER,created INTEGER,finished INTEGER,cancel INTEGER DEFAULT 0,PRIMARY KEY(plugin,id),UNIQUE(plugin,session,command));").map_err(|e|e.to_string())?;
    Ok(db)
}
pub fn load(db: &Connection, plugin: &str, table: &str, id: &str) -> Result<Value, String> {
    let raw: Option<String> = db
        .query_row(
            &format!("SELECT doc FROM {table} WHERE plugin=?1 AND id=?2"),
            params![plugin, id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    serde_json::from_str(&raw.ok_or("配置不存在，请刷新列表")?).map_err(|e| e.to_string())
}
fn all(db: &Connection, plugin: &str, table: &str) -> Result<Vec<Value>, String> {
    let mut q = db
        .prepare(&format!(
            "SELECT doc FROM {table} WHERE plugin=?1 ORDER BY rowid"
        ))
        .map_err(|e| e.to_string())?;
    let rows = q
        .query_map([plugin], |r| r.get::<_, String>(0))
        .map_err(|e| e.to_string())?;
    rows.map(|r| serde_json::from_str(&r.map_err(|e| e.to_string())?).map_err(|e| e.to_string()))
        .collect()
}
pub fn catalog(db: &Connection, p: &str) -> Result<Value, String> {
    Ok(
        json!({"servers":all(db,p,"deployment_servers")?,"environments":all(db,p,"deployment_environments")?}),
    )
}
fn write(db: &Connection, p: &str, table: &str, id: &str, doc: &Value) -> Result<Value, String> {
    db.execute(&format!("INSERT INTO {table}(plugin,id,doc) VALUES(?1,?2,?3) ON CONFLICT(plugin,id) DO UPDATE SET doc=excluded.doc"),params![p,id,doc.to_string()]).map_err(|e|e.to_string())?;
    Ok(doc.clone())
}
pub fn credential_id(p: &str, id: &str) -> String {
    format!("deploy:{p}:{id}")
}
pub fn save_server(root: &Path, db: &Connection, p: &str, a: &Value) -> Result<Value, String> {
    let id = if a["id"].is_null() {
        uuid::Uuid::new_v4().to_string()
    } else {
        super::id(a, "id")?
    };
    if active(db, p, Some(&id))? {
        return Err("服务器仍有执行中的任务，请完成后修改连接".into());
    }
    let name = text(a, "name", 120)?;
    let host = text(a, "host", 253)?.trim();
    if host.starts_with('-')
        || host
            .chars()
            .any(|c| c.is_whitespace() || "/@\\".contains(c))
    {
        return Err("请输入主机名或 IP，不包含协议或路径".into());
    }
    let user = text(a, "username", 100)?;
    let port = a["port"]
        .as_u64()
        .filter(|p| *p > 0 && *p <= 65535)
        .ok_or("SSH 端口无效")?;
    let os = text(a, "os", 16)?;
    if !["posix", "windows"].contains(&os) {
        return Err("请选择服务器系统".into());
    }
    let auth = text(a, "auth", 16)?;
    if !["password", "key", "agent"].contains(&auth) {
        return Err("认证方式无效".into());
    }
    let fingerprint = text(a, "fingerprint", 100)?;
    if !fingerprint.starts_with("SHA256:") || fingerprint.len() != 50 {
        return Err("请先获取并确认 SSH 主机指纹".into());
    }
    let old = load(db, p, "deployment_servers", &id).ok();
    let old_secret = crate::credentials::read(root, &credential_id(p, &id))?
        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .unwrap_or(json!({}));
    let auth_changed = old.as_ref().is_some_and(|s| {
        s["auth"] != auth || s["host"] != host || s["username"] != user || s["port"] != port
    });
    let mut secret = if auth_changed { json!({}) } else { old_secret };
    for k in ["password", "privateKey", "passphrase"] {
        if let Some(s) = a[k].as_str() {
            if !s.is_empty() {
                if s.len() > 65536 {
                    return Err("凭据过长".into());
                }
                secret[k] = json!(s);
            }
        }
    }
    if auth == "password" && secret["password"].as_str().is_none_or(str::is_empty) {
        return Err("请输入 SSH 密码".into());
    }
    if auth == "key"
        && secret["privateKey"]
            .as_str()
            .is_none_or(|s| !s.contains("PRIVATE KEY"))
    {
        return Err("请输入有效的 SSH 私钥".into());
    }
    let doc = json!({"id":id,"name":name,"host":host,"port":port,"username":user,"os":os,"auth":auth,"fingerprint":fingerprint,"hasCredential":auth!="agent","updated":now()});
    crate::credentials::write(root, &credential_id(p, &id), Some(&secret.to_string()))?;
    write(db, p, "deployment_servers", &id, &doc)
}
pub fn delete_server(root: &Path, db: &Connection, p: &str, id: &str) -> Result<Value, String> {
    if all(db, p, "deployment_environments")?.iter().any(|e| {
        e["members"]
            .as_array()
            .is_some_and(|m| m.iter().any(|v| v["serverId"] == id))
    }) {
        return Err("服务器仍被环境引用，请先从环境移除".into());
    }
    if active(db, p, Some(id))? {
        return Err("服务器仍有执行中的任务".into());
    }
    db.execute(
        "DELETE FROM deployment_servers WHERE plugin=?1 AND id=?2",
        params![p, id],
    )
    .map_err(|e| e.to_string())?;
    crate::credentials::write(root, &credential_id(p, id), None)?;
    Ok(json!({"deleted":true}))
}
pub fn save_environment(db: &Connection, p: &str, a: &Value) -> Result<Value, String> {
    let id = if a["id"].is_null() {
        uuid::Uuid::new_v4().to_string()
    } else {
        super::id(a, "id")?
    };
    let name = text(a, "name", 120)?;
    let kind = a["kind"].as_str().unwrap_or("environment");
    if !["environment", "cluster"].contains(&kind) {
        return Err("环境类型无效".into());
    }
    let members = a["members"]
        .as_array()
        .filter(|m| !m.is_empty() && m.len() <= 64)
        .ok_or("请选择 1–64 台服务器")?;
    let mut seen = std::collections::HashSet::new();
    let mut clean = Vec::new();
    for m in members {
        let sid = super::id(m, "serverId")?;
        if !seen.insert(sid.clone()) {
            return Err("不能重复添加服务器".into());
        }
        load(db, p, "deployment_servers", &sid)?;
        let role = m["role"].as_str().unwrap_or("worker");
        if role.len() > 80 {
            return Err("节点职责过长".into());
        }
        clean.push(json!({"serverId":sid,"role":role}));
    }
    let stage = a["stage"].as_str().unwrap_or("development");
    if !["development", "staging", "production"].contains(&stage) {
        return Err("环境阶段无效".into());
    }
    let doc =
        json!({"id":id,"name":name,"kind":kind,"stage":stage,"members":clean,"updated":now()});
    write(db, p, "deployment_environments", &id, &doc)
}
pub fn delete_environment(db: &Connection, p: &str, id: &str) -> Result<Value, String> {
    let running:bool=db.query_row("SELECT EXISTS(SELECT 1 FROM deployment_jobs WHERE plugin=?1 AND environment=?2 AND status IN ('queued','running','cancelling'))",params![p,id],|r|r.get(0)).map_err(|e|e.to_string())?;
    if running {
        return Err("环境仍有执行中的任务".into());
    }
    db.execute(
        "DELETE FROM deployment_environments WHERE plugin=?1 AND id=?2",
        params![p, id],
    )
    .map_err(|e| e.to_string())?;
    db.execute(
        "DELETE FROM deployment_bindings WHERE plugin=?1 AND environment=?2",
        params![p, id],
    )
    .map_err(|e| e.to_string())?;
    Ok(json!({"deleted":true}))
}
pub fn context(db: &Connection, p: &str, session: &str) -> Result<Value, String> {
    let target: Option<String> = db
        .query_row(
            "SELECT environment FROM deployment_bindings WHERE plugin=?1 AND session=?2",
            params![p, session],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let env = target
        .map(|id| load(db, p, "deployment_environments", &id))
        .transpose()?;
    let mut servers = Vec::new();
    if let Some(e) = &env {
        for m in e["members"].as_array().into_iter().flatten() {
            servers.push(load(
                db,
                p,
                "deployment_servers",
                m["serverId"].as_str().unwrap_or(""),
            )?);
        }
    }
    Ok(json!({"sessionId":session,"environment":env,"servers":servers}))
}
pub fn valid_session(root: &Path, session: &str) -> Result<Value, String> {
    let data = crate::plugin_tools::snapshot(root)?;
    data["sessions"]
        .as_array()
        .and_then(|ss| {
            ss.iter()
                .find(|s| s["id"] == session && !s["archivedAt"].is_number())
        })
        .cloned()
        .ok_or("请先选择一个未归档会话".to_string())
}
pub fn bind(
    root: &Path,
    db: &Connection,
    p: &str,
    session: &str,
    a: &Value,
) -> Result<Value, String> {
    valid_session(root, session)?;
    if a["environmentId"].is_null() || a["environmentId"] == "" {
        db.execute(
            "DELETE FROM deployment_bindings WHERE plugin=?1 AND session=?2",
            params![p, session],
        )
        .map_err(|e| e.to_string())?;
    } else {
        let id = super::id(a, "environmentId")?;
        load(db, p, "deployment_environments", &id)?;
        db.execute("INSERT INTO deployment_bindings VALUES(?1,?2,?3) ON CONFLICT(plugin,session) DO UPDATE SET environment=excluded.environment",params![p,session,id]).map_err(|e|e.to_string())?;
    }
    context(db, p, session)
}
pub fn configure_cluster(
    db: &Connection,
    p: &str,
    session: &str,
    a: &Value,
) -> Result<Value, String> {
    let ctx = context(db, p, session)?;
    let mut env = ctx["environment"].clone();
    if env.is_null() {
        return Err("请用户先为会话选择环境".into());
    }
    let members = a["members"].as_array().ok_or("请提供节点职责")?;
    let allowed = env["members"].as_array().unwrap();
    if members.len() != allowed.len()
        || members
            .iter()
            .any(|m| !allowed.iter().any(|v| v["serverId"] == m["serverId"]))
    {
        return Err("集群只能使用当前环境已授权的全部服务器".into());
    }
    env["members"] = a["members"].clone();
    env["kind"] = json!("cluster");
    if a["name"].is_string() {
        env["name"] = a["name"].clone();
    }
    save_environment(db, p, &env)
}
pub fn active(db: &Connection, p: &str, server: Option<&str>) -> Result<bool, String> {
    db.query_row("SELECT EXISTS(SELECT 1 FROM deployment_jobs WHERE plugin=?1 AND (?2 IS NULL OR server=?2) AND status IN ('queued','running','cancelling'))",params![p,server],|r|r.get(0)).map_err(|e|e.to_string())
}
pub fn history(db: &Connection, p: &str, session: Option<&str>) -> Result<Value, String> {
    let mut q=db.prepare("SELECT id FROM deployment_jobs WHERE plugin=?1 AND (?2 IS NULL OR session=?2) ORDER BY created DESC LIMIT 200").map_err(|e|e.to_string())?;
    let rows = q
        .query_map(params![p, session], |r| r.get::<_, String>(0))
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for row in rows {
        let mut j = job(db, p, &row.map_err(|e| e.to_string())?, session)?;
        j.as_object_mut().unwrap().remove("output");
        out.push(j);
    }
    Ok(json!(out))
}
pub fn job(db: &Connection, p: &str, id: &str, session: Option<&str>) -> Result<Value, String> {
    db.query_row("SELECT id,session,server,environment,action,status,output,detail,exit_code,created,finished FROM deployment_jobs WHERE plugin=?1 AND id=?2 AND (?3 IS NULL OR session=?3)",params![p,id,session],|r|Ok(json!({"id":r.get::<_,String>(0)?,"sessionId":r.get::<_,String>(1)?,"serverId":r.get::<_,String>(2)?,"environmentId":r.get::<_,String>(3)?,"action":r.get::<_,String>(4)?,"status":r.get::<_,String>(5)?,"output":r.get::<_,String>(6)?,"detail":r.get::<_,String>(7)?,"exitCode":r.get::<_,Option<i32>>(8)?,"created":r.get::<_,i64>(9)?,"finished":r.get::<_,Option<i64>>(10)?}))).map_err(|_|"任务不存在或不属于当前会话".into())
}
pub fn cancel(db: &Connection, p: &str, id: &str, session: Option<&str>) -> Result<Value, String> {
    job(db, p, id, session)?;
    db.execute("UPDATE deployment_jobs SET cancel=1,status='cancelling',detail='正在请求远端停止' WHERE plugin=?1 AND id=?2 AND status IN ('queued','running')",params![p,id]).map_err(|e|e.to_string())?;
    job(db, p, id, session)
}
