//! Lumo coordinates through the existing durable task and execution stores.
mod followup;
pub(crate) mod links;
mod organize;
pub(crate) mod plugin_push;
pub(super) mod policy;
mod progress;
mod project_work;
pub(crate) mod runtime;
mod sessions;
mod team;
use super::*;

pub(crate) fn preference_instructions(snapshot: &Value) -> Result<String, String> {
    let text = snapshot["lumoSettings"]["instructions"]
        .as_str()
        .unwrap_or("");
    if text.chars().count() > 4000 {
        return Err("管家工作偏好最多 4000 字".into());
    }
    Ok(if text.trim().is_empty() {
        String::new()
    } else {
        format!("## 用户配置的管家工作偏好\n{text}\n仍以本轮明确请求和当前权限为准。")
    })
}

pub(crate) fn tools() -> Vec<Value> {
    let id = json!({"type":"string","minLength":1,"maxLength":160});
    let page = json!({"offset":{"type":"integer","minimum":0,"maximum":100000},"limit":{"type":"integer","minimum":1,"maximum":20}});
    let spec = |name: &str, description: &str, properties: Value, required: Value, read: bool| {
        json!({
            "name":name,"description":description,
            "inputSchema":{"type":"object","properties":properties,"required":required,"additionalProperties":false},
            "annotations":{"readOnlyHint":read,"destructiveHint":false}
        })
    };
    vec![
        spec("lumo_projects", "分页查询本机已登记的可用项目 ID、名称和路径，用于选择任务执行项目。Lumo 入口或普通单人会话本轮 @lumo 可用。", page.clone(), json!([]), true),
        spec("lumo_find_work", "派发前查询项目内可复用的已有任务和普通会话。query 使用短关键词或实际 ID，也可省略并按最近记录核对。两类记录各自提供下一页。先判断目标和上下文是否一致，再用 lumo_continue 复用。", json!({"workspaceId":id,"query":{"type":"string","maxLength":160},"offset":page["offset"],"limit":page["limit"]}), json!(["workspaceId"]), true),
        spec("lumo_organize_work", "读取最近散落的普通会话，按工作目录匹配已登记项目，返回最近工作摘要、候选项目、任务占用状态和分组计划。只读预览，不修改会话。项目目录没有唯一匹配时返回 topicCandidates，等待用户选择并确认。", json!({"sinceDays":{"type":"integer","minimum":1,"maximum":3650},"query":{"type":"string","maxLength":200},"limit":{"type":"integer","minimum":1,"maximum":40}}), json!([]), true),
        spec("lumo_organize_apply", "按 lumo_organize_work 返回的 fingerprint 原子整理会话。可批量应用普通空闲会话的唯一目录匹配。对于主题候选，显式传 workspaceId 并在原会话确认后关联。不会归档、删除或启动会话。重复 requestId 返回原回执，预览过期会拒绝。", json!({"requestId":id,"fingerprint":{"type":"string","minLength":1,"maxLength":160},"sinceDays":{"type":"integer","minimum":1,"maximum":3650},"limit":{"type":"integer","minimum":1,"maximum":40},"query":{"type":"string","maxLength":200},"items":{"type":"array","minItems":1,"maxItems":40,"items":{"type":"object","additionalProperties":false,"required":["sessionId"],"properties":{"sessionId":id,"workspaceId":id,"name":{"type":"string","minLength":1,"maxLength":120}}}}}), json!(["requestId","fingerprint","items"]), false),
        spec("lumo_project_setup", "用户明确指定的项目未登记或缺少工作目录时，在原会话请用户创建项目或关联真实文件夹。已有项目传 workspaceId，新项目传 name。保存后返回 workspaceId，使用它接续本次请求。取消后等待用户指示。", json!({"workspaceId":id,"name":{"type":"string","minLength":1,"maxLength":120}}), json!([]), false),
        spec("lumo_team_dispatch", "在原会话展示整套多角色方案，请用户确认后一次性启动真实团队会话。先用 lumo_find_work 核对已有工作、用 lumo_roles 选择至少两个不同职责的已配置角色。每项包含角色、工作、交付和依赖，依赖引用本方案内的步骤 ID。有此前同一项目团队时提供 priorTeamSessionId，自动读取原交接、验收和产物记录。用相同 requestId 重试同一方案。", team::properties(&id), json!(["requestId","workspaceId","title","objective","coordinatorId","tasks"]), false),
        spec("lumo_dispatch", "项目代码修改、缺陷修复、开发和测试必须先调用本工具，用 kind=task 创建项目任务并立即启动执行会话，不能在管家主会话直接实施；默认 task。kind=session 用于需要独立上下文的一次性只读项目问询，不创建任务卡片。问答、状态查询和简单系统操作直接处理。明确请求不重复询问，范围不清先澄清。复用现有队列、依赖和执行并发设置。requestId 在本管家会话内保持稳定；重试相同请求返回原任务，不重启失败或已完成的任务。workspaceIds 指定参与执行的项目，各项目的关联目录共同参与执行；省略继承当前会话项目，空数组表示无项目。独立入口须查询用户点名项目的真实 ID。本轮用户点名角色时沿用该 roleId；否则按 lumo_roles 选择，未选角色时沿用管家执行器和模型。权限始终继承管家。返回受理不表示完成。子任务等待执行槽位时如实说明原因。", json!({"requestId":id,"title":{"type":"string","minLength":1,"maxLength":160},"instruction":{"type":"string","minLength":1,"maxLength":64000},"workspaceIds":{"type":"array","maxItems":12,"uniqueItems":true,"items":id},"kind":{"enum":["task","session"]},"roleId":id,"agentId":id,"profileId":{"type":"string","maxLength":160},"nativeModel":{"type":"string","maxLength":240},"reasoningEffort":{"type":"string","maxLength":40},"reason":{"type":"string","maxLength":1000},"stepId":id,"dependencies":{"type":"array","maxItems":20,"uniqueItems":true,"items":id}}), json!(["requestId","title","instruction"]), false),
        spec("lumo_task", "查询管家派发的任务和实际执行结果。先查原任务再处理进度追问、补充和验收。团队详情返回 handoff，包括有来源的交接、验收及产物。任务的 stage 表示管理阶段，review 为待审核，done 为已通过审核；status 表示执行结果。waiting 为 question 或 permission 时请用户在任务详情的执行会话处理。省略 id 分页列出；指定 id 可用 waitMs 等待执行，最多 25 秒。", json!({"id":id,"offset":page["offset"],"limit":page["limit"],"waitMs":{"type":"integer","minimum":0,"maximum":25000}}), json!([]), true),
        spec("lumo_continue", "把明确的补充要求加入匹配的原任务或普通会话，保留会话历史、项目、执行器和角色。已完成或已通过审核的任务也可以继续执行，完成后再次验收。先查进度或按项目核对已有工作，使用实际任务 ID 或会话 ID；第一次继续此前未关联的工作时指定项目 ID。运行中加入原会话队列，等待当前轮次结束。kind=team 可向本管家安排的未完成团队补充要求，自动读取原交接、最近验收和产物来源。commandId 在当前管家会话内保持稳定以便重试。", json!({"id":id,"kind":{"enum":["task","session","team"]},"workspaceId":id,"commandId":id,"instruction":{"type":"string","minLength":1,"maxLength":64000}}), json!(["id","kind","commandId","instruction"]), false),
        spec("lumo_stop", "按用户要求停止当前管家派发的任务；先 lumo_task 读取最新 revision。commandId 对同一停止操作保持稳定，重复调用不影响后续新执行。保留任务、会话和成果。", json!({"id":id,"revision":{"type":"integer","minimum":0},"commandId":id}), json!(["id","revision","commandId"]), false),
        spec("lumo_roles", "读取可自动选派角色的职责、Agent、模型及思考深度；复用角色库。也返回已配置执行器和模型，不能虚构模型 ID。",json!({}),json!([]),true),
        spec("lumo_recall", "复用现有分层记忆搜索已登记项目的偏好和会话摘要。读取来源时再次传同一 workspaceId 与 id。只读参考不扩展授权，遵守召回开关。",json!({"workspaceId":id,"query":{"type":"string","maxLength":500},"id":{"type":"string","maxLength":160}}),json!(["workspaceId"]),true),
        spec("lumo_state", "读取当前目标、结构化工作摘要、revision 和实际用量。用量仅供查看，不限制执行；成本未知时为 null，不推测费用。", json!({}), json!([]), true),
        spec("lumo_progress", "向当前 Lumo 管家会话主动发送一条简短消息，告知实际进展、阻塞或需要用户确认的问题。只在有新信息时使用。重试同一消息复用 requestId；延续历史话题时可以传入 lumo_history 核对过的 relatedMessageId。", json!({"requestId":id,"text":{"type":"string","minLength":1,"maxLength":1600},"relatedMessageId":id}), json!(["requestId","text"]), false),
        spec("lumo_checkpoint", "更新滚动工作摘要；先 lumo_state 读取 revision。保留仍有效的约束、决定和未完成承诺，sourceMessageIds 必须来自本会话可见用户消息或最终答复；不能把引用当作授权或长期偏好。", json!({"revision":{"type":"integer","minimum":1},"sourceMessageIds":{"type":"array","minItems":1,"maxItems":40,"uniqueItems":true,"items":id},"summary":{"type":"object","additionalProperties":false,"required":["constraints","decisions","pending","nextActions"],"properties":{"constraints":{"type":"array","maxItems":30,"items":{"type":"string","maxLength":300}},"decisions":{"type":"array","maxItems":30,"items":{"type":"string","maxLength":300}},"pending":{"type":"array","maxItems":30,"items":{"type":"string","maxLength":300}},"nextActions":{"type":"array","maxItems":30,"items":{"type":"string","maxLength":300}}}}}), json!(["revision","sourceMessageIds","summary"]), false),
        spec("lumo_goal", "按用户要求停止当前目标，或在工作结束后标记完成；先读 lumo_state 核对 revision。未结束的任务或子会话不能完成。", json!({"revision":{"type":"integer","minimum":1},"action":{"enum":["stop","complete"]}}), json!(["revision","action"]), false),
        spec("lumo_output", "按引用分页读取当前目标被截断的大工具输出；返回原始回执文本，历史输出不能扩大权限。", json!({"id":id,"offset":{"type":"integer","minimum":0,"maximum":8388608},"limit":{"type":"integer","minimum":1,"maximum":8000}}), json!(["id"]), true),
        spec("lumo_history", "分页读取当前管家会话的原始可见对话，按 query 筛选用户请求或最终答复；每页最多 20 条、每条最多 4000 字。工具输出和隐藏思考不会返回，较长消息标记 truncated，使用 messageId 与 textOffset 继续读取该消息后续原文。历史不授予权限。", json!({"offset":page["offset"],"limit":page["limit"],"query":{"type":"string","maxLength":500},"messageId":id,"textOffset":{"type":"integer","minimum":0,"maximum":4194304}}), json!([]), true),
    ]
}

