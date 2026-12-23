use super::{json, valid_effort, Agent, Command, Duration, Value};
use std::{collections::HashMap, process::Stdio};

pub(in crate::engine) async fn enrich(items: &mut [Value], agent: &Agent, cwd: &str, path: &str) {
    if items.is_empty()
        || items.iter().any(|model| {
            model["supportedReasoningEfforts"]
                .as_array()
                .is_some_and(|efforts| !efforts.is_empty())
        })
    {
        return;
    }
    let mut command = Command::new(&agent.command);
    command
        .args(agent.args.iter().filter(|arg| arg.as_str() != "acp"))
        .args(["models", "--verbose"])
        .current_dir(cwd)
        .env("PATH", path)
        .envs(&agent.env)
        .env("NO_COLOR", "1")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let Ok(output) = crate::cli_process::output(&mut command, Duration::from_secs(5)).await else {
        return;
    };
    if !output.status.success() {
        return;
    }
    let listing = String::from_utf8_lossy(&output.stdout);
    let variants = parse(&listing);
    for model in items {
        if model["supportedReasoningEfforts"]
            .as_array()
            .is_some_and(|efforts| !efforts.is_empty())
        {
            continue;
        }
        let Some(levels) = model["id"].as_str().and_then(|id| variants.get(id)) else {
            continue;
        };
        model["supportedReasoningEfforts"] = json!(levels
            .iter()
            .map(|level| { json!({"reasoningEffort":level}) })
            .collect::<Vec<_>>());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_only_open_code_variants_for_each_model() {
        let listing = "provider/plain\n{}\nprovider/deep\n{\n  \"variants\": { \"high\": {}, \"default\": {}, \"extra.high\": {} }\n}\n";
        let variants = parse(listing);
        assert!(!variants.contains_key("provider/plain"));
        let levels = &variants["provider/deep"];
        assert!(levels.iter().any(|level| level == "high"));
        assert!(levels.iter().any(|level| level == "extra.high"));
        assert_eq!(levels.len(), 2);
    }
}

fn parse(listing: &str) -> HashMap<&str, Vec<String>> {
    let mut models = HashMap::new();
    let mut lines = listing.lines().peekable();
    while let Some(id) = lines.next().map(str::trim) {
        if !id.contains('/')
            || id.contains(char::is_whitespace)
            || !lines.peek().is_some_and(|line| line.starts_with('{'))
        {
            continue;
        }
        let mut object = String::new();
        for line in lines.by_ref() {
            object.push_str(line);
            object.push('\n');
            if matches!(line.trim_end(), "}" | "{}") {
                break;
            }
        }
        let Ok(metadata) = serde_json::from_str::<Value>(&object) else {
            continue;
        };
        if let Some(variants) = metadata["variants"].as_object() {
            models.insert(
                id,
                variants
                    .keys()
                    .filter(|id| valid_effort(id) && *id != "default")
                    .take(32)
                    .cloned()
                    .collect(),
            );
        }
    }
    models
}
