//! Live-run schedule tools reuse the desktop's validated scheduler and durable
//! save path. Stable request IDs make an uncertain response safe to reconcile.
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    sync::{Mutex, OnceLock},
};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::oneshot;
type Reply = oneshot::Sender<Result<Value, String>>;
fn pending() -> &'static Mutex<HashMap<String, Reply>> {
    static PENDING: OnceLock<Mutex<HashMap<String, Reply>>> = OnceLock::new();
    PENDING.get_or_init(Default::default)
}
pub fn tools() -> Vec<Value> {
    let exclusions = json!({"type":"array","maxItems":20,"description":"命中任一规则跳过自动执行，不补跑。时间使用执行电脑的本地时区。daily/weekly 的 start/end 为 HH:mm，相同表示全天，结束早于开始表示跨午夜且按开始日归属星期；range 为本地 YYYY-MM-DDTHH:mm，含开始不含结束；once 的 at 为本地 YYYY-MM-DDTHH:mm，排除这一分钟。","items":{"type":"object","properties":{"kind":{"type":"string","enum":["daily","weekly","range","once"]},"start":{"type":"string","maxLength":16},"end":{"type":"string","maxLength":16},"at":{"type":"string","maxLength":16},"weekdays":{"type":"array","minItems":1,"maxItems":7,"items":{"type":"integer","minimum":0,"maximum":6}}},"required":["kind"],"additionalProperties":false}});
    vec![
        json!({"name":"schedule_list","description":"分页列出本机定时任务摘要、ID、下次执行时间与启用状态；指令和 revision 用 schedule_get 按需读取。创建前查询避免重复；创建回执不确定时用相同 requestId 核对，不换 ID 重建。","inputSchema":{"type":"object","properties":{"offset":{"type":"integer","minimum":0,"maximum":100000},"limit":{"type":"integer","minimum":1,"maximum":50}},"additionalProperties":false},"annotations":{"readOnlyHint":true}}),
        json!({"name":"schedule_create","description":"按用户目标创建持久化定时任务。继承当前会话的 Agent、模型和项目，默认请求批准；不会立刻运行。requestId 对同一计划保持稳定，重试不能改变内容。time 使用本机时间：once 为 YYYY-MM-DDTHH:mm，其他日历计划为 HH:mm；interval 使用 intervalMinutes。","inputSchema":{"type":"object","properties":{"requestId":{"type":"string","minLength":1,"maxLength":160},"name":{"type":"string","minLength":1,"maxLength":160},"prompt":{"type":"string","minLength":1,"maxLength":64000},"frequency":{"type":"string","enum":["once","daily","weekdays","weekly","monthly","interval"]},"time":{"type":"string","maxLength":40},"intervalMinutes":{"type":"integer","minimum":1,"maximum":525600},"weekdays":{"type":"array","minItems":1,"maxItems":7,"items":{"type":"integer","minimum":0,"maximum":6}},"monthDay":{"type":"integer","minimum":1,"maximum":31},"outputTarget":{"type":"string","enum":["result","task-inbox"]},"exclusions":exclusions},"required":["requestId","name","prompt","frequency"],"additionalProperties":false},"annotations":{"readOnlyHint":false,"destructiveHint":false}}),
    ]
}
#[tauri::command]
pub fn schedule_tool_reply(
    view: tauri::Webview,
    id: String,
    result: Option<Value>,
    error: Option<String>,
) -> Result<(), String> {
    if view.label() != "main" {
        return Err("只有主界面可提交计划回执".into());
    }
    let sender = pending()
        .lock()
        .map_err(|_| "计划状态不可用")?
        .remove(&id)
        .ok_or("计划请求已结束")?;
    let _ = sender.send(match error {
        Some(error) => Err(error),
        None => Ok(result.unwrap_or(Value::Null)),
    });
    Ok(())
}
pub async fn dispatch(
    app: &AppHandle,
    run_id: &str,
    method: &str,
    args: &Value,
) -> Result<Value, String> {
    let spec = tools()
        .into_iter()
        .find(|tool| tool["name"] == method)
        .ok_or("未知计划工具")?;
    crate::plugin_tools::validate_input(&spec["inputSchema"], args, 0)?;
    let hub = app.state::<crate::Hub>();
    let run = hub
        .runs
        .lock()
        .await
        .get(run_id)
        .cloned()
        .ok_or("任务已结束")?;
    if *run.done.borrow() || *run.cancel.borrow() {
        return Err("任务已结束".into());
    }
    if method != "schedule_list" {
        run.authorize_host_operation("管理定时任务", json!({"method":method,"args":args}))
            .await?;
    }
    let file = hub.file.clone();
    let store = hub.host.clone();
    let session_id = run.request.session_id.clone();
    let lock = hub.save_lock.clone().lock_owned().await;
    let snapshot = tokio::task::spawn_blocking(move || {
        let _lock = lock;
        crate::host_snapshot::load_compact(&file, &store)
    })
    .await
    .map_err(|_| "无法读取计划配置")??;
    if method == "schedule_list" {
        return request(app, &run, method, args.clone()).await;
    }
    let session = snapshot["sessions"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|session| session["id"] == session_id)
        .ok_or("来源会话不存在")?;
    let request_id = args["requestId"].as_str().ok_or("缺少请求标识")?;
    let schedule_id = format!(
        "agent-plan-{}",
        crate::host_store::fingerprint(
            &json!({"agent":run.request.agent.id,"account":run.request.agent.instance_id,"requestId":request_id})
        )
    );
    let mut draft = json!({"name":args["name"],"prompt":args["prompt"],"frequency":args["frequency"],"time":args["time"].as_str().unwrap_or(""),"intervalMinutes":args["intervalMinutes"].as_u64().unwrap_or(60),"workspaceId":session["workspaceId"].as_str().unwrap_or(""),"agentId":run.request.agent.id,"profileId":run.request.profile.as_ref().map(|profile|profile.id.as_str()).unwrap_or(""),"permissionMode":"ask","outputTarget":args["outputTarget"].as_str().unwrap_or("result")});
    for key in ["weekdays", "monthDay", "exclusions"] {
        if let Some(value) = args.get(key) {
            draft[key] = value.clone();
        }
    }
    if run.request.profile.is_none() {
        if let Some(model) = &run.request.native_model {
            draft["nativeModel"] = json!(model);
        }
        if let Some(effort) = &run.request.reasoning_effort {
            draft["reasoningEffort"] = json!(effort);
        }
    }
    request(
        app,
        &run,
        "schedule_create",
        json!({"scheduleId":schedule_id,"draft":draft}),
    )
    .await
}

