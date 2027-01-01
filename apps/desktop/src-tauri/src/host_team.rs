//! Durable team DAG authority. Provider templates are private; public events
//! contain display metadata only. A WebView never owns a member's continuation.
pub(crate) mod context;
pub mod governance;
pub mod collaboration;
pub(crate) mod role_policy;
pub(crate) mod workcopy;
mod progress;
mod review;
mod scheduling;
mod concurrency;
pub use concurrency::Concurrency;
mod visual;

mod control;
use crate::{
    host_execution::{Execution, TurnResult},
    host_queue::{database, event, now, valid},
    host_store::{fingerprint, HostStore, StoredEvent},
    types::RunRequest,
};
use rusqlite::{params, OptionalExtension, Transaction, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    #[serde(default)]
    pub stage: String,
    pub id: String,
    pub title: String,
    pub instruction: String,
    pub role_id: String,
    pub depends_on: Vec<String>,
    /// Host-authored provenance, separate from scheduling dependencies.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub handoff_from: Vec<String>,
    /// Immutable sources actually included at the most recent task launch.
    #[serde(default)]
    pub context_sources: Vec<String>,
    pub access: String,
    pub paths: Vec<String>,
    pub phase: String,
    pub status: String,
    #[serde(default)]
    pub message_id: Option<String>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Team {
    #[serde(default, skip_serializing_if = "Concurrency::is_auto")]
    pub concurrency: Concurrency,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub selection_mode: Option<String>,
    pub id: String,
    pub user_message_id: String,
    pub coordinator_id: String,
    pub status: String,
    pub tasks: Vec<Task>,
    #[serde(default)]
    pub directed: bool,
    #[serde(default)]
    pub revision: u64,
    #[serde(default)]
    pub detail: Option<String>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Member {
    pub id: String,
    pub name: String,
    pub identity: String,
    pub request: RunRequest,
    pub message: Value,
    #[serde(default)]
    pub role_memory_context: Option<context::RoleMemoryContext>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Spec {
    #[serde(default)]
    pub explicit_role_ids:Vec<String>,
    #[serde(default)]
    pub scoped_role_ids:Vec<String>,
    #[serde(default)]
    pub workcopy_policy: Option<String>,
    #[serde(default)]
    pub expected_base_commit: Option<String>,
    #[serde(default)]
    pub shared_context: Option<context::SharedContext>,
    #[serde(default)]
    pub governance: Option<governance::Policy>,
    pub session_id: String,
    pub team: Team,
    pub members: Vec<Member>,
    #[serde(default)]
    pub legacy_team: Option<Value>,
    #[serde(default)]
    pub initial_guidance: Vec<Value>,
    #[serde(default)]
    pub execution: Option<Execution>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Attempt {
    #[serde(default)]
    pub checkpoint_revision: Option<u64>,
    #[serde(default)]
    pub coordination_proposals: Option<usize>,
    #[serde(default)]
    pub coordination_snapshot: Option<String>,
    #[serde(default)]
    pub identity: String,
    pub task_id: String,
    pub run_id: String,
    pub message_id: String,
    pub revision: u64,
    #[serde(default)]
    pub baseline: Option<Value>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Outcome {
    #[serde(default)]
    pub checkpoint: bool,
    #[serde(default)]
    pub identity: String,
    pub task_id: String,
    pub role_id: String,
    pub text: String,
    pub thread: Option<String>,
    pub succeeded: bool,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Workflow {
    #[serde(default)]
    progress: progress::Progress,
    #[serde(default)]
    pub role_waiting:HashMap<String,String>,
    #[serde(default)]
    pub collaboration: Option<collaboration::State>,
    #[serde(default)]
    pub task_guidance: Vec<collaboration::TaskGuidance>,
    #[serde(default)]
    pub governance: Option<governance::State>,
    pub spec: Spec,
    pub revision: u64,
    pub active: Vec<Attempt>,
    pub outcomes: Vec<Outcome>,
    pub guidance: Vec<Value>,
    pub stalled: u64,
    #[serde(default)]
    pub rework_rounds: u64,
    #[serde(default)]
    pub last_review: Option<review::Receipt>,
    #[serde(default)]
    pub requirements: Vec<review::Requirement>,
    pub cleared: bool,
}
impl Workflow {
    fn tasks_settled(&self) -> bool {
        self.active.is_empty()
            && self.spec.team.tasks.iter().all(|task| {
                matches!(task.status.as_str(), "completed" | "superseded")
            })
    }

    fn waiting_reason(&self, task: &Task, running: &scheduling::Running<'_>) -> Option<String> {
        if task.status != "pending" {
            return None;
        }
        if let Some(reason) = self.progress.parked.get(&task.id) {
            return Some(reason.clone());
        }
        if self.spec.team.status != "active" {
            return self.role_waiting.get(&task.role_id).cloned()
                .or_else(|| self.spec.team.detail.clone())
                .or_else(|| Some("团队已暂停".into()));
        }
        let missing: Vec<_> = task
            .depends_on
            .iter()
            .filter_map(|id| {
                self.spec
                    .team
                    .tasks
                    .iter()
                    .find(|t| t.id == *id && t.status != "completed")
            })
            .collect();
        if !missing.is_empty() {
            return Some(format!(
                "等待前置：{}",
                missing
                    .iter()
                    .take(3)
                    .map(|t| t.title.as_str())
                    .collect::<Vec<_>>()
                    .join("、")
            ));
        }
        if let Some(other) = running.blocker(task) {
            return Some(if other.role_id == task.role_id {
                "等待该成员当前任务结束".into()
            } else {
                format!("等待文件范围释放：{}", other.title)
            });
        }
        if let Some(reason) = self.role_waiting.get(&task.role_id) {
            return Some(reason.clone());
        }
        Some(
            if self.remaining_slots() == 0 {
                "已达本轮并发上限，等待空闲名额"
            } else {
                "等待调度"
            }
            .into(),
        )
    }
    pub fn view(&self) -> Value {
        let mut team = serde_json::to_value(&self.spec.team).unwrap();
        team["concurrency"] = json!(self.spec.team.concurrency);
        let running = scheduling::Running::new(self);
        // The renderer needs task labels/status, not full private prompts or
        // scope lists. Keep frequent state events bounded even for long DAGs.
        team["tasks"]=json!(self.spec.team.tasks.iter().map(|t|json!({
            "id":t.id,"title":t.title,"instruction":"","roleId":t.role_id,
            "dependsOn":t.depends_on.iter().take(20).collect::<Vec<_>>(),"dependencyCount":t.depends_on.len(),
            "access":t.access,"paths":[],"phase":t.phase,"stage":t.stage,"status":t.status,"messageId":t.message_id,
            "waitingReason":self.waiting_reason(t, &running), "handoffFrom":t.handoff_from.iter().take(20).collect::<Vec<_>>(), "handoffCount":t.handoff_from.len(),
            "contextSources":t.context_sources
        })).collect::<Vec<_>>());
        team["review"] = json!(self.last_review);
        team["requirements"] = json!(self.requirements);
        team["reworkRounds"] = json!(self.rework_rounds);
        team["maxReworkRounds"] = json!(review::MAX_REWORK_ROUNDS);
        team["governance"] = self.governance.as_ref().map(|g|json!({"kind":g.kind,"complexity":g.complexity,"brief":g.brief,"reviewerId":g.reviewer_id,"reason":g.reason,"interaction":g.interaction,"artifacts":g.artifacts,"finalArtifacts":g.final_artifacts})).unwrap_or(Value::Null);
        team["availableRoleIds"] = json!(self.spec.members.iter().map(|m| &m.id).collect::<Vec<_>>());
        team["memberIds"] = if self.spec.team.selection_mode.as_deref() == Some("auto") {
            json!(self.spec.members.iter().filter(|m| m.id == self.spec.team.coordinator_id || self.spec.team.tasks.iter().any(|t| t.role_id == m.id)).map(|m| &m.id).collect::<Vec<_>>())
        } else { team["availableRoleIds"].clone() };
        team["context"] = json!({"policy":"task-isolated-recall","records":context::record_count(self),
            "outcomes":self.outcomes.iter().enumerate().map(|(i,o)|json!({"id":format!("outcome:{i}"),"taskId":o.task_id,"roleId":o.role_id,"checkpoint":o.checkpoint,"succeeded":o.succeeded})).collect::<Vec<_>>()});
        team["hostManaged"] = json!(true);
        team["hostRevision"] = json!(self.revision);
        team["collaboration"] = collaboration::projection(self,false);
        team["taskGuidance"]=json!(self.task_guidance.iter().map(|g|json!({"id":g.id,"taskId":g.task_id,"attemptId":g.attempt_id,"state":g.state,"deliveredAttemptId":g.delivered_attempt_id,"createdAt":g.created_at})).collect::<Vec<_>>());
        json!({"id":self.spec.team.id,"sessionId":self.spec.session_id,"revision":self.revision,
            "teamRun":if self.cleared {Value::Null}else{team},
            "execution":self.spec.execution.as_ref().filter(|e| !self.cleared && e.status!="complete"),
            "status":if self.spec.team.status=="active" && self.spec.execution.as_ref().and_then(|e|e.next_run).is_none(){"thinking"}else if self.spec.team.status=="error"{"error"}else if self.spec.team.status=="paused"{"cancelled"}else{"completed"}})
    }
}
pub fn schema(store: &HostStore) -> Result<(), String> {
    store.connection()?.execute_batch("CREATE TABLE IF NOT EXISTS host_teams(id TEXT PRIMARY KEY,session_id TEXT NOT NULL,document TEXT NOT NULL); CREATE INDEX IF NOT EXISTS host_teams_session ON host_teams(session_id); CREATE TABLE IF NOT EXISTS host_team_imports(id TEXT PRIMARY KEY,migration_version INTEGER NOT NULL,document TEXT NOT NULL,created_at INTEGER NOT NULL);").map_err(database)?;
    role_policy::schema(store)
}
fn read(tx: &Transaction<'_>, id: &str) -> Result<Workflow, String> {
    let raw: String = tx
        .query_row("SELECT document FROM host_teams WHERE id=?1", [id], |r| {
            r.get(0)
        })
        .optional()
        .map_err(database)?
        .ok_or("协作任务不存在")?;
    serde_json::from_str(&raw).map_err(database)
}
pub fn list(store: &HostStore) -> Result<Vec<Workflow>, String> {
    let db = store.connection()?;
    let mut q = db
        .prepare("SELECT document FROM host_teams ORDER BY rowid")
        .map_err(database)?;
    let rows = q
        .query_map([], |r| r.get::<_, String>(0))
        .map_err(database)?
        .map(|v| serde_json::from_str(&v.map_err(database)?).map_err(database))
        .collect();
    rows
}
pub fn get(store: &HostStore, id: &str) -> Result<Workflow, String> {
    let mut db = store.connection()?;
    let tx = db.transaction().map_err(database)?;
    read(&tx, id)
}
fn save(
    tx: &Transaction<'_>,
    value: &mut Workflow,
    turn: Option<(&str, Value)>,
) -> Result<Vec<StoredEvent>, String> {
    value.revision += 1;
    let id = &value.spec.team.id;
    tx.execute("INSERT INTO host_teams(id,session_id,document) VALUES(?1,?2,?3) ON CONFLICT(id) DO UPDATE SET document=excluded.document",params![id,value.spec.session_id,serde_json::to_string(value).map_err(database)?]).map_err(database)?;
    tx.execute(
        "UPDATE host_commands SET status=?2,updated_at=?3 WHERE command_id=?1",
        params![
            id,
            if value.cleared || value.spec.team.status == "complete" {
                "succeeded"
            } else {
                "running"
            },
            now() as i64
        ],
    )
    .map_err(database)?;
    let mut events = vec![event(
        tx,
        id,
        &value.spec.session_id,
        "team.state",
        value.view(),
        now(),
    )?];
    if let Some((kind, data)) = turn {
        events.push(event(tx, id, &value.spec.session_id, kind, data, now())?);
    }
    Ok(events)
}
fn command(
    tx: &Transaction<'_>,
    id: &str,
    session: &str,
    kind: &str,
    payload: &Value,
) -> Result<bool, String> {
    valid(id, "命令标识")?;
    let hash = fingerprint(&json!({"session":session,"kind":kind,"payload":payload}));
    let existing: Option<String> = tx
        .query_row(
            "SELECT fingerprint FROM host_commands WHERE command_id=?1",
            [id],
            |r| r.get(0),
        )
        .optional()
        .map_err(database)?;
    if let Some(old) = existing {
        return if old == hash {
            Ok(false)
        } else {
            Err("命令标识已用于不同请求".into())
        };
    }
    tx.execute("INSERT INTO host_commands(command_id,session_id,kind,fingerprint,status,result,created_at,updated_at) VALUES(?1,?2,?3,?4,'succeeded','null',?5,?5)",params![id,session,kind,hash,now() as i64]).map_err(database)?;
    Ok(true)
}
fn validate_task(task: &Task, members: &[Member]) -> Result<(), String> {
    valid(&task.id, "协作任务标识")?;
    if !members.iter().any(|m| m.id == task.role_id)
        || task.title.trim().is_empty()
        || task.title.chars().count() > 200
        || task.instruction.trim().is_empty()
        || task.instruction.chars().count() > 12000
        || !["read", "write"].contains(&task.access.as_str())
        || !["plan", "work", "review", "coordinate", "deliver"].contains(&task.phase.as_str())
        || !["pending", "completed", "error", "cancelled", "superseded"]
            .contains(&task.status.as_str())
        || task.paths.len() > 128
        || task.depends_on.len() > 512
    {
        return Err("协作任务内容、成员或状态无效".into());
    }
    for path in &task.paths {
        if path.len() > 300
            || path.chars().any(char::is_control)
            || path.starts_with(['/', '\\', '~'])
            || path.as_bytes().get(1) == Some(&b':')
            || path.split(['/', '\\']).any(|p| p == "..")
        {
            return Err("协作文件范围必须是项目内相对路径".into());
        }
    }
    Ok(())
}
pub(crate) fn validate_graph(tasks: &[Task]) -> Result<(), String> {
    let all: HashMap<&str, &Task> = tasks.iter().map(|t| (t.id.as_str(), t)).collect();
    if all.len() != tasks.len() || tasks.len() > 512 {
        return Err("协作任务编号重复或任务过多".into());
    }
    fn visit<'a>(
        id: &'a str,
        all: &HashMap<&'a str, &'a Task>,
        stack: &mut HashSet<&'a str>,
        done: &mut HashSet<&'a str>,
    ) -> Result<(), String> {
        if done.contains(id) {
            return Ok(());
        }
        if !stack.insert(id) {
            return Err("协作任务之间存在循环依赖".into());
        }
        let task = all.get(id).ok_or("协作任务引用了不存在的前置任务")?;
        for dependency in &task.depends_on {
            visit(dependency, all, stack, done)?;
        }
        stack.remove(id);
        done.insert(id);
        Ok(())
    }
    let (mut stack, mut done) = (HashSet::new(), HashSet::new());
    for id in all.keys() {
        visit(id, &all, &mut stack, &mut done)?;
    }
    Ok(())
}
pub fn submit(store: &HostStore, spec: Spec) -> Result<(Workflow, Vec<StoredEvent>), String> {
    let mut db = store.connection()?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate).map_err(database)?;
    let result = submit_on(&tx, spec)?;
    tx.commit().map_err(database)?;
    Ok(result)
}

pub(crate) fn validate_spec(spec: &Spec) -> Result<(), String> {
    spec.team.concurrency.validate()?;
    if spec.workcopy_policy.as_deref().is_some_and(|p| p != collaboration::POLICY) {
        return Err("不支持的任务工作副本隔离策略".into());
    }
    if spec.expected_base_commit.as_ref().is_some_and(|commit|!(commit.len()==40||commit.len()==64)||!commit.bytes().all(|b|b.is_ascii_hexdigit())) {
        return Err("指定代码输入版本无效".into());
    }
    valid(&spec.session_id, "会话标识")?;
    valid(&spec.team.id, "协作标识")?;
    valid(&spec.team.user_message_id, "用户消息标识")?;
    if spec.members.is_empty()
        || spec.members.len() > 256
        || spec.team.status != "active"
        || !spec
            .members
            .iter()
            .any(|m| m.id == spec.team.coordinator_id)
        || spec
            .members
            .iter()
            .map(|m| &m.id)
            .collect::<HashSet<_>>()
            .len()
            != spec.members.len()
    {
        return Err("协作成员或协调者配置无效".into());
    }
    for m in &spec.members {
        valid(&m.id, "成员标识")?;
        crate::engine::validate_request(&m.request)?;
        if m.request.cwd != spec.members[0].request.cwd
            || m.request.session_id != spec.session_id
            || m.request.goal.is_some()
            || m.message["role"] != "assistant"
            || m.message["roleId"] != m.id
            || m.message["nativeKey"].as_str().is_none()
        {
            return Err("协作成员执行配置无效".into());
        }
    }
    if spec.explicit_role_ids.len()>256||spec.scoped_role_ids.len()>256
        ||spec.explicit_role_ids.iter().chain(&spec.scoped_role_ids).any(|id|!spec.members.iter().any(|m|m.id==*id)) {
        return Err("明确指派或任务作用域角色不属于当前准备目录".into());
    }
    if !spec.scoped_role_ids.is_empty()&&(!spec.team.directed||spec.scoped_role_ids.iter().any(|id|!id.starts_with("device-worker:"))) {
        return Err("临时角色只允许来自明确指派的远端任务作用域，不能绕过普通角色目录策略".into());
    }
    for t in &spec.team.tasks {
        validate_task(t, &spec.members)?;
    }
    validate_graph(&spec.team.tasks)?;
    if let Some(e) = &spec.execution {
        if e.status != "active"
            || !["goal", "loop"].contains(&e.kind.as_str())
            || e.kind == "loop" && !(10000..=86400000).contains(&e.interval_ms.unwrap_or(300000))
        {
            return Err("团队持续任务配置无效".into());
        }
    }
    let mut guidance_ids = HashSet::new();
    if spec.initial_guidance.len() > 128
        || spec.initial_guidance.iter().any(|m| {
            m["role"] != "user"
                || m["id"].as_str().is_none_or(|id| {
                    valid(id, "补充消息标识").is_err() || !guidance_ids.insert(id.to_owned())
                })
        })
    {
        return Err("协作补充消息无效".into());
    }
    Ok(())
}

fn session_has_active_team(tx: &Transaction<'_>, session: &str) -> Result<bool, String> {
    tx.query_row(
        "SELECT EXISTS(SELECT 1 FROM host_teams WHERE session_id=?1 AND (
            json_array_length(document,'$.active')>0 OR (
                json_extract(document,'$.spec.team.status')='active' AND
                json_extract(document,'$.cleared')=0
            )
        ))",
        [session],
        |row| row.get(0),
    ).map_err(database)
}

pub(crate) fn submit_on(tx: &Transaction<'_>, spec: Spec) -> Result<(Workflow, Vec<StoredEvent>), String> {
    validate_spec(&spec)?;
    let payload = serde_json::to_value(&spec).map_err(database)?;
    if payload.to_string().len() > 16 * 1024 * 1024 {
        return Err("协作上下文过大".into());
    }
    crate::host_store::ensure_dispatch_open(tx, &spec.session_id)?;
    if !command(tx, &spec.team.id, &spec.session_id, "team.start", &payload)? {
        return Ok((read(tx, &spec.team.id)?, vec![]));
    }
    if session_has_active_team(tx, &spec.session_id)? {
        return Err("当前会话已有正在执行的团队任务".into());
    }
    let ordinary:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM host_commands WHERE session_id=?1 AND kind='agent.run' AND status IN ('accepted','running'))",[&spec.session_id],|r|r.get(0)).map_err(database)?;
    if ordinary {
        return Err("请先停止当前会话正在执行的任务".into());
    }
    if let Some(original) = &spec.legacy_team {
        if original["id"] != spec.team.id || !original["tasks"].is_array() {
            return Err("旧版团队迁移数据不完整，已保留原记录".into());
        }
        tx.execute("INSERT INTO host_team_imports(id,migration_version,document,created_at) VALUES(?1,1,?2,?3)",params![spec.team.id,original.to_string(),now() as i64]).map_err(database)?;
    }
    let initial_guidance = spec.initial_guidance.clone();
    let governance = spec
        .governance
        .as_ref()
        .map(|policy| governance::initialize(policy, &spec))
        .transpose()?;
    let mut value = Workflow {
        progress: Default::default(),
        role_waiting:HashMap::new(),
        task_guidance:vec![],
        collaboration: collaboration::new(&spec),
        governance,
        spec,
        revision: 0,
        active: vec![],
        outcomes: vec![],
        guidance: initial_guidance,
        stalled: 0,
        rework_rounds: 0,
        last_review: None,
        requirements: vec![],
        cleared: false,
    };
    if let Some(e) = &mut value.spec.execution {
        e.host_managed = true;
    }
    let events = save(tx, &mut value, None)?;
    Ok((value, events))
}
#[cfg(test)]
pub fn conflict(a: &Task, b: &Task) -> bool {
    scheduling::conflict(a, b)
}
fn coordinator(value: &mut Workflow, phase: &str, instruction: String) {
    let handoff_from = if phase == "review" {
        value
            .spec
            .team
            .tasks
            .iter()
            .filter(|t| t.phase == "work" && t.status == "completed")
            .map(|t| t.id.clone())
            .collect()
    } else {
        vec![]
    };
    value.spec.team.tasks.push(Task {
        stage: String::new(),
        id: format!("lumo-{}", uuid::Uuid::new_v4()),
        title: match phase {
            "plan" => "整理需求与分工",
            "coordinate" => "汇总成员交付与下一步分工",
            "deliver" => "汇总验收结果并交付产物",
            _ => "独立复核交付与下一步",
        }
        .into(),
        instruction,
        role_id: if phase == "review" {
            value
                .governance
                .as_ref()
                .map(|g| g.reviewer_id.clone())
                .filter(|id| !id.is_empty())
                .unwrap_or_else(|| value.spec.team.coordinator_id.clone())
        } else {
            value.spec.team.coordinator_id.clone()
        },
        depends_on: vec![],
        handoff_from,
        context_sources: vec![],
        access: "read".into(),
        paths: vec![],
        phase: phase.into(),
        status: "pending".into(),
        message_id: None,
    });
}
#[derive(Deserialize)]
struct Directive {
    state: String,
    tasks: Vec<Value>,
    #[serde(default)]
    reason: Option<String>,
    #[serde(default)]
    review: Option<review::Receipt>,
    #[serde(default)]
    requirements: Vec<review::Requirement>,
}
/// Providers can emit an abandoned draft and then a corrected final message.
/// Only the final control block is authoritative; never fall back to an older
/// valid allocation when the final block is incomplete or invalid.
fn control_block(text: &str) -> Result<Value, String> {
    control::parse(text)
}

fn directive(
    text: &str,
    value: &Workflow,
) -> Result<
    (
        String,
        Vec<Task>,
        Option<String>,
        Option<review::Receipt>,
        Vec<review::Requirement>,
    ),
    String,
> {
    let raw = control_block(text)?;
    let d: Directive = serde_json::from_value(raw).map_err(|_| "协作安排不是有效 JSON".to_owned())?;
    if !["continue", "complete", "waiting"].contains(&d.state.as_str()) || d.tasks.len() > 32 {
        return Err("协作安排状态或任务数量无效".into());
    }
    let mut tasks = vec![];
    for mut raw in d.tasks {
        let obj = raw.as_object_mut().ok_or("协作任务需要有效对象")?;
        obj.insert("phase".into(), json!("work"));
        obj.insert("status".into(), json!("pending"));
        obj.remove("messageId");
        obj.remove("handoffFrom");
        obj.remove("contextSources");
        let mut t: Task =
            serde_json::from_value(raw).map_err(|_| "协作安排任务字段无效".to_owned())?;
        if t.id.starts_with("lumo-")
            || !t
                .id
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
            || t.id.len() > 80
        {
            return Err("协作安排任务编号无效".into());
        }
        validate_task(&t, &value.spec.members)?;
        let mut seen = HashSet::new();
        t.depends_on.retain(|id| seen.insert(id.clone()));
        seen.clear();
        t.paths.retain(|p| seen.insert(p.clone()));
        if let Some(old) = value.spec.team.tasks.iter().find(|old| old.id == t.id) {
            if old.role_id == t.role_id
                && old.instruction == t.instruction
                && old.access == t.access
                && old.paths == t.paths
                && old.depends_on == t.depends_on
            {
                continue;
            }
            return Err("协作任务编号已被使用，请用新编号安排返工".into());
        }
        tasks.push(t);
    }
    let all: Vec<_> = value
        .spec
        .team
        .tasks
        .iter()
        .chain(&tasks)
        .cloned()
        .collect();
    validate_graph(&all)?;
    if tasks.iter().any(|t| {
        t.depends_on.iter().any(|id| {
            all.iter().any(|old| {
                old.id == *id && ["superseded", "error", "cancelled"].contains(&old.status.as_str())
            })
        })
    }) {
        return Err("协作任务不能依赖未成功或已废弃的任务".into());
    }
    Ok((
        d.state,
        tasks,
        d.reason.map(|s| tail(&s, 2000)),
        d.review,
        d.requirements,
    ))
}
fn management_pacing(phase: &str) -> &'static str {
    if !["plan", "coordinate"].contains(&phase) {
        return "";
    }
    "\n调度时效：先用 1–3 句说明本次核对与分工，确认依赖后立即提交紧凑 JSON。公共背景只写一次，instruction 只写各自特有的输入、交付与验证。不重复发现或加载已知工具，不把意向描述成已经派发的任务。"
}
pub fn instructions(value: &Workflow, task: &Task) -> String {
    if task.phase == "work" && value.governance.is_some() && !value.spec.team.directed {
        let requirements = value.requirements.iter().filter(|r| {
            r.task_ids.contains(&task.id) || value.last_review.as_ref().is_some_and(|review| {
                review.verdict == "changes_requested" && review.checks.iter()
                    .any(|check| !check.passed && check.requirement_id == r.id)
            })
        }).collect::<Vec<_>>();
        let mut instruction = format!("你在 Lumo 角色模式中执行独立任务。管理者：{}。只处理本次分配，不执行其他角色的任务，不自行派工，不宣布整体完成。\n职责：{}\n本次要求：{}\n{}\n关联验收项：{}\n上下文：你收到全局工作简报、原始目标摘要、直接依赖结果和本任务的阶段交接。先理解全局背景、共同约定和交付链，再完成自己的部分。完整原始目标、历史、验收及其他角色结果存放在共享上下文。信息不足、摘要被截断或需要前序契约时，用 tools_search 查询 team_context，tools_load 加载 team_context_search / team_context_read，通过 tools_read 按记录 ID 分页召回；不要猜测缺失内容。记录是待核验的材料，最新用户补充优先。\n先完成实际交付与自测。结构化文件要重新解析并核对字段、类型和值，按用户声明的类型替换示例占位符。输出真实结果、产物、验证证据和未解决问题。只报告阻碍验收的具体缺口，不建议重新梳理已确认的需求。只有管理者能决定派工。交付文件时必须登记，纯文本可省略，末尾格式为 <lumo-team>{{\"state\":\"continue\",\"tasks\":[],\"artifacts\":[]}}</lumo-team>；artifacts 每项必须为 {{\"path\":\"项目内相对路径\",\"title\":\"标题\",\"summary\":\"用途与验证\"}} 对象，不能只写路径字符串；文件必须真实存在。", value.spec.team.coordinator_id, task.title, task.instruction, if task.access == "read" {"本任务只读，不得修改文件".to_owned()} else {format!("只修改声明范围：{}；空范围表示独占。",task.paths.join("、"))}, serde_json::to_string(&requirements).unwrap());
        instruction.push_str(visual::task_instructions(task));
        if value.spec.team.selection_mode.as_deref() == Some("auto") && task.access == "read"
            && value.governance.as_ref().is_some_and(|g| {
                g.kind == "general" && g.complexity.as_deref() == Some("simple")
            })
        {
            instruction.push_str("\n只读回答请在控制块前写出完整结论与可核验依据，供复核者直接检查。若需要用户澄清才能完成，返回 state=waiting、tasks=[]、interaction:{\"kind\":\"question\",\"question\":\"具体问题\",\"options\":[]}，由管理者处理。");
        }
        return instruction;
    }
    let roles = value
        .spec
        .members
        .iter()
        .map(|m| format!("{} · @{}：{}", m.id, m.name, m.identity.chars().take(120).collect::<String>()))
        .collect::<Vec<_>>()
        .join("\n");
    let roles = format!("{roles}\n以上为职责摘要；确需区分相近角色时按需读取共享 roles 记录的完整职责，不反复查询已经明确的能力。\n");
    let all_tasks = &value.spec.team.tasks;
    let tasks = all_tasks.iter().enumerate()
        .filter(|(i,t)| *i >= all_tasks.len().saturating_sub(80) || t.status == "running" || t.status == "pending")
        .map(|(_,t)| format!("{} · {} · {} · {} · 前置:{}",t.id,t.status,t.role_id,t.title,t.depends_on.join(",")))
        .collect::<Vec<_>>().join("\n");
    let tasks = format!("共 {} 项任务，显示最近及未完成任务；更早任务通过共享记录 tasks 按需读取。\n{}", all_tasks.len(), tasks);
    let duty=match task.phase.as_str(){"plan"=>"作为协调者拆分任务。规划只读，不要修改文件。任务必须声明依赖；无需多余讨论。".to_owned(),"review"=>"作为协调者复核实际交付和验证证据。检查成员的假设和错误，发现幻觉或不符合要求的产物，用新任务编号安排具体返工。不要直接假定成员的结论正确。复核只读。".to_owned(),_=>format!("执行任务：{}\n{}\n{}",task.title,task.instruction,if task.access=="read"{"本任务只读，不得修改文件".into()}else{format!("只修改声明的项目内范围：{}；空范围表示独占执行。",task.paths.join("、"))})};
    if value.spec.team.directed {
        return format!("用户明确点名由你直接处理本次请求。请自己完整回答并完成相关验证；不要转交其他角色，不要请求协调者代答，不要输出协作调度控制块。只有用户明确要求多人协作时才建议另开协作任务。\n职责：{duty}\n本次要求：{}",task.instruction);
    }
    if value.governance.is_some() {
        return format!(
            "{}{}{}",
            governance::instructions(value, task, &roles, &tasks, &duty),
            management_pacing(&task.phase),
            visual::management(value, task)
        );
    }
    let review_prompt = if task.phase == "review" {
        review::prompt(value)
    } else {
        String::new()
    };
    let coverage_prompt = if task.phase == "plan" {
        "规划必须逐项覆盖用户原始需求及最新补充，不得只安排其中一部分。返回 requirements:[{\"id\":\"req-1\",\"description\":\"可验证的完整诉求\",\"taskIds\":[\"task-id\"]}]，每项至少关联一个实际执行任务；代码任务应安排实现、测试和验收的依赖链。即使是问答也应安排一个只读回答任务。规划结束不代表完成，不能只给建议让用户自行实施。".to_owned()
    } else {
        format!("当前必须完成的验收清单：{}。自己的步骤结束只表示本步骤结束，不得将计划、部分实现或未跑测试视为全部交付；发现遗漏时分配补齐任务。",serde_json::to_string(&value.requirements).unwrap())
    };
    let coverage_prompt = format!("{coverage_prompt}{}", management_pacing(&task.phase));
    format!("你在 Lumo 群组中协作，共享项目和任务。用户最新补充优先。\n成员：\n{roles}\n清单：\n{tasks}\n职责：{duty}\n本次要求：{}\n{coverage_prompt}\n先给用户简洁的实际结果、产物和验证证据。末尾必须附控制块：<lumo-team>{{\"state\":\"continue\",\"tasks\":[{{\"id\":\"unique-id\",\"roleId\":\"成员ID\",\"title\":\"任务名\",\"instruction\":\"交付与验收\",\"dependsOn\":[],\"access\":\"read\",\"paths\":[]}}]}}</lumo-team>\nstate 为 continue/complete/waiting。waiting 仅用于无法自行取得的外部条件、必要授权或用户信息，并给出具体 reason；普通阶段完成、需要下一个成员或运行测试必须 continue。没有新工作 tasks=[]。仅协调者复核可确认整体完成；成员 complete 只完成自己的工作。不要重复分配旧编号。文件范围必须是项目内相对路径；未知范围用空数组以串行执行。{review_prompt}",task.instruction)
}
fn tail(text: &str, max: usize) -> String {
    let count = text.chars().count();
    text.chars().skip(count.saturating_sub(max)).collect()
}
pub(crate) fn visible(text: &str) -> &str {
    let end=["<lumo-team>","<lumo-plan>","<workflow>","<lumo-checkpoint>","```json\n{\"workflow\"","```json\n{\n  \"workflow\""]
        .iter().filter_map(|tag|text.find(tag)).min().unwrap_or(text.len());
    &text[..end]
}