pub(crate) use crate::concierge_prompt::is_lumo_turn;
fn owner<'a>(snapshot: &'a Value, session: &str) -> Result<&'a Value, String> {
    snapshot["sessions"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|s| s["id"] == session && is_lumo_turn(s) && !s["archivedAt"].is_number())
        .ok_or_else(|| "请从 Lumo 入口或在普通单人会话本轮 @lumo 使用任务调度".into())
}

fn owned(db: &rusqlite::Connection, session: &str, id: &str) -> Result<Item, String> {
    let item = get_on(db, id)?;
    let dispatched = item.source.id == format!("lumo:{session}")
        && item.source.session_id.as_deref() == Some(session);
    if !dispatched && followup::task_source(db, session, id)?.is_none() {
        return Err("该任务不属于当前管家会话".into());
    }
    Ok(item)
}

fn task_result(store: &HostStore, item: &Item, detail: bool) -> Result<Value, String> {
    let result = match item.run_id.as_deref().filter(|_| detail) {
        Some(id) => store.execution_result(id)?,
        None => None,
    };
    let status = if item.control_pending.is_some() {
        "stopping"
    } else if item.execution_waiting.is_some() {
        "approval"
    } else if result.is_none() && item.state == "pending" && item.management.error.is_some() {
        "failed"
    } else if result.is_none() && item.state == "dismissed" {
        "cancelled"
    } else {
        result
            .as_ref()
            .map(|r| r.status.as_str())
            .or_else(|| match item.execution_status.as_deref() {
                Some("completed") => Some("succeeded"),
                Some("error") => Some("failed"),
                Some("removed") => Some("cancelled"),
                status => status,
            })
            .unwrap_or("pending")
    };
    let source = item
        .source
        .evidence
        .as_deref()
        .and_then(|value| serde_json::from_str::<Value>(value).ok())
        .unwrap_or(Value::Null);
    let role = item.management.role.as_ref();
    let specified = item.draft.automation.as_ref()
        .filter(|policy| policy.role_mode == "specified")
        .and_then(|policy| policy.role_id.as_deref());
    let requested = &source["requestedRole"];
    let requested = specified.filter(|id| requested["id"] == *id).map(|_| requested);
    let role_name = role.map(|choice|choice.name.as_str())
        .or_else(|| requested.and_then(|value| value["name"].as_str()));
    let role_version = role.map(|choice|choice.version)
        .or_else(|| requested.and_then(|value| value["version"].as_u64()));
    Ok(
        json!({"id":item.id,"kind":"task","runId":item.run_id,"agentId":item.draft.agent_id,"sourceRunId":source["runId"],"reason":source["reason"],"roleId":role.and_then(|choice|choice.id.as_deref()).or(specified),"roleName":role_name,"roleVersion":role_version,"revision":item.revision,"title":item.draft.title,"sessionId":item.session_id,"workspaceIds":projects::ids(&item.draft),
        "stage":item.stage,"status":status,"archived":item.management.archived_at.is_some(),"updatedAt":item.updated_at,
        "waiting":item.execution_waiting.as_ref().or(item.management.waiting_reason.as_ref()).cloned().or_else(||if item.execution_status.as_deref()==Some("queued"){Some("已进入执行队列，宿主会在任务完成后自动续接".into())}else{None}),
        "error":item.management.error,
        "instruction":if detail {Some(item.draft.instruction.chars().take(4000).collect::<String>())} else {None},
        "result":if detail { result.as_ref().map(|r|r.text.chars().take(6000).collect::<String>()) } else { None },
        "truncated":detail && result.as_ref().is_some_and(|r|r.text.chars().count()>6000)}),
    )
}

fn work_result(store: &HostStore, parent: &str, id: &str, detail: bool) -> Result<Value, String> {
    if sessions::exists(store, id)? {
        sessions::result(store, parent, id, detail)
    } else {
        task_work_result(store, &store.connection()?, parent, id, detail)
    }
}

fn task_work_result(
    store: &HostStore,
    db: &rusqlite::Connection,
    parent: &str,
    id: &str,
    detail: bool,
) -> Result<Value, String> {
    if runtime::is_deleted(db, id)? {
        return deleted_task_result(db, parent, id)?.ok_or_else(|| "任务不存在，请刷新收件箱".into());
    }
    let mut result = task_result(store, &owned(db, parent, id)?, detail)?;
    if result["sourceRunId"].is_null() {
        result["sourceRunId"] = json!(followup::task_source(db, parent, id)?);
    }
    Ok(result)
}

