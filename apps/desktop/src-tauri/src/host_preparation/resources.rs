use super::*;
use std::path::Path;

struct Rule {
    body: String,
    mode: String,
    scenes: Vec<String>,
    keywords: String,
}
fn rule(content: &str) -> Rule {
    let normalized = content.replace("\r\n", "\n");
    let rest = normalized.strip_prefix('\u{feff}').unwrap_or(&normalized);
    let front = rest.strip_prefix("---\n").and_then(|rest| {
        let end = rest
            .match_indices("\n---")
            .find(|(i, _)| rest[*i + 4..].is_empty() || rest[*i + 4..].starts_with('\n'))?
            .0;
        Some((
            &rest[..end],
            rest[end + 4..]
                .strip_prefix('\n')
                .unwrap_or(&rest[end + 4..]),
        ))
    });
    let metadata = front
        .and_then(|(yaml, _)| serde_yaml::from_str::<Value>(yaml).ok())
        .filter(Value::is_object)
        .unwrap_or(json!({}));
    let mode = string(&metadata, "lumoRuleMode");
    Rule {
        body: front
            .map(|(_, body)| body.strip_prefix('\n').unwrap_or(body).to_string())
            .unwrap_or_else(|| content.into()),
        mode: if ["always", "manual", "scenario"].contains(&mode) {
            mode
        } else {
            "always"
        }
        .into(),
        scenes: array(&metadata, "lumoRuleScenes")
            .iter()
            .filter_map(Value::as_str)
            .map(String::from)
            .collect(),
        keywords: string(&metadata, "lumoRuleKeywords").into(),
    }
}
fn word_match(text: &str, words: &[&str]) -> bool {
    let word = |c: char| c.is_ascii_alphanumeric() || c == '_';
    words.iter().any(|token| {
        text.match_indices(token).any(|(i, _)| {
            text[..i].chars().next_back().is_none_or(|c| !word(c))
                && text[i + token.len()..]
                    .chars()
                    .next()
                    .is_none_or(|c| !word(c))
        })
    })
}
fn applies(rule: &Rule, prompt: &str, explicit: bool) -> bool {
    if explicit || rule.mode == "always" {
        return true;
    }
    if rule.mode == "manual" {
        return false;
    }
    let prompt = prompt.to_lowercase();
    let matches = |cn: &[&str], en: &[&str]| {
        cn.iter().any(|term| prompt.contains(term)) || word_match(&prompt, en)
    };
    rule.scenes.iter().any(|scene| match scene.as_str() {
        "coding" => matches(
            &[
                "代码", "编写", "编程", "开发", "实现", "修复", "测试", "重构", "函数", "接口",
            ],
            &[
                "code",
                "coding",
                "implement",
                "fix",
                "debug",
                "test",
                "refactor",
                "api",
            ],
        ),
        "architecture" => matches(
            &["架构", "系统设计", "模块设计", "技术方案"],
            &["architecture", "architectural", "system design"],
        ),
        "ui" => matches(
            &["界面", "页面", "交互", "视觉", "样式", "设计稿"],
            &["ui", "ux", "css", "figma", "layout", "frontend"],
        ),
        "product" => matches(
            &["产品", "需求", "规划", "路线图", "用户故事"],
            &["product", "roadmap", "requirements", "planning"],
        ),
        _ => false,
    }) || rule
        .keywords
        .split([',', '，', '\n'])
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .any(|term| prompt.contains(&term.to_lowercase()))
}

// A scan, a saved task and a managed home may name the same directory via
// different aliases (Windows 8.3, junctions or /var vs /private/var on macOS).
// Compare both sides in the same namespace. Cache per turn, never across turns.
#[derive(Default)]
struct ScopePaths {
    directories: std::collections::HashMap<std::path::PathBuf, Option<std::path::PathBuf>>,
}

impl ScopePaths {
    fn resolve<'a>(&mut self, raw: &'a str) -> std::borrow::Cow<'a, str> {
        let path = Path::new(raw);
        if !path.is_absolute() || path.components().any(|c| c == std::path::Component::ParentDir) {
            return std::borrow::Cow::Borrowed(raw);
        }
        // Do not probe UNC shares during preparation of a saved task.
        #[cfg(windows)]
        if !matches!(path.components().next(), Some(std::path::Component::Prefix(p))
            if matches!(p.kind(), std::path::Prefix::Disk(_) | std::path::Prefix::VerbatimDisk(_)))
        {
            return std::borrow::Cow::Borrowed(raw);
        }
        // Snapshot contents can outlive the file. Resolve the deepest existing
        // prefix, retaining the rest of the path and its component boundaries.
        for prefix in path.ancestors() {
            let resolved = self.directories.entry(prefix.to_owned())
                .or_insert_with(|| dunce::canonicalize(prefix).ok());
            let Some(base) = resolved else { continue };
            if base.as_path() == prefix {
                break;
            }
            if let Ok(tail) = path.strip_prefix(prefix) {
                if let Some(value) = base.join(tail).to_str() {
                    return std::borrow::Cow::Owned(value.to_owned());
                }
            }
            break;
        }
        std::borrow::Cow::Borrowed(raw)
    }
}

