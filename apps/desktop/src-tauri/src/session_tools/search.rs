//! Search local public transcript text. Only selected public payloads are read.
use crate::personal_tools::{entries, id, page, spec};
use serde_json::{json, Value};
use std::{collections::HashSet, path::Path};

pub(super) fn tool() -> Value {
    let mut properties = page();
    properties["query"] = json!({"type":"string","minLength":1,"maxLength":300});
    properties["workspaceId"] = id();
    properties["sessionId"] = id();
    properties["sessionId"]["description"] = json!("会话 ID。传 current 仅查询当前调用会话。");
    properties["status"] = json!({"type":"string","maxLength":80});
    properties["archived"] = json!({"type":"boolean"});
    properties["from"] = json!({"type":"integer","minimum":0});
    properties["to"] = properties["from"].clone();
    properties["scanOffset"] = properties["offset"].clone();
    properties["semantic"] = json!({"type":"boolean","description":"使用已准备的本机语义模型补充每个会话最近的公开正文。模型不可用时返回关键词结果。"});
    spec("session_search", "跨项目查询本机公开会话正文，可按会话、项目、时间、状态筛选。返回带会话和消息 ID 的原文片段。nextScanOffset 可继续搜索下一批会话。", properties, &["query"], true)
}

pub(crate) fn local_session(session: &Value) -> bool {
    session["deviceTask"].is_null()
        && session["id"]
            .as_str()
            .is_some_and(|id| !id.starts_with("computer:"))
}

pub(crate) fn public_message(message: &Value) -> bool {
    matches!(message["role"].as_str(), Some("user" | "assistant"))
        && message["lumoGoalId"].is_null()
        && message["roleId"].is_null()
}

fn public_block(block: &Value) -> bool {
    block["type"] == "text" && block["textReference"].is_null()
}

pub(crate) fn public_text(root: &Path, message: &Value) -> Result<String, String> {
    if !public_message(message) {
        return Ok(String::new());
    }
    let mut text = String::new();
    for block in entries(message, "blocks").filter(|block| public_block(block)) {
        if !text.is_empty() {
            text.push('\n');
        }
        if let Some(hash) = block["textSource"].as_str() {
            text.push_str(&crate::transcript_payload::read(root, hash)?);
        } else if let Some(value) = block["text"].as_str() {
            text.push_str(value);
        }
    }
    Ok(text)
}

fn activity(session: &Value) -> u64 {
    entries(session, "messages")
        .last()
        .and_then(|m| m["time"].as_u64())
        .or_else(|| session["created"].as_u64())
        .unwrap_or(0)
}

fn snippet(text: &str, query: &str) -> String {
    let lower = text.to_lowercase();
    let start = lower.find(query).map_or(0, |position| {
        lower[..position].chars().count().saturating_sub(80)
    });
    text.chars().skip(start).take(500).collect()
}

pub(crate) fn search(root: &Path, snapshot: &Value, args: &Value) -> Result<Value, String> {
    search_with_queue(root, snapshot, args, None)
}

pub(crate) fn search_with_queue(
    root: &Path,
    snapshot: &Value,
    args: &Value,
    queue: Option<&rusqlite::Connection>,
) -> Result<Value, String> {
    let query = crate::personal_tools::name(args, "query", 300)?.to_lowercase();
    let query_vector = if args["semantic"] != false && crate::embeddings::ready(root) {
        crate::embeddings::try_embed_query(root, &query).ok().flatten()
    } else {
        None
    };
    let semantic = query_vector.as_ref().map(|vector| move |passage: &str| {
        let other = crate::embeddings::embed_passage(root, passage)?;
        Ok(vector.iter().zip(other).map(|(a, b)| a * b).sum())
    });
    search_page(root, snapshot, args, &query, semantic, queue)
}

