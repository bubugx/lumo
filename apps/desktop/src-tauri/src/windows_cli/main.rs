#[cfg(windows)]
mod user_path;

#[cfg(windows)]
fn main() {
    match run() {
        Ok(code) => std::process::exit(code),
        Err(error) => {
            eprintln!("lumo: {error}");
            std::process::exit(1);
        }
    }
}

#[cfg(windows)]
fn run() -> std::io::Result<i32> {
    use std::{env, io, process::Command};

    let mut args: Vec<_> = env::args_os().skip(1).collect();
    let executable = env::current_exe()?;
    let cli_dir = executable.parent().ok_or(io::ErrorKind::NotFound)?;
    if let [option] = args.as_slice() {
        match option.to_str() {
            Some("--register-user-path") => return user_path::register(cli_dir).map(|()| 0),
            Some("--unregister-user-path") => return user_path::unregister(cli_dir).map(|()| 0),
            _ => {}
        }
    }

    // A console executable makes both CMD and PowerShell wait for the GUI binary.
    if args.is_empty() {
        args.extend(["host".into(), "start".into()]);
    }
    let application = cli_dir.parent().ok_or(io::ErrorKind::NotFound)?;
    let status = Command::new(application.join("lumo.exe"))
        .args(args)
        .status()?;
    Ok(status.code().unwrap_or(1))
}

#[cfg(not(windows))]
fn main() {
    eprintln!("This launcher is for the Windows installer.");
    std::process::exit(1);
}
