use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    path::Path,
};

pub(super) fn string<'a>(value: &'a Value, keys: &[&str]) -> &'a str {
    keys.iter()
        .find_map(|key| value[*key].as_str().filter(|s| !s.is_empty()))
        .unwrap_or("")
}

pub(super) fn timestamp(value: &Value) -> Option<u64> {
    if let Some(n) = value.as_f64().or_else(|| value.as_str()?.parse().ok()) {
        return (n.is_finite() && n >= 0.0).then(|| {
            if n < 10_000_000_000.0 {
                (n * 1000.0) as u64
            } else {
                n as u64
            }
        });
    }
    let date = value.as_str()?.parse::<toml::value::Datetime>().ok()?;
    let d = date.date?;
    let t = date.time?;
    let year = d.year as i64 - i64::from(d.month <= 2);
    let era = year.div_euclid(400);
    let y = year - era * 400;
    let month = d.month as i64 + if d.month > 2 { -3 } else { 9 };
    let days = era * 146097 + y * 365 + y / 4 - y / 100 + (153 * month + 2) / 5 + d.day as i64
        - 1
        - 719468;
    let offset = match date.offset? {
        toml::value::Offset::Z => 0,
        toml::value::Offset::Custom { minutes } => minutes as i64 * 60,
    };
    let seconds =
        days * 86400 + t.hour as i64 * 3600 + t.minute as i64 * 60 + t.second.unwrap_or(0) as i64
            - offset;
    (seconds >= 0).then(|| seconds as u64 * 1000 + t.nanosecond.unwrap_or(0) as u64 / 1_000_000)
}

pub(super) struct Transcript {
    pub title: String,
    pub cwd: String,
    pub native_id: String,
    pub created: u64,
    pub messages: Vec<Value>,
    pub(super) is_codex_rollout: bool,
    parents: HashMap<String, Option<String>>,
    owners: Vec<String>,
    sizes: Vec<usize>,
    bytes: usize,
    next_message: usize,
    context_edits: Vec<Value>,
    edit_bytes: usize,
    codex_turns: Vec<usize>,
    codex_assistant: Option<usize>,
    codex_calls: HashMap<String, usize>,
    leaf: Option<String>,
    default_time: u64,
    agent: String,
    root: Option<std::path::PathBuf>,
}

impl Transcript {
    pub fn new(agent: &str, time: u64, root: Option<&Path>) -> Self {
        Self {
            title: String::new(),
            cwd: String::new(),
            native_id: String::new(),
            created: time,
            messages: vec![],
            is_codex_rollout: false,
            parents: HashMap::new(),
            owners: vec![],
            sizes: vec![],
            bytes: 0,
            next_message: 0,
            context_edits: vec![],
            edit_bytes: 0,
            codex_turns: vec![],
            codex_assistant: None,
            codex_calls: HashMap::new(),
            leaf: None,
            default_time: time,
            agent: agent.into(),
            root: root.map(Path::to_owned),
        }
    }

    fn metadata(&mut self, value: &Value) {
        let cwd = string(
            value,
            &["cwd", "directory", "workspacePath", "workingDirectory"],
        );
        if !cwd.is_empty() {
            self.cwd = cwd.into();
        }
        if let Some(path) = value["directories"]
            .as_array()
            .and_then(|a| a.first())
            .and_then(Value::as_str)
        {
            self.cwd = path.into();
        }
        if let Some(path) = value["workspacePaths"]
            .as_array()
            .and_then(|a| a.first())
            .and_then(Value::as_str)
        {
            self.cwd = path.into();
        }
        let title = if matches!(
            string(value, &["type"]),
            "session" | "session_info" | "custom-title"
        ) {
            string(value, &["name", "customTitle", "title"])
        } else if value["messages"].is_array()
            || (value["role"].is_null() && value["type"].is_null() && value["message"].is_null())
        {
            string(value, &["title", "customTitle", "summary"])
        } else {
            ""
        };
        if !title.is_empty() {
            self.title = title.chars().take(120).collect();
        }
        let id = string(value, &["sessionId", "session_id"]);
        if !id.is_empty() {
            self.native_id = id.into();
        } else if value["directory"].is_string()
            && value["role"].is_null()
            && value["message"].is_null()
        {
            if let Some(id) = value["id"].as_str() {
                self.native_id = id.into();
            }
        }
        if let Some(time) = ["startTime", "createdAt", "created_at"]
            .iter()
            .find_map(|key| timestamp(&value[*key]))
        {
            self.created = time;
        }
    }

