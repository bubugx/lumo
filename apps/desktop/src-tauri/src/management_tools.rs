//! Resource management shares the live-run gate and the desktop's existing stores.
use serde_json::{json, Value};
#[cfg(feature = "desktop")]
use tauri::{AppHandle, Manager};
pub(crate) mod native;

fn spec(name: &str, description: &str, properties: Value, required: &[&str], read: bool) -> Value {
    json!({"name":name,"description":description,"inputSchema":{"type":"object","properties":properties,"required":required,"additionalProperties":false},"annotations":{"readOnlyHint":read,"destructiveHint":!read}})
}

fn a2a_tools(page: &Value) -> Vec<Value> {
    let id = json!({"type":"string","minLength":1,"maxLength":96});
    let connection = json!({"type":"object","properties":{
        "url":{"type":"string","minLength":1,"maxLength":4000},
        "version":{"type":"string","minLength":1,"maxLength":64,"description":"A2A 协议版本，例如 0.3、0.3.2 或 1.1。默认发送主版本.次版本，0.3.x 默认省略版本头。可通过 headers 指定 A2A-Version。"},
        "binding":{"type":"string","enum":["JSONRPC","HTTP+JSON"]},
        "tenant":{"type":"string","maxLength":1000,"description":"传空字符串可清除租户。"},
        "streaming":{"type":"boolean"}
    },"additionalProperties":false});
    let mut settings = json!({
        "id":id, "name":{"type":"string","minLength":1,"maxLength":80},
        "agentCardUrl":{"type":"string","minLength":1,"maxLength":4000},
        "connection":connection,
        "token":{"type":"string","maxLength":8192,"description":"仅写入本机凭证。省略保留当前地址的令牌，传空字符串清除。"},
        "headers":{"type":"array","maxItems":64,"description":"仅写入本机凭证。省略保留当前地址的请求头，传数组替换，空数组清除。","items":{
            "type":"object","properties":{
                "name":{"type":"string","minLength":1,"maxLength":256},
                "value":{"type":"string","maxLength":8192}
            },"required":["name","value"],"additionalProperties":false
        }}
    });
    let create = spec(
        "a2a_create",
        "添加 A2A Agent。为同一配置使用稳定 id，已有 ID 请查询后更新。提供 Agent Card 地址或 connection.url，手动配置还需 name。创建成功可在 Agents 设置查看和在会话中 @ 调用。",
        settings.clone(), &["id"], false,
    );
    settings["revision"] = json!({"type":"string","minLength":1,"maxLength":100});
    vec![
        spec("a2a_list","分页查询本机已配置的 A2A Agent 及服务地址。",page.clone(),&[],true),
        spec("a2a_get","读取 A2A 连接设置和 revision，返回凭证状态与请求头名称。",json!({"id":id}),&["id"],true),
        create,
        spec("a2a_update","按最新 revision 合并 A2A 连接配置。可用 Agent Card 重新导入。凭证绑定服务地址，更换地址需明确提供该地址的凭证。",settings,&["id","revision"],false),
    ]
}

