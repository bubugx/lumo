use super::*;
use crate::host_team::workcopy;
use std::path::{Path, PathBuf};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Workspace {
    pub path: String,
    #[serde(default)]
    pub custom: bool,
    pub source: String,
    pub kind: String,
    pub status: String,
    pub base_commit: Option<String>,
    pub git_dir: Option<String>,
    pub retained_commit: Option<String>,
    pub output_root: String,
    pub error: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub additional: Vec<Workspace>,
}

pub(super) fn validate_path(value: &str) -> Result<(), String> {
    let path = Path::new(value.trim());
    if !value.trim().is_empty()
        && (value.len() > 16000 || value.chars().any(char::is_control)
            || !path.is_absolute()
            || path.components().any(|part| matches!(part, std::path::Component::ParentDir)))
    {
        return Err("工作目录请填写执行电脑上的绝对路径，不支持上级目录符号或控制字符".into());
    }
    Ok(())
}

// Resolve existing parents too, so missing destinations and aliases participate
// in the same directory-conflict checks. Never follow a replaced final symlink.
pub(super) fn requested_path(value: &str) -> Result<PathBuf, String> {
    validate_path(value)?;
    if value.trim().is_empty() { return Err("未指定工作目录".into()); }
    let path = Path::new(value.trim());
    if path.is_symlink() { return Err("任务工作目录不能是符号链接，请选择实际目录".into()); }
    let mut ancestor = path;
    let mut missing = Vec::new();
    while !ancestor.exists() {
        if ancestor.is_symlink() { return Err("工作目录包含失效的符号链接".into()); }
        missing.push(ancestor.file_name().ok_or("工作目录无效")?.to_owned());
        ancestor = ancestor.parent().ok_or("工作目录无效")?;
    }
    if !ancestor.is_dir() { return Err("工作目录或其父级是文件，请选择文件夹".into()); }
    let mut resolved = dunce::canonicalize(ancestor).map_err(error)?;
    for name in missing.into_iter().rev() { resolved.push(name); }
    Ok(resolved)
}

pub(super) fn overlaps(left: &Path, right: &Path) -> bool {
    left.starts_with(right) || right.starts_with(left)
}

fn owned_root(file: &Path, id: &str) -> Result<PathBuf, String> {
    host_store::valid_id(id)?;
    let root = file
        .parent()
        .ok_or("应用目录不可用")?
        .join("task-workspaces");
    if root.exists()
        && std::fs::symlink_metadata(&root)
            .map_err(error)?
            .file_type()
            .is_symlink()
    {
        return Err("任务工作区根目录不能是符号链接".into());
    }
    std::fs::create_dir_all(&root).map_err(error)?;
    let task = root.join(id);
    if task.exists()
        && std::fs::symlink_metadata(&task)
            .map_err(error)?
            .file_type()
            .is_symlink()
    {
        return Err("任务工作区不能是符号链接".into());
    }
    std::fs::create_dir_all(&task).map_err(error)?;
    Ok(dunce::canonicalize(task).map_err(error)?)
}

