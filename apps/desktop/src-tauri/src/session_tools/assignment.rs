use crate::{
    engine::Process,
    host_execution, host_preparation,
    host_queue::{self, Mutation},
    host_queue_runtime::{self, PreparedTurn},
    host_snapshot,
    host_store::{self, HostStore, StoredEvent},
    types::SingleTurnPreparation,
    Hub,
};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

const KIND: &str = "session.assignment";

pub(crate) fn schema(store: &HostStore) -> Result<(), String> {
    store
        .connection()?
        .execute_batch(
            "CREATE TABLE IF NOT EXISTS session_assignments (
            run_id TEXT PRIMARY KEY,
            source_run_id TEXT,
            source_session_id TEXT NOT NULL,
            target_session_id TEXT NOT NULL,
            receipt TEXT NOT NULL
        );",
        )
        .map_err(host_queue::database)
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Receipt {
    source_session_id: String,
    source_session_name: String,
    session_id: String,
    session_name: String,
    queued_run_id: String,
    message_id: String,
    status: String,
}

struct Assignment<'a> {
    source: &'a str,
    source_run: Option<&'a str>,
    targets: &'a [String],
    command: &'a str,
    instruction: &'a str,
}

impl Assignment<'_> {
    fn key(&self) -> String {
        host_store::fingerprint(&json!([self.source, self.source_run, self.command]))
    }

    fn fingerprint(&self) -> String {
        host_store::fingerprint(&json!([self.targets, self.instruction]))
    }

    fn validate(&self) -> Result<(), String> {
        host_store::valid_id(self.source)?;
        host_store::valid_id(self.command)?;
        if self.instruction.is_empty()
            || self.instruction.len() > 64_000
            || self.instruction.contains('\0')
        {
            return Err("请填写 1–64000 字节的派发指令".into());
        }
        if self.targets.is_empty() || self.targets.len() > 30 {
            return Err("请选择 1–30 个目标会话".into());
        }
        let recipients: std::collections::HashSet<_> = self.targets.iter().collect();
        if recipients.len() != self.targets.len() {
            return Err("请移除重复的目标会话".into());
        }
        for id in self.targets {
            host_store::valid_id(id)?;
            if id == self.source {
                return Err("请选择另一个会话".into());
            }
        }
        Ok(())
    }
}

fn prior_receipts(
    db: &Connection,
    command_id: &str,
    fingerprint: &str,
) -> Result<Option<Vec<Receipt>>, String> {
    let prior: Option<(String, String)> = db
        .query_row(
            "SELECT fingerprint,result FROM host_commands WHERE command_id=?1 AND kind=?2",
            params![command_id, KIND],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(host_queue::database)?;
    prior
        .map(|(previous, result)| {
            if previous != fingerprint {
                return Err("相同的派发标识已用于不同内容".into());
            }
            serde_json::from_str(&result).map_err(host_queue::database)
        })
        .transpose()
}

fn session<'a>(snapshot: &'a Value, id: &str) -> Result<&'a Value, String> {
    snapshot["sessions"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|session| {
            session["id"] == id
                && session["mode"].as_str().unwrap_or("single") == "single"
                && session["kind"] != "lumo"
                && session["archivedAt"].is_null()
                && session["scheduleId"]
                    .as_str()
                    .unwrap_or_default()
                    .is_empty()
                && session["deviceTask"].is_null()
        })
        .ok_or_else(|| "只能在可用的本机单人会话之间派发".into())
}

fn name(session: &Value) -> &str {
    session["name"]
        .as_str()
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .unwrap_or("未命名会话")
}

fn approval_target(session: &Value) -> Value {
    json!({
        "id": session["id"],
        "name": name(session),
        "workspaceId": session["workspaceId"],
        "agentId": session["agentId"],
        "permissionMode": session["permissionMode"],
    })
}

fn directory(file: &Path, snapshot: &Value, session: &Value, id: &str) -> Result<PathBuf, String> {
    if let Some(path) = session["directory"]
        .as_str()
        .filter(|value| !value.is_empty())
    {
        return Ok(PathBuf::from(path));
    }
    if let Some(workspace_id) = session["workspaceId"]
        .as_str()
        .filter(|value| !value.is_empty())
    {
        let workspace = snapshot["workspaces"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|workspace| workspace["id"] == workspace_id && workspace["hidden"] != true)
            .ok_or("目标会话的项目已移除")?;
        if let Some(path) = workspace["path"].as_str().filter(|path| !path.is_empty()) {
            return Ok(PathBuf::from(path));
        }
        if let Some(path) = crate::projects::roots(workspace)
            .first()
            .and_then(|root| root["path"].as_str())
        {
            return Ok(PathBuf::from(path));
        }
    }
    if id.len() > 128
        || !id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
    {
        return Err("目标会话目录标识无效".into());
    }
    let directory = file
        .parent()
        .ok_or("应用目录不可用")?
        .join("chats")
        .join(id);
    std::fs::create_dir_all(&directory).map_err(host_queue::database)?;
    Ok(directory)
}

