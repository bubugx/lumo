//! Cursor exposes a read-only catalog command. Opening an ACP session just to
//! list models adds authentication and session-creation round trips.
use crate::types::Agent;
use serde_json::{json, Value};
use std::process::Stdio;
use tokio::{process::Command, time::Duration};

async fn query_output(
    command: &mut Command,
    deadline: Duration,
) -> Result<std::process::Output, String> {
    crate::cli_process::output(command, deadline)
        .await
        .map_err(|error| {
            if error == "CLI 查询超时" {
                "Cursor 模型目录请求超时，请检查 Cursor 服务网络；可继续使用 CLI 默认模型或稍后刷新"
                    .into()
            } else {
                error
            }
        })
}

pub fn is_cursor(agent: &Agent) -> bool {
    agent.protocol == "acp" && agent.id == "cursor"
}

pub async fn discover(agent: &Agent, cwd: &str, path: &str) -> Result<Vec<Value>, String> {
    let args: Vec<_> = agent
        .args
        .iter()
        .filter(|arg| arg.as_str() != "acp")
        .collect();
    let mut command = Command::new(&agent.command);
    command
        .args(args)
        .arg("models")
        .current_dir(cwd)
        .env("PATH", path)
        .envs(&agent.env)
        .env("NO_COLOR", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let output = query_output(&mut command, Duration::from_secs(12)).await?;
    if !output.status.success() {
        let error = String::from_utf8_lossy(&output.stderr).to_lowercase();
        if [
            "not logged",
            "log in",
            "login",
            "unauthorized",
            "authentication",
        ]
        .iter()
        .any(|text| error.contains(text))
        {
            return Err(
                "Cursor 尚未登录或登录已过期，请在「设置 → Agents → Cursor → 账号」中登录后刷新模型列表"
                    .into(),
            );
        }
        return Err(
            "Cursor 模型目录读取失败，请在终端运行 cursor-agent models 检查 CLI 版本和网络连接"
                .into(),
        );
    }
    let models = parse(&String::from_utf8_lossy(&output.stdout));
    if models.is_empty() {
        return Err(
            "Cursor CLI 未返回可识别的模型目录，请更新 CLI 后刷新；仍可使用 CLI 默认模型".into(),
        );
    }
    Ok(models)
}

fn plain(text: &str) -> String {
    let mut chars = text.chars().peekable();
    let mut result = String::new();
    while let Some(ch) = chars.next() {
        if ch == '\u{1b}' && chars.peek() == Some(&'[') {
            chars.next();
            for part in chars.by_ref() {
                if ('@'..='~').contains(&part) {
                    break;
                }
            }
        } else if !ch.is_control() || ch == '\n' {
            result.push(ch);
        }
    }
    result
}
fn parse(text: &str) -> Vec<Value> {
    let mut seen = std::collections::HashSet::new();
    plain(text).lines().filter_map(|line| {
        let (id, label) = line.trim().split_once(" - ")?;
        if id.is_empty() || id.len() > 200 || !id.chars().all(|ch| ch.is_ascii_alphanumeric() || "-_./:[]=,".contains(ch)) || !seen.insert(id.to_string()) { return None; }
        let label = label.trim();
        if label.is_empty() { return None; }
        let is_default = label.ends_with("(current, default)") || label.ends_with("(default)");
        let name = [" (current, default)", " (default)", " (current)"].iter()
            .find_map(|suffix| label.strip_suffix(suffix)).unwrap_or(label).replace('\u{200b}', "");
        Some(json!({"id":id,"name":name,"description":"","isDefault":is_default,"supportedReasoningEfforts":[]}))
    }).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(unix)]
    #[tokio::test]
    async fn timed_out_query_is_reaped_and_output_is_bounded() {
        // Store the actual PID in a file so the timeout result cannot hide a
        // still-running child behind a dropped output future.
        let file = std::env::temp_dir().join(format!("lumo-query-pid-{}", uuid::Uuid::new_v4()));
        let mut command = Command::new("/bin/sh");
        command
            .args(["-c", "printf '%s' $$ > \"$1\"; exec sleep 30", "qa-query"])
            .arg(&file)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        let error = query_output(&mut command, Duration::from_millis(300))
            .await
            .unwrap_err();
        assert!(error.contains("超时"));
        let pid: i32 = std::fs::read_to_string(&file).unwrap().parse().unwrap();
        assert_eq!(
            unsafe { libc::kill(pid, 0) },
            -1,
            "query child survived timeout"
        );
        assert_eq!(
            std::io::Error::last_os_error().raw_os_error(),
            Some(libc::ESRCH)
        );
        std::fs::remove_file(file).unwrap();
        let mut command = Command::new("/bin/sh");
        command
            .args(["-c", "head -c 1048577 /dev/zero"])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        assert!(query_output(&mut command, Duration::from_secs(3))
            .await
            .unwrap_err()
            .contains("大小限制"));
    }
    #[test]
    fn parses_cursor_catalog_without_header_tips_or_terminal_escapes() {
        let models = parse("Available models\n\n\x1b[32mauto - Auto (current, default)\x1b[0m\ncomposer-2.5 - Composer 2.5\ncomposer-2.5 - duplicate\nTip: use --model <id> to switch.\n");
        assert_eq!(models.len(), 2);
        assert_eq!(models[0]["id"], "auto");
        assert_eq!(models[0]["name"], "Auto");
        assert_eq!(models[0]["isDefault"], true);
        assert_eq!(models[1]["isDefault"], false);
        assert!(parse("Not logged in\n").is_empty());
    }
}
