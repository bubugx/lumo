use super::*;
use crate::task_inbox::{Draft, InitialStage, Proposal, Source};
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request {
    request_id: String,
    project_id: String,
    title: String,
    instruction: String,
    stage: Option<InitialStage>,
    clarification_note: Option<String>,
    #[serde(default)]
    agent_id: String,
    #[serde(default)]
    evidence: String,
}
pub fn propose(
    store: &HostStore,
    file: &Path,
    context: &auth::Context,
    args: Value,
) -> Result<Value, String> {
    let input: Request = serde_json::from_value(args).map_err(|_| "提案参数无效")?;
    let snapshot = host_snapshot::load(file, store)?;
    let mut db = store.connection()?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|_| "无法提交提案")?;
    let scope = match input.stage {
        Some(InitialStage::Running | InitialStage::Review | InitialStage::Done) => auth::TASK_RECORD_SCOPE,
        _ => "lumo:propose",
    };
    let grant = auth::recheck_on(&tx, context, scope).map_err(|e| e.error_description)?;
    project(&snapshot, &grant, &input.project_id)?;
    if !input.agent_id.is_empty()
        && !array(&snapshot, "agents").iter().any(|agent| agent["id"] == input.agent_id)
    {
        return Err("请选择此电脑上已配置的执行器".into());
    }
    let proposal = Proposal {
        idempotency_key: input.request_id.clone(),
        draft: Draft {
            automation: None,
            manual_dispatch: false,
            title: input.title,
            instruction: input.instruction,
            note: "".into(),
            mention_ids: vec![],
            attachments: vec![],
            workspace_id: input.project_id,
            workspace_ids: vec![],
            workspace_mode: None,
            workspace_path: String::new(),
            agent_id: input.agent_id,
            profile_id: "".into(),
            native_model: None,
            reasoning_effort: None,
            permission_mode: "ask".into(),
            parameters: Default::default(),
        },
        project_required: true,
        required_parameters: vec![],
        clarification_required: false,
        clarification_note: input.clarification_note,
    };
    let source = Source {
        kind: "mcp".into(),
        id: format!("mcp:{}", grant.id),
        name: grant.client_name.clone(),
        event_id: input.request_id,
        session_id: None,
        evidence: Some(input.evidence),
    };
    let item = crate::task_inbox::submit_initial_on(&tx, proposal, source, input.stage)?;
    let (audit, message) = if scope == auth::TASK_RECORD_SCOPE {
        ("task.recorded", "已在任务收件箱登记")
    } else if item.stage.as_deref() == Some("clarify") {
        ("task.proposed", "已加入任务收件箱，等待补充任务信息")
    } else {
        ("task.proposed", "已加入任务收件箱，待执行任务遵循执行电脑的全局自动调度")
    };
    auth::audit_on(&tx, Some(&grant.id), &grant.client_id, audit)
        .map_err(|e| e.error_description)?;
    tx.commit().map_err(|_| "无法保存提案")?;
    Ok(
        json!({"id":item.id,"state":item.state,"stage":item.stage,"revision":item.revision,"message":message}),
    )
}