fn validate_target(db: &Connection, target: &str, source_run: Option<&str>) -> Result<(), String> {
    if let Some(source_run) = source_run {
        // A derived turn can delegate onward only to a conversation outside its own chain.
        let loops: bool = db.query_row(
            "WITH RECURSIVE chain(run_id, source_run_id, source_session_id) AS (
                SELECT run_id, source_run_id, source_session_id FROM session_assignments WHERE run_id=?1
                UNION
                SELECT parent.run_id, parent.source_run_id, parent.source_session_id
                FROM session_assignments parent JOIN chain ON parent.run_id=chain.source_run_id
            ) SELECT EXISTS(SELECT 1 FROM chain WHERE source_session_id=?2)",
            params![source_run, target],
            |row| row.get(0),
        ).map_err(host_queue::database)?;
        if loops {
            return Err("该会话已在本次派发链中，无法循环派发".into());
        }
    }
    let blocked: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM task_inbox WHERE json_extract(document,'$.sessionId')=?1
            AND (state='dismissed' OR json_extract(document,'$.management.archivedAt') IS NOT NULL
              OR json_extract(document,'$.controlPending') IS NOT NULL
              OR COALESCE(json_extract(document,'$.management.workspace.status'),'ready')!='ready'))",
        [target],
        |row| row.get(0),
    ).map_err(host_queue::database)?;
    if blocked {
        return Err("目标任务尚未就绪，请先在任务详情恢复任务或执行空间".into());
    }
    Ok(())
}

