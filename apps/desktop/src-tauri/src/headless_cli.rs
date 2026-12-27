use crate::{
    cli::{self, Output},
    headless_host,
};
use clap::{value_parser, Arg, ArgAction, ArgMatches, Command};
use serde_json::{json, Value};
use std::{
    path::{Path, PathBuf},
    process::{Command as ProcessCommand, ExitStatus, Stdio},
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpStream,
};

const MAX_FRAME: usize = 4 * 1024 * 1024;

pub(crate) fn command(group: Command) -> Command {
    group
        .about("Start and inspect the background Lumo Host")
        .subcommand_required(true)
        .subcommand(
            Command::new("start")
                .about("Start a user Host without opening a client window")
                .arg(
                    Arg::new("foreground")
                        .long("foreground")
                        .action(ArgAction::SetTrue),
                ),
        )
        .subcommand(Command::new("status").about("Read the local Host health"))
        .subcommand(Command::new("stop").about("Stop the local Host"))
        .subcommand(Command::new("catalog").about("List projects, agents and saved model profiles"))
        .subcommand(
            Command::new("composer")
                .about("List project commands, resources and roles")
                .arg(
                    Arg::new("workspace")
                        .long("workspace")
                        .value_name("PROJECT_ID")
                        .required(true),
                )
                .arg(
                    Arg::new("agent")
                        .long("agent")
                        .value_name("AGENT_ID")
                        .required(true),
                ),
        )
}

pub(crate) fn run(args: &ArgMatches) -> Result<Output, String> {
    let home = crate::user_home::directory()?;
    let root = headless_host::data_root(&home, "studio.lumo.desktop");
    match args.subcommand() {
        Some(("start", args)) => {
            let mut status = ensure_host(&root, args.get_flag("foreground"))?;
            if let Some(fields) = status.as_object_mut() {
                fields.remove("token");
            }
            Ok(output(
                status,
                if args.get_flag("foreground") {
                    "Lumo Host 已停止"
                } else {
                    "Lumo Host 已启动"
                },
            ))
        }
        Some(("status", _)) => {
            let endpoint = endpoint(&root)?;
            let status = cli::block_on(rpc(&endpoint, "host.describe", json!({})))?;
            Ok(output(status, "Lumo Host 正常运行"))
        }
        Some(("stop", _)) => {
            let result = cli::block_on(rpc(&endpoint(&root)?, "host.shutdown", json!({})))?;
            Ok(output(result, "Lumo Host 已请求停止"))
        }
        Some(("catalog", _)) => {
            let result = cli::block_on(rpc(&endpoint(&root)?, "host.catalog", json!({})))?;
            let text = serde_json::to_string_pretty(&result).map_err(|error| error.to_string())?;
            Ok(output(result, &text))
        }
        Some(("composer", args)) => {
            let result = cli::block_on(rpc(
                &endpoint(&root)?,
                "host.composer",
                json!({"workspaceId":args.get_one::<String>("workspace"),"agentId":args.get_one::<String>("agent")}),
            ))?;
            let text = serde_json::to_string_pretty(&result).map_err(|error| error.to_string())?;
            Ok(output(result, &text))
        }
        _ => unreachable!("clap requires a registered host command"),
    }
}

pub(crate) fn run_command(group: Command) -> Command {
    group
        .about("Submit a task to the shared Lumo Host")
        .arg(
            Arg::new("project")
                .long("project")
                .value_name("DIRECTORY")
                .value_parser(value_parser!(PathBuf))
                .required(true),
        )
        .arg(Arg::new("agent").long("agent").value_name("AGENT"))
        .arg(
            Arg::new("profile")
                .long("profile")
                .value_name("PROFILE_ID")
                .help("Select a saved model profile")
                .conflicts_with_all(["model", "role"]),
        )
        .arg(
            Arg::new("model")
                .long("model")
                .value_name("MODEL_ID")
                .help("Select an agent's native model")
                .conflicts_with("role"),
        )
        .arg(
            Arg::new("role")
                .long("role")
                .value_name("ROLE_ID")
                .help("Address one configured role"),
        )
        .arg(
            Arg::new("resource")
                .long("resource")
                .value_name("REFERENCE_ID")
                .help("Reference a resource from host composer (repeatable)")
                .action(ArgAction::Append),
        )
        .arg(
            Arg::new("follow")
                .long("follow")
                .default_value("true")
                .value_parser(value_parser!(bool)),
        )
        .arg(Arg::new("prompt").required(true))
}