fn search_page(
    root: &Path,
    snapshot: &Value,
    args: &Value,
    query: &str,
    semantic: Option<impl Fn(&str) -> Result<f32, String>>,
    queue: Option<&rusqlite::Connection>,
) -> Result<Value, String> {
    // Keep the per-page inference budget while giving every session on the page a turn.
    const SEMANTIC_MESSAGES_PER_SESSION: usize = 2;
    let scan_size = if semantic.is_some() { 8 } else { 80 };
    let from = args["from"].as_u64().unwrap_or(0);
    let to = args["to"].as_u64().unwrap_or(u64::MAX);
    if to < from {
        return Err("搜索结束时间需晚于开始时间".into());
    }
    let mut sessions = entries(snapshot, "sessions")
        .filter(|session| {
            local_session(session)
                && (session["skydive"] != true || args["sourceSessionId"] == session["id"])
                && args["sourceSessionId"]
                    .as_str()
                    .is_none_or(|source| session["id"] == source)
                && args["sessionId"]
                    .as_str()
                    .is_none_or(|id| session["id"] == id)
                && args["archived"]
                    .as_bool()
                    .is_none_or(|archived| session["archivedAt"].is_number() == archived)
                && args["status"]
                    .as_str()
                    .is_none_or(|status| session["status"] == status)
                && args["workspaceId"].as_str().is_none_or(|project| {
                    session["workspaceId"] == project
                        || entries(session, "workspaceIds").any(|id| id == project)
                })
        })
        .collect::<Vec<_>>();
    sessions.sort_by_key(|s| {
        (
            std::cmp::Reverse(activity(s)),
            s["id"].as_str().unwrap_or(""),
        )
    });
    let count = sessions.len();
    let scan_offset = args["scanOffset"].as_u64().unwrap_or(0) as usize;
    let terms: HashSet<_> = crate::knowledge::terms(query)
        .into_iter()
        .filter(|term| !term.is_empty())
        .collect();
    let mut semantic_available = semantic.is_some();
    let mut matches = vec![];
    let mut unreadable = 0;
    for session in sessions.into_iter().skip(scan_offset).take(scan_size) {
        let mut hydrated;
        let session = if let Some(db) = queue {
            hydrated = session.clone();
            crate::remote_tasks::conversation::hydrate(db, &mut hydrated)?;
            &hydrated
        } else {
            session
        };
        let mut best = None;
        let mut semantic_count = 0;
        for message in session["messages"].as_array().into_iter().flatten().rev() {
            let time = message["time"]
                .as_u64()
                .unwrap_or_else(|| activity(session));
            if !public_message(message) || time < from || time > to {
                continue;
            }
            let text = match public_text(root, message) {
                Ok(text) => text,
                Err(_) => {
                    unreadable += 1;
                    continue;
                }
            };
            if text.trim().is_empty() {
                continue;
            }
            let equal = text.to_lowercase().contains(query);
            let matches = if !equal && !terms.is_empty() {
                let tokens: HashSet<_> = crate::knowledge::terms(&text).into_iter().collect();
                terms.intersection(&tokens).count()
            } else {
                0
            };
            let mut score = if equal {
                2.0
            } else if matches > 0 {
                matches as f32 / terms.len() as f32
            } else {
                0.0
            };
            let mut method = "keyword";
            if let Some(score_passage) = semantic
                .as_ref()
                .filter(|_| semantic_available && semantic_count < SEMANTIC_MESSAGES_PER_SESSION && score < 0.6)
            {
                semantic_count += 1;
                let passage = text.chars().take(3000).collect::<String>();
                match score_passage(&passage) {
                    Ok(similarity) if similarity >= 0.78 && similarity > score => {
                        score = similarity;
                        method = "semantic";
                    }
                    Ok(_) => {}
                    Err(_) => semantic_available = false,
                }
            }
            if score >= 0.35
                && best
                    .as_ref()
                    .is_none_or(|(previous, _, _)| score > *previous)
            {
                best = Some((
                    score,
                    time,
                    json!({"sessionId":session["id"],"workspaceId":session["workspaceId"],
                    "name":session["name"],"status":session["status"],"archived":session["archivedAt"].is_number(),
                    "messageId":message["id"],"role":message["role"],"at":time,"excerpt":snippet(&text,query),
                    "match":method,"referenceOnly":true}),
                ));
            }
            if equal {
                break;
            }
        }
        if let Some(best) = best {
            matches.push(best);
        }
    }
    matches.sort_by(|a, b| b.0.total_cmp(&a.0).then(b.1.cmp(&a.1)));
    let mut result =
        crate::personal_tools::page_of(matches.into_iter().map(|(_, _, item)| item), args);
    result["semanticAvailable"] = json!(semantic_available);
    result["unreadableMessages"] = json!(unreadable);
    let next = scan_offset + scan_size;
    result["nextScanOffset"] = json!((next < count).then_some(next));
    Ok(result)
}

