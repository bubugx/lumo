//! Proposals are durable before a conversation exists. Acceptance publishes the
//! conversation and native queue job in the same transaction.
pub(crate) mod automation;
pub(crate) mod defaults;
pub(crate) mod board;
mod cleanup;
pub(crate) mod connections;
mod dispatch;
mod execution_site;
pub(crate) mod concierge;
pub(crate) mod team_projection;
mod projects;
pub(crate) mod relocation;
pub(crate) mod roles;
#[cfg(feature = "desktop")]
pub(crate) mod summary;
#[cfg(test)]
mod tests;
pub(crate) mod timeline;
mod workspace;
pub(crate) mod workspace_tools;
pub(crate) use board::deleted_receipt;
use crate::host_store::{self, HostStore};
use rusqlite::{params, OptionalExtension, Transaction, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use crate::worker_host::{Host, Services};
#[cfg(feature = "desktop")]
use tauri::{AppHandle, Emitter, Manager};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Draft {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub automation: Option<automation::Policy>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub manual_dispatch: bool,
    pub title: String,
    pub instruction: String,
    #[serde(default)]
    pub note: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub mention_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub attachments: Vec<crate::types::Attachment>,
    #[serde(default)]
    pub workspace_id: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub workspace_ids: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_mode: Option<String>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub workspace_path: String,
    #[serde(default)]
    pub agent_id: String,
    #[serde(default)]
    pub profile_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub native_model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reasoning_effort: Option<String>,
    #[serde(default = "ask")]
    pub permission_mode: String,
    #[serde(default)]
    pub parameters: BTreeMap<String, String>,
}
fn ask() -> String {
    "ask".into()
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Source {
    pub kind: String,
    pub id: String,
    pub name: String,
    pub event_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub evidence: Option<String>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    #[serde(default)]
    pub management: automation::Management,
    #[serde(flatten)]
    pub draft: Draft,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub original: Option<Draft>,
    pub id: String,
    pub revision: u64,
    pub state: String,
    pub source: Source,
    pub project_required: bool,
    pub required_parameters: Vec<String>,
    pub created_at: u64,
    pub updated_at: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub run_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub execution_status: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub execution_site: Option<execution_site::Site>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub truncated: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stage: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub order: Option<i64>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub order_rebased: bool,
    #[serde(default)]
    pub clarification_required: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub clarification_note: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recorded_stage: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recorded_evidence: Option<String>,
    #[serde(default)]
    pub reviews: Vec<Review>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub execution_waiting: Option<String>,
    #[serde(default)]
    pub execution_linked: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub execution_session_missing: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub control_pending: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub resources: Vec<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub notes_updated_at: Option<u64>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Review {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub run_id: Option<String>,
    pub verdict: String,
    pub note: String,
    pub at: u64,
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Proposal {
    pub idempotency_key: String,
    #[serde(deserialize_with = "proposal_draft")]
    pub draft: Draft,
    #[serde(default)]
    pub project_required: bool,
    #[serde(default)]
    pub required_parameters: Vec<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub clarification_required: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub clarification_note: Option<String>,
}

const OMITTED: &str = "\0";

fn proposal_draft<'de, D: serde::Deserializer<'de>>(input: D) -> Result<Draft, D::Error> {
    let value = Value::deserialize(input)?;
    let omitted_permission = value.get("permissionMode").is_none();
    let omitted_role = value["automation"].get("roleMode").is_none();
    let mut draft: Draft = serde_json::from_value(value).map_err(serde::de::Error::custom)?;
    if omitted_permission {
        draft.permission_mode = OMITTED.into();
    } else if draft.permission_mode == OMITTED {
        return Err(serde::de::Error::custom("任务权限无效"));
    }
    if let Some(policy) = draft.automation.as_mut() {
        if omitted_role {
            policy.role_mode = OMITTED.into();
        } else if policy.role_mode == OMITTED {
            return Err(serde::de::Error::custom("任务角色分配无效"));
        }
    }
    Ok(draft)
}

#[derive(Clone, Copy)]
enum DefaultInheritance {
    Task,
    SourceFallback,
    ExistingExecution,
}
#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum InitialStage {
    Clarify,
    Ready,
    Running,
    Review,
    Done,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    pub items: Vec<Item>,
    pub total: u64,
    pub counts: BTreeMap<String, u64>,
}
fn error(e: impl std::fmt::Display) -> String {
    format!("任务收件箱：{e}")
}
// Wait only for admission to a fresh write transaction. Never retry a write
// body, commit, or dispatch: a lost reply must not repeat a task execution.
pub(crate) fn write_transaction(db: &rusqlite::Connection) -> Result<Transaction<'_>, String> {
    use std::time::{Duration, Instant};
    db.busy_timeout(Duration::from_millis(100)).map_err(error)?;
    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        match Transaction::new_unchecked(db, TransactionBehavior::Immediate) {
            Ok(tx) => return Ok(tx),
            Err(rusqlite::Error::SqliteFailure(failure, _))
                if matches!(failure.code, rusqlite::ErrorCode::DatabaseBusy | rusqlite::ErrorCode::DatabaseLocked) => {
                if Instant::now() >= deadline {
                    return Err("任务存储正忙，请稍后重试；本次修改尚未保存。".into());
                }
                std::thread::sleep(Duration::from_millis(20));
            }
            Err(failure) => return Err(error(failure)),
        }
    }
}
pub(crate) fn schema(store: &HostStore) -> Result<(), String> {
    store.connection()?.execute_batch("CREATE TABLE IF NOT EXISTS task_inbox(
      id TEXT PRIMARY KEY,source_id TEXT NOT NULL,idempotency_key TEXT NOT NULL,fingerprint TEXT NOT NULL,
      state TEXT NOT NULL,revision INTEGER NOT NULL,document TEXT NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,
      UNIQUE(source_id,idempotency_key));
      CREATE INDEX IF NOT EXISTS task_inbox_state ON task_inbox(state,created_at DESC);
      CREATE INDEX IF NOT EXISTS task_inbox_order ON task_inbox(COALESCE(json_extract(document,'$.order'),-created_at),id);
      CREATE INDEX IF NOT EXISTS task_inbox_state_order ON task_inbox(state,COALESCE(json_extract(document,'$.order'),-created_at),id);
      CREATE INDEX IF NOT EXISTS task_inbox_column ON task_inbox(json_extract(document,'$.automation.columnId'));
      CREATE INDEX IF NOT EXISTS task_inbox_session ON task_inbox(json_extract(document,'$.sessionId'));").map_err(error)
      .and_then(|_| board::schema(store))
      .and_then(|_| timeline::schema(store))
      .and_then(|_| automation::schema(store))
      .and_then(|_| defaults::schema(store))
      .and_then(|_| {
          crate::team_task_projection::schema(store)?;
          #[cfg(feature = "desktop")]
          crate::team_collaboration::schema(store)?;
          Ok(())
      })
      .and_then(|_| {
          let db = store.connection()?;
          concierge::runtime::schema(&db)?;
          concierge::runtime::migrate_child_runs(&db)
      })
}
fn validate(draft: &Draft) -> Result<(), String> {
    workspace::validate_path(&draft.workspace_path)?;
    if draft.workspace_ids.len() > 12 || draft.workspace_mode.as_ref().is_some_and(|mode| !["project", "worktree", "custom"].contains(&mode.as_str())) {
        return Err("最多选择 12 个执行项目，请核对执行位置设置".into());
    }
    if draft.workspace_mode.as_deref() == Some("custom") && draft.workspace_path.trim().is_empty() {
        return Err("自定义工作目录请先选择文件夹或填写执行电脑上的绝对路径".into());
    }
    if !draft.workspace_ids.is_empty() && (draft.workspace_id.is_empty() || draft.workspace_ids[0] != draft.workspace_id) {
        return Err("执行项目列表已更新，请重新选择项目".into());
    }
    for id in &draft.workspace_ids { host_store::valid_id(id)?; }
    if let Some(policy) = &draft.automation { automation::validate_policy(policy)?; }
    if draft.title.trim().is_empty()
        || draft.title.chars().count() > 160
        || draft.title.chars().any(char::is_control)
        || draft.instruction.len() > 64 * 1024
        || draft.note.len() > 16 * 1024
        || draft.instruction.contains('\0')
        || draft.note.contains('\0')
        || draft.mention_ids.len() > 30
        || draft.mention_ids.iter().any(|id| id.is_empty() || id.len() > 4000 || id.chars().any(char::is_control))
        || [&draft.native_model, &draft.reasoning_effort].into_iter().flatten()
            .any(|value| value.len() > 200 || value.chars().any(char::is_control))
        || !["default", "ask", "auto", "full"].contains(&draft.permission_mode.as_str())
        || draft.parameters.len() > 20
        || draft.parameters.iter().any(|(k, v)| {
            k.is_empty()
                || k.len() > 120
                || k.chars().any(char::is_control)
                || v.len() > 4000
                || v.contains('\0')
        })
    {
        return Err("任务名称、说明、权限或参数无效".into());
    }
    validate_attachments(&draft.attachments)?;
    for id in [&draft.workspace_id, &draft.agent_id, &draft.profile_id]
        .into_iter()
        .filter(|id| !id.is_empty())
    {
        host_store::valid_id(id)?;
    }
    Ok(())
}
fn validate_attachments(attachments: &[crate::types::Attachment]) -> Result<(), String> {
    if attachments.len() > 12
        || attachments.iter().any(|a| a.size > 20 * 1024 * 1024)
        || attachments.iter().map(|a| a.size).sum::<u64>() > 50 * 1024 * 1024
    {
        return Err("每次最多 12 个附件，单个不能超过 20 MB，总大小不能超过 50 MB".into());
    }
    let mut attachment_ids = std::collections::HashSet::new();
    for a in attachments {
        host_store::valid_id(&a.id)?;
        if !attachment_ids.insert(&a.id) || a.name.is_empty() || a.name.len() > 1024
            || a.path.is_empty() || a.path.len() > 16000 || a.mime.len() > 200
            || [&a.name, &a.path, &a.mime].iter().any(|value| value.chars().any(char::is_control))
            || a.preview.as_ref().is_some_and(|preview| preview.len() > 512 * 1024 || !preview.starts_with("data:image/"))
        {
            return Err("任务附件无效，请移除后重新添加".into());
        }
    }
    Ok(())
}
fn stored_on(db: &rusqlite::Connection, id: &str) -> Result<Item, String> {
    let raw: String = db
        .query_row("SELECT document FROM task_inbox WHERE id=?1", [id], |r| {
            r.get(0)
        })
        .optional()
        .map_err(error)?
        .ok_or("任务不存在，请刷新收件箱")?;
    serde_json::from_str(&raw).map_err(error)
}
pub(crate) fn get_on(db: &rusqlite::Connection, id: &str) -> Result<Item, String> {
    let mut item = stored_on(db, id)?;
    board::project_on(db, &mut item)?;
    automation::project_on(db, &mut item)?;
    item.notes_updated_at = timeline::notes_updated_at(db, id)?;
    Ok(item)
}
fn write_on(db: &rusqlite::Connection, item: &Item) -> Result<(), String> {
    timeline::record_changes(db, &stored_on(db, &item.id)?, item)?;
    db.execute(
        "UPDATE task_inbox SET state=?2,revision=?3,document=?4,updated_at=?5 WHERE id=?1",
        params![
            item.id,
            item.state,
            item.revision as i64,
            serde_json::to_string(item).map_err(error)?,
            item.updated_at as i64
        ],
    )
    .map_err(error)?;
    Ok(())
}
pub(crate) fn submit(
    store: &HostStore,
    proposal: Proposal,
    source: Source,
) -> Result<Item, String> {
    submit_with_stage(store, proposal, source, None, None)
}
pub(crate) fn submit_on(
    tx: &rusqlite::Transaction<'_>,
    proposal: Proposal,
    source: Source,
) -> Result<Item, String> {
    submit_initial_with_permission_replay(tx, proposal, source, None, None, DefaultInheritance::ExistingExecution)
}

pub(crate) fn submit_with_stage(
    store: &HostStore,
    proposal: Proposal,
    source: Source,
    stage: Option<InitialStage>,
    previous_permission: Option<&str>,
) -> Result<Item, String> {
    submit_staged(store, proposal, source, stage, previous_permission, DefaultInheritance::Task)
}

fn submit_staged(
    store: &HostStore,
    proposal: Proposal,
    source: Source,
    stage: Option<InitialStage>,
    previous_permission: Option<&str>,
    inheritance: DefaultInheritance,
) -> Result<Item, String> {
    let db = store.connection()?;
    let tx = write_transaction(&db)?;
    let item = submit_initial_with_permission_replay(
        &tx, proposal, source, stage, previous_permission, inheritance,
    )?;
    tx.commit().map_err(error)?;
    Ok(item)
}

pub(crate) fn submit_initial_on(
    tx: &Transaction<'_>,
    proposal: Proposal,
    source: Source,
    stage: Option<InitialStage>,
) -> Result<Item, String> {
    submit_initial_with_permission_replay(tx, proposal, source, stage, None, DefaultInheritance::Task)
}

fn submit_initial_with_permission_replay(
    tx: &Transaction<'_>,
    mut proposal: Proposal,
    source: Source,
    stage: Option<InitialStage>,
    previous_permission: Option<&str>,
    inheritance: DefaultInheritance,
) -> Result<Item, String> {
    let omitted_permission = proposal.draft.permission_mode == OMITTED;
    if omitted_permission {
        proposal.draft.permission_mode = "default".into();
    }
    let omitted_role = proposal.draft.automation.as_mut().is_some_and(|policy| {
        if policy.role_mode == OMITTED {
            policy.role_mode = "auto".into();
            true
        } else {
            false
        }
    });
    validate(&proposal.draft)?;
    if proposal
        .clarification_note
        .as_ref()
        .is_some_and(|s| s.len() > 16000 || s.contains('\0'))
    {
        return Err("澄清说明无效".into());
    }
    for id in [&proposal.idempotency_key, &source.id, &source.event_id] {
        host_store::valid_id(id)?;
    }
    if ![
        "manual", "schedule", "channel", "mcp", "agent", "webhook", "plugin", "team",
    ]
    .contains(&source.kind.as_str())
        || source.name.len() > 240
        || source.evidence.as_ref().is_some_and(|s| s.len() > 16000)
        || proposal.required_parameters.len() > 20
        || proposal
            .required_parameters
            .iter()
            .any(|s| s.is_empty() || s.len() > 120 || s.chars().any(char::is_control))
    {
        return Err("来源或必填参数无效".into());
    }
    let mut identity = json!({"proposal":proposal,"source":source});
    if source.kind == "manual" && proposal.draft.automation.is_none() {
        // Older hosts included this default in the request fingerprint. Keep retries
        // stable without persisting a per-task scheduling flag.
        identity["proposal"]["draft"]["automation"] = json!(automation::Policy {
            enabled: true,
            ..Default::default()
        });
    }
    if let Some(stage) = stage {
        identity["stage"] = json!(stage);
    }
    if omitted_role {
        identity["proposal"]["draft"]["automation"].as_object_mut().unwrap().remove("roleMode");
    }
    let source_identity = matches!(inheritance, DefaultInheritance::SourceFallback).then(|| {
        let previous = identity.clone();
        // The source model is resolved at creation, and can change before a retry.
        let draft = identity["proposal"]["draft"].as_object_mut().unwrap();
        draft.insert("agentId".into(), json!(""));
        draft.insert("profileId".into(), json!(""));
        draft.remove("nativeModel");
        draft.remove("reasoningEffort");
        previous
    });
    let hash = host_store::fingerprint(&identity);
    // Older creation requests defaulted a missing permission to Ask.
    let legacy_permission = if omitted_permission { Some("ask") } else { previous_permission };
    let mut legacy_hashes = Vec::new();
    for mut previous in std::iter::once(identity).chain(source_identity) {
        if omitted_role {
            legacy_hashes.push(host_store::fingerprint(&previous));
            previous["proposal"]["draft"]["automation"]["roleMode"] = json!("auto");
        }
        legacy_hashes.push(host_store::fingerprint(&previous));
        if let Some(permission) = legacy_permission.filter(|_| proposal.draft.permission_mode == "default") {
            previous["proposal"]["draft"]["permissionMode"] = json!(permission);
            legacy_hashes.push(host_store::fingerprint(&previous));
        }
    }
    let matches_request = |stamp: &str| stamp == hash || legacy_hashes.iter().any(|old| old == stamp);
    board::reject_deleted(tx, &source.id, &proposal.idempotency_key, &matches_request)?;
    let previous: Option<(String, String)> = tx
        .query_row(
            "SELECT id,fingerprint FROM task_inbox WHERE source_id=?1 AND idempotency_key=?2",
            params![source.id, proposal.idempotency_key],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(error)?;
    if let Some((id, stamp)) = previous {
        if !matches_request(&stamp) {
            return Err("相同请求标识已用于不同内容".into());
        }
        return get_on(&tx, &id);
    }
    automation::validate_policy_references(tx, "", proposal.draft.automation.as_ref())?;
    let original = proposal.draft.clone();
    let mut draft = proposal.draft;
    if !matches!(inheritance, DefaultInheritance::ExistingExecution)
        && matches!(stage, None | Some(InitialStage::Clarify | InitialStage::Ready))
    {
        defaults::apply_creation(tx, &mut draft, inheritance, omitted_role)?;
    }
    let now = host_store::now();
    let mut item = Item {
        management: Default::default(),
        original: Some(original),
        draft,
        id: uuid::Uuid::new_v4().to_string(),
        revision: 1,
        state: "pending".into(),
        source,
        project_required: proposal.project_required,
        required_parameters: proposal.required_parameters,
        created_at: now,
        updated_at: now,
        session_id: None,
        run_id: None,
        execution_status: None,
        execution_site: None,
        truncated: false,
        stage: None,
        order: Some(-(now as i64)),
        order_rebased: false,
        clarification_required: proposal.clarification_required,
        clarification_note: proposal.clarification_note,
        recorded_stage: None,
        recorded_evidence: None,
        reviews: vec![],
        execution_waiting: None,
        execution_linked: false,
        execution_session_missing: false,
        control_pending: None,
        resources: vec![],
        notes_updated_at: None,
    };
    match stage {
        None => {}
        Some(InitialStage::Clarify) => item.clarification_required = true,
        Some(InitialStage::Ready) => {
            if item.clarification_required || board::missing(&item) {
                return Err("待执行任务请填写执行器、任务说明和所需信息，并取消待澄清标记".into());
            }
        }
        Some(recorded) => {
            let evidence = board::delivery_evidence(item.source.evidence.as_deref())?.to_owned();
            let recorded_stage = match recorded {
                InitialStage::Running => "running",
                InitialStage::Review => "review",
                InitialStage::Done => "done",
                _ => unreachable!(),
            };
            board::record_progress(&mut item, recorded_stage, &evidence);
        }
    }
    tx.execute(
        "INSERT INTO task_inbox VALUES(?1,?2,?3,?4,'pending',1,?5,?6,?6)",
        params![
            item.id,
            item.source.id,
            proposal.idempotency_key,
            hash,
            serde_json::to_string(&item).map_err(error)?,
            now as i64
        ],
    )
    .map_err(error)?;
    get_on(tx, &item.id)
}
pub(crate) fn list(
    store: &HostStore,
    state: Option<&str>,
    offset: u64,
    limit: u64,
) -> Result<Page, String> {
    if state.is_some_and(|s| !["pending", "started", "dismissed"].contains(&s))
        || offset > 100000
        || !(1..=100).contains(&limit)
    {
        return Err("任务查询范围无效".into());
    }
    let mut connection = store.connection()?;
    // Count, rows and execution projection must share one SQLite snapshot.
    // A concurrent permanent deletion must not invalidate a selected row.
    let db = connection.transaction().map_err(error)?;
    let mut counts = BTreeMap::from([
        ("pending".into(), 0),
        ("started".into(), 0),
        ("dismissed".into(), 0),
    ]);
    let mut q = db
        .prepare("SELECT state,COUNT(*) FROM task_inbox GROUP BY state")
        .map_err(error)?;
    for row in q
        .query_map([], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)? as u64))
        })
        .map_err(error)?
    {
        let (k, v) = row.map_err(error)?;
        counts.insert(k, v);
    }
    let total = state
        .map(|s| *counts.get(s).unwrap_or(&0))
        .unwrap_or_else(|| counts.values().sum());
    let sql = if state.is_some() {
        "SELECT id FROM task_inbox WHERE state=?1 ORDER BY COALESCE(json_extract(document,'$.order'),-created_at),id LIMIT ?2 OFFSET ?3"
    } else {
        "SELECT id FROM task_inbox ORDER BY COALESCE(json_extract(document,'$.order'),-created_at),id LIMIT ?2 OFFSET ?3"
    };
    let mut q = db.prepare(sql).map_err(error)?;
    let ids = q
        .query_map(params![state, limit as i64, offset as i64], |r| {
            r.get::<_, String>(0)
        })
        .map_err(error)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(error)?;
    let mut items = Vec::new();
    for id in ids {
        let mut item = get_on(&db, &id)?;
        execution_site::project_on(&db, &mut item, false)?;
        items.push(summary(item));
    }
    Ok(Page {
        items,
        total,
        counts,
    })
}
fn summary(mut item: Item) -> Item {
    item.original = None;
    if item.draft.instruction.chars().count() > 500 {
        item.draft.instruction = item.draft.instruction.chars().take(500).collect();
        item.truncated = true;
    }
    item.source.evidence = item.source.evidence.map(|v| v.chars().take(500).collect());
    item.draft.note.clear();
    item.draft.attachments.clear();
    for value in item.draft.parameters.values_mut() {
        if value.chars().count() > 200 {
            *value = value.trim().chars().take(200).collect();
            item.truncated = true;
        }
    }
    item
}
pub(crate) fn update(
    store: &HostStore,
    id: &str,
    revision: u64,
    action: &str,
    draft: Option<Draft>,
) -> Result<Item, String> {
    let db = store.connection()?;
    let tx = write_transaction(&db)?;
    let item = update_on(&tx, id, revision, action, draft)?;
    tx.commit().map_err(error)?;
    Ok(item)
}