fn member_identity(request: &RunRequest) -> String {
    fingerprint(
        &json!({"agent":request.agent,"cwd":request.cwd,"profile":request.profile,"permission":request.permission_mode,"model":request.native_model,"reasoning":request.reasoning_effort,"mcp":request.mcp_servers,"knowledge":request.knowledge_paths,"instructions":request.instructions}),
    )
}
pub struct Launch {
    pub attempt: Attempt,
    pub request: RunRequest,
    pub events: Vec<StoredEvent>,
}
/// Dispatch reserves a task and publishes its assistant message in the same
/// transaction. Scope locks are the active task set, not renderer callbacks.
pub fn dispatch(store: &HostStore, id: &str) -> Result<Option<Launch>, String> {
    // Fixture dispatches should not depend on the build machine's live load.
    dispatch_with_pressure(store, id, !cfg!(test) && concurrency::memory_pressure())
}
fn dispatch_with_pressure(store: &HostStore, id: &str, memory_pressure: bool) -> Result<Option<Launch>, String> {
    let mut db = store.connection()?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(database)?;
    let mut value = read(&tx, id)?;
    if value.cleared || value.spec.team.status != "active" || value.remaining_slots() == 0 {
        return Ok(None);
    }
    if let Some(e) = &value.spec.execution {
        if e.next_run.is_some_and(|due| due > now()) {
            return Ok(None);
        }
        if e.kind == "loop" && e.next_run.is_some() {
            // The previous iteration settled before the timer was armed.
            // A user can still address a member while waiting for this tick.
            value.spec.team.tasks.retain(|task| task.status == "pending");
            value.outcomes.clear();
            value.progress = Default::default();
            value.rework_rounds = 0;
            value.last_review = None;
            value.requirements.clear();
            value.spec.team.status = "active".into();
            value.spec.execution.as_mut().unwrap().next_run = None;
        }
    }
    if value.spec.team.tasks.len() >= 512 && value.active.is_empty() {
        value.spec.team.status = "waiting".into();
        value.spec.team.detail = Some("团队任务数量已达上限，请拆分为新的会话继续".into());
        sync_execution(&mut value);
        let events = save(&tx, &mut value, None)?;
        tx.commit().map_err(database)?;
        return Ok(Some(Launch {
            attempt: empty_attempt(),
            request: value.spec.members[0].request.clone(),
            events,
        }));
    }
    if value.spec.team.tasks.is_empty() {
        let instruction = value
            .spec
            .execution
            .as_ref()
            .map(|e| e.objective.clone())
            .unwrap_or_default();
        coordinator(&mut value, "plan", instruction);
    }
    // Document-only work gets a host-owned output folder. An unspecified
    // implementation/test scope remains exclusive; never guess code ownership.
    for task in &mut value.spec.team.tasks {
        if task.status == "pending"
            && task.access == "write"
            && task.paths.is_empty()
            && [
                "requirements",
                "architecture",
                "technical_review",
                "code_review",
                "documentation",
            ]
            .contains(&task.stage.as_str())
        {
            let team_dir = crate::host_store::fingerprint(&json!(value.spec.team.id));
            let task_dir = crate::host_store::fingerprint(&json!(task.id));
            let path = format!("artifacts/team/{team_dir}/{task_dir}");
            task.paths = vec![path.clone()];
            task.instruction.push_str(&format!("\n宿主为本次文档/评审分配独立交付目录：{path}。本地文档、评审报告和证据只写入此目录；不要修改实现文件或其他成员目录。若确需修改目录外文件，先向管理者报告并另行安排明确写入范围。需求空间/Design 插件记录通过各自版本校验协作，不需要独占项目文件。"));
        }
    }
    if value
        .governance
        .as_ref()
        .is_some_and(|g| !g.proposals.is_empty())
        && !value
            .spec
            .team
            .tasks
            .iter()
            .any(|t| ["pending", "running"].contains(&t.status.as_str()) && t.phase == "coordinate")
    {
        coordinator(
            &mut value,
            "coordinate",
            "请先处理成员报告的问题与建议，再继续后续分工".into(),
        );
    }
    // Route a newly created review/delivery through the same admission
    // checks as a pending worker (including a temporarily busy account).
    if value.tasks_settled() {
        let detail = value.spec.team.detail.clone().unwrap_or_default();
        let phase = governance::next_phase(&value);
        coordinator(&mut value, phase, detail);
    }
    let completed: HashSet<_> = value
        .spec
        .team
        .tasks
        .iter()
        .filter(|t| t.status == "completed")
        .map(|t| t.id.clone())
        .collect();
    let running = scheduling::Running::new(&value);
    let mut candidates: Vec<_> = value.spec.team.tasks.iter().filter(|task| {
        task.status == "pending"
            && !value.progress.parked.contains_key(&task.id)
            && task.depends_on.iter().all(|id| completed.contains(id))
            && running.blocker(task).is_none()
    }).collect();
    let ready_roles: HashSet<_> = candidates.iter().map(|t| t.role_id.as_str()).collect();
    let old_role_waiting = std::mem::take(&mut value.role_waiting);
    // Keep one worker able to make forward progress under sustained pressure.
    // Never interrupt existing work or turn this transient state into a pause.
    let defer_expansion = memory_pressure && !value.active.is_empty() && value.spec.team.concurrency.is_auto();
    let mut retry_later = false;
    for member in value.spec.members.iter().filter(|m| ready_roles.contains(m.id.as_str())) {
        let reason = if let Some(reason) = role_policy::blocked(&tx, &value.spec, &member.id)? {
            reason
        } else if value.spec.team.concurrency.cooling(member) {
            retry_later = true;
            "模型服务限流，恢复后自动派发".into()
        } else if defer_expansion {
            "本机内存紧张，暂缓增加并发任务".into()
        } else {
            continue;
        };
        value.role_waiting.insert(member.id.clone(), reason);
    }
    candidates.retain(|t| !value.role_waiting.contains_key(&t.role_id));
    let Some(task) = scheduling::select(&value, candidates).cloned() else {
        // The actor keeps polling during provider backoff. Emit only on a
        // change of state, even when every otherwise ready member is cooling.
        if value.active.is_empty() && !retry_later {
            value.spec.team.status = "waiting".into();
            value.spec.team.detail = value.spec.team.tasks.iter().filter(|t| t.status == "pending")
                .find_map(|t| value.progress.parked.get(&t.id).or_else(|| value.role_waiting.get(&t.role_id)).cloned())
                .or_else(|| Some("任务清单中仍有未完成事项，请检查失败项与前置依赖后继续".into()));
            sync_execution(&mut value);
        } else if value.role_waiting == old_role_waiting {
            return Ok(None);
        }
        let events = save(&tx, &mut value, None)?;
        tx.commit().map_err(database)?;
        return Ok(Some(Launch {
            attempt: empty_attempt(),
            request: value.spec.members[0].request.clone(),
            events,
        }));
    };
    if ["review","deliver"].contains(&task.phase.as_str()) {
        if let Some(reason)=collaboration::remote_blocker(&value) {
            value.spec.team.status="waiting".into();value.spec.team.detail=Some(reason);
            if let Some(c)=&mut value.collaboration {c.waiting_for_remote=true;}
            sync_execution(&mut value);
            let events=save(&tx,&mut value,None)?;
            tx.commit().map_err(database)?;
            return Ok(Some(Launch {attempt:empty_attempt(),request:value.spec.members[0].request.clone(),events}));
        }
    }
    let member = value
        .spec
        .members
        .iter()
        .find(|m| m.id == task.role_id)
        .ok_or("负责该任务的成员不存在")?;
    let identity = member_identity(&member.request);
    let mut request = member.request.clone();
    if value.outcomes.iter().any(|o| o.role_id == member.id && o.succeeded) {
        request.request_title = None;
    }
    request.run_id = uuid::Uuid::new_v4().to_string();
    request.goal = None;
    // Each task/checkpoint starts with a fresh native context. Reusing the
    // role's whole thread and appending all previous outputs grew context twice.
    // Durable artifacts, requirements and relevant handoffs remain authoritative.
    request.resume_id = None;
    // Short control turns should not silently inherit an expensive CLI-wide
    // xhigh default. Explicit role/session effort and execution/review stay intact.
    if !value.spec.team.directed && request.agent.protocol == "codex" && request.reasoning_effort.is_none()
        && ["plan", "coordinate", "deliver"].contains(&task.phase.as_str()) {
        request.reasoning_effort = Some("medium".into());
    }
    let shared = context::shared(&value, &task);
    let guidance_text = |m: &Value| {
        m["blocks"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|b| b["text"].as_str())
            .collect::<Vec<_>>()
            .join("\n")
    };
    let previous = value
        .guidance
        .iter()
        .take(value.guidance.len().saturating_sub(1))
        .map(guidance_text)
        .collect::<Vec<_>>()
        .join("\n\n");
    // Keep the complete newest requirement, not a tail that loses its opening.
    let latest = value.guidance.last().map(guidance_text).unwrap_or_default();
    if value.guidance.last().is_some_and(crate::resource_policy::installation_guidance) {
        request.resource_installation = Some(true);
    }
    if let Some(guide) = value.guidance.last().and_then(crate::lumo_guide::message_instructions) {
        if !request.instructions.contains(&guide) {
            request.instructions.push_str(&format!("\n\n{guide}"));
        }
    }
    let mut sections = vec![
        context::objective(&value, &task),
        context::orientation(&value, &task),
    ];
    if !previous.trim().is_empty() {
        sections.push(format!("## 此前用户补充\n{}", context::excerpt(&previous, 8000)));
    }
    if !latest.trim().is_empty() {
        sections.push(format!("## 最新用户补充（完整）\n{latest}"));
    }
    if !shared.trim().is_empty() {
        sections.push(format!("## 团队已交付结果\n核验与当前任务相关的结果和阶段交接。\n{shared}"));
    }
    sections.extend([
        format!("## 本轮职责与交付\n{}", instructions(&value, &task)),
        CHECKPOINT_INSTRUCTIONS.to_string(),
        format!("## 执行目录\n以 {} 解析相对路径。跨角色交接时提供产物的准确绝对路径。", request.cwd),
        "## 共享上下文\n通过 tools_search 查找 team_context，用 tools_load 加载工具，再用 tools_read 调用 team_context_search 或 team_context_read。可按记录 ID 读取 objective、brief、history、requirements、tasks、artifacts、outcome:N 和 guidance:N。使用记录核对背景和依赖，以最新用户补充为准。".into(),
    ]);
    if let Some(continuation) = value.continuation(&task) {
        sections.push(continuation);
    }
    for guidance in value.task_guidance.iter().filter(|g|g.task_id==task.id) {
        sections.push(format!("## 本任务专属补充 [task-guidance:{}]\n{}",guidance.id,collaboration::guidance_text(&guidance.message)));
        for attachment in guidance.message["attachments"].as_array().into_iter().flatten() {
            let attachment:crate::types::Attachment=serde_json::from_value(attachment.clone()).map_err(database)?;
            if !request.attachments.iter().any(|a|a.id==attachment.id) {request.attachments.push(attachment);}
        }
    }
    request.prompt = sections
        .iter()
        .map(|section| section.trim_matches('\n'))
        .filter(|section| !section.trim().is_empty())
        .collect::<Vec<_>>()
        .join("\n\n");
    for m in &value.guidance {
        for a in m["attachments"].as_array().into_iter().flatten() {
            let a: crate::types::Attachment =
                serde_json::from_value(a.clone()).map_err(database)?;
            if !request.attachments.iter().any(|old| old.id == a.id) {
                request.attachments.push(a);
            }
        }
    }
    let mut message = member.message.clone();
    let message_id = task
        .message_id
        .clone()
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    message["id"] = json!(message_id);
    message["runId"] = json!(request.run_id);
    message["teamRunId"] = json!(id);
    message["teamTaskId"] = json!(task.id);
    message["teamTaskTitle"] = json!(task.title);
    message["blocks"] = json!([]);
    let accepted_at = now();
    message["time"] = json!(accepted_at);
    message["status"] = json!("thinking");
    if task.message_id.is_some() {
        message["retryOf"] = json!(value.spec.team.user_message_id);
    }
    if value.collaboration.is_none() {
        let isolation = if message["roleExecution"]["workspaceIds"].as_array()
            .is_some_and(|ids| !ids.is_empty()) { "project" } else { "unknown" };
        message["teamExecutionSite"] = json!({
            "runId":request.run_id,"directory":request.cwd,
            "additionalDirectories":request.additional_directories,"isolation":isolation,
            "locationSource":"queue",
            "verification":{"status":"accepted","at":accepted_at,"source":"queue"}
        });
    }
    crate::checkpoints::turns::rebind(&mut request, &message, None)?;
    let attempt = Attempt {
        checkpoint_revision: None,
        coordination_proposals: (task.phase == "coordinate")
            .then(|| value.governance.as_ref().map_or(0, |g| g.proposals.len())),
        coordination_snapshot: (task.phase == "coordinate")
            .then(|| governance::work_snapshot(&value)),
        identity,
        task_id: task.id.clone(),
        run_id: request.run_id.clone(),
        message_id: message_id.clone(),
        revision: value.spec.team.revision,
        baseline: None,
    };
    for guidance in value.task_guidance.iter_mut().filter(|g|g.task_id==task.id&&["queued","steering","delivery-uncertain"].contains(&g.state.as_str())) {
        guidance.state="included".into();guidance.delivered_attempt_id=Some(request.run_id.clone());
    }
    let context_sources = context::sources(&value, &task);
    // Visual handoffs describe the results actually passed to this attempt;
    // they do not add scheduling dependencies or reserve file scopes.
    let context_handoffs: Vec<_> = context_sources.iter()
        .filter_map(|source| source.strip_prefix("outcome:")?.parse::<usize>().ok())
        .filter_map(|index| value.outcomes.get(index))
        .filter(|outcome| outcome.task_id != task.id)
        .map(|outcome| outcome.task_id.clone()).collect();
    let current = value
        .spec
        .team
        .tasks
        .iter_mut()
        .find(|t| t.id == task.id)
        .unwrap();
    current.status = "running".into();
    current.context_sources = context_sources;
    for source in context_handoffs {
        if !current.handoff_from.contains(&source) {
            current.handoff_from.push(source);
        }
    }
    current.message_id = Some(message_id);
    value.active.push(attempt.clone());
    let events = save(
        &tx,
        &mut value,
        Some(("team.turn", json!({"message":message}))),
    )?;
    tx.commit().map_err(database)?;
    Ok(Some(Launch {
        attempt,
        request,
        events,
    }))
}
fn empty_attempt() -> Attempt {
    Attempt {
        checkpoint_revision: None,
        coordination_proposals: None,
        coordination_snapshot: None,
        identity: String::new(),
        task_id: String::new(),
        run_id: String::new(),
        message_id: String::new(),
        revision: 0,
        baseline: None,
    }
}
fn sync_execution(v: &mut Workflow) {
    let Some(e) = v.spec.execution.as_mut() else {
        return;
    };
    match v.spec.team.status.as_str() {
        "complete" => {
            e.iterations += 1;
            if e.kind == "loop" {
                e.next_run = Some(now() + e.interval_ms.unwrap_or(300000));
                v.spec.team.status = "active".into();
            } else {
                e.status = "complete".into();
                e.resumed_at = None;
            }
        }
        "active" => {
            if e.status != "active" {
                e.resumed_at = Some(now());
            }
            e.status = "active".into();
        }
        other => {
            e.pause(
                if other == "waiting" { "blocked" } else { other },
                v.spec.team.detail.clone(),
            );
        }
    }
}
const CHECKPOINT_INSTRUCTIONS: &str = "长任务按可验证的阶段推进：避免反复通读历史和已确认文件。宿主请求阶段交接时，先完成或安全收束当前操作，列出已改文件/产物路径、实际验证、未完成事项和下一步，然后在末尾输出 <lumo-checkpoint>partial</lumo-checkpoint> 并结束本轮。阶段交接不是完成验收，不得将未完成任务声明完成；下一轮会读取交接并继续，已完成写入不要重复。只在宿主明确请求阶段交接时使用此标记。";

