//! Conversion between the three common model APIs. Native requests bypass this
//! conversion so vendor-specific fields retain their original meaning.
use serde_json::{json, Value};
use std::collections::HashSet;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Api {
    Chat,
    Responses,
    Messages,
}
impl Api {
    pub fn path(self) -> &'static str {
        match self {
            Self::Chat => "chat/completions",
            Self::Responses => "responses",
            Self::Messages => "messages",
        }
    }
    pub fn label(self) -> &'static str {
        match self {
            Self::Chat => "openai",
            Self::Responses => "responses",
            Self::Messages => "anthropic",
        }
    }
}
#[derive(Clone, Debug)]
pub struct Tool {
    pub name: String,
    pub original: String,
    pub namespace: Option<String>,
    pub custom: bool,
    pub schema: Value,
    pub description: String,
}
fn string(v: &Value) -> String {
    v.as_str()
        .map(str::to_owned)
        .unwrap_or_else(|| v.to_string())
}
fn text(v: &Value) -> String {
    if let Some(s) = v.as_str() {
        return s.into();
    }
    v.as_array()
        .into_iter()
        .flatten()
        .filter_map(|p| p["text"].as_str())
        .collect::<Vec<_>>()
        .join("\n")
}
fn array(v: &Value) -> Vec<Value> {
    v.as_array().cloned().unwrap_or_default()
}
fn image_url(p: &Value, from: Api) -> Result<Value, String> {
    let url = if from == Api::Messages {
        let s = &p["source"];
        match s["type"].as_str() {
            Some("base64") => format!(
                "data:{};base64,{}",
                s["media_type"].as_str().unwrap_or("image/png"),
                s["data"].as_str().unwrap_or("")
            ),
            Some("url") => s["url"].as_str().unwrap_or("").into(),
            _ => return Err("模型适配暂不支持这种图片来源".into()),
        }
    } else {
        p["image_url"]
            .as_str()
            .or(p["image_url"]["url"].as_str())
            .unwrap_or("")
            .into()
    };
    Ok(json!({"type":"image_url","image_url":{"url":url}}))
}
fn content(v: &Value, from: Api) -> Result<Value, String> {
    convert_parts(v, from, None)
}

