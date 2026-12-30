use clap::{Arg, ArgAction, ArgMatches, Command};
use serde_json::Value;
use std::{
    ffi::{OsStr, OsString},
    future::Future,
    io::{self, IsTerminal, Write},
    path::Path,
    process::ExitCode,
};

#[cfg(all(feature = "desktop", target_os = "macos"))]
pub(crate) mod macos_command;

struct CommandGroup {
    name: &'static str,
    configure: fn(Command) -> Command,
    run: fn(&ArgMatches) -> Result<Output, String>,
}

const COMMAND_GROUPS: &[CommandGroup] = &[
    CommandGroup {
        name: "serve",
        configure: crate::headless_cli::serve_command,
        run: crate::headless_cli::serve,
    },
    CommandGroup {
        name: "connect",
        configure: crate::headless_cli::connect_command,
        run: crate::headless_cli::connect,
    },
    CommandGroup {
        name: "host",
        configure: crate::headless_cli::command,
        run: crate::headless_cli::run,
    },
    CommandGroup {
        name: "run",
        configure: crate::headless_cli::run_command,
        run: crate::headless_cli::run_task,
    },
    CommandGroup {
        name: "chat",
        configure: crate::headless_cli::chat_command,
        run: crate::headless_cli::chat,
    },
    #[cfg(feature = "desktop")]
    CommandGroup {
        name: "skill",
        configure: crate::skills::cli::command,
        run: crate::skills::cli::run,
    },
    #[cfg(feature = "desktop")]
    CommandGroup {
        name: "plugin",
        configure: crate::skills::marketplace_cli::command,
        run: crate::skills::marketplace_cli::run,
    },
];

type StdioHandler = fn(&[String]);

// These arguments are also used by already configured MCP clients.
const STDIO_COMMANDS: &[(&str, StdioHandler)] = &[
    ("--tools-mcp", |_| crate::tool_catalog::serve_stdio()),
    #[cfg(feature = "desktop")]
    ("--knowledge-mcp", crate::knowledge::serve_stdio),
    #[cfg(feature = "desktop")]
    ("--memory-mcp", crate::memory::serve_stdio),
    #[cfg(feature = "desktop")]
    ("--plugin-mcp", crate::plugin_tools::serve_stdio),
    #[cfg(feature = "desktop")]
    ("--browser-mcp", crate::browser_tools::serve_stdio),
];

fn command() -> Command {
    Command::new("lumo")
        .about("Run agent conversations and manage the local Lumo Host")
        .version(env!("CARGO_PKG_VERSION"))
        .subcommand_required(true)
        .after_help(
            "Examples:\n  lumo                         Open an interactive session in this directory\n  lumo host start              Start the Host in the background\n  lumo connect                 Open a session on the running Host\n  lumo host status --json      Check the Host from a script\n\nRun 'lumo help <command>' for command-specific options.",
        )
        .arg(
            Arg::new("json")
                .long("json")
                .global(true)
                .action(ArgAction::SetTrue)
                .help("Print machine-readable JSON"),
        )
        .subcommands(
            COMMAND_GROUPS
                .iter()
                .map(|group| (group.configure)(Command::new(group.name))),
        )
}

pub(crate) struct Output {
    pub(crate) data: Value,
    pub(crate) text: String,
}

impl Output {
    fn write(self, json: bool) -> Result<(), String> {
        let mut output = io::stdout().lock();
        if json {
            serde_json::to_writer(&mut output, &self.data).map_err(|error| error.to_string())?;
            writeln!(output).map_err(|error| error.to_string())
        } else if !self.text.is_empty() {
            writeln!(output, "{}", self.text).map_err(|error| error.to_string())
        } else {
            Ok(())
        }
    }
}

pub(crate) fn block_on<T>(future: impl Future<Output = Result<T, String>>) -> Result<T, String> {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .map_err(|error| error.to_string())?
        .block_on(future)
}

enum Launch {
    Desktop,
    Command,
    Interactive,
    Stdio(StdioHandler),
}

fn launch(args: &[OsString], from_terminal: impl FnOnce() -> bool) -> Launch {
    let Some(first) = args.first() else {
        return if from_terminal() {
            Launch::Interactive
        } else {
            Launch::Desktop
        };
    };
    if args.len() == 1 && first == "--cli" {
        return Launch::Interactive;
    }
    if first == "--background"
        || cfg!(target_os = "macos") && first.to_string_lossy().starts_with("-psn_")
    {
        return Launch::Desktop;
    }
    if let Some((_, handler)) = STDIO_COMMANDS.iter().find(|(name, _)| first == *name) {
        return Launch::Stdio(*handler);
    }
    Launch::Command
}