    fn set_title(&mut self, text: &str) {
        let text = text.trim();
        if self.title.is_empty()
            && ![
                "<environment_context>",
                "<user_instructions>",
                "# AGENTS.md instructions",
            ]
            .iter()
            .any(|prefix| text.starts_with(prefix))
        {
            self.title = text.chars().take(80).collect();
        }
    }

    pub fn push(&mut self, row: Value) -> Result<(), String> {
        self.push_row(row, false)
    }

    pub(super) fn push_codex_protocol(&mut self, row: Value) -> Result<(), String> {
        self.push_row(row, true)
    }

    fn push_row(&mut self, mut row: Value, codex_protocol: bool) -> Result<(), String> {
        if row["isSidechain"] == true || row["teamName"].is_string() {
            return Ok(());
        }
        self.metadata(&row);
        if row["type"] == "session_meta" {
            self.is_codex_rollout = true;
            self.metadata(&row["payload"]);
            self.native_id = string(&row["payload"], &["id", "session_id"]).into();
            if let Some(time) = timestamp(&row["payload"]["timestamp"]) {
                self.created = time;
            }
            return Ok(());
        }
        if row["type"] == "session" && row["id"].is_string() && row["message"].is_null() {
            if row["isSeeded"].is_boolean() && row["version"].as_u64().is_some_and(|v| v > 4) {
                return Err("此 DSH 历史格式较新，请升级 Lumo 后导入。".into());
            }
            self.native_id = string(&row, &["id"]).into();
            if let Some(time) = timestamp(&row["timestamp"]) {
                self.created = time;
            }
            return Ok(());
        }
        if let Some(set) = row.get("$set") {
            self.metadata(set);
            if set["messages"].is_array() {
                self.messages.clear();
                self.owners.clear();
                self.sizes.clear();
                self.bytes = 0;
                self.parents.clear();
                self.leaf = None;
                self.context_edits.clear();
                self.edit_bytes = 0;
                self.codex_turns.clear();
                self.end_codex_assistant();
                return self.push(row["$set"].take());
            }
        }
        if let Value::Array(messages) = &mut row {
            for message in std::mem::take(messages) {
                self.push(message)?;
            }
            return Ok(());
        }
        let nested = if row["messages"].is_array() {
            Some("messages")
        } else if row["history"].is_array() {
            Some("history")
        } else {
            None
        };
        if let Some(key) = nested {
            let Value::Array(messages) = row[key].take() else {
                unreachable!()
            };
            for message in messages {
                self.push(message)?;
            }
            return Ok(());
        }
        if let Some(rewind) = row["$rewindTo"].as_str() {
            if let Some(index) = self
                .messages
                .iter()
                .position(|m| m["sourceEntryId"] == rewind)
            {
                self.messages.truncate(index);
                self.owners.truncate(index);
                self.sizes.truncate(index);
                self.bytes = self.sizes.iter().sum();
            } else {
                return Err("历史回退边界不存在，未导入不完整分支".into());
            }
            return Ok(());
        }
        if let Some(patch) = row.get("$patch") {
            let mut updates = Vec::new();
            if patch["id"].is_string() {
                updates.push(patch.clone());
            }
            updates.extend(patch["updates"].as_array().into_iter().flatten().cloned());
            for update in updates {
                let id = string(&update, &["id"]);
                let index = self
                    .messages
                    .iter()
                    .position(|m| m["sourceEntryId"] == id)
                    .ok_or("历史更新的消息不存在")?;
                if let Some(content) = update.get("content") {
                    let mut blocks = blocks(content);
                    blocks.extend(
                        self.messages[index]["blocks"]
                            .as_array()
                            .into_iter()
                            .flatten()
                            .filter(|b| b["type"] != "text")
                            .cloned(),
                    );
                    self.messages[index]["blocks"] = json!(blocks);
                }
                if let Some(tools) = update["toolCalls"].as_array() {
                    for tool in tools {
                        self.messages[index]["blocks"]
                            .as_array_mut()
                            .unwrap()
                            .push(tool_block(tool));
                    }
                }
                self.compact(index)?;
            }
            if patch["removeIds"].is_array() || patch["orderIds"].is_array() {
                let removed = patch["removeIds"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str)
                    .collect::<HashSet<_>>();
                let order = patch["orderIds"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str)
                    .enumerate()
                    .map(|(i, id)| (id, i))
                    .collect::<HashMap<_, _>>();
                let mut rows = std::mem::take(&mut self.messages)
                    .into_iter()
                    .zip(std::mem::take(&mut self.owners))
                    .zip(std::mem::take(&mut self.sizes))
                    .filter(|((m, _), _)| {
                        !removed.contains(m["sourceEntryId"].as_str().unwrap_or(""))
                    })
                    .enumerate()
                    .collect::<Vec<_>>();
                rows.sort_by_key(|(original, ((m, _), _))| {
                    order
                        .get(m["sourceEntryId"].as_str().unwrap_or(""))
                        .map(|i| (1, *i))
                        .unwrap_or((0, *original))
                });
                for (_, ((message, owner), size)) in rows {
                    self.messages.push(message);
                    self.owners.push(owner);
                    self.sizes.push(size);
                }
                self.bytes = self.sizes.iter().sum();
            }
            return Ok(());
        }
        let owner = string(&row, &["uuid", "id"]).to_string();
        let parent = row.get("parentUuid").or_else(|| row.get("parentId"));
        if let Some(parent) = parent {
            if !owner.is_empty() {
                if self.parents.len() >= 100_000 && !self.parents.contains_key(&owner) {
                    return Err("会话分支索引过大，请分批导入。".into());
                }
                self.parents
                    .insert(owner.clone(), parent.as_str().map(String::from));
                self.leaf = Some(owner.clone());
            }
        }
        if row["type"] == "context_edit" {
            if owner.is_empty() || parent.is_none() || string(&row, &["targetId"]).is_empty() {
                return Err("历史上下文编辑缺少分支或目标标识".into());
            }
            self.edit_bytes = self.edit_bytes.saturating_add(row.to_string().len());
            if self.edit_bytes > 64 * 1024 * 1024 || self.context_edits.len() >= 100_000 {
                return Err("历史上下文编辑超过单次读取范围".into());
            }
            self.context_edits.push(row);
            return Ok(());
        }
        let time = ["timestamp", "time", "createdAt", "created_at"]
            .iter()
            .find_map(|key| timestamp(&row[*key]))
            .or_else(|| timestamp(&row["time"]["created"]))
            .unwrap_or(self.default_time);
        let mut codex_user_blocks = None;
        if row["type"] == "response_item" {
            self.is_codex_rollout = true;
            if row["payload"]["role"] == "user" {
                let content = super::codex::rollout_user_blocks(&row);
                if content.is_empty() {
                    return Ok(());
                }
                self.end_codex_assistant();
                codex_user_blocks = Some(content);
            }
            row = row["payload"].take();
            if row["role"] == "assistant"
                || matches!(
                    string(&row, &["type"]),
                    "function_call"
                        | "custom_tool_call"
                        | "function_call_output"
                        | "custom_tool_call_output"
                        | "reasoning"
                )
            {
                return self.push_codex_assistant(row, time, &owner);
            }
        } else if row["type"] == "user/message" {
            row = row["data"].clone();
            if !row.is_object() {
                return Err("DSH 历史用户消息格式无效".into());
            }
            row["role"] = json!("user");
        } else if row["type"] == "assistant/message" || row["type"] == "tool/result" {
            let role = if row["type"] == "tool/result" {
                "tool"
            } else {
                "assistant"
            };
            row = row["data"]["message"].clone();
            if !row.is_object() {
                return Err("DSH 历史消息格式无效".into());
            }
            row["role"] = json!(role);
        } else if matches!(
            string(&row["payload"], &["type"]),
            "user" | "assistant" | "tool_call" | "tool_result"
        ) {
            row = row["payload"].clone();
        }
        if row["type"] == "event_msg" && row["payload"]["type"] == "user_message" {
            self.end_codex_assistant();
            self.set_title(super::codex::user_text(string(
                &row["payload"],
                &["message", "text"],
            )));
            if self.codex_turns.len() >= 100_000 {
                return Err("历史轮次索引超过单次读取范围".into());
            }
            self.codex_turns.push(self.messages.len());
        }
        if row["type"] == "event_msg" && row["payload"]["type"] == "thread_rolled_back" {
            // Only explicit user-turn markers are safe; injected role=user records are not turn boundaries.
            let count = row["payload"]["num_turns"]
                .as_u64()
                .ok_or("历史回退轮次无效")?;
            let count = usize::try_from(count).map_err(|_| "历史回退轮次无效")?;
            let kept = self
                .codex_turns
                .len()
                .checked_sub(count)
                .ok_or("历史回退缺少轮次边界，请通过 Agent 导出后导入")?;
            if count > 0 {
                self.end_codex_assistant();
                let index = self.codex_turns[kept];
                self.messages.truncate(index);
                self.owners.truncate(index);
                self.sizes.truncate(index);
                self.bytes = self.sizes.iter().sum();
                self.codex_turns.truncate(kept);
            }
        }
        if row["type"] == "event_msg" && row["payload"]["type"] == "task_started" {
            self.end_codex_assistant();
        }
        if row["type"] == "event_msg" || row["type"] == "turn_context" {
            return Ok(());
        }
        let update = string(&row, &["sessionUpdate"]).to_string();
        if !update.is_empty() {
            let role = match update.as_str() {
                "user_message_chunk" => "user",
                "agent_message_chunk"
                | "agent_thought_chunk"
                | "tool_call"
                | "tool_call_update"
                | "plan" => "assistant",
                _ => return Ok(()),
            };
            let content = match update.as_str() {
                "agent_thought_chunk" => vec![
                    json!({"type":"thought","text":row["content"]["text"].as_str().unwrap_or("")}),
                ],
                "tool_call" | "tool_call_update" => vec![tool_block(&row)],
                "plan" => vec![json!({"type":"plan","text":row.to_string()})],
                _ => blocks(&row["content"]),
            };
            if self.messages.last().is_some_and(|m| m["role"] == role) {
                let index = self.messages.len() - 1;
                let target = self.messages[index]["blocks"].as_array_mut().unwrap();
                for block in content {
                    if block["type"] == "text" && target.last().is_some_and(|b| b["type"] == "text")
                    {
                        let last = target.last_mut().unwrap();
                        if let Value::String(text) = &mut last["text"] {
                            text.push_str(block["text"].as_str().unwrap_or(""));
                        }
                    } else {
                        target.push(block);
                    }
                }
                return self.compact(index);
            }
            return self.add(role, content, time, &owner);
        }
        let kind = string(&row, &["type"]).to_string();
        if matches!(
            kind.as_str(),
            "compaction" | "branch_summary" | "compacted" | "compact_boundary"
        ) {
            self.end_codex_assistant();
            let text = string(&row, &["summary", "message"]);
            if !text.is_empty() {
                self.add(
                    "assistant",
                    vec![json!({"type":"text","text":format!("[来源会话的压缩摘要]\n{text}")})],
                    time,
                    &owner,
                )?;
            }
            return Ok(());
        }
        if matches!(
            kind.as_str(),
            "function_call"
                | "function_call_output"
                | "custom_tool_call"
                | "custom_tool_call_output"
                | "commandExecution"
                | "fileChange"
                | "tool_result"
                | "tool_call"
        ) {
            return self.add("assistant", vec![tool_block(&row)], time, &owner);
        }
        let message = row.get("message").filter(|m| m.is_object()).unwrap_or(&row);
        let info = row.get("info").unwrap_or(&row);
        let role = string(message, &["role"]);
        let role = if role.is_empty() {
            string(info, &["role"])
        } else {
            role
        };
        let role = if role.is_empty() { kind.as_str() } else { role };
        let role = match role {
            "user" | "userMessage" => "user",
            "assistant" | "model" | "gemini" | "agentMessage" => "assistant",
            "tool" | "toolResult" => "assistant",
            _ => return Ok(()),
        };
        let content = message
            .get("content")
            .or_else(|| message.get("parts"))
            .or_else(|| row.get("parts"))
            .or_else(|| row.get("text"))
            .unwrap_or(&Value::Null);
        let mut content = if matches!(string(message, &["role"]), "tool" | "toolResult") {
            vec![tool_block(message)]
        } else if codex_protocol && kind == "userMessage" {
            super::codex::user_blocks(content)
        } else {
            codex_user_blocks.unwrap_or_else(|| blocks(content))
        };
        for tool in message["toolCalls"]
            .as_array()
            .or_else(|| message["tool_calls"].as_array())
            .into_iter()
            .flatten()
        {
            content.push(tool_block(tool));
        }
        for thought in message["thoughts"].as_array().into_iter().flatten() {
            content.push(
                json!({"type":"thought","text":string(thought,&["description","text","subject"])}),
            );
        }
        let before = self.messages.len();
        self.add(role, content, time, &owner)?;
        if self.messages.len() > before {
            if let Some(id) = message["id"].as_str() {
                self.messages.last_mut().unwrap()["sourceMessageId"] = json!(id);
            }
        }
        Ok(())
    }

