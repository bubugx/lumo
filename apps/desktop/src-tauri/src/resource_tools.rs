//! Scoped file resources. Lists contain metadata; bodies are fetched explicitly.
use crate::{data_home, resource_files, storage, types::Resource};
use serde_json::{json, Value};
use std::{fs, io::Write, path::Path};
#[cfg(feature = "desktop")]
use tauri::{AppHandle, Emitter, Manager};

pub(crate) fn tools() -> Vec<Value> {
    let scope = json!({"type":"string","enum":["project","global"]});
    let kind = json!({"type":"string","enum":["rule","skill","mcp","knowledge","map"]});
    let path = json!({"type":"string","minLength":1,"maxLength":4000});
    let revision = json!({"type":"string","minLength":1,"maxLength":100});
    let content = json!({"type":"string","maxLength":2000000});
    let mut tools = vec![];
    for (name, description, properties, required, read) in [
        ("resource_list","分页查询当前项目或全局共享资源的名称、类型、路径、revision；不返回正文。支持 rule/skill/mcp/knowledge/map，默认当前项目；无项目会话默认全局。",json!({"scope":scope,"kind":kind,"query":{"type":"string","maxLength":200},"offset":{"type":"integer","minimum":0,"maximum":100000},"limit":{"type":"integer","minimum":1,"maximum":50}}),vec![],true),
        ("resource_get","读取已发现资源的正文与 revision。path 来自 resource_list；Skill 包依赖仍在原目录，MCP 配置可能包含敏感值，只读取任务需要的资源。",json!({"scope":scope,"path":path}),vec!["path"],true),
        ("resource_create","创建规则、Skill、MCP、知识文档或资源映射。写入共享目录，不覆盖同名文件；创建配置不会启动 MCP。Skill 附属文件需完整包导入或 skills_install。",json!({"scope":scope,"kind":kind,"name":{"type":"string","minLength":1,"maxLength":100},"content":content}),vec!["kind","name","content"],false),
        ("resource_update","更新资源正文，先 get 获取最新 revision；只替换主文件并保留 Skill 依赖。知识库 JSON 的来源更新使用 resource_save_knowledge。",json!({"scope":scope,"path":path,"revision":revision,"content":content}),vec!["path","revision","content"],false),
        ("resource_delete","将资源移入共享回收目录，Skill 整包保留。先 get 最新 revision，回执返回实际 recoveryPath。",json!({"scope":scope,"path":path,"revision":revision}),vec!["path","revision"],false),
        ("resource_import","导入当前项目内的规则、知识文档或完整 Skill 包，保留脚本、素材和依赖；重名保留两份。sourcePath 必须位于当前执行目录内，目标 scope 默认当前项目。",json!({"scope":scope,"kind":{"type":"string","enum":["rule","skill","knowledge"]},"sourcePath":path}),vec!["kind","sourcePath"],false),
        ("resource_save_knowledge","创建或更新可检索知识库并建立索引；sources 支持 text、files、directory、website。更新需 path 与最新 revision。本地来源仅限当前执行目录；HTTP(S) 网页沿用现有导入校验。",json!({"scope":scope,"path":path,"revision":revision,"name":{"type":"string","minLength":1,"maxLength":100},"sources":{"type":"array","minItems":1,"maxItems":30,"items":{"type":"object","properties":{"kind":{"type":"string","enum":["text","files","directory","website"]},"text":content,"paths":{"type":"array","maxItems":100,"items":path},"url":{"type":"string","maxLength":4000},"maxPages":{"type":"integer","minimum":1,"maximum":100}},"required":["kind"],"additionalProperties":false}}}),vec!["name","sources"],false),
    ] {
        tools.push(json!({"name":name,"description":description,"inputSchema":{"type":"object","properties":properties,"required":required,"additionalProperties":false},"annotations":{"readOnlyHint":read,"destructiveHint":!read}}));
    }
    tools
}
fn revision(resource: &Resource) -> String {
    crate::host_store::fingerprint(&json!(resource.content))
}
fn summary(resource: &Resource) -> Value {
    json!({"id":resource.id,"path":resource.path,"name":resource.name,"kind":resource.kind,"revision":revision(resource)})
}
fn selected(root: &str, args: &Value) -> Result<Resource, String> {
    let path = storage::within(root, args["path"].as_str().ok_or("缺少资源路径")?)?;
    storage::scan(root)
        .into_iter()
        .find(|r| Path::new(&r.path) == path)
        .ok_or("资源不存在或不属于所选范围".into())
}
fn check_revision(resource: &Resource, args: &Value) -> Result<(), String> {
    if args["revision"].as_str() != Some(revision(resource).as_str()) {
        return Err("资源已更新，请重新读取并合并".into());
    }
    Ok(())
}
fn validate_content(kind: &str, content: &str) -> Result<(), String> {
    if content.len() > 2 * 1024 * 1024 {
        return Err("资源内容不能超过 2 MiB".into());
    }
    if kind == "skill" {
        crate::skills::metadata(content)?;
    }
    if matches!(kind, "mcp" | "map") {
        let value: Value = serde_json::from_str(content).map_err(|_| "资源 JSON 无效")?;
        if !value.is_object() || (kind == "mcp" && !value["mcpServers"].is_object()) {
            return Err("MCP 配置需要 mcpServers 对象，资源映射需要 JSON 对象".into());
        }
    }
    Ok(())
}
fn files(root: &str, name: &str, args: &Value) -> Result<Value, String> {
    if name == "resource_list" {
        let query = args["query"].as_str().unwrap_or("").to_lowercase();
        let resources: Vec<_> = storage::scan(root)
            .into_iter()
            .filter(|r| {
                args["kind"].as_str().is_none_or(|k| k == r.kind)
                    && format!("{} {}", r.name, r.path)
                        .to_lowercase()
                        .contains(&query)
            })
            .collect();
        let offset = args["offset"].as_u64().unwrap_or(0) as usize;
        let limit = args["limit"].as_u64().unwrap_or(20) as usize;
        return Ok(
            json!({"root":root,"total":resources.len(),"items":resources.iter().skip(offset).take(limit).map(summary).collect::<Vec<_>>()}),
        );
    }
    if name == "resource_create" {
        let kind = args["kind"].as_str().unwrap();
        let content = args["content"].as_str().unwrap();
        validate_content(kind, content)?;
        resource_files::create(
            root,
            kind,
            args["name"].as_str().unwrap(),
            Some(content.into()),
        )?;
        let folder = match kind {
            "rule" => "rules",
            "skill" => "skills",
            "mcp" => "mcp",
            "knowledge" => "knowledge",
            _ => "maps",
        };
        let relative = if kind == "skill" {
            format!(
                "{folder}/{}/SKILL.md",
                args["name"].as_str().unwrap().trim()
            )
        } else {
            format!(
                "{folder}/{}.{}",
                args["name"].as_str().unwrap().trim(),
                if matches!(kind, "mcp" | "map") {
                    "json"
                } else {
                    "md"
                }
            )
        };
        let resource = selected(
            root,
            &json!({"path":data_home::resource_path(Path::new(root),relative)}),
        )?;
        return Ok(summary(&resource));
    }
    let resource = selected(root, args)?;
    if name == "resource_get" {
        let mut value = summary(&resource);
        value["content"] = json!(resource.content);
        return Ok(value);
    }
    check_revision(&resource, args)?;
    if name == "resource_delete" {
        return Ok(
            json!({"deleted":true,"recoveryPath":crate::resource_removal::remove(root,&resource.path)?}),
        );
    }
    if name != "resource_update" {
        return Err("未知资源工具".into());
    }
    if resource.kind == "knowledge"
        && Path::new(&resource.path)
            .extension()
            .is_some_and(|e| e == "json")
    {
        return Err("知识库来源请用 resource_save_knowledge 更新并重建索引".into());
    }
    let content = args["content"].as_str().unwrap();
    validate_content(&resource.kind, content)?;
    let path = Path::new(&resource.path);
    let temporary = path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
    struct Cleanup(std::path::PathBuf);
    impl Drop for Cleanup {
        fn drop(&mut self) {
            let _ = fs::remove_file(&self.0);
        }
    }
    let _cleanup = Cleanup(temporary.clone());
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(&temporary).map_err(|e| e.to_string())?;
    file.write_all(content.as_bytes())
        .map_err(|e| e.to_string())?;
    fs::set_permissions(
        &temporary,
        fs::metadata(path).map_err(|e| e.to_string())?.permissions(),
    )
    .map_err(|e| e.to_string())?;
    file.sync_all().map_err(|e| e.to_string())?;
    // Recheck after preparing the file so a concurrent edit is not silently replaced.
    check_revision(&selected(root, args)?, args)?;
    fs::rename(&temporary, path).map_err(|e| e.to_string())?;
    Ok(summary(&selected(root, args)?))
}