fn descendant(path: &str, root: &str) -> bool {
    if root.is_empty() {
        return false;
    }
    let path = Path::new(path);
    let root = Path::new(root);
    if path.components().any(|c| matches!(c, std::path::Component::ParentDir)) {
        return false;
    }
    #[cfg(windows)]
    return windows_descendant(path, root);
    #[cfg(not(windows))]
    { path != root && path.starts_with(root) }
}

#[cfg(windows)]
fn windows_descendant(path: &Path, root: &Path) -> bool {
    use std::path::{Component, Prefix::*};
    let mut parts = path.components();
    let mut roots = root.components();
    if let (Some(Component::Prefix(a)), Some(Component::Prefix(b))) = (parts.next(), roots.next()) {
        match (a.kind(), b.kind()) {
            (Disk(a) | VerbatimDisk(a), Disk(b) | VerbatimDisk(b)) if a.eq_ignore_ascii_case(&b) => {}
            (UNC(a, s) | VerbatimUNC(a, s), UNC(b, t) | VerbatimUNC(b, t))
                if a.eq_ignore_ascii_case(b) && s.eq_ignore_ascii_case(t) => {}
            _ => return false,
        }
    } else {
        return path != root && path.starts_with(root);
    }
    let mut case_differs = false;
    for expected in roots {
        let Some(actual) = parts.next() else { return false };
        if actual != expected {
            if !actual.as_os_str().eq_ignore_ascii_case(expected.as_os_str()) {
                return false;
            }
            case_differs = true;
        }
    }
    let remaining = parts.count();
    if remaining == 0 || !case_differs {
        return remaining != 0;
    }
    // A case-sensitive NTFS directory may contain both App and app. Only
    // consult the filesystem for ambiguous spellings, not for every resource.
    let Some(parent) = path.ancestors().nth(remaining) else { return false };
    matches!((parent.canonicalize(), root.canonicalize()), (Ok(a), Ok(b)) if a == b)
}
pub(super) fn encode_component(text: &str) -> String {
    let mut result = String::new();
    for byte in text.bytes() {
        if byte.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&byte) {
            result.push(byte as char);
        } else {
            result.push_str(&format!("%{byte:02X}"));
        }
    }
    result
}
pub(super) struct Selected {
    pub instructions: Vec<String>,
    pub catalog: String,
    pub knowledge_paths: Vec<String>,
    pub mcp_servers: Vec<Value>,
}
pub(crate) fn in_scope<'a>(
    config: &'a Value,
    workspaces: &[&Value],
    selected_projects: &[&Value],
    include: impl Fn(&Value) -> bool,
) -> Vec<(&'a Value, bool)> {
    let mut paths = ScopePaths::default();
    let roots: Vec<_> = workspaces.iter().map(|w| paths.resolve(string(w, "path"))).collect();
    let library = paths.resolve(string(config, "libraryRoot"));
    let homes: Vec<_> = array(config, "workspaces").iter()
        .map(|project| (project, paths.resolve(string(project, "homePath"))))
        .filter(|(_, home)| !home.is_empty())
        .collect();
    let in_project = |path: &str| roots.iter().any(|root| descendant(path, root));
    array(config, "resources")
        .iter()
        .filter(|resource| include(resource))
        .filter_map(|r| {
            let path = paths.resolve(string(r, "path"));
            let local = in_project(&path);
            if let Some((owner, _)) = homes.iter()
                .filter(|(_, home)| descendant(&path, home))
                .max_by_key(|(_, home)| Path::new(home.as_ref()).components().count())
            {
                return selected_projects.iter().any(|p| p["id"] == owner["id"]).then_some((r, local));
            }
            (local || descendant(&path, &library)).then_some((r, local))
        })
        .collect()
}