fn verify(file: &Path, item: &Item, workspace: &Workspace) -> Result<PathBuf, String> {
    let root = owned_root(file, &item.id)?;
    let path = PathBuf::from(&workspace.path);
    if workspace.kind != "project" && workspace.custom == item.draft.workspace_path.trim().is_empty() {
        return Err("工作区创建方式与任务设置不一致，请核对原现场".into());
    }
    let expected = if workspace.kind == "project" {
        dunce::canonicalize(&workspace.source).map_err(error)?
    } else if workspace.custom {
        requested_path(&item.draft.workspace_path)?
    } else {
        root.join("work")
    };
    if path != expected || path.is_symlink() {
        return Err("工作区归属不匹配，未修改目录".into());
    }
    let manifest: Value =
        serde_json::from_slice(&std::fs::read(root.join("manifest.json")).map_err(error)?)
            .map_err(error)?;
    if manifest["taskId"] != item.id
        || manifest["path"] != workspace.path
        || manifest["source"] != workspace.source
        || manifest["workspace"]["custom"].as_bool().unwrap_or(false) != workspace.custom
    {
        return Err("工作区清单不匹配，未修改目录".into());
    }
    let session = item.management.workspace_session_id.as_deref().or(item.session_id.as_deref()).unwrap_or("");
    if !session.is_empty() {
        let output = PathBuf::from(&workspace.output_root);
        let legacy = if workspace.source.is_empty() {
            file.parent().ok_or("应用目录不可用")?.join("chats").join(session).join("artifacts")
        } else {
            Path::new(&workspace.source).join(".lumo/sessions").join(session).join("artifacts")
        };
        if manifest["workspace"]["outputRoot"] != workspace.output_root
            || (output != legacy && output != output_root(file, item, &workspace.source, session)?)
        {
            return Err("成果目录与任务归属不匹配，未修改目录".into());
        }
    }
    if workspace.kind == "worktree" && path.exists() {
        let current = workcopy::git(&path, &["rev-parse", "--absolute-git-dir"])?;
        if workspace.git_dir.as_deref() != Some(current.as_str()) {
            return Err("工作区 Git 归属已改变，现场已保留".into());
        }
    }
    Ok(path)
}
pub(super) fn verify_ready(file: &Path, item: &Item, workspace: &Workspace) -> Result<(), String> {
    if workspace.status != "ready" || !verify(file, item, workspace)?.is_dir() {
        return Err("原工作区不可用，请恢复工作区后继续".into());
    }
    Ok(())
}
fn output_root(file: &Path, item: &Item, source: &str, session: &str) -> Result<PathBuf, String> {
    host_store::valid_id(session)?;
    let snapshot: Value = serde_json::from_slice(&std::fs::read(file).map_err(error)?).map_err(error)?;
    if snapshot["workspaces"].as_array().into_iter().flatten()
        .any(|project| project["id"] == item.draft.workspace_id && project["roots"].is_array())
    {
        let home = crate::projects::managed_home(file.parent().ok_or("应用目录不可用")?, &item.draft.workspace_id)?;
        return crate::data_paths::artifacts(&home, session);
    }
    let base = if source.is_empty() {
        file.parent().ok_or("应用目录不可用")?.to_path_buf()
    } else {
        PathBuf::from(source)
    };
    let components: Vec<&str> = if source.is_empty() {
        vec!["chats", session, "artifacts"]
    } else {
        vec![".lumo", "sessions", session, "artifacts"]
    };
    let mut path = base;
    for component in components {
        path.push(component);
        if path.is_symlink() {
            return Err("任务持久成果目录不能通过符号链接重定向".into());
        }
        std::fs::create_dir_all(&path).map_err(error)?;
    }
    Ok(path)
}

