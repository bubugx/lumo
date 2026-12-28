use super::{lookup, patch_session, read, str_arg};
use crate::{
    host_sessions::{self, Mutation},
    host_snapshot,
    host_store::{self, HostStore},
    task_inbox::concierge,
    worker_host::{Host, Services},
};
use rusqlite::TransactionBehavior;
use serde_json::{json, Value};
use std::path::Path;

const SELECTION: &[&str] = &[
    "agentId",
    "providerInstanceId",
    "profileId",
    "nativeModel",
    "reasoningEffort",
    "permissionMode",
];

fn agents(snapshot: &Value, path: &str) -> Vec<String> {
    snapshot["agents"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|agent| agent["protocol"] != "a2a" && agent["disabled"] != true)
        .filter(|agent| {
            agent["command"]
                .as_str()
                .is_some_and(|command| crate::resolve_command(command, path).is_some())
        })
        .filter_map(|agent| agent["id"].as_str().map(str::to_owned))
        .collect()
}

fn settings_view(snapshot: &Value, path: &str) -> Value {
    let mut settings = serde_json::Map::new();
    let parent = snapshot["sessions"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|session| session["kind"] == "lumo")
        .unwrap_or(&Value::Null);
    let saved = &snapshot["lumoSettings"];
    for field in SELECTION {
        if let Some(value) = parent.get(field).filter(|value| !value.is_null()) {
            settings.insert((*field).to_owned(), value.clone());
        }
    }
    for field in SELECTION.iter().copied().chain([
        "instructions",
        "confirmDispatch",
        "allowPluginWake",
        "roleIds",
    ]) {
        if let Some(value) = saved.get(field).filter(|value| !value.is_null()) {
            settings.insert(field.to_owned(), value.clone());
        }
    }
    json!({"settings":settings,"revision":host_store::fingerprint(saved),"agentIds":agents(snapshot, path)})
}

pub(super) fn open(file: &Path, store: &HostStore, search: &str) -> Result<String, String> {
    let snapshot = host_snapshot::load_compact(file, store)?;
    if let Some(parent) = snapshot["sessions"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|session| session["kind"] == "lumo" && session["skydive"] != true)
    {
        let id = str_arg(parent, "id")?;
        if parent["archivedAt"].is_number() {
            patch_session(file, store, &json!({"sessionId":id,"action":"restore"}))?;
        }
        return Ok(id.into());
    }
    let ids = agents(&snapshot, search);
    let settings = &snapshot["lumoSettings"];
    let agent = settings["agentId"]
        .as_str()
        .filter(|id| ids.iter().any(|saved| saved == id))
        .or_else(|| ids.first().map(String::as_str))
        .ok_or("请先在执行电脑配置管家可用的 Agent")?;
    let id = uuid::Uuid::new_v4().to_string();
    let mut session = json!({"id":id,"name":"Lumo 管家","kind":"lumo","mode":"single","agentId":agent,
        "workspaceId":"","permissionMode":"ask","profileId":"","status":"idle","created":host_store::now(),
        "messages":[],"nativeIds":{},"roleIds":[],"contextIds":[]});
    if settings["agentId"] == agent {
        for field in &SELECTION[1..] {
            if let Some(value) = settings.get(field).filter(|value| !value.is_null()) {
                session[field] = value.clone();
            }
        }
    }
    let mut db = store.connection()?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    host_sessions::commit_creation(
        &tx,
        &format!("remote.session.{id}"),
        &id,
        "remote.session.create",
        &snapshot,
        &Mutation {
            create: vec![session],
            changes: vec![],
            invalidate_native: vec![],
            archive: Default::default(),
            relocate: Default::default(),
        },
    )?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(id)
}