pub(crate) fn tools() -> Vec<Value> {
    let id = json!({"type":"string","minLength":1,"maxLength":4000});
    let revision = json!({"type":"string","minLength":1,"maxLength":100000});
    let page = json!({"offset":{"type":"integer","minimum":0,"maximum":100000},"limit":{"type":"integer","minimum":1,"maximum":50}});
    let role = json!({"type":"object","properties":{
        "name":{"type":"string","minLength":1,"maxLength":100},"identity":{"type":"string","maxLength":16000},
        "agentId":{"type":"string","maxLength":200},"profileId":{"type":"string","maxLength":200},
        "nativeModel":{"type":"string","maxLength":250},"reasoningEffort":{"type":"string","maxLength":250},
        "providerInstanceId":{"type":"string","maxLength":200},"color":{"type":"string","pattern":"^#[a-fA-F0-9]{6}$"},
        "mentionIds":{"type":"array","maxItems":100,"items":{"type":"string","maxLength":4000}},
        "automaticPaused":{"type":"boolean"}
    },"additionalProperties":false});
    let definition = json!({"type":"object","description":"最小定义示例：{\"version\":1,\"id\":\"demo\",\"name\":\"Demo\",\"description\":\"\",\"start\":\"one\",\"maxSteps\":10,\"knowledgeIds\":[],\"nodes\":[{\"id\":\"one\",\"name\":\"Work\",\"kind\":\"task\",\"prompt\":\"完成目标\",\"roleId\":\"\",\"agentId\":\"\",\"skillIds\":[],\"mcpIds\":[],\"knowledgeIds\":[],\"next\":\"\",\"pass\":\"\",\"fail\":\"\",\"x\":0,\"y\":0}]}。next/pass/fail 为空表示结束；节点类型及结构以已有定义为准。"});
    let mut tools = vec![
        spec("role_list","分页查询角色摘要和可选执行器、模型 ID，不返回职责全文、凭据或命令。",page.clone(),&[],true),
        spec("role_get","读取角色配置及 revision；更新、归档或删除前先读取。",json!({"id":id}),&["id"],true),
        spec("role_create","创建持久化角色。id 使用稳定标识，重复 ID 不覆盖；省略执行器和模型时继承当前会话。不启动角色。",json!({"id":id,"role":role}),&["id","role"],false),
        spec("role_update","按最新 revision 合并角色字段；archived 控制归档或恢复，保留历史执行。",json!({"id":id,"revision":revision,"role":role,"archived":{"type":"boolean"}}),&["id","revision"],false),
        spec("role_delete","删除角色定义，保留历史记录；仍被会话、任务或工作流引用时拒绝，通常优先归档。",json!({"id":id,"revision":revision}),&["id","revision"],false),
        spec("workflow_list","分页查询已启用工作流插件内的工作流摘要，不注入节点全文。",page.clone(),&[],true),
        spec("workflow_get","读取工作流定义和 revision。definition 使用与工作流画布相同的数据结构和校验。",json!({"id":id}),&["id"],true),
        spec("workflow_create","创建工作流定义，不运行。definition 含 version、id、name、description、start、maxSteps、knowledgeIds、nodes；先查询现有工作流作为结构参考。已有 ID 拒绝覆盖。",json!({"definition":definition}),&["definition"],false),
        spec("workflow_update","用完整 definition 更新工作流，必须提供 get 返回的最新 revision，保留 definition.id。",json!({"id":id,"revision":revision,"definition":definition}),&["id","revision","definition"],false),
        spec("workflow_delete","删除工作流定义；仍被父工作流引用时拒绝。不停止或回滚已运行任务。",json!({"id":id,"revision":revision}),&["id","revision"],false),
        spec("task_inbox_list","分页查询任务摘要，不读取指令全文。创建任务使用 task_inbox_propose。",page.clone(),&[],true),
        spec("task_inbox_get","读取完整任务字段和 revision；任务字段位于返回对象顶层。",json!({"id":id}),&["id"],true),
        spec("task_inbox_workspace","按需清理或恢复任务执行空间。先 task_inbox_get 读取最新 revision；release 先登记清理请求，等执行和终端退出后保存成果并释放，返回 requested 不等于已清理；用 get 核对 workspace.status/error。cancel 取消待执行清理；restore 恢复已释放空间。仅处理 Lumo 自动创建的独立目录或 worktree，保留成果、任务和会话，不改变验收状态。commandId 重试必须复用。",json!({"id":id,"revision":{"type":"integer","minimum":0},"commandId":{"type":"string","minLength":1,"maxLength":160},"action":{"type":"string","enum":["release","cancel","restore"]}}),&["id","revision","commandId","action"],false),
        spec("task_inbox_update","更新任务或删除；先 get 最新 revision。edit 的 patch 仅修改标题、指令、补充说明；不启动任务或开启自动执行。可复用 commandId 和相同参数核对原回执。",json!({"id":id,"commandId":crate::personal_tools::id(),"revision":{"type":"integer","minimum":0},"action":{"type":"string","enum":["edit","dismiss","restore","delete"]},"patch":{"type":"object","properties":{"title":{"type":"string","minLength":1,"maxLength":160},"instruction":{"type":"string","maxLength":64000},"note":{"type":"string","maxLength":64000}},"additionalProperties":false}}),&["id","revision","action"],false),
        spec("schedule_get","读取定时任务完整设置及最新 revision，更新或删除前先读取。",json!({"id":id}),&["id"],true),
        spec("schedule_update","按最新 revision 修改计划。patch 可修改名称、指令、频率、时间和输出目标；enabled 启停未来调度，不立刻执行；patch 和 enabled 分开调用，每次先 get 最新 revision。",json!({"id":id,"revision":revision,"enabled":{"type":"boolean"},"patch":{"type":"object","properties":{},"additionalProperties":false}}),&["id","revision"],false),
        spec("schedule_delete","按最新 revision 删除定时任务，沿用客户端对运行中计划的保护。",json!({"id":id,"revision":revision}),&["id","revision"],false),
    ];
    let create = crate::schedule_tools::tools().remove(1);
    let props = create["inputSchema"]["properties"].as_object().unwrap();
    tools
        .iter_mut()
        .find(|t| t["name"] == "schedule_update")
        .unwrap()["inputSchema"]["properties"]["patch"]["properties"] = Value::Object(
        props
            .iter()
            .filter(|(k, _)| k.as_str() != "requestId")
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect(),
    );
    tools.extend(crate::session_tools::tools());
    tools.extend(a2a_tools(&page));
    tools
}

