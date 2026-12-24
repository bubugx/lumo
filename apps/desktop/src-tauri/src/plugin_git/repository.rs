use super::command::{git, value};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, VecDeque},
    path::{Path, PathBuf},
    sync::{LazyLock, Mutex},
    time::{Duration, Instant},
};

pub(crate) fn worktree_git_directory(directory: &Path) -> Option<PathBuf> {
    if !directory.is_dir() { return None; }
    for root in directory.ancestors() {
        let dot_git = root.join(".git");
        if dot_git.is_dir() {
            return Some(dot_git);
        }
        if dot_git.is_file() {
            let pointer = std::fs::read_to_string(&dot_git).ok()?;
            return Some(root.join(pointer.trim().strip_prefix("gitdir: ")?));
        }
    }
    None
}

/// HEAD already contains the branch label. Reading it avoids launching two
/// Git processes just to paint the conversation header, including linked worktrees.
pub(super) fn branch_label(directory: &Path) -> Option<Option<String>> {
    let git_dir = worktree_git_directory(directory)?;
    let head = std::fs::read_to_string(git_dir.join("HEAD")).ok()?;
    let head = head.trim();
    if let Some(branch) = head.strip_prefix("ref: refs/heads/").filter(|name| !name.is_empty()) {
        return Some(Some(branch.to_owned()));
    }
    if matches!(head.len(), 40 | 64) && head.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Some(None);
    }
    None
}

pub(super) async fn discover(cwd: &Path) -> Result<Option<PathBuf>, String> {
    if !cwd.is_dir() {
        return Ok(None);
    }
    let output = git(cwd, &["rev-parse", "--show-toplevel"]).await?;
    if !output.success() {
        return if output.error.contains("not a git repository") {
            Ok(None)
        } else {
            Err(output.check().err().unwrap_or_default())
        };
    }
    dunce::canonicalize(output.text.trim_end_matches(['\r', '\n']))
        .map(Some)
        .map_err(|error| format!("无法打开 Git 工作区：{error}"))
}

pub(super) async fn project_info(directory: &Path) -> Result<Value, String> {
    let Some(root) = discover(directory).await? else {
        return Ok(json!({"repository": false}));
    };
    let (branch, git_dir, common_dir) = tokio::try_join!(
        git(&root, &["symbolic-ref", "--quiet", "HEAD"]),
        value(&root, &["rev-parse", "--path-format=absolute", "--git-dir"]),
        value(&root, &["rev-parse", "--path-format=absolute", "--git-common-dir"]),
    )?;
    let branch = if branch.success() {
        let reference = branch.text.trim();
        reference.strip_prefix("refs/heads/").unwrap_or(reference).to_owned()
    } else {
        value(&root, &["rev-parse", "--short", "HEAD"])
            .await?
            .trim()
            .to_owned()
    };
    let worktree = (git_dir != common_dir).then(|| name(&root));
    Ok(json!({"repository": true, "branch": branch, "worktree": worktree}))
}

type DirectoryCache = HashMap<PathBuf, (Instant, Vec<PathBuf>)>;
static REPOSITORIES: LazyLock<Mutex<DirectoryCache>> = LazyLock::new(Default::default);

pub(super) async fn discover_context(directory: &Path, refresh: bool) -> Result<Vec<PathBuf>, String> {
    if !refresh {
        let cache = REPOSITORIES.lock().map_err(|_| "Git 仓库缓存不可用")?;
        if let Some((at, paths)) = cache.get(directory) {
            if at.elapsed() < Duration::from_secs(if paths.is_empty() { 3 } else { 60 }) {
                return Ok(paths.clone());
            }
        }
    }
    let paths = discover_all(directory).await?;
    let mut cache = REPOSITORIES.lock().map_err(|_| "Git 仓库缓存不可用")?;
    if cache.len() >= 64 { cache.clear(); }
    cache.insert(directory.to_owned(), (Instant::now(), paths.clone()));
    Ok(paths)
}

