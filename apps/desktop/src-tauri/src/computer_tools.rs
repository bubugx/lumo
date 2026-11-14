//! Typed, permission-bound native app tools. Desktop automation never evaluates agent scripts.
#[cfg(target_os = "macos")]
mod macos;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex, OnceLock},
    time::{Duration, Instant},
};
use tauri::AppHandle;
#[derive(Clone)]
struct Snapshot {
    at: Instant,
    bundle: String,
    pid: Value,
    nodes: Vec<Value>,
}
static OPERATIONS: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();
static SNAPSHOTS: OnceLock<Mutex<HashMap<String, Snapshot>>> = OnceLock::new();
pub fn tools() -> Vec<Value> {
    let mut tools = vec![
        json!({"name":"computer_apps","description":"列出本机正在运行的桌面应用。当前支持 macOS。先查看真实应用再操作，不得猜测界面。需要会话授权。","inputSchema":{"type":"object","properties":{},"additionalProperties":false}}),
        json!({"name":"computer_activate","description":"把已运行的指定应用切换到前台。bundleId 来自 computer_apps。","inputSchema":{"type":"object","properties":{"bundleId":{"type":"string"}},"required":["bundleId"],"additionalProperties":false}}),
        json!({"name":"computer_snapshot","description":"读取指定应用实际界面与可交互节点。返回的节点 id 仅在本次任务最近一次快照中有效，5 分钟过期；操作后重新读取。需要 macOS 辅助功能授权。","inputSchema":{"type":"object","properties":{"bundleId":{"type":"string"}},"required":["bundleId"],"additionalProperties":false}}),
        json!({"name":"computer_click","description":"点击最近 computer_snapshot 返回的界面节点。只支持真实可点击的辅助功能控件。","inputSchema":{"type":"object","properties":{"id":{"type":"string"}},"required":["id"],"additionalProperties":false}}),
        json!({"name":"computer_fill","description":"填写最近 computer_snapshot 返回的文本控件，支持中文。不能填写密码框。","inputSchema":{"type":"object","properties":{"id":{"type":"string"},"text":{"type":"string","maxLength":20000}},"required":["id","text"],"additionalProperties":false}}),
        json!({"name":"computer_key","description":"向指定应用发送快捷键。key: enter/tab/escape/backspace/delete/left/right/up/down/space/home/end/pageup/pagedown 或单个英文字母数字；modifiers 可选 command/control/option/shift。","inputSchema":{"type":"object","properties":{"bundleId":{"type":"string"},"key":{"type":"string"},"modifiers":{"type":"array","items":{"type":"string","enum":["command","control","option","shift"]},"maxItems":4}},"required":["bundleId","key"],"additionalProperties":false}}),
        json!({"name":"computer_screenshot","description":"读取当前电脑主屏幕真实截图，供检查应用排版。可能包含其他窗口，需要会话授权和 macOS 屏幕录制授权。","inputSchema":{"type":"object","properties":{},"additionalProperties":false}}),
    ];
    if !cfg!(target_os = "macos") {
        tools.clear();
    }
    tools
}
#[cfg(target_os = "macos")]
async fn script(request: &Value) -> Result<Value, String> {
    use tokio::process::Command;
    let output = tokio::time::timeout(
        Duration::from_secs(20),
        Command::new("/usr/bin/osascript")
            .args([
                "-l",
                "JavaScript",
                "-e",
                include_str!("computer_tools/macos.js"),
                &request.to_string(),
            ])
            .kill_on_drop(true)
            .output(),
    )
    .await
    .map_err(|_| "读取应用界面超时，请关闭系统弹窗或检查辅助功能权限后重试")?
    .map_err(|_| "无法启动系统应用操作接口")?;
    if !output.status.success() {
        let message = String::from_utf8_lossy(&output.stderr);
        if message.contains("-1743") || message.contains("-1719") || message.contains("not allowed")
        {
            return Err("系统未授权应用操作。请在系统设置 → 隐私与安全性 → 自动化及辅助功能中允许 Lumo，然后重试。".into());
        }
        return Err(format!(
            "应用操作失败：{}",
            message.chars().take(800).collect::<String>()
        ));
    }
    serde_json::from_slice(&output.stdout).map_err(|_| "应用没有返回有效的界面数据".into())
}
#[cfg(not(target_os = "macos"))]
async fn script(_request: &Value) -> Result<Value, String> {
    Err("当前系统暂不支持内置桌面应用自动化，请使用已配置的电脑操作 MCP。".into())
}
pub async fn dispatch(
    _app: &AppHandle,
    run: Arc<crate::engine::Process>,
    method: &str,
    args: &Value,
) -> Result<Value, String> {
    if !cfg!(target_os = "macos") {
        return Err("当前系统暂不支持内置桌面应用自动化".into());
    }
    let action = method.strip_prefix("computer_").ok_or("未知电脑工具")?;
    if ![
        "apps",
        "activate",
        "snapshot",
        "click",
        "fill",
        "key",
        "screenshot",
    ]
    .contains(&action)
    {
        return Err("未知电脑工具".into());
    }
    let mut request = args.clone();
    if !request.is_object() {
        request = json!({});
    }
    request["action"] = json!(if action == "apps" { "list" } else { action });
    let key = run.request.run_id.clone();
    if ["click", "fill"].contains(&action) {
        let id = args["id"].as_str().ok_or("缺少界面节点 id")?;
        let (token, index) = id
            .rsplit_once(':')
            .ok_or("节点标识无效，请重新读取应用界面")?;
        let map = SNAPSHOTS
            .get_or_init(Default::default)
            .lock()
            .map_err(|_| "界面快照不可用")?;
        let snap = map
            .get(&format!("{key}:{token}"))
            .filter(|s| s.at.elapsed() < Duration::from_secs(300))
            .ok_or("界面快照已失效，请重新读取应用界面")?;
        let node = snap
            .nodes
            .get(index.parse::<usize>().map_err(|_| "节点编号无效")?)
            .ok_or("节点不存在")?;
        request["bundleId"] = json!(snap.bundle);
        request["pid"] = snap.pid.clone();
        request["path"] = node["path"].clone();
        request["identity"] =
            json!({"role":node["role"],"name":node["name"],"description":node["description"]});
    }
    if !["apps", "screenshot"].contains(&action) {
        request["bundleId"]
            .as_str()
            .filter(|s| {
                !s.is_empty()
                    && s.len() <= 255
                    && s.bytes()
                        .all(|c| c.is_ascii_alphanumeric() || b".-_".contains(&c))
            })
            .ok_or("应用 bundleId 无效，请使用 computer_apps 返回的标识")?;
    }
    if action == "fill"
        && args["text"]
            .as_str()
            .is_none_or(|s| s.chars().count() > 20000)
    {
        return Err("文本无效或超过 20000 字".into());
    }
    run.authorize_host_operation("操作电脑应用", json!({"tool":method,"input":args}))
        .await?;
    let _exclusive = OPERATIONS.get_or_init(Default::default).lock().await;
    if *run.done.borrow() {
        return Err("任务已结束".into());
    }
    if action == "screenshot" {
        return screenshot().await;
    }
    let mut result = script(&request).await?;
    #[cfg(target_os = "macos")]
    if ["snapshot", "click", "fill", "key"].contains(&action) {
        let pid = result["app"]["pid"].as_i64().ok_or("应用进程标识无效")? as i32;
        let input = request.clone();
        let value = tauri::async_runtime::spawn_blocking(move || macos::execute(pid, &input))
            .await
            .map_err(|_| "应用操作任务中断")??;
        result
            .as_object_mut()
            .unwrap()
            .extend(value.as_object().unwrap().clone());
    }
    if action == "snapshot" {
        let token = uuid::Uuid::new_v4().to_string();
        let nodes = result["nodes"]
            .as_array()
            .cloned()
            .ok_or("应用没有返回界面节点")?;
        let mut map = SNAPSHOTS
            .get_or_init(Default::default)
            .lock()
            .map_err(|_| "界面快照不可用")?;
        map.retain(|k, s| {
            !k.starts_with(&format!("{key}:")) && s.at.elapsed() < Duration::from_secs(300)
        });
        if map.len() >= 128 {
            map.clear();
        }
        map.insert(
            format!("{key}:{token}"),
            Snapshot {
                at: Instant::now(),
                bundle: request["bundleId"].as_str().unwrap().into(),
                pid: result["app"]["pid"].clone(),
                nodes: nodes.clone(),
            },
        );
        result["nodes"] = Value::Array(
            nodes
                .into_iter()
                .enumerate()
                .map(|(i, mut n)| {
                    n.as_object_mut().unwrap().remove("path");
                    n["id"] = json!(format!("{token}:{i}"));
                    n
                })
                .collect(),
        );
    }
    if ["activate", "click", "fill", "key"].contains(&action) {
        SNAPSHOTS
            .get_or_init(Default::default)
            .lock()
            .map_err(|_| "界面快照不可用")?
            .retain(|k, _| !k.starts_with(&format!("{key}:")));
    }
    Ok(result)
}
#[cfg(target_os = "macos")]
async fn screenshot() -> Result<Value, String> {
    use base64::Engine;
    let path = std::env::temp_dir().join(format!("lumo-screen-{}.png", uuid::Uuid::new_v4()));
    let result=async {
        let output=tokio::time::timeout(Duration::from_secs(10),tokio::process::Command::new("/usr/sbin/screencapture").args(["-x","-m"]).arg(&path).kill_on_drop(true).output()).await.map_err(|_|"屏幕截图超时")?.map_err(|_|"无法调用系统截图")?;
        if !output.status.success(){return Err("无法读取屏幕，请在系统设置 → 隐私与安全性 → 屏幕录制中允许 Lumo，然后重试。".to_string());}
        let data=tokio::fs::read(&path).await.map_err(|_|"系统未返回截图")?;
        let bytes=tauri::async_runtime::spawn_blocking(move||{
            let image=image::load_from_memory(&data).map_err(|_|"无法读取截图")?.thumbnail(1600,1200);
            let mut out=std::io::Cursor::new(Vec::new());image.write_to(&mut out,image::ImageFormat::Png).map_err(|_|"无法编码截图")?;Ok::<_,String>(out.into_inner())
        }).await.map_err(|_|"截图处理失败")??;
        Ok(json!({"image":{"mimeType":"image/png","data":base64::engine::general_purpose::STANDARD.encode(bytes)},"captured":true}))
    }.await;
    let _ = tokio::fs::remove_file(path).await;
    result
}
#[cfg(not(target_os = "macos"))]
async fn screenshot() -> Result<Value, String> {
    Err("当前系统不支持内置截图".into())
}
