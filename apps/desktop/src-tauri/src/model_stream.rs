use super::model_formats::{Api, Tool};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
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
    open_message_calls: BTreeSet<usize>,
    pub input: u64,
    pub output: u64,
    cache_read: Option<u64>,
    cache_write: Option<u64>,
    input_api: Option<Api>,
    pub limited: bool,
    pub ended: bool,
}
fn s<'a>(v: &'a Value, key: &str) -> &'a str {
    v[key].as_str().unwrap_or("")
}

fn same_tool_arguments(first: &str, second: &str) -> bool {
    first == second
        || serde_json::from_str::<Value>(first)
            .ok()
            .zip(serde_json::from_str::<Value>(second).ok())
            .is_some_and(|(first, second)| first == second)
}

impl Reply {
    // Usage frames are cumulative snapshots. Merge partial frames without
    // adding the same cache read or write twice.
    fn accept_usage(&mut self, api: Api, usage: &Value) {
        let (input, output, read, write) = match api {
            Api::Messages => (
                "input_tokens",
                "output_tokens",
                &usage["cache_read_input_tokens"],
                &usage["cache_creation_input_tokens"],
            ),
            Api::Chat | Api::Responses => {
                let (input, output, details) = if api == Api::Chat {
                    (
                        "prompt_tokens",
                        "completion_tokens",
                        &usage["prompt_tokens_details"],
                    )
                } else {
                    (
                        "input_tokens",
                        "output_tokens",
                        &usage["input_tokens_details"],
                    )
                };
                let read = details
                    .get("cached_tokens")
                    .filter(|n| n.is_u64())
                    .unwrap_or(&usage["prompt_cache_hit_tokens"]);
                (input, output, read, &details["cache_write_tokens"])
            }
        };
        if let Some(total) = usage[input].as_u64() {
            // Only a revised inclusive total invalidates a prior breakdown.
            if api != Api::Messages && self.input_api.is_some() && total != self.input {
                self.cache_read = None;
                self.cache_write = None;
            }
            self.input = total;
            self.input_api = Some(api);
        }
        self.output = usage[output].as_u64().unwrap_or(self.output);
        self.cache_read = read.as_u64().or(self.cache_read);
        self.cache_write = write.as_u64().or(self.cache_write);
    }
    fn usage(&self, api: Api) -> Value {
        // OpenAI counts cached input in the total. Messages lists three
        // disjoint buckets. Report only breakdowns supported by the total.
        let input = if self.input_api == Some(Api::Messages) {
            self.input
                .saturating_add(self.cache_read.unwrap_or(0))
                .saturating_add(self.cache_write.unwrap_or(0))
        } else {
            self.input
        };
        // Do not infer an input total from cache counters alone.
        let read = self.input_api.and(self.cache_read).filter(|&n| n <= input);
        let write = self
            .input_api
            .and(self.cache_write)
            .filter(|&n| n <= input - read.unwrap_or(0));
        if api == Api::Messages {
            let uncached = input - read.unwrap_or(0) - write.unwrap_or(0);
            let mut usage = json!({"input_tokens":uncached,"output_tokens":self.output});
            if let Some(n) = read {
                usage["cache_read_input_tokens"] = json!(n);
            }
            if let Some(n) = write {
                usage["cache_creation_input_tokens"] = json!(n);
            }
            return usage;
        }
        let total = input.saturating_add(self.output);
        let (mut usage, details) = if api == Api::Chat {
            (
                json!({"prompt_tokens":input,"completion_tokens":self.output,"total_tokens":total}),
                "prompt_tokens_details",
            )
        } else {
            (
                json!({"input_tokens":input,"output_tokens":self.output,"total_tokens":total}),
                "input_tokens_details",
            )
        };
        if let Some(n) = read {
            usage[details]["cached_tokens"] = json!(n);
        }
        if let Some(n) = write {
            usage[details]["cache_write_tokens"] = json!(n);
        }
        usage
    }
    /// Return only newly available user-visible text. Tool arguments are buffered
    /// until valid so a partially streamed custom tool cannot become an action.
    pub fn accept(&mut self, api: Api, v: &Value) -> Result<String, String> {
        self.accept_event(api, v, true)
    }

    pub fn accept_passthrough(&mut self, api: Api, v: &Value) -> Result<String, String> {
        self.accept_event(api, v, false)
    }

