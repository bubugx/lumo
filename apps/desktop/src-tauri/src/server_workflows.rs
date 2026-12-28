//! The standalone Host owns graph progress and dispatches each node through the durable queue.
use crate::{
    host_snapshot,
    host_store::{self, HostStore},
    management_tools::native::workflows,
    personal_tools::{entries, record, required},
    remote_tasks::{self, Caller},
    server_remote::workbench::{lookup, read},
    worker_host::{Host, Services},
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::LazyLock,
    time::Duration,
};

const PLUGIN: &str = "lumo.workflow-studio";
const MAX_OUTPUT: usize = 16_000;
const MAX_INPUT: usize = 24_000;
static GATE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

pub(crate) fn schema(store: &HostStore) -> Result<(), String> {
    store
        .connection()?
        .execute_batch(
            "CREATE TABLE IF NOT EXISTS server_workflows (
            id TEXT PRIMARY KEY, session_id TEXT NOT NULL, status TEXT NOT NULL,
            updated INTEGER NOT NULL, document TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS server_workflows_status ON server_workflows(status, updated);",
        )
        .map_err(database)
}

fn database(error: impl std::fmt::Display) -> String {
    format!("工作流存储：{error}")
}

pub(crate) fn enabled(snapshot: &Value) -> bool {
    record(snapshot, "plugins", &json!(PLUGIN)).is_some_and(|plugin| {
        crate::server_plugins::enabled(plugin)
            && entries(&plugin["manifest"], "permissions").any(|value| value == "storage")
    })
}

fn tail(text: &str, bytes: usize) -> &str {
    &text[text.ceil_char_boundary(text.len().saturating_sub(bytes))..]
}

#[derive(Deserialize, Serialize)]
struct Job {
    id: String,
    request_hash: String,
    session: String,
    workspace: String,
    name: String,
    status: String,
    definitions: BTreeMap<String, Value>,
    frames: Vec<Frame>,
    variables: BTreeMap<String, String>,
    source: Value,
    steps: Vec<Value>,
    max_steps: usize,
    output: Option<String>,
    error: Option<String>,
}

#[derive(Deserialize, Serialize)]
struct Frame {
    workflow: String,
    input: String,
    inherited: BTreeSet<String>,
    current: Option<String>,
    completed: BTreeMap<String, Option<Outcome>>,
    named: BTreeMap<String, String>,
    previous: String,
    review: String,
    output: String,
    steps: usize,
    pending: Option<Pending>,
    #[serde(default)]
    parallel_runs: BTreeMap<String, Pending>,
}

#[derive(Clone, Deserialize, Serialize)]
struct Outcome {
    output: String,
    targets: Vec<String>,
}

#[derive(Clone, Deserialize, Serialize)]
enum Pending {
    Child,
    Question(Value),
    Submit(Value),
    Running {
        run: String,
        task: String,
        session: String,
    },
}

fn destinations(node: &Value, port: &str) -> Vec<String> {
    if let Some(route) = node["routes"][port].as_array() {
        return route
            .iter()
            .filter_map(Value::as_str)
            .map(str::to_owned)
            .collect();
    }
    let target = if let Some(id) = port.strip_prefix("choice:") {
        record(node, "choices", &json!(id)).map(|choice| &choice["next"])
    } else {
        node.get(port)
    };
    vec![target
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned()]
}

fn successors(node: &Value) -> BTreeSet<String> {
    let ports = match (node["kind"].as_str(), node["askMode"].as_str()) {
        (Some("review"), _) | (Some("ask"), Some("confirm")) => vec!["pass".into(), "fail".into()],
        (Some("ask"), Some("choice")) => entries(node, "choices")
            .filter_map(|choice| choice["id"].as_str())
            .map(|id| format!("choice:{id}"))
            .collect(),
        _ => vec!["next".into()],
    };
    ports
        .iter()
        .flat_map(|port| destinations(node, port))
        .filter(|id| !id.is_empty())
        .collect()
}

fn parallel(definition: &Value) -> bool {
    entries(definition, "nodes").any(|node| {
        node["routes"]
            .as_object()
            .is_some_and(|routes| !routes.is_empty())
    })
}