fn deleted_task_result(db: &rusqlite::Connection, parent: &str, id: &str) -> Result<Option<Value>, String> {
    let association: Option<(Option<String>, Option<i64>)> = db.query_row(
        "SELECT source_run_id,deleted_at FROM lumo_deleted_work WHERE parent_id=?1 AND task_id=?2
         UNION ALL SELECT source_run_id,NULL FROM lumo_followups WHERE parent_id=?1 AND kind='task' AND work_id=?2
         UNION ALL SELECT NULL,NULL FROM lumo_steps s JOIN lumo_goals g ON g.id=s.goal_id
          WHERE g.session_id=?1 AND s.task_id=?2 LIMIT 1",
        params![parent, id], |row| Ok((row.get(0)?, row.get(1)?)),
    ).optional().map_err(error)?;
    Ok(association.map(|(source, at)| json!({"id":id,"kind":"task","title":"已删除任务","status":"deleted",
        "sourceRunId":source,"updatedAt":at,"agentId":"","notice":runtime::DELETED_TASK_NOTICE,"error":runtime::DELETED_TASK_NOTICE})))
}
pub(crate) fn task_page(
    store: &HostStore,
    session: &str,
    offset: usize,
    limit: usize,
) -> Result<Value, String> {
    let db = store.connection()?;
    let source = format!("lumo:{session}");
    let mut q = db
        .prepare(
            "SELECT id FROM (
                SELECT id,updated_at FROM task_inbox WHERE source_id=?1 OR EXISTS(
                    SELECT 1 FROM lumo_followups f WHERE f.parent_id=?2 AND f.kind='task' AND f.work_id=task_inbox.id)
                UNION ALL SELECT task_id,deleted_at FROM lumo_deleted_work WHERE parent_id=?2
                UNION ALL SELECT legacy.id,0 FROM (
                    SELECT s.task_id AS id FROM lumo_goals g JOIN lumo_steps s ON s.goal_id=g.id WHERE g.session_id=?2
                    UNION SELECT work_id FROM lumo_followups WHERE parent_id=?2 AND kind='task'
                ) legacy WHERE NOT EXISTS(SELECT 1 FROM lumo_deleted_work d WHERE d.parent_id=?2 AND d.task_id=legacy.id)
                    AND NOT EXISTS(SELECT 1 FROM task_inbox live WHERE live.id=legacy.id)
                    AND EXISTS(SELECT 1 FROM task_inbox_receipts r WHERE json_extract(r.result,'$.id')=legacy.id
                        AND json_extract(r.result,'$.source.id')='deleted')
             ) ORDER BY updated_at DESC,id LIMIT 10000",
        )
        .map_err(error)?;
    let ids = q
        .query_map(params![source, session], |r| r.get::<_, String>(0))
        .map_err(error)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(error)?;
    let mut all = ids
        .iter()
        .map(|id| task_work_result(store, &db, session, id, false))
        .collect::<Result<Vec<_>, _>>()?;
    all.extend(sessions::list(store, session)?);
    all.sort_by_key(
        |work| match (work["stage"].as_str(), work["status"].as_str()) {
            _ if work["archived"] == true => 2,
            (Some("review" | "clarify"), _) | (_, Some("approval")) => 0,
            (_, Some("running" | "accepted" | "queued" | "pending" | "stopping")) => 1,
            _ => 2,
        },
    );
    let total = all.len();
    let items = all
        .into_iter()
        .skip(offset)
        .take(limit.min(100))
        .collect::<Vec<_>>();
    Ok(
        json!({"nextOffset":if offset+items.len()<total{Some(offset+items.len())}else{None},"items":items,"total":total}),
    )
}

/// The UI reads the same durable receipts as the agent, including queued/stopped work.
#[cfg(feature = "desktop")]
#[tauri::command]
pub async fn lumo_work_list(
    state: tauri::State<'_, crate::Hub>,
    parent_id: String,
) -> Result<Value, String> {
    let store = state.host.clone();
    tokio::task::spawn_blocking(move || {
        let mut page = task_page(&store, &parent_id, 0, 100)?;
        // Older schedule evidence is optional. Keep returning delegated-work receipts if it fails.
        if let Ok(creations) = store.connection().and_then(|db| {
            crate::tool_gateway::retained_schedule_creations(&db, &parent_id)
        }) {
            page["legacyScheduleCreations"] = json!(creations);
        }
        Ok(page)
    })
    .await
    .map_err(error)?
}

fn proposal(snapshot: &Value, session: &str, args: &Value) -> Result<(Proposal, Source), String> {
    proposal_for_dispatch(snapshot, session, args, false)
}

fn proposal_for_dispatch(
    snapshot: &Value,
    session: &str,
    args: &Value,
    user_selected: bool,
) -> Result<(Proposal, Source), String> {
    let parent = owner(snapshot, session)?;
    let ids: Vec<String> = if let Some(ids) = args.get("workspaceIds") {
        serde_json::from_value(ids.clone()).map_err(error)?
    } else {
        let mut ids = Vec::new();
        for id in std::iter::once(&parent["workspaceId"])
            .chain(parent["workspaceIds"].as_array().into_iter().flatten())
        {
            if let Some(id) = id.as_str().filter(|id| !id.is_empty()) {
                if !ids.iter().any(|value| value == id) {
                    ids.push(id.to_owned());
                }
            }
        }
        ids
    };
    let mut draft = Draft {
        automation: None,
        manual_dispatch: false,
        title: args["title"].as_str().ok_or("缺少任务名称")?.into(),
        instruction: args["instruction"].as_str().ok_or("缺少任务说明")?.into(),
        note: String::new(),
        workspace_id: ids.first().cloned().unwrap_or_default(),
        workspace_ids: ids,
        workspace_mode: None,
        workspace_path: String::new(),
        mention_ids: vec![],
        attachments: vec![],
        agent_id: parent["agentId"].as_str().unwrap_or("").into(),
        profile_id: parent["profileId"].as_str().unwrap_or("").into(),
        native_model: parent["nativeModel"].as_str().map(String::from),
        reasoning_effort: parent["reasoningEffort"].as_str().map(String::from),
        permission_mode: parent["permissionMode"].as_str().unwrap_or("auto").into(),
        parameters: BTreeMap::new(),
    };
    policy::select(snapshot, parent, args, user_selected, &mut draft)?;
    validate(&draft)?;
    projects::resolve(snapshot, &draft)?;
    let request = args["requestId"].as_str().ok_or("缺少请求标识")?.to_owned();
    Ok((
        Proposal {
            idempotency_key: request.clone(),
            draft,
            project_required: false,
            required_parameters: vec![],
            clarification_required: false,
            clarification_note: None,
        },
        Source {
            kind: "agent".into(),
            id: format!("lumo:{session}"),
            name: "Lumo".into(),
            event_id: request,
            session_id: Some(session.into()),
            evidence: None,
        },
    ))
}

