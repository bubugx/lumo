use super::*;
use crate::types::RunRequest;

const RECENT_NOTES: i64 = 4;
const MAX_CHARS: usize = 1600;

pub(crate) struct TurnContext {
    pub(crate) stamp: String,
    pub(crate) prompt: Option<String>,
}

fn excerpt(text: &str, limit: usize) -> String {
    let visible;
    let text = if text.contains("[@ ") {
        visible = dispatch::display_text(text);
        &visible
    } else {
        text
    };
    let line = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let size = line.chars().count();
    if size <= limit {
        return line;
    }
    let tail = limit / 4;
    line.chars()
        .take(limit - tail - 1)
        .chain(std::iter::once('…'))
        .chain(line.chars().skip(size - tail))
        .collect()
}

fn stage_label(stage: &str) -> &str {
    match stage {
        "clarify" => "待澄清",
        "ready" => "待执行",
        "running" => "执行中",
        "review" => "待审核",
        "done" => "已完成",
        _ => "待确认",
    }
}

fn execution_label(status: &str) -> &str {
    match status {
        "succeeded" => "已完成",
        "failed" => "失败",
        "interrupted" => "中断",
        "cancelled" => "已停止",
        "skipped" => "已跳过",
        _ => "已结束",
    }
}

fn field_label(field: &str) -> &str {
    match field {
        "title" => "任务名称",
        "instruction" => "任务说明",
        "note" => "补充要求",
        "projects" => "执行项目",
        "executor" => "执行器",
        "model" => "模型",
        "reasoning" => "思考深度",
        "permissions" => "操作权限",
        "directory" => "执行位置",
        "parameters" => "任务参数",
        "attachments" => "附件与引用",
        "role" => "负责角色",
        "queue" => "任务队列",
        "rules" => "任务规则",
        "resources" => "关联资源",
        _ => field,
    }
}

fn labelled(label: &str, text: &str, limit: usize) -> String {
    if text.trim().is_empty() {
        return label.to_owned();
    }
    format!("{label}：{}", json!(excerpt(text, limit)))
}

fn current_state(
    db: &Connection,
    item: &Item,
    request: &RunRequest,
) -> Result<Vec<String>, String> {
    let mut lines = vec![labelled("任务", &item.draft.title, 84)];
    lines.push(format!(
        "当前阶段：{}",
        stage_label(item.stage.as_deref().unwrap_or(""))
    ));
    if !item.draft.instruction.trim().is_empty() {
        lines.push(labelled("当前目标", &item.draft.instruction, 180));
    }
    if !item.draft.note.trim().is_empty() {
        lines.push(labelled("当前补充要求", &item.draft.note, 100));
    }
    let (linked_at, linked_run) = linked_run_boundary(db, item, Some(&request.session_id))?;
    let previous: Option<String> = db
        .query_row(
            "SELECT status FROM host_commands
             WHERE session_id=?1 AND kind='agent.run' AND command_id!=?2
               AND status NOT IN ('accepted','running') AND (created_at>=?3 OR command_id=?4)
             ORDER BY created_at DESC,rowid DESC LIMIT 1",
            params![request.session_id, request.run_id, linked_at, linked_run],
            |row| row.get(0),
        )
        .optional()
        .map_err(error)?;
    if let Some(status) = previous {
        lines.push(format!("上一轮执行：{}", execution_label(&status)));
    }
    if let Some(review) = item.reviews.last() {
        let label = match review.verdict.as_str() {
            "accept" => "最近验收通过",
            "rework" if review.id.starts_with("task-continue-") => "最近自动接续",
            "rework" => "最近验收退回修改",
            "record" => "最近登记交付",
            _ => "最近审核记录",
        };
        lines.push(labelled(label, &review.note, 140));
    }
    Ok(lines)
}

fn recent_changes(db: &Connection, id: &str) -> Result<Vec<String>, String> {
    let mut statement = db
        .prepare(
            "SELECT document FROM task_inbox_timeline WHERE task_id=?1
              AND kind IN ('change','stage','recordedProgress') ORDER BY at DESC,id DESC LIMIT 2",
        )
        .map_err(error)?;
    let rows = statement
        .query_map([id], |row| row.get::<_, String>(0))
        .map_err(error)?;
    let mut changes = Vec::new();
    for row in rows {
        match serde_json::from_str::<Detail>(&row.map_err(error)?).map_err(error)? {
            Detail::Change { fields } => {
                let fields = fields
                    .iter()
                    .map(|change| field_label(&change.field))
                    .collect::<Vec<_>>()
                    .join("、");
                changes.push(format!("任务信息变更：{}", excerpt(&fields, 100)));
            }
            Detail::Stage { from, to, note } => changes.push(labelled(
                &format!("阶段变更：{} → {}", stage_label(&from), stage_label(&to)),
                note.as_deref().unwrap_or_default(),
                80,
            )),
            Detail::RecordedProgress { text } => {
                changes.push(labelled("登记外部执行进度", &text, 100));
            }
            _ => {}
        }
    }
    Ok(changes)
}

