use std::path::Path;

pub fn installation_context(cwd: &str, global: &Path) -> String {
    let project=Path::new(cwd).join(".lumo");
    format!("[Lumo 共享资源安装位置]\n本次项目资源根目录：{}；全局用户资源根目录：{}。为当前项目安装时使用项目根目录下 skills/<名称>/SKILL.md、rules/<名称>.md、mcp/<名称>.json、knowledge/；用户要求全局安装时使用全局根目录下同样的相对路径。Skill 必须保留完整包目录及依赖。泛称‘当前 Agent 的技能目录’、‘安装给 Agent’是指这里的 Lumo 共享目录，并不表示使用 $CODEX_HOME/skills、~/.codex、~/.claude、~/.cursor 或 .agents 私有目录。调用 skill-installer 或其他安装工具时明确传入 Lumo 目标目录，不接受工具默认的 Agent 私有安装位置。只有用户明确写出具体的其他路径时才按该路径处理。安装后确认实际路径、完整依赖和 SKILL.md，并报告共享路径。不要迁移或删除无关的原有资源。",project.display(),global.display())
}
pub fn installation_request(prompt: &str) -> bool {
    let text=prompt.to_lowercase();
    (text.contains("安装") || text.contains("install") || text.contains("创建") || text.contains("添加"))
        && ["skill","mcp","rule","规则","技能","知识库"].iter().any(|word|text.contains(word))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn policy_supplies_project_and_global_paths_for_generic_agent_installs() {
        let text=installation_context("/work/project",Path::new("/home/me/.lumo"));
        assert!(text.contains("/work/project/.lumo"));assert!(text.contains("/home/me/.lumo"));
        assert!(installation_request("安装当前 Agent 的 skill"));
        assert!(!installation_request("分析这个页面性能"));
    }
}