impl Frame {
    fn new(definition: &Value, input: String, inherited: BTreeSet<String>) -> Result<Self, String> {
        Ok(Self {
            workflow: required(definition, "id")?.to_owned(),
            input,
            inherited,
            current: (!parallel(definition))
                .then(|| definition["start"].as_str().unwrap_or_default().into()),
            completed: BTreeMap::new(),
            named: BTreeMap::new(),
            previous: String::new(),
            review: String::new(),
            output: String::new(),
            steps: 0,
            pending: None,
            parallel_runs: BTreeMap::new(),
        })
    }

    fn select(&mut self, definition: &Value) -> Result<Option<Value>, String> {
        if !parallel(definition) {
            return self
                .current
                .as_ref()
                .map(|id| {
                    record(definition, "nodes", &json!(id))
                        .cloned()
                        .ok_or("工作流节点已移除".into())
                })
                .transpose();
        }
        // Resolve non-selected paths before their joins. A selected node runs once,
        // after all possible parents have either produced output or been skipped.
        loop {
            let mut progressed = false;
            for node in entries(definition, "nodes") {
                let id = required(node, "id")?;
                if self.completed.contains_key(id) || self.parallel_runs.contains_key(id) {
                    continue;
                }
                let parents: Vec<_> = entries(definition, "nodes")
                    .filter(|parent| successors(parent).contains(id))
                    .collect();
                if parents.iter().any(|parent| {
                    !self
                        .completed
                        .contains_key(parent["id"].as_str().unwrap_or_default())
                }) {
                    continue;
                }
                let inputs: Vec<_> = parents
                    .into_iter()
                    .filter_map(|parent| {
                        let outcome = self.completed.get(parent["id"].as_str()?)?.as_ref()?;
                        outcome
                            .targets
                            .iter()
                            .any(|target| target == id)
                            .then_some((parent, outcome))
                    })
                    .collect();
                if inputs.is_empty() && node["id"] != definition["start"] {
                    self.completed.insert(id.to_owned(), None);
                    progressed = true;
                    continue;
                }
                self.previous = if inputs.len() == 1 {
                    inputs[0].1.output.clone()
                } else {
                    inputs
                        .iter()
                        .map(|(parent, outcome)| {
                            format!(
                                "【{}】\n{}",
                                parent["name"].as_str().unwrap_or_default(),
                                tail(&outcome.output, MAX_OUTPUT / inputs.len())
                            )
                        })
                        .collect::<Vec<_>>()
                        .join("\n\n")
                };
                self.review = inputs
                    .iter()
                    .filter(|(parent, _)| parent["kind"] == "review")
                    .map(|(_, outcome)| outcome.output.as_str())
                    .collect::<Vec<_>>()
                    .join("\n\n");
                self.current = Some(id.to_owned());
                return Ok(Some(node.clone()));
            }
            if self.completed.len() == entries(definition, "nodes").count() {
                self.output = entries(definition, "nodes")
                    .filter_map(|node| {
                        self.completed
                            .get(node["id"].as_str()?)?
                            .as_ref()
                            .filter(|outcome| outcome.targets.is_empty())
                            .map(|outcome| outcome.output.as_str())
                            .filter(|text| !text.is_empty())
                    })
                    .collect::<Vec<_>>()
                    .join("\n\n");
                return Ok(None);
            }
            if !progressed {
                if !self.parallel_runs.is_empty() {
                    return Ok(None);
                }
                return Err("工作流依赖无法继续".into());
            }
        }
    }
}

impl Job {
    fn view(&self) -> Value {
        let question = self.frames.last().and_then(|frame| match &frame.pending {
            Some(Pending::Question(question)) => Some(question),
            _ => None,
        });
        json!({
            "id":self.id,"sessionId":self.session,"workspaceId":self.workspace,
            "name":self.name,
            "status":self.status,"steps":self.steps,"output":self.output,"error":self.error,"question":question
        })
    }

    fn node(&self) -> Result<&Value, String> {
        let frame = self.frames.last().ok_or("工作流进度不可用")?;
        record(
            &self.definitions[&frame.workflow],
            "nodes",
            &json!(frame.current),
        )
        .ok_or_else(|| "工作流节点不存在".into())
    }

