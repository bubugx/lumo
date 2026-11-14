use std::path::PathBuf;

/// Resolve the OS user profile, including Windows desktop launches without
/// HOME. Keep storage, imports and remote browsing on the same profile root.
pub(crate) fn directory() -> Result<PathBuf, String> {
    dirs::home_dir()
        .filter(|path| path.is_absolute())
        .ok_or_else(|| "无法获取当前系统的用户目录，请检查用户配置文件是否可用。".into())
}