fn convert_parts(v: &Value, from: Api, tool_result: Option<&[Tool]>) -> Result<Value, String> {
    if v.is_string() {
        return Ok(v.clone());
    }
    let mut out = vec![];
    for p in array(v) {
        match p["type"].as_str().unwrap_or("") {
            "text" | "input_text" | "output_text" => {
                out.push(json!({"type":"text","text":p["text"]}))
            }
            "image" | "input_image" | "image_url" => out.push(image_url(&p, from)?),
            "refusal" => out.push(json!({"type":"text","text":p["refusal"]})),
            "thinking" | "redacted_thinking" | "tool_use" | "tool_result" => {}
            "tool_reference" if let Some(catalog) = tool_result => {
                let name = p["tool_name"]
                    .as_str()
                    .filter(|name| !name.is_empty())
                    .ok_or("工具引用缺少名称")?;
                let mut matches = catalog.iter().filter(|tool| tool.original == name);
                let reference = match (matches.next(), matches.next()) {
                    (Some(tool), None) => format!("Discovered tool: {name} (available as {})", tool.name),
                    _ => format!("Previously discovered tool: {name} (unavailable in this request)"),
                };
                out.push(json!({"type":"text","text":reference}));
            }
            other => {
                return Err(format!(
                    "当前模型的跨接口适配不支持内容类型 {other}，请使用支持该内容的原生接口"
                ))
            }
        }
    }
    Ok(json!(out))
}
fn tools(v: &Value, namespace: Option<&str>, out: &mut Vec<Tool>) -> Result<(), String> {
    for t in array(v) {
        let kind = t["type"].as_str().unwrap_or("function");
        if kind == "namespace" {
            tools(&t["tools"], t["name"].as_str(), out)?;
            continue;
        }
        if !["function", "custom"].contains(&kind) {
            return Err(format!(
                "跨接口模型不支持供应商托管工具 {kind}；请使用该 Agent 的本地工具或原生模型"
            ));
        }
        let spec = if t["function"].is_object() {
            &t["function"]
        } else {
            &t
        };
        let original = spec["name"].as_str().ok_or("工具缺少名称")?.to_string();
        // Assign provider-safe aliases after flattening the whole catalog.
        let name = String::new();
        let custom = kind == "custom" && spec.get("input_schema").is_none();
        let description = if custom && spec.get("format").is_some() {
            format!(
                "{}\nInput format: {}",
                spec["description"].as_str().unwrap_or(""),
                spec["format"]
            )
        } else {
            spec["description"].as_str().unwrap_or("").into()
        };
        out.push(Tool {name,original,namespace:namespace.map(str::to_owned),custom,schema:if custom {json!({"type":"object","properties":{"input":{"type":"string"}},"required":["input"],"additionalProperties":false})} else {spec.get("parameters").or(spec.get("input_schema")).cloned().unwrap_or(json!({"type":"object","properties":{}}))},description});
    }
    Ok(())
}
fn rename(name: &str, namespace: Option<&str>, tools: &[Tool]) -> String {
    let exact = tools
        .iter()
        .find(|tool| tool.original == name && tool.namespace.as_deref() == namespace);
    exact
        .or_else(|| {
            if namespace.is_none() {
                tools.iter().find(|tool| tool.original == name)
            } else {
                None
            }
        })
        .map(|tool| tool.name.clone())
        .unwrap_or_else(|| name.into())
}
/// Canonical representation is Chat Completions messages and function tools.
pub fn normalize(request: &Value, from: Api) -> Result<(Value, Vec<Tool>), String> {
    let mut catalog = vec![];
    tools(&request["tools"], None, &mut catalog)?;
    // A returned original name must never resolve to a different tool's alias.
    let original_names = catalog
        .iter()
        .filter(|tool| tool.original.starts_with("lumo_tool_"))
        .map(|tool| tool.original.clone())
        .collect::<HashSet<_>>();
    let aliases = (0usize..)
        .map(|index| format!("lumo_tool_{index}"))
        .filter(|alias| !original_names.contains(alias));
    // Discovery order can vary across CLI launches. Assign aliases and emit
    // schemas in one stable order, while keeping the original lookup order for
    // unqualified historical names shared by more than one namespace.
    let mut ordered: Vec<_> = catalog.iter_mut().collect();
    ordered.sort_by(|a, b| (&a.namespace, &a.original).cmp(&(&b.namespace, &b.original)));
    let definitions = ordered.into_iter().zip(aliases).map(|(tool, alias)| {
        tool.name = alias;
        let prefix = tool.namespace.as_ref().map(|n| format!("{n}.")).unwrap_or_default();
        json!({"type":"function","function":{
            "name":tool.name,
            "description":format!("{prefix}{}: {}", tool.original, tool.description),
            "parameters":tool.schema
        }})
    }).collect::<Vec<_>>();
    let mut messages = vec![];
    let system = if from == Api::Messages {
        text(&request["system"])
    } else {
        text(&request["instructions"])
    };
    if !system.is_empty() {
        messages.push(json!({"role":"system","content":system}))
    }
    let input = if from == Api::Responses {
        request.get("input")
    } else {
        request.get("messages")
    }
    .cloned()
    .unwrap_or(json!([]));
    let input = if input.is_string() {
        vec![json!({"role":"user","content":input})]
    } else {
        array(&input)
    };
    for m in input {
        match m["type"].as_str() {
            Some("reasoning")=>continue,
            Some("function_call"|"custom_tool_call")=>{
                let custom=m["type"]=="custom_tool_call";
                let args=if custom {json!({"input":m["input"]}).to_string()} else {string(&m["arguments"])};
                messages.push(json!({"role":"assistant","content":null,"tool_calls":[{"id":m["call_id"],"type":"function","function":{"name":rename(m["name"].as_str().unwrap_or(""),m["namespace"].as_str(),&catalog),"arguments":args}}]}));
            },
            Some("function_call_output"|"custom_tool_call_output")=>messages.push(json!({"role":"tool","tool_call_id":m["call_id"],"content":content(&m["output"],from)?})),
            Some("item_reference"|"compaction")=>return Err("跨接口模型需要完整消息历史，不能转换服务器侧的引用或压缩状态".into()),
            _=>{
                let role=if m["role"]=="developer" {"system"} else {m["role"].as_str().unwrap_or("user")};
                if from==Api::Messages {
                    let parts=if m["content"].is_string() {vec![json!({"type":"text","text":m["content"]})]} else {array(&m["content"])};
                    let mut normal=vec![];
                    let mut calls=vec![];
                    for p in parts {
                        match p["type"].as_str() {
                            Some("tool_result")=>{
                                if !normal.is_empty() { messages.push(json!({"role":role,"content":content(&json!(std::mem::take(&mut normal)),from)?})) }
                                let mut result = convert_parts(&p["content"], from, Some(&catalog))?;
                                if p["is_error"] == true {
                                    if let Some(parts) = result.as_array_mut() {
                                        parts.insert(0, json!({"type":"text","text":"Tool execution failed."}));
                                    } else if let Some(message) = result.as_str() {
                                        result = json!(format!("Tool execution failed.\n{message}"));
                                    }
                                }
                                messages.push(json!({"role":"tool","tool_call_id":p["tool_use_id"],"content":result}));
                            },
                            Some("tool_use")=>calls.push(json!({"id":p["id"],"type":"function","function":{"name":rename(p["name"].as_str().unwrap_or(""),None,&catalog),"arguments":p["input"].to_string()}})),
                            _=>normal.push(p),
                        }
                    }
                    if !normal.is_empty()||!calls.is_empty() { let mut msg=json!({"role":role,"content":content(&json!(normal),from)?}); if !calls.is_empty() {msg["tool_calls"]=json!(calls)} messages.push(msg) }
                } else {
                    let mut msg=m.clone();
                    msg.as_object_mut().map(|o| {o.remove("type");o.remove("id");o.remove("phase");o.remove("status");});
                    msg["role"]=json!(role);
                    if !m["content"].is_null() { msg["content"]=content(&m["content"],from)? }
                    if let Some(calls)=msg["tool_calls"].as_array_mut() {for call in calls {call["function"]["name"]=json!(rename(call["function"]["name"].as_str().unwrap_or(""),None,&catalog))}}
                    messages.push(msg);
                }
            }
        }
    }
    // Parallel Responses calls must be grouped before their tool results in Chat.
    let mut merged: Vec<Value> = vec![];
    for m in messages {
        if m["role"] == "assistant" && merged.last().is_some_and(|v| v["role"] == "assistant") {
            let last = merged.last_mut().unwrap();
            let mut parts = if last["content"].is_string() {
                vec![json!({"type":"text","text":last["content"]})]
            } else {
                array(&last["content"])
            };
            parts.extend(if m["content"].is_string() {
                vec![json!({"type":"text","text":m["content"]})]
            } else {
                array(&m["content"])
            });
            last["content"] = if parts.is_empty() {
                Value::Null
            } else {
                json!(parts)
            };
            let mut calls = array(&last["tool_calls"]);
            calls.extend(array(&m["tool_calls"]));
            if !calls.is_empty() {
                last["tool_calls"] = json!(calls)
            }
        } else {
            merged.push(m)
        }
    }
    let mut result = json!({"model":request["model"],"messages":merged,"stream":true});
    if !definitions.is_empty() {
        result["tools"] = Value::Array(definitions);
    }
    if let Some(limit) = request
        .get("max_tokens")
        .or(request.get("max_output_tokens"))
        .or(request.get("max_completion_tokens"))
    {
        result["max_tokens"] = limit.clone()
    }
    for k in ["temperature", "top_p"] {
        if let Some(v) = request.get(k) {
            result[k] = v.clone()
        }
    }
    let parallel = if from == Api::Messages {
        request["tool_choice"]["disable_parallel_tool_use"]
            .as_bool()
            .map(|disabled| !disabled)
    } else {
        request["parallel_tool_calls"].as_bool()
    };
    if let Some(parallel) = parallel {
        result["parallel_tool_calls"] = json!(parallel);
    }
    if let Some(choice) = request.get("tool_choice") {
        result["tool_choice"] = match choice {
            Value::String(s) => json!(s),
            _ => match choice["type"].as_str() {
                Some("auto") => json!("auto"),
                Some("any") => json!("required"),
                Some("none") => json!("none"),
                _ => {
                    json!({"type":"function","function":{"name":rename(choice["name"].as_str().or(choice["function"]["name"].as_str()).unwrap_or(""),choice["namespace"].as_str(),&catalog)}})
                }
            },
        }
    }
    if from == Api::Responses
        && request
            .get("previous_response_id")
            .is_some_and(|v| !v.is_null())
    {
        return Err("跨接口模型不支持 previous_response_id，请由 Agent 发送完整历史".into());
    }
    Ok((result, catalog))
}
fn convert_content(value: &Value, to: Api) -> Result<Value, String> {
    if value.is_null() {
        return Ok(json!([]));
    }
    let items = if value.is_string() {
        vec![json!({"type":"text","text":value})]
    } else {
        array(value)
    };
    let mut parts = vec![];
    for p in items {
        if p["type"] == "image_url" {
            let url = p["image_url"]["url"].as_str().unwrap_or("");
            parts.push(if to == Api::Messages {
                let source = if let Some(data) = url.strip_prefix("data:") {
                    let (mime, data) = data
                        .split_once(";base64,")
                        .ok_or("图片必须为 base64 data URL")?;
                    json!({"type":"base64","media_type":mime,"data":data})
                } else {
                    json!({"type":"url","url":url})
                };
                json!({"type":"image","source":source})
            } else {
                json!({"type":"input_image","image_url":url})
            });
        } else {
            parts.push(
                json!({"type":if to==Api::Messages {"text"} else {"input_text"},"text":p["text"]}),
            )
        }
    }
    Ok(json!(parts))
}

