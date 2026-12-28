use super::*;
use std::os::{
    fd::AsRawFd,
    unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt},
};
pub(in crate::checkpoints::activity) struct Lock {
    pub scope: Scope,
    file: fs::File,
}
impl Lock {
    pub fn open(scope: Scope) -> Result<Self, String> {
        let runtime_root = scope.runtime.parent().ok_or("工作区活动目录无效")?;
        #[cfg(not(test))]
        {
            // A Server can use a custom profile before the user's default
            // Lumo directory has ever been created.
            let lumo_home = runtime_root.parent().ok_or("Lumo 用户目录无效")?;
            owned_directory(lumo_home, 0o022)?;
        }
        private_directory(runtime_root)?;
        private_directory(&scope.runtime)?;
        let file = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC)
            .open(scope.runtime.join("restore.lock"))
            .map_err(failure)?;
        let m = file.metadata().map_err(failure)?;
        if !m.is_file()
            || m.nlink() != 1
            || m.uid() != unsafe { libc::geteuid() }
            || m.mode() & 0o077 != 0
        {
            return Err("工作区活动锁权限或类型无效".into());
        }
        Ok(Self { scope, file })
    }
    pub fn exclusive(&self) -> bool {
        unsafe { libc::flock(self.file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) == 0 }
    }
    pub fn try_exclusive(&self) -> Result<bool, String> {
        if self.exclusive() {
            return Ok(true);
        }
        let error = std::io::Error::last_os_error();
        if error.kind() == std::io::ErrorKind::WouldBlock {
            Ok(false)
        } else {
            Err(format!("工作区活动锁定失败：{error}"))
        }
    }
    pub fn wait_exclusive(&self) -> Result<bool, String> {
        // A concurrent fork can briefly retain a CLOEXEC descriptor until
        // exec completes. Restore checks tolerate that transient ownership;
        // normal shared Agent admission never waits for exclusive ownership.
        for _ in 0..40 {
            if self.try_exclusive()? {
                return Ok(true);
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        Ok(false)
    }
    pub fn shared(&self) -> Result<(), String> {
        for _ in 0..20 {
            if unsafe { libc::flock(self.file.as_raw_fd(), libc::LOCK_SH | libc::LOCK_NB) } == 0 {
                return Ok(());
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        Err("工作区正在恢复，暂时不能启动任务或终端。".into())
    }
    pub fn db(&self) -> Result<rusqlite::Connection, String> {
        let file = self.scope.runtime.join("activity.sqlite");
        let handle = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC)
            .open(&file)
            .map_err(failure)?;
        let m = handle.metadata().map_err(failure)?;
        if !m.is_file()
            || m.nlink() != 1
            || m.uid() != unsafe { libc::geteuid() }
            || m.mode() & 0o077 != 0
        {
            return Err("工作区活动记录权限或类型无效".into());
        }
        let db = rusqlite::Connection::open(&file).map_err(failure)?;
        db.busy_timeout(Duration::from_secs(5)).map_err(failure)?;
        db.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;")
            .map_err(failure)?;
        initialize(&db)?;
        Ok(db)
    }
}
fn private_directory(path: &Path) -> Result<(), String> {
    owned_directory(path, 0o077)
}

fn owned_directory(path: &Path, forbidden_mode: u32) -> Result<(), String> {
    if let Err(error) = fs::DirBuilder::new().mode(0o700).create(path) {
        if error.kind() != std::io::ErrorKind::AlreadyExists {
            return Err(failure(error));
        }
    }
    let m = fs::symlink_metadata(path).map_err(failure)?;
    if !m.is_dir() || m.uid() != unsafe { libc::geteuid() } || m.mode() & forbidden_mode != 0 {
        return Err("工作区活动目录不是当前用户独占的真实目录".into());
    }
    Ok(())
}
