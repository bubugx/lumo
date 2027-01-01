use super::*;
use crate::host_store::fingerprint;
use std::{
    collections::{HashMap, HashSet},
    sync::{Arc, Weak},
    time::{Duration, Instant},
};
use tokio::sync::{Mutex, Notify};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Policy {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default = "auto_role")]
    pub role_mode: String,
    #[serde(default)]
    pub role_id: Option<String>,
    #[serde(default)]
    pub dependencies: Vec<String>,
    #[serde(default)]
    pub column_id: Option<String>,
    #[serde(default)]
    pub rules: String,
    // Preserve the legacy wire value used in existing task request fingerprints.
    #[serde(default = "legacy_max_attempts", rename = "maxAttempts")]
    pub(super) _legacy_max_attempts: u32,
}
fn auto_role() -> String {
    "auto".into()
}
fn legacy_max_attempts() -> u32 {
    3
}
impl Default for Policy {
    fn default() -> Self {
        Self {
            enabled: false,
            role_mode: auto_role(),
            role_id: None,
            dependencies: vec![],
            column_id: None,
            rules: String::new(),
            _legacy_max_attempts: legacy_max_attempts(),
        }
    }
}
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Management {
    pub checkpoint_run: Option<String>,
    pub archived_at: Option<u64>,
    pub attempt: u32,
    pub error: Option<String>,
    pub rules_snapshot: String,
    pub rules_run: Option<String>,
    pub role_policy: String,
    pub role: Option<super::roles::Choice>,
    // Background matches become actual assignments when a later turn is prepared.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub next_role: Option<super::roles::Choice>,
    pub workspace: Option<super::workspace::Workspace>,
    // Persistent outputs belong to the conversation that first prepared the workspace.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub workspace_session_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dispatched_permission: Option<crate::types::PermissionMode>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub workspace_cleanup_requested: Option<String>,
    pub waiting_reason: Option<String>,
    pub waiting_suspended: bool,
    pub resumed_approval: Option<String>,
    pub checkpoint_error: Option<String>,
    pub notification_error: Option<String>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Column {
    pub id: String,
    pub name: String,
    // Preserve queue IDs from old settings while retiring their stage binding.
    #[serde(default, rename = "stage", skip_serializing)]
    pub _legacy_stage: Option<String>,
    // Legacy clients can still deserialize and send a queue confirmation setting.
    #[serde(default)]
    pub automatic: bool,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Settings {
    pub revision: u64,
    pub enabled: bool,
    #[serde(default)]
    pub default_permission_mode: Option<crate::types::PermissionMode>,
    pub concurrency: u32,
    // Read legacy settings without retaining or enforcing their waiting quota.
    #[serde(default, rename = "maxWaiting", skip_serializing)]
    pub _legacy_max_waiting: Option<Value>,
    pub rules: String,
    #[serde(default)]
    pub mention_ids: Vec<String>,
    pub notification_channel_ids: Vec<String>,
    pub columns: Vec<Column>,
    pub retention_days: Option<u32>,
}
impl Default for Settings {
    fn default() -> Self {
        Self {
            revision: 0,
            enabled: false,
            default_permission_mode: Some(crate::types::PermissionMode::Ask),
            concurrency: 2,
            _legacy_max_waiting: None,
            rules: String::new(),
            mention_ids: vec![],
            notification_channel_ids: vec![],
            columns: vec![],
            retention_days: None,
        }
    }
}
#[derive(Default)]
pub struct Runtime {
    pub(crate) gate: Mutex<()>,
    starts: Mutex<HashMap<String, Weak<Mutex<()>>>>,
    pub(super) role_matches: Mutex<HashSet<String>>,
    pub(super) execution_sessions: std::sync::Mutex<Option<HashSet<String>>>,
    wake: Notify,
    retention_wake: Notify,
}

impl Runtime {
    async fn start_lock(&self, id: &str) -> Arc<Mutex<()>> {
        let mut starts = self.starts.lock().await;
        if let Some(lock) = starts.get(id).and_then(Weak::upgrade) {
            return lock;
        }
        starts.retain(|_, lock| lock.strong_count() > 0);
        let lock = Arc::new(Mutex::new(()));
        starts.insert(id.into(), Arc::downgrade(&lock));
        lock
    }
}

pub(super) fn schema(store: &HostStore) -> Result<(), String> {
    let db = store.connection()?;
    db.execute_batch("CREATE TABLE IF NOT EXISTS task_automation_settings(id INTEGER PRIMARY KEY CHECK(id=1),revision INTEGER NOT NULL,document TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS task_automation_notices(id TEXT PRIMARY KEY,task_id TEXT NOT NULL,state TEXT NOT NULL,document TEXT);
      CREATE INDEX IF NOT EXISTS task_automation_notices_task ON task_automation_notices(task_id);
      CREATE TABLE IF NOT EXISTS task_automation_answers(run_id TEXT NOT NULL,request_id TEXT NOT NULL,document TEXT NOT NULL,state TEXT NOT NULL,PRIMARY KEY(run_id,request_id));").map_err(error)?;
    db.execute(
        "UPDATE task_inbox SET revision=revision+1,
          document=json_set(json_remove(document,'$.management.error'),'$.revision',revision+1)
          WHERE json_extract(document,'$.management.error')=?1",
        ["自动接续轮数已用完，请检查结果后手动继续"],
    )
    .map_err(error)?;
    Ok(())
}
pub(super) fn settings(store: &HostStore) -> Result<Settings, String> {
    settings_on(&store.connection()?)
}
pub(super) fn settings_on(db: &rusqlite::Connection) -> Result<Settings, String> {
    let raw: Option<String> = db
        .query_row(
            "SELECT document FROM task_automation_settings WHERE id=1",
            [],
            |r| r.get(0),
        )
        .optional()
        .map_err(error)?;
    let mut settings: Settings = raw
        .map(|s| serde_json::from_str(&s).map_err(error))
        .transpose()?
        .unwrap_or_default();
    settings.default_permission_mode.get_or_insert(crate::types::PermissionMode::Ask);
    Ok(settings)
}
pub(super) fn validate_policy_references(
    db: &rusqlite::Connection,
    id: &str,
    policy: Option<&Policy>,
) -> Result<(), String> {
    if let Some(id) = policy.and_then(|policy| policy.column_id.as_ref()) {
        if !settings_on(db)?.columns.iter().any(|column| column.id == *id) {
            return Err("任务队列已不可用，请重新选择队列".into());
        }
    }
    validate_dependencies(db, id, policy)
}

pub(super) fn validate_dependencies(
    db: &rusqlite::Connection,
    id: &str,
    policy: Option<&Policy>,
) -> Result<(), String> {
    let Some(policy) = policy else {
        return Ok(());
    };
    let mut pending = policy.dependencies.clone();
    let mut visited = std::collections::HashSet::new();
    while let Some(next) = pending.pop() {
        if next == id {
            return Err("任务依赖形成循环，请移除循环依赖".into());
        }
        if !visited.insert(next.clone()) {
            continue;
        }
        let raw: String = db
            .query_row(
                "SELECT document FROM task_inbox WHERE id=?1 AND state!='dismissed'",
                [&next],
                |r| r.get(0),
            )
            .optional()
            .map_err(error)?
            .ok_or("前置任务不存在或已删除，请重新选择")?;
        let dep: Item = serde_json::from_str(&raw).map_err(error)?;
        if let Some(policy) = dep.draft.automation {
            pending.extend(policy.dependencies);
        }
    }
    Ok(())
}
pub(super) fn validate_policy(policy: &Policy) -> Result<(), String> {
    if !["auto", "specified", "direct"].contains(&policy.role_mode.as_str())
        || policy.dependencies.len() > 40
        || policy.rules.len() > 16000
        || policy.rules.contains('\0')
    {
        return Err("任务自动执行策略无效".into());
    }
    for id in policy
        .dependencies
        .iter()
        .chain(policy.role_id.iter())
        .chain(policy.column_id.iter())
    {
        host_store::valid_id(id)?;
    }
    if policy.role_mode == "specified" && policy.role_id.is_none() {
        return Err("请选择负责角色".into());
    }
    Ok(())
}
fn validate_settings(value: &Settings) -> Result<(), String> {
    if !(1..=8).contains(&value.concurrency)
        || value.rules.len() > 32000
        || value.rules.contains('\0')
        || value.mention_ids.len() > 100
        || value.mention_ids.iter().any(|id| {
            id.len() > 4000 || id.strip_prefix("resource:").is_none_or(|id| host_store::valid_id(id).is_err())
        })
        || value.columns.len() > 20
        || value.notification_channel_ids.len() > 20
        || value
            .retention_days
            .is_some_and(|n| !(1..=365).contains(&n))
    {
        return Err("调度并发、规则、通知或保留期限无效".into());
    }
    let mut ids = std::collections::HashSet::new();
    for column in &value.columns {
        host_store::valid_id(&column.id)?;
        if !ids.insert(&column.id)
            || ["clarify", "ready", "running", "review", "done"].contains(&column.id.as_str())
            || column.name.trim().is_empty()
            || column.name.chars().count() > 30
            || column.name.chars().any(char::is_control)
        {
            return Err("任务队列名称或标识无效".into());
        }
    }
    for id in &value.notification_channel_ids {
        host_store::valid_id(id)?;
    }
    Ok(())
}
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn task_automation_settings(app: Host) -> Result<Settings, String> {
    let store = app.store();
    tokio::task::spawn_blocking(move || settings(&store))
        .await
        .map_err(error)?
}
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn task_automation_save(
    app: Host,
    settings: Settings,
) -> Result<Settings, String> {
    let store = app.store();
    let result = tokio::task::spawn_blocking(move || save_settings(&store, settings)).await.map_err(error)??;
    #[cfg(feature = "desktop")]
    let _ = app.emit("task-automation-settings-changed", ());
    changed(&app);
    Ok(result)
}
pub(super) fn save_settings(store: &HostStore, mut settings: Settings) -> Result<Settings, String> {
    validate_settings(&settings)?;
    for column in &mut settings.columns {
        column.name = column.name.trim().into();
    }
    let db = store.connection()?;
    let tx = write_transaction(&db)?;
    let revision: i64 = tx
        .query_row(
            "SELECT revision FROM task_automation_settings WHERE id=1",
            [],
            |r| r.get(0),
        )
        .optional()
        .map_err(error)?
        .unwrap_or(0);
    if settings.revision != revision as u64 {
        return Err("调度设置已更新，请重新载入后保存".into());
    }
    // A removed queue must be empty; migration is an explicit per-task action.
    let previous = settings_on(&tx)?;
    settings.default_permission_mode = settings.default_permission_mode.or(previous.default_permission_mode);
    for column in previous
        .columns
        .iter()
        .filter(|c| !settings.columns.iter().any(|n| n.id == c.id))
    {
        let count: i64 = tx.query_row("SELECT COUNT(*) FROM task_inbox WHERE json_extract(document,'$.automation.columnId')=?1", [&column.id], |r| r.get(0)).map_err(error)?;
        if count > 0 {
            return Err("自定义队列仍有任务，请先移出再删除队列".into());
        }
    }
    settings.revision += 1;
    tx.execute("INSERT INTO task_automation_settings VALUES(1,?1,?2) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,document=excluded.document", params![settings.revision as i64, serde_json::to_string(&settings).map_err(error)?]).map_err(error)?;
    tx.commit().map_err(error)?;
    Ok(settings)
}

pub(super) fn all(store: &HostStore) -> Result<Vec<Item>, String> {
    all_on(&store.connection()?)
}
pub(super) fn all_on(db: &rusqlite::Connection) -> Result<Vec<Item>, String> {
    let mut q = db.prepare("SELECT id FROM task_inbox WHERE state!='dismissed' ORDER BY COALESCE(json_extract(document,'$.order'),-created_at),id LIMIT 10000").map_err(error)?;
    let ids = q
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(error)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(error)?;
    ids.iter().map(|id| get_on(db, id)).collect()
}

/// Board stages describe presentation, including pending queue turns. Every
/// admission path must derive occupancy from these same durable reservations.
fn execution_occupants_on(db: &rusqlite::Connection) -> Result<Vec<Item>, String> {
    let mut query = db.prepare("SELECT i.id FROM task_inbox i WHERE i.state='started' AND (
        EXISTS(SELECT 1 FROM host_queue_jobs j JOIN host_queue q USING(message_id)
          WHERE q.session_id=json_extract(i.document,'$.sessionId') AND j.state='running')
        OR EXISTS(SELECT 1 FROM host_commands c
          WHERE c.session_id=json_extract(i.document,'$.sessionId') AND c.kind='agent.run' AND c.status IN ('accepted','running'))
    )").map_err(error)?;
    let ids = query.query_map([], |row| row.get::<_, String>(0)).map_err(error)?
        .collect::<Result<Vec<_>, _>>().map_err(error)?;
    ids.iter().map(|id| {
        let mut item = get_on(db, id)?;
        // A newer queued turn or review may hide an older live reservation.
        // Preserve approval suspension metadata for the logical slot check.
        item.stage = Some("running".into());
        Ok(item)
    }).collect()
}

pub(super) fn capacity_on(db: &rusqlite::Connection, item: &Item, config: &Settings) -> Result<(), String> {
    capacity(item, &execution_occupants_on(db)?, config)
}

fn occupied(items: &[Item], except: Option<&str>) -> usize {
    items
        .iter()
        .filter(|item| {
            Some(item.id.as_str()) != except
                && item.management.archived_at.is_none()
                && item.stage.as_deref() == Some("running")
                && (item.execution_waiting.is_none() || !item.management.waiting_suspended)
        })
        .count()
}
fn capacity(item: &Item, items: &[Item], config: &Settings) -> Result<(), String> {
    // Projects and directories follow the user's selection. Admission only
    // limits the execution computer's total number of active tasks.
    if occupied(items, Some(&item.id)) >= config.concurrency as usize {
        return Err("执行槽位已满，等待当前任务结束后继续".into());
    }
    Ok(())
}
fn task_owns_execution(item: &Item) -> bool {
    item.recorded_stage.is_none()
        && match item.state.as_str() {
            "pending" => item.session_id.is_none() && item.run_id.is_none(),
            "started" => item.execution_linked && item.management.workspace.is_some(),
            _ => false,
        }
}

fn scheduler_enabled_for(item: &Item, config: &Settings) -> bool {
    config.enabled
        && task_owns_execution(item)
        && !(item.state == "pending" && item.draft.manual_dispatch)
        && matches!(item.stage.as_deref(), Some("ready" | "review"))
        && item.management.archived_at.is_none()
        && item.management.error.is_none()
        && item.control_pending.is_none()
        && item.management.workspace_cleanup_requested.is_none()
        && item.management.workspace.as_ref().is_none_or(|work| work.status == "ready")
        && !matches!(item.execution_status.as_deref(), Some("error" | "interrupted" | "cancelled"))
        && !item.clarification_required
        && !board::missing(item)
}

fn execution_paused_on(db: &rusqlite::Connection, item: &Item) -> Result<bool, String> {
    let Some(session) = item.session_id.as_deref() else { return Ok(false) };
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM host_queue_sessions WHERE session_id=?1 AND paused=1)",
        [session],
        |row| row.get(0),
    ).map_err(error)
}

/// Recheck the queue policy in the transaction that actually schedules a turn.
pub(super) fn automatic_dispatch_allowed_on(
    db: &rusqlite::Connection,
    item: &Item,
) -> Result<bool, String> {
    let config = settings_on(db)?;
    Ok(scheduler_enabled_for(item, &config)
        && !execution_paused_on(db, item)?
        && dependencies_ready_on(db, item)?
        && capacity_on(db, item, &config).is_ok())
}

fn finished_dependency(item: &Item, other: &Item) -> bool {
    other.stage.as_deref() == Some("done")
        || (item.source.id.starts_with("lumo:")
            && other.execution_status.as_deref() == Some("completed"))
}

fn dependencies_ready_on(db: &rusqlite::Connection, item: &Item) -> Result<bool, String> {
    for id in item.draft.automation.iter().flat_map(|policy| &policy.dependencies) {
        let raw: Option<String> = db.query_row(
            "SELECT document FROM task_inbox WHERE id=?1 AND state!='dismissed'",
            [id],
            |row| row.get(0),
        ).optional().map_err(error)?;
        let Some(raw) = raw else { return Ok(false); };
        let mut other: Item = serde_json::from_str(&raw).map_err(error)?;
        board::project_on(db, &mut other)?;
        if id == &item.id || !finished_dependency(item, &other) {
            return Ok(false);
        }
    }
    Ok(true)
}

pub(super) fn wait_reason(item: &Item, items: &[Item]) -> Option<String> {
    let policy = item.draft.automation.as_ref()?;
    for id in &policy.dependencies {
        if id == &item.id {
            return Some("依赖不能指向任务本身".into());
        }
        if !items
            .iter()
            .any(|other| other.id == *id && finished_dependency(item, other))
        {
            return Some("等待前置任务验收".into());
        }
    }
    None
}

pub(super) fn project_on(db: &rusqlite::Connection, item: &mut Item) -> Result<(), String> {
    item.management.waiting_reason = None;
    item.management.notification_error = db.query_row("SELECT state FROM task_automation_notices WHERE task_id=?1 ORDER BY rowid DESC LIMIT 1", [&item.id], |r| r.get::<_, String>(0)).optional().map_err(error)?.filter(|state| ["error", "unknown"].contains(&state.as_str())).map(|_| "部分通知未确认送达，请在任务中心处理；可到消息通知设置检查渠道".into());
    if item.management.archived_at.is_some() {
        return Ok(());
    }
    if item.management.resumed_approval.is_some() {
        item.management.waiting_reason = Some("已处理请求，等待执行槽位后继续".into());
        return Ok(());
    }
    if item.stage.as_deref() != Some("ready") {
        return Ok(());
    }
    if let Some(policy) = &item.draft.automation {
        for id in &policy.dependencies {
            let raw: Option<String> = db
                .query_row("SELECT document FROM task_inbox WHERE id=?1", [id], |r| {
                    r.get(0)
                })
                .optional()
                .map_err(error)?;
            let done = raw
                .and_then(|raw| serde_json::from_str::<Item>(&raw).ok())
                .is_some_and(|mut dep| {
                    board::project_on(db, &mut dep).is_ok() && dep.stage.as_deref() == Some("done")
                });
            if !done {
                item.management.waiting_reason = Some("等待前置任务验收".into());
                return Ok(());
            }
        }
    }
    Ok(())
}

pub(super) fn role_policy(draft: &Draft) -> String {
    draft
        .automation
        .as_ref()
        .map(|p| format!("{}:{}", p.role_mode, p.role_id.as_deref().unwrap_or("")))
        .unwrap_or_default()
}
pub(super) fn snapshot_rules(
    store: &HostStore,
    item: &mut Item,
    draft: &Draft,
) -> Result<(), String> {
    let config = settings(store)?;
    item.management.rules_snapshot = format!(
        "{}\n{}",
        super::dispatch::display_text(&config.rules),
        draft
            .automation
            .as_ref()
            .map(|p| p.rules.as_str())
            .unwrap_or("")
    )
    .trim()
    .into();
    item.management.error = None;
    item.management.waiting_reason = None;
    Ok(())
}

pub(super) fn rule_mentions(store: &HostStore, snapshot: &Value) -> Result<Vec<String>, String> {
    let ids = settings(store)?.mention_ids;
    for mention in &ids {
        let id = mention.strip_prefix("resource:").ok_or("调度规则引用无效，请重新选择共享资源")?;
        let resource = snapshot["resources"].as_array().into_iter().flatten()
            .find(|resource| resource["id"] == id)
            .ok_or("调度规则引用的资源已移除，请重新选择")?;
        let path = std::path::Path::new(resource["path"].as_str().unwrap_or_default());
        let root = snapshot["libraryRoot"].as_str().unwrap_or_default();
        if root.is_empty() || path == std::path::Path::new(root) || !path.starts_with(root)
            || path.components().any(|part| matches!(part, std::path::Component::ParentDir))
            || !["skill", "rule", "knowledge", "mcp"].contains(&resource["kind"].as_str().unwrap_or_default())
        {
            return Err("执行电脑规则只能引用共享库资源，请重新选择".into());
        }
    }
    Ok(ids)
}

pub(super) fn start_preflight_on(
    db: &rusqlite::Connection,
    id: &str,
    revision: u64,
    draft: &Draft,
    automatic: bool,
) -> Result<Option<Item>, String> {
    let config = settings_on(db)?;
    let item = get_on(db, id)?;
    if let Err(reason) = crate::team_task_projection::guard_start_on(db,id) {
        return if automatic { Ok(Some(item.clone())) } else { Err(reason) };
    }
    if item.revision != revision || item.management.archived_at.is_some() {
        return Err("任务已更新或归档，请重新查看".into());
    }
    if item.control_pending.is_some() || cleanup::pending(&item) {
        return Err("任务正在停止或处理工作区，请稍后重试".into());
    }
    if item.stage.as_deref() == Some("running") {
        return Ok(Some(item));
    }
    let mut candidate = item.clone();
    candidate.draft = draft.clone();
    if let Err(reason) = capacity_on(db, &candidate, &config) {
        return if automatic {
            Ok(Some(item.clone()))
        } else {
            Err(reason)
        };
    }
    validate(draft)?;
    let prior_column = item.draft.automation.as_ref().and_then(|policy| policy.column_id.as_deref());
    let next_column = draft.automation.as_ref().and_then(|policy| policy.column_id.as_deref());
    if prior_column != next_column {
        validate_policy_references(db, id, draft.automation.as_ref())?;
    } else {
        validate_dependencies(db, id, draft.automation.as_ref())?;
    }
    if !dependencies_ready_on(db, &candidate)? {
        return if automatic {
            Ok(Some(item.clone()))
        } else {
            Err("等待前置任务验收".into())
        };
    }
    if automatic && (!scheduler_enabled_for(&candidate, &config) || execution_paused_on(db, &item)?) {
        return Ok(Some(item.clone()));
    }
    Ok::<_, String>(None)
}

pub(super) async fn start_item(
    app: &Host,
    id: String,
    revision: u64,
    draft: Draft,
    mode: dispatch::StartMode,
) -> Result<Item, String> {
    let automatic = mode == dispatch::StartMode::Automatic;
    let runtime = app.task_automation();
    let log = app.diagnostics();
    let waiting = Instant::now();
    let lock = runtime.start_lock(&id).await;
    let (contended, _starting) = match lock.try_lock() {
        Ok(guard) => (false, guard),
        Err(_) => (true, lock.lock().await),
    };
    if contended {
        log.phase("task_start_wait_existing", waiting);
    }
    let store = app.store();
    let file = app.workspace_file();
    let checking_store = store.clone();
    let checking_id = id.clone();
    let mut effective = draft.clone();
    let started = Instant::now();
    let (defaults, effective_draft, unchanged) = tokio::task::spawn_blocking(move || {
        let defaults = super::defaults::settings(&checking_store)?;
        let db = checking_store.connection()?;
        if contended && mode != dispatch::StartMode::Concierge {
            let current = get_on(&db, &checking_id)?;
            if current.state == "started"
                && current.revision == revision.saturating_add(1)
                && current.execution_linked
                && current.run_id.is_some()
                && serde_json::to_value(&current.draft).map_err(error)? == serde_json::to_value(&effective).map_err(error)?
            {
                return Ok((defaults, effective, Some(current)));
            }
        }
        super::defaults::apply(&defaults, &mut effective);
        let unchanged = start_preflight_on(&db, &checking_id, revision, &effective, automatic)?;
        Ok::<_, String>((defaults, effective, unchanged))
    })
    .await
    .map_err(error)??;
    log.phase("task_start_preflight", started);
    if let Some(item) = unchanged {
        return Ok(item);
    }
    let started = Instant::now();
    let gate = runtime.gate.lock().await;
    let save = app.save_mutex().lock_owned().await;
    log.phase("task_start_wait_commit", started);
    let started = Instant::now();
    let task_id = id.clone();
    let result = tokio::task::spawn_blocking(move || {
        let _lock = save;
        let defaults = super::defaults::Settings {
            permission_mode: super::defaults::settings(&store)?.permission_mode,
            ..defaults
        };
        let db = store.connection()?;
        let tx = db.unchecked_transaction().map_err(error)?;
        if let Some(item) = start_preflight_on(&tx, &task_id, revision, &effective_draft, automatic)? {
            return Ok((item, vec![]));
        }
        tx.commit().map_err(error)?;
        dispatch::start_with_defaults(
            &store,
            &file,
            &task_id,
            revision,
            draft,
            &defaults,
            |session| crate::data_paths::managed_directory(&file, "chats", session),
            mode,
        )
    })
    .await
    .map_err(error)?;
    drop(gate);
    log.outcome("task_start_commit", started, result.is_ok());
    let (item, events) = result?;
    let dispatched = !events.is_empty();
    crate::host_execution::publish(app, events);
    if let Some(session) = &item.session_id {
        crate::host_queue_runtime::start(app.clone(), session.clone());
    }
    if dispatched {
        item_changed(app, &item.id);
    }
    Ok(item)
}

pub(super) async fn cleanup_before_delete(
    app: &Host,
    request: &board::Action,
) -> Result<(), String> {
    let next = app.clone();
    let request = request.clone();
    tokio::task::spawn_blocking(move || {
        let save = next.save_mutex();
        let _lock = save.blocking_lock();
        let db = next.store().connection()?;
        let tx = write_transaction(&db)?;
        let mut item = board::command_current(&tx, &request)?;
        if board::is_active_on(&tx, &item)? {
            return Err("执行尚未退出，现场已保留".into());
        }
        tx.commit().map_err(error)?;
        if let Some(workspace) = item
            .management
            .workspace
            .as_ref()
            .filter(|w| w.status != "released")
        {
            #[cfg(feature = "desktop")]
            let hub = next.state::<crate::Hub>();
            #[cfg(feature = "desktop")]
            let terminals = hub.terminals.lock().map_err(error)?;
            let mut active_paths = Vec::new();
            #[cfg(feature = "desktop")]
            let _terminal_guard = {
                active_paths.extend(terminals.values()
                    .filter(|terminal| terminal.output.lock().is_ok_and(|output| output.running()))
                    .map(|terminal| std::path::PathBuf::from(&terminal.cwd)));
                let owned = !workspace.custom && workspace.kind != "project";
                if owned && active_paths.iter().any(|path| path.starts_with(&workspace.path)) {
                    return Err("任务仍有运行终端，请先停止后删除".into());
                }
                owned.then_some(terminals)
            };
            #[cfg(not(feature = "desktop"))]
            let _ = workspace;
            for process in next.runs().blocking_lock().values().filter(|process| !*process.done.borrow()) {
                active_paths.extend(std::iter::once(&process.request.cwd)
                    .chain(&process.request.additional_directories).map(std::path::PathBuf::from));
            }
            let archived = item.management.archived_at;
            item.management.archived_at = Some(host_store::now());
            workspace::before_delete(&next.workspace_file(), &mut item, &active_paths)?;
            item.management.archived_at = archived;
            let tx = write_transaction(&db)?;
            item.order = board::command_current(&tx, &request)?.order;
            write_on(&tx, &item)?;
            return tx.commit().map_err(error);
        }
        Ok(())
    })
    .await
    .map_err(error)?
}

/// Queue claims share SQLite's write transaction, including renderer-originated turns.
pub(crate) fn can_claim_on(db: &rusqlite::Connection, session: &str) -> Result<bool, String> {
    Ok(claim_wait_reason_on(db, session)?.is_none())
}

fn claim_wait_reason_on(
    db: &rusqlite::Connection,
    session: &str,
) -> Result<Option<String>, String> {
    let exists: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='task_inbox')",
            [],
            |r| r.get(0),
        )
        .map_err(error)?;
    if !exists {
        return Ok(None);
    }
    let owner: Option<String> = db.query_row("SELECT id FROM task_inbox WHERE json_extract(document,'$.sessionId')=?1 AND state!='dismissed' LIMIT 1", [session], |r| r.get(0)).optional().map_err(error)?;
    let Some(owner) = owner else {
        return Ok(None);
    };
    let item = get_on(db, &owner)?;
    if item.state != "started" { return Ok(None); }
    if item.control_pending.is_some() {
        return Ok(Some("任务正在停止，请等待停止回执后继续".into()));
    }
    if item.management.archived_at.is_some() {
        return Ok(Some("请先恢复归档任务".into()));
    }
    if item.management.workspace.as_ref().is_some_and(|w| w.status != "ready") {
        return Ok(Some("任务工作区尚未就绪，请在任务中心恢复现场后继续".into()));
    }
    Ok(capacity(&item, &execution_occupants_on(db)?, &settings_on(db)?).err())
}
pub(crate) fn preparation_owner(
    db: &rusqlite::Connection,
    session: Option<&str>,
) -> Result<Option<String>, String> {
    let exists: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='task_inbox')",
            [],
            |r| r.get(0),
        )
        .map_err(error)?;
    if !exists {
        return Ok(None);
    }
    db.query_row("SELECT id FROM task_inbox WHERE json_extract(document,'$.sessionId')=?1 AND state!='dismissed' LIMIT 1", [session], |r| r.get(0)).optional().map_err(error)
}