#[cfg(feature = "desktop")]
pub(crate) async fn dispatch(
    app: &AppHandle,
    run_id: &str,
    name: &str,
    args: &Value,
) -> Result<Value, String> {
    let spec = tools()
        .into_iter()
        .find(|t| t["name"] == name)
        .ok_or("未知管理工具")?;
    crate::plugin_tools::validate_input(&spec["inputSchema"], args, 0)?;
    let run = app
        .state::<crate::Hub>()
        .runs
        .lock()
        .await
        .get(run_id)
        .cloned()
        .ok_or("任务已结束")?;
    if *run.done.borrow() || *run.cancel.borrow() {
        return Err("任务已结束".into());
    }
    if spec["annotations"]["readOnlyHint"] != true {
        let mut review = args.clone();
        if review["token"].as_str().is_some_and(|value|!value.is_empty()) {
            review["token"] = json!("[redacted]");
        }
        if let Some(headers) = review["headers"].as_array_mut() {
            for header in headers {
                header["value"] = json!("[redacted]");
            }
        }
        run.authorize_host_operation("管理 A2A Agent",json!({"method":name,"args":review})).await?;
    }
    crate::schedule_tools::request(app, &run, name, args.clone()).await
}

#[cfg(feature = "desktop")]
pub(crate) fn handles_native(name: &str) -> bool {
    native::handles(name)
        && (name == "schedule_list" || name == "schedule_create"
            || tools().iter().any(|t| t["name"] == name))
}

#[cfg(feature = "desktop")]
pub(crate) async fn dispatch_context(
    context: &crate::tool_gateway::Context,
    name: &str,
    args: &Value,
    write: bool,
) -> Result<Value, String> {
    if write && context.lineage.run_id.is_some() {
        context.run().await?.authorize_host_operation("管理 Lumo 工作",json!({"method":name,"args":args})).await?;
        context.run().await?;
    }
    native::dispatch(context, name, args).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a2a_management_accepts_custom_versions() {
        for tool in a2a_tools(&json!({})) {
            if matches!(tool["name"].as_str(), Some("a2a_create" | "a2a_update")) {
                let input = json!({
                    "id":"agent", "connection":{"version":"1.1.2"}
                });
                let input = if tool["name"] == "a2a_update" {
                    let mut input = input;
                    input["revision"] = json!("saved");
                    input
                } else {
                    input
                };
                crate::tool_input::validate_input(&tool["inputSchema"], &input, 0).unwrap();
            }
        }
    }

    #[test]
    fn workspace_cleanup_is_a_write_tool_with_revision_and_idempotency_guards() {
        let tool = tools().into_iter().find(|t| t["name"] == "task_inbox_workspace").unwrap();
        assert_eq!(tool["annotations"]["readOnlyHint"], false);
        assert_eq!(tool["annotations"]["destructiveHint"], true);
        let valid = json!({"id":"task","revision":1,"commandId":"cleanup","action":"release"});
        crate::tool_input::validate_input(&tool["inputSchema"], &valid, 0).unwrap();
        for key in ["id", "revision", "commandId", "action"] {
            let mut invalid = valid.clone();
            invalid.as_object_mut().unwrap().remove(key);
            assert!(crate::tool_input::validate_input(&tool["inputSchema"], &invalid, 0).is_err());
        }
        let mut invalid = valid;
        invalid["path"] = json!("/arbitrary/directory");
        assert!(crate::tool_input::validate_input(&tool["inputSchema"], &invalid, 0).is_err());
    }
}
