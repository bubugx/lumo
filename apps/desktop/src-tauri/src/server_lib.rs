mod deveco_agreement;
pub mod cli;
mod concierge_prompt;
mod credentials;
mod client_storage;
mod embeddings;
#[path = "memory/mod.rs"]
mod memory;
mod git_writer;
mod headless_cli;
mod host_profile;
mod host_role_policy;
mod host_sessions;
mod schedule_timing;
mod search_terms;
mod host_snapshot;
mod host_store;
mod host_transport;
mod lumo_guide;
mod plugin_authorization;
mod remote_pairing;
mod remote_projects;
mod startup_payload;
mod storage;
mod browser_tools;
mod task_inbox;
#[path = "team_collaboration/projection.rs"]
mod team_task_projection;
mod tool_catalog;
mod tool_input;
mod transcript_payload;
mod types;
mod user_home;
mod worker_host;
mod workspace_history;

mod server;
pub use server::run;

fn shell_path() -> String {
    agent_launch_path::local_search_path(&std::env::var("PATH").unwrap_or_default())
}
mod a2a;
mod agent_launch_path;
mod desktop_agents;
mod agent_products;
mod agent_storage;
mod agent_usage;
mod attachments;
mod cli_catalog;
mod cli_install;
mod cli_process;
mod cursor_models;
mod data_home;
mod data_paths;
mod diagnostics;
mod engine;
mod execution_trace;
mod file_access;
mod file_preview;
mod host_events;
mod installations;
mod mcp;
mod model_formats;
mod model_gateway;
mod model_selection;
mod model_stream;
mod network;
mod oauth;
mod projects;
mod provider_connections;
mod resource_policy;
mod session_title;
mod storage_files;

mod checkpoints;
use agent_launch_path::{
    executable_candidate, prepare_agent_launch, refreshed_agent_path, resolve_command,
};
fn background_command(program: &str) -> tokio::process::Command {
    let mut command = tokio::process::Command::new(program);
    cli_process::hide_console(&mut command);
    command
}

mod knowledge;
mod language;
mod notifications;
mod resource_files;
mod resource_tools;
mod resource_removal;
mod skills;
mod schedule_tools;
mod requirements;
mod requirements_workflow;
mod deployment;
mod plugin_git;
mod server_plugins;
mod server_settings;
mod server_workflows;
mod management_tools;
mod personal_tools;
mod session_tools;
mod knowledge_manifest;
mod plugin_contract;
mod project_composer;
mod skill_metadata;
use project_composer::{project_commands, project_file_matches};

mod git_change_cache;
mod git_change_watch;
mod git_snapshot;
mod git_worktree;
mod host_authority;
mod host_execution;
mod host_preparation;
mod host_queue;
mod host_queue_runtime;
mod host_team;
mod remote_tasks;
use git_snapshot::read_git_snapshot;

async fn git_change_baseline(cwd: String) -> Result<serde_json::Value, String> {
    git_change_cache::read(cwd, false, Some(std::time::Instant::now())).await
}

async fn git_changes_since(
    cwd: String,
    since: std::time::Instant,
) -> Result<serde_json::Value, String> {
    git_change_cache::read(cwd, true, Some(since)).await
}
mod host_team_runtime;
mod relay_io;
mod server_remote;
