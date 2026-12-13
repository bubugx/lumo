use super::{
    command::{git, remote as git_remote, value, Output},
    repository::{self, LOG_FORMAT, VISIBLE_REFS},
};
use serde_json::{json, Value};
use std::path::{Component, Path};

fn string<'a>(args: &'a Value, key: &str, max: usize) -> Result<&'a str, String> {
    args[key]
        .as_str()
        .filter(|v| !v.trim().is_empty() && v.len() <= max && !v.contains('\0'))
        .ok_or_else(|| format!("Git 参数 {key} 无效"))
}

fn path(path: &str) -> Result<&str, String> {
    if Path::new(path)
        .components()
        .all(|p| matches!(p, Component::Normal(_)))
        && !path.is_empty()
    {
        Ok(path)
    } else {
        Err("请选择仓库内的相对文件路径".into())
    }
}

fn page(args: &Value, default: usize, max: usize) -> (usize, usize) {
    let limit = args["limit"]
        .as_u64()
        .unwrap_or(default as u64)
        .clamp(1, max as u64);
    let offset = args["offset"].as_u64().unwrap_or(0).min(100_000);
    (offset as usize, limit as usize)
}

fn patch(output: Output) -> Value {
    json!({"patch":output.text,"truncated":output.truncated})
}

const DIFF: &[&str] = &[
    "--literal-pathspecs",
    "diff",
    "--no-color",
    "--no-ext-diff",
    "--no-textconv",
];

async fn diff_blob(cwd: &Path, revision: Option<&str>, path: &str) -> Result<String, String> {
    let Some(revision) = revision else { return Ok(String::new()) };
    let object = format!("{revision}:{path}");
    let output = git(cwd, &["cat-file", "blob", &object]).await?;
    if !output.success() {
        return Ok(String::new());
    }
    if output.truncated || output.text.contains(['\0', '\u{fffd}']) {
        return Err("二进制或超过 2 MiB 的文件请使用补丁预览".into());
    }
    Ok(output.text)
}

async fn working_text(cwd: &Path, selected: &str) -> Result<String, String> {
    let path = cwd.join(selected);
    let check = |error: std::io::Error| error.to_string();
    if std::fs::symlink_metadata(&path).is_err_and(|error| error.kind() == std::io::ErrorKind::NotFound) {
        return Ok(String::new());
    }
    let path = crate::storage::within(cwd.to_str().ok_or("仓库路径无效")?, selected)?;
    if !std::fs::metadata(&path).map_err(check)?.is_file() {
        return Err("仅支持普通文本文件".into());
    }
    use tokio::io::AsyncReadExt;
    let mut raw = Vec::new();
    tokio::fs::File::open(path).await.map_err(check)?
        .take(2 * 1024 * 1024 + 1).read_to_end(&mut raw).await.map_err(check)?;
    if raw.len() > 2 * 1024 * 1024 || raw.contains(&0) {
        return Err("二进制或超过 2 MiB 的文件请使用补丁预览".into());
    }
    String::from_utf8(raw).map_err(|_| "此文件不是 UTF-8 文本".into())
}

