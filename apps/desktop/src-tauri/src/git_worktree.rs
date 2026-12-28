use std::path::{Path, PathBuf};

pub(crate) fn worktree_git_directory(directory: &Path) -> Option<PathBuf> {
    if !directory.is_dir() {
        return None;
    }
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