    fn complete(&mut self, output: &str, port: &str) -> Result<(), String> {
        let node = self.node()?.clone();
        let mut targets = destinations(&node, port);
        if port == "fail" && targets.iter().any(String::is_empty) {
            return Err(format!(
                "「{}」未通过，工作流已停止",
                node["name"].as_str().unwrap_or_default()
            ));
        }
        targets.retain(|target| !target.is_empty());
        let frame = self.frames.last_mut().ok_or("工作流进度不可用")?;
        let id = required(&node, "id")?;
        let output = tail(output, MAX_OUTPUT).to_owned();
        if let Some(key) = node["outputKey"].as_str().filter(|key| !key.is_empty()) {
            frame.named.insert(key.into(), output.clone());
        }
        if let Some(key) = node["shareKey"].as_str().filter(|key| !key.is_empty()) {
            self.variables.insert(key.into(), output.clone());
        }
        if !output.is_empty() {
            frame.output.clone_from(&output);
        }
        if node["kind"] == "review" {
            frame.review.clone_from(&output);
        } else {
            frame.previous.clone_from(&output);
            frame.review.clear();
        }
        if let Some(step) = self.steps.iter_mut().rev().find(|step| {
            step["nodeId"] == id
                && step["depth"].as_u64() == Some(self.frames.len() as u64)
                && step["status"] != "completed"
        }) {
            step["status"] = json!("completed");
        }
        let frame = self.frames.last_mut().ok_or("工作流进度不可用")?;
        frame.completed.insert(
            id.into(),
            Some(Outcome {
                output,
                targets: targets.clone(),
            }),
        );
        frame.current = targets.into_iter().next();
        frame.pending = None;
        Ok(())
    }
}

fn save(db: &Connection, job: &Job) -> Result<(), String> {
    let document = serde_json::to_string(job).map_err(database)?;
    db.execute(
        "INSERT INTO server_workflows(id,session_id,status,updated,document) VALUES(?1,?2,?3,?4,?5)
         ON CONFLICT(id) DO UPDATE SET status=excluded.status,updated=excluded.updated,document=excluded.document",
        params![job.id, job.session, job.status, host_store::now() as i64, document],
    ).map_err(database)?;
    Ok(())
}

fn load(db: &Connection, id: &str) -> Result<Option<Job>, String> {
    db.query_row(
        "SELECT document FROM server_workflows WHERE id=?1",
        [id],
        |row| row.get::<_, String>(0),
    )
    .optional()
    .map_err(database)?
    .map(|text| serde_json::from_str(&text).map_err(database))
    .transpose()
}

fn collect(
    library: &[Value],
    definition: &Value,
    snapshot: &Value,
    session: &Value,
    definitions: &mut BTreeMap<String, Value>,
) -> Result<(), String> {
    let id = required(definition, "id")?;
    if definitions.contains_key(id) {
        return Ok(());
    }
    workflows::validate(definition, snapshot, session)?;
    definitions.insert(id.into(), definition.clone());
    for node in entries(definition, "nodes").filter(|node| node["kind"] == "workflow") {
        let child = library
            .iter()
            .find(|item| item["id"] == node["childId"])
            .ok_or("子工作流不存在")?;
        collect(library, child, snapshot, session, definitions)?;
    }
    Ok(())
}

