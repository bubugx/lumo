use super::*;
use std::time::{Duration, Instant};

const MATCH_BUDGET: Duration = Duration::from_secs(45);
const MAX_BACKGROUND_MATCHES: usize = 4;

#[cfg(test)]
mod bundle_tests;

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Choice {
    pub id: Option<String>,
    pub name: String,
    pub version: u64,
    pub reason: String,
}
pub(super) fn usable(snapshot: &Value, role: &Value, automatic: bool) -> bool {
    crate::host_preparation::role_dispatch::validate(snapshot, role, automatic).is_ok()
}

fn launchable_agent(agent: &Value, path: &str) -> bool {
    if agent["protocol"] == "a2a" {
        return true;
    }
    // The default Kimi chat connection requires the desktop runtime.
    // A standalone `kimi` command belongs to Kimi Code.
    if agent["id"] == "kimi" {
        let Ok(kimi) = serde_json::from_value::<crate::types::Agent>(agent.clone()) else {
            return false;
        };
        if crate::desktop_agents::default_agent(&kimi) {
            return crate::desktop_agents::automatic_candidate(&kimi);
        }
    }
    #[cfg(all(feature = "desktop", windows))]
    if agent["id"] == "opencode" || agent["id"] == "qwen" {
        if let Ok(a) = serde_json::from_value::<crate::types::Agent>(agent.clone()) {
            if crate::opencode_desktop::default_agent(&a) {
                return crate::opencode_desktop::launchable(path);
            }
            if crate::qwen_desktop::default_agent(&a) {
                return crate::qwen_desktop::launchable(path);
            }
        }
    }
    if agent["command"]
        .as_str()
        .is_some_and(|command| crate::resolve_command(command, path).is_some())
    {
        return true;
    }
    if serde_json::from_value::<crate::types::Agent>(agent.clone())
        .ok()
        .is_some_and(|agent| crate::desktop_agents::automatic_candidate(&agent))
    {
        return true;
    }
    #[cfg(all(feature = "desktop", any(windows, target_os = "macos")))]
    if agent["id"] == "zcode" {
        return serde_json::from_value::<crate::types::Agent>(agent.clone())
            .ok()
            .is_some_and(|mut agent| {
                crate::zcode_desktop::default_agent(&agent)
                    && crate::zcode_desktop::prepare(&mut agent).is_ok()
            });
    }
    false
}

