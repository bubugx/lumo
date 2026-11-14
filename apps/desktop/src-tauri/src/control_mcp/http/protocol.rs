use super::*;
const VERSIONS: [&str; 3] = ["2025-11-25", "2025-06-18", "2025-03-26"];
pub(super) fn failure(id: Value, code: i64, message: &str) -> Value {
    json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":message}})
}
pub(super) fn handle(
    s: &Server,
    context: &auth::Context,
    request: Value,
    version: Option<&str>,
) -> Response {
    let id = request.get("id").cloned().unwrap_or(Value::Null);
    if !request.is_object()
        || request["jsonrpc"] != "2.0"
        || !request["method"].is_string()
        || (!id.is_null() && !id.is_string() && !id.is_i64())
    {
        return json(failure(
            Value::Null,
            -32600,
            "JSON-RPC 请求格式无效；不支持批处理",
        ));
    }
    let method = request["method"].as_str().unwrap();
    if method != "initialize" && version.is_some_and(|v| !VERSIONS.contains(&v)) {
        return error(
            StatusCode::BAD_REQUEST,
            "invalid_request",
            "不支持此 MCP 协议版本",
        );
    }
    if id.is_null() {
        return match method {
            "notifications/initialized" | "notifications/cancelled" => {
                StatusCode::ACCEPTED.into_response()
            }
            _ => json(failure(Value::Null, -32600, "此方法需要请求标识")),
        };
    }
    let result = match method {
        "initialize" => {
            if !request["params"].is_object()
                || !request["params"]["protocolVersion"].is_string()
                || !request["params"]["capabilities"].is_object()
                || !request["params"]["clientInfo"].is_object()
            {
                return json(failure(id, -32602, "初始化参数无效"));
            }
            let proposed = request["params"]["protocolVersion"].as_str().unwrap();
            json!({"protocolVersion":if VERSIONS.contains(&proposed){proposed}else{VERSIONS[0]},"capabilities":{"tools":{}},"serverInfo":{"name":"lumo","version":env!("CARGO_PKG_VERSION")},"instructions":"仅可访问本机用户批准的项目和权限。任务与结果必须通过宿主回执确认。"})
        }
        "ping" => json!({}),
        "tools/list" => {
            if request["params"].get("cursor").is_some() {
                return json(failure(id, -32602, "工具列表不使用分页游标"));
            }
            json!({"tools":s.tools.list(context)})
        }
        "tools/call" => {
            let Some(name) = request["params"]["name"]
                .as_str()
                .filter(|n| n.len() <= 128)
            else {
                return json(failure(id, -32602, "工具名称无效"));
            };
            let arguments = request["params"]
                .get("arguments")
                .cloned()
                .unwrap_or(json!({}));
            if !arguments.is_object() {
                return json(failure(id, -32602, "工具参数必须为对象"));
            }
            match s.tools.call(context, name, arguments) {
                Ok(value) => {
                    json!({"content":[{"type":"text","text":value.to_string()}],"structuredContent":value,"isError":false})
                }
                Err(message) => json!({"content":[{"type":"text","text":message}],"isError":true}),
            }
        }
        _ => return json(failure(id, -32601, "不支持此方法")),
    };
    let response = json!({"jsonrpc":"2.0","id":id,"result":result});
    if response.to_string().len() > RESPONSE_LIMIT {
        return json(failure(id, -32603, "工具结果过大，请缩小查询范围"));
    }
    json(response)
}
