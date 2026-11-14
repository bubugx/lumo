//! Descriptor-relative, no-replace moves. Every displaced inode stays in the
//! private staging directory until the coordinator publishes or compensates.
use super::*;
use std::{
    ffi::CString,
    io::{Read, Write},
    os::{
        fd::{AsRawFd, FromRawFd},
        unix::fs::OpenOptionsExt,
    },
};

fn identity(file: &fs::File) -> Result<Identity, String> {
    use std::os::unix::fs::MetadataExt;
    let m = file.metadata().map_err(failure)?;
    Ok(Identity {
        dev: m.dev(),
        ino: m.ino(),
    })
}
fn name(value: &str) -> Result<CString, String> {
    if value.is_empty() || value.contains('/') || value == "." || value == ".." {
        return Err("恢复目录项名称无效".into());
    }
    CString::new(value).map_err(failure)
}
fn open_dir(path: &Path) -> Result<fs::File, String> {
    fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC)
        .open(path)
        .map_err(failure)
}
fn child_dir(parent: &fs::File, component: &str) -> Result<fs::File, String> {
    let component = name(component)?;
    let fd = unsafe {
        libc::openat(
            parent.as_raw_fd(),
            component.as_ptr(),
            libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC,
        )
    };
    if fd < 0 {
        return Err("恢复父目录已改变，或包含不能跟随的符号链接".into());
    }
    Ok(unsafe { fs::File::from_raw_fd(fd) })
}
fn exclusive_move(
    from: &fs::File,
    source: &CString,
    to: &fs::File,
    target: &CString,
) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    let result = unsafe {
        libc::renameatx_np(
            from.as_raw_fd(),
            source.as_ptr(),
            to.as_raw_fd(),
            target.as_ptr(),
            libc::RENAME_EXCL,
        )
    };
    #[cfg(target_os = "linux")]
    let result = unsafe {
        libc::renameat2(
            from.as_raw_fd(),
            source.as_ptr(),
            to.as_raw_fd(),
            target.as_ptr(),
            libc::RENAME_NOREPLACE,
        )
    };
    if result < 0 {
        return Err(format!(
            "恢复路径无法原子移动（不会覆盖已有文件）：{}",
            std::io::Error::last_os_error()
        ));
    }
    from.sync_all().map_err(failure)?;
    to.sync_all().map_err(failure)
}

pub(super) struct Locked {
    root: fs::File,
    git: fs::File,
    root_path: std::path::PathBuf,
    git_path: std::path::PathBuf,
    _lock: activity::Exclusive,
}
impl Locked {
    pub fn claim_barrier(&self, store: &HostStore, id: &str) -> Result<(), String> {
        self._lock.begin_restore(store, id)
    }
    pub fn finish_barrier(&self, store: &HostStore, id: &str) -> Result<(), String> {
        self._lock.restore_state(store, id, "compensated", true)
    }
    pub fn acquire(root: &str, git: &str) -> Result<Self, String> {
        let root_path = std::path::PathBuf::from(root);
        let git_path = std::path::PathBuf::from(git);
        let root = open_dir(&root_path)?;
        let git = open_dir(&git_path)?;
        if identity(&root)?.dev != identity(&git)?.dev {
            return Err(
                "工作区与 Git 数据位于不同文件系统；当前恢复后端尚不支持跨文件系统备份。".into(),
            );
        }
        let lock = activity::exclusive(
            root_path.to_str().ok_or("工作区路径编码无效")?,
            git_path.to_str().ok_or("Git 路径编码无效")?,
        )?;
        git.sync_all().map_err(failure)?;
        Ok(Self {
            root,
            git,
            root_path,
            git_path,
            _lock: lock,
        })
    }
    pub fn identities(&self) -> Result<(Identity, Identity), String> {
        Ok((identity(&self.root)?, identity(&self.git)?))
    }
    pub fn create(self, journal: &Journal) -> Result<Backend, String> {
        let n = name(&journal.stage)?;
        if unsafe { libc::mkdirat(self.git.as_raw_fd(), n.as_ptr(), 0o700) } < 0 {
            return Err("无法独占创建恢复备份目录，已有目录不会被接管".into());
        }
        self.git.sync_all().map_err(failure)?;
        self.open(journal, false)
    }
    pub fn open(self, journal: &Journal, require_identity: bool) -> Result<Backend, String> {
        if self.identities()? != (journal.root_identity.clone(), journal.git_identity.clone()) {
            return Err("工作区或 Git 目录身份发生变化".into());
        }
        let stage = child_dir(&self.git, &journal.stage)?;
        use std::os::unix::fs::MetadataExt;
        let m = stage.metadata().map_err(failure)?;
        if m.uid() != unsafe { libc::geteuid() } || m.mode() & 0o077 != 0 {
            return Err("恢复备份目录权限不安全".into());
        }
        if require_identity && journal.stage_identity.as_ref() != Some(&identity(&stage)?) {
            return Err("恢复备份目录已被替换，未读取或修改备份".into());
        }
        Ok(Backend {
            locked: self,
            stage,
        })
    }
}

