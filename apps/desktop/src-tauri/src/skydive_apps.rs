use super::Process;
use crate::{host_store::HostStore, types::RunRequest};
use rusqlite::params;
use serde_json::{Value, json};
use std::sync::{Arc, atomic::Ordering};
use tauri::AppHandle;

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Intent {
    List,
    Count,
    Open(String),
}

pub(crate) enum Command {
    List,
    Count,
    Open(String),
}

pub(crate) fn queued_intent(
    store: &HostStore,
    request: &RunRequest,
    session: &Value,
) -> Result<Option<Intent>, String> {
    let Some(turn) = &request.logical_turn else {
        return Ok(None);
    };
    if turn.kind != "queue"
        || session["mode"] != "single"
        || !session["execution"].is_null()
        || !session["lumoDelegation"].is_null()
        || !session["checkpointRestore"].is_null()
        || !session["scheduleId"].is_null()
        || session["nativeIds"]
            .as_object()
            .is_some_and(|ids| !ids.is_empty())
        || crate::task_inbox::concierge::is_lumo_turn(session)
        || request.action.is_some()
        || request.goal.is_some()
        || request.resume_id.is_some()
        || !request.attachments.is_empty()
    {
        return Ok(None);
    }
    let db = store.connection()?;
    let claimed: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM host_queue_jobs j JOIN host_queue q USING(message_id)
          WHERE j.run_id=?1 AND q.session_id=?2 AND j.message_id=?3 AND j.state='running'
            AND q.status='running' AND COALESCE(json_extract(j.document,'$.immediate'),0)=0
            AND COALESCE(json_extract(j.document,'$.replay'),0)=0
            AND NOT EXISTS(SELECT 1 FROM host_task_authorities a WHERE a.message_id=j.message_id))",
            params![request.run_id, request.session_id, turn.user_message_id],
            |row| row.get(0),
        )
        .map_err(crate::host_queue::database)?;
    if !claimed {
        return Ok(None);
    }
    Ok(crate::host_queue::logical_user(&db, request)?
        .as_ref()
        .and_then(message_intent))
}

fn message_intent(user: &Value) -> Option<Intent> {
    if user["role"] != "user"
        || ["attachments", "mentionIds", "commands", "contextIds"]
            .iter()
            .any(|field| {
                let value = &user[*field];
                !value.is_null() && !value.as_array().is_some_and(Vec::is_empty)
            })
        || [
            "pluginPush",
            "guidanceObjective",
            "executionKind",
            "deviceExecution",
            "roleExecution",
        ]
        .iter()
        .any(|field| !user[*field].is_null())
    {
        return None;
    }
    let [block] = user["blocks"].as_array()?.as_slice() else {
        return None;
    };
    if block["type"] != "text" {
        return None;
    }
    let text = block["text"]
        .as_str()?
        .trim()
        .trim_end_matches(['。', '！', '!', '？', '?', '.']);
    let lower = text.to_ascii_lowercase();
    match lower.as_str() {
        "列出当前运行的桌面应用"
        | "列出正在运行的桌面应用"
        | "列出当前运行的应用"
        | "列出正在运行的应用"
        | "列出当前正在运行的应用"
        | "列出当前正在运行的桌面应用"
        | "查看当前运行的应用"
        | "查看正在运行的应用"
        | "看看有哪些应用正在运行"
        | "现在有哪些应用在运行"
        | "当前有哪些应用正在运行"
        | "list running apps"
        | "list the running apps"
        | "list currently running apps"
        | "what apps are running" => Some(Intent::List),
        "查看当前运行的桌面应用只告诉我应用总数"
        | "查看当前运行的桌面应用，只告诉我应用总数"
        | "数一下当前运行的应用"
        | "现在有多少应用正在运行"
        | "how many apps are running"
        | "count running apps" => Some(Intent::Count),
        _ => {
            let target = [
                "请帮我打开",
                "帮我打开",
                "请打开",
                "打开",
                "请启动",
                "启动",
                "open ",
            ]
            .iter()
            .find_map(|prefix| {
                lower
                    .strip_prefix(prefix)
                    .map(|_| text[prefix.len()..].trim())
            })?;
            (!target.is_empty()
                && target.chars().count() <= 80
                && target
                    .chars()
                    .all(|ch| ch.is_alphanumeric() || matches!(ch, ' ' | '.' | '-' | '_')))
            .then(|| Intent::Open(target.into()))
        }
    }
}

pub(crate) async fn resolve(app: &AppHandle, intent: Intent) -> Option<Command> {
    match intent {
        Intent::List => Some(Command::List),
        Intent::Count => Some(Command::Count),
        Intent::Open(name) => crate::computer_tools::resolve_skydive_application(app, name)
            .await
            .map(Command::Open),
    }
}

pub(crate) async fn execute(
    app: &AppHandle,
    process: &Arc<Process>,
    command: Command,
) -> Result<(), String> {
    process.driver_started.store(true, Ordering::Release);
    let result = execute_command(app, process, command).await;
    process.driver_done.send_replace(true);
    result
}

