#![cfg_attr(all(feature = "desktop", not(debug_assertions)), windows_subsystem = "windows")]
fn main() -> std::process::ExitCode {
    if std::env::args().any(|arg| arg == "--headless-host") {
        #[cfg(feature = "desktop")]
        lumo_lib::run();
        #[cfg(not(feature = "desktop"))]
        if let Err(error) = lumo_lib::run() {
            eprintln!("{error}");
            return std::process::ExitCode::FAILURE;
        }
        return std::process::ExitCode::SUCCESS;
    }
    if let Some(code) = lumo_lib::cli::run() {
        return code;
    }
    #[cfg(feature = "desktop")]
    lumo_lib::run();
    std::process::ExitCode::SUCCESS
}
