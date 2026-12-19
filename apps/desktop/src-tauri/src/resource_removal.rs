use std::{fs, path::Path};

pub(crate) static RESOURCE_TRASH: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// Only resources discovered by the same scanner as management are removable.
/// Move complete packages to a recovery directory rather than deleting files.
pub fn remove(cwd: &str, path: &str) -> Result<String, String> {
    let _trash = RESOURCE_TRASH.lock().map_err(|_| "资源回收目录忙碌")?;
    let source = crate::storage::within(cwd, path)?;
    let resource = crate::storage::scan(cwd).into_iter().find(|r| Path::new(&r.path) == source).ok_or("没有找到可移除的资源，请刷新后重试")?;
    let source = if resource.kind == "skill" && source.file_name().is_some_and(|n| n == "SKILL.md") {
        source.parent().ok_or("Skill 目录无效")?.to_path_buf()
    } else { source };
    let root = fs::canonicalize(cwd).map_err(|e| e.to_string())?;
    if source == root || !source.starts_with(&root) { return Err("不能移除资源根目录".into()); }
    let trash = crate::data_home::resource_path(Path::new(cwd), "trash/resources");
    fs::create_dir_all(&trash).map_err(|e| e.to_string())?;
    let trash = crate::storage::within(cwd, &trash.to_string_lossy())?;
    let destination = trash.join(uuid::Uuid::new_v4().to_string());
    fs::create_dir(&destination).map_err(|e| e.to_string())?;
    fs::write(destination.join("origin.json"), serde_json::to_vec(&serde_json::json!({"path":source,"kind":resource.kind})).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    let target = destination.join(source.file_name().ok_or("资源名称无效")?);
    fs::rename(&source, &target).map_err(|e| e.to_string())?;
    Ok(target.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn removal_preserves_complete_skill_and_refuses_unlisted_files() {
        let root=std::env::temp_dir().join(format!("lumo-resource-remove-{}",uuid::Uuid::new_v4()));
        let package=root.join(".lumo/skills/demo");fs::create_dir_all(package.join("scripts")).unwrap();
        fs::write(package.join("SKILL.md"),"---\nname: demo\ndescription: test\n---\nTest").unwrap();
        fs::write(package.join("scripts/run.sh"),"echo ok").unwrap();
        let moved=remove(root.to_str().unwrap(),package.join("SKILL.md").to_str().unwrap()).unwrap();
        assert!(!package.exists());assert!(Path::new(&moved).join("scripts/run.sh").exists());
        fs::write(root.join("important.md"),"keep").unwrap();
        assert!(remove(root.to_str().unwrap(),root.join("important.md").to_str().unwrap()).is_err());
        assert!(root.join("important.md").exists());fs::remove_dir_all(root).unwrap();
    }
}
