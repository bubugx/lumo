use serde_json::{json, Value};
use std::path::Path;

// Keep this preference separate from workspace snapshots: the pet and native
// menu can change it while the main window still holds an older snapshot.
pub fn save(workspace: &Path, enabled: bool) -> Result<(), String> {
    crate::storage::save(
        &workspace.with_file_name("pet-preferences.json"),
        &json!({ "enabled": enabled }),
    )
}

pub fn apply(workspace: &Path, snapshot: &mut Value) -> Result<(), String> {
    let path = workspace.with_file_name("pet-preferences.json");
    let contents = match std::fs::read_to_string(path) {
        Ok(contents) => contents,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error.to_string()),
    };
    let preference: Value =
        serde_json::from_str(&contents).map_err(|error| format!("宠物设置无法读取：{error}"))?;
    let enabled = preference["enabled"].as_bool().ok_or("宠物显示设置无效")?;
    if let Some(object) = snapshot.as_object_mut() {
        object.insert("petEnabled".into(), enabled.into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn visibility_survives_stale_workspace_saves_restarts_and_isolates_instances() {
        let root = std::env::temp_dir().join(format!("lumo-pet-{}", uuid::Uuid::new_v4()));
        let workspace = root.join("main/workspace.json");
        let other = root.join("verify/workspace.json");
        let original = json!({"petEnabled": true, "sessions": [{"id":"preserved"}]});
        let mut legacy = original.clone();
        apply(&workspace, &mut legacy).unwrap();
        assert_eq!(legacy, original);
        for enabled in [false, true, false] {
            save(&workspace, enabled).unwrap();
            crate::storage::save(&workspace, &original).unwrap();
            let mut restarted: Value =
                serde_json::from_str(&std::fs::read_to_string(&workspace).unwrap()).unwrap();
            apply(&workspace, &mut restarted).unwrap();
            assert_eq!(restarted["petEnabled"], enabled);
            assert_eq!(restarted["sessions"], original["sessions"]);
        }
        let mut isolated = original.clone();
        apply(&other, &mut isolated).unwrap();
        assert_eq!(isolated, original);
        std::fs::remove_dir_all(root).unwrap();
    }
}
