//! Move managed data to ~/.lumo without modifying the old installation.
use crate::storage;
use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
};

pub const MARKER: &str = ".lumo-resource-root";
pub fn root(home: &Path, identifier: &str) -> PathBuf {
    if identifier == "studio.lumo.desktop" {
        home.join(".lumo")
    } else {
        home.join(".lumo/instances").join(identifier)
    }
}
pub fn try_lease(root: &Path) -> std::io::Result<Option<fs::File>> {
    fs::create_dir_all(root)?;
    let mut options = fs::OpenOptions::new();
    options.read(true).write(true).create(true).truncate(false);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600).custom_flags(libc::O_NOFOLLOW);
    }
    let file = options.open(root.join("desktop.lock"))?;
    match file.try_lock() {
        Ok(()) => Ok(Some(file)),
        Err(std::fs::TryLockError::WouldBlock) => Ok(None),
        Err(std::fs::TryLockError::Error(error)) => Err(error),
    }
}
pub fn resource_path(root: &Path, relative: impl AsRef<Path>) -> PathBuf {
    if root.join(MARKER).is_file() {
        root.join(relative)
    } else {
        root.join(".lumo").join(relative)
    }
}
fn copy_missing(from: &Path, to: &Path) -> Result<(), String> {
    if !from.exists() {
        return Ok(());
    }
    if fs::symlink_metadata(from)
        .map_err(|e| e.to_string())?
        .file_type()
        .is_symlink()
    {
        return Err(format!(
            "迁移资源含符号链接，已保留原文件：{}",
            from.display()
        ));
    }
    if from.is_dir() {
        fs::create_dir_all(to).map_err(|e| e.to_string())?;
        for entry in fs::read_dir(from).map_err(|e| e.to_string())? {
            let entry = entry.map_err(|e| e.to_string())?;
            if from.components().any(|p| p.as_os_str() == "agent-state")
                && matches!(entry.file_name().to_str(), Some(".tmp" | "tmp"))
            {
                continue;
            }
            copy_missing(&entry.path(), &to.join(entry.file_name()))?;
        }
    } else if !to.exists() {
        if let Some(parent) = to.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        fs::copy(from, to).map_err(|e| e.to_string())?;
    } else if fs::read(from).map_err(|e| e.to_string())?
        != fs::read(to).map_err(|e| e.to_string())?
    {
        return Err(format!(
            "新旧资源同名且内容不同，迁移未覆盖任何原文件：{}",
            to.display()
        ));
    }
    Ok(())
}
fn relocate(text: &str, mappings: &[(String, String)]) -> String {
    for (from, to) in mappings {
        if text == from {
            return to.clone();
        }
        if let Ok(rest) = Path::new(text).strip_prefix(Path::new(from)) {
            return Path::new(to).join(rest).to_string_lossy().into_owned();
        }
    }
    text.into()
}
fn rewrite(value: &mut Value, mappings: &[(String, String)]) {
    match value {
        Value::String(text) => {
            let moved = relocate(text, mappings);
            if moved != *text {
                *text = moved;
            } else if text.contains(&mappings[0].0) || text.contains(&mappings.last().unwrap().0) {
                if let Ok(mut embedded) = serde_json::from_str::<Value>(text) {
                    if embedded.is_object() || embedded.is_array() {
                        rewrite(&mut embedded, mappings);
                        *text = embedded.to_string();
                    }
                }
            }
        }
        Value::Array(values) => {
            for value in values {
                rewrite(value, mappings);
            }
        }
        Value::Object(object) => {
            let previous = std::mem::take(object);
            for (key, mut value) in previous {
                rewrite(&mut value, mappings);
                object.insert(relocate(&key, mappings), value);
            }
        }
        _ => {}
    }
}
pub fn initialize(destination: &Path, previous: &Path) -> Result<PathBuf, String> {
    fs::create_dir_all(destination).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(destination, fs::Permissions::from_mode(0o700))
            .map_err(|e| e.to_string())?;
    }
    let file = destination.join("workspace.json");
    if file.exists() {
        fs::write(destination.join(MARKER), "1").map_err(|e| e.to_string())?;
        return Ok(file);
    }
    let source = previous.join("workspace.json");
    if !source.is_file() {
        fs::write(destination.join(MARKER), "1").map_err(|e| e.to_string())?;
        return Ok(file);
    }
    let old_library = previous.join("library/global");
    let mappings = vec![
        (
            old_library.join(".lumo").to_string_lossy().into_owned(),
            destination.to_string_lossy().into_owned(),
        ),
        (
            old_library.to_string_lossy().into_owned(),
            destination.to_string_lossy().into_owned(),
        ),
        (
            previous.to_string_lossy().into_owned(),
            destination.to_string_lossy().into_owned(),
        ),
    ];
    let mut snapshot: Value =
        serde_json::from_str(&fs::read_to_string(&source).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?;
    // Resolve the source's committed history (including WAL) before relocating
    // embedded paths. Publish new chunks instead of copying a live SQLite file.
    let split_history = snapshot["version"] == 2;
    crate::workspace_history::hydrate(&source, &mut snapshot, None)?;
    rewrite(&mut snapshot, &mappings);
    let stage = destination.join(format!(".migration-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&stage).map_err(|e| e.to_string())?;
    let result = (|| {
        if let Some(plugins) = snapshot["plugins"].as_array_mut() {
            for plugin in plugins {
                storage::persist_plugin(&stage, plugin)?;
                plugin["path"] = json!(destination
                    .join("plugins")
                    .join(plugin["id"].as_str().ok_or("插件 ID 无效")?));
            }
        }
        for name in [
            "attachments",
            "chats",
            "agent-state",
            "model-discovery",
            "transcript-payloads",
        ] {
            copy_missing(&previous.join(name), &stage.join(name))?;
        }
        copy_missing(&old_library.join(".lumo"), &stage)?;
        // Imported manifests can contain paths to other managed documents.
        let manifests = stage.join("knowledge");
        if manifests.is_dir() {
            for entry in fs::read_dir(&manifests).map_err(|e| e.to_string())? {
                let path = entry.map_err(|e| e.to_string())?.path();
                if path.extension().is_some_and(|e| e == "json") {
                    if let Ok(mut value) = serde_json::from_slice::<Value>(
                        &fs::read(&path).map_err(|e| e.to_string())?,
                    ) {
                        rewrite(&mut value, &mappings);
                        storage::save(&path, &value)?;
                    }
                }
            }
        }
        // Import registry paths were relative to the old library root.
        let registry = stage.join("agent-imports.json");
        if registry.is_file() {
            let mut value: Value =
                serde_json::from_slice(&fs::read(&registry).map_err(|e| e.to_string())?)
                    .map_err(|e| e.to_string())?;
            if let Some(object) = value.as_object_mut() {
                for path in object.values_mut() {
                    if let Some(relative) = path.as_str().and_then(|p| p.strip_prefix(".lumo/")) {
                        *path = json!(relative);
                    }
                }
            }
            storage::save(&registry, &value)?;
        }
        copy_missing(&stage, destination)?;
        fs::write(destination.join(MARKER), "1").map_err(|e| e.to_string())?;
        storage::save(
            &destination.join("migration.json"),
            &json!({"from":previous,"resourceRoot":destination,"version":1,"originalPreserved":true}),
        )?;
        if split_history {
            crate::workspace_history::save(&file, &snapshot)?;
        } else {
            storage::save(&file, &snapshot)?;
        }
        Ok(file)
    })();
    let _ = fs::remove_dir_all(&stage);
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn migrates_split_history_and_payloads_without_replacing_the_source() {
        let temp = std::env::temp_dir().join(format!("lumo-move-{}", uuid::Uuid::new_v4()));
        let previous = temp.join("old");
        let next = temp.join("new");
        let old_file = previous.join("workspace.json");
        fs::create_dir_all(&previous).unwrap();
        let original = "工具详情".repeat(6000);
        let mut state = json!({
            "version":1, "agents":[], "profiles":[], "plugins":[], "resources":[],
            "roles":[], "workspaces":[], "sessions":[
                {"id":"chat", "messages":[{"id":"m","blocks":[
                    {"type":"tool","text":original},
                    {"type":"text","text":"x".repeat(8192),"previewPath":previous.join("attachments/file.png")}
                ]}]}
            ]
        });
        crate::transcript_payload::compact(&previous, &mut state).unwrap();
        crate::workspace_history::save(&old_file, &state).unwrap();
        let before = fs::read(&old_file).unwrap();
        let file = initialize(&next, &previous).unwrap();
        assert_eq!(fs::read(&old_file).unwrap(), before);
        let mut saved: Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
        crate::workspace_history::hydrate(&file, &mut saved, None).unwrap();
        let blocks = &saved["sessions"][0]["messages"][0]["blocks"];
        assert_eq!(
            blocks[1]["previewPath"],
            json!(next.join("attachments/file.png"))
        );
        let hash = blocks[0]["textSource"].as_str().unwrap();
        assert_eq!(
            crate::transcript_payload::read(&next, hash).unwrap(),
            original
        );
        assert_eq!(
            crate::transcript_payload::read(&previous, hash).unwrap(),
            original
        );

        let mut damaged: Value = serde_json::from_slice(&before).unwrap();
        damaged["sessions"][0]["messages"][0]["_history"] = json!(["0".repeat(64)]);
        fs::write(&old_file, damaged.to_string()).unwrap();
        let retry = temp.join("retry");
        assert!(initialize(&retry, &previous).is_err());
        assert!(!retry.join("workspace.json").exists());
        fs::remove_dir_all(temp).unwrap();
    }

    #[test]
    fn relocates_resources_and_references_and_retains_original() {
        let temp = std::env::temp_dir().join(format!("lumo-home-{}", uuid::Uuid::new_v4()));
        let previous = temp.join("old");
        let next = temp.join("new");
        fs::create_dir_all(previous.join("library/global/.lumo/rules")).unwrap();
        let rule = previous.join("library/global/.lumo/rules/AGENTS.md");
        fs::write(&rule, "source rules").unwrap();
        let transient = previous.join("agent-state/codex/tmp/arg0");
        fs::create_dir_all(&transient).unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&rule, transient.join("apply_patch")).unwrap();
        storage::save(&previous.join("workspace.json"),&json!({"sessions":[{"id":"chat","resourceIds":[rule]}],"resources":[{"id":rule,"path":rule,"content":"source rules","enabled":false}]})).unwrap();
        let before = fs::read(previous.join("workspace.json")).unwrap();
        let file = initialize(&next, &previous).unwrap();
        let state: Value = serde_json::from_slice(&fs::read(file).unwrap()).unwrap();
        assert_eq!(
            state["resources"][0]["path"],
            json!(next.join("rules/AGENTS.md"))
        );
        assert_eq!(
            state["sessions"][0]["resourceIds"][0],
            state["resources"][0]["id"]
        );
        assert_eq!(state["resources"][0]["enabled"], false);
        assert_eq!(fs::read(previous.join("workspace.json")).unwrap(), before);
        assert_eq!(
            fs::read_to_string(next.join("rules/AGENTS.md")).unwrap(),
            "source rules"
        );
        assert!(!next.join("agent-state/codex/tmp").exists());
        assert!(transient.exists());
        initialize(&next, &previous).unwrap();
        assert_eq!(root(&temp, "studio.lumo.desktop"), temp.join(".lumo"));
        assert_ne!(
            root(&temp, "studio.lumo.qa"),
            root(&temp, "studio.lumo.desktop")
        );
        fs::remove_dir_all(temp).unwrap();
    }
}