#[cfg(feature = "desktop")]
pub(crate) async fn dispatch(
    app: &AppHandle,
    run_id: &str,
    name: &str,
    args: &Value,
) -> Result<Value, String> {
    let spec = tools()
        .into_iter()
        .find(|t| t["name"] == name)
        .ok_or("未知资源工具")?;
    crate::tool_input::validate_input(&spec["inputSchema"], args, 0)?;
    let hub = app.state::<crate::Hub>();
    let run = hub
        .runs
        .lock()
        .await
        .get(run_id)
        .cloned()
        .ok_or("任务已结束")?;
    if *run.done.borrow() || *run.cancel.borrow() {
        return Err("任务已结束".into());
    }
    if spec["annotations"]["readOnlyHint"] != true {
        run.authorize_host_operation("管理共享资源", json!({"method":name,"args":args}))
            .await?;
    }
    let context = crate::tool_gateway::Context {
        app: app.clone(),
        caller: format!("agent:{}", run.request.agent.id),
        lineage: crate::tool_gateway::Lineage {
            session_id: run.request.session_id.clone(),
            run_id: Some(run_id.into()),
            ..Default::default()
        },
    };
    dispatch_context(&context, name, args).await
}

#[cfg(feature = "desktop")]
pub(crate) async fn dispatch_context(
    context: &crate::tool_gateway::Context,
    name: &str,
    args: &Value,
) -> Result<Value, String> {
    let app = &context.app;
    let hub = app.state::<crate::Hub>();
    let snapshot = context.snapshot().await?;
    let cwd = if context.lineage.run_id.is_some() {
        Some(context.run().await?.request.cwd.clone())
    } else {
        None
    };
    let (result, root) = execute(
        &hub.file,
        &snapshot,
        &context.lineage.session_id,
        cwd.as_deref(),
        name,
        args,
    )
    .await?;
    if !matches!(name, "resource_list" | "resource_get") {
        let _ = app.emit_to("main", "resources-changed", json!({"root":root}));
    }
    Ok(result)
}