/// Discover worktree roots (including submodules with a .git file) within the
/// configured directory, plus the enclosing repo when opened in a subfolder.
pub(super) async fn discover_all(directory: &Path) -> Result<Vec<PathBuf>, String> {
    let primary = discover(directory).await?;
    let directory = directory.to_owned();
    let candidates = tokio::task::spawn_blocking(move || {
        let mut queue = VecDeque::from([directory]);
        let mut candidates = Vec::new();
        for _ in 0..20_000 {
            let Some(dir) = queue.pop_front() else { break };
            if dir.join(".git").symlink_metadata().is_ok() {
                candidates.push(dir.clone());
                if candidates.len() == 128 {
                    break;
                }
            }
            let Ok(entries) = dir.read_dir() else {
                continue;
            };
            let mut children = entries
                .flatten()
                .filter(|entry| {
                    !matches!(
                        entry.file_name().to_str(),
                        Some(".git" | "node_modules" | "target" | ".venv" | ".lumo" | ".cache" | ".next")
                    ) && entry.file_type().is_ok_and(|kind| kind.is_dir())
                })
                .map(|entry| entry.path())
                .collect::<Vec<_>>();
            children.sort_unstable();
            queue.extend(children);
        }
        candidates
    })
    .await
    .map_err(|e| e.to_string())?;
    use futures_util::{stream, StreamExt};
    let mut repos = primary.into_iter().collect::<Vec<_>>();
    let nested = stream::iter(candidates.into_iter().filter(|path| !repos.contains(path)))
        .map(|path| async move { discover(&path).await.ok().flatten() })
        .buffered(8)
        .filter_map(std::future::ready)
        .collect::<Vec<_>>()
        .await;
    for repo in nested {
        if !repos.contains(&repo) { repos.push(repo); }
    }
    Ok(repos)
}

pub(super) fn name(cwd: &Path) -> &str {
    cwd.file_name()
        .unwrap_or(cwd.as_os_str())
        .to_str()
        .unwrap_or("Git")
}

pub(super) async fn head(cwd: &Path) -> Result<Option<String>, String> {
    let output = git(cwd, &["rev-parse", "--verify", "--quiet", "HEAD"]).await?;
    match output.code {
        Some(0) => Ok(Some(output.text.trim().into())),
        Some(1) => Ok(None),
        _ => Err(output.check().err().unwrap_or_default()),
    }
}

pub(super) fn identity(path: &Path) -> String {
    crate::host_store::fingerprint(&json!(path))
}

pub(super) fn worktree_version(file: &Path, flag: &str) -> Option<String> {
    if !matches!(flag, "?" | "M" | "D" | "T") {
        return None;
    }
    let metadata = match std::fs::symlink_metadata(file) {
        Ok(metadata) if metadata.is_file() || metadata.is_symlink() => metadata,
        Err(error) if flag == "D" && error.kind() == std::io::ErrorKind::NotFound => {
            return Some(crate::host_store::fingerprint(&json!([flag, null])));
        }
        _ => return None,
    };
    #[cfg(unix)]
    let identity = {
        use std::os::unix::fs::MetadataExt;
        (metadata.ino(), metadata.ctime(), metadata.ctime_nsec())
    };
    #[cfg(not(unix))]
    let identity = metadata.created().ok();
    Some(crate::host_store::fingerprint(&json!([
        flag,
        metadata.len(),
        metadata.modified().ok(),
        metadata.is_symlink(),
        identity,
    ])))
}

pub(super) async fn status(cwd: &Path) -> Result<Value, String> {
    let (data, index_path) = tokio::try_join!(
        value(cwd, &["--no-optional-locks", "status", "--porcelain=v1", "-z", "-uall"]),
        value(cwd, &["rev-parse", "--git-path", "index"]),
    )?;
    let index = std::fs::metadata(cwd.join(index_path.trim_end_matches(['\r', '\n'])))
        .ok()
        .map(|metadata| {
            let modified = metadata
                .modified()
                .ok()
                .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok());
            #[cfg(unix)]
            let identity = std::os::unix::fs::MetadataExt::ino(&metadata);
            #[cfg(not(unix))]
            let identity = 0u64;
            (
                metadata.len(),
                modified.map(|time| time.as_nanos().to_string()),
                identity,
            )
        });
    let mut fields = data.split_terminator('\0');
    let mut files = Vec::new();
    while let Some(entry) = fields.next() {
        let Some(path) = entry.get(3..) else {
            return Err("Git 返回了无法读取的文件状态".into());
        };
        let xy = &entry[..2];
        let previous = if xy.contains(['R', 'C']) {
            fields.next()
        } else {
            None
        };
        let conflict = ["DD", "AU", "UD", "UA", "DU", "AA", "UU"].contains(&xy);
        let tree = &xy[1..];
        let worktree_version = if conflict { None } else { worktree_version(&cwd.join(path), tree) };
        files.push(json!({"path":path,"previous":previous,"index":&xy[..1],"tree":tree,
            "conflict":conflict,"worktreeVersion":worktree_version}));
    }
    Ok(json!({
        "version": crate::host_store::fingerprint(&json!([data,index])),
        "files": files
    }))
}

