use super::*;
use crate::task_inbox::{Draft, Proposal, Source};
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request {
    request_id: String,
    project_id: String,
    title: String,
    instruction: String,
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
    let grant = auth::recheck_on(&tx, context, "lumo:propose").map_err(|e| e.error_description)?;
    project(&snapshot, &grant, &input.project_id)?;
    let proposal = Proposal {
        idempotency_key: input.request_id.clone(),
        draft: Draft {
            automation: None,
            title: input.title,
            instruction: input.instruction,
            note: "".into(),
            mention_ids: vec![],
            attachments: vec![],
            workspace_id: input.project_id,
            workspace_ids: vec![],
            workspace_mode: None,
            workspace_path: String::new(),
            agent_id: "".into(),
            profile_id: "".into(),
            native_model: None,
            reasoning_effort: None,
            permission_mode: "ask".into(),
            parameters: Default::default(),
        },
        project_required: true,
        required_parameters: vec![],
        clarification_required: false,
        clarification_note: None,
    };
    let source = Source {
        kind: "mcp".into(),
        id: format!("mcp:{}", grant.id),
        name: grant.client_name.clone(),
        event_id: input.request_id,
        session_id: None,
        evidence: Some(input.evidence),
    };
    let item = crate::task_inbox::submit_on(&tx, proposal, source)?;
    auth::audit_on(&tx, Some(&grant.id), &grant.client_id, "task.proposed")
        .map_err(|e| e.error_description)?;
    tx.commit().map_err(|_| "无法保存提案")?;
    Ok(
        json!({"id":item.id,"state":item.state,"revision":item.revision,"message":"已加入任务收件箱，等待用户确认"}),
    )
}