pub(super) fn prepare(
    file: &Path,
    item: &Item,
    source: &str,
    session: &str,
) -> Result<Workspace, String> {
    let root = owned_root(file, &item.id)?;
    if item.management.workspace.is_none() && root.join("manifest.json").is_file() {
        let saved: Value =
            serde_json::from_slice(&std::fs::read(root.join("manifest.json")).map_err(error)?)
                .map_err(error)?;
        if saved["taskId"] == item.id && saved["source"] == source {
            if let Ok(workspace) = serde_json::from_value::<Workspace>(saved["workspace"].clone()) {
                let mut recovered = item.clone();
                recovered.management.workspace = Some(workspace.clone());
                if verify(file, &recovered, &workspace)?.is_dir() {
                    return Ok(workspace);
                }
            }
        }
    }
    if let Some(existing) = &item.management.workspace {
        let path = verify(file, item, existing)?;
        if existing.status == "ready" && path.is_dir() {
            return Ok(existing.clone());
        }
    }
    if !source.is_empty() && item.draft.workspace_path.trim().is_empty()
        && item.draft.workspace_mode.as_deref() != Some("worktree")
        && item.management.workspace.as_ref().is_none_or(|work| work.kind == "project")
    {
        let path = dunce::canonicalize(source).map_err(error)?;
        if !path.is_dir() { return Err("项目目录不可用".into()); }
        let workspace = Workspace {
            path: path.to_string_lossy().into(), custom: true, source: source.into(),
            kind: "project".into(), status: "ready".into(), base_commit: None,
            git_dir: None, retained_commit: None,
            output_root: output_root(file, item, source, session)?.to_string_lossy().into(),
            error: None, additional: vec![],
        };
        save_manifest(file, item, &workspace)?;
        return Ok(workspace);
    }
    if !item.draft.workspace_path.trim().is_empty() {
        return prepare_custom(file, item, source, session);
    }
    let path = root.join("work");
    let mut copy_budget = 512 * 1024 * 1024;
    if path.exists() {
        return Err("发现尚未登记的任务现场，请先核对工作区；未覆盖文件".into());
    }
    let (kind, base) = if source.is_empty() {
        std::fs::create_dir(&path).map_err(error)?;
        if let (Some(existing), Some(run)) =
            (&item.management.workspace, &item.management.checkpoint_run)
        {
            copy_files(
                &Path::new(&existing.output_root).join("workspace").join(run),
                &path,
                &mut copy_budget,
            )?;
        }
        ("directory", None)
    } else {
        let source = workcopy::root(Path::new(source))?;
        let base =
            workcopy::git(&source, &["rev-parse", "--verify", "HEAD^{commit}"]).map_err(|_| {
                "项目需要一个已提交的 Git 基线才能创建独立工作区；普通任务请选择独立任务"
            })?;
        let input = item
            .management
            .workspace
            .as_ref()
            .and_then(|w| w.retained_commit.as_ref())
            .unwrap_or(&base);
        workcopy::create(&source, &path, input)?;
        workcopy::git(
            &path,
            &["checkout", "-B", &format!("lumo/tasks/{}", item.id), input],
        )?;
        ("worktree", Some(input.clone()))
    };
    let output = output_root(file, item, source, session)?;
    std::fs::create_dir_all(&output).map_err(error)?;
    if item
        .management
        .workspace
        .as_ref()
        .is_some_and(|workspace| workspace.status == "released")
        && !source.is_empty()
    {
        let artifacts = crate::data_paths::artifacts(&path, session)?;
        for entry in std::fs::read_dir(&output).map_err(error)? {
            let entry = entry.map_err(error)?;
            let name = entry.file_name();
            let name_text = name.to_string_lossy();
            if name_text.starts_with("task-source-") && name_text.ends_with(".bundle")
                || name_text == "workspace"
            {
                continue;
            }
            copy_files(&entry.path(), &artifacts.join(&name), &mut copy_budget)?;
        }
    }
    let workspace = Workspace {
        path: path.to_string_lossy().into(),
        custom: false,
        source: source.into(),
        kind: kind.into(),
        status: "ready".into(),
        base_commit: base,
        git_dir: if kind == "worktree" { Some(workcopy::git(&path, &["rev-parse", "--absolute-git-dir"])?) } else { None },
        retained_commit: item
            .management
            .workspace
            .as_ref()
            .and_then(|w| w.retained_commit.clone()),
        output_root: output.to_string_lossy().into(),
        error: None,
        additional: vec![],
    };
    save_manifest(file, item, &workspace)?;
    Ok(workspace)
}

