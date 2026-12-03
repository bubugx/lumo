use crate::Hub;
use serde_json::{json, Value};
use std::path::Path;

const LIMIT: usize = 20;
const CONTEXT_LIMIT: usize = 20_000;

fn field<'a>(value: &'a Value, key: &str) -> &'a str {
    value[key].as_str().unwrap_or_default()
}

fn identifier(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 64
        && value.as_bytes()[0].is_ascii_alphanumeric()
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-._".contains(&b))
}

pub(crate) fn validate(manifest: &Value) -> Result<(), String> {
    let Some(sources) = manifest.pointer("/contributes/composerReferences") else {
        return Ok(());
    };
    let mut seen = std::collections::HashSet::new();
    let sources = sources
        .as_array()
        .filter(|s| !s.is_empty() && s.len() <= 8)
        .ok_or("对话引用应为 1–8 个来源")?;
    for source in sources {
        let id = field(source, "id");
        let label = field(source, "label").trim();
        if !identifier(id) || !seen.insert(id) || label.is_empty() || label.chars().count() > 40 {
            return Err("对话引用来源需要唯一的 id 和有效的名称".into());
        }
        let permission = match (field(manifest, "id"), field(source, "source")) {
            (_, "storage") => "storage",
            ("lumo.requirements", "requirements") => "requirements.read",
            ("lumo.figma", "design") => "design.read",
            _ => return Err("对话引用来源无效".into()),
        };
        if !manifest["permissions"]
            .as_array()
            .is_some_and(|ps| ps.contains(&json!(permission)))
        {
            return Err(format!("对话引用来源需要 {permission} 权限"));
        }
    }
    Ok(())
}

fn item(id: &str, title: &str, description: &str) -> Option<Value> {
    if id.is_empty()
        || id.len() > 200
        || id
            .chars()
            .any(|c| c.is_control() || matches!(c, ':' | '"' | '[' | ']'))
        || title.trim().is_empty()
    {
        return None;
    }
    Some(json!({
        "itemId": id,
        "name": title.replace(['\n', '\r'], " ").chars().take(160).collect::<String>(),
        "description": description.replace(['\n', '\r'], " ").chars().take(160).collect::<String>(),
    }))
}

fn requirement_title(doc: &Value) -> String {
    format!("{} {}", field(doc, "number"), field(doc, "title"))
}

fn list(
    root: &Path,
    plugin: &str,
    source: &Value,
    query: &str,
    offset: usize,
    limit: usize,
) -> Result<Vec<Value>, String> {
    let matches = |value: &str| value.to_lowercase().contains(query);
    let rows = match field(source, "source") {
        "requirements" => {
            let docs = crate::requirements::execute(
                root,
                plugin,
                "list",
                &json!({"query":query,"offset":offset,"limit":limit}),
                "",
                Value::Null,
            )?;
            docs["items"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|doc| {
                    item(
                        field(doc, "id"),
                        &requirement_title(doc),
                        field(doc, "excerpt"),
                    )
                })
                .collect()
        }
        "design" => crate::design::dispatch(root, plugin, "list", &json!({}))?
            .as_array()
            .into_iter()
            .flatten()
            .filter(|doc| matches(field(doc, "name")) || matches(field(doc, "id")))
            .filter_map(|doc| {
                item(
                    field(doc, "id"),
                    field(doc, "name"),
                    &format!("{} 页", doc["pageCount"].as_u64().unwrap_or(0)),
                )
            })
            .skip(offset)
            .take(limit)
            .collect(),
        _ => {
            let mut results = Vec::new();
            let collection = format!("composer.{}", field(source, "id"));
            let mut storage_offset = 0;
            let mut remaining_skip = offset;
            loop {
                let page = crate::client_storage::records(
                    root,
                    plugin,
                    "list",
                    &json!({"collection":collection,"limit":100,"offset":storage_offset,"includeValues":true}),
                )?;
                let Some(rows) = page["items"].as_array().filter(|rows| !rows.is_empty()) else {
                    break;
                };
                for row in rows {
                    let record = &row["value"];
                    if !record["text"]
                        .as_str()
                        .is_some_and(|s| !s.trim().is_empty())
                    {
                        continue;
                    }
                    let name = field(record, "title");
                    let description = field(record, "description");
                    let id = field(row, "key");
                    if matches(name) || matches(description) || matches(id) {
                        if let Some(row) = item(id, name, description) {
                            if remaining_skip > 0 {
                                remaining_skip -= 1;
                            } else {
                                results.push(row);
                            }
                        }
                    }
                    if results.len() == limit {
                        break;
                    }
                }
                storage_offset += rows.len();
                if results.len() == limit
                    || storage_offset >= page["total"].as_u64().unwrap_or(0) as usize
                {
                    break;
                }
            }
            results
        }
    };
    Ok(rows)
}

