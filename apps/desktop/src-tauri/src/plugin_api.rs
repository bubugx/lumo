use crate::{knowledge, Hub};
use serde_json::{json, Value};
use std::{collections::HashMap, path::PathBuf, sync::Mutex};
use tauri::{AppHandle, State};
#[derive(Default)]
pub struct Grants(pub Mutex<HashMap<String, Vec<PathBuf>>>);
pub(crate) fn authorize(state: &Hub, id: &str, permission: &str) -> Result<Value, String> {
    authorize_file(&state.file, id, permission)
}
fn authorize_file(file: &std::path::Path, id: &str, permission: &str) -> Result<Value, String> {
    let data = crate::plugin_authorization::read(file)?;
    let plugin = data["plugins"]
        .as_array()
        .and_then(|ps| ps.iter().find(|p| p["id"] == id && p["enabled"] == true))
        .ok_or("插件未启用")?;
    if !plugin["manifest"]["permissions"]
        .as_array()
        .is_some_and(|p| p.contains(&json!(permission)))
    {
        return Err(format!("插件缺少 {permission} 权限"));
    }
    Ok(data)
}
#[tauri::command]
pub async fn plugin_requirements(state: State<'_, Hub>, plugin_id: String, action: String, args: Value, session_id: String) -> Result<Value,String> {
    let data=authorize(&state,&plugin_id,crate::requirements::permission(&action))?;
    if action=="targets" {authorize(&state,&plugin_id,"session.read")?;}
    if !session_id.is_empty() && !data["sessions"].as_array().is_some_and(|ss|ss.iter().any(|s|s["id"]==session_id && !s["archivedAt"].is_number())) {return Err("会话已移除或归档".into());}
    let root=state.file.parent().ok_or("应用目录不存在")?.to_path_buf();
    tokio::task::spawn_blocking(move||crate::requirements::execute(&root,&plugin_id,&action,&args,&session_id,json!({"source":"user","name":"我"}))).await.map_err(|e|e.to_string())?
}
#[tauri::command]
pub async fn plugin_storage(
    state: State<'_, Hub>,
    plugin_id: String,
    key: String,
    value: Option<Value>,
    write: bool,
) -> Result<Value, String> {
    authorize(&state, &plugin_id, "storage")?;
    if plugin_id == "."
        || plugin_id == ".."
        || !plugin_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '.')
    {
        return Err("插件 ID 无效".into());
    }
    let root=state.file.parent().ok_or("应用目录不存在")?.to_path_buf();
    tokio::task::spawn_blocking(move || crate::client_storage::records(&root,&plugin_id,if write {"set"}else{"get"},&json!({"key":key,"value":value}))).await.map_err(|e|e.to_string())?
}
#[tauri::command]
pub async fn plugin_database(state:State<'_,Hub>,plugin_id:String,action:String,args:Value)->Result<Value,String>{
    database(&state.file, &state.save_lock, plugin_id, action, args, None).await
}
pub(crate) async fn database(
    file: &std::path::Path,
    save_lock: &std::sync::Arc<tokio::sync::Mutex<()>>,
    plugin_id: String,
    action: String,
    args: Value,
    background_process: Option<&str>,
) -> Result<Value, String> {
    let root=file.parent().ok_or("应用目录不存在")?.to_path_buf();
    let writes_workflows = match action.as_str() {
        "set" | "delete" => args["collection"] == "workflows",
        "batch" => args["operations"].as_array().is_some_and(|operations|
            operations.iter().any(|operation| operation["collection"] == "workflows")),
        _ => false,
    };
    let validate_workflows = plugin_id == "lumo.workflow-studio" && writes_workflows;
    let lock = if validate_workflows || background_process.is_some() {
        Some(save_lock.clone().lock_owned().await)
    } else {
        None
    };
    let snapshot = authorize_file(file, &plugin_id, "storage")?;
    if let Some(release) = background_process {
        crate::plugin_background::authorize_origin(&snapshot, &plugin_id, release)?;
    }
    tokio::task::spawn_blocking(move || {
        let _lock = lock;
        if validate_workflows {
            crate::client_storage::records_checked(&root,&plugin_id,&action,&args,|db|
                crate::management_tools::native::workflows::validate_committed_graph(db,&action,&args))
        } else {
            crate::client_storage::records(&root, &plugin_id, &action, &args)
        }
    }).await.map_err(|e|e.to_string())?
}

