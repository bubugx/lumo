use std::path::{Path, PathBuf};

// Git for Windows can report existing tracked files as deleted (and silently
// omit untracked files) when the worktree path exceeds MAX_PATH. Scope this
// to each command, including helpers spawned by Git, without writing config.
pub(crate) fn command() -> std::process::Command {
    #[cfg(windows)]
    {
        let mut cmd = std::process::Command::new("git");
        crate::cli_process::hide_console_std(&mut cmd);
        cmd.args(["-c", "core.longpaths=true"]);
        cmd
    }
    #[cfg(not(windows))]
    std::process::Command::new("git")
}

pub(crate) fn background_git() -> tokio::process::Command {
    command().into()
}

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
