//! Convert Markdown bodies from requirement tools to the editor's document schema.
use pulldown_cmark::{CodeBlockKind, Event, HeadingLevel, Options, Parser, Tag, TagEnd};
use serde_json::{json, Value};

pub(super) fn looks_like_markdown(source: &str) -> bool {
    Parser::new_ext(source, options()).any(|event| {
        matches!(
            event,
            Event::Start(
                Tag::Heading { .. }
                    | Tag::CodeBlock(CodeBlockKind::Fenced(_))
                    | Tag::List(_)
                    | Tag::Table(_)
                    | Tag::BlockQuote(_)
                    | Tag::Strong
                    | Tag::Strikethrough
                    | Tag::Link { .. }
            )
        )
    })
}

fn options() -> Options {
    Options::ENABLE_TABLES | Options::ENABLE_STRIKETHROUGH | Options::ENABLE_TASKLISTS
}

struct Block {
    start: Option<TagEnd>,
    kind: &'static str,
    attrs: Value,
    children: Vec<Value>,
}

impl Block {
    fn new(kind: &'static str, start: Option<TagEnd>, attrs: Value) -> Self {
        Self {
            start,
            kind,
            attrs,
            children: Vec::new(),
        }
    }

    fn finish(mut self) -> Value {
        if matches!(self.kind, "tableCell" | "tableHeader")
            || (matches!(self.kind, "listItem" | "taskItem")
                && self
                    .children
                    .first()
                    .is_none_or(|node| node["type"] != "paragraph"))
        {
            self.children.insert(0, json!({"type":"paragraph"}));
        }
        if matches!(self.kind, "doc" | "blockquote") && self.children.is_empty() {
            self.children.push(json!({"type":"paragraph"}));
        }
        let mut node = json!({"type":self.kind});
        if !self.attrs.is_null() {
            node["attrs"] = self.attrs;
        }
        if !self.children.is_empty() {
            node["content"] = json!(self.children);
        }
        node
    }
}

fn inline(stack: &mut Vec<Block>, node: Value) {
    let parent = stack.last_mut().unwrap();
    if matches!(
        parent.kind,
        "listItem" | "taskItem" | "tableCell" | "tableHeader"
    ) {
        stack.push(Block::new("paragraph", None, Value::Null));
    }
    stack.last_mut().unwrap().children.push(node);
}

fn close(stack: &mut Vec<Block>) {
    let node = stack.pop().unwrap().finish();
    stack.last_mut().unwrap().children.push(node);
}

fn text(value: &str, marks: &[(TagEnd, Value)]) -> Value {
    let mut node = json!({"type":"text","text":value});
    if !marks.is_empty() {
        node["marks"] = json!(marks.iter().map(|(_, mark)| mark).collect::<Vec<_>>());
    }
    node
}

