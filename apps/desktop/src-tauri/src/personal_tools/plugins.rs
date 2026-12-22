use super::*;
use crate::host_sessions::{Change, Collection};

pub(super) fn tools() -> Vec<Value> {
    vec![
        spec("plugin_list", "查询本机插件、已安装版本、启用状态和声明权限。", page(), &[], true),
        spec("plugin_marketplace_list", "查询插件商店发布版本和权限清单，供安装或升级前核对。", json!({
            "query":{"type":"string","maxLength":120},"offset":page()["offset"],"limit":page()["limit"]
        }), &[], true),
        spec("plugin_set_enabled", "使用最新 revision 启用或停用已安装插件。启用前展示插件的权限。", json!({"id":id(),"commandId":id(),"revision":id(),"enabled":{"type":"boolean"}}), &["id","commandId","revision","enabled"], false),
        spec("plugin_install", "从插件商店或指定本地目录安装、升级指定版本。用户确认来源、版本与权限后保存，安装后可单独启用。", json!({"id":id(),"commandId":id(),"version":{"type":"string","minLength":1,"maxLength":120},"directory":{"type":"string","maxLength":4000}}), &["id","commandId","version"], false),
    ]
}

fn view(plugin: &Value) -> Value {
    let mut result = json!({
        "id":plugin["id"],"name":plugin["manifest"]["name"],"version":plugin["manifest"]["version"],
        "description":plugin["manifest"]["description"],"permissions":plugin["manifest"]["permissions"],
        "enabled":plugin["enabled"]
    });
    result["revision"] = json!(host_store::fingerprint(&json!([
        &plugin["manifest"],
        &plugin["enabled"]
    ])));
    result
}

pub(super) async fn dispatch(context: &Context, tool: &str, args: &Value) -> Result<Value, String> {
    let snapshot = context.snapshot().await?;
    let server = crate::remote::configured_service().to_owned();
    match tool {
        "plugin_list" => Ok(page_of(entries(&snapshot, "plugins").map(view), args)),
        "plugin_marketplace_list" => {
            let catalog = crate::marketplace::marketplace_catalog(server).await?;
            let query = args["query"].as_str().unwrap_or("").to_lowercase();
            Ok(page_of(entries(&catalog,"plugins").filter(|release|
                format!("{} {}",release["id"],release["manifest"]["name"]).to_lowercase().contains(&query))
                .map(|release| json!({"id":release["id"],"version":release["version"],
                    "name":release["manifest"]["name"],"permissions":release["manifest"]["permissions"]})),args))
        }
        "plugin_set_enabled" => {
            let plugin = record(&snapshot, "plugins", &args["id"]).ok_or("插件未安装")?;
            let previous = view(plugin);
            if previous["revision"] != args["revision"] {
                return Err("插件已更新，请重新读取".into());
            }
            let run = context.run().await?;
            run.authorize_host_confirmation(
                "确认插件启停",
                json!({"plugin":previous,"enabled":args["enabled"]}),
            )
            .await?;
            context.run().await?;
            let input = args.clone();
            edit(context, "plugins", tool, args, move |_, snapshot| {
                let current = record(snapshot, "plugins", &input["id"]).ok_or("插件未安装")?;
                if view(current)["revision"] != input["revision"] {
                    return Err("插件已更新，请重新读取".into());
                }
                let mut plugin = current.clone();
                plugin["enabled"] = input["enabled"].clone();
                Ok((
                    Edit::Change(Change {
                        collection: Collection::Plugins,
                        id: required(&input, "id")?.into(),
                        value: plugin.clone(),
                    }),
                    view(&plugin),
                ))
            })
            .await
        }
        "plugin_install" => {
            let id = required(args, "id")?;
            crate::client_storage::valid_plugin(id)?;
            let version = required(args, "version")?;
            let run = context.run().await?;
            let mut plugin = if let Some(directory) = args["directory"].as_str() {
                let path = std::path::Path::new(directory);
                if !path.is_absolute() {
                    return Err("插件目录需要绝对路径".into());
                }
                let directory = dunce::canonicalize(path).map_err(|_| "插件目录不可用")?;
                let file = directory.to_str().ok_or("插件目录格式无效")?.to_owned();
                let mut plugin = tauri::async_runtime::spawn_blocking(move || {
                    crate::storage::load_plugin(&file)
                })
                .await
                .map_err(|e| e.to_string())??;
                if plugin["id"] != id || plugin["manifest"]["version"] != version {
                    return Err("本地插件 ID 或版本与请求不一致".into());
                }
                run.authorize_host_confirmation("确认安装本地插件",json!({
                    "id":id,"version":version,"source":directory,"permissions":plugin["manifest"]["permissions"]
                })).await?;
                context.run().await?;
                let root = context.root()?;
                tauri::async_runtime::spawn_blocking(move || {
                    crate::storage::persist_plugin(&root, &mut plugin)?;
                    Ok::<_, String>(plugin)
                })
                .await
                .map_err(|e| e.to_string())??
            } else {
                let catalog = crate::marketplace::marketplace_catalog(server.clone()).await?;
                let release = record(&catalog, "plugins", &args["id"])
                    .filter(|r| r["version"] == version)
                    .ok_or("指定版本未出现在当前插件商店，请重新查询")?;
                let manifest = release["manifest"].clone();
                run.authorize_host_confirmation("确认安装商店插件",json!({
                    "id":id,"version":version,"source":server,"permissions":manifest["permissions"]
                })).await?;
                context.run().await?;
                let task = format!(
                    "plugin-install-{}",
                    host_store::fingerprint(&json!([
                        context.caller,
                        context.lineage.session_id,
                        args["commandId"]
                    ]))
                );
                crate::marketplace::marketplace_install(
                    context.app.state::<Hub>(),
                    server,
                    id.into(),
                    Some(task),
                    version.into(),
                    manifest,
                )
                .await?
            };
            plugin["enabled"] = json!(false);
            let file = context.app.state::<Hub>().file.clone();
            let id = id.to_owned();
            edit(context, "plugins", tool, args, move |_, snapshot| {
                if let Some(previous) = record(snapshot, "plugins", &json!(id)) {
                    for field in ["grants", "consents", "settings", "authorization"] {
                        if let Some(value) = previous.get(field) {
                            plugin[field] = value.clone();
                        }
                    }
                    // An upgrade with preexisting grants may retain enablement only
                    // when every requested permission was already present.
                    plugin["enabled"] = json!(
                        previous["enabled"] == true
                            && entries(&plugin["manifest"], "permissions")
                                .all(|permission| entries(&previous["manifest"], "permissions")
                                    .any(|old| old == permission))
                    );
                }
                let mut compact = json!({"plugins":[plugin]});
                crate::storage::defer_managed_plugin_assets(&file, &mut compact);
                let value = compact["plugins"][0].take();
                let result = view(&value);
                Ok((
                    Edit::Change(Change {
                        collection: Collection::Plugins,
                        id,
                        value,
                    }),
                    result,
                ))
            })
            .await
        }
        _ => Err("未知插件管理操作".into()),
    }
}
