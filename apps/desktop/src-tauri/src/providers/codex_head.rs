//! Narrow native-history read used only while a host-owned context seed is
//! unconfirmed. Normal turns and already confirmed branches pay no RPC cost.
use super::super::context::FirstInput;
use super::*;

fn parse(value: &Value) -> Result<FirstInput, String> {
    let data = value["data"]
        .as_array()
        .ok_or("Codex 未返回可验证的历史首轮")?;
    let Some(turn) = data.first() else {
        if value.get("nextCursor").is_some_and(|v| !v.is_null()) {
            return Err("Codex 返回空历史分页但仍有游标，不能确认原生分支为空。".into());
        }
        return Ok(FirstInput::Empty);
    };
    let id = turn["id"]
        .as_str()
        .filter(|s| !s.is_empty() && s.len() <= 200 && !s.chars().any(char::is_control))
        .ok_or("原生首轮标识无效")?;
    if !matches!(
        turn["status"].as_str(),
        Some("completed" | "failed" | "interrupted")
    ) {
        return Err("原生分支仍在执行上次历史补入，请等待任务结束后再继续。".into());
    }
    if turn["itemsView"] != "full" {
        return Err("Codex 只返回历史摘要，无法确认恢复历史是否已送达。".into());
    }
    let items = turn["items"].as_array().ok_or("原生首轮没有完整内容")?;
    let user = items
        .iter()
        .find(|i| i["type"] == "userMessage")
        .ok_or("原生首轮缺少用户输入，无法核对恢复历史")?;
    let content = user["content"]
        .as_array()
        .ok_or("原生首轮用户输入格式无效")?;
    let texts = content
        .iter()
        .filter(|i| i["type"] == "text")
        .map(|i| {
            i["text"]
                .as_str()
                .map(str::to_owned)
                .ok_or("原生首轮文本格式无效")
        })
        .collect::<Result<Vec<_>, _>>()?;
    if texts.is_empty() || texts.iter().map(String::len).sum::<usize>() > 2 * 1024 * 1024 {
        return Err("原生首轮文本为空或超过恢复校验上限。".into());
    }
    Ok(FirstInput::Turn {
        id: id.into(),
        texts,
    })
}

pub(super) async fn read(p: &Process, thread: &str) -> Result<FirstInput, String> {
    let value = p.rpc("thread/turns/list",json!({"threadId":thread,"sortDirection":"asc","limit":1,"itemsView":"full","cursor":null})).await.map_err(|_| "当前 CLI 无法校验恢复分支的历史首轮，请升级 CLI 后再继续。")?;
    parse(&value)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn accepts_only_complete_terminal_first_user_input() {
        assert!(matches!(
            parse(&json!({"data":[],"nextCursor":null})).unwrap(),
            FirstInput::Empty
        ));
        let good = json!({"data":[{"id":"first","status":"completed","itemsView":"full","items":[{"type":"userMessage","content":[{"type":"text","text":"原始请求😀"},{"type":"image","url":"private-image"}]},{"type":"userMessage","content":[{"type":"text","text":"later steering"}]}]}],"nextCursor":"later"});
        match parse(&good).unwrap() {
            FirstInput::Turn { id, texts } => {
                assert_eq!(id, "first");
                assert_eq!(texts, vec!["原始请求😀"]);
            }
            _ => panic!("missing first turn"),
        }
        assert!(parse(&json!({"data":[],"nextCursor":"more"})).is_err());
        assert!(parse(&json!({})).is_err());
        for status in ["inProgress", "unknown", ""] {
            let mut v = good.clone();
            v["data"][0]["status"] = json!(status);
            assert!(parse(&v).is_err());
        }
        let mut v = good.clone();
        v["data"][0]["itemsView"] = json!("summary");
        assert!(parse(&v).is_err());
        let mut v = good.clone();
        v["data"][0]["items"] = json!([]);
        assert!(parse(&v).is_err());
    }
}
