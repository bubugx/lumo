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
        .subcommand(Command::new("tasks").about("List submitted tasks and conversation IDs"))
        .subcommand(
            Command::new("history")
                .about("Read a conversation")
                .arg(Arg::new("session").required(true))
                .arg(
                    Arg::new("before")
                        .long("before")
                        .value_parser(value_parser!(u64)),
                )
                .arg(
                    Arg::new("limit")
                        .long("limit")
                        .value_parser(value_parser!(u64)),
                ),
        )
        .subcommand(
            Command::new("work")
                .about("List work delegated by an assistant")
                .arg(Arg::new("session").required(true)),
        )
        .subcommand(
            Command::new("task-status")
                .about("Inspect one run")
                .arg(Arg::new("run").required(true)),
        )
        .subcommand(
            Command::new("cancel")
                .about("Stop a task")
                .arg(Arg::new("id").required(true)),
        )
        .subcommand(
            Command::new("end")
                .about("End a goal or loop")
                .arg(Arg::new("id").required(true)),
        )
        .subcommand(
            Command::new("resume")
                .about("Resume a paused task")
                .arg(Arg::new("id").required(true)),
        )
        .subcommand(
            Command::new("approve")
                .about("Respond to an Agent approval")
                .arg(Arg::new("id").required(true))
                .arg(Arg::new("approval").required(true))
                .arg(
                    Arg::new("allow")
                        .long("allow")
                        .required(true)
                        .value_parser(value_parser!(bool)),
                )
                .arg(Arg::new("run").long("run"))
                .arg(Arg::new("answer").long("answer")),
        )
        .subcommand(
            Command::new("guide")
                .about("Send guidance to a running team")
                .arg(Arg::new("id").required(true))
                .arg(Arg::new("text").required(true)),
        )
        .subcommand(
            Command::new("respond")
                .about("Answer a team interaction")
                .arg(Arg::new("id").required(true))
                .arg(Arg::new("interaction").required(true))
                .arg(Arg::new("answer").long("answer"))
                .arg(
                    Arg::new("allow")
                        .long("allow")
                        .required(true)
                        .value_parser(value_parser!(bool)),
                ),
        )
        .subcommand(
            Command::new("models")
                .about("Discover an Agent's models and saved profiles")
                .arg(Arg::new("agent").long("agent").required(true))
                .arg(Arg::new("workspace").long("workspace"))
                .arg(Arg::new("account").long("account")),
        )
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
        Some(("models", args)) => {
            let mut payload = json!({"agentId":args.get_one::<String>("agent")});
            if let Some(project) = args.get_one::<String>("workspace") {
                payload["workspaceId"] = json!(project);
            }
            if let Some(account) = args.get_one::<String>("account") {
                payload["providerInstanceId"] = json!(account);
            }
            let result = cli::block_on(rpc(&endpoint(&root)?, "host.models", payload))?;
            Ok(output(
                result.clone(),
                &serde_json::to_string_pretty(&result).map_err(|e| e.to_string())?,
            ))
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
        Some((action, args)) => {
            let (method, payload) = match action {
                "tasks" => ("task.list", json!({})),
                "history" => (
                    "session.read",
                    json!({"sessionId":args.get_one::<String>("session"),"before":args.get_one::<u64>("before"),"limit":args.get_one::<u64>("limit")}),
                ),
                "work" => (
                    "assistant.work",
                    json!({"sessionId":args.get_one::<String>("session")}),
                ),
                "task-status" => ("run.status", json!({"runId":args.get_one::<String>("run")})),
                "cancel" => ("run.cancel", json!({"id":args.get_one::<String>("id")})),
                "resume" => ("run.resume", json!({"id":args.get_one::<String>("id")})),
                "end" => (
                    "team.control",
                    json!({"id":args.get_one::<String>("id"),"action":"clear"}),
                ),
                "guide" => (
                    "team.control",
                    json!({"id":args.get_one::<String>("id"),"action":"guide","text":args.get_one::<String>("text")}),
                ),
                "respond" => (
                    "team.control",
                    json!({"id":args.get_one::<String>("id"),"action":"respond","interactionId":args.get_one::<String>("interaction"),"allow":args.get_one::<bool>("allow"),"answer":args.get_one::<String>("answer").cloned().unwrap_or_default()}),
                ),
                "approve" => {
                    let mut payload = json!({"id":args.get_one::<String>("id"),"approvalId":args.get_one::<String>("approval"),"allow":args.get_one::<bool>("allow"),"answer":args.get_one::<String>("answer")});
                    if let Some(run) = args.get_one::<String>("run") {
                        payload["runId"] = json!(run);
                    }
                    ("run.approval", payload)
                }
                _ => unreachable!("clap requires a registered host command"),
            };
            let result = cli::block_on(rpc(&endpoint(&root)?, method, payload))?;
            let text = serde_json::to_string_pretty(&result).map_err(|error| error.to_string())?;
            Ok(output(result, &text))
        }
        None => unreachable!("clap requires a registered host command"),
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
                .required_unless_present("session"),
        )
        .arg(
            Arg::new("session")
                .long("session")
                .value_name("SESSION_ID")
                .help("Continue an existing CLI conversation"),
        )
        .arg(
            Arg::new("mode")
                .long("mode")
                .value_parser(["single", "assistant", "team"])
                .help("Choose execution mode for a new conversation"),
        )
        .arg(Arg::new("agent").long("agent").value_name("AGENT"))
        .arg(
            Arg::new("account")
                .long("account")
                .value_name("INSTANCE_ID"),
        )
        .arg(
            Arg::new("effort")
                .long("effort")
                .value_name("REASONING_EFFORT"),
        )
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
                .help("Reference a resource, file:PATH or directory:PATH from host composer (repeatable)")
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
    let project = args
        .get_one::<PathBuf>("project")
        .map(|path| resolve_project(&endpoint, path))
        .transpose()?;
    let catalog = cli::block_on(rpc(&endpoint, "host.catalog", json!({})))?;
    let agent = args.get_one::<String>("agent").cloned().or_else(|| {
        if args.contains_id("session") {
            None
        } else {
            catalog["agents"]
                .as_array()?
                .first()?
                .get("id")?
                .as_str()
                .map(str::to_owned)
        }
    });
    let run_id = uuid::Uuid::new_v4().to_string();
    let mut mentions: Vec<String> = args
        .get_many::<String>("resource")
        .into_iter()
        .flatten()
        .map(|id| {
            if ["resource:", "file:", "directory:", "message:"]
                .iter()
                .any(|prefix| id.starts_with(prefix))
            {
                id.clone()
            } else {
                format!("resource:{id}")
            }
        })
        .collect();
    mentions.extend(args.get_one::<String>("role").cloned());
    if catalog["conversations"] != true
        && ["session", "mode", "account", "effort"]
            .iter()
            .any(|flag| args.contains_id(flag))
    {
        return Err("当前运行的 Host 版本未支持会话控制，请用新版 Lumo 重启 Host".into());
    }
    if catalog["composerCatalog"] != true
        && (!mentions.is_empty() || args.contains_id("model") || args.contains_id("profile"))
    {
        return Err("当前运行的 Host 版本未支持模型或引用选择，请用新版 Lumo 重启 Host".into());
    }
    let mut payload = json!({
        "requestId": run_id,
        "text": args.get_one::<String>("prompt").expect("prompt is required"),
        "mentionIds": mentions,
    });
    if let Some(project) = project {
        payload["workspaceId"] = project["id"].clone();
    }
    if let Some(agent) = agent {
        payload["agentId"] = json!(agent);
    }
    for (flag, key) in [
        ("session", "sessionId"),
        ("mode", "mode"),
        ("profile", "profileId"),
        ("model", "nativeModel"),
        ("account", "providerInstanceId"),
        ("effort", "reasoningEffort"),
    ] {
        if let Some(value) = args.get_one::<String>(flag) {
            payload[key] = json!(value);
        }
    }
    let accepted = cli::block_on(rpc(&endpoint, "run.submit", payload))?;
    if accepted["conversation"]["executionKind"] == "loop"
        || !args.get_one::<bool>("follow").copied().unwrap_or(true)
    {
        return Ok(output(accepted, "任务已提交"));
    }
    let task = cli::block_on(wait_for_task(&endpoint, &accepted["runId"]))?;
    let summary = match task["status"].as_str() {
        Some("completed") => "任务已完成",
        Some("approval") => "任务等待审批",
        Some("waiting") => "团队等待用户确认",
        Some("paused") => "任务已暂停",
        Some("cancelled" | "interrupted") => "任务已中断",
        _ => "任务执行失败",
    };
    let text = task["result"]["text"]
        .as_str()
        .filter(|text| !text.is_empty())
        .map_or_else(|| summary.to_owned(), |body| format!("{summary}\n{body}"));
    Ok(output(task, &text))
}

