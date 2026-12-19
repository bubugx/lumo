//! Filesystem boundary for JavaScript execution-analysis plugins. Analysis and
//! rules live in the plugin; this module only authorizes bounded file access.
use crate::{plugin_api::authorize, storage, Hub};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs,
    sync::Arc,
    path::{Component, Path, PathBuf},
};
use tauri::State;
fn safe_relative(path: &str) -> bool {
    !path.is_empty()
        && !path.contains('\\')
        && Path::new(path)
            .components()
            .all(|p| matches!(p, Component::Normal(_)))
}
pub(crate) fn journal_session(path: &Path) -> Option<String> {
    use std::io::{BufRead, Read};
    // The first trace record identifies its owning session. Only expose that
    // ID; never read a complete journal merely to list its metadata.
    let file = fs::File::open(path).ok()?;
    let mut line = String::new();
    std::io::BufReader::new(file).take(64 * 1024).read_line(&mut line).ok()?;
    let row: Value = serde_json::from_str(&line).ok()?;
    row["sessionId"].as_str().filter(|s| s.len() <= 160).map(str::to_owned)
}
fn project_target(root: &Path, relative: &str) -> Result<PathBuf, String> {
    if !safe_relative(relative) {
        return Err("项目路径无效".into());
    }
    let base = fs::canonicalize(root).map_err(|e| e.to_string())?;
    let mut target = base.clone();
    for part in Path::new(relative).components() {
        target.push(part.as_os_str());
        match fs::symlink_metadata(&target) {
            Ok(meta) => {
                if meta.file_type().is_symlink() {
                    return Err("项目配置路径不能包含符号链接".into());
                }
                if !fs::canonicalize(&target)
                    .map_err(|e| e.to_string())?
                    .starts_with(&base)
                {
                    return Err("项目路径越界".into());
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(e) => return Err(e.to_string()),
        }
    }
    Ok(target)
}
fn bounded(path: &Path, offset: u64, limit: usize) -> Result<Value, String> {
    use std::io::{Read, Seek, SeekFrom};
    let meta = fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    if !meta.is_file() || meta.file_type().is_symlink() {
        return Err("只允许读取普通文件".into());
    }
    let mut file = fs::File::open(path).map_err(|e| e.to_string())?;
    file.seek(SeekFrom::Start(offset))
        .map_err(|e| e.to_string())?;
    let mut bytes = Vec::new();
    file.take(limit.min(512 * 1024) as u64)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    use base64::Engine;
    Ok(
        json!({"bytes":base64::engine::general_purpose::STANDARD.encode(&bytes),"offset":offset,"nextOffset":offset+bytes.len() as u64,"size":meta.len(),"modified":meta.modified().ok().and_then(|v|v.duration_since(std::time::UNIX_EPOCH).ok()).map(|v|v.as_millis() as u64)}),
    )
}
fn roots(snapshot: &Value) -> Vec<PathBuf> {
    let mut paths: Vec<_> = snapshot["workspaces"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|w| w["path"].as_str())
        .chain(
            snapshot["sessions"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|s| s["directory"].as_str()),
        )
        .filter_map(|p| fs::canonicalize(p).ok())
        .collect();
    paths.sort();
    paths.dedup();
    paths
}
fn history_roots() -> Vec<(&'static str, PathBuf)> {
    let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
        .map(PathBuf::from)
        .unwrap_or_default();
    let codex = std::env::var_os("CODEX_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| home.join(".codex"));
    let claude = std::env::var_os("CLAUDE_CONFIG_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| home.join(".claude"));
    let config = if cfg!(target_os = "macos") {
        home.join("Library/Application Support")
    } else if cfg!(windows) {
        std::env::var_os("APPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join("AppData/Roaming"))
    } else {
        std::env::var_os("XDG_CONFIG_HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join(".config"))
    };
    vec![
        ("cursor-ide", config.join("Cursor/User/globalStorage")),
        ("codex", codex.join("sessions")),
        ("codex-archive", codex.join("archived_sessions")),
        ("claude", claude.join("projects")),
        ("cursor", home.join(".cursor")),
        ("kiro", home.join(".kiro/sessions")),
        ("copilot", home.join(".copilot/session-state")),
        ("opencode", home.join(".local/share/opencode")),
        ("gemini", home.join(".gemini/tmp")),
        ("antigravity", home.join(".gemini/antigravity-cli/brain")),
        ("command-code", home.join(".commandcode/projects")),
    ]
}
fn directory(path: &Path) -> Result<Value, String> {
    let mut entries = Vec::new();
    for entry in fs::read_dir(path).map_err(|e| e.to_string())?.take(2000) {
        let entry = entry.map_err(|e| e.to_string())?;
        let meta = fs::symlink_metadata(entry.path()).map_err(|e| e.to_string())?;
        if meta.file_type().is_symlink() {
            continue;
        }
        entries.push(json!({"name":entry.file_name().to_string_lossy(),"directory":meta.is_dir(),"size":meta.len(),"modified":meta.modified().ok().and_then(|v|v.duration_since(std::time::UNIX_EPOCH).ok()).map(|v|v.as_millis() as u64)}));
    }
    Ok(json!(entries))
}
fn read_table(path: &Path, table: &str, offset: u64) -> Result<Value, String> {
    if !["store.db", "state.vscdb", "opencode.db"]
        .contains(&path.file_name().and_then(|s| s.to_str()).unwrap_or(""))
    {
        return Err("不支持的历史数据库".into());
    }
    if ![
        "meta",
        "blobs",
        "cursorDiskKV",
        "session",
        "message",
        "part",
    ]
    .contains(&table)
    {
        return Err("不支持的历史表".into());
    }
    let connection = rusqlite::Connection::open_with_flags(
        path,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|e| e.to_string())?;
    connection
        .busy_timeout(std::time::Duration::from_millis(200))
        .map_err(|e| e.to_string())?;
    let filter = if table == "cursorDiskKV" {
        " WHERE key LIKE 'composerData:%' OR key LIKE 'bubbleId:%'"
    } else {
        ""
    };
    let query = format!("SELECT * FROM \"{}\"{} LIMIT 128 OFFSET ?", table, filter);
    let mut statement = connection.prepare(&query).map_err(|e| e.to_string())?;
    let names: Vec<String> = statement
        .column_names()
        .into_iter()
        .map(str::to_owned)
        .collect();
    let mut rows = statement
        .query([offset.min(i64::MAX as u64) as i64])
        .map_err(|e| e.to_string())?;
    let mut values = Vec::new();
    let mut bytes = 0;
    while let Some(row) = rows.next().map_err(|e| e.to_string())? {
        let mut object = serde_json::Map::new();
        for (i, name) in names.iter().enumerate() {
            use base64::Engine;
            use rusqlite::types::ValueRef;
            let value = match row.get_ref(i).map_err(|e| e.to_string())? {
                ValueRef::Null => Value::Null,
                ValueRef::Integer(v) => json!(v),
                ValueRef::Real(v) => json!(v),
                ValueRef::Text(v) => {
                    if v.len() > 2 * 1024 * 1024 {
                        return Err("历史数据库字段过大".into());
                    }
                    json!(String::from_utf8_lossy(v))
                }
                ValueRef::Blob(v) => {
                    if v.len() > 2 * 1024 * 1024 {
                        return Err("历史数据库字段过大".into());
                    }
                    json!({"base64":base64::engine::general_purpose::STANDARD.encode(v)})
                }
            };
            object.insert(name.clone(), value);
        }
        let value = Value::Object(object);
        bytes += value.to_string().len();
        values.push(value);
        if bytes >= 2 * 1024 * 1024 {
            break;
        }
    }
    let count = values.len();
    Ok(json!({"rows":values,"nextOffset":offset+count as u64,"done":count<128&&bytes<2*1024*1024}))
}
fn write_configuration(target: &Path, text: &str) -> Result<(), String> {
    use std::io::Write;
    let parent = target.parent().ok_or("路径无效")?;
    let temporary = parent.join(format!(".lumo-plugin-{}", uuid::Uuid::new_v4()));
    let result = (|| {
        let mut options = fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&temporary).map_err(|e| e.to_string())?;
        file.write_all(text.as_bytes()).map_err(|e| e.to_string())?;
        file.sync_all().map_err(|e| e.to_string())?;
        if let Ok(meta) = fs::metadata(target) {
            fs::set_permissions(&temporary, meta.permissions()).map_err(|e| e.to_string())?;
        }
        fs::rename(&temporary, target).map_err(|e| e.to_string())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    result
}
#[derive(serde::Serialize)]
#[serde(untagged)]
pub(crate) enum ExecutionReply {
    Catalog(Arc<crate::execution_snapshot::Catalog>),
    File(Value),
}

#[tauri::command]
pub(crate) async fn plugin_execution(
    state: State<'_, Hub>,
    plugin_id: String,
    action: String,
    args: Value,
) -> Result<ExecutionReply, String> {
    let permission = if action.starts_with("history.") {
        "execution.history"
    } else if action.starts_with("project.") {
        "execution.projects"
    } else {
        "execution.read"
    };
    let snapshot = authorize(&state, &plugin_id, permission)?;
    if plugin_id.is_empty()
        || !plugin_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '.')
        || [".", ".."].contains(&plugin_id.as_str())
    {
        return Err("插件 ID 无效".into());
    }
    if action == "catalog" {
        let file = state.file.clone();
        return tauri::async_runtime::spawn_blocking(move || crate::execution_snapshot::read_catalog(&file))
            .await
            .map_err(|e| e.to_string())?
            .map(ExecutionReply::Catalog);
    }
    file_action(&state, &plugin_id, &action, &args, &snapshot).await.map(ExecutionReply::File)
}

async fn file_action(
    state: &Hub,
    plugin_id: &str,
    action: &str,
    args: &Value,
    snapshot: &Value,
) -> Result<Value, String> {
    let root = state.file.parent().ok_or("数据目录不可用")?;
    let offset = args["offset"].as_u64().unwrap_or(0);
    let limit = args["limit"].as_u64().unwrap_or(512 * 1024).min(512 * 1024) as usize;
    let project_roots = roots(snapshot);
    match action {
  "projects"=>Ok(json!(project_roots.iter().map(|p|json!({"path":p.to_string_lossy(),"name":p.file_name().unwrap_or_default().to_string_lossy(),"git":p.join(".git").exists()})).collect::<Vec<_>>())),
  "journals"=>{let dir=root.join("execution-traces");if !dir.exists(){return Ok(json!([]));}let entries=directory(&dir)?;Ok(json!(entries.as_array().unwrap().iter().filter(|v|v["name"].as_str().is_some_and(|s|s.ends_with(".jsonl"))).map(|v|{let mut entry=v.clone();if let Some(session)=v["name"].as_str().and_then(|name|journal_session(&dir.join(name))){entry["sessionId"]=json!(session);}entry}).collect::<Vec<_>>()))},
  "journal.read"=>{let name=args["path"].as_str().ok_or("缺少轨迹文件名")?;if !safe_relative(name)||name.contains('/')||!name.ends_with(".jsonl"){return Err("轨迹路径无效".into());}bounded(&storage::within(root.join("execution-traces").to_str().ok_or("路径无效")?,name)?,offset,limit)},
  "history.roots"=>Ok(json!(history_roots().iter().enumerate().filter(|(_,(_,p))|p.is_dir()).map(|(i,(agent,p))|json!({"id":i,"agent":agent,"name":p.file_name().unwrap_or_default().to_string_lossy()})).collect::<Vec<_>>())),
  "history.list"|"history.read"|"history.table"=>{let id=args["root"].as_u64().ok_or("缺少历史来源")? as usize;let all=history_roots();let (agent,base)=all.get(id).ok_or("历史来源无效")?;let relative=args["path"].as_str().unwrap_or("");if !relative.is_empty(){let first=relative.split('/').next().unwrap_or("");if (*agent=="cursor"&&!["chats","projects","acp-sessions","agent-transcripts"].contains(&first))||(*agent=="opencode"&&!["storage","opencode.db"].contains(&first))||(*agent=="cursor-ide"&&relative!="state.vscdb"){return Err("只能读取工具的会话历史".into());}}
 let path=if relative.is_empty(){fs::canonicalize(base).map_err(|e|e.to_string())?}else{if !safe_relative(relative){return Err("历史路径无效".into());}storage::within(base.to_str().ok_or("路径无效")?,relative)?};if action=="history.list"{directory(&path)}else if action=="history.table"{read_table(&path,args["table"].as_str().unwrap_or(""),offset)}else{let ext=path.extension().and_then(|v|v.to_str()).unwrap_or("");if !["json","jsonl","log","png","jpg","jpeg","webp","gif"].contains(&ext){return Err("不支持的历史文件类型".into());}bounded(&path,offset,limit)}},
  "project.read"|"project.write"|"project.grant"|"project.revoke"|"project.status"=>{
   let selected=args["root"].as_str().ok_or("缺少项目")?;let project=fs::canonicalize(selected).map_err(|e|e.to_string())?;if !project_roots.contains(&project){return Err("只能访问 Lumo 中已登记的项目".into());}
   let _lock=state.save_lock.lock().await;let mut grants=crate::client_storage::project_grants(root,plugin_id,None)?;let key=project.to_string_lossy().to_string();
   if action=="project.grant"{if !grants.contains(&key){grants.push(key.clone());}crate::client_storage::project_grants(root,plugin_id,Some(&json!(grants)))?;return Ok(json!({"granted":true}));}
   if action=="project.revoke"{grants.retain(|v|v!=&key);crate::client_storage::project_grants(root,plugin_id,Some(&json!(grants)))?;return Ok(json!({"granted":false}));}
   if action=="project.status"{return Ok(json!({"granted":grants.contains(&key)}));}
   if !grants.contains(&key){return Err("请先授权该项目的配置文件访问".into());}
   let relative=args["path"].as_str().ok_or("缺少文件名")?;
   if !["CLAUDE.local.md","CLAUDE.md","AGENTS.md",".claude/settings.local.json",".claude/settings.json",".git/info/exclude"].contains(&relative){return Err("只能读写受支持的项目配置文件".into());}
   let target=project_target(&project,relative)?;let before=if target.is_file(){fs::read_to_string(&target).map_err(|e|e.to_string())?}else{String::new()};if before.len()>1024*1024{return Err("配置文件过大".into());}let hash=format!("{:x}",Sha256::digest(before.as_bytes()));
   if action=="project.read"{return Ok(json!({"text":before,"hash":hash,"exists":target.exists()}));}
   if args["expectedHash"]!=hash{return Err("文件已改变，请重新预览后再应用".into());}let after=args["text"].as_str().ok_or("缺少写入内容")?;if after.len()>1024*1024{return Err("配置文件过大".into());}
   let parent=target.parent().ok_or("路径无效")?;fs::create_dir_all(parent).map_err(|e|e.to_string())?;write_configuration(&target,after)?;Ok(json!({"hash":format!("{:x}",Sha256::digest(after.as_bytes()))}))
  },_=>Err("不支持的执行分析文件接口".into())
 }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn relative_paths_cannot_escape() {
        for bad in ["../x", "/tmp/a", "a/../../b", "a\\b", ""] {
            assert!(!safe_relative(bad));
        }
        assert!(safe_relative("a/b.jsonl"));
    }
    #[test]
    fn range_reads_are_bounded() {
        let p = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        fs::write(&p, b"hello").unwrap();
        let value = bounded(&p, 1, 2).unwrap();
        assert_eq!(value["nextOffset"], 3);
        assert_eq!(value["bytes"], "ZWw=");
        fs::remove_file(p).unwrap();
    }
}

#[cfg(test)]
mod boundary_tests {
    use super::*;
    #[test]
    fn missing_nested_configuration_has_no_preview_side_effect() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        fs::create_dir(&root).unwrap();
        assert_eq!(
            project_target(&root, ".claude/settings.local.json").unwrap(),
            fs::canonicalize(&root)
                .unwrap()
                .join(".claude/settings.local.json")
        );
        assert!(!root.join(".claude").exists());
        fs::remove_dir(root).unwrap();
    }
    #[cfg(unix)]
    #[test]
    fn configuration_rejects_symbolic_links() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        fs::create_dir(&root).unwrap();
        std::os::unix::fs::symlink(std::env::temp_dir(), root.join(".claude")).unwrap();
        assert!(project_target(&root, ".claude/settings.local.json").is_err());
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn database_boundary_is_read_only_and_table_whitelisted() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        fs::create_dir(&root).unwrap();
        let file = root.join("opencode.db");
        {
            let c = rusqlite::Connection::open(&file).unwrap();
            c.execute_batch(
                "CREATE TABLE message (id TEXT,data TEXT);INSERT INTO message VALUES('m','{}');",
            )
            .unwrap();
        }
        assert_eq!(
            read_table(&file, "message", 0).unwrap()["rows"][0]["id"],
            "m"
        );
        assert!(read_table(&file, "message; DROP TABLE message", 0).is_err());
        fs::remove_dir_all(root).unwrap();
    }
}

#[cfg(all(test, unix))]
mod atomic_tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;
    #[test]
    fn configuration_replacement_keeps_private_permissions() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        fs::create_dir(&root).unwrap();
        let target = root.join("AGENTS.md");
        write_configuration(&target, "a").unwrap();
        assert_eq!(
            fs::metadata(&target).unwrap().permissions().mode() & 0o777,
            0o600
        );
        write_configuration(&target, "b").unwrap();
        assert_eq!(fs::read_to_string(&target).unwrap(), "b");
        assert_eq!(
            fs::metadata(&target).unwrap().permissions().mode() & 0o777,
            0o600
        );
        assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
        fs::remove_dir_all(root).unwrap();
    }
}
