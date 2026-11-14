use super::*;
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
pub fn connection(store: &HostStore) -> Result<Connection> {
    store.connection().map_err(database)
}
pub(super) fn schema(store: &HostStore) -> Result<()> {
    connection(store)?.execute_batch("CREATE TABLE IF NOT EXISTS control_oauth_clients(id TEXT PRIMARY KEY,document TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS control_oauth_pending(id TEXT PRIMARY KEY,expires_at INTEGER NOT NULL,document TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS control_oauth_codes(hash TEXT PRIMARY KEY,document TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS control_oauth_grants(id TEXT PRIMARY KEY,document TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS control_oauth_tokens(hash TEXT PRIMARY KEY,family TEXT NOT NULL REFERENCES control_oauth_grants(id),kind TEXT NOT NULL,expires_at INTEGER NOT NULL,used INTEGER NOT NULL DEFAULT 0);
        CREATE INDEX IF NOT EXISTS control_oauth_tokens_family ON control_oauth_tokens(family);
        CREATE TABLE IF NOT EXISTS control_oauth_audit(id INTEGER PRIMARY KEY AUTOINCREMENT,family TEXT,client_id TEXT NOT NULL,action TEXT NOT NULL,at INTEGER NOT NULL);").map_err(database)
}
fn read<T: serde::de::DeserializeOwned>(db: &Connection, sql: &str, id: &str) -> Result<Option<T>> {
    let raw: Option<String> = db
        .query_row(sql, [id], |r| r.get(0))
        .optional()
        .map_err(database)?;
    raw.map(|s| serde_json::from_str(&s).map_err(database))
        .transpose()
}
pub fn client_on(db: &Connection, id: &str) -> Result<Client> {
    read(
        db,
        "SELECT document FROM control_oauth_clients WHERE id=?1",
        id,
    )?
    .ok_or_else(|| invalid("客户端未注册"))
}
pub fn pending_on(db: &Connection, id: &str) -> Result<Pending> {
    read(
        db,
        "SELECT document FROM control_oauth_pending WHERE id=?1",
        id,
    )?
    .ok_or_else(|| invalid("授权申请不存在"))
}
pub fn grant_on(db: &Connection, id: &str) -> Result<Grant> {
    read(
        db,
        "SELECT document FROM control_oauth_grants WHERE id=?1",
        id,
    )?
    .ok_or_else(|| fail("invalid_token", "授权不存在"))
}
pub fn code_on(db: &Connection, digest: &str) -> Result<Code> {
    read(
        db,
        "SELECT document FROM control_oauth_codes WHERE hash=?1",
        digest,
    )?
    .ok_or_else(|| fail("invalid_grant", "授权码无效"))
}
pub fn save_pending(db: &Connection, p: &Pending) -> Result<()> {
    db.execute(
        "UPDATE control_oauth_pending SET document=?2 WHERE id=?1",
        params![p.id, serde_json::to_string(p).map_err(database)?],
    )
    .map_err(database)?;
    Ok(())
}
pub fn save_grant(db: &Connection, g: &Grant) -> Result<()> {
    db.execute(
        "UPDATE control_oauth_grants SET document=?2 WHERE id=?1",
        params![g.id, serde_json::to_string(g).map_err(database)?],
    )
    .map_err(database)?;
    Ok(())
}
pub fn audit_on(db: &Connection, family: Option<&str>, client: &str, action: &str) -> Result<()> {
    db.execute(
        "INSERT INTO control_oauth_audit(family,client_id,action,at) VALUES (?1,?2,?3,?4)",
        params![family, client, action, now() as i64],
    )
    .map_err(database)?;
    Ok(())
}
pub fn revoke_on(db: &Connection, id: &str, action: &str) -> Result<()> {
    let mut g = grant_on(db, id)?;
    if g.revoked_at.is_none() {
        g.revoked_at = Some(now());
        save_grant(db, &g)?;
        audit_on(db, Some(id), &g.client_id, action)?;
    }
    Ok(())
}
pub fn register(store: &HostStore, name: &str, redirects: Vec<String>) -> Result<Client> {
    if !bounded(name.trim(), 1, 100) || redirects.is_empty() || redirects.len() > 8 {
        return Err(invalid("请填写客户端名称与一至八个回调地址"));
    }
    let redirects: Vec<String> = redirects
        .iter()
        .map(|r| url(r, false))
        .collect::<Result<BTreeSet<_>>>()?
        .into_iter()
        .collect();
    let mut db = connection(store)?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(database)?;
    let count: i64 = tx
        .query_row("SELECT COUNT(*) FROM control_oauth_clients", [], |r| {
            r.get(0)
        })
        .map_err(database)?;
    if count >= 128 {
        return Err(invalid("客户端登记已达上限"));
    }
    let client = Client {
        id: uuid::Uuid::new_v4().to_string(),
        name: name.trim().into(),
        redirect_uris: redirects,
        created_at: now(),
        disabled: false,
    };
    tx.execute(
        "INSERT INTO control_oauth_clients(id,document) VALUES (?1,?2)",
        params![client.id, serde_json::to_string(&client).map_err(database)?],
    )
    .map_err(database)?;
    audit_on(&tx, None, &client.id, "client.registered")?;
    tx.commit().map_err(database)?;
    Ok(client)
}
fn list<T: serde::de::DeserializeOwned>(store: &HostStore, sql: &str) -> Result<Vec<T>> {
    let db = connection(store)?;
    documents(&db, sql)
}
fn documents<T: serde::de::DeserializeOwned>(db: &Connection, sql: &str) -> Result<Vec<T>> {
    let mut q = db.prepare(sql).map_err(database)?;
    let rows = q
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(database)?;
    rows.map(|s| serde_json::from_str(&s.map_err(database)?).map_err(database))
        .collect()
}
pub fn list_clients(store: &HostStore) -> Result<Vec<Client>> {
    list(
        store,
        "SELECT document FROM control_oauth_clients ORDER BY rowid DESC LIMIT 128",
    )
}
/// Native-only callback editing invalidates all former consent/code/token
/// authority. Never widen a live registration silently through HTTP.
pub fn update_client(store: &HostStore, id: &str, redirects: Vec<String>) -> Result<Client> {
    if redirects.is_empty() || redirects.len() > 8 {
        return Err(invalid("请填写一至八个精确回调地址"));
    }
    let redirects = redirects
        .iter()
        .map(|r| url(r, false))
        .collect::<Result<Vec<_>>>()?;
    let mut db = connection(store)?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(database)?;
    let mut client = client_on(&tx, id)?;
    if client.disabled {
        return Err(invalid("客户端已停用，请重新登记"));
    }
    client.redirect_uris = redirects;
    let grants = documents::<Grant>(&tx, "SELECT document FROM control_oauth_grants")?;
    for grant in grants.iter().filter(|g| g.client_id == id) {
        revoke_on(&tx, &grant.id, "client.callbacks_changed")?;
    }
    tx.execute(
        "DELETE FROM control_oauth_pending WHERE json_extract(document,'$.clientId')=?1",
        [id],
    )
    .map_err(database)?;
    tx.execute(
        "DELETE FROM control_oauth_codes WHERE json_extract(document,'$.client_id')=?1",
        [id],
    )
    .map_err(database)?;
    tx.execute(
        "UPDATE control_oauth_clients SET document=?2 WHERE id=?1",
        params![id, serde_json::to_string(&client).map_err(database)?],
    )
    .map_err(database)?;
    audit_on(&tx, None, id, "client.updated")?;
    tx.commit().map_err(database)?;
    Ok(client)
}
pub fn list_grants(store: &HostStore) -> Result<Vec<Grant>> {
    list(
        store,
        "SELECT document FROM control_oauth_grants ORDER BY rowid DESC LIMIT 256",
    )
}
pub fn list_pending(store: &HostStore) -> Result<Vec<Consent>> {
    let pending: Vec<Pending> = list(
        store,
        "SELECT document FROM control_oauth_pending ORDER BY rowid DESC LIMIT 128",
    )?;
    Ok(pending
        .into_iter()
        .filter(|p| p.status == "pending" && p.expires_at > now())
        .map(|p| p.view())
        .collect())
}
pub fn audit(store: &HostStore) -> Result<Vec<Audit>> {
    let db = connection(store)?;
    let mut q=db.prepare("SELECT id,family,client_id,action,at FROM control_oauth_audit ORDER BY id DESC LIMIT 100").map_err(database)?;
    let rows = q
        .query_map([], |r| {
            Ok(Audit {
                id: r.get::<_, i64>(0)? as u64,
                family: r.get(1)?,
                client_id: r.get(2)?,
                action: r.get(3)?,
                at: r.get::<_, i64>(4)? as u64,
            })
        })
        .map_err(database)?;
    rows.collect::<std::result::Result<Vec<_>, _>>()
        .map_err(database)
}
pub fn approve(
    store: &HostStore,
    id: &str,
    projects: Vec<Project>,
    selected_scopes: &str,
    permission_mode: &str,
) -> Result<()> {
    let selected = scopes(selected_scopes)?;
    if projects.is_empty()
        || projects.len() > 64
        || !["ask", "auto", "full"].contains(&permission_mode)
    {
        return Err(invalid("请选择项目范围与执行权限上限"));
    }
    let mut seen = BTreeSet::new();
    for p in &projects {
        if !bounded(&p.id, 1, 200) || !seen.insert(&p.id) || !bounded(&p.name, 1, 200) {
            return Err(invalid("授权项目标识无效或重复"));
        }
        let root = std::fs::canonicalize(&p.root).map_err(|_| invalid("授权项目目录不存在"))?;
        if !root.is_dir() || root.to_str() != Some(p.root.as_str()) {
            return Err(invalid("授权项目必须使用本机已解析的规范目录"));
        }
        if let Some(file) = &p.file_path {
            let resolved = std::fs::canonicalize(file).map_err(|_| invalid("授权文件不存在"))?;
            if !resolved.is_file()
                || !resolved.starts_with(&root)
                || resolved.to_str() != Some(file.as_str())
            {
                return Err(invalid("授权文件不属于所选项目"));
            }
        }
    }
    let mut db = connection(store)?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(database)?;
    let mut p = pending_on(&tx, id)?;
    if p.status != "pending" || p.expires_at <= now() || client_on(&tx, &p.client_id)?.disabled {
        return Err(invalid("申请已过期、已处理或客户端已停用"));
    }
    if selected.iter().any(|scope| !p.scopes.contains(scope)) {
        return Err(fail("invalid_scope", "批准不能增加未申请的权限"));
    }
    p.status = "approved".into();
    p.approved = Some(Approval {
        projects,
        scopes: selected,
        permission_mode: permission_mode.into(),
    });
    save_pending(&tx, &p)?;
    audit_on(&tx, None, &p.client_id, "authorization.approved")?;
    tx.commit().map_err(database)
}
pub fn deny(store: &HostStore, id: &str) -> Result<()> {
    let mut db = connection(store)?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(database)?;
    let mut p = pending_on(&tx, id)?;
    if p.status != "pending" || p.expires_at <= now() {
        return Err(invalid("申请已过期或已处理"));
    }
    p.status = "denied".into();
    save_pending(&tx, &p)?;
    audit_on(&tx, None, &p.client_id, "authorization.denied")?;
    tx.commit().map_err(database)
}
pub fn revoke(store: &HostStore, id: &str) -> Result<()> {
    let mut db = connection(store)?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(database)?;
    revoke_on(&tx, id, "grant.revoked")?;
    tx.commit().map_err(database)
}
pub fn revoke_client(store: &HostStore, id: &str) -> Result<()> {
    let mut db = connection(store)?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(database)?;
    let mut client = client_on(&tx, id)?;
    client.disabled = true;
    tx.execute(
        "UPDATE control_oauth_clients SET document=?2 WHERE id=?1",
        params![id, serde_json::to_string(&client).map_err(database)?],
    )
    .map_err(database)?;
    let grants: Vec<Grant> = {
        let mut q = tx
            .prepare("SELECT document FROM control_oauth_grants")
            .map_err(database)?;
        let rows = q
            .query_map([], |r| r.get::<_, String>(0))
            .map_err(database)?;
        rows.map(|r| serde_json::from_str(&r.map_err(database)?).map_err(database))
            .collect::<Result<_>>()?
    };
    for grant in grants
        .into_iter()
        .filter(|g| g.client_id == id && g.revoked_at.is_none())
    {
        revoke_on(&tx, &grant.id, "client.grant_revoked")?;
    }
    audit_on(&tx, None, id, "client.disabled")?;
    tx.commit().map_err(database)
}
