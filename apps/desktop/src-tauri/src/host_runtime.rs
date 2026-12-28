//! Durable runtime initialization shared by Host entry points.
use crate::{data_home, host_store::HostStore, storage};
use serde_json::json;
use std::path::{Path, PathBuf};

/// The caller holds the data-directory lease through shutdown. Recovery must
/// finish before a client can submit new work or read the projection.
pub(crate) fn prepare_data(destination: &Path, previous: &Path) -> Result<PathBuf, String> {
    let file = data_home::initialize(destination, previous)?;
    if !file.is_file() {
        storage::save(
            &file,
            &json!({
                "version": 1,
                "sessions": [],
                "workspaces": [],
                "agents": [],
                "profiles": [],
                "roles": [],
                "resources": [],
                "plugins": [],
                "hostEventCursor": 0,
                "hostSessionRevision": 0,
                "activeSession": "",
                "activeWorkspace": ""
            }),
        )?;
    }
    Ok(file)
}

pub(crate) fn open(destination: &Path) -> Result<HostStore, String> {
    let host = HostStore::open(&destination.join("host-runtime"))?;
    crate::client_storage::initialize(destination)?;
    crate::deployment::recover(destination)?;
    host.recover_interrupted()?;
    host.execution_schema()?;
    host.execution_recover()?;
    crate::host_queue::schema(&host)?;
    crate::session_tools::assignment::schema(&host)?;
    crate::task_inbox::schema(&host)?;
    crate::host_queue_runtime::recover(&host)?;
    crate::host_team::schema(&host)?;
    crate::host_team::recover(&host)?;
    crate::checkpoints::schema(&host)?;
    crate::checkpoints::recover(&host)?;
    crate::control_mcp::initialize(&host)?;
    crate::remote_tasks::initialize(&host)?;
    Ok(host)
}
