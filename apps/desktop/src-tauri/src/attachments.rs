//! Imported attachments are copied once so later edits of the source cannot alter a chat.
use crate::types::Attachment;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::{io::Cursor, path::Path};

pub fn save(root: &Path, name: &str, bytes: &[u8]) -> Result<Attachment, String> {
    if bytes.len() > 20 * 1024 * 1024 {
        return Err("单个附件不能超过 20 MB".into());
    }
    let name = Path::new(name)
        .file_name()
        .and_then(|v| v.to_str())
        .filter(|v| !v.is_empty() && *v != "." && *v != "..")
        .ok_or("文件名无效")?;
    let id = uuid::Uuid::new_v4().to_string();
    let dir = root.join("attachments").join(&id);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(name);
    std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
    let mut mime = if bytes.starts_with(b"%PDF-") {
        "application/pdf"
    } else if std::str::from_utf8(bytes).is_ok() {
        "text/plain"
    } else {
        "application/octet-stream"
    }
    .to_string();
    let mut preview = None;
    if let Ok(format) = image::guess_format(bytes) {
        mime = format.to_mime_type().into();
        let mut reader = image::ImageReader::with_format(Cursor::new(bytes), format);
        let mut limits = image::Limits::default();
        limits.max_image_width = Some(16384);
        limits.max_image_height = Some(16384);
        limits.max_alloc = Some(160 * 1024 * 1024);
        reader.limits(limits);
        let im = reader
            .decode()
            .map_err(|_| "图片过大或格式损坏，请使用 PNG、JPEG、GIF 或 WebP")?;
        let mut out = Cursor::new(vec![]);
        im.thumbnail(240, 180)
            .write_to(&mut out, image::ImageFormat::Png)
            .map_err(|e| e.to_string())?;
        preview = Some(format!(
            "data:image/png;base64,{}",
            STANDARD.encode(out.into_inner())
        ));
    }
    Ok(Attachment {
        id,
        name: name.into(),
        path: path.to_string_lossy().into(),
        mime,
        size: bytes.len() as u64,
        preview,
    })
}

/// Plain files remain available to the CLI's filesystem tools. Image bytes use each native protocol.
pub fn file_context(items: &[Attachment]) -> String {
    if items.is_empty() {
        return String::new();
    }
    format!(
        "\n\n用户附加的文件（用户已选择这些文件，可按需读取）：\n{}",
        items
            .iter()
            .map(|a| format!("- {} [{}]: {}", a.name, a.mime, a.path))
            .collect::<Vec<_>>()
            .join("\n")
    )
}
pub(crate) fn read(a: &Attachment) -> Result<Vec<u8>, String> {
    let meta = std::fs::metadata(&a.path).map_err(|_| format!("附件已丢失：{}", a.name))?;
    if !meta.is_file() || meta.len() > 20 * 1024 * 1024 {
        return Err(format!("附件大小无效：{}", a.name));
    }
    std::fs::read(&a.path).map_err(|e| e.to_string())
}
pub fn content(
    protocol: &str,
    prompt: &str,
    items: &[Attachment],
    capabilities: Option<&Value>,
) -> Result<Vec<Value>, String> {
    if items.iter().map(|a| a.size).sum::<u64>() > 50 * 1024 * 1024 {
        return Err("附件总大小不能超过 50 MB".into());
    }
    let mut out = vec![json!({"type":"text","text":format!("{prompt}{}",file_context(items))})];
    for a in items {
        if a.mime.starts_with("image/") {
            if protocol == "acp" && capabilities.is_some_and(|c| c["image"] != true) {
                return Err("当前 ACP Agent 未声明图片输入能力，请切换支持图片的 Agent".into());
            }
            let bytes = read(a)?;
            let (mime, data) = if a.mime == "image/gif" || a.mime == "image/webp" {
                // A still PNG also works with providers that don't accept animated GIF/WebP.
                let image = image::load_from_memory(&bytes).map_err(|e| e.to_string())?;
                let mut buf = Cursor::new(vec![]);
                image
                    .write_to(&mut buf, image::ImageFormat::Png)
                    .map_err(|e| e.to_string())?;
                ("image/png", STANDARD.encode(buf.into_inner()))
            } else {
                (a.mime.as_str(), STANDARD.encode(bytes))
            };
            out.push(match protocol {
                "codex" => json!({"type":"localImage","path":a.path}),
                "claude" => {
                    json!({"type":"image","source":{"type":"base64","media_type":mime,"data":data}})
                }
                "acp" => json!({"type":"image","mimeType":mime,"data":data}),
                "zcode" => {
                    json!({"kind":"image","filename":a.name,"mimeType":mime,"dataBase64":data})
                }
                _ => return Err("附件协议不支持".into()),
            });
        } else if protocol == "claude" && a.mime == "application/pdf" {
            out.push(json!({"type":"document","title":a.name,"source":{"type":"base64","media_type":"application/pdf","data":STANDARD.encode(read(a)?)}}));
        } else if a.mime == "text/plain" && a.size <= 1024 * 1024 {
            let text = String::from_utf8(read(a)?).map_err(|e| e.to_string())?;
            out.push(json!({"type":"text","text":format!("附加文件 {} 的内容：\n{}",a.name,text)}));
        } else {
            // Validate even files that are passed as paths so a missing import fails visibly.
            read(a)?;
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn images_and_files_reach_native_protocols() {
        let dir = std::env::temp_dir().join(format!("lumo-attachments-{}", uuid::Uuid::new_v4()));
        let mut buf = Cursor::new(vec![]);
        image::DynamicImage::new_rgb8(4, 4)
            .write_to(&mut buf, image::ImageFormat::Png)
            .unwrap();
        let pic = save(&dir, "sample.png", buf.get_ref()).unwrap();
        let text = save(&dir, "notes.md", b"ATTACHMENT_TEXT_OK").unwrap();
        assert!(pic
            .preview
            .as_ref()
            .unwrap()
            .starts_with("data:image/png;base64,"));
        for protocol in ["codex", "claude", "acp", "zcode"] {
            assert_eq!(
                content(protocol, "task", &vec![text.clone(); 15], None)
                    .unwrap()
                    .len(),
                16
            );
            let blocks = content(
                protocol,
                "task",
                &[pic.clone(), text.clone()],
                Some(&json!({"image":true})),
            )
            .unwrap();
            assert!(serde_json::to_string(&blocks)
                .unwrap()
                .contains("ATTACHMENT_TEXT_OK"));
            let image = &blocks[1];
            if protocol == "codex" {
                assert_eq!(image["type"], "localImage");
                assert_eq!(image["path"], pic.path);
            } else if protocol == "claude" {
                assert!(image["source"]["data"].as_str().unwrap().len() > 20);
            } else if protocol == "acp" {
                assert_eq!(image["mimeType"], "image/png");
            } else {
                assert_eq!(image["kind"], "image");
            }
        }
        assert!(content("acp", "task", &[pic], Some(&json!({}))).is_err());
        let mut oversized = text;
        oversized.size = 51 * 1024 * 1024;
        assert!(content("codex", "task", &[oversized], None)
            .unwrap_err()
            .contains("50 MB"));
        std::fs::remove_dir_all(dir).unwrap();
    }
}
