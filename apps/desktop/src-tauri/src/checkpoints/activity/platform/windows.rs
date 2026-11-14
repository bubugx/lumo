use super::*;
use crate::checkpoints::windows::{FileLock, Ledger, PrivateDirectory};

pub(in crate::checkpoints::activity) struct Lock {
    pub scope: Scope,
    file: FileLock,
    directory: PrivateDirectory,
}
impl Lock {
    pub fn open(scope: Scope) -> Result<Self, String> {
        let base = scope.runtime.parent().ok_or("工作区活动目录无效")?;
        let name = scope
            .runtime
            .file_name()
            .and_then(|v| v.to_str())
            .ok_or("工作区活动目录名称无效")?;
        let directory = PrivateDirectory::open_or_create(base)?.open_child(name)?;
        let file = FileLock::new(directory.file("restore.lock", false)?);
        Ok(Self {
            scope,
            file,
            directory,
        })
    }
    pub fn try_exclusive(&self) -> Result<bool, String> {
        self.file.exclusive()
    }
    pub fn wait_exclusive(&self) -> Result<bool, String> {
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
            if self.file.shared()? {
                return Ok(());
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        Err("工作区正在恢复，暂时不能启动任务或终端。".into())
    }
    pub fn db(&self) -> Result<Ledger, String> {
        let db = Ledger::open(&self.directory, &self.scope.runtime.join("activity.sqlite"))?;
        initialize(&db)?;
        Ok(db)
    }
}

#[cfg(test)]
mod tests;
