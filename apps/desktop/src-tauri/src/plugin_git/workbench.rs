use super::{command::git, operations, repository, write};
use crate::{host_store::HostStore, Hub};
use serde_json::{json, Value};
use std::path::Path;
use tauri::{State, Webview};

async fn available_worktrees(root: &Path) -> Result<Vec<Value>, String> {
    let output = git(root, &["worktree", "list", "--porcelain", "-z"])
        .await?
        .check()?;
    if output.truncated {
        return Err("Git 工作树过多，无法完整列出".into());
    }
    Ok(output
        .text
        .split("\0\0")
        .filter_map(|record| {
            let mut fields = record.split_terminator('\0');
            let raw = fields.next()?.strip_prefix("worktree ")?;
            let path = dunce::canonicalize(raw).ok().filter(|path| path.is_dir())?;
            let mut branch = None;
            let mut head = None;
            for field in fields {
                if field == "bare" || field.starts_with("prunable") {
                    return None;
                }
                branch = branch.or_else(|| field.strip_prefix("branch refs/heads/"));
                head = head.or_else(|| field.strip_prefix("HEAD "));
            }
            Some(
                json!({"path":path,"name":repository::name(&path),"branch":branch,
            "head":head,"current":path == root}),
            )
        })
        .collect())
}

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
        return if matches!(action, "status" | "context") {
            Ok(Value::Null)
        } else {
            Err("当前目录不属于 Git 仓库".into())
        };
    };
    if action == "status" {
        return repository::summary(&root).await;
    }
    let id = repository::identity(&root);
    if action == "context" {
        let (info, worktrees) =
            tokio::join!(repository::checkout_info(&root), available_worktrees(&root));
        let info = info?;
        let has_other_worktrees =
            worktrees.is_ok_and(|trees| trees.iter().any(|tree| tree["current"] == false));
        return Ok(json!({"id":id,"root":root,"name":repository::name(&root),
            "branch":info["branch"],"worktree":info["worktree"],"hasOtherWorktrees":has_other_worktrees}));
    }
    if args["repositoryId"] != id {
        return Err("Git 仓库已切换，请刷新后重试".into());
    }
    match action {
        "write"
            if matches!(
                args["operation"].as_str(),
                Some("stage" | "unstage" | "commit" | "switch")
            ) =>
        {
            write(store, &root, &id, session_id, args).await
        }
        "branches" => {
            let output = git(
                &root,
                &["for-each-ref", "--format=%(refname:lstrip=2)", "refs/heads"],
            )
            .await?
            .check()?;
            if output.truncated {
                return Err("本地分支过多，无法完整列出".into());
            }
            Ok(json!(output.text.lines().collect::<Vec<_>>()))
        }
        "worktrees" => Ok(Value::Array(available_worktrees(&root).await?)),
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
