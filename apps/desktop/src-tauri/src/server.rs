//! Standalone execution host. The profile lease covers recovery, all writes,
//! and orderly shutdown. Local clients use the desktop's loopback protocol.
use crate::{
    checkpoints, cli_install,
    diagnostics::Diagnostics,
    engine, host_authority, host_execution, host_profile, host_queue, host_queue_runtime,
    host_snapshot,
    host_store::{Claim, HostStore, StoredEvent},
    host_team, host_team_runtime,
    host_transport::{self, Endpoint},
    installations::Installations,
    remote_tasks,
    types::{Agent, RunRequest},
    worker_host::Services,
};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::Arc,
};
use tokio::{net::TcpListener, sync::Mutex};

pub(crate) struct Server {
    root: PathBuf,
    file: PathBuf,
    store: HostStore,
    save: Arc<Mutex<()>>,
    lifecycle: Mutex<()>,
    checkpoint_ops: Mutex<()>,
    runs: Mutex<HashMap<String, Arc<engine::Process>>>,
    queue: Arc<host_queue_runtime::Runtime>,
    execution: Arc<host_execution::Runtime>,
    task_automation: Arc<crate::task_inbox::automation::Runtime>,
    concierge: crate::task_inbox::concierge::runtime::Scheduler,
    team: Arc<host_team_runtime::Runtime>,
    diagnostics: Diagnostics,
    installations: Installations,
    pub(crate) notifications: crate::notifications::Notifications,
    path: String,
    pub(crate) remote: crate::server_remote::Relay,
}

fn hydrate_checkpoint_source(store: &HostStore, snapshot: &mut Value) -> Result<(), String> {
    let mut db = store.connection()?;
    let read = db.transaction().map_err(|error| error.to_string())?;
    for session in snapshot["sessions"]
        .as_array_mut()
        .ok_or("会话列表不可用")?
    {
        remote_tasks::conversation::hydrate(&read, session)?;
    }
    Ok(())
}

pub(crate) fn checkpoint_source(file: &Path, store: &HostStore) -> Result<Value, String> {
    let mut snapshot = host_snapshot::load(file, store)?;
    hydrate_checkpoint_source(store, &mut snapshot)?;
    Ok(snapshot)
}

pub(crate) fn checkpoint_publication(
    file: &Path,
    store: &HostStore,
) -> Result<(Value, Value, u64), String> {
    let head = store.head()?;
    let saved = host_snapshot::load(file, store)?;
    let mut view = saved.clone();
    hydrate_checkpoint_source(store, &mut view)?;
    if store.head()? != head {
        return Err("宿主执行记录已更新，请重新检查恢复状态".into());
    }
    Ok((view, saved, head))
}