    fn accept_event(&mut self, api: Api, v: &Value, convert_tools: bool) -> Result<String, String> {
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
                        self.limited |= reason == "length";
                        if reason == "content_filter" {
                            return Err("模型供应商拒绝了此次输出".into());
                        }
                    }
                }
                if let Some(u) = v.get("usage") {
                    self.accept_usage(api, u);
                }
            }
            Api::Messages => match s(v, "type") {
                "message_start" => self.accept_usage(api, &v["message"]["usage"]),
                "content_block_start" => {
                    let b = &v["content_block"];
                    if b["type"] == "tool_use" {
                        let index = v["index"].as_u64().unwrap_or(0) as usize;
                        self.open_message_calls.insert(index);
                        self.calls.insert(
                            index,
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
                "content_block_stop" => {
                    let index = v["index"].as_u64().unwrap_or(0) as usize;
                    self.open_message_calls.remove(&index);
                }
                "message_delta" => {
                    self.limited |= v["delta"]["stop_reason"] == "max_tokens";
                    self.accept_usage(api, &v["usage"]);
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
                    self.accept_usage(api, &v["usage"]);
                    self.limited = v["stop_reason"] == "max_tokens";
                    self.ended = true;
                }
                _ => {}
            },
            Api::Responses => match v["type"].as_str().unwrap_or_else(|| s(v, "object")) {
                "response.output_text.delta" | "response.refusal.delta" => {
                    delta.push_str(s(v, "delta"))
                }
                "response.output_item.added"
                    if convert_tools && v["item"]["type"] == "function_call" =>
                {
                    // Only a completed item supplies executable arguments, never a delta.
                    self.calls
                        .entry(v["output_index"].as_u64().unwrap_or(0) as usize)
                        .or_insert_with(|| Call {
                            id: s(&v["item"], "call_id").into(),
                            name: s(&v["item"], "name").into(),
                            args: String::new(),
                        });
                }
                "response.output_item.done"
                    if convert_tools && v["item"]["type"] == "function_call" =>
                {
                    self.response_call(
                        v["output_index"].as_u64().unwrap_or(0) as usize,
                        &v["item"],
                        None,
                    )?;
                }
                "response.failed" | "response.cancelled" | "error" => {
                    return Err(v["response"]["error"]["message"]
                        .as_str()
                        .or(v["message"].as_str())
                        .unwrap_or("模型执行失败或已取消")
                        .into())
                }
                "response.completed" | "response.incomplete" | "response" => {
                    let event = s(v, "type");
                    let streamed = matches!(event, "response.completed" | "response.incomplete");
                    let r = if streamed { &v["response"] } else { v };
                    if !r.is_object() || !r["error"].is_null() {
                        return Err(r["error"]["message"]
                            .as_str()
                            .unwrap_or("模型执行失败")
                            .into());
                    }
                    if r["incomplete_details"]["reason"] == "content_filter" {
                        return Err("模型供应商拒绝了此次输出".into());
                    }
                    let expected = event.strip_prefix("response.");
                    let status = r.get("status").map_or(expected, Value::as_str);
                    if streamed && status != expected {
                        return Err("模型完成状态不一致".into());
                    }
                    self.limited = match status {
                        Some("completed") => false,
                        Some("incomplete") => true,
                        _ => return Err("模型未返回已完成的响应".into()),
                    };
                    self.accept_usage(api, &r["usage"]);
                    let mut matched = BTreeSet::new();
                    for (i, item) in r["output"].as_array().into_iter().flatten().enumerate() {
                        if item["type"] == "message" {
                            for p in item["content"].as_array().into_iter().flatten() {
                                delta.push_str(
                                    p["text"].as_str().or(p["refusal"].as_str()).unwrap_or(""),
                                )
                            }
                        } else if convert_tools && item["type"] == "function_call" {
                            self.response_call(i, item, streamed.then_some(&mut matched))?;
                        }
                    }
                    // A terminal snapshot can include text that was never sent as deltas.
                    if streamed && !self.text.is_empty() {
                        if delta.starts_with(&self.text) {
                            delta.drain(..self.text.len());
                        } else {
                            delta.clear();
                        }
                    }
                    if self.calls.values().any(|c| c.args.trim().is_empty()) {
                        return Err("模型未完成工具调用".into());
                    }
                    self.ended = true;
                }
                _ => {}
            },
        }
        self.text.push_str(&delta);
        Ok(delta)
    }
    fn response_call(
        &mut self,
        index: usize,
        item: &Value,
        matched: Option<&mut BTreeSet<usize>>,
    ) -> Result<(), String> {
        if item
            .get("status")
            .is_some_and(|status| status != "completed")
        {
            return Err("模型未完成工具调用".into());
        }
        let mut call = Call {
            id: s(item, "call_id").into(),
            name: s(item, "name").into(),
            args: s(item, "arguments").into(),
        };
        // A terminal snapshot can omit earlier items and renumber the remaining ones.
        let known_index = self.calls.iter().find_map(|(&index, previous)| {
            (!call.id.is_empty() && call.id == previous.id).then_some(index)
        });
        if matched.is_none() && known_index.is_some_and(|known| known != index) {
            return Err("模型返回的工具调用位置不一致".into());
        }
        let same_call_id = known_index.is_some();
        let known_index = match (matched.as_deref(), known_index) {
            (Some(used), None) => self.response_call_without_id(index, &call, used)?,
            _ => known_index,
        };
        let index = known_index.unwrap_or(index);
        if matched.is_some_and(|used| !used.insert(index)) {
            return Err("模型返回的工具调用位置重复".into());
        }
        if let Some(previous) = self.calls.get(&index) {
            if known_index.is_none()
                && ((!call.id.is_empty() && !previous.id.is_empty())
                    || (!call.name.is_empty()
                        && !previous.name.is_empty()
                        && call.name != previous.name))
            {
                return Err("模型返回的工具调用标识不一致".into());
            }
            if call.args.is_empty() {
                call.args.clone_from(&previous.args);
            } else if !same_call_id
                && !previous.args.is_empty()
                && !same_tool_arguments(&call.args, &previous.args)
            {
                return Err("模型返回的工具调用参数不一致".into());
            }
            if call.id.is_empty() {
                call.id.clone_from(&previous.id);
            }
            if call.name.is_empty() {
                call.name.clone_from(&previous.name);
            }
        }
        self.calls.insert(index, call);
        Ok(())
    }

    fn response_call_without_id(
        &self,
        index: usize,
        call: &Call,
        matched: &BTreeSet<usize>,
    ) -> Result<Option<usize>, String> {
        if !matched.contains(&index)
            && self.calls.get(&index).is_some_and(|previous| {
                (call.id.is_empty() || previous.id.is_empty())
                    && (call.name.is_empty()
                        || previous.name.is_empty()
                        || call.name == previous.name)
                    && (call.args.is_empty()
                        || previous.args.is_empty()
                        || same_tool_arguments(&call.args, &previous.args))
            })
        {
            return Ok(Some(index));
        }
        let mut matching = None;
        let mut ambiguous = false;
        for (&index, previous) in &self.calls {
            if matched.contains(&index) || (!call.id.is_empty() && !previous.id.is_empty()) {
                continue;
            }
            let same_name = !call.name.is_empty() && call.name == previous.name;
            let same_args = !call.args.is_empty()
                && !previous.args.is_empty()
                && same_tool_arguments(&call.args, &previous.args);
            if same_name && same_args {
                if matching.replace(index).is_some() {
                    return Err("模型返回的工具调用标识有歧义".into());
                }
            } else {
                ambiguous |= same_name || same_args;
            }
        }
        if matching.is_none() && ambiguous {
            return Err("模型返回的工具调用标识有歧义".into());
        }
        Ok(matching)
    }
    fn calls(&self, catalog: &[Tool]) -> Result<Vec<Value>, String> {
        if self.limited && !self.calls.is_empty() {
            return Err("模型输出达到长度上限，工具调用已中止".into());
        }
        if !self.open_message_calls.is_empty() {
            return Err("模型未完成工具调用".into());
        }
        self.calls
            .values()
            .map(|call| {
                let tool = if let Some(tool) = catalog.iter().find(|tool| tool.name == call.name) {
                    tool
                } else {
                    let mut originals = catalog.iter().filter(|tool| {
                        !tool.original.is_empty()
                            && (tool.original == call.name
                                || tool.namespace.as_deref().is_some_and(|namespace| {
                                    call.name
                                        .strip_prefix(namespace)
                                        .and_then(|name| name.strip_prefix('.'))
                                        == Some(tool.original.as_str())
                                }))
                    });
                    let tool = originals
                        .next()
                        .ok_or_else(|| format!("模型返回未声明的工具 {}", call.name))?;
                    if originals.next().is_some() {
                        return Err(format!("模型返回的工具名称有歧义 {}", call.name));
                    }
                    tool
                };
                let args = if call.args.is_empty() { "{}" } else { &call.args };
                let parsed: Value = serde_json::from_str(args)
                    .map_err(|_| "模型返回了不完整的工具参数，请重试")?;
                if !parsed.is_object() {
                    return Err("模型返回的工具参数必须是 JSON 对象".into());
                }
                let id = if call.id.is_empty() {
                    format!("call_{}", uuid::Uuid::new_v4().simple())
                } else {
                    call.id.clone()
                };
                let mut value = json!({"id":id,"name":tool.original,"arguments":args,"custom":tool.custom,"namespace":tool.namespace});
                if tool.custom {
                    value["input"] = json!(parsed["input"]
                        .as_str()
                        .ok_or("自定义工具缺少 input 字符串")?);
                }
                Ok(value)
            })
            .collect()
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
        json!({"id":self.id,"object":"response","created_at":0,"status":status,"model":self.model,"output":output,"usage":r.usage(self.api),"error":null,"incomplete_details":if r.limited {json!({"reason":"max_output_tokens"})}else{Value::Null}})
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
            Api::Messages=>{let mut s=self.event(json!({"type":"message_delta","delta":{"stop_reason":if r.limited {"max_tokens"}else if calls.is_empty(){"end_turn"}else{"tool_use"},"stop_sequence":null},"usage":full["usage"]}));s+=&self.event(json!({"type":"message_stop"}));s},
            Api::Chat=>{let mut s=self.event(json!({"id":self.id,"object":"chat.completion.chunk","created":0,"model":self.model,"choices":[{"index":0,"delta":{},"finish_reason":if r.limited {"length"}else if calls.is_empty(){"stop"}else{"tool_calls"}}],"usage":full["usage"]}));s+="data: [DONE]\n\n";s},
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
                json!({"id":self.id,"type":"message","role":"assistant","model":self.model,"content":content,"stop_reason":if r.limited{"max_tokens"}else if calls.is_empty(){"end_turn"}else{"tool_use"},"usage":r.usage(self.api)})
            }
            Api::Chat => {
                json!({"id":self.id,"object":"chat.completion","created":0,"model":self.model,"choices":[{"index":0,"message":{"role":"assistant","content":r.text,"tool_calls":calls.iter().map(|c|json!({"id":c["id"],"type":"function","function":{"name":c["name"],"arguments":c["arguments"]}})).collect::<Vec<_>>()},"finish_reason":if r.limited{"length"}else if calls.is_empty(){"stop"}else{"tool_calls"}}],"usage":r.usage(self.api)})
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

#[cfg(test)]
mod tests {
    use super::*;

    fn assert_usage(reply: &Reply, api: Api, expected: Value) {
        let mut emitter = Emitter::new(api, "test");
        let plain = emitter.json(reply, &[]).unwrap();
        assert_eq!(plain["usage"], expected);
        let wire = emitter.finish(reply, &[]).unwrap();
        let usage = wire
            .lines()
            .filter_map(|line| line.strip_prefix("data: "))
            .filter_map(|data| serde_json::from_str::<Value>(data).ok())
            .find_map(|event| {
                let response = event.get("response").unwrap_or(&event);
                response.get("usage").cloned()
            });
        assert_eq!(usage, Some(expected));
    }

    #[test]
    fn responses_require_a_completed_result_before_releasing_tools() {
        let (_, tools) = crate::model_formats::normalize(
            &json!({"tools":[{"name":"lookup","input_schema":{"type":"object"}}]}),
            Api::Messages,
        )
        .unwrap();
        let call = json!({"type":"function_call","name":"lumo_tool_0","call_id":"c","arguments":"{}","status":"completed"});
        for status in [
            "queued",
            "in_progress",
            "cancelled",
            "failed",
            "incomplete",
            "completed",
        ] {
            let mut reply = Reply::default();
            let r = json!({"object":"response","status":status,"error":null,"output":[call]});
            let result = reply.accept(Api::Responses, &r);
            let mut emitter = Emitter::new(Api::Messages, "test");
            if status == "completed" {
                result.unwrap();
                assert_eq!(
                    emitter.json(&reply, &tools).unwrap()["content"][0]["name"],
                    "lookup"
                );
                assert!(emitter.finish(&reply, &tools).unwrap().contains("tool_use"));
            } else {
                assert!(emitter.json(&reply, &tools).is_err(), "{status}");
                assert!(emitter.finish(&reply, &tools).is_err(), "{status}");
            }
        }
        for invalid in [
            json!({"object":"response","output":[call]}),
            json!({"object":"response","status":"completed","output":[{"type":"function_call","status":"in_progress","name":"lumo_tool_0","arguments":"{}"}]}),
            json!({"type":"response.completed","response":{"status":"cancelled"}}),
            json!({"type":"response.incomplete","response":{"status":"incomplete","incomplete_details":{"reason":"content_filter"}}}),
        ] {
            assert!(Reply::default().accept(Api::Responses, &invalid).is_err());
        }
    }

    #[test]
    fn partial_streams_cannot_turn_valid_json_fragments_into_actions() {
        let mut reply = Reply::default();
        for event in [
            json!({"type":"response.output_item.added","item":{"type":"function_call","name":"lumo_tool_0","status":"in_progress"}}),
            json!({"type":"response.function_call_arguments.delta","delta":"{}"}),
        ] {
            reply.accept(Api::Responses, &event).unwrap();
        }
        assert!(reply
            .accept(
                Api::Responses,
                &json!({"type":"response.completed","response":{"status":"completed","output":[]}})
            )
            .is_err());
        let mut text = Reply::default();
        let r = json!({"object":"response","status":"incomplete","incomplete_details":{"reason":"max_output_tokens"},"output":[{"type":"message","content":[{"text":"partial"}]}]});
        assert_eq!(text.accept(Api::Responses, &r).unwrap(), "partial");
        assert!(text.ended && text.limited);
    }

    #[test]
    fn messages_tools_require_their_own_block_stop_before_conversion() {
        let (_, tools) = crate::model_formats::normalize(
            &json!({"tools":[{"name":"lookup","input_schema":{"type":"object"}}]}),
            Api::Messages,
        )
        .unwrap();
        for stop_index in [None, Some(0), Some(1)] {
            let mut reply = Reply::default();
            for event in [
                json!({"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"lookup-call","name":"lumo_tool_0","input":{}}}),
                json!({"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":"{\"query\":\"notes\"}"}}),
            ] {
                reply.accept(Api::Messages, &event).unwrap();
            }
            if let Some(index) = stop_index {
                reply
                    .accept(
                        Api::Messages,
                        &json!({"type":"content_block_stop","index":index}),
                    )
                    .unwrap();
            }
            reply
                .accept(
                    Api::Messages,
                    &json!({"type":"message_delta","delta":{"stop_reason":"tool_use"}}),
                )
                .unwrap();
            reply
                .accept(Api::Messages, &json!({"type":"message_stop"}))
                .unwrap();
            let mut emitter = Emitter::new(Api::Chat, "test");
            if stop_index == Some(1) {
                let result = emitter.json(&reply, &tools).unwrap();
                let call = &result["choices"][0]["message"]["tool_calls"][0];
                assert_eq!(call["id"], "lookup-call");
                assert_eq!(call["function"]["arguments"], "{\"query\":\"notes\"}");
                assert!(emitter
                    .finish(&reply, &tools)
                    .unwrap()
                    .contains("lookup-call"));
            } else {
                assert!(emitter.json(&reply, &tools).is_err());
                assert!(emitter.finish(&reply, &tools).is_err());
            }
        }
    }

    #[test]
    fn responses_partial_snapshots_preserve_tool_order_and_unfinished_items() {
        let (_, tools) = crate::model_formats::normalize(
            &json!({"tools":[{"name":"lookup","input_schema":{"type":"object"}}]}),
            Api::Messages,
        )
        .unwrap();
        let first = json!({"type":"function_call","call_id":"first","name":"lumo_tool_0","arguments":"{}","status":"completed"});
        let second = json!({"type":"function_call","call_id":"second","name":"lumo_tool_0","arguments":"{}","status":"completed"});
        let mut final_second = second.clone();
        final_second["name"] = json!("lookup");
        final_second["arguments"] = json!("{\"limit\":10}");
        for complete_first in [true, false] {
            let mut reply = Reply::default();
            for event in [
                json!({"type":"response.output_item.added","output_index":2,"item":first}),
                json!({"type":"response.output_item.done","output_index":3,"item":second}),
            ] {
                reply.accept(Api::Responses, &event).unwrap();
            }
            if complete_first {
                reply
                    .accept(
                        Api::Responses,
                        &json!({"type":"response.output_item.done","output_index":2,"item":first}),
                    )
                    .unwrap();
            }
            let terminal = json!({"type":"response.completed","response":{"status":"completed","output":[final_second]}});
            if complete_first {
                reply.accept(Api::Responses, &terminal).unwrap();
                let result = Emitter::new(Api::Messages, "test")
                    .json(&reply, &tools)
                    .unwrap();
                let calls = result["content"].as_array().unwrap();
                assert_eq!(calls.len(), 2);
                assert_eq!(calls[0]["id"], "first");
                assert_eq!(calls[1]["id"], "second");
                assert_eq!(calls[1]["input"], json!({"limit":10}));
            } else {
                assert_eq!(
                    reply.accept(Api::Responses, &terminal).unwrap_err(),
                    "模型未完成工具调用"
                );
            }
        }
    }

    #[test]
    fn responses_reject_conflicting_call_ids_or_arguments() {
        for (previous_id, id, arguments) in
            [("one", "two", "{\"query\":\"notes\"}"), ("", "one", "{}")]
        {
            let mut reply = Reply::default();
            reply
                .accept(
                    Api::Responses,
                    &json!({"type":"response.output_item.done","output_index":0,"item":{"type":"function_call","call_id":previous_id,"name":"lookup","arguments":"{\"query\":\"notes\"}","status":"completed"}}),
                )
                .unwrap();
            let item = json!({"type":"function_call","call_id":id,"name":"lookup","arguments":arguments,"status":"completed"});
            assert!(reply
                .accept(
                    Api::Responses,
                    &json!({"type":"response.completed","response":{"status":"completed","output":[item]}}),
                )
                .is_err());
            assert!(!reply.ended);
        }
    }

    #[test]
    fn responses_snapshot_recovers_a_missing_call_id_without_duplicating_the_call() {
        let (_, tools) = crate::model_formats::normalize(
            &json!({"tools":[{"name":"lookup","input_schema":{"type":"object"}}]}),
            Api::Messages,
        )
        .unwrap();
        let done = json!({"type":"function_call","name":"lookup","arguments":"{\"query\":\"notes\"}","status":"completed"});
        let final_tool = json!({"type":"function_call","call_id":"lookup-call","name":"lookup","arguments":"{ \"query\": \"notes\" }","status":"completed"});
        let terminal = json!({"type":"response.completed","response":{"status":"completed","output":[final_tool]}});
        for indices in [&[2][..], &[2, 3][..]] {
            let mut reply = Reply::default();
            for index in indices {
                reply
                    .accept(
                        Api::Responses,
                        &json!({"type":"response.output_item.done","output_index":index,"item":done}),
                    )
                    .unwrap();
            }
            if indices.len() == 1 {
                reply.accept(Api::Responses, &terminal).unwrap();
                let result = Emitter::new(Api::Messages, "test")
                    .json(&reply, &tools)
                    .unwrap();
                let calls = result["content"].as_array().unwrap();
                assert_eq!(calls.len(), 1);
                assert_eq!(calls[0]["id"], "lookup-call");
            } else {
                assert_eq!(
                    reply.accept(Api::Responses, &terminal).unwrap_err(),
                    "模型返回的工具调用标识有歧义"
                );
            }
        }
    }

    #[test]
    fn native_responses_validate_completion_without_reassembling_calls() {
        let mut reply = Reply::default();
        for event in [
            json!({"type":"response.output_item.done","output_index":0,"item":{"type":"function_call","call_id":"one","name":"lookup","arguments":"{}","status":"completed"}}),
            json!({"type":"response.completed","response":{"status":"completed","output":[{"type":"function_call","call_id":"two","name":"lookup","arguments":"{\"query\":\"notes\"}","status":"completed"}]}}),
        ] {
            reply.accept_passthrough(Api::Responses, &event).unwrap();
        }
        assert!(reply.ended);
        assert!(reply.calls.is_empty());
        assert!(reply
            .accept_passthrough(
                Api::Responses,
                &json!({"type":"response.completed","response":{"status":"cancelled"}}),
            )
            .is_err());
    }

    #[test]
    fn responses_terminal_snapshot_only_appends_a_matching_text_suffix() {
        for (snapshot, expected) in [("前半后半", "后半"), ("另一条", ""), ("前", "")] {
            let mut reply = Reply::default();
            reply
                .accept(
                    Api::Responses,
                    &json!({"type":"response.output_text.delta","delta":"前半"}),
                )
                .unwrap();
            let terminal = json!({"type":"response.completed","response":{"status":"completed",
                "output":[{"type":"message","content":[{"type":"output_text","text":snapshot}]}]}});
            assert_eq!(reply.accept(Api::Responses, &terminal).unwrap(), expected);
            assert_eq!(reply.text, format!("前半{expected}"));
        }
    }

    #[test]
    fn responses_snapshot_sibling_calls_without_ids_stay_distinct() {
        let (_, tools) = crate::model_formats::normalize(
            &json!({"tools":[{"name":"lookup","input_schema":{"type":"object"}}]}),
            Api::Messages,
        )
        .unwrap();
        for prior in [false, true] {
            for second in [1, 2] {
                let mut reply = Reply::default();
                let calls = [1, second].map(|q| {
                    json!({"type":"function_call","name":"lookup",
                    "arguments":json!({"q":q}).to_string(),"status":"completed"})
                });
                if prior {
                    reply
                        .accept(
                            Api::Responses,
                            &json!({"type":"response.output_item.done",
                        "output_index":0,"item":calls[0]}),
                        )
                        .unwrap();
                }
                let terminal = json!({"type":"response.completed","response":{"status":"completed","output":calls}});
                reply.accept(Api::Responses, &terminal).unwrap();
                let result = Emitter::new(Api::Messages, "test")
                    .json(&reply, &tools)
                    .unwrap();
                let items = result["content"].as_array().unwrap();
                assert_eq!(items.len(), 2);
                assert_ne!(items[0]["id"], items[1]["id"]);
                assert_eq!(items[0]["input"]["q"], 1);
                assert_eq!(items[1]["input"]["q"], second);
            }
        }
    }

    #[test]
    fn responses_terminal_text_is_recovered_once_without_deltas() {
        let terminal = json!({"type":"response.completed","response":{"status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"lookup complete"}]}]}});
        for streamed_text in [false, true] {
            let mut reply = Reply::default();
            if streamed_text {
                reply
                    .accept(
                        Api::Responses,
                        &json!({"type":"response.output_text.delta","delta":"lookup complete"}),
                    )
                    .unwrap();
            }
            let delta = reply.accept(Api::Responses, &terminal).unwrap();
            assert_eq!(delta, if streamed_text { "" } else { "lookup complete" });
            let result = Emitter::new(Api::Messages, "test")
                .json(&reply, &[])
                .unwrap();
            assert_eq!(result["content"][0]["text"], "lookup complete");
        }
    }

    #[test]
    fn terminal_usage_never_erases_a_completed_call_or_a_length_limit() {
        let mut reply = Reply::default();
        for event in [
            json!({"type":"response.output_item.done","item":{"type":"function_call","name":"lookup","arguments":"{}","status":"completed"}}),
            json!({"type":"response.completed","response":{"status":"completed","output":[]}}),
        ] {
            reply.accept(Api::Responses, &event).unwrap();
        }
        assert_eq!(reply.calls[&0].name, "lookup");
        let mut reply = Reply::default();
        for event in [
            json!({"type":"content_block_start","content_block":{"type":"tool_use","name":"lookup","input":{}}}),
            json!({"type":"message_delta","delta":{"stop_reason":"max_tokens"}}),
            json!({"type":"message_delta","usage":{"output_tokens":9}}),
            json!({"type":"message_stop"}),
        ] {
            reply.accept(Api::Messages, &event).unwrap();
        }
        assert!(reply.ended && reply.limited);
        assert!(reply.calls(&[]).unwrap_err().contains("长度上限"));
    }

    #[test]
    fn cache_counts_need_a_reported_input_even_when_details_arrive_first() {
        let mut reply = Reply::default();
        reply.accept(Api::Messages, &json!({"type":"message_delta","usage":{"cache_read_input_tokens":80,"output_tokens":9}})).unwrap();
        assert!(reply
            .usage(Api::Responses)
            .get("input_tokens_details")
            .is_none());
        reply
            .accept(
                Api::Messages,
                &json!({"type":"message_delta","usage":{"input_tokens":0}}),
            )
            .unwrap();
        reply
            .accept(Api::Messages, &json!({"type":"message_stop"}))
            .unwrap();
        assert_usage(
            &reply,
            Api::Responses,
            json!({"input_tokens":80,"input_tokens_details":{"cached_tokens":80},"output_tokens":9,"total_tokens":89}),
        );

        let mut chat = Reply::default();
        chat.accept(
            Api::Chat,
            &json!({"usage":{"prompt_tokens_details":{"cached_tokens":8}}}),
        )
        .unwrap();
        chat.accept(Api::Chat, &json!({"usage":{"prompt_tokens":10}}))
            .unwrap();
        assert_eq!(chat.usage(Api::Messages)["cache_read_input_tokens"], 8);
    }

    #[test]
    fn messages_cache_buckets_are_counted_once_in_openai_totals() {
        let usage = json!({"input_tokens":7,"cache_read_input_tokens":80,"cache_creation_input_tokens":13,"output_tokens":9});
        let mut plain = Reply::default();
        plain
            .accept(Api::Messages, &json!({"type":"message","usage":usage}))
            .unwrap();
        let mut streamed = Reply::default();
        for event in [
            json!({"type":"message_start","message":{"usage":usage}}),
            json!({"type":"message_delta","usage":{"cache_read_input_tokens":80,"output_tokens":9}}),
            json!({"type":"message_stop"}),
        ] {
            streamed.accept(Api::Messages, &event).unwrap();
        }
        for reply in [&plain, &streamed] {
            assert_usage(
                reply,
                Api::Responses,
                json!({"input_tokens":100,"input_tokens_details":{"cached_tokens":80,"cache_write_tokens":13},"output_tokens":9,"total_tokens":109}),
            );
            assert_usage(
                reply,
                Api::Chat,
                json!({"prompt_tokens":100,"prompt_tokens_details":{"cached_tokens":80,"cache_write_tokens":13},"completion_tokens":9,"total_tokens":109}),
            );
        }
    }

    #[test]
    fn openai_totals_become_disjoint_messages_buckets() {
        let usage = json!({"input_tokens":100,"input_tokens_details":{"cached_tokens":80,"cache_write_tokens":13},"output_tokens":9});
        for response in [
            json!({"object":"response","status":"completed","usage":usage}),
            json!({"type":"response.completed","response":{"status":"completed","usage":usage}}),
        ] {
            let mut reply = Reply::default();
            reply.accept(Api::Responses, &response).unwrap();
            assert_usage(
                &reply,
                Api::Messages,
                json!({"input_tokens":7,"cache_read_input_tokens":80,"cache_creation_input_tokens":13,"output_tokens":9}),
            );
        }
    }

    #[test]
    fn chat_breakdown_tracks_its_input_snapshot() {
        let mut reply = Reply::default();
        reply
            .accept(Api::Chat, &json!({"usage":{"prompt_tokens":10,"prompt_tokens_details":{"cached_tokens":6,"cache_write_tokens":2}}}))
            .unwrap();
        reply
            .accept(
                Api::Chat,
                &json!({"choices":[{"finish_reason":"stop"}],"usage":{"completion_tokens":3}}),
            )
            .unwrap();
        assert_eq!(
            reply.usage(Api::Messages),
            json!({"input_tokens":2,"cache_read_input_tokens":6,"cache_creation_input_tokens":2,"output_tokens":3})
        );
        reply
            .accept(Api::Chat, &json!({"usage":{"prompt_tokens":20}}))
            .unwrap();
        assert_usage(
            &reply,
            Api::Messages,
            json!({"input_tokens":20,"output_tokens":3}),
        );
    }

    #[test]
    fn late_chat_usage_distinguishes_missing_cache_counts_from_explicit_zero() {
        for (details, expected) in [
            (json!({}), json!({"input_tokens":20,"output_tokens":5})),
            (
                json!({"prompt_tokens_details":{"cached_tokens":0}}),
                json!({"input_tokens":20,"cache_read_input_tokens":0,"output_tokens":5}),
            ),
            (
                json!({"prompt_cache_hit_tokens":12}),
                json!({"input_tokens":8,"cache_read_input_tokens":12,"output_tokens":5}),
            ),
            (
                json!({"prompt_tokens_details":{"cached_tokens":22}}),
                json!({"input_tokens":20,"output_tokens":5}),
            ),
        ] {
            let mut reply = Reply::default();
            reply
                .accept(Api::Chat, &json!({"choices":[{"finish_reason":"stop"}]}))
                .unwrap();
            let mut usage = details;
            usage["prompt_tokens"] = json!(20);
            usage["completion_tokens"] = json!(5);
            reply
                .accept(Api::Chat, &json!({"choices":[],"usage":usage}))
                .unwrap();
            assert_usage(&reply, Api::Messages, expected);
        }
    }
}