pub(super) async fn read(cwd: &Path, action: &str, args: &Value) -> Result<Value, String> {
    match action {
        "refs" => repository::refs(cwd).await,
        "graph" => {
            let (offset, limit) = page(args, 80, 160);
            let skip = format!("--skip={offset}");
            let count = format!("--max-count={}", limit + 1);
            let mut command = vec![
                "log",
                "--topo-order",
                "--decorate=short",
                "-z",
                LOG_FORMAT,
                &skip,
                &count,
            ];
            let target;
            let exclude;
            if args["target"].is_string() {
                target = repository::revision(cwd, string(args, "target", 1024)?).await?;
                command.push(&target);
                if args["base"].is_string() {
                    let base = repository::revision(cwd, string(args, "base", 1024)?).await?;
                    exclude = format!("^{base}");
                    command.push(&exclude);
                }
            } else {
                command.extend_from_slice(VISIBLE_REFS);
                if repository::head(cwd).await?.is_some() {
                    command.push("HEAD");
                } else if repository::refs(cwd)
                    .await?
                    .as_array()
                    .is_some_and(|refs| refs.is_empty())
                {
                    return Ok(json!({"commits":[],"hasMore":false}));
                }
            }
            command.push("--");
            let mut rows = repository::parse_commits(&value(cwd, &command).await?);
            let has_more = rows.len() > limit;
            rows.truncate(limit);
            Ok(json!({"commits":rows,"hasMore":has_more}))
        }
        "diff" => {
            let selected = path(string(args, "path", 4096)?)?;
            let section = string(args, "section", 16)?;
            if args["editor"] == true {
                let previous = args["previous"].as_str().map(path).transpose()?.unwrap_or(selected);
                let (original, modified) = match section {
                    "index" => tokio::try_join!(diff_blob(cwd, Some("HEAD"), previous), diff_blob(cwd, Some(""), selected))?,
                    "tree" => tokio::try_join!(diff_blob(cwd, Some(""), previous), working_text(cwd, selected))?,
                    "untracked" => (String::new(), working_text(cwd, selected).await?),
                    _ => return Err("未知的工作区差异类型".into()),
                };
                return Ok(json!({"path":selected,"original":original,"modified":modified}));
            }
            let mut command = DIFF.to_vec();
            match section {
                "index" => command.push("--cached"),
                "tree" => {}
                "untracked" => {
                    let found = value(
                        cwd,
                        &[
                            "--literal-pathspecs",
                            "ls-files",
                            "--others",
                            "--exclude-standard",
                            "-z",
                            "--",
                            selected,
                        ],
                    )
                    .await?;
                    if !found.split_terminator('\0').any(|entry| entry == selected) {
                        return Err("此文件已不在未跟踪列表，请刷新".into());
                    }
                    let target = cwd.join(selected);
                    if std::fs::symlink_metadata(&target).is_ok_and(|meta| meta.is_file())
                        && !dunce::canonicalize(&target).is_ok_and(|file| file.starts_with(cwd))
                    {
                        return Err("文件链接指向仓库外部".into());
                    }
                    let null = if cfg!(windows) { "NUL" } else { "/dev/null" };
                    let output = git(
                        cwd,
                        &[
                            "diff",
                            "--no-index",
                            "--no-ext-diff",
                            "--no-textconv",
                            "--",
                            null,
                            selected,
                        ],
                    )
                    .await?;
                    return if output.code == Some(1) {
                        Ok(patch(output))
                    } else {
                        output.check().map(patch)
                    };
                }
                _ => return Err("未知的工作区差异类型".into()),
            }
            command.push("--");
            if let Some(previous) = args["previous"].as_str() {
                command.push(path(previous)?);
            }
            command.push(selected);
            git(cwd, &command).await?.check().map(patch)
        }
        "compare" | "commitDiff" => {
            let (base, target) = if action == "compare" {
                let base = string(args, "base", 1024)?;
                let target = string(args, "target", 1024)?;
                let (left, right) = tokio::try_join!(
                    repository::revision(cwd, base),
                    repository::revision(cwd, target)
                )?;
                let left = if args["mode"] == "mergeBase" {
                    value(cwd, &["merge-base", &left, &right])
                        .await?
                        .trim()
                        .to_owned()
                } else {
                    left
                };
                (Some(left), right)
            } else {
                let target = repository::revision(cwd, string(args, "target", 1024)?).await?;
                let parent = git(
                    cwd,
                    &["rev-parse", "--verify", "--quiet", &format!("{target}^1")],
                )
                .await?;
                let base = match parent.code {
                    Some(0) => Some(parent.text.trim().into()),
                    Some(1) => None,
                    _ => return Err(parent.check().err().unwrap_or_default()),
                };
                (base, target)
            };
            if args["editor"] == true {
                let selected = path(string(args, "path", 4096)?)?;
                let previous = args["previous"].as_str().map(path).transpose()?.unwrap_or(selected);
                let (original, modified) = tokio::try_join!(
                    diff_blob(cwd, base.as_deref(), previous),
                    diff_blob(cwd, Some(&target), selected)
                )?;
                return Ok(json!({"path":selected,"original":original,"modified":modified}));
            }
            let mut command = if base.is_some() {
                DIFF.to_vec()
            } else {
                vec![
                    "--literal-pathspecs",
                    "diff-tree",
                    "--root",
                    "--no-commit-id",
                    "-r",
                    "--no-color",
                    "--no-ext-diff",
                    "--no-textconv",
                ]
            };
            if args["path"].is_string() || args["patch"] == true {
                command.push("--patch");
            } else {
                command.extend(["--name-status", "-z", "--find-renames"]);
            }
            if let Some(base) = &base {
                command.push(base);
            }
            command.extend([&target, "--"]);
            if let Some(previous) = args["previous"].as_str() {
                command.push(path(previous)?);
            }
            if let Some(selected) = args["path"].as_str() {
                command.push(path(selected)?);
            }
            let result = git(cwd, &command).await?.check()?;
            if command.contains(&"--patch") {
                return Ok(patch(result));
            }
            if result.truncated {
                return Err("比较涉及的文件过多，请选择更小的提交范围".into());
            }
            let mut fields = result.text.split_terminator('\0');
            let mut files = Vec::new();
            while let (Some(status), Some(first)) = (fields.next(), fields.next()) {
                let renamed = status.starts_with(['R', 'C']);
                let path = if renamed {
                    fields.next().ok_or("Git 返回了不完整的重命名记录")?
                } else {
                    first
                };
                files
                    .push(json!({"path":path,"previous":renamed.then_some(first),"status":status}));
            }
            Ok(json!({"files":files,"base":base,"target":target}))
        }
        "stashes" => {
            let data = value(
                cwd,
                &[
                    "stash",
                    "list",
                    "--max-count=100",
                    "--format=%gd%x00%H%x00%gs",
                ],
            )
            .await?;
            Ok(json!(data
                .lines()
                .filter_map(|entry| {
                    let mut fields = entry.split('\0');
                    Some(
                        json!({"ref":fields.next()?,"sha":fields.next()?,"subject":fields.next()?}),
                    )
                })
                .collect::<Vec<_>>()))
        }
        _ => Err("未知的 Git 读取操作".into()),
    }
}

