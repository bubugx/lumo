//! Sessionless Agent requests from an authorized plugin background process.
use crate::{plugin_background::authorize_origin, types::RunRequest, Hub};
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::Path;
use tokio::sync::{watch, Semaphore};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request {
    agent_id: String,
    provider_instance_id: Option<String>,
    native_model: Option<String>,
    profile_id: Option<String>,
    workspace_id: Option<String>,
    prompt: String,
}

fn supports_agent(agent: &Value) -> bool {
    matches!(agent["protocol"].as_str(), Some("codex" | "claude"))
}

fn listed(snapshot: &Value) -> Value {
    let entries = |key| snapshot[key].as_array().into_iter().flatten();
    let agents: Vec<_> = entries("agents")
        .filter(|agent| supports_agent(agent))
        .map(|agent| {
            let instances: Vec<_> = entries("providerInstances")
                .filter(|row| row["agentId"] == agent["id"])
                .map(|row| json!({"id":row["id"],"name":row["name"]}))
                .collect();
            json!({"id":agent["id"],"name":agent["name"],"protocol":agent["protocol"],"instances":instances})
        })
        .collect();
    let profiles: Vec<_> = entries("profiles")
        .map(|profile| json!({"id":profile["id"],"name":profile["name"],"model":profile["model"]}))
        .collect();
    json!({"agents":agents,"profiles":profiles})
}

fn grant<'a>(snapshot: &'a Value, id: &str, release: &str) -> Result<&'a [Value], String> {
    authorize_origin(snapshot, id, release)?;
    snapshot["plugins"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|plugin| plugin["id"] == id && plugin["enabled"] == true)
        .and_then(|plugin| plugin["manifest"]["permissions"].as_array())
        .filter(|permissions| permissions.iter().any(|p| p == "agent.run"))
        .map(Vec::as_slice)
        .ok_or_else(|| "插件缺少 agent.run 权限".into())
}

fn build_request(
    snapshot: &Value,
    permissions: &[Value],
    args: Request,
    scratch: &Path,
    run_id: &str,
) -> Result<RunRequest, String> {
    if args.prompt.trim().is_empty() || args.prompt.len() > 60000 || args.prompt.contains('\0') {
        return Err("Agent 任务内容必须为 1–60000 UTF-8 字节".into());
    }
    if args.native_model.is_some() && args.profile_id.is_some() {
        return Err("请在 nativeModel 和 profileId 中选择一个".into());
    }
    if args.native_model.as_deref().is_some_and(|model| {
        model.trim().is_empty() || model.len() > 250 || model.chars().any(char::is_control)
    }) {
        return Err("Agent 模型标识无效".into());
    }
    let find = |key, id: &str| {
        snapshot[key]
            .as_array()
            .into_iter()
            .flatten()
            .find(|record| record["id"] == id)
    };
    let agent = find("agents", &args.agent_id)
        .filter(|agent| supports_agent(agent))
        .ok_or("未找到支持后台执行的 Codex 或 Claude Agent")?;
    let mut agent: crate::types::Agent =
        serde_json::from_value(agent.clone()).map_err(|_| "Agent 配置无效")?;
    agent.instance_id = args.provider_instance_id;
    if let Some(id) = &agent.instance_id {
        if find("providerInstances", id).is_none_or(|instance| instance["agentId"] != agent.id) {
            return Err("所选账号实例不属于此 Agent，或已移除".into());
        }
    }
    let profile = args
        .profile_id
        .as_deref()
        .map(|id| find("profiles", id).ok_or("所选自定义模型配置已移除"))
        .transpose()?;
    let cwd = if let Some(workspace_id) = &args.workspace_id {
        if !permissions.iter().any(|p| p == "workspace.read") {
            return Err("插件缺少 workspace.read 权限".into());
        }
        if agent.protocol != "codex" {
            return Err("读取项目文件的后台排查需要使用 Codex".into());
        }
        find("workspaces", workspace_id)
            .filter(|workspace| workspace["hidden"] != true)
            .and_then(|workspace| workspace["path"].as_str())
            .map(Path::new)
            .filter(|path| path.is_absolute() && path.is_dir())
            .ok_or("所选项目目录不存在或已归档")?
    } else {
        scratch
    };
    let cwd = dunce::canonicalize(cwd).map_err(|_| "后台 Agent 无法访问工作目录")?;
    let cwd = cwd.to_str().ok_or("后台 Agent 工作目录编码无效")?;
    // Codex also accepts glob patterns in filesystem grants. A chosen
    // workspace must remain an exact directory, even when its name is unusual.
    if cwd.contains(['*', '?', '[', ']']) {
        return Err("后台 Agent 的工作目录不能包含通配符".into());
    }
    let scoped = agent.protocol == "codex";
    let mut request: RunRequest = serde_json::from_value(json!({
        "runId":run_id, "sessionId":"", "agent":agent, "cwd":cwd,
        "prompt":args.prompt,
        "instructions":"完成后台插件提交的分析任务并返回文本。只读取指定项目的相关资料，不修改文件；未指定项目时以任务提供的内容为准。",
        "action":"textDraft","nativeModel":args.native_model,"profile":profile,
        "permissionMode":"ask","resourceInstallation":false
    })).map_err(|_| "无法准备后台 Agent 请求")?;
    request.plugin_read_scope = scoped;
    Ok(request)
}