pub(crate) fn chat_command(group: Command) -> Command {
    group
        .about("Interactive terminal conversations with the Lumo Host")
        .arg(
            Arg::new("project")
                .long("project")
                .value_parser(value_parser!(PathBuf))
                .required_unless_present("session"),
        )
        .arg(Arg::new("session").long("session"))
        .arg(Arg::new("agent").long("agent"))
        .arg(
            Arg::new("mode")
                .long("mode")
                .value_parser(["single", "assistant", "team"]),
        )
}

const CHAT_HELP: &str = "/help  /new  /open SESSION_ID  /history  /tasks  /status  /work
/model [MODEL_ID|default]  /profile PROFILE_ID  /agent AGENT_ID
/account INSTANCE_ID|default  /effort EFFORT|default  /mode single|assistant|team
/refs [QUERY]  /use REFERENCE_ID  /clear  /approve APPROVAL_ID yes|no [ANSWER]
/resume  /cancel  /end  /guide TEXT  /respond INTERACTION_ID yes|no [ANSWER]  /exit
Other input is sent as a message, including project /commands.";

struct Chat {
    endpoint: Value,
    config: Value,
    session: Option<String>,
    task: Value,
    references: Vec<String>,
}
impl Chat {
    fn call(&self, method: &str, params: Value) -> Result<Value, String> {
        cli::block_on(rpc(&self.endpoint, method, params))
    }
    fn print(value: &Value) -> Result<(), String> {
        println!(
            "{}",
            serde_json::to_string_pretty(value).map_err(|e| e.to_string())?
        );
        Ok(())
    }
    fn open(&mut self, session: &str) -> Result<(), String> {
        let history = self.call("session.read", json!({"sessionId":session}))?;
        let mut config = history["conversation"].clone();
        if !config.is_object() {
            config = json!({"mode":"single","agentId":history["agentId"]});
        }
        if config["profileId"] == "" {
            config["profileId"] = Value::Null;
        }
        config.as_object_mut().unwrap().remove("executionKind");
        config["workspaceId"] = history["workspaceId"].clone();
        self.config = config;
        self.session = Some(session.to_owned());
        self.task = self.call("task.list", json!({}))?["tasks"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|task| task["sessionId"] == session)
            .cloned()
            .unwrap_or(Value::Null);
        self.references.clear();
        Self::print(&history)
    }
    fn show_task(&mut self, wait: bool) -> Result<(), String> {
        if self.task["runId"].is_null() {
            return Err("No current task".into());
        }
        self.task = if wait {
            cli::block_on(wait_for_task(&self.endpoint, &self.task["runId"]))?
        } else {
            self.call("run.status", json!({"runId":self.task["runId"]}))?
        };
        println!(
            "[{}] {}",
            self.task["status"].as_str().unwrap_or("unknown"),
            self.task["result"]["text"].as_str().unwrap_or("")
        );
        if self.task["status"] == "approval" {
            Self::print(&self.task["approvals"])?;
        }
        if self.task["team"].is_object() {
            Self::print(&self.task["team"])?;
        }
        Ok(())
    }
    fn handle(&mut self, line: &str) -> Result<bool, String> {
        let (command, argument) = line.split_once(char::is_whitespace).unwrap_or((line, ""));
        let argument = argument.trim();
        match command {
            "/exit" | "/quit" => return Ok(false),
            "/help" => println!("{CHAT_HELP}"),
            "/new" => {
                self.session = None;
                self.task = Value::Null;
                self.references.clear();
            }
            "/open" if !argument.is_empty() => self.open(argument)?,
            "/history" | "/work" => {
                let session = self.session.as_deref().ok_or("No current conversation")?;
                Self::print(&self.call(
                    if command == "/history" {
                        "session.read"
                    } else {
                        "assistant.work"
                    },
                    json!({"sessionId":session}),
                )?)?;
            }
            "/tasks" => Self::print(&self.call("task.list", json!({}))?)?,
            "/status" => self.show_task(false)?,
            "/refs" => {
                let mut payload = json!({"workspaceId":self.config["workspaceId"],"agentId":self.config["agentId"],"fileQuery":argument});
                if let Some(session) = &self.session {
                    payload["sessionId"] = json!(session);
                }
                Self::print(&self.call("host.composer", payload)?)?;
            }
            "/model" if argument.is_empty() => {
                let mut payload = json!({"workspaceId":self.config["workspaceId"],"agentId":self.config["agentId"]});
                if self.config["providerInstanceId"].is_string() {
                    payload["providerInstanceId"] = self.config["providerInstanceId"].clone();
                }
                Self::print(&self.call("host.models", payload)?)?;
            }
            "/agent" | "/model" | "/profile" | "/account" | "/effort" if !argument.is_empty() => {
                if self.config["mode"] != "single" {
                    return Err(
                        "Model settings are provided by the saved Assistant or roles".into(),
                    );
                }
                let field = match command {
                    "/agent" => "agentId",
                    "/model" => "nativeModel",
                    "/profile" => "profileId",
                    "/account" => "providerInstanceId",
                    _ => "reasoningEffort",
                };
                if command == "/agent" {
                    for key in [
                        "nativeModel",
                        "profileId",
                        "providerInstanceId",
                        "reasoningEffort",
                    ] {
                        self.config[key] = Value::Null;
                    }
                } else if command == "/model" {
                    self.config["profileId"] = Value::Null;
                } else if command == "/profile" {
                    self.config["nativeModel"] = Value::Null;
                }
                self.config[field] = if argument == "default" && command != "/agent" {
                    Value::Null
                } else {
                    json!(argument)
                };
                Self::print(&self.config)?;
            }
            "/mode" => {
                if self.session.is_some() {
                    return Err("Use /new before changing mode".into());
                }
                if !matches!(argument, "single" | "assistant" | "team") {
                    return Err("Choose single, assistant or team".into());
                }
                self.config["mode"] = json!(argument);
            }
            "/use" if !argument.is_empty() => {
                if self.references.len() >= 30 {
                    return Err("At most 30 references per message".into());
                }
                self.references.push(argument.into());
                Self::print(&json!(self.references))?;
            }
            "/clear" => self.references.clear(),
            "/approve" | "/respond" => {
                let id = self.task["id"].as_str().ok_or("No current task")?;
                let mut parts = argument.splitn(3, ' ');
                let approval = parts
                    .next()
                    .filter(|id| !id.is_empty())
                    .ok_or("Missing approval/interaction ID")?;
                let allow = match parts.next() {
                    Some("yes") => true,
                    Some("no") => false,
                    _ => return Err("Choose yes or no".into()),
                };
                let answer = parts.next().unwrap_or("");
                if command == "/approve" {
                    let run = self.task["approvals"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .find(|item| item["id"] == approval)
                        .and_then(|item| item["runId"].as_str())
                        .ok_or("Refresh /status to read the approval")?;
                    self.call("run.approval",json!({"id":id,"approvalId":approval,"runId":run,"allow":allow,"answer":answer}))?;
                } else {
                    self.call("team.control",json!({"id":id,"action":"respond","interactionId":approval,"allow":allow,"answer":answer}))?;
                }
                self.show_task(self.task["conversation"]["executionKind"] != "loop")?;
            }
            "/resume" | "/cancel" | "/end" | "/guide" => {
                let id = self.task["id"].as_str().ok_or("No current task")?;
                let (method, payload) = match command {
                    "/resume" => ("run.resume", json!({"id":id})),
                    "/cancel" => ("run.cancel", json!({"id":id})),
                    "/end" => ("team.control", json!({"id":id,"action":"clear"})),
                    _ => (
                        "team.control",
                        json!({"id":id,"action":"guide","text":argument}),
                    ),
                };
                self.call(method, payload)?;
                self.show_task(
                    command == "/resume" && self.task["conversation"]["executionKind"] != "loop",
                )?;
            }
            _ => {
                let mut payload = self.config.clone();
                if payload["mode"] != "single" {
                    for key in [
                        "nativeModel",
                        "profileId",
                        "providerInstanceId",
                        "reasoningEffort",
                    ] {
                        payload.as_object_mut().unwrap().remove(key);
                    }
                }
                if let Some(session) = &self.session {
                    payload["sessionId"] = json!(session);
                }
                payload["requestId"] = json!(uuid::Uuid::new_v4().to_string());
                payload["text"] = json!(line);
                payload["mentionIds"] = json!(self.references);
                let receipt = self.call("run.submit", payload)?;
                self.session = receipt["sessionId"].as_str().map(str::to_owned);
                self.references.clear();
                self.task = receipt;
                println!("Session: {}", self.session.as_deref().unwrap_or(""));
                self.show_task(self.task["conversation"]["executionKind"] != "loop")?;
            }
        }
        Ok(true)
    }
}
pub(crate) fn chat(args: &ArgMatches) -> Result<Output, String> {
    use std::io::{self, BufRead, Write};
    if args.get_flag("json") {
        return Err("Use lumo run --json for machine-readable output".into());
    }
    let root = headless_host::data_root(&crate::user_home::directory()?, "studio.lumo.desktop");
    let endpoint = ensure_host(&root, false)?;
    let catalog = cli::block_on(rpc(&endpoint, "host.catalog", json!({})))?;
    if catalog["conversations"] != true {
        return Err("Update and restart Lumo Host to use chat".into());
    }
    let mut chat = Chat {
        endpoint,
        config: json!({"mode":args.get_one::<String>("mode").map(String::as_str).unwrap_or("single"),
        "agentId":args.get_one::<String>("agent").map(|s|json!(s)).unwrap_or_else(||catalog["agents"][0]["id"].clone())}),
        session: None,
        task: Value::Null,
        references: vec![],
    };
    if let Some(project) = args.get_one::<PathBuf>("project") {
        chat.config["workspaceId"] = resolve_project(&chat.endpoint, project)?["id"].clone();
    }
    println!("Lumo Chat · /help for commands");
    if let Some(session) = args.get_one::<String>("session") {
        chat.open(session)?;
    }
    let stdin = io::stdin();
    let mut input = stdin.lock();
    loop {
        print!("{} > ", chat.config["mode"].as_str().unwrap_or("single"));
        io::stdout().flush().map_err(|e| e.to_string())?;
        let mut line = String::new();
        if input.read_line(&mut line).map_err(|e| e.to_string())? == 0 {
            break;
        }
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        match chat.handle(line) {
            Ok(false) => break,
            Ok(true) => (),
            Err(error) => eprintln!("{error}"),
        }
    }
    Ok(output(
        json!({"sessionId":chat.session}),
        "Conversation saved.",
    ))
}

fn resolve_project(endpoint: &Value, path: &Path) -> Result<Value, String> {
    let project =
        dunce::canonicalize(path).map_err(|error| format!("无法打开项目目录：{error}"))?;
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
    Ok(project)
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
        let task = rpc(endpoint, "run.status", json!({"runId":run_id})).await?;
        if task.is_null() {
            return Err("Task not found".into());
        }
        if matches!(
            task["status"].as_str(),
            Some(
                "completed"
                    | "failed"
                    | "error"
                    | "cancelled"
                    | "interrupted"
                    | "approval"
                    | "waiting"
                    | "paused"
            )
        ) {
            return Ok(task);
        }
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    Err("等待任务完成超时".into())
}
