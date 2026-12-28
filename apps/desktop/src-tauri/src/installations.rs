//! Shared installation lifecycle, separate from any CLI or plugin install
//! strategy. A target has one owner until cleanup/activation completes. An
//! interrupted operation is recorded but never automatically replayed.
use crate::{host_store::fingerprint, storage};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{SystemTime, UNIX_EPOCH},
};
use tokio::sync::watch;

const MAX_LOG_BYTES: usize = 64 * 1024;
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Phase {
    Queued,
    Downloading,
    Executing,
    Verifying,
    Activating,
    Succeeded,
    Failed,
    Cancelled,
    Interrupted,
}
impl Phase {
    pub fn terminal(self) -> bool {
        matches!(
            self,
            Self::Succeeded | Self::Failed | Self::Cancelled | Self::Interrupted
        )
    }
    fn order(self) -> u8 {
        match self {
            Self::Queued => 0,
            Self::Downloading => 1,
            Self::Executing => 2,
            Self::Verifying => 3,
            Self::Activating => 4,
            _ => 5,
        }
    }
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum TargetKind {
    Cli,
    Plugin,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Target {
    pub kind: TargetKind,
    pub id: String,
}
impl Target {
    fn key(&self) -> Result<String, String> {
        if self.id.is_empty()
            || self.id.len() > 150
            || self.id.starts_with('.')
            || !self
                .id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
        {
            return Err("安装目标标识无效".into());
        }
        Ok(format!(
            "{}:{}",
            if self.kind == TargetKind::Cli {
                "cli"
            } else {
                "plugin"
            },
            self.id
        ))
    }
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Task {
    pub id: String,
    pub target: Target,
    pub fingerprint: String,
    pub phase: Phase,
    pub detail: String,
    pub logs: String,
    pub cancel_requested: bool,
    pub created_at: u64,
    pub updated_at: u64,
}
struct State {
    tasks: HashMap<String, Task>,
    active: HashMap<String, watch::Sender<bool>>,
    cli_users: HashMap<String, usize>,
}
struct Inner {
    root: PathBuf,
    state: Mutex<State>,
}
#[derive(Clone)]
pub struct Installations(Arc<Inner>);
pub enum Begin {
    New(Lease),
    Existing(Task),
}
pub struct Lease {
    context: Context,
    finished: bool,
}
/// A query or login owns this permit until its child has actually exited.
/// It is independent of persisted installation receipts and never blocks a
/// different Agent or a plugin with the same identifier.
#[must_use]
pub struct CliUse {
    manager: Installations,
    key: String,
}
#[derive(Clone)]
pub struct Context {
    manager: Installations,
    id: String,
    cancel: watch::Receiver<bool>,
}
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
fn valid_id(id: &str) -> Result<(), String> {
    uuid::Uuid::parse_str(id)
        .map(|_| ())
        .map_err(|_| "安装任务标识无效".into())
}
fn safe_log(value: &str) -> String {
    value
        .lines()
        .map(|line| {
            let lower = line.to_ascii_lowercase();
            if [
                "authorization:",
                "api_key",
                "api-key",
                "apikey",
                "password",
                "access_token",
                "refresh_token",
                "figd_",
                "sk-",
                "npm_",
            ]
            .iter()
            .any(|word| lower.contains(word))
            {
                "[已省略可能含凭据的输出]".to_owned()
            } else {
                line.chars()
                    .filter(|c| !c.is_control() || *c == '\t')
                    .take(4096)
                    .collect()
            }
        })
        .collect::<Vec<_>>()
        .join("\n")
}
fn bound_log(log: &mut String) {
    if log.len() > MAX_LOG_BYTES {
        let mut cut = log.len() - MAX_LOG_BYTES;
        while !log.is_char_boundary(cut) {
            cut += 1;
        }
        log.drain(..cut);
    }
}
impl Installations {
    pub async fn start(&self, id: String, target: Target, plan: Value) -> Result<Begin, String> {
        let manager = self.clone();
        tokio::task::spawn_blocking(move || manager.begin(&id, target, &plan))
            .await
            .map_err(|e| e.to_string())?
    }
    /// Call from setup or a blocking pool; atomic state writes never run in a
    /// protocol reader or a rendering/event callback.
    pub fn open(root: &Path) -> Result<Self, String> {
        std::fs::create_dir_all(root).map_err(|e| e.to_string())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(root, std::fs::Permissions::from_mode(0o700))
                .map_err(|e| e.to_string())?;
        }
        let mut tasks = HashMap::new();
        for entry in std::fs::read_dir(root).map_err(|e| e.to_string())? {
            let entry = entry.map_err(|e| e.to_string())?;
            let path = entry.path();
            if path.extension().and_then(|p| p.to_str()) != Some("json") {
                continue;
            }
            let meta = std::fs::symlink_metadata(&path).map_err(|e| e.to_string())?;
            if !meta.is_file() || meta.len() > 256 * 1024 {
                return Err("安装任务记录不是有效的本机文件".into());
            }
            let mut task: Task =
                serde_json::from_slice(&std::fs::read(&path).map_err(|e| e.to_string())?)
                    .map_err(|_| "安装任务记录损坏；请保留诊断信息后修复")?;
            valid_id(&task.id)?;
            task.target.key()?;
            if path.file_stem().and_then(|s| s.to_str()) != Some(task.id.as_str()) {
                return Err("安装任务记录标识不一致".into());
            }
            if !task.phase.terminal() {
                task.phase = Phase::Interrupted;
                task.detail =
                    "应用退出时安装尚未结束，请检查已安装状态后重新操作；不会自动重跑安装命令。"
                        .into();
                task.updated_at = now();
                storage::save(
                    &path,
                    &serde_json::to_value(&task).map_err(|e| e.to_string())?,
                )?;
            }
            bound_log(&mut task.logs);
            tasks.insert(task.id.clone(), task);
        }
        Ok(Self(Arc::new(Inner {
            root: root.to_owned(),
            state: Mutex::new(State {
                tasks,
                active: HashMap::new(),
                cli_users: HashMap::new(),
            }),
        })))
    }
    /// Keep task receipts/idempotency indefinitely; expire only diagnostic text.
    pub fn maintain_logs(&self) -> Result<u64,String> {
        let mut state=self.0.state.lock().map_err(|_|"安装状态不可用")?;
        let cutoff=now().saturating_sub(crate::storage_files::LOG_DAYS*86400*1000);
        let mut order=state.tasks.values().filter(|t|t.phase.terminal()).map(|t|(t.updated_at,t.id.clone())).collect::<Vec<_>>();order.sort();
        let mut total=state.tasks.values().map(|t|t.logs.len()as u64).sum::<u64>();
        for(updated,id)in order {let task=state.tasks.get_mut(&id).unwrap();if !task.logs.is_empty()&&(updated<cutoff||total>64*1024*1024){total=total.saturating_sub(task.logs.len()as u64);task.logs.clear();self.persist(task)?;}}
        Ok(total)
    }
    fn persist(&self, task: &Task) -> Result<(), String> {
        storage::save(
            &self.0.root.join(format!("{}.json", task.id)),
            &serde_json::to_value(task).map_err(|e| e.to_string())?,
        )
    }
    pub fn list(&self) -> Result<Vec<Task>, String> {
        let state = self.0.state.lock().map_err(|_| "安装状态不可用")?;
        let mut tasks = state.tasks.values().cloned().collect::<Vec<_>>();
        tasks.sort_by(|a, b| {
            b.created_at
                .cmp(&a.created_at)
                .then_with(|| a.id.cmp(&b.id))
        });
        Ok(tasks)
    }
    pub fn get(&self, id: &str) -> Result<Option<Task>, String> {
        valid_id(id)?;
        Ok(self
            .0
            .state
            .lock()
            .map_err(|_| "安装状态不可用")?
            .tasks
            .get(id)
            .cloned())
    }
    /// In-memory admission check: never read or sort persisted task logs in the
    /// Agent startup path. Call under Hub.lifecycle at final launch admission.
    pub fn assert_cli_available(&self, agent_id: &str) -> Result<(), String> {
        let key = Target {
            kind: TargetKind::Cli,
            id: agent_id.into(),
        }
        .key()?;
        if self
            .0
            .state
            .lock()
            .map_err(|_| "安装状态不可用")?
            .active
            .contains_key(&key)
        {
            return Err("此 Agent 正在安装、更新或移除，请等待完成后重试。".into());
        }
        Ok(())
    }
    pub fn use_cli(&self, agent_id: &str) -> Result<CliUse, String> {
        let key = Target {
            kind: TargetKind::Cli,
            id: agent_id.into(),
        }
        .key()?;
        let mut state = self.0.state.lock().map_err(|_| "安装状态不可用")?;
        if state.active.contains_key(&key) {
            return Err("此 Agent 正在安装、更新或移除，请等待完成后重试。".into());
        }
        *state.cli_users.entry(key.clone()).or_default() += 1;
        Ok(CliUse {
            manager: self.clone(),
            key,
        })
    }
    /// Raw requests and credentials are hashed, never written to task records.
    pub fn begin(&self, id: &str, target: Target, plan: &Value) -> Result<Begin, String> {
        valid_id(id)?;
        let key = target.key()?;
        let digest = fingerprint(plan);
        let mut state = self.0.state.lock().map_err(|_| "安装状态不可用")?;
        if let Some(old) = state.tasks.get(id) {
            if old.target != target || old.fingerprint != digest {
                return Err("安装任务标识已用于不同计划".into());
            }
            return Ok(Begin::Existing(old.clone()));
        }
        if state.active.contains_key(&key) {
            return Err("该目标正在安装或清理，请等待结束后操作".into());
        }
        if state.cli_users.contains_key(&key) {
            return Err(
                "此 Agent 正在查询模型、额度或登录账号，请等待结束或关闭登录终端后重试。".into(),
            );
        }
        let time = now();
        let task = Task {
            id: id.into(),
            target,
            fingerprint: digest,
            phase: Phase::Queued,
            detail: "等待安装".into(),
            logs: String::new(),
            cancel_requested: false,
            created_at: time,
            updated_at: time,
        };
        self.persist(&task)?;
        let (cancel, receiver) = watch::channel(false);
        state.active.insert(key, cancel);
        state.tasks.insert(id.into(), task);
        Ok(Begin::New(Lease {
            context: Context {
                manager: self.clone(),
                id: id.into(),
                cancel: receiver,
            },
            finished: false,
        }))
    }
    fn update(
        &self,
        id: &str,
        f: impl FnOnce(&mut Task) -> Result<(), String>,
    ) -> Result<Task, String> {
        let mut state = self.0.state.lock().map_err(|_| "安装状态不可用")?;
        let mut next = state.tasks.get(id).ok_or("安装任务不存在")?.clone();
        f(&mut next)?;
        next.updated_at = now();
        self.persist(&next)?;
        state.tasks.insert(id.into(), next.clone());
        Ok(next)
    }
    pub fn cancel(&self, id: &str) -> Result<Task, String> {
        // Hold the target lock through persistence AND notification. Otherwise
        // this operation could signal the next install after the owner finishes.
        let mut state = self.0.state.lock().map_err(|_| "安装状态不可用")?;
        let mut next = state.tasks.get(id).ok_or("安装任务不存在")?.clone();
        if next.phase.terminal() {
            return Err("安装任务已经结束".into());
        }
        if next.phase == Phase::Activating {
            return Err("正在完成原子切换，请等待安装结束".into());
        }
        next.cancel_requested = true;
        next.detail = "正在取消并清理临时安装…".into();
        next.updated_at = now();
        self.persist(&next)?;
        state.tasks.insert(id.into(), next.clone());
        if let Some(sender) = state.active.get(&next.target.key()?) {
            let _ = sender.send(true);
        }
        Ok(next)
    }
    fn finish(&self, id: &str, phase: Phase, detail: &str) -> Result<Task, String> {
        let task = self.update(id, |t| {
            if t.phase.terminal() {
                return Err("不能重新打开已结束的安装任务".into());
            }
            t.phase = if t.cancel_requested {
                Phase::Cancelled
            } else {
                phase
            };
            t.detail = safe_log(detail);
            Ok(())
        })?;
        self.0
            .state
            .lock()
            .map_err(|_| "安装状态不可用")?
            .active
            .remove(&task.target.key()?);
        Ok(task)
    }
}
impl CliUse {
    /// Detach cleanup from the IPC waiter's lifetime. Closing a dialog or
    /// dropping its request must not release an executable still being used.
    pub async fn run<T: Send + 'static>(
        self,
        operation: impl std::future::Future<Output = Result<T, String>> + Send + 'static,
    ) -> Result<T, String> {
        tokio::spawn(async move {
            let _usage = self;
            operation.await
        })
        .await
        .map_err(|_| "Agent 查询任务意外中断".to_string())?
    }
}
impl Drop for CliUse {
    fn drop(&mut self) {
        if let Ok(mut state) = self.manager.0.state.lock() {
            if let Some(count) = state.cli_users.get_mut(&self.key) {
                *count -= 1;
                if *count == 0 {
                    state.cli_users.remove(&self.key);
                }
            }
        }
    }
}
impl Lease {
    pub fn context(&self) -> Context {
        self.context.clone()
    }
    pub fn finish(mut self, result: Result<(), String>) -> Result<Task, String> {
        let (phase, detail) = match &result {
            Ok(()) => (Phase::Succeeded, "安装完成"),
            Err(error) => (Phase::Failed, error.as_str()),
        };
        let task = self
            .context
            .manager
            .finish(&self.context.id, phase, detail)?;
        self.finished = true;
        Ok(task)
    }
    pub async fn complete(self, result: Result<(), String>) -> Result<Task, String> {
        tokio::task::spawn_blocking(move || self.finish(result))
            .await
            .map_err(|e| e.to_string())?
    }
}
impl Drop for Lease {
    fn drop(&mut self) {
        if !self.finished {
            let _ = self.context.manager.finish(
                &self.context.id,
                Phase::Interrupted,
                "安装流程意外中断，请检查状态后重新操作。",
            );
        }
    }
}
impl Context {
    pub async fn step(&self, phase: Phase, detail: &str) -> Result<Task, String> {
        let context = self.clone();
        let detail = detail.to_owned();
        tokio::task::spawn_blocking(move || context.advance(phase, &detail))
            .await
            .map_err(|e| e.to_string())?
    }
    pub fn cancelled(&self) -> bool {
        *self.cancel.borrow()
    }
    pub async fn wait_cancelled(&mut self) {
        if self.cancelled() {
            return;
        }
        while self.cancel.changed().await.is_ok() {
            if self.cancelled() {
                return;
            }
        }
    }
    pub fn advance(&self, phase: Phase, detail: &str) -> Result<Task, String> {
        self.manager.update(&self.id, |t| {
            if t.phase.terminal() || phase.terminal() || phase.order() < t.phase.order() {
                return Err("安装阶段切换无效".into());
            }
            if t.cancel_requested {
                return Err("安装已请求取消".into());
            }
            t.phase = phase;
            t.detail = safe_log(detail);
            Ok(())
        })
    }
    pub fn log(&self, line: &str) -> Result<Task, String> {
        self.manager.update(&self.id, |t| {
            if t.phase.terminal() {
                return Err("安装任务已经结束".into());
            }
            t.logs.push_str(&safe_log(line));
            t.logs.push('\n');
            bound_log(&mut t.logs);
            Ok(())
        })
    }
}
#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn installation_tasks(state: tauri::State<'_, crate::Hub>) -> Result<Vec<Task>, String> {
    let manager = state.installations.clone();
    tokio::task::spawn_blocking(move || {
        let mut tasks = manager.list()?;
        tasks.truncate(100);
        // The list is a summary. Read bounded logs only for the selected task.
        for task in &mut tasks {
            task.logs.clear();
        }
        Ok(tasks)
    })
    .await
    .map_err(|e| e.to_string())?
}
#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn installation_task(
    state: tauri::State<'_, crate::Hub>,
    task_id: String,
) -> Result<Option<Task>, String> {
    let manager = state.installations.clone();
    tokio::task::spawn_blocking(move || manager.get(&task_id))
        .await
        .map_err(|e| e.to_string())?
}
#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn cancel_installation(
    state: tauri::State<'_, crate::Hub>,
    task_id: String,
) -> Result<Task, String> {
    let manager = state.installations.clone();
    tokio::task::spawn_blocking(move || manager.cancel(&task_id))
        .await
        .map_err(|e| e.to_string())?
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn root() -> PathBuf {
        std::env::temp_dir().join(format!("lumo-install-{}", uuid::Uuid::new_v4()))
    }
    fn target(kind: TargetKind) -> Target {
        Target {
            kind,
            id: "example".into(),
        }
    }
    fn begin(manager: &Installations, id: &str, kind: TargetKind) -> Lease {
        match manager
            .begin(id, target(kind), &json!({"version":1}))
            .unwrap()
        {
            Begin::New(l) => l,
            _ => panic!("unexpected reuse"),
        }
    }
    #[test]
    fn log_retention_preserves_task_receipts_and_running_work(){
        let root=root();let m=Installations::open(&root).unwrap();let id=uuid::Uuid::new_v4().to_string();let lease=begin(&m,&id,TargetKind::Plugin);lease.context().log("old diagnostic").unwrap();lease.finish(Ok(())).unwrap();
        {let mut state=m.0.state.lock().unwrap();state.tasks.get_mut(&id).unwrap().updated_at=now()-8*86400*1000;}
        m.maintain_logs().unwrap();let task=m.0.state.lock().unwrap().tasks[&id].clone();assert!(task.logs.is_empty());assert_eq!(task.phase,Phase::Succeeded);
        assert!(matches!(m.begin(&id,target(TargetKind::Plugin),&json!({"version":1})).unwrap(),Begin::Existing(_)));
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn cli_readers_and_installations_are_mutually_exclusive_per_target() {
        let root = root();
        let manager = Installations::open(&root).unwrap();
        let first = manager.use_cli("example").unwrap();
        let second = manager.use_cli("example").unwrap();
        let install = || {
            manager.begin(
                &uuid::Uuid::new_v4().to_string(),
                target(TargetKind::Cli),
                &json!({}),
            )
        };
        assert!(install().is_err());
        let other = manager.use_cli("another-agent").unwrap();
        begin(
            &manager,
            &uuid::Uuid::new_v4().to_string(),
            TargetKind::Plugin,
        )
        .finish(Ok(()))
        .unwrap();
        drop(first);
        assert!(
            install().is_err(),
            "one remaining reader still owns the CLI"
        );
        drop(second);
        let Begin::New(lease) = install().unwrap() else {
            panic!("new installation")
        };
        assert!(manager.use_cli("example").is_err());
        assert!(manager.use_cli("another-agent").is_ok());
        manager.cancel(&lease.context.id).unwrap();
        assert!(manager.use_cli("example").is_err(), "cleanup has not ended");
        lease.finish(Ok(())).unwrap();
        assert!(manager.use_cli("example").is_ok());
        drop(other);
        std::fs::remove_dir_all(root).unwrap();
    }
    #[tokio::test]
    async fn cli_query_permit_survives_abandoned_ipc_waiter_until_operation_ends() {
        let root = root();
        let manager = Installations::open(&root).unwrap();
        let usage = manager.use_cli("example").unwrap();
        let (started, ready) = tokio::sync::oneshot::channel();
        let (release, stop) = tokio::sync::oneshot::channel();
        let waiter = tokio::spawn(usage.run(async move {
            let _ = started.send(());
            let _ = stop.await;
            Ok(())
        }));
        ready.await.unwrap();
        waiter.abort();
        let _ = waiter.await;
        assert!(manager
            .begin(
                &uuid::Uuid::new_v4().to_string(),
                target(TargetKind::Cli),
                &json!({})
            )
            .is_err());
        release.send(()).unwrap();
        tokio::time::timeout(std::time::Duration::from_secs(2), async {
            loop {
                if let Ok(Begin::New(lease)) = manager.begin(
                    &uuid::Uuid::new_v4().to_string(),
                    target(TargetKind::Cli),
                    &json!({}),
                ) {
                    lease.finish(Ok(())).unwrap();
                    break;
                }
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn owns_target_until_cleanup_and_binds_retries_to_one_plan() {
        let root = root();
        let m = Installations::open(&root).unwrap();
        let id = uuid::Uuid::new_v4().to_string();
        let lease = begin(&m, &id, TargetKind::Cli);
        assert!(m.assert_cli_available("example").is_err());
        assert!(m.assert_cli_available("another-agent").is_ok());
        assert!(matches!(
            m.begin(&id, target(TargetKind::Cli), &json!({"version":1}))
                .unwrap(),
            Begin::Existing(_)
        ));
        assert!(m
            .begin(&id, target(TargetKind::Cli), &json!({"version":2}))
            .is_err());
        assert!(m
            .begin(
                &uuid::Uuid::new_v4().to_string(),
                target(TargetKind::Cli),
                &json!({})
            )
            .is_err());
        // A plugin with the same ID is a distinct permission/install domain.
        let plugin = begin(&m, &uuid::Uuid::new_v4().to_string(), TargetKind::Plugin);
        plugin.finish(Ok(())).unwrap();
        m.cancel(&id).unwrap();
        assert!(lease.context().cancelled());
        assert!(
            m.assert_cli_available("example").is_err(),
            "cancellation must finish cleanup before allowing new launches"
        );
        assert!(m
            .begin(
                &uuid::Uuid::new_v4().to_string(),
                target(TargetKind::Cli),
                &json!({})
            )
            .is_err());
        assert_eq!(lease.finish(Ok(())).unwrap().phase, Phase::Cancelled);
        assert!(m.assert_cli_available("example").is_ok());
        let next = begin(&m, &uuid::Uuid::new_v4().to_string(), TargetKind::Cli);
        next.finish(Ok(())).unwrap();
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn recovered_work_is_interrupted_never_automatically_restarted() {
        let root = root();
        let m = Installations::open(&root).unwrap();
        let id = uuid::Uuid::new_v4().to_string();
        let lease = begin(&m, &id, TargetKind::Cli);
        lease.context().advance(Phase::Executing, "安装中").unwrap();
        let restored = Installations::open(&root).unwrap();
        let tasks = restored.list().unwrap();
        assert_eq!(tasks[0].phase, Phase::Interrupted);
        assert!(matches!(
            restored
                .begin(&id, target(TargetKind::Cli), &json!({"version":1}))
                .unwrap(),
            Begin::Existing(_)
        ));
        drop(lease);
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn activation_is_an_uncancellable_commit_and_logs_remain_bounded_and_redacted() {
        let root = root();
        let m = Installations::open(&root).unwrap();
        let id = uuid::Uuid::new_v4().to_string();
        let lease = begin(&m, &id, TargetKind::Cli);
        let context = lease.context();
        for _ in 0..30 {
            context.log(&"中文日志".repeat(2000)).unwrap();
        }
        context.log("authorization: Bearer private-secret").unwrap();
        let task = context.advance(Phase::Activating, "切换安装版本").unwrap();
        assert!(task.logs.len() <= MAX_LOG_BYTES);
        assert!(!task.logs.contains("private-secret"));
        assert!(m.cancel(&id).is_err());
        assert!(context.advance(Phase::Executing, "backwards").is_err());
        assert_eq!(lease.finish(Ok(())).unwrap().phase, Phase::Succeeded);
        assert!(context.log("late").is_err());
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn a_dropped_owner_is_recorded_and_unlocks_target_without_replaying_side_effects() {
        let root = root();
        let m = Installations::open(&root).unwrap();
        let id = uuid::Uuid::new_v4().to_string();
        drop(begin(&m, &id, TargetKind::Cli));
        assert_eq!(m.list().unwrap()[0].phase, Phase::Interrupted);
        assert!(m
            .begin("../outside", target(TargetKind::Cli), &json!({}))
            .is_err());
        let next = begin(&m, &uuid::Uuid::new_v4().to_string(), TargetKind::Cli);
        next.finish(Err("download failed".into())).unwrap();
        std::fs::remove_dir_all(root).unwrap();
    }
}
