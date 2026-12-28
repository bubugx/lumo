//! Standalone access to native plugin handlers and the concierge event inbox.
use crate::{deployment, host_snapshot, host_store::HostStore, plugin_git, requirements};
use crate::{
    server_remote::workbench::read,
    task_inbox::concierge::plugin_push,
    worker_host::{Host, Services},
};
use serde_json::{json, Value};
use std::path::Path;

pub(crate) fn enabled(plugin: &Value) -> bool {
    plugin["enabled"] == true && plugin["serverBackendEnabled"] == true
}

fn has_permission(plugin: &Value, permission: &str) -> bool {
    plugin["manifest"]["permissions"]
        .as_array()
        .is_some_and(|permissions| permissions.iter().any(|value| value == permission))
}

fn backend<'a>(plugin: &str, method: &'a str) -> Option<(&'a str, &'static str, bool)> {
    let (namespace, action) = method.split_once('.')?;
    let (permission, read_only) = match (plugin, namespace) {
        (plugin_git::PLUGIN, "git") if plugin_git::AGENT_ACTIONS.contains(&action) => (
            if action == "write" {
                "git.write"
            } else {
                "git.read"
            },
            action != "write",
        ),
        ("lumo.requirements", "requirements")
            if matches!(
                action,
                "list"
                    | "get"
                    | "bound"
                    | "create"
                    | "edit"
                    | "comment"
                    | "resolve"
                    | "status"
                    | "bind"
                    | "archive"
            ) =>
        {
            (
                requirements::permission(action),
                requirements::READ_ACTIONS.contains(&action),
            )
        }
        ("lumo.deploy", "deploy")
            if matches!(
                action,
                "catalog"
                    | "context"
                    | "inspect"
                    | "exec"
                    | "service"
                    | "transfer"
                    | "job"
                    | "history"
                    | "cancel"
                    | "cluster"
            ) =>
        {
            (
                deployment::permission(action),
                deployment::READ_ACTIONS.contains(&action),
            )
        }
        _ => return None,
    };
    Some((action, permission, read_only))
}

pub(crate) fn snapshot(root: &Path) -> Result<Value, String> {
    let store = HostStore::open(&root.join("host-runtime"))?;
    let mut data = host_snapshot::load_compact(&root.join("workspace.json"), &store)?;
    if let Some(plugins) = data["plugins"].as_array_mut() {
        plugins.retain(enabled);
    }
    Ok(data)
}

struct Tool<'a> {
    plugin: &'a str,
    method: &'a str,
    name: String,
    schema: Value,
}

fn tools<'a>(snapshot: &'a Value, session: &str) -> Vec<Tool<'a>> {
    let mut out = Vec::new();
    for plugin in snapshot["plugins"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|plugin| enabled(plugin))
    {
        if !has_permission(plugin, "agent.tools") {
            continue;
        }
        let Some(id) = plugin["id"].as_str() else {
            continue;
        };
        if crate::client_storage::valid_plugin(id).is_err() {
            continue;
        }
        for tool in plugin["manifest"]["contributes"]["tools"]
            .as_array()
            .into_iter()
            .flatten()
            .take(16)
        {
            let Some(method) = tool["method"].as_str() else {
                continue;
            };
            let Some((action, permission, read_only)) = backend(id, method) else {
                continue;
            };
            let Some(name) = tool["name"].as_str().filter(|name| {
                !name.is_empty()
                    && name.len() <= 48
                    && name
                        .bytes()
                        .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
            }) else {
                continue;
            };
            if !has_permission(plugin, permission) || tool["inputSchema"]["type"] != "object" {
                continue;
            }
            if id == plugin_git::PLUGIN {
                let (read, write) = plugin_git::agent_availability(snapshot, session);
                if !(if action == "write" { write } else { read }) {
                    continue;
                }
            }
            let name = format!("{}_{name}", id.replace(['.', '-'], "_"));
            out.push(Tool {
                plugin: id,
                method,
                name: name.clone(),
                schema: json!({
                    "name":name,"description":tool["description"],"inputSchema":tool["inputSchema"],
                    "annotations":{"readOnlyHint":read_only,"destructiveHint":!read_only}
                }),
            });
        }
    }
    out
}