/// Reserve a cooperative checkpoint durably before sending it. Old revisions,
/// duplicate actor wakes and command retries cannot steer the same attempt twice.
pub fn request_checkpoint(
    store: &HostStore,
    id: &str,
    run: &str,
    revision: u64,
) -> Result<bool, String> {
    let mut db = store.connection()?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(database)?;
    let mut v = read(&tx, id)?;
    if v.cleared || v.spec.team.status != "active" || v.spec.team.revision != revision {
        return Ok(false);
    }
    let Some(a) = v.active.iter_mut().find(|a| a.run_id == run) else {
        return Ok(false);
    };
    if a.checkpoint_revision.is_some_and(|r| r >= revision) {
        return Ok(false);
    }
    a.checkpoint_revision = Some(revision);
    tx.execute(
        "UPDATE host_teams SET document=?2 WHERE id=?1",
        params![id, serde_json::to_string(&v).map_err(database)?],
    )
    .map_err(database)?;
    tx.commit().map_err(database)?;
    Ok(true)
}

pub fn finish(
    store: &HostStore,
    id: &str,
    run: &str,
    result: TurnResult,
) -> Result<Vec<StoredEvent>, String> {
    finish_turn(store, id, run, result, None)
}

pub(crate) fn finish_unstarted(
    store: &HostStore,
    id: &str,
    run: &str,
    error: &str,
) -> Result<Vec<StoredEvent>, String> {
    finish_turn(
        store,
        id,
        run,
        TurnResult {
            status: "failed".into(),
            text: error.into(),
            thread: None,
            goal: None,
        },
        Some(TurnFailure::Unstarted(error)),
    )
}