fn prepare_custom(file: &Path, item: &Item, source: &str, session: &str) -> Result<Workspace, String> {
    if item.management.workspace.is_some() {
        return Err("用户指定的工作目录已不可用，请恢复原目录后重试；未创建替代现场".into());
    }
    let path = requested_path(&item.draft.workspace_path)?;
    let app_root = dunce::canonicalize(file.parent().ok_or("应用目录不可用")?).map_err(error)?;
    if overlaps(&path, &app_root) {
        return Err("请选择应用数据目录之外的专用工作目录".into());
    }
    let output = output_root(file, item, source, session)?;
    // A standalone snapshot must not contain its own persistent destination.
    if source.is_empty() && overlaps(&path, &output) {
        return Err("工作目录不能包含持久成果目录，请选择专用工作目录".into());
    }
    let empty = if path.is_dir() {
        std::fs::read_dir(&path).map_err(error)?.next().is_none()
    } else { true };
    let direct = !source.is_empty() && dunce::canonicalize(source).map_err(error)? == path;
    if direct && item.draft.workspace_mode.as_deref() == Some("worktree") {
        return Err("独立 worktree 不能使用项目原目录，请选择新目录或空目录".into());
    }
    let (kind, base) = if direct {
        // A folder explicitly selected as both project and execution directory
        // can be an ordinary directory or a repository without a first commit.
        let base = workcopy::root(&path).ok().and_then(|_| workcopy::git(&path, &["rev-parse", "--verify", "HEAD^{commit}"]).ok());
        if base.is_some() { ("worktree", base) } else { ("directory", None) }
    } else if !source.is_empty() && empty {
        let source_root = workcopy::root(Path::new(source))?;
        let base = workcopy::git(&source_root, &["rev-parse", "--verify", "HEAD^{commit}"])
            .map_err(|_| "项目需要已提交的 Git 基线，才能在指定位置创建工作区")?;
        std::fs::create_dir_all(path.parent().ok_or("工作目录无效")?).map_err(error)?;
        // Git accepts an existing empty directory; it never replaces its contents.
        workcopy::git(&source_root, &["worktree", "add", "--detach", "--", path.to_str().ok_or("路径编码无效")?, &base])?;
        workcopy::git(&path, &["checkout", "-b", &format!("lumo/tasks/{}", item.id)])?;
        ("worktree", Some(base))
    } else if !source.is_empty() {
        workcopy::root(&path).map_err(|_| "指定目录已有内容；请选择本项目的仓库根目录或空目录，普通文件夹可选择独立任务")?;
        let common = |directory: &Path| -> Result<PathBuf, String> {
            let value = workcopy::git(directory, &["rev-parse", "--path-format=absolute", "--git-common-dir"])?;
            dunce::canonicalize(value).map_err(error)
        };
        if common(&path)? != common(&workcopy::root(Path::new(source))?)? {
            return Err("指定工作目录不属于执行项目，请更换目录或执行项目".into());
        }
        let base = workcopy::git(&path, &["rev-parse", "--verify", "HEAD^{commit}"])?;
        ("worktree", Some(base))
    } else {
        std::fs::create_dir_all(&path).map_err(error)?;
        // Existing Git directories retain their branch, index and uncommitted files.
        let base = workcopy::root(&path).ok().and_then(|_| workcopy::git(&path, &["rev-parse", "--verify", "HEAD^{commit}"]).ok());
        if base.is_some() { ("worktree", base) } else { ("directory", None) }
    };
    let workspace = Workspace {
        path: path.to_string_lossy().into(),
        custom: true,
        source: source.into(),
        kind: kind.into(),
        status: "ready".into(),
        base_commit: base,
        git_dir: if kind == "worktree" { Some(workcopy::git(&path, &["rev-parse", "--absolute-git-dir"])?) } else { None },
        retained_commit: None,
        output_root: output.to_string_lossy().into(),
        error: None,
        additional: vec![],
    };
    save_manifest(file, item, &workspace)?;
    Ok(workspace)
}

pub(super) fn save_manifest(file: &Path, item: &Item, workspace: &Workspace) -> Result<(), String> {
    crate::storage::save(
        &owned_root(file, &item.id)?.join("manifest.json"),
        &json!({"taskId":item.id,"path":workspace.path,"source":workspace.source,"runId":item.run_id,"checkpointRun":item.management.checkpoint_run,"workspace":workspace}),
    )
}

pub(super) fn follow_removed(
    file: &Path,
    item: &Item,
    work: &Workspace,
    project: &Value,
) -> Result<Workspace, String> {
    verify(file, item, work)?;
    let source = dunce::canonicalize(&work.source).map_err(error)?;
    if !source.is_dir()
        || project["path"]
            .as_str()
            .is_none_or(|path| Path::new(path) != source)
        || workcopy::root(&source)? != source
    {
        return Err("原工作区的绑定项目已改变，请核对项目目录后继续".into());
    }
    Ok(Workspace {
        path: source.to_string_lossy().into(),
        source: work.source.clone(),
        custom: true,
        kind: "project".into(),
        status: "ready".into(),
        base_commit: None,
        git_dir: None,
        retained_commit: None,
        output_root: work.output_root.clone(),
        error: None,
        additional: work.additional.clone(),
    })
}

