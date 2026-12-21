#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
fn main() -> std::process::ExitCode {
    if let Some(code) = lumo_lib::cli::run() {
        return code;
    }
    lumo_lib::run();
    std::process::ExitCode::SUCCESS
}