    fn end_codex_assistant(&mut self) {
        self.codex_assistant = None;
        self.codex_calls.clear();
    }

    fn push_codex_assistant(
        &mut self,
        mut row: Value,
        time: u64,
        owner: &str,
    ) -> Result<(), String> {
        if self
            .codex_assistant
            .is_some_and(|index| index + 1 != self.messages.len())
        {
            self.end_codex_assistant();
        }
        match string(&row, &["type"]) {
            "function_call" | "custom_tool_call" => {
                let call_id = string(&row, &["call_id", "id"]).to_owned();
                let title = string(&row, &["name"]).to_owned();
                let input = if row["type"] == "function_call" {
                    let arguments = row["arguments"].take();
                    arguments
                        .as_str()
                        .and_then(|text| serde_json::from_str::<Value>(text).ok())
                        .unwrap_or(arguments)
                } else {
                    row["input"].take()
                };
                let data = json!({
                    "type": row["type"], "call_id": call_id, "name": title,
                    "namespace": row["namespace"], "input": input, "status": row["status"],
                });
                self.append_codex_blocks(vec![tool_block(&data)], time, owner)?;
                if !call_id.is_empty() {
                    let blocks = self.messages[self.codex_assistant.unwrap()]["blocks"]
                        .as_array()
                        .unwrap();
                    self.codex_calls.insert(call_id, blocks.len() - 1);
                }
                Ok(())
            }
            "function_call_output" | "custom_tool_call_output" => {
                let call_id = string(&row, &["call_id"]);
                if let Some(&position) = self.codex_calls.get(call_id) {
                    let index = self.codex_assistant.unwrap();
                    let call = &self.messages[index]["blocks"][position];
                    let inline = string(call, &["text"]);
                    let mut data: Value = if let (Some(root), Some(hash)) =
                        (&self.root, call["textSource"].as_str())
                    {
                        serde_json::from_str(&crate::transcript_payload::read(root, hash)?)
                    } else {
                        serde_json::from_str(inline)
                    }
                    .map_err(|err| err.to_string())?;
                    apply_codex_tool_output(&mut data, &mut row);
                    self.set_codex_block(index, position, tool_block(&data))
                } else {
                    let mut data =
                        json!({"type":"tool_result","call_id":call_id,"title":"工具调用结果"});
                    apply_codex_tool_output(&mut data, &mut row);
                    self.append_codex_blocks(vec![tool_block(&data)], time, owner)
                }
            }
            "reasoning" => {
                let summary = blocks(&row["summary"])
                    .into_iter()
                    .filter_map(|mut block| match block["text"].take() {
                        Value::String(text) => Some(text),
                        _ => None,
                    })
                    .collect::<Vec<_>>()
                    .join("\n");
                self.append_codex_blocks(
                    vec![json!({"type":"thought","text":summary})],
                    time,
                    owner,
                )
            }
            _ => self.append_codex_blocks(blocks(&row["content"]), time, owner),
        }
    }

