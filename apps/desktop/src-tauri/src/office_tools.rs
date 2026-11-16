//! Bounded, dependency-free OOXML creation shared by single and team agents.
//! No office application, Python environment, or shell command is required.
use serde_json::{json, Value};
use std::{
    io::{Cursor, Write},
    sync::Arc,
};
use tauri::{AppHandle, Emitter};
fn esc(value: &str) -> String {
    value
        .chars()
        .filter(|c| !c.is_control() || matches!(c, '\n' | '\t' | '\r'))
        .collect::<String>()
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}
fn text(v: &Value) -> String {
    esc(v.as_str().unwrap_or(""))
}
const REL: &str = "http://schemas.openxmlformats.org/package/2006/relationships";
const OFFICE: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
fn xml(value: String) -> String {
    format!("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>{value}")
}
fn package(format: &str, args: &Value) -> Result<Vec<u8>, String> {
    if args.to_string().len() > 2 * 1024 * 1024 {
        return Err("办公内容超过 2 MB，请拆分文件".into());
    }
    let mut entries = vec![];
    let main = match format {
        "docx" => "word/document.xml",
        "pptx" => "ppt/presentation.xml",
        "xlsx" => "xl/workbook.xml",
        _ => return Err("仅支持 docx、pptx、xlsx".into()),
    };
    entries.push(("_rels/.rels".to_string(),xml(format!("<Relationships xmlns=\"{REL}\"><Relationship Id=\"rId1\" Type=\"{OFFICE}/officeDocument\" Target=\"{main}\"/></Relationships>"))));
    let mut types=String::from("<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/><Default Extension=\"xml\" ContentType=\"application/xml\"/>");
    let mut override_type = |path: &str, kind: &str| {
        types.push_str(&format!("<Override PartName=\"/{path}\" ContentType=\"application/vnd.openxmlformats-officedocument.{kind}+xml\"/>"))
    };
    match format {
        "docx" => {
            override_type(main, "wordprocessingml.document.main");
            override_type("word/styles.xml", "wordprocessingml.styles");
            let mut body = format!(
                "<w:p><w:pPr><w:pStyle w:val=\"Title\"/></w:pPr><w:r><w:t>{}</w:t></w:r></w:p>",
                text(&args["title"])
            );
            let sections = args["sections"]
                .as_array()
                .filter(|s| s.len() <= 500)
                .ok_or("文档需要 sections 数组，最多 500 节")?;
            for section in sections {
                if let Some(heading) = section["heading"].as_str() {
                    body.push_str(&format!("<w:p><w:pPr><w:pStyle w:val=\"Heading1\"/></w:pPr><w:r><w:t>{}</w:t></w:r></w:p>",esc(heading)));
                }
                for line in section["text"].as_str().unwrap_or("").lines() {
                    body.push_str(&format!(
                        "<w:p><w:r><w:t xml:space=\"preserve\">{}</w:t></w:r></w:p>",
                        esc(line)
                    ));
                }
            }
            entries.push((main.into(),xml(format!("<w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"><w:body>{body}<w:sectPr><w:pgSz w:w=\"11906\" w:h=\"16838\"/><w:pgMar w:top=\"1134\" w:right=\"1134\" w:bottom=\"1134\" w:left=\"1134\"/></w:sectPr></w:body></w:document>"))));
            entries.push(("word/_rels/document.xml.rels".into(),xml(format!("<Relationships xmlns=\"{REL}\"><Relationship Id=\"rId1\" Type=\"{OFFICE}/styles\" Target=\"styles.xml\"/></Relationships>"))));
            entries.push(("word/styles.xml".into(),xml("<w:styles xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii=\"Arial\" w:eastAsia=\"Microsoft YaHei\"/><w:sz w:val=\"22\"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after=\"160\" w:line=\"320\"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type=\"paragraph\" w:styleId=\"Title\"><w:name w:val=\"Title\"/><w:rPr><w:b/><w:sz w:val=\"44\"/><w:color w:val=\"172554\"/></w:rPr></w:style><w:style w:type=\"paragraph\" w:styleId=\"Heading1\"><w:name w:val=\"heading 1\"/><w:pPr><w:spacing w:before=\"280\" w:after=\"140\"/></w:pPr><w:rPr><w:b/><w:sz w:val=\"30\"/><w:color w:val=\"1E3A5F\"/></w:rPr></w:style></w:styles>".into())));
        }
        "xlsx" => {
            override_type(main, "spreadsheetml.sheet.main");
            let sheets = args["sheets"]
                .as_array()
                .filter(|a| !a.is_empty() && a.len() <= 50)
                .ok_or("表格需要 1–50 个工作表")?;
            let mut workbook = String::new();
            let mut rels = String::new();
            let mut names = std::collections::HashSet::new();
            for (index, sheet) in sheets.iter().enumerate() {
                let id = index + 1;
                let name = sheet["name"].as_str().unwrap_or("工作表");
                if name.is_empty()
                    || name.chars().count() > 31
                    || name.contains(['[', ']', ':', '*', '?', '/', '\\'])
                {
                    return Err("工作表名称无效，最多 31 字且不能包含 []:*?/\\".into());
                }
                if !names.insert(name.to_lowercase()) {
                    return Err("工作表名称不能重复".into());
                }
                workbook.push_str(&format!(
                    "<sheet name=\"{}\" sheetId=\"{id}\" r:id=\"rId{id}\"/>",
                    esc(name)
                ));
                rels.push_str(&format!("<Relationship Id=\"rId{id}\" Type=\"{OFFICE}/worksheet\" Target=\"worksheets/sheet{id}.xml\"/>"));
                let mut rows = String::new();
                for (r, row) in sheet["rows"]
                    .as_array()
                    .ok_or("工作表需要 rows 数组")?
                    .iter()
                    .enumerate()
                {
                    if r >= 10000 {
                        return Err("单个工作表最多 10000 行".into());
                    }
                    rows.push_str(&format!("<row r=\"{}\">", r + 1));
                    for (c, cell) in row.as_array().ok_or("表格每行需要数组")?.iter().enumerate()
                    {
                        if c >= 1000 {
                            return Err("单个工作表最多 1000 列".into());
                        }
                        let mut column = String::new();
                        let mut n = c + 1;
                        while n > 0 {
                            column.insert(0, (b'A' + ((n - 1) % 26) as u8) as char);
                            n = (n - 1) / 26;
                        }
                        let reference = format!("{column}{}", r + 1);
                        let data = if cell.is_number() {
                            format!("<c r=\"{reference}\"><v>{cell}</v></c>")
                        } else if cell.is_boolean() {
                            format!(
                                "<c r=\"{reference}\" t=\"b\"><v>{}</v></c>",
                                u8::from(cell.as_bool().unwrap())
                            )
                        } else if let Some(formula) = cell["formula"].as_str() {
                            format!(
                                "<c r=\"{reference}\"><f>{}</f><v>{}</v></c>",
                                esc(formula.trim_start_matches('=')),
                                cell["result"]
                                    .as_f64()
                                    .ok_or("公式单元格需要提供数字 result，作为预览缓存值")?
                            )
                        } else {
                            format!("<c r=\"{reference}\" t=\"inlineStr\"><is><t xml:space=\"preserve\">{}</t></is></c>",text(cell))
                        };
                        rows.push_str(&data);
                    }
                    rows.push_str("</row>");
                }
                let path = format!("xl/worksheets/sheet{id}.xml");
                override_type(&path, "spreadsheetml.worksheet");
                entries.push((path,xml(format!("<worksheet xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\"><sheetViews><sheetView workbookViewId=\"0\"/></sheetViews><sheetFormatPr defaultColWidth=\"20\" defaultRowHeight=\"20\"/><sheetData>{rows}</sheetData></worksheet>"))));
            }
            entries.push((main.into(),xml(format!("<workbook xmlns=\"http://schemas.openxmlformats.org/spreadsheetml/2006/main\" xmlns:r=\"{OFFICE}\"><sheets>{workbook}</sheets></workbook>"))));
            entries.push((
                "xl/_rels/workbook.xml.rels".into(),
                xml(format!(
                    "<Relationships xmlns=\"{REL}\">{rels}</Relationships>"
                )),
            ));
        }
        "pptx" => {
            override_type(main, "presentationml.presentation.main");
            let slides = args["slides"]
                .as_array()
                .filter(|a| !a.is_empty() && a.len() <= 200)
                .ok_or("演示文稿需要 1–200 页 slides")?;
            override_type(
                "ppt/slideMasters/slideMaster1.xml",
                "presentationml.slideMaster",
            );
            override_type(
                "ppt/slideLayouts/slideLayout1.xml",
                "presentationml.slideLayout",
            );
            override_type("ppt/theme/theme1.xml", "theme");
            entries.push((
                "ppt/theme/theme1.xml".into(),
                include_str!("office_tools/theme.xml").into(),
            ));
            let mut ids = String::new();
            let mut rels=format!("<Relationship Id=\"rIdMaster\" Type=\"{OFFICE}/slideMaster\" Target=\"slideMasters/slideMaster1.xml\"/>");
            let group="<p:nvGrpSpPr><p:cNvPr id=\"1\" name=\"\"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x=\"0\" y=\"0\"/><a:ext cx=\"0\" cy=\"0\"/><a:chOff x=\"0\" y=\"0\"/><a:chExt cx=\"0\" cy=\"0\"/></a:xfrm></p:grpSpPr>";
            let ns=format!("xmlns:p=\"http://schemas.openxmlformats.org/presentationml/2006/main\" xmlns:a=\"http://schemas.openxmlformats.org/drawingml/2006/main\" xmlns:r=\"{OFFICE}\"");
            entries.push(("ppt/slideMasters/slideMaster1.xml".into(),xml(format!("<p:sldMaster {ns}><p:cSld name=\"Lumo\"><p:spTree>{group}</p:spTree></p:cSld><p:clrMap accent1=\"accent1\" accent2=\"accent2\" accent3=\"accent3\" accent4=\"accent4\" accent5=\"accent5\" accent6=\"accent6\" bg1=\"lt1\" bg2=\"lt2\" folHlink=\"folHlink\" hlink=\"hlink\" tx1=\"dk1\" tx2=\"dk2\"/><p:sldLayoutIdLst><p:sldLayoutId id=\"2147483649\" r:id=\"rId1\"/></p:sldLayoutIdLst><p:txStyles><p:titleStyle/><p:bodyStyle/><p:otherStyle/></p:txStyles></p:sldMaster>"))));
            entries.push(("ppt/slideMasters/_rels/slideMaster1.xml.rels".into(),xml(format!("<Relationships xmlns=\"{REL}\"><Relationship Id=\"rId1\" Type=\"{OFFICE}/slideLayout\" Target=\"../slideLayouts/slideLayout1.xml\"/><Relationship Id=\"rId2\" Type=\"{OFFICE}/theme\" Target=\"../theme/theme1.xml\"/></Relationships>"))));
            entries.push(("ppt/slideLayouts/slideLayout1.xml".into(),xml(format!("<p:sldLayout {ns} type=\"blank\" preserve=\"1\"><p:cSld name=\"Blank\"><p:spTree>{group}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>"))));
            entries.push(("ppt/slideLayouts/_rels/slideLayout1.xml.rels".into(),xml(format!("<Relationships xmlns=\"{REL}\"><Relationship Id=\"rId1\" Type=\"{OFFICE}/slideMaster\" Target=\"../slideMasters/slideMaster1.xml\"/></Relationships>"))));
            for (index, slide) in slides.iter().enumerate() {
                let id = index + 1;
                entries.push((format!("ppt/slides/_rels/slide{id}.xml.rels"),xml(format!("<Relationships xmlns=\"{REL}\"><Relationship Id=\"rId1\" Type=\"{OFFICE}/slideLayout\" Target=\"../slideLayouts/slideLayout1.xml\"/></Relationships>"))));
                ids.push_str(&format!("<p:sldId id=\"{}\" r:id=\"rId{id}\"/>", id + 255));
                rels.push_str(&format!("<Relationship Id=\"rId{id}\" Type=\"{OFFICE}/slide\" Target=\"slides/slide{id}.xml\"/>"));
                let shape = |shape_id,
                             name: &str,
                             y,
                             height,
                             size,
                             color: &str,
                             lines: Vec<String>| {
                    format!("<p:sp><p:nvSpPr><p:cNvPr id=\"{shape_id}\" name=\"{name}\"/><p:cNvSpPr txBox=\"1\"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x=\"731520\" y=\"{y}\"/><a:ext cx=\"10728960\" cy=\"{height}\"/></a:xfrm><a:prstGeom prst=\"rect\"><a:avLst/></a:prstGeom><a:noFill/></p:spPr><p:txBody><a:bodyPr wrap=\"square\"/><a:lstStyle/>{}</p:txBody></p:sp>",lines.iter().map(|line|format!("<a:p><a:pPr><a:spcAft><a:spcPts val=\"1400\"/></a:spcAft></a:pPr><a:r><a:rPr lang=\"zh-CN\" sz=\"{size}\"><a:solidFill><a:srgbClr val=\"{color}\"/></a:solidFill><a:latin typeface=\"Arial\"/><a:ea typeface=\"Microsoft YaHei\"/></a:rPr><a:t>{line}</a:t></a:r></a:p>")).collect::<String>())
                };
                let title = shape(
                    2,
                    "标题",
                    457200,
                    914400,
                    3200,
                    "172554",
                    vec![text(&slide["title"])],
                );
                let body = shape(
                    3,
                    "正文",
                    1645920,
                    4389120,
                    2000,
                    "334155",
                    slide["body"]
                        .as_str()
                        .unwrap_or("")
                        .lines()
                        .map(esc)
                        .collect(),
                );
                let path = format!("ppt/slides/slide{id}.xml");
                override_type(&path, "presentationml.slide");
                entries.push((path,xml(format!("<p:sld xmlns:a=\"http://schemas.openxmlformats.org/drawingml/2006/main\" xmlns:r=\"{OFFICE}\" xmlns:p=\"http://schemas.openxmlformats.org/presentationml/2006/main\"><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val=\"F8FAFC\"/></a:solidFill><a:effectLst/></p:bgPr></p:bg><p:spTree>{group}{title}{body}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>"))));
            }
            entries.push((main.into(),xml(format!("<p:presentation xmlns:p=\"http://schemas.openxmlformats.org/presentationml/2006/main\" xmlns:a=\"http://schemas.openxmlformats.org/drawingml/2006/main\" xmlns:r=\"{OFFICE}\"><p:sldMasterIdLst><p:sldMasterId id=\"2147483648\" r:id=\"rIdMaster\"/></p:sldMasterIdLst><p:sldIdLst>{ids}</p:sldIdLst><p:sldSz cx=\"12192000\" cy=\"6858000\" type=\"screen16x9\"/><p:notesSz cx=\"6858000\" cy=\"9144000\"/><p:defaultTextStyle><a:defPPr><a:defRPr lang=\"zh-CN\" sz=\"2000\"/></a:defPPr><a:lvl1pPr marL=\"0\" algn=\"l\"><a:defRPr sz=\"2000\"/></a:lvl1pPr></p:defaultTextStyle></p:presentation>"))));
            entries.push((
                "ppt/_rels/presentation.xml.rels".into(),
                xml(format!(
                    "<Relationships xmlns=\"{REL}\">{rels}</Relationships>"
                )),
            ));
        }
        _ => unreachable!(),
    }
    types.push_str("</Types>");
    entries.push(("[Content_Types].xml".into(), xml(types)));
    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for (path, content) in entries {
        zip.start_file(
            path,
            zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Deflated),
        )
        .map_err(|_| "无法创建办公文件")?;
        zip.write_all(content.as_bytes())
            .map_err(|_| "办公文件写入失败")?;
    }
    Ok(zip.finish().map_err(|_| "办公文件打包失败")?.into_inner())
}
pub fn tools() -> Vec<Value> {
    vec![
        json!({"name":"office_create","description":"创建真正可编辑的 Word 文档、PowerPoint 演示文稿或 Excel 工作簿，无需安装 Office。默认在当前任务目录内创建；完全访问模式可使用工作区外的绝对路径。返回真实文件路径，可点击在 Lumo 预览。docx 使用 sections:[{heading,text}]；pptx 使用 slides:[{title,body}]，body 换行分段；xlsx 使用 sheets:[{name,rows:[[字符串/数字/布尔值或{formula,result}]]}]。默认不覆盖文件。复杂图表、图片和精细排版可继续使用本地开发工具修改 OOXML。","inputSchema":{"type":"object","properties":{"path":{"type":"string"},"title":{"type":"string"},"sections":{"type":"array","items":{"type":"object","properties":{"heading":{"type":"string"},"text":{"type":"string"}},"required":["text"],"additionalProperties":false}},"slides":{"type":"array","items":{"type":"object","properties":{"title":{"type":"string"},"body":{"type":"string"}},"required":["title","body"],"additionalProperties":false}},"sheets":{"type":"array","items":{"type":"object","properties":{"name":{"type":"string"},"rows":{"type":"array","items":{"type":"array","items":{}}}},"required":["name","rows"],"additionalProperties":false}}},"required":["path"],"additionalProperties":false}}),
    ]
}
pub async fn dispatch(
    app: &AppHandle,
    run: Arc<crate::engine::Process>,
    args: &Value,
) -> Result<Value, String> {
    let path = args["path"]
        .as_str()
        .filter(|s| s.len() < 2000)
        .ok_or("办公文件路径无效")?;
    let target = crate::file_access::operation_path(&run.request.cwd, path, run.request.permission_mode)?;
    let format = target
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let bytes = package(&format, args)?;
    if target.exists() {
        return Err("文件已经存在，请使用新文件名；原文件未覆盖".into());
    }
    run.authorize_host_operation("创建办公文件", json!({"path":target,"format":format}))
        .await?;
    let mut file = std::fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(&target)
        .map_err(|_| "无法创建文件，请检查目录权限或文件是否已存在")?;
    if file
        .write_all(&bytes)
        .and_then(|_| file.sync_all())
        .is_err()
    {
        let _ = std::fs::remove_file(&target);
        return Err("办公文件写入失败".into());
    }
    let path = target.to_string_lossy().to_string();
    let _ = app.emit_to(
        "main",
        "artifact-agent-open",
        json!({"sessionId":run.request.session_id,"path":path}),
    );
    Ok(
        json!({"created":true,"path":path,"format":format,"bytes":bytes.len(),"preview":"文件已创建，可在右侧文件查看器预览；需要检查具体排版与内容后再交付。"}),
    )
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn produces_real_office_packages() {
        for (format, args) in [
            (
                "docx",
                json!({"title":"报告","sections":[{"heading":"结论","text":"中文内容 & <数据>"}]}),
            ),
            (
                "pptx",
                json!({"slides":[{"title":"需求分析","body":"要点一\n要点二"}]}),
            ),
            (
                "xlsx",
                json!({"sheets":[{"name":"预算","rows":[["项目","金额"],["设计",1200],["合计",{"formula":"SUM(B2:B2)","result":1200}]]}]}),
            ),
        ] {
            let bytes = package(format, &args).unwrap();
            let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
            assert!(archive.by_name("[Content_Types].xml").is_ok());
            let output = std::env::var_os("LUMO_OFFICE_QA_OUTPUT");
            if let Some(root) = output {
                std::fs::create_dir_all(&root).unwrap();
                std::fs::write(
                    std::path::Path::new(&root).join(format!("sample.{format}")),
                    package(format, &args).unwrap(),
                )
                .unwrap();
            }
        }
    }
}
