use super::model_formats::{Api, Tool};
use serde_json::{json, Value};
use std::collections::BTreeMap;
#[derive(Default, Debug)]
pub struct Call {
    pub id: String,
    pub name: String,
    pub args: String,
}
#[derive(Default, Debug)]
pub struct Reply {
    pub text: String,
    pub calls: BTreeMap<usize, Call>,
    pub input: u64,
    pub output: u64,
    pub limited: bool,
    pub ended: bool,
}
fn s<'a>(v: &'a Value, key: &str) -> &'a str {
    v[key].as_str().unwrap_or("")
}
impl Reply {
    /// Return only newly available user-visible text. Tool arguments are buffered
    /// until valid so a partially streamed custom tool cannot become an action.
    pub fn accept(&mut self, api: Api, v: &Value) -> Result<String, String> {
        if v.get("error").is_some_and(|e| !e.is_null()) {
            return Err(v["error"]["message"]
                .as_str()
                .unwrap_or("模型流返回错误")
                .into());
        }
        let mut delta = String::new();
        match api {
            Api::Chat => {
                for choice in v["choices"].as_array().into_iter().flatten() {
                    if choice["index"].as_u64().unwrap_or(0) != 0 {
                        continue;
                    }
                    let d = choice
                        .get("delta")
                        .or(choice.get("message"))
                        .unwrap_or(&Value::Null);
                    delta.push_str(s(d, "content"));
                    delta.push_str(s(d, "refusal"));
                    for (index, t) in d["tool_calls"].as_array().into_iter().flatten().enumerate() {
                        let call = self
                            .calls
                            .entry(t["index"].as_u64().map(|n| n as usize).unwrap_or(index))
                            .or_default();
                        if !s(t, "id").is_empty() {
                            call.id = s(t, "id").into()
                        }
                        call.name.push_str(s(&t["function"], "name"));
                        call.args.push_str(s(&t["function"], "arguments"));
                    }
                    if let Some(reason) = choice["finish_reason"].as_str() {
                        self.ended = true;
                        self.limited = reason == "length";
                        if reason == "content_filter" {
                            return Err("模型供应商拒绝了此次输出".into());
                        }
                    }
                }
                if let Some(u) = v.get("usage") {
                    self.input = u["prompt_tokens"].as_u64().unwrap_or(self.input);
                    self.output = u["completion_tokens"].as_u64().unwrap_or(self.output)
                }
            }
            Api::Messages => match s(v, "type") {
                "message_start" => {
                    self.input = v["message"]["usage"]["input_tokens"].as_u64().unwrap_or(0)
                }
                "content_block_start" => {
                    let b = &v["content_block"];
                    if b["type"] == "tool_use" {
                        self.calls.insert(
                            v["index"].as_u64().unwrap_or(0) as usize,
                            Call {
                                id: s(b, "id").into(),
                                name: s(b, "name").into(),
                                args: if b["input"].is_object() && b["input"] != json!({}) {
                                    b["input"].to_string()
                                } else {
                                    String::new()
                                },
                            },
                        );
                    } else if b["type"] == "text" {
                        delta.push_str(s(b, "text"));
                    }
                }
                "content_block_delta" => {
                    let d = &v["delta"];
                    if d["type"] == "text_delta" {
                        delta.push_str(s(d, "text"))
                    } else if d["type"] == "input_json_delta" {
                        self.calls
                            .entry(v["index"].as_u64().unwrap_or(0) as usize)
                            .or_default()
                            .args
                            .push_str(s(d, "partial_json"));
                    }
                }
                "message_delta" => {
                    self.limited = v["delta"]["stop_reason"] == "max_tokens";
                    self.output = v["usage"]["output_tokens"].as_u64().unwrap_or(self.output)
                }
                "message_stop" => self.ended = true,
                "message" => {
                    for (i, p) in v["content"].as_array().into_iter().flatten().enumerate() {
                        if p["type"] == "text" {
                            delta.push_str(s(p, "text"))
                        } else if p["type"] == "tool_use" {
                            self.calls.insert(
                                i,
                                Call {
                                    id: s(p, "id").into(),
                                    name: s(p, "name").into(),
                                    args: p["input"].to_string(),
                                },
                            );
                        }
                    }
                    self.input = v["usage"]["input_tokens"].as_u64().unwrap_or(0);
                    self.output = v["usage"]["output_tokens"].as_u64().unwrap_or(0);
                    self.limited = v["stop_reason"] == "max_tokens";
                    self.ended = true;
                }
                _ => {}
            },
            Api::Responses => match s(v, "type") {
                "response.output_text.delta" | "response.refusal.delta" => {
                    delta.push_str(s(v, "delta"))
                }
                "response.output_item.added" => {
                    let item = &v["item"];
                    if item["type"] == "function_call" {
                        self.calls.insert(
                            v["output_index"].as_u64().unwrap_or(0) as usize,
                            Call {
                                id: s(item, "call_id").into(),
                                name: s(item, "name").into(),
                                args: String::new(),
                            },
                        );
                    }
                }
                "response.function_call_arguments.delta" => self
                    .calls
                    .entry(v["output_index"].as_u64().unwrap_or(0) as usize)
                    .or_default()
                    .args
                    .push_str(s(v, "delta")),
                "response.output_item.done" => {
                    let item = &v["item"];
                    if item["type"] == "function_call" {
                        self.calls.insert(
                            v["output_index"].as_u64().unwrap_or(0) as usize,
                            Call {
                                id: s(item, "call_id").into(),
                                name: s(item, "name").into(),
                                args: s(item, "arguments").into(),
                            },
                        );
                    }
                }
                "response.completed" | "response.incomplete" => {
                    let r = &v["response"];
                    self.ended = true;
                    self.limited = r["status"] == "incomplete";
                    self.input = r["usage"]["input_tokens"].as_u64().unwrap_or(0);
                    self.output = r["usage"]["output_tokens"].as_u64().unwrap_or(0);
                }
                "response.failed" | "error" => {
                    return Err(v["response"]["error"]["message"]
                        .as_str()
                        .or(v["message"].as_str())
                        .unwrap_or("模型执行失败")
                        .into())
                }
                "response" => {
                    self.ended = true;
                    self.limited = v["status"] == "incomplete";
                    self.input = v["usage"]["input_tokens"].as_u64().unwrap_or(0);
                    self.output = v["usage"]["output_tokens"].as_u64().unwrap_or(0);
                    for (i, item) in v["output"].as_array().into_iter().flatten().enumerate() {
                        if item["type"] == "message" {
                            for p in item["content"].as_array().into_iter().flatten() {
                                delta.push_str(
                                    p["text"].as_str().or(p["refusal"].as_str()).unwrap_or(""),
                                )
                            }
                        } else if item["type"] == "function_call" {
                            self.calls.insert(
                                i,
                                Call {
                                    id: s(item, "call_id").into(),
                                    name: s(item, "name").into(),
                                    args: s(item, "arguments").into(),
                                },
                            );
                        }
                    }
                }
                _ => {}
            },
        }
        self.text.push_str(&delta);
        Ok(delta)
    }
    fn calls(&self, catalog: &[Tool]) -> Result<Vec<Value>, String> {
        self.calls.values().map(|c|{
            let tool=catalog.iter().find(|t|t.name==c.name).ok_or_else(||format!("模型返回未声明的工具 {}",c.name))?;
            let args=if c.args.is_empty() {"{}"} else {&c.args};
            let parsed:Value=serde_json::from_str(args).map_err(|_|"模型返回了不完整的工具参数，请重试")?;
            let mut v=json!({"id":if c.id.is_empty(){format!("call_{}",uuid::Uuid::new_v4().simple())}else{c.id.clone()},"name":tool.original,"arguments":args,"custom":tool.custom,"namespace":tool.namespace});
            if tool.custom {v["input"]=json!(parsed["input"].as_str().ok_or("自定义工具缺少 input 字符串")?)}
            Ok(v)
        }).collect()
    }
}
pub struct Emitter {
    pub api: Api,
    id: String,
    model: String,
    seq: u64,
    text_started: bool,
}
impl Emitter {
    pub fn new(api: Api, model: &str) -> Self {
        Self {
            api,
            id: format!("resp_{}", uuid::Uuid::new_v4().simple()),
            model: model.into(),
            seq: 0,
            text_started: false,
        }
    }
    fn event(&mut self, mut v: Value) -> String {
        if self.api == Api::Responses {
            v["sequence_number"] = json!(self.seq);
            self.seq += 1
        }
        let name = v["type"].as_str().unwrap_or("message");
        if self.api == Api::Chat {
            format!("data: {v}\n\n")
        } else {
            format!("event: {name}\ndata: {v}\n\n")
        }
    }
    fn response(&self, status: &str, output: Vec<Value>, r: &Reply) -> Value {
        json!({"id":self.id,"object":"response","created_at":0,"status":status,"model":self.model,"output":output,"usage":{"input_tokens":r.input,"output_tokens":r.output,"total_tokens":r.input+r.output},"error":null,"incomplete_details":if r.limited {json!({"reason":"max_output_tokens"})}else{Value::Null}})
    }
    pub fn start(&mut self) -> String {
        match self.api {
        Api::Responses=>{let r=self.response("in_progress",vec![],&Reply::default());self.event(json!({"type":"response.created","response":r}))},
        Api::Messages=>self.event(json!({"type":"message_start","message":{"id":self.id,"type":"message","role":"assistant","content":[],"model":self.model,"stop_reason":null,"stop_sequence":null,"usage":{"input_tokens":0,"output_tokens":0}}})),
        Api::Chat=>self.event(json!({"id":self.id,"object":"chat.completion.chunk","created":0,"model":self.model,"choices":[{"index":0,"delta":{"role":"assistant"},"finish_reason":null}]})),
    }
    }
    pub fn text(&mut self, text: &str) -> String {
        if text.is_empty() {
            return String::new();
        }
        let mut out = String::new();
        if !self.text_started {
            match self.api {
                Api::Responses=>{out+=&self.event(json!({"type":"response.output_item.added","output_index":0,"item":{"id":format!("msg_{}",self.id),"type":"message","role":"assistant","status":"in_progress","content":[]}}));out+=&self.event(json!({"type":"response.content_part.added","item_id":format!("msg_{}",self.id),"output_index":0,"content_index":0,"part":{"type":"output_text","text":"","annotations":[]}}));},
                Api::Messages=>out+=&self.event(json!({"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}})),
                Api::Chat=>{},
            }
            self.text_started = true;
        }
        out+=&match self.api {
            Api::Responses=>self.event(json!({"type":"response.output_text.delta","item_id":format!("msg_{}",self.id),"output_index":0,"content_index":0,"delta":text})),
            Api::Messages=>self.event(json!({"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":text}})),
            Api::Chat=>self.event(json!({"id":self.id,"object":"chat.completion.chunk","created":0,"model":self.model,"choices":[{"index":0,"delta":{"content":text},"finish_reason":null}]})),
        };
        out
    }
    pub fn finish(&mut self, r: &Reply, catalog: &[Tool]) -> Result<String, String> {
        if !r.ended {
            return Err("模型连接在完成事件前中断，请重试".into());
        }
        let calls = r.calls(catalog)?;
        let full = self.complete(r, &calls);
        let mut out = String::new();
        if self.text_started {
            match self.api {
                Api::Responses => {
                    out+=&self.event(json!({"type":"response.output_text.done","item_id":format!("msg_{}",self.id),"output_index":0,"content_index":0,"text":r.text}));
                    out+=&self.event(json!({"type":"response.content_part.done","item_id":format!("msg_{}",self.id),"output_index":0,"content_index":0,"part":{"type":"output_text","text":r.text,"annotations":[]}}));
                    out+=&self.event(json!({"type":"response.output_item.done","output_index":0,"item":full["output"][0]}));
                }
                Api::Messages => out += &self.event(json!({"type":"content_block_stop","index":0})),
                Api::Chat => {}
            }
        }
        for (i, c) in calls.iter().enumerate() {
            let index = i + usize::from(self.text_started);
            match self.api {
                Api::Responses=>{let item=&full["output"][index];let mut initial=item.clone();initial[if c["custom"]==true {"input"}else{"arguments"}]=json!("");initial["status"]=json!("in_progress");out+=&self.event(json!({"type":"response.output_item.added","output_index":index,"item":initial}));let custom=c["custom"]==true;out+=&self.event(json!({"type":if custom {"response.custom_tool_call_input.delta"}else{"response.function_call_arguments.delta"},"item_id":item["id"],"output_index":index,"delta":if custom {&c["input"]}else{&c["arguments"]}}));let mut done=json!({"type":if custom {"response.custom_tool_call_input.done"}else{"response.function_call_arguments.done"},"item_id":item["id"],"output_index":index});done[if custom {"input"}else{"arguments"}]=if custom {c["input"].clone()}else{c["arguments"].clone()};out+=&self.event(done);out+=&self.event(json!({"type":"response.output_item.done","output_index":index,"item":item}));},
                Api::Messages=>{out+=&self.event(json!({"type":"content_block_start","index":index,"content_block":{"type":"tool_use","id":c["id"],"name":c["name"],"input":{}}}));out+=&self.event(json!({"type":"content_block_delta","index":index,"delta":{"type":"input_json_delta","partial_json":c["arguments"]}}));out+=&self.event(json!({"type":"content_block_stop","index":index}));},
                Api::Chat=>out+=&self.event(json!({"id":self.id,"object":"chat.completion.chunk","created":0,"model":self.model,"choices":[{"index":0,"delta":{"tool_calls":[{"index":i,"id":c["id"],"type":"function","function":{"name":c["name"],"arguments":c["arguments"]}}]},"finish_reason":null}]})),
            }
        }
        out+=&match self.api {
            Api::Responses=>self.event(json!({"type":if r.limited {"response.incomplete"}else{"response.completed"},"response":full})),
            Api::Messages=>{let mut s=self.event(json!({"type":"message_delta","delta":{"stop_reason":if r.limited {"max_tokens"}else if calls.is_empty(){"end_turn"}else{"tool_use"},"stop_sequence":null},"usage":{"input_tokens":r.input,"output_tokens":r.output}}));s+=&self.event(json!({"type":"message_stop"}));s},
            Api::Chat=>{let mut s=self.event(json!({"id":self.id,"object":"chat.completion.chunk","created":0,"model":self.model,"choices":[{"index":0,"delta":{},"finish_reason":if r.limited {"length"}else if calls.is_empty(){"stop"}else{"tool_calls"}}],"usage":{"prompt_tokens":r.input,"completion_tokens":r.output,"total_tokens":r.input+r.output}}));s+="data: [DONE]\n\n";s},
        };
        Ok(out)
    }
    fn complete(&self, r: &Reply, calls: &[Value]) -> Value {
        match self.api {
            Api::Responses => {
                let mut output = vec![];
                if !r.text.is_empty() {
                    output.push(json!({"id":format!("msg_{}",self.id),"type":"message","status":"completed","role":"assistant","content":[{"type":"output_text","text":r.text,"annotations":[]}]}))
                }
                for c in calls {
                    let mut t = json!({"id":format!("fc_{}",c["id"].as_str().unwrap()),"type":if c["custom"]==true {"custom_tool_call"}else{"function_call"},"call_id":c["id"],"name":c["name"],"status":"completed"});
                    t[if c["custom"] == true {
                        "input"
                    } else {
                        "arguments"
                    }] = if c["custom"] == true {
                        c["input"].clone()
                    } else {
                        c["arguments"].clone()
                    };
                    if !c["namespace"].is_null() {
                        t["namespace"] = c["namespace"].clone()
                    }
                    output.push(t)
                }
                self.response(
                    if r.limited { "incomplete" } else { "completed" },
                    output,
                    r,
                )
            }
            Api::Messages => {
                let mut content = vec![];
                if !r.text.is_empty() {
                    content.push(json!({"type":"text","text":r.text}))
                }
                for c in calls {
                    content.push(json!({"type":"tool_use","id":c["id"],"name":c["name"],"input":serde_json::from_str::<Value>(c["arguments"].as_str().unwrap()).unwrap()}))
                }
                json!({"id":self.id,"type":"message","role":"assistant","model":self.model,"content":content,"stop_reason":if r.limited{"max_tokens"}else if calls.is_empty(){"end_turn"}else{"tool_use"},"usage":{"input_tokens":r.input,"output_tokens":r.output}})
            }
            Api::Chat => {
                json!({"id":self.id,"object":"chat.completion","created":0,"model":self.model,"choices":[{"index":0,"message":{"role":"assistant","content":r.text,"tool_calls":calls.iter().map(|c|json!({"id":c["id"],"type":"function","function":{"name":c["name"],"arguments":c["arguments"]}})).collect::<Vec<_>>()},"finish_reason":if r.limited{"length"}else if calls.is_empty(){"stop"}else{"tool_calls"}}],"usage":{"prompt_tokens":r.input,"completion_tokens":r.output,"total_tokens":r.input+r.output}})
            }
        }
    }
    pub fn json(&self, r: &Reply, catalog: &[Tool]) -> Result<Value, String> {
        if !r.ended {
            return Err("模型连接提前中断".into());
        }
        Ok(self.complete(r, &r.calls(catalog)?))
    }
    pub fn error(&mut self, message: &str) -> String {
        match self.api {
            Api::Responses => {
                let mut r = self.response("failed", vec![], &Reply::default());
                r["error"] = json!({"code":"model_bridge_error","message":message});
                self.event(json!({"type":"response.failed","response":r}))
            }
            _ => self.event(
                json!({"type":"error","error":{"type":"model_bridge_error","message":message}}),
            ),
        }
    }
}