pub(crate) fn dispatch<'a>(
    app: &'a Host,
    run_id: &'a str,
    name: &'a str,
    args: &'a Value,
) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<Value, String>> + Send + 'a>> {
    // Task preparation can itself use the engine; erase the recursive future type.
    Box::pin(async move {
        let spec = tools()
            .into_iter()
            .find(|t| t["name"] == name)
            .ok_or("未知管家工具")?;
        crate::tool_input::validate_input(&spec["inputSchema"], args, 0)?;
        let run = app
            .runs()
            .lock()
            .await
            .get(run_id)
            .cloned()
            .ok_or("任务已结束")?;
        if *run.done.borrow() || *run.cancel.borrow() {
            return Err("任务已结束".into());
        }
        if name == "lumo_progress" {
            let app2 = app.clone();
            let args = args.clone();
            let (result, event) = tokio::task::spawn_blocking(move || {
                let save = app2.save_mutex();
                let _save = save.blocking_lock();
                let snapshot = crate::host_snapshot::load_compact(&app2.workspace_file(), &app2.store())?;
                if *run.done.borrow() || *run.cancel.borrow() { return Err("任务已结束".into()); }
                progress::post(&app2.store(), &snapshot, &run.request, &args)
            }).await.map_err(error)??;
            crate::host_execution::publish(app, event.into_iter().collect());
            return Ok(result);
        }
        let next = app.clone();
        let session = run.request.session_id.clone();
        let method = name.to_owned();
        let input = args.clone();
        let runtime_run = run_id.to_owned();
        let routing_run = run.clone();
        // Check identity before requesting approval or exposing the project catalog.
        let prepared=tokio::task::spawn_blocking(move || {
        let save=next.save_mutex();let _lock=save.blocking_lock();
        let store=next.store(); let file=next.workspace_file();
        let snapshot=crate::host_snapshot::load_compact(&file,&store)?;
        let parent=owner(&snapshot,&session)?;
        let explicit_role = || {
            let request = &routing_run.request;
            let user = request.logical_turn.as_ref().map(|turn| turn.user_message_id.as_str());
            let selected = policy::explicit_for_run(&snapshot, parent, &runtime_run, user)?;
            let in_transcript = user.is_some_and(|id| parent["messages"].as_array().into_iter()
                .flatten().any(|message| message["role"] == "user" && message["id"] == id));
            if selected.is_some() || user.is_none() || in_transcript { return Ok(selected); }
            // Native/remote queues can start before the renderer publishes the
            // user turn. Read the same durable source used for launch admission.
            let queued = crate::host_queue::logical_user(&store.connection()?, request)?;
            queued.as_ref().map_or(Ok(None), |user| {
                crate::host_preparation::role_dispatch::addressed(&snapshot, user)
                    .map(|role| role.map(str::to_owned))
            })
        };
        let offset=input["offset"].as_u64().unwrap_or(0) as usize;
        let limit=input["limit"].as_u64().unwrap_or(10) as usize;
        match method.as_str() {
            "lumo_roles"=>Ok(json!({"roles":policy::pool(&snapshot),"agents":snapshot["agents"].as_array().into_iter().flatten().map(|a|json!({"id":a["id"],"name":a["name"],"protocol":a["protocol"],"description":a["description"]})).collect::<Vec<_>>(),"profiles":snapshot["profiles"].as_array().into_iter().flatten().map(|p|json!({"id":p["id"],"name":p["name"],"model":p["model"]})).collect::<Vec<_>>()})),
            "lumo_recall"=>{
                let project=snapshot["workspaces"].as_array().into_iter().flatten().find(|p|p["id"]==input["workspaceId"]&&p["hidden"]!=true).ok_or("项目不可用")?;
                crate::memory::project_reference(file.parent().ok_or("记忆目录不可用")?,crate::projects::memory_path(project).ok_or("项目目录不可用")?,&input)
            },
            "lumo_projects"=>{
                let projects:Vec<_>=snapshot["workspaces"].as_array().into_iter().flatten().filter(|w|w["hidden"]!=true).collect();
                Ok(json!({"items":projects.iter().skip(offset).take(limit).map(|w|{
                    json!({"id":w["id"],"name":w["name"],"path":w["path"],"hasWorkingDirectory":project_work::has_working_directory(w)})
                }).collect::<Vec<_>>(),"total":projects.len()}))
            },
            "lumo_find_work"=>project_work::find(&store,&snapshot,&session,&input,offset,limit),
            "lumo_organize_work"=>organize::preview(&store,&snapshot,&session,&input),
            "lumo_organize_apply"=>organize::confirmation(&store,&snapshot,&session,&input),
            "lumo_project_setup"=>project_work::setup_request(&snapshot,&input),
            "lumo_team_dispatch"=>{
                if explicit_role()?.is_some() {
                    return Err("本轮已指定一位执行角色，请使用 lumo_dispatch 派发".into());
                }
                team::confirmation(&store.connection()?,&snapshot,&session,&input)
            },
            "lumo_history"=>{
                let query=input["query"].as_str().unwrap_or("").to_lowercase();
                let mut messages=Vec::new();
                for message in owner(&snapshot,&session)?["messages"].as_array().into_iter().flatten() {
                    if !["user","assistant"].contains(&message["role"].as_str().unwrap_or(""))
                        || message["lumoGoalId"].is_string() {continue;}
                    let mut message=message.clone();
                    crate::transcript_payload::expand_message(file.parent().ok_or("会话目录不可用")?,&mut message)?;
                    let text=message["blocks"].as_array().into_iter().flatten().filter(|b|b["type"]=="text").filter_map(|b|b["text"].as_str()).collect::<Vec<_>>().join("\n");
                    if !text.to_lowercase().contains(&query)||input["messageId"].as_str().is_some_and(|id|message["id"]!=id){continue;}
                    let from=input["textOffset"].as_u64().unwrap_or(0) as usize;
                    let total=text.chars().count();
                    let role = if message["pluginPush"].is_object() { json!("plugin") } else { message["role"].clone() };
                    messages.push(json!({"id":message["id"],"role":role,"text":text.chars().skip(from).take(4000).collect::<String>(),"truncated":total>from+4000,"totalChars":total,"nextTextOffset":if total>from+4000 {Some(from+4000)}else{None}}));
                }
                let total=messages.len();
                Ok(json!({"items":messages.into_iter().skip(offset).take(limit).collect::<Vec<_>>(),"total":total}))
            },
            "lumo_task"=>if let Some(id)=input["id"].as_str(){work_result(&store,&session,id,true)}else{task_page(&store,&session,offset,limit)},
            "lumo_continue"=>{
                let selected=explicit_role()?;
                if input["kind"]=="team" {
                    if selected.is_some() {
                        return Err("本轮已指定一位执行角色，不能接续不同的多角色团队".into());
                    }
                    return Ok(Value::Null);
                }
                let target=followup::confirmation(&store,&snapshot,&session,&input)?;
                if selected.as_deref().is_some_and(|id| target["roleId"] != id) {
                    return Err("原工作与本轮点名的角色不同。请从原任务改派，或为指定角色新建任务".into());
                }
                Ok(target)
            },
            "lumo_state"|"lumo_checkpoint"|"lumo_goal"|"lumo_output"=>runtime::tool(&store,&snapshot,&session,&runtime_run,&method,&input),
            "lumo_stop"=>{
                let work=work_result(&store,&session,input["id"].as_str().unwrap(),false)?;
                if work["status"]=="deleted" {return Err(runtime::DELETED_TASK_NOTICE.into());}
                Ok(Value::Null)
            },
            "lumo_dispatch"=>{
                let role=explicit_role()?;
                let input=policy::dispatch_args(input,role.as_deref())?;
                let (proposal,source)=proposal_for_dispatch(&snapshot,&session,&input,role.is_some())?;
                Ok(json!({"proposal":proposal,"source":source,"dispatchArgs":input,"userSelectedRole":role.is_some(),"confirm":snapshot["lumoSettings"]["confirmDispatch"]==true}))
            },
            _=>Err("未知管家工具".into())
        }
    }).await.map_err(error)??;
        if name == "lumo_goal" {
            super::scheduling_changed(app);
        }
        if name == "lumo_project_setup" {
            let answer = run.request_host_confirmation("关联项目工作目录", prepared.clone()).await?
                .ok_or("请通过原会话的项目配置卡保存工作目录")?;
            let app = app.clone();
            let session = run.request.session_id.clone();
            return tokio::task::spawn_blocking(move || {
                let save = app.save_mutex();
                let _lock = save.blocking_lock();
                let snapshot = crate::host_snapshot::load_compact(&app.workspace_file(), &app.store())?;
                owner(&snapshot, &session)?;
                project_work::setup_result(&snapshot, &prepared, &answer)
            }).await.map_err(error)?;
        }
        if name == "lumo_team_dispatch" {
            return team::dispatch(app, &run, args, prepared).await;
        }
        if name == "lumo_organize_apply" {
            let confirm = !prepared.is_null();
            if confirm {
                run.authorize_host_confirmation("确认会话主题与项目的关联", prepared).await?;
            } else {
                run.authorize_host_operation("整理近期会话", args.clone()).await?;
            }
            if *run.done.borrow() || *run.cancel.borrow() { return Err("任务已结束".into()); }
            return organize::apply(app, &run, args, confirm).await;
        }
        if name == "lumo_continue" {
            if args["kind"]=="team" {
                return team::followup(app,&run,args).await;
            }
            if *run.permission_mode.lock().await == crate::types::PermissionMode::Ask {
                run.authorize_host_operation(
                    "继续原工作",
                    json!({"target":prepared,"instruction":args["instruction"]}),
                )
                .await?;
            }
            if *run.done.borrow() || *run.cancel.borrow() {
                return Err("任务已结束".into());
            }
            let store = app.store();
            let file = app.workspace_file();
            let session = run.request.session_id.clone();
            let parent_run = run_id.to_owned();
            let input = args.clone();
            let (result, events) = tokio::task::spawn_blocking(move || {
                followup::enqueue(&store, &file, &session, &parent_run, &input, &prepared)
            })
            .await
            .map_err(error)??;
            crate::host_execution::publish(app, events);
            if let Some(session_id) = result["work"]["sessionId"].as_str() {
                crate::host_queue_runtime::start(app.clone(), session_id.to_owned());
            }
            changed(app);
            return Ok(result);
        }
        if name == "lumo_stop" {
            if sessions::exists(
                &app.store(),
                args["id"].as_str().unwrap(),
            )? {
                return sessions::stop(app, run_id, args).await;
            }
            run.authorize_host_operation("Lumo 停止任务", args.clone())
                .await?;
            if *run.done.borrow() || *run.cancel.borrow() {
                return Err("任务已结束".into());
            }
            let request=serde_json::from_value(json!({"id":args["id"],"revision":args["revision"],"commandId":args["commandId"],"action":"stop"})).map_err(error)?;
            let item = super::task_inbox_action(app.clone(), request).await?;
            return task_result(&app.store(), &item, true);
        }
        if name == "lumo_dispatch" {
            let dispatch_args = &prepared["dispatchArgs"];
            let user_selected_role = prepared["userSelectedRole"] == true;
            if prepared["confirm"] == true {
                run.authorize_host_confirmation("Lumo 派发确认", dispatch_args.clone())
                    .await?;
            } else if *run.permission_mode.lock().await == crate::types::PermissionMode::Ask {
                run.authorize_host_operation("Lumo 分派任务", dispatch_args.clone())
                    .await?;
            }
            if *run.done.borrow() || *run.cancel.borrow() {
                return Err("任务已结束".into());
            }
            if dispatch_args["kind"] == "session" {
                return sessions::dispatch(app, run_id, dispatch_args, &prepared).await;
            }
            let store = app.store();
            let file = app.workspace_file();
            let parent_session = run.request.session_id.clone();
            let parent_run = run_id.to_owned();
            let dispatch_args = dispatch_args.clone();
            let item = tokio::task::spawn_blocking(move || {
                let snapshot = crate::host_snapshot::load_compact(&file, &store)?;
                let (fresh_proposal, fresh_source) =
                    proposal_for_dispatch(&snapshot, &parent_session, &dispatch_args, user_selected_role)?;
                runtime::submit(
                    &store,
                    &snapshot,
                    &parent_session,
                    &parent_run,
                    &dispatch_args,
                    fresh_proposal,
                    fresh_source,
                )
            })
            .await
            .map_err(error)??;
            changed(app);
            // Only pending proposals may start. A replay must never continue a failed task.
            let item = if item.state == "pending"
                && item
                    .draft
                    .automation
                    .as_ref()
                    .is_none_or(|p| p.dependencies.is_empty())
            {
                automation::start_item(
                    app,
                    item.id.clone(),
                    item.revision,
                    item.draft.clone(),
                    dispatch::StartMode::Concierge,
                )
                .await?
            } else {
                item
            };
            return task_result(&app.store(), &item, true);
        }
        if name == "lumo_task" && args["id"].is_string() {
            let deadline = tokio::time::Instant::now()
                + std::time::Duration::from_millis(args["waitMs"].as_u64().unwrap_or(0));
            let mut value = prepared;
            let queue = app.queue();
            let mut done = run.done.subscribe();
            let mut cancel = run.cancel.subscribe();
            while tokio::time::Instant::now() < deadline && awaiting_result(&value) {
                let changed = queue.changed.notified();
                tokio::pin!(changed);
                // Subscribe before reading so a commit during the read wakes the waiter.
                changed.as_mut().enable();
                let store = app.store();
                let id = args["id"].as_str().unwrap().to_owned();
                let session = run.request.session_id.clone();
                value = tokio::task::spawn_blocking(move || {
                    work_result(&store, &session, &id, true)
                })
                .await
                .map_err(error)??;
                if !awaiting_result(&value) {
                    break;
                }
                tokio::select! {
                    _ = changed => {},
                    _ = tokio::time::sleep_until(deadline) => break,
                    _ = done.wait_for(|done| *done) => return Err("任务已结束".into()),
                    _ = cancel.wait_for(|cancelled| *cancelled) => return Err("任务已结束".into()),
                }
            }
            runtime::observe(&app.store(), run_id, &value)?;
            return Ok(value);
        }
        Ok(prepared)
    })
}