fn answer(job: &mut Job, args: &Value) -> Result<(), String> {
    let node = job.node()?.clone();
    let Some(Pending::Question(question)) =
        job.frames.last().and_then(|frame| frame.pending.as_ref())
    else {
        return Err("工作流当前没有等待回答的问题".into());
    };
    if question["id"] != args["questionId"] {
        return Err("问题已更新，请重新读取".into());
    }
    let mut port = "next".to_owned();
    let output = match node["askMode"].as_str() {
        Some("confirm") => {
            let approved = args["approved"].as_bool().ok_or("请确认或拒绝")?;
            port = if approved { "pass" } else { "fail" }.into();
            args["text"]
                .as_str()
                .unwrap_or(if approved { "已确认" } else { "已拒绝" })
                .to_owned()
        }
        Some("choice" | "multiple") => {
            let ids = args["choiceIds"]
                .as_array()
                .filter(|ids| !ids.is_empty() && ids.len() <= 4)
                .ok_or("请选择有效的工作流选项")?;
            let selected: Vec<_> = entries(&node, "choices")
                .filter(|choice| ids.contains(&choice["id"]))
                .collect();
            if selected.len() != ids.len() || (node["askMode"] == "choice" && ids.len() != 1) {
                return Err("请选择有效的工作流选项".into());
            }
            if node["askMode"] == "choice" {
                port = format!("choice:{}", required(selected[0], "id")?);
            }
            selected
                .iter()
                .filter_map(|choice| choice["label"].as_str())
                .collect::<Vec<_>>()
                .join("、")
        }
        _ => required(args, "text")?.to_owned(),
    };
    job.status = "active".into();
    if let Err(error) = job.complete(&output, &port) {
        job.status = "failed".into();
        job.error = Some(error);
    }
    Ok(())
}

pub(crate) async fn request(app: &Host, method: &str, args: Value) -> Result<Value, String> {
    let _gate = GATE.lock().await;
    let method = method.to_owned();
    let result = read(app, move |file, store| {
        let db = store.connection()?;
        if method == "runs" {
            let session = args["sessionId"].as_str().unwrap_or_default();
            let mut query = db.prepare("SELECT document FROM server_workflows
                WHERE (?1='' OR session_id=?1) ORDER BY updated DESC LIMIT 20").map_err(database)?;
            let jobs = query.query_map([session], |row| row.get::<_, String>(0)).map_err(database)?;
            let items = jobs.map(|raw| {
                let job: Job = serde_json::from_str(&raw.map_err(database)?).map_err(database)?;
                Ok(json!({"id":job.id,"sessionId":job.session,"status":job.status,
                    "name":job.name,"steps":job.steps.len()}))
            }).collect::<Result<Vec<_>, String>>()?;
            return Ok(json!({"items":items}));
        }
        if !matches!(method.as_str(), "list" | "get" | "create" | "update" | "delete" | "start") {
            let mut job = load(&db, required(&args, "id")?)?.ok_or("工作流运行不存在")?;
            match method.as_str() {
                "status" => return Ok(job.view()),
                "answer" if job.status == "waiting" => answer(&mut job, &args)?,
                "pause" if job.status == "active" => job.status = "paused".into(),
                "resume" if job.status == "paused" => job.status = "active".into(),
                "cancel" if matches!(job.status.as_str(), "active" | "waiting" | "paused") => job.status = "cancelling".into(),
                "cancel" if matches!(job.status.as_str(), "cancelling" | "cancelled") => return Ok(job.view()),
                _ => return Err("当前工作流状态不允许该操作".into()),
            }
            save(&db, &job)?;
            return Ok(job.view());
        }
        let root = file.parent().ok_or("应用目录不可用")?;
        let mut snapshot = host_snapshot::load_compact(file, store)?;
        if !enabled(&snapshot) {
            return Err("工作流 Server 后端未启用".into());
        }
        if matches!(method.as_str(), "list" | "get") {
            return workflows::execute(root, store, &snapshot, "", None, &format!("workflow_{method}"), &args);
        }
        let session = required(&args, "sessionId")?;
        let source = lookup(&snapshot, session)?.clone();
        if source["archivedAt"].is_number() {
            return Err("来源会话已归档".into());
        }
        let request = required(&args, "requestId")?;
        host_store::valid_id(request)?;
        let request_hash = host_store::fingerprint(&args);
        let id = format!("workflow-{}", host_store::fingerprint(&json!([session,request])));
        let workspace = source["workspaceId"].as_str().unwrap_or_default().to_owned();
        if !workspace.is_empty() {
            remote_tasks::composer::refresh_resources(&mut snapshot, &workspace)?;
        }
        if method != "start" {
            let mut input = args.clone();
            let object = input.as_object_mut().ok_or("工作流参数无效")?;
            object.remove("sessionId");
            object.remove("requestId");
            return workflows::execute(root, store, &snapshot, session, Some(&id), &format!("workflow_{method}"), &input);
        }
        if let Some(job) = load(&db, &id)? {
            if request_hash != job.request_hash {
                return Err("相同请求标识已用于不同工作流参数".into());
            }
            return Ok(job.view());
        }
        let input = args["text"].as_str().filter(|text| text.len() <= MAX_INPUT).ok_or("工作流输入无效")?;
        let library = workflows::definitions(root)?;
        let workflow = library.iter().find(|item| item["id"] == args["workflowId"]).ok_or("工作流不存在")?;
        workflows::child_library(&library, workflow, &mut vec![], &mut 0)?;
        let mut definitions = BTreeMap::new();
        collect(&library, workflow, &snapshot, &source, &mut definitions)?;
        let job = Job {
            id, request_hash, status:"active".into(), session:session.into(), workspace, name:required(workflow,"name")?.into(),
            definitions, frames:vec![Frame::new(workflow, input.into(), BTreeSet::new())?],
            variables:BTreeMap::new(),
            source:json!({"agentId":source["agentId"],"profileId":source["profileId"],
                "nativeModel":source["nativeModel"],"providerInstanceId":source["providerInstanceId"],
                "reasoningEffort":source["reasoningEffort"]}),
            steps:Vec::new(), max_steps:workflow["maxSteps"].as_u64().unwrap_or(0) as usize,
            output:None, error:None,
        };
        save(&db, &job)?;
        Ok(job.view())
    }).await?;
    app.publish(vec![]);
    Ok(result)
}

fn prompt(node: &Value, frame: &Frame, variables: &BTreeMap<String, String>) -> String {
    static TOKENS: LazyLock<regex::Regex> = LazyLock::new(|| {
        regex::Regex::new(r"\{\{\s*(input|previous|(?:outputs|context)\.[A-Za-z0-9_-]+)\s*\}\}")
            .expect("workflow token pattern")
    });
    TOKENS
        .replace_all(
            node["prompt"].as_str().unwrap_or_default(),
            |capture: &regex::Captures<'_>| {
                let token = &capture[1];
                let text = match token {
                    "input" => Some(frame.input.as_str()),
                    "previous" => Some(frame.previous.as_str()),
                    _ => token.split_once('.').and_then(|(scope, key)| {
                        if scope == "outputs" {
                            frame.named.get(key)
                        } else {
                            variables.get(key)
                        }
                        .map(String::as_str)
                    }),
                };
                text.map(|text| tail(text, MAX_OUTPUT).to_owned())
                    .unwrap_or_else(|| format!("（{token} 尚无值）"))
            },
        )
        .into_owned()
}

