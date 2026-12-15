//! Numeric plugin counters shared with MCP subprocesses. A stable source batch
//! stays in SQLite until the renderer has persisted it in its reporting queue.
use rusqlite::{params, OptionalExtension, TransactionBehavior};
use serde_json::{json, Value};
use std::path::Path;
use tauri::State;

fn database(root: &Path) -> Result<rusqlite::Connection, String> {
    let db = crate::client_storage::open(root)?;
    db.execute_batch("CREATE TABLE IF NOT EXISTS plugin_usage_settings(id INTEGER PRIMARY KEY CHECK(id=1),enabled INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS plugin_usage_pending(plugin TEXT PRIMARY KEY,completed INTEGER NOT NULL,failed INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS plugin_usage_batch(id TEXT PRIMARY KEY,payload TEXT NOT NULL);")
        .map_err(|e| e.to_string())?;
    Ok(db)
}

pub(crate) fn record(root: &Path, plugin: &str, failed: bool) -> Result<(), String> {
    crate::client_storage::valid_plugin(plugin)?;
    let mut db = database(root)?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    let enabled = tx
        .query_row(
            "SELECT enabled FROM plugin_usage_settings WHERE id=1",
            [],
            |r| r.get::<_, bool>(0),
        )
        .optional()
        .map_err(|e| e.to_string())?
        .unwrap_or(false);
    if enabled {
        tx.execute("INSERT INTO plugin_usage_pending VALUES(?1,?2,?3) ON CONFLICT(plugin) DO UPDATE SET completed=MIN(10000,completed+excluded.completed),failed=MIN(10000,failed+excluded.failed)", params![plugin, i64::from(!failed), i64::from(failed)]).map_err(|e| e.to_string())?;
    }
    tx.commit().map_err(|e| e.to_string())
}

fn collect(root: &Path, enabled: bool, acknowledged: Option<&str>) -> Result<Value, String> {
    let mut db = database(root)?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    tx.execute("INSERT INTO plugin_usage_settings VALUES(1,?1) ON CONFLICT(id) DO UPDATE SET enabled=excluded.enabled", [enabled]).map_err(|e| e.to_string())?;
    if !enabled {
        tx.execute_batch("DELETE FROM plugin_usage_pending; DELETE FROM plugin_usage_batch;")
            .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        return Ok(Value::Null);
    }
    if let Some(id) = acknowledged {
        tx.execute("DELETE FROM plugin_usage_batch WHERE id=?1", [id])
            .map_err(|e| e.to_string())?;
    }
    let existing: Option<String> = tx
        .query_row("SELECT payload FROM plugin_usage_batch LIMIT 1", [], |r| {
            r.get(0)
        })
        .optional()
        .map_err(|e| e.to_string())?;
    let batch = if let Some(raw) = existing {
        serde_json::from_str(&raw).map_err(|e| e.to_string())?
    } else {
        let rows = {
            let mut query = tx.prepare("SELECT plugin,completed,failed FROM plugin_usage_pending ORDER BY plugin LIMIT 200").map_err(|e| e.to_string())?;
            let rows = query
                .query_map([], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, i64>(1)?,
                        r.get::<_, i64>(2)?,
                    ))
                })
                .map_err(|e| e.to_string())?;
            rows.collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?
        };
        if rows.is_empty() {
            Value::Null
        } else {
            let batch = json!({"id":uuid::Uuid::new_v4().to_string(),"plugins":rows.iter().map(|(id,completed,failed)|json!({"id":id,"opens":0,"tool_completed":completed,"tool_failed":failed})).collect::<Vec<_>>()});
            tx.execute(
                "INSERT INTO plugin_usage_batch VALUES(?1,?2)",
                params![batch["id"].as_str(), batch.to_string()],
            )
            .map_err(|e| e.to_string())?;
            for (plugin, _, _) in rows {
                tx.execute("DELETE FROM plugin_usage_pending WHERE plugin=?1", [plugin])
                    .map_err(|e| e.to_string())?;
            }
            batch
        }
    };
    tx.commit().map_err(|e| e.to_string())?;
    Ok(batch)
}

#[tauri::command]
pub async fn collect_plugin_usage(
    view: tauri::Webview,
    state: State<'_, crate::Hub>,
    enabled: bool,
    acknowledged: Option<String>,
) -> Result<Value, String> {
    if view.label() != "main" {
        return Err("只有主工作台能同步匿名统计".into());
    }
    let root = state.file.parent().ok_or("应用目录不存在")?.to_owned();
    tokio::task::spawn_blocking(move || collect(&root, enabled, acknowledged.as_deref()))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn native_tool_rpc_attributes_success_and_failure_without_collecting_arguments() {
        let root =
            std::env::temp_dir().join(format!("lumo-plugin-rpc-usage-{}", uuid::Uuid::new_v4()));
        collect(&root, true, None).unwrap();
        let data = json!({"plugins":[{"id":"sample.requirements","enabled":true,"manifest":{"permissions":["agent.tools","requirements.read"],"contributes":{"agentTools":[{"name":"list","method":"requirements.list","description":"List","inputSchema":{"type":"object","properties":{}}}]}}}],"sessions":[{"id":"a"}]});
        std::fs::write(root.join("workspace.json"), data.to_string()).unwrap();
        let request = json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"sample_requirements_list","arguments":{}}});
        let result = crate::plugin_tools::rpc(&root, "a", &request)
            .await
            .unwrap();
        assert_ne!(result["result"]["isError"], true, "{result}");
        let denied = crate::plugin_tools::rpc(&root, "missing-session", &request)
            .await
            .unwrap();
        assert_eq!(denied["result"]["isError"], true);
        let batch = collect(&root, true, None).unwrap();
        assert_eq!(
            batch["plugins"][0],
            json!({"id":"sample.requirements","opens":0,"tool_completed":1,"tool_failed":1})
        );
        assert!(!batch.to_string().contains("arguments"));
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn source_batches_survive_lost_ack_and_opt_out_clears_everything() {
        let root = std::env::temp_dir().join(format!("lumo-plugin-usage-{}", uuid::Uuid::new_v4()));
        record(&root, "lumo.figma", false).unwrap();
        assert!(collect(&root, true, None).unwrap().is_null());
        record(&root, "lumo.figma", false).unwrap();
        record(&root, "lumo.figma", true).unwrap();
        let first = collect(&root, true, None).unwrap();
        assert_eq!(
            first["plugins"][0],
            json!({"id":"lumo.figma","opens":0,"tool_completed":1,"tool_failed":1})
        );
        record(&root, "lumo.figma", false).unwrap();
        assert_eq!(collect(&root, true, None).unwrap(), first);
        let next = collect(&root, true, first["id"].as_str()).unwrap();
        assert_ne!(next["id"], first["id"]);
        assert_eq!(next["plugins"][0]["tool_completed"], 1);
        collect(&root, false, None).unwrap();
        record(&root, "lumo.figma", false).unwrap();
        assert!(collect(&root, true, None).unwrap().is_null());
        std::fs::remove_dir_all(root).unwrap();
    }
}