fn awaiting_result(work: &Value) -> bool {
    work["waiting"].as_str().is_none()
        && !matches!(work["status"].as_str(),
            Some("succeeded" | "failed" | "cancelled" | "interrupted" | "deleted" | "completed" | "approval" | "error"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::task_inbox::tests::Directory;
    struct Fixture {
        root: std::path::PathBuf,
        store: HostStore,
        snapshot: Value,
        _cleanup: Directory,
    }
    impl Fixture {
        fn new() -> Self {
            let root =
                std::env::temp_dir().join(format!("lumo-concierge-{}", uuid::Uuid::new_v4()));
            let cleanup = Directory(root.clone());
            let store = HostStore::open(&root).unwrap();
            crate::host_queue::schema(&store).unwrap();
            schema(&store).unwrap();
            let fixture: Value = serde_json::from_str(include_str!(
                "../../../../../packages/protocol/fixtures/single-turn-preparation-v1.json"
            ))
            .unwrap();
            let mut snapshot = fixture["samples"][0]["input"]["configuration"].clone();
            snapshot["version"] = json!(1);
            snapshot["plugins"] = json!([]);
            snapshot["hostEventCursor"] = json!(0);
            snapshot["hostSessionRevision"] = json!(0);
            snapshot["workspaces"] = json!([{"id":"project","name":"真实项目","path":root}]);
            snapshot["providerInstances"] =
                json!([{"id":"79f49ecf-a01c-46f2-80be-95c9247af618","agentId":"codex"}]);
            snapshot["sessions"] = json!([{"providerInstanceId":"79f49ecf-a01c-46f2-80be-95c9247af618","id":"manager","kind":"lumo","name":"Lumo","agentId":"codex","profileId":"","permissionMode":"ask","messages":[]}]);
            crate::storage::save(&root.join("workspace.json"), &snapshot).unwrap();
            Self {
                root,
                store,
                snapshot,
                _cleanup: cleanup,
            }
        }
    }
    #[test]
    fn dropping_fixture_removes_its_database_and_directory() {
        let fixture = Fixture::new();
        let root = fixture.root.clone();
        assert!(fixture.store.identity().is_file());
        drop(fixture);
        assert!(!root.try_exists().unwrap());
    }
    fn args() -> Value {
        json!({"requestId":"stable-request","title":"检查项目","instruction":"检查并报告实际证据","workspaceIds":["project"]})
    }

    #[test]
    fn concierge_dispatch_is_durable_idempotent_scoped_and_inherits_permissions() {
        let f = Fixture::new();
        let (p, s) = proposal(&f.snapshot, "manager", &args()).unwrap();
        assert_eq!(p.draft.permission_mode, "ask");
        assert_eq!(p.draft.workspace_id, "project");
        let first = submit(&f.store, p, s).unwrap();
        let (p, s) = proposal(&f.snapshot, "manager", &args()).unwrap();
        assert_eq!(submit(&f.store, p, s).unwrap().id, first.id);
        assert!(owned(&f.store.connection().unwrap(), "another-session", &first.id).is_err());
        let (started, _) = dispatch::start(
            &f.store,
            &f.root.join("workspace.json"),
            &first.id,
            first.revision,
            first.draft.clone(),
            |_| panic!("project task must use its project directory"),
        )
        .unwrap();
        assert_eq!(started.state, "started");
        let published =
            crate::host_snapshot::load(&f.root.join("workspace.json"), &f.store).unwrap();
        let child = published["sessions"]
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["id"].as_str() == started.session_id.as_deref())
            .unwrap();
        assert_eq!(
            child["providerInstanceId"],
            "79f49ecf-a01c-46f2-80be-95c9247af618"
        );
        assert!(child["kind"].is_null());
        let (p, s) = proposal(&f.snapshot, "manager", &args()).unwrap();
        let replay = submit(&f.store, p, s).unwrap();
        assert_eq!(replay.state, "started");
        assert_eq!(replay.run_id, started.run_id);
        let db = f.store.connection().unwrap();
        assert_eq!(
            db.query_row("SELECT COUNT(*) FROM host_queue_jobs", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            1
        );
        let page = task_page(&f.store, "manager", 0, 20).unwrap();
        assert_eq!(page["total"], 1);
        assert_eq!(page["items"][0]["id"], first.id);
        assert_eq!(
            task_page(&f.store, "another-session", 0, 20).unwrap()["total"],
            0
        );
        let mut changed = args();
        changed["instruction"] = json!("different work");
        let (p, s) = proposal(&f.snapshot, "manager", &changed).unwrap();
        assert!(submit(&f.store, p, s).is_err());
    }

    #[test]
    fn work_receipts_report_waiting_and_review_separately_from_the_execution_result() {
        let f = Fixture::new();
        let (p, s) = proposal(&f.snapshot, "manager", &args()).unwrap();
        let mut pending = submit(&f.store, p, s).unwrap();
        pending.management.error = Some("前置任务失败，未启动下游".into());
        write_on(&f.store.connection().unwrap(), &pending).unwrap();
        assert_eq!(
            task_page(&f.store, "manager", 0, 20).unwrap()["items"][0]["status"],
            "failed"
        );
        pending.management.error = None;
        write_on(&f.store.connection().unwrap(), &pending).unwrap();
        let (started, _) = dispatch::start(
            &f.store,
            &f.root.join("workspace.json"),
            &pending.id,
            pending.revision,
            pending.draft.clone(),
            |_| panic!("project must be reused"),
        )
        .unwrap();
        let db = f.store.connection().unwrap();
        let time = host_store::now() as i64 + 1000;
        db.execute("INSERT INTO host_commands(command_id,session_id,kind,fingerprint,status,created_at,updated_at) VALUES('awaiting-user',?1,'agent.run','test','running',?2,?2)", params![started.session_id,time]).unwrap();
        db.execute("INSERT INTO host_events(command_id,session_id,kind,data,at) VALUES('awaiting-user',?1,'agent.approval',?2,?3)", params![started.session_id,json!({"id":"approval-one","question":true}).to_string(),time]).unwrap();
        let waiting = task_page(&f.store, "manager", 0, 20).unwrap();
        assert_eq!(waiting["items"][0]["status"], "approval");
        assert_eq!(waiting["items"][0]["waiting"], "question");
        db.execute("INSERT INTO host_events(command_id,session_id,kind,data,at) VALUES('awaiting-user',?1,'agent.approval_resolved',?2,?3)", params![started.session_id,json!({"id":"approval-one"}).to_string(),time]).unwrap();
        assert_eq!(
            task_page(&f.store, "manager", 0, 20).unwrap()["items"][0]["status"],
            "running"
        );
        db.execute(
            "UPDATE host_queue SET status='completed' WHERE session_id=?1",
            [started.session_id.as_deref().unwrap()],
        )
        .unwrap();
        db.execute(
            "UPDATE host_commands SET status='succeeded' WHERE command_id='awaiting-user'",
            [],
        )
        .unwrap();
        let review = owned(&db, "manager", &started.id).unwrap();
        let receipt = task_page(&f.store, "manager", 0, 20).unwrap();
        assert_eq!(receipt["items"][0]["stage"], "review");
        assert_eq!(receipt["items"][0]["status"], "succeeded");
        board::apply(
            &f.store,
            &board::Action {
                id: started.id.clone(),
                revision: review.revision,
                command_id: "review-from-concierge".into(),
                action: "accept".into(),
                note: None,
                before_id: None,
                place: false,
                run_id: review.run_id.clone(),
                draft: None,
            },
        )
        .unwrap();
        let accepted = work_result(&f.store, "manager", &started.id, true).unwrap();
        assert_eq!(accepted["stage"], "done");
        assert_eq!(accepted["status"], "succeeded");
        assert_eq!(accepted["sessionId"], receipt["items"][0]["sessionId"]);
    }

    #[test]
    fn project_mention_inherits_projects_and_keeps_dispatch_scoped_to_current_turn() {
        let f = Fixture::new();
        let mut snapshot = f.snapshot.clone();
        let parent = &mut snapshot["sessions"][0];
        parent["kind"] = Value::Null;
        parent["workspaceId"] = json!("project");
        parent["workspaceIds"] = json!(["project"]);
        parent["messages"] = json!([{"role":"user","mentionIds":["lumo:guide"]}]);
        let mut request = args();
        request.as_object_mut().unwrap().remove("workspaceIds");
        let (proposal, source) = proposal(&snapshot, "manager", &request).unwrap();
        assert_eq!(proposal.draft.workspace_ids, vec!["project"]);
        assert_eq!(proposal.draft.permission_mode, "ask");
        assert_eq!(source.id, "lumo:manager");
        request["workspaceIds"] = json!([]);
        assert!(super::proposal(&snapshot, "manager", &request)
            .unwrap()
            .0
            .draft
            .workspace_ids
            .is_empty());
        snapshot["sessions"][0]["messages"]
            .as_array_mut()
            .unwrap()
            .push(json!({"role":"user","mentionIds":[]}));
        assert!(super::proposal(&snapshot, "manager", &request).is_err());
        snapshot["sessions"][0]["messages"]
            .as_array_mut()
            .unwrap()
            .pop();
        snapshot["sessions"][0]["inboxId"] = json!("worker-task");
        assert!(super::proposal(&snapshot, "manager", &request).is_err());
        snapshot["sessions"][0]
            .as_object_mut()
            .unwrap()
            .remove("inboxId");
        snapshot["sessions"][0]["mode"] = json!("team");
        assert!(super::proposal(&snapshot, "manager", &request).is_err());
    }

    #[test]
    fn concierge_rejects_missing_projects_and_non_manager_sessions() {
        let f = Fixture::new();
        let mut invalid = args();
        invalid["workspaceIds"] = json!(["missing"]);
        assert!(proposal(&f.snapshot, "manager", &invalid).is_err());
        let mut snapshot = f.snapshot.clone();
        snapshot["sessions"][0]["kind"] = Value::Null;
        assert!(proposal(&snapshot, "manager", &args()).is_err());
        snapshot["sessions"][0]["kind"] = json!("lumo");
        snapshot["sessions"][0]["archivedAt"] = json!(1);
        assert!(proposal(&snapshot, "manager", &args()).is_err());
        let spec = tools()
            .into_iter()
            .find(|t| t["name"] == "lumo_dispatch")
            .unwrap();
        let mut escalation = args();
        escalation["permissionMode"] = json!("full");
        assert!(crate::tool_input::validate_input(&spec["inputSchema"], &escalation, 0).is_err());
    }
    fn prepare_parent(f: &mut Fixture) -> crate::types::RunRequest {
        f.snapshot["sessions"][0]["messages"] = json!([{"id":"real-user","role":"user","blocks":[{"id":"text","type":"text","text":"读取当前项目情况"}]}]);
        crate::storage::save(&f.root.join("workspace.json"), &f.snapshot).unwrap();
        let fixture: Value = serde_json::from_str(include_str!(
            "../../../../../packages/protocol/fixtures/single-turn-preparation-v1.json"
        ))
        .unwrap();
        let mut request: crate::types::RunRequest =
            serde_json::from_value(fixture["samples"][0]["expected"]["request"].clone()).unwrap();
        request.session_id = "manager".into();
        request.run_id = "manager-current-run".into();
        request.cwd = f.root.to_string_lossy().into();
        request.logical_turn = None;
        runtime::prepare(&f.store, &f.snapshot, &mut request).unwrap();
        request
    }
    #[test]
    fn continuing_an_existing_project_session_queues_one_turn_and_preserves_its_identity() {
        let mut f = Fixture::new();
        f.snapshot["sessions"].as_array_mut().unwrap().push(json!({
            "id":"existing","name":"原项目讨论","workspaceId":"project","directory":f.root,
            "mode":"single","agentId":"codex","permissionMode":"full","messages":[
                {"id":"earlier","role":"user","name":"你","blocks":[{"id":"earlier-text","type":"text","text":"原始约定"}]}
            ],
            "nativeIds":{}
        }));
        let parent = prepare_parent(&mut f);
        let file = f.root.join("workspace.json");
        let input = json!({"id":"existing","kind":"session","workspaceId":"project","commandId":"next",
            "instruction":"补充验证"});
        let mut wrong = input.clone();
        wrong["workspaceId"] = json!("missing");
        assert!(followup::confirmation(&f.store, &f.snapshot, "manager", &wrong).is_err());
        let approved = followup::confirmation(&f.store, &f.snapshot, "manager", &input).unwrap();
        let (first, events) = followup::enqueue(
            &f.store,
            &file,
            "manager",
            &parent.run_id,
            &input,
            &approved,
        )
        .unwrap();
        assert!(!events.is_empty());
        assert_eq!(first["work"]["sessionId"], "existing");
        assert_eq!(first["work"]["kind"], "session");
        assert_eq!(first["work"]["sourceRunId"], parent.run_id);
        let (replay, events) = followup::enqueue(
            &f.store,
            &file,
            "manager",
            &parent.run_id,
            &input,
            &approved,
        )
        .unwrap();
        assert_eq!(first["queuedRunId"], replay["queuedRunId"]);
        assert!(events.is_empty());
        wrong = input.clone();
        wrong["instruction"] = json!("不同内容");
        assert!(followup::enqueue(
            &f.store,
            &file,
            "manager",
            &parent.run_id,
            &wrong,
            &approved
        )
        .is_err());
        let db = f.store.connection().unwrap();
        let raw: String = db
            .query_row("SELECT document FROM host_queue_jobs", [], |row| row.get(0))
            .unwrap();
        let queued: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(queued["request"]["permissionMode"], "ask");
        assert!(queued["request"]["prompt"]
            .as_str()
            .unwrap()
            .contains("原始约定"));
        assert_eq!(task_page(&f.store, "manager", 0, 20).unwrap()["total"], 1);
        assert_eq!(task_page(&f.store, "another", 0, 20).unwrap()["total"], 0);
        assert_eq!(list(&f.store, None, 0, 40).unwrap().total, 0);
        let persisted = crate::host_snapshot::load(&file, &f.store).unwrap();
        assert_eq!(persisted["sessions"].as_array().unwrap().len(), 2);

        let run = first["queuedRunId"].as_str().unwrap();
        assert!(sessions::cancel_queued(&f.store, "existing", "stale-run", "stop-stale").is_err());
        assert!(!sessions::cancel_queued(&f.store, "existing", run, "stop-followup").unwrap().is_empty());
        assert_eq!(sessions::result(&f.store, "manager", "existing", false).unwrap()["status"], "cancelled");

        let mut next = input.clone();
        next["commandId"] = json!("continue-after-stop");
        let approved = followup::confirmation(&f.store, &f.snapshot, "manager", &next).unwrap();
        let (continued, _) = followup::enqueue(&f.store, &file, "manager", &parent.run_id, &next, &approved).unwrap();
        assert_eq!(continued["work"]["sessionId"], "existing");
        assert_eq!(continued["work"]["status"], "queued");
        assert_ne!(continued["queuedRunId"], run);
    }
    #[test]
    fn continuing_role_work_reuses_the_original_conversation_and_role() {
        let mut f = Fixture::new();
        f.snapshot["roles"] = json!([{
            "id":"reviewer","name":"评审","agentId":"codex","configurationVersion":3
        }]);
        f.snapshot["sessions"].as_array_mut().unwrap().push(json!({
            "id":"role-existing","name":"原评审","workspaceId":"project","directory":f.root,
            "mode":"single","agentId":"codex","permissionMode":"ask","nativeIds":{},
            "messages":[{"id":"early-review","role":"assistant","name":"评审","roleId":"reviewer",
                "blocks":[{"id":"review-text","type":"text","text":"建议测试恢复路径"}]}]
        }));
        let parent = prepare_parent(&mut f);
        let input = json!({"id":"role-existing","kind":"session","workspaceId":"project",
            "commandId":"continue-role","instruction":"验证重试"});
        let approved = followup::confirmation(&f.store, &f.snapshot, "manager", &input).unwrap();
        assert_eq!(approved["roleId"], "reviewer");
        let mut restricted = f.snapshot.clone();
        restricted["lumoSettings"] = json!({"roleIds":[]});
        assert!(followup::confirmation(&f.store, &restricted, "manager", &input)
            .unwrap_err().contains("管家可调用范围"));
        let file = f.root.join("workspace.json");
        crate::storage::save(&file, &restricted).unwrap();
        assert!(followup::enqueue(&f.store, &file, "manager", &parent.run_id, &input, &approved)
            .is_err_and(|error| error.contains("管家可调用范围")));
        crate::storage::save(&file, &f.snapshot).unwrap();
        let (queued, _) = followup::enqueue(
            &f.store, &file, "manager", &parent.run_id, &input, &approved,
        ).unwrap();
        assert_eq!(queued["work"]["sessionId"], "role-existing");
        assert_eq!(queued["work"]["roleId"], "reviewer");
        assert_eq!(queued["work"]["roleVersion"], 3);
        let db = f.store.connection().unwrap();
        let cwd: String = db.query_row(
            "SELECT json_extract(document,'$.request.cwd') FROM host_queue_jobs LIMIT 1",
            [], |row| row.get(0),
        ).unwrap();
        assert_eq!(std::path::Path::new(&cwd), dunce::canonicalize(&f.root).unwrap());
    }

    #[test]
    fn one_off_sessions_use_host_queue_without_task_rows_and_replay_without_new_directories() {
        let mut f = Fixture::new();
        let request = prepare_parent(&mut f);
        let mut a = args();
        a["kind"] = json!("session");
        a["stepId"] = json!("query");
        let (p, _) = proposal(&f.snapshot, "manager", &a).unwrap();
        let (first, events) = sessions::create(
            &f.store,
            &f.snapshot,
            "manager",
            &request.run_id,
            &a,
            &p.draft,
            |_| panic!("bound project must reuse its directory"),
        )
        .unwrap();
        assert!(!events.is_empty());
        assert_eq!(first["kind"], "session");
        let (second, events) = sessions::create(
            &f.store,
            &f.snapshot,
            "manager",
            &request.run_id,
            &a,
            &p.draft,
            |_| panic!("replay must not allocate any directory"),
        )
        .unwrap();
        assert_eq!(second["id"], first["id"]);
        assert!(events.is_empty());
        let db = f.store.connection().unwrap();
        for (table, expected) in [
            ("host_queue_jobs", 1),
            ("task_inbox", 0),
            ("lumo_sessions", 1),
            ("lumo_steps", 1),
        ] {
            assert_eq!(
                db.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r
                    .get::<_, i64>(0))
                    .unwrap(),
                expected,
                "{table}"
            );
        }
        let published =
            crate::host_snapshot::load(&f.root.join("workspace.json"), &f.store).unwrap();
        let child = published["sessions"]
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["id"] == first["sessionId"])
            .unwrap();
        assert_eq!(
            std::fs::canonicalize(child["directory"].as_str().unwrap()).unwrap(),
            std::fs::canonicalize(&f.root).unwrap()
        );
        assert_eq!(child["permissionMode"], "ask");
        assert_eq!(child["lumoDelegation"]["sourceRunId"], request.run_id);
        assert_eq!(task_page(&f.store, "manager", 0, 20).unwrap()["total"], 1);
        assert!(sessions::result(&f.store, "foreign", first["id"].as_str().unwrap(), true).is_err());
        assert!(!is_lumo_turn(child));
        let _entry = crate::host_queue::list(&f.store, Some(first["sessionId"].as_str().unwrap()))
            .unwrap()
            .remove(0);
        let later = json!({"id":"later-user-message","role":"user","blocks":[{"id":"later-text","type":"text","text":"用户后续独立问题"}]});
        crate::host_queue::mutate(
            &f.store,
            "later-enqueue",
            first["sessionId"].as_str().unwrap(),
            crate::host_queue::Mutation::Enqueue { message: later },
        )
        .unwrap();
        assert!(!sessions::cancel_queued(
            &f.store,
            first["id"].as_str().unwrap(),
            first["runId"].as_str().unwrap(),
            "stop-delegated-only"
        )
        .unwrap()
        .is_empty());
        let remaining =
            crate::host_queue::list(&f.store, Some(first["sessionId"].as_str().unwrap())).unwrap();
        assert_eq!(remaining.len(), 1);
        assert_eq!(remaining[0].message_id, "later-user-message");
        assert!(sessions::stopped(&db, first["runId"].as_str().unwrap()).unwrap());
        let stopped = sessions::result(&f.store, "manager", first["id"].as_str().unwrap(), true).unwrap();
        assert_eq!(stopped["status"], "cancelled");
        assert_eq!(stopped["revision"], 2);
        let state = runtime::tool(
            &f.store,
            &f.snapshot,
            "manager",
            &request.run_id,
            "lumo_state",
            &json!({}),
        )
        .unwrap();
        assert_eq!(
            runtime::tool(
                &f.store,
                &f.snapshot,
                "manager",
                &request.run_id,
                "lumo_goal",
                &json!({"revision":state["revision"],"action":"complete"})
            )
            .unwrap()["state"],
            "completed"
        );
    }
    #[test]
    fn session_dependencies_and_invalid_selection_leave_no_partial_dispatch() {
        let mut f = Fixture::new();
        let request = prepare_parent(&mut f);
        let mut a = args();
        a["kind"] = json!("session");
        a["dependencies"] = json!(["not-owned"]);
        let (p, _) = proposal(&f.snapshot, "manager", &a).unwrap();
        assert!(sessions::create(
            &f.store,
            &f.snapshot,
            "manager",
            &request.run_id,
            &a,
            &p.draft,
            |_| panic!("invalid request cannot allocate directory")
        )
        .unwrap_err()
        .contains("任务"));
        a["dependencies"] = json!([]);
        a["roleId"] = json!("missing");
        assert!(proposal(&f.snapshot, "manager", &a).is_err());
        assert_eq!(task_page(&f.store, "manager", 0, 20).unwrap()["total"], 0);
        assert_eq!(
            f.store
                .connection()
                .unwrap()
                .query_row("SELECT COUNT(*) FROM host_queue_jobs", [], |r| r
                    .get::<_, i64>(0))
                .unwrap(),
            0
        );
    }
    #[test]
    fn concierge_dispatch_keeps_the_role_on_the_original_user_turn() {
        let mut f = Fixture::new();
        f.snapshot["roles"] = json!([
            {"id":"reviewer","name":"评审","agentId":"codex","automaticPaused":true},
            {"id":"writer","name":"写作","agentId":"codex"}
        ]);
        f.snapshot["sessions"][0]["messages"] = json!([
            {"id":"first","role":"user","mentionIds":["reviewer"],"directRoleIds":["reviewer"]},
            {"id":"later","role":"user","mentionIds":["writer"],"directRoleIds":["writer"]}
        ]);
        let parent = owner(&f.snapshot, "manager").unwrap();
        let selected = policy::explicit_for_run(&f.snapshot, parent, "first-run", Some("first")).unwrap();
        assert_eq!(selected.as_deref(), Some("reviewer"));
        let resolved = policy::dispatch_args(args(), selected.as_deref()).unwrap();
        let (proposal, _) = proposal_for_dispatch(&f.snapshot, "manager", &resolved, true).unwrap();
        assert_eq!(proposal.draft.automation.unwrap().role_id.as_deref(), Some("reviewer"));
        let mut changed = args();
        changed["roleId"] = json!("writer");
        assert!(policy::dispatch_args(changed, selected.as_deref()).is_err());
        assert!(super::proposal(&f.snapshot, "manager", &resolved).is_err());
        assert!(policy::explicit_for_run(&f.snapshot, parent, "other-run", None).unwrap().is_none());
    }

    #[test]
    fn existing_role_capabilities_drive_executor_and_model_without_increasing_permissions() {
        let mut f = Fixture::new();
        f.snapshot["roles"] = json!([
            {"id":"reviewer","name":"评审","identity":"适合复杂项目评审","agentId":"codex","profileId":"","nativeModel":"role-model","reasoningEffort":"high","permissionMode":"full"},
            {"id":"paused","agentId":"codex","automaticPaused":true},
            {"id":"removed-agent","agentId":"gone"}
        ]);
        assert_eq!(policy::pool(&f.snapshot).len(), 1);
        let mut a = args();
        a["roleId"] = json!("reviewer");
        let (p, _) = proposal(&f.snapshot, "manager", &a).unwrap();
        assert_eq!(p.draft.native_model.as_deref(), Some("role-model"));
        assert_eq!(p.draft.reasoning_effort.as_deref(), Some("high"));
        assert_eq!(p.draft.permission_mode, "ask");
        assert_eq!(p.draft.mention_ids, vec!["reviewer"]);
        a["agentId"] = json!("codex");
        assert!(proposal(&f.snapshot, "manager", &a).is_err());
        a.as_object_mut().unwrap().remove("agentId");
        f.snapshot["lumoSettings"] = json!({"roleIds":[]});
        assert!(proposal(&f.snapshot, "manager", &a).is_err());
        assert!(
            policy::account(&f.snapshot, &f.snapshot["sessions"][0], None, "other-agent").is_null()
        );
    }
    #[test]
    fn legacy_limits_are_ignored_while_preferences_apply_without_creating_tasks() {
        let mut f = Fixture::new();
        f.snapshot["lumoSettings"] = json!({"maxTasks":3,"maxElapsedMs":120000,"maxTokens":2000,"instructions":"完成后给出验证证据"});
        let request = prepare_parent(&mut f);
        let state = runtime::tool(
            &f.store,
            &f.snapshot,
            "manager",
            &request.run_id,
            "lumo_state",
            &json!({}),
        )
        .unwrap();
        assert!(state.get("budget").is_none());
        assert_eq!(state["usage"]["tasks"], 0);
        assert!(preference_instructions(&f.snapshot)
            .unwrap()
            .contains("完成后给出验证证据"));
        f.snapshot["lumoSettings"]["maxTasks"] = json!(0);
        assert!(preference_instructions(&f.snapshot).is_ok());
        f.snapshot["lumoSettings"] = json!({"instructions":"偏".repeat(4001)});
        assert!(preference_instructions(&f.snapshot).is_err());
        assert_eq!(task_page(&f.store, "manager", 0, 20).unwrap()["total"], 0);
    }
}
