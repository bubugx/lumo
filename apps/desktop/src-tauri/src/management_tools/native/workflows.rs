use super::*;
use std::{
    collections::{HashMap, HashSet},
    path::Path,
};
#[cfg(feature = "desktop")]
use tauri::{Emitter, Manager};

const PLUGIN: &str = "lumo.workflow-studio";
const COLLECTION: &str = "workflows";

pub(crate) fn definitions(root: &Path) -> Result<Vec<Value>, String> {
    let mut result = Vec::new();
    let mut offset = 0;
    loop {
        let page = crate::client_storage::records(
            root,
            PLUGIN,
            "list",
            &json!({
                "collection":COLLECTION,"includeValues":true,"offset":offset,"limit":100
            }),
        )?;
        let items = page["items"].as_array().ok_or("工作流记录返回无效")?;
        result.extend(
            items
                .iter()
                .filter(|item| item["key"].is_string() && item["value"]["id"] == item["key"])
                .map(|item| item["value"].clone()),
        );
        offset += items.len();
        if items.is_empty() || offset >= page["total"].as_u64().unwrap_or(0) as usize {
            return Ok(result);
        }
    }
}

fn text<'a>(value: &'a Value, key: &str, max: usize, required: bool) -> Result<&'a str, String> {
    value[key]
        .as_str()
        .filter(|s| {
            s.encode_utf16().count() <= max
                && (!required || !s.trim().is_empty())
                && !s.contains('\0')
        })
        .map(str::trim)
        .ok_or_else(|| format!("工作流字段 {key} 无效"))
}

fn reference<'a>(value: &'a Value, key: &str, required: bool) -> Result<&'a str, String> {
    let id = text(value, key, 100, required)?;
    if id
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
    {
        Ok(id)
    } else {
        Err(format!("工作流标识 {key} 无效"))
    }
}

fn targets<'a>(node: &'a Value, ports: &[&str]) -> Result<Vec<(&'a str, bool)>, String> {
    let mut result = vec![];
    if let Some(routes) = node.get("routes") {
        if !routes
            .as_object()
            .is_some_and(|o| o.keys().all(|key| ports.contains(&key.as_str())))
        {
            return Err("并发连线端口无效".into());
        }
    }
    for port in ports {
        if let Some(route) = node["routes"].get(*port) {
            let route = route
                .as_array()
                .filter(|route| (2..=40).contains(&route.len()))
                .ok_or("并发连线数量无效")?;
            let mut seen = HashSet::new();
            for target in route {
                let target = target
                    .as_str()
                    .filter(|target| !target.is_empty() && seen.insert(*target))
                    .ok_or("并发连线重复或无效")?;
                result.push((target, *port != "fail"));
            }
        } else {
            result.push((reference(node, port, false)?, *port != "fail"));
        }
    }
    Ok(result)
}

fn visit<'a>(
    id: &'a str,
    graph: &HashMap<&'a str, Vec<(&'a str, bool)>>,
    active: &mut HashSet<&'a str>,
    seen: &mut HashSet<&'a str>,
    parallel: bool,
) -> Result<(), String> {
    if active.contains(id) && parallel {
        return Err("包含并发出口的工作流不能存在循环".into());
    }
    if !seen.insert(id) {
        return Ok(());
    }
    active.insert(id);
    for (target, _) in &graph[id] {
        if !target.is_empty() {
            visit(target, graph, active, seen, parallel)?;
        }
    }
    active.remove(id);
    Ok(())
}

