//! One host actor per team. Launch intents and transcript events are durable;
//! in-flight CLI work is reconciled, never implicitly replayed after restart.
use crate::{
    git_change_watch::Watch,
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
#[cfg(feature = "desktop")]
use tauri::{AppHandle, Emitter, Manager, State};
use crate::worker_host::{Host, Services};
use tokio::sync::{Mutex, Notify};
#[derive(Default)]
pub struct Runtime {
    workers: Mutex<HashSet<String>>,
    pub changed: Notify,
}
pub fn start(app: Host, id: String) {
    let runtime = app.team();
    crate::worker_host::spawn(async move {
        if !runtime.workers.lock().await.insert(id.clone()) {
            runtime.changed.notify_waiters();
            return;
        }
        if drive(&app, &id).await.is_err() {
            let db = app.store();
            let key = id.clone();
            if let Ok(Ok((value, events))) =
                tokio::task::spawn_blocking(move || host_team::fail(&db, &key)).await
            {
                host_execution::publish(&app, events);
                stop(&app, &value).await;
            }
        }
        runtime.workers.lock().await.remove(&id);
        let db = app.store();
        let key = id.clone();
        let needs = tokio::task::spawn_blocking(move || host_team::get(&db, &key))
            .await
            .ok()
            .and_then(Result::ok)
            .is_some_and(|v| !v.active.is_empty() || !v.cleared && v.spec.team.status == "active");
        if needs {
            start(app, id);
        }
    });
}
async fn stop(app: &Host, value: &Workflow) {
    for a in &value.active {
        let _ = app.stop(a.run_id.clone()).await;
    }
}
async fn read(app: &Host, id: &str) -> Result<Workflow, String> {
    let db = app.store();
    let id = id.to_owned();
    tokio::task::spawn_blocking(move || host_team::get(&db, &id))
        .await
        .map_err(database)?
}
async fn drive(app: &Host, id: &str) -> Result<(), String> {
    let store = app.store();
    let runtime = app.team();
    let mut samples: HashMap<String, (Option<Watch>, Option<String>)> = HashMap::new();
    let mut launches = tokio::task::JoinSet::<Result<Option<(String, Watch)>, String>>::new();
    let mut handoffs = tokio::task::JoinSet::new();
    loop {
        while let Some(result) = launches.try_join_next() {
            if let Some((run, watch)) = result.map_err(database)?? {
                samples.insert(run, (Some(watch), None));
            }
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
                .runs()
                .lock()
                .await
                .get(&a.run_id)
                .cloned();
            if let Some(process) = process {
                if a.baseline.is_some() && launches.is_empty() {
                    if let std::collections::hash_map::Entry::Vacant(slot) =
                        samples.entry(a.run_id.clone())
                    {
                        slot.insert((Watch::new(process.request.cwd.clone()).await, None));
                    }
                }
                let scoped=value.task_guidance.iter().find(|g|g.attempt_id==a.run_id&&g.task_id==a.task_id&&g.state=="queued").cloned();
                if let Some(guidance)=scoped {
                    if process.checkpoint_ready().await&&process.checkpoint_safe() {
                        let db=store.clone();let key=id.to_owned();let guidance_id=guidance.id.clone();
                        let (claimed,events)=tokio::task::spawn_blocking(move||host_team::collaboration::guidance_state(&db,&key,&guidance_id,"queued","steering")).await.map_err(database)??;
                        host_execution::publish(app,events);
                        if claimed {
                            let app=app.clone();let db=store.clone();let key=id.to_owned();let process=process.clone();
                            handoffs.spawn(async move {
                                let attachments=guidance.message["attachments"].as_array().into_iter().flatten().filter_map(|a|serde_json::from_value(a.clone()).ok()).collect();
                                let text=format!("用户只针对你当前任务 {} 的补充：\n{}\n保持其他角色任务和全局调度不变。按最新补充继续本任务，说明如何落实；不自行扩派或重复已完成外部写入。",guidance.task_id,host_team::collaboration::guidance_text(&guidance.message));
                                let delivered=crate::engine::steer(process.clone(),text,attachments).await;
                                let next=if delivered.is_ok(){"steered"}else{"delivery-uncertain"};
                                let guidance_id=guidance.id.clone();
                                if let Ok(Ok((_,events)))=tokio::task::spawn_blocking(move||host_team::collaboration::guidance_state(&db,&key,&guidance_id,"steering",next)).await {host_execution::publish(&app,events);}
                                if delivered.is_err() {process.emit("notice",json!({"code":"task_guidance_queued","message":"本任务补充投递未确认，已持久保存；将在本任务阶段接续中使用，未调整其他任务"}));}
                            });
                        }
                    }
                }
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
                    let claimed = tokio::task::spawn_blocking(move || {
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
            let (result, startup_timeout) = tokio::task::spawn_blocking(move || {
                if inactive && db.get(&run)?.is_none() {
                    return Ok((Some(TurnResult {
                        status: "cancelled".into(),
                        text: String::new(),
                        thread: None,
                        goal: None,
                    }), false));
                }
                let result = db.execution_result(&run)?;
                let startup_timeout = result.as_ref().is_some_and(|r| r.status == "failed" && r.thread.is_none())
                    && host_team::deveco_startup_timed_out(&db, &run)?;
                Ok::<_, String>((result, startup_timeout))
            })
            .await
            .map_err(database)??;
            if startup_timeout {
                let db = store.clone();
                let key = id.to_owned();
                let run = a.run_id.clone();
                let result = result.expect("startup timeout has a terminal receipt");
                let records = tokio::task::spawn_blocking(move || {
                    host_team::finish_deveco_startup_timeout(&db, &key, &run, result)
                }).await.map_err(database)??;
                host_execution::publish(app, records);
                reconciled = true;
                continue;
            }
            if result.is_some() {
                let prior = samples.get(&a.run_id).and_then(|(_, digest)| digest.as_deref());
                capture(app, &store, &value, a, prior, Instant::now()).await;
            } else if let Some((Some(watch), digest)) = samples.get_mut(&a.run_id) {
                if let Some(since) = watch.take_due() {
                    *digest = capture(app, &store, &value, a, digest.as_deref(), since).await;
                }
            }
            if let Some(result) = result {
                let db = store.clone();
                let key = id.to_owned();
                let run = a.run_id.clone();
                let capture_result = result.clone();
                let capture_error = match tokio::task::spawn_blocking(move || {
                    host_team::collaboration::capture(&db, &key, &run, &capture_result)
                }).await.map_err(database)? {
                    Ok(records) => {
                        host_execution::publish(app, records);
                        None
                    }
                    Err(error) => Some(format!("无法保存本次成果的快照：{error}。请检查保留的工作副本。")),
                };
                let db = store.clone();
                let key = id.to_owned();
                let run = a.run_id.clone();
                let records = tokio::task::spawn_blocking(move || {
                    match capture_error {
                        Some(error) => host_team::finish_after_capture_failure(&db, &key, &run, result, &error),
                        None => host_team::finish(&db, &key, &run, result),
                    }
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
                tokio::task::spawn_blocking(move || host_team::dispatch(&db, &key))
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
                if let Some(result) = result {
                    if let Some((run, watch)) = result.map_err(database)?? {
                        samples.insert(run, (Some(watch), None));
                    }
                }
            },
            _ = wake => {},
            _ = tokio::time::sleep(Duration::from_millis(300)) => {}
        }
    }
}
/// The actor owns reservations; this future owns only preparation and launch.
/// Recheck after preparation so pause/clear cannot resurrect a cancelled slot.
async fn launch_member(
    app: &Host,
    id: &str,
    mut launch: host_team::Launch,
) -> Result<Option<(String, Watch)>, String> {
    let store = app.store();
    let run = launch.attempt.run_id.clone();
    let current = read(app, id).await?;
    if !launch_allowed(&current, &run) {
        return Ok(None);
    }
    let db = store.clone();
    let key = id.to_owned();
    let preparing_run = run.clone();
    let prepared = tokio::task::spawn_blocking(move || {
        host_team::collaboration::prepare(&db, &key, &preparing_run)
    }).await.map_err(database)?;
    match prepared {
        Ok(Some(prepared)) => {
            let original = launch.request.cwd.clone();
            launch.request.cwd = prepared.target.working_directory.clone();
            // Provider instructions can contain project rules and explicit
            // directory references captured before isolation was prepared.
            // Rebase project-local paths to this execution's actual copy;
            // resources outside the project keep their explicit authorization.
            rebase_project_resources(&mut launch.request, &original);
            launch.request.prompt=rebase_project_references(&launch.request.prompt,&original,&launch.request.cwd);
            launch.request.prompt = launch.request.prompt.replace(
                &format!("以 {original} 解析相对路径"),
                &format!("以 {} 解析相对路径", launch.request.cwd),
            );
            if prepared.target.workcopy_id.starts_with("source-readonly-") {
                launch.request.prompt.push_str("\n\n## 本次只读位置\n本任务读取原授权项目，仅允许只读分析；项目可能有用户未提交改动，不能提交、修改、重置或把该现场当成不可变代码交付。需要写代码时先由宿主创建独立任务与工作副本。\n");
            } else {launch.request.prompt.push_str(&format!(
                "\n\n## 本次实际工作副本\n本次执行 {} 使用独立工作目录 {}，输入 Git 版本 {}。相关依赖成果已整合在此目录。相对路径以此目录为准；不要写回原项目或其他执行的工作副本。交付 artifacts 继续用此工作副本内相对路径，宿主记录实际来源与版本。",
                run, launch.request.cwd, prepared.target.input_commit
            ));}
            host_execution::publish(app, prepared.events);
        }
        Ok(None) => {}
        Err(error) => {
            let db = store.clone();
            let key = id.to_owned();
            let failed_run = run.clone();
            let records = tokio::task::spawn_blocking(move || {
                host_team::finish_unstarted(&db, &key, &failed_run, &format!("未启动执行：{error}"))
            }).await.map_err(database)??;
            host_execution::publish(app, records);
            return Ok(None);
        }
    }
    let current = read(app, id).await?;
    if !launch_allowed(&current, &run) { return Ok(None); }
    let mut watch = None;
    if current
        .spec
        .team
        .tasks
        .iter()
        .any(|t| t.id == launch.attempt.task_id && t.access == "write")
    {
        watch = Watch::new(launch.request.cwd.clone()).await;
        if let Ok(before) = crate::git_change_baseline(launch.request.cwd.clone()).await {
            let db = store.clone();
            let key = id.to_owned();
            let run = run.clone();
            tokio::task::spawn_blocking(move || {
                host_team::baseline(&db, &key, &run, before)
            })
            .await
            .map_err(database)??;
        } else {
            watch = None;
        }
    }
    let current = read(app, id).await?;
    if !launch_allowed(&current, &run) {
        return Ok(None);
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
    let db=store.clone();let key=id.to_owned();let checking_run=run.clone();
    let (allowed,events)=tokio::task::spawn_blocking(move||host_team::role_policy::check_launch(&db,&key,&checking_run)).await.map_err(database)??;
    host_execution::publish(app,events);
    if !allowed {return Ok(None);}
    if app.run(launch.request)
        .await
        .is_err()
    {
        let db = store.clone();
        let key = id.to_owned();
        let run = run.clone();
        let records = tokio::task::spawn_blocking(move || {
            host_team::finish_unstarted(
                &db,
                &key,
                &run,
                "Agent 启动失败，请检查角色绑定的 Agent、模型配置和执行目录后继续。",
            )
        })
        .await
        .map_err(database)??;
        host_execution::publish(app, records);
    }
    // A control command may race the final registration in run_agent.
    if !launch_allowed(&read(app, id).await?, &run) {
        let _ = app.stop(run).await;
        return Ok(None);
    }
    Ok(watch.map(|watch| (run, watch)))
}
fn launch_allowed(value: &Workflow, run: &str) -> bool {
    !value.cleared
        && value.spec.team.status == "active"
        && value.active.iter().any(|a| a.run_id == run)
}

fn rebase_project_references(text:&str,source:&str,target:&str)->String {
    let mut result=String::with_capacity(text.len());
    let mut offset=0;
    for (at,_) in text.match_indices(source) {
        let end=at+source.len();
        let prior=text[..at].chars().next_back();
        let next=text[end..].chars().next();
        let before=prior.is_none_or(|c|c.is_whitespace()||matches!(c,'"'|'\''|'`'|'('|'['|'{'|'<'|'='|':'|'：'));
        let after=next.is_none_or(|c|c.is_whitespace()||matches!(c,'/'|'\\'|'"'|'\''|'`'|')'|']'|'}'|'>'|','|'，'|'。'|';'|'；'|':'|'：'));
        if before&&after {result.push_str(&text[offset..at]);result.push_str(target);offset=end;}
    }
    result.push_str(&text[offset..]);result
}

fn rebase_project_resources(request: &mut crate::types::RunRequest, source: &str) {
    request.instructions = rebase_project_instructions(&request.instructions, source, &request.cwd);
    if let Some(file) = &mut request.project_file {
        if let Some(mapped) = rebase_project_file(file, source, &request.cwd) {
            *file = mapped;
        }
    }
}

#[cfg(windows)]
fn windows_relative<'a>(path: &'a std::path::Path, root: &std::path::Path) -> Option<&'a std::path::Path> {
    use std::path::{Component::Prefix, Prefix::*};
    let mut parts = path.components();
    let mut roots = root.components();
    let (Some(Prefix(a)), Some(Prefix(b))) = (parts.next(), roots.next()) else {
        return path.strip_prefix(root).ok();
    };
    match (a.kind(), b.kind()) {
        (Disk(a) | VerbatimDisk(a), Disk(b) | VerbatimDisk(b)) if a.eq_ignore_ascii_case(&b) => {}
        (UNC(a, s) | VerbatimUNC(a, s), UNC(b, t) | VerbatimUNC(b, t))
            if a.eq_ignore_ascii_case(b) && s.eq_ignore_ascii_case(t) => {}
        _ => return None,
    }
    let mut case_differs = false;
    for expected in roots {
        let actual = parts.next()?;
        if actual != expected {
            let (a, b) = (actual.as_os_str(), expected.as_os_str());
            if !a.eq_ignore_ascii_case(b) {
                // Unicode case mappings can expand (ß -> SS). They only select
                // candidates; the real directory identity is checked below.
                let (a, b) = (a.to_str()?, b.to_str()?);
                if (a.is_ascii() && b.is_ascii()) || a.to_uppercase() != b.to_uppercase() {
                    return None;
                }
            }
            case_differs = true;
        }
    }
    // Only verify the root. The requested file itself may not exist yet.
    if case_differs {
        let parent = path.ancestors().nth(parts.clone().count())?;
        if parent.canonicalize().ok()? != root.canonicalize().ok()? {
            return None;
        }
    }
    Some(parts.as_path())
}

fn rebase_project_file(path: &str, source: &str, target: &str) -> Option<String> {
    #[cfg(windows)]
    {
        use std::path::{Component, Path};
        let (path, source, target) = (Path::new(path), Path::new(source), Path::new(target));
        let relative = windows_relative(path, source)?;
        if windows_relative(target, source).is_some_and(|p| !p.as_os_str().is_empty())
            && windows_relative(path, target).is_some()
        {
            return None;
        }
        if relative.as_os_str().is_empty() {
            return Some(target.to_string_lossy().into_owned());
        }
        if !relative.components().all(|c| matches!(c, Component::Normal(_))) {
            return None;
        }
        Some(target.join(relative).to_string_lossy().into_owned())
    }
    #[cfg(not(windows))]
    {
        let suffix = path.strip_prefix(source)?;
        (suffix.is_empty() || suffix.starts_with('/')).then(|| format!("{target}{suffix}"))
    }
}

#[cfg(not(windows))]
use self::rebase_project_references as rebase_project_instructions;

// Both the desktop composer and Host serialize these paths as JSON strings.
// Interpret only their generated fields, never arbitrary quoted text in a user prompt.
#[cfg(windows)]
fn rebase_project_instructions(text: &str, source: &str, target: &str) -> String {
    if source == target {
        return text.to_owned();
    }
    let mut output = String::with_capacity(text.len());
    let mut heading = "";
    for line in text.split_inclusive('\n') {
        if line.starts_with("## ") || line.trim().is_empty() {
            heading = line.trim_end();
        }
        let paths = match heading {
            "## 项目范围" => line
                .strip_prefix("- 用户引用的项目目录：")
                .or_else(|| line.strip_prefix("- 当前会话以文件 ")),
            "## 当前任务的工作目录" => line.strip_prefix("- ").and_then(|item| {
                let (name, _) = item.split_once('"')?;
                name.ends_with('：').then(|| &item[name.len()..])
            }),
            _ => None,
        };
        let Some(mut rest) = paths else {
            if line.contains(source) {
                output.push_str(&rebase_project_references(line, source, target));
            } else {
                output.push_str(line);
            }
            continue;
        };
        output.push_str(&line[..line.len() - rest.len()]);
        // Directory names may themselves contain the list separator.
        while rest.starts_with('"') {
            let mut strings = serde_json::Deserializer::from_str(rest).into_iter::<String>();
            let Some(Ok(path)) = strings.next() else {
                break;
            };
            let (original, suffix) = rest.split_at(strings.byte_offset());
            if let Some(mapped) = rebase_project_file(&path, source, target) {
                output.push_str(&serde_json::json!(mapped).to_string());
            } else {
                output.push_str(original);
            }
            rest = suffix;
            let Some(next) = rest.strip_prefix('、') else {
                break;
            };
            output.push('、');
            rest = next;
        }
        output.push_str(rest);
    }
    output
}

#[cfg(test)]
mod collaboration_path_tests {
    use super::rebase_project_references;
    #[test]
    fn project_output_paths_follow_the_actual_workcopy_without_rewriting_neighbor_paths() {
        let source="/tmp/project";
        let text="在 /tmp/project/out/result.md 写入。规则目录：/tmp/project/rules；外部 /tmp/project-sibling/input；根 `/tmp/project`。";
        let actual=rebase_project_references(text,source,"/private/workcopy");
        assert!(actual.contains("/private/workcopy/out/result.md"));
        assert!(actual.contains("/private/workcopy/rules"));
        assert!(actual.contains("/tmp/project-sibling/input"));
        assert!(actual.contains("`/private/workcopy`"));
    }

    #[cfg(windows)]
    #[test]
    fn windows_workcopy_rebases_only_local_paths_in_generated_fields() {
        use serde_json::json;
        let source = r"D:\项目 A";
        let target = r"D:\协作 B";
        let instructions = |root: &str| {
            let child = json!(format!(r"{root}\docs、资料"));
            let file = json!(format!(r"{root}\文件.txt"));
            let neighbor = json!(r"D:\项目 A-old\docs");
            let original = json!(source);
            let directory = json!(root);
            format!(
                "## 角色与职责\n保留示例 {original}\n\n\
                 ## 当前任务的工作目录\n- 项目：主目录：{directory}\n- 依赖：{neighbor}\n\n\
                 ## 项目范围\n- 当前会话以文件 {file} 为起点。\n\
                 - 用户引用的项目目录：{child}、{neighbor}、{directory}。按任务需要读取。"
            )
        };
        let actual = super::rebase_project_instructions(&instructions(source), source, target);
        assert_eq!(actual, instructions(target));
        assert_eq!(super::rebase_project_instructions(&actual, source, target), actual);
        assert_eq!(
            super::rebase_project_file(r"D:\项目 A\文件.txt", source, target).as_deref(),
            Some(r"D:\协作 B\文件.txt")
        );
        assert!(super::rebase_project_file(r"D:\项目 A\..\other", source, target).is_none());
        assert!(super::rebase_project_file(r"D:\项目 A-old\docs", source, target).is_none());
    }

    #[cfg(windows)]
    #[test]
    fn unc_aliases_respect_share_boundaries_and_nested_workcopies() {
        let plain = r"\\server\share\project";
        let verbatim = r"\\?\UNC\server\share\project";
        let copy = r"\\server\share\project\copy";
        for (source, alias) in [(plain, verbatim), (verbatim, plain)] {
            let mapped = super::rebase_project_file(&format!(r"{alias}\new.txt"), source, copy);
            assert_eq!(mapped.as_deref(), Some(r"\\server\share\project\copy\new.txt"));
            assert!(super::rebase_project_file(&mapped.unwrap(), source, copy).is_none());
            assert!(super::rebase_project_file(r"\\server\share-old\project\new.txt", source, copy).is_none());
        }
    }

    #[cfg(windows)]
    #[test]
    fn unicode_root_aliases_require_the_same_directory_for_pending_files() {
        use std::fs;
        let temp = std::env::temp_dir().join(format!("lumo-unicode-{}", uuid::Uuid::new_v4()));
        let copy = temp.join("copy");
        for (source, alias) in [("Équipe", "équipe"), ("Straße", "STRASSE"), ("Équipe", "équipe-old")] {
            let source = temp.join(source);
            let alias = temp.join(alias);
            fs::create_dir_all(&source).unwrap();
            fs::create_dir_all(&alias).unwrap();
            let pending = alias.join("out").join("new.txt");
            let mapped = super::rebase_project_file(
                pending.to_str().unwrap(), source.to_str().unwrap(), copy.to_str().unwrap(),
            );
            // Case-sensitive volumes can hold both spellings as separate directories.
            if fs::canonicalize(&source).unwrap() == fs::canonicalize(&alias).unwrap() {
                assert_eq!(mapped.as_deref(), copy.join("out").join("new.txt").to_str());
            } else {
                assert!(mapped.is_none());
            }
        }
        fs::remove_dir_all(temp).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn picker_paths_and_project_file_follow_the_final_workcopy() {
        use serde_json::json;
        use std::fs;
        let temp = std::env::temp_dir().join(format!("lumo-rebase-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&temp).unwrap();
        let temp = dunce::canonicalize(&temp).unwrap();
        let source = temp.join("Project A");
        let target = temp.join("copy");
        let neighbor = temp.join("Project A-old");
        fs::create_dir_all(source.join("资料")).unwrap();
        fs::create_dir_all(&target).unwrap();
        fs::create_dir_all(&neighbor).unwrap();
        fs::write(source.join("a.txt"), b"data").unwrap();
        // inspect_attachment_path returns std::fs::canonicalize, including the verbatim prefix.
        let selected = fs::canonicalize(source.join("资料")).unwrap();
        let file = fs::canonicalize(source.join("a.txt")).unwrap();
        let external = fs::canonicalize(neighbor).unwrap();
        let instructions = |dir, file| format!(
            "## 项目范围\n- 当前会话以文件 {} 为起点。\n- 用户引用的项目目录：{}、{}。",
            json!(file), json!(dir), json!(external)
        );
        let mut request: crate::types::RunRequest = serde_json::from_value(json!({
            "runId": "r", "sessionId": "s", "cwd": target, "prompt": "",
            "agent": {"id": "a", "name": "A", "command": "a", "args": [], "protocol": "acp"},
            "instructions": instructions(selected, file.clone()), "projectFile": file
        })).unwrap();
        super::rebase_project_resources(&mut request, source.to_str().unwrap());
        assert_eq!(request.instructions, instructions(target.join("资料"), target.join("a.txt")));
        assert_eq!(request.project_file.as_deref(), target.join("a.txt").to_str());

        let alternate = temp.join("project a");
        let future = alternate.join("out").join("new.txt");
        let mapped = super::rebase_project_file(
            future.to_str().unwrap(), source.to_str().unwrap(), target.to_str().unwrap(),
        );
        if fs::canonicalize(&alternate).ok() == fs::canonicalize(&source).ok() {
            assert_eq!(mapped.as_deref(), target.join("out").join("new.txt").to_str());
        } else {
            assert!(mapped.is_none());
        }
        fs::remove_dir_all(temp).unwrap();
    }
}
async fn capture(
    app: &Host,
    store: &HostStore,
    value: &Workflow,
    a: &host_team::Attempt,
    previous: Option<&str>,
    since: Instant,
) -> Option<String> {
    let task = value.spec.team.tasks.iter().find(|t| t.id == a.task_id)?;
    if task.access != "write" {
        return None;
    }
    let before = a.baseline.as_ref()?;
    let template_cwd = &value
        .spec
        .members
        .iter()
        .find(|m| m.id == task.role_id)?
        .request
        .cwd;
    let cwd = host_team::collaboration::actual_target(value, &a.run_id)
        .map(|target| &target.working_directory).unwrap_or(template_cwd);
    let after = crate::git_changes_since(cwd.clone(), since).await.ok()?;
    app.observed_git(cwd);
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
    let data = json!({"runId":a.run_id,"workingDirectory":cwd,"files":files});
    let digest = fingerprint(&data);
    if previous == Some(&digest) {
        return Some(digest);
    }
    let db = store.clone();
    let id = value.spec.team.id.clone();
    let session = value.spec.session_id.clone();
    let records = tokio::task::spawn_blocking(move || {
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
#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn host_team_start(
    app: AppHandle,
    state: State<'_, crate::Hub>,
    spec: host_team::Spec,
) -> Result<Value, String> {
    let db = state.host.clone();
    let (value, events) =
        tokio::task::spawn_blocking(move || host_team::submit(&db, spec))
            .await
            .map_err(database)??;
    let id = value.spec.team.id.clone();
    host_execution::publish(&app, events);
    start(app, id);
    Ok(value.view())
}
#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn host_team_list(state: State<'_, crate::Hub>) -> Result<Vec<Value>, String> {
    let db = state.host.clone();
    tokio::task::spawn_blocking(move || {
        Ok(host_team::list(&db)?.iter().map(Workflow::view).collect())
    })
    .await
    .map_err(database)?
}
#[cfg(feature = "desktop")]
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
    let _ = state;
    team_control(app, command_id, id, session_id, action, user).await
}

#[cfg(test)]
mod control_tests;

fn apply_team_control(
    db: &HostStore,
    command_id: &str,
    id: &str,
    session_id: &str,
    action: &str,
    user: Option<Value>,
) -> Result<(Workflow, Vec<crate::host_store::StoredEvent>, bool), String> {
    let (value, events) = host_team::control(db, command_id, id, session_id, action, user)?;
    // A fresh control writes team.state. A replay returns the CURRENT workflow
    // without events, potentially including runs started after a later resume.
    let stop_members = !events.is_empty() && matches!(action, "pause" | "clear");
    Ok((value, events, stop_members))
}

pub async fn team_control(
    app: Host,
    command_id: String,
    id: String,
    session_id: String,
    action: String,
    user: Option<Value>,
) -> Result<Value, String> {
    let db = app.store();
    let (value, events, stop_members) = tokio::task::spawn_blocking(move || {
        apply_team_control(&db, &command_id, &id, &session_id, &action, user)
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
#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn host_team_respond(
    app: AppHandle,
    state: State<'_, crate::Hub>,
    command_id: String,
    id: String,
    session_id: String,
    response: host_team::governance::Response,
) -> Result<Value, String> {
    let _ = state;
    team_respond(app, command_id, id, session_id, response).await
}

pub async fn team_respond(
    app: Host,
    command_id: String,
    id: String,
    session_id: String,
    response: host_team::governance::Response,
) -> Result<Value, String> {
    let db = app.store();
    let (value, events) = tokio::task::spawn_blocking(move || {
        host_team::governance::respond(&db, &command_id, &id, &session_id, response)
    })
    .await
    .map_err(database)??;
    host_execution::publish(&app, events);
    start(app, value.spec.team.id.clone());
    Ok(value.view())
}
