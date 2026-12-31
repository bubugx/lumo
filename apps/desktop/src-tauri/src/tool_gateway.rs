//! One policy and execution boundary for Agent and plugin tool consumers.
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashMap},
    path::{Path, PathBuf},
    sync::{Arc, Mutex, OnceLock},
};
use tauri::{AppHandle, Manager};

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Lineage {
    pub session_id: String,
    pub run_id: Option<String>,
    pub trace_id: String,
    pub parent_id: Option<String>,
    pub path: Vec<String>,
    pub plugins: Vec<String>,
    pub read_only: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub background_process: Option<String>,
}
#[derive(Clone)]
pub(crate) struct Context {
    pub app: AppHandle,
    pub caller: String,
    pub lineage: Lineage,
}
impl Context {
    pub(crate) fn root(&self) -> Result<PathBuf, String> {
        self.app
            .state::<crate::Hub>()
            .file
            .parent()
            .map(Path::to_owned)
            .ok_or("应用目录不可用".into())
    }
    pub(crate) async fn snapshot(&self) -> Result<Value, String> {
        self.locked_snapshot(crate::host_snapshot::load_compact).await
    }
    async fn locked_snapshot(
        &self,
        load: fn(&Path, &crate::host_store::HostStore) -> Result<Value, String>,
    ) -> Result<Value, String> {
        let hub = self.app.state::<crate::Hub>();
        let file = hub.file.clone();
        let host = hub.host.clone();
        let _lock = hub.save_lock.lock().await;
        tauri::async_runtime::spawn_blocking(move || load(&file, &host))
            .await
            .map_err(|e| e.to_string())?
    }
    async fn permission_snapshot(&self) -> Result<Value, String> {
        #[cfg(unix)]
        {
            let hub = self.app.state::<crate::Hub>();
            let file = hub.file.clone();
            let host = hub.host.clone();
            if let Some(data) = tauri::async_runtime::spawn_blocking(move || {
                crate::host_snapshot::current_tool_permissions(&file, &host)
            })
            .await
            .map_err(|e| e.to_string())?
            {
                return Ok(data);
            }
        }
        self.locked_snapshot(crate::host_snapshot::load_tool_permissions).await
    }
    fn graph(&self, root: &Path, args: &Value) -> Result<Value, String> {
        let session = &self.lineage.session_id;
        let caller = (session.is_empty() && self.lineage.background_process.is_some())
            .then_some(self.caller.as_str());
        graph(root, session, args, caller)
    }
    async fn authorize_tool(&self, write: bool) -> Result<(), String> {
        permissions(&self.permission_snapshot().await?, &self.lineage, write)
    }
    pub(crate) async fn run(&self) -> Result<Arc<crate::engine::Process>, String> {
        let hub = self.app.state::<crate::Hub>();
        let run = hub
            .runs
            .lock()
            .await
            .get(
                self.lineage
                    .run_id
                    .as_deref()
                    .ok_or("此工具需要正在执行的 Agent 会话")?,
            )
            .cloned()
            .ok_or("来源执行已结束")?;
        if run.request.session_id != self.lineage.session_id
            || *run.done.borrow()
            || *run.cancel.borrow()
        {
            return Err("来源执行已结束或不属于当前会话".into());
        }
        Ok(run)
    }
}
pub(crate) fn session<'a>(data: &'a Value, id: &str) -> Result<&'a Value, String> {
    data["sessions"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|s| s["id"] == id && !s["archivedAt"].is_number())
        .ok_or("来源会话不存在或已归档".into())
}
fn read_only(spec: &Value) -> bool {
    spec["annotations"]["readOnlyHint"] == true && spec["annotations"]["destructiveHint"] != true
}
fn permissions(data: &Value, lineage: &Lineage, write: bool) -> Result<(), String> {
    if let Some(release) = &lineage.background_process {
        let owner = lineage.plugins.first().ok_or("后台进程缺少插件身份")?;
        crate::plugin_background::authorize_origin(data, owner, release)?;
    }
    if lineage.background_process.is_none() || !lineage.session_id.is_empty() {
        session(data, &lineage.session_id)?;
    }
    if write && lineage.read_only {
        return Err("只读调用链不能调用写工具".into());
    }
    for id in &lineage.plugins {
        let p = data["plugins"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|p| p["id"] == *id && p["enabled"] == true)
            .ok_or("调用链中的插件已停用")?;
        let ps = p["manifest"]["permissions"]
            .as_array()
            .ok_or("插件权限无效")?;
        if !ps
            .iter()
            .any(|p| p == "tools.call" || (!write && p == "tools.read"))
        {
            return Err(format!(
                "插件 {id} 缺少 {} 权限",
                if write { "tools.call" } else { "tools.read" }
            ));
        }
    }
    Ok(())
}
fn descend(
    lineage: &Lineage,
    module: &str,
    name: &str,
    call_id: &str,
    read_only: bool,
) -> Result<Lineage, String> {
    let target = format!("{module}/{name}");
    if lineage.path.len() >= 8 || lineage.path.contains(&target) {
        return Err("工具调用形成循环或超过 8 层".into());
    }
    let mut next = lineage.clone();
    next.parent_id = Some(call_id.into());
    next.path.push(target);
    next.read_only |= read_only;
    Ok(next)
}
fn sources(root: &Path, session: &str) -> Vec<Value> {
    vec![
        json!({"args":["--browser-mcp","in-process"]}),
        json!({"args":["--plugin-mcp",root,session]}),
    ]
}
pub(crate) async fn agent_call(
    app: &AppHandle,
    run_id: &str,
    args: &Value,
    id: &Value,
) -> Result<Value, String> {
    let run = app
        .state::<crate::Hub>()
        .runs
        .lock()
        .await
        .get(run_id)
        .cloned()
        .ok_or("任务已结束")?;
    let context = Context {
        app: app.clone(),
        caller: format!("agent:{}", run.request.agent.id),
        lineage: Lineage {
            session_id: run.request.session_id.clone(),
            run_id: Some(run_id.into()),
            trace_id: uuid::Uuid::new_v4().to_string(),
            ..Default::default()
        },
    };
    context.run().await?;
    // Sources come from this run's own injected catalog, never caller arguments.
    let catalog = run
        .request
        .mcp_servers
        .iter()
        .find(|s| s["name"] == "lumo_tools")
        .and_then(|s| s["env"]["LUMO_TOOL_SOURCES"].as_str())
        .and_then(|s| serde_json::from_str(s).ok())
        .unwrap_or_else(|| {
            sources(
                &context.root().unwrap_or_default(),
                &context.lineage.session_id,
            )
        });
    let mut gateway = crate::tool_catalog::Gateway::local(context, catalog);
    let module = args["module"].as_str().ok_or("缺少 module")?;
    let tool = args["tool"].as_str().ok_or("缺少 tool")?;
    gateway
        .loaded
        .entry(module.into())
        .or_default()
        .insert(tool.into());
    let response = gateway
        .rpc(
            &json!({"id":id,"method":"tools/call","params":{"name":"tools_call","arguments":args}}),
        )
        .await
        .ok_or("网关没有返回回执")?;
    Ok(response["result"].clone())
}