pub(crate) fn update_on(
    tx: &rusqlite::Transaction<'_>,
    id: &str,
    revision: u64,
    action: &str,
    draft: Option<Draft>,
) -> Result<Item, String> {
    crate::team_task_projection::guard_user_action_on(tx, id, action)?;
    let mut item = get_on(tx, id)?;
    if item.revision != revision {
        return Err("任务已在其他设备更新，请重新打开后操作".into());
    }
    if item.control_pending.is_some() {
        return Err("任务正在停止，请等待停止回执后操作".into());
    }
    if cleanup::pending(&item) { return Err("工作区正在保存或恢复，请等待完成".into()); }
    match action {
        "policy" if item.management.archived_at.is_none() => {
            let next = draft.ok_or("缺少执行策略")?;
            if let Some(policy) = &next.automation {
                automation::validate_policy(policy)?;
            }
            automation::validate_policy_references(tx, id, next.automation.as_ref())?;
            if automation::role_policy(&item.draft) != automation::role_policy(&next) {
                item.management.next_role = None;
            }
            item.draft.automation = next.automation;
            item.management.error = None;
        }
        "edit" | "ready" if item.state == "pending" => {
            let mut next = draft.ok_or("缺少任务内容")?;
            next.manual_dispatch |= item.draft.manual_dispatch;
            validate(&next)?;
            automation::validate_policy_references(tx, id, next.automation.as_ref())?;
            item.draft = next;
            if action == "edit" && item.stage.as_deref() == Some("clarify") {
                item.clarification_required = true;
            }
            if action == "ready" {
                if board::missing(&item) {
                    return Err("请补充任务说明、执行器、项目和必填参数".into());
                }
                item.clarification_required = false;
                item.clarification_note = None;
            }
        }
        "dismiss" if item.state == "pending" => item.state = "dismissed".into(),
        "restore" if item.state == "dismissed" => {
            item.state = "pending".into();
        }
        "delete" if item.state != "started" && !board::is_active_on(tx, &item)? => {
            board::delete_on(tx, &item)?;
            return Ok(item);
        }
        _ => return Err("任务已开始执行或状态已改变，请刷新后操作".into()),
    }
    // A dispatched role describes the current run until the next turn starts.
    if item.state == "pending" {
        roles::clear_if_direct(&mut item.management, &mut item.draft);
    }
    item.revision += 1;
    item.updated_at = host_store::now();
    write_on(tx, &item)?;
    get_on(tx, id)
}
pub(crate) fn scheduling_changed(app: &Host) {
    automation::wake(app);
    concierge::runtime::wake(app);
    #[cfg(feature = "desktop")]
    if let Some(runtime) = app.try_state::<std::sync::Arc<crate::host_queue_runtime::Runtime>>() {
        runtime.changed.notify_waiters();
    }
}
pub(crate) fn set_session_permission_on(
    db: &rusqlite::Connection,
    session: &str,
    mode: crate::types::PermissionMode,
) -> Result<bool, String> {
    let id: Option<String> = db.query_row(
        "SELECT id FROM task_inbox WHERE json_extract(document,'$.sessionId')=?1
         AND state='started' AND json_extract(document,'$.management.archivedAt') IS NULL",
        [session],
        |row| row.get(0),
    ).optional().map_err(error)?;
    let Some(id) = id else { return Ok(false); };
    let mut item = stored_on(db, &id)?;
    if item.draft.permission_mode == mode.as_str() {
        return Ok(false);
    }
    item.draft.permission_mode = mode.as_str().into();
    item.revision += 1;
    item.updated_at = host_store::now();
    write_on(db, &item)?;
    Ok(true)
}
pub(crate) fn set_execution_session_missing_on(
    db: &rusqlite::Connection,
    session: &str,
    missing: bool,
) -> Result<Vec<String>, String> {
    let mut update = db.prepare("UPDATE task_inbox SET
        document=json_set(document,'$.executionSessionMissing',json(CASE WHEN ?2 THEN 'true' ELSE 'false' END))
        WHERE state='started' AND json_extract(document,'$.sessionId')=?1
          AND COALESCE(json_extract(document,'$.executionSessionMissing'),0)<>?2
        RETURNING id").map_err(error)?;
    let rows = update.query_map(params![session, missing], |row| row.get(0)).map_err(error)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(error)
}

pub(crate) fn reconcile_execution_sessions(store: &HostStore, snapshot: &Value) -> Result<Vec<String>, String> {
    let Some(sessions) = snapshot["sessions"].as_array() else { return Ok(vec![]); };
    let existing: std::collections::HashSet<&str> = sessions.iter()
        .filter_map(|session| session["id"].as_str()).collect();
    let db = store.connection()?;
    let changes = {
        let mut query = db.prepare("SELECT json_extract(document,'$.sessionId'),
            COALESCE(json_extract(document,'$.executionSessionMissing'),0)
            FROM task_inbox WHERE state='started' AND json_extract(document,'$.sessionId') IS NOT NULL")
            .map_err(error)?;
        let rows = query.query_map([], |row| Ok((row.get::<_, String>(0)?,
            row.get::<_, bool>(1)?))).map_err(error)?;
        let mut changes = std::collections::HashSet::new();
        for row in rows {
            let (session, was_missing) = row.map_err(error)?;
            let missing = !existing.contains(session.as_str());
            if missing != was_missing { changes.insert((session, missing)); }
        }
        changes
    };
    if changes.is_empty() { return Ok(vec![]); }
    let tx = write_transaction(&db)?;
    let mut changed = Vec::new();
    for (session, missing) in changes {
        changed.extend(set_execution_session_missing_on(&tx, &session, missing)?);
    }
    tx.commit().map_err(error)?;
    Ok(changed)
}

pub(crate) fn execution_sessions_changed(app: &Host, snapshot: &Value) -> Result<(), String> {
    let Some(sessions) = snapshot["sessions"].as_array() else { return Ok(()); };
    let runtime = app.task_automation_if_ready();
    let mut cached = runtime.as_ref().map(|runtime| runtime.execution_sessions.lock().map_err(error)).transpose()?;
    // Most workspace commits only update messages. Reconcile tasks once per
    // change in the authoritative conversation membership, under the save lock.
    if cached.as_ref().and_then(|cache| cache.as_ref()).is_some_and(|known| {
        known.len() == sessions.len() && sessions.iter().all(|session| {
            session["id"].as_str().is_some_and(|id| known.contains(id))
        })
    }) {
        return Ok(());
    }
    let ids = reconcile_execution_sessions(&app.store(), snapshot)?;
    if let Some(cache) = cached.as_mut() {
        **cache = Some(sessions.iter().filter_map(|session| session["id"].as_str().map(str::to_owned)).collect());
    }
    drop(cached);
    if !ids.is_empty() {
        scheduling_changed(app);
        for id in ids { publish_item_changed(app, &id); }
    }
    Ok(())
}

pub(crate) fn changed(app: &Host) {
    scheduling_changed(app);
    #[cfg(feature = "desktop")]
    let _ = app.emit("task-inbox-changed", ());
    #[cfg(not(feature = "desktop"))]
    app.queue().changed.notify_waiters();
}

fn item_changed(app: &Host, id: &str) {
    scheduling_changed(app);
    publish_item_changed(app, id);
}

fn publish_item_changed(app: &Host, id: &str) {
    #[cfg(feature = "desktop")]
    let _ = app.emit("task-inbox-item-changed", id);
    #[cfg(not(feature = "desktop"))]
    {
        let _ = id;
        app.queue().changed.notify_waiters();
    }
}
pub(crate) fn tools() -> Vec<Value> {
    vec![json!({
        "name": "task_inbox_propose",
        "description": "在任务收件箱创建任务。继承执行电脑的全局任务设置；未配置默认执行器时沿用来源会话的执行器。省略 stage 时按提案信息进入待澄清或待执行。running、review 和 done 登记外部进度或结果，需要 evidence。定时执行会话只能提交待澄清或待执行提案。重试复用 requestId 和原参数。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "requestId": {"type": "string", "minLength": 1, "maxLength": 160},
                "title": {"type": "string", "minLength": 1, "maxLength": 160},
                "instruction": {"type": "string", "minLength": 1, "maxLength": 64000},
                "stage": {"type": "string", "enum": ["clarify", "ready", "running", "review", "done"]},
                "clarificationNote": {"type": "string", "maxLength": 16000},
                "evidence": {"type": "string", "maxLength": 16000},
                "projectRequired": {"type": "boolean"},
                "parameters": {"type": "object", "additionalProperties": {"type": "string"}},
                "requiredParameters": {"type": "array", "maxItems": 20, "items": {"type": "string", "maxLength": 120}}
            },
            "required": ["requestId", "title", "instruction"],
            "additionalProperties": false
        },
        "annotations": {"readOnlyHint": false, "destructiveHint": false}
    })]
}
#[cfg(feature = "desktop")]
pub(crate) async fn propose_from_context(
    context: &crate::tool_gateway::Context,
    args: &Value,
) -> Result<Value, String> {
    propose_from_session(
        &context.app, context.lineage.session_id.clone(), context.caller.clone(),
        context.lineage.run_id.clone(), args,
    ).await
}

