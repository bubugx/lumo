use super::*;
const MAX: usize = 128 * 1024;
pub(super) fn read(
    project: &auth::Project,
    relative: &str,
    private: &[PathBuf],
) -> Result<Value, String> {
    use std::path::Component;
    if relative.is_empty()
        || relative.len() > 4096
        || relative.contains('\\')
        || relative.contains(':')
        || relative.chars().any(char::is_control)
        || Path::new(relative)
            .components()
            .any(|c| !matches!(c, Component::Normal(_)))
    {
        return Err("请选择项目内的相对文件路径".into());
    }
    let root = std::fs::canonicalize(&project.root).map_err(|_| "项目目录不可用")?;
    if root != Path::new(&project.root) {
        return Err("项目目录已改变，请重新授权".into());
    }
    let file = root.join(relative);
    if project
        .file_path
        .as_ref()
        .is_some_and(|p| Path::new(p) != file)
    {
        return Err("此授权仅允许读取所选项目文件".into());
    }
    if private.iter().any(|p| file.starts_with(p)) {
        return Err("不允许读取 Lumo 私有数据".into());
    }
    let content = read_pinned(&file)?;
    let text = String::from_utf8(content).map_err(|_| "暂不支持此二进制文件；请选择 UTF-8 文本")?;
    if text
        .chars()
        .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
    {
        return Err("暂不支持此二进制文件".into());
    }
    Ok(json!({"projectId":project.id,"path":relative,"text":text}))
}
#[cfg(unix)]
fn read_pinned(path: &Path) -> Result<Vec<u8>, String> {
    use std::{
        ffi::CString,
        fs::File,
        io::Read,
        os::{
            fd::{AsRawFd, FromRawFd},
            unix::fs::{MetadataExt, OpenOptionsExt},
        },
        path::Component,
    };
    let mut parent = std::fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC)
        .open("/")
        .map_err(|_| "无法读取文件目录")?;
    let names: Vec<_> = path
        .components()
        .filter_map(|c| match c {
            Component::Normal(s) => Some(s),
            _ => None,
        })
        .collect();
    for (index, name) in names.iter().enumerate() {
        let name = CString::new(name.as_encoded_bytes()).map_err(|_| "文件路径无效")?;
        let last = index + 1 == names.len();
        let flags = libc::O_RDONLY
            | libc::O_NOFOLLOW
            | libc::O_NONBLOCK
            | libc::O_CLOEXEC
            | if last { 0 } else { libc::O_DIRECTORY };
        // Each parent descriptor pins a real directory; no intermediate or
        // final symlink can redirect the read after canonical validation.
        let fd = unsafe { libc::openat(parent.as_raw_fd(), name.as_ptr(), flags) };
        if fd < 0 {
            return Err("文件不可用，或路径含不允许的符号链接".into());
        }
        parent = unsafe { File::from_raw_fd(fd) };
    }
    let metadata = parent.metadata().map_err(|_| "无法读取文件信息")?;
    if !metadata.is_file() || metadata.nlink() != 1 || metadata.len() > MAX as u64 {
        return Err("仅支持单链接、128 KiB 以内的普通文件".into());
    }
    let mut bytes = Vec::new();
    parent
        .take(MAX as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "文件读取失败")?;
    if bytes.len() > MAX {
        return Err("文件超过 128 KiB".into());
    }
    Ok(bytes)
}
#[cfg(not(unix))]
fn read_pinned(_: &Path) -> Result<Vec<u8>, String> {
    Err("当前系统尚未验证安全文件读取，请使用客户端查看".into())
}
