//! Scope team tools to the current butler turn or its bound execution tree.
use super::{domain, projection};
use crate::{tool_gateway::Context, Hub};
use serde_json::{json, Value};
use tauri::Manager;

pub(crate) fn tools() -> Vec<Value> {
    let id = json!({"type":"string","minLength":1,"maxLength":200});
    let spec = |name, description, properties, required, readonly| {
        json!({
            "name":name,"description":description,
            "inputSchema":{"type":"object","properties":properties,"required":required,"additionalProperties":false},
            "annotations":{"readOnlyHint":readonly}
        })
    };
    vec![
        spec("team_collaboration_list","分页读取团队、成员和任务摘要。未加入任何团队时返回空列表。接收与验收状态以这里的共享阶段为准。",json!({
            "teamId":id,"offset":{"type":"integer","minimum":0},"limit":{"type":"integer","minimum":1,"maximum":50}
        }),json!([]),true),
        spec("team_collaboration_context","根据共享任务 ID 读取同一任务树的要求、分派人、执行进展、讨论结论和最近交付。指定 full 时读取当前任务的完整记录。",json!({
            "taskId":id,"full":{"type":"boolean"}
        }),json!(["taskId"]),true),
        spec("team_collaboration_context_read","按需读取此任务里已由来源成员明确授权给当前成员的单条笔记或交付依据。先查询 context full 取得 contextId。没有授权时停止，任务授权不允许读取其他任务、文件路径、目录或会话。",json!({
            "taskId":id,"contextId":id
        }),json!(["taskId","contextId"]),true),
        spec("team_collaboration_command","按用户目标创建、拆分、调整分派，接收、讨论、提交或验收团队任务。先读团队或任务并核对成员、revision 和交付 version。创建与拆分使用 teamId/title/instruction/assignee，可选 group，拆分另含 parentId。其他动作使用 taskId/revision，按需要补充字段。交付 artifacts 为共享链接或交付引用数组。分派完成表示进入成员收件箱，执行由对方 Host 接收。",json!({
            "localId":id,
            "request":{"type":"object","required":["action","commandId"],"properties":{
                "action":{"enum":["create-task","assign","accept","decline","progress","deliver","review","discuss","reply","resolve","classify-task"]},
                "commandId":id,"teamId":id,"taskId":id,"parentId":id,"assignee":id,"threadId":id,
                "title":{"type":"string","maxLength":200},"instruction":{"type":"string","maxLength":16000},
                "group":{"type":"string","maxLength":80},"type":{"type":"string","maxLength":80},
                "revision":{"type":"integer","minimum":1},"version":{"type":"integer","minimum":1},
                "stage":{"enum":["clarify","ready","running"]},"verdict":{"enum":["accept","rework"]},
                "note":{"type":"string","maxLength":2000},"summary":{"type":"string","maxLength":16000},
                "artifacts":{"type":"array","maxItems":30,"items":{"type":"string","maxLength":1000}},
                "feedback":{"type":"string","maxLength":4000},"anchor":{"type":"string","maxLength":200},
                "text":{"type":"string","maxLength":8000},"blocking":{"type":"boolean"}
            },"additionalProperties":false}
        }),json!(["request"]),false),
    ]
}