fn resources(frame: &Frame, definition: &Value, node: &Value) -> BTreeSet<String> {
    let mut resources = frame.inherited.clone();
    for (value, keys) in [
        (definition, &["knowledgeIds"][..]),
        (node, &["knowledgeIds", "skillIds", "mcpIds"][..]),
    ] {
        for key in keys {
            resources.extend(
                entries(value, key)
                    .filter_map(Value::as_str)
                    .map(str::to_owned),
            );
        }
    }
    if let Some(id) = node["tool"]["resourceId"].as_str() {
        resources.insert(id.into());
    }
    resources
}

fn next(job: &mut Job, snapshot: &Value) -> Result<bool, String> {
    let frame = job.frames.last_mut().ok_or("工作流进度不可用")?;
    let definition = &job.definitions[&frame.workflow];
    if frame.parallel_runs.len() >= 8 {
        return Ok(false);
    }
    let Some(node) = frame.select(definition)? else {
        if !frame.parallel_runs.is_empty() {
            return Ok(false);
        }
        let output = tail(&frame.output, MAX_OUTPUT).to_owned();
        job.frames.pop();
        if job.frames.is_empty() {
            job.status = "completed".into();
            job.output = Some(output);
        } else {
            job.complete(&output, "next")?;
        }
        return Ok(true);
    };
    if job.steps.len() >= job.max_steps
        || frame.steps >= definition["maxSteps"].as_u64().unwrap_or_default() as usize
    {
        return Err("已达到工作流步数上限".into());
    }
    frame.steps += 1;
    let request_id = format!("{}-{}", job.id, job.steps.len() + 1);
    job.steps.push(json!({"id":request_id,"workflowId":definition["id"],"workflowName":definition["name"],
        "nodeId":node["id"],"name":node["name"],"kind":node["kind"],"depth":job.frames.len(),"status":"running"}));
    let frame = job.frames.last_mut().ok_or("工作流进度不可用")?;
    let text = prompt(&node, frame, &job.variables);
    let bound = resources(frame, definition, &node);
    if node["kind"] == "ask" {
        frame.pending = Some(Pending::Question(json!({
            "id":request_id,"workflowName":definition["name"],"nodeName":node["name"],
            "prompt":tail(&text, MAX_INPUT),"mode":node["askMode"],"choices":node["choices"]
        })));
        job.status = "waiting".into();
        return Ok(true);
    }
    if node["kind"] == "workflow" {
        let id = required(&node, "childId")?;
        let inherited = Frame::new(
            &job.definitions[id],
            if text.trim().is_empty() {
                if frame.previous.is_empty() {
                    frame.input.clone()
                } else {
                    frame.previous.clone()
                }
            } else {
                tail(&text, MAX_INPUT).into()
            },
            bound,
        )?;
        frame.pending = Some(Pending::Child);
        job.frames.push(inherited);
        return Ok(true);
    }
    let role = node["roleId"]
        .as_str()
        .filter(|id| !id.is_empty())
        .map(|id| {
            record(snapshot, "roles", &json!(id))
                .filter(|role| !role["archivedAt"].is_number())
                .ok_or("工作流角色已移除或归档")
        })
        .transpose()?;
    let binding = role.unwrap_or(&job.source);
    let agent = node["agentId"]
        .as_str()
        .filter(|id| !id.is_empty())
        .or_else(|| binding["agentId"].as_str())
        .ok_or("工作流 Agent 不可用")?;
    let mut instruction = format!(
        "当前工作流节点：{}\n工作流请求：\n{}\n上一节点输出：\n{}\n最近审核意见：\n{}\n本节点任务：\n{}",
        required(&node, "name")?, tail(&frame.input,MAX_INPUT), tail(&frame.previous,MAX_OUTPUT),
        tail(&frame.review,4000), tail(&text,16000)
    );
    if let Some(role) = role {
        instruction.push_str(&format!(
            "\n角色职责：\n{}",
            tail(role["identity"].as_str().unwrap_or_default(), 6000)
        ));
    }
    if let Some(tool) = node.get("tool").filter(|tool| tool.is_object()) {
        instruction.push_str(&format!(
            "\n调用 MCP 服务 {} 的工具 {}，取得成功回执再交接。",
            tool["server"], tool["name"]
        ));
    }
    if node["kind"] == "review" {
        instruction.push_str(
            "\n最终答复的最后一行必须是 WORKFLOW_DECISION: PASS 或 WORKFLOW_DECISION: FAIL。",
        );
    }
    let mut request = json!({"requestId":request_id,"workspaceId":job.workspace,"text":instruction,
        "agentId":agent,"mentionIds":bound.iter().map(|id|format!("resource:{id}")).collect::<Vec<_>>()});
    if let Some(model) = node["model"]["id"]
        .as_str()
        .filter(|model| !model.is_empty())
    {
        request["nativeModel"] = json!(model);
    } else if binding["agentId"] == agent {
        for field in [
            "profileId",
            "nativeModel",
            "providerInstanceId",
            "reasoningEffort",
        ] {
            if binding[field]
                .as_str()
                .is_some_and(|value| !value.is_empty())
            {
                request[field] = binding[field].clone();
            }
        }
    }
    frame.pending = Some(Pending::Submit(request));
    Ok(true)
}

