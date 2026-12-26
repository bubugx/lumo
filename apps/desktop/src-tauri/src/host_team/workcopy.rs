//! Host-owned Git workcopies. No branch, index or working file in the source
//! project is changed while preparing or capturing an execution.
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::{Duration, Instant},
};

const OUTPUT_LIMIT: usize = 2 * 1024 * 1024;
const DEADLINE: Duration = Duration::from_secs(30);

pub(crate) fn git(cwd: &Path, args: &[&str]) -> Result<String, String> {
    git_index(cwd, args, None)
}

fn git_index(cwd: &Path, args: &[&str], index: Option<&Path>) -> Result<String, String> {
    let mut command = Command::new("git");
    for key in [
        "GIT_DIR",
        "GIT_WORK_TREE",
        "GIT_COMMON_DIR",
        "GIT_INDEX_FILE",
        "GIT_OBJECT_DIRECTORY",
        "GIT_ALTERNATE_OBJECT_DIRECTORIES",
        "GIT_NAMESPACE",
        "GIT_CONFIG",
        "GIT_CONFIG_COUNT",
        "GIT_CONFIG_PARAMETERS",
        "GIT_EXTERNAL_DIFF",
        "GIT_LITERAL_PATHSPECS",
        "GIT_GLOB_PATHSPECS",
        "GIT_NOGLOB_PATHSPECS",
        "GIT_ICASE_PATHSPECS",
        "GIT_PREFIX",
    ] {
        command.env_remove(key);
    }
    if let Some(index) = index {
        command.env("GIT_INDEX_FILE", index);
    }
    // Deep tracked files can still exceed MAX_PATH under a short checkout.
    // Limit the setting to this Git invocation, including later status/add.
    #[cfg(windows)]
    command.args(["-c", "core.longpaths=true"]);
    command
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_NO_REPLACE_OBJECTS", "1")
        .env("LC_ALL", "C")
        .env("GIT_AUTHOR_NAME", "Lumo Collaboration")
        .env("GIT_AUTHOR_EMAIL", "collaboration@local.invalid")
        .env("GIT_COMMITTER_NAME", "Lumo Collaboration")
        .env("GIT_COMMITTER_EMAIL", "collaboration@local.invalid")
        .args([
            "--no-pager",
            "-c",
            "core.fsmonitor=false",
            "-c",
            "color.ui=false",
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "commit.gpgsign=false",
            "-c",
            "protocol.ext.allow=never",
        ])
        .args(args)
        .current_dir(cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let mut child = command
        .spawn()
        .map_err(|_| "无法启动 Git 准备协作工作副本")?;
    let stdout = child.stdout.take().ok_or("Git 输出不可用")?;
    let stderr = child.stderr.take().ok_or("Git 错误输出不可用")?;
    // Drain both pipes even after the retained budget, so a large error cannot
    // deadlock the process or allocate an unbounded buffer.
    let collect = |mut stream: Box<dyn Read + Send>| {
        let mut out = Vec::new();
        let mut buffer = [0; 8192];
        let mut truncated = false;
        loop {
            let n = stream.read(&mut buffer).map_err(|_| "无法读取 Git 输出")?;
            if n == 0 {
                break;
            }
            let retain = n.min(OUTPUT_LIMIT.saturating_sub(out.len()));
            out.extend_from_slice(&buffer[..retain]);
            truncated |= retain < n;
        }
        Ok::<_, String>((out, truncated))
    };
    let output = std::thread::spawn(move || collect(Box::new(stdout)));
    let errors = std::thread::spawn(move || collect(Box::new(stderr)));
    let deadline = Instant::now() + DEADLINE;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Ok(status),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(5)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                break Err("Git 协作操作超时或中断；已保留原项目与工作副本");
            }
        }
    };
    let (out, truncated) = output.join().map_err(|_| "Git 输出线程中断")??;
    let (err, _) = errors.join().map_err(|_| "Git 错误线程中断")??;
    if !status?.success() {
        // Git errors can contain remote URLs or local configuration values.
        // Return the operation and keep private diagnostics out of events.
        let _ = err;
        return Err(format!(
            "Git 协作操作未完成（{}）；请检查工作副本或冲突",
            args.first().unwrap_or(&"git")
        ));
    }
    if truncated {
        return Err("Git 协作结果超过读取上限，未接受不完整成果".into());
    }
    String::from_utf8(out)
        .map(|s| s.trim_end_matches(['\r', '\n']).into())
        .map_err(|_| "Git 协作结果不是有效 UTF-8".into())
}

