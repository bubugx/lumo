use serde_json::{json, Value};
pub(crate) mod assignment;
pub(crate) mod search;
pub(crate) fn tools() -> Vec<Value> {
    let id = json!({"type":"string","minLength":1,"maxLength":160});
    let revision = json!({"type":"string","minLength":1,"maxLength":100});
    let mut items = Vec::new();
    for (name,description,properties,required,read) in [
        ("session_list","分页查询会话摘要；可按项目、名称或归档状态筛选。查找派发目标时传 assignable=true。",json!({"workspaceId":id,"query":{"type":"string","maxLength":200},"archived":{"type":"boolean"},"assignable":{"type":"boolean"},"offset":{"type":"integer","minimum":0,"maximum":100000},"limit":{"type":"integer","minimum":1,"maximum":50}}),vec![],true),
        ("session_get","读取会话元数据及 revision，不返回私有执行参数或完整消息。",json!({"id":id}),vec!["id"],true),
        ("session_send","按用户明确的委派意图向现有单人会话指派工作。先核对目标 ID，结合本会话整理可独立执行的 instruction，写明目标、必要背景、约束和预期交付，并使用稳定的 commandId。后台入队后返回回执。",json!({"id":id,"commandId":id,"instruction":{"type":"string","minLength":1,"maxLength":64000,"description":"由当前 Agent 提炼的交接指令，包含适用的目标、范围、相关文件或证据及验收要求。避免原样转发用户消息或整段会话。"}}),vec!["id","commandId","instruction"],false),
        ("session_assignment_get","按 session_send 返回的 queuedRunId 查看派发状态。仅来源或目标会话可读。",json!({"queuedRunId":id}),vec!["queuedRunId"],true),
        ("session_create","创建普通空会话，不启动 Agent、不切换前台。id 保持稳定避免重复；默认继承来源会话的项目、执行器和模型，权限为 ask。",json!({"id":id,"name":{"type":"string","minLength":1,"maxLength":120},"workspaceId":{"type":"string","maxLength":160}}),vec!["id","name"],false),
        ("session_update","按最新 revision 重命名、归档或恢复会话。运行中或属于任务管理的会话拒绝归档。",json!({"id":id,"revision":revision,"name":{"type":"string","minLength":1,"maxLength":120},"archived":{"type":"boolean"}}),vec!["id","revision"],false),
        ("session_delete","删除已停止且不属于任务管理的会话记录，不删除项目文件。不能删除来源会话；需要最新 revision。",json!({"id":id,"revision":revision}),vec!["id","revision"],false),
    ] {items.push(json!({"name":name,"description":description,"inputSchema":{"type":"object","properties":properties,"required":required,"additionalProperties":false},"annotations":{"readOnlyHint":read,"destructiveHint":!read}}));}
    items.push(search::tool());
    items
}
