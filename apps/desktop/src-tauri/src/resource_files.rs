//! Resource creation/import shared by global and explicitly selected project resources.
use crate::{data_home, skills, storage, types::Resource};
use serde_json::Value;
use std::{io::Write, path::Path};

pub(crate) fn prepare_parent(root: &str, target: &Path) -> Result<(), String> {
    let parent = target.parent().ok_or("资源目录无效")?;
    let ancestor = parent
        .ancestors()
        .find(|path| path.exists())
        .ok_or("资源目录不存在")?;
    storage::within(root, &ancestor.to_string_lossy())?;
    std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    storage::within(root, &parent.to_string_lossy())?;
    Ok(())
}

pub fn destination(
    library: &str,
    kind: &str,
    cwd: &str,
    workspaces: &Value,
) -> Result<String, String> {
    if !["rule", "skill", "mcp", "knowledge"].contains(&kind) {
        return Err("此资源类型不支持选择项目目录".into());
    }
    let requested = std::fs::canonicalize(cwd).map_err(|e| e.to_string())?;
    let allowed = workspaces.as_array().is_some_and(|items| {
        items.iter().any(|item| {
            item["path"]
                .as_str()
                .and_then(|path| std::fs::canonicalize(path).ok())
                .as_ref()
                == Some(&requested)
        })
    });
    let global = std::fs::canonicalize(library).map_err(|e| e.to_string())?;
    if !requested.is_dir() || (requested != global && !allowed) {
        return Err("请选择已添加的项目，资源不会写入其他目录".into());
    }
    Ok(requested.to_string_lossy().into_owned())
}

pub fn create(root: &str, kind: &str, name: &str, content: Option<String>) -> Result<(), String> {
    let name = name.trim();
    if name.is_empty()
        || name.len() > 100
        || name
            .chars()
            .any(|c| c == '/' || c == '\\' || c.is_control())
        || name == "."
        || name == ".."
    {
        return Err("资源名称无效".into());
    }
    let (relative,default_content)=match kind{
        "skill"=>(format!(".lumo/skills/{name}/SKILL.md"),format!("---\nname: {name}\ndescription: 在此描述何时使用这个 Skill\n---\n\n# {name}\n\n在此编写工作指引。\n")),
        "rule"=>(format!(".lumo/rules/{name}.md"),format!("# {name}\n\n在此编写 Agent 的共享工作规则。\n")),
        "mcp"=>(format!(".lumo/mcp/{name}.json"),"{\n  \"mcpServers\": {}\n}\n".into()),
        "knowledge"=>(format!(".lumo/knowledge/{name}.md"),format!("# {name}\n\n在此编写供 Agent 参考的知识文档。\n")),
        "map"=>(format!(".lumo/maps/{name}.json"),"{\n  \"resources\": []\n}\n".into()),
        _=>return Err("资源类型无效".into())
    };
    let content = content.unwrap_or(default_content);
    if content.len() > 2 * 1024 * 1024 {
        return Err("资源内容不能超过 2 MiB".into());
    }
    if kind == "mcp" {
        let config: Value =
            serde_json::from_str(&content).map_err(|e| format!("MCP JSON 无效：{e}"))?;
        if !config["mcpServers"].is_object() {
            return Err("MCP 配置需要 mcpServers 对象".into());
        }
    }
    let path = data_home::resource_path(
        std::path::Path::new(&root),
        relative.trim_start_matches(".lumo/"),
    );
    prepare_parent(root, &path)?;
    storage::within(&root, &path.to_string_lossy())?;
    use std::fs::OpenOptions;
    OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .map_err(|e| e.to_string())?
        .write_all(content.as_bytes())
        .map_err(|e| e.to_string())
}

