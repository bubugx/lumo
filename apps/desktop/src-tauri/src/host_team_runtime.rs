//! One host actor per team. Launch intents and transcript events are durable;
//! in-flight CLI work is reconciled, never implicitly replayed after restart.
use crate::{
    host_execution::{self, TurnResult},
    host_queue::{database, event, now},
    host_store::{fingerprint, HostStore},
    host_team::{self, Workflow},
};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    sync::Arc,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager, State};
use tokio::sync::{Mutex, Notify};
#[derive(Default)]
pub struct Runtime {
    workers: Mutex<HashSet<String>>,
    pub changed: Notify,
}
pub fn start(app: AppHandle, id: String) {
    let runtime = app.state::<Arc<Runtime>>().inner().clone();
    tauri::async_runtime::spawn(async move {
        if !runtime.workers.lock().await.insert(id.clone()) {
            runtime.changed.notify_waiters();
            return;
        }
        if drive(&app, &id).await.is_err() {
            let db = app.state::<crate::Hub>().host.clone();
            let key = id.clone();
            if let Ok(Ok((value, events))) =
                tauri::async_runtime::spawn_blocking(move || host_team::fail(&db, &key)).await
            {
                host_execution::publish(&app, events);
                stop(&app, &value).await;
            }
        }
        runtime.workers.lock().await.remove(&id);
        let db = app.state::<crate::Hub>().host.clone();
        let key = id.clone();
        let needs = tauri::async_runtime::spawn_blocking(move || host_team::get(&db, &key))
            .await
            .ok()
            .and_then(Result::ok)
            .is_some_and(|v| !v.active.is_empty() || !v.cleared && v.spec.team.status == "active");
        if needs {
            start(app, id);
        }
    });
}
async fn stop(app: &AppHandle, value: &Workflow) {
    for a in &value.active {
        let _ = crate::stop_agent(app.state::<crate::Hub>(), a.run_id.clone()).await;
    }
}
async fn read(app: &AppHandle, id: &str) -> Result<Workflow, String> {
    let db = app.state::<crate::Hub>().host.clone();
    let id = id.to_owned();
    tauri::async_runtime::spawn_blocking(move || host_team::get(&db, &id))
        .await
        .map_err(database)?
}
async fn drive(app: &AppHandle, id: &str) -> Result<(), String> {
    let store = app.state::<crate::Hub>().host.clone();
    let runtime = app.state::<Arc<Runtime>>().inner().clone();
    let mut samples: HashMap<String, (Instant, Option<String>)> = HashMap::new();
    let mut launches = tokio::task::JoinSet::new();
    let mut handoffs = tokio::task::JoinSet::new();
    loop {
        while let Some(result) = launches.try_join_next() {
            result.map_err(database)??;
        }
        while handoffs.try_join_next().is_some() {}
        let wake = runtime.changed.notified();
        tokio::pin!(wake);
        wake.as_mut().enable();
        let value = read(app, id).await?;
        samples.retain(|id, _| value.active.iter().any(|a| a.run_id == *id));
        if value.cleared || value.spec.team.status != "active" {
            stop(app, &value).await;
        }
        let mut reconciled = false;
        for a in &value.active {
            // Steering is cooperative and never races a known running tool or
            // approval. Its RPC runs independently from this team's actor.
            let process = app
                .state::<crate::Hub>()
                .runs
                .lock()
                .await
                .get(&a.run_id)
                .cloned();
            if let Some(process) = process {
                let revision = value.spec.team.revision;
                let guidance = a.revision < revision;
                if (guidance || process.checkpoint_due())
                    && a.checkpoint_revision.is_none_or(|r| r < revision)
                    && process.checkpoint_ready().await
                    && process.checkpoint_safe()
                {
                    let db = store.clone();
                    let key = id.to_owned();
                    let run = a.run_id.clone();
                    let claimed = tauri::async_runtime::spawn_blocking(move || {
                        host_team::request_checkpoint(&db, &key, &run, revision)
                    })
                    .await
                    .map_err(database)??;
                    if claimed {
                        handoffs.spawn(async move {
                            let reason=if guidance {"用户已补充或调整要求；请立即安全收束当前阶段，不要继续旧计划"} else {"本轮执行时间或上下文已达阶段交接阈值，请收束当前可验证阶段"};
                            process.emit("health",json!({"state":"checkpoint","detail":format!("{reason}，正在准备交接") }));
                            let text=format!("宿主阶段交接请求：{reason}。保留已有文件和产物，报告路径、已完成验证、未完成事项与下一步，末尾输出 <lumo-checkpoint>partial</lumo-checkpoint> 并结束本轮；不要输出整体完成或自行重跑已完成操作。若任务已经全部完成，可正常交付实际结果。" );
                            if let Err(error)=crate::engine::steer(process.clone(),text,vec![]).await {
                                process.emit("notice",json!({"message":format!("阶段交接请求未确认：{error}；当前执行仍被保留，可暂停后检查交接"),"code":"checkpoint_unconfirmed"}));
                            }
                        });
                    }
                }
            }
            let db = store.clone();
            let run = a.run_id.clone();
            let inactive = value.cleared || value.spec.team.status != "active";
            let result = tauri::async_runtime::spawn_blocking(move || {
                if inactive && db.get(&run)?.is_none() {
                    return Ok(Some(TurnResult {
                        status: "cancelled".into(),
                        text: String::new(),
                        thread: None,
                        goal: None,
                    }));
                }
                db.execution_result(&run)
            })
            .await
            .map_err(database)??;
            let due = result.is_some()
                || samples
                    .get(&a.run_id)
                    .is_none_or(|(at, _)| at.elapsed() >= Duration::from_millis(1500));

            if due {
                let prior = samples.get(&a.run_id).and_then(|(_, s)| s.as_deref());

                let digest = capture(app, &store, &value, a, prior).await;

                samples.insert(a.run_id.clone(), (Instant::now(), digest));
            }
            if let Some(result) = result {
                let db = store.clone();
                let key = id.to_owned();
                let run = a.run_id.clone();
                let records = tauri::async_runtime::spawn_blocking(move || {
                    host_team::finish(&db, &key, &run, result)
                })
                .await
                .map_err(database)??;

                host_execution::publish(app, records);

                reconciled = true;
            }
        }
        if reconciled {
            continue;
        }
        if value.cleared || value.spec.team.status != "active" {
            if value.active.is_empty() && launches.is_empty() {
                return Ok(());
            }
        } else {
            let db = store.clone();
            let key = id.to_owned();
            let launch =
                tauri::async_runtime::spawn_blocking(move || host_team::dispatch(&db, &key))
                    .await
                    .map_err(database)??;
            if let Some(launch) = launch {
                host_execution::publish(app, launch.events.clone());
                if launch.attempt.run_id.is_empty() {
                    continue;
                }
                // Reservation already holds the role, scope and concurrency
                // slot. Preparing this CLI must not block other ready members
                // or reconciliation of a completed predecessor.
                let app = app.clone();
                let id = id.to_owned();
                launches.spawn(async move { launch_member(&app, &id, launch).await });
                continue;
            }
        }
        tokio::select! {
            result = launches.join_next(), if !launches.is_empty() => {
                if let Some(result) = result { result.map_err(database)??; }
            },
            _ = wake => {},
            _ = tokio::time::sleep(Duration::from_millis(300)) => {}
        }
    }
}
/// The actor owns reservations; this future owns only preparation and launch.
/// Recheck after preparation so pause/clear cannot resurrect a cancelled slot.
async fn launch_member(
    app: &AppHandle,
    id: &str,
    mut launch: host_team::Launch,
) -> Result<(), String> {
    let store = app.state::<crate::Hub>().host.clone();
    let run = launch.attempt.run_id.clone();
    let current = read(app, id).await?;
    if !launch_allowed(&current, &run) {
        return Ok(());
    }
    if current
        .spec
        .team
        .tasks
        .iter()
        .any(|t| t.id == launch.attempt.task_id && t.access == "write")
    {
        if let Ok(before) = crate::git_change_baseline(launch.request.cwd.clone()).await {
            let db = store.clone();
            let key = id.to_owned();
            let run = run.clone();
            tauri::async_runtime::spawn_blocking(move || {
                host_team::baseline(&db, &key, &run, before)
            })
            .await
            .map_err(database)??;
        }
    }
    let current = read(app, id).await?;
    if !launch_allowed(&current, &run) {
        return Ok(());
    }
    if let Some(role) = current
        .spec
        .team
        .tasks
        .iter()
        .find(|t| t.id == launch.attempt.task_id)
        .map(|t| &t.role_id)
    {
        if let Some(member) = current.spec.members.iter().find(|m| m.id == *role) {
            launch.request.permission_mode = member.request.permission_mode;
        }
    }
    if crate::run_agent(app.clone(), app.state::<crate::Hub>(), launch.request)
        .await
        .is_err()
    {
        let db = store.clone();
        let key = id.to_owned();
        let run = run.clone();
        let records = tauri::async_runtime::spawn_blocking(move || {
            host_team::finish(
                &db,
                &key,
                &run,
                TurnResult {
                    status: "failed".into(),
                    text: String::new(),
                    thread: None,
                    goal: None,
                },
            )
        })
        .await
        .map_err(database)??;
        host_execution::publish(app, records);
    }
    // A control command may race the final registration in run_agent.
    if !launch_allowed(&read(app, id).await?, &run) {
        let _ = crate::stop_agent(app.state::<crate::Hub>(), run).await;
    }
    Ok(())
}
fn launch_allowed(value: &Workflow, run: &str) -> bool {
    !value.cleared
        && value.spec.team.status == "active"
        && value.active.iter().any(|a| a.run_id == run)
}
async fn capture(
    app: &AppHandle,
    store: &HostStore,
    value: &Workflow,
    a: &host_team::Attempt,
    previous: Option<&str>,
) -> Option<String> {
    let task = value.spec.team.tasks.iter().find(|t| t.id == a.task_id)?;
    if task.access != "write" {
        return None;
    }
    let before = a.baseline.as_ref()?;
    let cwd = &value
        .spec
        .members
        .iter()
        .find(|m| m.id == task.role_id)?
        .request
        .cwd;
    let after = crate::git_changes(cwd.clone()).await.ok()?;
    let mut files = host_execution::file_delta(before, &after);
    if !task.paths.is_empty() {
        files.retain(|file| {
            let Some(path) = file["path"].as_str() else {
                return false;
            };
            task.paths.iter().any(|scope| {
                let normalized = scope
                    .replace('\\', "/")
                    .split('/')
                    .filter(|part| !part.is_empty() && *part != ".")
                    .collect::<Vec<_>>()
                    .join("/");
                let prefix = normalized
                    .split(['*', '?', '[', '{'])
                    .next()
                    .unwrap_or("")
                    .trim_end_matches('/');
                prefix.is_empty() || path == prefix || path.starts_with(&(prefix.to_owned() + "/"))
            })
        });
    }
    let data = json!({"runId":a.run_id,"files":files});
    let digest = fingerprint(&data);
    if previous == Some(&digest) {
        return Some(digest);
    }
    let db = store.clone();
    let id = value.spec.team.id.clone();
    let session = value.spec.session_id.clone();
    let records = tauri::async_runtime::spawn_blocking(move || {
        let mut db = db.connection()?;
        let tx = db.transaction().map_err(database)?;
        let e = event(&tx, &id, &session, "team.files", data, now())?;
        tx.commit().map_err(database)?;
        Ok::<_, String>(vec![e])
    })
    .await
    .ok()?
    .ok()?;
    host_execution::publish(app, records);
    Some(digest)
}
#[tauri::command]
pub async fn host_team_start(
    app: AppHandle,
    state: State<'_, crate::Hub>,
    spec: host_team::Spec,
) -> Result<Value, String> {
    let db = state.host.clone();
    let (value, events) =
        tauri::async_runtime::spawn_blocking(move || host_team::submit(&db, spec))
            .await
            .map_err(database)??;
    let id = value.spec.team.id.clone();
    host_execution::publish(&app, events);
    start(app, id);
    Ok(value.view())
}
#[tauri::command]
pub async fn host_team_list(state: State<'_, crate::Hub>) -> Result<Vec<Value>, String> {
    let db = state.host.clone();
    tauri::async_runtime::spawn_blocking(move || {
        Ok(host_team::list(&db)?.iter().map(Workflow::view).collect())
    })
    .await
    .map_err(database)?
}
#[tauri::command]
pub async fn host_team_control(
    app: AppHandle,
    state: State<'_, crate::Hub>,
    command_id: String,
    id: String,
    session_id: String,
    action: String,
    user: Option<Value>,
) -> Result<Value, String> {
    let db = state.host.clone();
    let stop_members = ["pause", "clear"].contains(&action.as_str());
    let (value, events) = tauri::async_runtime::spawn_blocking(move || {
        host_team::control(&db, &command_id, &id, &session_id, &action, user)
    })
    .await
    .map_err(database)??;
    host_execution::publish(&app, events);
    if stop_members {
        stop(&app, &value).await;
    }
    start(app, value.spec.team.id.clone());
    Ok(value.view())
}
#[tauri::command]
pub async fn host_team_respond(
    app: AppHandle,
    state: State<'_, crate::Hub>,
    command_id: String,
    id: String,
    session_id: String,
    response: host_team::governance::Response,
) -> Result<Value, String> {
    let db = state.host.clone();
    let (value, events) = tauri::async_runtime::spawn_blocking(move || {
        host_team::governance::respond(&db, &command_id, &id, &session_id, response)
    })
    .await
    .map_err(database)??;
    host_execution::publish(&app, events);
    start(app, value.spec.team.id.clone());
    Ok(value.view())
}