    fn append_codex_blocks(
        &mut self,
        mut content: Vec<Value>,
        time: u64,
        owner: &str,
    ) -> Result<(), String> {
        if let Some(index) = self.codex_assistant {
            content.retain(|block| !string(block, &["text"]).is_empty());
            let start = self.messages[index]["blocks"].as_array().unwrap().len();
            for (offset, block) in content.into_iter().enumerate() {
                self.set_codex_block(index, start + offset, block)?;
            }
        } else {
            let index = self.messages.len();
            self.add("assistant", content, time, owner)?;
            if self.messages.len() > index {
                self.codex_assistant = Some(index);
            }
        }
        Ok(())
    }

    fn set_codex_block(
        &mut self,
        index: usize,
        position: usize,
        mut block: Value,
    ) -> Result<(), String> {
        let id = self.messages[index]["id"].as_str().unwrap();
        block["id"] = json!(format!("{id}-block-{position}"));
        if let Some(root) = &self.root {
            crate::transcript_payload::compact_block(root, &mut block)?;
        }
        let blocks = self.messages[index]["blocks"].as_array_mut().unwrap();
        let size = string(&block, &["text"]).len();
        let replaced = if position == blocks.len() {
            blocks.push(block);
            0
        } else {
            string(&std::mem::replace(&mut blocks[position], block), &["text"]).len()
        };
        self.set_size(index, self.sizes[index] - replaced + size)
    }

