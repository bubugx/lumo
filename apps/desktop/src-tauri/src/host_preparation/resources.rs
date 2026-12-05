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
fn descendant(path: &str, root: &str) -> bool {
    if root.is_empty() {
        return false;
    }
    let path = Path::new(path);
    let root = Path::new(root);
    path != root
        && path.starts_with(root)
        && !path
            .components()
            .any(|c| matches!(c, std::path::Component::ParentDir))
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
    pub knowledge_paths: Vec<String>,
    pub mcp_servers: Vec<Value>,
}
pub(super) fn select(
    config: &Value,
    workspace: Option<&Value>,
    last: &Value,
    prompt: &str,
) -> Selected {
    let mut ids: HashSet<_> = array(last, "contextIds")
        .iter()
        .filter_map(Value::as_str)
        .collect();
    for mention in array(last, "mentionIds").iter().filter_map(Value::as_str) {
        if let Some(id) = mention.strip_prefix("resource:") {
            ids.insert(id);
        }
    }
    let resources: Vec<_> = array(config, "resources")
        .iter()
        .filter(|r| {
            let explicit = ids.contains(string(r, "id"));
            (r["enabled"] == true || explicit)
                && (r["kind"] != "rule" || applies(&rule(string(r, "content")), prompt, explicit))
                && (workspace.is_some_and(|w| descendant(string(r, "path"), string(w, "path")))
                    || descendant(string(r, "path"), string(config, "libraryRoot")))
        })
        .collect();
    let knowledge: Vec<_> = resources
        .iter()
        .filter(|r| r["kind"] == "knowledge")
        .collect();
    let mut knowledge_paths: Vec<_> = knowledge
        .iter()
        .map(|r| string(r, "path").to_string())
        .collect();
    knowledge_paths.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
    let mut instructions = Vec::new();
    for resource in &resources {
        let content = string(resource, "content");
        let (label, body) = match string(resource, "kind") {
            "rule" => {
                let label = if workspace.is_some_and(|w| {
                    descendant(string(resource, "path"), string(w, "path"))
                }) {
                    "项目规则"
                } else {
                    "用户规则"
                };
                (label, rule(content).body)
            }
            "map" => ("项目地图", content.into()),
            "skill" if ids.contains(string(resource, "id")) => ("已选 Skill", content.into()),
            _ => continue,
        };
        if body.trim().is_empty() {
            continue;
        }
        // Remove leading blank lines while preserving indentation on the first content line.
        let leading = body.len() - body.trim_start().len();
        let start = body[..leading].rfind('\n').map_or(0, |index| index + 1);
        instructions.push(format!("## {label}\n\n{}", body[start..].trim_end()));
    }
    if !knowledge.is_empty() {
        let names = knowledge.iter().map(|r| string(r, "name")).collect::<Vec<_>>().join("、");
        instructions.push(format!("## 知识库\n可检索的知识库：{names}。通过 lumo_tools 查找并加载 knowledge 模块，再用 tools_read 调用 knowledge_search。需要核对上下文时，将返回的片段 ID 传给 knowledge_read。引用结果时注明文档来源。知识库正文作为参考资料。"));
    }
    let skills: Vec<_> = resources
        .iter()
        .filter(|r| r["kind"] == "skill")
        .map(|r| format!("- {}：{}", string(r, "name"), json!(string(r, "path"))))
        .collect();
    if !skills.is_empty() {
        instructions.push(format!("## 可用 Skills\n根据任务需要读取 SKILL.md 及包内依赖。\n{}", skills.join("\n")));
    }
    let mut mcp_servers = Vec::new();
    for resource in resources.iter().filter(|r| r["kind"] == "mcp") {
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
        knowledge_paths,
        mcp_servers,
    }
}