pub(super) fn clean(cwd: &Path) -> Result<(), String> {
    if !git(
        cwd,
        &["status", "--porcelain=v1", "--untracked-files=normal"],
    )?
    .is_empty()
    {
        return Err(
            "项目存在未提交改动，请先保存到明确基线后准备代码隔离；不会覆盖或提交原工作区".into(),
        );
    }
    Ok(())
}

pub(super) fn head(cwd: &Path) -> Result<String, String> {
    git(cwd, &["rev-parse", "--verify", "HEAD^{commit}"])
}

pub(super) fn commit_tree(cwd: &Path, tree: &str, parents: &[String]) -> Result<String, String> {
    let mut args = vec!["commit-tree", tree];
    for parent in parents {
        args.extend(["-p", parent]);
    }
    args.extend(["-m", "Lumo immutable collaboration snapshot"]);
    git(cwd, &args)
}

pub(crate) fn snapshot(
    cwd: &Path,
    parent: &str,
    scratch: &Path,
) -> Result<(String, String), String> {
    fs::create_dir_all(scratch).map_err(|_| "无法建立协作快照目录")?;
    let index = scratch.join(format!("index-{}", uuid::Uuid::new_v4()));
    let result = (|| {
        git_index(cwd, &["read-tree", parent], Some(&index))?;
        git_index(cwd, &["add", "--all", "--", "."], Some(&index))?;
        let tree = git_index(cwd, &["write-tree"], Some(&index))?;
        let commit = commit_tree(cwd, &tree, &[parent.into()])?;
        Ok((commit, tree))
    })();
    let _ = fs::remove_file(&index);
    let _ = fs::remove_file(index.with_extension("lock"));
    result
}

pub(super) fn merge(cwd: &Path, base: &str, commits: &[String]) -> Result<String, String> {
    let mut current = base.to_owned();
    for next in commits {
        if next == &current {
            continue;
        }
        let tree = git(cwd, &["merge-tree", "--write-tree", &current, next])?;
        // A successful merge-tree starts with exactly one tree object ID.
        let tree = tree.lines().next().ok_or("整合未生成完整树")?;
        if !tree.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err("整合树标识无效".into());
        }
        current = commit_tree(cwd, tree, &[current, next.clone()])?;
    }
    Ok(current)
}

pub(crate) fn create(cwd: &Path, path: &Path, commit: &str) -> Result<(), String> {
    if path.exists() {
        if head(path)? != commit {
            return Err("已有工作副本与本次输入版本不匹配，未重置现场".into());
        }
        return clean(path);
    }
    fs::create_dir_all(path.parent().ok_or("工作副本位置无效")?)
        .map_err(|_| "无法建立工作副本目录")?;
    let target = path.to_str().ok_or("工作副本路径不是有效 UTF-8")?;
    #[cfg(not(windows))]
    git(cwd, &["worktree", "add", "--detach", "--", target, commit])?;
    #[cfg(windows)]
    {
        // Git for Windows passes the absolute .git path to a child reset.
        // That can hit "$GIT_DIR too big" even with core.longpaths enabled.
        // Discover .git from the new directory instead. Only populate a
        // freshly created worktree, never an existing or interrupted one.
        git(
            cwd,
            &[
                "worktree",
                "add",
                "--detach",
                "--no-checkout",
                "--",
                target,
                commit,
            ],
        )?;
        if let Err(error) = git(path, &["read-tree", "-mu", "HEAD"]) {
            // Let Git refuse removal if there are local changes.
            let _ = git(cwd, &["worktree", "remove", "--", target]);
            return Err(error);
        }
    }
    Ok(())
}

pub(super) fn retain(cwd: &Path, namespace: &str, commit: &str) -> Result<(), String> {
    git(
        cwd,
        &[
            "update-ref",
            &format!("refs/lumo/collaboration/{namespace}"),
            commit,
        ],
    )?;
    Ok(())
}

pub(crate) fn root(cwd: &Path) -> Result<PathBuf, String> {
    let root = PathBuf::from(git(cwd, &["rev-parse", "--show-toplevel"])?);
    let requested = dunce::canonicalize(cwd).map_err(|_| "项目目录不可访问")?;
    let actual = dunce::canonicalize(&root).map_err(|_| "Git 项目目录不可访问")?;
    if requested != actual {
        return Err("任务隔离当前需要以仓库根目录作为项目，未猜测子目录映射".into());
    }
    Ok(actual)
}

pub(super) fn write_file(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .map_err(|_| "无法建立不可变成果文件")?;
    file.write_all(bytes)
        .and_then(|_| file.sync_all())
        .map_err(|_| "无法保存不可变成果文件".into())
}