fn invoked_from_terminal(program: Option<&OsStr>) -> bool {
    // A Linux AppImage opens the desktop when launched without a command,
    // including when it is started from a terminal.
    #[cfg(all(feature = "desktop", target_os = "linux"))]
    if let Some(image) = std::env::var_os("APPIMAGE") {
        if std::env::var_os("APPDIR").is_some() {
            return Path::new(&image).file_name() == Some(OsStr::new("lumo"));
        }
    }

    // A shell invocation through PATH or the installed symlink can have
    // redirected streams. Finder and desktop shortcuts use the executable.
    if program.map(Path::new).is_some_and(|path| {
        path.file_name() == Some(path.as_os_str())
            || path
                .symlink_metadata()
                .is_ok_and(|entry| entry.is_symlink())
    }) {
        return true;
    }

    // The development runner opens the desktop from a terminal.
    #[cfg(feature = "desktop")]
    if tauri::is_dev() && std::env::var_os("LUMO_DESKTOP_DEV_PLUGINS").is_some() {
        return false;
    }

    io::stdin().is_terminal()
        || io::stdout().is_terminal()
        || io::stderr().is_terminal()
        || attach_console()
}

pub fn run() -> Option<ExitCode> {
    let mut process_args = std::env::args_os();
    let program = process_args.next();
    let args: Vec<_> = process_args.collect();
    match launch(&args, || invoked_from_terminal(program.as_deref())) {
        #[cfg(feature = "desktop")]
        Launch::Desktop => None,
        Launch::Interactive | Launch::Desktop => {
            attach_console();
            Some(if interactive_terminal() {
                exit(crate::headless_cli::chat_from_terminal(), false)
            } else {
                dispatch(vec!["--help".into()])
            })
        }
        Launch::Stdio(handler) => {
            let parsed = args
                .into_iter()
                .skip(1)
                .map(OsString::into_string)
                .collect::<Result<Vec<_>, _>>();
            Some(match parsed {
                Ok(args) => {
                    handler(&args);
                    ExitCode::SUCCESS
                }
                Err(_) => failure("命令参数需要有效的 UTF-8 字符"),
            })
        }
        Launch::Command => {
            attach_console();
            Some(dispatch(args))
        }
    }
}

pub(crate) fn interactive_terminal() -> bool {
    io::stdin().is_terminal() && io::stdout().is_terminal()
}

fn dispatch(args: Vec<OsString>) -> ExitCode {
    let matches = match command().no_binary_name(true).try_get_matches_from(args) {
        Ok(matches) => matches,
        Err(error) => {
            let code = error.exit_code();
            let _ = error.print();
            return ExitCode::from(code as u8);
        }
    };
    let (name, args) = matches.subcommand().expect("a command is required");
    let group = COMMAND_GROUPS
        .iter()
        .find(|group| group.name == name)
        .expect("the command was registered");
    let result = (group.run)(args);
    let fail = name == "run"
        && result
            .as_ref()
            .is_ok_and(|output| failed_run(args, &output.data));
    let code = exit(result, matches.get_flag("json"));
    if fail {
        ExitCode::FAILURE
    } else {
        code
    }
}

fn failed_run(args: &ArgMatches, data: &Value) -> bool {
    args.get_flag("fail-on-error")
        && args.get_one::<bool>("follow") == Some(&true)
        && data["conversation"]["executionKind"] != "loop"
        && matches!(
            data["status"].as_str(),
            Some("failed" | "error" | "interrupted" | "cancelled")
        )
}

fn exit(result: Result<Output, String>, json: bool) -> ExitCode {
    match result.and_then(|output| output.write(json)) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => failure(&error),
    }
}

fn failure(error: &str) -> ExitCode {
    eprintln!("lumo: {error}");
    ExitCode::FAILURE
}

#[cfg(windows)]
fn attach_console() -> bool {
    use windows_sys::Win32::System::Console::{AttachConsole, ATTACH_PARENT_PROCESS};
    unsafe { AttachConsole(ATTACH_PARENT_PROCESS) != 0 }
}

#[cfg(not(windows))]
fn attach_console() -> bool {
    false
}

/// Windows holds the current directory open. A detached Host must not pin the
/// launching project's folder after the CLI exits. Run only in the new child,
/// before Tauri or any worker threads start.
#[cfg(windows)]
pub fn detach_host_directory() -> io::Result<()> {
    use std::env;
    // Resolve against the caller's directory before leaving it. The data
    // directory need not exist yet, so canonicalize would be inappropriate.
    if let Some(root) = env::var_os("LUMO_HOST_DATA_ROOT") {
        if Path::new(&root).is_relative() {
            env::set_var("LUMO_HOST_DATA_ROOT", std::path::absolute(root)?);
        }
    }
    let executable = env::current_exe()?;
    env::set_current_dir(executable.parent().ok_or(io::ErrorKind::NotFound)?)
}