fn resolve(root: &Path, plugin: &str, source: &Value, id: &str) -> Result<Value, String> {
    let mut grant = None;
    let (title, contents) = match field(source, "source") {
        "requirements" => {
            let doc = crate::requirements::execute(
                root,
                plugin,
                "get",
                &json!({"id":id}),
                "",
                Value::Null,
            )?;
            if doc["archived"] == true {
                return Err("需求已归档，请重新选择".into());
            }
            let comments = doc["comments"]
                .as_array()
                .into_iter()
                .flatten()
                .rev()
                .take(12)
                .map(|c| format!("- {}", field(c, "body")))
                .collect::<Vec<_>>()
                .join("\n");
            let body = format!(
                "编号 {} · 版本 {} · 状态 {}\n需求 ID {id}。可搜索 requirements 并用 requirements_get 按需读取最新正文、完整讨论和活动。\n\n{}\n\n最近讨论\n{}",
                field(&doc, "number"),
                doc["revision"],
                field(&doc, "status"),
                field(&doc, "plainText"),
                comments
            );
            (requirement_title(&doc), body)
        }
        "design" => {
            let doc = crate::design::dispatch(root, plugin, "get", &json!({"projectId":id}))?;
            let reference = format!(
                "composer-design-{}",
                crate::host_store::fingerprint(&json!([plugin, id]))
            );
            grant = Some(json!({
                "id":reference,"pluginId":plugin,"label":doc["name"],"dataKey":"composer",
                "scope":{"projectId":id,"fileKey":id,"nodeId":"document","access":"read"}
            }));
            let mut pending = doc["pageIds"]
                .as_array()
                .into_iter()
                .flatten()
                .rev()
                .collect::<Vec<_>>();
            let mut layers = Vec::new();
            let mut bytes = 0;
            let mut seen = std::collections::HashSet::new();
            while let Some(id) = pending.pop().and_then(Value::as_str) {
                if !seen.insert(id) {
                    continue;
                }
                let node = &doc["nodes"][id];
                if !node.is_object() {
                    continue;
                }
                let entry = json!({
                    "id":id,"parentId":node["parentId"],"type":node["type"],"name":node["name"],
                    "x":node["x"],"y":node["y"],"width":node["width"],"height":node["height"],
                    "fill":node["fill"],"layout":node["layout"],"text":field(node,"text").chars().take(600).collect::<String>(),
                }).to_string();
                bytes += entry.len() + 1;
                if bytes > 18_000 {
                    layers.push("…其余图层见 Design 原稿。".into());
                    break;
                }
                layers.push(entry);
                pending.extend(node["children"].as_array().into_iter().flatten().rev());
            }
            (
                field(&doc, "name").into(),
                format!(
                    "设计稿 ID {id} · 版本 {}\n只读引用 ID {reference}。可搜索 Design 并用 design_document 查询图层，或用 design_preview 查看实际画面。\n图层结构\n{}",
                    doc["revision"],
                    layers.join("\n")
                ),
            )
        }
        _ => {
            let record = crate::client_storage::records(
                root,
                plugin,
                "get",
                &json!({"collection":format!("composer.{}",field(source,"id")),"key":id}),
            )?;
            (
                field(&record, "title").to_owned(),
                field(&record, "text").to_owned(),
            )
        }
    };
    if item(id, &title, "").is_none() || contents.trim().is_empty() {
        return Err("引用内容已移除或不可用，请重新选择".into());
    }
    let mut chars = contents.chars();
    let mut text: String = chars.by_ref().take(CONTEXT_LIMIT).collect();
    if chars.next().is_some() {
        text.push_str("\n…引用内容已截断。");
    }
    Ok(json!({"title":title.chars().take(160).collect::<String>(), "text":text, "grant":grant}))
}