pub fn import(root: &str, kind: &str, path: &str) -> Result<Resource, String> {
    if !["skill", "rule", "knowledge"].contains(&kind) {
        return Err("资源类型无效".into());
    }
    let source = std::path::Path::new(&path);
    if kind == "skill" {
        return skills::import(&root, source);
    }
    let content = storage::read_text(source)?;
    let name = source
        .file_stem()
        .unwrap_or_default()
        .to_string_lossy()
        .to_string();
    let folder = match kind {
        "skill" => "skills",
        "rule" => "rules",
        _ => "knowledge",
    };
    let target_for = |name: &str| {
        if kind == "skill" {
            data_home::resource_path(
                std::path::Path::new(&root),
                format!("{folder}/{name}/SKILL.md"),
            )
        } else {
            data_home::resource_path(std::path::Path::new(&root), format!("{folder}/{name}.md"))
        }
    };
    let mut target = target_for(&name);
    prepare_parent(root, &target)?;
    loop {
        storage::within(root, &target.to_string_lossy())?;
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&target)
        {
            Ok(mut file) => {
                file.write_all(content.as_bytes())
                    .map_err(|e| e.to_string())?;
                break;
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                target = target_for(&format!(
                    "{name}-{}",
                    &uuid::Uuid::new_v4().to_string()[..6]
                ));
            }
            Err(error) => return Err(error.to_string()),
        }
    }
    let path = target.to_string_lossy().to_string();
    Ok(Resource {
        id: path.clone(),
        name,
        kind: kind.into(),
        path,
        content,
        enabled: false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    struct Fixture(std::path::PathBuf);
    impl Fixture {
        fn new() -> Self {
            let root =
                std::env::temp_dir().join(format!("lumo-scoped-rules-{}", uuid::Uuid::new_v4()));
            for directory in ["global", "project-a", "project-b"] {
                fs::create_dir_all(root.join(directory)).unwrap();
            }
            fs::write(root.join("global").join(data_home::MARKER), "1").unwrap();
            Self(root)
        }
        fn path(&self, name: &str) -> String {
            self.0.join(name).to_string_lossy().into_owned()
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[cfg(unix)]
    #[test]
    fn resource_root_matches_scans_and_project_homes_through_an_alias() {
        let f = Fixture::new();
        let base = f.0.join("global");
        fs::write(base.join("AGENTS.md"), "# Global instructions\n").unwrap();
        let alias = f.0.join("global-alias");
        std::os::unix::fs::symlink(&base, &alias).unwrap();
        let root = crate::resource_root(&alias.join("workspace.json")).unwrap();
        let resources = storage::scan(alias.to_str().unwrap());
        assert_eq!(resources.len(), 1);
        assert_eq!(Path::new(&resources[0].path).parent(), Some(Path::new(&root)));
        let home = crate::projects::managed_home(&alias, "project").unwrap();
        assert_eq!(home, Path::new(&root).join("projects/project"));
    }

    #[test]
    fn same_name_rules_stay_in_global_and_each_selected_project() {
        let f = Fixture::new();
        for (directory, body) in [("global", "global"), ("project-a", "A"), ("project-b", "B")] {
            create(&f.path(directory), "rule", "shared", Some(body.into())).unwrap();
        }
        assert_eq!(
            fs::read_to_string(f.0.join("global/rules/shared.md")).unwrap(),
            "global"
        );
        for (directory, body) in [("project-a", "A"), ("project-b", "B")] {
            let rules = storage::scan(&f.path(directory));
            assert_eq!(rules.len(), 1);
            assert_eq!(rules[0].content, body);
            assert!(rules[0].path.contains(".lumo/rules/shared.md"));
        }
        assert!(create(
            &f.path("project-a"),
            "rule",
            "shared",
            Some("overwrite".into())
        )
        .is_err());
        assert_eq!(
            fs::read_to_string(f.0.join("project-a/.lumo/rules/shared.md")).unwrap(),
            "A"
        );
    }

    #[test]
    fn project_lookup_ignores_unrelated_history_and_observes_project_removal() {
        let f = Fixture::new();
        let host = crate::host_store::HostStore::open(&f.0.join("host")).unwrap();
        let file = f.0.join("global/workspace.json");
        let global = f.path("global");
        let project = f.path("project-a");
        let lookup =
            || crate::resource_destination_root(&global, &file, &host, "knowledge", Some(&project));
        let mut index = serde_json::json!({
            "version": 2, "_historyGeneration": "a".repeat(64),
            "workspaces": [{"id":"p","path":project}],
            "sessions": [{"id":"s","messages":[{"id":"msg","_history":["b".repeat(64)]}]}]
        });
        fs::write(&file, index.to_string()).unwrap();
        assert_eq!(
            Path::new(&lookup().unwrap()),
            fs::canonicalize(&project).unwrap()
        );
        assert!(!f.0.join("global/workspace-history.sqlite").exists());
        index["workspaces"] = serde_json::json!([]);
        fs::write(&file, index.to_string()).unwrap();
        assert!(lookup().is_err());
        fs::write(&file, b"{").unwrap();
        assert!(lookup().is_err());
    }

    #[test]
    fn only_registered_project_destinations_are_accepted() {
        let f = Fixture::new();
        let projects = serde_json::json!([{ "path": f.path("project-a") }]);
        assert!(destination(&f.path("global"), "rule", &f.path("project-a"), &projects).is_ok());
        assert!(destination(&f.path("global"), "rule", &f.path("global"), &projects).is_ok());
        assert!(destination(&f.path("global"), "rule", &f.path("project-b"), &projects).is_err());
        for kind in ["skill", "mcp", "knowledge"] {
            assert!(destination(&f.path("global"), kind, &f.path("project-a"), &projects).is_ok());
            assert!(destination(&f.path("global"), kind, &f.path("project-b"), &projects).is_err());
        }
        assert!(destination(
            &f.path("global"),
            "invalid",
            &f.path("project-a"),
            &projects
        )
        .is_err());
        assert!(destination(&f.path("global"), "rule", &f.path("missing"), &projects).is_err());
    }

    #[test]
    fn imports_keep_both_copies_and_only_write_to_selected_project() {
        let f = Fixture::new();
        let source = f.0.join("AGENTS.md");
        fs::write(&source, "imported instructions").unwrap();
        let first = import(&f.path("project-a"), "rule", source.to_str().unwrap()).unwrap();
        let second = import(&f.path("project-a"), "rule", source.to_str().unwrap()).unwrap();
        assert_ne!(first.path, second.path);
        assert_eq!(storage::scan(&f.path("project-a")).len(), 2);
        assert!(storage::scan(&f.path("project-b")).is_empty());
        assert!(storage::scan(&f.path("global")).is_empty());
        assert_eq!(fs::read_to_string(source).unwrap(), "imported instructions");
    }

    #[test]
    fn skills_mcp_and_knowledge_are_created_in_the_selected_scope() {
        let f = Fixture::new();
        for kind in ["skill", "mcp", "knowledge"] {
            for directory in ["global", "project-a", "project-b"] {
                create(&f.path(directory), kind, "shared", None).unwrap();
            }
        }
        for directory in ["global", "project-a", "project-b"] {
            let root = f.path(directory);
            for relative in [
                "skills/shared/SKILL.md",
                "mcp/shared.json",
                "knowledge/shared.md",
            ] {
                assert!(data_home::resource_path(Path::new(&root), relative).is_file());
            }
            let resources = storage::scan(&root);
            assert_eq!(resources.len(), 3);
            let canonical = fs::canonicalize(&root).unwrap();
            assert!(resources
                .iter()
                .all(|resource| Path::new(&resource.path).starts_with(&canonical)));
        }
    }

    #[test]
    fn invalid_names_and_oversized_rules_do_not_create_files() {
        let f = Fixture::new();
        for name in ["../other", "..", "", "a\\b"] {
            assert!(create(&f.path("project-a"), "rule", name, None).is_err());
        }
        assert!(create(
            &f.path("project-a"),
            "rule",
            "large",
            Some("a".repeat(2 * 1024 * 1024 + 1))
        )
        .is_err());
        assert!(storage::scan(&f.path("project-a")).is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn symlinked_resource_directory_cannot_write_outside_selected_project() {
        let f = Fixture::new();
        std::os::unix::fs::symlink(f.0.join("project-b"), f.0.join("project-a/.lumo")).unwrap();
        assert!(create(&f.path("project-a"), "rule", "outside", None).is_err());
        let source = f.0.join("AGENTS.md");
        fs::write(&source, "instructions").unwrap();
        assert!(import(&f.path("project-a"), "rule", source.to_str().unwrap()).is_err());
        assert!(!f.0.join("project-b/rules").exists());
    }
}