impl Server {
    fn open(root: &Path) -> Result<Self, String> {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(root, std::fs::Permissions::from_mode(0o700))
                .map_err(|error| error.to_string())?;
        }
        let path = crate::shell_path();
        let file = crate::data_home::initialize(root, root)?;
        if !file.is_file() {
            let search = cli_install::managed_path(root, &path);
            let agents = crate::server_settings::discover(&search);
            crate::storage::save(
                &file,
                &json!({
                    "version":1,"sessions":[],"workspaces":[],"agents":agents,"profiles":[],
                    "roles":[],"resources":[],"plugins":[],"hostEventCursor":0,
                    "hostSessionRevision":0,"activeSession":"","activeWorkspace":""
                }),
            )?;
        }
        let store = HostStore::open(&root.join("host-runtime"))?;
        crate::task_inbox::schema(&store)?;
        store.recover_interrupted()?;
        store.execution_schema()?;
        store.execution_recover()?;
        host_queue::schema(&store)?;
        crate::session_tools::assignment::schema(&store)?;
        crate::server_workflows::schema(&store)?;
        host_team::schema(&store)?;
        host_team::recover(&store)?;
        host_queue_runtime::recover(&store)?;
        checkpoints::schema(&store)?;
        checkpoints::recover(&store)?;
        remote_tasks::initialize(&store)?;
        let mut snapshot = host_snapshot::load_compact(&file, &store)?;
        if crate::host_store::projection_cursor(&snapshot)?.is_none() {
            snapshot["hostEventCursor"] = json!(store.head()?);
            host_snapshot::save(&file, &store, &mut snapshot)?;
        }
        Ok(Self {
            root: root.to_owned(),
            file,
            store,
            path,
            diagnostics: Diagnostics::new(root.to_owned()),
            remote: crate::server_remote::Relay::new(root),
            notifications: crate::notifications::Notifications::new(root.to_owned()),
            installations: Installations::open(&root.join("installation-tasks"))?,
            save: Default::default(),
            lifecycle: Default::default(),
            checkpoint_ops: Default::default(),
            runs: Default::default(),
            queue: Default::default(),
            execution: Default::default(),
            task_automation: Default::default(),
            concierge: Default::default(),
            team: Default::default(),
        })
    }

    pub(crate) async fn discover_models(
        &self,
        mut agent: Agent,
        cwd: Option<String>,
        reasoning_model: Option<String>,
    ) -> Result<Vec<Value>, String> {
        let permit = self.installations.use_cli(&agent.id)?;
        let search = crate::prepare_agent_launch(
            &mut agent,
            &cli_install::managed_path(&self.root, &self.path),
        )
        .await?;
        let cwd = match cwd {
            Some(cwd) => cwd,
            None => {
                let cwd = self.root.join("model-discovery");
                tokio::fs::create_dir_all(&cwd)
                    .await
                    .map_err(|error| error.to_string())?;
                cwd.to_string_lossy().into_owned()
            }
        };
        let state = self.root.join("agent-state").to_string_lossy().into_owned();
        permit
            .run(engine::discover_models(
                agent,
                cwd,
                search,
                Some(state),
                reasoning_model,
            ))
            .await
    }

    pub(crate) async fn approve(
        self: &Arc<Self>,
        run: &str,
        id: &str,
        allow: bool,
        answer: Option<String>,
    ) -> Result<(), String> {
        let process = self
            .runs
            .lock()
            .await
            .get(run)
            .cloned()
            .ok_or("任务已结束")?;
        if crate::task_inbox::automation::defer_answer(self, run, id, allow, answer.clone(), false).await? {
            return Ok(());
        }
        process.approve(id, allow, answer).await
    }

    async fn launch(self: &Arc<Self>, request: RunRequest) -> Result<(), String> {
        let owner = self.clone();
        let (mut request, project_roots, snapshot) = tokio::task::spawn_blocking(move || {
            let _save = owner.save.blocking_lock();
            let snapshot = host_snapshot::load_for_run(&owner.file, &owner.store, &request.session_id)?;
            drop(_save);
            let mut request = request;
            crate::task_inbox::concierge::runtime::prepare(&owner.store, &snapshot, &mut request)?;
            let mut project_roots = Vec::new();
            if !request.knowledge_paths.is_empty() {
                if let Some(session) = snapshot["sessions"].as_array().into_iter().flatten()
                    .find(|session| session["id"] == request.session_id)
                {
                    for project in snapshot["workspaces"].as_array().into_iter().flatten()
                        .filter(|project| project["id"] == session["workspaceId"]
                            || session["workspaceIds"].as_array()
                                .is_some_and(|ids| ids.contains(&project["id"])))
                    {
                        project_roots.extend(crate::host_preparation::project_resource_roots(project)
                            .into_iter().filter_map(|root| root["path"].as_str().map(str::to_owned)));
                    }
                }
            }
            Ok::<_, String>((request, project_roots, snapshot))
        }).await.map_err(|error| error.to_string())??;
        let permit = self.installations.use_cli(&request.agent.id)?;
        let (activity, native_context) =
            checkpoints::admit(self.store.clone(), request.clone()).await?;
        request.mcp_servers.retain(|server| {
            !matches!(
                server["name"].as_str(),
                Some(
                    "lumo_tools"
                        | "lumo_browser"
                        | "lumo_plugins"
                        | "lumo_memory"
                        | "lumo_knowledge"
                )
            )
        });
        if request.agent.protocol != "a2a" {
            let owner = self.clone();
            request = tokio::task::spawn_blocking(move || {
                if let Err(reason) =
                    crate::memory::prepare_with_host(&owner.root,&owner.store,&mut request,snapshot)
                {
                    eprintln!("任务记忆暂不可用：{reason}");
                }
                request
            }).await.map_err(|error| error.to_string())?;
            crate::knowledge::attach(&self.root, &project_roots, &mut request).await?;
        }
        let path = cli_install::managed_path(&self.root, &self.path);
        let key = if request.agent.protocol == "a2a" {
            crate::a2a::stored_credentials(&self.root, &request.agent)?
        } else {
            request
                .profile
                .as_mut()
                .map(|profile| crate::storage::load_model_credentials(&self.root, profile))
                .transpose()
                .map_err(|_| "无法读取模型凭据，请重新保存模型设置")?
        };
        let path = if request.agent.protocol == "a2a" {
            path
        } else {
            crate::prepare_agent_launch(&mut request.agent, &path).await?
        };
        request.state_root = Some(self.root.join("agent-state").to_string_lossy().into_owned());
        if native_context
            .as_ref()
            .is_some_and(|fence| fence.requires_file_refresh())
        {
            request.instructions.push_str(checkpoints::REFRESH_FILES);
        }
        let server = self.clone();
        let checkpoint_request = request.clone();
        let checkpoint_key = key.clone();
        let _lifecycle = self.lifecycle.lock().await;
        let input_guard = tokio::task::spawn_blocking(move || {
            let store = &server.store;
            let request = &checkpoint_request;
            checkpoints::restore::assert_unblocked(store, &request.cwd)?;
            checkpoints::restore::continuation::validate_launch(
                store,
                request,
                checkpoint_key.as_deref(),
            )?;
            let guard = checkpoints::restore::continuation::input_guard(store, request)?;
            let _ = checkpoints::capture(
                store,
                &request.cwd,
                &request.run_id,
                &request.session_id,
                "before",
            );
            checkpoints::context::record_with_key(store, request, checkpoint_key.as_deref(), None)?;
            Ok::<_, String>(guard)
        })
        .await
        .map_err(|error| error.to_string())??;
        let owner = Arc::downgrade(self);
        let updates = owner.clone();
        let publish = crate::host_events::workspace_publication(
            self.store.clone(),
            self.file.clone(),
            self.save.clone(),
            Arc::new(move |event, _| {
                if let Some(owner) = updates.upgrade() {
                    owner.queue.changed.notify_waiters();
                    owner.execution.changed.notify_waiters();
                    owner.team.changed.notify_waiters();
                    if matches!(event.kind.as_str(), "approval" | "approval_resolved") {
                        crate::task_inbox::automation::wake(&owner);
                    }
                }
            }),
            Arc::new(move |events| {
                if let Some(owner) = owner.upgrade() {
                    owner.publish(events);
                }
            }),
        );
        let process = engine::launch_durable(
            request,
            key,
            path,
            self.store.clone(),
            native_context,
            engine::LaunchMode::Turn {
                skydive_tools: false,
            },
            engine::LaunchServices {
                diagnostics: Some(self.diagnostics.clone()),
                app: Some(self.clone()),
            },
            publish,
            |_| {},
        )
        .await?;
        if let Some(guard) = input_guard {
            let _ = process.input_guard.set(guard);
        }
        let _ = process
            .dispatch_guard
            .set(Arc::new(DispatchGate(self.clone())));
        let id = process.request.run_id.clone();
        self.runs.lock().await.insert(id.clone(), process.clone());
        let owner = self.clone();
        tokio::spawn(async move {
            let mut done = process.done.subscribe();
            if let Err(error) = engine::execute(process.clone()).await {
                process.finish(json!({"status":"error","error":error}));
            }
            if !*done.borrow() {
                let _ = done.wait_for(|value| *value).await;
            }
            let store = owner.store.clone();
            let request = process.request.clone();
            let root = owner.root.clone();
            let _ = tokio::task::spawn_blocking(move || {
                if request.agent.protocol != "a2a" {
                    if let Err(reason) = crate::memory::complete(&root, &store, &request.run_id) {
                        eprintln!("本轮记忆暂未汇总：{reason}");
                    }
                }
                let _ = checkpoints::capture(
                    &store,
                    &request.cwd,
                    &request.run_id,
                    &request.session_id,
                    "after",
                );
                if let Some(activity) = activity {
                    activity.complete()?;
                }
                Ok::<_, String>(())
            })
            .await;
            owner.runs.lock().await.remove(&id);
            owner.notify_workers();
            drop(permit);
        });
        Ok(())
    }

    fn notify_workers(self: &Arc<Self>) {
        self.queue.changed.notify_waiters();
        self.execution.changed.notify_waiters();
        self.team.changed.notify_waiters();
        crate::task_inbox::scheduling_changed(self);
    }

    // Validate against the current private projection immediately before a
    // native dispatch. Managed turns require their originating authorization policy.
    async fn authorize(self: &Arc<Self>, request: RunRequest) -> Result<(), String> {
        let owner = self.clone();
        tokio::task::spawn_blocking(move || {
            let _save = owner.save.blocking_lock();
            let db = owner.store.connection()?;
            crate::host_store::ensure_dispatch_open(&db, &request.session_id)?;
            crate::task_inbox::concierge::runtime::guard(&db, &request)?;
            if host_authority::owner(&db, &request.run_id)?.is_some() {
                return Err("此任务需要原工作台的授权策略".into());
            }
            if request.agent.protocol == "a2a"
                && !host_snapshot::load_headers(&owner.file, &owner.store)?["agents"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .any(|agent| {
                        agent["id"] == request.agent.id
                            && agent["protocol"] == "a2a"
                            && agent["a2a"] == json!(request.agent.a2a)
                    })
            {
                return Err("A2A 连接已移除或修改，请重新发送任务".into());
            }
            Ok(())
        })
        .await
        .map_err(|error| error.to_string())?
    }

    fn checkpoint_runtime(&self) -> checkpoints::restore::coordinator::Runtime<'_> {
        checkpoints::restore::coordinator::Runtime {
            store: &self.store,
            file: &self.file,
            path: &self.path,
            operations: &self.checkpoint_ops,
            lifecycle: &self.lifecycle,
            save: &self.save,
        }
    }

    pub(crate) async fn checkpoint(
        self: &Arc<Self>,
        method: &str,
        args: Value,
    ) -> Result<Value, String> {
        use checkpoints::{
            preflight, preview,
            restore::{continuation::recovery, coordinator},
        };
        use remote_tasks::str_arg;
        let owner = self.clone();
        let method = method.to_owned();
        // File recovery completes independently of the controller's connection.
        tokio::spawn(async move {
            let id = || str_arg(&args, "id").map(str::to_owned);
            let sid = || str_arg(&args, "sessionId").map(str::to_owned);
            let run = || str_arg(&args, "runId").map(str::to_owned);
            if method == "task_checkpoint_restore" {
                let view = coordinator::restore(
                    owner.checkpoint_runtime(),
                    id()?,
                    sid()?,
                    run()?,
                    str_arg(&args, "fingerprint")?.into(),
                )
                .await?;
                return serde_json::to_value(view).map_err(|error| error.to_string());
            }
            if method == "task_checkpoint_resolve" {
                let (view, event) = coordinator::resolve(
                    owner.checkpoint_runtime(),
                    id()?,
                    sid()?,
                    run()?,
                    str_arg(&args, "action")?.into(),
                )
                .await?;
                owner.publish(event.into_iter().collect());
                return serde_json::to_value(view).map_err(|error| error.to_string());
            }
            let (operations, lifecycle) = if method == "task_checkpoint_seed_detach" {
                (
                    Some(owner.checkpoint_ops.lock().await),
                    Some(owner.lifecycle.lock().await),
                )
            } else {
                (None, None)
            };
            let save = owner.save.clone().lock_owned().await;
            let app = owner.clone();
            let result = tokio::task::spawn_blocking(move || {
                let _save = save;
                let store = &app.store;
                let sid = || str_arg(&args, "sessionId");
                let run = || str_arg(&args, "runId");
                let optional = |key| {
                    if args[key].is_null() {
                        Ok(None)
                    } else {
                        str_arg(&args, key).map(Some)
                    }
                };
                let value = match method.as_str() {
                    "task_checkpoint_list" => {
                        serde_json::to_value(checkpoints::list(store, sid()?, optional("runId")?)?)
                    }
                    "task_checkpoint_preview" => {
                        serde_json::to_value(preview::preview(store, sid()?, run()?)?)
                    }
                    "task_checkpoint_file" => serde_json::to_value(preview::file(
                        store,
                        sid()?,
                        run()?,
                        str_arg(&args, "path")?,
                    )?),
                    "task_checkpoint_preflight" => {
                        serde_json::to_value(preflight::report(store, &app.file, sid()?, run()?)?)
                    }
                    "task_checkpoint_restores" => serde_json::to_value(coordinator::list(
                        store,
                        optional("sessionId")?.map(str::to_owned),
                        optional("runId")?.map(str::to_owned),
                    )?),
                    "task_checkpoint_seed_pending" => serde_json::to_value(recovery::list(store)?),
                    "task_checkpoint_seed_detach" => {
                        let head = store.head()?;
                        let snapshot = host_snapshot::load(&app.file, store)?;
                        let event = recovery::detach_on(
                            store,
                            &snapshot,
                            str_arg(&args, "id")?,
                            sid()?,
                            run()?,
                            Some(head),
                        )?;
                        app.publish(event.into_iter().collect());
                        Ok(json!({ "ok": true }))
                    }
                    _ => return Err("未知检查点操作".into()),
                };
                value.map_err(|error| error.to_string())
            })
            .await
            .map_err(|error| error.to_string())?;
            drop((operations, lifecycle));
            result
        })
        .await
        .map_err(|error| error.to_string())?
    }

    pub(crate) fn remote_enabled(&self) -> bool {
        self.remote.enabled()
    }

    async fn request(self: Arc<Self>, method: String, args: Value) -> Result<Value, String> {
        match method.as_str() {
            "host.ping" => Ok(json!({"ok":true})),
            "host.describe" => Ok(json!({
                "protocolVersion":1,"pid":std::process::id(),"hostVersion":env!("CARGO_PKG_VERSION"),
                "head":self.store.head()?,"windowVisible":false,"workbenchReady":true,
                "privateDisplay":false,"standalone":true,
                "capabilities":["host_rpc_v1","project_create_v1","event_replay_v1",
                    "remote_tasks_v1","native_composer_v1","native_conversations_v1","task_checkpoints_v1"]
            })),
            "host.activate" => {
                Ok(json!({"activated":false,"pid":std::process::id(),"standalone":true}))
            }
            "notifications.list" => Ok(json!(self.notifications.public_channels().await?)),
            "notifications.save" => {
                let channel = serde_json::from_value(args).map_err(|_| "通知配置无效")?;
                Ok(json!(self.notifications.save_outbound(channel).await?))
            }
            "notifications.remove" => {
                self.notifications.public_delete(args["id"].as_str().ok_or("缺少渠道标识")?).await?;
                Ok(json!({"ok":true}))
            }
            "notifications.test" => {
                self.notifications.test_external(args["id"].as_str().ok_or("缺少渠道标识")?).await?;
                Ok(json!({"ok":true}))
            }
            "agent.discover" | "agent.save" | "profile.save" =>
                crate::server_settings::local(&self, &method, args).await,
            method if method.starts_with("workflow.") =>
                crate::server_workflows::request(&self, method.trim_start_matches("workflow."), args).await,
            method if method.starts_with("plugin.") => {
                crate::server_plugins::local(&self, method.trim_start_matches("plugin."), args).await
            }
            method if method.starts_with("pair.") => {
                self.remote.rpc(self.clone(), method, args).await
            }
            "desktop_workspace" => {
                crate::server_remote::workbench::files::dispatch(&self, args).await
            }
            method if method.starts_with("task_checkpoint_") => self.checkpoint(method, args).await,
            _ => remote_tasks::local_request(&self, &method, args).await,
        }
    }
}

