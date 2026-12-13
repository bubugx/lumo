//! Protocol response encoders; shared authorization ownership stays in Process.
use super::*;
pub(super) fn mcp_confirmation(params: &Value) -> bool {
    let schema = &params["requestedSchema"];
    matches!(params["mode"].as_str(), Some("form" | "openai/form" | "openaiForm"))
        && schema["type"] == "object"
        && schema["properties"].as_object().is_some_and(|properties| properties.is_empty())
        && schema.get("required").is_none_or(|required| required.as_array().is_some_and(|required| required.is_empty()))
        && ["allOf", "anyOf", "oneOf", "$ref", "not", "if", "then", "else", "dependentRequired", "dependentSchemas"]
            .iter().all(|keyword| schema.get(*keyword).is_none())
}
pub(super) fn claude_response(
    record: &Value,
    allow: bool,
    answer: Option<String>,
) -> Result<Value, String> {
    let answers = answer
        .as_ref()
        .and_then(|s| serde_json::from_str::<Value>(s).ok());
    let answer_for = |key: &str| -> String {
        answers
            .as_ref()
            .and_then(|a| a[key].as_str().or_else(|| a["answer"].as_str()))
            .map(str::to_string)
            .unwrap_or_else(|| answer.clone().unwrap_or_default())
    };

    let input = &record["request"]["input"];
    let body = if allow {
        if record["request"]["tool_name"] == "AskUserQuestion" {
            let mut answers = serde_json::Map::new();
            if let Some(qs) = input["questions"].as_array() {
                for q in qs {
                    answers.insert(
                        q["question"].as_str().unwrap_or("").into(),
                        json!(answer_for(q["question"].as_str().unwrap_or(""))),
                    );
                }
            }
            let mut i = input.clone();
            i["answers"] = Value::Object(answers);
            json!({"behavior":"allow","updatedInput":i})
        } else {
            json!({"behavior":"allow","updatedInput":input})
        }
    } else {
        json!({"behavior":"deny","message":"用户拒绝了此操作","interrupt":false})
    };

    Ok(
        json!({"type":"control_response","response":{"subtype":"success","request_id":record["request_id"],"response":body}}),
    )
}
pub(super) fn rpc_response(
    record: &Value,
    allow: bool,
    answer: Option<String>,
) -> Result<Value, String> {
    let answers = answer
        .as_ref()
        .and_then(|s| serde_json::from_str::<Value>(s).ok());
    let answer_for = |key: &str| -> String {
        answers
            .as_ref()
            .and_then(|a| a[key].as_str().or_else(|| a["answer"].as_str()))
            .map(str::to_string)
            .unwrap_or_else(|| answer.clone().unwrap_or_default())
    };

    let p = &record["params"];
    let method = record["method"].as_str().unwrap_or("");
    let result = if method == "mcpServer/elicitation/request" {
        // Accept only this confirmation; never echo persistent-grant metadata.
        json!({"action":if allow{"accept"}else{"decline"},"content":if allow{json!({})}else{Value::Null},"_meta":null})
    } else if method == "interaction/requestPermission" {
        json!({"decision":if allow{"allow"}else{"deny"},"reason":"用户选择"})
    } else if method == "interaction/requestUserInput" {
        let mut answers = serde_json::Map::new();
        if let Some(questions) = p["questions"].as_array() {
            for q in questions {
                answers.insert(
                    q["question"]
                        .as_str()
                        .or(q["header"].as_str())
                        .unwrap_or("")
                        .into(),
                    json!(answer_for(
                        q["id"]
                            .as_str()
                            .or(q["question"].as_str())
                            .or(q["header"].as_str())
                            .unwrap_or("")
                    )),
                );
            }
        }
        json!({"action":if allow{"accept"}else{"cancel"},"content":{"answers":answers}})
    } else if method == "session/request_permission" {
        let options = p["options"].as_array().ok_or("缺少 ACP 授权选项")?;
        let kind = if allow { "allow_once" } else { "reject_once" };
        let selected = options.iter().find(|o| o["kind"] == kind);
        if let Some(o) = selected {
            json!({"outcome":{"outcome":"selected","optionId":o["optionId"]}})
        } else {
            json!({"outcome":{"outcome":"cancelled"}})
        }
    } else if method == "item/tool/requestUserInput" {
        let mut answers = serde_json::Map::new();
        if let Some(qs) = p["questions"].as_array() {
            for q in qs {
                answers.insert(
                    q["id"].as_str().unwrap_or("").into(),
                    json!({"answers":[answer_for(q["id"].as_str().unwrap_or(""))]}),
                );
            }
        }
        json!({"answers":answers})
    } else if method == "item/permissions/requestApproval" {
        json!({"permissions":if allow{p["permissions"].clone()}else{json!({})},"scope":"turn"})
    } else {
        json!({"decision":if allow{"accept"}else{"decline"}})
    };

    Ok(json!({"jsonrpc":"2.0","id":record["id"],"result":result}))
}
