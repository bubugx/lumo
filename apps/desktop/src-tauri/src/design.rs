//! Local design documents. The panel and MCP edit the same revisioned SQLite
//! records; no iframe or Agent owns an independent authoritative copy.
use crate::{language, plugin_api, Hub};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde_json::{json, Value};
use std::path::Path;
use tauri::{AppHandle, State};

const MAX_BYTES: usize = 32 * 1024 * 1024;
pub(crate) fn db(root: &Path) -> Result<Connection, String> {
    let mut db = crate::client_storage::open(root)?;
    db.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS design_projects(plugin TEXT NOT NULL,id TEXT NOT NULL,revision INTEGER NOT NULL,document TEXT NOT NULL,PRIMARY KEY(plugin,id));
      CREATE TABLE IF NOT EXISTS design_edits(plugin TEXT NOT NULL,project TEXT NOT NULL,revision INTEGER NOT NULL,before_doc TEXT NOT NULL,after_doc TEXT NOT NULL,undone INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(plugin,project,revision));
      CREATE TABLE IF NOT EXISTS design_commands(plugin TEXT NOT NULL,id TEXT NOT NULL,hash TEXT NOT NULL,result TEXT NOT NULL,PRIMARY KEY(plugin,id));
      CREATE TABLE IF NOT EXISTS design_agent_projects(plugin TEXT NOT NULL,session TEXT NOT NULL,project TEXT NOT NULL,reference TEXT NOT NULL,PRIMARY KEY(plugin,project));").map_err(|e|e.to_string())?;
    crate::client_storage::migrate(root,&mut db,"design-v1",&root.join("design.sqlite"),&[("projects","design_projects"),("edits","design_edits"),("commands","design_commands"),("agent_projects","design_agent_projects")],None)?;
    Ok(db)
}
fn text<'a>(v: &'a Value, key: &str) -> Result<&'a str, String> {
    v[key]
        .as_str()
        .filter(|s| !s.is_empty() && s.len() <= 200)
        .ok_or_else(|| format!("缺少有效的 {key}"))
}
fn node<'a>(doc: &'a Value, id: &str) -> Result<&'a Value, String> {
    doc["nodes"]
        .get(id)
        .ok_or_else(|| format!("节点不存在：{id}"))
}
fn node_mut<'a>(doc: &'a mut Value, id: &str) -> Result<&'a mut Value, String> {
    doc["nodes"]
        .get_mut(id)
        .ok_or_else(|| format!("节点不存在：{id}"))
}
pub(crate) const TYPES: &[&str] = &[
    "PAGE",
    "FRAME",
    "GROUP",
    "RECTANGLE",
    "ELLIPSE",
    "TEXT",
    "LINE",
    "VECTOR",
    "IMAGE",
    "COMPONENT",
    "INSTANCE",
];
const PROPS: &[&str] = &[
    "name",
    "x",
    "y",
    "width",
    "height",
    "rotation",
    "fill",
    "stroke",
    "strokeWidth",
    "opacity",
    "radius",
    "text",
    "fontFamily",
    "fontSize",
    "fontWeight",
    "lineHeight",
    "textAlign",
    "visible",
    "locked",
    "clip",
    "layout",
    "gap",
    "padding",
    "align",
    "justify",
    "layoutWrap",
    "counterGap",
    "paddingTop",
    "paddingRight",
    "paddingBottom",
    "paddingLeft",
    "widthSizing",
    "heightSizing",
    "layoutPositioning",
    "minWidth",
    "maxWidth",
    "minHeight",
    "maxHeight",
    "path",
    "pathWidth",
    "pathHeight",
    "assetId",
    "componentId",
    "tokenBindings",
];
pub fn validate(doc: &Value) -> Result<(), String> {
    if doc["schemaVersion"] != 1 {
        return Err("不支持的设计文档版本".into());
    }
    text(doc, "name")?;
    text(doc, "id")?;
    if !doc["tokens"].is_array() || doc["tokens"].as_array().unwrap().len() > 5000 {
        return Err("设计令牌无效或超过 5,000 项".into());
    }
    for token in doc["tokens"].as_array().unwrap() {
        text(token, "name")?;
        text(token, "type")?;
        if token.get("value").is_none() {
            return Err("令牌缺少值".into());
        }
    }
    if doc.get("warnings").is_some_and(|v| {
        !v.as_array().is_some_and(|items| {
            items.len() <= 1000
                && items
                    .iter()
                    .all(|s| s.as_str().is_some_and(|s| s.len() <= 10000))
        })
    }) {
        return Err("导入报告格式无效".into());
    }
    let assets = doc["assets"].as_object().ok_or("设计资源无效")?;
    for asset in assets.values() {
        if !["image/png", "image/jpeg", "image/webp", "image/gif"]
            .contains(&asset["mime"].as_str().unwrap_or(""))
            || !asset["data"].as_str().is_some_and(|s| {
                s.len() <= MAX_BYTES * 4 / 3 + 4
                    && s.bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b"+/=".contains(&b))
            })
        {
            return Err("图片资源格式无效".into());
        }
    }
    let nodes = doc["nodes"].as_object().ok_or("设计文档缺少 nodes")?;
    let pages = doc["pageIds"]
        .as_array()
        .filter(|p| !p.is_empty())
        .ok_or("至少需要一个页面")?;
    if nodes.len() > 20000 || doc.to_string().len() > MAX_BYTES {
        return Err("设计文档超过 20,000 个节点或 32 MB 限制".into());
    }
    let mut seen = std::collections::HashSet::new();
    let mut stack = Vec::new();
    for p in pages {
        let id = p.as_str().ok_or("页面标识无效")?;
        if node(doc, id)?["type"] != "PAGE" {
            return Err("页面类型无效".into());
        }
        stack.push((id, None, 0));
    }
    while let Some((id, parent, depth)) = stack.pop() {
        if depth > 128 || !seen.insert(id) {
            return Err("图层存在循环、重复引用或嵌套过深".into());
        }
        let n = node(doc, id)?;
        if id.is_empty()
            || id.len() > 200
            || !id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-_: .".contains(&b))
        {
            return Err("节点标识无效".into());
        }
        text(n, "name")?;
        for k in ["x", "y", "width", "height"] {
            if !n[k].is_number() {
                return Err(format!("缺少数值属性 {k}"));
            }
        }
        for k in ["fill", "stroke"] {
            if let Some(v) = n.get(k) {
                let c = v.as_str().ok_or("颜色必须为字符串")?;
                if c != "none"
                    && c != "transparent"
                    && !(c.starts_with('#')
                        && [7, 9].contains(&c.len())
                        && c[1..].bytes().all(|b| b.is_ascii_hexdigit()))
                {
                    return Err("颜色需要使用 #RRGGBB、#RRGGBBAA 或 none".into());
                }
            }
        }
        for k in ["visible", "locked", "clip", "layoutWrap"] {
            if n.get(k).is_some_and(|v| !v.is_boolean()) {
                return Err(format!("{k} 必须为布尔值"));
            }
        }
        for (k, allowed) in [
            ("layout", &["none", "horizontal", "vertical"][..]),
            ("align", &["start", "center", "end", "stretch"][..]),
            ("justify", &["start", "center", "end", "space-between"][..]),
            ("widthSizing", &["fixed", "fill", "hug"][..]),
            ("heightSizing", &["fixed", "fill", "hug"][..]),
            ("layoutPositioning", &["auto", "absolute"][..]),
            ("textAlign", &["left", "center", "right", "justified"][..]),
        ] {
            if n.get(k)
                .is_some_and(|v| !allowed.contains(&v.as_str().unwrap_or("")))
            {
                return Err(format!("{k} 无效"));
            }
        }
        for (minimum, maximum) in [("minWidth", "maxWidth"), ("minHeight", "maxHeight")] {
            if let (Some(min), Some(max)) = (n[minimum].as_f64(), n[maximum].as_f64()) {
                if min > max {
                    return Err("最小尺寸不能超过最大尺寸".into());
                }
            }
        }
        for k in ["text", "path", "fontFamily", "assetId", "componentId"] {
            if n.get(k)
                .is_some_and(|v| !v.is_null() && !v.as_str().is_some_and(|s| s.len() <= 1000000))
            {
                return Err(format!("{k} 无效或过长"));
            }
        }
        if n["id"] != id || !TYPES.contains(&n["type"].as_str().unwrap_or("")) {
            return Err("节点标识或类型无效".into());
        }
        if n["parentId"].as_str() != parent {
            return Err("节点父子关系不一致".into());
        }
        for k in [
            "x",
            "y",
            "width",
            "height",
            "rotation",
            "opacity",
            "radius",
            "fontSize",
            "gap",
            "padding",
            "strokeWidth",
            "pathWidth",
            "pathHeight",
            "lineHeight",
            "fontWeight",
            "counterGap",
            "paddingTop",
            "paddingRight",
            "paddingBottom",
            "paddingLeft",
            "minWidth",
            "maxWidth",
            "minHeight",
            "maxHeight",
        ] {
            if let Some(v) = n.get(k) {
                let v = v
                    .as_f64()
                    .filter(|v| v.is_finite() && v.abs() <= 1e7)
                    .ok_or_else(|| format!("节点属性 {k} 必须是有限数字"))?;
                if [
                    "width",
                    "height",
                    "radius",
                    "fontSize",
                    "gap",
                    "padding",
                    "strokeWidth",
                    "pathWidth",
                    "pathHeight",
                    "lineHeight",
                    "fontWeight",
                    "counterGap",
                    "paddingTop",
                    "paddingRight",
                    "paddingBottom",
                    "paddingLeft",
                    "minWidth",
                    "maxWidth",
                    "minHeight",
                    "maxHeight",
                ]
                .contains(&k)
                    && v < 0.
                {
                    return Err(format!("{k} 不能为负数"));
                }
            }
        }
        if let Some(o) = n["opacity"].as_f64() {
            if !(0.0..=1.0).contains(&o) {
                return Err("透明度应在 0 到 1 之间".into());
            }
        }
        if let Some(t) = n["text"].as_str() {
            if t.len() > 1000000 {
                return Err("文本过长".into());
            }
        }
        let children = n["children"].as_array().ok_or("图层 children 无效")?;
        if !children.is_empty()
            && !["PAGE", "FRAME", "GROUP", "COMPONENT", "INSTANCE"]
                .contains(&n["type"].as_str().unwrap_or(""))
        {
            return Err("只有页面、画框、分组或组件可以包含图层".into());
        }
        for child in children {
            let child = child.as_str().ok_or("子节点标识无效")?;
            if node(doc, child)?["type"] == "PAGE" {
                return Err("页面不能嵌套".into());
            }
            stack.push((child, Some(id), depth + 1));
        }
    }
    if seen.len() != nodes.len() {
        return Err("设计文档包含未连接的图层".into());
    }
    Ok(())
}
fn fresh_node(id: &str, kind: &str, parent: Option<&str>) -> Value {
    let fill = match kind { "FRAME"|"GROUP"|"COMPONENT"|"INSTANCE"|"PAGE" => "none", "TEXT" => "#20243B", _ => "#e8e9ed" };
    json!({"id":id,"type":kind,"name":kind,"parentId":parent,"children":[],"x":0,"y":0,"width":160,"height":100,"fill":fill,"stroke":"none","strokeWidth":1,"opacity":1,"radius":0,"rotation":0,"visible":true,"locked":false})
}
fn patch(n: &mut Value, props: &Value) -> Result<(), String> {
    for (key, value) in props.as_object().ok_or("节点属性无效")? {
        if !PROPS.contains(&key.as_str()) {
            return Err(format!("不支持的节点属性：{key}"));
        }
        n[key] = value.clone();
    }
    Ok(())
}
fn descendants(doc: &Value, id: &str, out: &mut Vec<String>) -> Result<(), String> {
    if out.len() > 20000 || out.iter().any(|v| v == id) {
        return Err("图层关系无效".into());
    }
    out.push(id.into());
    for c in node(doc, id)?["children"].as_array().ok_or("子节点无效")? {
        descendants(doc, c.as_str().ok_or("标识无效")?, out)?
    }
    Ok(())
}
fn detach(doc: &mut Value, id: &str) -> Result<(), String> {
    let parent = node(doc, id)?["parentId"].as_str().map(str::to_owned);
    let list = if let Some(p) = parent {
        &mut node_mut(doc, &p)?["children"]
    } else {
        &mut doc["pageIds"]
    };
    list.as_array_mut()
        .ok_or("节点关系无效")?
        .retain(|v| v != id);
    Ok(())
}
fn apply(doc: &mut Value, op: &Value) -> Result<(), String> {
    match text(op, "op")? {
        "rename" => doc["name"] = json!(text(op, "name")?),
        "create" => {
            let id = text(op, "id")?;
            let kind = text(op, "type")?;
            if doc["nodes"].get(id).is_some() {
                return Err(format!("节点标识重复：{id}，请使用新的唯一 ID"));
            }
            if !TYPES.contains(&kind) {
                return Err(format!("节点类型无效：{kind}。支持 {}；SVG 图形使用 VECTOR，路径写入 props.path，坐标范围使用 pathWidth/pathHeight。", TYPES.join(", ")));
            }
            let parent = op["parentId"].as_str();
            if kind != "PAGE" && parent.is_none() {
                return Err("请选择父页面或画框".into());
            }
            if kind == "PAGE" && parent.is_some() {
                return Err("页面不能嵌套".into());
            }
            let mut n = fresh_node(id, kind, parent);
            patch(&mut n, op.get("props").unwrap_or(&json!({})))?;
            if let Some(p) = parent {
                node_mut(doc, p)?["children"]
                    .as_array_mut()
                    .ok_or("父节点无效")?
                    .push(json!(id));
            } else {
                doc["pageIds"]
                    .as_array_mut()
                    .ok_or("页面无效")?
                    .push(json!(id));
            }
            doc["nodes"][id] = n;
        }
        "update" => {
            let id = text(op, "id")?;
            patch(node_mut(doc, id)?, &op["props"])?;
        }
        "delete" => {
            let id = text(op, "id")?;
            let mut ids = vec![];
            descendants(doc, id, &mut ids)?;
            detach(doc, id)?;
            for id in ids {
                doc["nodes"].as_object_mut().unwrap().remove(&id);
            }
        }
        "move" => {
            let id = text(op, "id")?;
            let parent = text(op, "parentId")?;
            if node(doc, id)?["type"] == "PAGE" {
                return Err("页面不能移动至其他节点".into());
            }
            let mut ids = vec![];
            descendants(doc, id, &mut ids)?;
            if ids.iter().any(|i| i == parent) {
                return Err("不能移入自身或子节点".into());
            }
            detach(doc, id)?;
            node_mut(doc, id)?["parentId"] = json!(parent);
            let children = node_mut(doc, parent)?["children"]
                .as_array_mut()
                .ok_or("父节点无效")?;
            let index = (op["index"].as_u64().unwrap_or(children.len() as u64) as usize)
                .min(children.len());
            children.insert(index, json!(id));
        }
        "component" => {
            let id = text(op, "id")?;
            let n = node_mut(doc, id)?;
            if !["FRAME", "GROUP", "COMPONENT"].contains(&n["type"].as_str().unwrap_or("")) {
                return Err("请先选择画框或分组来创建组件".into());
            }
            n["type"] = json!("COMPONENT");
        }
        "assets" => {
            let assets = op["assets"].as_object().ok_or("资源必须为对象")?;
            if assets.len() > 5000 {
                return Err("资源不能超过 5,000 项".into());
            }
            for (id, asset) in assets {
                if let Some(existing) = doc["assets"].get(id) {
                    if existing != asset {
                        return Err("资源标识已存在且内容不同，请使用新标识".into());
                    }
                }
                doc["assets"][id] = asset.clone();
            }
        }
        "tokens" => {
            if !op["tokens"].is_array() {
                return Err("设计令牌必须是数组".into());
            }
            doc["tokens"] = op["tokens"].clone();
        }
        _ => return Err("不支持的设计操作".into()),
    }
    Ok(())
}
/// Two-phase Flex layout: measure intrinsic sizes bottom-up, then allocate fill
/// and place children top-down. The same authority serves panel and MCP edits.
fn numeric(n: &Value, key: &str, default: f64) -> f64 {
    n[key].as_f64().unwrap_or(default)
}
fn constrained(n: &Value, axis: usize, value: f64) -> f64 {
    let (min, max) = if axis == 0 {
        ("minWidth", "maxWidth")
    } else {
        ("minHeight", "maxHeight")
    };
    value
        .max(numeric(n, min, 0.))
        .min(numeric(n, max, 1e7).max(numeric(n, min, 0.)))
}
fn sizing(n: &Value, axis: usize) -> &str {
    n[if axis == 0 {
        "widthSizing"
    } else {
        "heightSizing"
    }]
    .as_str()
    .unwrap_or("fixed")
}
fn pads(n: &Value) -> [f64; 4] {
    let p = numeric(n, "padding", 0.);
    [
        numeric(n, "paddingLeft", p),
        numeric(n, "paddingTop", p),
        numeric(n, "paddingRight", p),
        numeric(n, "paddingBottom", p),
    ]
}
fn flow_children(doc: &Value, n: &Value) -> Vec<String> {
    n["children"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|v| v.as_str())
        .filter(|id| {
            doc["nodes"][id]["visible"] != false
                && doc["nodes"][id]["layoutPositioning"] != "absolute"
        })
        .map(str::to_owned)
        .collect()
}
fn flex_lines(
    ids: &[String],
    sizes: &std::collections::HashMap<String, [f64; 2]>,
    axis: usize,
    available: f64,
    gap: f64,
    wrap: bool,
) -> Vec<Vec<String>> {
    let mut lines: Vec<Vec<String>> = vec![];
    let mut used = 0.;
    for id in ids {
        let size = sizes[id][axis];
        if lines.is_empty()
            || (wrap && !lines.last().unwrap().is_empty() && used + gap + size > available + 0.001)
        {
            lines.push(vec![]);
            used = 0.;
        }
        let line = lines.last_mut().unwrap();
        if !line.is_empty() {
            used += gap;
        }
        used += size;
        line.push(id.clone());
    }
    lines
}
fn measure(
    doc: &Value,
    id: &str,
    sizes: &mut std::collections::HashMap<String, [f64; 2]>,
) -> Result<(), String> {
    let n = node(doc, id)?;
    for child in n["children"].as_array().unwrap() {
        measure(doc, child.as_str().unwrap(), sizes)?;
    }
    let mut size = [numeric(n, "width", 0.), numeric(n, "height", 0.)];
    let direction = n["layout"].as_str().unwrap_or("none");
    if ["horizontal", "vertical"].contains(&direction) {
        let a = if direction == "horizontal" { 0 } else { 1 };
        let c = 1 - a;
        let p = pads(n);
        let gap = numeric(n, "gap", 0.);
        let cross_gap = numeric(n, "counterGap", gap);
        let ids = flow_children(doc, n);
        let lines = flex_lines(
            &ids,
            sizes,
            a,
            (size[a] - p[a] - p[a + 2]).max(0.),
            gap,
            n["layoutWrap"] == true && sizing(n, a) != "hug",
        );
        let mut main: f64 = 0.;
        let mut cross = 0.;
        for line in &lines {
            main = main.max(
                line.iter().map(|id| sizes[id][a]).sum::<f64>()
                    + gap * line.len().saturating_sub(1) as f64,
            );
            cross += line.iter().map(|id| sizes[id][c]).fold(0., f64::max);
        }
        cross += cross_gap * lines.len().saturating_sub(1) as f64;
        if sizing(n, a) == "hug" {
            size[a] = main + p[a] + p[a + 2];
        }
        if sizing(n, c) == "hug" {
            size[c] = cross + p[c] + p[c + 2];
        }
    } else if !n["children"].as_array().unwrap().is_empty() {
        for axis in 0..2 {
            if sizing(n, axis) == "hug" {
                size[axis] = n["children"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .filter_map(|v| v.as_str())
                    .filter(|id| doc["nodes"][id]["visible"] != false)
                    .map(|id| {
                        numeric(&doc["nodes"][id], if axis == 0 { "x" } else { "y" }, 0.)
                            + sizes[id][axis]
                    })
                    .fold(0., f64::max);
            }
        }
    }
    for axis in 0..2 {
        size[axis] = constrained(n, axis, size[axis]);
    }
    sizes.insert(id.to_owned(), size);
    Ok(())
}
fn arrange(
    doc: &mut Value,
    id: &str,
    size: [f64; 2],
    intrinsic: &std::collections::HashMap<String, [f64; 2]>,
) -> Result<(), String> {
    {
        let n = node_mut(doc, id)?;
        n["width"] = json!(size[0]);
        n["height"] = json!(size[1]);
    }
    let n = node(doc, id)?.clone();
    let direction = n["layout"].as_str().unwrap_or("none");
    let all = n["children"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap().to_owned())
        .collect::<Vec<_>>();
    let mut allocated = std::collections::HashMap::new();
    let mut arranged = std::collections::HashSet::new();
    if ["horizontal", "vertical"].contains(&direction) {
        let a = if direction == "horizontal" { 0 } else { 1 };
        let c = 1 - a;
        let p = pads(&n);
        let gap = numeric(&n, "gap", 0.);
        let cross_gap = numeric(&n, "counterGap", gap);
        let available = [
            (size[0] - p[0] - p[2]).max(0.),
            (size[1] - p[1] - p[3]).max(0.),
        ];
        let ids = flow_children(doc, &n);
        let lines = flex_lines(
            &ids,
            intrinsic,
            a,
            available[a],
            gap,
            n["layoutWrap"] == true && sizing(&n, a) != "hug",
        );
        let mut actual_main: f64 = 0.;
        let mut cursor_cross = p[c];
        for line in &lines {
            let mut sizes: Vec<[f64; 2]> = line.iter().map(|id| intrinsic[id]).collect();
            let fixed = line
                .iter()
                .enumerate()
                .filter(|(_, id)| sizing(&doc["nodes"][*id], a) != "fill")
                .map(|(i, _)| sizes[i][a])
                .sum::<f64>();
            let mut remaining =
                (available[a] - fixed - gap * line.len().saturating_sub(1) as f64).max(0.);
            let mut fill: Vec<usize> = line
                .iter()
                .enumerate()
                .filter(|(_, id)| sizing(&doc["nodes"][*id], a) == "fill")
                .map(|(i, _)| i)
                .collect();
            // Freeze min/max constrained items and redistribute remaining space.
            while !fill.is_empty() {
                let share = remaining / fill.len() as f64;
                let frozen: Vec<_> = fill
                    .iter()
                    .copied()
                    .filter(|i| {
                        (constrained(&doc["nodes"][&line[*i]], a, share) - share).abs() > 0.001
                    })
                    .collect();
                if frozen.is_empty() {
                    for i in fill {
                        sizes[i][a] = share;
                    }
                    break;
                }
                for i in &frozen {
                    sizes[*i][a] = constrained(&doc["nodes"][&line[*i]], a, share);
                    remaining = (remaining - sizes[*i][a]).max(0.);
                }
                fill.retain(|i| !frozen.contains(i));
            }
            // Resolve nested hug containers under their assigned fill sizes
            // before using them to measure the parent or place later siblings.
            let initial_cross = if n["layoutWrap"] != true {
                available[c]
            } else {
                sizes.iter().map(|s| s[c]).fold(0., f64::max)
            };
            for (i, child_id) in line.iter().enumerate() {
                let child = node(doc, child_id)?;
                if sizing(child, c) == "fill" || n["align"] == "stretch" {
                    sizes[i][c] = constrained(child, c, initial_cross);
                }
                if (sizing(child, 0) == "hug" || sizing(child, 1) == "hug")
                    && ["horizontal", "vertical"]
                        .contains(&child["layout"].as_str().unwrap_or("none"))
                {
                    arrange(doc, child_id, sizes[i], intrinsic)?;
                    for axis in 0..2 {
                        if sizing(node(doc, child_id)?, axis) == "hug" {
                            sizes[i][axis] = numeric(
                                node(doc, child_id)?,
                                if axis == 0 { "width" } else { "height" },
                                sizes[i][axis],
                            );
                        }
                    }
                    arranged.insert(child_id.clone());
                }
            }
            let line_cross = if n["layoutWrap"] != true && sizing(&n, c) != "hug" {
                available[c]
            } else {
                sizes.iter().map(|s| s[c]).fold(0., f64::max)
            };
            let used =
                sizes.iter().map(|s| s[a]).sum::<f64>() + gap * line.len().saturating_sub(1) as f64;
            actual_main = actual_main.max(used);
            let free = if sizing(&n, a) == "hug" {
                0.
            } else {
                (available[a] - used).max(0.)
            };
            let justify = n["justify"].as_str().unwrap_or("start");
            let mut cursor = p[a]
                + match justify {
                    "center" => free / 2.,
                    "end" => free,
                    _ => 0.,
                };
            let actual_gap = if justify == "space-between" && line.len() > 1 {
                gap + free / (line.len() - 1) as f64
            } else {
                gap
            };
            for (i, child_id) in line.iter().enumerate() {
                let child = node(doc, child_id)?;
                let align = n["align"].as_str().unwrap_or("start");
                if sizing(child, c) == "fill" || align == "stretch" {
                    sizes[i][c] = constrained(child, c, line_cross);
                }
                let offset = match align {
                    "center" => (line_cross - sizes[i][c]) / 2.,
                    "end" => line_cross - sizes[i][c],
                    _ => 0.,
                };
                let child = node_mut(doc, child_id)?;
                child[if a == 0 { "x" } else { "y" }] = json!(cursor);
                child[if c == 0 { "x" } else { "y" }] = json!(cursor_cross + offset);
                allocated.insert(child_id.clone(), sizes[i]);
                cursor += sizes[i][a] + actual_gap;
            }
            cursor_cross += line_cross + cross_gap;
        }
        if sizing(&n, a) == "hug" {
            node_mut(doc, id)?[if a == 0 { "width" } else { "height" }] =
                json!(constrained(&n, a, actual_main + p[a] + p[a + 2]));
        }
        // Wrapped content may change a hug cross-axis after fill affects wrapping.
        if sizing(&n, c) == "hug" {
            let extent = (cursor_cross - cross_gap - p[c]).max(0.) + p[c] + p[c + 2];
            node_mut(doc, id)?[if c == 0 { "width" } else { "height" }] =
                json!(constrained(&n, c, extent));
        }
    }
    for child in all {
        if arranged.contains(&child)
            && allocated.get(&child).is_some_and(|size| {
                numeric(&doc["nodes"][&child], "width", 0.) == size[0]
                    && numeric(&doc["nodes"][&child], "height", 0.) == size[1]
            })
        {
            continue;
        }
        arrange(
            doc,
            &child,
            allocated.get(&child).copied().unwrap_or(intrinsic[&child]),
            intrinsic,
        )?;
    }
    Ok(())
}
fn layout(doc: &mut Value, id: &str) -> Result<(), String> {
    let mut intrinsic = std::collections::HashMap::new();
    measure(doc, id, &mut intrinsic)?;
    arrange(doc, id, intrinsic[id], &intrinsic)
}

fn load(db: &Connection, plugin: &str, id: &str) -> Result<Value, String> {
    let raw: Option<String> = db
        .query_row(
            "SELECT document FROM design_projects WHERE plugin=?1 AND id=?2",
            params![plugin, id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    serde_json::from_str(&raw.ok_or("设计项目不存在")?).map_err(|e| e.to_string())
}
pub fn dispatch(root: &Path, plugin: &str, action: &str, args: &Value) -> Result<Value, String> {
    dispatch_as(root, plugin, action, args, "user")
}
pub fn dispatch_agent(
    root: &Path,
    plugin: &str,
    action: &str,
    args: &Value,
) -> Result<Value, String> {
    dispatch_as(root, plugin, action, args, "agent")
}
/// Only newly created documents receive this session-owned capability. The
/// ownership and initial document commit atomically; existing projects never
/// become accessible by guessing a project ID.
pub(crate) fn create_for_agent(
    root: &Path,
    plugin: &str,
    session: &str,
    command: &str,
    name: &str,
) -> Result<Value, String> {
    let key = crate::host_store::fingerprint(&json!([plugin, session, command]));
    let id = format!("agent-{key}");
    let doc = dispatch_as(
        root,
        plugin,
        "create",
        &json!({"projectId":id,"commandId":format!("create-{key}"),"name":name,"ownerSession":session}),
        "agent",
    )?;
    // A removed project must not be resurrected by replaying its create ID.
    let current = dispatch(root, plugin, "get", &json!({"projectId":id}))?;
    Ok(
        json!({"projectId":id,"reference":format!("design-{key}"),"revision":current["revision"],"pageIds":doc["pageIds"],"created":true,"next":"重新加载 Design 模块以取得此项目的 document/edit 工具及最新引用，然后直接创建画框和节点；不要用 HTML 代替设计稿。"}),
    )
}
pub(crate) fn owned_grants(root: &Path, session: &str) -> Result<Vec<Value>, String> {
    if !crate::client_storage::path(root).exists() && !root.join("design.sqlite").exists() {
        return Ok(vec![]);
    }
    let db = db(root)?;
    let mut query = db.prepare("SELECT a.plugin,a.project,a.reference,p.document FROM design_agent_projects a JOIN design_projects p ON p.plugin=a.plugin AND p.id=a.project WHERE a.session=?1").map_err(|e|e.to_string())?;
    let rows = query
        .query_map([session], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
            ))
        })
        .map_err(|e| e.to_string())?;
    rows.map(|row| { let (plugin,project,reference,raw)=row.map_err(|e|e.to_string())?; let doc:Value=serde_json::from_str(&raw).map_err(|e|e.to_string())?; Ok(json!({"id":reference,"pluginId":plugin,"label":doc["name"],"scope":{"projectId":project,"fileKey":project,"nodeId":"document","access":"write"},"dataKey":"agent-owned"})) }).collect()
}
pub(crate) fn deliveries(root:&Path,plugin:&str,session:&str,saved:&Value)->Result<Vec<Value>,String>{
    let db=db(root)?;
    let mut q=db.prepare("SELECT p.id,p.revision,json_extract(p.document,'$.name'),json_extract(p.document,'$.pageIds[0]'),json_extract(p.document,'$.updatedAt'),json_extract(p.document,'$.createdAt') FROM design_projects p WHERE p.plugin=?1 AND (EXISTS(SELECT 1 FROM design_agent_projects a WHERE a.plugin=p.plugin AND a.project=p.id AND a.session=?2) OR p.id IN (SELECT json_extract(value,'$.scope.projectId') FROM json_each(?3) WHERE json_extract(value,'$.pluginId')=?1)) ORDER BY p.rowid DESC LIMIT 100").map_err(|e|e.to_string())?;
    let rows=q.query_map(rusqlite::params![plugin,session,saved["pluginContexts"].as_array().map(|a|json!(a)).unwrap_or(json!([])).to_string()],|r|Ok(json!({"kind":"design","id":r.get::<_,String>(0)?,"revision":r.get::<_,i64>(1)?,"title":r.get::<_,Option<String>>(2)?,"nodeId":r.get::<_,Option<String>>(3)?,"updatedAt":r.get::<_,Option<i64>>(4)?,"createdAt":r.get::<_,Option<i64>>(5)?,"association":"session"}))).map_err(|e|e.to_string())?;
    rows.collect::<Result<Vec<_>,_>>().map_err(|e|e.to_string())
}

