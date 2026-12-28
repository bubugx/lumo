//! Durable role catalog used when admitting work.
use crate::host_store::{fingerprint, HostStore};
use rusqlite::{params, OptionalExtension, TransactionBehavior};
use serde_json::{json, Value};

fn database(error: impl std::fmt::Display) -> String {
    format!("角色执行策略存储失败：{error}")
}

pub fn schema(store: &HostStore) -> Result<(), String> {
    store.connection()?.execute_batch("CREATE TABLE IF NOT EXISTS host_role_policy(id TEXT PRIMARY KEY,name TEXT NOT NULL,automatic_paused INTEGER NOT NULL,archived INTEGER NOT NULL); CREATE TABLE IF NOT EXISTS host_role_policy_meta(id INTEGER PRIMARY KEY CHECK(id=1),initialized INTEGER NOT NULL); CREATE TABLE IF NOT EXISTS host_role_policy_projection(id INTEGER PRIMARY KEY CHECK(id=1),fingerprint TEXT NOT NULL);").map_err(database)
}

pub fn publish(store: &HostStore, snapshot: &Value) -> Result<(), String> {
    let Some(roles) = snapshot["roles"].as_array() else {
        return Ok(());
    };
    schema(store)?;
    let mut db = store.connection()?;
    let projection = fingerprint(&json!(roles
        .iter()
        .map(|role| json!([
            role["id"],
            role["name"],
            role["automaticPaused"] == true,
            role["archivedAt"].is_number()
        ]))
        .collect::<Vec<_>>()));
    let previous: Option<String> = db
        .query_row(
            "SELECT fingerprint FROM host_role_policy_projection WHERE id=1",
            [],
            |row| row.get(0),
        )
        .optional()
        .map_err(database)?;
    if previous.as_deref() == Some(projection.as_str()) {
        return Ok(());
    }
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(database)?;
    // Another publisher may have committed this same configuration while we waited.
    let current: Option<String> = tx
        .query_row(
            "SELECT fingerprint FROM host_role_policy_projection WHERE id=1",
            [],
            |r| r.get(0),
        )
        .optional()
        .map_err(database)?;
    if current.as_deref() == Some(projection.as_str()) {
        return Ok(());
    }
    tx.execute("DELETE FROM host_role_policy", [])
        .map_err(database)?;
    for role in roles {
        let Some(id) = role["id"].as_str().filter(|id| !id.is_empty()) else {
            continue;
        };
        tx.execute("INSERT OR REPLACE INTO host_role_policy(id,name,automatic_paused,archived) VALUES(?1,?2,?3,?4)",params![id,role["name"].as_str().unwrap_or(id),role["automaticPaused"]==true,role["archivedAt"].is_number()]).map_err(database)?;
    }
    tx.execute("INSERT INTO host_role_policy_meta(id,initialized) VALUES(1,1) ON CONFLICT(id) DO UPDATE SET initialized=1",[]).map_err(database)?;
    tx.execute("INSERT INTO host_role_policy_projection(id,fingerprint) VALUES(1,?1) ON CONFLICT(id) DO UPDATE SET fingerprint=excluded.fingerprint",[projection]).map_err(database)?;
    tx.commit().map_err(database)
}