pub(super) fn document(source: &str) -> Result<Value, String> {
    if source.encode_utf16().count() > 100_000 {
        return Err("正文最多 100000 字符".into());
    }
    let source = source.trim_matches('\u{feff}');
    // Agents sometimes wrap the entire requested Markdown body in a transport fence.
    let trimmed = source.trim();
    let source = trimmed
        .split_once('\n')
        .and_then(|(first, rest)| {
            if !matches!(first.trim_end(), "```md" | "```markdown") {
                return None;
            }
            rest.strip_suffix("\n```")
        })
        .unwrap_or(source);
    let mut stack = vec![Block::new("doc", None, Value::Null)];
    let mut marks = Vec::new();
    for event in Parser::new_ext(source, options()) {
        match event {
            Event::Start(tag) => {
                let end = tag.to_end();
                let (kind, attrs) = match tag {
                    Tag::Paragraph => ("paragraph", Value::Null),
                    Tag::Heading { level, .. } => (
                        "heading",
                        json!({"level": match level {
                            HeadingLevel::H1 => 1, HeadingLevel::H2 => 2, HeadingLevel::H3 => 3,
                            HeadingLevel::H4 => 4, HeadingLevel::H5 => 5, HeadingLevel::H6 => 6,
                        }}),
                    ),
                    Tag::BlockQuote(_) => ("blockquote", Value::Null),
                    Tag::CodeBlock(code) => (
                        "codeBlock",
                        match code {
                            CodeBlockKind::Fenced(info) => {
                                json!({"language":info.split_whitespace().next()})
                            }
                            CodeBlockKind::Indented => Value::Null,
                        },
                    ),
                    Tag::List(Some(start)) => ("orderedList", json!({"start":start})),
                    Tag::List(None) => ("bulletList", Value::Null),
                    Tag::Item => ("listItem", Value::Null),
                    Tag::Table(_) => ("table", Value::Null),
                    Tag::TableHead | Tag::TableRow => ("tableRow", Value::Null),
                    Tag::TableCell => (
                        if stack.last().unwrap().start == Some(TagEnd::TableHead) {
                            "tableHeader"
                        } else {
                            "tableCell"
                        },
                        Value::Null,
                    ),
                    Tag::Emphasis | Tag::Strong | Tag::Strikethrough | Tag::Link { .. } => {
                        let mark = match tag {
                            Tag::Emphasis => json!({"type":"italic"}),
                            Tag::Strong => json!({"type":"bold"}),
                            Tag::Strikethrough => json!({"type":"strike"}),
                            Tag::Link { dest_url, .. } => {
                                let allowed = reqwest::Url::parse(&dest_url).is_ok_and(|url| {
                                    matches!(url.scheme(), "https" | "http" | "mailto")
                                });
                                if !allowed {
                                    continue;
                                }
                                json!({"type":"link","attrs":{"href":dest_url.as_ref()}})
                            }
                            _ => unreachable!(),
                        };
                        marks.push((end, mark));
                        continue;
                    }
                    Tag::HtmlBlock => ("paragraph", Value::Null),
                    _ => continue,
                };
                if stack
                    .last()
                    .is_some_and(|block| block.start.is_none() && block.kind == "paragraph")
                {
                    close(&mut stack);
                }
                if stack.len() >= 30 {
                    return Err("文档嵌套过深".into());
                }
                stack.push(Block::new(kind, Some(end), attrs));
            }
            Event::End(end) => {
                if marks.last().is_some_and(|(tag, _)| *tag == end) {
                    marks.pop();
                } else {
                    if stack
                        .last()
                        .is_some_and(|block| block.kind == "paragraph" && block.start.is_none())
                    {
                        close(&mut stack);
                    }
                    if stack.last().is_some_and(|block| block.start == Some(end)) {
                        close(&mut stack);
                    }
                }
            }
            Event::TaskListMarker(checked) => {
                let item = stack.last_mut().unwrap();
                if item.kind == "listItem" {
                    item.attrs = json!({"checked":checked});
                }
            }
            Event::Text(value) | Event::Html(value) | Event::InlineHtml(value) => {
                if !value.is_empty() {
                    inline(&mut stack, text(&value, &marks));
                }
            }
            Event::Code(value) => {
                let mut code_marks = marks.clone();
                code_marks.push((TagEnd::Emphasis, json!({"type":"code"})));
                if !value.is_empty() {
                    inline(&mut stack, text(&value, &code_marks));
                }
            }
            Event::HardBreak | Event::SoftBreak => inline(&mut stack, json!({"type":"hardBreak"})),
            Event::Rule => stack
                .last_mut()
                .unwrap()
                .children
                .push(json!({"type":"horizontalRule"})),
            _ => {}
        }
    }
    let mut doc = stack.pop().unwrap().finish();
    normalize_lists(&mut doc);
    Ok(doc)
}

fn normalize_lists(node: &mut Value) {
    let is_bullets = node["type"] == "bulletList";
    let Some(children) = node.get_mut("content").and_then(Value::as_array_mut) else {
        return;
    };
    for child in children.iter_mut() {
        normalize_lists(child);
    }
    if is_bullets
        && children
            .iter()
            .any(|item| item["attrs"]["checked"].is_boolean())
    {
        for item in children {
            item["type"] = json!("taskItem");
            if !item["attrs"]["checked"].is_boolean() {
                item["attrs"] = json!({"checked":false});
            }
        }
        node["type"] = json!("taskList");
    }
}

pub(super) fn legacy_source(doc: &Value) -> Option<String> {
    let lines = doc["content"]
        .as_array()?
        .iter()
        .map(|node| {
            if node["type"] != "paragraph" || node.get("attrs").is_some() {
                return None;
            }
            match node.get("content") {
                None => Some(""),
                Some(value) => match value.as_array()?.as_slice() {
                    [] => Some(""),
                    [text] if text["type"] == "text" && text.get("marks").is_none() => {
                        text["text"].as_str()
                    }
                    _ => None,
                },
            }
        })
        .collect::<Option<Vec<_>>>()?;
    let source = lines.join("\n");
    looks_like_markdown(&source).then_some(source)
}
