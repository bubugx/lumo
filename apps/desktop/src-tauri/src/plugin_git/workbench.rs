use super::{operations, repository, write};
use crate::{host_store::HostStore, Hub};
use serde_json::Value;
use std::path::Path;
use tauri::{State, Webview};

pub(super) async fn execute(
    store: &HostStore,
    cwd: &Path,
    session_id: &str,
    action: &str,
    args: &Value,
) -> Result<Value, String> {
    if !cwd.is_absolute() {
        return Err("请选择绝对工作目录".into());
    }
    // Resolve the checkout displayed by the file viewer, including linked worktrees.
    let Some(root) = repository::discover(cwd).await? else {
        return if action == "status" {
            Ok(Value::Null)
        } else {
            Err("当前目录不属于 Git 仓库".into())
        };
    };
    if action == "status" {
        return repository::summary(&root).await;
    }
    let id = repository::identity(&root);
    if args["repositoryId"] != id {
        return Err("Git 仓库已切换，请刷新后重试".into());
    }
    match action {
        "write"
            if matches!(
                args["operation"].as_str(),
                Some("stage" | "unstage" | "commit")
            ) =>
        {
            write(store, &root, &id, session_id, args).await
        }
        "diff" | "graph" | "commitDiff" => operations::read(&root, action, args).await,
        _ => Err("不支持此文件查看器 Git 操作".into()),
    }
}

#[tauri::command]
pub(crate) async fn file_workbench_git(
    view: Webview,
    state: State<'_, Hub>,
    cwd: String,
    session_id: Option<String>,
    action: String,
    args: Value,
) -> Result<Value, String> {
    if view.label() != "main" {
        return Err("此操作仅供主工作台使用".into());
    }
    execute(
        &state.host,
        Path::new(&cwd),
        session_id.as_deref().unwrap_or(""),
        &action,
        &args,
    )
    .await
}