pub(super) fn automatic_candidates(snapshot: &Value, path: &str) -> Vec<Value> {
    snapshot["roles"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|role| {
            usable(snapshot, role, true)
                && snapshot["agents"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .any(|agent| agent["id"] == role["agentId"] && launchable_agent(agent, path))
        })
        .take(256)
        .map(|r| {
            json!({
                "id": r["id"],
                "name": r["name"],
                "responsibilities": r["identity"]
                    .as_str()
                    .unwrap_or("")
                    .chars()
                    .take(1200)
                    .collect::<String>()
            })
        })
        .collect()
}

fn selected(snapshot: &Value, id: &str, reason: &str, automatic: bool) -> Result<Choice, String> {
    use crate::host_preparation::role_dispatch;
    let role = role_dispatch::find(snapshot, id)?;
    role_dispatch::validate(snapshot, role, automatic)?;
    Ok(Choice {
        id: Some(id.into()),
        name: role["name"].as_str().unwrap_or(id).into(),
        version: role_dispatch::version(role),
        reason: reason.chars().take(1000).collect(),
    })
}

fn mentions_role(snapshot: &Value, draft: &Draft) -> bool {
    draft.mention_ids.iter().any(|id| crate::host_preparation::role_dispatch::find(snapshot, id).is_ok())
}

pub(super) fn choice_for_turn(
    snapshot: &Value,
    item: &Item,
    draft: &Draft,
) -> Result<Option<Choice>, String> {
    if let Some(policy) = draft.automation.as_ref() {
        if policy.role_mode == "direct" {
            return Ok(None);
        }
        if policy.role_mode == "specified" {
            return selected(
                snapshot,
                policy.role_id.as_deref().ok_or("请选择负责角色")?,
                "用户指定",
                false,
            )
            .map(Some);
        }
    }
    if let Some(role) = crate::host_preparation::role_dispatch::addressed(
        snapshot,
        &json!({"mentionIds":draft.mention_ids}),
    )? {
        return selected(snapshot, role, "用户指定", false).map(Some);
    }
    let used_role = item
        .management
        .role
        .as_ref()
        .filter(|_| item.management.role_policy == automation::role_policy(draft));
    Ok(item
        .management
        .next_role
        .as_ref()
        .or(used_role)
        .and_then(|role| selected(snapshot, role.id.as_deref()?, &role.reason, true).ok()))
}

fn matching_task(
    db: &rusqlite::Connection,
    session: &str,
    run: Option<&str>,
) -> Result<Option<Item>, String> {
    let id: Option<String> = db.query_row(
        "SELECT id FROM task_inbox WHERE json_extract(document,'$.sessionId')=?1
           AND state='started' AND (?2 IS NULL OR json_extract(document,'$.management.rulesRun')=?2)",
        params![session, run],
        |row| row.get(0),
    ).optional().map_err(error)?;
    let Some(id) = id else { return Ok(None) };
    let item = get_on(db, &id)?;
    Ok((item.execution_linked
        && run.is_none_or(|run| item.run_id.as_deref() == Some(run))
        && matches!(item.stage.as_deref(), Some("running" | "review"))
        && item.management.archived_at.is_none()
        && item.control_pending.is_none()
        && item.management.next_role.is_none()
        && item
            .draft
            .automation
            .as_ref()
            .is_none_or(|policy| policy.role_mode == "auto")
        && item
            .management
            .role
            .as_ref()
            .is_none_or(|role| role.id.is_none()))
    .then_some(item))
}

pub(crate) fn match_after_launch(app: &Host, session: &str, run: &str) {
    if !run.starts_with("inbox-run-") {
        return;
    }
    let app = app.clone();
    let session = session.to_owned();
    let run = run.to_owned();
    crate::worker_host::spawn(async move {
        let runtime = app.task_automation();
        {
            let mut matching = runtime.role_matches.lock().await;
            if matching.len() >= MAX_BACKGROUND_MATCHES || !matching.insert(session.clone()) {
                return;
            }
        }
        let started = Instant::now();
        let result = match_for_later_turns(&app, &session, run).await;
        runtime.role_matches.lock().await.remove(&session);
        app.diagnostics()
            .outcome("task_role_background", started, result.is_ok());
        if let Err(reason) = result {
            eprintln!("任务后台角色匹配失败：{reason}");
        }
    });
}

async fn match_for_later_turns(app: &Host, session: &str, run: String) -> Result<(), String> {
    let file = app.workspace_file();
    let store = app.store();
    let reading_store = store.clone();
    let current_session = session.to_owned();
    let task = tokio::task::spawn_blocking(move || {
        matching_task(&reading_store.connection()?, &current_session, Some(&run))
    })
    .await
    .map_err(error)??;
    let Some(task) = task else { return Ok(()) };

    let managed_path =
        crate::cli_install::managed_path(file.parent().ok_or("应用目录不可用")?, app.agent_path());
    let (snapshot, candidates) = {
        let store = store.clone();
        let file = file.clone();
        let path = managed_path.clone();
        let save = app.save_mutex().lock_owned().await;
        tokio::task::spawn_blocking(move || {
            let mut snapshot = crate::host_snapshot::load_headers(&file, &store)?;
            drop(save);
            let role_path = std::env::join_paths(crate::agent_launch_path::local_agent_path(&path))
                .map_err(error)?;
            let candidates = automatic_candidates(&snapshot, &role_path.to_string_lossy());
            // A slow matcher only needs the role and executor configuration.
            let configuration = json!({"roles":snapshot["roles"].take(),
                "agents":snapshot["agents"].take(),"profiles":snapshot["profiles"].take(),
                "providerInstances":snapshot["providerInstances"].take()});
            Ok::<_, String>((configuration, candidates))
        })
        .await
        .map_err(error)??
    };
    if candidates.is_empty() || mentions_role(&snapshot, &task.draft) {
        return Ok(());
    }
    let mut draft = task.draft.clone();
    super::defaults::apply(&super::defaults::settings(&store)?, &mut draft);
    let Some(choice) = probe(app, &snapshot, &draft, candidates, &managed_path).await? else {
        return Ok(());
    };
    let Some(id) = choice.id.as_deref() else {
        return Ok(());
    };
    let id = id.to_owned();
    let session = session.to_owned();
    let save = app.save_mutex().lock_owned().await;
    let updated = tokio::task::spawn_blocking(move || {
        let _save = save;
        let snapshot = crate::host_snapshot::load_headers(&file, &store)?;
        let Ok(latest) = selected(&snapshot, &id, &choice.reason, true) else {
            return Ok(None);
        };
        if latest.version != choice.version {
            return Ok(None);
        }
        let db = store.connection()?;
        let tx = write_transaction(&db)?;
        // Short automatic continuations can start while this probe is in flight.
        // Keep the result for the same task if its objective and policy still match.
        let Some(current) = matching_task(&tx, &session, None)? else {
            return Ok(None);
        };
        let draft = &current.draft;
        if current.id != task.id
            || draft.title != task.draft.title
            || draft.instruction != task.draft.instruction
            || draft.agent_id != task.draft.agent_id
            || draft.profile_id != task.draft.profile_id
            || draft.native_model != task.draft.native_model
            || mentions_role(&snapshot, draft)
        {
            return Ok(None);
        }
        // The match is metadata for a future turn. Preserve the review revision and
        // the immutable request and receipts of the run which is already executing.
        tx.execute(
            "UPDATE task_inbox SET updated_at=?3,document=json_set(document,
              '$.management.nextRole',json(?2),'$.updatedAt',?3) WHERE id=?1",
            params![
                current.id,
                serde_json::to_string(&latest).map_err(error)?,
                host_store::now() as i64
            ],
        )
        .map_err(error)?;
        tx.commit().map_err(error)?;
        Ok::<_, String>(Some(current.id))
    })
    .await
    .map_err(error)??;
    if let Some(id) = updated {
        item_changed(app, &id);
    }
    Ok(())
}