fn dispatch_as(
    root: &Path,
    plugin: &str,
    action: &str,
    args: &Value,
    source: &str,
) -> Result<Value, String> {
    let mut db = db(root)?;
    if action == "list" {
        let mut stmt = db
            .prepare("SELECT id,revision,json_extract(document,'$.name'),json_array_length(document,'$.pageIds'),json_extract(document,'$.updatedAt') FROM design_projects WHERE plugin=?1 ORDER BY rowid DESC")
            .map_err(|e| e.to_string())?;
        let rows = stmt.query_map([plugin], |r| {
            Ok(json!({"id":r.get::<_,String>(0)?,"revision":r.get::<_,i64>(1)?,"name":r.get::<_,Option<String>>(2)?,"pageCount":r.get::<_,Option<i64>>(3)?,"updatedAt":r.get::<_,Option<i64>>(4)?}))
        }).map_err(|e|e.to_string())?;
        let list = rows.collect::<Result<Vec<_>,_>>().map_err(|e|e.to_string())?;
        return Ok(json!(list));
    }
    let id = text(args, "projectId")?;
    if action == "get" {
        if let Some(known) = args["knownRevision"].as_i64() {
            let raw = db
                .query_row(
                    "SELECT CASE WHEN revision > ?3 THEN document END FROM design_projects WHERE plugin=?1 AND id=?2",
                    params![plugin, id, known],
                    |row| row.get::<_, Option<String>>(0),
                )
                .optional()
                .map_err(|e| e.to_string())?
                .ok_or("设计项目不存在")?;
            return raw.map_or(Ok(Value::Null), |raw| {
                serde_json::from_str(&raw).map_err(|e| e.to_string())
            });
        }
        return load(&db, plugin, id);
    }
    let command = text(args, "commandId")?;
    let hash =
        crate::host_store::fingerprint(&json!({"action":action,"args":args,"source":source}));
    let read = db.transaction().map_err(|e| e.to_string())?;
    if let Some(result) = command_result(&read, plugin, command, &hash)? {
        drop(read);
        return serde_json::from_str(&result).map_err(|e| e.to_string());
    }
    let base: Option<(i64, String)> = read
        .query_row(
            "SELECT revision,document FROM design_projects WHERE plugin=?1 AND id=?2",
            params![plugin, id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let undo = action == "undo";
    let history: Option<(i64, String)> = if matches!(action, "undo" | "redo") {
        let query = if undo {
            "SELECT revision,before_doc FROM design_edits WHERE plugin=?1 AND project=?2 AND undone=0 ORDER BY revision DESC LIMIT 1"
        } else {
            "SELECT revision,after_doc FROM design_edits WHERE plugin=?1 AND project=?2 AND undone=1 ORDER BY revision ASC LIMIT 1"
        };
        read.query_row(query, params![plugin, id], |r| Ok((r.get(0)?, r.get(1)?)))
            .optional()
            .map_err(|e| e.to_string())?
    } else {
        None
    };
    drop(read);

    let mut edit_after = None;
    let result = if action == "create" {
        if base.is_some() {
            return Err("设计项目已存在".into());
        }
        let mut doc = if args["document"].is_object() {
            args["document"].clone()
        } else {
            let page = "page-1";
            json!({"schemaVersion":1,"name":args["name"].as_str().unwrap_or("未命名设计"),"pageIds":[page],"nodes":{page:fresh_node(page,"PAGE",None)},"tokens":[],"assets":{},"warnings":[]})
        };
        doc["id"] = json!(id);
        doc["revision"] = json!(1);
        validate(&doc)?;
        for page in doc["pageIds"].as_array().unwrap().clone() {
            layout(&mut doc, page.as_str().unwrap())?;
        }
        doc["updatedAt"] = json!(crate::host_store::now());
        doc["lastEdit"] = json!({"source":source,"commandId":command,"revision":1,"nodeIds":[]});
        validate(&doc)?;
        doc
    } else {
        let (stored_revision, raw) = base.as_ref().ok_or("设计项目不存在")?;
        let before: Value = serde_json::from_str(raw).map_err(|e| e.to_string())?;
        let revision = before["revision"]
            .as_i64()
            .filter(|v| v == stored_revision && *v > 0 && *v < i64::MAX)
            .ok_or("文档版本无效或已达到上限")?;
        if args["expectedRevision"].as_i64() != Some(revision) {
            return Err(format!(
                "设计版本冲突：当前为 {revision}，请重新读取后编辑。你的操作尚未写入。"
            ));
        }
        let mut doc = before.clone();
        match action {
            "apply" => {
                let ops = args["operations"]
                    .as_array()
                    .filter(|o| !o.is_empty() && o.len() <= 200)
                    .ok_or("一次需要 1–200 个操作")?;
                for op in ops {
                    apply(&mut doc, op)?
                }
                validate(&doc)?;
                let pages = doc["pageIds"].as_array().unwrap().clone();
                for p in pages {
                    layout(&mut doc, p.as_str().unwrap())?
                }
                edit_after = Some(doc.to_string());
            }
            "undo" | "redo" => {
                let (_, raw) = history.as_ref().ok_or(if undo {
                    "没有可撤销的操作"
                } else {
                    "没有可重做的操作"
                })?;
                doc = serde_json::from_str(raw).map_err(|e| e.to_string())?;
            }
            "delete" => {}
            _ => return Err("不支持的设计文档接口".into()),
        }
        doc["revision"] = json!(revision + 1);
        let changed: Vec<_> = doc["nodes"]
            .as_object()
            .unwrap()
            .iter()
            .filter(|(id, n)| before["nodes"].get(*id) != Some(*n))
            .take(64)
            .map(|(id, _)| id.clone())
            .collect();
        doc["updatedAt"] = json!(crate::host_store::now());
        doc["lastEdit"] =
            json!({"source":source,"commandId":command,"revision":revision+1,"nodeIds":changed});
        validate(&doc)?;
        doc
    };
    let revision = result["revision"].as_i64().ok_or("设计文档版本无效")?;
    let serialized = result.to_string();
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    if let Some(result) = command_result(&tx, plugin, command, &hash)? {
        drop(tx);
        return serde_json::from_str(&result).map_err(|e| e.to_string());
    }
    if let Some((expected, raw)) = base {
        // The exact base also detects a project deleted and recreated at the same revision.
        let (current, matches): (i64, bool) = tx
            .query_row(
                "SELECT revision,document=?3 FROM design_projects WHERE plugin=?1 AND id=?2",
                params![plugin, id, raw],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .ok_or("设计项目不存在")?;
        if current != expected || !matches {
            return Err(format!(
                "设计版本冲突：当前为 {current}，请重新读取后编辑。你的操作尚未写入。"
            ));
        }
        if let Some(after) = edit_after {
            tx.execute(
                "DELETE FROM design_edits WHERE plugin=?1 AND project=?2 AND undone=1",
                params![plugin, id],
            )
            .map_err(|e| e.to_string())?;
            tx.execute(
                "INSERT INTO design_edits VALUES(?1,?2,?3,?4,?5,0)",
                params![plugin, id, revision, raw, after],
            )
            .map_err(|e| e.to_string())?;
            tx.execute("DELETE FROM design_edits WHERE plugin=?1 AND project=?2 AND revision NOT IN (SELECT revision FROM design_edits WHERE plugin=?1 AND project=?2 ORDER BY revision DESC LIMIT 50)",params![plugin,id]).map_err(|e|e.to_string())?;
        }
        if let Some((edit_revision, _)) = history {
            let changed = tx.execute(
                "UPDATE design_edits SET undone=?4 WHERE plugin=?1 AND project=?2 AND revision=?3 AND undone<>?4",
                params![plugin, id, edit_revision, undo],
            ).map_err(|e| e.to_string())?;
            if changed == 0 {
                return Err("设计编辑历史已更新，请重新读取".into());
            }
        }
        if action == "delete" {
            tx.execute(
                "DELETE FROM design_projects WHERE plugin=?1 AND id=?2",
                params![plugin, id],
            )
            .map_err(|e| e.to_string())?;
            tx.execute(
                "DELETE FROM design_edits WHERE plugin=?1 AND project=?2",
                params![plugin, id],
            )
            .map_err(|e| e.to_string())?;
        } else {
            tx.execute(
                "UPDATE design_projects SET revision=?3,document=?4 WHERE plugin=?1 AND id=?2",
                params![plugin, id, revision, serialized],
            )
            .map_err(|e| e.to_string())?;
        }
    } else {
        let inserted = tx
            .execute(
                "INSERT INTO design_projects VALUES(?1,?2,1,?3) ON CONFLICT(plugin,id) DO NOTHING",
                params![plugin, id, serialized],
            )
            .map_err(|e| e.to_string())?;
        if inserted == 0 {
            return Err("设计项目已存在".into());
        }
        if let Some(session) = args["ownerSession"].as_str().filter(|_| source == "agent") {
            let key = id.trim_start_matches("agent-");
            tx.execute(
                "INSERT INTO design_agent_projects VALUES(?1,?2,?3,?4)",
                params![plugin, session, id, format!("design-{key}")],
            )
            .map_err(|e| e.to_string())?;
        }
    }
    tx.execute(
        "INSERT INTO design_commands VALUES(?1,?2,?3,?4)",
        params![plugin, command, hash, serialized],
    )
    .map_err(|e| e.to_string())?;
    // Bound retained response/history size; recent command IDs support transport retries.
    tx.execute("DELETE FROM design_commands WHERE plugin=?1 AND id<>?2 AND rowid NOT IN (SELECT rowid FROM (SELECT rowid,SUM(OCTET_LENGTH(result)) OVER (ORDER BY rowid DESC) AS bytes,ROW_NUMBER() OVER (ORDER BY rowid DESC) AS num FROM design_commands WHERE plugin=?1) WHERE bytes<=134217728 AND num<=128)",params![plugin,command]).map_err(|e|e.to_string())?;
    tx.execute("DELETE FROM design_edits WHERE plugin=?1 AND rowid NOT IN (SELECT rowid FROM (SELECT rowid,SUM(OCTET_LENGTH(before_doc)+OCTET_LENGTH(after_doc)) OVER (ORDER BY rowid DESC) AS bytes FROM design_edits WHERE plugin=?1) WHERE bytes<=134217728)",[plugin]).map_err(|e|e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(result)
}

fn command_result(
    db: &Connection,
    plugin: &str,
    command: &str,
    hash: &str,
) -> Result<Option<String>, String> {
    let prior: Option<(String, String)> = db
        .query_row(
            "SELECT hash,result FROM design_commands WHERE plugin=?1 AND id=?2",
            params![plugin, command],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    match prior {
        Some((old, _)) if old != hash => Err("设计命令 ID 已用于不同操作".into()),
        Some((_, result)) => Ok(Some(result)),
        None => Ok(None),
    }
}
fn panel_error(locale: language::Locale, error: String) -> String {
    if locale == language::Locale::Chinese {
        return error;
    }
    if let Some(revision) = error
        .strip_prefix("设计版本冲突：当前为 ")
        .and_then(|detail| detail.strip_suffix("，请重新读取后编辑。你的操作尚未写入。"))
    {
        return format!("Design revision conflict: the current revision is {revision}. Load the latest version before editing. Your change was not saved.");
    }
    if let Some(id) = error
        .strip_prefix("节点标识重复：")
        .and_then(|detail| detail.strip_suffix("，请使用新的唯一 ID"))
    {
        return format!("Layer ID {id} is already in use. Choose a new unique ID.");
    }
    if let Some(kind) = error
        .strip_prefix("节点类型无效：")
        .and_then(|detail| detail.split_once("。支持 "))
        .map(|(kind, _)| kind)
    {
        return format!("Invalid layer type {kind}. Supported types: {}. For SVG use VECTOR, put the path in props.path, and set its bounds using pathWidth and pathHeight.", TYPES.join(", "));
    }
    for (chinese, english) in [
        ("缺少有效的 ", "Missing or invalid field: "),
        ("节点不存在：", "Layer not found: "),
        ("缺少数值属性 ", "Missing numeric property: "),
        ("不支持的节点属性：", "Unsupported layer property: "),
    ] {
        if let Some(detail) = error.strip_prefix(chinese) {
            return format!("{english}{detail}");
        }
    }
    for (chinese, english) in [
        (" 必须为布尔值", " must be true or false."),
        (" 无效或过长", " is invalid or too long."),
        (" 无效", " is invalid."),
        (" 不能为负数", " cannot be negative."),
    ] {
        if let Some(property) = error.strip_suffix(chinese) {
            return format!("{property}{english}");
        }
    }
    match error.as_str() {
        "不支持的设计文档版本" => "This design document version is unsupported.",
        "设计令牌无效或超过 5,000 项" => {
            "Design tokens are invalid or exceed the 5,000-token limit."
        }
        "令牌缺少值" => "A design token is missing its value.",
        "导入报告格式无效" => "The import report has an invalid format.",
        "设计资源无效" => "The design assets are invalid.",
        "图片资源格式无效" => "The image asset has an invalid format.",
        "设计文档缺少 nodes" => "The design document is missing its layers.",
        "至少需要一个页面" => "A design needs at least one page.",
        "设计文档超过 20,000 个节点或 32 MB 限制" => {
            "The design exceeds the limit of 20,000 layers or 32 MB."
        }
        "页面标识无效" => "The page ID is invalid.",
        "页面类型无效" => "The page type is invalid.",
        "图层存在循环、重复引用或嵌套过深" => {
            "Layers contain a cycle, duplicate references, or too many levels of nesting."
        }
        "节点标识无效" | "节点标识或类型无效" => "The layer ID or type is invalid.",
        "颜色必须为字符串" => "A color must be a string.",
        "颜色需要使用 #RRGGBB、#RRGGBBAA 或 none" => {
            "Use #RRGGBB, #RRGGBBAA, or none for colors."
        }
        "最小尺寸不能超过最大尺寸" => {
            "The minimum size cannot exceed the maximum size."
        }
        "节点父子关系不一致" | "图层关系无效" | "节点关系无效" => {
            "The layer hierarchy is invalid."
        }
        "透明度应在 0 到 1 之间" => "Opacity must be between 0 and 1.",
        "文本过长" => "The text is too long.",
        "图层 children 无效" | "子节点无效" | "子节点标识无效" => {
            "The child layers are invalid."
        }
        "只有页面、画框、分组或组件可以包含图层" => {
            "Only pages, frames, groups, or components can contain layers."
        }
        "页面不能嵌套" => "Pages cannot be nested.",
        "设计文档包含未连接的图层" => {
            "The design contains layers that belong to no page."
        }
        "节点属性无效" => "The layer properties are invalid.",
        "标识无效" => "The layer ID is invalid.",
        "请选择父页面或画框" => "Select a parent page or frame.",
        "父节点无效" => "The parent layer is invalid.",
        "页面无效" => "The page is invalid.",
        "页面不能移动至其他节点" => "Pages cannot be moved into other layers.",
        "不能移入自身或子节点" => {
            "A layer cannot be moved into itself or one of its children."
        }
        "请先选择画框或分组来创建组件" => {
            "Select a frame or group to create a component."
        }
        "资源必须为对象" => "Assets must be an object.",
        "资源不能超过 5,000 项" => "A design can have up to 5,000 assets.",
        "资源标识已存在且内容不同，请使用新标识" => {
            "An existing asset has the same ID but different content. Use a new ID."
        }
        "设计令牌必须是数组" => "Design tokens must be an array.",
        "不支持的设计操作" => "This design operation is unsupported.",
        "设计项目不存在" => "The design project was not found.",
        "设计项目已存在" => "The design project already exists.",
        "文档版本无效或已达到上限" => {
            "The document revision is invalid or has reached its limit."
        }
        "一次需要 1–200 个操作" => "Submit 1 to 200 operations at a time.",
        "没有可撤销的操作" => "There is nothing to undo.",
        "没有可重做的操作" => "There is nothing to redo.",
        "不支持的设计文档接口" => "This design document action is unsupported.",
        "设计文档版本无效" => "The design document revision is invalid.",
        "设计编辑历史已更新，请重新读取" => {
            "The edit history changed. Load the latest version."
        }
        "设计命令 ID 已用于不同操作" => {
            "The design command ID is already in use by another operation."
        }
        "应用目录不存在" => "The application directory was not found.",
        _ => return error,
    }
    .into()
}

#[tauri::command]
pub async fn plugin_design(
    app: AppHandle,
    state: State<'_, Hub>,
    plugin_id: String,
    action: String,
    args: Value,
) -> Result<Value, String> {
    let locale = language::current_locale(&app);
    let permission = if ["list", "get"].contains(&action.as_str()) {
        "design.read"
    } else {
        "design.write"
    };
    plugin_api::authorize(&state, &plugin_id, permission)?;
    if action == "export" {
        use base64::Engine;
        let name = text(&args, "name")
            .map_err(|error| panel_error(locale, error))?
            .to_owned();
        if name.contains(['/', '\\']) {
            return Err(locale
                .text("导出名称无效", "The export filename is invalid.")
                .into());
        }
        let data = base64::engine::general_purpose::STANDARD
            .decode(
                args["data"]
                    .as_str()
                    .ok_or(locale.text("缺少导出内容", "The export has no content."))?,
            )
            .map_err(|_| locale.text("导出内容无效", "The export content is invalid."))?;
        if data.len() > MAX_BYTES {
            return Err(locale
                .text(
                    "导出文件不能超过 32 MB",
                    "The export file must be 32 MB or smaller.",
                )
                .into());
        }
        return tokio::task::spawn_blocking(move||{
            use tauri_plugin_dialog::DialogExt;
            let path=app.dialog().file().set_title(locale.text("导出设计稿", "Export design")).set_file_name(&name).blocking_save_file();
            if let Some(path)=path {let path=path.into_path().map_err(|e|e.to_string())?;std::fs::write(&path,data).map_err(|e|e.to_string())?;Ok(json!({"saved":true,"name":path.file_name().map(|n|n.to_string_lossy().to_string())}))}else{Ok(json!({"saved":false}))}
        }).await.map_err(|e|e.to_string())?;
    }
    let root = state
        .file
        .parent()
        .ok_or(locale.text("应用目录不存在", "The application directory was not found."))?
        .to_owned();
    tokio::task::spawn_blocking(move || dispatch(&root, &plugin_id, &action, &args))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|error| panel_error(locale, error))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn design_panel_errors_follow_the_host_language() {
        use language::Locale::{Chinese, English};
        let conflict = "设计版本冲突：当前为 17，请重新读取后编辑。你的操作尚未写入。";
        assert_eq!(panel_error(Chinese, conflict.into()), conflict);
        assert!(panel_error(English, conflict.into())
            .starts_with("Design revision conflict: the current revision is 17."));
        assert_eq!(
            panel_error(English, "没有可撤销的操作".into()),
            "There is nothing to undo."
        );
        assert_eq!(
            panel_error(English, "节点不存在：图层一".into()),
            "Layer not found: 图层一"
        );
    }
    struct TestRoot(std::path::PathBuf);
    impl TestRoot {
        fn path(&self) -> &Path {
            &self.0
        }
    }
    impl Drop for TestRoot {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    fn root() -> TestRoot {
        let root = std::env::temp_dir().join(format!("lumo-design-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        TestRoot(root)
    }
    fn create(root: &Path) -> Value {
        dispatch(
            root,
            "lumo.figma",
            "create",
            &json!({"projectId":"demo","commandId":"new","name":"设计"}),
        )
        .unwrap()
    }
    fn edit(root: &Path, revision: i64, command: &str, operations: Value) -> Result<Value, String> {
        dispatch(
            root,
            "lumo.figma",
            "apply",
            &json!({"projectId":"demo","commandId":command,"expectedRevision":revision,"operations":operations}),
        )
    }
    #[test]
    fn atomic_edits_conflicts_and_retry_receipts() {
        let dir = root();
        create(dir.path());
        let ops = json!([{"op":"create","id":"frame","type":"FRAME","parentId":"page-1","props":{"x":10,"width":400}}]);
        let saved = edit(dir.path(), 1, "cmd", ops.clone()).unwrap();
        assert_eq!(saved["revision"], 2);
        assert_eq!(edit(dir.path(), 1, "cmd", ops).unwrap(), saved);
        assert!(edit(
            dir.path(),
            2,
            "cmd",
            json!([{"op":"rename","name":"different"}])
        )
        .unwrap_err()
        .contains("ID"));
        assert!(edit(
            dir.path(),
            1,
            "stale",
            json!([{"op":"rename","name":"stale"}])
        )
        .unwrap_err()
        .contains("版本冲突"));
        assert!(edit(
            dir.path(),
            2,
            "atomic",
            json!([{"op":"rename","name":"changed"},{"op":"update","id":"missing","props":{"x":1}}])
        )
        .is_err());
        assert_eq!(
            dispatch(
                dir.path(),
                "lumo.figma",
                "get",
                &json!({"projectId":"demo"})
            )
            .unwrap(),
            saved
        );
        assert!(dispatch(
            dir.path(),
            "other.plugin",
            "get",
            &json!({"projectId":"demo"})
        )
        .is_err());
    }
    #[test]
    fn simultaneous_design_edits_fence_revision_conflicts_and_keep_retry_receipts() {
        let dir = root();
        create(dir.path());
        let barrier = std::sync::Barrier::new(3);
        let attempts = [
            ("left", json!([{"op":"rename","name":"left"}])),
            ("left", json!([{"op":"rename","name":"left"}])),
            ("right", json!([{"op":"rename","name":"right"}])),
        ];
        let results = std::thread::scope(|scope| {
            let jobs: Vec<_> = attempts
                .iter()
                .map(|(id, ops)| {
                    let root = dir.path();
                    let barrier = &barrier;
                    scope.spawn(move || {
                        barrier.wait();
                        edit(root, 1, id, ops.clone())
                    })
                })
                .collect();
            jobs
                .into_iter()
                .map(|job| job.join().unwrap())
                .collect::<Vec<_>>()
        });
        assert_eq!(results[0], results[1]);
        assert_ne!(results[0].is_ok(), results[2].is_ok());
        let winner = results
            .iter()
            .find_map(|result| result.as_ref().ok())
            .unwrap();
        assert_eq!(winner["revision"], 2);
        assert!(results
            .iter()
            .filter_map(|result| result.as_ref().err())
            .all(|error| error.contains("版本冲突")));
        assert_eq!(
            load(&db(dir.path()).unwrap(), "lumo.figma", "demo").unwrap(),
            *winner
        );
        let committed = db(dir.path()).unwrap();
        assert_eq!(
            committed
                .query_row("SELECT count(*) FROM design_edits", [], |row| row.get::<_, i64>(0))
                .unwrap(),
            1
        );
    }
    #[test]
    fn undo_redo_branch_and_restart() {
        let dir = root();
        create(dir.path());
        edit(dir.path(), 1, "one", json!([{"op":"rename","name":"A"}])).unwrap();
        edit(dir.path(), 2, "two", json!([{"op":"rename","name":"B"}])).unwrap();
        for (action, revision, name) in [
            ("undo", 3, "A"),
            ("undo", 4, "设计"),
            ("redo", 5, "A"),
            ("redo", 6, "B"),
        ] {
            let d=dispatch(dir.path(),"lumo.figma",action,&json!({"projectId":"demo","expectedRevision":revision,"commandId":format!("{action}-{revision}")})).unwrap();
            assert_eq!(d["revision"], revision + 1);
            assert_eq!(d["name"], name);
        }
        dispatch(
            dir.path(),
            "lumo.figma",
            "undo",
            &json!({"projectId":"demo","expectedRevision":7,"commandId":"undo-again"}),
        )
        .unwrap();
        edit(dir.path(), 8, "branch", json!([{"op":"rename","name":"C"}])).unwrap();
        assert!(dispatch(
            dir.path(),
            "lumo.figma",
            "redo",
            &json!({"projectId":"demo","expectedRevision":9,"commandId":"redo-old"})
        )
        .is_err());
        assert_eq!(
            dispatch(
                dir.path(),
                "lumo.figma",
                "get",
                &json!({"projectId":"demo"})
            )
            .unwrap()["name"],
            "C"
        );
    }
    #[test]
    fn tree_validation_and_layout_shared_by_ui_agent() {
        let dir = root();
        create(dir.path());
        let doc=edit(dir.path(),1,"layout",json!([
            {"op":"create","id":"f","type":"FRAME","parentId":"page-1","props":{"width":300,"height":200,"layout":"horizontal","padding":20,"gap":12,"align":"center"}},
            {"op":"create","id":"a","type":"RECTANGLE","parentId":"f","props":{"width":40,"height":60}},
            {"op":"create","id":"b","type":"RECTANGLE","parentId":"f","props":{"width":80,"height":100}}
        ])).unwrap();
        assert_eq!(doc["nodes"]["a"]["x"], 20.0);
        assert_eq!(doc["nodes"]["a"]["y"], 70.0);
        assert_eq!(doc["nodes"]["b"]["x"], 72.0);
        for (command, ops) in [
            ("cycle", json!([{"op":"move","id":"f","parentId":"a"}])),
            (
                "leaf",
                json!([{"op":"create","id":"bad","type":"TEXT","parentId":"a","props":{}}]),
            ),
            (
                "color",
                json!([{"op":"update","id":"a","props":{"fill":"url(https://evil.test)"}}]),
            ),
            (
                "numeric",
                json!([{"op":"update","id":"a","props":{"width":"100"}}]),
            ),
            ("page", json!([{"op":"delete","id":"page-1"}])),
            (
                "opacity",
                json!([{"op":"update","id":"a","props":{"opacity":2}}]),
            ),
        ] {
            assert!(edit(dir.path(), 2, command, ops).is_err(), "{command}");
        }
        let doc = edit(
            dir.path(),
            2,
            "component",
            json!([{"op":"component","id":"f"}]),
        )
        .unwrap();
        assert_eq!(doc["nodes"]["f"]["type"], "COMPONENT");
    }
    #[test]
    fn concurrent_same_revision_has_one_winner() {
        let dir = root();
        create(dir.path());
        let a = dir.path().to_owned();
        let b = a.clone();
        let one = std::thread::spawn(move || {
            edit(&a, 1, "thread-a", json!([{"op":"rename","name":"A"}]))
        });
        let two = std::thread::spawn(move || {
            edit(&b, 1, "thread-b", json!([{"op":"rename","name":"B"}]))
        });
        let results = [one.join().unwrap(), two.join().unwrap()];
        assert_eq!(results.iter().filter(|r| r.is_ok()).count(), 1);
        assert!(results
            .iter()
            .find_map(|r| r.as_ref().err())
            .unwrap()
            .contains("版本冲突"));
    }
    #[test]
    fn flex_fill_hug_wrap_constraints_and_absolute_positioning() {
        let dir = root();
        create(dir.path());
        let d=edit(dir.path(),1,"flex",json!([
            {"op":"create","id":"f","type":"FRAME","parentId":"page-1","props":{"width":320,"height":150,"layout":"horizontal","paddingLeft":10,"paddingRight":30,"paddingTop":5,"paddingBottom":15,"gap":10,"align":"center"}},
            {"op":"create","id":"a","type":"RECTANGLE","parentId":"f","props":{"width":60,"height":30}},
            {"op":"create","id":"b","type":"FRAME","parentId":"f","props":{"width":20,"height":40,"widthSizing":"fill","maxWidth":70,"layout":"vertical","heightSizing":"hug","padding":5}},
            {"op":"create","id":"nested","type":"RECTANGLE","parentId":"b","props":{"width":20,"height":20,"widthSizing":"fill"}},
            {"op":"create","id":"c","type":"RECTANGLE","parentId":"f","props":{"width":20,"height":30,"widthSizing":"fill"}},
            {"op":"create","id":"abs","type":"RECTANGLE","parentId":"f","props":{"x":999,"y":999,"width":50,"height":50,"layoutPositioning":"absolute"}}
        ])).unwrap();
        assert_eq!(d["nodes"]["b"]["width"], 70.);
        assert_eq!(d["nodes"]["c"]["width"], 130.);
        assert_eq!(d["nodes"]["b"]["height"], 30.);
        assert_eq!(d["nodes"]["nested"]["width"], 60.);
        assert_eq!(d["nodes"]["a"]["y"], 55.);
        assert_eq!(d["nodes"]["abs"]["x"], 999.);
        let d=edit(dir.path(),2,"wrap",json!([
            {"op":"update","id":"f","props":{"width":150,"heightSizing":"hug","layoutWrap":true,"counterGap":8}},
            {"op":"update","id":"b","props":{"widthSizing":"fixed","width":70}},
            {"op":"update","id":"c","props":{"widthSizing":"fixed","width":70}}
        ])).unwrap();
        assert_eq!(d["nodes"]["a"]["x"], 10.);
        assert_eq!(d["nodes"]["b"]["y"], 43.);
        assert_eq!(d["nodes"]["c"]["y"], 81.);
        assert_eq!(d["nodes"]["f"]["height"], 126.);
        assert!(edit(
            dir.path(),
            3,
            "negative",
            json!([{"op":"update","id":"f","props":{"paddingLeft":-1}}])
        )
        .is_err());
        let args = json!({"projectId":"demo","expectedRevision":3,"commandId":"agent","operations":[{"op":"update","id":"a","props":{"fill":"#ffffff"}}]});
        let saved = dispatch_agent(dir.path(), "lumo.figma", "apply", &args).unwrap();
        assert_eq!(saved["lastEdit"]["source"], "agent");
        assert_eq!(saved["lastEdit"]["revision"], 4);
        assert!(saved["lastEdit"]["nodeIds"]
            .as_array()
            .unwrap()
            .contains(&json!("a")));
        assert_eq!(
            dispatch_agent(dir.path(), "lumo.figma", "apply", &args).unwrap(),
            saved
        );
    }
    #[test]
    fn nested_filled_wrap_updates_parent_hug_height() {
        let dir = root();
        create(dir.path());
        let d=edit(dir.path(),1,"nested-wrap",json!([
            {"op":"create","id":"outer","type":"FRAME","parentId":"page-1","props":{"width":200,"layout":"vertical","heightSizing":"hug"}},
            {"op":"create","id":"inner","type":"FRAME","parentId":"outer","props":{"width":100,"layout":"horizontal","layoutWrap":true,"heightSizing":"hug","widthSizing":"fill","padding":10,"gap":10}},
            {"op":"create","id":"a","type":"RECTANGLE","parentId":"inner","props":{"width":80,"height":20}},
            {"op":"create","id":"b","type":"RECTANGLE","parentId":"inner","props":{"width":80,"height":20}}
        ])).unwrap();
        assert_eq!(d["nodes"]["inner"]["height"], 40.);
        assert_eq!(d["nodes"]["outer"]["height"], 40.);
    }
    /// Browser QA transport: the actual store, with no production debug command.
    #[test]
    #[ignore = "interactive browser fixture; requires LUMO_DESIGN_QA_ROOT"]
    fn fixture_rpc() {
        use std::io::{BufRead, Write};
        let root = std::env::var("LUMO_DESIGN_QA_ROOT").expect("QA directory required");
        std::fs::create_dir_all(&root).unwrap();
        println!("DESIGN_QA_READY");
        std::io::stdout().flush().unwrap();
        for line in std::io::stdin().lock().lines() {
            let request: Value = serde_json::from_str(&line.unwrap()).unwrap();
            let action = request["action"].as_str().unwrap();
            let result = if action.starts_with("tools.") {
                let args = &request["args"];
                match &action[6..] {
                    "enqueue" => crate::plugin_tool_runtime::enqueue(
                        Path::new(&root),
                        "lumo.figma",
                        args["sessionId"].as_str().unwrap(),
                        args["commandId"].as_str().unwrap(),
                        &args["request"],
                    )
                    .map(|_| json!({"queued":true})),
                    "receipt" => crate::plugin_tool_runtime::receipt(
                        Path::new(&root),
                        "lumo.figma",
                        args["sessionId"].as_str().unwrap(),
                        args["commandId"].as_str().unwrap(),
                    )
                    .map(|v| v.unwrap_or(Value::Null)),
                    action => crate::plugin_tool_runtime::runtime(
                        Path::new(&root),
                        "lumo.figma",
                        action,
                        args,
                    ),
                }
            } else {
                dispatch_as(
                    Path::new(&root),
                    "lumo.figma",
                    request["action"].as_str().unwrap(),
                    &request["args"],
                    request["source"].as_str().unwrap_or("user"),
                )
            };
            let response = match result {
                Ok(result) => json!({"id":request["id"],"result":result}),
                Err(error) => json!({"id":request["id"],"error":error}),
            };
            println!("DESIGN_QA {response}");
            std::io::stdout().flush().unwrap();
        }
    }
}
