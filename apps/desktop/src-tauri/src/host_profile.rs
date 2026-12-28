//! Shared data-directory ownership and resource paths.
use std::{
    fs,
    path::{Path, PathBuf},
};

pub const MARKER: &str = ".lumo-resource-root";
pub fn root(home: &Path, identifier: &str) -> PathBuf {
    if identifier == "studio.lumo.desktop" {
        home.join(".lumo")
    } else {
        home.join(".lumo/instances").join(identifier)
    }
}
pub fn try_lease(root: &Path) -> std::io::Result<Option<fs::File>> {
    fs::create_dir_all(root)?;
    let mut options = fs::OpenOptions::new();
    options.read(true).write(true).create(true).truncate(false);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600).custom_flags(libc::O_NOFOLLOW);
    }
    let file = options.open(root.join("desktop.lock"))?;
    match file.try_lock() {
        Ok(()) => Ok(Some(file)),
        Err(std::fs::TryLockError::WouldBlock) => Ok(None),
        Err(std::fs::TryLockError::Error(error)) => Err(error),
    }
}
pub fn resource_path(root: &Path, relative: impl AsRef<Path>) -> PathBuf {
    if root.join(MARKER).is_file() {
        root.join(relative)
    } else {
        root.join(".lumo").join(relative)
    }
}
pub fn configured_root(home: &Path, identifier: &str) -> PathBuf {
    std::env::var_os("LUMO_HOST_DATA_ROOT")
        .map(PathBuf::from)
        .unwrap_or_else(|| root(home, identifier))
}