pub(crate) async fn request(
    app: &AppHandle,
    run: &std::sync::Arc<crate::engine::Process>,
    method: &str,
    args: Value,
) -> Result<Value, String> {
    let mut cancelled = run.cancel.subscribe();
    let mut done = run.done.subscribe();
    if *cancelled.borrow() || *done.borrow() {
        return Err("任务已结束".into());
    }
    tokio::select! {
        result=request_session(app,&run.request.session_id,method,args)=>result,
        _=cancelled.wait_for(|v|*v)=>Err("任务已停止，请查询资源核对操作结果".into()),
        _=done.wait_for(|v|*v)=>Err("任务已结束，请查询资源核对操作结果".into()),
    }
}
pub(crate) async fn request_session(
    app: &AppHandle,
    session_id: &str,
    method: &str,
    args: Value,
) -> Result<Value, String> {
    let id = uuid::Uuid::new_v4().to_string();
    let (tx, rx) = oneshot::channel();
    pending()
        .lock()
        .map_err(|_| "管理状态不可用")?
        .insert(id.clone(), tx);
    struct Cleanup(String);
    impl Drop for Cleanup {
        fn drop(&mut self) {
            if let Ok(mut requests) = pending().lock() {
                requests.remove(&self.0);
            }
        }
    }
    let _cleanup = Cleanup(id.clone());
    app.emit_to("main", "schedule-agent-tool", json!({"id":id,"expiresAt":crate::host_store::now()+60000,"sessionId":session_id,"method":method,"args":args})).map_err(|_| "无法连接资源管理界面")?;
    tokio::time::timeout(std::time::Duration::from_secs(60), rx)
        .await
        .map_err(|_| "保存回执未确认，请先查询原资源核对，不要直接重复创建")?
        .map_err(|_| "管理连接中断")?
}

#[cfg(test)]
mod exclusion_schema_tests {
    use super::*;

    #[test]
    fn creation_accepts_exclusions_and_rejects_invalid_kinds_and_oversized_lists() {
        let schema = tools()
            .into_iter()
            .find(|tool| tool["name"] == "schedule_create")
            .unwrap()["inputSchema"]
            .clone();
        let mut args = json!({"requestId":"excluded-plan","name":"巡检","prompt":"检查项目","frequency":"interval","intervalMinutes":15,"exclusions":[
            {"kind":"daily","start":"22:00","end":"08:00"},
            {"kind":"weekly","weekdays":[6,0],"start":"00:00","end":"00:00"},
            {"kind":"range","start":"2026-12-18T00:00","end":"2026-12-19T00:00"},
            {"kind":"once","at":"2026-12-20T09:00"}
        ]});
        assert!(crate::plugin_tools::validate_input(&schema, &args, 0).is_ok());
        args["exclusions"][0]["kind"] = json!("unknown");
        assert!(crate::plugin_tools::validate_input(&schema, &args, 0).is_err());
        args["exclusions"] = json!(vec![
            json!({"kind":"daily","start":"00:00","end":"00:00"});
            21
        ]);
        assert!(crate::plugin_tools::validate_input(&schema, &args, 0).is_err());
    }
}

pub(crate) async fn create_from_context(
    context: &crate::tool_gateway::Context,
    args: &Value,
) -> Result<Value, String> {
    let data = context.snapshot().await?;
    let session = data["sessions"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|s| s["id"] == context.lineage.session_id)
        .ok_or("来源会话不存在")?;
    let id = format!(
        "agent-plan-{}",
        crate::host_store::fingerprint(
            &json!({"caller":context.caller,"session":context.lineage.session_id,"requestId":args["requestId"]})
        )
    );
    let mut draft = json!({"name":args["name"],"prompt":args["prompt"],"frequency":args["frequency"],"time":args["time"].as_str().unwrap_or(""),"intervalMinutes":args["intervalMinutes"].as_u64().unwrap_or(60),"workspaceId":session["workspaceId"].as_str().unwrap_or(""),"agentId":session["agentId"].as_str().unwrap_or(""),"profileId":session["profileId"].as_str().unwrap_or(""),"permissionMode":"ask","outputTarget":args["outputTarget"].as_str().unwrap_or("result")});
    for key in ["weekdays", "monthDay", "exclusions"] {
        if let Some(v) = args.get(key) {
            draft[key] = v.clone();
        }
    }
    for key in ["nativeModel", "reasoningEffort"] {
        if let Some(v) = session.get(key) {
            draft[key] = v.clone();
        }
    }
    request_session(
        &context.app,
        &context.lineage.session_id,
        "schedule_create",
        json!({"scheduleId":id,"draft":draft}),
    )
    .await
}