pub(crate) fn bind_preparation(
    store: &HostStore,
    input: &mut crate::types::SingleTurnPreparation,
) -> Result<(), String> {
    let db = store.connection()?;
    let owner = preparation_owner(&db, input.session["id"].as_str())?;
    if let Some(owner) = owner {
        let item = get_on(&db, &owner)?;
        let mentions = rule_mentions(store, &input.configuration)?;
        if !mentions.is_empty() {
            if let Some(last) = input.session["messages"].as_array_mut()
                .and_then(|messages| messages.iter_mut().rev().find(|message| message["role"] == "user"))
            {
                let mut selected = last["mentionIds"].as_array().cloned().unwrap_or_default();
                for mention in mentions {
                    let mention = json!(mention);
                    if !selected.contains(&mention) { selected.push(mention); }
                }
                last["mentionIds"] = json!(selected);
            }
        }
        let role = super::roles::choice_for_turn(&input.configuration, &item, &item.draft)?;
        if role.is_some() {
            input.session["inboxId"] = json!(item.id);
        }
        input.session["roleAssignment"] = json!(role.as_ref()
            .filter(|choice| choice.reason == "用户指定").map(|_| "specified"));
        input.session["roleIds"] = json!(role.and_then(|choice| choice.id).into_iter().collect::<Vec<_>>());
        if item.management.workspace.is_some() {
            input.session["inboxId"] = json!(item.id);
            let work = item.management.workspace.as_ref().unwrap();
            if !std::path::Path::new(&input.cwd).exists()
                && std::path::Path::new(&work.path).is_dir()
            {
                input.cwd = work.path.clone();
                input.session["directory"] = json!(work.path);
                input.session["nativeIds"] = json!({});
                input.session["projectDirectories"] = json!(projects::directories(
                    &projects::resolve(&input.configuration, &item.draft)?,
                    work
                ));
            } else if input.session["projectDirectories"]
                .as_array()
                .into_iter()
                .flatten()
                .any(|p| {
                    p["path"]
                        .as_str()
                        .is_some_and(|path| !std::path::Path::new(path).exists())
                })
            {
                input.session["nativeIds"] = json!({});
                input.session["projectDirectories"] = json!(projects::directories(
                    &projects::resolve(&input.configuration, &item.draft)?,
                    work
                ));
            }
        }
    }
    Ok(())
}