async fn branch_name(cwd: &Path, branch: &str) -> Result<(), String> {
    if branch.starts_with('-') || branch.starts_with('@') || branch.chars().any(char::is_control) {
        return Err("分支名称无效".into());
    }
    git(cwd, &["check-ref-format", "--branch", branch])
        .await?
        .check()?;
    Ok(())
}

pub(super) const WRITES: &[&str] = &[
    "stage",
    "unstage",
    "commit",
    "branchCreate",
    "branchDelete",
    "tagDelete",
    "switch",
    "merge",
    "stashSave",
    "stashApply",
    "stashDrop",
    "fetch",
    "pull",
    "push",
];

pub(super) async fn discard(cwd: &Path, files: &Value, args: &Value) -> Result<Value, String> {
    let selected = path(string(args, "path", 4096)?)?;
    let expected = string(args, "expectedWorktreeVersion", 64)?;
    let file = files
        .as_array()
        .into_iter()
        .flatten()
        .find(|file| file["path"] == selected && file["worktreeVersion"] == expected)
        .ok_or("文件状态已变化，请刷新后重新确认")?;
    let flag = file["tree"].as_str().unwrap_or_default();
    let target = cwd.join(selected);
    if repository::worktree_version(&target, flag).as_deref() != Some(expected) {
        return Err("文件状态已变化，请刷新后重新确认".into());
    }
    if flag == "?" {
        let parent = target.parent().ok_or("文件目录无效")?;
        if !dunce::canonicalize(parent).is_ok_and(|resolved| resolved == parent) {
            return Err("文件目录已变化，请刷新后重新确认".into());
        }
        // Remove only the selected file or symlink, even if the path becomes a directory.
        tokio::fs::remove_file(target).await.map_err(|error| error.to_string())?;
        return Ok(json!({"message":"已删除未跟踪文件"}));
    }
    git(cwd, &["--literal-pathspecs", "restore", "--worktree", "--", selected])
        .await?
        .check()?;
    Ok(json!({"message":"已丢弃未暂存更改"}))
}

