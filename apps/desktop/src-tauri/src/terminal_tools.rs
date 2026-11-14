//! Agent-owned background PTYs, shared with the desktop's live terminal viewer.
use serde_json::{json, Value};
use std::{io::Write, sync::Arc};
use tauri::{AppHandle, Manager};

pub fn tools() -> Vec<Value> {
    vec![
        json!({"name":"terminal_start","description":"在 Lumo 创建可持续运行的真实终端进程（开发服务等）。返回 terminalId；用户可以从后台进程浮层查看同一进程。优先使用此工具启动需要持续观察的服务。完成后复用同会话同目录的终端槽位；仍在运行的进程保持独立。","inputSchema":{"type":"object","properties":{"command":{"type":"string"},"cwd":{"type":"string","description":"当前项目内的子目录，默认项目根目录"}},"required":["command"],"additionalProperties":false}}),
        json!({"name":"terminal_read","description":"按字节游标读取当前会话的真实终端输出和运行状态；不会重新执行命令。","inputSchema":{"type":"object","properties":{"terminalId":{"type":"string"},"cursor":{"type":"integer","minimum":0}},"required":["terminalId"],"additionalProperties":false},"annotations":{"readOnlyHint":true}}),
        json!({"name":"terminal_write","description":"向当前会话的运行终端发送输入（例如命令或 Ctrl-C）。受当前会话授权策略控制。","inputSchema":{"type":"object","properties":{"terminalId":{"type":"string"},"text":{"type":"string"}},"required":["terminalId","text"],"additionalProperties":false}}),
        json!({"name":"terminal_list","description":"列出当前会话通过 Lumo 启动的真实终端进程。","inputSchema":{"type":"object","properties":{},"additionalProperties":false},"annotations":{"readOnlyHint":true}}),
    ]
}
pub async fn dispatch(
    app: &AppHandle,
    run: Arc<crate::engine::Process>,
    method: &str,
    args: &Value,
) -> Result<Value, String> {
    let state = app.state::<crate::Hub>();
    if method == "terminal_list" {
        let all = crate::terminal::list(&state.terminals)?;
        return Ok(Value::Array(
            all.as_array()
                .unwrap()
                .iter()
                .filter(|t| t["sessionId"] == run.request.session_id)
                .cloned()
                .collect(),
        ));
    }
    if method == "terminal_start" {
        let command = args["command"]
            .as_str()
            .filter(|s| !s.trim().is_empty() && s.len() <= 16384)
            .ok_or("终端命令无效或超过 16 KB")?
            .to_owned();
        let cwd = crate::storage::within(&run.request.cwd, args["cwd"].as_str().unwrap_or("."))?;
        if !cwd.is_dir() {
            return Err("终端目录不存在".into());
        }
        run.authorize_host_operation("启动后台终端", json!({"command":command,"cwd":cwd}))
            .await?;
        let id = uuid::Uuid::new_v4().to_string();
        let terminals = state.terminals.clone();
        let path = state.path.clone();
        let root = state.file.parent().ok_or("应用目录不存在")?.to_owned();
        let session = run.request.session_id.clone();
        let options = crate::terminal::Options {
            session_id: session.clone(),
            title: Some(command.clone()),
            command: Some(command),
            run_id: Some(run.request.run_id.clone()),
            launch: None,
            cli_use: None,
        };
        let next = id.clone();
        let handle = app.clone();
        let opened = tauri::async_runtime::spawn_blocking(move || {
            let path = crate::cli_install::managed_path(&root, &path);
            crate::terminal::open(
                handle,
                cwd.to_string_lossy().into(),
                next,
                terminals,
                path,
                options,
            )
        })
        .await
        .map_err(|e| e.to_string())??;
        let id = opened["terminalId"].as_str().unwrap_or(&id);
        return Ok(
            json!({"terminalId":id,"sessionId":session,"next":"使用 terminal_read 读取运行输出；后台进程会在本轮结束后继续运行，用户可从执行浮层打开"}),
        );
    }
    let id = args["terminalId"].as_str().ok_or("缺少 terminalId")?;
    // Check session ownership before requesting permission, then check again after awaiting.
    {
        let registry = state.terminals.lock().map_err(|_| "终端注册表不可用")?;
        let terminal = registry.get(id).ok_or("终端已关闭")?;
        if terminal.session_id != run.request.session_id {
            return Err("不能操作其他会话的终端".into());
        }
    }
    if method == "terminal_write" {
        let text = args["text"]
            .as_str()
            .filter(|s| s.len() <= 16384)
            .ok_or("终端输入超过 16 KB 或无效")?;
        run.authorize_host_operation("向后台终端发送输入", json!({"terminalId":id,"text":text}))
            .await?;
        let mut registry = state.terminals.lock().map_err(|_| "终端注册表不可用")?;
        let terminal = registry.get_mut(id).ok_or("终端已关闭")?;
        if terminal.session_id != run.request.session_id {
            return Err("终端会话不匹配".into());
        }
        if !terminal.output.lock().map_err(|_| "终端状态不可用")?.running() {
            return Err("终端进程已退出，请新建交互终端后输入。".into());
        }
        terminal
            .writer
            .write_all(text.as_bytes())
            .and_then(|_| terminal.writer.flush())
            .map_err(|_| "终端输入连接已断开，请重新打开交互终端。".to_string())?;
        return Ok(json!({"written":text.len()}));
    }
    if method == "terminal_read" {
        let registry = state.terminals.lock().map_err(|_| "终端注册表不可用")?;
        let terminal = registry.get(id).ok_or("终端已关闭")?;
        let snapshot = terminal
            .output
            .lock()
            .map_err(|_| "终端输出不可用")?
            .snapshot();
        let start = snapshot["start"].as_u64().unwrap();
        let end = snapshot["end"].as_u64().unwrap();
        let cursor = args["cursor"].as_u64().unwrap_or(start);
        if cursor > end {
            return Err("输出游标超过当前进程输出位置".into());
        }
        let bytes = snapshot["bytes"]
            .as_array()
            .unwrap()
            .iter()
            .skip(cursor.saturating_sub(start) as usize)
            .map(|v| v.as_u64().unwrap() as u8)
            .collect::<Vec<_>>();
        return Ok(
            json!({"text":String::from_utf8_lossy(&bytes),"cursor":end,"truncated":cursor<start,"running":snapshot["running"],"terminalId":id}),
        );
    }
    Err("未知终端工具".into())
}