pub(crate) async fn agent_raw_call(
    app: &AppHandle,
    run_id: &str,
    name: &str,
    args: &Value,
    id: &Value,
) -> Result<Value, String> {
    let run = app
        .state::<crate::Hub>()
        .runs
        .lock()
        .await
        .get(run_id)
        .cloned()
        .ok_or("任务已结束")?;
    let context = Context {
        app: app.clone(),
        caller: format!("agent:{}", run.request.agent.id),
        lineage: Lineage {
            session_id: run.request.session_id.clone(),
            run_id: Some(run_id.into()),
            ..Default::default()
        },
    };
    let catalog = crate::tool_catalog::Gateway::local(
        context.clone(),
        sources(&context.root()?, &context.lineage.session_id),
    );
    let module = catalog.tool_module(name)?;
    let result = agent_call(
        app,
        run_id,
        &json!({"module":module,"tool":name,"arguments":args}),
        id,
    )
    .await?;
    raw_result(&result)
}

pub(crate) fn raw_result(result: &Value) -> Result<Value, String> {
    if result["isError"] == true {
        return Err(result["content"][0]["text"]
            .as_str()
            .unwrap_or("工具调用失败")
            .into());
    }
    let mut value: Value = serde_json::from_str(
        result["content"][0]["text"]
            .as_str()
            .ok_or("工具回执无效")?,
    )
    .map_err(|_| "工具回执无效")?;
    if let Some(image) = result["content"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|b| b["type"] == "image")
    {
        value["image"] = json!({"mimeType":image["mimeType"],"data":image["data"]});
    }
    Ok(value)
}

pub(crate) fn tools() -> Vec<Value> {
    vec![
        json!({"name":"gateway_graph","description":"分页查询当前会话的工具调用图谱，返回调用方、提供方、traceId、parentId、状态和耗时，不包含参数或结果正文。","inputSchema":{"type":"object","properties":{"traceId":{"type":"string","maxLength":160},"offset":{"type":"integer","minimum":0,"maximum":100000},"limit":{"type":"integer","minimum":1,"maximum":100}},"additionalProperties":false},"annotations":{"readOnlyHint":true,"destructiveHint":false}}),
    ]
}