pub(crate) fn run_task(args: &ArgMatches) -> Result<Output, String> {
    let home = crate::user_home::directory()?;
    let root = headless_host::data_root(&home, "studio.lumo.desktop");
    let endpoint = ensure_host(&root, false)?;
    let project = dunce::canonicalize(
        args.get_one::<PathBuf>("project")
            .expect("project is required"),
    )
    .map_err(|error| format!("无法打开项目目录：{error}"))?;
    if !project.is_dir() {
        return Err("项目路径不是目录".into());
    }
    let projects = cli::block_on(rpc(&endpoint, "project.list", json!({})))?;
    let project = if let Some(project) = projects["projects"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|value| value["path"] == project.to_string_lossy().as_ref())
        .cloned()
    {
        project
    } else {
        let name = project
            .file_name()
            .and_then(|value| value.to_str())
            .unwrap_or("Project");
        cli::block_on(rpc(
            &endpoint,
            "project.create",
            json!({
                "requestId": uuid::Uuid::new_v4().to_string(),
                "name": name,
                "path": project,
            }),
        ))?
    };
    let catalog = cli::block_on(rpc(&endpoint, "host.catalog", json!({})))?;
    let agent = args
        .get_one::<String>("agent")
        .cloned()
        .or_else(|| {
            catalog["agents"]
                .as_array()?
                .first()?
                .get("id")?
                .as_str()
                .map(str::to_owned)
        })
        .ok_or("Host 上没有可用 Agent，请先在桌面设置中安装或配置 Agent")?;
    let run_id = uuid::Uuid::new_v4().to_string();
    let mut mentions: Vec<String> = args
        .get_many::<String>("resource")
        .into_iter()
        .flatten()
        .map(|id| {
            if id.starts_with("resource:") {
                id.clone()
            } else {
                format!("resource:{id}")
            }
        })
        .collect();
    mentions.extend(args.get_one::<String>("role").cloned());
    if catalog["composerCatalog"] != true
        && (!mentions.is_empty() || args.contains_id("model") || args.contains_id("profile"))
    {
        return Err("当前运行的 Host 版本未支持模型或引用选择，请用新版 Lumo 重启 Host".into());
    }
    let mut payload = json!({
        "requestId": run_id,
        "workspaceId": project["id"],
        "agentId": agent,
        "text": args.get_one::<String>("prompt").expect("prompt is required"),
        "mentionIds": mentions,
    });
    for (flag, key) in [("profile", "profileId"), ("model", "nativeModel")] {
        if let Some(value) = args.get_one::<String>(flag) {
            payload[key] = json!(value);
        }
    }
    let accepted = cli::block_on(rpc(&endpoint, "run.submit", payload))?;
    if !args.get_one::<bool>("follow").copied().unwrap_or(true) {
        return Ok(output(accepted, "任务已提交"));
    }
    let task = cli::block_on(wait_for_task(&endpoint, &accepted["runId"]))?;
    let summary = match task["status"].as_str() {
        Some("completed") => "任务已完成",
        Some("approval") => "任务等待审批",
        Some("cancelled" | "interrupted") => "任务已中断",
        _ => "任务执行失败",
    };
    let text = task["result"]["text"]
        .as_str()
        .filter(|text| !text.is_empty())
        .map_or_else(|| summary.to_owned(), |body| format!("{summary}\n{body}"));
    Ok(output(task, &text))
}

fn output(data: Value, text: &str) -> Output {
    Output {
        data,
        text: text.into(),
    }
}

fn endpoint(root: &Path) -> Result<Value, String> {
    let endpoint = headless_host::endpoint(root)?;
    if endpoint["transport"] != "tcp-loopback" || endpoint["protocol"] != 1 {
        return Err("Host 端点协议不受支持".into());
    }
    Ok(endpoint)
}

