//! History probes never call a prompt, resume a task, or enter the connection pool.
use super::*;
use std::collections::HashSet;

#[derive(Default)]
pub(super) struct Capture {
    session_id: String,
    pub rows: Vec<Value>,
    bytes: usize,
    pub error: Option<String>,
}

pub(super) async fn capture(p: &Process, value: &Value) -> bool {
    let active = {
        let mut slot = p.history_capture.lock().unwrap();
        let Some(buffer) = slot.as_mut() else {
            return false;
        };
        if value["method"] == "session/update" && value["params"]["sessionId"] == buffer.session_id
        {
            buffer.bytes = buffer.bytes.saturating_add(value.to_string().len());
            if buffer.bytes > 64 * 1024 * 1024 || buffer.rows.len() >= 100_000 {
                buffer.error = Some("历史超过单次读取范围，请按项目分批导入。".into());
            } else if buffer.error.is_none() {
                buffer.rows.push(value["params"]["update"].clone());
            }
        }
        true
    };
    if value.get("id").is_some() && value["method"].is_string() {
        let _ = p.write(json!({"jsonrpc":"2.0","id":value["id"],"error":{"code":-32601,"message":"History import does not execute client operations"}})).await;
    }
    active
}

async fn open(agent: Agent, path: String) -> Result<Arc<Process>, String> {
    let cwd = crate::user_home::directory()?;
    let request = serde_json::from_value(json!({
        "runId":uuid::Uuid::new_v4().to_string(),"sessionId":"history-import",
        "agent":agent,"cwd":cwd,"prompt":"","permissionMode":"ask"
    }))
    .map_err(|e| e.to_string())?;
    launch_with_sink(request, None, path, Arc::new(|_| {})).await
}

async fn initialize(p: &Process) -> Result<Value, String> {
    match p.request.agent.protocol.as_str() {
        "codex" => p.initialize_codex().await,
        "acp" => p.rpc("initialize", json!({"protocolVersion":1,"clientInfo":{"name":"lumo","version":"0.1.0"},"clientCapabilities":{"fs":{"readTextFile":false,"writeTextFile":false},"terminal":false}})).await,
        "zcode" => Ok(Value::Null),
        _ => Err("此 Agent 使用本机会话文件导入，请选择历史目录。".into()),
    }
}

pub(crate) async fn list(agent: Agent, path: String) -> Result<Vec<Value>, String> {
    let p = open(agent, path).await?;
    let result = timeout(Duration::from_secs(20), async {
        let init = initialize(&p).await?;
        let protocol = p.request.agent.protocol.as_str();
        let _ = init;
        let mut rows = Vec::new();
        let mut bytes = 0usize;
        let mut cursors = HashSet::new();
        let mut cursor = Value::Null;
        for _ in 0..100 {
            let (method, params) = if protocol == "codex" {
                (
                    "thread/list",
                    json!({"limit":100,"cursor":cursor,"modelProviders":[]}),
                )
            } else {
                ("session/list", json!({"cursor":cursor}))
            };
            let page = p
                .rpc(method, params)
                .await
                .map_err(|_| "当前 Agent 未提供可用的历史列表，请选择本机会话目录。".to_string())?;
            let data = page["sessions"]
                .as_array()
                .or_else(|| page["data"].as_array())
                .ok_or("Agent 返回的历史列表格式无效")?;
            bytes = bytes.saturating_add(page.to_string().len());
            if bytes > 64 * 1024 * 1024 || rows.len().saturating_add(data.len()) > 10_000 {
                return Err("历史列表超过单次读取范围，请选择项目目录分批导入。".into());
            }
            rows.extend(data.iter().cloned());
            match page.get("nextCursor") {
                None | Some(Value::Null) => return Ok(rows),
                Some(Value::String(next)) if !next.is_empty() && cursors.insert(next.clone()) => {
                    cursor = json!(next)
                }
                _ => return Err("Agent 返回了重复或无效的历史游标".into()),
            }
        }
        Err("历史列表超过单次读取范围，请选择项目目录分批导入。".into())
    })
    .await
    .unwrap_or_else(|_| Err("读取 Agent 历史列表超时，可选择本机会话目录导入。".into()));
    let _ = timeout(Duration::from_secs(5), p.stop_probe()).await;
    result
}

