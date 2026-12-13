use std::path::Path;

pub(super) fn denied(permission: &str) -> String {
    let executable = std::env::current_exe().unwrap_or_default();
    permission_error(permission, &executable)
}

fn permission_error(permission: &str, executable: &Path) -> String {
    let application = executable
        .ancestors()
        .find(|path| path.extension().is_some_and(|extension| extension == "app"))
        .unwrap_or(executable);
    format!("macOS 尚未允许当前运行的应用使用{permission}。请在系统设置 → 隐私与安全性 → {permission}中授权。当前应用：{}。若开关已开启，请完全退出此应用后重新打开；若曾更换签名或安装位置，请移除旧条目后添加这里的应用。开发版与正式版需要分别授权。", application.display())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn permission_guidance_identifies_the_running_copy() {
        for path in [
            "/Applications/Lumo.app",
            "/Volumes/Lumo/Lumo.app",
            "/tmp/Lumo Dev.app",
        ] {
            let message =
                permission_error("辅助功能", &Path::new(path).join("Contents/MacOS/lumo"));
            assert!(message.contains(path));
            assert!(!message.contains("Contents/MacOS/lumo"));
        }
        assert!(
            permission_error("辅助功能", Path::new("/repo/target/debug/lumo"))
                .contains("/repo/target/debug/lumo")
        );
    }
}