    fn add(
        &mut self,
        role: &str,
        mut content: Vec<Value>,
        time: u64,
        owner: &str,
    ) -> Result<(), String> {
        content.retain(|b| !b["text"].as_str().unwrap_or("").is_empty());
        if content.is_empty() {
            return Ok(());
        }
        if self.messages.len() >= 50_000 {
            return Err("单个会话消息过多，请选择较小的历史分支。".into());
        }
        if self.title.is_empty() && role == "user" {
            self.set_title(
                &content
                    .iter()
                    .filter(|b| b["type"] == "text")
                    .filter_map(|b| b["text"].as_str())
                    .collect::<Vec<_>>()
                    .join(" "),
            );
        }
        let index = self.messages.len();
        let n = self.next_message;
        self.next_message += 1;
        let tools = content
            .iter()
            .filter(|b| b["type"] == "tool")
            .filter_map(|b| serde_json::from_str::<Value>(b["text"].as_str()?).ok())
            .collect::<Vec<_>>();
        let calls = tools
            .iter()
            .filter(|t| {
                matches!(
                    string(t, &["type"]),
                    "tool_use" | "function_call" | "custom_tool_call"
                )
            })
            .filter_map(|t| t["id"].as_str().or_else(|| t["call_id"].as_str()))
            .collect::<Vec<_>>();
        let results = tools
            .iter()
            .filter_map(|t| {
                t["tool_use_id"]
                    .as_str()
                    .or_else(|| t["tool_call_id"].as_str())
                    .or_else(|| {
                        if matches!(
                            string(t, &["type"]),
                            "function_call_output" | "custom_tool_call_output"
                        ) {
                            t["call_id"].as_str()
                        } else {
                            None
                        }
                    })
            })
            .collect::<Vec<_>>();
        for (i, block) in content.iter_mut().enumerate() {
            block["id"] = json!(format!("history-block-{n}-{i}"));
        }
        self.messages.push(json!({"id":format!("history-message-{n}"),"sourceEntryId":owner,"sourceToolCalls":calls,"sourceToolResults":results,"role":role,"name":if role=="user" {"你"}else{&self.agent},"time":time,"blocks":content}));
        self.owners.push(owner.into());
        self.sizes.push(0);
        self.compact(index)
    }

