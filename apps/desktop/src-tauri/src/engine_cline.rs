//! Cline ACP exposes only the active provider's catalog. Discover each saved
//! provider separately; keep its identity in the model id for credential routing.
use super::*;
use crate::desktop_agents::cline::{split_model, Catalog};

pub(super) async fn discover(
    agent: Agent,
    cwd: String,
    path: String,
    state_root: Option<String>,
    selected: Option<String>,
    catalog: Catalog,
) -> Result<Vec<Value>, String> {
    let mut items = Vec::new();
    for provider in catalog.providers {
        let mut scoped = agent.clone();
        // This is a public provider id. Credentials are read only when the
        // child starts and never enter the request or the returned catalog.
        scoped.env.insert("CLINE_PROVIDER".into(), provider.clone());
        let model = selected
            .as_deref()
            .and_then(split_model)
            .filter(|(id, _)| *id == provider)
            .map(|(_, model)| model.to_owned());
        let models = super::discover_models_single(
            scoped,
            cwd.clone(),
            path.clone(),
            state_root.clone(),
            model,
        )
        .await
        .map_err(|error| format!("无法读取 Cline {provider} 模型：{error}"))?;
        for mut model in models {
            let Some(id) = model["id"].as_str() else {
                continue;
            };
            let id = format!("cline/{provider}/{id}");
            let name = format!("{provider} · {}", model["name"].as_str().unwrap_or(&id));
            model["isDefault"] =
                json!(model["isDefault"] == true && catalog.default.as_deref() == Some(&provider));
            model["id"] = json!(id);
            model["name"] = json!(name);
            items.push(model);
        }
    }
    Ok(items)
}
