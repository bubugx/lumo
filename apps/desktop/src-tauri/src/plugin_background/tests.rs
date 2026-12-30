use super::*;
use base64::Engine;
use std::{os::unix::fs::PermissionsExt, time::Duration};

const ID: &str = "test.background";
const OTHER: &str = "test.other";
const ECHO: &str = "#!/bin/sh\nwhile IFS= read -r line; do printf 'reply:%s\\n' \"$line\"; done\n";

struct Fixture {
    root: PathBuf,
    file: PathBuf,
    processes: Processes,
    snapshot: Value,
}

impl Fixture {
    fn new() -> Self {
        let root =
            std::env::temp_dir().join(format!("lumo-plugin-process-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        Self {
            file: root.join("workspace.json"),
            root,
            processes: Processes::default(),
            snapshot: json!({"plugins":[]}),
        }
    }

    fn source(&self, id: &str, contents: &str) -> PathBuf {
        let source = self.root.join("source").join(id);
        fs::create_dir_all(&source).unwrap();
        let target = format!("{}-{}", std::env::consts::OS, std::env::consts::ARCH);
        fs::write(source.join("panel.html"), "<h1>Fixture</h1>").unwrap();
        fs::write(source.join("worker"), contents).unwrap();
        // Source archives and local files need no executable bit.
        fs::set_permissions(source.join("worker"), fs::Permissions::from_mode(0o600)).unwrap();
        fs::write(
            source.join("lumo.plugin.json"),
            json!({"id":id,"apiVersion":1,"name":id,"version":"1.0.0","panel":"panel.html","permissions":[PERMISSION],"backgroundProcess":{target:"worker"}}).to_string(),
        ).unwrap();
        source
    }

    fn install(&mut self, id: &str, contents: &str, allow: bool) -> Value {
        let source = self.source(id, contents);
        let mut plugin = crate::storage::load_plugin(source.to_str().unwrap()).unwrap();
        crate::storage::persist_plugin(&self.root, &mut plugin).unwrap();
        assert_eq!(plugin["enabled"], false);
        assert!(plugin.get("settings").is_none());
        assert!(same_assets(
            &plugin,
            &crate::storage::load_plugin(source.to_str().unwrap()).unwrap()
        ));
        let executable = self
            .root
            .join("plugins")
            .join(id)
            .join(executable(&plugin).unwrap());
        assert_eq!(
            fs::metadata(executable).unwrap().permissions().mode() & 0o777,
            0o700
        );
        plugin["enabled"] = json!(true);
        if allow {
            plugin["settings"] = json!({"allowBackgroundProcess":true});
        }
        self.snapshot["plugins"]
            .as_array_mut()
            .unwrap()
            .push(plugin.clone());
        self.save();
        plugin
    }

    fn save(&self) {
        crate::storage::save(&self.file, &self.snapshot).unwrap();
        self.processes.reconcile(&self.snapshot);
    }

    fn invoke(&self, id: &str, request: Request) -> Result<Value, String> {
        invoke(&self.file, &self.processes, id, request, None)
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        self.processes.shutdown();
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn start_request() -> Request {
    Request::Start {
        session_id: String::new(),
    }
}

fn output(status: &Value) -> Vec<u8> {
    base64::engine::general_purpose::STANDARD
        .decode(status["outputBase64"].as_str().unwrap())
        .unwrap()
}

async fn wait_for(mut condition: impl FnMut() -> bool) {
    tokio::time::timeout(Duration::from_secs(5), async {
        while !condition() {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("timed out waiting for process state");
}

fn pid(status: &Value) -> libc::pid_t {
    status["pid"].as_i64().unwrap() as libc::pid_t
}

fn gone(pid: libc::pid_t) -> bool {
    if unsafe { libc::kill(pid, 0) } == -1 {
        return std::io::Error::last_os_error().raw_os_error() == Some(libc::ESRCH);
    }
    // A container's Linux PID 1 may retain orphaned zombies.
    #[cfg(target_os = "linux")]
    if let Ok(stat) = fs::read_to_string(format!("/proc/{pid}/stat")) {
        return stat
            .rsplit_once(") ")
            .is_some_and(|(_, rest)| rest.starts_with("Z "));
    }
    false
}

#[tokio::test]
async fn installed_process_is_opt_in_reused_across_calls_and_isolated_per_plugin() {
    let mut fixture = Fixture::new();
    fixture.install(ID, ECHO, false);
    fixture.install(OTHER, ECHO, true);
    assert!(fixture
        .invoke(ID, start_request())
        .unwrap_err()
        .contains("允许"));
    fixture.snapshot["plugins"][0]["settings"] = json!({"allowBackgroundProcess":true});
    fixture.save();

    let requests: Vec<_> = (0..8)
        .map(|_| {
            let file = fixture.file.clone();
            let processes = fixture.processes.clone();
            tokio::task::spawn_blocking(move || {
                invoke(&file, &processes, ID, start_request(), None).unwrap()
            })
        })
        .collect();
    let mut requests = requests.into_iter();
    let start = requests.next().unwrap().await.unwrap();
    for request in requests {
        assert_eq!(request.await.unwrap()["pid"], start["pid"]);
    }
    assert_eq!(start["state"], "running");
    assert_eq!(
        fixture.invoke(ID, start_request()).unwrap()["pid"],
        start["pid"]
    );
    let other = fixture.invoke(OTHER, start_request()).unwrap();
    assert_ne!(start["pid"], other["pid"]);
    fixture
        .invoke(
            ID,
            Request::Write {
                text: "你好\n".into(),
            },
        )
        .unwrap();
    wait_for(|| output(&fixture.invoke(ID, Request::Status).unwrap()) == "reply:你好\n".as_bytes())
        .await;
    assert_eq!(
        output(&fixture.invoke(OTHER, Request::Status).unwrap()),
        b""
    );
    assert!(fixture
        .invoke(
            ID,
            Request::Write {
                text: "x".repeat(16 * 1024 + 1)
            }
        )
        .unwrap_err()
        .contains("16 KiB"));

    assert_eq!(
        fixture.invoke(ID, Request::Stop).unwrap()["state"],
        "stopped"
    );
    assert!(gone(pid(&start)));
    assert!(fixture
        .invoke(ID, Request::Write { text: "x".into() })
        .is_err());
    assert_eq!(
        fixture.invoke(OTHER, Request::Status).unwrap()["pid"],
        other["pid"]
    );

    let next = fixture.invoke(ID, start_request()).unwrap();
    fixture.snapshot["plugins"][0]["settings"]["allowBackgroundProcess"] = json!(false);
    fixture.save();
    assert!(gone(pid(&next)));
    assert!(fixture.invoke(ID, Request::Status).is_err());

    fixture.snapshot["plugins"][1]["enabled"] = json!(false);
    fixture.save();
    assert!(gone(pid(&other)));
    assert!(fixture
        .invoke(OTHER, start_request())
        .unwrap_err()
        .contains("未启用"));
}

#[tokio::test]
async fn update_removal_and_shutdown_stop_the_owning_process() {
    let mut fixture = Fixture::new();
    let first = fixture.install(ID, ECHO, true);
    let running = fixture.invoke(ID, start_request()).unwrap();
    let source = fixture.source(ID, ECHO);
    let mut replacement = crate::storage::load_plugin(source.to_str().unwrap()).unwrap();
    crate::storage::persist_plugin(&fixture.root, &mut replacement).unwrap();
    assert!(fixture
        .invoke(ID, start_request())
        .unwrap_err()
        .contains("安装版本已更改"));

    replacement["enabled"] = json!(true);
    replacement["settings"] = first["settings"].clone();
    fixture.snapshot["plugins"][0] = replacement.clone();
    fixture.save();
    assert!(gone(pid(&running)));

    let replacement_pid = pid(&fixture.invoke(ID, start_request()).unwrap());
    fixture.snapshot["plugins"] = json!([]);
    fixture.save();
    assert!(gone(replacement_pid));

    fixture.snapshot["plugins"] = json!([replacement]);
    fixture.save();
    let running = pid(&fixture.invoke(ID, start_request()).unwrap());
    fixture.processes.shutdown();
    assert!(gone(running));
    assert!(fixture
        .invoke(ID, start_request())
        .unwrap_err()
        .contains("退出"));
}

#[tokio::test]
async fn normal_exit_reaps_descendants_and_keeps_bounded_output_and_exit_code() {
    let mut fixture = Fixture::new();
    fixture.install(ID, "#!/bin/sh\nsleep 30 &\nprintf '%s\\n' $!\ndd if=/dev/zero bs=1024 count=128 2>/dev/null\nprintf 'done'\nexit 7\n", true);
    fixture.invoke(ID, start_request()).unwrap();
    wait_for(|| {
        let status = fixture.invoke(ID, Request::Status).unwrap();
        status["exitCode"] == 7 && output(&status).ends_with(b"done")
    })
    .await;
    let status = fixture.invoke(ID, Request::Status).unwrap();
    assert_eq!(status["state"], "stopped");
    assert!(status["outputOffset"].as_u64().unwrap() > 0);
    assert_eq!(output(&status).len(), 64 * 1024);

    fixture.install(
        OTHER,
        "#!/bin/sh\nsleep 30 &\nprintf '%s\\n' $!\nexit 9\n",
        true,
    );
    fixture.invoke(OTHER, start_request()).unwrap();
    wait_for(|| {
        let status = fixture.invoke(OTHER, Request::Status).unwrap();
        status["exitCode"] == 9 && !output(&status).is_empty()
    })
    .await;
    let status = fixture.invoke(OTHER, Request::Status).unwrap();
    let descendant = String::from_utf8(output(&status))
        .unwrap()
        .trim()
        .parse()
        .unwrap();
    wait_for(|| gone(descendant)).await;
}

#[tokio::test]
async fn invalid_assets_and_failed_launch_leave_no_running_process() {
    let mut fixture = Fixture::new();
    let plugin = fixture.install(ID, "#!/no/such/interpreter\n", true);
    assert!(fixture
        .invoke(ID, start_request())
        .unwrap_err()
        .contains("无法启动"));
    assert_eq!(
        fixture.invoke(ID, Request::Status).unwrap()["state"],
        "stopped"
    );

    let source = fixture.source(ID, ECHO);
    let mut manifest = plugin["manifest"].clone();
    let target = format!("{}-{}", std::env::consts::OS, std::env::consts::ARCH);
    manifest["backgroundProcess"][&target] = json!("../worker");
    assert!(validate_assets(&source, &manifest)
        .unwrap_err()
        .contains("相对路径"));
    manifest["backgroundProcess"][&target] = json!("link");
    std::os::unix::fs::symlink(source.join("worker"), source.join("link")).unwrap();
    assert!(validate_assets(&source, &manifest)
        .unwrap_err()
        .contains("符号链接"));
    manifest["backgroundProcess"][&target] = json!("missing");
    assert!(validate_assets(&source, &manifest).is_err());
}

#[tokio::test]
async fn native_worker_can_call_its_lumo_storage_without_a_panel_or_session() {
    let mut fixture = Fixture::new();
    let worker = r#"#!/bin/sh
test "$LUMO_PLUGIN_RPC_FD" = 3 || exit 12
printf '%s\n' '{"id":0,"method":"storage.get","pluginId":"test.other"}' >&3
IFS= read -r response <&3 || exit 13
printf '%s\n' "$response"
printf '%s\n' '{"id":1,"method":"storage.set","args":{"key":"hello","value":"from worker","pluginId":"test.other"}}' >&3
IFS= read -r response <&3 || exit 14
printf '%s\n' "$response"
while IFS= read -r request; do
    printf '%s\n' "$request" >&3
    IFS= read -r response <&3 || exit 15
    printf '%s\n' "$response"
done
"#;
    let mut plugin = fixture.install(ID, worker, true);
    plugin["manifest"]["permissions"] = json!([PERMISSION, "storage"]);
    fixture.snapshot["plugins"][0] = plugin.clone();
    fixture.save();
    let relative = executable(&plugin).unwrap().to_owned();
    let directory = fixture.root.join("plugins").join(ID);
    let handler: bridge::Handler = Box::new({
        let file = fixture.file.clone();
        let release = relative.clone();
        let save_lock = std::sync::Arc::new(tokio::sync::Mutex::new(()));
        move |method, args, _| {
            let (file, release, save_lock) = (file.clone(), release.clone(), save_lock.clone());
            Box::pin(async move {
                crate::plugin_api::database(
                    &file,
                    &save_lock,
                    ID.into(),
                    method.strip_prefix("storage.").unwrap().into(),
                    args,
                    Some(&release),
                )
                .await
            })
        }
    });
    let started = fixture
        .processes
        .start(
            ID,
            &relative,
            &directory.join(&relative),
            &directory,
            Some(handler),
        )
        .unwrap();
    let responses = |fixture: &Fixture| {
        let status = fixture.invoke(ID, Request::Status).unwrap();
        let bytes = output(&status);
        String::from_utf8_lossy(&bytes)
            .lines()
            .filter_map(|line| serde_json::from_str::<Value>(line).ok())
            .collect::<Vec<_>>()
    };
    wait_for(|| responses(&fixture).len() == 2).await;
    assert_eq!(responses(&fixture)[0]["id"], Value::Null);
    assert!(responses(&fixture)[0]["error"]
        .as_str()
        .unwrap()
        .contains("格式无效"));
    assert_eq!(responses(&fixture)[1], json!({"id":1,"result":{"ok":true}}));
    let key = json!({"key":"hello"});
    assert_eq!(
        crate::client_storage::records(&fixture.root, ID, "get", &key).unwrap(),
        "from worker"
    );
    assert_eq!(
        crate::client_storage::records(&fixture.root, OTHER, "get", &key).unwrap(),
        Value::Null
    );

    fixture.snapshot["plugins"][0]["manifest"]["permissions"] = json!([PERMISSION]);
    fixture.save();
    fixture
        .invoke(
            ID,
            Request::Write {
                text: json!({"id":2,"method":"storage.get","args":key}).to_string() + "\n",
            },
        )
        .unwrap();
    wait_for(|| responses(&fixture).len() == 3).await;
    assert_eq!(responses(&fixture)[2]["id"], 2);
    assert!(responses(&fixture)[2]["error"]
        .as_str()
        .unwrap()
        .contains("storage"));
    assert_eq!(
        fixture.invoke(ID, Request::Status).unwrap()["pid"],
        started["pid"]
    );

    fixture.snapshot["plugins"][0]["settings"]["allowBackgroundProcess"] = json!(false);
    fixture.save();
    assert!(gone(pid(&started)));
}

#[cfg(feature = "desktop-test")]
#[tokio::test]
async fn installed_worker_updates_its_badge_while_routed_agent_runs() {
    use crate::host_sessions::{commit_change, Change, Collection};
    use tauri::{Listener, Manager};

    let mut fixture = Fixture::new();
    let worker = r#"#!/bin/sh
printf '%s\n' '{"id":1,"method":"agent.run","args":{"agentId":"codex","nativeModel":"fixture-model","prompt":"fixture prompt"}}' >&3
printf '%s\n' '{"id":2,"method":"sidebar.setBadge","args":{"count":7}}' >&3
printf '%s\n' '{"id":3,"method":"agent.run","args":{}}' >&3
printf '%s' '{"id":4,"method":"sidebar.setBadge","args":' >&3
for i in 1 2 3; do
    IFS= read -r response <&3 || exit 10
    printf '%s\n' "$response"
done
printf '%s\n' '{"count":1}}' >&3
IFS= read -r response <&3 || exit 11
printf '%s\n' "$response"
exec /bin/cat
"#;
    let mut plugin = fixture.install(ID, worker, true);
    plugin["manifest"]["permissions"] = json!([PERMISSION, "agent.run", "sidebar.badge"]);
    plugin["manifest"]["contributes"] = json!({"sidebar":{"id":"worker","label":"Worker"}});
    let directory = fixture.root.join("plugins").join(ID);
    fs::write(
        directory.join("lumo.plugin.json"),
        plugin["manifest"].to_string(),
    )
    .unwrap();

    let peer = Path::new(env!("CARGO_MANIFEST_DIR")).join("../tests/fixtures/draft-pool-peer.mjs");
    let gate = fixture.root.join("allow-agent-completion");
    let log = fixture.root.join("agent.jsonl");
    fixture.snapshot = json!({
        "version":1,"hostEventCursor":0,"plugins":[plugin],"sessions":[{"id":"source","messages":[]}],
        "workspaces":[],"resources":[],"roles":[],"profiles":[],
        "agents":[{"id":"codex","name":"Codex","protocol":"codex","command":"node","args":[peer],
            "env":{"CODEX_HOME":fixture.root.join("agent-home"),"LUMO_DRAFT_POOL_LOG":log,"LUMO_TEST_DRAFT_GATE":gate}}]
    });
    fs::create_dir(fixture.root.join("agent-home")).unwrap();
    fixture.save();
    crate::workspace_history::save(&fixture.file, &fixture.snapshot).unwrap();
    let app = tauri::test::mock_app();
    app.manage(crate::Hub {
        host: crate::host_store::HostStore::open(&fixture.root).unwrap(),
        installations: crate::installations::Installations::open(
            &fixture.root.join("installations"),
        )
        .unwrap(),
        file: fixture.file.clone(),
        runs: Default::default(),
        terminals: Default::default(),
        save_lock: Default::default(),
        save_preparation: Default::default(),
        lifecycle: Default::default(),
        quota_reads: Default::default(),
        deveco_login_sessions: Default::default(),
        checkpoint_ops: Default::default(),
        path: std::env::var("PATH").unwrap(),
    });
    app.manage(crate::plugin_badges::Badges::default());
    let window = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
        .build()
        .unwrap();
    let events = std::sync::Arc::new(std::sync::Mutex::new(Vec::<Value>::new()));
    window.listen("plugin-sidebar-badges", {
        let events = events.clone();
        move |event| {
            events
                .lock()
                .unwrap()
                .push(serde_json::from_str(event.payload()).unwrap());
        }
    });
    let relative = executable(&fixture.snapshot["plugins"][0])
        .unwrap()
        .to_owned();
    let handler: bridge::Handler = Box::new({
        let (app, release) = (app.handle().clone(), relative.clone());
        move |method, args, cancelled| {
            let (app, release) = (app.clone(), release.clone());
            Box::pin(async move {
                bridge::worker_request(&app, ID, &release, &method, args, cancelled).await
            })
        }
    });
    let running = fixture
        .processes
        .start(
            ID,
            &relative,
            &directory.join(&relative),
            &directory,
            Some(handler),
        )
        .unwrap();
    let responses = || {
        let bytes = output(&fixture.invoke(ID, Request::Status).unwrap());
        String::from_utf8_lossy(&bytes)
            .lines()
            .filter_map(|line| serde_json::from_str::<Value>(line).ok())
            .collect::<Vec<_>>()
    };
    wait_for(|| responses().len() == 2).await;
    assert_eq!(responses()[0], json!({"id":2,"result":null}));
    assert_eq!(
        responses()[1],
        json!({"id":3,"error":"此插件已有后台 Agent 正在执行"})
    );
    assert_eq!(*events.lock().unwrap(), vec![json!({(ID):7})]);
    fs::write(&gate, b"ready").unwrap();
    wait_for(|| responses().len() == 4).await;
    let replies = responses();
    let completed = &replies[2];
    assert_eq!(completed["id"], 1);
    assert_eq!(completed["result"]["model"], "fixture-model");
    assert!(completed["result"]["text"]
        .as_str()
        .unwrap()
        .contains("fixture prompt"));
    assert!(fs::read_to_string(log).unwrap().contains("fixture-model"));
    assert_eq!(replies[3], json!({"id":4,"result":null}));

    let hub = app.state::<crate::Hub>();
    let mut db = hub.host.connection().unwrap();
    let tx = db.transaction().unwrap();
    let mut disabled = fixture.snapshot["plugins"][0].clone();
    disabled["enabled"] = json!(false);
    let committed = commit_change(
        &tx,
        "disable",
        "source",
        &fixture.snapshot,
        Change {
            collection: Collection::Plugins,
            id: ID.into(),
            value: disabled,
        },
    )
    .unwrap();
    tx.commit().unwrap();
    assert_eq!(
        crate::plugin_authorization::read(&fixture.file).unwrap()["plugins"][0]["enabled"],
        true
    );
    let event = committed.event.unwrap();
    let change = &event.data["mutation"]["changes"][0];
    let id = change["id"].as_str().unwrap();
    fixture.processes.catalog_changed(id, false, false);
    app.state::<crate::plugin_badges::Badges>()
        .catalog_changed(app.handle(), id, &change["value"]);
    assert!(
        crate::plugin_badges::update(app.handle(), ID, 9, Some(&relative))
            .await
            .unwrap_err()
            .contains("未启用")
    );
    assert!(gone(pid(&running)));
    assert_eq!(
        *events.lock().unwrap(),
        vec![json!({(ID):7}), json!({(ID):1}), json!({})]
    );
}

#[tokio::test]
async fn host_catalog_change_stops_failed_frontend_save_or_replaced_worker() {
    use crate::host_sessions::{commit_change, Change, Collection};

    let mut fixture = Fixture::new();
    fixture.install(ID, ECHO, true);
    fixture.install(OTHER, ECHO, true);
    let other = pid(&fixture.invoke(OTHER, start_request()).unwrap());
    let running = pid(&fixture.invoke(ID, start_request()).unwrap());
    fixture.processes.catalog_changed(ID, false, true);
    assert!(!gone(running));
    fixture.processes.catalog_changed(ID, true, true);
    assert!(gone(running));
    assert!(!gone(other));

    let running = pid(&fixture.invoke(ID, start_request()).unwrap());
    let plugins = fixture.snapshot["plugins"].clone();
    fixture.snapshot = json!({"version":1,"hostEventCursor":0,"plugins":plugins,
        "sessions":[{"id":"source","messages":[]}],"agents":[],"profiles":[],
        "roles":[],"resources":[],"workspaces":[]});
    fixture.save();
    let store = crate::host_store::HostStore::open(&fixture.root).unwrap();
    let mut db = store.connection().unwrap();
    let tx = db.transaction().unwrap();
    let mut disabled = fixture.snapshot["plugins"][0].clone();
    disabled["enabled"] = json!(false);
    commit_change(
        &tx,
        "disable",
        "source",
        &fixture.snapshot,
        Change {
            collection: Collection::Plugins,
            id: ID.into(),
            value: disabled,
        },
    )
    .unwrap();
    tx.commit().unwrap();
    // Leave the workspace projection untouched as if its save failed.
    assert!(enabled_plugin(
        &crate::plugin_authorization::read(&fixture.file).unwrap(),
        ID
    )
    .is_ok());
    fixture.processes.catalog_changed(ID, false, false);
    assert!(gone(running));
    assert!(!gone(other));
    let current = request_snapshot(&fixture.file, Some(&store), &start_request()).unwrap();
    assert_eq!(enabled_plugin(&current, ID).unwrap_err(), "插件未启用");
}
