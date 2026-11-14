//! Model selection is an adapter policy, separate from RPC transport and execution.
//! A catalog recommendation is never proof of account entitlement. Explicit model
//! and provider selections remain authoritative; unknown accounts keep CLI behavior.
use serde_json::Value;
pub fn codex_default_model(
    models: &[Value],
    config: &Value,
    account: &Value,
) -> (Option<String>, &'static str) {
    let provider = config["config"]["model_provider"]
        .as_str()
        .unwrap_or("openai");
    // Catalog isDefault is a recommendation, not an account entitlement check.
    // Only adapt a known free ChatGPT account, and only to a returned catalog entry.
    if provider == "openai"
        && account["account"]["type"] == "chatgpt"
        && account["account"]["planType"] == "free"
    {
        if let Some(model) = models.iter().find(|m| m["model"] == "gpt-6-luna") {
            return (model["model"].as_str().map(str::to_owned), "免费账号适配");
        }
    }
    if let Some(model) = config["config"]["model"].as_str().filter(|m| !m.is_empty()) {
        return (Some(model.into()), "CLI 配置");
    }
    (
        models
            .iter()
            .find(|m| m["isDefault"] == true)
            .and_then(|m| m["model"].as_str())
            .map(str::to_owned),
        "CLI 推荐",
    )
}