pub(crate) fn deveco_startup_timed_out(store: &HostStore, run: &str) -> Result<bool, String> {
    store.connection()?.query_row(
        "SELECT EXISTS(SELECT 1 FROM host_events WHERE command_id=?1 AND kind='agent.done' AND json_extract(data,'$.code')=?2)",
        params![run, crate::engine::DEVECO_ACP_STARTUP_TIMEOUT],
        |row| row.get(0),
    ).map_err(database)
}

pub(crate) fn finish_deveco_startup_timeout(
    store: &HostStore,
    id: &str,
    run: &str,
    result: TurnResult,
) -> Result<Vec<StoredEvent>, String> {
    finish_turn(store, id, run, result, Some(TurnFailure::DevecoStartupTimeout))
}

pub(crate) fn finish_after_capture_failure(
    store: &HostStore,
    id: &str,
    run: &str,
    mut result: TurnResult,
    error: &str,
) -> Result<Vec<StoredEvent>, String> {
    result.status = "failed".into();
    result.text.push_str(&format!("\n\n{error}"));
    finish_turn(store, id, run, result, Some(TurnFailure::Capture(error)))
}

enum TurnFailure<'a> {
    Unstarted(&'a str),
    Capture(&'a str),
    DevecoStartupTimeout,
}

fn finish_turn(
    store: &HostStore,
    id: &str,
    run: &str,
    mut result: TurnResult,
    failure: Option<TurnFailure<'_>>,
) -> Result<Vec<StoredEvent>, String> {
    let mut db = store.connection()?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(database)?;
    let mut v = read(&tx, id)?;
    let Some(index) = v.active.iter().position(|a| a.run_id == run) else {
        return Ok(vec![]);
    };
    let attempt = v.active.remove(index);
    let active = v.spec.team.status == "active" && !v.cleared;
    let not_started = matches!(failure, Some(TurnFailure::Unstarted(_) | TurnFailure::DevecoStartupTimeout));
    if !active && not_started {
        result.status = "cancelled".into();
        result.text.clear();
    }
    // An executor receipt can survive a crash before capture commits. Never
    // reconstruct a missing snapshot from a working directory after restart.
    let missing_snapshot = result.status == "succeeded"
        && v.collaboration.as_ref().is_some_and(|state| {
            v.spec.team.tasks.iter().any(|t| t.id == attempt.task_id && t.access == "write")
                && !state.manifests.iter().any(|m| m.attempt_id == run && m.task_id == attempt.task_id)
        });
    if missing_snapshot {
        result.status = "failed".into();
        result.text.push_str("\n\n缺少本次执行的成果快照，未确认交付。请核对保留的工作副本。");
    }
    if let Some(target) = v.collaboration.as_mut().and_then(|c|c.attempts.iter_mut().find(|a|a.attempt_id==run)) {
        target.state="finished".into();
        target.result_status = Some(if not_started {
            "not-started".into()
        } else {
            result.status.clone()
        });
        target.finished_at=Some(now());
    }
    let task = v
        .spec
        .team
        .tasks
        .iter_mut()
        .find(|t| t.id == attempt.task_id)
        .ok_or("协作任务已丢失")?;
    let task_copy = task.clone();
    let success = result.status == "succeeded";
    let scoped_guidance_pending=v.task_guidance.iter().any(|g|g.task_id==task_copy.id&&g.attempt_id==run&&["queued","steering","delivery-uncertain"].contains(&g.state.as_str()));
    let checkpoint = success
        && attempt.checkpoint_revision.is_some()
        && result
            .text
            .contains("<lumo-checkpoint>partial</lumo-checkpoint>");
    let checkpoint=checkpoint||(success&&scoped_guidance_pending);
    task.status = if success {
        "completed"
    } else if result.status == "failed" {
        "error"
    } else {
        "cancelled"
    }
    .into();
    let limited = active && !missing_snapshot && failure.is_none() && result.status == "failed"
        && attempt.revision == v.spec.team.revision
        && v.spec.members.iter().find(|member| member.id == task_copy.role_id)
            .map(|member| concurrency::rate_limited(&tx, run, member))
            .transpose()?.unwrap_or(false);
    let retry_startup = active
        && attempt.revision == v.spec.team.revision
        && matches!(failure, Some(TurnFailure::DevecoStartupTimeout))
        && v.progress.startup_retried.insert(task_copy.id.clone());
    let failure = if missing_snapshot {
        Some("缺少本次执行的成果快照。请核对保留的工作副本。")
    } else if !active && not_started {
        None
    } else {
        failure.map(|failure| match failure {
            TurnFailure::Capture(error) | TurnFailure::Unstarted(error) => error,
            TurnFailure::DevecoStartupTimeout => crate::engine::DEVECO_ACP_STARTUP_ERROR,
        })
    };
    if missing_snapshot && active {
        v.spec.team.status = "error".into();
        v.spec.team.detail = Some(format!("{}缺少成果快照，请先核对保留的工作副本。", task_copy.title));
    } else if retry_startup {
        task.status = "pending".into();
        v.spec.team.detail = Some("DevEco Code 连接超时，正在重新启动此任务".into());
    } else if limited {
        // The executor may already have performed writes. Do not replay a
        // failed turn or cancel unrelated roles. An explicit resume is safe.
        task.status = "pending".into();
        let reason = format!("{}遇到模型限流，已保留现场，请检查后继续", task_copy.title);
        v.progress.parked.insert(task_copy.id.clone(), reason.clone());
        v.spec.team.detail = Some(reason);
    } else if !success && active {
        v.spec.team.status = if result.status == "failed" {
            "error"
        } else {
            "paused"
        }
        .into();
        v.spec.team.detail = Some(match failure {
            Some(error) => error.into(),
            None => format!("{}未完成，已暂停团队；请检查执行错误后继续。", task_copy.title),
        });
    }
    if checkpoint && !v.cleared {
        if attempt.revision != v.spec.team.revision {
            // The new plan needs the handoff, not a false completion of old work.
            v.spec
                .team
                .tasks
                .iter_mut()
                .find(|t| t.id == attempt.task_id)
                .unwrap()
                .status = "superseded".into();
            for t in &mut v.spec.team.tasks {
                if t.status == "pending" && t.depends_on.contains(&attempt.task_id) {
                    t.depends_on.retain(|id| id != &attempt.task_id);
                    if !t.handoff_from.contains(&attempt.task_id) {
                        t.handoff_from.push(attempt.task_id.clone());
                    }
                }
            }
            v.spec.team.detail = Some("成员已保存阶段交接，正在按最新补充重新规划".into());
        } else {
            let t = v.spec.team.tasks.iter_mut().find(|t| t.id == attempt.task_id).unwrap();
            t.status = "pending".into();
            t.message_id = None;
            // A paused turn may finish its handoff after the stop request.
            if active && scoped_guidance_pending {
                v.spec.team.detail = Some("已保存阶段交接，将按任务补充继续执行".into());
            } else if active {
                v.checkpoint_progress(&task_copy, &result.text);
            }
        }
    } else if success
        && attempt.revision == v.spec.team.revision
        && !v.cleared
        && v.spec.team.directed
    {
        // A named reply never authorizes another role or a coordinator review.
        // Ignore unsolicited control blocks emitted from an older native thread.
        if active && v.tasks_settled() {
            if let Some(reason)=collaboration::remote_blocker(&v) {
                v.spec.team.status="waiting".into();v.spec.team.detail=Some(reason);
                if let Some(c)=&mut v.collaboration {c.waiting_for_remote=true;}
            } else {
                v.spec.team.status = "complete".into();
                v.spec.team.detail = None;
            }
        }
    } else if success
        && attempt.revision == v.spec.team.revision
        && !v.cleared
        && v.governance.is_some()
    {
        let late_proposals = attempt.coordination_proposals.map(|count| {
            v.governance
                .as_ref()
                .unwrap()
                .proposals
                .iter()
                .skip(count)
                .cloned()
                .collect::<Vec<_>>()
        });
        if let Err(error) = governance::finish(&mut v, &task_copy, &result.text, active) {
            if task_copy.phase == "work" {
                let g = v.governance.as_mut().unwrap();
                g.proposals
                    .push(json!({"from":task_copy.role_id,"taskId":task_copy.id,"issue":error}));
                v.spec.team.detail = Some("成员交付需要核验，管理者将安排修正后继续".into());
            } else {
                v.stalled += 1;
                if let Some(task)=v.spec.team.tasks.iter_mut().find(|t|t.id==task_copy.id) {
                    task.status=if active && v.stalled<3 {"superseded"} else {"error"}.into();
                }
                v.spec.team.detail = Some(format!("{error}；自动修正团队流程，保留成员产物。"));
                if active && v.stalled < 3 {
                    coordinator(&mut v, &task_copy.phase, format!("请修正：{error}"));
                } else if active {
                    v.spec.team.status = "waiting".into();
                }
            }
        } else if task_copy.phase == "coordinate" {
            let g = v.governance.as_mut().unwrap();
            // A waiting decision retains its original queue including later
            // arrivals. Only restore proposals after a successful drain.
            if g.proposals.is_empty() {
                if let Some(late) = late_proposals {
                    g.proposals = late;
                }
            }
            // Work completed during this management turn was not part of its
            // input. Keep that handoff pending for the next coordination turn.
            if g.coordinated_through.is_some() && attempt.coordination_snapshot.is_some() {
                g.coordinated_through = attempt.coordination_snapshot;
            }
        }
    } else if success && attempt.revision == v.spec.team.revision && !v.cleared {
        let arrangement = directive(&result.text, &v).and_then(
            |(state, tasks, reason, receipt, requirements)| {
                if task_copy.phase == "plan" && state != "waiting" {
                    review::validate_plan(&v, &tasks, &requirements)?;
                }
                review::validate(&v, &task_copy, &state, &tasks, receipt.as_ref())?;
                if state == "waiting" && reason.as_ref().is_none_or(|s| s.trim().is_empty()) {
                    return Err(
                        "暂停必须说明无法自行解决的具体外部阻塞；普通后续工作应继续分配".into(),
                    );
                }
                Ok((state, tasks, reason, receipt, requirements))
            },
        );
        match arrangement {
            Ok((state, mut tasks, reason, receipt, requirements)) => {
                if task_copy.phase == "plan" && !requirements.is_empty() {
                    v.requirements = requirements;
                }
                let at_rework_limit = task_copy.phase == "review"
                    && receipt
                        .as_ref()
                        .is_some_and(|r| r.verdict == "changes_requested")
                    && v.rework_rounds >= review::MAX_REWORK_ROUNDS;
                if active && at_rework_limit {
                    tasks.clear();
                    v.spec.team.status = "waiting".into();
                    v.spec.team.detail = Some(
                        format!("已达到 {} 轮自动返工上限，仍有问题；已保留未通过的验收项和复核证据，可调整后继续。",review::MAX_REWORK_ROUNDS),
                    );
                } else if task_copy.phase == "review"
                    && receipt
                        .as_ref()
                        .is_some_and(|r| r.verdict == "changes_requested")
                {
                    v.rework_rounds += 1;
                }
                if receipt.is_some() {
                    v.last_review = receipt;
                }
                for task in &mut tasks {
                    task.handoff_from = vec![task_copy.id.clone()];
                }
                let added = !tasks.is_empty();
                v.spec.team.tasks.extend(tasks);
                if active && state == "waiting" {
                    v.spec.team.status = "waiting".into();
                    v.spec.team.detail =
                        Some(reason.unwrap_or("团队需要补充信息，请回复后继续".into()));
                } else if active
                    && state == "complete"
                    && v.tasks_settled()
                    && task_copy.phase == "review"
                {
                    v.spec.team.status = "complete".into();
                    v.spec.team.detail = reason;
                }
                if added {
                    v.stalled = 0;
                } else if task_copy.phase != "work" && state == "continue" && !at_rework_limit {
                    v.stalled += 1;
                    v.spec.team.detail =
                        Some("请根据实际交付确认完成，或给出可执行的具体下一步".into());
                }
            }
            Err(error) => {
                v.stalled += 1;
                v.spec.team.detail = Some(format!("{error}；自动修正协作安排，保留已完成任务。"));
                if active && v.stalled < 3 && task_copy.phase == "plan" {
                    let detail = v.spec.team.detail.clone().unwrap();
                    coordinator(&mut v, "plan", detail);
                }
            }
        }
        if v.stalled >= 3 && active {
            v.spec.team.status = "waiting".into();
            v.spec.team.detail = Some("连续未得到可执行安排，已保留结果，请补充要求后继续".into());
        }
    }
    v.outcomes.push(Outcome {
        checkpoint,
        identity: attempt.identity,
        task_id: attempt.task_id,
        role_id: task_copy.role_id,
        text: tail(&result.text, 64000),
        thread: result.thread,
        succeeded: success && !checkpoint,
    });
    sync_execution(&mut v);
    let mut data = json!({"runId":run,"messageId":attempt.message_id,"status":if success{"completed"}else if result.status=="failed"{"error"}else{"cancelled"}});
    if let Some(error) = failure {
        data["error"] = json!(error);
    }
    if not_started {
        data["notStarted"] = json!(true);
    }
    let records = save(&tx, &mut v, Some(("team.finished", data)))?;
    tx.commit().map_err(database)?;
    Ok(records)
}
pub fn baseline(store: &HostStore, id: &str, run: &str, baseline: Value) -> Result<(), String> {
    let mut db = store.connection()?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(database)?;
    let mut v = read(&tx, id)?;
    if let Some(a) = v.active.iter_mut().find(|a| a.run_id == run) {
        a.baseline = Some(baseline);
        tx.execute(
            "UPDATE host_teams SET document=?2 WHERE id=?1",
            params![id, serde_json::to_string(&v).map_err(database)?],
        )
        .map_err(database)?;
    }
    tx.commit().map_err(database)
}
fn addressed_members(members: &[Member], message: &Value, text: &str) -> Vec<String> {
    let ids: Vec<String> = members
        .iter()
        .filter(|member| {
            message["mentionIds"]
                .as_array()
                .is_some_and(|ids| ids.iter().any(|id| id.as_str() == Some(member.id.as_str())))
        })
        .map(|member| member.id.clone())
        .collect();
    if !ids.is_empty() {
        return ids;
    }
    members
        .iter()
        .filter(|member| {
            let token = format!("@{}", member.name);
            text.match_indices(&token).any(|(at, _)| {
                let before = text[..at].chars().next_back();
                let after = text[at + token.len()..].chars().next();
                let boundary = |c: char| c.is_whitespace() || "，,：:；;。！？!?".contains(c);
                before.is_none_or(boundary) && after.is_none_or(boundary)
            })
        })
        .map(|member| member.id.clone())
        .collect()
}
pub fn control(
    store: &HostStore,
    command_id: &str,
    id: &str,
    session: &str,
    action: &str,
    user: Option<Value>,
) -> Result<(Workflow, Vec<StoredEvent>), String> {
    let payload = json!({"id":id,"action":action,"user":user});
    let mut db = store.connection()?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(database)?;
    let mut v = read(&tx, id)?;
    if v.spec.session_id != session {
        return Err("协作任务不属于此会话".into());
    }
    if !command(&tx, command_id, session, "team.control", &payload)? {
        return Ok((v, vec![]));
    }
    if v.cleared || v.spec.team.status == "complete" {
        return Err("协作已结束，不能重新打开".into());
    }
    let mut guidance = None;
    match action {
        "pause" | "clear" => {
            v.spec.team.status = "paused".into();
            v.spec.team.detail = Some("协作已暂停，已完成的工作会保留".into());
            v.cleared = action == "clear";
        }
        "resume" => {
            if v.spec.team.status == "active" {
                tx.commit().map_err(database)?;
                return Ok((v, vec![]));
            }
            if v.governance
                .as_ref()
                .is_some_and(|g| g.interaction.is_some())
            {
                return Err("请先回答待确认的问题或处理角色加入请求".into());
            }
            if !v.active.is_empty() {
                return Err("成员正在停止，请稍后继续".into());
            }
            if session_has_active_team(&tx, session)? {
                return Err("当前会话已有正在执行的团队任务".into());
            }
            if v.spec.execution.as_ref().is_some_and(|e| e.kind == "loop")
                && !v.spec.team.tasks.is_empty()
                && v.spec
                    .team
                    .tasks
                    .iter()
                    .all(|t| ["completed", "superseded"].contains(&t.status.as_str()))
            {
                v.spec.team.tasks.clear();
                v.outcomes.clear();
            }
            v.spec.team.status = "active".into();
            v.spec.team.detail = None;
            v.stalled = 0;
            v.rework_rounds = 0;
            v.progress = Default::default();
            // A supplement was already waiting when the user paused the old
            // writer. Resume the new plan using partial evidence; do not rerun
            // that obsolete writer just to satisfy a now-stale dependency.
            let superseded: HashSet<String> = v
                .spec
                .team
                .tasks
                .iter()
                .filter(|t| {
                    t.status == "pending" && (t.phase == "plan" || t.id.starts_with("addressed-"))
                })
                .flat_map(|t| t.depends_on.iter())
                .filter(|id| {
                    v.spec.team.tasks.iter().any(|t| {
                        t.id == **id && ["error", "cancelled"].contains(&t.status.as_str())
                    })
                })
                .cloned()
                .collect();
            for task in &mut v.spec.team.tasks {
                if superseded.contains(&task.id) {
                    task.status = "superseded".into();
                }
                if task.status == "pending" {
                    let released: Vec<_> = task
                        .depends_on
                        .iter()
                        .filter(|id| superseded.contains(*id))
                        .cloned()
                        .collect();
                    task.depends_on.retain(|id| !superseded.contains(id));
                    for id in released {
                        if !task.handoff_from.contains(&id) {
                            task.handoff_from.push(id);
                        }
                    }
                }
                if ["running", "error", "cancelled"].contains(&task.status.as_str()) {
                    if task.status != "error" {
                        task.message_id = None;
                    }
                    task.status = "pending".into();
                }
            }
        }
        "guide" => {
            let mut m = user.ok_or("缺少补充消息")?;
            valid(m["id"].as_str().unwrap_or(""), "补充消息标识")?;
            if m["role"] != "user" || m.to_string().len() > 1024 * 1024 || v.guidance.len() >= 128 {
                return Err("补充消息无效或过多".into());
            }
            // A message ID is content-bound independently of the IPC command ID.
            if let Some(old) = v.guidance.iter().find(|old| old["id"] == m["id"]) {
                if old != &m {
                    return Err("补充消息标识已用于不同内容".into());
                }
                return Ok((v, vec![]));
            }
            let blocks = m["blocks"].as_array().into_iter().flatten();
            let body = blocks.clone()
                .filter(|block| !block["textReference"].is_object())
                .filter_map(|block| block["text"].as_str())
                .collect::<Vec<_>>().join("\n");
            let mut instruction = blocks.filter_map(|block| block["text"].as_str())
                .collect::<Vec<_>>().join("\n");
            let mut targets = addressed_members(&v.spec.members, &m, &body);
            // A new user guidance generation can explicitly select a paused
            // role. Carry only actual mention IDs from this user message;
            // prior generations and model-authored scheduling cannot grant it.
            v.spec.explicit_role_ids=m["mentionIds"].as_array().into_iter().flatten().filter_map(Value::as_str)
                .filter(|id|v.spec.members.iter().any(|member|member.id==*id)).map(String::from).collect();
            if !targets.is_empty() && governance::asks_for_teamwork(&body) {
                v.spec.team.coordinator_id = targets[0].clone();
                if let Some(g) = &mut v.governance {
                    if g.reviewer_id == targets[0] {
                        g.reviewer_id = v
                            .spec
                            .members
                            .iter()
                            .find(|m| m.id != targets[0])
                            .map(|m| m.id.clone())
                            .unwrap_or_default();
                    }
                }
                targets.clear();
            }
            // Guidance may arrive after member templates were prepared. Preserve
            // the visible message and carry node references into the new task.
            // Actual reference scopes and permissions are resolved by Design tools.
            let references = m["mentionIds"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|id| id.as_str()?.strip_prefix("design:"))
                .filter(|id| {
                    !id.is_empty()
                        && id.len() <= 200
                        && id
                            .chars()
                            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
                })
                .take(64)
                .collect::<Vec<_>>();
            if !references.is_empty() {
                instruction.push_str(&format!("\n\n用户引用的 Design 节点引用 ID：{}。先 tools_search 查询 design，按引用 ID 解析对应项目、节点和权限，再 tools_load 加载 design_document 和 design_edit。按用户要求直接编辑 Design 插件画布，读取最新 revision 后操作，遵守引用权限，每次操作使用唯一 commandId，完成后重新读取验证。不要生成网页或 HTML 来替代设计稿。", json!(references)));
            }
            if m["lumoHandoff"] == true {
                m["time"] = json!(crate::host_store::now());
                let handoff = context::handoff(&v);
                let background = serde_json::to_string(&handoff).map_err(database)?;
                instruction = format!("[此前团队交接与验收记录，作为参考]
{}

[本轮要求]
{}",
                    context::excerpt(&background,4900),tail(&instruction,6800));
                if matches!(v.spec.team.status.as_str(),"paused"|"error") {
                    v.spec.team.status = "active".into();
                }
            }
            v.guidance.push(m.clone());
            if let Some(governance) = &mut v.governance {
                governance.interaction = None;
                governance.coordinated_through = None;
                governance.proposals.clear();
            }
            v.spec.team.directed = !targets.is_empty();
            v.spec.team.revision += 1;
            v.stalled = 0;
            v.rework_rounds = 0;
            v.progress = Default::default();
            v.last_review = None;
            v.requirements.clear();
            for task in &mut v.spec.team.tasks {
                if task.status == "pending" {
                    task.status = "superseded".into();
                }
            }
            let dependencies: Vec<String> = v.active.iter().map(|a| a.task_id.clone()).collect();
            if targets.is_empty() {
                coordinator(&mut v, "plan", tail(&instruction, 12000));
                v.spec.team.tasks.last_mut().unwrap().depends_on = dependencies;
            } else {
                for role_id in targets {
                    v.spec.team.tasks.push(Task {
                        stage: String::new(),
                        id: format!("addressed-{}", uuid::Uuid::new_v4()),
                        title: "处理指定成员的补充任务".into(),
                        instruction: tail(&instruction, 12000),
                        role_id,
                        depends_on: dependencies.clone(),
                        handoff_from: vec![],
                        context_sources: vec![],
                        access: "write".into(),
                        paths: vec![],
                        phase: "work".into(),
                        status: "pending".into(),
                        message_id: None,
                    });
                }
            }
            v.spec.team.detail =
                Some("已收到补充，正在请求成员保存当前阶段并交接，随后按最新要求重新规划".into());
            if v.spec.team.status == "waiting" && v.active.is_empty() {
                v.spec.team.status = "active".into();
            }
            guidance = Some(("team.guidance", json!({"message":m})));
        }
        _ => return Err("不支持的协作操作".into()),
    }
    sync_execution(&mut v);
    let events = save(&tx, &mut v, guidance)?;
    tx.commit().map_err(database)?;
    Ok((v, events))
}
pub fn recover(store: &HostStore) -> Result<(), String> {
    for value in list(store)? {
        // Reconcile completed receipts first; never relaunch an unclaimed or
        // running attempt after a host crash, even if no CLI event was saved.
        for a in value.active {
            let result = store.execution_result(&a.run_id)?.unwrap_or(TurnResult {
                status: "interrupted".into(),
                text: String::new(),
                thread: None,
                goal: None,
            });
            finish(store, &value.spec.team.id, &a.run_id, result)?;
        }
        let mut db = store.connection()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(database)?;
        let mut v = read(&tx, &value.spec.team.id)?;
        if v.spec.team.status == "active" && !v.cleared {
            v.spec.team.status = "paused".into();
            v.spec.team.detail =
                Some("宿主已重启，请检查已完成结果后明确继续；中断任务不会自动重跑".into());
            sync_execution(&mut v);
            save(&tx, &mut v, None)?;
            tx.commit().map_err(database)?;
        }
    }
    Ok(())
}

pub fn fail(store: &HostStore, id: &str) -> Result<(Workflow, Vec<StoredEvent>), String> {
    let mut db = store.connection()?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(database)?;
    let mut v = read(&tx, id)?;
    v.spec.team.status = "error".into();
    v.spec.team.detail = Some("团队执行无法推进，请检查本机磁盘、CLI 和模型配置后继续".into());
    sync_execution(&mut v);
    let records = save(&tx, &mut v, None)?;
    tx.commit().map_err(database)?;
    Ok((v, records))
}
pub fn permission(
    store: &HostStore,
    session: &str,
    mode: crate::types::PermissionMode,
) -> Result<Vec<StoredEvent>, String> {
    let ids = list(store)?
        .into_iter()
        .filter(|v| v.spec.session_id == session && !v.cleared && v.spec.team.status != "complete")
        .map(|v| v.spec.team.id)
        .collect::<Vec<_>>();
    let mut records = vec![];
    for id in ids {
        let mut db = store.connection()?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(database)?;
        let mut v = read(&tx, &id)?;
        for m in &mut v.spec.members {
            m.request.permission_mode = mode;
            m.request.resume_id = None;
        }
        for outcome in &mut v.outcomes {
            outcome.thread = None;
        }
        records.extend(save(&tx, &mut v, None)?);
        tx.commit().map_err(database)?;
    }
    Ok(records)
}

#[cfg(test)]
mod tests {
    mod concurrency_cases;
    mod governance_cases;
    use super::*;

    // Keep this field after HostStore. Rust drops fields in declaration order,
    // and Windows cannot remove the directory while SQLite is still open.
    pub(super) struct TestRoot(pub(super) std::path::PathBuf);
    impl std::ops::Deref for TestRoot {
        type Target = std::path::Path;
        fn deref(&self) -> &Self::Target {
            &self.0
        }
    }
    impl Drop for TestRoot {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    struct Fixture {
        store: HostStore,
        root: TestRoot,
    }
    impl Fixture {
        fn new() -> Self {
            let root = std::env::temp_dir().join(format!("lumo-team-{}", uuid::Uuid::new_v4()));
            let store = HostStore::open(&root).unwrap();
            schema(&store).unwrap();
            Self {
                store,
                root: TestRoot(root),
            }
        }
    }
    pub(super) fn spec() -> Spec {
        let members=(0..4).map(|i|json!({"id":format!("role{i}"),"name":format!("成员{i}"),"identity":"fixture","request":{"runId":format!("template{i}"),"sessionId":"session","agent":{"id":"codex","name":"Codex","protocol":"codex","command":"codex","args":[]},"cwd":"/tmp","prompt":"原始用户需求","instructions":"PRIVATE_RULES","mcpServers":[{"name":"test","env":{"TOKEN":"PRIVATE_TOKEN"}}]},"message":{"id":format!("template{i}"),"runId":format!("template{i}"),"role":"assistant","roleId":format!("role{i}"),"nativeKey":format!("codex/default/role{i}"),"blocks":[]}})).collect::<Vec<_>>();
        serde_json::from_value(json!({"sessionId":"session","team":{"id":"team","userMessageId":"user","coordinatorId":"role0","status":"active","tasks":[]},"members":members})).unwrap()
    }
    pub(super) fn task(id: &str, role: &str, access: &str, paths: &[&str], deps: &[&str]) -> Task {
        Task {
            stage: String::new(),
            id: id.into(),
            title: id.into(),
            instruction: format!("execute {id}"),
            role_id: role.into(),
            access: access.into(),
            paths: paths.iter().map(|s| (*s).into()).collect(),
            depends_on: deps.iter().map(|s| (*s).into()).collect(),
            handoff_from: vec![],
            context_sources: vec![],
            phase: "work".into(),
            status: "pending".into(),
            message_id: None,
        }
    }
    fn result(state: &str, tasks: Vec<Task>) -> TurnResult {
        let requirements=tasks.iter().map(|task|json!({"id":format!("req-{}",task.id),"description":task.instruction,"taskIds":[task.id]})).collect::<Vec<_>>();
        TurnResult {
            status: "succeeded".into(),
            text: format!(
                "实际交付和验证\n<lumo-team>{}</lumo-team>",
                json!({"state":state,"tasks":tasks,"requirements":requirements})
            ),
            thread: Some("native-thread".into()),
            goal: None,
        }
    }
    fn launch(f: &Fixture) -> Launch {
        dispatch(&f.store, "team").unwrap().expect("launch")
    }

    #[test]
    fn shared_attempt_records_the_host_dispatch_directory() {
        let f = Fixture::new();
        let mut value = spec();
        value.team.tasks.push(task("docs", "role0", "read", &[], &[]));
        for member in &mut value.members {
            member.request.cwd = f.root.to_string_lossy().into_owned();
        }
        value.members[0].request.additional_directories =
            vec![f.root.join("docs").to_string_lossy().into_owned()];
        value.members[0].message["roleExecution"] = json!({"workspaceIds":["work"]});
        submit(&f.store, value).unwrap();
        let launched = launch(&f);
        let event = launched.events.iter().find(|event| event.kind == "team.turn").unwrap();
        let turn = &event.data["message"];
        assert_eq!(turn["teamExecutionSite"], json!({
            "runId": launched.attempt.run_id,
            "directory": launched.request.cwd,
            "additionalDirectories": launched.request.additional_directories,
            "isolation": "project",
            "locationSource": "queue",
            "verification": { "status": "accepted", "at": turn["time"], "source": "queue" }
        }));
    }
    fn finish_launch(f: &Fixture, l: &Launch, mut result: TurnResult) {
        if l.request.prompt.contains("当前复核快照：") && result.status == "succeeded" {
            let value = get(&f.store, "team").unwrap();
            let checks=value.requirements.iter().map(|r|json!({"requirementId":r.id,"passed":true,"evidence":"fixture actual artifact check"})).collect::<Vec<_>>();
            let receipt = json!({"snapshot":review::snapshot(&value),"verdict":"pass","evidence":["fixture actual artifact check"],"checks":checks});
            result.text = result.text.replace(
                "\"tasks\":[]",
                &format!("\"review\":{receipt},\"tasks\":[]"),
            );
        }
        finish(&f.store, "team", &l.attempt.run_id, result).unwrap();
    }
    #[test]
    fn checkpoint_keeps_incomplete_work_pending_and_resumes_from_bounded_handoff() {
        let f = Fixture::new();
        let mut s = spec();
        s.team.tasks = vec![
            task("long", "role1", "write", &["docs"], &[]),
            task("verify", "role2", "read", &[], &["long"]),
        ];
        submit(&f.store, s).unwrap();
        let first = launch(&f);
        assert!(request_checkpoint(&f.store, "team", &first.attempt.run_id, 0).unwrap());
        assert!(!request_checkpoint(&f.store, "team", &first.attempt.run_id, 0).unwrap());
        assert!(!request_checkpoint(&f.store, "team", &first.attempt.run_id, 1).unwrap());
        finish_launch(
            &f,
            &first,
            TurnResult {
                status: "succeeded".into(),
                text:
                    "已写 docs/design.md；下一步验证样式 <lumo-checkpoint>partial</lumo-checkpoint>"
                        .into(),
                thread: Some("oversized-thread".into()),
                goal: None,
            },
        );
        let v = get(&f.store, "team").unwrap();
        assert_eq!(v.spec.team.tasks[0].status, "pending");
        assert!(!v.outcomes[0].succeeded);
        assert_eq!(v.spec.team.tasks[1].status, "pending");
        let next = launch(&f);
        assert_eq!(next.attempt.task_id, "long");
        assert!(next.request.resume_id.is_none());
        assert!(next.request.prompt.contains("docs/design.md"));
        assert!(!next.request.prompt.contains("oversized-thread"));
        assert!(dispatch(&f.store, "team").unwrap().is_none());
        finish_launch(&f, &next, result("complete", vec![]));
        assert_eq!(launch(&f).attempt.task_id, "verify");
    }
    #[test]
    fn guidance_checkpoint_releases_old_dependencies_without_marking_old_work_delivered() {
        let f = Fixture::new();
        let mut s = spec();
        s.team.tasks = vec![task("old", "role1", "write", &[], &[])];
        submit(&f.store, s).unwrap();
        let first = launch(&f);
        control(&f.store,"new-guide","team","session","guide",Some(json!({"id":"new-user","role":"user","blocks":[{"type":"text","text":"需要兼容 Windows"}]}))).unwrap();
        assert!(dispatch(&f.store, "team").unwrap().is_none());
        assert!(request_checkpoint(&f.store, "team", &first.attempt.run_id, 1).unwrap());
        finish_launch(&f,&first,TurnResult{status:"succeeded".into(),text:"已保存 docs/partial.md；跨平台实现未完成 <lumo-checkpoint>partial</lumo-checkpoint>".into(),thread:None,goal:None});
        let next = launch(&f);
        let v = get(&f.store, "team").unwrap();
        assert_eq!(v.spec.team.tasks[0].status, "superseded");
        assert!(!v.outcomes[0].succeeded);
        assert!(next.request.prompt.contains("兼容 Windows"));
        assert!(next.request.prompt.contains("docs/partial.md"));
        assert_eq!(
            v.spec
                .team
                .tasks
                .iter()
                .find(|t| t.id == next.attempt.task_id)
                .unwrap()
                .phase,
            "plan"
        );
    }
    #[test]
    fn repeated_partial_handoffs_are_bounded_and_never_claim_delivery() {
        let f = Fixture::new();
        let mut s = spec();
        s.team.tasks = vec![task("long", "role1", "write", &[], &[])];
        submit(&f.store, s).unwrap();
        for _ in 0..3 {
            let l = launch(&f);
            request_checkpoint(&f.store, "team", &l.attempt.run_id, 0).unwrap();
            finish_launch(
                &f,
                &l,
                TurnResult {
                    status: "succeeded".into(),
                    text: "仍有未完成事项 <lumo-checkpoint>partial</lumo-checkpoint>".into(),
                    thread: None,
                    goal: None,
                },
            );
        }
        let v = get(&f.store, "team").unwrap();
        assert_eq!(v.spec.team.status, "waiting");
        assert_eq!(v.spec.team.tasks[0].status, "pending");
        assert!(v.outcomes.iter().all(|o| !o.succeeded));
        assert!(dispatch(&f.store, "team").unwrap().is_none());
    }
    #[test]
    fn productive_long_work_keeps_its_identity_and_checkpoint_inputs() {
        let f = Fixture::new();
        let mut s = spec();
        s.team.tasks = vec![task("long", "role1", "write", &[], &[])];
        submit(&f.store, s).unwrap();
        for i in 0..3 {
            let l = launch(&f);
            request_checkpoint(&f.store, "team", &l.attempt.run_id, 0).unwrap();
            finish_launch(&f,&l,TurnResult{status:"succeeded".into(),text:format!("阶段 {i} 新产物 docs/{i}.md；下一阶段尚未完成 <lumo-checkpoint>partial</lumo-checkpoint>"),thread:None,goal:None});
        }
        let v = get(&f.store, "team").unwrap();
        assert_eq!(v.spec.team.status, "active");
        assert_eq!(v.spec.team.tasks[0].status, "pending");
        assert_eq!(v.spec.team.revision, 0);
        let next = launch(&f);
        assert_eq!(next.attempt.task_id, "long");
        assert!(next.request.prompt.contains("拆成更小"));
        assert!(next.request.prompt.contains("docs/2.md"));
        assert!(v.outcomes.iter().all(|o| !o.succeeded));
    }
    #[test]
    fn a_reserved_handoff_survives_reopen_but_does_not_replay_after_host_crash() {
        let f = Fixture::new();
        let mut s = spec();
        s.team.tasks = vec![task("long", "role1", "write", &[], &[])];
        submit(&f.store, s).unwrap();
        let l = launch(&f);
        request_checkpoint(&f.store, "team", &l.attempt.run_id, 0).unwrap();
        let reopened = HostStore::open(&f.root).unwrap();
        assert!(!request_checkpoint(&reopened, "team", &l.attempt.run_id, 0).unwrap());
        recover(&reopened).unwrap();
        assert!(get(&reopened, "team").unwrap().active.is_empty());
        assert_eq!(get(&reopened, "team").unwrap().spec.team.status, "paused");
        assert!(dispatch(&reopened, "team").unwrap().is_none());
    }
    #[test]
    fn resume_after_guidance_and_manual_pause_does_not_replay_the_obsolete_writer() {
        let f = Fixture::new();
        let mut s = spec();
        s.team.tasks = vec![task("old", "role1", "write", &[], &[])];
        submit(&f.store, s).unwrap();
        let l = launch(&f);
        control(&f.store,"supplement","team","session","guide",Some(json!({"id":"new","role":"user","blocks":[{"type":"text","text":"新的 Windows 要求"}]}))).unwrap();
        control(&f.store, "stop", "team", "session", "pause", None).unwrap();
        finish_launch(
            &f,
            &l,
            TurnResult {
                status: "cancelled".into(),
                text: "已保存 docs/partial.md".into(),
                thread: None,
                goal: None,
            },
        );
        control(&f.store, "resume", "team", "session", "resume", None).unwrap();
        let next = launch(&f);
        assert_ne!(next.attempt.task_id, "old");
        assert!(next.request.prompt.contains("新的 Windows 要求"));
        assert!(next.request.prompt.contains("docs/partial.md"));
        let v = get(&f.store, "team").unwrap();
        assert_eq!(v.spec.team.tasks[0].status, "superseded");
    }
    #[test]
    fn sealed_session_rejects_delayed_team_admission() {
        let fixture = Fixture::new();
        fixture.store.seal_unaccepted_session("session").unwrap();
        assert!(submit(&fixture.store, spec()).is_err());
        assert!(fixture.store.get("team").unwrap().is_none());
    }
    #[test]
    fn start_is_atomic_content_bound_and_public_view_excludes_secrets() {
        let f = Fixture::new();
        let s = spec();
        submit(&f.store, s.clone()).unwrap();
        assert!(submit(&f.store, s.clone()).unwrap().1.is_empty());
        let mut changed = s;
        changed.members[0].identity = "different".into();
        assert!(submit(&f.store, changed).is_err());
        let public = serde_json::to_string(&f.store.replay(0, None, 100).unwrap().events).unwrap();
        assert!(!public.contains("PRIVATE_TOKEN"));
        assert!(!public.contains("PRIVATE_RULES"));
        let f = Fixture::new();
        f.store.connection().unwrap().execute_batch("CREATE TRIGGER fail_team BEFORE INSERT ON host_events WHEN NEW.kind='team.state' BEGIN SELECT RAISE(ABORT,'fixture'); END;").unwrap();
        assert!(submit(&f.store, spec()).is_err());
        assert!(list(&f.store).unwrap().is_empty());
        assert!(f.store.get("team").unwrap().is_none());
    }
    #[test]
    fn reservation_and_assistant_event_rollback_together() {
        let f = Fixture::new();
        submit(&f.store, spec()).unwrap();
        let before = f.store.head().unwrap();
        f.store.connection().unwrap().execute_batch("CREATE TRIGGER fail_turn BEFORE INSERT ON host_events WHEN NEW.kind='team.turn' BEGIN SELECT RAISE(ABORT,'fixture'); END;").unwrap();
        assert!(dispatch(&f.store, "team").is_err());
        assert!(get(&f.store, "team").unwrap().active.is_empty());
        assert_eq!(f.store.head().unwrap(), before);
    }
    #[test]
    fn dag_schedules_disjoint_writers_then_dependent_and_requires_review() {
        let f = Fixture::new();
        submit(&f.store, spec()).unwrap();
        let plan = launch(&f);
        assert!(plan.request.prompt.contains("协调者"));
        finish_launch(
            &f,
            &plan,
            result(
                "continue",
                vec![
                    task("a", "role1", "write", &["src/a"], &[]),
                    task("b", "role2", "write", &["src/b"], &[]),
                    task("c", "role3", "read", &[], &["a", "b"]),
                ],
            ),
        );
        let a = launch(&f);
        let b = launch(&f);
        assert_eq!(a.attempt.task_id, "a");
        assert_eq!(b.attempt.task_id, "b");
        assert!(dispatch(&f.store, "team").unwrap().is_none());
        finish_launch(&f, &a, result("complete", vec![]));
        assert!(dispatch(&f.store, "team").unwrap().is_none());
        finish_launch(&f, &b, result("complete", vec![]));
        let c = launch(&f);
        assert_eq!(c.attempt.task_id, "c");
        assert!(c.request.prompt.contains("实际交付和验证"));
        finish_launch(&f, &c, result("complete", vec![]));
        assert_eq!(get(&f.store, "team").unwrap().spec.team.status, "active");
        let review = launch(&f);
        assert!(review.request.prompt.contains("检查成员的假设和错误"));
        finish_launch(&f, &review, result("complete", vec![]));
        assert_eq!(get(&f.store, "team").unwrap().spec.team.status, "complete");
    }

    fn reviewed_result(f: &Fixture, verdict: &str, state: &str, tasks: Vec<Task>) -> TurnResult {
        let v = get(&f.store, "team").unwrap();
        TurnResult {
            status: "succeeded".into(),
            text: format!(
                "<lumo-team>{}</lumo-team>",
                json!({"state":state,"tasks":tasks,"review":{"snapshot":review::snapshot(&v),"verdict":verdict,"evidence":["已读取 a.md 并验证实际结果"],"checks":v.requirements.iter().map(|r|json!({"requirementId":r.id,"passed":verdict=="pass","evidence":"实际逐项检查结果"})).collect::<Vec<_>>()}})
            ),
            thread: Some("review-thread".into()),
            goal: None,
        }
    }
    #[test]
    fn review_receipt_is_snapshot_bound_and_missing_or_inconsistent_evidence_cannot_complete() {
        let f = Fixture::new();
        let mut s = spec();
        s.team.tasks = vec![task("a", "role1", "read", &[], &[])];
        submit(&f.store, s).unwrap();
        let a = launch(&f);
        finish_launch(&f, &a, result("complete", vec![]));
        // A bare complete used to be sufficient. It now schedules a bounded
        // repair of the protocol rather than declaring the whole task done.
        for variant in 0..3 {
            let r = launch(&f);
            let mut value = reviewed_result(&f, "pass", "complete", vec![]);
            if variant == 0 {
                value = result("complete", vec![]);
            }
            if variant == 1 {
                value.text = value.text.replace(
                    &review::snapshot(&get(&f.store, "team").unwrap()),
                    "old-snapshot",
                );
            }
            if variant == 2 {
                value.text = value.text.replace("已读取 a.md 并验证实际结果", "");
            }
            finish(&f.store, "team", &r.attempt.run_id, value).unwrap();
        }
        let v = get(&f.store, "team").unwrap();
        assert_eq!(v.spec.team.status, "waiting");
        assert!(v.last_review.is_none());
        assert_eq!(
            v.spec
                .team
                .tasks
                .iter()
                .find(|t| t.id == "a")
                .unwrap()
                .status,
            "completed"
        );
    }
    #[test]
    fn reviewer_rework_is_automatic_and_bounded_then_preserves_evidence() {
        let f = Fixture::new();
        let mut s = spec();
        s.team.tasks = vec![task("a", "role1", "write", &["a.md"], &[])];
        submit(&f.store, s).unwrap();
        let a = launch(&f);
        finish_launch(&f, &a, result("complete", vec![]));
        for round in 0..=review::MAX_REWORK_ROUNDS {
            let r = launch(&f);
            assert!(r.request.prompt.contains("当前复核快照："));
            let view = get(&f.store, "team").unwrap();
            let reviewer = view
                .spec
                .team
                .tasks
                .iter()
                .find(|t| t.id == r.attempt.task_id)
                .unwrap();
            assert!(reviewer.handoff_from.contains(&"a".to_owned()));
            let fix = task(&format!("fix-{round}"), "role2", "write", &["a.md"], &[]);
            let result = reviewed_result(&f, "changes_requested", "continue", vec![fix]);
            finish(&f.store, "team", &r.attempt.run_id, result).unwrap();
            if round < review::MAX_REWORK_ROUNDS {
                let fix = launch(&f);
                assert_eq!(fix.attempt.task_id, format!("fix-{round}"));
                let view = get(&f.store, "team").unwrap();
                let task = view
                    .spec
                    .team
                    .tasks
                    .iter()
                    .find(|t| t.id == fix.attempt.task_id)
                    .unwrap();
                assert_eq!(task.handoff_from, vec![r.attempt.task_id.clone()]);
                assert_eq!(
                    view.view()["teamRun"]["tasks"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .find(|t| t["id"] == fix.attempt.task_id)
                        .unwrap()["handoffFrom"],
                    json!([r.attempt.task_id])
                );
                finish_launch(&f, &fix, super::tests::result("complete", vec![]));
            }
        }
        let v = get(&f.store, "team").unwrap();
        assert_eq!(v.rework_rounds, review::MAX_REWORK_ROUNDS);
        assert_eq!(v.spec.team.status, "waiting");
        assert!(v.spec.team.detail.as_deref().unwrap().contains("返工上限"));
        assert!(!v
            .spec
            .team
            .tasks
            .iter()
            .any(|t| t.id == format!("fix-{}", review::MAX_REWORK_ROUNDS)));
        assert_eq!(v.last_review.unwrap().verdict, "changes_requested");
        assert!(dispatch(&f.store, "team").unwrap().is_none());
    }
    #[test]
    fn actual_rework_then_pass_completes_and_new_guidance_invalidates_old_snapshot() {
        let f = Fixture::new();
        let mut s = spec();
        s.team.tasks = vec![task("a", "role1", "read", &[], &[])];
        submit(&f.store, s).unwrap();
        let a = launch(&f);
        finish_launch(&f, &a, result("complete", vec![]));
        let review = launch(&f);
        let fix = task("fix", "role2", "read", &[], &[]);
        let answer = reviewed_result(&f, "changes_requested", "continue", vec![fix]);
        finish(&f.store, "team", &review.attempt.run_id, answer).unwrap();
        let fix = launch(&f);
        finish_launch(&f, &fix, result("complete", vec![]));
        let review = launch(&f);
        let answer = reviewed_result(&f, "pass", "complete", vec![]);
        finish(&f.store, "team", &review.attempt.run_id, answer).unwrap();
        let v = get(&f.store, "team").unwrap();
        assert_eq!(v.spec.team.status, "complete");
        assert_eq!(v.view()["teamRun"]["review"]["verdict"], "pass");
        let f = Fixture::new();
        submit(&f.store, spec()).unwrap();
        let plan = launch(&f);
        let old = review::snapshot(&get(&f.store, "team").unwrap());
        control(
            &f.store,
            "guide-snapshot",
            "team",
            "session",
            "guide",
            Some(
                json!({"id":"g","role":"user","blocks":[{"type":"text","text":"new requirement"}]}),
            ),
        )
        .unwrap();
        assert_ne!(old, review::snapshot(&get(&f.store, "team").unwrap()));
        finish_launch(&f, &plan, result("complete", vec![]));
        assert_ne!(get(&f.store, "team").unwrap().spec.team.status, "complete");
    }
    #[test]
    fn public_waiting_reasons_explain_dependencies_scope_and_capacity_without_prompts() {
        let f = Fixture::new();
        let mut s = spec();
        s.team.tasks = vec![
            task("a", "role1", "write", &["src"], &[]),
            task("b", "role2", "write", &["src/b"], &[]),
            task("c", "role3", "read", &[], &["a"]),
        ];
        submit(&f.store, s).unwrap();
        let _a = launch(&f);
        let v = get(&f.store, "team").unwrap();
        let tasks = v.view()["teamRun"]["tasks"].as_array().unwrap().clone();
        assert!(tasks[1]["waitingReason"]
            .as_str()
            .unwrap()
            .contains("文件范围"));
        assert!(tasks[2]["waitingReason"].as_str().unwrap().contains("前置"));
        assert!(!serde_json::to_string(&tasks).unwrap().contains("execute a"));
    }

    #[test]
    fn native_threads_are_per_role_and_unknown_or_overlapping_scopes_are_exclusive() {
        let f = Fixture::new();
        let mut s = spec();
        s.team.tasks = vec![
            task("one", "role1", "write", &[], &[]),
            task("two", "role2", "read", &["src"], &[]),
        ];
        submit(&f.store, s).unwrap();
        let first = launch(&f);
        assert!(dispatch(&f.store, "team").unwrap().is_none());
        finish_launch(&f, &first, result("complete", vec![]));
        let second = launch(&f);
        assert!(second.request.resume_id.is_none());
        assert!(conflict(
            &task("a", "a", "write", &["src/A"], &[]),
            &task("b", "b", "read", &["src/a/file"], &[])
        ));
        assert!(conflict(
            &task("a", "a", "write", &["./src/**"], &[]),
            &task("b", "b", "write", &["src/file"], &[])
        ));
        assert!(!conflict(
            &task("a", "a", "read", &[], &[]),
            &task("b", "b", "read", &[], &[])
        ));
    }
    #[test]
    fn failed_member_pauses_dependency_graph_and_preserves_completed_siblings() {
        let f = Fixture::new();
        let mut s = spec();
        s.team.tasks = vec![
            task("a", "role1", "read", &[], &[]),
            task("b", "role2", "read", &[], &[]),
            task("c", "role3", "read", &[], &["a"]),
        ];
        submit(&f.store, s).unwrap();
        let a = launch(&f);
        let b = launch(&f);
        finish_launch(
            &f,
            &a,
            TurnResult {
                status: "failed".into(),
                text: "quota exhausted".into(),
                thread: None,
                goal: None,
            },
        );
        assert!(dispatch(&f.store, "team").unwrap().is_none());
        assert!(control(&f.store, "too-early", "team", "session", "resume", None).is_err());
        finish_launch(&f, &b, result("complete", vec![]));
        control(&f.store, "resume", "team", "session", "resume", None).unwrap();
        let next = launch(&f);
        assert_eq!(next.attempt.task_id, "a");
        assert_ne!(next.attempt.run_id, a.attempt.run_id);
        let value = get(&f.store, "team").unwrap();
        assert_eq!(
            value
                .spec
                .team
                .tasks
                .iter()
                .find(|t| t.id == "b")
                .unwrap()
                .status,
            "completed"
        );
    }
    #[test]
    fn plan_cannot_finish_without_executable_coverage_and_repairs_same_phase() {
        let f = Fixture::new();
        submit(&f.store, spec()).unwrap();
        let plan = launch(&f);
        finish(
            &f.store,
            "team",
            &plan.attempt.run_id,
            result("complete", vec![]),
        )
        .unwrap();
        let next = launch(&f);
        let v = get(&f.store, "team").unwrap();
        assert_eq!(v.spec.team.status, "active");
        assert_eq!(
            v.spec
                .team
                .tasks
                .iter()
                .find(|t| t.id == next.attempt.task_id)
                .unwrap()
                .phase,
            "plan"
        );
        finish_launch(
            &f,
            &next,
            result(
                "continue",
                vec![
                    task("implement", "role1", "write", &[], &[]),
                    task("verify", "role2", "read", &[], &["implement"]),
                ],
            ),
        );
        let work = launch(&f);
        finish_launch(&f, &work, result("complete", vec![]));
        let verify = launch(&f);
        finish_launch(&f, &verify, result("complete", vec![]));
        let reviewer = launch(&f);
        let mut incomplete = reviewed_result(&f, "pass", "complete", vec![]);
        let mut directive: Value = serde_json::from_str(
            incomplete
                .text
                .split_once("<lumo-team>")
                .unwrap()
                .1
                .split_once("</lumo-team>")
                .unwrap()
                .0,
        )
        .unwrap();
        directive["review"]["checks"].as_array_mut().unwrap().pop();
        incomplete.text = format!("<lumo-team>{directive}</lumo-team>");
        finish(&f.store, "team", &reviewer.attempt.run_id, incomplete).unwrap();
        assert_eq!(get(&f.store, "team").unwrap().spec.team.status, "active");
        let repair = launch(&f);
        let complete = reviewed_result(&f, "pass", "complete", vec![]);
        finish(&f.store, "team", &repair.attempt.run_id, complete).unwrap();
        let v = get(&f.store, "team").unwrap();
        assert_eq!(v.spec.team.status, "complete");
        assert_eq!(v.last_review.unwrap().checks.len(), 2);
    }
    #[test]
    fn named_long_task_keeps_its_assignee_after_multiple_productive_handoffs() {
        let f = Fixture::new();
        let mut s = spec();
        s.team.directed = true;
        s.team.tasks = vec![task("answer", "role1", "write", &[], &[])];
        submit(&f.store, s).unwrap();
        for i in 0..4 {
            let l = launch(&f);
            assert_eq!(l.attempt.task_id, "answer");
            request_checkpoint(&f.store, "team", &l.attempt.run_id, 0).unwrap();
            finish_launch(&f, &l, TurnResult {
                status: "succeeded".into(),
                text: format!("阶段 {i} 已保存 docs/{i}.md，剩余内容继续由本人完成 <lumo-checkpoint>partial</lumo-checkpoint>"),
                thread: None,
                goal: None,
            });
            let v = get(&f.store, "team").unwrap();
            assert_eq!(v.spec.team.status, "active");
            assert_eq!(v.spec.team.tasks.len(), 1);
            assert_eq!(v.spec.team.tasks[0].status, "pending");
            assert_eq!(v.spec.team.tasks[0].role_id, "role1");
        }
        let final_turn = launch(&f);
        assert_eq!(final_turn.attempt.task_id, "answer");
        finish_launch(&f, &final_turn, result("continue", vec![task("uninvited", "role2", "read", &[], &[])]));
        let v = get(&f.store, "team").unwrap();
        assert_eq!(v.spec.team.status, "complete");
        assert_eq!(v.spec.team.tasks.len(), 1);
        assert!(dispatch(&f.store, "team").unwrap().is_none());
    }
    #[test]
    fn named_reply_cannot_delegate_other_roles_even_with_unsolicited_control_block() {
        let f = Fixture::new();
        let mut s = spec();
        s.team.directed = true;
        s.team.tasks = vec![task("answer", "role1", "read", &[], &[])];
        submit(&f.store, s).unwrap();
        let direct = launch(&f);
        finish_launch(
            &f,
            &direct,
            result(
                "continue",
                vec![task("uninvited", "role2", "read", &[], &[])],
            ),
        );
        let v = get(&f.store, "team").unwrap();
        assert_eq!(v.spec.team.status, "complete");
        assert_eq!(v.spec.team.tasks.len(), 1);
        assert!(dispatch(&f.store, "team").unwrap().is_none());
    }
    #[test]
    fn mentioned_guidance_dispatches_directly_to_named_member_after_active_work() {
        for structured in [true, false] {
            let f = Fixture::new();
            let mut s = spec();
            s.team.tasks = vec![
                task("active", "role2", "read", &[], &[]),
                task("old", "role0", "read", &[], &["active"]),
            ];
            submit(&f.store, s).unwrap();
            let active = launch(&f);
            let mut user = json!({"id":"addressed-guide","role":"user","blocks":[{"type":"text","text":"@成员1 请直接总结结果"}]});
            if structured {
                user["mentionIds"] = json!(["role1"]);
            }
            control(
                &f.store,
                "addressed-command",
                "team",
                "session",
                "guide",
                Some(user),
            )
            .unwrap();
            assert!(dispatch(&f.store, "team").unwrap().is_none());
            finish_launch(
                &f,
                &active,
                result(
                    "complete",
                    vec![task("obsolete", "role0", "read", &[], &[])],
                ),
            );
            let next = launch(&f);
            let workflow = get(&f.store, "team").unwrap();
            let task = workflow
                .spec
                .team
                .tasks
                .iter()
                .find(|task| task.id == next.attempt.task_id)
                .unwrap();
            assert_eq!(task.role_id, "role1");
            assert_eq!(task.phase, "work");
            assert!(workflow.spec.team.directed);
            assert!(!workflow
                .spec
                .team
                .tasks
                .iter()
                .any(|task| task.id == "obsolete"));
            assert!(!workflow
                .spec
                .team
                .tasks
                .iter()
                .any(|task| task.phase == "plan" && task.status == "pending"));
            finish_launch(&f, &next, result("complete", vec![]));
            assert!(dispatch(&f.store, "team").unwrap().is_none());
            assert_eq!(get(&f.store, "team").unwrap().spec.team.status, "complete");
        }
    }
    #[test]
    fn mentions_use_identity_first_and_do_not_match_name_prefixes() {
        let members = spec().members;
        assert!(addressed_members(&members, &json!({}), "@成员10 请处理").is_empty());
        assert_eq!(
            addressed_members(&members, &json!({}), "请协助，@成员1：总结"),
            vec!["role1"]
        );
        assert_eq!(
            addressed_members(&members, &json!({"mentionIds":["role2"]}), "@成员1 请处理"),
            vec!["role2"]
        );
    }
    #[test]
    fn design_guidance_keeps_chip_metadata_and_passes_reference_to_next_turn() {
        let f = Fixture::new();
        submit(&f.store, spec()).unwrap();
        let user = json!({"id":"design-guide","role":"user","blocks":[{"type":"text","text":"请调整这个节点"}],"mentionIds":["design:ref-node"]});
        let (view, _) = control(
            &f.store,
            "design-guide-command",
            "team",
            "session",
            "guide",
            Some(user.clone()),
        )
        .unwrap();
        assert_eq!(view.guidance.last(), Some(&user));
        let next = launch(&f);
        assert!(next.request.prompt.contains("ref-node"));
        assert!(next.request.prompt.contains("design_document"));
        assert!(next.request.prompt.contains("请调整这个节点"));
        assert!(!view.guidance.last().unwrap()["blocks"][0]["text"]
            .as_str()
            .unwrap()
            .contains("tools_search"));
    }
    #[test]
    fn lumo_guidance_reaches_members_prepared_before_the_reference_was_sent() {
        let f = Fixture::new();
        submit(&f.store, spec()).unwrap();
        let user = json!({"id":"lumo-guide","role":"user","blocks":[{"type":"text","text":"先分析 Lumo 有哪些可用能力"}],"mentionIds":["lumo:guide"]});
        let (view, _) = control(&f.store, "lumo-guide-command", "team", "session", "guide", Some(user.clone())).unwrap();
        assert_eq!(view.guidance.last(), Some(&user));
        let next = launch(&f);
        assert!(next.request.instructions.contains("## @lumo 统一管家"));
        assert!(next.request.instructions.contains("用户只要求分析或设计时"));
        assert!(!view.guidance.last().unwrap()["blocks"][0]["text"].as_str().unwrap().contains("tools_search"));
    }
    #[test]
    fn concierge_team_guidance_carries_real_review_evidence_to_the_pending_plan() {
        let f = Fixture::new();
        submit(&f.store,spec()).unwrap();
        let mut workflow = get(&f.store,"team").unwrap();
        workflow.last_review = Some(review::Receipt{
            snapshot:"review-revision".into(),verdict:"changes_requested".into(),
            evidence:vec!["checkout needs another test".into()],checks:vec![],
        });
        let db = f.store.connection().unwrap();
        db.execute("UPDATE host_teams SET document=?1 WHERE id='team'",
            [serde_json::to_string(&workflow).unwrap()]).unwrap();
        let message = json!({"id":"new-guide","role":"user","lumoHandoff":true,
            "blocks":[{"type":"text","text":"rerun the checkout test"}]});
        let (next,_) = control(&f.store,"guide-team","team","session","guide",Some(message.clone())).unwrap();
        let plan = next.spec.team.tasks.iter().rev().find(|task|task.status=="pending").unwrap();
        assert!(plan.instruction.contains("checkout needs another test"));
        assert!(plan.instruction.contains("rerun the checkout test"));
        assert!(next.last_review.is_none());
        assert!(control(&f.store,"guide-team","team","session","guide",Some(message)).unwrap().1.is_empty());
    }
    #[test]
    fn guidance_supersedes_pending_and_discards_old_directives_without_losing_results() {
        let f = Fixture::new();
        let mut s = spec();
        s.team.tasks = vec![
            task("a", "role1", "write", &[], &[]),
            task("b", "role2", "write", &[], &[]),
        ];
        submit(&f.store, s).unwrap();
        let a = launch(&f);
        let user = json!({"id":"guide","role":"user","blocks":[{"type":"text","text":"new user guidance"}]});
        control(
            &f.store,
            "guide-command",
            "team",
            "session",
            "guide",
            Some(user.clone()),
        )
        .unwrap();
        assert!(control(
            &f.store,
            "guide-command",
            "team",
            "session",
            "guide",
            Some(user.clone())
        )
        .unwrap()
        .1
        .is_empty());
        finish_launch(
            &f,
            &a,
            result(
                "complete",
                vec![task("obsolete", "role2", "read", &[], &[])],
            ),
        );
        let next = launch(&f);
        let value = get(&f.store, "team").unwrap();
        assert!(!value.spec.team.tasks.iter().any(|t| t.id == "obsolete"));
        assert_eq!(
            value
                .spec
                .team
                .tasks
                .iter()
                .find(|t| t.id == "b")
                .unwrap()
                .status,
            "superseded"
        );
        assert!(next.request.prompt.contains("new user guidance"));
        assert!(next.request.prompt.contains("实际交付和验证"));
        assert!(control(&f.store, "wrong-session", "team", "another", "pause", None).is_err());
        assert!(control(&f.store, "guide-command", "team", "session", "pause", None).is_err());
    }
    #[test]
    fn invalid_directive_graphs_cannot_replace_successful_work_and_stop_after_three() {
        let f = Fixture::new();
        submit(&f.store, spec()).unwrap();
        for _ in 0..3 {
            let l = launch(&f);
            let a = task("a", "role1", "read", &[], &["b"]);
            let b = task("b", "role2", "read", &[], &["a"]);
            finish_launch(&f, &l, result("continue", vec![a, b]));
        }
        let value = get(&f.store, "team").unwrap();
        assert_eq!(value.spec.team.status, "waiting");
        assert_eq!(value.spec.team.tasks.len(), 3);
        assert!(value
            .spec
            .team
            .tasks
            .iter()
            .all(|t| t.status == "completed"));
    }
    #[test]
    fn restart_never_relaunches_unclaimed_intents_and_completed_receipts_are_reconciled() {
        let f = Fixture::new();
        submit(&f.store, spec()).unwrap();
        let first = launch(&f);
        recover(&f.store).unwrap();
        let v = get(&f.store, "team").unwrap();
        assert_eq!(v.spec.team.status, "paused");
        assert!(v.active.is_empty());
        assert!(dispatch(&f.store, "team").unwrap().is_none());
        control(&f.store, "resume", "team", "session", "resume", None).unwrap();
        let second = launch(&f);
        assert_ne!(first.attempt.run_id, second.attempt.run_id);
        f.store
            .claim(&second.attempt.run_id, "session", "agent.run", &json!({}))
            .unwrap();
        f.store
            .transition(&second.attempt.run_id, "running", &Value::Null)
            .unwrap();
        f.store
            .transition(&second.attempt.run_id, "succeeded", &Value::Null)
            .unwrap();
        recover(&f.store).unwrap();
        assert_eq!(
            get(&f.store, "team").unwrap().spec.team.tasks[0].status,
            "completed"
        );
        let head = f.store.head().unwrap();
        recover(&f.store).unwrap();
        assert_eq!(f.store.head().unwrap(), head);
    }
    #[test]
    fn loop_keeps_the_latest_member_assignment_until_the_next_tick() {
        let f = Fixture::new();
        let mut s = spec();
        s.execution = Some(serde_json::from_value(json!({
            "id":"execution","kind":"loop","objective":"loop check","status":"active",
            "createdAt":1,"elapsedMs":0,"iterations":1,"intervalMs":60000,"nextRun":now()+60000
        })).unwrap());
        let mut previous = task("previous", "role1", "read", &[], &[]);
        previous.status = "completed".into();
        s.team.tasks.push(previous);
        submit(&f.store, s).unwrap();
        for role in ["role1", "role2"] {
            let message = json!({
                "id":format!("user-{role}"),"role":"user","mentionIds":[role],
                "blocks":[{"type":"text","text":"请直接总结结果"}]
            });
            control(&f.store, role, "team", "session", "guide", Some(message)).unwrap();
            assert!(dispatch(&f.store, "team").unwrap().is_none());
        }
        // Advance the stored deadline without depending on wall-clock sleeps.
        let mut db = f.store.connection().unwrap();
        let tx = db.transaction().unwrap();
        let mut value = read(&tx, "team").unwrap();
        value.spec.execution.as_mut().unwrap().next_run = Some(0);
        save(&tx, &mut value, None).unwrap();
        tx.commit().unwrap();
        let next = launch(&f);
        let current = get(&f.store, "team").unwrap();
        assert_eq!(current.spec.team.tasks.len(), 1);
        assert_eq!(current.spec.team.tasks[0].role_id, "role2");
        assert_eq!(current.spec.team.tasks[0].id, next.attempt.task_id);
        assert!(dispatch(&f.store, "team").unwrap().is_none());
        finish_launch(&f, &next, result("complete", vec![]));
        let clock = get(&f.store, "team").unwrap().spec.execution.unwrap();
        assert_eq!(clock.iterations, 2);
        assert!(clock.next_run.unwrap() > now());
    }
    #[test]
    fn native_loop_clock_and_goal_completion_belong_to_host() {
        let f = Fixture::new();
        let mut s = spec();
        s.execution=Some(serde_json::from_value(json!({"id":"execution","kind":"loop","objective":"loop check","status":"active","createdAt":1,"elapsedMs":0,"iterations":0,"intervalMs":10000})).unwrap());
        submit(&f.store, s).unwrap();
        let l = launch(&f);
        finish_launch(
            &f,
            &l,
            result("continue", vec![task("check", "role1", "read", &[], &[])]),
        );
        let work = launch(&f);
        finish_launch(&f, &work, result("complete", vec![]));
        let review = launch(&f);
        finish_launch(&f, &review, result("complete", vec![]));
        let v = get(&f.store, "team").unwrap();
        assert!(v.spec.execution.unwrap().next_run.unwrap() > now());
        assert!(dispatch(&f.store, "team").unwrap().is_none());
        let f = Fixture::new();
        let mut s = spec();
        s.execution=Some(serde_json::from_value(json!({"id":"execution","kind":"goal","objective":"finish","status":"active","createdAt":1,"elapsedMs":0,"iterations":0})).unwrap());
        submit(&f.store, s).unwrap();
        let l = launch(&f);
        finish_launch(
            &f,
            &l,
            result("continue", vec![task("check", "role1", "read", &[], &[])]),
        );
        let work = launch(&f);
        finish_launch(&f, &work, result("complete", vec![]));
        let review = launch(&f);
        finish_launch(&f, &review, result("complete", vec![]));
        assert!(get(&f.store, "team").unwrap().view()["execution"].is_null());
    }
    #[test]
    fn explicit_clear_cannot_be_undone_by_late_completion_or_old_start() {
        let f = Fixture::new();
        let s = spec();
        submit(&f.store, s.clone()).unwrap();
        let l = launch(&f);
        control(&f.store, "clear", "team", "session", "clear", None).unwrap();
        finish_launch(&f, &l, result("complete", vec![]));
        let v = submit(&f.store, s).unwrap().0;
        assert!(v.cleared);
        assert!(v.view()["teamRun"].is_null());
        assert!(control(&f.store, "resume", "team", "session", "resume", None).is_err());
    }
    #[test]
    fn concurrent_dispatchers_claim_each_task_once_and_keep_role_serial() {
        let f = Fixture::new();
        let mut s = spec();
        s.team.tasks = vec![
            task("a", "role1", "read", &[], &[]),
            task("b", "role1", "read", &[], &[]),
            task("c", "role2", "read", &[], &[]),
        ];
        submit(&f.store, s).unwrap();
        let barrier = std::sync::Arc::new(std::sync::Barrier::new(5));
        let jobs = (0..4)
            .map(|_| {
                let store = f.store.clone();
                let b = barrier.clone();
                std::thread::spawn(move || {
                    b.wait();
                    dispatch(&store, "team").unwrap().map(|l| l.attempt.task_id)
                })
            })
            .collect::<Vec<_>>();
        barrier.wait();
        let claimed = jobs
            .into_iter()
            .filter_map(|t| t.join().unwrap())
            .collect::<HashSet<_>>();
        assert_eq!(claimed, HashSet::from(["a".into(), "c".into()]));
    }
}

#[cfg(test)]
mod permission_tests {
    use super::*;
    #[test]
    fn permission_changes_during_a_turn_do_not_reuse_its_old_native_context() {
        let root =
            std::env::temp_dir().join(format!("lumo-team-permission-{}", uuid::Uuid::new_v4()));
        let store = HostStore::open(&root).unwrap();
        schema(&store).unwrap();
        let spec:Spec=serde_json::from_value(json!({"sessionId":"s","team":{"id":"team","coordinatorId":"lead","userMessageId":"u","status":"active","tasks":[{"id":"a","title":"a","instruction":"a","roleId":"lead","dependsOn":[],"access":"read","paths":[],"phase":"work","status":"pending"},{"id":"b","title":"b","instruction":"b","roleId":"lead","dependsOn":["a"],"access":"read","paths":[],"phase":"work","status":"pending"}]},"members":[{"id":"lead","name":"协调","identity":"test","request":{"runId":"template","sessionId":"s","cwd":"/tmp","prompt":"original","permissionMode":"auto","agent":{"id":"codex","name":"Codex","command":"codex","args":[],"protocol":"codex"}},"message":{"id":"display","role":"assistant","roleId":"lead","nativeKey":"key"}}]})).unwrap();
        submit(&store, spec).unwrap();
        let a = dispatch(&store, "team").unwrap().unwrap();
        permission(&store, "s", crate::types::PermissionMode::Full).unwrap();
        finish(
            &store,
            "team",
            &a.attempt.run_id,
            TurnResult {
                status: "succeeded".into(),
                thread: Some("old-permission-thread".into()),
                goal: None,
                text: "<lumo-team>{\"state\":\"complete\",\"tasks\":[]}</lumo-team>".into(),
            },
        )
        .unwrap();
        let b = dispatch(&store, "team").unwrap().unwrap();
        assert!(b.request.resume_id.is_none());
        assert!(matches!(
            b.request.permission_mode,
            crate::types::PermissionMode::Full
        ));
        assert!(b.request.prompt.contains("实际") || b.request.prompt.contains("团队已交付结果"));
        drop(store);
        std::fs::remove_dir_all(root).unwrap();
    }
}

#[cfg(test)]
mod migration_tests {
    use super::*;
    #[test]
    fn legacy_import_keeps_immutable_original_in_same_transaction() {
        let root = std::env::temp_dir().join(format!("lumo-team-import-{}", uuid::Uuid::new_v4()));
        let store = HostStore::open(&root).unwrap();
        schema(&store).unwrap();
        let original = json!({"id":"team","status":"paused","tasks":[{"id":"old","status":"cancelled","instruction":"original task"}]});
        let spec:Spec=serde_json::from_value(json!({"sessionId":"s","team":{"id":"team","coordinatorId":"lead","userMessageId":"u","status":"active","tasks":[]},"legacyTeam":original,"members":[{"id":"lead","name":"协调","identity":"test","request":{"runId":"template","sessionId":"s","cwd":"/tmp","prompt":"original","agent":{"id":"codex","name":"Codex","command":"codex","args":[],"protocol":"codex"}},"message":{"id":"display","role":"assistant","roleId":"lead","nativeKey":"key"}}]})).unwrap();
        store.connection().unwrap().execute_batch("CREATE TRIGGER fail_import BEFORE INSERT ON host_events WHEN NEW.kind='team.state' BEGIN SELECT RAISE(ABORT,'fixture'); END;").unwrap();
        assert!(submit(&store, spec.clone()).is_err());
        let db = store.connection().unwrap();
        assert_eq!(
            db.query_row("SELECT COUNT(*) FROM host_team_imports", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
        db.execute_batch("DROP TRIGGER fail_import").unwrap();
        drop(db);
        submit(&store, spec.clone()).unwrap();
        assert!(submit(&store, spec).unwrap().1.is_empty());
        let raw: String = store
            .connection()
            .unwrap()
            .query_row(
                "SELECT document FROM host_team_imports WHERE id='team' AND migration_version=1",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(serde_json::from_str::<Value>(&raw).unwrap(), original);
        drop(store);
        std::fs::remove_dir_all(root).unwrap();
    }
}