fn append_receipt(db: &Connection, session_id: &str, run_id: &str) -> Result<Receipt, String> {
    let (raw, status): (String, String) = db
        .query_row(
            "SELECT a.receipt, COALESCE(c.status, q.status, 'unknown')
        FROM session_assignments a
        LEFT JOIN host_commands c ON c.command_id=a.run_id AND c.kind='agent.run'
        LEFT JOIN host_queue q ON q.message_id=json_extract(a.receipt,'$.messageId')
        WHERE a.run_id=?1 AND ?2 IN (a.source_session_id,a.target_session_id)",
            params![run_id, session_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(host_queue::database)?
        .ok_or("当前会话找不到这项派发")?;
    let mut receipt: Receipt = serde_json::from_str(&raw).map_err(host_queue::database)?;
    receipt.status = status;
    Ok(receipt)
}

fn enqueue(
    store: &HostStore,
    file: &Path,
    snapshot: &Value,
    input: Assignment<'_>,
    approved_target: Option<&Value>,
    active: impl Fn() -> bool,
) -> Result<(Vec<Receipt>, Vec<StoredEvent>), String> {
    input.validate()?;
    let command_key = input.key();
    let command_id = format!("session-assignment-{command_key}");
    let fingerprint = input.fingerprint();
    let Assignment {
        source,
        source_run,
        targets,
        command,
        instruction,
    } = input;
    let mut db = store.connection()?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(host_queue::database)?;
    if let Some(receipts) = prior_receipts(&tx, &command_id, &fingerprint)? {
        return Ok((receipts, vec![]));
    }
    let source_session = session(snapshot, source)?;
    let mut configuration = host_preparation::execution_configuration(snapshot);
    configuration["libraryRoot"] = json!(file.parent().ok_or("共享资源目录不可用")?);
    let time = host_store::now();
    let mut receipts = Vec::with_capacity(targets.len());
    let mut events = Vec::new();
    for target in targets {
        validate_target(&tx, target, source_run)?;
        let target_session = session(snapshot, target)?;
        if approved_target.is_some_and(|approved| *approved != approval_target(target_session)) {
            return Err("目标会话配置已变化，请重新核对后派发".into());
        }
        let stamp = host_store::fingerprint(&json!([command_key, target]));
        let run_id = format!("session-assignment-run-{stamp}");
        let message_id = format!("session-assignment-message-{stamp}");
        let attribution = if source_run.is_some() {
            "Agent 派发"
        } else {
            "用户派发"
        };
        let message = json!({
            "id": message_id, "role": "user", "name": format!("{} · {attribution}", name(source_session)),
            "time": time,
            "blocks": [{"id": format!("session-assignment-text-{stamp}"), "type": "text", "text": instruction}],
            "sessionAssignment": {"sourceSessionId": source, "sessionIds": [target]},
        });
        let mut logical = target_session.clone();
        logical["mode"] = json!("single");
        if source_run.is_some() {
            logical["permissionMode"] = json!("ask");
        }
        logical["messages"]
            .as_array_mut()
            .ok_or("目标会话记录不可用")?
            .push(message.clone());
        let cwd = directory(file, snapshot, target_session, target)?;
        let cwd = dunce::canonicalize(cwd)
            .ok()
            .filter(|path| path.is_dir())
            .ok_or("目标会话的工作目录不可用")?;
        let mut preparation = SingleTurnPreparation {
            configuration: configuration.clone(),
            session: logical,
            agent_id: target_session["agentId"]
                .as_str()
                .unwrap_or_default()
                .into(),
            profile_id: target_session["profileId"]
                .as_str()
                .unwrap_or_default()
                .into(),
            cwd: cwd.to_string_lossy().into_owned(),
            run_id: run_id.clone(),
            assistant_id: format!("session-assignment-answer-{stamp}"),
            time,
            retry: false,
            queued: true,
        };
        crate::task_inbox::automation::bind_preparation(store, &mut preparation)?;
        let mut plan = host_preparation::prepare_with_history(preparation, file.parent())?;
        let origin = format!(
            "跨会话任务来源：{}（会话标识：{}，派发标识：{}）。本轮处理下面的任务，状态可用 sessions.session_assignment_get 查询。",
            json!(name(source_session)), json!(source), json!(run_id)
        );
        plan.request.prompt = format!("{origin}\n\n{}", plan.request.prompt);
        plan.resume_prompt = format!("{origin}\n\n{}", plan.resume_prompt);
        let (_, pending) = host_queue::mutate_on(
            &tx,
            &format!("session-assignment-queue-{stamp}"),
            target,
            Mutation::Schedule {
                message,
                spec: PreparedTurn {
                    request: plan.request,
                    assistant: plan.assistant,
                    resume_prompt: plan.resume_prompt,
                    context_runs: plan.context_runs,
                    predecessor: None,
                    allow_failure: true,
                    immediate: false,
                    require_confirmation: false,
                    replay: false,
                },
            },
        )?;
        let receipt = Receipt {
            source_session_id: source.into(),
            source_session_name: name(source_session).into(),
            session_id: target.clone(),
            session_name: name(target_session).into(),
            queued_run_id: run_id,
            message_id,
            status: "queued".into(),
        };
        tx.execute(
            "INSERT INTO session_assignments VALUES(?1,?2,?3,?4,?5)",
            params![
                receipt.queued_run_id,
                source_run,
                source,
                target,
                serde_json::to_string(&receipt).map_err(host_queue::database)?
            ],
        )
        .map_err(host_queue::database)?;
        receipts.push(receipt);
        events.extend(pending);
    }
    let result = serde_json::to_string(&receipts).map_err(host_queue::database)?;
    tx.execute(
        "INSERT INTO host_commands(command_id,session_id,kind,fingerprint,status,result,created_at,updated_at)
        VALUES(?1,?2,?3,?4,'succeeded',?5,?6,?6)",
        params![command_id,source,KIND,fingerprint,result,time as i64],
    ).map_err(host_queue::database)?;
    let message_id = if source_run.is_some() {
        format!("session-assignment-receipt-{command_key}")
    } else {
        command.into()
    };
    let message = json!({
        "id": message_id, "role": "system", "name": "已派发到会话", "time": time,
        "blocks": [{"id": format!("session-assignment-text-{command_key}"), "type": "text", "text": instruction}],
        "sessionAssignment": {"sourceSessionId": source, "sessionIds": targets},
    });
    events.push(host_queue::event(
        &tx,
        &command_id,
        source,
        KIND,
        json!({"message":message}),
        time,
    )?);
    if !active() {
        return Err("来源执行已结束，派发未提交".into());
    }
    tx.commit().map_err(host_queue::database)?;
    Ok((receipts, events))
}

fn publish(app: &AppHandle, receipts: &[Receipt], events: Vec<StoredEvent>) {
    host_execution::publish(app, events);
    for receipt in receipts {
        host_queue_runtime::start(app.clone(), receipt.session_id.clone());
    }
}

#[tauri::command]
pub(crate) async fn session_assignment_send(
    app: AppHandle,
    view: tauri::Webview,
    source_session_id: String,
    session_ids: Vec<String>,
    command_id: String,
    instruction: String,
) -> Result<Value, String> {
    if view.label() != "main" {
        return Err("请在主窗口选择要派发的会话".into());
    }
    let worker = app.clone();
    let (receipts, events) = tauri::async_runtime::spawn_blocking(move || {
        let hub = worker.state::<Hub>();
        let _lock = hub.save_lock.blocking_lock();
        let snapshot = host_snapshot::load_compact(&hub.file, &hub.host)?;
        enqueue(
            &hub.host,
            &hub.file,
            &snapshot,
            Assignment {
                source: &source_session_id,
                source_run: None,
                targets: &session_ids,
                command: &command_id,
                instruction: instruction.trim(),
            },
            None,
            || true,
        )
    })
    .await
    .map_err(host_queue::database)??;
    publish(&app, &receipts, events);
    Ok(json!({"assignments":receipts}))
}

pub(crate) async fn dispatch(
    app: &AppHandle,
    run: &std::sync::Arc<Process>,
    tool: &str,
    args: &Value,
) -> Result<Value, String> {
    let source = run.request.session_id.clone();
    if tool == "session_assignment_get" {
        let id = args["queuedRunId"]
            .as_str()
            .ok_or("缺少派发标识")?
            .to_owned();
        let store = app.state::<Hub>().host.clone();
        return tauri::async_runtime::spawn_blocking(move || {
            let receipt = append_receipt(&store.connection()?, &source, &id)?;
            Ok(json!(receipt))
        })
        .await
        .map_err(host_queue::database)?;
    }
    let targets = vec![args["id"].as_str().ok_or("缺少目标会话")?.to_owned()];
    let command = args["commandId"].as_str().ok_or("缺少派发标识")?.to_owned();
    let instruction = args["instruction"]
        .as_str()
        .ok_or("缺少派发指令")?
        .trim()
        .to_owned();
    let input = Assignment {
        source: &source,
        source_run: Some(&run.request.run_id),
        targets: &targets,
        command: &command,
        instruction: &instruction,
    };
    input.validate()?;
    let hub = app.state::<Hub>();
    let store = hub.host.clone();
    let file = hub.file.clone();
    let target_id = targets[0].clone();
    let source_id = source.clone();
    let origin_run = run.request.run_id.clone();
    let command_key = format!("session-assignment-{}", input.key());
    let fingerprint = input.fingerprint();
    let (previous, approved) = tauri::async_runtime::spawn_blocking(move || {
        let db = store.connection()?;
        if let Some(receipts) = prior_receipts(&db, &command_key, &fingerprint)? {
            return Ok((receipts.into_iter().next(), Value::Null));
        }
        let snapshot = host_snapshot::load_compact(&file, &store)?;
        session(&snapshot, &source_id)?;
        let target = session(&snapshot, &target_id)?;
        validate_target(&db, &target_id, Some(&origin_run))?;
        Ok::<_, String>((None, approval_target(target)))
    })
    .await
    .map_err(host_queue::database)??;
    if let Some(receipt) = previous {
        return Ok(json!(receipt));
    }
    run.authorize_host_confirmation(
        "派发到其他会话",
        json!({"target":approved,"instruction":instruction}),
    )
    .await?;
    let worker = app.clone();
    let run = run.clone();
    let (receipts, events) = tauri::async_runtime::spawn_blocking(move || {
        let hub = worker.state::<Hub>();
        let _lock = hub.save_lock.blocking_lock();
        let snapshot = host_snapshot::load_compact(&hub.file, &hub.host)?;
        enqueue(
            &hub.host,
            &hub.file,
            &snapshot,
            Assignment {
                source: &source,
                source_run: Some(&run.request.run_id),
                targets: &targets,
                command: &command,
                instruction: &instruction,
            },
            Some(&approved),
            || !*run.cancel.borrow() && !*run.done.borrow(),
        )
    })
    .await
    .map_err(host_queue::database)??;
    publish(app, &receipts, events);
    Ok(json!(receipts.first().ok_or("缺少派发回执")?))
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Directory(PathBuf);
    impl Directory {
        fn path(&self) -> &Path {
            &self.0
        }
    }
    impl Drop for Directory {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn fixture() -> (Directory, HostStore, Value) {
        let dir = Directory(
            std::env::temp_dir().join(format!("lumo-session-assignment-{}", uuid::Uuid::new_v4())),
        );
        let store = HostStore::open(dir.path()).unwrap();
        host_queue::schema(&store).unwrap();
        crate::task_inbox::schema(&store).unwrap();
        schema(&store).unwrap();
        let mut snapshot = json!({
            "version": 1,
            "workspaces": [{"id":"project","name":"本机项目","path":dir.path()}],
            "agents":[{"id":"codex","name":"Codex","command":"codex","args":[],"protocol":"codex"}],
            "profiles": [], "roles": [], "plugins": [], "resources": []
        });
        snapshot["sessions"] = json!(["source", "first", "second", "scheduled"].map(|id| json!({
            "id":id, "name":id, "agentId":"codex", "workspaceId":"project",
            "mode":"single", "messages":[], "nativeIds":{}, "permissionMode":"full"
        })));
        snapshot["sessions"][3]["scheduleId"] = json!("daily");
        (dir, store, snapshot)
    }

    #[test]
    fn user_assignments_commit_as_a_batch_and_keep_the_origin_message_on_retry() {
        let (dir, store, snapshot) = fixture();
        let file = dir.path().join("workspace.json");
        let targets = ["first".into(), "second".into()];
        let submit = |targets: &[String], instruction| {
            enqueue(
                &store,
                &file,
                &snapshot,
                Assignment {
                    source: "source",
                    source_run: None,
                    targets,
                    command: "send",
                    instruction,
                },
                None,
                || true,
            )
        };
        assert!(submit(&["first".into(), "scheduled".into()], "核对交付").is_err());
        assert!(host_queue::list(&store, None).unwrap().is_empty());
        let (receipts, events) = submit(&targets, "核对交付").unwrap();
        assert_eq!(receipts.len(), 2);
        let origin = events.iter().find(|event| event.kind == KIND).unwrap();
        assert_eq!(origin.session_id, "source");
        assert_eq!(origin.data["message"]["id"], "send");
        assert_eq!(
            origin.data["message"]["sessionAssignment"]["sessionIds"],
            json!(targets)
        );
        for message in host_queue::list(&store, None).unwrap() {
            assert_eq!(
                message.message["sessionAssignment"]["sourceSessionId"],
                "source"
            );
            assert_eq!(message.message["blocks"][0]["text"], "核对交付");
        }
        let (repeat, repeat_events) = submit(&targets, "核对交付").unwrap();
        assert_eq!(repeat[0].queued_run_id, receipts[0].queued_run_id);
        assert!(repeat_events.is_empty());
        assert!(submit(&targets, "更改指令").is_err());
        assert_eq!(host_queue::list(&store, None).unwrap().len(), 2);
    }

    #[test]
    fn agent_assignments_cannot_loop_or_expose_status_to_another_session() {
        let (dir, store, snapshot) = fixture();
        let file = dir.path().join("workspace.json");
        let send = |source, source_run, target: &str, active| {
            enqueue(
                &store,
                &file,
                &snapshot,
                Assignment {
                    source,
                    source_run,
                    targets: &[target.into()],
                    command: "send",
                    instruction: "核对交付",
                },
                Some(&approval_target(session(&snapshot, target).unwrap())),
                || active,
            )
        };
        let (receipts, events) = send("source", Some("agent-run"), "first", true).unwrap();
        let id = &receipts[0].queued_run_id;
        let origin = events.iter().find(|event| event.kind == KIND).unwrap();
        assert_eq!(origin.session_id, "source");
        assert_ne!(origin.data["message"]["id"], "send");
        assert_eq!(
            origin.data["message"]["sessionAssignment"]["sessionIds"],
            json!(["first"])
        );
        assert!(send("first", Some(id), "source", true).is_err());
        assert!(send("first", Some(id), "second", false).is_err());
        let db = store.connection().unwrap();
        assert_eq!(append_receipt(&db, "source", id).unwrap().status, "queued");
        assert_eq!(append_receipt(&db, "first", id).unwrap().status, "queued");
        assert!(append_receipt(&db, "second", id).is_err());
        let (permission, prompt, resume_prompt): (String, String, String) = db.query_row(
            "SELECT json_extract(document,'$.request.permissionMode'),json_extract(document,'$.request.prompt'),json_extract(document,'$.resumePrompt')
             FROM host_queue_jobs WHERE json_extract(document,'$.request.runId')=?1",
            [id], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?))
        ).unwrap();
        assert_eq!(permission, "ask");
        for text in [prompt, resume_prompt] {
            assert!(text.contains("\"source\""));
            assert!(text.contains(id));
            assert!(text.contains("核对交付"));
        }
        assert_eq!(host_queue::list(&store, None).unwrap().len(), 1);
        host_queue::mutate(
            &store,
            "remove-assigned",
            "first",
            Mutation::Remove {
                message_id: receipts[0].message_id.clone(),
                revision: 0,
            },
        )
        .unwrap();
        assert_eq!(append_receipt(&db, "source", id).unwrap().status, "removed");
    }
}