    fn compact(&mut self, index: usize) -> Result<(), String> {
        let id = self.messages[index]["id"].as_str().unwrap().to_owned();
        for (i, block) in self.messages[index]["blocks"]
            .as_array_mut()
            .unwrap()
            .iter_mut()
            .enumerate()
        {
            block["id"] = json!(format!("{id}-block-{i}"));
        }
        if let Some(root) = &self.root {
            crate::transcript_payload::compact_message(root, &mut self.messages[index])?;
        }
        let size = self.messages[index]["blocks"]
            .as_array()
            .unwrap()
            .iter()
            .map(|b| b["text"].as_str().unwrap_or("").len())
            .sum::<usize>();
        self.set_size(index, size)
    }

    fn set_size(&mut self, index: usize, size: usize) -> Result<(), String> {
        self.bytes = self
            .bytes
            .saturating_sub(self.sizes[index])
            .saturating_add(size);
        self.sizes[index] = size;
        // shortcut: public text stays in the snapshot; add paging before raising the 64 MiB budget.
        if self.bytes > 64 * 1024 * 1024 {
            return Err("会话正文超过 64 MiB，请选择较小的历史分支。".into());
        }
        Ok(())
    }

    pub fn finish(mut self) -> Result<Self, String> {
        if let Some(leaf) = &self.leaf {
            let mut chain = HashSet::new();
            let mut current = Some(leaf.clone());
            while let Some(id) = current {
                if !chain.insert(id.clone()) {
                    return Err("会话分支存在循环，未导入。".into());
                }
                current = self.parents.get(&id).cloned().flatten();
            }
            let edits = std::mem::take(&mut self.context_edits)
                .into_iter()
                .filter(|edit| chain.contains(string(edit, &["id"])))
                .map(|mut edit| {
                    (
                        string(&edit, &["targetId"]).to_owned(),
                        edit["replacement"].take(),
                    )
                })
                .collect::<HashMap<_, _>>();
            for index in 0..self.messages.len() {
                if let Some(replacement) = edits.get(&self.owners[index]) {
                    self.messages[index]["blocks"] = json!(blocks(&replacement["content"]));
                    self.compact(index)?;
                }
            }
            let batches: HashSet<String> = self
                .messages
                .iter()
                .zip(&self.owners)
                .filter(|(_, owner)| chain.contains(*owner))
                .filter_map(|(m, _)| m["sourceMessageId"].as_str().map(String::from))
                .collect();
            let kept: HashSet<String> = self
                .messages
                .iter()
                .zip(&self.owners)
                .filter(|(m, owner)| {
                    chain.contains(*owner)
                        || m["sourceMessageId"]
                            .as_str()
                            .is_some_and(|id| batches.contains(id))
                })
                .map(|(_, owner)| owner.clone())
                .collect();
            let calls: HashSet<String> = self
                .messages
                .iter()
                .zip(&self.owners)
                .filter(|(_, owner)| kept.contains(*owner))
                .flat_map(|(m, _)| {
                    m["sourceToolCalls"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(|v| v.as_str().map(String::from))
                })
                .collect();
            self.messages = std::mem::take(&mut self.messages)
                .into_iter()
                .zip(&self.owners)
                .filter(|(message, owner)| {
                    owner.is_empty()
                        || !self.parents.contains_key(*owner)
                        || kept.contains(*owner)
                        || (self
                            .parents
                            .get(*owner)
                            .and_then(|p| p.as_ref())
                            .is_some_and(|p| kept.contains(p))
                            && message["sourceToolResults"]
                                .as_array()
                                .into_iter()
                                .flatten()
                                .any(|v| v.as_str().is_some_and(|id| calls.contains(id))))
                })
                .map(|(m, _)| m)
                .collect();
        }
        if self.messages.is_empty() {
            return Err("此会话没有可导入的聊天内容。".into());
        }
        Ok(self)
    }
}

fn apply_codex_tool_output(data: &mut Value, row: &mut Value) {
    let mut output = row["output"].take();
    let batched_exit_code = codex_batched_exit_code(&mut output);
    let exit_code = row["exit_code"]
        .as_i64()
        .or_else(|| row["exitCode"].as_i64())
        .or_else(|| output["exit_code"].as_i64())
        .or_else(|| output["exitCode"].as_i64())
        .or(batched_exit_code)
        .or_else(|| {
            let text = output.as_str()?.strip_prefix("Chunk ID:")?;
            text.lines()
                .take_while(|line| {
                    !line.starts_with("Output:") && !line.starts_with("Final output:")
                })
                .find_map(|line| {
                    line.strip_prefix("Process exited with code ")
                        .or_else(|| line.strip_prefix("Exit code: "))?
                        .trim()
                        .parse::<i64>()
                        .ok()
                })
        });
    let status = string(row, &["status"]);
    let failed = row["is_error"] == true
        || output["is_error"] == true
        || output["success"] == false
        || matches!(status, "failed" | "error")
        || exit_code.is_some_and(|code| code != 0);
    data["status"] = json!(if failed {
        "failed"
    } else if status == "cancelled" {
        "cancelled"
    } else {
        "completed"
    });
    data["is_error"] = json!(failed);
    if let Some(code) = exit_code {
        data["exitCode"] = json!(code);
    }
    data["output"] = output;
}

fn codex_batched_exit_code(output: &mut Value) -> Option<i64> {
    let mut exit_code = None;
    for part in output.as_array_mut()? {
        if part["type"] != "input_text" {
            continue;
        }
        let Some(mut command) = part["text"]
            .as_str()
            .filter(|text| text.trim_start().starts_with('{'))
            .and_then(|text| serde_json::from_str::<Value>(text).ok())
            .filter(|command| {
                command["chunk_id"].is_string()
                    && command["wall_time_seconds"].is_number()
                    && command["output"].is_string()
            })
        else {
            continue;
        };
        if let Some(code) = command["exit_code"].as_i64() {
            part["text"] = command["output"].take();
            if exit_code.unwrap_or(0) == 0 {
                exit_code = Some(code);
            }
        }
    }
    exit_code
}

fn tool_block(value: &Value) -> Value {
    let status = match string(value, &["status"]) {
        "completed" | "failed" | "error" | "cancelled" | "success" => string(value, &["status"]),
        "running" | "inProgress" | "in_progress" | "pending" => "cancelled",
        _ => "unknown",
    };
    json!({"type":"tool","text":value.to_string(),"title":string(value,&["title","name","toolName","type"]),"status":status})
}

pub(super) fn blocks(value: &Value) -> Vec<Value> {
    if let Some(text) = value.as_str() {
        return vec![json!({"type":"text","text":text})];
    }
    if let Some(array) = value.as_array() {
        return array.iter().flat_map(blocks).collect();
    }
    if !value.is_object() {
        return vec![];
    }
    let kind = string(value, &["type"]);
    if matches!(kind, "thinking" | "reasoning" | "thought") {
        return vec![json!({"type":"thought","text":string(value,&["thinking","text"])})];
    }
    if matches!(
        kind,
        "tool_use"
            | "tool_result"
            | "tool"
            | "tool-call"
            | "toolCall"
            | "function_call"
            | "function_call_output"
    ) || value.get("functionCall").is_some()
        || value.get("functionResponse").is_some()
    {
        return vec![tool_block(value)];
    }
    if is_image(value) {
        return vec![json!({"type":"log","text":"[历史图片：请从来源会话查看原始附件]"})];
    }
    value["text"]
        .as_str()
        .map(|text| vec![json!({"type":"text","text":text})])
        .unwrap_or_default()
}

pub(super) fn is_image(value: &Value) -> bool {
    matches!(
        string(value, &["type"]),
        "image" | "input_image" | "image_url" | "local_image" | "localImage"
    ) || value.get("inlineData").is_some()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn timestamp_preserves_offsets_and_fractional_seconds() {
        assert_eq!(
            timestamp(&json!("2026-12-15T08:30:00.123+08:00")),
            timestamp(&json!("2026-12-15T00:30:00.123Z"))
        );
        assert_eq!(timestamp(&json!("1970-01-01T00:00:01Z")), Some(1000));
        assert_eq!(timestamp(&json!("bad")), None);
    }
    #[test]
    fn selects_pi_and_claude_branches_without_replaying_tools() {
        let mut p = Transcript::new("Pi", 1, None);
        for row in [
            json!({"id":"u","parentId":null,"message":{"role":"user","content":"task"}}),
            json!({"id":"a","parentId":"u","message":{"role":"assistant","content":"discarded branch"}}),
            json!({"id":"b","parentId":"u","message":{"role":"assistant","content":[{"type":"text","text":"kept branch"},{"type":"tool_use","id":"call","name":"shell","input":{"command":"never execute"}}]}}),
        ] {
            p.push(row).unwrap();
        }
        let p = p.finish().unwrap();
        assert_eq!(p.messages.len(), 2);
        let raw = serde_json::to_string(&p.messages).unwrap();
        assert!(!raw.contains("discarded branch"));
        assert!(raw.contains("never execute"));
        assert!(!raw.contains("approval"));
        assert!(p.messages.iter().all(|m| m.get("runId").is_none()));
    }
    #[test]
    fn acp_history_keeps_turns_and_deltas_and_gemini_patches() {
        let mut p = Transcript::new("ACP", 1, None);
        for (role, text) in [
            ("user_message_chunk", "question"),
            ("agent_message_chunk", "an"),
            ("agent_message_chunk", "swer"),
            ("user_message_chunk", "next"),
        ] {
            p.push(json!({"sessionUpdate":role,"content":{"type":"text","text":text}}))
                .unwrap();
        }
        assert_eq!(p.messages.len(), 3);
        assert_eq!(p.messages[1]["blocks"][0]["text"], "answer");
        let mut p = Transcript::new("Gemini", 1, None);
        p.push(json!({"id":"a","type":"gemini","content":"old"}))
            .unwrap();
        p.push(json!({"$patch":{"id":"a","content":"new"}}))
            .unwrap();
        assert_eq!(p.messages[0]["blocks"][0]["text"], "new");
    }

    #[test]
    fn gemini_remove_reorder_and_rewind_keep_unique_lumo_message_ids() {
        let mut p = Transcript::new("Gemini", 1, None);
        for id in ["u", "a", "b"] {
            p.push(json!({"id":id,"type":"user","content":id})).unwrap();
        }
        p.push(json!({"$patch":{"removeIds":["a"],"orderIds":["b","u"]}}))
            .unwrap();
        assert_eq!(
            p.messages
                .iter()
                .map(|m| m["sourceEntryId"].as_str().unwrap())
                .collect::<Vec<_>>(),
            vec!["b", "u"]
        );
        p.push(json!({"id":"c","type":"gemini","content":"answer"}))
            .unwrap();
        assert_eq!(
            p.messages
                .iter()
                .map(|m| m["id"].as_str())
                .collect::<HashSet<_>>()
                .len(),
            3
        );
        p.push(json!({"$rewindTo":"u"})).unwrap();
        assert_eq!(p.messages.len(), 1);
        p.push(json!({"id":"d","type":"gemini","content":"new answer"}))
            .unwrap();
        assert_eq!(
            p.messages
                .iter()
                .map(|m| m["id"].as_str())
                .collect::<HashSet<_>>()
                .len(),
            2
        );
    }

    #[test]
    fn public_text_budget_fails_before_publishing_partial_history() {
        let mut p = Transcript::new("fixture", 1, None);
        p.bytes = 64 * 1024 * 1024;
        assert!(p
            .push(json!({"role":"user","content":"over budget"}))
            .is_err());
    }
}
