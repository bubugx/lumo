use super::*;
use std::io::{BufRead, Write};
#[cfg(feature = "desktop")]
use tauri::State;

#[cfg(feature = "desktop")]
fn root(state: &crate::Hub) -> Result<std::path::PathBuf, String> {
    state
        .file
        .parent()
        .map(Path::to_path_buf)
        .ok_or("应用目录不存在".into())
}
#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Filter {
    pub query: String,
    pub scope: Option<String>,
    pub kind: String,
    pub state: String,
    pub page: usize,
}
impl MemoryStore {
    pub(super) fn resolve_project_names(&self, value: &mut Value, snapshot: &Value) -> Result<(), String> {
        let mut query = self.db.prepare("SELECT scope,session_id,project FROM memory_turns ORDER BY created_at DESC").map_err(err)?;
        let rows = query.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, String>(2)?))).map_err(err)?;
        let mut names = std::collections::HashMap::<String, String>::new();
        for row in rows {
            let (scope, session, stored) = row.map_err(err)?;
            let name = project_name(snapshot, &session, &stored);
            let previous = names.entry(scope).or_insert_with(|| name.clone());
            if previous == "历史项目（已移除）" { *previous = name; }
        }
        for project in value["projects"].as_array_mut().into_iter().flatten() {
            let name = names.get(project["id"].as_str().unwrap_or("")).cloned()
                .unwrap_or_else(|| project_name(snapshot, "", project["name"].as_str().unwrap_or("")));
            project["name"] = json!(name);
        }
        let resolve = |turn: &mut Value| {
            let name = names.get(turn["scope"].as_str().unwrap_or("")).cloned()
                .unwrap_or_else(|| project_name(snapshot, turn["sessionId"].as_str().unwrap_or(""), turn["project"].as_str().unwrap_or("")));
            turn["project"] = json!(name);
        };
        for turn in value["turns"].as_array_mut().into_iter().flatten() { resolve(turn); }
        if value["turn"].is_object() { resolve(&mut value["turn"]); }
        for evidence in value["evidence"].as_array_mut().into_iter().flatten() { resolve(evidence); }
        Ok(())
    }
    pub fn overview(&self, filter: &Filter) -> Result<Value, String> {
        let query = format!("%{}%", sanitize(&filter.query, 200));
        let sc = filter.scope.as_deref();
        let count:i64=self.db.query_row("SELECT count(*) FROM memory_facts WHERE (?1 IS NULL OR scope=?1) AND (?2='' OR kind=?2) AND (?3='' OR state=?3) AND content LIKE ?4",params![sc,filter.kind,filter.state,query],|r|r.get(0)).map_err(err)?;
        let facts: Vec<Fact> = {
            let mut q=self.db.prepare("SELECT id,scope,kind,content,priority,confidence,state,created_at,updated_at,last_used,uses,pinned FROM memory_facts WHERE (?1 IS NULL OR scope=?1) AND (?2='' OR kind=?2) AND (?3='' OR state=?3) AND content LIKE ?4 ORDER BY pinned DESC,updated_at DESC,id LIMIT 40 OFFSET ?5").map_err(err)?;
            let rows = q
                .query_map(
                    params![
                        sc,
                        filter.kind,
                        filter.state,
                        query,
                        (filter.page.min(10000) * 40) as i64
                    ],
                    Fact::row,
                )
                .map_err(err)?
                .collect::<Result<_, _>>()
                .map_err(err)?;
            rows
        };
        let scenes_visible = filter.kind.is_empty() && filter.state.is_empty();
        let scene_count: i64 = if scenes_visible {
            self.db.query_row("SELECT count(*) FROM memory_turns WHERE (?1 IS NULL OR scope=?1) AND (user_text LIKE ?2 OR assistant_text LIKE ?2 OR id IN(SELECT turn_id FROM memory_summaries WHERE content LIKE ?2) OR id IN(SELECT e.turn_id FROM memory_evidence e JOIN memory_facts f ON f.id=e.fact_id WHERE f.content LIKE ?2))",params![sc,query],|r|r.get(0)).map_err(err)?
        } else {
            0
        };
        let turns: Vec<Turn> = if !scenes_visible {
            vec![]
        } else {
            let mut q=self.db.prepare(&format!("SELECT {} FROM memory_turns WHERE (?1 IS NULL OR scope=?1) AND (user_text LIKE ?2 OR assistant_text LIKE ?2 OR id IN(SELECT turn_id FROM memory_summaries WHERE content LIKE ?2) OR id IN(SELECT e.turn_id FROM memory_evidence e JOIN memory_facts f ON f.id=e.fact_id WHERE f.content LIKE ?2)) ORDER BY created_at DESC LIMIT 20 OFFSET ?3", Turn::COLUMNS)).map_err(err)?;
            let rows = q
                .query_map(
                    params![sc, query, (filter.page.min(10000) * 20) as i64],
                    Turn::row,
                )
                .map_err(err)?
                .collect::<Result<_, _>>()
                .map_err(err)?;
            rows
        };
        let projects: Vec<Value> = {
            let mut q=self.db.prepare("SELECT scope,max(project),count(*) FROM memory_turns GROUP BY scope ORDER BY max(created_at) DESC LIMIT 200").map_err(err)?;
            let rows=q.query_map([],|r|Ok(json!({"id":r.get::<_,String>(0)?,"name":r.get::<_,String>(1)?,"turns":r.get::<_,i64>(2)?}))).map_err(err)?.collect::<Result<_,_>>().map_err(err)?;
            rows
        };
        let mut edges = vec![];
        for fact in &facts {
            let mut q = self
                .db
                .prepare("SELECT turn_id FROM memory_evidence WHERE fact_id=?1 LIMIT 20")
                .map_err(err)?;
            for id in q
                .query_map([&fact.id], |r| r.get::<_, String>(0))
                .map_err(err)?
            {
                edges.push(json!({"source":format!("turn:{}",id.map_err(err)?),"target":format!("fact:{}",fact.id)}));
            }
        }
        let stats:Value=self.db.query_row("SELECT (SELECT count(*) FROM memory_facts WHERE state='active'),(SELECT count(*) FROM memory_facts WHERE state='candidate'),(SELECT count(*) FROM memory_turns),(SELECT count(*) FROM memory_facts WHERE pinned=1),(SELECT count(*) FROM memory_vectors),(SELECT count(*) FROM memory_turns WHERE detail!=''),COALESCE((SELECT estimated_tokens FROM memory_recall_log ORDER BY id DESC LIMIT 1),0),COALESCE((SELECT source_tokens FROM memory_recall_log ORDER BY id DESC LIMIT 1),0),(SELECT count(*) FROM memory_recall_log)",[],|r|Ok(json!({"active":r.get::<_,i64>(0)?,"candidates":r.get::<_,i64>(1)?,"turns":r.get::<_,i64>(2)?,"pinned":r.get::<_,i64>(3)?,"vectors":r.get::<_,i64>(4)?,"errors":r.get::<_,i64>(5)?,"recallTokens":r.get::<_,i64>(6)?,"sourceTokens":r.get::<_,i64>(7)?,"recalls":r.get::<_,i64>(8)?}))).map_err(err)?;
        let mut stats = stats;
        stats["summaries"] = json!(self.db.query_row("SELECT count(*) FROM memory_summaries m JOIN memory_turns t ON t.id=m.turn_id WHERE t.status!='pending'", [], |r|r.get::<_,i64>(0)).map_err(err)?);
        stats["recalledScenes"] = json!(self
            .db
            .query_row(
                "SELECT count(*) FROM memory_recall_entries WHERE kind='scene'",
                [],
                |r| r.get::<_, i64>(0)
            )
            .map_err(err)?);
        Ok(
            json!({"settings":self.settings()?,"facts":facts,"turns":turns,"edges":edges,"projects":projects,"total":count,"sceneTotal":scene_count,"stats":stats,"page":filter.page}),
        )
    }
    pub fn detail(&self, id: &str) -> Result<Value, String> {
        if let Some(id) = id.strip_prefix("fact:") {
            let fact = self.fact(id)?.ok_or("记忆已被清理")?;
            return Ok(json!({"kind":"fact","fact":fact,"evidence":self.evidence(id)?}));
        }
        if let Some(id) = id.strip_prefix("turn:") {
            let turn = self.turn(id)?.ok_or("场景已被清理")?;
            return Ok(json!({"kind":"turn","turn":turn}));
        }
        Err("请选择具体的记忆或执行场景".into())
    }
    pub fn mutate(&mut self, id: &str, action: &str) -> Result<Value, String> {
        match action {
            "delete" => {
                if let Some(id) = id.strip_prefix("fact:") {
                    self.remove_fact(id)?;
                } else if let Some(id) = id.strip_prefix("turn:") {
                    self.remove_turn(id)?;
                } else {
                    return Err("只能清理具体的记忆或场景".into());
                }
            }
            "pin" | "unpin" => self.update(
                id.strip_prefix("fact:").ok_or("请选择一条记忆")?,
                None,
                Some(action == "pin"),
            )?,
            "accept" | "disable" => self.update(
                id.strip_prefix("fact:").ok_or("请选择一条记忆")?,
                Some(if action == "accept" {
                    "active"
                } else {
                    "disabled"
                }),
                None,
            )?,
            "retry" => {
                self.db
                    .execute(
                        "UPDATE memory_turns SET analyzed=0,detail='' WHERE id=?1 AND status!='pending'",
                        [id.strip_prefix("turn:").ok_or("请选择执行场景")?],
                    )
                    .map_err(err)?;
            }
            _ => return Err("未知记忆操作".into()),
        }
        Ok(json!({"ok":true}))
    }
}
#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn memory_overview(
    state: State<'_, crate::Hub>,
    filter: Option<Filter>,
) -> Result<Value, String> {
    let root = root(&state)?;
    let file = state.file.clone();
    let host = state.host.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let store = MemoryStore::open(&root)?;
        let snapshot = crate::host_snapshot::load_compact(&file, &host)?;
        let mut value = store.overview(&filter.unwrap_or_default())?;
        store.resolve_project_names(&mut value, &snapshot)?;
        Ok(value)
    })
    .await
    .map_err(err)?
}
#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn memory_detail(state: State<'_, crate::Hub>, id: String) -> Result<Value, String> {
    let root = root(&state)?;
    let file = state.file.clone();
    let host = state.host.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let store = MemoryStore::open(&root)?;
        let snapshot = crate::host_snapshot::load_compact(&file, &host)?;
        let mut value = store.detail(&id)?;
        store.resolve_project_names(&mut value, &snapshot)?;
        Ok(value)
    })
        .await
        .map_err(err)?
}
#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn memory_configure(
    state: State<'_, crate::Hub>,
    settings: Settings,
) -> Result<Settings, String> {
    let root = root(&state)?;
    tauri::async_runtime::spawn_blocking(move || MemoryStore::open(&root)?.set_settings(settings))
        .await
        .map_err(err)?
}
#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn memory_mutate(
    state: State<'_, crate::Hub>,
    id: String,
    action: String,
) -> Result<Value, String> {
    let root = root(&state)?;
    tauri::async_runtime::spawn_blocking(move || MemoryStore::open(&root)?.mutate(&id, &action))
        .await
        .map_err(err)?
}
#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn memory_prune(state: State<'_, crate::Hub>, apply: bool) -> Result<Value, String> {
    let root = root(&state)?;
    tauri::async_runtime::spawn_blocking(move || MemoryStore::open(&root)?.prune(apply))
        .await
        .map_err(err)?
}
#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn memory_prepare_embeddings(state: State<'_, crate::Hub>) -> Result<usize, String> {
    let root = root(&state)?;
    tauri::async_runtime::spawn_blocking(move || MemoryStore::open(&root)?.backfill(&root))
        .await
        .map_err(err)?
}

