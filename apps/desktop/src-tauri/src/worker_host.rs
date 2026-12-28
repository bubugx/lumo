//! Operations required by durable workers, backed by the process that owns the database.
use crate::{
    host_store::{HostStore, StoredEvent},
    types::RunRequest,
};
use std::{path::PathBuf, sync::Arc};
use tokio::sync::Mutex;

#[cfg(feature = "desktop")]
use tauri::{AppHandle, Emitter, Manager};

#[cfg(feature = "desktop")]
pub(crate) use tauri::async_runtime::spawn;
#[cfg(not(feature = "desktop"))]
pub(crate) use tokio::spawn;

#[cfg(feature = "desktop")]
pub(crate) type Host = AppHandle;
#[cfg(not(feature = "desktop"))]
pub(crate) type Host = Arc<crate::server::Server>;

pub(crate) trait Services {
    fn store(&self) -> HostStore;
    fn workspace_file(&self) -> PathBuf;
    fn agent_path(&self) -> &str;
    fn task_automation(&self) -> Arc<crate::task_inbox::automation::Runtime>;
    fn concierge(&self) -> &crate::task_inbox::concierge::runtime::Scheduler;
    fn task_automation_if_ready(&self) -> Option<Arc<crate::task_inbox::automation::Runtime>> {
        Some(self.task_automation())
    }
    fn concierge_if_ready(&self) -> Option<&crate::task_inbox::concierge::runtime::Scheduler> {
        Some(self.concierge())
    }
    fn save_mutex(&self) -> Arc<Mutex<()>>;
    fn queue(&self) -> Arc<crate::host_queue_runtime::Runtime>;
    fn execution(&self) -> Arc<crate::host_execution::Runtime>;
    fn team(&self) -> Arc<crate::host_team_runtime::Runtime>;
    fn diagnostics(&self) -> crate::diagnostics::Diagnostics;
    fn runs(&self) -> &Mutex<std::collections::HashMap<String, Arc<crate::engine::Process>>>;
    fn observed_git(&self, cwd: &str);
    fn publish(&self, events: Vec<StoredEvent>);
    async fn run(&self, request: RunRequest) -> Result<(), String>;
    async fn stop(&self, id: String) -> Result<(), String>;
}

#[cfg(feature = "desktop")]
impl Services for AppHandle {
    fn store(&self) -> HostStore {
        self.state::<crate::Hub>().host.clone()
    }
    fn workspace_file(&self) -> PathBuf {
        self.state::<crate::Hub>().file.clone()
    }
    fn agent_path(&self) -> &str {
        &self.state::<crate::Hub>().inner().path
    }
    fn task_automation(&self) -> Arc<crate::task_inbox::automation::Runtime> {
        self.state::<Arc<crate::task_inbox::automation::Runtime>>().inner().clone()
    }
    fn task_automation_if_ready(&self) -> Option<Arc<crate::task_inbox::automation::Runtime>> {
        self.try_state::<Arc<crate::task_inbox::automation::Runtime>>()
            .map(|state| state.inner().clone())
    }
    fn concierge(&self) -> &crate::task_inbox::concierge::runtime::Scheduler {
        self.state::<crate::task_inbox::concierge::runtime::Scheduler>().inner()
    }
    fn concierge_if_ready(&self) -> Option<&crate::task_inbox::concierge::runtime::Scheduler> {
        self.try_state::<crate::task_inbox::concierge::runtime::Scheduler>()
            .map(|state| state.inner())
    }
    fn save_mutex(&self) -> Arc<Mutex<()>> {
        self.state::<crate::Hub>().save_lock.clone()
    }
    fn queue(&self) -> Arc<crate::host_queue_runtime::Runtime> {
        self.state::<Arc<crate::host_queue_runtime::Runtime>>()
            .inner()
            .clone()
    }
    fn execution(&self) -> Arc<crate::host_execution::Runtime> {
        self.state::<Arc<crate::host_execution::Runtime>>()
            .inner()
            .clone()
    }
    fn team(&self) -> Arc<crate::host_team_runtime::Runtime> {
        self.state::<Arc<crate::host_team_runtime::Runtime>>()
            .inner()
            .clone()
    }
    fn diagnostics(&self) -> crate::diagnostics::Diagnostics {
        self.state::<crate::diagnostics::Diagnostics>()
            .inner()
            .clone()
    }
    fn runs(&self) -> &Mutex<std::collections::HashMap<String, Arc<crate::engine::Process>>> {
        &self.state::<crate::Hub>().inner().runs
    }
    fn observed_git(&self, cwd: &str) {
        let _ = self.emit_to(
            "main",
            "git-changes-observed",
            serde_json::json!({"cwd":cwd}),
        );
    }
    fn publish(&self, events: Vec<StoredEvent>) {
        crate::host_execution::publish_desktop(self, events);
    }
    async fn run(&self, request: RunRequest) -> Result<(), String> {
        crate::run_agent(self.clone(), self.state::<crate::Hub>(), request, None).await
    }
    async fn stop(&self, id: String) -> Result<(), String> {
        crate::stop_agent(self.clone(), id).await
    }
}