fn move_chat_tool_images(messages: &mut Vec<Value>) {
    // Chat's tool role accepts text only. Send the pictures as a user message
    // after all adjacent tool results so parallel tool calls remain paired.
    let mut out = Vec::with_capacity(messages.len());
    let mut images = Vec::new();
    for mut message in std::mem::take(messages) {
        if message["role"] == "tool" {
            let id = message["tool_call_id"].clone();
            if let Some(parts) = message["content"].as_array_mut() {
                let start = images.len();
                parts.retain_mut(|part| {
                    if part["type"] == "image_url" {
                        images.push(part.take());
                        false
                    } else {
                        true
                    }
                });
                if images.len() > start {
                    let id = id.as_str().unwrap_or("");
                    images.insert(start, json!({"type":"text","text":format!("Images from tool call {id}:")}));
                    parts.push(json!({"type":"text","text":"Images follow after the tool results."}));
                }
            }
        } else if !images.is_empty() {
            let mut attachment = json!({"role":"user"});
            attachment["content"] = Value::Array(std::mem::take(&mut images));
            out.push(attachment);
        }
        out.push(message);
    }
    if !images.is_empty() {
        let mut attachment = json!({"role":"user"});
        attachment["content"] = Value::Array(images);
        out.push(attachment);
    }
    *messages = out;
}