pub(crate) async fn execute(
    file: &Path,
    snapshot: &Value,
    session_id: &str,
    cwd: Option<&str>,
    name: &str,
    args: &Value,
) -> Result<(Value, String), String> {
    let library = std::fs::canonicalize(file.parent().ok_or("应用目录不可用")?)
        .map_err(|error| error.to_string())?
        .to_string_lossy()
        .into_owned();
    let session = snapshot["sessions"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|s| s["id"] == session_id && !s["archivedAt"].is_number())
        .ok_or("来源会话不存在")?;
    let scope = args["scope"].as_str();
    let has_project = session["workspaceId"]
        .as_str()
        .is_some_and(|id| !id.is_empty());
    let project = cwd
        .filter(|cwd| !cwd.is_empty())
        .or_else(|| session["directory"].as_str().filter(|s| !s.is_empty()))
        .or_else(|| {
            snapshot["workspaces"]
                .as_array()
                .into_iter()
                .flatten()
                .find(|w| w["id"] == session["workspaceId"])
                .and_then(|w| w["path"].as_str())
        })
        .unwrap_or(&library)
        .to_owned();
    if scope == Some("project") && !has_project {
        return Err("当前会话未绑定项目，请选择 global".into());
    }
    let root = if scope == Some("global") || !has_project {
        library.clone()
    } else {
        snapshot["workspaces"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|workspace| workspace["id"] == session["workspaceId"])
            .and_then(|workspace| workspace["homePath"].as_str())
            .unwrap_or(&project)
            .to_owned()
    };
    let spec = tools()
        .into_iter()
        .find(|t| t["name"] == name)
        .ok_or("未知资源工具")?;
    crate::tool_input::validate_input(&spec["inputSchema"], args, 0)?;
    static RESOURCE_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _lock = RESOURCE_LOCK.lock().await;
    let result = if name == "resource_save_knowledge" {
        if args.get("path").is_some() {
            check_revision(&selected(&root, args)?, args)?;
        }
        let mut sources: Vec<crate::knowledge::Source> =
            serde_json::from_value(args["sources"].clone()).map_err(|e| e.to_string())?;
        for source in &mut sources {
            for path in &mut source.paths {
                *path = storage::within(&project, path)?
                    .to_string_lossy()
                    .into_owned();
            }
        }
        let resource = crate::knowledge::save(
            Path::new(&library),
            &root,
            args["path"].as_str(),
            args["name"].as_str().unwrap(),
            sources,
            Some(&root),
        )
        .await?;
        Ok(summary(&resource))
    } else {
        let root = root.clone();
        let project = project.clone();
        let name = name.to_owned();
        let args = args.clone();
        tokio::task::spawn_blocking(move || {
            if name == "resource_import" {
                let source = storage::within(&project, args["sourcePath"].as_str().unwrap())?;
                return Ok(summary(&resource_files::import(
                    &root,
                    args["kind"].as_str().unwrap(),
                    &source.to_string_lossy(),
                )?));
            }
            files(&root, &name, &args)
        })
        .await
        .map_err(|e| e.to_string())?
    };
    result.map(|result| (result, root))
}