pub(super) struct Backend {
    locked: Locked,
    stage: fs::File,
}
impl Backend {
    pub fn affected_sessions(
        &self,
        store: &HostStore,
        snapshot: &serde_json::Value,
    ) -> Result<Vec<String>, String> {
        self.locked._lock.affected_sessions(store, snapshot)
    }
    pub fn advance_native(
        &self,
        store: &HostStore,
        id: &str,
        request: &crate::types::RunRequest,
        session: &str,
        thread: &str,
    ) -> Result<activity::native::Stamp, String> {
        self.locked
            ._lock
            .advance_native(store, id, request, session, thread)
    }
    pub fn applied_barrier(&self, store: &HostStore, id: &str) -> Result<(), String> {
        self.locked
            ._lock
            .restore_state(store, id, "files-applied", false)
    }
    pub fn finish_barrier(&self, store: &HostStore, id: &str) -> Result<(), String> {
        self.locked.finish_barrier(store, id)
    }
    pub fn stage_identity(&self) -> Result<Identity, String> {
        identity(&self.stage)
    }
    fn parent_optional(&self, address: &Address) -> Result<Option<(fs::File, CString)>, String> {
        if identity(&open_dir(&self.locked.root_path)?)? != identity(&self.locked.root)?
            || identity(&open_dir(&self.locked.git_path)?)? != identity(&self.locked.git)?
        {
            return Err("恢复期间工作区或 Git 根目录被替换，已停止写入".into());
        }
        // Worktree paths use the same validation as capture; internal Git and
        // stage paths are single controlled names, never caller-supplied paths.
        if address.area == Area::Worktree {
            git::valid_path(&address.path)?;
        } else {
            name(&address.path)?;
            if address.area == Area::Git
                && !["index", "index.lock"].contains(&address.path.as_str())
            {
                return Err("恢复日志包含不允许写入的 Git 路径".into());
            }
        }
        let base = match address.area {
            Area::Worktree => &self.locked.root,
            Area::Git => &self.locked.git,
            Area::Stage => &self.stage,
        };
        let mut dir = base.try_clone().map_err(failure)?;
        let parts = address.path.split('/').collect::<Vec<_>>();
        for component in &parts[..parts.len() - 1] {
            let n = name(component)?;
            let fd = unsafe {
                libc::openat(
                    dir.as_raw_fd(),
                    n.as_ptr(),
                    libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC,
                )
            };
            if fd < 0 {
                if std::io::Error::last_os_error().kind() == std::io::ErrorKind::NotFound {
                    return Ok(None);
                }
                return Err("恢复父目录已改变，或包含不能跟随的符号链接".into());
            }
            dir = unsafe { fs::File::from_raw_fd(fd) };
        }
        Ok(Some((dir, name(parts[parts.len() - 1])?)))
    }
    fn parent(&self, address: &Address) -> Result<(fs::File, CString), String> {
        self.parent_optional(address)?
            .ok_or_else(|| "恢复父目录已消失".into())
    }
    pub fn inspect(&self, address: &Address, format: &str) -> Result<Option<Node>, String> {
        let Some((parent, n)) = self.parent_optional(address)? else {
            return Ok(None);
        };
        inspect(&parent, &n, format)
    }
    pub fn move_node(
        &self,
        from: &Address,
        to: &Address,
        expected: &Node,
        format: &str,
        _purpose: MovePurpose,
    ) -> Result<(), String> {
        let (a, source) = self.parent(from)?;
        let (b, target) = self.parent(to)?;
        if inspect(&a, &source, format)?.as_ref() != Some(expected) {
            return Err("恢复源对象在持久记录之后改变，未移动文件".into());
        }
        exclusive_move(&a, &source, &b, &target)
    }
    pub fn prepare(
        &self,
        token: &str,
        spec: &Spec,
        bytes: &[u8],
        format: &str,
    ) -> Result<Node, String> {
        let n = name(token)?;
        match spec {
            Spec::Directory => {
                if unsafe { libc::mkdirat(self.stage.as_raw_fd(), n.as_ptr(), 0o700) } < 0 {
                    return Err("无法准备恢复目录".into());
                }
                // New project directories follow normal non-private directory permissions.
                let dir = child_dir(&self.stage, token)?;
                if unsafe { libc::fchmod(dir.as_raw_fd(), 0o755) } < 0 {
                    return Err("无法保存恢复目录权限".into());
                }
                dir.sync_all().map_err(failure)?;
            }
            Spec::File { mode, .. } if mode == "120000" => {
                let target = CString::new(bytes).map_err(|_| "检查点符号链接包含无效字节")?;
                if unsafe { libc::symlinkat(target.as_ptr(), self.stage.as_raw_fd(), n.as_ptr()) }
                    < 0
                {
                    return Err("无法准备恢复符号链接".into());
                }
            }
            Spec::File { mode, .. } => {
                let fd = unsafe {
                    libc::openat(
                        self.stage.as_raw_fd(),
                        n.as_ptr(),
                        libc::O_WRONLY
                            | libc::O_CREAT
                            | libc::O_EXCL
                            | libc::O_NOFOLLOW
                            | libc::O_CLOEXEC,
                        0o600,
                    )
                };
                if fd < 0 {
                    return Err("无法独占准备恢复文件".into());
                }
                let mut f = unsafe { fs::File::from_raw_fd(fd) };
                f.write_all(bytes).map_err(failure)?;
                if unsafe {
                    libc::fchmod(f.as_raw_fd(), if mode == "100755" { 0o755 } else { 0o644 })
                } < 0
                {
                    return Err("无法保存恢复文件权限".into());
                }
                f.sync_all().map_err(failure)?;
            }
        }
        self.stage.sync_all().map_err(failure)?;
        let node = self
            .inspect(&Address::stage(token), format)?
            .ok_or("准备的恢复文件丢失")?;
        if &node.spec != spec {
            return Err("准备的恢复内容完整性校验失败".into());
        }
        Ok(node)
    }
    pub fn children(&self, address: &Address) -> Result<Vec<String>, String> {
        let (parent, n) = self.parent(address)?;
        let n = n.to_str().map_err(failure)?;
        let dir = child_dir(&parent, n)?;
        children(&dir)
    }
    pub fn is_directory(&self, address: &Address) -> Result<Option<bool>, String> {
        let Some((parent, n)) = self.parent_optional(address)? else {
            return Ok(None);
        };
        let mut info = std::mem::MaybeUninit::<libc::stat>::uninit();
        if unsafe {
            libc::fstatat(
                parent.as_raw_fd(),
                n.as_ptr(),
                info.as_mut_ptr(),
                libc::AT_SYMLINK_NOFOLLOW,
            )
        } < 0
        {
            if std::io::Error::last_os_error().kind() == std::io::ErrorKind::NotFound {
                return Ok(None);
            }
            return Err("无法安全检查恢复目录类型".into());
        }
        Ok(Some(
            unsafe { info.assume_init() }.st_mode & libc::S_IFMT == libc::S_IFDIR,
        ))
    }
}
fn children(dir: &fs::File) -> Result<Vec<String>, String> {
    use std::os::fd::IntoRawFd;
    let fd = dir.try_clone().map_err(failure)?.into_raw_fd();
    let stream = unsafe { libc::fdopendir(fd) };
    if stream.is_null() {
        unsafe {
            libc::close(fd);
        }
        return Err("无法读取恢复目录内容".into());
    }
    struct Stream(*mut libc::DIR);
    impl Drop for Stream {
        fn drop(&mut self) {
            unsafe {
                libc::closedir(self.0);
            }
        }
    }
    let s = Stream(stream);
    let mut result = vec![];
    loop {
        #[cfg(target_os = "macos")]
        unsafe {
            *libc::__error() = 0;
        }
        #[cfg(target_os = "linux")]
        unsafe {
            *libc::__errno_location() = 0;
        }
        let item = unsafe { libc::readdir(s.0) };
        if item.is_null() {
            if std::io::Error::last_os_error().raw_os_error().unwrap_or(0) != 0 {
                return Err("恢复目录读取失败".into());
            }
            break;
        }
        let n = unsafe { std::ffi::CStr::from_ptr((*item).d_name.as_ptr()) };
        if n.to_bytes() == b"." || n.to_bytes() == b".." {
            continue;
        }
        result.push(n.to_str().map_err(|_| "恢复目录包含非 UTF-8 名称")?.into());
        if result.len() > MAX_FILES {
            return Err("恢复目录条目超过上限".into());
        }
    }
    result.sort();
    Ok(result)
}
fn inspect(parent: &fs::File, n: &CString, format: &str) -> Result<Option<Node>, String> {
    let mut info = std::mem::MaybeUninit::<libc::stat>::uninit();
    if unsafe {
        libc::fstatat(
            parent.as_raw_fd(),
            n.as_ptr(),
            info.as_mut_ptr(),
            libc::AT_SYMLINK_NOFOLLOW,
        )
    } < 0
    {
        if std::io::Error::last_os_error().kind() == std::io::ErrorKind::NotFound {
            return Ok(None);
        }
        return Err("恢复路径无法安全检查".into());
    }
    let info = unsafe { info.assume_init() };
    let id = Identity {
        dev: info.st_dev as u64,
        ino: info.st_ino as u64,
    };
    let kind = info.st_mode & libc::S_IFMT;
    let spec = if kind == libc::S_IFDIR {
        let directory = child_dir(parent, n.to_str().map_err(failure)?)?;
        if identity(&directory)? != id {
            return Err("恢复目录在检查时被替换".into());
        }
        // A directory move is only allowed when empty. Callers inspect populated
        // directories through children() while constructing the mutation plan.
        if !children(&directory)?.is_empty() {
            return Err("恢复目录出现新的内容，不能移动或覆盖".into());
        }
        Spec::Directory
    } else {
        let (mode, bytes) = if kind == libc::S_IFLNK {
            let size = (info.st_size.max(0) as usize)
                .saturating_add(1)
                .clamp(256, MAX_FILE as usize + 1);
            let mut bytes = vec![0; size];
            let len = unsafe {
                libc::readlinkat(
                    parent.as_raw_fd(),
                    n.as_ptr(),
                    bytes.as_mut_ptr().cast(),
                    size,
                )
            };
            if len < 0 || len as usize == size || len as u64 > MAX_FILE {
                return Err("恢复符号链接改变或超过上限".into());
            }
            bytes.truncate(len as usize);
            ("120000", bytes)
        } else if kind == libc::S_IFREG {
            let fd = unsafe {
                libc::openat(
                    parent.as_raw_fd(),
                    n.as_ptr(),
                    libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC,
                )
            };
            if fd < 0 {
                return Err("恢复文件已改变或包含符号链接".into());
            }
            let f = unsafe { fs::File::from_raw_fd(fd) };
            let m = f.metadata().map_err(failure)?;
            if !m.is_file() || identity(&f)? != id {
                return Err("恢复文件身份在读取时改变".into());
            }
            let mut bytes = vec![];
            f.take(MAX_FILE.max(MAX_INDEX) + 1)
                .read_to_end(&mut bytes)
                .map_err(failure)?;
            if bytes.len() as u64 > MAX_FILE.max(MAX_INDEX) {
                return Err("恢复文件超过安全读取上限".into());
            }
            (
                if info.st_mode & 0o111 != 0 {
                    "100755"
                } else {
                    "100644"
                },
                bytes,
            )
        } else {
            return Err("恢复路径出现特殊文件，未移动或覆盖".into());
        };
        Spec::File {
            mode: mode.into(),
            oid: git::oid(format, &bytes),
            size: bytes.len() as u64,
        }
    };
    Ok(Some(Node { identity: id, spec }))
}