pub fn encode(chat: &Value, to: Api) -> Result<Value, String> {
    if to == Api::Chat {
        let mut v = chat.clone();
        if let Some(messages) = v["messages"].as_array_mut() {
            move_chat_tool_images(messages);
        }
        v["stream_options"] = json!({"include_usage":true});
        return Ok(v);
    }
    let mut out = json!({"model":chat["model"],"stream":true});
    let mut messages = vec![];
    let mut system = vec![];
    for m in array(&chat["messages"]) {
        let role = m["role"].as_str().unwrap_or("user");
        if role == "system" {
            system.push(text(&m["content"]));
            continue;
        }
        if to == Api::Messages {
            let mut parts = array(&convert_content(&m["content"], to)?);
            if role == "tool" {
                parts = vec![
                    json!({"type":"tool_result","tool_use_id":m["tool_call_id"],"content":parts}),
                ]
            }
            for call in array(&m["tool_calls"]) {
                parts.push(json!({"type":"tool_use","id":call["id"],"name":call["function"]["name"],"input":serde_json::from_str::<Value>(call["function"]["arguments"].as_str().unwrap_or("{}")).map_err(|_|"工具参数不是有效 JSON")?}))
            }
            let role = if role == "assistant" {
                "assistant"
            } else {
                "user"
            };
            if let Some(last) = messages
                .last_mut()
                .filter(|last: &&mut Value| last["role"] == role)
            {
                last["content"].as_array_mut().unwrap().extend(parts)
            } else {
                messages.push(json!({"role":role,"content":parts}))
            }
        } else {
            if role == "tool" {
                messages.push(json!({"type":"function_call_output","call_id":m["tool_call_id"],"output":convert_content(&m["content"],to)?}));
                continue;
            }
            if !m["content"].is_null() && !m["content"].as_array().is_some_and(Vec::is_empty) {
                messages.push(json!({"role":role,"content":convert_content(&m["content"],to)?}))
            }
            for call in array(&m["tool_calls"]) {
                messages.push(json!({"type":"function_call","call_id":call["id"],"name":call["function"]["name"],"arguments":call["function"]["arguments"]}))
            }
        }
    }
    if to == Api::Messages {
        out["messages"] = json!(messages);
        out["system"] = json!(system.join("\n\n"));
        out["max_tokens"] = chat.get("max_tokens").cloned().unwrap_or(json!(8192));
    } else {
        out["input"] = json!(messages);
        out["instructions"] = json!(system.join("\n\n"));
        out["store"] = json!(false);
        if let Some(v) = chat.get("max_tokens") {
            out["max_output_tokens"] = v.clone()
        }
    }
    let tools=array(&chat["tools"]).iter().map(|t| {let f=&t["function"];if to==Api::Messages {json!({"name":f["name"],"description":f["description"],"input_schema":f["parameters"]})} else {json!({"type":"function","name":f["name"],"description":f["description"],"parameters":f["parameters"],"strict":false})}}).collect::<Vec<_>>();
    if !tools.is_empty() {
        out["tools"] = json!(tools)
    }
    if let Some(choice) = chat.get("tool_choice") {
        out["tool_choice"] = if to == Api::Messages {
            match choice.as_str() {
                Some("required") => json!({"type":"any"}),
                Some("auto") => json!({"type":"auto"}),
                Some("none") => json!({"type":"none"}),
                _ => json!({"type":"tool","name":choice["function"]["name"]}),
            }
        } else {
            if choice.is_string() {
                choice.clone()
            } else {
                json!({"type":"function","name":choice["function"]["name"]})
            }
        }
    }
    if let Some(parallel) = chat["parallel_tool_calls"].as_bool() {
        if to == Api::Responses {
            out["parallel_tool_calls"] = json!(parallel);
        } else if !parallel && out.get("tools").is_some() {
            if out.get("tool_choice").is_none() {
                out["tool_choice"] = json!({"type":"auto"});
            }
            if out["tool_choice"]["type"] != "none" {
                out["tool_choice"]["disable_parallel_tool_use"] = json!(true);
            }
        }
    }
    for k in ["temperature", "top_p"] {
        if let Some(v) = chat.get(k) {
            out[k] = v.clone()
        }
    }
    Ok(out)
}