pub(crate) fn guard_request(
    store: &HostStore,
    request: &mut crate::types::RunRequest,
) -> Result<(), String> {
    let db = store.connection()?;
    let owner: Option<String> = db.query_row("SELECT id FROM task_inbox WHERE json_extract(document,'$.sessionId')=?1 AND state!='dismissed' LIMIT 1", [&request.session_id], |r| r.get(0)).optional().map_err(error)?;
    let Some(owner) = owner else {
        return Ok(());
    };
    let item = get_on(&db, &owner)?;
    let item = &item;
    if item.management.archived_at.is_some() {
        return Err("请先恢复归档任务".into());
    }
    if let Some(reason) = claim_wait_reason_on(&db, &request.session_id)? {
        return Err(reason);
    }
    let Some(workspace) = &item.management.workspace else {
        return Ok(());
    };
    let mut relocated = false;
    if !std::path::Path::new(&request.cwd).exists()
        && std::path::Path::new(&workspace.path).is_dir()
    {
        request.cwd = workspace.path.clone();
        relocated = true;
    }
    if request.additional_directories.len() == workspace.additional.len() {
        for (path, work) in request
            .additional_directories
            .iter_mut()
            .zip(&workspace.additional)
        {
            if !std::path::Path::new(path).exists() && std::path::Path::new(&work.path).is_dir() {
                *path = work.path.clone();
                relocated = true;
            }
        }
    }
    if relocated {
        request.resume_id = None;
        request.action = None;
        request.instructions.push_str(&format!(
            "\n\n原任务 worktree 已移除，本轮在绑定项目 {} 继续，沿用已完成工作。原任务目标：{}",
            request.cwd, item.draft.instruction
        ));
    }
    let actual = std::path::Path::new(&request.cwd)
        .canonicalize()
        .map_err(|_| "任务执行目录已不可用")?;
    let expected = std::path::Path::new(&workspace.path)
        .canonicalize()
        .map_err(|_| "任务工作区已不可用，请先恢复现场")?;
    if workspace.status != "ready" || actual != expected {
        return Err("执行目录与任务独立工作区不一致，请回到任务现场继续".into());
    }
    let expected_projects = workspace.additional.iter().map(|work| {
        if work.status != "ready" { return Err("附加项目工作区不可用，请先恢复现场".to_string()); }
        std::path::Path::new(&work.path).canonicalize().map_err(|_| "附加项目目录已不可用".to_string())
    }).collect::<Result<std::collections::BTreeSet<_>, _>>()?;
    let actual_projects = request.additional_directories.iter().map(|path|
        std::path::Path::new(path).canonicalize().map_err(|_| "附加项目目录已不可用".to_string())
    ).collect::<Result<std::collections::BTreeSet<_>, _>>()?;
    if expected_projects != actual_projects { return Err("附加执行目录与任务绑定项目不一致，请从任务中心继续".into()); }
    // A prepared task turn already carries its immutable policy snapshot.
    if item.management.rules_run.as_deref() != Some(&request.run_id) {
        let db = store.connection()?;
        let tx = write_transaction(&db)?;
        let mut current = get_on(&tx, &item.id)?;
        snapshot_rules(store, &mut current, &item.draft)?;
        super::roles::clear_if_direct(&mut current.management, &mut current.draft);
        current.management.attempt += 1;
        current.revision += 1;
        current.management.rules_run = Some(request.run_id.clone());
        instructions(&current, request);
        write_on(&tx, &current)?;
        tx.commit().map_err(error)?;
    } else if !request.instructions.contains("## 本轮任务规则")
        && !request.instructions.contains("## 自动任务执行")
    {
        instructions(item, request);
    }
    Ok(())
}

