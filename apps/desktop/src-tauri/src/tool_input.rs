use serde_json::Value;

pub(crate) fn validate_input(schema: &Value, input: &Value, depth: usize) -> Result<(), String> {
    if depth > 24 || input.to_string().len() > 1024 * 1024 {
        return Err("工具输入过大或嵌套过深".into());
    }
    let valid = match schema["type"].as_str() {
        Some("object") => input.is_object(),
        Some("array") => input.is_array(),
        Some("string") => input.is_string(),
        Some("number") => input.is_number(),
        Some("integer") => input.is_i64() || input.is_u64(),
        Some("boolean") => input.is_boolean(),
        Some("null") => input.is_null(),
        None => true,
        _ => false,
    };
    if !valid
        || schema["enum"]
            .as_array()
            .is_some_and(|vs| !vs.contains(input))
    {
        return Err("工具输入类型或枚举值无效".into());
    }
    if let Some(object) = input.as_object() {
        for key in schema["required"].as_array().into_iter().flatten() {
            if !key.as_str().is_some_and(|k| object.contains_key(k)) {
                return Err(format!(
                    "工具输入缺少必填字段 {}",
                    key.as_str().unwrap_or("?")
                ));
            }
        }
        for (key, value) in object {
            if let Some(property) = schema["properties"].get(key) {
                validate_input(property, value, depth + 1)
                    .map_err(|e| format!("字段 {key}：{e}"))?;
            } else if schema["additionalProperties"] == false {
                return Err(format!("工具输入包含未知字段 {key}"));
            }
        }
    }
    if let Some(items) = input.as_array() {
        if schema["maxItems"]
            .as_u64()
            .is_some_and(|m| items.len() as u64 > m)
            || schema["minItems"]
                .as_u64()
                .is_some_and(|m| (items.len() as u64) < m)
        {
            return Err(format!(
                "工具输入数组长度无效：当前 {} 项，允许 {} 至 {} 项；请拆成多次调用",
                items.len(),
                schema["minItems"]
                    .as_u64()
                    .map(|n| n.to_string())
                    .unwrap_or_else(|| "0".into()),
                schema["maxItems"]
                    .as_u64()
                    .map(|n| n.to_string())
                    .unwrap_or_else(|| "不限".into())
            ));
        }
        for (index, item) in items.iter().enumerate() {
            if schema["items"].is_object() {
                validate_input(&schema["items"], item, depth + 1)
                    .map_err(|e| format!("数组第 {} 项：{e}", index + 1))?;
            }
        }
    }
    if input.as_str().is_some_and(|v| {
        schema["minLength"]
            .as_u64()
            .is_some_and(|m| (v.chars().count() as u64) < m)
            || schema["maxLength"]
                .as_u64()
                .is_some_and(|m| v.chars().count() as u64 > m)
    }) {
        return Err("工具输入字符串过长".into());
    }
    if input.as_f64().is_some_and(|v| {
        schema["minimum"].as_f64().is_some_and(|m| v < m)
            || schema["maximum"].as_f64().is_some_and(|m| v > m)
    }) {
        return Err(format!(
            "工具输入数值超出范围：允许 {} 至 {}",
            schema["minimum"]
                .as_f64()
                .map(|n| n.to_string())
                .unwrap_or_else(|| "无下限".into()),
            schema["maximum"]
                .as_f64()
                .map(|n| n.to_string())
                .unwrap_or_else(|| "无上限".into())
        ));
    }
    Ok(())
}