pub(crate) fn validate(definition: &Value, snapshot: &Value, session: &Value) -> Result<(), String> {
    let id = reference(definition, "id", true)?;
    text(definition, "name", 80, true)?;
    text(definition, "description", 300, false)?;
    let start = reference(definition, "start", true)?;
    if !definition["version"]
        .as_u64()
        .is_some_and(|v| (1..=4).contains(&v))
        || !definition["maxSteps"]
            .as_u64()
            .is_some_and(|v| (1..=100).contains(&v))
    {
        return Err("工作流版本或最大步数无效".into());
    }
    let nodes = definition["nodes"]
        .as_array()
        .filter(|nodes| (1..=40).contains(&nodes.len()))
        .ok_or("工作流需要 1–40 个节点")?;
    let resources = |owner: &Value, field: &str, kind: &str| -> Result<(), String> {
        let ids = owner[field]
            .as_array()
            .filter(|ids| ids.len() <= 50)
            .ok_or("工作流资源列表无效")?;
        for id in ids {
            let resource = record(snapshot, "resources", id)
                .filter(|r| r["kind"] == kind)
                .ok_or("工作流绑定的资源不可用")?;
            let project = record(snapshot, "workspaces", &session["workspaceId"]);
            // The renderer applies the same project or global resource boundary.
            if resource["scope"] == "project"
                && project.is_none_or(|p| resource["workspaceId"] != p["id"])
            {
                return Err("工作流引用超出当前项目资源范围".into());
            }
        }
        Ok(())
    };
    resources(definition, "knowledgeIds", "knowledge")?;
    let mut graph = HashMap::new();
    let mut variables = HashSet::new();
    let mut parallel = false;
    let mut finish = false;
    for node in nodes {
        let node_id = reference(node, "id", true)?;
        text(node, "name", 80, true)?;
        let kind = text(node, "kind", 10, true)?;
        if !matches!(
            kind,
            "task" | "role" | "workflow" | "tool" | "review" | "custom" | "ask"
        ) {
            return Err("工作流节点类型无效".into());
        }
        text(node, "prompt", 8000, kind != "workflow")?;
        if !["x", "y"].iter().all(|field| {
            node[*field]
                .as_i64()
                .is_some_and(|n| (-16000..=16000).contains(&n))
        }) {
            return Err("工作流节点坐标无效".into());
        }
        let role_id = text(node, "roleId", 250, kind == "role")?;
        let role = record(snapshot, "roles", &json!(role_id));
        if !role_id.is_empty() && role.is_none() {
            return Err("工作流绑定的角色不存在".into());
        }
        let agent_id = text(node, "agentId", 250, false)?;
        let agent = if agent_id.is_empty() {
            &role.unwrap_or(session)["agentId"]
        } else {
            &node["agentId"]
        };
        if !matches!(kind, "workflow" | "ask") && record(snapshot, "agents", agent).is_none() {
            return Err("工作流绑定的 Agent 不可用".into());
        }
        if !node["model"].is_null() && !matches!(kind, "workflow" | "ask") {
            text(&node["model"], "id", 250, true)?;
            if node["model"]["agentId"] != *agent || (agent_id.is_empty() && role.is_none()) {
                return Err("工作流配置的模型不属于节点执行器".into());
            }
        }
        if kind == "workflow" && reference(node, "childId", true)? == id {
            return Err("工作流不能引用自身".into());
        }
        for (field, kind) in [
            ("skillIds", "skill"),
            ("mcpIds", "mcp"),
            ("knowledgeIds", "knowledge"),
        ] {
            resources(node, field, kind)?;
        }
        if kind == "tool" {
            let tool = &node["tool"];
            let server = text(tool, "server", 120, true)?;
            text(tool, "name", 160, true)?;
            let id = text(tool, "resourceId", 250, true)?;
            resources(&json!({"mcpIds":[id]}), "mcpIds", "mcp")?;
            let config =
                record(snapshot, "resources", &json!(id)).ok_or("工作流 MCP 配置不存在")?;
            let config: Value = serde_json::from_str(config["content"].as_str().unwrap_or(""))
                .map_err(|_| "工作流 MCP 配置无法读取")?;
            if config["mcpServers"].get(server).is_none() {
                return Err("MCP 服务不在选定配置内".into());
            }
        }
        if let Some(key) = node.get("outputKey").filter(|key| !key.is_null()) {
            let key = reference(&json!({"key":key}), "key", false)?.to_owned();
            if !key.is_empty() && !variables.insert(key) {
                return Err("节点输出变量名重复".into());
            }
        }
        if node.get("shareKey").is_some() {
            reference(node, "shareKey", false)?;
        }
        parallel |= node["routes"].as_object().is_some_and(|r| !r.is_empty());
        let links = match if kind == "ask" {
            text(node, "askMode", 10, true)?
        } else {
            ""
        } {
            "choice" | "multiple" => {
                let choices = node["choices"]
                    .as_array()
                    .filter(|items| (2..=4).contains(&items.len()))
                    .ok_or("工作流选项需为 2–4 个")?;
                let mut ids = HashSet::new();
                let mut labels = HashSet::new();
                let mut links = vec![];
                for choice in choices {
                    if !ids.insert(reference(choice, "id", true)?)
                        || !labels.insert(text(choice, "label", 40, true)?)
                    {
                        return Err("工作流选项重复".into());
                    }
                    if node["askMode"] == "choice" {
                        links.push((reference(choice, "next", false)?, true));
                    }
                }
                if node["askMode"] == "multiple" {
                    targets(node, &["next"])?
                } else {
                    links
                }
            }
            "confirm" => targets(node, &["pass", "fail"])?,
            "text" => targets(node, &["next"])?,
            "" if kind == "review" => targets(node, &["pass", "fail"])?,
            "" => targets(node, &["next"])?,
            _ => return Err("工作流询问方式无效".into()),
        };
        finish |= links
            .iter()
            .any(|(target, ends)| target.is_empty() && *ends);
        if graph.insert(node_id, links).is_some() {
            return Err("工作流节点标识重复".into());
        }
    }
    if !graph.contains_key(start)
        || !finish
        || graph
            .values()
            .flatten()
            .any(|(target, _)| !target.is_empty() && !graph.contains_key(target))
    {
        return Err("工作流入口、结束出口或目标节点无效".into());
    }
    let mut seen = HashSet::new();
    visit(start, &graph, &mut HashSet::new(), &mut seen, parallel)?;
    if seen.len() != graph.len() {
        return Err("工作流存在入口无法到达的节点".into());
    }
    Ok(())
}