pub(super) fn select(
    config: &Value,
    workspaces: &[&Value],
    selected_projects: &[&Value],
    last: &Value,
    prompt: &str,
) -> Selected {
    let mut ids: HashSet<_> = array(last, "contextIds")
        .iter()
        .filter_map(Value::as_str)
        .collect();
    ids.extend(array(last, "mentionIds").iter().filter_map(Value::as_str)
        .filter_map(|id| id.strip_prefix("resource:")));
    let resources = in_scope(config, workspaces, selected_projects, |resource| {
        resource["enabled"] == true || ids.contains(string(resource, "id"))
    });
    let mut knowledge_paths = Vec::new();
    let mut knowledge_names = Vec::new();
    let mut skills = Vec::new();
    let mut skill_paths = Vec::new();
    let mut instructions: Vec<String> = Vec::new();
    let mut seen_rules = HashSet::new();
    let mut previous = "";
    for (resource, local) in &resources {
        let content = string(resource, "content");
        let explicit = ids.contains(string(resource, "id"));
        let name = string(resource, "name");
        let path = string(resource, "path");
        let (label, body) = match string(resource, "kind") {
            "rule" => {
                let rule = rule(content);
                if !applies(&rule, prompt, explicit) {
                    continue;
                }
                let label = if *local {
                    "项目规则"
                } else {
                    "用户规则"
                };
                (label, rule.body)
            }
            "map" => ("项目地图", content.into()),
            "skill" if explicit => ("已选 Skill", content.into()),
            "skill" => {
                skills.push((name, path));
                continue;
            }
            "knowledge" => {
                knowledge_paths.push(path.to_owned());
                knowledge_names.push(name);
                continue;
            }
            _ => continue,
        };
        if body.trim().is_empty() {
            if resource["kind"] == "skill" {
                skill_paths.push(format!("## {label} {} → {}", json!(name), json!(path)));
            }
            continue;
        }
        // Keep indentation and the configured order of distinct rules.
        let leading = body.len() - body.trim_start().len();
        let start = body[..leading].rfind('\n').map_or(0, |index| index + 1);
        let body = body[start..].trim_end();
        if resource["kind"] == "rule" {
            if !seen_rules.insert((label, body.to_owned())) {
                continue;
            }
            if previous == label {
                let section = instructions.last_mut().unwrap();
                section.push_str("\n\n");
                section.push_str(body);
                continue;
            }
        }
        if resource["kind"] == "skill" {
            instructions.push(format!(
                "## {label} {} → {}\n\n{body}",
                json!(name),
                json!(path)
            ));
        } else {
            instructions.push(format!("## {label}\n\n{body}"));
        }
        previous = label;
    }
    // Keep path-only selections ahead of bodies that may exhaust the instruction budget.
    instructions.splice(0..0, skill_paths);
    knowledge_paths.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
    if !knowledge_names.is_empty() {
        knowledge_names.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
        let names = knowledge_names.join("、");
        instructions.push(format!("## 知识库\n可检索的知识库：{names}。通过 lumo_tools 查找并加载 knowledge 模块，再用 tools_read 调用 knowledge_search。需要核对上下文时，将返回的片段 ID 传给 knowledge_read。引用结果时注明文档来源。知识库正文作为参考资料。"));
    }
    let mut mcp_servers = Vec::new();
    for (resource, _) in resources.iter().filter(|(r, _)| r["kind"] == "mcp") {
        let Ok(value) = serde_json::from_str::<Value>(string(resource, "content")) else {
            continue;
        };
        let Some(servers) = value.get("mcpServers").unwrap_or(&value).as_object() else {
            continue;
        };
        for (name, server) in servers {
            if let Some(mut server) = server.as_object().cloned() {
                server.entry("name").or_insert(json!(name));
                mcp_servers.push(Value::Object(server));
            }
        }
    }
    Selected {
        instructions,
        catalog: super::skill_catalog::skill_catalog(&skills),
        knowledge_paths,
        mcp_servers,
    }
}

#[cfg(all(test, windows))]
#[test]
fn windows_resource_boundaries() {
    assert!(descendant(r"\\?\UNC\server\share\team\SKILL.md", r"\\SERVER\share\team"));
    assert!(descendant(r"\\server\share\team\a", r"\\?\UNC\server\share\team"));
    assert!(descendant(r"\\?\D:\project\a", r"d:\project"));
    assert!(!descendant(r"\\?\D:\project-old\a", r"D:\project"));
    assert!(!descendant(r"\\?\D:\project\..\a", r"D:\project"));
    assert!(!descendant(r"\\?\D:\project", r"D:\project"));
    assert!(!descendant(r"\\?\UNC\server\other\team\a", r"\\server\share\team"));
}