pub(crate) async fn dispatch(
    hub: &Hub,
    plugin_id: &str,
    release: &str,
    method: &str,
    args: Value,
    cancelled: watch::Receiver<bool>,
) -> Result<Value, String> {
    let file = hub.file.clone();
    let store = hub.host.clone();
    let snapshot = {
        let lock = hub.save_lock.clone().lock_owned().await;
        tauri::async_runtime::spawn_blocking(move || {
            let _lock = lock;
            crate::host_snapshot::load_compact(&file, &store)
        })
        .await
        .map_err(|e| e.to_string())??
    };
    let permissions = grant(&snapshot, plugin_id, release)?;
    if method == "agent.list" {
        return Ok(listed(&snapshot));
    }
    static SLOTS: Semaphore = Semaphore::const_new(3);
    let _slot = SLOTS
        .try_acquire()
        .map_err(|_| "后台 Agent 正忙，请稍后重试")?;
    let args: Request =
        serde_json::from_value(args).map_err(|e| format!("后台 Agent 参数无效：{e}"))?;
    let uses_workspace = args.workspace_id.is_some();
    let run_id = uuid::Uuid::new_v4().to_string();
    let scratch = crate::data_paths::scratch(&run_id)?;
    let mut request = build_request(&snapshot, permissions, args, scratch.path(), &run_id)?;
    drop(snapshot);
    let root = hub.file.parent().ok_or("应用目录不可用")?;
    let search = crate::cli_install::managed_path(root, &hub.path);
    let search = crate::prepare_agent_launch(&mut request.agent, &search).await?;
    let model = request
        .profile
        .as_ref()
        .map(|profile| profile.model.clone())
        .or_else(|| request.native_model.clone());
    let agent_id = request.agent.id.clone();
    let key = request
        .profile
        .as_mut()
        .map(|profile| crate::storage::load_model_credentials(root, profile))
        .transpose()?;
    request.state_root = Some(root.join("agent-state").to_string_lossy().into_owned());
    let text = crate::engine::text_draft(request, search, Some(cancelled), key).await?;
    let authorization = crate::plugin_authorization::read(&hub.file)?;
    let permissions = grant(&authorization, plugin_id, release)?;
    if uses_workspace && !permissions.iter().any(|p| p == "workspace.read") {
        return Err("插件的 workspace.read 权限已撤销".into());
    }
    Ok(json!({"runId":run_id,"agentId":agent_id,"model":model,"text":text}))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn catalog(root: &Path) -> Value {
        let peer =
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../tests/fixtures/draft-pool-peer.mjs");
        json!({
            "agents":[{"id":"codex","name":"Codex","protocol":"codex","command":"node","args":[peer],
                "env":{"LUMO_DRAFT_POOL_LOG":root.join("agent.jsonl"),"CODEX_HOME":root}}],
            "profiles":[{"id":"hy4","name":"Hy4 profile","protocol":"responses","baseUrl":"http://127.0.0.1:1",
                "model":"Hy4-flash","headers":{"X-Test":"secret"}}],
            "workspaces":[{"id":"project","path":root}],
            "providerInstances":[{"id":"other","agentId":"claude","name":"Other account"}]
        })
    }

    #[test]
    fn request_accepts_only_installed_selections_and_authorized_project_paths() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR"));
        let data = catalog(root);
        let run = |args| {
            build_request(
                &data,
                &[],
                serde_json::from_value(args).unwrap(),
                root,
                "test",
            )
        };
        assert!(run(json!({"agentId":"unknown","prompt":"inspect"}))
            .unwrap_err()
            .contains("未找到"));
        assert!(run(
            json!({"agentId":"codex","prompt":"inspect","nativeModel":"native","profileId":"hy4"})
        )
        .unwrap_err()
        .contains("选择一个"));
        assert!(
            run(json!({"agentId":"codex","prompt":"inspect","providerInstanceId":"other"}))
                .unwrap_err()
                .contains("不属于")
        );
        assert!(
            run(json!({"agentId":"codex","prompt":"inspect","workspaceId":"project"}))
                .unwrap_err()
                .contains("workspace.read")
        );
        let args = serde_json::from_value(
            json!({"agentId":"codex","prompt":"inspect","workspaceId":"project"}),
        )
        .unwrap();
        let request = build_request(&data, &[json!("workspace.read")], args, root, "test").unwrap();
        assert_eq!(Path::new(&request.cwd), dunce::canonicalize(root).unwrap());
        assert!(request.session_id.is_empty());
        assert!(request.resume_id.is_none());
        assert_eq!(request.action.as_deref(), Some("textDraft"));
        let list = listed(&data);
        assert_eq!(list["profiles"][0]["model"], "Hy4-flash");
        assert!(!list.to_string().contains("secret"));
        assert!(serde_json::from_value::<Request>(
            json!({"agentId":"codex","prompt":"inspect","cwd":"/tmp"})
        )
        .is_err());
    }

    #[tokio::test]
    async fn headless_codex_launch_receives_the_native_or_configured_model() {
        let id = format!("plugin-agent-test-{}", uuid::Uuid::new_v4());
        let root = crate::data_paths::scratch(&id).unwrap();
        let config = catalog(root.path());
        for (selection, model) in [
            (json!({"nativeModel":"native-test"}), "native-test"),
            (json!({"profileId":"hy4"}), "Hy4-flash"),
        ] {
            let mut args = json!({"agentId":"codex","prompt":"inspect fixture"});
            args.as_object_mut()
                .unwrap()
                .extend(selection.as_object().unwrap().clone());
            let request = build_request(
                &config,
                &[],
                serde_json::from_value(args).unwrap(),
                root.path(),
                &uuid::Uuid::new_v4().to_string(),
            )
            .unwrap();
            let (_stop, cancel) = watch::channel(false);
            let output = crate::engine::text_draft(
                request,
                std::env::var("PATH").unwrap(),
                Some(cancel),
                Some("fixture-key".into()),
            )
            .await
            .unwrap();
            assert!(output.contains("inspect fixture"));
            let log = std::fs::read_to_string(root.path().join("agent.jsonl")).unwrap();
            let start = log
                .lines()
                .rev()
                .filter_map(|line| serde_json::from_str::<Value>(line).ok())
                .find(|row| row["method"] == "thread/start")
                .unwrap();
            assert_eq!(start["params"]["model"], model);
            assert_eq!(start["params"]["ephemeral"], true);
            assert!(start["params"]["sandbox"].is_null());
            let profile = start["params"]["permissions"].as_str().unwrap();
            let scope = &start["params"]["config"]["permissions"][profile];
            assert_eq!(
                scope["filesystem"][root.path().canonicalize().unwrap().to_str().unwrap()],
                "read"
            );
            assert_eq!(scope["filesystem"][":minimal"], "read");
            assert_eq!(scope["network"]["enabled"], false);
        }
    }

    #[tokio::test]
    async fn codex_without_confirmed_profile_receives_no_agent_turn() {
        let id = format!("plugin-agent-test-{}", uuid::Uuid::new_v4());
        let root = crate::data_paths::scratch(&id).unwrap();
        let mut config = catalog(root.path());
        config["agents"][0]["env"]["LUMO_TEST_IGNORE_PERMISSION_PROFILE"] = json!("1");
        let request = build_request(
            &config,
            &[],
            serde_json::from_value(json!({
                "agentId":"codex","prompt":"fixture-only","nativeModel":"test"
            }))
            .unwrap(),
            root.path(),
            &id,
        )
        .unwrap();
        let result =
            crate::engine::text_draft(request, std::env::var("PATH").unwrap(), None, None).await;
        assert!(result.unwrap_err().contains("未确认后台插件的项目读取限制"));
        let log = std::fs::read_to_string(root.path().join("agent.jsonl")).unwrap();
        assert!(log.contains("thread/start"));
        assert!(!log.contains("turn/start"));
    }
}
