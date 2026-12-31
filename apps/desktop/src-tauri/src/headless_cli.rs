use crate::{
    cli::{self, Output},
    host_profile::configured_root,
    host_transport::{call as rpc, Endpoint},
};
use clap::{value_parser, Arg, ArgAction, ArgMatches, Command};
use serde_json::{json, Value};
use std::{
    io::{self, IsTerminal},
    path::{Path, PathBuf},
    process::{Command as ProcessCommand, ExitStatus, Stdio},
    time::Duration,
};
pub(crate) fn command(group: Command) -> Command {
    #[cfg(feature = "desktop")]
    let group = group.subcommand(
        Command::new("collaboration")
            .about("Inspect and manage team tasks")
            .subcommand_required(true)
            .subcommand(
                Command::new("state")
                    .arg(Arg::new("refresh").long("refresh").action(ArgAction::SetTrue)),
            )
            .subcommand(Command::new("enable").about("Turn on team collaboration for this Host"))
            .subcommand(Command::new("disable").about("Pause team collaboration for this Host"))
            .subcommand(
                Command::new("context")
                    .about("Manage or read a task context grant using a JSON file")
                    .arg(Arg::new("file").value_parser(value_parser!(PathBuf)).required(true)),
            )
            .subcommand(
                Command::new("apply")
                    .about("Apply a collaboration command from a JSON file")
                    .arg(Arg::new("file").value_parser(value_parser!(PathBuf)).required(true))
                    .arg(Arg::new("local-id").long("local-id")),
            ),
    );
    group
        .about("Start and inspect the local Lumo instance")
        .subcommand_required(true)
        .subcommand(
            Command::new("start")
                .about("Start Lumo in the background or connect to the running instance")
                .arg(
                    Arg::new("foreground")
                        .long("foreground")
                        .help("Run the Host in this terminal")
                        .action(ArgAction::SetTrue),
                ),
        )
        .subcommand(Command::new("status").about("Read the local Host health"))
        .subcommand(Command::new("stop").about("Stop the local Host"))
        .subcommand(Command::new("catalog").about("List projects, agents and saved model profiles"))
        .subcommand(
            Command::new("agent").about("Discover or register an execution agent")
                .subcommand_required(true)
                .subcommand(Command::new("discover"))
                .subcommand(Command::new("save").arg(Arg::new("file").long("file").required(true))),
        )
        .subcommand(
            Command::new("profile").about("Configure a saved model connection")
                .subcommand_required(true)
                .subcommand(Command::new("save").arg(Arg::new("file").long("file").required(true))),
        )
        .subcommand(
            Command::new("workflow").about("Manage and run workflows on the Server")
                .subcommand_required(true)
                .subcommand(Command::new("list"))
                .subcommand(Command::new("runs"))
                .subcommand(Command::new("get").arg(Arg::new("id").required(true)))
                .subcommand(Command::new("status").arg(Arg::new("id").required(true)))
                .subcommand(Command::new("pause").arg(Arg::new("id").required(true)))
                .subcommand(Command::new("resume").arg(Arg::new("id").required(true)))
                .subcommand(Command::new("cancel").arg(Arg::new("id").required(true)))
                .subcommand(Command::new("start").arg(Arg::new("file").long("file").required(true)))
                .subcommand(Command::new("answer").arg(Arg::new("file").long("file").required(true)))
                .subcommand(Command::new("create").arg(Arg::new("file").long("file").required(true)))
                .subcommand(Command::new("update").arg(Arg::new("file").long("file").required(true)))
                .subcommand(Command::new("delete").arg(Arg::new("file").long("file").required(true))),
        )
        .subcommand(Command::new("tasks").about("List submitted tasks and conversation IDs"))
        .subcommand(
            Command::new("sessions")
                .about("List conversations in the local workbench")
                .arg(
                    Arg::new("offset")
                        .long("offset")
                        .value_parser(value_parser!(u64)),
                ),
        )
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
            Command::new("pair")
                .about("Manage devices paired with a standalone Server")
                .subcommand_required(true)
                .subcommand(Command::new("create")
                    .arg(Arg::new("kind").long("kind").value_parser(["desktop", "mobile"]).default_value("mobile"))
                    .arg(Arg::new("server").long("server").value_name("URL")))
                .subcommand(Command::new("list"))
                .subcommand(Command::new("approve").arg(Arg::new("id").required(true)))
                .subcommand(Command::new("revoke").arg(Arg::new("id").required(true))),
        )
        .subcommand(
            Command::new("notifications").about("Configure outbound notification channels on the Server")
                .subcommand_required(true)
                .subcommand(Command::new("list"))
                .subcommand(Command::new("save").arg(Arg::new("file").long("file").required(true)))
                .subcommand(Command::new("remove").arg(Arg::new("id").required(true)))
                .subcommand(Command::new("test").arg(Arg::new("id").required(true))),
        )
        .subcommand(
            Command::new("plugin").about("Manage native Server plugins and deliver plugin events")
                .subcommand_required(true)
                .subcommand(Command::new("list"))
                .subcommand(Command::new("import").arg(Arg::new("file").long("file").required(true)))
                .subcommand(Command::new("enable").arg(Arg::new("id").required(true)))
                .subcommand(Command::new("disable").arg(Arg::new("id").required(true)))
                .subcommand(Command::new("wake").arg(Arg::new("allowed").required(true).value_parser(["on", "off"])))
                .subcommand(Command::new("push").arg(Arg::new("id").required(true)).arg(Arg::new("file").long("file").required(true)))
                .subcommand(Command::new("deploy").arg(Arg::new("id").required(true)).arg(Arg::new("file").long("file").required(true))),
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
    let root = configured_root(&home, "studio.lumo.desktop");
    match args.subcommand() {
        Some(("start", args)) => {
            if args.get_flag("foreground") {
                return serve_host(&root, args.get_flag("json"), false);
            }
            let endpoint = ensure_host(&root)?;
            Ok(output(
                endpoint.public_info(),
                &format!(
                    "Lumo Host is running (PID {}).\nRun 'lumo connect' to open a session.",
                    endpoint.pid
                ),
            ))
        }
        Some(("status", _)) => describe_connection(running_host(&root)?),
        Some(("stop", _)) => {
            let endpoint = running_host(&root)?;
            let result = cli::block_on(rpc(&endpoint, "host.shutdown", json!({})))?;
            Ok(output(
                result,
                &format!("Stopping Lumo Host (PID {}).", endpoint.pid),
            ))
        }
        Some(("catalog", _)) => {
            let result = cli::block_on(rpc(&Endpoint::read(&root)?, "host.catalog", json!({})))?;
            let text = serde_json::to_string_pretty(&result).map_err(|error| error.to_string())?;
            Ok(output(result, &text))
        }
        Some(("pair", args)) => {
            let (action, args) = args.subcommand().ok_or("缺少配对操作")?;
            let params = match action {
                "create" => json!({"kind":args.get_one::<String>("kind"),"server":args.get_one::<String>("server")}),
                "approve" | "revoke" => json!({"id":args.get_one::<String>("id")}),
                _ => json!({}),
            };
            let result = cli::block_on(rpc(&Endpoint::read(&root)?, &format!("pair.{action}"), params))?;
            let text = if action == "create" {
                format!("{}\n{}\n打开链接后运行 lumo host pair approve {}", result["code"].as_str().unwrap_or(""), result["id"].as_str().unwrap_or(""), result["id"].as_str().unwrap_or(""))
            } else {
                serde_json::to_string_pretty(&result).map_err(|error|error.to_string())?
            };
            Ok(output(result,&text))
        }
        Some((group @ ("notifications" | "plugin" | "agent" | "profile" | "workflow"), args)) => {
            let (action, args) = args.subcommand().ok_or("缺少操作")?;
            let file = args.try_get_one::<String>("file").ok().flatten();
            let id = args.try_get_one::<String>("id").ok().flatten();
            let data = file.map(|file| read_json_input(file)).transpose()?;
            let params = match (group, action) {
                ("notifications" | "agent" | "profile", "save") | ("plugin", "import") => data.unwrap_or_default(),
                ("workflow", _) if data.is_some() => data.unwrap_or_default(),
                ("agent", "discover") => json!({"path":std::env::var_os("PATH").unwrap_or_default().to_string_lossy()}),
                ("plugin", "push" | "deploy") => json!({"id":id,"request":data}),
                ("plugin", "wake") => json!({"enabled":args.get_one::<String>("allowed").is_some_and(|value| value == "on")}),
                _ => json!({"id":id}),
            };
            let result = cli::block_on(rpc(&Endpoint::read(&root)?, &format!("{group}.{action}"), params))?;
            let text = serde_json::to_string_pretty(&result).map_err(|error| error.to_string())?;
            Ok(output(result, &text))
        }
        #[cfg(feature = "desktop")]
        Some(("collaboration", args)) => {
            let endpoint = Endpoint::read(&root)?;
            let (method,params) = match args.subcommand() {
                Some(("state",args)) => ("collaboration.state",json!({"refresh":args.get_flag("refresh")})),
                Some((operation @ ("enable" | "disable"), _)) =>
                    ("collaboration.set_enabled", json!({"enabled":operation == "enable"})),
                Some((operation @ ("apply" | "context"),args)) => {
                    let file = args.get_one::<PathBuf>("file").ok_or("缺少命令文件")?;
                    let bytes = std::fs::read(file).map_err(|error|error.to_string())?;
                    let request:Value = serde_json::from_slice(&bytes).map_err(|error|error.to_string())?;
                    if operation=="context" { ("collaboration.context",request) }
                    else { ("collaboration.command",json!({"request":request,"localId":args.get_one::<String>("local-id")})) }
                }
                _ => return Err("缺少团队协作子命令".into()),
            };
            let result = cli::block_on(rpc(&endpoint,method,params))?;
            let text = serde_json::to_string_pretty(&result).map_err(|error|error.to_string())?;
            Ok(output(result,&text))
        }
        Some(("models", args)) => {
            let mut payload = json!({"agentId":args.get_one::<String>("agent")});
            if let Some(project) = args.get_one::<String>("workspace") {
                payload["workspaceId"] = json!(project);
            }
            if let Some(account) = args.get_one::<String>("account") {
                payload["providerInstanceId"] = json!(account);
            }
            let result = cli::block_on(rpc(&Endpoint::read(&root)?, "host.models", payload))?;
            Ok(output(
                result.clone(),
                &serde_json::to_string_pretty(&result).map_err(|e| e.to_string())?,
            ))
        }
        Some(("composer", args)) => {
            let result = cli::block_on(rpc(
                &Endpoint::read(&root)?,
                "host.composer",
                json!({"workspaceId":args.get_one::<String>("workspace"),"agentId":args.get_one::<String>("agent")}),
            ))?;
            let text = serde_json::to_string_pretty(&result).map_err(|error| error.to_string())?;
            Ok(output(result, &text))
        }
        Some((action, args)) => {
            let (method, payload) = match action {
                "tasks" => ("task.list", json!({})),
                "sessions" => (
                    "session.list",
                    json!({"offset":args.get_one::<u64>("offset")}),
                ),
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
            let result = cli::block_on(rpc(&Endpoint::read(&root)?, method, payload))?;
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
                .help("Continue an existing Lumo conversation"),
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
                .help("Wait for the task to finish or need input")
                .value_parser(value_parser!(bool)),
        )
        .arg(
            Arg::new("fail-on-error")
                .long("fail-on-error")
                .action(ArgAction::SetTrue)
                .help("Exit nonzero for failed, interrupted or cancelled tasks when following a run"),
        )
        .arg(Arg::new("prompt").required(true))
}

pub(crate) fn run_task(args: &ArgMatches) -> Result<Output, String> {
    let home = crate::user_home::directory()?;
    let root = configured_root(&home, "studio.lumo.desktop");
    let endpoint = ensure_host(&root)?;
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
        let text = format!(
            "Task submitted\n  Run       {}\n  Session   {}",
            accepted["runId"].as_str().unwrap_or("unknown"),
            accepted["sessionId"].as_str().unwrap_or("unknown"),
        );
        return Ok(output(accepted, &text));
    }
    if !args.get_flag("json") && std::io::stderr().is_terminal() {
        eprintln!("Waiting for agent response…");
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
    conversation_options(group.about("Open a conversation, starting the Host if needed"))
        .after_help("The current directory is used for a new conversation. Type /help inside chat.")
}

fn conversation_options(group: Command) -> Command {
    group
        .arg(
            Arg::new("project")
                .long("project")
                .value_name("DIRECTORY")
                .value_parser(value_parser!(PathBuf))
                .help("Use this project directory for a new conversation"),
        )
        .arg(
            Arg::new("session")
                .long("session")
                .value_name("SESSION_ID")
                .help("Resume a saved conversation"),
        )
        .arg(
            Arg::new("agent")
                .long("agent")
                .value_name("AGENT_ID")
                .help("Select an execution agent"),
        )
        .arg(
            Arg::new("mode")
                .long("mode")
                .value_parser(["single", "assistant", "team"])
                .help("Choose the execution mode for a new conversation"),
        )
}

const CHAT_HELP: &str = "Conversation
  /sessions                           List recent conversations
  /open SESSION_ID                    Resume a saved conversation
  /new                                Start a new conversation
  /history                            Show recent messages
  /exit, /quit                        Leave the terminal session

Agent and project
  /agent [AGENT_ID]                   List or select agents
  /model [MODEL_ID|default]            List or select models
  /profile PROFILE_ID                 Select a saved model profile
  /account INSTANCE_ID|default         Select an agent account
  /effort EFFORT|default               Set reasoning effort
  /mode single|assistant|team          Set the next conversation's mode
  /refs [QUERY]                       Find references and project commands
  /use REFERENCE_ID, /clear            Add or clear references for the next message

Tasks
  /tasks, /status, /work              List tasks, inspect this run, or show delegated work
  /approve APPROVAL_ID yes|no [ANSWER]   Respond to an agent approval
  /respond INTERACTION_ID yes|no [ANSWER]  Respond to a team interaction
  /resume, /cancel, /end              Control the current task
  /guide TEXT                         Guide a running team

Other input is sent to the agent, including project slash commands.";

struct Chat {
    endpoint: Endpoint,
    config: Value,
    project: Option<PathBuf>,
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
    fn prepare_project(&mut self) -> Result<(), String> {
        if self.config["workspaceId"].is_null() {
            if let Some(path) = &self.project {
                self.config["workspaceId"] = resolve_project(&self.endpoint, path)?["id"].clone();
            }
        }
        Ok(())
    }
    fn print_history(history: &Value) {
        for message in history["messages"].as_array().into_iter().flatten() {
            let speaker = match message["role"].as_str() {
                Some("user") => "You",
                Some("assistant") => "Agent",
                _ => continue,
            };
            let blocks = message["blocks"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|block| block["type"] == "text")
                .filter_map(|block| block["text"].as_str())
                .collect::<Vec<_>>()
                .join("\n");
            let text = message["text"]
                .as_str()
                .filter(|text| !text.is_empty())
                .unwrap_or(&blocks);
            if !text.is_empty() {
                println!("{speaker}: {text}");
            }
        }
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
        let task = self.call("task.list", json!({}))?["tasks"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|task| task["sessionId"] == session)
            .cloned()
            .unwrap_or(Value::Null);
        self.config = config;
        self.session = Some(session.to_owned());
        self.task = task;
        self.references.clear();
        println!("Session: {session}");
        Self::print_history(&history);
        Ok(())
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
        if let Some(text) = self.task["result"]["text"]
            .as_str()
            .filter(|text| !text.is_empty())
        {
            println!("Agent:\n{text}");
        }
        println!(
            "Task: {}",
            self.task["status"].as_str().unwrap_or("unknown")
        );
        if self.task["status"] == "approval" {
            println!("Use /approve APPROVAL_ID yes or no.");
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
                // /open uses the saved workspace only for that conversation.
                // A CLI launched with --session may not have needed a cwd yet.
                if self.project.is_none() {
                    let cwd = std::env::current_dir()
                        .map_err(|error| format!("Cannot read current directory: {error}"))?;
                    self.project = Some(project_directory(&cwd)?);
                }
                self.config.as_object_mut().unwrap().remove("workspaceId");
                self.session = None;
                self.task = Value::Null;
                self.references.clear();
                println!("New conversation. Send a message to begin.");
            }
            "/sessions" => {
                let result = self.call("session.list", json!({}))?;
                let sessions = result["sessions"]
                    .as_array()
                    .ok_or("Session list unavailable")?;
                if sessions.is_empty() {
                    println!("No saved conversations.");
                } else {
                    println!("Session ID                             Title");
                    for session in sessions {
                        println!(
                            "{:<38} {}",
                            session["id"].as_str().unwrap_or(""),
                            session["name"].as_str().unwrap_or("Untitled")
                        );
                    }
                    println!("Use /open SESSION_ID to resume.");
                }
            }
            "/open" if !argument.is_empty() => self.open(argument)?,
            "/history" => {
                let session = self.session.as_deref().ok_or("No current conversation")?;
                Self::print_history(&self.call("session.read", json!({"sessionId":session}))?);
            }
            "/work" => {
                let session = self.session.as_deref().ok_or("No current conversation")?;
                Self::print(&self.call("assistant.work", json!({"sessionId":session}))?)?;
            }
            "/tasks" => Self::print(&self.call("task.list", json!({}))?)?,
            "/status" => self.show_task(false)?,
            "/refs" => {
                self.prepare_project()?;
                let mut payload = json!({"workspaceId":self.config["workspaceId"],"agentId":self.config["agentId"],"fileQuery":argument});
                if let Some(session) = &self.session {
                    payload["sessionId"] = json!(session);
                }
                Self::print(&self.call("host.composer", payload)?)?;
            }
            "/agent" if argument.is_empty() => {
                let catalog = self.call("host.catalog", json!({}))?;
                let agents = catalog["agents"]
                    .as_array()
                    .ok_or("Agent list unavailable")?;
                if agents.is_empty() {
                    println!("No agents configured. Configure an agent in Lumo or run 'lumo host agent discover' on a standalone Server.");
                } else {
                    for agent in agents {
                        if let Some(id) = agent["id"].as_str() {
                            println!("  {id}  {}", agent["name"].as_str().unwrap_or(""));
                        }
                    }
                }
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
            "/open" | "/profile" | "/account" | "/effort" | "/use" => {
                return Err(format!(
                    "{command} needs an argument. Type /help for usage."
                ));
            }
            _ => {
                if self.session.is_none()
                    && self.config["mode"] == "single"
                    && self.config["agentId"].is_null()
                {
                    return Err("No agent configured. Type /agent for setup instructions.".into());
                }
                self.prepare_project()?;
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
                let wait = self.task["conversation"]["executionKind"] != "loop";
                if wait && cli::interactive_terminal() {
                    println!("Waiting for agent response…");
                }
                self.show_task(wait)?;
            }
        }
        Ok(true)
    }
}
pub(crate) fn chat(args: &ArgMatches) -> Result<Output, String> {
    if args.get_flag("json") {
        return Err("Use lumo run --json for machine-readable output".into());
    }
    let root = configured_root(&crate::user_home::directory()?, "studio.lumo.desktop");
    chat_session(chat_host(&root)?, Some(args))
}

pub(crate) fn chat_from_terminal() -> Result<Output, String> {
    let root = configured_root(&crate::user_home::directory()?, "studio.lumo.desktop");
    chat_session(chat_host(&root)?, None)
}

fn chat_host(root: &Path) -> Result<Endpoint, String> {
    if let Some(endpoint) = live_endpoint(root) {
        return Ok(endpoint);
    }
    if cli::interactive_terminal() {
        eprintln!("Starting Lumo Host…");
    }
    start_host(root)
}

fn redirected_chat_lines(reader: impl io::BufRead) -> impl Iterator<Item = io::Result<String>> {
    reader.lines().enumerate().map(|(index, line)| {
        let mut line = line?;
        // A UTF-8 signature from a redirected script must not turn /exit into a prompt.
        if index == 0 && line.starts_with('\u{feff}') {
            line.remove(0);
        }
        Ok(line)
    })
}

fn chat_session(endpoint: Endpoint, args: Option<&ArgMatches>) -> Result<Output, String> {
    use rustyline::{error::ReadlineError, DefaultEditor};
    let option = |name| {
        args.and_then(|args| args.get_one::<String>(name))
            .map(String::as_str)
    };
    let project = args.and_then(|args| args.get_one::<PathBuf>("project"));
    let project = if option("session").is_none() || project.is_some() {
        let path = match project {
            Some(path) => path.clone(),
            None => std::env::current_dir()
                .map_err(|error| format!("Cannot read current directory: {error}"))?,
        };
        Some(project_directory(&path)?)
    } else {
        None
    };
    let catalog = cli::block_on(rpc(&endpoint, "host.catalog", json!({})))?;
    if catalog["conversations"] != true {
        return Err(
            "This Host does not support conversations. Update Lumo and restart the Host.".into(),
        );
    }
    let mut chat = Chat {
        endpoint,
        config: json!({"mode":option("mode").unwrap_or("single"),
        "agentId":option("agent").map(|id| json!(id)).unwrap_or_else(||catalog["agents"][0]["id"].clone())}),
        project,
        session: None,
        task: Value::Null,
        references: vec![],
    };
    let interactive = cli::interactive_terminal();
    if interactive {
        println!(
            "Lumo {}  |  Local Host (PID {})",
            env!("CARGO_PKG_VERSION"),
            chat.endpoint.pid
        );
        if option("session").is_none() {
            if let Some(project) = &chat.project {
                println!("Project   {}", project.display());
            }
            println!(
                "Agent     {}",
                chat.config["agentId"].as_str().unwrap_or("None configured")
            );
        }
        println!("Type a message, /help for commands, or /exit to leave.\n");
    }
    if let Some(session) = option("session") {
        chat.open(session)?;
    }
    let mut input = (!interactive).then(|| redirected_chat_lines(io::stdin().lock()));
    let mut editor = interactive
        .then(DefaultEditor::new)
        .transpose()
        .map_err(|error| error.to_string())?;
    loop {
        let line = if let Some(editor) = &mut editor {
            let mode = chat.config["mode"].as_str().unwrap_or("single");
            match editor.readline(&format!("lumo ({mode}) > ")) {
                Ok(line) => {
                    editor
                        .add_history_entry(&line)
                        .map_err(|error| error.to_string())?;
                    line
                }
                Err(ReadlineError::Interrupted) => continue,
                Err(ReadlineError::Eof) => break,
                Err(error) => return Err(error.to_string()),
            }
        } else {
            let Some(line) = input.as_mut().and_then(Iterator::next) else {
                break;
            };
            line.map_err(|error| error.to_string())?
        };
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        match chat.handle(line) {
            Ok(false) => break,
            Ok(true) => (),
            Err(error) if interactive => eprintln!("lumo: {error}"),
            Err(error) => return Err(error),
        }
    }
    Ok(output(
        json!({"sessionId":chat.session}),
        if interactive {
            "Disconnected. Lumo Host is still running."
        } else {
            ""
        },
    ))
}

fn project_directory(path: &Path) -> Result<PathBuf, String> {
    let project =
        dunce::canonicalize(path).map_err(|error| format!("无法打开项目目录：{error}"))?;
    if !project.is_dir() {
        return Err("项目路径不是目录".into());
    }
    Ok(project)
}

fn resolve_project(endpoint: &Endpoint, path: &Path) -> Result<Value, String> {
    let project = project_directory(path)?;
    let projects = cli::block_on(rpc(&endpoint, "project.list", json!({})))?;
    let project = if let Some(project) = projects["projects"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|value| {
            value["path"].as_str().is_some_and(|saved| {
                // Host records can contain the Windows verbatim prefix even when
                // the same path from the CLI has already been simplified.
                dunce::simplified(Path::new(saved)).as_os_str() == project.as_os_str()
            })
        })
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

fn read_json_input(path: &str) -> Result<Value, String> {
    if path == "-" {
        return read_json(std::io::stdin().lock());
    }
    read_json(std::fs::File::open(path).map_err(|error| error.to_string())?)
}

fn read_json(reader: impl std::io::Read) -> Result<Value, String> {
    use std::io::Read;
    const LIMIT: u64 = 128 * 1024;
    let mut bytes = Vec::new();
    reader
        .take(LIMIT + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| error.to_string())?;
    if bytes.len() as u64 > LIMIT {
        return Err("配置或事件超过 128 KiB".into());
    }
    // Windows PowerShell can prefix UTF-8 JSON with a BOM. Count it against
    // the input limit and accept it only once, at byte zero.
    let json = bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&bytes);
    serde_json::from_slice(json).map_err(|error| format!("JSON 格式无效：{error}"))
}

fn output(data: Value, text: &str) -> Output {
    Output {
        data,
        text: text.into(),
    }
}

fn live_endpoint(root: &Path) -> Option<Endpoint> {
    let endpoint = Endpoint::read(root).ok()?;
    cli::block_on(async {
        tokio::time::timeout(
            Duration::from_secs(1),
            rpc(&endpoint, "host.ping", json!({})),
        )
        .await
        .map_err(|_| "连接本机 Lumo 超时".to_owned())?
    })
    .ok()?;
    Some(endpoint)
}

#[cfg(feature = "desktop")]
pub(crate) fn activate_existing(root: &Path) -> Result<Value, String> {
    for _ in 0..100 {
        if let Some(endpoint) = live_endpoint(root) {
            return cli::block_on(rpc(&endpoint, "host.activate", json!({})));
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    Err("等待本机实例连接超时".into())
}

pub(crate) fn connect_command(group: Command) -> Command {
    conversation_options(group.about("Open a conversation on the running Lumo Host"))
        .arg(Arg::new("status").long("status").action(ArgAction::SetTrue)
            .conflicts_with_all(["project", "session", "agent", "mode"])
            .help("Check the connection and exit"))
        .after_help("With redirected input or output, 'connect' checks the connection. Use 'chat' to read messages from stdin.")
}

pub(crate) fn connect(args: &ArgMatches) -> Result<Output, String> {
    let status = args.get_flag("json") || args.get_flag("status");
    let interactive = cli::interactive_terminal();
    if (status || !interactive)
        && ["project", "session", "agent", "mode"]
            .iter()
            .any(|option| args.contains_id(option))
    {
        return Err("Conversation options require an interactive connection. Use 'lumo chat' with redirected input.".into());
    }
    let root = configured_root(&crate::user_home::directory()?, "studio.lumo.desktop");
    let endpoint = running_host(&root)?;
    if status || !interactive {
        describe_connection(endpoint)
    } else {
        chat_session(endpoint, Some(args))
    }
}

fn running_host(root: &Path) -> Result<Endpoint, String> {
    Endpoint::read(root).map_err(|error| {
        if error == "Lumo 尚未启动" {
            format!("{error}。运行 'lumo host start' 后重试。")
        } else {
            error
        }
    })
}

fn describe_connection(endpoint: Endpoint) -> Result<Output, String> {
    let result = cli::block_on(rpc(&endpoint, "host.describe", json!({})))?;
    let mode = if result["standalone"] == true {
        "Server"
    } else if result["windowVisible"] == true {
        "Desktop (window visible)"
    } else {
        "Desktop (background)"
    };
    let text = format!(
        "Lumo Host is running\n  PID       {}\n  Version   {}\n  Mode      {}\n  Workbench {}",
        endpoint.pid,
        result["hostVersion"].as_str().unwrap_or("unknown"),
        mode,
        if result["workbenchReady"] == true {
            "ready"
        } else {
            "starting"
        },
    );
    Ok(output(result, &text))
}

pub(crate) fn serve_command(group: Command) -> Command {
    group.about("Run the local Lumo Host in the foreground")
}

pub(crate) fn serve(args: &ArgMatches) -> Result<Output, String> {
    let root = configured_root(&crate::user_home::directory()?, "studio.lumo.desktop");
    serve_host(&root, args.get_flag("json"), true)
}

fn serve_host(root: &Path, json: bool, replace_process: bool) -> Result<Output, String> {
    if let Some(endpoint) = live_endpoint(root) {
        return Ok(output(
            endpoint.public_info(),
            &format!("Lumo Host is already running (PID {}).", endpoint.pid),
        ));
    }
    if !json && io::stderr().is_terminal() {
        eprintln!(
            "Starting Lumo Host in the foreground. Run 'lumo connect' from another terminal."
        );
    }
    let mut command = ProcessCommand::new(host_executable()?);
    command.arg("--headless-host").stdin(Stdio::null());
    #[cfg(unix)]
    if replace_process {
        use std::os::unix::process::CommandExt;
        // Keep the foreground service PID so systemd and terminal signals reach it.
        return Err(format!("无法运行 Lumo：{}", command.exec()));
    }
    #[cfg(not(unix))]
    let _ = replace_process;
    let status = command
        .status()
        .map_err(|error| format!("无法运行 Lumo：{error}"))?;
    if !status.success() {
        return Err(format!("Lumo 启动失败：{status}"));
    }
    Ok(live_endpoint(root).map_or_else(
        || {
            output(
                json!({"stopped":true,"exitCode":status.code()}),
                "Lumo Host stopped.",
            )
        },
        |endpoint| {
            output(
                endpoint.public_info(),
                &format!("Lumo Host is already running (PID {}).", endpoint.pid),
            )
        },
    ))
}

fn host_executable() -> Result<PathBuf, String> {
    let executable = std::env::current_exe().map_err(|error| error.to_string())?;
    #[cfg(target_os = "linux")]
    let executable = match (std::env::var_os("APPIMAGE"), std::env::var_os("APPDIR")) {
        (Some(image), Some(directory))
            if executable.starts_with(&directory) && Path::new(&image).is_file() =>
        {
            PathBuf::from(image)
        }
        _ => executable,
    };
    Ok(executable)
}

fn ensure_host(root: &Path) -> Result<Endpoint, String> {
    if let Some(endpoint) = live_endpoint(root) {
        return Ok(endpoint);
    }
    start_host(root)
}

// A stopping Host removes its endpoint before it finishes draining the runtime
// and releases desktop.lock. Wait in the new Host itself so the winning process
// keeps the lease through startup. The CLI still launches only one child.
pub(crate) fn background_lease(root: &Path) -> io::Result<Option<std::fs::File>> {
    // Leave time for startup inside the CLI's existing 15-second wait.
    wait_for_lease(root, Duration::from_secs(12), || {
        live_endpoint(root).is_some()
    })
}

fn wait_for_lease(
    root: &Path,
    timeout: Duration,
    mut owner_ready: impl FnMut() -> bool,
) -> io::Result<Option<std::fs::File>> {
    let deadline = std::time::Instant::now() + timeout;
    loop {
        if let Some(lease) = crate::host_profile::try_lease(root)? {
            return Ok(Some(lease));
        }
        if owner_ready() {
            return Ok(None);
        }
        let remaining = deadline.saturating_duration_since(std::time::Instant::now());
        std::thread::sleep(remaining.min(Duration::from_millis(100)));
        if std::time::Instant::now() >= deadline {
            return Ok(None);
        }
    }
}

fn start_host(root: &Path) -> Result<Endpoint, String> {
    let executable = host_executable()?;
    let mut try_wait =
        start_background_host(&executable).map_err(|error| format!("无法启动 Lumo：{error}"))?;
    for _ in 0..150 {
        if let Some(endpoint) = live_endpoint(root) {
            return Ok(endpoint);
        }
        if let Some(status) = try_wait().map_err(|error| error.to_string())? {
            if !status.success() {
                return Err(format!("Lumo 启动失败：{status}"));
            }
            // A concurrent launch can win the data lease before publishing
            // its endpoint. Keep waiting for that owner.
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    Err("等待本机 Lumo 启动超时".into())
}

#[cfg(unix)]
fn start_background_host(
    executable: &Path,
) -> std::io::Result<impl FnMut() -> std::io::Result<Option<ExitStatus>>> {
    use std::os::unix::process::CommandExt;
    let mut command = ProcessCommand::new(executable);
    command
        .arg("--headless-host")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    // Detach from the launching terminal's session so SSH logout and terminal
    // foreground signals do not terminate the application.
    unsafe {
        command.pre_exec(|| {
            if libc::setsid() == -1 {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        });
    }
    let mut child = command.spawn()?;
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
    let mut command_line: Vec<_> = "lumo --headless-host --detach-cwd"
        .encode_utf16()
        .chain([0])
        .collect();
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

async fn wait_for_task(endpoint: &Endpoint, run_id: &Value) -> Result<Value, String> {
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn background_host_waits_for_shutdown_and_keeps_the_lease() {
        let dir = crate::data_paths::scratch("host-lease-handoff").unwrap();
        let root = dir.path();
        let mut previous = crate::host_profile::try_lease(root).unwrap();
        assert!(previous.is_some());
        let stale = Endpoint::path(root);
        std::fs::create_dir_all(stale.parent().unwrap()).unwrap();
        std::fs::write(stale, b"stale").unwrap();
        let lease = wait_for_lease(root, Duration::from_secs(2), || {
            // The old Host finishes cleanup after our first attempt.
            drop(previous.take());
            live_endpoint(root).is_some()
        })
        .unwrap()
        .expect("a stale endpoint must not suppress a restart");
        assert!(crate::host_profile::try_lease(root).unwrap().is_none());
        drop(lease);
        assert!(crate::host_profile::try_lease(root).unwrap().is_some());
    }

    #[test]
    fn background_host_respects_an_owner_a_timeout_and_lock_errors() {
        let dir = crate::data_paths::scratch("host-lease-contention").unwrap();
        let root = dir.path();
        let _owner = crate::host_profile::try_lease(root).unwrap().unwrap();
        let mut probes = 0;
        let other = wait_for_lease(root, Duration::from_secs(2), || {
            probes += 1;
            true
        });
        assert!(other.unwrap().is_none());
        assert_eq!(probes, 1);
        assert!(wait_for_lease(root, Duration::from_millis(20), || false)
            .unwrap()
            .is_none());
        assert!(
            wait_for_lease(&root.join("desktop.lock"), Duration::ZERO, || {
                panic!("a filesystem error is not contention")
            })
            .is_err()
        );
    }

    #[test]
    fn new_chat_drops_the_opened_workspace_and_uses_the_launch_project() {
        let cwd = project_directory(&std::env::current_dir().unwrap()).unwrap();
        for project in [Some(cwd.join("project-a")), None] {
            let mut chat = Chat {
                endpoint: Endpoint::new(1),
                project: project.clone(),
                config: json!({"mode":"single","workspaceId":"project-b","agentId":"pi"}),
                session: Some("saved-b".into()),
                task: json!({"id":"old"}),
                references: vec!["previous".into()],
            };
            for _ in 0..2 {
                assert!(chat.handle("/new").unwrap());
                assert!(
                    chat.session.is_none() && chat.references.is_empty() && chat.task.is_null()
                );
                assert!(chat.config["workspaceId"].is_null());
                assert_eq!(chat.config["agentId"], "pi");
                assert_eq!(
                    chat.project.as_ref(),
                    Some(project.as_ref().unwrap_or(&cwd))
                );
            }
        }
    }

    #[test]
    fn redirected_chat_recognizes_commands_after_a_utf8_bom() {
        for command in ["/exit", "/quit", "/help"] {
            for prefix in ["", "\u{feff}"] {
                let input = format!("{prefix}{command}\r\n/exit\n");
                let mut lines = redirected_chat_lines(input.as_bytes());
                assert_eq!(lines.next().unwrap().unwrap(), command);
                assert_eq!(lines.next().unwrap().unwrap(), "/exit");
                assert!(lines.next().is_none());
            }
        }
    }

    #[test]
    fn redirected_chat_only_strips_one_bom_at_the_start_of_the_stream() {
        let input = "\u{feff}\u{feff}正文\u{feff} A\n\u{feff}/help\n";
        let lines = redirected_chat_lines(input.as_bytes())
            .collect::<io::Result<Vec<_>>>()
            .unwrap();
        assert_eq!(lines, ["\u{feff}正文\u{feff} A", "\u{feff}/help"]);
        for input in ["\n\u{feff}/exit", " \u{feff}/exit"] {
            let lines = redirected_chat_lines(input.as_bytes())
                .collect::<io::Result<Vec<_>>>()
                .unwrap();
            assert_eq!(lines, input.lines().collect::<Vec<_>>());
        }
        assert!(redirected_chat_lines(&b"\xff\xfe"[..])
            .next()
            .unwrap()
            .is_err());
    }

    #[test]
    fn json_input_allows_one_leading_utf8_bom_only() {
        let document = "{\"name\":\"项目\u{feff} A\"}";
        for prefix in ["", "\u{feff}"] {
            assert_eq!(
                read_json(format!("{prefix}{document}").as_bytes()).unwrap(),
                json!({"name": "项目\u{feff} A"})
            );
        }
        for invalid in ["\u{feff}\u{feff}{}", " \u{feff}{}", "\u{feff}", "\u{feff}{"] {
            assert!(read_json(invalid.as_bytes()).is_err());
        }
        assert!(read_json(&b"\xff\xfe{}"[..]).is_err());
    }

    #[test]
    fn json_input_counts_bom_towards_byte_limit() {
        let mut bytes = "\u{feff}{}".as_bytes().to_vec();
        bytes.resize(128 * 1024, b' ');
        assert_eq!(read_json(&bytes[..]).unwrap(), json!({}));
        bytes.push(b' ');
        assert!(read_json(&bytes[..]).unwrap_err().contains("128 KiB"));
    }
}