pub(crate) async fn dispatch(context: &Context, name: &str, args: &Value) -> Result<Value, String> {
    let spec = tools()
        .into_iter()
        .find(|tool| tool["name"] == name)
        .ok_or("未知团队工具")?;
    crate::tool_input::validate_input(&spec["inputSchema"], args, 0)?;
    let run = context.run().await?;
    let store = context.app.state::<Hub>().host.clone();
    let config = context.snapshot().await?;
    let manager = context.lineage.plugins.is_empty()
        && config["sessions"]
            .as_array()
            .into_iter()
            .flatten()
            .any(|session| {
                session["id"] == context.lineage.session_id
                    && crate::task_inbox::concierge::is_lumo_turn(session)
            });
    let binding = super::session_binding(&store, &context.lineage.session_id)?
        .filter(|binding| binding.mode == "execution");
    if !manager && (binding.is_none() || !context.lineage.plugins.is_empty()) {
        return Err("团队工具仅向管家及当前团队任务的执行会话开放".into());
    }
    let target = if manager {
        args["taskId"]
            .as_str()
            .or_else(|| args["request"]["taskId"].as_str())
            .or_else(|| args["request"]["parentId"].as_str())
    } else {
        binding.as_ref().map(|binding| binding.task_id.as_str())
    };
    let team = args["teamId"]
        .as_str()
        .or_else(|| args["request"]["teamId"].as_str());
    let snapshot = super::execution_snapshot(&context.app, target, team).await?;
    if snapshot["enabled"] != true {
        return Err(super::DISABLED.into());
    }
    context.run().await?;
    let bound = binding.as_ref().and_then(|binding| {
        projection::task(&snapshot, &binding.task_id)
            .filter(|t| t["assignee"] == snapshot["memberId"])
    });
    if !manager && (bound.is_none() || !context.lineage.plugins.is_empty()) {
        return Err("团队工具仅向管家及当前团队任务的执行会话开放".into());
    }
    let in_tree = |task: &Value| {
        manager
            || bound.is_some_and(|bound| {
                task["teamId"] == bound["teamId"]
                    && projection::root_id(&snapshot, bound)
                        .is_some_and(|root| projection::root_id(&snapshot, task) == Some(root))
            })
    };
    match name {
        "team_collaboration_list" => {
            let team_id = args["teamId"].as_str();
            let scope = |id: &Value| {
                bound.is_none_or(|task| manager || &task["teamId"] == id)
                    && team_id.is_none_or(|wanted| id == wanted)
            };
            let tasks = snapshot["tasks"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|task| in_tree(task) && scope(&task["teamId"]));
            let total = tasks.clone().count();
            let tasks:Vec<_> = tasks.skip(args["offset"].as_u64().unwrap_or(0) as usize).take(args["limit"].as_u64().unwrap_or(20) as usize)
                .map(|t|json!({"id":t["id"],"teamId":t["teamId"],"parentId":t["parentId"],"title":t["title"],
                    "assignee":t["assignee"],"stage":t["stage"],"revision":t["revision"],"updatedAt":t["updatedAt"]})).collect();
            let teams: Vec<_> = snapshot["teams"]
                .as_array()
                .into_iter()
                .flatten()
                .filter(|team| scope(&team["id"]))
                .map(|team| {
                    let mut team = team.clone();
                    for member in team["members"].as_array_mut().into_iter().flatten() {
                        if let Some(fields) = member.as_object_mut() {
                            fields.remove("avatar");
                        }
                    }
                    team
                })
                .collect();
            Ok(
                json!({"memberId":snapshot["memberId"],"teams":teams,"tasks":tasks,"total":total,"connected":snapshot["connected"],"error":snapshot["error"]}),
            )
        }
        "team_collaboration_context" => {
            let id = domain::field(args, "taskId")?;
            let task = projection::task(&snapshot, id)
                .filter(|task| in_tree(task))
                .ok_or("没有该任务的访问权限")?;
            if args["full"] == true {
                return Ok(task.clone());
            }
            projection::context(&snapshot, id).ok_or("任务上下文不可用".into())
        }
        "team_collaboration_context_read" => {
            let id = domain::field(args, "taskId")?;
            if !manager && bound.is_none_or(|task| task["id"] != id) {
                return Err("执行会话只能读取当前任务中明确授权的私有记录".into());
            }
            projection::task(&snapshot, id)
                .filter(|task| in_tree(task))
                .ok_or("没有该任务的访问权限")?;
            super::private_context::dispatch(
                &context.app,
                &json!({"action":"read","taskId":id,"contextId":args["contextId"]}),
            )
            .await
        }
        "team_collaboration_command" => {
            let request = &args["request"];
            let local_id = args["localId"].as_str();
            if !manager {
                let bound = bound.ok_or("当前执行未关联团队任务")?;
                let target = match request["action"].as_str() {
                    Some("create-task") => &request["parentId"],
                    _ => &request["taskId"],
                };
                if target != &bound["id"]
                    || (!request["teamId"].is_null() && request["teamId"] != bound["teamId"])
                    || local_id.is_some()
                    || request["action"] == "review"
                {
                    return Err("执行会话仅可处理当前团队任务或拆分其子任务".into());
                }
            }
            run.authorize_host_operation("处理团队任务", args.clone())
                .await?;
            context.run().await?;
            let result =
                super::command(&context.app, request.clone(), local_id.map(str::to_owned)).await?;
            Ok(result["result"].clone())
        }
        _ => Err("未知团队工具".into()),
    }
}