fn safe_remote(url: &str) -> String {
    if let Ok(mut parsed) = reqwest::Url::parse(url) {
        if parsed.host_str().is_some() {
            let _ = parsed.set_username("");
            let _ = parsed.set_password(None);
            parsed.set_query(None);
            parsed.set_fragment(None);
            return parsed.into();
        }
    }
    url.to_owned()
}

pub(super) async fn summary(cwd: &Path) -> Result<Value, String> {
    let (head, status, branch, remotes, common, git_dir, upstream) = tokio::try_join!(
        head(cwd),
        status(cwd),
        git(cwd, &["symbolic-ref", "--quiet", "--short", "HEAD"]),
        value(cwd, &["remote", "-v"]),
        value(cwd, &["rev-parse", "--git-common-dir"]),
        value(cwd, &["rev-parse", "--git-dir"]),
        git(
            cwd,
            &[
                "rev-parse",
                "--abbrev-ref",
                "--symbolic-full-name",
                "@{upstream}"
            ]
        ),
    )?;
    let upstream = upstream.success().then(|| upstream.text.trim().to_owned());
    let counts = if upstream.is_some() {
        let counts = value(
            cwd,
            &["rev-list", "--left-right", "--count", "HEAD...@{upstream}"],
        )
        .await?;
        counts
            .split_whitespace()
            .map(|v| v.parse::<u64>().unwrap_or(0))
            .collect::<Vec<_>>()
    } else {
        vec![]
    };
    let remotes = remotes
        .lines()
        .filter_map(|line| {
            let (name, tail) = line.split_once('\t')?;
            let url = tail.strip_suffix(" (fetch)")?;
            Some(json!({"name":name,"url":safe_remote(url)}))
        })
        .collect::<Vec<_>>();
    Ok(json!({
        "id":identity(cwd),"root":cwd,"name":name(cwd),
        "branch":branch.success().then(|| branch.text.trim().to_owned()),
        "head":head,"worktree":common != git_dir,"remotes":remotes,"upstream":upstream,
        "ahead":counts.first(),"behind":counts.get(1),"files":status["files"],"version":status["version"]
    }))
}

pub(super) async fn refs(cwd: &Path) -> Result<Value, String> {
    let data = value(
        cwd,
        &[
            "for-each-ref",
            "--format=%(refname)%00%(refname:short)%00%(objectname)%00%(upstream:short)",
            "refs/heads",
            "refs/remotes",
            "refs/tags",
        ],
    )
    .await?;
    Ok(json!(data.lines().filter_map(|line| {
        let mut parts = line.split('\0');
        Some(json!({"ref":parts.next()?,"name":parts.next()?,"sha":parts.next()?,"upstream":parts.next()?}))
    }).collect::<Vec<_>>()))
}

pub(super) async fn revision(cwd: &Path, selector: &str) -> Result<String, String> {
    if selector.len() > 1024 || selector.is_empty() || selector.chars().any(char::is_control) {
        return Err("提交或引用无效".into());
    }
    let object = format!("{selector}^{{commit}}");
    let output = git(cwd, &["rev-parse", "--verify", "--end-of-options", &object]).await?;
    if !output.success() {
        return Err(format!("找不到提交或引用 {selector}"));
    }
    Ok(output.text.trim().to_owned())
}

pub(super) fn parse_commits(data: &str) -> Vec<Value> {
    // -z separates records and pretty format uses NUL fields. Empty parent
    // lists and ref decorations therefore survive parsing without sentinels.
    let fields = data.split_terminator('\0').collect::<Vec<_>>();
    fields
        .chunks_exact(6)
        .map(|row| {
            json!({
                "sha":row[0],"parents":row[1].split_whitespace().collect::<Vec<_>>(),
                "author":row[2],"date":row[3],"refs":row[4],"subject":row[5]
            })
        })
        .collect()
}

pub(super) const LOG_FORMAT: &str = "--format=%H%x00%P%x00%an%x00%aI%x00%D%x00%s";
pub(super) const VISIBLE_REFS: &[&str] = &["--branches", "--remotes", "--tags"];
