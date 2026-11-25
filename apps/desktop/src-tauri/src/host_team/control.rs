//! Accept a complete final scheduling envelope, then run the same authority,
//! graph and acceptance checks for every supported representation.
use serde_json::{json, Value};

pub(super) fn parse(text: &str) -> Result<Value, String> {
    let tagged_xml = ["lumo-team", "lumo-plan", "workflow"]
        .into_iter()
        .filter_map(|tag| text.rfind(&format!("<{tag}>")).map(|at| (at, tag)))
        .max_by_key(|(at, _)| *at);
    let tagged = tagged_xml
        .into_iter()
        .chain(text.rfind("```json").map(|at| (at, "json")))
        .max_by_key(|(at, _)| *at);
    // A workflow field inside a proper envelope is not another envelope.
    let outer = ["lumo-team", "lumo-plan"]
        .into_iter()
        .filter_map(|tag| text.rfind(&format!("<{tag}>")).map(|at| (at, tag)))
        .max_by_key(|(at, _)| *at);
    if let Some((at, tag)) = outer {
        let rest = &text[at + tag.len() + 2..];
        let end = rest
            .find(&format!("</{tag}>"))
            .ok_or("成员没有返回完整协作安排")?;
        // Never revive an old plan when a later draft is unfinished.
        if tagged.is_none_or(|(last, _)| last <= at + tag.len() + 2 + end) {
            let mut value: Value =
                serde_json::from_str(rest[..end].trim()).map_err(|_| "协作安排不是有效 JSON")?;
            if tag == "lumo-plan" {
                normalize_plan(&mut value)?;
            }
            return Ok(value);
        }
    }
    if let Some((at, "workflow")) = tagged {
        let mut value = json!({});
        // Sibling fields can be emitted in any object-key order, including
        // tasks before workflow. Walk only adjacent complete XML siblings so
        // an abandoned earlier draft cannot supply missing fields.
        let mut start = at;
        loop {
            let prefix = text[..start].trim_end();
            let prior = [
                "workflow",
                "requirements",
                "tasks",
                "artifacts",
                "state",
                "reason",
            ]
            .into_iter()
            .find_map(|key| {
                prefix
                    .strip_suffix(&format!("</{key}>"))
                    .and_then(|body| body.rfind(&format!("<{key}>")))
            });
            let Some(prior) = prior else {
                break;
            };
            start = prior;
        }
        let rest = &text[start..];
        for key in [
            "workflow",
            "requirements",
            "tasks",
            "artifacts",
            "state",
            "reason",
        ] {
            let start_tag = format!("<{key}>");
            if let Some(start) = rest.find(&start_tag) {
                let body = &rest[start + start_tag.len()..];
                let end = body
                    .find(&format!("</{key}>"))
                    .ok_or("成员没有返回完整协作安排")?;
                value[key] = serde_json::from_str(body[..end].trim())
                    .map_err(|_| "协作安排不是有效 JSON")?;
            }
        }
        normalize_plan(&mut value)?;
        return Ok(value);
    }
    // Some providers put the final object in a JSON code fence. Only the full
    // scheduling shape qualifies; ordinary JSON/code never authorizes dispatch.
    if let Some((at, "json")) = tagged {
        let body = &text[at + 7..];
        let end = body.find("```").ok_or("成员没有返回完整协作安排")?;
        let mut value: Value =
            serde_json::from_str(body[..end].trim()).map_err(|_| "协作安排不是有效 JSON")?;
        normalize_plan(&mut value)?;
        return Ok(value);
    }
    Err("成员没有返回完整协作安排；请使用一个完整的 <lumo-team> JSON 控制块".into())
}
fn normalize_plan(value: &mut Value) -> Result<(), String> {
    if !value.is_object()
        || !value["workflow"].is_object()
        || !value["requirements"].is_array()
        || !value["tasks"]
            .as_array()
            .is_some_and(|tasks| !tasks.is_empty())
    {
        return Err("规划控制块缺少 workflow、requirements 或可执行 tasks".into());
    }
    if value.get("state").is_none() {
        value["state"] = json!("continue");
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    fn plan() -> Value {
        json!({"workflow":{"kind":"general"},"requirements":[{"id":"r","taskIds":["a"]}],"tasks":[{"id":"a"}]})
    }
    #[test]
    fn accepts_observed_complete_plan_representations_but_never_infers_completion() {
        let p = plan();
        let variants = [
            format!("已安排<lumo-plan>{p}</lumo-plan>"),
            format!("```json\n{p}\n```"),
            format!(
                "<workflow>{}</workflow><requirements>{}</requirements><tasks>{}</tasks>",
                p["workflow"], p["requirements"], p["tasks"]
            ),
        ];
        let reordered = format!(
            "<tasks>{}</tasks><workflow>{}</workflow><requirements>{}</requirements>",
            p["tasks"], p["workflow"], p["requirements"]
        );
        for text in variants.into_iter().chain([reordered]) {
            let v = parse(&text).unwrap();
            assert_eq!(v["state"], "continue");
            assert_eq!(v["tasks"], p["tasks"]);
        }
    }
    #[test]
    fn incomplete_latest_draft_cannot_revive_an_older_plan() {
        for suffix in [
            "<lumo-team>{",
            "<lumo-plan>{",
            "<workflow>{",
            "```json\n{\"workflow\":",
        ] {
            assert!(parse(&format!(
                "<lumo-team>{{\"state\":\"continue\",\"tasks\":[]}}</lumo-team>{suffix}"
            ))
            .is_err());
        }
        assert!(parse("```json\n{\"workflow\":{},\"tasks\":[]}\n```").is_err());
    }
}
