use super::*;
use futures_util::{Stream, StreamExt};
async fn next_event<S, B, E>(
    stream: &mut S,
    buffer: &mut Vec<u8>,
) -> Result<(String, String), String>
where
    S: Stream<Item = Result<B, E>> + Unpin,
    B: AsRef<[u8]>,
{
    loop {
        if let Some((end, size)) = buffer
            .windows(2)
            .position(|s| s == b"\n\n")
            .map(|i| (i, 2))
            .or_else(|| {
                buffer
                    .windows(4)
                    .position(|s| s == b"\r\n\r\n")
                    .map(|i| (i, 4))
            })
        {
            let part = String::from_utf8(buffer[..end].to_vec()).map_err(|_| "MCP 事件编码无效")?;
            buffer.drain(..end + size);
            let kind = part
                .lines()
                .find_map(|s| s.strip_prefix("event:"))
                .unwrap_or("message")
                .trim()
                .to_owned();
            let data = part
                .lines()
                .filter_map(|s| s.strip_prefix("data:"))
                .map(str::trim_start)
                .collect::<Vec<_>>()
                .join("\n");
            if !data.is_empty() {
                return Ok((kind, data));
            }
        } else {
            let bytes = stream
                .next()
                .await
                .ok_or("MCP 事件流已断开")?
                .map_err(|_| "MCP 事件流读取失败")?;
            buffer.extend_from_slice(bytes.as_ref());
            if buffer.len() > 1024 * 1024 {
                return Err("MCP 事件超过 1 MB".into());
            }
        }
    }
}
pub(super) async fn inventory(root: &Path, server: &Value) -> Result<Value, String> {
    tokio::time::timeout(Duration::from_secs(25), run(root, server))
        .await
        .map_err(|_| "MCP 工具读取超时".to_string())?
}
async fn run(root: &Path, server: &Value) -> Result<Value, String> {
    let url = transport_url(server["url"].as_str().ok_or("缺少 MCP 服务地址")?)?;
    let c = client(url.as_str())?;
    let token = stored_token(root, &c, server).await?;
    let access = token.as_ref().and_then(|t| t["access_token"].as_str());
    let mut request = c.get(url.clone()).header("Accept", "text/event-stream");
    if let Some(headers) = server["headers"]
        .as_object()
        .or_else(|| server["http_headers"].as_object())
    {
        for (key, value) in headers {
            request = request.header(key, value.as_str().ok_or("MCP 请求头无效")?);
        }
    }
    if let Some(access) = access {
        request = request.bearer_auth(access);
    }
    let response = request.send().await.map_err(|_| "无法连接 MCP 事件服务")?;
    if !response.status().is_success() {
        return Err(format!(
            "MCP 服务连接失败（{}），请检查地址和授权",
            response.status().as_u16()
        ));
    }
    let mut stream = response.bytes_stream();
    let mut buffer = Vec::new();
    let endpoint = loop {
        let (kind, data) = next_event(&mut stream, &mut buffer).await?;
        if kind == "endpoint" {
            break url.join(&data).map_err(|_| "MCP 消息地址无效")?;
        }
    };
    if endpoint.origin() != url.origin() {
        return Err("MCP 消息地址必须与事件服务同源".into());
    }
    let mut target = server.clone();
    target["url"] = json!(endpoint.as_str());
    let mut tools = Vec::new();
    let mut cursor: Option<String> = None;
    let mut seen = std::collections::HashSet::new();
    for page in 0..33u64 {
        let request = if page == 0 {
            json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"Lumo","version":"0.1.22"}}})
        } else {
            json!({"jsonrpc":"2.0","id":page+1,"method":"tools/list","params":cursor.as_ref().map_or(json!({}),|c|json!({"cursor":c}))})
        };
        if !post(&c, &target, &request, access, None)
            .await?
            .status()
            .is_success()
        {
            return Err("MCP 消息发送失败".into());
        }
        let result = loop {
            let (_, data) = next_event(&mut stream, &mut buffer).await?;
            let Ok(response) = serde_json::from_str::<Value>(&data) else {
                continue;
            };
            if response["id"] == page + 1 {
                if response.get("error").is_some() {
                    return Err("MCP 返回协议错误".into());
                }
                break response["result"].clone();
            }
        };
        if page == 0 {
            let _ = post(
                &c,
                &target,
                &json!({"jsonrpc":"2.0","method":"notifications/initialized"}),
                access,
                None,
            )
            .await?;
            continue;
        }
        tools.extend(
            result["tools"]
                .as_array()
                .ok_or("MCP 未返回工具列表")?
                .iter()
                .map(|tool| json!({"name":tool["name"],"description":tool["description"]})),
        );
        if tools.len() > 5000 {
            return Err("MCP 工具数量超过 5000".into());
        }
        cursor = result["nextCursor"].as_str().map(str::to_owned);
        let Some(next) = &cursor else {
            return Ok(json!({"tools":tools.len(),"toolList":tools}));
        };
        if !seen.insert(next.clone()) {
            return Err("MCP 工具分页游标重复".into());
        }
    }
    Err("MCP 工具分页超过读取上限".into())
}