pub(crate) fn execute<'a>(
    context: &'a Context,
    module: &'a str,
    spec: &'a Value,
    args: &'a Value,
    id: &'a Value,
    source: &'a Value,
) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<Value, String>> + Send + 'a>> {
    Box::pin(async move {
        let name = spec["name"].as_str().ok_or("工具没有名称")?;
        let tool_result = |value| crate::task_inbox::concierge::links::tool_result(name, value);
        let write = !read_only(spec);
        if write && id.is_null() {
            return Err("工具写操作缺少请求标识".into());
        }
        context.authorize_tool(write).await?;
        if matches!(name, "session_search" | "task_inbox_summary") {
            for plugin_id in &context.lineage.plugins {
                crate::plugin_api::authorize(&context.app.state::<crate::Hub>(), plugin_id, "session.read")?;
            }
        }
        if context.lineage.run_id.is_some() {
            context.run().await?;
        }
        descend(&context.lineage, module, name, "", !write)?;
        crate::plugin_tools::validate_input(&spec["inputSchema"], args, 0)?;
        let root = context.root()?;
        crate::task_inbox::concierge::runtime::before_tool(
            &context.app.state::<crate::Hub>().host, context.lineage.run_id.as_deref(), name,
        )?;
        // Schedule creation also exposes a stable idempotency key to its callers.
        let stable = write && ((name == "schedule_create" && args["requestId"].is_string())
            || (args["commandId"].is_string()
                && (crate::personal_tools::handles(module)
                    || matches!(name, "task_inbox_defaults_save" | "task_inbox_update"))));
        let receipt_run = if stable { None } else { context.lineage.run_id.as_deref() };
        let call_id = format!(
            "gateway-{}",
            crate::host_store::fingerprint(
                &json!({"caller":context.caller,"session":context.lineage.session_id,"run":receipt_run,"parent":context.lineage.parent_id,"module":module,"tool":name,"id":args.get("commandId").or_else(||args.get("requestId")).unwrap_or(id)})
            )
        );
        let provider = module
            .strip_prefix("plugin:")
            .map(|p| format!("plugin:{p}"))
            .unwrap_or_else(|| "client".into());
        let request = json!({"module":module,"tool":name,"arguments":args});
        // The inbox owns and redacts its receipts when the underlying task is deleted.
        let cache_result = write && !(name == "task_inbox_update" && args["action"] != "delete");
        let prior = begin(
            &root, &call_id, &context.caller, &context.lineage, &provider,
            module, name, &request, write,
        );
        match prior {
            Ok(Some(prior)) => return Ok(prior),
            Err(error) if write => {
                let store = &context.app.state::<crate::Hub>().host;
                if let Some(saved) = crate::personal_tools::receipt(store, &call_id, &request)? {
                    let result = Ok(tool_result(saved));
                    finish(&root, &call_id, &result, cache_result)?;
                    return result;
                }
                return Err(error);
            }
            Err(error) => return Err(error),
            Ok(None) => {}
        }
        let mut next = context.clone();
        next.lineage = descend(&context.lineage, module, name, &call_id, !write)?;
        let result=async {
        if write && (module.starts_with("plugin:") || name.starts_with("resource_") || name=="task_inbox_propose") && context.lineage.run_id.is_some() {
            context.run().await?.authorize_host_operation("通过统一网关调用工具",json!({"caller":context.caller,"module":module,"tool":name,"arguments":args})).await?;
        }
        context.authorize_tool(write).await?;
        if context.lineage.run_id.is_some() {context.run().await?;}
        if module=="gateway" {return Ok(crate::browser_tools::tool_result(context.graph(&root,args)?));}
        if crate::personal_tools::handles(module) {
            let value = crate::personal_tools::dispatch(&next,module,name,args,write).await?;
            return Ok(tool_result(value));
        }
        if matches!(name,"task_inbox_defaults_get"|"task_inbox_defaults_save") {
            let value = crate::task_inbox::defaults::dispatch(&next,name,args).await?;
            return Ok(tool_result(value));
        }
        if name == "task_inbox_summary" {
            let value = crate::task_inbox::summary::dispatch(&next,args).await?;
            return Ok(crate::browser_tools::tool_result(value));
        }
        if module.starts_with("plugin:") {
            return crate::plugin_tools::invoke_gateway(&root,&context.lineage.session_id,name,args,&next.lineage).await;
        }
        if name.starts_with("resource_") {
            let value=crate::resource_tools::dispatch_context(&next,name,args).await?;
            return Ok(tool_result(value));
        }
        if name == "task_inbox_propose" {
            let value = crate::task_inbox::propose_from_context(&next, args).await?;
            return Ok(tool_result(value));
        }
        if matches!(name, "session_send" | "session_assignment_get") {
            let run = context.run().await?;
            let value = crate::session_tools::assignment::dispatch(&next.app, &run, name, args).await?;
            return Ok(crate::browser_tools::tool_result(value));
        }
        if name=="session_search" {
            let value=crate::session_tools::search::dispatch(&next,args).await?;
            return Ok(tool_result(value));
        }
        if module == "team_collaboration" {
            let value = crate::team_collaboration::tools::dispatch(&next,name,args).await?;
            return Ok(tool_result(value));
        }
        if crate::management_tools::handles_native(name) {
            let value = crate::management_tools::dispatch_context(&next,name,args,write).await?;
            return Ok(tool_result(value));
        }
        if context.lineage.run_id.is_none() {
            if module=="a2a" {
                let value = crate::schedule_tools::request_session(&next.app,&next.lineage.session_id,name,args.clone()).await?;
                return Ok(crate::browser_tools::tool_result(value));
            }
            return Err("此工具需要有效的 Agent 执行上下文，插件后台调用会自动继承来源执行".into());
        }
        match source["args"][0].as_str().unwrap_or("") {
            "--memory-mcp"|"--knowledge-mcp"=>{
                let req=json!({"id":id,"method":"tools/call","params":{"name":name,"arguments":args}});let a=&source["args"];
                let reply=if a[0]=="--memory-mcp" {crate::memory::rpc(&req,Path::new(a[1].as_str().ok_or("记忆范围无效")?),a[2].as_str().unwrap_or(""),a[3].as_str().unwrap_or(""))}
                else {crate::knowledge::rpc(&req,Path::new(a[1].as_str().ok_or("知识范围无效")?),&serde_json::from_str::<Vec<String>>(a[2].as_str().unwrap_or("[]")).map_err(|_|"知识范围无效")?)};
                Ok(reply.ok_or("工具没有回执")?["result"].clone())
            }
            _=>{let value=crate::browser_tools::dispatch(&next.app,next.lineage.run_id.as_deref().unwrap(),&json!(name),args).await?;Ok(tool_result(value))}
        }
    }.await;
        let result = result.and_then(|value| crate::task_inbox::concierge::runtime::bound_output(
            &context.app.state::<crate::Hub>().host, context.lineage.run_id.as_deref(), &call_id, value,
        ));
        finish(&root, &call_id, &result, cache_result)?;
        if result.is_ok() {
            if context.lineage.run_id.is_some() {
                context.run().await?;
            }
            context.authorize_tool(write).await?;
        }
        result
    })
}