fn ensure_host(root: &Path, foreground: bool) -> Result<Value, String> {
    if let Ok(endpoint) = endpoint(root) {
        if cli::block_on(rpc(&endpoint, "host.ping", json!({}))).is_ok() {
            if foreground {
                return Err("本机 Host 已经在运行".into());
            }
            return Ok(endpoint);
        }
    }
    let executable = std::env::current_exe().map_err(|error| error.to_string())?;
    if foreground {
        let status = ProcessCommand::new(&executable)
            .arg("--headless-host")
            .stdin(Stdio::null())
            .status()
            .map_err(|error| format!("无法运行 Lumo Host：{error}"))?;
        if !status.success() {
            return Err(format!("Lumo Host 启动失败：{status}"));
        }
        return Ok(json!({
            "stopped": true,
            "exitCode": status.code(),
        }));
    }
    let mut try_wait = start_background_host(&executable)
        .map_err(|error| format!("无法启动 Lumo Host：{error}"))?;
    for _ in 0..50 {
        if let Ok(endpoint) = endpoint(root) {
            if cli::block_on(rpc(&endpoint, "host.ping", json!({}))).is_ok() {
                return Ok(endpoint);
            }
        }
        if let Some(status) = try_wait().map_err(|error| error.to_string())? {
            return Err(format!("Lumo Host 启动失败：{status}"));
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    Err("等待 Lumo Host 启动超时".into())
}

#[cfg(not(windows))]
fn start_background_host(
    executable: &Path,
) -> std::io::Result<impl FnMut() -> std::io::Result<Option<ExitStatus>>> {
    let mut child = ProcessCommand::new(executable)
        .arg("--headless-host")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()?;
    Ok(move || child.try_wait())
}

#[cfg(windows)]
fn start_background_host(
    executable: &Path,
) -> std::io::Result<impl FnMut() -> std::io::Result<Option<ExitStatus>>> {
    use std::{
        io,
        os::windows::{
            ffi::OsStrExt,
            io::{AsRawHandle, FromRawHandle, OwnedHandle},
            process::ExitStatusExt,
        },
        ptr,
    };
    use windows_sys::Win32::{
        Foundation::{WAIT_OBJECT_0, WAIT_TIMEOUT},
        System::Threading::{
            CreateProcessW, GetExitCodeProcess, WaitForSingleObject, CREATE_NO_WINDOW,
            PROCESS_INFORMATION, STARTUPINFOW,
        },
    };

    let application: Vec<_> = executable.as_os_str().encode_wide().chain([0]).collect();
    let mut command_line: Vec<_> = "lumo --headless-host".encode_utf16().chain([0]).collect();
    let startup = STARTUPINFOW {
        cb: std::mem::size_of::<STARTUPINFOW>() as u32,
        ..Default::default()
    };
    let mut info = PROCESS_INFORMATION::default();
    // Start without inherited handles. Redirecting stdio alone on Windows can
    // leave the terminal's pipeline open until the background Host exits.
    let created = unsafe {
        CreateProcessW(
            application.as_ptr(),
            command_line.as_mut_ptr(),
            ptr::null(),
            ptr::null(),
            0,
            CREATE_NO_WINDOW,
            ptr::null(),
            ptr::null(),
            &startup,
            &mut info,
        )
    };
    if created == 0 {
        return Err(io::Error::last_os_error());
    }
    let process = unsafe { OwnedHandle::from_raw_handle(info.hProcess) };
    drop(unsafe { OwnedHandle::from_raw_handle(info.hThread) });
    Ok(
        move || match unsafe { WaitForSingleObject(process.as_raw_handle(), 0) } {
            WAIT_TIMEOUT => Ok(None),
            WAIT_OBJECT_0 => {
                let mut exit_code = 0;
                if unsafe { GetExitCodeProcess(process.as_raw_handle(), &mut exit_code) } == 0 {
                    return Err(io::Error::last_os_error());
                }
                Ok(Some(ExitStatus::from_raw(exit_code)))
            }
            _ => Err(io::Error::last_os_error()),
        },
    )
}

async fn rpc(endpoint: &Value, method: &str, params: Value) -> Result<Value, String> {
    let host = endpoint["host"].as_str().ok_or("Host 地址无效")?;
    let port = endpoint["port"].as_u64().ok_or("Host 端口无效")? as u16;
    let token = endpoint["token"].as_str().ok_or("Host 令牌无效")?;
    let mut socket = TcpStream::connect((host, port))
        .await
        .map_err(|error| format!("无法连接 Lumo Host：{error}"))?;
    let request = json!({
        "id": uuid::Uuid::new_v4().to_string(),
        "token": token,
        "method": method,
        "params": params,
    });
    let payload = serde_json::to_vec(&request).map_err(|error| error.to_string())?;
    if payload.len() > MAX_FRAME {
        return Err("Host 请求过大".into());
    }
    socket
        .write_u32(payload.len() as u32)
        .await
        .map_err(|error| error.to_string())?;
    socket
        .write_all(&payload)
        .await
        .map_err(|error| error.to_string())?;
    let length = socket.read_u32().await.map_err(|error| error.to_string())? as usize;
    if length == 0 || length > MAX_FRAME {
        return Err("Host 响应帧无效".into());
    }
    let mut bytes = vec![0; length];
    socket
        .read_exact(&mut bytes)
        .await
        .map_err(|error| error.to_string())?;
    let response: Value = serde_json::from_slice(&bytes).map_err(|error| error.to_string())?;
    if let Some(error) = response["error"].as_str() {
        return Err(error.into());
    }
    Ok(response["result"].clone())
}

async fn wait_for_task(endpoint: &Value, run_id: &Value) -> Result<Value, String> {
    for _ in 0..7200 {
        let tasks = rpc(endpoint, "task.list", json!({})).await?;
        if let Some(task) = tasks["tasks"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|task| task["runId"] == *run_id)
        {
            let status = task["status"].as_str().unwrap_or_default();
            if matches!(
                status,
                "completed" | "failed" | "error" | "cancelled" | "interrupted" | "approval"
            ) {
                return Ok(task.clone());
            }
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    Err("等待任务完成超时".into())
}
