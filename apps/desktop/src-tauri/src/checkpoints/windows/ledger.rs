//! Protected Windows SQLite lifetime. A separate range lock serializes short
//! ledger connections; it is never held for the duration of an Agent task.
use super::{
    handles, ledger_vfs,
    lock::FileLock,
    private::{PrivateDirectory, PrivateFile},
};
use crate::checkpoints::failure;
use std::{
    ops::Deref,
    os::windows::fs::FileExt,
    path::Path,
    time::{Duration, Instant},
};

pub(in crate::checkpoints) struct Ledger {
    // Field order matters: close SQLite, unregister VFS, close pinned names,
    // release the serial lock last. No connection outlives its private tree.
    database: ledger_vfs::Database,
    _pins: [PrivateFile; 2],
    _serial: FileLock,
}
impl Deref for Ledger {
    type Target = rusqlite::Connection;
    fn deref(&self) -> &Self::Target {
        &self.database
    }
}
impl Ledger {
    pub fn transaction_with_behavior(
        &mut self,
        behavior: rusqlite::TransactionBehavior,
    ) -> rusqlite::Result<rusqlite::Transaction<'_>> {
        self.database.transaction_with_behavior(behavior)
    }

    pub fn open(directory: &PrivateDirectory, path: &Path) -> Result<Self, String> {
        directory.validate()?;
        let serial = FileLock::new(directory.file("ledger.lock", false)?);
        let deadline = Instant::now() + Duration::from_secs(5);
        while !serial.exclusive()? {
            if Instant::now() >= deadline {
                return Err("工作区活动账本正忙，请稍后重试".into());
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        // This backend uses a pinned persistent rollback journal. Never ignore
        // or delete a preexisting WAL left by different software or a future
        // storage version: its uncheckpointed transactions may be authoritative.
        directory.require_absent("activity.sqlite-wal")?;
        directory.require_absent("activity.sqlite-shm")?;
        let main = directory.file("activity.sqlite", false)?;
        let journal = directory.file("activity.sqlite-journal", false)?;
        let size = main.file().metadata().map_err(failure)?.len();
        if size != 0 {
            let mut header = [0u8; 20];
            let read = main.file().seek_read(&mut header, 0).map_err(failure)?;
            if size < 100
                || read != 20
                || &header[..16] != b"SQLite format 3\0"
                || header[18] != 1
                || header[19] != 1
            {
                return Err("Windows 活动账本格式不兼容，已保留数据库和恢复日志".into());
            }
        }
        let database = ledger_vfs::open_database(
            path,
            main.file().try_clone().map_err(failure)?,
            journal.file().try_clone().map_err(failure)?,
            handles::verify_sqlite,
        )?;
        Ok(Self {
            database,
            _pins: [main, journal],
            _serial: serial,
        })
    }
}

#[cfg(test)]
mod tests;