#[tauri::command]
pub async fn plugin_pick_knowledge(
    app: AppHandle,
    state: State<'_, Hub>,
    grants: State<'_, Grants>,
    plugin_id: String,
    directory: bool,
) -> Result<Vec<String>, String> {
    authorize(&state, &plugin_id, "knowledge.write")?;
    let paths = tokio::task::spawn_blocking(move || {
        use tauri_plugin_dialog::DialogExt;
        let dialog = app.dialog().file().set_title("允许插件导入知识文档");
        if directory {
            dialog.blocking_pick_folder().map(|p| vec![p])
        } else {
            dialog
                .add_filter(
                    "知识文档",
                    &[
                        "md", "mdx", "txt", "rst", "html", "htm", "pdf", "docx", "csv", "json",
                    ],
                )
                .blocking_pick_files()
        }
    })
    .await
    .map_err(|e| e.to_string())?
    .unwrap_or_default();
    let paths = paths
        .into_iter()
        .filter_map(|p| p.into_path().ok())
        .filter_map(|p| std::fs::canonicalize(p).ok())
        .collect::<Vec<_>>();
    grants
        .0
        .lock()
        .map_err(|_| "授权状态不可用")?
        .entry(plugin_id)
        .or_default()
        .extend(paths.clone());
    Ok(paths
        .iter()
        .map(|p| p.to_string_lossy().into_owned())
        .collect())
}
#[tauri::command]
pub async fn plugin_knowledge(
    state: State<'_, Hub>,
    grants: State<'_, Grants>,
    plugin_id: String,
    method: String,
    args: Value,
) -> Result<Value, String> {
    let permission = if method == "save" {
        "knowledge.write"
    } else {
        "knowledge.read"
    };
    let data = authorize(&state, &plugin_id, permission)?;
    let root = state.file.parent().ok_or("应用目录不存在")?;
    let library = root.to_string_lossy().to_string();
    let workspace = data["workspaces"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|w| w["id"] == data["activeWorkspace"])
        .and_then(|w| w["path"].as_str())
        .unwrap_or(&library);
    let resources = data["resources"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|r| {
            r["kind"] == "knowledge"
                && r["path"].as_str().is_some_and(|p| {
                    p.starts_with(&format!("{library}/")) || p.starts_with(&format!("{workspace}/"))
                })
        })
        .cloned()
        .collect::<Vec<_>>();
    match method.as_str() {
        "list" => Ok(json!(resources)),
        "search" => {
            let paths = args["paths"]
                .as_array()
                .ok_or("请选择知识库")?
                .iter()
                .map(|p| p.as_str().map(str::to_owned).ok_or("知识库路径无效"))
                .collect::<Result<Vec<_>, _>>()?;
            if paths
                .iter()
                .any(|p| !resources.iter().any(|r| r["path"] == *p))
            {
                return Err("只能检索已注册的知识库".into());
            }
            let ids = knowledge::prepare(root, &library, workspace, &paths).await?;
            let db = knowledge::database(root);
            let query = args["query"].as_str().ok_or("请输入检索词")?.to_string();
            tokio::task::spawn_blocking(move || {
                knowledge::search_detailed(&db, &ids, &query, 8)
                    .and_then(|r| serde_json::to_value(r).map_err(|e| e.to_string()))
            })
            .await
            .map_err(|e| e.to_string())?
        }
        "save" => {
            let path = args["path"].as_str();
            if path.is_some_and(|p| !resources.iter().any(|r| r["path"] == p)) {
                return Err("只能编辑已注册的知识库".into());
            }
            let sources: Vec<knowledge::Source> =
                serde_json::from_value(args["sources"].clone()).map_err(|e| e.to_string())?;
            let allowed = grants
                .0
                .lock()
                .map_err(|_| "授权状态不可用")?
                .get(&plugin_id)
                .cloned()
                .unwrap_or_default();
            for source in &sources {
                for p in &source.paths {
                    let target = std::fs::canonicalize(p).map_err(|e| e.to_string())?;
                    let old = resources
                        .iter()
                        .filter(|r| path.is_some_and(|p| r["path"] == p))
                        .filter_map(|r| r["content"].as_str())
                        .filter_map(|c| serde_json::from_str::<Value>(c).ok())
                        .any(|m| {
                            m["sources"].as_array().into_iter().flatten().any(|s| {
                                s["paths"]
                                    .as_array()
                                    .into_iter()
                                    .flatten()
                                    .any(|v| v.as_str() == Some(p))
                            })
                        });
                    if !old && !allowed.contains(&target) {
                        return Err("请通过文件选择器授权文档或目录".into());
                    }
                }
            }
            let result = knowledge::save(
                root,
                &library,
                path,
                args["name"].as_str().ok_or("请输入名称")?,
                sources,
                if path.is_some() {
                    Some(workspace)
                } else {
                    None
                },
            )
            .await?;
            Ok(serde_json::to_value(result).map_err(|e| e.to_string())?)
        }
        _ => Err("不支持的知识库接口".into()),
    }
}