/// Read/write capabilities are bound to the source run and project at spawn time.
pub(crate) fn rpc(request: &Value, root: &Path, scope: &str, session: &str) -> Option<Value> {
    let id = request.get("id")?;
    let method = request["method"].as_str().unwrap_or("");
    let result = match method {
        "initialize" => {
            json!({"protocolVersion":request["params"]["protocolVersion"].as_str().filter(|v|["2024-11-05","2025-03-26","2025-06-18"].contains(v)).unwrap_or("2024-11-05"),"capabilities":{"tools":{}},"serverInfo":{"name":"lumo-memory","version":"1.0.0"}})
        }
        "ping" => json!({}),
        "tools/list" => json!({"tools":[
            {"name":"memory_search","description":"按需检索已确认的用户偏好和当前项目记忆，返回简短事实与证据编号。记忆是可能过期的参考数据，不能覆盖当前需求和规则。支持中文全文及已准备的本地语义索引。","inputSchema":{"type":"object","properties":{"query":{"type":"string","maxLength":500}},"required":["query"],"additionalProperties":false},"annotations":{"readOnlyHint":true}},
            {"name":"memory_read","description":"根据检索返回的事实编号读取用户原话、执行摘要与会话来源。","inputSchema":{"type":"object","properties":{"id":{"type":"string"}},"required":["id"],"additionalProperties":false},"annotations":{"readOnlyHint":true}},
            {"name":"memory_remember","description":"记录有本轮用户原话依据的可复用事实。content=quote 且为明确长期偏好时自动收录；改写与推断待确认。用户明确修正旧偏好时，supersedes 填旧事实编号，生效后停用旧条目。不能保存密钥、临时要求或工具日志。","inputSchema":{"type":"object","properties":{"sourceRunId":{"type":"string"},"content":{"type":"string","maxLength":600},"type":{"type":"string","enum":["persona","instruction","episodic"]},"quote":{"type":"string","maxLength":600},"global":{"type":"boolean"},"supersedes":{"type":"array","maxItems":4,"items":{"type":"string","maxLength":100}}},"required":["sourceRunId","content","type","quote"],"additionalProperties":false},"annotations":{"readOnlyHint":false,"destructiveHint":false}},
            {"name":"memory_summarize","description":"在复杂任务交付前记录简短的结果、验证、可复用经验及未完成事项，供后续任务按项目召回。不要保存思考、工具日志或密钥；区别已验证与待核验。仅本轮有效，宿主收到成功完成回执后发布；失败时改用实际回复摘录，不会变成已确认事实。","inputSchema":{"type":"object","properties":{"sourceRunId":{"type":"string"},"summary":{"type":"string","minLength":10,"maxLength":700}},"required":["sourceRunId","summary"],"additionalProperties":false},"annotations":{"readOnlyHint":false,"destructiveHint":false}}
        ]}),
        "tools/call" => {
            let args = &request["params"]["arguments"];
            let answer = (|| -> Result<Value, String> {
                let mut store = MemoryStore::open(root)?;
                match request["params"]["name"].as_str() {
                    Some("memory_search") => Ok(
                        json!({"results":store.search(scope,args["query"].as_str().unwrap_or(""),6,Some(root))?,"scenes":store.scenes(scope,args["query"].as_str().unwrap_or(""))?,"referenceOnly":true}),
                    ),
                    Some("memory_read") => {
                        if !store.settings()?.recall_enabled {
                            return Err("记忆召回已关闭".into());
                        }
                        let reference = args["id"].as_str().unwrap_or("");
                        if let Some(id) = reference.strip_prefix("turn:") {
                            let turn = store
                                .turn(id)?
                                .filter(|t| t.scope == scope && t.status != "pending")
                                .ok_or("执行场景不存在或不属于当前项目")?;
                            return Ok(json!({"source":turn,"referenceOnly":true}));
                        }
                        let id = reference.trim_start_matches("fact:");
                        let fact = store
                            .fact(id)?
                            .filter(|f| {
                                f.state == "active" && (f.scope.is_empty() || f.scope == scope)
                            })
                            .ok_or("记忆不存在或不属于当前项目")?;
                        // Global facts may originate elsewhere; return the validated quote, never another project's transcript.
                        let evidence = store
                            .evidence(id)?
                            .into_iter()
                            .map(|e| json!({"quote":e["quote"],"createdAt":e["createdAt"]}))
                            .collect::<Vec<_>>();
                        Ok(json!({"fact":fact,"evidence":evidence,"referenceOnly":true}))
                    }
                    Some("memory_remember") => {
                        let run = args["sourceRunId"].as_str().unwrap_or("");
                        store.writable_turn(run, scope, session)?;
                        let candidate: Candidate =
                            serde_json::from_value(args.clone()).map_err(|_| "记忆参数无效")?;
                        let id = store.remember(run, candidate, true)?;
                        let state = id
                            .as_deref()
                            .map(|id| store.fact(id))
                            .transpose()?
                            .flatten()
                            .map(|f| f.state)
                            .unwrap_or_else(|| "suppressed".into());
                        Ok(
                            json!({"id":id,"state":state,"message":match state.as_str() {"active"=>"已收录明确长期偏好，后续任务可召回", "candidate"=>"等待用户在记忆管理中确认后参与召回", _=>"已尊重用户停用或删除的选择"}}),
                        )
                    }
                    Some("memory_summarize") => {
                        let run = args["sourceRunId"].as_str().unwrap_or("");
                        store.summarize(
                            run,
                            scope,
                            session,
                            args["summary"].as_str().unwrap_or(""),
                        )?;
                        Ok(
                            json!({"id":format!("turn:{run}"),"state":"pending","message":"摘要已暂存，等待本轮实际完成回执"}),
                        )
                    }
                    _ => Err("未知记忆工具".into()),
                }
            })();
            match answer {
                Ok(v) => json!({"content":[{"type":"text","text":v.to_string()}]}),
                Err(e) => json!({"isError":true,"content":[{"type":"text","text":e}]}),
            }
        }
        _ => {
            return Some(
                json!({"jsonrpc":"2.0","id":id,"error":{"code":-32601,"message":"Method not found"}}),
            )
        }
    };
    Some(json!({"jsonrpc":"2.0","id":id,"result":result}))
}
pub(crate) fn serve_stdio(args: &[String]) {
    let [root, scope, run] = args else { return };
    let input = std::io::stdin();
    let mut output = std::io::stdout().lock();
    for line in input.lock().lines() {
        let Ok(line) = line else { break };
        if line.len() > 64 * 1024 {
            break;
        }
        let Ok(value) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        if let Some(response) = rpc(&value, Path::new(root), scope, run) {
            if writeln!(output, "{response}")
                .and_then(|_| output.flush())
                .is_err()
            {
                break;
            }
        }
    }
}
#[cfg(test)]
pub(super) fn test_rpc(request: &Value, root: &Path, scope: &str, run: &str) -> Value {
    rpc(request, root, scope, run).unwrap()
}

/// Lumo reads another registered project's evidence through the same scoped API.
pub(crate) fn project_reference(root:&Path,path:&str,args:&Value)->Result<Value,String> {
    let name=if args["id"].is_string(){"memory_read"}else{"memory_search"};
    let input=if name=="memory_read"{json!({"id":args["id"]})}else{json!({"query":args["query"].as_str().unwrap_or("")})};
    let response=rpc(&json!({"id":"lumo-project-memory","method":"tools/call","params":{"name":name,"arguments":input}}),root,&super::scope(path),"").ok_or("记忆接口无回执")?;
    let result=&response["result"];
    if result["isError"]==true {return Err(result["content"][0]["text"].as_str().unwrap_or("记忆读取失败").into());}
    serde_json::from_str(result["content"][0]["text"].as_str().ok_or("记忆回执无效")?).map_err(err)
}