pub(crate) async fn read(
    agent: Agent,
    path: String,
    id: String,
    cwd: String,
) -> Result<Vec<Value>, String> {
    let p = open(agent, path).await?;
    let result = timeout(Duration::from_secs(60), async {
        let init = initialize(&p).await?;
        match p.request.agent.protocol.as_str() {
            "acp" => {
                if init["agentCapabilities"]["loadSession"] != true {
                    return Err("当前 Agent 不支持加载历史。".into());
                }
                *p.history_capture.lock().unwrap() = Some(Capture { session_id: id.clone(), ..Default::default() });
                let loaded = p.rpc("session/load", json!({"sessionId":id,"cwd":cwd,"mcpServers":[]})).await?;
                if loaded["sessionId"].as_str().is_some_and(|actual| actual != id) {
                    return Err("Agent 返回了其他会话，未导入历史。".into());
                }
                let buffer = p.history_capture.lock().unwrap().take().ok_or("历史回放状态无效")?;
                if let Some(error) = buffer.error { return Err(error) }
                Ok(buffer.rows)
            }
            "zcode" => {
                let result = p.rpc("session/read", json!({"sessionId":id,"contentProfile":"full"})).await?;
                result["messages"].as_array().cloned().ok_or_else(|| "Agent 没有返回历史消息".into())
            }
            "codex" => {
                let mut rows = Vec::new();
                let mut bytes=0usize;
                let mut cursor = Value::Null;
                let mut seen = HashSet::new();
                for _ in 0..100 {
                    let page = p.rpc("thread/turns/list", json!({"threadId":id,"sortDirection":"asc","limit":100,"itemsView":"full","cursor":cursor})).await?;
                    for turn in page["data"].as_array().ok_or("历史分页格式无效")? {
                        bytes=bytes.saturating_add(turn.to_string().len());
                        if bytes>64*1024*1024{return Err("原生历史超过单次读取范围，请使用本机会话目录分批导入。".into());}
                        rows.extend(turn["items"].as_array().ok_or("历史消息格式无效")?.iter().cloned());
                    }
                    match page.get("nextCursor") {
                        None | Some(Value::Null) => return Ok(rows),
                        Some(Value::String(next)) if seen.insert(next.clone()) => cursor = json!(next),
                        _ => return Err("历史分页游标无效".into()),
                    }
                }
                Err("历史分页过多，请分批导入。".into())
            }
            _ => Err("此 Agent 需要从本机文件读取历史".into()),
        }
    }).await.unwrap_or_else(|_| Err("读取会话历史超时，请重试或选择本机目录。".into()));
    let _ = timeout(Duration::from_secs(5), p.stop_probe()).await;
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    fn agent(wrong_reply: bool) -> Agent {
        let peer = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../tests/fixtures/history-peer.mjs");
        let mut agent: Agent = serde_json::from_value(json!({"id":"history-review-fixture","name":"History fixture","protocol":"acp","command":"node","args":[peer],"env":{}})).unwrap();
        if wrong_reply {
            agent
                .env
                .insert("LUMO_HISTORY_WRONG_REPLY".into(), "1".into());
        }
        agent
    }

    #[tokio::test]
    async fn acp_history_filters_notifications_from_other_sessions() {
        let rows = read(
            agent(false),
            std::env::var("PATH").unwrap(),
            "native-history".into(),
            std::env::temp_dir().to_string_lossy().into(),
        )
        .await
        .unwrap();
        assert_eq!(rows.len(), 2);
        assert!(!serde_json::to_string(&rows)
            .unwrap()
            .contains("WRONG_SESSION"));
    }

    #[tokio::test]
    async fn acp_history_rejects_a_different_loaded_session() {
        assert!(read(
            agent(true),
            std::env::var("PATH").unwrap(),
            "native-history".into(),
            std::env::temp_dir().to_string_lossy().into()
        )
        .await
        .is_err());
    }

    #[tokio::test]
    async fn history_list_rejects_oversized_pages() {
        let mut a = agent(false);
        a.env.insert("LUMO_HISTORY_LARGE_LIST".into(), "1".into());
        assert!(list(a, std::env::var("PATH").unwrap()).await.is_err());
    }
}
