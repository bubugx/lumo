//! Scoped host views. Never serialize the workspace, provider configuration,
//! raw command result, tool input, resume seed or internal launch request.
mod files;
#[cfg(test)]
mod tests;
pub(super) mod writes;
use super::{auth, http};
use crate::host_store::HostStore;
use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};
use std::{
    path::{Path, PathBuf},
    sync::Arc,
};

pub struct HostTools {
    pub store: HostStore,
    /// Production caller loads the saved projection under Hub.save_lock.
    pub snapshot: Arc<dyn Fn() -> Result<Value, String> + Send + Sync>,
    pub private_roots: Vec<PathBuf>,
    /// Native adapter owns Hub.save_lock across trusted snapshot resolution,
    /// authorization recheck, durable commit and file projection repair.
    pub write: Option<Arc<Write>>,
}
type Write = dyn Fn(&auth::Context, &str, Value) -> Result<Value, String> + Send + Sync;
fn text(value: &Value, key: &str, max: usize) -> Value {
    value[key]
        .as_str()
        .map(|s| json!(s.chars().take(max).collect::<String>()))
        .unwrap_or(Value::Null)
}
fn id<'a>(args: &'a Value, key: &str) -> Result<&'a str, String> {
    args[key]
        .as_str()
        .filter(|s| !s.is_empty() && s.len() <= 200 && !s.chars().any(char::is_control))
        .ok_or_else(|| format!("参数 {key} 无效"))
}
fn limit(args: &Value) -> Result<usize, String> {
    match args.get("limit") {
        None => Ok(50),
        Some(v) => v
            .as_u64()
            .filter(|n| (1..=100).contains(n))
            .map(|n| n as usize)
            .ok_or("查询条数需要在 1–100 之间".into()),
    }
}
fn cursor(args: &Value) -> Result<u64, String> {
    match args.get("cursor") {
        None => Ok(0),
        Some(v) => v
            .as_u64()
            .filter(|n| *n <= 9_007_199_254_740_991)
            .ok_or("事件游标无效".into()),
    }
}
fn offset(args: &Value) -> Result<usize, String> {
    match args.get("offset") {
        None => Ok(0),
        Some(v) => v
            .as_u64()
            .filter(|n| *n <= 100_000)
            .map(|n| n as usize)
            .ok_or("分页位置无效".into()),
    }
}
fn fields(args: &Value, allowed: &[&str]) -> Result<(), String> {
    if !args.is_object()
        || args
            .as_object()
            .unwrap()
            .keys()
            .any(|k| !allowed.contains(&k.as_str()))
    {
        return Err("工具参数包含未支持的字段".into());
    }
    Ok(())
}
fn array<'a>(snapshot: &'a Value, key: &str) -> &'a [Value] {
    snapshot[key].as_array().map(Vec::as_slice).unwrap_or(&[])
}
pub(super) fn project<'a>(
    snapshot: &Value,
    g: &'a auth::Grant,
    key: &str,
) -> Result<&'a auth::Project, String> {
    let granted = g
        .projects
        .iter()
        .find(|p| p.id == key)
        .ok_or("项目不在授权范围内")?;
    let saved = array(snapshot, "workspaces")
        .iter()
        .find(|p| p["id"] == key)
        .ok_or("授权项目已移除")?;
    let root = std::fs::canonicalize(saved["path"].as_str().ok_or("项目路径不可用")?)
        .map_err(|_| "项目目录已不可用")?;
    if !root.is_dir() {
        return Err("项目目录已不可用".into());
    }
    let pinned = match saved["filePath"].as_str() {
        Some(p) => {
            let file = std::fs::canonicalize(p).map_err(|_| "授权文件已不可用")?;
            if !file.is_file() || !file.starts_with(&root) {
                return Err("授权文件已不可用或已移出项目".into());
            }
            Some(file.to_string_lossy().into_owned())
        }
        None => None,
    };
    if root != Path::new(&granted.root) || pinned != granted.file_path {
        return Err("项目路径已改变，请在客户端重新授权".into());
    }
    Ok(granted)
}
pub(super) fn session<'a>(
    snapshot: &'a Value,
    g: &auth::Grant,
    key: &str,
) -> Result<&'a Value, String> {
    let s = array(snapshot, "sessions")
        .iter()
        .find(|s| s["id"] == key)
        .ok_or("会话不在授权范围内或已移除")?;
    let p = project(
        snapshot,
        g,
        s["workspaceId"].as_str().ok_or("会话未关联已授权项目")?,
    )?;
    if let Some(directory) = s["directory"].as_str() {
        let root = std::fs::canonicalize(directory).map_err(|_| "会话目录不可用")?;
        if !root.starts_with(&p.root) {
            return Err("会话实际目录不在授权项目内".into());
        }
    }
    if p.file_path.is_some() && s["filePath"].as_str() != p.file_path.as_deref() {
        return Err("会话未绑定已授权文件".into());
    }
    Ok(s)
}
fn thread(s: &Value) -> Value {
    json!({"id":s["id"],"projectId":s["workspaceId"],"name":text(s,"name",200),"mode":text(s,"mode",32),"savedStatus":text(s,"status",32),"createdAt":s["created"].as_u64(),"archived":s["archivedAt"].is_number()})
}
fn description(name: &str, description: &str, properties: Value, required: &[&str]) -> Value {
    json!({"name":name,"description":description,"inputSchema":{"type":"object","properties":properties,"required":required,"additionalProperties":false},"annotations":{"readOnlyHint":true,"destructiveHint":false,"idempotentHint":true,"openWorldHint":false}})
}
impl http::Tools for HostTools {
    fn list(&self, context: &auth::Context) -> Value {
        let mut tools = Vec::new();
        let can_propose = context.grant.scopes.iter().any(|scope| scope == "lumo:propose");
        let can_record = context.grant.scopes.iter().any(|scope| scope == auth::TASK_RECORD_SCOPE);
        if self.write.is_some() && (can_propose || can_record) {
            let mut stages = Vec::new();
            let mut required = vec!["requestId", "projectId", "title", "instruction"];
            if can_propose {
                stages.extend(["clarify", "ready"]);
            } else {
                required.extend(["stage", "evidence"]);
            }
            if can_record {
                stages.extend(["running", "review", "done"]);
            }
            let mut tool = description(
                "lumo_propose_task",
                "把任务写入已授权项目的收件箱。省略 stage 时按提案信息选择待澄清或待执行。ready 需要已配置的 agentId。running、review、done 需要提交外部进度或交付 evidence。requestId 重试时保持一致。",
                json!({
                    "requestId": {"type": "string", "maxLength": 160},
                    "projectId": {"type": "string"},
                    "title": {"type": "string", "maxLength": 160},
                    "instruction": {"type": "string", "maxLength": 64000},
                    "stage": {"type": "string", "enum": stages},
                    "agentId": {"type": "string", "maxLength": 160},
                    "clarificationNote": {"type": "string", "maxLength": 16000},
                    "evidence": {"type": "string", "maxLength": 16000}
                }),
                &required,
            );
            tool["annotations"]["readOnlyHint"] = json!(false);
            tools.push(tool);
        }
        if context.grant.scopes.iter().any(|s| s == "lumo:read") {
            tools.extend([
                description("lumo_projects","列出本机批准的项目。",json!({}),&[]),
                description("lumo_threads","列出项目内的会话。",json!({"projectId":{"type":"string"},"limit":{"type":"integer","minimum":1,"maximum":100},"offset":{"type":"integer","minimum":0,"maximum":100000}}),&["projectId"]),
                description("lumo_thread","查看最近保存的消息及游标之后的实时事件。olderMessagesBefore 可传回 beforeMessageId 读取更早消息；事件按 sequence 和 delta 合并。文字可能截断，工具参数不会返回。",json!({"threadId":{"type":"string"},"limit":{"type":"integer","minimum":1,"maximum":100},"cursor":{"type":"integer","minimum":0},"beforeMessageId":{"type":"string"}}),&["threadId"]),
                description("lumo_providers","列出可信 Agent/模型配置标识，不包含凭据、命令或环境。",json!({}),&[]),
                description("lumo_task","查看本项目任务的宿主回执状态，不返回内部执行请求。",json!({"threadId":{"type":"string"},"commandId":{"type":"string"}}),&["threadId","commandId"]),
            ]);
        }
        #[cfg(unix)]
        if context.grant.scopes.iter().any(|s| s == "lumo:files") {
            tools.push(description("lumo_read_file","只读项目内的 UTF-8 普通文件，最多 128 KiB；拒绝符号链接、硬链接、私有目录、二进制和越界路径。",json!({"projectId":{"type":"string"},"path":{"type":"string"}}),&["projectId","path"]));
        }
        if self.write.is_some() && context.grant.scopes.iter().any(|s| s == "lumo:create") {
            let mut tool = description("lumo_create_thread","在已批准项目内创建普通空会话，不启动 Agent。requestId 必须在重试时保持一致；同一授权内同 ID 不同内容会拒绝。不会切换客户端当前页面或恢复已删除的会话。",json!({"requestId":{"type":"string","minLength":1,"maxLength":200},"projectId":{"type":"string"},"agentId":{"type":"string"},"profileId":{"type":"string"},"name":{"type":"string","minLength":1,"maxLength":120}}),&["requestId","projectId","agentId"]);
            tool["annotations"]["readOnlyHint"] = json!(false);
            tools.push(tool);
        }
        if self.write.is_some() && context.grant.scopes.iter().any(|s| s == "lumo:execute") {
            for mut tool in [
                description("lumo_execute_thread","向已批准项目的普通会话提交文本任务，使用客户端保存的 Agent/账号/模型，审批为询问。排队与运行不依赖前台页面；团队和目标会话不接管。requestId 在重试时保持不变，同一授权内不可用于不同内容。返回 queued 只表示已入队，可用 lumo_task 查询实际状态。",json!({"requestId":{"type":"string","minLength":1,"maxLength":200},"threadId":{"type":"string"},"text":{"type":"string","minLength":1,"maxLength":262144}}),&["requestId","threadId","text"]),
                description("lumo_stop_task","停止本次授权自己提交的任务。未执行任务移出队列，运行任务先返回 cancel_requested，实际停止后通过 lumo_task 查询。不会停止其他授权或本机用户的任务，也不回滚已经产生的文件修改。requestId 重试时保持一致。",json!({"requestId":{"type":"string","minLength":1,"maxLength":200},"threadId":{"type":"string"},"commandId":{"type":"string"}}),&["requestId","threadId","commandId"]),
            ] {
                tool["annotations"]["readOnlyHint"]=json!(false);
                tool["annotations"]["destructiveHint"]=json!(true);
                tools.push(tool);
            }
        }
        json!(tools)
    }
    fn call(&self, context: &auth::Context, name: &str, args: Value) -> Result<Value, String> {
        if matches!(
            name,
            "lumo_create_thread" | "lumo_execute_thread" | "lumo_stop_task" | "lumo_propose_task"
        ) {
            return self.write.as_ref().ok_or("写入接口尚未开放")?(context, name, args);
        }
        let allowed: &[&str] = match name {
            "lumo_projects" | "lumo_providers" => &[],
            "lumo_threads" => &["projectId", "limit", "offset"],
            "lumo_thread" => &["threadId", "limit", "cursor", "beforeMessageId"],
            "lumo_task" => &["threadId", "commandId"],
            "lumo_read_file" => &["projectId", "path"],
            _ => return Err("工具不存在或未开放".into()),
        };
        fields(&args, allowed)?;
        let snapshot = (self.snapshot)()?;
        if !snapshot.is_null() {
            crate::host_snapshot::valid_workspace(&snapshot)?;
        }
        let mut db = self.store.connection()?;
        let tx = db.transaction().map_err(|_| "无法读取宿主状态")?;
        let g = auth::recheck_on(
            &tx,
            context,
            if name == "lumo_read_file" {
                "lumo:files"
            } else {
                "lumo:read"
            },
        )
        .map_err(|e| e.error_description)?;
        let output = match name {
            "lumo_projects" => {
                let projects: Vec<_> = g
                    .projects
                    .iter()
                    .filter(|p| project(&snapshot, &g, &p.id).is_ok())
                    .map(|p| json!({"id":p.id,"name":p.name,"fileProject":p.file_path.is_some()}))
                    .collect();
                json!({"projects":projects})
            }
            "lumo_providers" => {
                let agents:Vec<_>=array(&snapshot,"agents").iter().take(128).map(|a|json!({"id":text(a,"id",200),"name":text(a,"name",200),"protocol":text(a,"protocol",32)})).collect();
                let profiles:Vec<_>=array(&snapshot,"profiles").iter().take(256).map(|p|json!({"id":text(p,"id",200),"name":text(p,"name",200),"model":text(p,"model",200)})).collect();
                json!({"agents":agents,"models":profiles})
            }
            "lumo_threads" => {
                let p = project(&snapshot, &g, id(&args, "projectId")?)?;
                let n = limit(&args)?;
                let offset = offset(&args)?;
                let threads: Vec<_> = array(&snapshot, "sessions")
                    .iter()
                    .filter(|s| {
                        s["workspaceId"] == p.id
                            && session(&snapshot, &g, s["id"].as_str().unwrap_or("")).is_ok()
                    })
                    .skip(offset)
                    .take(n + 1)
                    .map(thread)
                    .collect();
                json!({"threads":threads.iter().take(n).collect::<Vec<_>>(),"hasMore":threads.len()>n,"nextOffset":offset+n.min(threads.len())})
            }
            "lumo_thread" => {
                let s = session(&snapshot, &g, id(&args, "threadId")?)?;
                let n = limit(&args)?;
                let messages = array(s, "messages");
                let end = if args.get("beforeMessageId").is_some() {
                    let before = id(&args, "beforeMessageId")?;
                    messages
                        .iter()
                        .position(|m| m["id"] == before)
                        .ok_or("消息分页位置已不存在，请重新查询")?
                } else {
                    messages.len()
                };
                let mut shown = Vec::new();
                let mut message_bytes = 0;
                for message in messages[..end].iter().rev().take(n) {
                    let view = safe_message(message);
                    let bytes = view.to_string().len();
                    if message_bytes + bytes > 128 * 1024 {
                        break;
                    }
                    message_bytes += bytes;
                    shown.push(view);
                }
                let earlier = end > shown.len();
                shown.reverse();
                let older = if earlier {
                    shown
                        .first()
                        .and_then(|m| m["id"].as_str())
                        .map(String::from)
                } else {
                    None
                };
                let requested = cursor(&args)?;
                let retained: u64 = tx
                    .query_row(
                        "SELECT value FROM host_meta WHERE key='retained_after'",
                        [],
                        |r| r.get::<_, i64>(0).map(|v| v as u64),
                    )
                    .map_err(|_| "无法读取宿主事件")?;
                let saved = crate::host_store::projection_cursor(&snapshot)?.unwrap_or(0);
                let head:u64=tx.query_row("SELECT MAX(COALESCE((SELECT MAX(sequence) FROM host_events),0),(SELECT value FROM host_meta WHERE key='retained_after'))",[],|r|r.get::<_,i64>(0).map(|v|v as u64)).map_err(|_|"无法读取宿主事件")?;
                if requested > head {
                    return Err("事件游标超过当前宿主位置".into());
                }
                let after = if requested == 0 {
                    saved.max(retained)
                } else {
                    requested
                };
                let mut query=tx.prepare("SELECT sequence,command_id,kind,data,at FROM host_events WHERE session_id=?1 AND sequence>?2 ORDER BY sequence LIMIT ?3").map_err(|_|"无法读取宿主事件")?;
                let mut events = query
                    .query_map(params![s["id"].as_str(), after as i64, n as i64 + 1], |r| {
                        Ok((
                            r.get::<_, i64>(0)? as u64,
                            r.get::<_, String>(1)?,
                            r.get::<_, String>(2)?,
                            r.get::<_, String>(3)?,
                            r.get::<_, i64>(4)? as u64,
                        ))
                    })
                    .map_err(|_| "无法读取宿主事件")?
                    .collect::<Result<Vec<_>, _>>()
                    .map_err(|_| "无法读取宿主事件")?;
                let mut more = events.len() > n;
                events.truncate(n);
                let mut next = after;
                let mut live = Vec::new();
                let mut event_bytes = 0;
                for (seq, cmd, kind, raw, at) in &events {
                    if let Some(view) = safe_event(*seq, cmd, kind, raw, *at) {
                        let bytes = view.to_string().len();
                        if event_bytes + bytes > 128 * 1024 {
                            more = true;
                            break;
                        }
                        event_bytes += bytes;
                        live.push(view);
                    }
                    next = *seq;
                }
                json!({"thread":thread(s),"messages":shown,"messagesTruncated":earlier,"olderMessagesBefore":older,"savedCursor":saved,"events":live,"nextCursor":next,"hasMore":more,"snapshotRequired":requested>0 && requested<retained})
            }
            "lumo_task" => {
                let s = session(&snapshot, &g, id(&args, "threadId")?)?;
                let mut row:Option<(String,String,i64,i64)>=tx.query_row("SELECT kind,status,created_at,updated_at FROM host_commands WHERE session_id=?1 AND command_id=?2",params![s["id"].as_str(),id(&args,"commandId")?],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).optional().map_err(|_|"无法读取任务回执")?;
                if row.is_none() {
                    let exists:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='host_queue_jobs')",[],|r|r.get(0)).map_err(|_|"无法读取任务回执")?;
                    if exists {
                        row=tx.query_row("SELECT 'agent.run',q.status,q.created_at,q.updated_at FROM host_queue q JOIN host_queue_jobs j ON j.message_id=q.message_id WHERE q.session_id=?1 AND json_extract(j.document,'$.request.runId')=?2",params![s["id"].as_str(),id(&args,"commandId")?],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).optional().map_err(|_|"无法读取排队任务回执")?;
                    }
                }
                let Some((kind, status, created, updated)) = row else {
                    return Err("任务不属于此会话或不存在".into());
                };
                json!({"commandId":args["commandId"],"threadId":s["id"],"kind":kind,"status":status,"createdAt":created,"updatedAt":updated})
            }
            "lumo_read_file" => {
                let p = project(&snapshot, &g, id(&args, "projectId")?)?;
                let path = args["path"].as_str().ok_or("文件路径无效")?;
                files::read(p, path, &self.private_roots)?
            }
            _ => unreachable!(),
        };
        Ok(output)
    }
}
fn safe_message(m: &Value) -> Value {
    let content: Vec<_> = array(m, "blocks")
        .iter()
        .filter(|b| b["type"] == "text")
        .collect();
    let blocks: Vec<_> = content
        .iter()
        .take(4)
        .map(|b| text(b, "text", 4096))
        .collect();
    json!({"id":text(m,"id",200),"role":text(m,"role",32),"blocks":blocks,"status":text(m,"status",32),"createdAt":m["time"].as_u64(),"contentTruncated":content.len()>4 || content.iter().take(4).any(|b|b["text"].as_str().is_some_and(|t|t.chars().count()>4096))})
}
fn safe_event(sequence: u64, command: &str, kind: &str, raw: &str, at: u64) -> Option<Value> {
    let data: Value = serde_json::from_str(raw).ok()?;
    let view = match kind {
        "agent.text" => {
            json!({"id":text(&data,"id",200),"text":text(&data,"text",16_384),"delta":data["delta"].as_bool().unwrap_or(false),"contentTruncated":data["text"].as_str().is_some_and(|t|t.chars().count()>16_384)})
        }
        "agent.tool" => {
            json!({"id":text(&data,"id",200),"name":text(&data,"name",200),"title":text(&data,"title",500),"status":text(&data,"status",32)})
        }
        "agent.status" | "agent.done" => json!({"status":text(&data,"status",32)}),
        "agent.error" => json!({"failed":true}),
        "agent.approval" => json!({"waitingForLocalApproval":true}),
        "agent.approval_resolved" => json!({"waitingForLocalApproval":false}),
        _ => return None,
    };
    Some(json!({"sequence":sequence,"commandId":command,"kind":kind,"at":at,"data":view}))
}