#[cfg(feature = "desktop")]
pub(crate) async fn dispatch(
    context: &crate::tool_gateway::Context,
    args: &Value,
) -> Result<Value, String> {
    let root = context.root()?;
    let snapshot = context.snapshot().await?;
    let mut args = args.clone();
    if args["sessionId"] == "current" {
        args["sessionId"] = json!(context.lineage.session_id);
    }
    if !context.lineage.plugins.is_empty() {
        args["sourceSessionId"] = json!(context.lineage.session_id);
    }
    tauri::async_runtime::spawn_blocking(move || search(&root, &snapshot, &args))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn search_returns_a_real_message_from_another_project_and_excludes_private_blocks() {
        let root = Path::new("/unused");
        let snapshot = json!({"sessions":[
            {"id":"original","workspaceId":"first","status":"idle","messages":[
                {"id":"secret","role":"assistant","time":30,"blocks":[{"type":"thought","text":"needle"}]},
                {"id":"reference","role":"user","time":20,"blocks":[{"type":"text","textReference":{},"text":"needle"}]}
            ]},
            {"id":"linked","workspaceId":"second","status":"completed","archivedAt":123,"messages":[
                {"id":"real","role":"user","time":40,"blocks":[{"type":"text","text":"背景".repeat(9200)+"needle 已验收"}]}
            ]},
            {"id":"computer:remote:copy","messages":[{"id":"mirror","role":"user","time":40,"blocks":[{"type":"text","text":"needle"}]}]}
        ]});
        let all=search(root,&snapshot,&json!({"query":"needle","from":39,"to":40,"workspaceId":"second","status":"completed","archived":true})).unwrap();
        assert_eq!(all["total"], 1);
        assert_eq!(all["items"][0]["messageId"], "real");
        assert!(all["items"][0]["excerpt"]
            .as_str()
            .unwrap()
            .contains("needle 已验收"));
        assert_eq!(
            search(root, &snapshot, &json!({"query":"needle","archived":false})).unwrap()["total"],
            0
        );
        assert_eq!(
            search(
                root,
                &snapshot,
                &json!({"query":"needle","sessionId":"original"})
            )
            .unwrap()["total"],
            0
        );
        assert_eq!(
            search(
                root,
                &snapshot,
                &json!({"query":"needle","sessionId":"linked"})
            )
            .unwrap()["total"],
            1
        );
    }

    #[test]
    fn semantic_search_reaches_other_projects_when_recent_history_is_long() {
        let message = |id: &str, time, text: &str| {
            json!({"id":id,"time":time,"role":"user","blocks":[{"type":"text","text":text}]})
        };
        let mut sessions = vec![
            json!({"id":"recent","workspaceId":"first","messages":(1..=40).map(|time|
                message("misc", time, "unrelated history")).collect::<Vec<_>>()}),
            json!({"id":"matched","workspaceId":"second","messages":[message("source",39,"审批交付成果")]}),
        ];
        sessions.extend((1..=7).rev().map(|time| {
            json!({"id":format!("older-{time}"),"created":time,"messages":[message("older-source",time,"审批交付成果")]})
        }));
        let snapshot = json!({"sessions":sessions});
        let root = Path::new("/unused");
        let query = "验收结果";
        let score = |text: &str| Ok(if text == "审批交付成果" { 0.9 } else { 0.1 });
        let args = json!({"query":query});
        assert_eq!(search(root, &snapshot, &args).unwrap()["total"], 0);
        let first = search_page(root, &snapshot, &args, query, Some(score), None).unwrap();
        assert_eq!(first["items"][0]["workspaceId"], "second");
        assert_eq!(first["items"][0]["match"], "semantic");
        assert_eq!(first["items"][0]["messageId"], "source");
        let next = search_page(root, &snapshot, &json!({"scanOffset":first["nextScanOffset"]}), query, Some(score), None).unwrap();
        assert_eq!(next["items"][0]["sessionId"], "older-1");
        assert!(next["nextScanOffset"].is_null());
    }

    #[test]
    #[ignore = "requires a prepared local multilingual-e5-small model"]
    fn session_search_uses_the_installed_semantic_model() {
        let root = std::path::PathBuf::from(std::env::var_os("LUMO_QA_EMBEDDINGS_ROOT")
            .expect("supply the isolated app root containing the verified model"));
        assert!(crate::embeddings::ready(&root));
        let snapshot = json!({"sessions":[
            {"id":"hardware-conversation","workspaceId":"hardware","messages":[
                {"id":"battery-report","time":20,"role":"user","blocks":[
                    {"type":"text","text":"A notebook computer loses its charge much faster than expected."}
                ]}
            ]},
            {"id":"dinner-conversation","workspaceId":"household","messages":[
                {"id":"dinner","time":30,"role":"user","blocks":[
                    {"type":"text","text":"The vegetables for dinner are in the refrigerator."}
                ]}
            ]}
        ]});
        let query = "laptop battery dies quickly";
        let keyword = search(&root, &snapshot, &json!({"query":query,"semantic":false})).unwrap();
        assert_eq!(keyword["total"], 0);
        let hybrid = search(&root, &snapshot, &json!({"query":query})).unwrap();
        assert_eq!(hybrid["semanticAvailable"], true, "{hybrid}");
        assert_eq!(hybrid["items"][0]["match"], "semantic", "{hybrid}");
        assert_eq!(hybrid["items"][0]["messageId"], "battery-report", "{hybrid}");
    }
}
