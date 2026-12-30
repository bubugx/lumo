//! Personal workspace capabilities, shared by Agent and plugin callers.
#[cfg(feature = "desktop")]
mod accounts;
#[cfg(feature = "desktop")]
mod activity;
#[cfg(feature = "desktop")]
mod notifications;
#[cfg(feature = "desktop")]
mod plugins;
#[cfg(feature = "desktop")]
mod projects;

use crate::{host_sessions, host_store};
#[cfg(feature = "desktop")]
use crate::{tool_gateway::Context, Hub};
use rusqlite::OptionalExtension;
use serde_json::{json, Value};
#[cfg(feature = "desktop")]
use tauri::Manager;

pub(crate) fn spec(
    name: &str,
    description: &str,
    properties: Value,
    required: &[&str],
    read: bool,
) -> Value {
    json!({
        "name":name, "description":description,
        "inputSchema":{"type":"object","properties":properties,"required":required,"additionalProperties":false},
        "annotations":{"readOnlyHint":read,"destructiveHint":!read}
    })
}

pub(crate) fn id() -> Value {
    json!({"type":"string","minLength":1,"maxLength":160})
}

pub(crate) fn page() -> Value {
    json!({"offset":{"type":"integer","minimum":0,"maximum":100000},
           "limit":{"type":"integer","minimum":1,"maximum":50}})
}

pub(crate) fn entries<'a>(value: &'a Value, key: &str) -> impl Iterator<Item = &'a Value> {
    value[key].as_array().into_iter().flatten()
}

pub(crate) fn record<'a>(value: &'a Value, key: &str, id: &Value) -> Option<&'a Value> {
    entries(value, key).find(|row| row["id"].is_string() && row["id"] == *id)
}

pub(crate) fn page_of(items: impl Iterator<Item = Value>, args: &Value) -> Value {
    let offset = args["offset"].as_u64().unwrap_or(0) as usize;
    let limit = args["limit"].as_u64().unwrap_or(20) as usize;
    let mut total = 0;
    let items: Vec<_> = items
        .filter(|_| {
            let selected = total >= offset && total - offset < limit;
            total += 1;
            selected
        })
        .collect();
    json!({"items":items,"total":total})
}

pub(crate) fn required<'a>(value: &'a Value, field: &str) -> Result<&'a str, String> {
    value[field].as_str().ok_or_else(|| format!("缺少 {field}"))
}

pub(crate) fn name(value: &Value, field: &str, max: usize) -> Result<String, String> {
    let text = required(value, field)?.trim();
    if text.is_empty() || text.chars().count() > max || text.chars().any(char::is_control) {
        return Err(format!("{field} 需为 1–{max} 个有效字符"));
    }
    Ok(text.into())
}

pub(crate) fn check_revision(record: &Value, args: &Value) -> Result<(), String> {
    let revision = host_store::fingerprint(record);
    if args["revision"] != revision {
        return Err("记录已更新，请重新读取后操作".into());
    }
    Ok(())
}

#[cfg(feature = "desktop")]
pub(crate) fn tools() -> Vec<Value> {
    let mut tools = projects::tools();
    tools.extend(notifications::tools());
    tools.extend(plugins::tools());
    tools.extend(accounts::tools());
    tools.extend(activity::tools());
    tools
}

#[cfg(feature = "desktop")]
pub(crate) fn handles(module: &str) -> bool {
    matches!(
        module,
        "projects" | "notifications" | "plugins" | "accounts" | "activity"
    )
}

#[cfg(feature = "desktop")]
pub(crate) async fn dispatch(
    context: &Context,
    module: &str,
    tool: &str,
    args: &Value,
    write: bool,
) -> Result<Value, String> {
    if write
        && module != "plugins"
        && (module != "projects" || tool == "project_delete" || context.lineage.run_id.is_some())
    {
        let run = context.run().await?;
        let review = if module == "notifications" {
            notifications::review(tool, args)
        } else {
            args.clone()
        };
        if module == "notifications" || tool == "project_delete" {
            run.authorize_host_confirmation(
                "确认 Lumo 管理操作",
                json!({"tool":tool,"arguments":review}),
            )
            .await?;
        } else {
            run.authorize_host_operation("管理 Lumo 项目", json!({"tool":tool,"arguments":review}))
                .await?;
        }
        context.run().await?;
    }
    match module {
        "projects" => projects::dispatch(context, tool, args).await,
        "notifications" => notifications::dispatch(context, tool, args).await,
        "plugins" => plugins::dispatch(context, tool, args).await,
        "accounts" => accounts::dispatch(context, tool, args).await,
        "activity" => activity::dispatch(context, args).await,
        _ => Err("未知工作台工具".into()),
    }
}

