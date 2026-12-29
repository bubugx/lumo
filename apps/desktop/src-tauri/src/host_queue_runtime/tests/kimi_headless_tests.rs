use super::*;
use crate::remote_tasks::{self, Caller};
use std::path::Path;

const KEY: &str = "kimi///ask";
const THREAD: &str = "legacy-code-thread";

fn snapshot(root: &Path) -> Value {
    json!({
        "version":1,"hostEventCursor":0,"hostSessionRevision":0,
        "agents":[{"id":"kimi","name":"Kimi","protocol":"acp","command":"kimi","args":["acp"],"env":{"KIMI_CONFIG_FILE":"original-account.json"}}],
        "profiles":[],"roles":[],"resources":[],"plugins":[],
        "workspaces":[{"id":"project","name":"QA","path":root}],
        "sessions":[{
            "id":"legacy","workspaceId":"project","name":"Old CLI","mode":"single",
            "agentId":"kimi","profileId":"","permissionMode":"ask","roleIds":[],
            "nativeIds":{KEY:THREAD},"created":1,"status":"idle",
            "messages":[
                {"id":"old-user","role":"user","name":"You","time":1,"blocks":[{"id":"old-input","type":"text","text":"remember the old CLI thread"}]},
                {"id":"old-reply","role":"assistant","name":"Kimi","agentId":"kimi","nativeKey":KEY,"time":2,"status":"completed","blocks":[{"id":"old-output","type":"text","text":"remembered"}]}
            ]
        }]
    })
}

fn open(root: &Path) -> HostStore {
    let store = HostStore::open(&root.join("host-runtime")).unwrap();
    store.execution_schema().unwrap();
    crate::task_inbox::schema(&store).unwrap();
    crate::host_queue::schema(&store).unwrap();
    crate::host_team::schema(&store).unwrap();
    crate::checkpoints::schema(&store).unwrap();
    remote_tasks::initialize(&store).unwrap();
    recover(&store).unwrap();
    store
}

fn save(root: &Path, snapshot: &Value) -> HostStore {
    let store = open(root);
    crate::storage::save(&root.join("workspace.json"), snapshot).unwrap();
    // Model an already paired phone that created the legacy conversation.
    store.connection().unwrap().execute(
        "INSERT INTO remote_tasks(id,room,fingerprint,session_id,message_id,run_id,text,created,conversation) VALUES('old-task','phone','old','legacy','old-user','old-run','previous task',0,?1)",
        [json!({"mode":"single","agentId":"kimi","profileId":""}).to_string()],
    ).unwrap();
    store
}

fn submit(store: &HostStore, root: &Path, caller: &Caller, request: &str) -> Job {
    remote_tasks::submit(
        store,
        &root.join("workspace.json"),
        caller,
        json!({"requestId":request,"sessionId":"legacy","text":"continue"}),
    )
    .unwrap();
    match claim_next(store, "legacy").unwrap() {
        Step::Launch(job, _) => job,
        _ => panic!("the persisted conversation must be ready to launch"),
    }
}

#[tokio::test]
async fn headless_kimi_resumes_persisted_cli_for_local_and_paired_callers_after_restart() {
    for caller in [Caller::Local, Caller::Paired("phone".into())] {
        let root =
            crate::data_paths::scratch(&format!("kimi-headless-{}", uuid::Uuid::new_v4())).unwrap();
        let saved = snapshot(root.path());
        let store = save(root.path(), &saved);
        let first = submit(&store, root.path(), &caller, "first");
        assert_eq!(first.spec.request.agent.id, "kimi-code");
        assert_eq!(first.spec.request.resume_id.as_deref(), Some(THREAD));
        assert_eq!(
            first.spec.request.agent.env["KIMI_CONFIG_FILE"],
            "original-account.json"
        );
        assert_eq!(first.spec.assistant["nativeKey"], KEY);
        assert_eq!(
            first.spec.request.logical_turn.as_ref().unwrap().native_key,
            KEY
        );

        // A machine with only the official Code CLI must use that executable.
        let cli = root
            .path()
            .join(if cfg!(windows) { "kimi.cmd" } else { "kimi" });
        std::fs::write(&cli, "CLI path fixture").unwrap();
        let mut launch = first.spec.request.agent.clone();
        crate::prepare_agent_launch(&mut launch, root.path().to_str().unwrap())
            .await
            .unwrap();
        assert_eq!(
            dunce::canonicalize(&launch.command).unwrap(),
            dunce::canonicalize(cli).unwrap()
        );
        assert_eq!(launch.args, ["acp"]);

        finish(
            &store,
            &first.entry.message_id,
            TurnResult {
                status: "succeeded".into(),
                thread: Some(THREAD.into()),
                goal: None,
                text: "CLI reply".into(),
            },
        )
        .unwrap();
        drop(store);
        let store = open(root.path());
        let second = submit(&store, root.path(), &caller, "second");
        assert_eq!(second.spec.request.agent.id, "kimi-code");
        assert_eq!(second.spec.request.resume_id.as_deref(), Some(THREAD));
        assert_eq!(second.spec.assistant["nativeKey"], KEY);
        // Compatibility does not rewrite the saved configuration or thread alias.
        let reloaded =
            crate::host_snapshot::load(&root.path().join("workspace.json"), &store).unwrap();
        assert_eq!(reloaded["agents"], saved["agents"]);
        assert_eq!(reloaded["sessions"][0]["nativeIds"][KEY], THREAD);
    }
}