fn tool_result(store: &HostStore, run: &str, tool: &Value) -> Result<String, String> {
    let db = store.connection()?;
    let mut query = db.prepare(
        "SELECT data FROM host_events WHERE command_id=?1 AND kind='agent.tool' ORDER BY sequence DESC"
    ).map_err(database)?;
    let rows = query
        .query_map([run], |row| row.get::<_, String>(0))
        .map_err(database)?;
    let qualified = format!(
        "mcp__{}__{}",
        required(tool, "server")?,
        required(tool, "name")?
    );
    for row in rows {
        let data: Value = serde_json::from_str(&row.map_err(database)?).map_err(database)?;
        let same = (data["type"] == "mcpToolCall"
            && data["server"] == tool["server"]
            && data["tool"] == tool["name"])
            || [&data["name"], &data["title"], &data["rawInput"]["name"]]
                .into_iter()
                .any(|name| name == &qualified);
        if !same
            || !data["status"]
                .as_str()
                .is_some_and(|status| status.eq_ignore_ascii_case("completed"))
        {
            continue;
        }
        if let Some(result) = ["result", "output", "rawOutput", "content"]
            .iter()
            .filter_map(|key| data.get(*key))
            .find(|result| !result.is_null())
            .filter(|result| result["isError"] != true && result["is_error"] != true)
        {
            return Ok(result
                .as_str()
                .map(str::to_owned)
                .unwrap_or_else(|| result.to_string()));
        }
    }
    Err("未收到工作流 MCP 工具的成功回执".into())
}