pub(super) fn recover(file: &Path, item: &Item) -> Result<(Workspace, Option<String>), String> {
    let root = owned_root(file, &item.id)?;
    let raw: Value =
        serde_json::from_slice(&std::fs::read(root.join("manifest.json")).map_err(error)?)
            .map_err(error)?;
    let mut workspace: Workspace =
        serde_json::from_value(raw["workspace"].clone()).map_err(error)?;
    verify(file, item, &workspace)?;
    let run = raw["checkpointRun"].as_str().map(str::to_owned);
    if Path::new(&workspace.path).exists() {
        let restoring = item
            .management
            .workspace
            .as_ref()
            .is_some_and(|workspace| workspace.status == "restoring");
        workspace.error = if restoring && workspace.status == "ready" {
            None
        } else {
            Some("上次现场操作中断，文件仍在保留；可重新检查后重试".into())
        };
        workspace.status = "ready".into();
    } else {
        if workspace.custom {
            return Err("用户指定的工作目录已丢失，请恢复原目录；应用不会自动重建或替换该目录".into());
        }
        if workspace.kind == "worktree" {
            let commit = workspace
                .retained_commit
                .as_ref()
                .ok_or("现场缺失且没有保留版本，请核对项目与备份")?;
            if !commit.bytes().all(|byte| byte.is_ascii_hexdigit())
                || ![40, 64].contains(&commit.len())
            {
                return Err("保留版本无效，未自动重建现场".into());
            }
            let bundle =
                Path::new(&workspace.output_root).join(format!("task-source-{commit}.bundle"));
            if !bundle.is_file() {
                return Err("现场缺失且 Git bundle 不可用，请核对项目与备份".into());
            }
            workcopy::git(
                Path::new(&workspace.source),
                &["bundle", "verify", bundle.to_str().ok_or("备份路径无效")?],
            )?;
        } else {
            let run = run
                .as_deref()
                .ok_or("现场缺失且没有完整目录快照，请核对备份")?;
            if !Path::new(&workspace.output_root)
                .join("workspace")
                .join(run)
                .is_dir()
            {
                return Err("目录快照不可用，未自动创建空现场".into());
            }
        }
        workspace.status = "released".into();
        workspace.error = None;
    }
    for (index, extra) in workspace.additional.clone().iter().enumerate() {
        let child = super::projects::companion(item, Some(extra), index);
        workspace.additional[index] = recover(file, &child)?.0;
    }
    Ok((workspace, run))
}

fn copy_files(source: &Path, destination: &Path, budget: &mut u64) -> Result<(), String> {
    copy_files_except(source, destination, budget, None)
}

fn copy_files_except(source: &Path, destination: &Path, budget: &mut u64, excluded: Option<&Path>) -> Result<(), String> {
    if excluded == Some(source) { return Ok(()); }
    if !source.exists() && !source.is_symlink() {
        return Ok(());
    }
    if destination.is_symlink() {
        return Err("持久成果位置不能是符号链接".into());
    }
    let meta = std::fs::symlink_metadata(source).map_err(error)?;
    if meta.file_type().is_symlink() {
        return Err("成果中存在符号链接，请先保存实际文件；现场已保留".into());
    }
    if meta.is_dir() {
        *budget = budget
            .checked_sub(1)
            .ok_or("成果目录过多，请手动导出后释放")?;
        std::fs::create_dir_all(destination).map_err(error)?;
        for entry in std::fs::read_dir(source).map_err(error)? {
            let entry = entry.map_err(error)?;
            copy_files_except(&entry.path(), &destination.join(entry.file_name()), budget, excluded)?;
        }
    } else if meta.is_file() {
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            if meta.nlink() > 1 {
                return Err("成果含有硬链接，请先导出实际文件；现场已保留".into());
            }
        }
        *budget = budget
            .checked_sub(meta.len().max(1))
            .ok_or("成果超过 512 MB，请手动导出后释放工作区")?;
        if destination.is_symlink() {
            return Err("持久成果位置不能是符号链接".into());
        }
        if destination.exists() {
            if std::fs::metadata(destination).map_err(error)?.len() != meta.len() {
                return Err("持久成果已有同名不同内容，请核对后重新保存；现场已保留".into());
            }
            if std::fs::read(source).map_err(error)? != std::fs::read(destination).map_err(error)? {
                return Err("持久成果已有同名不同内容，请核对后重新保存；现场已保留".into());
            }
        } else {
            std::fs::copy(source, destination).map_err(error)?;
        }
    } else {
        return Err("成果包含特殊文件，请先导出；现场已保留".into());
    }
    Ok(())
}

