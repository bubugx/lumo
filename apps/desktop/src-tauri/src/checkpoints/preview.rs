//! Read-only checkpoint inspection. No restore route is exposed here.
use super::git::{oid, valid_path, Git};
use super::*;
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
};
fn changes(before: &[Entry], after: &[Entry]) -> Vec<Change> {
    let a: BTreeMap<_, _> = before.iter().map(|v| (&v.path, v)).collect();
    let b: BTreeMap<_, _> = after.iter().map(|v| (&v.path, v)).collect();
    let names: BTreeSet<_> = a.keys().chain(b.keys()).copied().collect();
    names
        .into_iter()
        .filter_map(|path| {
            let old = a.get(path);
            let new = b.get(path);
            if old == new {
                return None;
            }
            Some(Change {
                path: path.clone(),
                status: if old.is_none() {
                    "added"
                } else if new.is_none() {
                    "deleted"
                } else {
                    "modified"
                }
                .into(),
                before_size: old.map(|v| v.size),
                after_size: new.map(|v| v.size),
            })
        })
        .collect()
}
pub fn preview(store: &HostStore, session: &str, run: &str) -> Result<Preview, String> {
    let before = get_phase(store, run, session, "before")?.ok_or("此任务没有执行前检查点")?;
    let after = get_phase(store, run, session, "after")?.ok_or("任务结束后的检查点尚未保存")?;
    let a = manifest(store, &before.id, session)?;
    let b = manifest(store, &after.id, session)?;
    if a.root != b.root || a.git_dir != b.git_dir || a.common_dir != b.common_dir {
        return Err("任务执行期间工作区或 Git 仓库发生切换，不能比较检查点".into());
    }
    Ok(Preview {
        changes: changes(&a.entries, &b.entries),
        before,
        after,
        can_restore: false,
        restore_reason: "恢复前需单独检查文件、账号及原生会话上下文边界；通过后保留原会话并新建恢复分支。不支持精确分支的 Agent 不提供联合恢复。"
            .into(),
    })
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FilePreview {
    pub path: String,
    pub before: Option<String>,
    pub after: Option<String>,
    pub binary: bool,
    pub reason: Option<String>,
}
pub fn file(
    store: &HostStore,
    session: &str,
    run: &str,
    path: &str,
) -> Result<FilePreview, String> {
    valid_path(path)?;
    let before = get_phase(store, run, session, "before")?.ok_or("没有执行前检查点")?;
    let after = get_phase(store, run, session, "after")?.ok_or("没有执行后检查点")?;
    let a = manifest(store, &before.id, session)?;
    let b = manifest(store, &after.id, session)?;
    if a.root != b.root || a.git_dir != b.git_dir || a.common_dir != b.common_dir {
        return Err("工作区已发生切换，不能比较文件".into());
    }
    let mut binary = false;
    let mut reason = None;
    let mut read = |m: &Manifest| -> Result<Option<String>, String> {
        let Some(entry) = m.entries.iter().find(|e| e.path == path) else {
            return Ok(None);
        };
        if entry.size > 2 * 1024 * 1024 {
            binary = true;
            reason = Some("文件超过 2 MiB，已保存原始内容，暂不提供内联预览。".into());
            return Ok(None);
        }
        let root = fs::canonicalize(&m.root).map_err(failure)?;
        let git = Git {
            cwd: root,
            deadline: Instant::now() + TIME_LIMIT,
        };
        // Git for Windows prints C:/..., while canonical paths use the Win32
        // extended prefix. Compare canonical paths, as manifest loading does,
        // instead of rejecting the same repository's different spelling.
        let git_dir =
            fs::canonicalize(git.text(&["rev-parse", "--absolute-git-dir"])?).map_err(failure)?;
        if git_dir != std::path::Path::new(&m.git_dir) {
            return Err("原 Git 工作区已移动或被替换".into());
        }
        let data = git.output(&["cat-file", "blob", &entry.oid], &[])?;
        if oid(&m.format, &data) != entry.oid || data.len() as u64 != entry.size {
            return Err("检查点文件完整性校验失败".into());
        }
        match String::from_utf8(data) {
            Ok(text) if !text.contains('\0') => Ok(Some(text)),
            _ => {
                binary = true;
                reason = Some("二进制文件已完整保存，暂不提供文本差异预览。".into());
                Ok(None)
            }
        }
    };
    let old = read(&a)?;
    let new = read(&b)?;
    Ok(FilePreview {
        path: path.into(),
        before: old,
        after: new,
        binary,
        reason,
    })
}
#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn task_checkpoint_list(
    state: tauri::State<'_, crate::Hub>,
    session_id: String,
    run_id: Option<String>,
) -> Result<Vec<Checkpoint>, String> {
    let store = state.host.clone();
    tauri::async_runtime::spawn_blocking(move || list(&store, &session_id, run_id.as_deref()))
        .await
        .map_err(failure)?
}
#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn task_checkpoint_preview(
    state: tauri::State<'_, crate::Hub>,
    session_id: String,
    run_id: String,
) -> Result<Preview, String> {
    let store = state.host.clone();
    tauri::async_runtime::spawn_blocking(move || preview(&store, &session_id, &run_id))
        .await
        .map_err(failure)?
}
#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn task_checkpoint_file(
    state: tauri::State<'_, crate::Hub>,
    session_id: String,
    run_id: String,
    path: String,
) -> Result<FilePreview, String> {
    let store = state.host.clone();
    tauri::async_runtime::spawn_blocking(move || file(&store, &session_id, &run_id, &path))
        .await
        .map_err(failure)?
}