async fn stop_nodes(app: &Host, job: &Job) -> Result<(), String> {
    let mut runs = Vec::new();
    for pending in job
        .frames
        .iter()
        .flat_map(|frame| frame.pending.iter().chain(frame.parallel_runs.values()))
    {
        match pending {
            Pending::Running { run, task, .. } => runs.push((run.clone(), task.clone())),
            Pending::Submit(request) => {
                // The process can stop between accepting the native node and saving its ID.
                let id = host_store::fingerprint(
                    &json!({"room":"local-host","request":request["requestId"]}),
                );
                runs.push((format!("remote-run-{id}"), id));
            }
            _ => {}
        }
    }
    for (run, task) in runs {
        let result = node_status(app, &run).await?;
        if matches!(
            result["status"].as_str(),
            Some("queued" | "running" | "approval")
        ) {
            remote_tasks::dispatch(app, Caller::Local, "native_stop", json!({"id":task})).await?;
        }
    }
    Ok(())
}

async fn node_status(app: &Host, run: &str) -> Result<Value, String> {
    let result = remote_tasks::dispatch(
        app,
        Caller::Local,
        "native_run_status",
        json!({"runId":run}),
    )
    .await?;
    Ok(result["tasks"][0].clone())
}

async fn settle(
    app: &Host,
    run: &str,
    node: &Value,
) -> Result<Option<(String, &'static str)>, String> {
    let task = node_status(app, run).await?;
    match task["status"].as_str() {
        Some("queued" | "running" | "approval") => return Ok(None),
        Some("completed") => {}
        _ => {
            return Err(format!(
                "节点「{}」执行结束，结果需核对：{}",
                node["name"], task["status"]
            ))
        }
    }
    let output = task["result"]["text"].as_str().unwrap_or_default();
    if node["kind"] == "review" {
        let (body, decision) = output
            .trim_end()
            .rsplit_once('\n')
            .unwrap_or(("", output.trim()));
        let port = match decision.trim() {
            "WORKFLOW_DECISION: PASS" => "pass",
            "WORKFLOW_DECISION: FAIL" => "fail",
            _ => return Err("审核未返回有效结论，工作流已停止".into()),
        };
        Ok(Some((body.trim().into(), port)))
    } else if node["kind"] == "tool" {
        let store = app.store();
        let (run, tool) = (run.to_owned(), node["tool"].clone());
        let value = tokio::task::spawn_blocking(move || tool_result(&store, &run, &tool))
            .await
            .map_err(database)??;
        Ok(Some((value, "next")))
    } else {
        Ok(Some((output.into(), "next")))
    }
}