#[cfg(test)]
mod tests {
    use super::*;
    struct Fixture(std::path::PathBuf);
    impl Fixture {
        fn new() -> Self {
            let root =
                std::env::temp_dir().join(format!("lumo-resource-tools-{}", uuid::Uuid::new_v4()));
            fs::create_dir_all(&root).unwrap();
            Self(root)
        }
        fn root(&self) -> &str {
            self.0.to_str().unwrap()
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn resource_crud_is_scoped_versioned_and_preserves_skill_dependencies() {
        let f = Fixture::new();
        for (kind, content) in [
            ("rule", "private body"),
            (
                "skill",
                "---\nname: demo\ndescription: test\n---\nprivate body",
            ),
            (
                "mcp",
                r#"{"mcpServers":{"test":{"command":"node","env":{"TOKEN":"private body"}}}}"#,
            ),
            ("knowledge", "private body"),
            ("map", r#"{"resources":[]}"#),
        ] {
            let created = files(
                f.root(),
                "resource_create",
                &json!({"kind":kind,"name":"demo","content":content}),
            )
            .unwrap();
            let path = created["path"].as_str().unwrap();
            if kind == "skill" {
                let package = Path::new(path).parent().unwrap();
                fs::create_dir(package.join("scripts")).unwrap();
                fs::write(package.join("scripts/run.sh"), "dependency").unwrap();
            }
            assert!(files(
                f.root(),
                "resource_create",
                &json!({"kind":kind,"name":"demo","content":content})
            )
            .is_err());
            let list = files(f.root(), "resource_list", &json!({"kind":kind,"limit":1})).unwrap();
            assert_eq!(list["total"], 1);
            assert!(list["items"][0].get("content").is_none());
            assert!(!list.to_string().contains("private body"));
            let read = files(f.root(), "resource_get", &json!({"path":path})).unwrap();
            assert_eq!(read["content"], content);
            let next = if kind == "mcp" {
                r#"{"mcpServers":{}}"#.into()
            } else if kind == "map" {
                r#"{"resources":[],"updated":true}"#.into()
            } else {
                format!("{content}\nupdated")
            };
            let updated = files(
                f.root(),
                "resource_update",
                &json!({"path":path,"revision":read["revision"],"content":next}),
            )
            .unwrap();
            assert_ne!(updated["revision"], read["revision"]);
            assert!(files(
                f.root(),
                "resource_update",
                &json!({"path":path,"revision":read["revision"],"content":content})
            )
            .is_err());
            assert!(files(
                f.root(),
                "resource_delete",
                &json!({"path":path,"revision":read["revision"]})
            )
            .is_err());
            let deleted = files(
                f.root(),
                "resource_delete",
                &json!({"path":path,"revision":updated["revision"]}),
            )
            .unwrap();
            let recovery = Path::new(deleted["recoveryPath"].as_str().unwrap());
            assert!(recovery.exists());
            assert!(!Path::new(path).exists());
            if kind == "skill" {
                assert_eq!(
                    fs::read_to_string(recovery.join("scripts/run.sh")).unwrap(),
                    "dependency"
                );
            }
        }
    }
    #[test]
    fn resource_pagination_and_creation_do_not_hide_the_101st_file() {
        let f = Fixture::new();
        for n in 0..100 {
            resource_files::create(f.root(), "rule", &format!("rule-{n}"), Some("body".into()))
                .unwrap();
        }
        let created = files(
            f.root(),
            "resource_create",
            &json!({"kind":"rule","name":"last","content":"last body"}),
        )
        .unwrap();
        let page = files(
            f.root(),
            "resource_list",
            &json!({"kind":"rule","offset":100,"limit":1}),
        )
        .unwrap();
        assert_eq!(page["total"], 101);
        assert_eq!(page["items"].as_array().unwrap().len(), 1);
        let read = files(f.root(), "resource_get", &json!({"path":created["path"]})).unwrap();
        assert_eq!(read["content"], "last body");
    }
    #[test]
    fn resource_tools_reject_unlisted_paths_and_invalid_config_without_changing_files() {
        let f = Fixture::new();
        let other = Fixture::new();
        fs::write(f.0.join("important.md"), "keep").unwrap();
        resource_files::create(other.root(), "rule", "outside", Some("outside".into())).unwrap();
        for path in [
            f.0.join("important.md"),
            other.0.join(".lumo/rules/outside.md"),
            f.0.join("../escape"),
        ] {
            assert!(files(f.root(), "resource_get", &json!({"path":path})).is_err());
            assert!(files(
                f.root(),
                "resource_delete",
                &json!({"path":path,"revision":"bad"})
            )
            .is_err());
        }
        for (kind, content) in [
            ("mcp", "{}"),
            ("mcp", "broken"),
            ("map", "[]"),
            ("skill", "---\ninvalid: [\n---"),
        ] {
            assert!(files(
                f.root(),
                "resource_create",
                &json!({"kind":kind,"name":"invalid","content":content})
            )
            .is_err());
        }
        assert_eq!(
            fs::read_to_string(f.0.join("important.md")).unwrap(),
            "keep"
        );
        assert!(storage::scan(f.root()).is_empty());
    }
    #[cfg(unix)]
    #[test]
    fn symlinked_resource_folder_cannot_read_or_write_another_project() {
        let f = Fixture::new();
        let other = Fixture::new();
        fs::create_dir_all(f.0.join(".lumo")).unwrap();
        fs::create_dir_all(other.0.join("rules")).unwrap();
        fs::write(other.0.join("rules/secret.md"), "secret").unwrap();
        std::os::unix::fs::symlink(other.0.join("rules"), f.0.join(".lumo/rules")).unwrap();
        assert_eq!(
            files(f.root(), "resource_list", &json!({})).unwrap()["total"],
            0
        );
        assert!(files(
            f.root(),
            "resource_create",
            &json!({"kind":"rule","name":"escape","content":"changed"})
        )
        .is_err());
        assert_eq!(
            fs::read_to_string(other.0.join("rules/secret.md")).unwrap(),
            "secret"
        );
    }
}
