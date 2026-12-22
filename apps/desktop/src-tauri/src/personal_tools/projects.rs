use super::*;
use crate::host_sessions::{Change, Collection};
use std::path::Path;

pub(super) fn tools() -> Vec<Value> {
    let title = json!({"type":"string","maxLength":120});
    let roots = json!({"type":"array","maxItems":10,"items":{
        "type":"object","properties":{"id":id(),"name":{"type":"string","maxLength":120},
        "path":{"type":"string","minLength":1,"maxLength":4000},
        "filePath":{"type":"string","maxLength":4000}},"required":["path"],"additionalProperties":false
    }});
    let revision = json!({"type":"integer","minimum":0,"maximum":9007199254740990u64});
    let mut list = page();
    list["archived"] = json!({"type":"boolean"});
    vec![
        spec(
            "project_list",
            "查询本机项目，archived=true 查询归档项目。",
            list,
            &[],
            true,
        ),
        spec(
            "project_get",
            "读取项目、修订号和已关联的目录。",
            json!({"id":id()}),
            &["id"],
            true,
        ),
        spec(
            "project_create",
            "创建项目，至少提供名称或一个目录。省略名称时使用首个目录名称。",
            json!({"id":id(),"commandId":id(),"name":title,"roots":roots}),
            &["id", "commandId"],
            false,
        ),
        spec(
            "project_update",
            "使用最新 revision 修改名称或关联目录。roots 是完整目录列表，空列表移除全部关联。",
            json!({"id":id(),"commandId":id(),"revision":revision,"name":title,"roots":roots}),
            &["id", "commandId", "revision"],
            false,
        ),
        spec(
            "project_archive",
            "归档或恢复项目，保留项目文件和会话。",
            json!({"id":id(),"commandId":id(),"revision":revision,"archived":{"type":"boolean"}}),
            &["id", "commandId", "revision", "archived"],
            false,
        ),
        spec(
            "project_delete",
            "移除没有会话、计划或任务引用的项目记录。项目目录和资料继续保留。",
            json!({"id":id(),"commandId":id(),"revision":revision}),
            &["id", "commandId", "revision"],
            false,
        ),
    ]
}

fn view(project: &Value) -> Value {
    json!({"id":project["id"],"name":project["name"],"revision":project["revision"].as_u64().unwrap_or(0),
        "archived":project["hidden"]==true,"path":project["path"],"homePath":project["homePath"],"roots":crate::projects::roots(project)})
}

fn referenced(db: &rusqlite::Connection, snapshot: &Value, id: &Value) -> Result<bool, String> {
    if ["sessions", "schedules"].into_iter().any(|key| {
        entries(snapshot, key).any(|row| {
            row["workspaceId"] == *id
                || row["workspaceIds"]
                    .as_array()
                    .is_some_and(|ids| ids.contains(id))
        })
    }) {
        return Ok(true);
    }
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM task_inbox WHERE json_extract(document,'$.workspaceId')=?1
        OR EXISTS(SELECT 1 FROM json_each(document,'$.workspaceIds') WHERE value=?1))",
        [id.as_str()],
        |row| row.get(0),
    )
    .map_err(|e| e.to_string())
}

fn change(
    db: &rusqlite::Connection,
    snapshot: &Value,
    root: &Path,
    tool: &str,
    args: &Value,
) -> Result<(Edit, Value), String> {
    let id = required(args, "id")?;
    host_store::valid_id(id)?;
    let existing = record(snapshot, "workspaces", &args["id"]);
    let old = existing.unwrap_or(&Value::Null);
    let revision = old["revision"].as_u64().unwrap_or(0);
    if tool == "project_create" {
        if existing.is_some() {
            return Err("项目 ID 已存在，请查询原项目".into());
        }
    } else if existing.is_none() || args["revision"].as_u64() != Some(revision) {
        return Err("项目已更新或移除，请重新读取".into());
    }
    let value = match tool {
        "project_delete" => {
            if referenced(db, snapshot, &args["id"])? {
                return Err("项目仍被会话、计划或任务引用，可先归档".into());
            }
            Value::Null
        }
        "project_archive" => {
            let mut next = old.clone();
            next["hidden"] = args["archived"].clone();
            next
        }
        "project_create" | "project_update" => {
            if tool == "project_update" && args.get("name").is_none() && args.get("roots").is_none()
            {
                return Err("请提供新的项目名称或目录列表".into());
            }
            let mut roots = args["roots"]
                .as_array()
                .cloned()
                .unwrap_or_else(|| crate::projects::roots(old));
            for entry in &mut roots {
                if entry["id"].is_null() {
                    entry["id"] = json!(uuid::Uuid::new_v4().to_string());
                }
            }
            let title = args["name"]
                .as_str()
                .unwrap_or_else(|| old["name"].as_str().unwrap_or(""))
                .trim();
            let title = if title.is_empty() {
                roots
                    .first()
                    .and_then(|entry| entry["path"].as_str())
                    .and_then(|path| Path::new(path).file_name().and_then(|name| name.to_str()))
                    .ok_or("请填写项目名称或添加关联目录")?
            } else {
                title
            };
            if title.chars().any(char::is_control) {
                return Err("项目名称无效".into());
            }
            let mut next = old.as_object().cloned().unwrap_or_default();
            // A rename can also be applied while an old mount is disconnected.
            if existing.is_some() && args.get("roots").is_none() {
                next.insert("name".into(), json!(title));
            } else {
                let mut prepared = crate::projects::prepare(root, id, title, &roots)?;
                next.extend(std::mem::take(prepared.as_object_mut().unwrap()));
                if old["roots"].is_null() && old["path"].is_string() {
                    next.insert("legacyPath".into(), old["path"].clone());
                }
            }
            Value::Object(next)
        }
        _ => return Err("未知项目管理操作".into()),
    };
    let mut value = value;
    let result = if value.is_null() {
        json!({"id":id,"deleted":true})
    } else {
        value["revision"] = json!(revision + 1);
        view(&value)
    };
    Ok((
        Edit::Change(Change {
            collection: Collection::Workspaces,
            id: id.into(),
            value,
        }),
        result,
    ))
}

pub(super) async fn dispatch(context: &Context, tool: &str, args: &Value) -> Result<Value, String> {
    match tool {
        "project_list" | "project_get" => {
            let snapshot = context.snapshot().await?;
            if tool == "project_get" {
                return record(&snapshot, "workspaces", &args["id"])
                    .map(view)
                    .ok_or("项目不存在".into());
            }
            let archived = args["archived"].as_bool().unwrap_or(false);
            Ok(page_of(
                entries(&snapshot, "workspaces")
                    .filter(|project| (project["hidden"] == true) == archived)
                    .map(view),
                args,
            ))
        }
        _ => {
            let root = context.root()?;
            let method = tool.to_owned();
            let input = args.clone();
            edit(context, "projects", tool, args, move |db, snapshot| {
                change(db, snapshot, &root, &method, &input)
            })
            .await
        }
    }
}