pub async fn rework(app: &Host, request: board::Action) -> Result<Item, String> {
    let runtime = app.task_automation();
    let automatic = request.action == "rework" && request.command_id.starts_with("task-continue-");
    let _gate = runtime.gate.lock().await;
    let store = app.store();
    let saving_request = request.clone();
    let unchanged = tokio::task::spawn_blocking(move || {
        let db = store.connection()?;
        let tx = db.unchecked_transaction().map_err(error)?;
        if let Some(prior) = board::command_replay(&tx, &saving_request)? {
            return Ok(Some(prior));
        }
        let current = board::command_current(&tx, &saving_request)?;
        let latest = settings_on(&tx)?;
        if let Err(reason) = capacity_on(&tx, &current, &latest) {
            return if automatic { Ok(Some(current)) } else { Err(reason) };
        }
        if !dependencies_ready_on(&tx, &current)? {
            return if automatic { Ok(Some(current)) } else { Err("等待前置任务验收".into()) };
        }
        if automatic && (!scheduler_enabled_for(&current, &latest) || execution_paused_on(&tx, &current)?) {
            return Ok(Some(current));
        }
        tx.commit().map_err(error)?;
        Ok(None)
    })
    .await
    .map_err(error)??;
    if let Some(current) = unchanged {
        return Ok(current);
    }
    super::board::task_inbox_action(app.clone(), request).await
}

