//! This marker belongs to the user's data, never to a particular app version.
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{fs::OpenOptions, io::ErrorKind, path::Path};

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Selection {
    agent_id: String,
    #[serde(default)]
    profile_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    provider_instance_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    native_model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    reasoning_effort: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Progress {
    version: u8,
    step: String,
    #[serde(default)]
    dismissed: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    started_at: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    selection: Option<Selection>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    sample_session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    sample_run_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    sample_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    first_success_at: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    sample_completed_at: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    artifact_opened_at: Option<u64>,
}

fn checked_progress(value: Value) -> Result<Value, String> {
    let progress: Progress =
        serde_json::from_value(value).map_err(|error| format!("引导记录无效：{error}"))?;
    if progress.version != 1 || !["connect", "task", "done"].contains(&progress.step.as_str()) {
        return Err("引导记录版本或步骤无效，请重新开始设置。".into());
    }
    if serde_json::to_vec(&progress)
        .map_err(|error| error.to_string())?
        .len()
        > 16 * 1024
    {
        return Err("引导记录过大。".into());
    }
    serde_json::to_value(progress).map_err(|error| error.to_string())
}

pub fn load_progress(workspace: &Path) -> Result<Value, String> {
    let path = workspace.with_file_name("onboarding-progress.json");
    let metadata = match std::fs::metadata(&path) {
        Ok(value) => value,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Value::Null),
        Err(error) => return Err(format!("引导记录无法读取：{error}")),
    };
    if metadata.len() > 16 * 1024 {
        return Err("引导记录过大，请重新开始设置。".into());
    }
    let contents =
        std::fs::read_to_string(path).map_err(|error| format!("引导记录无法读取：{error}"))?;
    checked_progress(
        serde_json::from_str(&contents).map_err(|error| format!("引导记录无法读取：{error}"))?,
    )
}

pub fn save_progress(workspace: &Path, value: Value) -> Result<(), String> {
    let value = checked_progress(value)?;
    crate::storage::save(
        &workspace.with_file_name("onboarding-progress.json"),
        &value,
    )
}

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

    #[test]
    fn progress_is_separate_from_seen_and_survives_workspace_saves() {
        let file = workspace();
        assert!(load_progress(&file).unwrap().is_null());
        assert!(claim(&file, false).unwrap());
        assert!(load_progress(&file).unwrap().is_null());
        let progress = serde_json::json!({"version":1,"step":"task","startedAt":7,"sampleSessionId":"example","selection":{"agentId":"claude","profileId":"company"}});
        save_progress(&file, progress.clone()).unwrap();
        crate::storage::save(&file, &serde_json::json!({"sessions":[]})).unwrap();
        let restored = load_progress(&file).unwrap();
        assert_eq!(restored["sampleSessionId"], "example");
        assert_eq!(restored["selection"], progress["selection"]);
        assert!(restored.get("firstSuccessAt").is_none());
        assert!(load_progress(&file.with_file_name("other/workspace.json"))
            .unwrap()
            .is_null());
        std::fs::remove_dir_all(file.parent().unwrap()).unwrap();
    }

    #[test]
    fn progress_rejects_secrets_and_reports_corruption_without_overwriting_it() {
        let file = workspace();
        let path = file.with_file_name("onboarding-progress.json");
        assert!(save_progress(
            &file,
            serde_json::json!({"version":1,"apiKey":"do-not-save"})
        )
        .is_err());
        assert!(!path.exists());
        assert!(save_progress(&file, serde_json::json!({"version":2,"step":"connect"})).is_err());
        std::fs::write(&path, "broken").unwrap();
        assert!(load_progress(&file).unwrap_err().contains("引导记录"));
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "broken");
        save_progress(
            &file,
            serde_json::json!({"version":1,"step":"connect","dismissed":true}),
        )
        .unwrap();
        assert_eq!(load_progress(&file).unwrap()["dismissed"], true);
        std::fs::remove_dir_all(file.parent().unwrap()).unwrap();
    }
}