impl Services for Arc<Server> {
    fn store(&self) -> HostStore {
        self.store.clone()
    }
    fn workspace_file(&self) -> PathBuf {
        self.file.clone()
    }
    fn agent_path(&self) -> &str {
        &self.path
    }
    fn task_automation(&self) -> Arc<crate::task_inbox::automation::Runtime> {
        self.task_automation.clone()
    }
    fn concierge(&self) -> &crate::task_inbox::concierge::runtime::Scheduler {
        &self.concierge
    }
    fn save_mutex(&self) -> Arc<Mutex<()>> {
        self.save.clone()
    }
    fn queue(&self) -> Arc<host_queue_runtime::Runtime> {
        self.queue.clone()
    }
    fn execution(&self) -> Arc<host_execution::Runtime> {
        self.execution.clone()
    }
    fn team(&self) -> Arc<host_team_runtime::Runtime> {
        self.team.clone()
    }
    fn diagnostics(&self) -> Diagnostics {
        self.diagnostics.clone()
    }
    fn runs(&self) -> &Mutex<HashMap<String, Arc<engine::Process>>> {
        &self.runs
    }
    fn observed_git(&self, _cwd: &str) {}
    fn publish(&self, _events: Vec<StoredEvent>) {
        self.notify_workers();
    }
    async fn run(&self, request: RunRequest) -> Result<(), String> {
        let automation = self.task_automation();
        let admission = automation.gate.lock().await;
        let owner = self.clone();
        let request = tokio::task::spawn_blocking(move || {
            let _save = owner.save.blocking_lock();
            let mut request = request;
            let events = crate::task_inbox::relocation::reconcile(
                &owner.store, &owner.file, &request.session_id,
            )?;
            let resumed = request.resume_id.is_some();
            crate::task_inbox::automation::guard_request(&owner.store, &mut request)?;
            if resumed && request.resume_id.is_none() {
                crate::host_preparation::preserve_relocated_context(&owner.file, &owner.store, &mut request)?;
            }
            owner.publish(events);
            Ok::<_, String>(request)
        }).await.map_err(|error| error.to_string())??;
        engine::validate_request(&request)?;
        self.authorize(request.clone()).await?;
        let id = request.run_id.clone();
        let payload = serde_json::to_value(&request).map_err(|error| error.to_string())?;
        let store = self.store.clone();
        let session = request.session_id.clone();
        let key = id.clone();
        let claimed =
            tokio::task::spawn_blocking(move || store.claim(&key, &session, "agent.run", &payload))
                .await
                .map_err(|error| error.to_string())??;
        if matches!(claimed, Claim::Existing(_)) {
            return Ok(());
        }
        drop(admission);
        let result = async {
            self.store.transition(&id, "running", &Value::Null)?;
            self.launch(request).await
        }
        .await;
        if result.is_err() {
            self.store.transition(
                &id,
                "failed",
                &json!({"reason":"启动失败，请查看当前任务。"}),
            )?;
            self.notify_workers();
        }
        result
    }
    async fn stop(&self, id: String) -> Result<(), String> {
        let store = self.store.clone();
        let parent = id.clone();
        let children = tokio::task::spawn_blocking(move || {
            crate::task_inbox::concierge::runtime::stop_parent(&store, &parent)
        }).await.map_err(|error| error.to_string())??;
        let runs = self.runs.lock().await;
        for child in children {
            if let Some(process) = runs.get(&child) {
                process.cancel.send_replace(true);
            }
        }
        drop(runs);
        crate::task_inbox::concierge::runtime::wake(self);
        if let Some(process) = self.runs.lock().await.get(&id) {
            process.cancel.send_replace(true);
        }
        Ok(())
    }
}

