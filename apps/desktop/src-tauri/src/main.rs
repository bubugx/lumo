#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
fn main() {
    if !lumo_lib::knowledge_cli() {
        lumo_lib::run()
    }
}
