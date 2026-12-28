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
        .about("Lumo command-line tools")
        .version(env!("CARGO_PKG_VERSION"))
        .subcommand_required(true)
        .after_help("Run 'lumo <command> --help' for command-specific options and usage.")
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
        } else {
            writeln!(output, "{}", self.text).map_err(|error| error.to_string())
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
    Attach,
    Stdio(StdioHandler),
}

fn launch(args: &[OsString], from_terminal: impl FnOnce() -> bool) -> Launch {
    let Some(first) = args.first() else {
        return if from_terminal() {
            Launch::Attach
        } else {
            Launch::Desktop
        };
    };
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
    if std::env::var_os("APPIMAGE").is_some() && std::env::var_os("APPDIR").is_some() {
        return false;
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
    let mut args: Vec<_> = process_args.collect();
    match launch(&args, || invoked_from_terminal(program.as_deref())) {
        #[cfg(feature = "desktop")]
        Launch::Desktop => None,
        #[cfg(not(feature = "desktop"))]
        Launch::Desktop => Some(match crate::headless_cli::attach().and_then(|output| output.write(false)) {
            Ok(()) => ExitCode::SUCCESS,
            Err(error) => failure(&error),
        }),
        Launch::Attach => {
            attach_console();
            Some(
                match crate::headless_cli::attach().and_then(|output| output.write(false)) {
                    Ok(()) => ExitCode::SUCCESS,
                    Err(error) => failure(&error),
                },
            )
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
            if args.is_empty() {
                args.push("--help".into());
            }
            let matches = match command().no_binary_name(true).try_get_matches_from(args) {
                Ok(matches) => matches,
                Err(error) => {
                    let code = error.exit_code();
                    let _ = error.print();
                    return Some(ExitCode::from(code as u8));
                }
            };
            let (name, args) = matches.subcommand().expect("a command is required");
            let group = COMMAND_GROUPS
                .iter()
                .find(|group| group.name == name)
                .expect("the command was registered");
            let result =
                (group.run)(args).and_then(|output| output.write(matches.get_flag("json")));
            Some(match result {
                Ok(()) => ExitCode::SUCCESS,
                Err(error) => failure(&error),
            })
        }
    }
}

fn failure(error: &str) -> ExitCode {
    eprintln!("{error}");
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
        assert!(matches!(launch(&[], || true), Launch::Attach));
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