struct DispatchGate(Arc<Server>);
impl engine::context::DispatchGuard for DispatchGate {
    fn authorize(
        &self,
        request: RunRequest,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<(), String>> + Send>> {
        let owner = self.0.clone();
        Box::pin(async move { owner.authorize(request).await })
    }
}

struct EndpointFile(PathBuf);
impl Drop for EndpointFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

pub fn run() -> Result<(), String> {
    let root =
        host_profile::configured_root(&crate::user_home::directory()?, "studio.lumo.desktop");
    let Some(_lease) =
        crate::headless_cli::background_lease(&root).map_err(|error| error.to_string())?
    else {
        return Ok(());
    };
    let server = Arc::new(Server::open(&root)?);
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .map_err(|error| error.to_string())?;
    let result = runtime.block_on(serve(server, &root));
    runtime.shutdown_timeout(std::time::Duration::from_secs(10));
    result
}

async fn serve(server: Arc<Server>, root: &Path) -> Result<(), String> {
    #[cfg(unix)]
    let mut terminate = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        .map_err(|error| error.to_string())?;
    let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0))
        .await
        .map_err(|error| error.to_string())?;
    if let Err(error) = server.remote.restore(server.clone()).await {
        eprintln!("无法恢复远程配对：{error}");
    }
    let endpoint = Endpoint::new(
        listener
            .local_addr()
            .map_err(|error| error.to_string())?
            .port(),
    );
    let file = EndpointFile(Endpoint::path(root));
    crate::storage::save(
        &file.0,
        &serde_json::to_value(&endpoint).map_err(|error| error.to_string())?,
    )?;
    crate::memory::start_worker(server.clone());
    crate::task_inbox::automation::start(server.clone());
    crate::task_inbox::concierge::runtime::start(server.clone());
    host_queue_runtime::start_all(server.clone());
    let schedules = tokio::spawn(crate::server_remote::workbench::schedules::run(server.clone()));
    let notifications = tokio::spawn(crate::server_remote::workbench::schedules::notify_runs(server.clone()));
    let workflows = tokio::spawn(crate::server_workflows::run(server.clone()));
    let owner = server.clone();
    let rpc = host_transport::serve(listener, endpoint, &server.diagnostics, move |method, args| {
        owner.clone().request(method, args)
    });
    #[cfg(unix)]
    let result = tokio::select! {
        result = rpc => result,
        _ = terminate.recv() => Ok(()),
        result = tokio::signal::ctrl_c() => result.map_err(|error| error.to_string()),
    };
    #[cfg(not(unix))]
    let result = tokio::select! {
        result = rpc => result,
        result = tokio::signal::ctrl_c() => result.map_err(|error| error.to_string()),
    };
    schedules.abort();
    notifications.abort();
    workflows.abort();
    let _ = tokio::join!(schedules, notifications, workflows);
    let running: Vec<_> = server.runs.lock().await.values().cloned().collect();
    let _ = tokio::time::timeout(
        std::time::Duration::from_secs(8),
        futures_util::future::join_all(running.iter().map(|process| process.stop_and_wait())),
    )
    .await;
    crate::provider_connections::close_all();
    result
}