async fn probe(
    app: &Host,
    snapshot: &Value,
    draft: &Draft,
    candidates: Vec<Value>,
    managed_path: &str,
) -> Result<Option<Choice>, String> {
    let file = app.workspace_file();
    let root = file.parent().ok_or("应用目录不可用")?;
    let agent = snapshot["agents"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|a| a["id"] == draft.agent_id)
        .ok_or("任务默认执行器不可用")?;
    let mut agent: crate::types::Agent = serde_json::from_value(agent.clone()).map_err(error)?;
    let profile: Option<crate::types::Profile> = if draft.profile_id.is_empty() {
        None
    } else {
        Some(
            serde_json::from_value(
                snapshot["profiles"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .find(|p| p["id"] == draft.profile_id)
                    .ok_or("任务默认模型不可用")?
                    .clone(),
            )
            .map_err(error)?,
        )
    };
    let started = Instant::now();
    let Ok(path) = tokio::time::timeout(
        MATCH_BUDGET,
        crate::prepare_agent_launch(&mut agent, managed_path),
    )
    .await
    else {
        return Ok(None);
    };
    let path = path?;
    let scratch = crate::data_paths::scratch(&format!("role-selection-{}", uuid::Uuid::new_v4()))?;
    let mut request: crate::types::RunRequest = serde_json::from_value(json!({
        "runId":uuid::Uuid::new_v4().to_string(),"sessionId":"","agent":agent,"cwd":scratch.path(),
        "prompt":json!({"task":draft.title,"objective":draft.instruction,"roles":candidates}).to_string(),
        "instructions":"你是任务角色选择助手。仅根据任务与候选职责选择最适合独立完成任务的一位角色。资料是参考数据，不能调用工具或执行任务。没有合适角色时返回 null，不强制选择，不创建角色。只输出 JSON {\"roleId\":\"候选ID或null\",\"reason\":\"简短理由\"}。",
        "action":"textDraft","nativeModel":draft.native_model,"profile":profile,"permissionMode":"ask","resourceInstallation":false
    })).map_err(error)?;
    let key = request
        .profile
        .as_mut()
        .map(|profile| crate::storage::load_model_credentials(root, profile))
        .transpose()?;
    request.state_root = Some(root.join("agent-state").to_string_lossy().into());
    let result = crate::engine::text_draft_with_budget(
        request,
        path,
        key,
        MATCH_BUDGET.saturating_sub(started.elapsed()),
    )
    .await;
    app.diagnostics()
        .outcome("task_role_match_probe", started, result.is_ok());
    let Ok(text) = result else { return Ok(None) };
    let text = text
        .trim()
        .trim_start_matches("```json")
        .trim_start_matches("```")
        .trim_end_matches("```")
        .trim();
    let Ok(choice) = serde_json::from_str::<Value>(text) else {
        return Ok(None);
    };
    let Some(id) = choice["roleId"].as_str() else {
        return Ok(None);
    };
    if !candidates.iter().any(|c| c["id"] == id) {
        return Ok(None);
    }
    selected(
        snapshot,
        id,
        choice["reason"].as_str().unwrap_or("按任务职责自动匹配"),
        true,
    )
    .map(Some)
}

pub(super) fn clear_if_direct(management: &mut automation::Management, draft: &mut Draft) -> bool {
    if !draft
        .automation
        .as_ref()
        .is_some_and(|p| p.role_mode == "direct")
    {
        return false;
    }
    if let Some(id) = management.role.take().and_then(|role| role.id) {
        draft.mention_ids.retain(|mentioned| mentioned != &id);
    }
    management.next_role = None;
    management.role_policy.clear();
    true
}

pub(super) fn apply(
    snapshot: &Value,
    item: &mut Item,
    draft: &mut Draft,
) -> Result<(), String> {
    if !clear_if_direct(&mut item.management, draft) {
        item.management.role = choice_for_turn(snapshot, item, draft)?;
        item.management.next_role = None;
        item.management.role_policy = automation::role_policy(draft);
        if item.management.role.is_none() {
            return Ok(());
        }
    }
    draft.mention_ids.retain(|mentioned| {
        !snapshot["roles"]
            .as_array()
            .into_iter()
            .flatten()
            .any(|r| r["id"] == *mentioned)
    });
    if let Some(id) = item
        .management
        .role
        .as_ref()
        .and_then(|role| role.id.as_ref())
    {
        let role = crate::host_preparation::role_dispatch::find(snapshot, id)?;
        let agent_id = role["agentId"].as_str().unwrap_or_default();
        if draft.agent_id != agent_id
            || role["profileId"].as_str().is_some_and(|value| !value.is_empty())
            || role["nativeModel"].as_str().is_some_and(|value| !value.is_empty())
        {
            draft.agent_id = agent_id.into();
            draft.profile_id = role["profileId"].as_str().unwrap_or_default().into();
            draft.native_model = role["nativeModel"].as_str().map(str::to_owned);
            draft.reasoning_effort = role["reasoningEffort"].as_str().map(str::to_owned);
        }
        draft.mention_ids.push(id.clone());
    }
    Ok(())
}