pub(crate) fn terminal_path(path: String) -> String {
    let Ok(executable) = std::env::current_exe() else {
        return path;
    };
    let Some(directory) = executable.parent() else {
        return path;
    };
    #[cfg(windows)]
    let console = directory.join("cli");
    #[cfg(windows)]
    let directory = if console.join("lumo.exe").is_file() {
        console.as_path()
    } else {
        directory
    };
    std::env::join_paths(std::iter::once(directory.to_owned()).chain(std::env::split_paths(&path)))
        .ok()
        .and_then(|combined| combined.into_string().ok())
        .unwrap_or(path)
}

#[cfg(all(test, feature = "desktop"))]
mod tests {
    use super::*;
    use clap::error::ErrorKind;

    #[test]
    fn only_followed_terminal_failures_opt_in_to_nonzero_exit() {
        let run = |extra: &[&str]| {
            let mut args = vec!["lumo", "run", "--project", ".", "test"];
            args.extend_from_slice(extra);
            let matches = command().try_get_matches_from(args).unwrap();
            matches.subcommand_matches("run").unwrap().clone()
        };
        let strict = run(&["--fail-on-error"]);
        for status in ["failed", "error", "interrupted", "cancelled"] {
            let output = serde_json::json!({"status":status});
            assert!(failed_run(&strict, &output));
            assert!(!failed_run(&run(&[]), &output));
            assert!(!failed_run(
                &run(&["--fail-on-error", "--follow", "false"]),
                &output
            ));
        }
        for status in ["approval", "waiting", "paused", "completed", "running"] {
            assert!(!failed_run(&strict, &serde_json::json!({"status":status})));
        }
    }

    #[cfg(windows)]
    #[test]
    fn detached_host_releases_project_and_preserves_relative_profile() {
        use std::{env, fs};
        const CHILD: &str = "LUMO_TEST_DETACHED_HOST_CWD";
        if env::var_os(CHILD).is_some() {
            let project = env::current_dir().unwrap();
            assert_eq!(project.file_name().unwrap(), "项目 A");
            let expected = project.parent().unwrap().join("用户 数据");
            assert!(!expected.exists());
            detach_host_directory().unwrap();
            assert_eq!(env::var_os("LUMO_HOST_DATA_ROOT").unwrap(), expected);
            fs::rename(&project, project.with_file_name("项目 B")).unwrap();
            return;
        }

        // Changing cwd in the test runner would race other tests.
        let root = env::temp_dir().join(format!("lumo-detach-{}", uuid::Uuid::new_v4()));
        let project = root.join("项目 A");
        fs::create_dir_all(&project).unwrap();
        let status = std::process::Command::new(env::current_exe().unwrap())
            .args([
                "--exact",
                "cli::tests::detached_host_releases_project_and_preserves_relative_profile",
            ])
            .current_dir(&project)
            .env(CHILD, "1")
            .env("LUMO_HOST_DATA_ROOT", r"..\用户 数据")
            .status()
            .unwrap();
        assert!(status.success());
        assert!(root.join("项目 B").is_dir());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn help_and_aliases_follow_the_command_registry() {
        command().debug_assert();
        let help = command()
            .try_get_matches_from(["lumo", "help", "skill", "install"])
            .unwrap_err();
        assert_eq!(help.kind(), ErrorKind::DisplayHelp);
        let help = help.to_string();
        assert!(help.contains("Usage: lumo skill install"));
        assert!(help.contains("--cwd"));
        assert!(help.contains("--json"));
        assert!(!help.contains("--tools-mcp"));

        let args = command()
            .try_get_matches_from(["lumo", "skills", "add", "./skill.zip", "--json"])
            .unwrap();
        assert!(args.get_flag("json"));
        assert_eq!(
            args.subcommand_matches("skill").unwrap().subcommand_name(),
            Some("install")
        );
        assert_eq!(
            command()
                .try_get_matches_from([
                    "lumo",
                    "skill",
                    "install",
                    "--repo",
                    "owner/repo",
                    "./skill.zip"
                ])
                .unwrap_err()
                .kind(),
            ErrorKind::ArgumentConflict
        );
    }

    #[test]
    fn desktop_and_stdio_keep_their_existing_launch_paths() {
        assert!(matches!(launch(&[], || false), Launch::Desktop));
        assert!(matches!(launch(&[], || true), Launch::Interactive));
        assert!(matches!(
            launch(&["--cli".into()], || false),
            Launch::Interactive
        ));
        let terminal = || panic!("explicit arguments select the launch mode");
        assert!(matches!(
            launch(&["--background".into()], terminal),
            Launch::Desktop
        ));
        #[cfg(target_os = "macos")]
        assert!(matches!(
            launch(&["-psn_0_1".into()], terminal),
            Launch::Desktop
        ));
        for (name, _) in STDIO_COMMANDS {
            assert!(matches!(
                launch(&[(*name).into()], terminal),
                Launch::Stdio(_)
            ));
        }
        assert!(matches!(
            launch(&["skill".into()], terminal),
            Launch::Command
        ));
        assert!(matches!(
            launch(&["--help".into()], terminal),
            Launch::Command
        ));
    }
}