pub(super) async fn manage(app: &Host, request: board::Action) -> Result<Item, String> {
    let runtime = app.task_automation();
    let _gate = runtime.gate.lock().await;
    let store = app.store();
    let file = app.workspace_file();
    #[cfg(feature = "desktop")]
    let next = app.clone();
    let item = tokio::task::spawn_blocking(move || -> Result<Item, String> {
        #[cfg(feature = "desktop")]
        let hub = next.state::<crate::Hub>();
        #[cfg(feature = "desktop")]
        let terminals = hub.terminals.lock().map_err(error)?;
        #[cfg(feature = "desktop")]
        if request.action == "release" {
            let item = get_on(&store.connection()?, &request.id)?;
            if let Some(workspace) = &item.management.workspace {
                if terminals.values().any(|t| {
                    std::path::Path::new(&t.cwd).starts_with(&workspace.path)
                        && t.output.lock().is_ok_and(|o| o.running())
                }) {
                    return Err("工作区仍有运行终端，请先停止后释放".into());
                }
            }
        }
        manage_on(&store, &file, &request)
    })
    .await
    .map_err(error)??;
    changed(app);
    Ok(item)
}
pub(super) fn manage_on(
    store: &HostStore,
    file: &std::path::Path,
    request: &board::Action,
) -> Result<Item, String> {
    if ["request-cleanup", "cancel-cleanup"].contains(&request.action.as_str()) {
        return super::workspace_tools::request_on(store, request);
    }
    if ["release", "restore-workspace"].contains(&request.action.as_str()) {
        return super::cleanup::apply(store, file, request);
    }
    let db = store.connection()?;
    let tx = write_transaction(&db)?;
    if let Some(prior) = board::command_replay(&tx, request)? {
        return Ok(prior);
    }
    let mut item = board::command_current(&tx, &request)?;
    let active = board::is_active_on(&tx, &item)?;
    match request.action.as_str() {
        "archive" => {
            if active {
                return Err("请先停止任务并确认退出，再归档".into());
            }
            item.management.archived_at = Some(host_store::now());
        }
        "unarchive" => item.management.archived_at = None,
        "enable-auto" | "pause-auto" => {
            return Err("单任务自动执行开关已停用，请在执行电脑的任务中心管理全局自动调度".into());
        }
        "queue" => {
            let config = settings_on(&tx)?;
            let id = request.note.as_deref().unwrap_or("");
            if id.is_empty() {
                item.draft
                    .automation
                    .get_or_insert_with(Default::default)
                    .column_id = None;
            } else {
                config
                    .columns
                    .iter()
                    .find(|c| c.id == id)
                    .ok_or("自定义队列不存在")?;
                item.draft
                    .automation
                    .get_or_insert_with(Default::default)
                    .column_id = Some(id.into());
            }
        }
        _ => return Err("任务管理操作无效".into()),
    }
    item.revision += 1;
    item.updated_at = host_store::now();
    write_on(&tx, &item)?;
    item = get_on(&tx, &item.id)?;
    board::command_receipt(&tx, &request, &item)?;
    tx.commit().map_err(error)?;
    Ok(item)
}