pub(crate) fn child_library<'a>(
    definitions: &'a [Value],
    workflow: &'a Value,
    ancestors: &mut Vec<&'a str>,
    visits: &mut usize,
) -> Result<(), String> {
    let id = reference(workflow, "id", true)?;
    if ancestors.contains(&id) || ancestors.len() >= 8 || *visits >= 400 {
        return Err("子工作流引用存在循环或超过嵌套范围".into());
    }
    *visits += 1;
    ancestors.push(id);
    for node in entries(workflow, "nodes").filter(|n| n["kind"] == "workflow") {
        let child = definitions
            .iter()
            .find(|w| w["id"] == node["childId"])
            .ok_or("子工作流不存在")?;
        child_library(definitions, child, ancestors, visits)?;
    }
    ancestors.pop();
    Ok(())
}

/// Check the graph inside the same transaction for writes from either entry point.
pub(crate) fn validate_committed_graph(
    db: &rusqlite::Connection,
    action: &str,
    args: &Value,
) -> Result<(), String> {
    use rusqlite::params;
    let mut query = db
        .prepare("SELECT value FROM plugin_records WHERE plugin=?1 AND collection=?2")
        .map_err(|e| e.to_string())?;
    let definitions = query
        .query_map(params![PLUGIN, COLLECTION], |row| row.get::<_, String>(0))
        .map_err(|e| e.to_string())?
        .map(|row| {
            let raw = row.map_err(|e| e.to_string())?;
            serde_json::from_str::<Value>(&raw).map_err(|e| e.to_string())
        })
        .collect::<Result<Vec<_>, _>>()?;
    let operations = if action == "batch" {
        args["operations"]
            .as_array()
            .map(Vec::as_slice)
            .unwrap_or_default()
    } else {
        std::slice::from_ref(args)
    };
    for op in operations
        .iter()
        .filter(|op| op["collection"] == COLLECTION)
    {
        let id = required(op, "key")?;
        if let Some(workflow) = definitions.iter().find(|w| w["id"] == id) {
            child_library(&definitions, workflow, &mut vec![], &mut 0)?;
        } else if definitions
            .iter()
            .any(|w| entries(w, "nodes").any(|n| n["childId"] == id))
        {
            return Err("仍有父工作流引用此定义".into());
        }
    }
    Ok(())
}