pub(super) fn checkpoint(file: &Path, item: &mut Item) -> Result<(), String> {
    if let Some(work) = item.management.workspace.clone() {
        for (index, extra) in work.additional.iter().enumerate() {
            let mut child = super::projects::companion(item, Some(extra), index);
            checkpoint(file, &mut child)?;
            item.management.workspace.as_mut().unwrap().additional[index] = child.management.workspace.unwrap();
        }
    }
    checkpoint_one(file, item)
}

fn save_session_artifacts(path: &Path, session: &str, workspace: &Workspace, budget: &mut u64) -> Result<(), String> {
    let artifacts = crate::data_paths::artifacts(path, session)?;
    let output = Path::new(&workspace.output_root);
    if artifacts == output {
        return Ok(());
    }
    copy_files(&artifacts, output, budget)
}

fn checkpoint_one(file: &Path, item: &mut Item) -> Result<(), String> {
    let Some(workspace) = item.management.workspace.clone() else {
        return Ok(());
    };
    if workspace.status != "ready" {
        return Ok(());
    }
    let path = verify(file, item, &workspace)?;
    let session = item.session_id.as_deref().ok_or("缺少工作区所属会话")?;
    let mut copy_budget = 512 * 1024 * 1024;
    save_session_artifacts(&path, session, &workspace, &mut copy_budget)?;
    if workspace.kind == "directory" {
        let run = item.run_id.as_deref().ok_or("缺少成果轮次")?;
        copy_files_except(
            &path,
            &Path::new(&workspace.output_root)
                .join("workspace")
                .join(run),
            &mut copy_budget,
            Some(Path::new(&workspace.output_root)),
        )?;
    }
    if workspace.kind == "worktree" {
        let base = workspace
            .retained_commit
            .as_ref()
            .or(workspace.base_commit.as_ref())
            .ok_or("缺少工作区输入版本")?;
        let (commit, _) =
            workcopy::snapshot(&path, base, &owned_root(file, &item.id)?.join("index"))?;
        workcopy::git(
            &path,
            &[
                "update-ref",
                &format!("refs/lumo/tasks/{}", item.id),
                &commit,
            ],
        )?;
        let bundle = Path::new(&workspace.output_root).join(format!("task-source-{commit}.bundle"));
        if !bundle.exists() {
            workcopy::git(
                &path,
                &[
                    "bundle",
                    "create",
                    bundle.to_str().ok_or("成果路径编码无效")?,
                    &format!("refs/lumo/tasks/{}", item.id),
                ],
            )?;
        }
        workcopy::git(
            &path,
            &[
                "bundle",
                "verify",
                bundle.to_str().ok_or("成果路径编码无效")?,
            ],
        )?;
        item.management.workspace.as_mut().unwrap().retained_commit = Some(commit);
    }
    item.management.checkpoint_run = item.run_id.clone();
    item.management.checkpoint_error = None;
    save_manifest(file, item, item.management.workspace.as_ref().unwrap())?;
    Ok(())
}

pub(super) fn release(file: &Path, item: &mut Item) -> Result<(), String> {
    if let Some(work) = item.management.workspace.clone().filter(|work| !work.custom) {
        for (index, extra) in work.additional.iter().enumerate() {
            let mut child = super::projects::companion(item, Some(extra), index);
            release(file, &mut child)?;
            item.management.workspace.as_mut().unwrap().additional[index] = child.management.workspace.unwrap();
        }
    }
    release_one(file, item)
}