pub(crate) fn catalog(root: &Path, session: &str) -> Result<Vec<(String, Vec<Value>)>, String> {
    let data = snapshot(root)?;
    let mut modules = std::collections::BTreeMap::<String, Vec<Value>>::new();
    for tool in tools(&data, session) {
        modules
            .entry(format!("plugin:{}", tool.plugin))
            .or_default()
            .push(tool.schema);
    }
    Ok(modules.into_iter().collect())
}

pub(crate) async fn agent(
    app: &Host,
    run: &std::sync::Arc<crate::engine::Process>,
    call: &Value,
    call_id: &Value,
) -> Result<Value, String> {
    let name = call["tool"].as_str().ok_or("缺少插件工具名称")?;
    let args = &call["arguments"];
    let path = app.workspace_file();
    let root = path.parent().ok_or("应用目录不可用")?;
    let session = &run.request.session_id;
    let lookup = |data: &Value| {
        let module = call["module"].as_str().unwrap_or("");
        tools(data, session)
            .into_iter()
            .find(|tool| tool.name == name && module.strip_prefix("plugin:") == Some(tool.plugin))
            .map(|tool| (tool.plugin.to_owned(), tool.method.to_owned(), tool.schema))
            .ok_or("插件工具未启用或授权已撤销")
    };
    let (_, _, schema) = lookup(&snapshot(root)?)?;
    crate::tool_input::validate_input(&schema["inputSchema"], args, 0)?;
    if schema["annotations"]["readOnlyHint"] != true {
        if call_id.is_null() {
            return Err("插件写操作缺少请求标识".into());
        }
        run.authorize_host_operation("运行插件工具", json!({"tool":name,"arguments":args}))
            .await?;
    }
    if *run.done.borrow() || *run.cancel.borrow() {
        return Err("任务已结束".into());
    }
    let data = snapshot(root)?;
    let (plugin, method, latest) = lookup(&data)?;
    if latest != schema {
        return Err("插件工具已更新，请重新加载".into());
    }
    let source = crate::server_remote::workbench::lookup(&data, session)?;
    if source["archivedAt"].is_number() {
        return Err("来源会话已归档".into());
    }
    let action = method.split_once('.').ok_or("工具方法无效")?.1;
    if plugin == plugin_git::PLUGIN {
        return plugin_git::agent(root, &data, session, action, args).await;
    }
    let (root, session, action, args) = (
        root.to_owned(),
        session.clone(),
        action.to_owned(),
        args.clone(),
    );
    let identity = run.request.agent.id.clone();
    tokio::task::spawn_blocking(move || {
        if plugin == "lumo.deploy" {
            return deployment::execute(&root, &plugin, &action, &args, &session, true);
        }
        let role = args["role"].as_str().unwrap_or("");
        requirements::execute(
            &root,
            &plugin,
            &action,
            &args,
            &session,
            json!({"source":"agent","name":identity,"role":role,"sessionId":session}),
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

fn public(plugin: &Value) -> Value {
    json!({"id":plugin["id"],"name":plugin["manifest"]["name"],
        "enabled":enabled(plugin),"permissions":plugin["manifest"]["permissions"]})
}

fn validate_manifest(manifest: &Value) -> Result<&str, String> {
    let id = manifest["id"].as_str().ok_or("插件需要 id")?;
    crate::client_storage::valid_plugin(id)?;
    let contract = crate::plugin_contract::contract();
    if manifest["apiVersion"].as_u64() != Some(contract.api_version)
        || manifest["name"]
            .as_str()
            .is_none_or(|name| name.trim().is_empty() || name.len() > 200)
    {
        return Err("插件名称或接口版本无效".into());
    }
    let permissions = manifest["permissions"]
        .as_array()
        .ok_or("插件权限格式无效")?;
    if permissions.iter().any(|value| {
        !value
            .as_str()
            .is_some_and(|permission| contract.permissions.iter().any(|known| known == permission))
    }) {
        return Err("插件声明了未知权限".into());
    }
    for tool in manifest["contributes"]["tools"]
        .as_array()
        .into_iter()
        .flatten()
    {
        if backend(id, tool["method"].as_str().unwrap_or("")).is_some()
            && (tool["inputSchema"]["type"] != "object"
                || tool["inputSchema"].to_string().len() > 16_000)
        {
            return Err("原生插件工具需要有大小限制的对象参数".into());
        }
    }
    if !(id == "lumo.workflow-studio" && permissions.contains(&json!("storage")))
        && !permissions.contains(&json!("concierge.push"))
        && !manifest["contributes"]["tools"]
            .as_array()
            .into_iter()
            .flatten()
            .any(|tool| {
                backend(id, tool["method"].as_str().unwrap_or(""))
                    .is_some_and(|(_, required, _)| permissions.contains(&json!(required)))
            })
    {
        return Err("插件没有可在 Server 上注册的后端能力".into());
    }
    Ok(id)
}

pub(crate) async fn local(app: &Host, method: &str, args: Value) -> Result<Value, String> {
    if method == "push" {
        let id = args["id"].as_str().ok_or("缺少插件 ID")?;
        let request =
            serde_json::from_value(args["request"].clone()).map_err(|_| "插件事件格式无效")?;
        return Ok(json!(
            plugin_push::push_server(app, id.to_owned(), request).await?
        ));
    }
    let method = method.to_owned();
    let result = read(app, move |file, store| {
        let mut snapshot = host_snapshot::load_compact(file, store)?;
        if method == "list" {
            return Ok(json!({"allowPluginWake":snapshot["lumoSettings"]["allowPluginWake"]==true,
                "plugins":snapshot["plugins"].as_array().into_iter().flatten().map(public).collect::<Vec<_>>()}));
        }
        if method == "wake" {
            let allow = args["enabled"].as_bool().ok_or("缺少后台唤醒设置")?;
            if !snapshot["lumoSettings"].is_object() {
                snapshot["lumoSettings"] = json!({});
            }
            snapshot["lumoSettings"]["allowPluginWake"] = json!(allow);
            host_snapshot::save(file, store, &mut snapshot)?;
            return Ok(json!({"allowPluginWake":allow}));
        }
        let id = if method == "import" { validate_manifest(&args)? } else {
            args["id"].as_str().ok_or("缺少插件 ID")?
        };
        let plugins = snapshot["plugins"].as_array_mut().ok_or("插件列表不可用")?;
        let existing = plugins.iter_mut().find(|plugin| plugin["id"] == id);
        let result = match (method.as_str(), existing) {
            ("import", Some(plugin)) if plugin["manifest"] == args => return Ok(public(plugin)),
            ("import", Some(plugin)) => {
                plugin["manifest"] = args;
                plugin["serverBackendEnabled"] = json!(false);
                public(plugin)
            }
            ("import", None) => {
                let plugin = json!({"id":id,"manifest":args,"enabled":false,"serverBackendEnabled":false});
                let result = public(&plugin);
                plugins.push(plugin);
                result
            }
            ("enable" | "disable", Some(plugin)) => {
                let enable = method == "enable";
                if enable { validate_manifest(&plugin["manifest"])?; }
                plugin["enabled"] = json!(enable);
                plugin["serverBackendEnabled"] = json!(enable);
                public(plugin)
            }
            ("deploy", Some(plugin)) if id == "lumo.deploy" && enabled(plugin) => {
                let request = &args["request"];
                let action = request["action"].as_str().ok_or("缺少部署操作")?;
                if !matches!(action, "catalog" | "server_save" | "server_delete" | "fingerprint"
                    | "environment_save" | "environment_delete" | "bind" | "context") {
                    return Err("此命令仅用于配置部署环境".into());
                }
                if !has_permission(plugin, deployment::permission(action)) {
                    return Err("插件未获得该部署权限".into());
                }
                return deployment::execute(file.parent().ok_or("应用目录不可用")?, id, action,
                    &request["args"], request["sessionId"].as_str().unwrap_or(""), false);
            }
            _ => return Err("插件不存在或操作无效".into()),
        };
        host_snapshot::save(file, store, &mut snapshot)?;
        Ok(result)
    }).await?;
    app.publish(vec![]);
    Ok(result)
}