fn change(
    root: &Path,
    snapshot: &Value,
    session: &Value,
    method: &str,
    args: &Value,
    command: &str,
) -> Result<Value, String> {
    let id = match method {
        "workflow_create" => reference(&args["definition"], "id", true)?,
        _ => reference(args, "id", true)?,
    };
    let previous = crate::client_storage::records(
        root,
        PLUGIN,
        "get",
        &json!({"collection":COLLECTION,"key":id}),
    )?;
    if method == "workflow_create" {
        if !previous.is_null() {
            return Err("工作流 ID 已存在，请查询原定义".into());
        }
    } else {
        if previous.is_null() {
            return Err("工作流不存在".into());
        }
        check_revision(&previous, args)?;
    }
    let mut input = json!({"collection":COLLECTION,"key":id,"expectedValue":previous});
    let (action, result) = if method == "workflow_delete" {
        ("delete", json!({"deleted":true}))
    } else {
        let definition = &args["definition"];
        if reference(definition, "id", true)? != id {
            return Err("更新不能改变工作流 ID".into());
        }
        validate(definition, snapshot, session)?;
        input["value"] = definition.clone();
        (
            "set",
            json!({"definition":definition,"revision":host_store::fingerprint(definition)}),
        )
    };
    let request = json!({"module":"workflows","tool":method,"arguments":args});
    crate::client_storage::records_checked(root, PLUGIN, action, &input, |db| {
        validate_committed_graph(db, action, &input)?;
        crate::personal_tools::record_receipt(
            db,
            required(session, "id")?,
            command,
            &request,
            &result,
        )
    })?;
    Ok(result)
}

#[cfg(feature = "desktop")]
pub(super) async fn dispatch(
    context: &Context,
    method: &str,
    args: &Value,
) -> Result<Value, String> {
    let root = context.root()?;
    let app = context.app.clone();
    let next = app.clone();
    let source = context.lineage.session_id.clone();
    let command = context.lineage.parent_id.clone();
    let method = method.to_owned();
    let input = args.clone();
    let write = !matches!(method.as_str(), "workflow_list" | "workflow_get");
    let lock = app.state::<crate::Hub>().save_lock.clone().lock_owned().await;
    let result = tauri::async_runtime::spawn_blocking(move || {
        let _lock = lock;
        let hub = next.state::<crate::Hub>();
        let snapshot = crate::host_snapshot::load_compact(&hub.file, &hub.host)?;
        execute(
            &root,
            &hub.host,
            &snapshot,
            &source,
            command.as_deref(),
            &method,
            &input,
        )
    })
    .await
    .map_err(|e| e.to_string())??;
    if write {
        let _ = app.emit("lumo:workflows-changed", ());
    }
    Ok(result)
}

pub(crate) fn execute(
    root: &Path,
    _store: &crate::host_store::HostStore,
    snapshot: &Value,
    source: &str,
    command: Option<&str>,
    method: &str,
    args: &Value,
) -> Result<Value, String> {
    let plugin = record(snapshot, "plugins", &json!(PLUGIN))
        .filter(|p| p["enabled"] == true)
        .ok_or("请先安装并启用工作流插件")?;
    #[cfg(not(feature = "desktop"))]
    if !crate::server_plugins::enabled(plugin) {
        return Err("工作流 Server 后端未启用".into());
    }
    if !entries(&plugin["manifest"], "permissions").any(|p| p == "storage") {
        return Err("工作流插件缺少存储权限".into());
    }
    match method {
        "workflow_list" => {
            let mut items = definitions(root)?;
            items.sort_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));
            Ok(page_of(
                items.into_iter().map(|item| {
                    json!({
                        "id":item["id"],"name":item["name"],"description":item["description"]
                    })
                }),
                args,
            ))
        }
        "workflow_get" => {
            let id = reference(args, "id", true)?;
            let value = crate::client_storage::records(
                root,
                PLUGIN,
                "get",
                &json!({"collection":COLLECTION,"key":id}),
            )?;
            if value["id"] != id {
                return Err("工作流不存在".into());
            }
            Ok(json!({"revision":host_store::fingerprint(&value),"definition":value}))
        }
        _ => {
            let session = record(snapshot, "sessions", &json!(source)).ok_or("来源会话不存在")?;
            let command = command.ok_or("缺少工作流工具请求标识")?;
            let request = json!({"module":"workflows","tool":method,"arguments":args});
            if let Some(receipt) = crate::personal_tools::receipt(_store, command, &request)? {
                return Ok(receipt);
            }
            change(root, snapshot, session, method, args, command)
        }
    }
}