fn db(root: &Path) -> Result<rusqlite::Connection, String> {
    let db = crate::client_storage::open(root)?;
    db.execute_batch("CREATE TABLE IF NOT EXISTS tool_gateway_calls(id TEXT PRIMARY KEY, session TEXT NOT NULL, trace TEXT NOT NULL, parent TEXT, caller TEXT NOT NULL, provider TEXT NOT NULL, module TEXT NOT NULL, tool TEXT NOT NULL, hash TEXT NOT NULL, state TEXT NOT NULL, started INTEGER NOT NULL, finished INTEGER, result TEXT); CREATE INDEX IF NOT EXISTS tool_gateway_session ON tool_gateway_calls(session,started);").map_err(|e|e.to_string())?;
    Ok(db)
}

pub(crate) fn retained_schedule_creations(
    db: &rusqlite::Connection,
    session: &str,
) -> Result<BTreeMap<String, i64>, String> {
    let has_gateway: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='tool_gateway_calls')",
            [],
            |row| row.get(0),
        )
        .map_err(|e| e.to_string())?;
    if !has_gateway {
        return Ok(BTreeMap::new());
    }
    // Start from the session's gateway calls before looking up the committed events.
    let mut query = db
        .prepare(
            "SELECT json_extract(delta.value,'$.id'), json_extract(delta.value,'$.value.createdAt')
             FROM tool_gateway_calls call
             CROSS JOIN host_events event ON event.command_id=call.id AND event.session_id=call.session
             JOIN json_each(event.data,'$.mutation.changes') delta
             WHERE call.session=?1 AND call.caller LIKE 'agent:%' AND call.module='schedules'
               AND call.tool='schedule_create' AND event.kind='session.changed'
               AND json_extract(delta.value,'$.collection')='schedules'
               AND json_type(delta.value,'$.id')='text'
               AND json_type(delta.value,'$.value.createdAt')='integer'
             ORDER BY event.sequence",
        )
        .map_err(|e| e.to_string())?;
    let rows = query
        .query_map([session], |row| Ok((row.get(0)?, row.get(1)?)))
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<_, _>>().map_err(|e| e.to_string())
}

