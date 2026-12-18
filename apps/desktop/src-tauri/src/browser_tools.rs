//! Connection-scoped loopback capability, bound only to the current live run.
use axum::{
    extract::State,
    http::{HeaderMap, StatusCode},
    routing::post,
    Json, Router,
};
use serde_json::{json, Value};
use std::{
    io::{BufRead, Read, Write},
    sync::Arc,
};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::{oneshot, RwLock};

#[derive(Clone)]
struct Bridge {
    app: AppHandle,
    token: String,
    run_id: Arc<RwLock<Option<String>>>,
}
pub struct Lease {
    run_id: Arc<RwLock<Option<String>>>,
    stop: Option<oneshot::Sender<()>>,
}
impl Lease {
    pub async fn bind(&self, run_id: Option<String>) {
        *self.run_id.write().await = run_id;
    }
}
impl Drop for Lease {
    fn drop(&mut self) {
        if let Some(stop) = self.stop.take() {
            let _ = stop.send(());
        }
    }
}
pub(crate) fn tools() -> Value {
    let mut items = json!([
     {"name":"browser_open","description":"在 Lumo 右侧工具浏览器打开实际网页或本地开发服务；随后调用 browser_snapshot 检查页面，不能只凭编译通过宣称页面验收通过。","inputSchema":{"type":"object","properties":{"url":{"type":"string"}},"required":["url"],"additionalProperties":false}},
     {"name":"browser_snapshot","description":"读取当前网页文字、表单状态、选项、可交互节点编号、视口、溢出和脚本错误。节点编号只在最近一次快照有效；视觉验收另用 browser_screenshot。","inputSchema":{"type":"object","properties":{},"additionalProperties":false},"annotations":{"readOnlyHint":true}},
     {"name":"browser_click","description":"点击最近页面快照中的节点。点击后重新读取快照确认结果。","inputSchema":{"type":"object","properties":{"id":{"type":"string"}},"required":["id"],"additionalProperties":false}},
     {"name":"browser_fill","description":"填写最近快照中的文本控件或可编辑正文。拒绝只读、禁用、密码和文件字段；下拉框建议用 browser_select。","inputSchema":{"type":"object","properties":{"id":{"type":"string"},"text":{"type":"string","maxLength":20000}},"required":["id","text"],"additionalProperties":false}},
     {"name":"browser_scroll","description":"滚动网页或指定节点的滚动容器；pixels纵向、horizontalPixels横向，负值向上/左。","inputSchema":{"type":"object","properties":{"id":{"type":"string"},"pixels":{"type":"number"},"horizontalPixels":{"type":"number"}},"required":["pixels"],"additionalProperties":false}},
     {"name":"browser_hover","description":"向最近快照节点发送DOM悬停事件，用于网页的悬停菜单。合成事件不能模拟系统鼠标或CSS :hover；不生效时如实说明。","inputSchema":{"type":"object","properties":{"id":{"type":"string"}},"required":["id"],"additionalProperties":false}},
     {"name":"browser_press","description":"向节点或当前焦点发送按键，可用于Enter提交、Tab焦点和方向键控件。事件为合成事件，不是系统快捷键；文本输入使用browser_fill。","inputSchema":{"type":"object","properties":{"id":{"type":"string"},"key":{"type":"string","enum":["Enter","Escape","Tab","ArrowUp","ArrowDown","ArrowLeft","ArrowRight","Home","End","Backspace","Delete"]}},"required":["key"],"additionalProperties":false}},
     {"name":"browser_select","description":"按快照列出的option值选择原生单选或多选下拉框，values必须来自该控件的选项。","inputSchema":{"type":"object","properties":{"id":{"type":"string"},"values":{"type":"array","minItems":1,"maxItems":100,"items":{"type":"string","maxLength":2000}}},"required":["id","values"],"additionalProperties":false}},
     {"name":"browser_navigate","description":"在当前任务的工具浏览器后退、前进或刷新；随后用browser_wait/browser_snapshot确认导航结果。","inputSchema":{"type":"object","properties":{"action":{"type":"string","enum":["back","forward","reload"]}},"required":["action"],"additionalProperties":false}},
     {"name":"browser_wait","description":"等待网页就绪，或出现指定文字/URL片段（最多10秒），成功返回最新页面快照；超时明确报错。","inputSchema":{"type":"object","properties":{"text":{"type":"string","maxLength":2000},"url":{"type":"string","maxLength":4000},"timeoutMs":{"type":"integer","minimum":100,"maximum":10000}},"additionalProperties":false},"annotations":{"readOnlyHint":true}},
     {"name":"browser_screenshot","description":"读取当前任务实际网页的PNG截图用于视觉验收。当前仅macOS支持；不支持时会明确报错。","inputSchema":{"type":"object","properties":{},"additionalProperties":false},"annotations":{"readOnlyHint":true}}
    ]);
    items
        .as_array_mut()
        .unwrap()
        .extend(crate::terminal_tools::tools());
    items.as_array_mut().unwrap().extend(crate::office_tools::tools());
    items.as_array_mut().unwrap().extend(crate::computer_tools::tools());
    items.as_array_mut().unwrap().extend(crate::device_tools::tools());
    items.as_array_mut().unwrap().extend(crate::host_team::context::tools());
    items.as_array_mut().unwrap().extend(crate::task_inbox::tools());
    items.as_array_mut().unwrap().extend(crate::schedule_tools::tools());
    items.as_array_mut().unwrap().extend(crate::management_tools::tools());
    items.as_array_mut().unwrap().extend(crate::resource_tools::tools());
    items.as_array_mut().unwrap().extend(crate::skills::online::tools());
    items
}
async fn handle(
    State(state): State<Arc<Bridge>>,
    headers: HeaderMap,
    Json(request): Json<Value>,
) -> Result<Json<Value>, StatusCode> {
    if headers.get("authorization").and_then(|v| v.to_str().ok())
        != Some(&format!("Bearer {}", state.token))
    {
        return Err(StatusCode::UNAUTHORIZED);
    }
    // Hold the binding through dispatch. A request from an old turn must never
    // acquire the next turn's permission or session when an idle CLI is reused.
    let binding = state.run_id.read().await;
    let run_id = binding.as_deref().ok_or(StatusCode::GONE)?;
    if !state
        .app
        .state::<crate::Hub>()
        .runs
        .lock()
        .await
        .get(run_id)
        .is_some_and(|run| !*run.done.borrow())
    {
        return Err(StatusCode::GONE);
    }
    let mut command = None;
    if matches!(
        request["method"].as_str(),
        Some("resource_create" | "resource_update" | "resource_delete" | "resource_import" | "resource_save_knowledge" | "role_create" | "role_update" | "role_delete" | "workflow_create" | "workflow_update" | "workflow_delete" | "task_inbox_update" | "schedule_create" | "schedule_update" | "schedule_delete" | "device_dispatch" | "device_stop" | "terminal_start" | "terminal_write" | "office_create" | "computer_activate" | "computer_click" | "computer_fill" | "computer_key" | "computer_batch" | "skills_install")
    ) {
        if request["callId"].is_null() {
            return Ok(Json(json!({"error":"工具写操作缺少请求标识"})));
        }
        let hub = state.app.state::<crate::Hub>();
        let session = hub
            .runs
            .lock()
            .await
            .get(run_id)
            .map(|p| p.request.session_id.clone())
            .ok_or(StatusCode::GONE)?;
        let id = format!(
            "tool-{}",
            crate::host_store::fingerprint(&json!({"run":run_id,"id":request["callId"]}))
        );
        let store = hub.host.clone();
        let next = id.clone();
        let value = json!({"method":request["method"],"args":request["args"]});
        let claim = tauri::async_runtime::spawn_blocking(move || {
            let claimed = store.claim(&next, &session, "host.tool.operation", &value)?;
            if matches!(claimed, crate::host_store::Claim::New(_)) {
                store.transition(&next, "running", &Value::Null)?;
            }
            Ok::<_, String>(claimed)
        })
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
        .map_err(|_| StatusCode::CONFLICT)?;
        if let crate::host_store::Claim::Existing(receipt) = claim {
            return Ok(Json(if receipt.status == "succeeded" {
                json!({"result":receipt.result})
            } else {
                json!({"error":format!("此工具操作已受理（{}），不会重复执行",receipt.status)})
            }));
        }
        command = Some(id);
    }
    let result = dispatch(&state.app, run_id, &request["method"], &request["args"]).await;
    if let Some(id) = command {
        let store = state.app.state::<crate::Hub>().host.clone();
        let status = if result.is_ok() {
            "succeeded"
        } else {
            "failed"
        };
        let value = result
            .as_ref()
            .cloned()
            .unwrap_or(json!({"error":"工具操作失败或未获授权"}));
        tauri::async_runtime::spawn_blocking(move || store.transition(&id, status, &value))
            .await
            .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
            .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    }
    Ok(Json(match result {
        Ok(v) => json!({"result":v}),
        Err(e) => json!({"error":e}),
    }))
}
async fn dispatch(
    app: &AppHandle,
    session_run: &str,
    method: &Value,
    args: &Value,
) -> Result<Value, String> {
    let name = method.as_str().unwrap_or("");
    if crate::management_tools::tools().iter().any(|t| t["name"]==name) {
        return crate::management_tools::dispatch(app,session_run,name,args).await;
    }
    if name.starts_with("resource_") {return crate::resource_tools::dispatch(app,session_run,name,args).await;}
    if name.starts_with("skills_") {
        let run = app.state::<crate::Hub>().runs.lock().await.get(session_run).cloned().ok_or("任务已结束")?;
        return crate::skills::online::dispatch(app, run, name, args).await;
    }
    if name.starts_with("schedule_") { return crate::schedule_tools::dispatch(app,session_run,name,args).await; }
    if name == "task_inbox_propose" { return crate::task_inbox::propose_from_run(app,session_run,args).await; }
    if name.starts_with("browser_") {
        let specs = tools();
        let spec = specs.as_array().unwrap().iter().find(|tool| tool["name"] == name)
            .ok_or("未知浏览器工具")?;
        crate::plugin_tools::validate_input(&spec["inputSchema"], args, 0)?;
    }
    if name.starts_with("team_context_") {
        let hub = app.state::<crate::Hub>();
        let session = hub.runs.lock().await.get(session_run).map(|r|r.request.session_id.clone()).ok_or("任务已结束")?;
        let store = hub.host.clone();
        let run = session_run.to_owned(); let name = name.to_owned(); let args = args.clone();
        return tauri::async_runtime::spawn_blocking(move || crate::host_team::context::dispatch(&store, &session, &run, &name, &args)).await.map_err(|e|e.to_string())?;
    }
    if name.starts_with("device_") {
        let run = app.state::<crate::Hub>().runs.lock().await.get(session_run).cloned().ok_or("任务已结束")?;
        if matches!(name, "device_dispatch" | "device_stop") {
            run.authorize_host_operation("调度协作电脑", json!({"method":name,"args":args})).await?;
        }
        return crate::device_tools::dispatch(app, &run.request.session_id, &run.request.run_id, name, args).await;
    }
    if name.starts_with("terminal_") || name.starts_with("office_") || name.starts_with("computer_") {
        let run = app
            .state::<crate::Hub>()
            .runs
            .lock()
            .await
            .get(session_run)
            .cloned()
            .ok_or("任务已结束")?;
        return if name.starts_with("office_") { crate::office_tools::dispatch(app, run, args).await }
        else if name.starts_with("computer_") { crate::computer_tools::dispatch(app, run, name, args).await }
        else { crate::terminal_tools::dispatch(app, run, name, args).await };
    }
    match name {
        "browser_open" => {
            let url = args["url"].as_str().ok_or("请输入网页地址")?.to_owned();
            crate::browser::validate_url(&url)?;
            let run = app
                .state::<crate::Hub>()
                .runs
                .lock()
                .await
                .get(session_run)
                .cloned()
                .ok_or("任务已结束")?;
            let _ = app.emit_to(
                "main",
                "browser-agent-open",
                json!({"url":url,"sessionId":run.request.session_id,"tabId":session_run}),
            );
            // The React host opens and lays out the child webview. Wait for it, without blocking UI.
            tokio::time::timeout(std::time::Duration::from_secs(15), async {
                loop {
                    if crate::browser::browser_agent_open_ready(session_run, &url) {
                        if let Ok(snapshot) = crate::browser::tool_action(app, session_run, "snapshot", &json!({})).await {
                            return Ok(json!({"opened":true,"requestedUrl":url,"url":snapshot["url"],"next":"调用 browser_snapshot 验证实际加载内容"}));
                        }
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(100)).await;
                }
            }).await.map_err(|_| "工具浏览器未能在15秒内完成加载，请读取页面确认当前状态")?
        }
        name if [
            "browser_snapshot",
            "browser_click",
            "browser_fill",
            "browser_scroll",
            "browser_hover",
            "browser_press",
            "browser_select",
        ]
        .contains(&name) =>
        {
            let action = name.trim_start_matches("browser_");
            crate::browser::tool_action(app, session_run, action, args).await
        }
        "browser_navigate" => {
            let action = args["action"].as_str().ok_or("请输入导航动作")?;
            crate::browser::browser_action(app.clone(), action.into(), Some(session_run.into()))?;
            Ok(json!({"accepted":true,"action":action,"next":"使用browser_wait等待页面，再读取快照确认结果"}))
        }
        "browser_wait" => {
            let timeout = std::time::Duration::from_millis(args["timeoutMs"].as_u64().unwrap_or(5000).clamp(100, 10000));
            tokio::time::timeout(timeout, async {
                loop {
                    match crate::browser::tool_action(app, session_run, "wait", args).await {
                        Ok(value) if value["ready"] == true => {
                            return crate::browser::tool_action(app, session_run, "snapshot", &json!({})).await;
                        }
                        Ok(_) => {}
                        Err(error) if error == "页面仍在加载" => {}
                        Err(error) => return Err(error),
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(100)).await;
                }
            }).await.map_err(|_| "等待网页条件超时，请读取最新页面检查加载结果")?
        }
        "browser_screenshot" => {
            let view = app.get_webview(&crate::browser::label(Some(session_run))?)
                .ok_or("请先使用browser_open打开网页")?;
            let source = crate::plugin_surface::snapshot_webview(view, Some(960.)).await?
                .ok_or("当前平台暂不支持网页截图")?;
            let data = source.strip_prefix("data:image/png;base64,").ok_or("网页截图格式无效")?;
            Ok(json!({"image":{"mimeType":"image/png","data":data}}))
        }
        _ => Err("未知浏览器工具".into()),
    }
}
pub async fn attach(
    app: AppHandle,
    run_id: String,
    servers: &mut Vec<Value>,
) -> Result<Lease, String> {
    if servers.iter().any(|s| s["name"] == "lumo_browser") {
        return Err("lumo_browser 为内置浏览器服务名称".into());
    }
    let listener = tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))
        .await
        .map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let token = uuid::Uuid::new_v4().to_string();
    let run_id = Arc::new(RwLock::new(Some(run_id)));
    let state = Arc::new(Bridge {
        app,
        run_id: run_id.clone(),
        token: token.clone(),
    });
    let (stop, stopped) = oneshot::channel();
    let router = Router::new().route("/rpc", post(handle)).with_state(state);
    tauri::async_runtime::spawn(async move {
        let _ = axum::serve(listener, router)
            .with_graceful_shutdown(async {
                let _ = stopped.await;
            })
            .await;
    });
    servers.push(json!({"name":"lumo_browser","command":std::env::current_exe().map_err(|e|e.to_string())?,"args":["--browser-mcp",format!("http://127.0.0.1:{port}/rpc")],"env":{"LUMO_BROWSER_CAPABILITY":token}}));
    Ok(Lease {
        run_id,
        stop: Some(stop),
    })
}
pub(crate) fn tool_result(mut value: Value) -> Value {
    if let Some(image) = value.as_object_mut().and_then(|v| v.remove("image")) {
        if image["mimeType"] == "image/png" && image["data"].is_string() {
            return json!({"content":[{"type":"text","text":value.to_string()},{"type":"image","mimeType":"image/png","data":image["data"]}]});
        }
    }
    json!({"content":[{"type":"text","text":value.to_string()}]})
}
pub fn serve_cli() -> bool {
    let args = std::env::args().collect::<Vec<_>>();
    if args.get(1).map(String::as_str) != Some("--browser-mcp") {
        return false;
    }
    let Some(endpoint) = args.get(2) else {
        return true;
    };
    let token = std::env::var("LUMO_BROWSER_CAPABILITY").unwrap_or_default();
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("browser runtime");
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(600))
        .no_proxy()
        .build()
        .unwrap();
    let mut input = std::io::stdin().lock();
    let mut output = std::io::stdout().lock();
    loop {
        let mut line = String::new();
        if (&mut input)
            .take(1024 * 1024 + 1)
            .read_line(&mut line)
            .unwrap_or(0)
            == 0
            || line.len() > 1024 * 1024
        {
            break;
        }
        let Ok(req) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        let Some(id) = req.get("id") else { continue };
        let result = match req["method"].as_str().unwrap_or("") {
            "initialize" => {
                json!({"protocolVersion":req["params"]["protocolVersion"].as_str().filter(|v|["2024-11-05","2025-03-26","2025-06-18"].contains(v)).unwrap_or("2024-11-05"),"capabilities":{"tools":{}},"serverInfo":{"name":"lumo-browser","version":"1.0.0"}})
            }
            "ping" => json!({}),
            "tools/list" => json!({"tools":tools()}),
            "tools/call" => {
                let call=runtime.block_on(async{client.post(endpoint).bearer_auth(&token).json(&json!({"method":req["params"]["name"],"args":req["params"]["arguments"],"callId":req["id"]})).send().await?.error_for_status()?.json::<Value>().await});
                match call {
                    Ok(v) if v.get("error").is_none() => {
                        tool_result(v["result"].clone())
                    }
                    Ok(v) => json!({"isError":true,"content":[{"type":"text","text":v["error"]}]}),
                    Err(_) => {
                        json!({"isError":true,"content":[{"type":"text","text":"浏览器连接不可用或任务已结束"}]})
                    }
                }
            }
            _ => {
                let response = json!({"jsonrpc":"2.0","id":id,"error":{"code":-32601,"message":"Method not found"}});
                let _ = writeln!(output, "{response}");
                let _ = output.flush();
                continue;
            }
        };
        let response = json!({"jsonrpc":"2.0","id":id,"result":result});
        if writeln!(output, "{response}")
            .and_then(|_| output.flush())
            .is_err()
        {
            break;
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn browser_capabilities_have_bounded_inputs_and_explicit_read_permissions() {
        let specs = tools();
        let spec = |name: &str| specs.as_array().unwrap().iter().find(|item| item["name"] == name).unwrap();
        for name in ["browser_open", "browser_snapshot", "browser_click", "browser_fill", "browser_scroll", "browser_hover", "browser_press", "browser_select", "browser_navigate", "browser_wait", "browser_screenshot"] {
            assert_eq!(spec(name)["inputSchema"]["additionalProperties"], false);
            assert_eq!(spec(name)["annotations"]["readOnlyHint"] == true,
                matches!(name, "browser_snapshot" | "browser_wait" | "browser_screenshot"));
        }
        let validate = |name: &str, args: Value| crate::plugin_tools::validate_input(&spec(name)["inputSchema"], &args, 0);
        assert!(validate("browser_press", json!({"key":"Enter","id":"1"})).is_ok());
        assert!(validate("browser_press", json!({"key":"arbitrary script"})).is_err());
        assert!(validate("browser_select", json!({"id":"1","values":["a","b"]})).is_ok());
        assert!(validate("browser_select", json!({"id":"1","values":[]})).is_err());
        assert!(validate("browser_wait", json!({"text":"Ready","timeoutMs":1000})).is_ok());
        assert!(validate("browser_wait", json!({"timeoutMs":10001})).is_err());
        assert!(validate("browser_navigate", json!({"action":"reload"})).is_ok());
        assert!(validate("browser_navigate", json!({"action":"javascript:alert(1)"})).is_err());
    }

    #[test]
    fn browser_screenshots_use_the_image_transport() {
        let result = tool_result(json!({"url":"https://example.com", "image":{"mimeType":"image/png","data":"fixture"}}));
        assert_eq!(result["content"][1], json!({"type":"image","mimeType":"image/png","data":"fixture"}));
        assert!(!result["content"][0]["text"].as_str().unwrap().contains("fixture"));
    }
}