#[cfg(test)]
mod task_defaults_tests {
    use super::*;
    use crate::task_inbox::{self, automation, defaults};

    #[tokio::test]
    async fn deleted_task_chat_recovers_with_a_real_executor_and_keeps_timeline() {
        use std::time::Duration;
        use tokio::time::{sleep, timeout};

        let root = crate::data_paths::scratch(&format!("task-chat-recovery-{}", uuid::Uuid::new_v4())).unwrap();
        let fixture = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/agent.py");
        let file = root.path().join("workspace.json");
        crate::storage::save(&file, &json!({
            "version":1,"hostEventCursor":0,"sessions":[],"profiles":[],"roles":[],
            "agents":[{"id":"fixture","name":"Fixture","command":"python3","protocol":"codex",
                "args":[fixture,"codex","ok"]}],"workspaces":[],"resources":[],"plugins":[]
        })).unwrap();
        let server = Arc::new(Server::open(root.path()).unwrap());
        let task = task_inbox::task_inbox_submit(server.clone(), serde_json::from_value(json!({
            "idempotencyKey":"recover","draft":{"title":"Recover existing task","instruction":"Deliver a short result",
                "agentId":"fixture","permissionMode":"full","automation":{"roleMode":"direct"}}
        })).unwrap()).await.unwrap();
        let first = task_inbox::task_inbox_start(server.clone(), task.id.clone(), task.revision, task.draft.clone())
            .await.unwrap();
        let wait_for_review = || {
            let server = server.clone();
            let id = task.id.clone();
            async move {
                timeout(Duration::from_secs(15), async {
                    loop {
                        let item = task_inbox::task_inbox_get(server.clone(), id.clone(), None).await.unwrap();
                        if item.stage.as_deref() == Some("review") { break item; }
                        assert_ne!(item.execution_status.as_deref(), Some("error"));
                        sleep(Duration::from_millis(20)).await;
                    }
                }).await.expect("the executor completed the task")
            }
        };
        let review = wait_for_review().await;
        let parent = format!("run/{}", first.run_id.as_deref().unwrap());
        let note = |id: &str, text: &str| serde_json::from_value(json!({
            "id":id,"text":text,"parentId":parent
        })).unwrap();
        let comment = uuid::Uuid::new_v4().to_string();
        task_inbox::timeline::task_inbox_note_save(server.clone(), task.id.clone(), note(&comment, "Original run comment"))
            .await.unwrap();
        let work = review.management.workspace.as_ref().unwrap();
        let preserved_file = Path::new(&work.path).join("retained.txt");
        std::fs::write(&preserved_file, "retained").unwrap();
        let delete = json!({"sessionId":first.session_id,"action":"delete"});
        let db = server.store.connection().unwrap();
        db.execute("INSERT INTO host_queue(message_id,session_id,revision,status,message,created_at,updated_at)
            VALUES('waiting-fixture',?1,0,'queued','{}',0,0)", [&first.session_id]).unwrap();
        let busy = crate::server_remote::workbench::manage_session(&server, delete.clone()).await;
        assert!(busy.unwrap_err().contains("请先停止任务"));
        db.execute("DELETE FROM host_queue WHERE message_id='waiting-fixture'", []).unwrap();
        crate::server_remote::workbench::manage_session(&server, delete).await.unwrap();
        let missing = task_inbox::task_inbox_get(server.clone(), task.id.clone(), None).await.unwrap();
        assert!(missing.execution_session_missing);
        assert_eq!(missing.stage.as_deref(), Some("review"));
        let (one, two) = tokio::join!(
            task_inbox::task_inbox_start(server.clone(), task.id.clone(), missing.revision, missing.draft.clone()),
            task_inbox::task_inbox_start(server.clone(), task.id.clone(), missing.revision, missing.draft.clone())
        );
        let recovered = one.unwrap();
        assert_eq!(two.unwrap().run_id, recovered.run_id);
        assert_ne!(recovered.session_id, first.session_id);
        assert!(!recovered.execution_session_missing);
        let delivered = wait_for_review().await;
        assert_eq!(delivered.run_id, recovered.run_id);
        assert_eq!(delivered.management.workspace.as_ref().unwrap().path, work.path);
        assert_eq!(std::fs::read_to_string(preserved_file).unwrap(), "retained");
        assert_eq!(server.store.execution_result(delivered.run_id.as_deref().unwrap()).unwrap().unwrap().status, "succeeded");

        let later = uuid::Uuid::new_v4().to_string();
        task_inbox::timeline::task_inbox_note_save(server.clone(), task.id.clone(), note(&later, "Reply after recovery"))
            .await.unwrap();
        let history = serde_json::to_value(task_inbox::timeline::task_inbox_timeline(server.clone(), task.id.clone(), None)
            .await.unwrap()).unwrap();
        assert!(history["entries"].as_array().unwrap().iter().any(|entry| entry["id"] == parent));
        let new_run = format!("run/{}", delivered.run_id.as_deref().unwrap());
        assert!(history["entries"].as_array().unwrap().iter().any(|entry| entry["id"] == new_run));
        assert!(history["replies"].as_array().unwrap().iter().any(|entry| entry["id"] == format!("note/{comment}")));
        assert!(history["replies"].as_array().unwrap().iter().any(|entry| entry["id"] == format!("note/{later}")));
    }

    #[tokio::test]
    async fn task_executes_before_background_role_match_and_uses_the_match_on_rework() {
        use std::time::Duration;
        use tokio::time::{sleep, timeout};

        let root = crate::data_paths::scratch(&format!("task-start-{}", uuid::Uuid::new_v4())).unwrap();
        let probe_log = root.path().join("matches.txt");
        let agent_fixture = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/agent.py");
        crate::storage::save(&root.path().join("workspace.json"), &json!({
            "version":1,"hostEventCursor":0,"sessions":[],"profiles":[],"roles":[
                {"id":"reviewer","name":"Fixture reviewer","agentId":"specialist","identity":"FIXTURE_ROLE_INSTRUCTIONS","nativeModel":"specialist-model"}
            ],"agents":[{
                "id":"fixture","name":"Fixture","command":"python3","protocol":"codex",
                "args":[agent_fixture,"codex","task-role-background"],
                "env":{"LUMO_QA_ROLE_EVENTS":probe_log}
            },{
                "id":"specialist","name":"Specialist","command":"python3","protocol":"codex",
                "args":[agent_fixture,"codex","task-role-background"],
                "env":{"LUMO_QA_ROLE_EVENTS":probe_log}
            }],"workspaces":[],"resources":[],"plugins":[]
        })).unwrap();
        let server = Arc::new(Server::open(root.path()).unwrap());
        let submit = |title: &str| {
            task_inbox::task_inbox_submit(server.clone(), serde_json::from_value(json!({
                "idempotencyKey":title,"draft":{
                    "title":title,"instruction":"Deliver a short result","agentId":"fixture",
                    "permissionMode":"full","automation":{"roleMode":"auto"}
                }
            })).unwrap())
        };
        let task = submit("slow role").await.unwrap();
        let (first, second) = timeout(Duration::from_secs(5), async {
            tokio::join!(
                task_inbox::task_inbox_start(server.clone(), task.id.clone(), task.revision, task.draft.clone()),
                task_inbox::task_inbox_start(server.clone(), task.id.clone(), task.revision, task.draft),
            )
        }).await.expect("task start completes while the matcher waits for release");
        let first = first.unwrap();
        let second = second.unwrap();
        assert!(first.run_id.is_some());
        assert_eq!(first.run_id, second.run_id);
        assert_eq!(first.stage.as_deref(), Some("running"));
        assert!(first.management.role.is_none());
        let wait_for = |predicate: fn(&task_inbox::Item) -> bool| {
            let server = server.clone();
            let id = task.id.clone();
            async move { timeout(Duration::from_secs(12), async {
                loop {
                    let item = task_inbox::task_inbox_get(server.clone(), id.clone(), None).await.unwrap();
                    if predicate(&item) {
                        break item;
                    }
                    sleep(Duration::from_millis(15)).await;
                }
            }).await.expect("task reached the expected state") }
        };
        let job = |item: &task_inbox::Item| -> Value {
            let raw: String = server.store.connection().unwrap().query_row(
                "SELECT document FROM host_queue_jobs WHERE json_extract(document,'$.request.runId')=?1",
                [item.run_id.as_deref()], |row| row.get(0),
            ).unwrap();
            serde_json::from_str(&raw).unwrap()
        };
        let review = wait_for(|item| item.stage.as_deref() == Some("review")).await;
        assert!(review.management.role.is_none());
        let first_job = job(&review);
        assert_eq!(first_job["request"]["agent"]["id"], "fixture");
        assert!(first_job["assistant"]["roleId"].is_null());
        tokio::fs::write(root.path().join("release-slow role"), "").await.unwrap();
        let matched = wait_for(|item| item.management.next_role.as_ref().is_some_and(|role| role.id.as_deref() == Some("reviewer"))).await;
        assert_eq!(matched.revision, review.revision);
        assert_eq!(matched.run_id, review.run_id);
        assert_eq!(matched.stage.as_deref(), Some("review"));
        assert!(matched.management.role.is_none());
        assert_eq!(job(&matched), first_job);

        let rework = task_inbox::task_inbox_action(
            server.clone(), serde_json::from_value(json!({
                "id":review.id,"revision":review.revision,"runId":review.run_id,
                "action":"rework","commandId":"use-background-role","note":"Verify the result again"
            })).unwrap(),
        ).await.unwrap();
        assert_ne!(rework.run_id, review.run_id);
        assert_eq!(rework.session_id, review.session_id);
        assert_eq!(rework.management.role.as_ref().and_then(|role| role.id.as_deref()), Some("reviewer"));
        assert!(rework.management.next_role.is_none());
        let next_job = job(&rework);
        assert_eq!(next_job["request"]["agent"]["id"], "specialist");
        assert_eq!(next_job["request"]["nativeModel"], "specialist-model");
        assert_eq!(next_job["request"]["permissionMode"], "full");
        assert_eq!(next_job["assistant"]["roleId"], "reviewer");
        assert!(next_job["request"]["instructions"].as_str().unwrap().contains("FIXTURE_ROLE_INSTRUCTIONS"));

        let review = wait_for(|item| item.stage.as_deref() == Some("review")).await;
        assert_eq!(review.run_id, rework.run_id);
        let automation = server.task_automation();
        let _scheduler = automation.gate.lock().await;
        let _save = server.save.lock().await;
        let completed = timeout(Duration::from_secs(2), task_inbox::task_inbox_action(
            server.clone(), serde_json::from_value(json!({
                "id":review.id,"revision":review.revision,"runId":review.run_id,
                "action":"accept","place":true,"commandId":"accept-while-saving"
            })).unwrap(),
        )).await.expect("board acceptance commits while scheduling and workspace saves are locked").unwrap();
        assert_eq!(completed.stage.as_deref(), Some("done"));
        assert_eq!(std::fs::read_to_string(probe_log).unwrap(), "slow role\n");
    }

    #[tokio::test]
    async fn tasks_with_no_execution_overrides_use_all_defaults_in_the_scheduler() {
        let root = crate::data_paths::scratch(&format!("defaults-{}", uuid::Uuid::new_v4())).unwrap();
        let fixture = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/agent.py");
        crate::storage::save(&root.path().join("workspace.json"), &json!({
            "version":1,"hostEventCursor":0,"hostSessionRevision":0,
            "sessions":[{
                "id":"source-check","name":"来源巡检","mode":"single","workspaceId":"",
                "agentId":"claude","profileId":"source-profile","permissionMode":"ask",
                "scheduleId":"source-schedule","messages":[]
            }],
            "agents":[{
                "id":"codex","name":"Codex 验收","command":"python3","protocol":"codex",
                "args":[fixture,"codex","permission-full"],
                "env":{"LUMO_QA_TASK_DEFAULT_MODEL":"task-model","LUMO_QA_TASK_DEFAULT_EFFORT":"high"}
            }],
            "workspaces":[],"profiles":[],"resources":[],"plugins":[],
            "roles":[{"id":"reviewer","name":"验收角色","agentId":"codex","identity":"核对任务交付"}]
        })).unwrap();
        let server = Arc::new(Server::open(root.path()).unwrap());
        defaults::task_defaults_save(server.clone(), serde_json::from_value(json!({
            "revision":0,"agentId":"codex","nativeModel":"task-model",
            "reasoningEffort":"high","permissionMode":"full","roleMode":"specified","roleId":"reviewer"
        })).unwrap()).await.unwrap();
        let manual = task_inbox::task_inbox_submit(server.clone(), serde_json::from_value(json!({
            "idempotencyKey":"manual-defaults",
            "draft":{"title":"手动任务","instruction":"核对任务设置"}
        })).unwrap()).await.unwrap();
        let proposed = task_inbox::propose_from_session(&server, "source-check".into(), "lumo".into(), None, &json!({
            "requestId":"schedule-defaults","title":"定时检查提案","instruction":"核对任务设置","stage":"ready"
        })).await.unwrap();
        let proposed_id = proposed["id"].as_str().unwrap();
        assert_eq!(manual.stage.as_deref(), Some("ready"));

        automation::start(server.clone());
        let mut settings = automation::task_automation_settings(server.clone()).await.unwrap();
        settings.enabled = true;
        automation::task_automation_save(server.clone(), settings).await.unwrap();
        for id in [manual.id.as_str(), proposed_id] {
            let item = tokio::time::timeout(std::time::Duration::from_secs(45), async {
                loop {
                    let item = task_inbox::task_inbox_get(server.clone(), id.into(), None).await.unwrap();
                    assert!(item.management.error.is_none(), "{:?}", item.management.error);
                    assert!(item.execution_waiting.is_none());
                    if item.stage.as_deref() == Some("review") {
                        break item;
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(30)).await;
                }
            }).await.unwrap();
            assert_eq!(item.draft.permission_mode, "default");
            assert_eq!(item.management.role.unwrap().id.as_deref(), Some("reviewer"));
            let db = server.store.connection().unwrap();
            let raw: String = db.query_row(
                "SELECT document FROM host_queue_jobs WHERE run_id=?1",
                [item.run_id.as_deref()], |row| row.get(0),
            ).unwrap();
            let job: Value = serde_json::from_str(&raw).unwrap();
            assert_eq!(job["request"]["agent"]["id"], "codex");
            assert_eq!(job["request"]["nativeModel"], "task-model");
            assert_eq!(job["request"]["reasoningEffort"], "high");
            assert_eq!(job["request"]["permissionMode"], "full");
            assert_eq!(job["assistant"]["roleId"], "reviewer");
        }
    }
}
