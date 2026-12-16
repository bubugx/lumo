//! Typed, permission-bound native app tools. Desktop automation never evaluates agent scripts.
#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
mod permissions;
#[cfg(target_os = "macos")]
mod screenshot;
pub(crate) mod skydive;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex, OnceLock},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager};
#[derive(Clone)]
struct Snapshot {
    at: Instant,
    bundle: String,
    pid: Value,
    nodes: Vec<Value>,
    skydive: bool,
}
static OPERATIONS: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();
static SNAPSHOTS: OnceLock<Mutex<HashMap<String, Snapshot>>> = OnceLock::new();
fn schemas() -> &'static Vec<Value> {
    static SCHEMAS: OnceLock<Vec<Value>> = OnceLock::new();
    SCHEMAS.get_or_init(build_schemas)
}
pub fn tools() -> Vec<Value> {
    schemas().clone()
}
fn build_schemas() -> Vec<Value> {
    let mut tools = vec![
        json!({"name":"computer_apps","description":"列出本机正在运行的桌面应用。当前支持 macOS。先查看真实应用再操作，不得猜测界面。需要会话授权。","inputSchema":{"type":"object","properties":{},"additionalProperties":false}}),
        json!({"name":"computer_activate","description":"把已运行的指定应用切换到前台。bundleId 来自 computer_apps。","inputSchema":{"type":"object","properties":{"bundleId":{"type":"string"}},"required":["bundleId"],"additionalProperties":false}}),
        json!({"name":"computer_snapshot","description":"读取指定应用实际界面与可交互节点。返回的节点 id 仅在本次任务最近一次快照中有效，5 分钟过期；操作后重新读取。需要 macOS 辅助功能授权。","inputSchema":{"type":"object","properties":{"bundleId":{"type":"string"}},"required":["bundleId"],"additionalProperties":false}}),
        json!({"name":"computer_click","description":"点击最近 computer_snapshot 返回的界面节点。只支持真实可点击的辅助功能控件。","inputSchema":{"type":"object","properties":{"id":{"type":"string"}},"required":["id"],"additionalProperties":false}}),
        json!({"name":"computer_fill","description":"填写最近 computer_snapshot 返回的文本控件，支持中文。不能填写密码框。","inputSchema":{"type":"object","properties":{"id":{"type":"string"},"text":{"type":"string","maxLength":20000}},"required":["id","text"],"additionalProperties":false}}),
        json!({"name":"computer_key","description":"向指定应用发送快捷键。key: enter/tab/escape/backspace/delete/left/right/up/down/space/home/end/pageup/pagedown 或单个英文字母数字；modifiers 可选 command/control/option/shift。","inputSchema":{"type":"object","properties":{"bundleId":{"type":"string"},"key":{"type":"string"},"modifiers":{"type":"array","items":{"type":"string","enum":["command","control","option","shift"]},"maxItems":4}},"required":["bundleId","key"],"additionalProperties":false}}),
        json!({"name":"computer_screenshot","description":"读取当前电脑主屏幕真实截图，供检查应用排版。可能包含其他窗口，需要会话授权和 macOS 屏幕录制授权。","inputSchema":{"type":"object","properties":{},"additionalProperties":false}}),
    ];
    tools.push(json!({"name":"computer_batch","description":"Skydive 插件启用后，按顺序执行最多 16 步 click/fill/key/activate，减少 Agent 往返。节点 id 来自同一最近快照，每步重新核验；失败立即停止，返回 completed 与 failedIndex，绝不自动重试。snapshotBundleId 指定执行后要读取的应用。", "inputSchema":{"type":"object","properties":{"steps":{"type":"array","minItems":1,"maxItems":16,"items":{"type":"object","properties":{"action":{"type":"string","enum":["click","fill","key","activate"]},"id":{"type":"string"},"text":{"type":"string","maxLength":20000},"bundleId":{"type":"string"},"key":{"type":"string"},"modifiers":{"type":"array","maxItems":4,"items":{"type":"string","enum":["command","control","option","shift"]}}},"required":["action"],"additionalProperties":false}},"snapshotBundleId":{"type":"string"}},"required":["steps"],"additionalProperties":false}}));
    for tool in &mut tools {
        if tool["name"] != "computer_batch" && tool["name"] != "computer_screenshot" {
            tool["inputSchema"]["properties"]["backend"] = json!({"type":"string","enum":["auto","computer-use"],"description":"默认 auto：Skydive 插件启用时优先原生后台执行。后台操作不兼容时可显式使用 computer-use 前台兜底，先读取界面确认状态，勿重放结果不确定的操作。"});
        }
    }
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
                include_str!(concat!(env!("OUT_DIR"), "/computer_tools/macos.js")),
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
        if message.contains("-1743") {
            return Err("macOS 拒绝了 Apple Events 自动化请求，请在系统设置 → 隐私与安全性 → 自动化中允许当前运行的 Lumo。".into());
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
fn installed(app: &AppHandle) -> bool {
    let hub = app.state::<crate::Hub>();
    skydive::enabled_at(&hub.file)
}

pub async fn dispatch(
    app: &AppHandle,
    run: Arc<crate::engine::Process>,
    method: &str,
    args: &Value,
) -> Result<Value, String> {
    let spec = schemas()
        .iter()
        .find(|t| t["name"] == method)
        .ok_or("未知电脑工具")?;
    crate::plugin_tools::validate_input(&spec["inputSchema"], args, 0)?;
    if method != "computer_batch" {
        authorize(&run, method, args).await?;
        let _exclusive = OPERATIONS.get_or_init(Default::default).lock().await;
        return dispatch_one(app, run, method, args, false).await;
    }
    if !installed(app) {
        return Err("批量操作需要安装并启用 Skydive 插件；可继续使用单步 computer 工具".into());
    }
    let steps = args["steps"].as_array().ok_or("缺少 steps")?;
    // Validate every step before the first mutation; no partial execution for bad input.
    for step in steps {
        let name = format!("computer_{}", step["action"].as_str().unwrap_or(""));
        let input = step_args(step);
        let spec = schemas()
            .iter()
            .find(|t| t["name"] == name)
            .ok_or("批量步骤无效")?;
        crate::plugin_tools::validate_input(&spec["inputSchema"], &input, 0)?;
    }
    authorize(&run, method, args).await?;
    let _exclusive = OPERATIONS.get_or_init(Default::default).lock().await;
    let mut completed = Vec::new();
    let mut failure = None;
    for (index, step) in steps.iter().enumerate() {
        let method = format!("computer_{}", step["action"].as_str().unwrap());
        match dispatch_one(app, run.clone(), &method, &step_args(step), true).await {
            Ok(result) => completed.push(json!({"index":index,"result":result})),
            Err(error) => {
                failure = Some((index, error));
                break;
            }
        }
    }
    invalidate(&run.request.run_id)?;
    let observation = if let Some(bundle) = args["snapshotBundleId"].as_str() {
        match dispatch_one(
            app,
            run.clone(),
            "computer_snapshot",
            &json!({"bundleId":bundle}),
            false,
        )
        .await
        {
            Ok(value) => value,
            Err(error) => json!({"error":error}),
        }
    } else {
        Value::Null
    };
    Ok(
        json!({"backend":"skydive","completed":completed,"ok":failure.is_none(),
        "failedIndex":failure.as_ref().map(|f|f.0),"error":failure.map(|f|f.1),"observation":observation,
        "next":"检查 completed 和最新界面；失败步骤及后续步骤未自动重试"}),
    )
}
async fn authorize(run: &crate::engine::Process, method: &str, args: &Value) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    if method == "computer_screenshot" {
        return run.authorize_screen_capture().await;
    }
    run.authorize_host_operation("操作电脑应用", json!({"tool":method,"input":args}))
        .await
}
fn step_args(step: &Value) -> Value {
    let mut args = step.clone();
    args.as_object_mut().unwrap().remove("action");
    args
}
fn invalidate(run: &str) -> Result<(), String> {
    SNAPSHOTS
        .get_or_init(Default::default)
        .lock()
        .map_err(|_| "界面快照不可用")?
        .retain(|k, _| !k.starts_with(&format!("{run}:")));
    Ok(())
}
async fn dispatch_one(
    app: &AppHandle,
    run: Arc<crate::engine::Process>,
    method: &str,
    args: &Value,
    preserve: bool,
) -> Result<Value, String> {
    let started = Instant::now();
    let mut fast = args["backend"] != "computer-use";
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
        fast = fast && snap.skydive;
        request["bundleId"] = json!(snap.bundle);
        request["pid"] = snap.pid.clone();
        request["path"] = node["path"].clone();
        request["identity"] = json!({"role":node["role"],"subrole":node["subrole"],"name":node["name"],"description":node["description"],"identifier":node["identifier"],"placeholder":node["placeholder"]});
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
    #[cfg(target_os = "macos")]
    if ["snapshot", "click", "fill", "key"].contains(&action) {
        macos::check_permission()?;
    }
    // Read committed provider state once here; do not retain an enabled decision
    // across calls. Batch steps each recheck, including after an approval wait.
    let enabled = installed(app);
    if preserve && !enabled {
        return Err("Skydive 插件已停用".into());
    }
    fast = fast && enabled;
    if *run.done.borrow() || *run.cancel.borrow() {
        return Err("任务已结束".into());
    }
    #[cfg(target_os = "macos")]
    if action == "screenshot" {
        return screenshot::screenshot().await;
    }
    let mut fallback_reason: Option<String> = None;
    let mut result;
    #[cfg(target_os = "macos")]
    {
        result = if fast {
            // Interface availability is checked before any operation. Never retry a
            // failed mutation through the legacy lane: it may already have happened.
            let input = request.clone();
            let (sender, receiver) = tokio::sync::oneshot::channel();
            app.run_on_main_thread(move || {
                let _ = sender.send(skydive::workspace(&input));
            })
            .map_err(|_| "原生应用接口调度失败")?;
            match receiver.await.map_err(|_| "原生应用接口任务中断")? {
                Ok(value) => value,
                // A refused activation has posted no AX write or keyboard event.
                // Only this definitive pre-action failure is safe to retry.
                Err(error) if action == "activate" && error == "应用无法切换到前台" => {
                    fast = false;
                    fallback_reason = Some(error);
                    script(&request).await?
                }
                Err(error) => return Err(error),
            }
        } else {
            script(&request).await?
        };
    }
    #[cfg(not(target_os = "macos"))]
    {
        result = script(&request).await?;
    }
    request["compact"] = json!(fast);

    #[cfg(target_os = "macos")]
    if ["snapshot", "click", "fill", "key"].contains(&action) {
        let pid = result["app"]["pid"].as_i64().ok_or("应用进程标识无效")? as i32;
        let input = request.clone();
        let provider_file = app.state::<crate::Hub>().file.clone();
        let executing = run.clone();
        let outcome = tauri::async_runtime::spawn_blocking(move || {
            if *executing.done.borrow() || *executing.cancel.borrow() {
                return Err("任务已结束".into());
            }
            macos::execute(pid, &input, || {
                if *executing.done.borrow() || *executing.cancel.borrow() {
                    return Err("任务已结束".into());
                }
                if fast && !skydive::enabled_at(&provider_file) {
                    return Err("Skydive 插件已停用".into());
                }
                Ok(())
            })
        })
        .await
        .map_err(|_| "应用操作任务中断".to_string())
        .and_then(|r| r);
        if outcome.is_err() && ["click", "fill", "key"].contains(&action) {
            invalidate(&key)?;
        }
        let value = outcome?;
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
                skydive: fast,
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
    if !preserve && ["activate", "click", "fill", "key"].contains(&action) {
        SNAPSHOTS
            .get_or_init(Default::default)
            .lock()
            .map_err(|_| "界面快照不可用")?
            .retain(|k, _| !k.starts_with(&format!("{key}:")));
    }
    result["backend"] = json!(if fast { "skydive" } else { "computer-use" });
    if let Some(reason) = fallback_reason {
        result["fallbackReason"] = json!(reason);
    }
    result["durationMs"] = json!(started.elapsed().as_secs_f64() * 1000.0);
    Ok(result)
}
