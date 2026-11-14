//! Pinned-source, handle-relative Windows restore operations. These internal
//! primitives are not a public restore capability: the durable transaction and
//! native-context coordinator must own their use and keep its recovery journal.
use super::{
    handles::{self, Anchor, ChildOpen, Identity, Kind, Lookup, Node},
    inheritance::Inheritance,
    names,
    rename_record::RenameRecord,
    security::Descriptor,
};
use crate::checkpoints::{failure, MAX_FILE, MAX_INDEX};
use std::{
    io::Write,
    mem::{offset_of, size_of},
    path::Path,
};
use windows_sys::{
    Wdk::Storage::FileSystem::{
        FileRenameInformation, NtSetInformationFile, FILE_CREATE, FILE_NON_DIRECTORY_FILE,
        FILE_OPEN, FILE_RENAME_INFORMATION, FILE_WRITE_THROUGH,
    },
    Win32::{Storage::FileSystem::*, System::IO::IO_STATUS_BLOCK},
};

pub(in crate::checkpoints) struct Directory {
    anchor: Anchor,
}
pub(in crate::checkpoints) struct Entry {
    node: Node,
    // Retain the target ancestors after rename, as well as the original ones.
    destination: Option<Anchor>,
    publishable: bool,
}
impl Directory {
    pub fn open(path: &Path) -> Result<Self, String> {
        Ok(Self {
            anchor: Anchor::open(path)?,
        })
    }
    pub fn identity(&self) -> Result<Identity, String> {
        self.anchor.identity()
    }
    pub fn try_clone(&self) -> Result<Self, String> {
        Ok(Self {
            anchor: self.anchor.try_clone()?,
        })
    }
    pub fn lookup(&self, path: &str) -> Result<Lookup, String> {
        self.anchor.try_clone()?.lookup(path)
    }
    pub fn directory(&self, path: &str) -> Result<Option<Self>, String> {
        match self.lookup(path)? {
            Lookup::Missing => Ok(None),
            Lookup::Found(node) => Ok(Some(Self {
                anchor: node.into_directory()?,
            })),
            Lookup::Blocked(_) => Err("Windows 恢复父路径包含普通文件".into()),
        }
    }
    pub fn private_child(&self, name: &str, new: bool) -> Result<Self, String> {
        names::component(name)?;
        let security = Descriptor::current()?;
        let anchor = if new {
            self.anchor
                .try_clone()?
                .private_directory(name, &security, true)?
        } else {
            // Recovery may inspect an existing stage, never recreate a missing
            // one and accidentally claim a different directory as its backup.
            let child = self
                .directory(name)?
                .ok_or("Windows 恢复备份目录已不存在，未重新创建")?;
            child.anchor.validate_private(&security)?;
            child.anchor
        };
        Ok(Self { anchor })
    }
    pub fn validate_private(&self) -> Result<(), String> {
        self.anchor.validate_private(&Descriptor::current()?)
    }
    /// Read/write/delete access plus denied write/delete sharing pins the exact
    /// source through hash checks and rename. Other readers which did not grant
    /// compatible sharing cause a safe failure; they are never terminated.
    pub fn entry(&self, name: &str, expected: Option<&Identity>) -> Result<Option<Entry>, String> {
        self.open_entry(name, expected, None, None, false)
    }
    pub fn publication_entry(
        &self,
        name: &str,
        expected: &Identity,
    ) -> Result<Option<Entry>, String> {
        let entry = self.open_entry(name, Some(expected), None, None, true)?;
        if let Some(entry) = &entry {
            Descriptor::current()?.validate(entry.node.file())?;
        }
        Ok(entry)
    }
    fn open_entry(
        &self,
        name: &str,
        expected: Option<&Identity>,
        create: Option<Kind>,
        security: Option<&Descriptor>,
        publishable: bool,
    ) -> Result<Option<Entry>, String> {
        names::component(name)?;
        let Some(file) = handles::open_relative(
            self.anchor.file(),
            name,
            ChildOpen {
                access: FILE_GENERIC_READ
                    | FILE_GENERIC_WRITE
                    | DELETE
                    | if publishable { WRITE_DAC } else { 0 },
                share: FILE_SHARE_READ,
                disposition: if create.is_some() {
                    FILE_CREATE
                } else {
                    FILE_OPEN
                },
                options: FILE_WRITE_THROUGH
                    | match create {
                        Some(Kind::File) => FILE_NON_DIRECTORY_FILE,
                        Some(Kind::Directory) => {
                            windows_sys::Wdk::Storage::FileSystem::FILE_DIRECTORY_FILE
                        }
                        None => 0,
                    },
                security,
            },
        )?
        else {
            return Ok(None);
        };
        let actual = handles::identity(&file)?;
        if expected.is_some_and(|expected| expected != &actual) {
            return Err("Windows 恢复源文件身份已改变，未移动任何路径".into());
        }
        let info: FILE_STANDARD_INFO = handles::query(&file, FileStandardInfo)?;
        if !info.Directory && info.NumberOfLinks != 1 {
            return Err("Windows 恢复源包含多个硬链接，未移动文件".into());
        }
        let node = self.anchor.node(file)?;
        node.require_restorable()?;
        Ok(Some(Entry {
            node,
            destination: None,
            publishable,
        }))
    }
    pub fn create_file(&self, name: &str, bytes: &[u8]) -> Result<Entry, String> {
        if bytes.len() as u64 > MAX_FILE.max(MAX_INDEX) {
            return Err("Windows 恢复准备文件超过上限".into());
        }
        self.validate_private()?;
        let security = Descriptor::current()?;
        let entry = self
            .open_entry(name, None, Some(Kind::File), Some(&security), true)?
            .ok_or("Windows 恢复准备文件丢失")?;
        security.validate(entry.node.file())?;
        entry.node.file().write_all(bytes).map_err(failure)?;
        entry.flush()?;
        if entry.read()? != bytes {
            return Err("Windows 恢复准备内容校验失败".into());
        }
        Ok(entry)
    }
    pub fn create_directory(&self, name: &str) -> Result<Entry, String> {
        self.validate_private()?;
        let security = Descriptor::current()?;
        let entry = self
            .open_entry(name, None, Some(Kind::Directory), Some(&security), true)?
            .ok_or("Windows 恢复准备目录丢失")?;
        security.validate(entry.node.file())?;
        entry.flush()?;
        Ok(entry)
    }
}
impl Entry {
    pub fn publish_to(self, destination: &Directory, name: &str) -> Result<Self, String> {
        if !self.publishable {
            return Err("Windows 只有新准备的私有恢复对象可以应用目标继承权限".into());
        }
        Descriptor::current()?.validate(self.node.file())?;
        let inheritance =
            Inheritance::prepare(destination.anchor.file(), self.kind() == Kind::Directory)?;
        let moved = self.rename_to(destination, name)?;
        inheritance.apply(moved.node.file(), destination.anchor.file())?;
        moved.flush()?;
        Ok(moved)
    }
    pub fn identity(&self) -> Result<Identity, String> {
        self.node.identity()
    }
    pub fn kind(&self) -> Kind {
        self.node.kind
    }
    pub fn read(&self) -> Result<Vec<u8>, String> {
        self.node.read(MAX_FILE.max(MAX_INDEX))
    }
    pub fn children(&self) -> Result<Vec<(String, bool)>, String> {
        self.node.entries()
    }
    pub fn flush(&self) -> Result<(), String> {
        self.node
            .file()
            .sync_all()
            .map_err(|e| format!("Windows 恢复对象无法同步，已保留事务资料：{e}"))
    }
    pub fn rename_to(mut self, destination: &Directory, name: &str) -> Result<Self, String> {
        names::component(name)?;
        self.node.require_restorable()?;
        if !self.identity()?.same_volume(&destination.identity()?) {
            return Err("Windows 恢复不允许跨卷移动，未修改源文件".into());
        }
        if self.kind() == Kind::Directory && !self.children()?.is_empty() {
            return Err("Windows 恢复目录出现新内容，未移动或覆盖".into());
        }
        let target = destination.anchor.try_clone()?;
        let pointer_bytes = size_of::<windows_sys::Win32::Foundation::HANDLE>();
        let record = RenameRecord::new(
            name,
            handles::handle(target.file()) as usize as u64,
            pointer_bytes,
        )?;
        // Assert the portable packet matches this target's actual native ABI.
        if offset_of!(FILE_RENAME_INFORMATION, RootDirectory) != pointer_bytes
            || offset_of!(FILE_RENAME_INFORMATION, FileName) != pointer_bytes * 2 + 4
        {
            return Err("Windows 恢复重命名结构不兼容".into());
        }
        let before = self.identity()?;
        let mut result = IO_STATUS_BLOCK::default();
        let status = unsafe {
            NtSetInformationFile(
                handles::handle(self.node.file()),
                &mut result,
                record.as_ptr(),
                record.len(),
                FileRenameInformation,
            )
        };
        if status < 0 {
            return Err(format!(
                "Windows 恢复无法原子移动（不会覆盖已有对象）：{}",
                handles::os_error(status)
            ));
        }
        self.destination = Some(target);
        self.destination.as_ref().unwrap().validate()?;
        handles::verify_name(self.node.file(), name)?;
        self.node.require_restorable()?;
        if self.identity()? != before {
            return Err("Windows 恢复移动后的文件身份不一致，已保留现场".into());
        }
        // Failure after NtSetInformationFile is an interrupted move, not proof
        // of no change. The caller's durable planned record must reconcile it.
        self.flush()?;
        Ok(self)
    }
}

#[cfg(test)]
mod tests;
