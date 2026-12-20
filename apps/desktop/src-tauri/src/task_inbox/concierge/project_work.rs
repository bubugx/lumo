use super::*;
use std::path::Path;

pub(super) fn project<'a>(snapshot: &'a Value, id: &str) -> Result<&'a Value, String> {
    snapshot["workspaces"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|project| project["id"] == id && project["hidden"] != true)
        .ok_or_else(|| "项目不可用，请核对项目并关联工作文件夹".into())
}

pub(super) fn has_working_directory(project: &Value) -> bool {
    let roots = crate::projects::roots(project);
    !roots.is_empty()
        && roots.iter().all(|root| {
            root["path"]
                .as_str()
                .is_some_and(|path| Path::new(path).is_absolute() && Path::new(path).is_dir())
        })
}

pub(super) fn setup_request(snapshot: &Value, args: &Value) -> Result<Value, String> {
    let (id, name) = if let Some(id) = args["workspaceId"].as_str() {
        let project = project(snapshot, id)?;
        (Some(id), project["name"].as_str().unwrap_or(""))
    } else {
        let name = args["name"].as_str().unwrap_or("").trim();
        if name.is_empty() {
            return Err("请先向用户核对项目名称".into());
        }
        (None, name)
    };
    Ok(json!({"lumoAction":"projectSetup","workspaceId":id,"name":name}))
}

pub(super) fn setup_result(snapshot: &Value, request: &Value, id: &str) -> Result<Value, String> {
    host_store::valid_id(id)?;
    if request["workspaceId"]
        .as_str()
        .is_some_and(|expected| expected != id)
    {
        return Err("保存的项目与本次请求不匹配".into());
    }
    let project = project(snapshot, id)?;
    if !has_working_directory(project) {
        return Err("请为本次工作关联可用的项目目录".into());
    }
    Ok(json!({"workspaceId":id,"name":project["name"],"hasWorkingDirectory":true}))
}

pub(super) fn find(
    store: &HostStore,
    snapshot: &Value,
    parent: &str,
    args: &Value,
    offset: usize,
    limit: usize,
) -> Result<Value, String> {
    let workspace = args["workspaceId"].as_str().ok_or("缺少项目标识")?;
    let project = project(snapshot, workspace)?;
    let query = args["query"].as_str().unwrap_or("").trim().to_lowercase();
    let db = store.connection()?;
    let mut statement = db
        .prepare(
            "SELECT id FROM task_inbox WHERE state<>'dismissed'
         AND json_extract(document,'$.management.archivedAt') IS NULL
         AND (json_extract(document,'$.workspaceId')=?1 OR EXISTS(
             SELECT 1 FROM json_each(document,'$.workspaceIds') WHERE value=?1))
         AND (?2='' OR lower(id)=?2 OR instr(lower(json_extract(document,'$.title')),?2)>0
             OR instr(lower(json_extract(document,'$.instruction')),?2)>0)
         ORDER BY updated_at DESC,id LIMIT ?3 OFFSET ?4",
        )
        .map_err(error)?;
    let ids = statement
        .query_map(
            params![workspace, query, limit as i64 + 1, offset as i64],
            |row| row.get::<_, String>(0),
        )
        .map_err(error)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(error)?;
    let tasks = ids
        .iter()
        .take(limit)
        .map(|id| {
            let item = get_on(&db, id)?;
            let mut result = task_result(store, &item, false)?;
            result["instructionExcerpt"] =
                json!(item.draft.instruction.chars().take(500).collect::<String>());
            result["continuable"] = json!(
                item.execution_linked
                    && item.control_pending.is_none()
                    && item
                        .management
                        .workspace
                        .as_ref()
                        .is_none_or(|work| work.status == "ready")
                    && (!item.source.id.starts_with("lumo:")
                        || item.source.session_id.as_deref() == Some(parent))
            );
            Ok::<_, String>(result)
        })
        .collect::<Result<Vec<_>, _>>()?;

    let mut sessions = snapshot["sessions"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|session| {
            followup::ordinary_session(session, parent, false) && !session["archivedAt"].is_number()
        })
        .filter(|session| followup::session_in_project(session, workspace))
        .filter_map(|session| {
            let last = session["messages"]
                .as_array()
                .into_iter()
                .flatten()
                .rev()
                .find(|m| m["role"] == "user");
            let text = last
                .map(|m| {
                    m["blocks"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter(|block| block["type"] == "text")
                        .filter_map(|block| block["text"].as_str())
                        .collect::<Vec<_>>()
                        .join("\n")
                })
                .unwrap_or_default();
            let id = session["id"].as_str()?;
            let title = session["name"].as_str().unwrap_or("");
            (query.is_empty()
                || id.to_lowercase() == query
                || title.to_lowercase().contains(&query)
                || text.to_lowercase().contains(&query))
            .then(|| {
                (
                    session,
                    text,
                    last.and_then(|m| m["time"].as_u64())
                        .or(session["created"].as_u64())
                        .unwrap_or(0),
                )
            })
        })
        .collect::<Vec<_>>();
    sessions.sort_by(|a, b| {
        b.2.cmp(&a.2)
            .then_with(|| a.0["id"].as_str().cmp(&b.0["id"].as_str()))
    });
    let mut session_items = Vec::new();
    for (session, text, _) in sessions.iter().skip(offset).take(limit) {
        let mut item = json!({"id":session["id"],"kind":"session","title":session["name"],
            "status":session["status"],"agentId":session["agentId"],"instructionExcerpt":text.chars().take(500).collect::<String>()});
        item["continuable"] = json!(!followup::owned_by_another_parent(&db, session, parent)?);
        session_items.push(item);
    }
    Ok(
        json!({"workspaceId":workspace,"projectName":project["name"],
        "tasks":{"items":tasks,"nextOffset":(ids.len()>limit).then_some(offset+limit)},
        "sessions":{"items":session_items,"nextOffset":(sessions.len()>offset+limit).then_some(offset+limit)}}),
    )
}