fn begin(
    root: &Path,
    id: &str,
    caller: &str,
    lineage: &Lineage,
    provider: &str,
    module: &str,
    tool: &str,
    args: &Value,
    write: bool,
) -> Result<Option<Value>, String> {
    use rusqlite::{params, OptionalExtension};
    let mut db = db(root)?;
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    let hash = crate::host_store::fingerprint(args);
    let old: Option<(String, String, Option<String>)> = tx
        .query_row(
            "SELECT hash,state,result FROM tool_gateway_calls WHERE id=?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    if let Some((prior, state, result)) = old {
        if prior != hash {
            return Err("网关 commandId 已用于其他参数".into());
        }
        if write {
            return if state == "succeeded" {
                Ok(Some(
                    serde_json::from_str(&result.ok_or("写操作已完成，请查询资源核对")?)
                        .map_err(|e| e.to_string())?,
                ))
            } else {
                Err(format!(
                    "网关操作已受理（{state}），请查询原资源核对，不会重复执行"
                ))
            };
        }
        tx.execute("DELETE FROM tool_gateway_calls WHERE id=?1", [id])
            .map_err(|e| e.to_string())?;
    }
    tx.execute("DELETE FROM tool_gateway_calls WHERE id IN (SELECT id FROM tool_gateway_calls WHERE state!='running' AND started<?1 ORDER BY started LIMIT 100)",[crate::host_store::now().saturating_sub(30*86400000) as i64]).map_err(|e|e.to_string())?;
    tx.execute(
        "INSERT INTO tool_gateway_calls VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,'running',?10,NULL,NULL)",
        params![
            id,
            lineage.session_id,
            lineage.trace_id,
            lineage.parent_id,
            caller,
            provider,
            module,
            tool,
            hash,
            crate::host_store::now() as i64
        ],
    )
    .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(None)
}
fn finish(
    root: &Path,
    id: &str,
    result: &Result<Value, String>,
    cache_result: bool,
) -> Result<(), String> {
    let failed = result.as_ref().map_or(true, |v| v["isError"] == true);
    let receipt = if cache_result {
        result
            .as_ref()
            .ok()
            .map(Value::to_string)
            .filter(|v| v.len() <= 1024 * 1024)
    } else {
        None
    };
    db(root)?
        .execute(
            "UPDATE tool_gateway_calls SET state=?2,finished=?3,result=?4 WHERE id=?1",
            rusqlite::params![
                id,
                if failed { "failed" } else { "succeeded" },
                crate::host_store::now() as i64,
                receipt
            ],
        )
        .map_err(|e| e.to_string())?;
    Ok(())
}
fn graph(root: &Path, session: &str, args: &Value, caller: Option<&str>) -> Result<Value, String> {
    let db = db(root)?;
    let trace = args["traceId"].as_str().unwrap_or("");
    let offset = args["offset"].as_u64().unwrap_or(0);
    let limit = args["limit"].as_u64().unwrap_or(30).min(100);
    let total: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM tool_gateway_calls WHERE session=?1 AND (?2='' OR trace=?2) AND (?3 IS NULL OR caller=?3)",
            rusqlite::params![session, trace, caller],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    let mut q=db.prepare("SELECT id,trace,parent,caller,provider,module,tool,state,started,finished FROM tool_gateway_calls WHERE session=?1 AND (?2='' OR trace=?2) AND (?3 IS NULL OR caller=?3) ORDER BY started DESC,id LIMIT ?4 OFFSET ?5").map_err(|e|e.to_string())?;
    let rows=q.query_map(rusqlite::params![session,trace,caller,limit as i64,offset as i64],|r|{let start:i64=r.get(8)?;let end:Option<i64>=r.get(9)?;Ok(json!({"id":r.get::<_,String>(0)?,"traceId":r.get::<_,String>(1)?,"parentId":r.get::<_,Option<String>>(2)?,"caller":r.get::<_,String>(3)?,"provider":r.get::<_,String>(4)?,"module":r.get::<_,String>(5)?,"tool":r.get::<_,String>(6)?,"status":r.get::<_,String>(7)?,"startedAt":start,"durationMs":end.map(|end|end-start)}))}).map_err(|e|e.to_string())?;
    let items = rows
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    let mut nodes = std::collections::BTreeMap::new();
    let mut edges = Vec::new();
    for item in &items {
        let caller = item["caller"].as_str().unwrap_or("");
        let provider = item["provider"].as_str().unwrap_or("");
        let address = format!(
            "{}/{}",
            item["module"].as_str().unwrap_or(""),
            item["tool"].as_str().unwrap_or("")
        );
        nodes.insert(caller.to_owned(), json!({"id":caller,"kind":"consumer"}));
        nodes.insert(
            provider.to_owned(),
            json!({"id":provider,"kind":"provider"}),
        );
        nodes.insert(address.clone(), json!({"id":address,"kind":"tool"}));
        edges.push(json!({"from":caller,"to":address,"callId":item["id"],"parentId":item["parentId"],"traceId":item["traceId"],"status":item["status"]}));
        edges.push(json!({"from":address,"to":provider,"callId":item["id"],"kind":"providedBy"}));
    }
    Ok(
        json!({"items":items,"total":total,"nodes":nodes.into_values().collect::<Vec<_>>(),"edges":edges}),
    )
}

