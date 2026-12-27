#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
fn main() -> std::process::ExitCode {
    if std::env::args().any(|arg| arg == "--headless-host") {
        lumo_lib::run();
        return std::process::ExitCode::SUCCESS;
    }
    if let Some(code) = lumo_lib::cli::run() {
        return code;
    }
    lumo_lib::run();
    std::process::ExitCode::SUCCESS
}