pub(crate) async fn propose_from_session(
    app: &Host,
    source_session: String,
    caller: String,
    active_run_id: Option<String>,
    args: &Value,
) -> Result<Value, String> {
    let stage: Option<InitialStage> = args
        .get("stage")
        .map(|value| serde_json::from_value(value.clone()))
        .transpose()
        .map_err(error)?;
    let args = args.clone();
    let next = app.clone();
    let item = tokio::task::spawn_blocking(move || {
        let save = next.save_mutex();
        let _lock = save.blocking_lock();
        let store = next.store();
        let snapshot = crate::host_snapshot::load_compact(&next.workspace_file(), &store)?;
        let session = snapshot["sessions"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|s| s["id"] == source_session)
            .ok_or("来源会话不存在")?;
        let schedule = session["scheduleId"].as_str();
        if schedule.is_some()
            && matches!(
                stage,
                Some(InitialStage::Running | InitialStage::Review | InitialStage::Done)
            )
        {
            return Err("定时执行会话仅能向收件箱提交待澄清或待执行提案".into());
        }
        let request = args["requestId"].as_str().ok_or("缺少请求标识")?;
        let draft = Draft {
            automation: None,
            manual_dispatch: false,
            title: args["title"].as_str().ok_or("缺少任务名称")?.into(),
            instruction: args["instruction"].as_str().ok_or("缺少任务说明")?.into(),
            note: "".into(),
            mention_ids: vec![],
            attachments: vec![],
            workspace_id: session["workspaceId"].as_str().unwrap_or("").into(),
            workspace_ids: session["workspaceIds"].as_array().into_iter().flatten().filter_map(|id| id.as_str().map(String::from)).collect(),
            workspace_mode: None,
            workspace_path: String::new(),
            agent_id: session["agentId"].as_str().unwrap_or("").into(),
            profile_id: session["profileId"].as_str().unwrap_or("").into(),
            native_model: None,
            reasoning_effort: None,
            permission_mode: "default".into(),
            parameters: serde_json::from_value(
                args.get("parameters").cloned().unwrap_or(json!({})),
            )
            .map_err(error)?,
        };
        let proposal = Proposal {
            idempotency_key: request.into(),
            draft,
            project_required: args["projectRequired"].as_bool().unwrap_or(false),
            required_parameters: serde_json::from_value(
                args.get("requiredParameters").cloned().unwrap_or(json!([])),
            )
            .map_err(error)?,
            clarification_required: false,
            clarification_note: args["clarificationNote"].as_str().map(str::to_owned),
        };
        // Calls made during a run previously used that run's identity. Keep
        // those proposal receipts valid and scope staged calls to their plugin.
        let plugin_source =
            caller.starts_with("plugin:") && (stage.is_some() || active_run_id.is_none());
        let source_id = match active_run_id {
            Some(run_id) if plugin_source => {
                format!("plugin-run:{}", host_store::fingerprint(&json!([caller, run_id])))
            }
            Some(run_id) => format!("run:{run_id}"),
            None => format!("run:{caller}:{source_session}"),
        };
        let source = Source {
            kind: if plugin_source { "plugin" } else if schedule.is_some() {
                "schedule"
            } else {
                "agent"
            }
            .into(),
            id: source_id,
            name: session["name"]
                .as_str()
                .unwrap_or("会话检查")
                .chars()
                .take(120)
                .collect(),
            event_id: request.into(),
            session_id: Some(source_session),
            evidence: args["evidence"].as_str().map(String::from),
        };
        submit_staged(&store, proposal, source, stage, Some("ask"), DefaultInheritance::SourceFallback)
    })
    .await
    .map_err(error)??;
    changed(app);
    let message = match item.stage.as_deref() {
        Some("running" | "review" | "done") => "已加入任务收件箱",
        _ => "已加入任务收件箱，等待用户确认",
    };
    Ok(json!({"id": item.id, "state": item.state, "stage": item.stage, "message": message}))
}
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn task_inbox_list(
    app: Host,
    state: Option<String>,
    offset: Option<u64>,
    limit: Option<u64>,
) -> Result<Page, String> {
    let store = app.store();
    tokio::task::spawn_blocking(move || {
        list(
            &store,
            state.as_deref(),
            offset.unwrap_or(0),
            limit.unwrap_or(50),
        )
    })
    .await
    .map_err(error)?
}
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn task_inbox_get(app: Host, id: String, compact: Option<bool>) -> Result<Item, String> {
    let store = app.store();
    tokio::task::spawn_blocking(move || {
        let mut connection = store.connection()?;
        let db = connection.transaction().map_err(error)?;
        let mut item = get_on(&db, &id)?;
        execution_site::project_on(&db, &mut item, compact != Some(true))?;
        Ok(if compact == Some(true) { summary(item) } else { item })
    })
        .await
        .map_err(error)?
}
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn task_inbox_submit(app: Host, proposal: Proposal) -> Result<Item, String> {
    let store = app.store();
    let source = Source {
        kind: "manual".into(),
        id: "manual".into(),
        name: "手动添加".into(),
        event_id: proposal.idempotency_key.clone(),
        session_id: None,
        evidence: None,
    };
    let item = tokio::task::spawn_blocking(move || submit(&store, proposal, source))
        .await
        .map_err(error)??;
    changed(&app);
    Ok(item)
}
#[cfg(feature = "desktop")]
#[tauri::command]
pub(crate) async fn task_inbox_plugin_propose(
    app: AppHandle,
    plugin_id: String,
    proposal: Proposal,
    stage: Option<InitialStage>,
    evidence: Option<String>,
) -> Result<Item, String> {
    let next = app.clone();
    let item = tokio::task::spawn_blocking(move || {
        let hub = next.state::<crate::Hub>();
        let _lock = hub.save_lock.blocking_lock();
        let snapshot = crate::host_snapshot::load_compact(&hub.file, &hub.host)?;
        let plugin = snapshot["plugins"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|p| p["id"] == plugin_id && p["enabled"] == true)
            .ok_or("插件已停用")?;
        if !plugin["manifest"]["permissions"]
            .as_array()
            .is_some_and(|list| list.iter().any(|p| p == "tasks.propose"))
        {
            return Err("插件缺少 tasks.propose 权限".into());
        }
        let source = Source {
            kind: "plugin".into(),
            id: format!("plugin:{plugin_id}"),
            name: plugin["manifest"]["name"]
                .as_str()
                .unwrap_or(&plugin_id)
                .chars()
                .take(120)
                .collect(),
            event_id: proposal.idempotency_key.clone(),
            session_id: None,
            evidence,
        };
        submit_with_stage(&hub.host, proposal, source, stage, None)
    })
    .await
    .map_err(error)??;
    changed(&app);
    Ok(item)
}
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn task_inbox_update(
    app: Host,
    id: String,
    revision: u64,
    action: String,
    draft: Option<Draft>,
) -> Result<Item, String> {
    let store = app.store();
    let update_existing = ["edit", "ready", "policy"].contains(&action.as_str());
    let item =
        tokio::task::spawn_blocking(move || update(&store, &id, revision, &action, draft))
            .await
            .map_err(error)??;
    if update_existing {
        item_changed(&app, &item.id);
    } else {
        changed(&app);
    }
    Ok(item)
}
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn task_inbox_start(
    app: Host,
    id: String,
    revision: u64,
    draft: Draft,
) -> Result<Item, String> {
    let item = automation::start_item(&app, id, revision, draft, dispatch::StartMode::Manual).await?;
    Ok(execution_site::after_command(app.store(), item).await)
}