fn release_one(file: &Path, item: &mut Item) -> Result<(), String> {
    let workspace = item
        .management
        .workspace
        .clone()
        .ok_or("此任务没有独立工作区")?;
    if workspace.custom || workspace.kind == "project" {
        return Err("用户指定的工作目录由用户管理，不参与工作区释放或自动清理".into());
    }
    if workspace.status == "released" {
        return Ok(());
    }
    if workspace.status != "ready" {
        return Err("工作区状态尚未核对完成，请先检查备份和归属，现场已保留".into());
    }
    let path = verify(file, item, &workspace)?;
    if !path.exists() {
        let (saved, run) = recover(file, item)?;
        item.management.workspace = Some(saved);
        item.management.checkpoint_run = run;
        return Ok(());
    }
    if item.stage.as_deref() != Some("done") && item.management.archived_at.is_none()
        && item.management.workspace_cleanup_requested.is_none() {
        return Err("先验收成果再释放现场；未完成任务的工作区会继续保留".into());
    }
    #[cfg(any(target_os = "macos", target_os = "linux", windows))]
    let _lease = crate::checkpoints::activity::cleanup(&workspace.path)?;
    let before = workspace.retained_commit.clone();
    checkpoint_one(file, item)?;
    if workspace.kind == "worktree" {
        if let Some(before) = before.filter(|_| item.stage.as_deref() == Some("done")
            && item.management.workspace_cleanup_requested.is_none()) {
            let after = item
                .management
                .workspace
                .as_ref()
                .and_then(|w| w.retained_commit.as_ref())
                .unwrap();
            if workcopy::git(&path, &["rev-parse", &format!("{before}^{{tree}}")])?
                != workcopy::git(&path, &["rev-parse", &format!("{after}^{{tree}}")])?
            {
                return Err("验收后工作区仍有变更，请重新核对成果再释放".into());
            }
        }
        let ignored = workcopy::git(
            &path,
            &["ls-files", "--others", "--ignored", "--exclude-standard"],
        )?;
        let artifacts = format!(
            ".lumo/sessions/{}/artifacts/",
            item.session_id.as_deref().ok_or("缺少会话")?
        );
        if ignored.lines().any(|name| !name.starts_with(&artifacts)) {
            return Err("工作区存在未保存的忽略文件，请导出或移除后再释放".into());
        }
        if !workcopy::git(&path, &["submodule", "status", "--recursive"])?.is_empty() {
            return Err("工作区包含子模块，请手动保存子模块内容后处理现场".into());
        }
        // The host has retained and compared the exact tree; force only removes this owned, saved copy.
        workcopy::git(
            Path::new(&workspace.source),
            &["worktree", "remove", "--force", "--", &workspace.path],
        )?;
    } else {
        std::fs::remove_dir_all(&path).map_err(error)?;
    }
    let saved = item.management.workspace.as_mut().unwrap();
    saved.status = "released".into();
    saved.error = None;
    save_manifest(file, item, item.management.workspace.as_ref().unwrap())?;
    Ok(())
}

pub(super) fn before_delete(file: &Path, item: &mut Item, active_paths: &[PathBuf]) -> Result<(), String> {
    if let Some(work) = item.management.workspace.clone() {
        for (index, extra) in work.additional.iter().enumerate() {
            let mut child = super::projects::companion(item, Some(extra), index);
            before_delete(file, &mut child, active_paths)?;
            item.management.workspace.as_mut().unwrap().additional[index] = child.management.workspace.unwrap();
        }
    }
    if let Some(workspace) = item.management.workspace.as_ref().filter(|work| work.custom || work.kind == "project") {
        let path = verify(file, item, workspace)?;
        if workspace.status != "ready" || !path.is_dir() {
            return Err("用户指定目录暂不可用，请恢复并保存成果后再删除任务；目录未被修改".into());
        }
        if workspace.kind != "project" && !active_paths.iter().any(|active| overlaps(active, &path)) {
            #[cfg(any(target_os = "macos", target_os = "linux", windows))]
            if let crate::checkpoints::activity::Cleanup::Available(_lease) = crate::checkpoints::activity::try_cleanup(&workspace.path)? {
                return checkpoint_one(file, item);
            }
            #[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
            return checkpoint_one(file, item);
        }
        // The task's own execution has stopped. Preserve its session artifacts
        // without snapshotting or locking files still used by other sessions.
        let session = item.session_id.as_deref().ok_or("缺少工作区所属会话")?;
        let mut budget = 512 * 1024 * 1024;
        save_session_artifacts(&path, session, workspace, &mut budget)
    } else {
        release_one(file, item)
    }
}