async fn execute_command(
    app: &AppHandle,
    process: &Process,
    command: Command,
) -> Result<(), String> {
    use tauri::Manager;
    process.authorize_dispatch().await?;
    let text = match command {
        Command::List | Command::Count => {
            let result = tool(app, process, "skydive-local-apps", "computer_apps", json!({})).await?;
            if matches!(command, Command::Count) {
                let count = result["apps"].as_array().ok_or("应用列表回执无效")?.len();
                format!("当前正在运行 {count} 个桌面应用。")
            } else {
                format_result(&result)?
            }
        }
        Command::Open(bundle) => {
            let result = tool(app, process, "skydive-local-open", "computer_open", json!({"bundleId":bundle})).await?;
            let file = &app.state::<crate::Hub>().file;
            if result["executionMode"] == "unrestricted"
                && !crate::computer_tools::skydive_background_only(file)?
                && result["app"]["active"] != true
            {
                tool(
                    app,
                    process,
                    "skydive-local-activate",
                    "computer_activate",
                    json!({"bundleId":bundle}),
                )
                .await?;
            }
            let name = result["app"]["name"]
                .as_str()
                .filter(|name| !name.is_empty())
                .unwrap_or(&bundle);
            format!("已打开{}。", escape_name(name))
        }
    };
    process.emit(
        "text",
        json!({"id":"skydive-local-answer", "text":text, "delta":false, "phase":"final_answer"}),
    );
    process.finish(json!({"status":"completed"}));
    Ok(())
}

pub(super) async fn tool(
    app: &AppHandle,
    process: &Process,
    id: &str,
    name: &str,
    args: Value,
) -> Result<Value, String> {
    let id = json!(id);
    process.emit(
        "tool",
        json!({
            "type":"mcpToolCall", "id":id, "server":"lumo_tools", "tool":name,
            "status":"inProgress", "arguments":args,
        }),
    );
    let result = crate::tool_gateway::agent_call(
        app,
        &process.request.run_id,
        &json!({"module":"computer","tool":name,"arguments":args}),
        &id,
    )
    .await
    .and_then(|receipt| crate::tool_gateway::raw_result(&receipt).map(|value| (value, receipt)));
    if *process.cancel.borrow() || *process.done.borrow() {
        return Err("任务已结束".into());
    }
    process.emit(
        "tool",
        json!({
            "type":"mcpToolCall", "id":id, "server":"lumo_tools", "tool":name,
            "arguments":args, "status":if result.is_ok() {"completed"} else {"failed"},
            "result":result.as_ref().ok().map(|(_, receipt)| receipt),
            "error":result.as_ref().err(),
        }),
    );
    result.map(|(value, _)| value)
}

fn escape_name(name: &str) -> String {
    let mut text = String::new();
    for ch in name.chars().filter(|ch| !ch.is_control()) {
        if "\\`*_{}[]<>()#!|&~".contains(ch) {
            text.push('\\');
        }
        text.push(ch);
    }
    text
}

fn format_result(result: &Value) -> Result<String, String> {
    let apps = result["apps"].as_array().ok_or("应用列表回执无效")?;
    if apps.is_empty() {
        return Ok("当前没有检测到正在运行的桌面应用。".into());
    }
    let mut text = String::from("当前正在运行的桌面应用：\n");
    for app in apps {
        let name = ["name", "bundleId"]
            .iter()
            .filter_map(|field| app[*field].as_str())
            .find(|name| !name.trim().is_empty())
            .unwrap_or("未命名应用");
        text.push_str("\n- ");
        text.push_str(&escape_name(name));
    }
    Ok(text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_only_complete_app_list_messages() {
        let message = |text: &str| json!({"role":"user","blocks":[{"type":"text","text":text}]});
        assert_eq!(
            message_intent(&message("  列出当前运行的桌面应用。")),
            Some(Intent::List)
        );
        assert_eq!(
            message_intent(&message("列出当前正在运行的桌面应用")),
            Some(Intent::List)
        );
        assert_eq!(
            message_intent(&message("What apps are running?")),
            Some(Intent::List)
        );
        assert_eq!(
            message_intent(&message("查看当前运行的桌面应用，只告诉我应用总数")),
            Some(Intent::Count)
        );
        assert_eq!(
            message_intent(&message("请帮我打开浏览器")),
            Some(Intent::Open("浏览器".into()))
        );
        assert_eq!(
            message_intent(&message("Open Google Chrome.")),
            Some(Intent::Open("Google Chrome".into()))
        );
        for text in [
            "别列出当前运行的桌面应用",
            "列出当前运行的桌面应用，只列三个",
            "列出当前运行的桌面应用然后打开邮件",
            "List running apps and close Mail.",
            "打开浏览器，然后访问网站",
            "打开 https://example.com",
        ] {
            assert_eq!(message_intent(&message(text)), None, "{text}");
        }
        for field in ["attachments", "commands", "contextIds", "mentionIds"] {
            let mut user = message("列出正在运行的应用");
            user[field] = json!(["extra"]);
            assert_eq!(message_intent(&user), None, "{field}");
        }
        let mut user = message("列出正在运行的应用");
        user["blocks"]
            .as_array_mut()
            .unwrap()
            .push(json!({"type":"reference"}));
        assert_eq!(message_intent(&user), None);
    }
}