pub fn wake(app: &Host) {
    if let Some(runtime) = app.task_automation_if_ready() {
        runtime.wake.notify_one();
        runtime.retention_wake.notify_one();
    }
}
pub(super) fn instructions(item: &Item, request: &mut crate::types::RunRequest) {
    if !item.management.rules_snapshot.is_empty() {
        request.instructions.push_str(&format!(
            "\n\n## 本轮任务规则\n{}",
            item.management.rules_snapshot
        ));
    }
    if task_owns_execution(item) {
        request.instructions.push_str("\n\n## 自动任务执行\n按目标和验收推进，保留实际产出并验证；已有工作不要重复执行。还有可自行完成的工作时，在回复最后输出 <lumo-task>continue</lumo-task>，需要用户信息时输出 <lumo-task>blocked</lumo-task>，本轮已交付并附验证时输出 <lumo-task>review</lumo-task>。这些标记不代表通过用户验收。需要权限时使用正常授权请求，不能用标记代替授权。");
    }
}
pub fn start(app: Host) {
    crate::worker_host::spawn(async move {
        let store = app.store();
        let next = app.clone();
        let recovered = tokio::task::spawn_blocking(move || {
            let save = next.save_mutex();
            let _lock = save.blocking_lock();
            super::cleanup::recover(&next.store(), &next.workspace_file())?;
            if let Err(reason) = crate::host_snapshot::load_headers(&next.workspace_file(), &next.store())
                .and_then(|snapshot| super::execution_sessions_changed(&next, &snapshot))
            {
                eprintln!("任务执行会话核对失败：{reason}");
            }
            Ok::<_, String>(())
        })
        .await
        .map_err(error)
        .and_then(|result| result);
        if let Err(reason) = recovered {
            eprintln!("工作区恢复核对失败：{reason}");
            return;
        }
        if let Err(reason) = tokio::task::spawn_blocking(move || recover_answers(&store))
            .await
            .map_err(error)
            .and_then(|result| result)
        {
            eprintln!("授权恢复核对失败：{reason}");
            return;
        }
        crate::worker_host::spawn(retain_workspaces(app.clone()));
        let runtime = app.task_automation();
        loop {
            if let Err(reason) = reconcile(&app).await {
                eprintln!("任务调度检查失败：{reason}");
            }
            runtime.wake.notified().await;
        }
    });
}
pub(super) fn recover_answers(store: &HostStore) -> Result<(), String> {
    let db = store.connection()?;
    let tx = write_transaction(&db)?;
    for mut item in all_on(&tx)? {
        if item.management.resumed_approval.is_some() {
            item.management.resumed_approval = None;
            item.management.error = Some("应用已重启，旧授权不会重放；请核对现场后重新开始".into());
            item.revision += 1;
            write_on(&tx, &item)?;
        }
    }
    tx.execute("UPDATE task_automation_notices SET state='unknown',document='应用重启，通知是否送达未知；不会自动重复发送' WHERE state='pending'", []).map_err(error)?;
    tx.execute("UPDATE task_automation_answers SET state='interrupted',document='{}' WHERE state IN ('pending','sending')", []).map_err(error)?;
    tx.commit().map_err(error)
}

async fn retain_workspaces(app: Host) {
    let runtime = app.task_automation();
    loop {
        match release_expired_workspaces(&app).await {
            Ok(Some(due)) => {
                tokio::select! {
                    _ = runtime.retention_wake.notified() => {},
                    _ = tokio::time::sleep(Duration::from_millis(due.saturating_sub(host_store::now()))) => {},
                }
            }
            result => {
                if let Err(reason) = result {
                    eprintln!("任务工作区保留期限检查失败：{reason}");
                }
                runtime.retention_wake.notified().await;
            }
        }
    }
}

async fn release_expired_workspaces(app: &Host) -> Result<Option<u64>, String> {
    let store = app.store();
    let reading = store.clone();
    let candidates = tokio::task::spawn_blocking(move || {
        let db = reading.connection()?;
        let snapshot = db.unchecked_transaction().map_err(error)?;
        let Some(days) = settings_on(&snapshot)?.retention_days else {
            return Ok(vec![]);
        };
        let items = all_on(&snapshot)?;
        Ok::<_, String>(
            items
                .iter()
                .filter(|item| {
                    item.stage.as_deref() == Some("done")
                        && item.management.workspace.as_ref().is_some_and(|work| {
                            !work.custom && work.status == "ready" && work.error.is_none()
                        })
                        && !items.iter().any(|dep| {
                            dep.stage.as_deref() != Some("done")
                                && dep.draft.automation.as_ref().is_some_and(|policy| {
                                    policy.dependencies.contains(&item.id)
                                })
                        })
                })
                .map(|item| {
                    let since = item
                        .management
                        .archived_at
                        .or_else(|| {
                            item.reviews
                                .iter()
                                .filter(|r| r.verdict == "accept")
                                .map(|r| r.at)
                                .max()
                        })
                        .unwrap_or(item.updated_at);
                    let request = board::Action {
                        id: item.id.clone(),
                        revision: item.revision,
                        command_id: format!("task-retain-{}-{}", item.id, item.revision),
                        action: "release".into(),
                        note: None,
                        before_id: None,
                        place: false,
                        run_id: item.run_id.clone(),
                        draft: None,
                    };
                    (since.saturating_add(u64::from(days) * 86_400_000), request)
                })
                .collect::<Vec<_>>(),
        )
    })
    .await
    .map_err(error)??;
    let mut next_due = None;
    for (due, request) in candidates {
        if due > host_store::now() {
            next_due = Some(next_due.map_or(due, |next: u64| next.min(due)));
            continue;
        }
        if let Err(reason) = manage(app, request.clone()).await {
            let store = store.clone();
            let recorded = tokio::task::spawn_blocking(move || {
                let db = store.connection()?;
                let tx = write_transaction(&db)?;
                let mut current = get_on(&tx, &request.id)?;
                if current.revision != request.revision {
                    return Ok(false);
                }
                if let Some(workspace) = current.management.workspace.as_mut() {
                    workspace.error = Some(reason);
                }
                current.revision += 1;
                write_on(&tx, &current)?;
                tx.commit().map_err(error)?;
                Ok::<_, String>(true)
            })
            .await
            .map_err(error)??;
            if recorded {
                changed(app);
            }
        }
    }
    Ok(next_due)
}