type Loaded = Arc<tokio::sync::Mutex<crate::tool_catalog::Gateway>>;
fn clients() -> &'static Mutex<HashMap<String, (u64, Loaded)>> {
    static CLIENTS: OnceLock<Mutex<HashMap<String, (u64, Loaded)>>> = OnceLock::new();
    CLIENTS.get_or_init(Default::default)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_schedule_activity_requires_a_committed_agent_creation_from_the_same_session() {
        let root = std::env::temp_dir().join(format!("lumo-schedule-source-{}", uuid::Uuid::new_v4()));
        let store = crate::host_store::HostStore::open(&root.join("host-runtime")).unwrap();
        let db = store.connection().unwrap();
        assert!(retained_schedule_creations(&db, "manager")
            .unwrap()
            .is_empty());
        for (id, session, tool, caller, committed) in [
            ("own-plan", "manager", "schedule_create", "agent:worker", true),
            ("edited-plan", "manager", "schedule_update", "agent:worker", true),
            ("other-plan", "other", "schedule_create", "agent:worker", true),
            ("plugin-plan", "manager", "schedule_create", "plugin:one", true),
            ("uncommitted-plan", "manager", "schedule_create", "agent:worker", false),
        ] {
            let lineage = Lineage {
                session_id: session.into(),
                ..Default::default()
            };
            begin(&root, id, caller, &lineage, "client", "schedules", tool, &json!({}), true)
                .unwrap();
            if !committed {
                continue;
            }
            db.execute(
                "INSERT INTO host_commands(command_id,session_id,kind,fingerprint,status,created_at,updated_at)
                 VALUES(?1,?2,'workspace.manage','qa','succeeded',101,101)",
                rusqlite::params![id, session],
            )
            .unwrap();
            let event = json!({"mutation":{"changes":[{
                "collection":"schedules","id":id,"value":{"id":id,"createdAt":100}
            }]}});
            db.execute(
                "INSERT INTO host_events(command_id,session_id,kind,data,at) VALUES(?1,?2,'session.changed',?3,101)",
                rusqlite::params![id, session, event.to_string()],
            )
            .unwrap();
        }
        assert_eq!(
            retained_schedule_creations(&db, "manager").unwrap(),
            BTreeMap::from([("own-plan".into(), 100)])
        );
        assert_eq!(
            retained_schedule_creations(&db, "other").unwrap(),
            BTreeMap::from([("other-plan".into(), 100)])
        );
        drop(db);
        drop(store);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn consumers_cannot_escalate_readonly_chains_or_use_revoked_plugins() {
        let data = json!({"sessions":[{"id":"s"}],"plugins":[
            {"id":"one","enabled":true,"manifest":{"permissions":["tools.read"]}},
            {"id":"two","enabled":true,"manifest":{"permissions":["tools.call"]}}
        ]});
        let mut lineage = Lineage {
            session_id: "s".into(),
            plugins: vec!["one".into(), "two".into()],
            ..Default::default()
        };
        assert!(permissions(&data, &lineage, false).is_ok());
        assert!(permissions(&data, &lineage, true).is_err());
        lineage.plugins.remove(0);
        assert!(permissions(&data, &lineage, true).is_ok());
        lineage.read_only = true;
        assert!(permissions(&data, &lineage, true).is_err());
        let mut revoked = data.clone();
        revoked["plugins"][1]["enabled"] = json!(false);
        assert!(permissions(&revoked, &lineage, false).is_err());
        assert!(permissions(
            &data,
            &Lineage {
                session_id: "other".into(),
                ..Default::default()
            },
            false
        )
        .is_err());
    }
    #[cfg(unix)]
    #[test]
    fn background_gateway_accepts_global_reads_and_rechecks_process_and_tool_grants() {
        let target = format!("{}-{}", std::env::consts::OS, std::env::consts::ARCH);
        let release = format!("releases/{}/process-0", uuid::Uuid::new_v4());
        let mut snapshot = json!({"plugins":[{
            "id":"worker",
            "enabled":true,
            "manifest":{"permissions":["process.background","tools.read"],"backgroundProcess":{target.as_str():&release}},
            "settings":{"allowBackgroundProcess":true}
        }]});
        let mut lineage = Lineage {
            plugins: vec!["worker".into()],
            background_process: Some(release.clone()),
            ..Default::default()
        };
        assert!(permissions(&snapshot, &lineage, false).is_ok());
        assert!(permissions(&snapshot, &lineage, true).unwrap_err().contains("tools.call"));
        lineage.session_id = "missing".into();
        assert!(permissions(&snapshot, &lineage, false).unwrap_err().contains("来源会话"));
        lineage.session_id.clear();
        snapshot["plugins"][0]["manifest"]["backgroundProcess"][target] = json!(
            format!("releases/{}/process-0", uuid::Uuid::new_v4())
        );
        assert!(permissions(&snapshot, &lineage, false).unwrap_err().contains("版本"));
        snapshot["plugins"][0]["settings"]["allowBackgroundProcess"] = json!(false);
        assert!(permissions(&snapshot, &lineage, false).unwrap_err().contains("允许后台进程"));
    }

    #[test]
    fn sessionless_graph_exposes_only_the_callers_history() {
        let root = std::env::temp_dir().join(format!("lumo-gateway-graph-{}", uuid::Uuid::new_v4()));
        for caller in ["plugin:one", "plugin:two"] {
            begin(
                &root, caller, caller, &Lineage::default(), "client", "projects",
                "project_list", &json!({}), false,
            ).unwrap();
        }
        let result = graph(&root, "", &json!({}), Some("plugin:one")).unwrap();
        assert_eq!(result["total"], 1);
        assert_eq!(result["items"][0]["caller"], "plugin:one");
        assert_eq!(graph(&root, "", &json!({}), Some("plugin:missing")).unwrap()["total"], 0);
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn call_chain_keeps_parent_and_trace_and_rejects_cycles_and_excessive_depth() {
        let first = Lineage {
            session_id: "s".into(),
            trace_id: "trace".into(),
            ..Default::default()
        };
        let second = descend(&first, "plugin:one", "one_tool", "parent", true).unwrap();
        let third = descend(&second, "resources", "resource_list", "child", false).unwrap();
        assert_eq!(third.trace_id, "trace");
        assert_eq!(third.parent_id.as_deref(), Some("child"));
        assert!(third.read_only);
        assert!(descend(&third, "plugin:one", "one_tool", "loop", false).is_err());
        let mut deep = first;
        for n in 0..8 {
            deep = descend(&deep, "plugin:one", &n.to_string(), "parent", false).unwrap();
        }
        assert!(descend(&deep, "resources", "resource_list", "next", false).is_err());
    }
    #[test]
    fn durable_gateway_writes_do_not_replay_and_graph_never_returns_payloads() {
        let root = std::env::temp_dir().join(format!("lumo-gateway-test-{}", uuid::Uuid::new_v4()));
        let lineage = Lineage {
            session_id: "s".into(),
            trace_id: "trace".into(),
            ..Default::default()
        };
        let args = json!({"secret":"private request"});
        assert!(begin(
            &root,
            "root",
            "plugin:one",
            &lineage,
            "plugin:two",
            "plugin:two",
            "sum",
            &args,
            true
        )
        .unwrap()
        .is_none());
        assert!(begin(
            &root,
            "root",
            "plugin:one",
            &lineage,
            "plugin:two",
            "plugin:two",
            "sum",
            &args,
            true
        )
        .is_err());
        let result = Ok(json!({"content":[{"type":"text","text":"private result"}]}));
        finish(&root, "root", &result, true).unwrap();
        assert_eq!(
            begin(
                &root,
                "root",
                "plugin:one",
                &lineage,
                "plugin:two",
                "plugin:two",
                "sum",
                &args,
                true
            )
            .unwrap(),
            result.ok()
        );
        assert!(begin(
            &root,
            "root",
            "plugin:one",
            &lineage,
            "plugin:two",
            "plugin:two",
            "sum",
            &json!({"secret":"changed"}),
            true
        )
        .is_err());
        let child = descend(&lineage, "plugin:two", "sum", "root", false).unwrap();
        begin(
            &root,
            "child",
            "plugin:two",
            &child,
            "client",
            "resources",
            "resource_list",
            &json!({}),
            false,
        )
        .unwrap();
        finish(&root, "child", &Err("private error".into()), false).unwrap();
        let graph = graph(&root, "s", &json!({"traceId":"trace"}), None).unwrap();
        assert_eq!(graph["total"], 2);
        assert!(!graph.to_string().contains("private"));
        assert!(graph["items"]
            .as_array()
            .unwrap()
            .iter()
            .any(|r| r["parentId"] == "root" && r["status"] == "failed"));
        assert_eq!(
            super::graph(&root, "other", &json!({}), None).unwrap()["total"],
            0
        );
        std::fs::remove_dir_all(root).unwrap();
    }
}
#[tauri::command]
pub(crate) async fn plugin_tool_gateway(
    view: tauri::Webview,
    app: AppHandle,
    plugin_id: String,
    session_id: String,
    method: String,
    args: Value,
    job: Option<Value>,
) -> Result<Value, String> {
    if view.label() != "main" {
        return Err("工具网关仅接受宿主认证的插件调用".into());
    }
    plugin_request(&app, &plugin_id, &session_id, &method, &args, job.as_ref(), None).await
}
pub(crate) async fn plugin_request(
    app: &AppHandle,
    plugin_id: &str,
    session_id: &str,
    method: &str,
    args: &Value,
    job: Option<&Value>,
    background_process: Option<&str>,
) -> Result<Value, String> {
    if ![
        "tools_search",
        "tools_load",
        "tools_read",
        "tools_call",
        "tools_graph",
    ]
    .contains(&method)
    {
        return Err("未知网关入口".into());
    }
    let root = app
        .state::<crate::Hub>()
        .file
        .parent()
        .ok_or("应用目录不可用")?
        .to_path_buf();
    let mut lineage = Lineage {
        session_id: session_id.into(),
        trace_id: uuid::Uuid::new_v4().to_string(),
        background_process: background_process.map(str::to_owned),
        ..Default::default()
    };
    if let Some(job) = job {
        crate::plugin_tool_runtime::runtime(&root, plugin_id, "authorize", job)?;
        if job["sessionId"] != session_id {
            return Err("后台工具不能切换来源会话".into());
        }
        if let Some(value) = job["request"].get("gateway") {
            lineage = serde_json::from_value(value.clone()).map_err(|_| "工具调用链无效")?;
        }
        lineage.read_only |= job["request"]["readOnly"] == true;
    }
    if lineage.session_id != session_id {
        return Err("工具调用链会话不匹配".into());
    }
    if !lineage.plugins.iter().any(|id| id == plugin_id) {
        lineage.plugins.push(plugin_id.into());
    }
    let context = Context {
        app: app.clone(),
        caller: format!("plugin:{plugin_id}"),
        lineage,
    };
    context
        .authorize_tool(context.lineage.background_process.is_some() && method == "tools_call")
        .await?;
    if context.lineage.run_id.is_some() {
        context.run().await?;
    }
    if method == "tools_graph" {
        crate::plugin_tools::validate_input(&tools()[0]["inputSchema"], args, 0)?;
        return context.graph(&root, args);
    }
    let key = format!(
        "{plugin_id}:{session_id}:{}",
        job.and_then(|j| j["commandId"].as_str()).unwrap_or(if background_process.is_some() { "process" } else { "panel" })
    );
    let catalog = if context.lineage.run_id.is_some() {
        let run = context.run().await?;
        run.request
            .mcp_servers
            .iter()
            .find(|s| s["name"] == "lumo_tools")
            .and_then(|s| s["env"]["LUMO_TOOL_SOURCES"].as_str())
            .and_then(|s| serde_json::from_str(s).ok())
            .unwrap_or_else(|| sources(&root, session_id))
    } else {
        sources(&root, session_id)
    };
    let client = {
        let mut clients = clients().lock().map_err(|_| "网关状态不可用")?;
        if !clients.contains_key(&key) && clients.len() >= 128 {
            let oldest = clients
                .iter()
                .filter(|(_, (_, v))| Arc::strong_count(v) == 1)
                .min_by_key(|(_, (at, _))| at)
                .map(|(k, _)| k.clone())
                .ok_or("网关客户端已满")?;
            clients.remove(&oldest);
        }
        let entry = clients.entry(key).or_insert_with(|| {
            (
                0,
                Arc::new(tokio::sync::Mutex::new(
                    crate::tool_catalog::Gateway::local(context.clone(), catalog.clone()),
                )),
            )
        });
        entry.0 = crate::host_store::now();
        entry.1.clone()
    };
    let mut gateway = client.lock().await;
    gateway.host = Some(context);
    gateway.sources = catalog;
    if matches!(method, "tools_call" | "tools_read")
        && args["commandId"]
            .as_str()
            .is_none_or(|s| s.is_empty() || s.len() > 160)
    {
        return Err("调用工具需要稳定的 commandId".into());
    }
    let mut input = args.clone();
    if let Some(object) = input.as_object_mut() {
        object.remove("commandId");
    }
    let response=gateway.rpc(&json!({"id":args["commandId"].as_str().unwrap_or("discovery"),"method":"tools/call","params":{"name":method,"arguments":input}})).await.ok_or("网关没有回执")?;
    Ok(response["result"].clone())
}

