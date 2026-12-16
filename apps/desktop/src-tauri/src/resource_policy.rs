use std::{path::Path, sync::LazyLock};

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct Policy {
    defaults: String,
    action_pattern: String,
    kind_pattern: String,
}
static POLICY: LazyLock<Policy> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../resources/shared-resources.json"))
        .expect("embedded shared resource policy")
});

pub fn defaults() -> &'static str {
    &POLICY.defaults
}

pub fn installation_context(cwd: &str, global: &Path) -> String {
    let project = Path::new(cwd).join(".lumo");
    format!("[Lumo 共享资源安装位置]\n项目根目录 {}，用户要求全局安装时使用 {}，两者都按共享资源相对路径存放。安装给当前 Agent 也指 Lumo 共享目录，调用安装工具时显式传入目标，除非用户指定其他路径。先检查已有资源和同名冲突，完整保留包内脚本、模板、素材和依赖。CLI 需要私有发现路径时通过兼容引用指向共享包。只处理本次涉及的资源，验证并报告实际保存位置。", project.display(), global.display())
}
pub fn installation_request(prompt: &str) -> bool {
    static ACTION: LazyLock<regex::Regex> = LazyLock::new(|| {
        regex::Regex::new(&POLICY.action_pattern).expect("embedded resource action pattern")
    });
    static KIND: LazyLock<regex::Regex> = LazyLock::new(|| {
        regex::Regex::new(&POLICY.kind_pattern).expect("embedded resource kind pattern")
    });
    let text = prompt.to_lowercase();
    ACTION.is_match(&text) && KIND.is_match(&text)
}

pub fn installation_guidance(message: &serde_json::Value) -> bool {
    message["blocks"].as_array().is_some_and(|blocks| {
        blocks.iter().any(|b| {
            b["type"] == "text"
                && !b["textReference"].is_object()
                && b["text"].as_str().is_some_and(installation_request)
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn policy_supplies_project_and_global_paths_for_generic_agent_installs() {
        let text = installation_context("/work/project", Path::new("/home/me/.lumo"));
        assert!(text.contains("/work/project/.lumo"));
        assert!(text.contains("/home/me/.lumo"));
        assert!(installation_request("安装当前 Agent 的 skill"));
        assert!(installation_request("更新这个 MCP 配置"));
        assert!(installation_request("Create a new Skill"));
        assert!(installation_request("请ADD这些 rules"));
        assert!(installation_request("Importing skills"));
        assert!(installation_request("Reinstall the Skill globally"));
        assert!(installation_request("Reimport rules"));
        assert!(installation_request("Please finish installation of this Skill"));
        assert!(installation_request("Please complete migration of these MCP servers"));
        assert!(!installation_request("Add a ruler to the canvas"));
        assert!(!installation_request("Add an unskilled character"));
        assert!(!installation_request("Review padding rules"));
        assert!(!installation_request("请解释这条 CSS 规则中的 !important"));
        assert!(!installation_request("Fix an address validation rule"));
        assert!(!installation_request("分析这个页面性能"));
        let mut note = serde_json::json!({"blocks":[{"type":"text","text":"安装 Skill"}]});
        assert!(installation_guidance(&note));
        note["blocks"][0]["textReference"] = serde_json::json!({});
        assert!(!installation_guidance(&note));
    }
}