#[test]
fn headless_kimi_keeps_explicit_cli_configuration_and_thread() {
    for custom_args in [false, true] {
        let root =
            crate::data_paths::scratch(&format!("kimi-explicit-{}", uuid::Uuid::new_v4())).unwrap();
        let mut saved = snapshot(root.path());
        if custom_args {
            saved["agents"][0]["args"] = json!(["acp", "--custom"]);
        } else {
            saved["agents"][0]["command"] = json!(root.path().join("custom-kimi"));
        }
        let store = save(root.path(), &saved);
        let job = submit(&store, root.path(), &Caller::Local, "explicit");
        assert_eq!(
            serde_json::to_value(&job.spec.request.agent).unwrap()["command"],
            saved["agents"][0]["command"]
        );
        assert_eq!(
            serde_json::to_value(&job.spec.request.agent).unwrap()["args"],
            saved["agents"][0]["args"]
        );
        assert_eq!(job.spec.request.agent.id, "kimi");
        assert_eq!(job.spec.request.resume_id.as_deref(), Some(THREAD));
    }
}

#[test]
fn headless_kimi_keeps_new_and_existing_chat_threads_on_chat_runtime() {
    for thread in [None, Some("kimi-desktop:chat-thread")] {
        let root =
            crate::data_paths::scratch(&format!("kimi-chat-{}", uuid::Uuid::new_v4())).unwrap();
        let mut saved = snapshot(root.path());
        saved["sessions"][0]["nativeIds"] = thread.map_or(json!({}), |id| json!({KEY:id}));
        // An unrelated old model's CLI thread cannot replace this chat thread.
        saved["sessions"][0]["nativeIds"]["kimi/other-model//ask"] = json!(THREAD);
        saved["sessions"][0]["messages"] = json!([]);
        let store = save(root.path(), &saved);
        let job = submit(&store, root.path(), &Caller::Local, "chat");
        assert_eq!(job.spec.request.agent.id, "kimi");
        assert_eq!(job.spec.request.resume_id.as_deref(), thread);
    }

    let root =
        crate::data_paths::scratch(&format!("kimi-new-chat-{}", uuid::Uuid::new_v4())).unwrap();
    let store = save(root.path(), &snapshot(root.path()));
    let (created, _) = remote_tasks::submit(
        &store,
        &root.path().join("workspace.json"),
        &Caller::Local,
        json!({"requestId":"new-chat","workspaceId":"project","agentId":"kimi","text":"new chat"}),
    )
    .unwrap();
    let Step::Launch(job, _) = claim_next(&store, created["sessionId"].as_str().unwrap()).unwrap()
    else {
        panic!("new chat must be ready to launch");
    };
    assert_eq!(job.spec.request.agent.id, "kimi");
    assert!(job.spec.request.resume_id.is_none());
}

#[test]
fn headless_kimi_legacy_thread_uses_original_connection_when_code_account_differs() {
    let root =
        crate::data_paths::scratch(&format!("kimi-account-{}", uuid::Uuid::new_v4())).unwrap();
    let mut saved = snapshot(root.path());
    let mut code = saved["agents"][0].clone();
    code["id"] = json!("kimi-code");
    code["env"] = json!({"KIMI_CONFIG_FILE":"another-account.json"});
    saved["agents"].as_array_mut().unwrap().push(code);
    let store = save(root.path(), &saved);
    let job = submit(&store, root.path(), &Caller::Local, "account");
    assert_eq!(job.spec.request.agent.id, "kimi-code");
    assert_eq!(
        job.spec.request.agent.env["KIMI_CONFIG_FILE"],
        "original-account.json"
    );
    assert_eq!(job.spec.request.resume_id.as_deref(), Some(THREAD));
}

#[test]
fn headless_kimi_retry_stays_on_code_without_resuming_the_old_thread() {
    let root = crate::data_paths::scratch(&format!("kimi-retry-{}", uuid::Uuid::new_v4())).unwrap();
    let saved = snapshot(root.path());
    let mut session = saved["sessions"][0].clone();
    session["messages"].as_array_mut().unwrap().truncate(1);
    let plan = crate::host_preparation::prepare(crate::types::SingleTurnPreparation {
        configuration: crate::host_preparation::execution_configuration(&saved),
        session,
        agent_id: "kimi".into(),
        profile_id: String::new(),
        cwd: root.path().to_string_lossy().into(),
        run_id: "retry-run".into(),
        assistant_id: "retry-reply".into(),
        time: 3,
        retry: true,
        queued: true,
    })
    .unwrap();
    assert_eq!(plan.request.agent.id, "kimi-code");
    assert!(plan.request.resume_id.is_none());
    assert_eq!(plan.assistant["nativeKey"], KEY);
}