pub(crate) enum Edit {
    Change(host_sessions::Change),
    CreateSession(Value),
}

/// Persist the catalog delta, outbox entry and tool result in one SQLite commit.
pub(crate) fn edit_on(
    store: &host_store::HostStore,
    file: &std::path::Path,
    source: &str,
    command: &str,
    fingerprint: &str,
    apply: impl FnOnce(&rusqlite::Connection, &Value) -> Result<(Edit, Value), String>,
) -> Result<(Value, Vec<host_store::StoredEvent>), String> {
    let snapshot = crate::host_snapshot::load_compact(file, store)?;
    let db = store.connection()?;
    let tx = crate::task_inbox::write_transaction(&db)?;
    if let Some(receipt) = receipt_on(&tx, command, fingerprint)? {
        return Ok((receipt, vec![]));
    }
    record(&snapshot, "sessions", &json!(source))
        .filter(|session| !session["archivedAt"].is_number())
        .ok_or("来源会话不存在或已归档")?;
    let (edit, result) = apply(&tx, &snapshot)?;
    let previous = match edit {
        Edit::Change(change) => {
            host_sessions::commit_change(&tx, command, source, &snapshot, change)?
        }
        Edit::CreateSession(session) => {
            let mutation = host_sessions::Mutation {
                changes: vec![],
                create: vec![session],
                invalidate_native: vec![],
                archive: Default::default(),
                relocate: Default::default(),
            };
            host_sessions::commit_creation(
                &tx,
                command,
                source,
                "workspace.manage",
                &snapshot,
                &mutation,
            )?
        }
    };
    tx.execute(
        "UPDATE host_commands SET result=?2 WHERE command_id=?1 AND kind='workspace.manage'",
        rusqlite::params![command,json!({"publication":previous.publication,"requestFingerprint":fingerprint,"result":result}).to_string()],
    ).map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    // The delta is authoritative if the compact projection needs repair.
    if let Err(error) = crate::host_snapshot::load_compact(file, store) {
        eprintln!("管理操作已保存，工作台投影待恢复：{error}");
    }
    Ok((result, previous.event.into_iter().collect()))
}

fn receipt_on(
    db: &rusqlite::Connection,
    command: &str,
    fingerprint: &str,
) -> Result<Option<Value>, String> {
    let raw: Option<String> = db.query_row(
        "SELECT result FROM host_commands WHERE command_id=?1 AND kind='workspace.manage' AND status='succeeded'",
        [command], |row| row.get(0),
    ).optional().map_err(|e| e.to_string())?;
    raw.map(|raw| {
        let value: Value = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
        if value["requestFingerprint"] != fingerprint {
            return Err("请求标识已用于其他参数".into());
        }
        Ok(value["result"].clone())
    })
    .transpose()
}

pub(crate) fn receipt(
    store: &host_store::HostStore,
    command: &str,
    request: &Value,
) -> Result<Option<Value>, String> {
    let db = store.connection()?;
    let fingerprint = host_store::fingerprint(request);
    if request["tool"] == "task_inbox_update" && request["arguments"]["action"] != "delete" {
        let prior: Option<(String, String)> = db.query_row(
            "SELECT fingerprint,result FROM task_inbox_receipts WHERE command_id=?1",
            [command], |row| Ok((row.get(0)?, row.get(1)?)),
        ).optional().map_err(|e| e.to_string())?;
        return prior.map(|(saved, raw)| {
            if saved != fingerprint {
                return Err("请求标识已用于其他参数".into());
            }
            serde_json::from_str(&raw).map_err(|e| e.to_string())
        }).transpose();
    }
    receipt_on(&db, command, &fingerprint)
}