pub(super) async fn dispatch(app: &Host, method: &str, args: Value) -> Result<Value, String> {
    let search = crate::cli_install::managed_path(
        app.workspace_file().parent().ok_or("应用目录不可用")?,
        app.agent_path(),
    );
    let method = method.to_owned();
    read(app, move |file, store| {
        let snapshot = host_snapshot::load_compact(file, store)?;
        if method == "lumo_work_list" {
            let parent = str_arg(&args, "parentId")?;
            if lookup(&snapshot, parent)?["kind"] != "lumo" {
                return Err("会话不是管家会话".into());
            }
            let mut work = concierge::task_page(store, parent, 0, 100)?;
            if let Some(items) = work["items"].as_array_mut() {
                for item in items {
                    if item["kind"] == "task" && item["status"] != "deleted" {
                        item["taskId"] = item["id"].clone();
                    }
                    let workspace = lookup(&snapshot, item["sessionId"].as_str().unwrap_or(""))
                        .ok()
                        .and_then(|session| session["workspaceId"].as_str())
                        .filter(|id| !id.is_empty())
                        .or_else(|| item["workspaceIds"][0].as_str());
                    if let Some(workspace) = workspace.map(str::to_owned) {
                        item["workspaceId"] = json!(workspace);
                    }
                }
            }
            return Ok(work);
        }
        let view = settings_view(&snapshot, &search);
        if method == "lumo_settings_get" {
            return Ok(view);
        }
        if args["revision"] != view["revision"] {
            return Err("管家设置已更新，请重新载入后修改".into());
        }
        let value = args["settings"].as_object().ok_or("管家设置无效")?;
        let agent = str_arg(&args["settings"], "agentId")?;
        if !view["agentIds"]
            .as_array()
            .is_some_and(|ids| ids.iter().any(|id| id == agent))
        {
            return Err("管家 Agent 不可用".into());
        }
        let mut settings = serde_json::Map::new();
        for (field, value) in value {
            if value.is_null() {
                continue;
            }
            let valid = match field.as_str() {
                "confirmDispatch" | "allowPluginWake" => value.is_boolean(),
                "instructions" => value
                    .as_str()
                    .is_some_and(|text| text.chars().count() <= 4000),
                "permissionMode" => matches!(value.as_str(), Some("ask" | "auto" | "full")),
                "roleIds" => value.as_array().is_some_and(|ids| {
                    ids.len() <= 100
                        && ids.iter().all(|id| {
                            snapshot["roles"]
                                .as_array()
                                .into_iter()
                                .flatten()
                                .any(|role| role["id"] == *id && !role["archivedAt"].is_number())
                        })
                }),
                "profileId" => {
                    value == ""
                        || snapshot["profiles"]
                            .as_array()
                            .into_iter()
                            .flatten()
                            .any(|profile| profile["id"] == *value)
                }
                "providerInstanceId" => {
                    value == ""
                        || snapshot["providerInstances"]
                            .as_array()
                            .into_iter()
                            .flatten()
                            .any(|instance| {
                                instance["id"] == *value && instance["agentId"] == agent
                            })
                }
                field if SELECTION.contains(&field) => value
                    .as_str()
                    .is_some_and(|text| text.len() <= 250 && !text.chars().any(char::is_control)),
                _ => return Err("未知管家设置".into()),
            };
            if !valid {
                return Err(format!("设置 {field} 无效"));
            }
            settings.insert(field.clone(), value.clone());
        }
        if settings
            .get("profileId")
            .and_then(Value::as_str)
            .is_some_and(|id| !id.is_empty())
            && settings
                .get("nativeModel")
                .and_then(Value::as_str)
                .is_some_and(|id| !id.is_empty())
        {
            return Err("请只选择一种模型配置".into());
        }
        // Preserve the saved renderer cursor while updating workspace preferences.
        let mut saved: Value =
            serde_json::from_slice(&std::fs::read(file).map_err(|e| e.to_string())?)
                .map_err(|e| e.to_string())?;
        saved["lumoSettings"] = Value::Object(settings.clone());
        crate::storage::save(file, &saved)?;
        let mut snapshot = snapshot;
        snapshot["lumoSettings"] = Value::Object(settings);
        Ok(settings_view(&snapshot, &search))
    })
    .await
}