pub(super) async fn reconcile(app: &Host) -> Result<(), String> {
    if let Err(reason) = super::workspace_tools::drain(app).await {
        eprintln!("任务工作区清理检查失败：{reason}");
    }
    let store = app.store();
    let db_store = store.clone();
    let (items, config, occupants, paused_sessions) = tokio::task::spawn_blocking(move || {
        let db = db_store.connection()?;
        let snapshot = db.unchecked_transaction().map_err(error)?;
        let mut statement = snapshot.prepare("SELECT session_id FROM host_queue_sessions WHERE paused=1").map_err(error)?;
        let paused_sessions = statement.query_map([], |row| row.get::<_, String>(0)).map_err(error)?
            .collect::<Result<std::collections::HashSet<_>, _>>().map_err(error)?;
        Ok::<_, String>((
            all_on(&snapshot)?,
            settings_on(&snapshot)?,
            execution_occupants_on(&snapshot)?,
            paused_sessions,
        ))
    })
    .await
    .map_err(error)??;
    for item in items.iter().filter(|i| {
        i.management.workspace.is_some()
            && i.run_id.is_some()
            && i.management.checkpoint_error.is_none()
            && i.run_id != i.management.checkpoint_run
            && [Some("review"), Some("done")].contains(&i.stage.as_deref())
    }) {
        let file = app.workspace_file();
        let store = store.clone();
        let id = item.id.clone();
        let revision = item.revision;
        let runtime = app.task_automation();
        let _gate = runtime.gate.lock().await;
        let result = tokio::task::spawn_blocking(move || -> Result<bool, String> {
            let db = store.connection()?;
            if !db
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM task_inbox WHERE id=?1)",
                    [&id],
                    |r| r.get::<_, bool>(0),
                )
                .map_err(error)?
            {
                return Ok(false);
            }
            let mut captured = get_on(&db, &id)?;
            if captured.revision != revision || board::is_active_on(&db, &captured)? {
                return Ok(false);
            }
            let result = workspace::checkpoint(&file, &mut captured);
            let tx = write_transaction(&db)?;
            let mut current = get_on(&tx, &id)?;
            if current.run_id != captured.run_id || board::is_active_on(&tx, &current)? {
                return Ok(false);
            }
            match result {
                Ok(()) => {
                    current.management.workspace = captured.management.workspace;
                    current.management.checkpoint_run = captured.management.checkpoint_run;
                    current.management.checkpoint_error = None;
                }
                Err(reason) => current.management.checkpoint_error = Some(reason),
            }
            write_on(&tx, &current)?;
            tx.commit().map_err(error)?;
            Ok(true)
        })
        .await
        .map_err(error)?;
        drop(_gate);
        match result {
            Ok(true) => publish_item_changed(app, &item.id),
            Ok(false) => {}
            Err(reason) => eprintln!("任务成果保存失败：{reason}"),
        }
    }
    if let Err(reason) = notify(app, &items, &config).await {
        eprintln!("任务通知检查失败：{reason}");
    }
    if let Err(reason) = resume_answers(app).await {
        eprintln!("任务授权恢复失败：{reason}");
    }
    if !config.enabled {
        return Ok(());
    }
    for item in &items {
        if !scheduler_enabled_for(item, &config)
            || item.session_id.as_ref().is_some_and(|session| paused_sessions.contains(session))
            || wait_reason(item, &items).is_some()
        {
            continue;
        }
        if crate::team_task_projection::guard_start_on(&store.connection()?, &item.id).is_err() { continue; }
        if item.stage.as_deref() == Some("review") {
            let reading_store = store.clone();
            let run = item.run_id.clone();
            let text = tokio::task::spawn_blocking(move || {
                Ok::<_, String>(
                    run.as_deref()
                        .map(|run| reading_store.execution_result(run))
                        .transpose()?
                        .flatten()
                        .map(|result| result.text)
                        .unwrap_or_default(),
                )
            })
            .await
            .map_err(error)??;
            if text.trim_end().ends_with("<lumo-task>blocked</lumo-task>") {
                save_error(
                    &store,
                    &item.id,
                    item.revision,
                    "任务需要补充信息，请打开执行会话处理后手动继续",
                )
                .await?;
                changed(app);
                continue;
            }
            if text.trim_end().ends_with("<lumo-task>continue</lumo-task>") {
                if capacity(item, &occupants, &config).is_ok() {
                    let request = board::Action {
                        id: item.id.clone(),
                        revision: item.revision,
                        command_id: format!("task-continue-{}", item.run_id.as_deref().unwrap()),
                        action: "rework".into(),
                        note: Some(
                            "继续原目标和未完成验收项，保留已完成工作，并报告验证结果。".into(),
                        ),
                        before_id: None,
                        place: false,
                        run_id: item.run_id.clone(),
                        draft: None,
                    };
                    // This is a scheduler continuation, not a shared review decision.
                    // Dispatch checks the assignment again in its write transaction.
                    match rework(app, request).await {
                        Ok(next) if next.run_id != item.run_id => break,
                        Ok(_) => {}
                        Err(reason) => {
                            save_error(&store, &item.id, item.revision, &reason).await?;
                            changed(app);
                        }
                    }
                }
                continue;
            }
        }
        if item.stage.as_deref() == Some("ready") {
            if capacity(item, &occupants, &config).is_err() {
                continue;
            }
            match start_item(
                app,
                item.id.clone(),
                item.revision,
                item.draft.clone(),
                dispatch::StartMode::Automatic,
            )
            .await
            {
                Ok(next) if next.run_id != item.run_id => break,
                Ok(_) => {}
                Err(reason) => {
                    save_error(&store, &item.id, item.revision, &reason).await?;
                    changed(app);
                }
            }
        }
    }
    Ok(())
}
pub(super) async fn save_error(
    store: &HostStore,
    id: &str,
    revision: u64,
    reason: &str,
) -> Result<(), String> {
    let (store, id, reason) = (store.clone(), id.to_string(), reason.to_string());
    tokio::task::spawn_blocking(move || {
        let db = store.connection()?;
        let tx = write_transaction(&db)?;
        let mut item = get_on(&tx, &id)?;
        if item.revision == revision {
            item.management.error = Some(reason.chars().take(2000).collect());
            item.revision += 1;
            write_on(&tx, &item)?;
        }
        tx.commit().map_err(error)
    })
    .await
    .map_err(error)?
}
pub(super) fn reserve_notice(store: &HostStore, key: &str, task: &str) -> Result<bool, String> {
    let db = store.connection()?;
    let recorded: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM task_automation_notices WHERE id=?1)",
        [key], |row| row.get(0),
    ).map_err(error)?;
    if recorded { return Ok(false); }
    let tx = write_transaction(&db)?;
    let inserted = tx.execute(
        "INSERT OR IGNORE INTO task_automation_notices VALUES(?1,?2,'pending',NULL)",
        params![key, task],
    ).map_err(error)?;
    tx.commit().map_err(error)?;
    Ok(inserted == 1)
}
async fn notify(app: &Host, items: &[Item], config: &Settings) -> Result<(), String> {
    let mut channels = config.notification_channel_ids.clone();
    #[cfg(feature = "desktop")]
    channels.push("system".into());
    #[cfg(not(feature = "desktop"))]
    channels.retain(|id| id != "system");
    if channels.is_empty() {
        return Ok(());
    }
    #[cfg(feature = "desktop")]
    let locale = crate::language::current_locale(app);
    #[cfg(not(feature = "desktop"))]
    let locale = crate::language::host_locale();
    for item in items.iter().filter(|i| i.management.archived_at.is_none()) {
        let kind = if item.execution_waiting.is_some() {
            ("需要处理执行请求", "Approval requested")
        } else if item.management.error.is_some()
            || item.management.checkpoint_error.is_some()
            || item
                .management
                .workspace
                .as_ref()
                .is_some_and(|w| w.error.is_some())
            || item.execution_status.as_deref() == Some("error")
        {
            ("执行异常待处理", "Run needs attention")
        } else if item.stage.as_deref() == Some("review")
            && (item.recorded_stage.is_none() || item.source.kind == "manual")
        {
            ("交付等待验收", "Output ready for review")
        } else {
            continue;
        };
        let store = app.store();
        let candidate = item.clone();
        let key = tokio::task::spawn_blocking(move || {
            let item = candidate;
            let request: Option<String> = if item.execution_waiting.is_some() {
                store.connection()?.query_row("SELECT json_extract(data,'$.id') FROM host_events WHERE command_id=?1 AND kind='agent.approval' ORDER BY sequence DESC LIMIT 1", [item.run_id.as_deref()], |r| r.get(0)).optional().map_err(error)?
            } else {
                None
            };
            let key = fingerprint(&json!([
                item.id,
                item.run_id,
                request,
                kind.0,
                item.management.error
            ]));
            Ok::<_, String>(reserve_notice(&store, &key, &item.id)?.then_some(key))
        }).await.map_err(error)??;
        let Some(key) = key else {
            continue;
        };
        let next = app.clone();
        let store = app.store();
        let channels = channels.clone();
        let task_id = item.id.clone();
        let notice = crate::notifications::Notice {
            title: format!("Lumo · {} · {}", item.draft.title, locale.text(kind.0, kind.1)),
            text: format!(
                "{}{}\n{}\n{}",
                locale.text("任务：", "Task: "),
                item.draft.title,
                item.management
                    .error
                    .as_deref()
                    .unwrap_or(locale.text(
                        "现场已保留，其他符合条件的任务可继续。",
                        "Lumo saved the task state. Other eligible tasks can continue.",
                    )),
                locale.text(
                    "请打开 Lumo 的任务管理 → 需要我处理。",
                    "In Lumo, open Task management → Needs attention.",
                )
            ),
            locale,
        };
        // Delivery latency must not delay task scheduling. The durable reservation prevents replay.
        crate::worker_host::spawn(async move {
            #[cfg(feature = "desktop")]
            let result = crate::notifications::notification_deliver(
                next.clone(),
                next.state::<crate::notifications::Notifications>(),
                format!("task-{key}"),
                channels,
                notice,
            )
            .await;
            #[cfg(not(feature = "desktop"))]
            let result = next
                .notifications
                .deliver_external(&format!("task-{key}"), &channels, notice.title, notice.text)
                .await;
            let (status, doc) = match result {
                Ok(receipts) => {
                    let state = if receipts.iter().any(|r| r.status == "unknown") {
                        "unknown"
                    } else if receipts.iter().any(|r| r.status != "sent") {
                        "error"
                    } else {
                        "recorded"
                    };
                    (state, serde_json::to_string(&receipts).unwrap_or_default())
                }
                Err(reason) => ("unknown", reason),
            };
            let saved = tokio::task::spawn_blocking(move || {
                store
                    .connection()?
                    .execute(
                        "UPDATE task_automation_notices SET state=?2,document=?3 WHERE id=?1",
                        params![key, status, doc],
                    )
                    .map_err(error)
            })
            .await;
            if let Err(reason) = saved.map_err(error).and_then(|result| result) {
                eprintln!("任务通知回执保存失败：{reason}");
            } else {
                publish_item_changed(&next, &task_id);
            }
        });
    }
    Ok(())
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Answer {
    allow: bool,
    answer: Option<String>,
    screen_capture: bool,
}
pub async fn defer_answer(
    app: &Host,
    run: &str,
    request: &str,
    allow: bool,
    answer: Option<String>,
    screen_capture: bool,
) -> Result<bool, String> {
    let store = app.store();
    let looking_store = store.clone();
    let looking_run = run.to_string();
    let id = tokio::task::spawn_blocking(move || {
        Ok::<_, String>(
            all(&looking_store)?
                .into_iter()
                .find(|item| {
                    item.run_id.as_deref() == Some(&looking_run)
                        && item.execution_waiting.is_some()
                        && item.management.workspace.is_some()
                })
                .map(|item| item.id),
        )
    })
    .await
    .map_err(error)??;
    let Some(id) = id else {
        return Ok(false);
    };
    let runtime = app.task_automation();
    let _gate = runtime.gate.lock().await;
    let (run, request) = (run.to_string(), request.to_string());
    let saved = tokio::task::spawn_blocking(move || {
        save_answer(
            &store,
            &id,
            &run,
            &request,
            Answer {
                allow,
                answer,
                screen_capture,
            },
        )
    })
    .await
    .map_err(error)??;
    if saved {
        changed(app);
    }
    Ok(saved)
}
pub(super) fn save_answer(
    store: &HostStore,
    id: &str,
    run: &str,
    request: &str,
    answer: Answer,
) -> Result<bool, String> {
    let db = store.connection()?;
    let tx = write_transaction(&db)?;
    let valid: bool = tx.query_row("SELECT EXISTS(SELECT 1 FROM host_events a WHERE a.command_id=?1 AND a.kind='agent.approval' AND json_extract(a.data,'$.id')=?2 AND NOT EXISTS(SELECT 1 FROM host_events r WHERE r.command_id=a.command_id AND r.kind='agent.approval_resolved' AND json_extract(r.data,'$.id')=?2 AND r.sequence>a.sequence))", params![run,request], |r| r.get(0)).map_err(error)?;
    if !valid {
        return Err("请求已更新或已处理，请重新查看".into());
    }
    let body = serde_json::to_string(&answer).map_err(error)?;
    let prior: Option<String> = tx
        .query_row(
            "SELECT document FROM task_automation_answers WHERE run_id=?1 AND request_id=?2",
            params![run, request],
            |r| r.get(0),
        )
        .optional()
        .map_err(error)?;
    if prior.as_ref().is_some_and(|p| p != &body) {
        return Err("该请求已有处理决定，请等待确认".into());
    }
    tx.execute(
        "INSERT OR IGNORE INTO task_automation_answers VALUES(?1,?2,?3,'pending')",
        params![run, request, body],
    )
    .map_err(error)?;
    let mut latest = get_on(&tx, id)?;
    if latest.run_id.as_deref() != Some(run)
        || latest.execution_waiting.is_none()
        || latest.management.workspace.is_none()
    {
        return Err("请求对应的运行已更新，请重新查看".into());
    }
    latest.management.resumed_approval = Some(request.into());
    latest.revision += 1;
    write_on(&tx, &latest)?;
    tx.commit().map_err(error)?;
    Ok(true)
}
async fn resume_answers(app: &Host) -> Result<(), String> {
    let runtime = app.task_automation();
    let _gate = runtime.gate.lock().await;
    let store = app.store();
    let items = tokio::task::spawn_blocking(move || all(&store))
        .await
        .map_err(error)??;
    for item in items
        .iter()
        .filter(|i| i.management.resumed_approval.is_some())
    {
        let Some(run) = item.run_id.as_deref() else {
            continue;
        };
        let store = app.store();
        let id = item.id.clone();
        let reading_run = run.to_string();
        let pending = tokio::task::spawn_blocking(move || {
            let run = reading_run;
            let db = store.connection()?;
            let tx = write_transaction(&db)?;
            let fresh = all_on(&tx)?;
            let Some(current) = fresh.iter().find(|candidate| candidate.id == id) else { return Ok(None); };
            let occupants = execution_occupants_on(&tx)?;
            if current.run_id.as_deref() != Some(run.as_str()) || capacity(current, &occupants, &settings_on(&tx)?).is_err() {
                return Ok(None);
            }
            let row: Option<(String,String)> = tx.query_row("SELECT request_id,document FROM task_automation_answers WHERE run_id=?1 AND state='pending' ORDER BY rowid LIMIT 1", [&run], |r| Ok((r.get(0)?,r.get(1)?))).optional().map_err(error)?;
            let Some((request, body)) = row else { return Ok(None); };
            let answer: Answer = serde_json::from_str(&body).map_err(error)?;
            tx.execute("UPDATE task_automation_answers SET state='sending' WHERE run_id=?1 AND request_id=?2 AND state='pending'", params![&run,request]).map_err(error)?;
            tx.commit().map_err(error)?;
            Ok::<_, String>(Some((request, answer)))
        }).await.map_err(error)??;
        let Some((request, answer)) = pending else {
            continue;
        };
        let process = app.runs().lock().await.get(run).cloned();
        let result = if let Some(process) = process {
            process
                .approve_with_screen_capture_scope(
                    &request,
                    answer.allow,
                    answer.answer,
                    answer.screen_capture,
                )
                .await
        } else {
            Err("执行进程已结束，请核对后重新开始；旧授权不会重放".into())
        };
        let store = app.store();
        let (id, run) = (item.id.clone(), run.to_string());
        tokio::task::spawn_blocking(move || {
            let db = store.connection()?;
            let tx = write_transaction(&db)?;
            let mut latest = get_on(&tx, &id)?;
            if let Err(reason) = result {
                latest.management.error = Some(reason);
            }
            tx.execute("UPDATE task_automation_answers SET state='resolved',document='{}' WHERE run_id=?1 AND request_id=?2", params![&run,request]).map_err(error)?;
            latest.management.resumed_approval = tx.query_row("SELECT request_id FROM task_automation_answers WHERE run_id=?1 AND state='pending' ORDER BY rowid LIMIT 1", [&run], |r| r.get(0)).optional().map_err(error)?;
            latest.revision += 1;
            write_on(&tx, &latest)?;
            tx.commit().map_err(error)
        }).await.map_err(error)??;
        changed(app);
        break;
    }
    Ok(())
}
