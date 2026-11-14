use super::{handles::Anchor, names, security::Descriptor};
use std::{fs::File, path::Path, sync::Arc};

#[derive(Clone)]
pub(in crate::checkpoints) struct PrivateDirectory {
    anchor: Arc<Anchor>,
    security: Arc<Descriptor>,
}
pub(in crate::checkpoints) struct PrivateFile {
    file: File,
    _directory: PrivateDirectory,
}
impl PrivateFile {
    pub fn file(&self) -> &File {
        &self.file
    }
}

impl PrivateDirectory {
    /// The existing parent must be reachable through non-reparse handles. Only
    /// this new private component gets our ACL; existing ACLs are never repaired
    /// implicitly, and no arbitrary system ancestor is created or chmodded.
    pub fn open_or_create(path: &Path) -> Result<Self, String> {
        let parent = path.parent().ok_or("Windows 私有目录缺少父目录")?;
        let name = path
            .file_name()
            .and_then(|v| v.to_str())
            .ok_or("Windows 私有目录名称无效")?;
        let security = Arc::new(Descriptor::current()?);
        let anchor = Anchor::open(parent)?.private_directory(name, &security, false)?;
        Ok(Self {
            anchor: Arc::new(anchor),
            security,
        })
    }
    pub fn create_child(&self, name: &str) -> Result<Self, String> {
        self.validate()?;
        names::component(name)?;
        let anchor = self
            .anchor
            .try_clone()?
            .private_directory(name, &self.security, true)?;
        Ok(Self {
            anchor: Arc::new(anchor),
            security: self.security.clone(),
        })
    }
    pub fn open_child(&self, name: &str) -> Result<Self, String> {
        self.validate()?;
        let anchor = self
            .anchor
            .try_clone()?
            .private_directory(name, &self.security, false)?;
        Ok(Self {
            anchor: Arc::new(anchor),
            security: self.security.clone(),
        })
    }
    pub fn require_absent(&self, name: &str) -> Result<(), String> {
        self.validate()?;
        match self.anchor.try_clone()?.lookup(name)? {
            super::handles::Lookup::Missing => Ok(()),
            _ => Err("Windows 活动目录包含不兼容的日志，未修改原始文件".into()),
        }
    }
    pub fn validate(&self) -> Result<(), String> {
        self.anchor.validate_private(&self.security)
    }
    pub fn file(&self, name: &str, new: bool) -> Result<PrivateFile, String> {
        let file = self.anchor.private_file(name, &self.security, new)?;
        Ok(PrivateFile {
            file,
            _directory: self.clone(),
        })
    }
}

#[cfg(test)]
mod tests;
