use serde_json::{json, Value};
pub fn default_workflow() -> Value {
    json!({"states":[{"id":"draft","label":"草稿"},{"id":"ready","label":"待开发"},{"id":"developing","label":"开发中"},{"id":"testing","label":"测试中"},{"id":"done","label":"已完成","terminal":true}],"transitions":[{"from":"draft","to":"ready"},{"from":"ready","to":"draft"},{"from":"ready","to":"developing"},{"from":"developing","to":"ready"},{"from":"developing","to":"testing"},{"from":"testing","to":"developing"},{"from":"testing","to":"done"},{"from":"done","to":"developing"}]})
}
pub fn workflow(doc: &Value) -> Value {
    if doc["workflow"].is_object() {
        doc["workflow"].clone()
    } else {
        default_workflow()
    }
}
pub fn validate(v: &Value, current: &str) -> Result<(), String> {
    let states = v["states"]
        .as_array()
        .filter(|s| s.len() >= 2 && s.len() <= 20)
        .ok_or("流程需要 2–20 个状态")?;
    let mut ids = std::collections::HashSet::new();
    for state in states {
        let id = state["id"]
            .as_str()
            .filter(|v| {
                !v.is_empty()
                    && v.len() <= 40
                    && v.bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
            })
            .ok_or("状态标识只能包含字母、数字、下划线和连字符")?;
        if state.get("terminal").is_some_and(|v| !v.is_boolean()) {
            return Err("完成状态必须为布尔值".into());
        }
        if !ids.insert(id) {
            return Err("状态标识不能重复".into());
        }
        if !state["label"]
            .as_str()
            .is_some_and(|v| !v.trim().is_empty() && v.chars().count() <= 30)
        {
            return Err("状态名称需要 1–30 字".into());
        }
    }
    if !ids.contains(current) {
        return Err("不能删除需求当前所在状态，请先完成状态流转".into());
    }
    let edges = v["transitions"]
        .as_array()
        .filter(|e| !e.is_empty() && e.len() <= 100)
        .ok_or("流程需要 1–100 条流转关系")?;
    let mut seen = std::collections::HashSet::new();
    for edge in edges {
        let from = edge["from"].as_str().unwrap_or("");
        let to = edge["to"].as_str().unwrap_or("");
        if from == to || !ids.contains(from) || !ids.contains(to) || !seen.insert((from, to)) {
            return Err("流转关系包含重复、自身或不存在的状态".into());
        }
    }
    Ok(())
}
pub fn edit(doc: &mut Value, args: &Value) -> Result<(), String> {
    if let Some(workflow) = args.get("workflow") {
        validate(workflow, doc["status"].as_str().unwrap_or("draft"))?;
        doc["workflow"] = workflow.clone();
    }
    for key in ["plannedStart", "plannedEnd"] {
        if let Some(v) = args.get(key) {
            if !v.is_null() && !v.as_i64().is_some_and(|x| (0..=4102444800000).contains(&x)) {
                return Err("计划日期无效".into());
            }
            doc[key] = v.clone();
        }
    }
    if let (Some(start), Some(end)) = (doc["plannedStart"].as_i64(), doc["plannedEnd"].as_i64()) {
        if end < start {
            return Err("计划结束日期不能早于开始日期".into());
        }
    }
    for key in ["tags", "assigneeIds"] {
        if let Some(v) = args.get(key) {
            let items = v
                .as_array()
                .filter(|v| v.len() <= 30)
                .ok_or("分组或处理人列表最多 30 项")?;
            if items.iter().any(|v| {
                !v.as_str()
                    .is_some_and(|s| !s.trim().is_empty() && s.chars().count() <= 80)
            }) {
                return Err("分组或处理人值无效".into());
            }
            let mut unique = Vec::new();
            for item in items {
                if !unique.contains(item) {
                    unique.push(item.clone());
                }
            }
            doc[key] = json!(unique);
        }
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn workflow_branches_rework_and_dates() {
        let mut d = json!({"status":"draft"});
        assert!(edit(&mut d, &json!({"plannedStart":200,"plannedEnd":100})).is_err());
        let mut flow = default_workflow();
        flow["states"]
            .as_array_mut()
            .unwrap()
            .push(json!({"id":"review","label":"待评审"}));
        flow["transitions"]
            .as_array_mut()
            .unwrap()
            .push(json!({"from":"draft","to":"review"}));
        assert!(validate(&flow, "draft").is_ok());
        flow["transitions"]
            .as_array_mut()
            .unwrap()
            .push(json!({"from":"draft","to":"review"}));
        assert!(validate(&flow, "draft").is_err());
        assert!(validate(&default_workflow(), "missing").is_err());
        let mut custom = default_workflow();
        custom["states"][4]["terminal"] = json!(false);
        assert!(validate(&custom, "draft").is_ok());
        custom["states"][4]["terminal"] = json!("false");
        assert!(validate(&custom, "draft").is_err());
    }
}
