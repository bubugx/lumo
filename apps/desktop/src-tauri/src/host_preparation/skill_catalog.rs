use serde_json::json;
use std::collections::{HashMap, HashSet};

pub(super) fn skill_catalog(skills: &[(&str, &str)]) -> String {
    if skills.is_empty() {
        return String::new();
    }
    let mut groups: HashMap<String, HashMap<&str, &str>> = HashMap::new();
    let mut lines = HashSet::new();
    let entry = |name: &str, path: &str| format!("- {} → {}", json!(name), json!(path));
    for &(name, path) in skills {
        // Match the renderer even when the incoming path uses another OS's separators.
        let sep = if path.ends_with("\\SKILL.md") {
            '\\'
        } else {
            '/'
        };
        let root = path.strip_suffix(&format!("{sep}{name}{sep}SKILL.md"));
        if let Some(root) = root
            .filter(|_| !name.is_empty() && !name.contains(['/', '\\']) && !path.contains("<名称>"))
        {
            let template = format!("{root}{sep}<名称>{sep}SKILL.md");
            groups.entry(template).or_default().insert(name, path);
        } else {
            lines.insert(entry(name, path));
        }
    }
    for (template, group) in groups {
        let mut names: Vec<_> = group.keys().copied().collect();
        names.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
        lines.insert(if names.len() == 1 {
            entry(names[0], group[names[0]])
        } else {
            format!("- {} 名称列表 {}", json!(template), json!(names))
        });
    }
    let mut lines: Vec<_> = lines.into_iter().collect();
    lines.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
    format!(
        "## 可用 Skills\n根据任务需要读取 SKILL.md 及包内依赖。\n{}",
        lines.join("\n")
    )
}