async fn advance(app: &Host, job: &mut Job) -> Result<bool, String> {
    let pending = job.frames.last().and_then(|frame| frame.pending.clone());
    if job.status == "cancelling" {
        stop_nodes(app, job).await?;
        job.status = if job.error.is_some() {
            "failed"
        } else {
            "cancelled"
        }
        .into();
        return Ok(true);
    }
    let snapshot = read(app, |file, store| host_snapshot::load_compact(file, store)).await?;
    if !enabled(&snapshot) || lookup(&snapshot, &job.session)?["archivedAt"].is_number() {
        return Err("工作流插件已停用或来源会话已归档".into());
    }
    match pending {
        Some(Pending::Submit(request)) => {
            let task = remote_tasks::dispatch(app, Caller::Local, "native_run", request).await?;
            let (run, id, session) = (
                required(&task, "runId")?,
                required(&task, "id")?,
                required(&task, "sessionId")?,
            );
            let frame = job.frames.last_mut().ok_or("工作流进度不可用")?;
            let pending = Pending::Running {
                run: run.into(),
                task: id.into(),
                session: session.into(),
            };
            if parallel(&job.definitions[&frame.workflow]) {
                let node = frame.current.take().ok_or("工作流节点不可用")?;
                frame.parallel_runs.insert(node, pending);
                frame.pending = None;
            } else {
                frame.pending = Some(pending);
            }
            if let Some(step) = job.steps.last_mut() {
                step["runId"] = json!(run);
                step["sessionId"] = json!(session);
            }
        }
        Some(Pending::Running { run, .. }) => {
            let Some((output, port)) = settle(app, &run, job.node()?).await? else {
                return Ok(false);
            };
            job.complete(&output, port)?;
        }
        Some(Pending::Question(_)) => return Ok(false),
        Some(Pending::Child) => return Err("子工作流进度不完整".into()),
        None => {
            let frame = job.frames.last_mut().ok_or("工作流进度不可用")?;
            for (id, pending) in &frame.parallel_runs {
                let Pending::Running { run, .. } = pending else {
                    return Err("并发工作流回执无效".into());
                };
                let node = record(&job.definitions[&frame.workflow], "nodes", &json!(id))
                    .ok_or("工作流节点不可用")?;
                if let Some((output, port)) = settle(app, run, node).await? {
                    let id = id.clone();
                    frame.parallel_runs.remove(&id);
                    frame.current = Some(id);
                    job.complete(&output, port)?;
                    return Ok(true);
                }
            }
            return next(job, &snapshot);
        }
    }
    Ok(true)
}

async fn tick(app: &Host) -> Result<(), String> {
    let _gate = GATE.lock().await;
    let jobs = read(app, |_, store| {
        let db = store.connection()?;
        let mut query = db
            .prepare(
                "SELECT document FROM server_workflows
            WHERE status IN ('active','cancelling') ORDER BY updated LIMIT 32",
            )
            .map_err(database)?;
        let rows = query
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(database)?;
        rows.map(|row| serde_json::from_str::<Job>(&row.map_err(database)?).map_err(database))
            .collect::<Result<Vec<_>, String>>()
    })
    .await?;
    for mut job in jobs {
        match advance(app, &mut job).await {
            Ok(false) => {
                // Include blocked jobs in the round-robin without republishing their view.
                read(app, move |_, store| {
                    store
                        .connection()?
                        .execute(
                            "UPDATE server_workflows SET updated=?2 WHERE id=?1",
                            params![job.id, host_store::now() as i64],
                        )
                        .map_err(database)?;
                    Ok(())
                })
                .await?;
                continue;
            }
            Ok(true) => {}
            Err(error) => {
                if job.status != "cancelling" {
                    job.error = Some(error);
                    job.status = "cancelling".into();
                } else {
                    eprintln!("工作流停止尚未确认：{error}");
                    continue;
                }
                if let Some(step) = job
                    .steps
                    .iter_mut()
                    .rev()
                    .find(|step| step["status"] == "running")
                {
                    step["status"] = json!("failed");
                }
            }
        }
        read(app, move |_, store| save(&store.connection()?, &job)).await?;
        app.publish(vec![]);
    }
    Ok(())
}

pub(crate) async fn run(app: Host) {
    loop {
        if let Err(error) = tick(&app).await {
            eprintln!("工作流调度失败：{error}");
        }
        tokio::time::sleep(Duration::from_millis(450)).await;
    }
}
