//! Parse only a bounded metadata prefix. Never accumulate full reply strings or
//! expose partial title tags to the message transcript.
use serde_json::Value;
use std::collections::HashMap;

const OPEN: &str = "<lumo-title>";
const CLOSE: &str = "</lumo-title>";
#[derive(Default)]
pub struct Stream {
    prefixes: HashMap<String, Option<String>>,
    emitted: bool,
}
impl Stream {
    pub fn filter(&mut self, data: &mut Value) -> Option<String> {
        let id = data["id"].as_str().unwrap_or("response").to_owned();
        if self.prefixes.len() >= 16 && !self.prefixes.contains_key(&id) { return None; }
        let Some(text) = data["text"].as_str() else { return None; };
        let delta = data["delta"] == true;
        let prefix = self.prefixes.entry(id).or_insert_with(|| Some(String::new()));
        if delta && prefix.is_none() { return None; }
        let buffer = if delta { format!("{}{text}", prefix.as_deref().unwrap_or_default()) } else { text.to_owned() };
        let trimmed = buffer.trim_start();
        let (output, title, pending) = if trimmed.starts_with(OPEN) {
            if let Some(end) = trimmed.find(CLOSE) {
                let value = trimmed[OPEN.len()..end].trim();
                let title = (value.chars().count() >= 2 && value.chars().count() <= 48
                    && !value.chars().any(|c| c.is_control() || c == '<' || c == '>')).then(|| value.to_owned());
                (trimmed[end + CLOSE.len()..].to_owned(), title, false)
            } else if buffer.len() <= 512 { (String::new(), None, true) }
            else { (String::new(), None, false) }
        } else if OPEN.starts_with(trimmed) && buffer.len() <= 512 { (String::new(), None, true) }
        else { (buffer.clone(), None, false) };
        *prefix = if pending { Some(buffer) } else { None };
        data["text"] = output.into();
        if self.emitted { return None; }
        if title.is_some() { self.emitted = true; }
        title
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn fragmented_metadata_is_hidden_and_body_is_lossless() {
        let mut stream=Stream::default();let mut body=String::new();let mut titles=vec![];
        for c in "<lumo-title>客户端架构评审</lumo-title>\n\n开始分析。".chars() {
            let mut data=json!({"id":"a","text":c.to_string(),"delta":true});
            if let Some(title)=stream.filter(&mut data){titles.push(title);}
            body.push_str(data["text"].as_str().unwrap());
        }
        assert_eq!(titles,vec!["客户端架构评审"]);assert_eq!(body,"\n\n开始分析。");
        let mut full=json!({"id":"a","text":"<lumo-title>客户端架构评审</lumo-title>\n\n开始分析。"});
        assert!(stream.filter(&mut full).is_none());assert_eq!(full["text"],body);
    }
    #[test]
    fn ordinary_markup_and_unicode_remain_unchanged_and_titles_are_validated() {
        let mut stream=Stream::default();let mut body=String::new();
        for part in ["<", "div>", "你好 👩‍💻"] {
            let mut data=json!({"text":part,"delta":true});stream.filter(&mut data);body.push_str(data["text"].as_str().unwrap());
        }
        assert_eq!(body,"<div>你好 👩‍💻");
        let mut invalid=json!({"id":"bad","text":"<lumo-title>不合法\n标题</lumo-title>正文"});
        assert!(stream.filter(&mut invalid).is_none());assert_eq!(invalid["text"],"正文");
        let mut valid=json!({"id":"valid","text":"<lumo-title>记账助手设计</lumo-title>正文"});
        assert_eq!(stream.filter(&mut valid).as_deref(),Some("记账助手设计"));
    }
}
