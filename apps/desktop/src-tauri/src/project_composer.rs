use serde_json::{json, Value};

pub(crate) fn project_file_matches(
    cwd: &str,
    query: &str,
    offset: usize,
    limit: usize,
) -> Result<Vec<Value>, String> {
    let root = std::fs::canonicalize(&cwd).map_err(|e| e.to_string())?;
    let query = query.to_lowercase();
    #[cfg(windows)]
    let query = query.replace('\\', "/");
    let mut dirs = vec![(root.clone(), 0)];
    let mut files = vec![];
    let mut visited = 0;
    while let Some((dir, depth)) = dirs.pop() {
        if depth > 8 {
            continue;
        }
        if let Ok(entries) = std::fs::read_dir(dir) {
            for entry in entries.flatten() {
                visited += 1;
                if visited > 12000 {
                    break;
                }
                let name = entry.file_name().to_string_lossy().to_string();
                if name.starts_with('.')
                    || ["node_modules", "target", "dist", "build", "vendor"]
                        .contains(&name.as_str())
                {
                    continue;
                }
                let meta = entry.file_type().map_err(|e| e.to_string())?;
                if meta.is_symlink() {
                    continue;
                }
                let path = entry.path();
                let relative = path
                    .strip_prefix(&root)
                    .unwrap_or(&path)
                    .to_string_lossy()
                    .replace(std::path::MAIN_SEPARATOR, "/");
                if (meta.is_dir() || meta.is_file()) && relative.to_lowercase().contains(&query) {
                    let directory = meta.is_dir();
                    files.push(json!({"id":format!("{}:{}",if directory {"directory"}else{"file"},path.to_string_lossy()),"name":if directory{format!("{relative}/")}else{relative},"kind":if directory{"directory"}else{"file"}}));
                }
                if meta.is_dir() {
                    dirs.push((path, depth + 1));
                }
            }
        }
        if visited > 12000 {
            break;
        }
    }
    files.sort_by_cached_key(|v| {
        (
            v["name"].as_str().unwrap_or("").to_lowercase(),
            v["id"].as_str().unwrap_or("").to_owned(),
        )
    });
    Ok(files.into_iter().skip(offset).take(limit).collect())
}
pub(crate) fn project_commands(
    cwd: &str,
    protocol: &str,
    selected: Option<&str>,
    include_prompt: bool,
) -> Vec<Value> {
    let mut result = vec![];
    let folders = if protocol == "claude" {
        vec![".claude/commands", ".agents/commands"]
    } else {
        vec![".codex/prompts", ".agents/commands"]
    };
    for folder in folders {
        if let Ok(root) = crate::storage::within(cwd, folder) {
            if let Ok(entries) = std::fs::read_dir(root) {
                for entry in entries.flatten().take(100) {
                    if entry.path().extension().and_then(|x| x.to_str()) != Some("md") {
                        continue;
                    }
                    let path = entry.path();
                    let name = path.file_stem().unwrap_or_default().to_string_lossy();
                    if selected.is_some_and(|selected| selected != name) {
                        continue;
                    }
                    if let Ok(path) = crate::storage::within(cwd, &path.to_string_lossy()) {
                        let mut command = json!({"id":format!("command:{name}"),"name":name,"description":"项目自定义命令"});
                        if !include_prompt {
                            if std::fs::metadata(&path).is_ok_and(|meta| {
                                meta.is_file()
                                    && meta.len()
                                        <= crate::plugin_contract::contract().limits.asset_bytes
                                            as u64
                            }) {
                                result.push(command);
                            }
                            continue;
                        }
                        if let Ok(content) = crate::storage::read_text(&path) {
                            command["prompt"] = json!(content);
                            result.push(command);
                        }
                    }
                }
            }
        }
    }
    result
}