#[tauri::command]
pub async fn plugin_composer_reference(
    state: tauri::State<'_, Hub>,
    plugin_id: String,
    source_id: String,
    query: Option<String>,
    item_id: Option<String>,
    offset: Option<usize>,
    limit: Option<usize>,
) -> Result<Value, String> {
    let file = state.file.clone();
    tokio::task::spawn_blocking(move || {
        let data = crate::plugin_authorization::read(&file)?;
        let plugin = data["plugins"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|p| p["id"] == plugin_id && p["enabled"] == true)
            .ok_or("引用插件未启用")?;
        let manifest = &plugin["manifest"];
        validate(manifest)?;
        // Installed versions predating the declaration can still expose their existing content.
        let legacy = match plugin_id.as_str() {
            "lumo.requirements"
                if manifest["permissions"]
                    .as_array()
                    .is_some_and(|p| p.contains(&json!("requirements.read"))) =>
            {
                json!({"id":"documents","source":"requirements"})
            }
            "lumo.figma"
                if manifest["permissions"]
                    .as_array()
                    .is_some_and(|p| p.contains(&json!("design.read"))) =>
            {
                json!({"id":"documents","source":"design"})
            }
            _ => Value::Null,
        };
        let source = manifest["contributes"]["composerReferences"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|s| s["id"] == source_id)
            .or_else(|| {
                (manifest
                    .pointer("/contributes/composerReferences")
                    .is_none()
                    && legacy["id"] == source_id)
                    .then_some(&legacy)
            })
            .ok_or("插件已移除此引用来源")?;
        let root = file.parent().ok_or("应用目录不存在")?;
        if let Some(id) = item_id {
            if item(&id, "id", "").is_none() {
                return Err("引用 ID 无效".into());
            }
            resolve(root, &plugin_id, source, &id)
        } else {
            let query = query
                .unwrap_or_default()
                .chars()
                .take(200)
                .collect::<String>()
                .to_lowercase();
            list(
                root,
                &plugin_id,
                source,
                query.trim(),
                offset.unwrap_or(0),
                limit.unwrap_or(LIMIT).clamp(1, 100),
            )
            .map(|rows| json!(rows))
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plugin_sources_use_a_declared_read_capability() {
        let contribution = json!({"contributes":{"composerReferences":[
            {"id":"briefs","label":"项目简报","source":"storage"}
        ]},"id":"fixture.plugin","permissions":["storage"]});
        assert!(validate(&contribution).is_ok());
        let mut invalid = contribution;
        invalid["permissions"] = json!([]);
        assert!(validate(&invalid).is_err());
        invalid["permissions"] = json!(["design.read"]);
        invalid["contributes"]["composerReferences"][0]["source"] = json!("design");
        assert!(validate(&invalid).is_err());
    }

    #[test]
    fn resolves_latest_published_content_in_the_selected_plugins_collection() {
        let directory =
            std::env::temp_dir().join(format!("lumo-composer-{}", uuid::Uuid::new_v4()));
        let root = directory.as_path();
        let source = json!({"id":"briefs","source":"storage"});
        let publish = |plugin: &str, text: &str| {
            crate::client_storage::records(
                root,
                plugin,
                "set",
                &json!({
                    "collection":"composer.briefs","key":"release-plan",
                    "value":{"title":"发布计划","description":"验收安排","text":text}
                }),
            )
            .unwrap();
        };
        let plugin = "example.briefs";
        publish(plugin, "原始正文");
        publish("other.briefs", "另一插件的正文");
        assert_eq!(
            list(root, plugin, &source, "验收", 0, LIMIT).unwrap()[0]["itemId"],
            "release-plan"
        );
        publish(plugin, "更正后的正文");
        assert_eq!(
            resolve(root, plugin, &source, "release-plan").unwrap()["text"],
            "更正后的正文"
        );
        crate::client_storage::records(
            root,
            plugin,
            "delete",
            &json!({
                "collection":"composer.briefs","key":"release-plan"
            }),
        )
        .unwrap();
        assert!(list(root, plugin, &source, "验收", 0, LIMIT)
            .unwrap()
            .is_empty());
        assert!(resolve(root, plugin, &source, "release-plan").is_err());
        std::fs::remove_dir_all(directory).unwrap();
    }
}