pub(crate) fn record_receipt(
    db: &rusqlite::Connection,
    source: &str,
    command: &str,
    request: &Value,
    result: &Value,
) -> Result<(), String> {
    let fingerprint = host_store::fingerprint(request);
    let receipt = json!({"requestFingerprint":fingerprint,"result":result});
    db.execute(
        "INSERT INTO host_commands(command_id,session_id,kind,fingerprint,status,result,created_at,updated_at)
         VALUES(?1,?2,'workspace.manage',?3,'succeeded',?4,?5,?5)",
        rusqlite::params![command,source,fingerprint,receipt.to_string(),host_store::now() as i64],
    ).map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(feature = "desktop")]
pub(crate) async fn edit(
    context: &Context,
    module: &'static str,
    tool: &str,
    args: &Value,
    apply: impl FnOnce(&rusqlite::Connection, &Value) -> Result<(Edit, Value), String> + Send + 'static,
) -> Result<Value, String> {
    let app = context.app.clone();
    let hub = app.state::<Hub>();
    let (store, file) = (hub.host.clone(), hub.file.clone());
    let source = context.lineage.session_id.clone();
    let command = context
        .lineage
        .parent_id
        .clone()
        .ok_or("缺少工具请求标识")?;
    let fingerprint =
        host_store::fingerprint(&json!({"module":module,"tool":tool,"arguments":args}));
    let lock = hub.save_lock.clone().lock_owned().await;
    let plugins = (module == "plugins").then(|| app.clone());
    let replaced = tool == "plugin_install";
    let (result, events) = tauri::async_runtime::spawn_blocking(move || {
        let _lock = lock;
        let edited = edit_on(&store, &file, &source, &command, &fingerprint, apply)?;
        if let Some(app) = plugins {
            // The catalog transaction is authoritative even when no renderer
            // is present to save it back or the disk projection needs repair.
            for change in edited.1.iter().flat_map(|event| entries(&event.data["mutation"], "changes")) {
                if let Some(id) = change["id"].as_str() {
                    let plugin = &change["value"];
                    app.state::<crate::plugin_background::Processes>()
                        .catalog_changed(id, replaced, plugin["enabled"] == true);
                    app.state::<crate::plugin_badges::Badges>()
                        .catalog_changed(&app, id, plugin);
                }
            }
        }
        Ok::<_, String>(edited)
    })
    .await
    .map_err(|e| e.to_string())??;
    crate::host_execution::publish(&app, events);
    Ok(result)
}

#[cfg(feature = "desktop")]
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn public_personal_capabilities_are_registered_with_safe_annotations() {
        let names: std::collections::BTreeSet<_> = tools()
            .into_iter()
            .map(|tool| tool["name"].as_str().unwrap().to_owned())
            .collect();
        for name in [
            "project_list",
            "project_create",
            "project_update",
            "project_archive",
            "project_delete",
            "notification_channel_list",
            "notification_channel_save",
            "notification_send",
            "plugin_list",
            "plugin_set_enabled",
            "plugin_install",
            "account_health",
            "activity_list",
        ] {
            assert!(names.contains(name), "{name} missing");
        }
        for tool in tools() {
            assert!(tool["inputSchema"]["additionalProperties"] == false);
            assert!(tool["annotations"]["readOnlyHint"].is_boolean());
            if tool["annotations"]["readOnlyHint"] == false {
                assert_eq!(tool["annotations"]["destructiveHint"], true);
            }
        }
    }

    #[test]
    fn revisions_bind_a_write_to_the_exact_public_record() {
        let before = json!({"id":"project","name":"旧名","revision":3});
        let revision = host_store::fingerprint(&before);
        assert!(check_revision(&before, &json!({"revision":revision})).is_ok());
        assert!(check_revision(&before, &json!({"revision":"stale"})).is_err());
    }

    #[test]
    fn route_candidates_cover_all_new_personal_intents() {
        for (query, module) in [
            ("把最近会话整理到仓库", "concierge"),
            ("搜索历史正文", "sessions"),
            ("设置默认模型和权限", "task_inbox"),
            ("发送飞书通知", "notifications"),
            ("查看账号额度和活动", "accounts"),
            ("安装并启用插件", "plugins"),
            ("创建项目并关联目录", "projects"),
            ("新增 A2A", "a2a"),
            ("查知识库", "knowledge"),
            ("编辑角色", "roles"),
            ("建立周期巡检", "schedules"),
            ("启用需求插件", "plugins"),
        ] {
            assert!(crate::lumo_guide::routes(query).contains(&module));
        }
    }
}