struct RecentNote {
    line: String,
    version: (String, i64),
}

fn recent_notes(db: &Connection, id: &str) -> Result<Vec<RecentNote>, String> {
    // Project filenames and quoted parent text without loading image previews.
    let mut statement = db
        .prepare(
            "SELECT n.id,n.updated_at,json_extract(n.document,'$.text'),
               json_extract(n.document,'$.editedAt') IS NOT NULL,
               json_extract(n.document,'$.parentId') IS NOT NULL,
               substr(json_extract(p.document,'$.text'),1,180),
               (SELECT json_group_array(name) FROM (
                  SELECT substr(json_extract(value,'$.name'),1,64) AS name
                  FROM json_each(n.document,'$.attachments') LIMIT 2
                ))
             FROM task_inbox_timeline n
             LEFT JOIN task_inbox_timeline p ON p.task_id=n.task_id
               AND p.id=json_extract(n.document,'$.parentId') AND p.kind='note'
             WHERE n.task_id=?1 AND n.kind='note' ORDER BY n.updated_at DESC,n.id DESC LIMIT ?2",
        )
        .map_err(error)?;
    let rows = statement
        .query_map(params![id, RECENT_NOTES], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, bool>(3)?,
                row.get::<_, bool>(4)?,
                row.get::<_, Option<String>>(5)?,
                row.get::<_, String>(6)?,
            ))
        })
        .map_err(error)?;
    rows.map(|row| {
        let (id, updated_at, text, edited, reply, parent, files) = row.map_err(error)?;
        let label = match (reply, edited) {
            (true, true) => "评论（已编辑）",
            (true, false) => "评论",
            (false, true) => "补充记录（已编辑）",
            (false, false) => "补充记录",
        };
        let mut line = labelled(label, &text, 176);
        if let Some(parent) = parent.filter(|text| !text.trim().is_empty()) {
            line.push_str(&format!("，所回复的记录：{}", json!(excerpt(&parent, 48))));
        }
        let names: Vec<String> = serde_json::from_str(&files).map_err(error)?;
        if !names.is_empty() {
            let names: Vec<_> = names.iter().map(|name| excerpt(name, 40)).collect();
            line.push_str(&format!("，附件名称：{}", json!(names)));
        }
        Ok(RecentNote {
            line,
            version: (id, updated_at),
        })
    })
    .collect()
}

pub(crate) fn prepare(
    store: &HostStore,
    request: &RunRequest,
) -> Result<Option<TurnContext>, String> {
    let mut db = store.connection()?;
    let tx = db.transaction().map_err(error)?;
    let owners = {
        let mut statement = tx
            .prepare(
                "SELECT id FROM task_inbox WHERE state='started'
                   AND json_extract(document,'$.sessionId')=?1 LIMIT 2",
            )
            .map_err(error)?;
        let rows = statement
            .query_map([&request.session_id], |row| row.get::<_, String>(0))
            .map_err(error)?;
        rows.collect::<Result<Vec<_>, _>>().map_err(error)?
    };
    let [id] = owners.as_slice() else {
        return Ok(None);
    };
    let mut item = stored_on(&tx, id)?;
    board::project_on(&tx, &mut item)?;
    if !item.execution_linked || item.management.archived_at.is_some() {
        return Ok(None);
    }
    let state = current_state(&tx, &item, request)?;
    let changes = recent_changes(&tx, id)?;
    let notes = recent_notes(&tx, id)?;
    let mut prompt = String::from(
        "[Lumo 当前任务记录摘要]\n以下是本任务近期记录的摘录，请结合本轮请求和实际现场核对。",
    );
    let mut size = prompt.chars().count();
    let mut omitted = false;
    let mut versions = Vec::new();
    for (line, version) in state
        .iter()
        .chain(&changes)
        .map(|line| (line, None))
        .chain(notes.iter().map(|note| (&note.line, Some(&note.version))))
    {
        let width = 1 + line.chars().count();
        if size + width > MAX_CHARS - 16 {
            omitted = true;
            continue;
        }
        prompt.push('\n');
        prompt.push_str(line);
        size += width;
        versions.extend(version);
    }
    if omitted {
        prompt.push_str("\n部分记录已省略。");
    }
    let stamp = host_store::fingerprint(&json!([id, &prompt, versions]));
    let previous = crate::checkpoints::context::previous_task_timeline_stamp(&tx, request)?;
    Ok(Some(TurnContext {
        prompt: (previous.as_deref() != Some(&stamp)).then_some(prompt),
        stamp,
    }))
}
