//! Session-bound bridge to the existing paired-device transport. Credentials
//! stay in the desktop registry; model tools receive only configured targets.
use serde_json::{json, Value};
use std::{collections::HashMap, sync::{Mutex, OnceLock}};
use tauri::{AppHandle, Emitter};
use tokio::sync::oneshot;
type Reply = oneshot::Sender<Result<Value, String>>;
fn pending() -> &'static Mutex<HashMap<String, Reply>> {
    static PENDING: OnceLock<Mutex<HashMap<String, Reply>>> = OnceLock::new();
    PENDING.get_or_init(|| Mutex::new(HashMap::new()))
}
pub fn tools() -> Vec<Value> {
    vec![
        json!({"name":"device_list","description":"列出用户为当前会话启用的协作电脑、在线状态以及各自项目和执行器。多角色协调者在分工前查询，并将可独立执行的工作派给合适的在线电脑。文件路径属于各自电脑，不自动同步。","inputSchema":{"type":"object","properties":{},"additionalProperties":false},"annotations":{"readOnlyHint":true}}),
        json!({"name":"device_dispatch","description":"给当前会话已启用的一台电脑派发明确子任务，在执行电脑创建来源可追溯的独立会话；进度和结果同时显示在当前对话。受理不等于完成，必须用 device_wait 等待结果。不要在通信不确定时重新派发。目标电脑按自身审批策略执行。","inputSchema":{"type":"object","properties":{"deviceId":{"type":"string"},"instruction":{"type":"string","minLength":1,"maxLength":20000}},"required":["deviceId","instruction"],"additionalProperties":false}}),
        json!({"name":"device_wait","description":"等待当前会话子任务的真实状态和最终结果，每次最多等待20秒。未完成时可继续等待；审批和断线必须如实告知。","inputSchema":{"type":"object","properties":{"taskId":{"type":"string"}},"required":["taskId"],"additionalProperties":false},"annotations":{"readOnlyHint":true}}),
        json!({"name":"device_reconcile","description":"核对不确定派发的原任务，不会重新执行。","inputSchema":{"type":"object","properties":{"taskId":{"type":"string"}},"required":["taskId"],"additionalProperties":false},"annotations":{"readOnlyHint":true}}),
        json!({"name":"device_stop","description":"停止当前会话派发的远程子任务。","inputSchema":{"type":"object","properties":{"taskId":{"type":"string"}},"required":["taskId"],"additionalProperties":false}}),
    ]
}
#[tauri::command]
pub fn device_tool_reply(id: String, result: Option<Value>, error: Option<String>) -> Result<(), String> {
    let tx = pending().lock().map_err(|_| "设备工具状态不可用")?.remove(&id).ok_or("设备工具请求已结束")?;
    let _ = tx.send(match error { Some(e) => Err(e), None => Ok(result.unwrap_or(Value::Null)) });
    Ok(())
}
pub async fn dispatch(app: &AppHandle, session_id: &str, run_id: &str, method: &str, args: &Value) -> Result<Value, String> {
    let id = uuid::Uuid::new_v4().to_string();
    let (tx, rx) = oneshot::channel();
    pending().lock().map_err(|_| "设备工具状态不可用")?.insert(id.clone(), tx);
    // Cleanup also runs when the owning agent future is cancelled.
    struct Cleanup(String);
    impl Drop for Cleanup { fn drop(&mut self) { if let Ok(mut p) = pending().lock() { p.remove(&self.0); } } }
    let _cleanup = Cleanup(id.clone());
    app.emit_to("main", "device-agent-tool", json!({"id":id,"sessionId":session_id,"runId":run_id,"method":method,"args":args})).map_err(|_| "无法连接协作界面")?;
    tokio::time::timeout(std::time::Duration::from_secs(60), rx).await.map_err(|_| "设备工具回执超时，请先核对原任务，不要重复派发")?.map_err(|_| "设备工具连接中断")?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn replies_are_single_use_and_unknown_requests_are_rejected() {
        let id = uuid::Uuid::new_v4().to_string();
        let (tx, mut rx) = oneshot::channel();
        pending().lock().unwrap().insert(id.clone(), tx);
        device_tool_reply(id.clone(), Some(json!({"accepted":true})), None).unwrap();
        assert_eq!(rx.try_recv().unwrap().unwrap()["accepted"], true);
        assert!(device_tool_reply(id, Some(json!({})), None).is_err());
    }
    #[test]
    fn tool_schemas_require_explicit_target_and_bound_task() {
        let tools = tools();
        let dispatch = tools.iter().find(|t| t["name"] == "device_dispatch").unwrap();
        assert!(crate::plugin_tools::validate_input(&dispatch["inputSchema"], &json!({"instruction":"任务"}), 0).is_err());
        assert!(crate::plugin_tools::validate_input(&dispatch["inputSchema"], &json!({"deviceId":"remote","instruction":"任务"}), 0).is_ok());
    }
}
