use clap::{Arg, ArgAction, ArgMatches, Command};
use serde_json::Value;
use std::{
    ffi::OsString,
    future::Future,
    io::{self, Write},
    process::ExitCode,
};

struct CommandGroup {
    name: &'static str,
    configure: fn(Command) -> Command,
    run: fn(&ArgMatches) -> Result<Output, String>,
}

const COMMAND_GROUPS: &[CommandGroup] = &[
    CommandGroup {
        name: "skill",
        configure: crate::skills::cli::command,
        run: crate::skills::cli::run,
    },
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
    ("--knowledge-mcp", crate::knowledge::serve_stdio),
    ("--memory-mcp", crate::memory::serve_stdio),
    ("--plugin-mcp", crate::plugin_tools::serve_stdio),
    ("--browser-mcp", crate::browser_tools::serve_stdio),
];

fn command() -> Command {
    Command::new("lumo")
        .about("Lumo command-line tools")
        .version(env!("CARGO_PKG_VERSION"))
        .subcommand_required(true)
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
    Stdio(StdioHandler),
}

fn launch(args: &[OsString]) -> Launch {
    let Some(first) = args.first() else {
        return Launch::Desktop;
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

pub fn run() -> Option<ExitCode> {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    match launch(&args) {
        Launch::Desktop => None,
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

fn attach_console() {
    #[cfg(windows)]
    unsafe {
        use windows_sys::Win32::System::Console::{AttachConsole, ATTACH_PARENT_PROCESS};
        AttachConsole(ATTACH_PARENT_PROCESS);
    }
}

pub(crate) fn terminal_path(path: String) -> String {
    let Ok(executable) = std::env::current_exe() else {
        return path;
    };
    let Some(directory) = executable.parent() else {
        return path;
    };
    std::env::join_paths(std::iter::once(directory.to_owned()).chain(std::env::split_paths(&path)))
        .ok()
        .and_then(|combined| combined.into_string().ok())
        .unwrap_or(path)
}

#[cfg(test)]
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
        assert!(matches!(launch(&[]), Launch::Desktop));
        assert!(matches!(launch(&["--background".into()]), Launch::Desktop));
        for (name, _) in STDIO_COMMANDS {
            assert!(matches!(launch(&[(*name).into()]), Launch::Stdio(_)));
        }
        assert!(matches!(launch(&["skill".into()]), Launch::Command));
        assert!(matches!(launch(&["--help".into()]), Launch::Command));
    }
}
