//! This marker belongs to the user's data, never to a particular app version.
use std::{fs::OpenOptions, io::ErrorKind, path::Path};

pub fn claim(workspace: &Path, legacy_complete: bool) -> Result<bool, String> {
    let root = workspace.parent().ok_or("无法获取应用数据目录")?;
    // Existing installations already used the workbench, even if their old
    // WebView storage was cleared or its origin changed during an update.
    let first_launch = !legacy_complete && !workspace.exists();
    match OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(root.join("onboarding-seen"))
    {
        Ok(_) => Ok(first_launch),
        Err(error) if error.kind() == ErrorKind::AlreadyExists => Ok(false),
        Err(error) => Err(format!("无法保存首次启动状态：{error}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn workspace() -> std::path::PathBuf {
        let root = std::env::temp_dir().join(format!("lumo-onboarding-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        root.join("workspace.json")
    }
    #[test]
    fn first_launch_is_claimed_once_even_without_finishing_the_guide() {
        let file = workspace();
        assert!(claim(&file, false).unwrap());
        assert!(!claim(&file, false).unwrap());
        // The marker survives updates and loss of WebView storage.
        std::fs::write(&file, "{}").unwrap();
        assert!(!claim(&file, false).unwrap());
        std::fs::remove_dir_all(file.parent().unwrap()).unwrap();
    }
    #[test]
    fn upgrades_migrate_existing_workspace_or_legacy_completion() {
        for legacy in [false, true] {
            let file = workspace();
            if !legacy {
                std::fs::write(&file, "{}").unwrap();
            }
            assert!(!claim(&file, legacy).unwrap());
            assert!(!claim(&file, false).unwrap());
            std::fs::remove_dir_all(file.parent().unwrap()).unwrap();
        }
    }
}