pub(super) async fn write(cwd: &Path, operation: &str, args: &Value) -> Result<Value, String> {
    let args_for_files = || -> Result<Vec<&str>, String> {
        let files = args["paths"]
            .as_array()
            .filter(|p| !p.is_empty() && p.len() <= 500)
            .ok_or("请选择 1 至 500 个文件")?;
        files
            .iter()
            .map(|v| {
                v.as_str()
                    .filter(|v| v.len() <= 4096 && !v.contains('\0'))
                    .ok_or("文件路径无效".into())
                    .and_then(path)
            })
            .collect()
    };
    let branch = || string(args, "branch", 512);
    let output = match operation {
        "stage" | "unstage" => {
            let mut command = if operation == "stage" {
                vec!["--literal-pathspecs", "add", "-A", "--"]
            } else if repository::head(cwd).await?.is_some() {
                vec!["--literal-pathspecs", "restore", "--staged", "--"]
            } else {
                vec!["--literal-pathspecs", "rm", "--cached", "-r", "--"]
            };
            command.extend(args_for_files()?);
            git(cwd, &command).await?
        }
        "commit" => git(cwd, &["commit", "-m", string(args, "message", 10000)?]).await?,
        "branchCreate" => {
            let name = branch()?;
            branch_name(cwd, name).await?;
            let starting = match args["start"].as_str() {
                Some(rev) => repository::revision(cwd, rev).await?,
                None => repository::head(cwd).await?.ok_or("请先创建首个提交")?,
            };
            if args["checkout"] == true {
                git(cwd, &["switch", "-c", name, &starting]).await?
            } else {
                git(cwd, &["branch", "--", name, &starting]).await?
            }
        }
        "branchDelete" | "switch" => {
            let name = branch()?;
            branch_name(cwd, name).await?;
            let command = if operation == "switch" {
                ["switch", "--no-guess", "--", name]
            } else {
                ["branch", "-d", "--", name]
            };
            git(cwd, &command).await?
        }
        "tagDelete" => {
            let tag = string(args, "tag", 512)?;
            let sha = string(args, "sha", 64)?;
            if ![40, 64].contains(&sha.len()) || !sha.bytes().all(|b| b.is_ascii_hexdigit()) || sha.bytes().all(|b| b == b'0') {
                return Err("标签版本无效，请刷新后重试".into());
            }
            let reference = format!("refs/tags/{tag}");
            git(cwd, &["check-ref-format", &reference]).await?.check()?;
            // Delete only the exact tag object the user reviewed, including annotated tags.
            git(cwd, &["update-ref", "-d", &reference, sha]).await?
        }
        "merge" => {
            let target = repository::revision(cwd, string(args, "target", 1024)?).await?;
            git(cwd, &["merge", "--ff-only", "--", &target]).await?
        }
        "stashSave" => {
            let mut command = vec!["stash", "push", "--include-untracked"];
            if args["message"].is_string() {
                command.extend(["-m", string(args, "message", 1000)?]);
            }
            git(cwd, &command).await?
        }
        "stashApply" | "stashDrop" => {
            let id = string(args, "sha", 64)?;
            if ![40, 64].contains(&id.len()) || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
                return Err("无效的 Stash 提交标识".into());
            }
            if operation == "stashApply" {
                let entries = value(cwd, &["stash", "list", "--format=%H"]).await?;
                if !entries.lines().any(|sha| sha == id) {
                    return Err("此 Stash 已被移除".into());
                }
                git(cwd, &["stash", "apply", "--index", "--", id]).await?
            } else {
                let entries = value(cwd, &["stash", "list", "--format=%gd%x00%H"]).await?;
                let (name, _) = entries
                    .lines()
                    .filter_map(|line| line.split_once('\0'))
                    .find(|(_, sha)| *sha == id)
                    .ok_or("此 Stash 已被移除")?;
                git(cwd, &["stash", "drop", "--", name]).await?
            }
        }
        "fetch" => {
            let remote = string(args, "remote", 256)?;
            let remotes = value(cwd, &["remote"]).await?;
            if !remotes.lines().any(|name| name == remote) {
                return Err("找不到远程仓库".into());
            }
            git_remote(cwd, &["fetch", "--no-recurse-submodules", "--", remote]).await?
        }
        "pull" | "push" => {
            let current = value(cwd, &["symbolic-ref", "--quiet", "HEAD"]).await?;
            let current = current.trim();
            let local = current
                .strip_prefix("refs/heads/")
                .ok_or("请先切换到本地分支")?;
            let (remote, target, publish) = if operation == "push" && args["remote"].is_string() {
                let remote = string(args, "remote", 256)?;
                let remotes = value(cwd, &["remote"]).await?;
                if !remotes.lines().any(|name| name == remote) {
                    return Err("找不到远程仓库".into());
                }
                (remote.to_owned(), current.to_owned(), true)
            } else {
                let remote = value(cwd, &["config", "--get", &format!("branch.{local}.remote")])
                    .await
                    .map_err(|_| "当前分支未配置上游，请先设置跟踪分支")?;
                let target =
                    value(cwd, &["config", "--get", &format!("branch.{local}.merge")]).await?;
                (remote.trim().to_owned(), target.trim().to_owned(), false)
            };
            if !target.starts_with("refs/heads/") {
                return Err("上游分支配置无效".into());
            }
            if operation == "pull" {
                git_remote(
                    cwd,
                    &[
                        "pull",
                        "--ff-only",
                        "--no-rebase",
                        "--no-recurse-submodules",
                        "--",
                        &remote,
                        &target,
                    ],
                )
                .await?
            } else {
                let spec = format!("{current}:{target}");
                let mut command = vec![
                    "-c",
                    "push.followTags=false",
                    "-c",
                    "push.recurseSubmodules=no",
                    "push",
                ];
                if publish {
                    command.push("--set-upstream");
                }
                command.extend(["--", &remote, &spec]);
                git_remote(cwd, &command).await?
            }
        }
        _ => return Err("未知的 Git 写操作".into()),
    }
    .check()?;
    let message = if ["fetch", "pull", "push"].contains(&operation) {
        super::command::redact_urls(output.text.trim())
    } else {
        output.text.trim().to_owned()
    };
    Ok(json!({"message":message,"head":repository::head(cwd).await?}))
}