#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn task_inbox_action(app: Host, request: board::Action) -> Result<Item, String> {
    if matches!(request.action.as_str(), "clarify" | "ready" | "record-review" | "mark-review" | "mark-done" | "accept" | "reorder") {
        // The board checks ownership, revision and placement inside its write
        // transaction. These operations can commit during execution preparation.
        return board::task_inbox_action(app, request).await;
    }
    crate::team_task_projection::guard_user_action(&app.store(), &request.id, &request.action)?;
    if ["archive", "unarchive", "release", "restore-workspace", "enable-auto", "pause-auto", "queue", "request-cleanup", "cancel-cleanup"].contains(&request.action.as_str()) {
        let item = automation::manage(&app, request).await?;
        return Ok(execution_site::after_command(app.store(), item).await);
    }
    if matches!(request.action.as_str(), "rework" | "continue-session" | "reassign-role") {
        let item = automation::rework(&app, request).await?;
        return Ok(execution_site::after_command(app.store(), item).await);
    }
    let runtime = app.task_automation();
    let _gate = runtime.gate.lock().await;
    let item = board::task_inbox_action(app.clone(), request).await?;
    drop(_gate);
    Ok(execution_site::after_command(app.store(), item).await)
}
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn task_inbox_record(
    app: Host,
    proposal: Proposal,
    stage: String,
    evidence: String,
) -> Result<Item, String> {
    board::task_inbox_record(app, proposal, stage, evidence).await
}
