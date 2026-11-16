use base64::Engine;
use serde_json::{json, Value};
use tokio::process::Command;

pub fn asset(cwd: &str, path: &str) -> Result<Value, String> {
    let file = crate::storage::within(cwd, path)?;
    asset_file(&file)
}
pub fn preview_asset(cwd: &str, path: &str) -> Result<Value, String> {
    asset_file(&crate::file_access::preview_path(cwd, path)?)
}
fn asset_file(file: &std::path::Path) -> Result<Value, String> {
    let size = std::fs::metadata(file).map_err(|e| e.to_string())?.len();
    if size > 50 * 1024 * 1024 {
        return Err("文件超过 50 MB，请使用系统应用打开".into());
    }
    let bytes = std::fs::read(&file).map_err(|e| e.to_string())?;
    if matches!(
        file.extension()
            .and_then(|v| v.to_str())
            .map(str::to_lowercase)
            .as_deref(),
        Some("pptx" | "docx" | "xlsx")
    ) {
        let zip = zip::ZipArchive::new(std::io::Cursor::new(&bytes))
            .map_err(|_| "Office 文件格式无效")?;
        if zip.len() > 10000 {
            return Err("Office 文件包含过多条目".into());
        }
        let mut zip = zip;
        let mut expanded = 0u64;
        for index in 0..zip.len() {
            let entry = zip.by_index(index).map_err(|e| e.to_string())?;
            expanded = expanded.saturating_add(entry.size());
            if expanded > 200 * 1024 * 1024 || entry.size() > 50 * 1024 * 1024 {
                return Err("Office 文件解压后过大，无法预览".into());
            }
        }
    }
    Ok(json!({"data":base64::engine::general_purpose::STANDARD.encode(bytes),"bytes":size}))
}

pub async fn original(cwd: String, path: String) -> Result<String, String> {
    let file = crate::file_access::preview_path(&cwd, &path)?;
    let base = Command::new("git")
        .args(["rev-parse", "--show-toplevel"])
        .current_dir(file.parent().ok_or("文件父目录不存在")?)
        .output()
        .await
        .map_err(|e| e.to_string())?;
    if !base.status.success() {
        return Ok(String::new());
    }
    let base = std::fs::canonicalize(String::from_utf8_lossy(&base.stdout).trim())
        .map_err(|e| e.to_string())?;
    let relative = file
        .strip_prefix(&base)
        .map_err(|_| "文件不在仓库内")?
        .to_string_lossy()
        .replace('\\', "/");
    let output = Command::new("git")
        .args(["show", &format!("HEAD:{relative}")])
        .current_dir(base)
        .output()
        .await
        .map_err(|e| e.to_string())?;
    if !output.status.success() {
        return Ok(String::new());
    }
    if output.stdout.len() > 2 * 1024 * 1024 {
        return Err("原始文件超过 2 MiB".into());
    }
    String::from_utf8(output.stdout).map_err(|_| "二进制文件不支持代码差异预览".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn previews_only_recorded_chat_images_with_real_pixels() {
        let root = std::env::temp_dir().join(format!("lumo-tool-image-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let image_path = root.join("screenshot.png");
        let pixels = image::RgbaImage::from_pixel(3, 2, image::Rgba([12, 34, 56, 255]));
        pixels.save(&image_path).unwrap();
        let path = image_path.to_str().unwrap();
        let file = root.join("state.json");
        let snapshot = json!({"workspaces":[{"id":"project","path":root}],"sessions":[{"id":"chat","workspaceId":"project","messages":[{"blocks":[{"type":"tool","text":json!({"type":"imageView","path":path}).to_string()}]}]},{"id":"other","workspaceId":"project","messages":[]}]});
        std::fs::write(&file, serde_json::to_vec(&snapshot).unwrap()).unwrap();
        let result = tool_image(&file, "chat", path).unwrap();
        assert_eq!(result["mime"], "image/png");
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(result["data"].as_str().unwrap())
            .unwrap();
        let decoded = image::load_from_memory(&bytes).unwrap().into_rgba8();
        assert_eq!(decoded.dimensions(), (3, 2));
        assert_eq!(decoded.get_pixel(1, 1), &image::Rgba([12, 34, 56, 255]));
        assert!(tool_image(&file, "other", path).is_err());
        assert!(tool_image(&file, "missing", path).is_err());
        assert!(tool_image(&file, "chat", file.to_str().unwrap()).is_err());
        std::fs::write(&image_path, b"not an image").unwrap();
        assert!(tool_image(&file, "chat", path).is_err());
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn restricts_binary_preview_to_workspace_and_bounds_size() {
        let root = std::env::temp_dir().join(format!("lumo-preview-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join("test.pdf"), b"%PDF-test").unwrap();
        let cwd = root.to_str().unwrap();
        assert_eq!(asset(cwd, "test.pdf").unwrap()["bytes"], 9);
        assert!(asset(cwd, "../outside.pdf").is_err());
        let large = std::fs::File::create(root.join("large.pdf")).unwrap();
        large.set_len(51 * 1024 * 1024).unwrap();
        assert!(asset(cwd, "large.pdf").is_err());
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn desktop_asset_preview_can_read_outside_without_widening_workspace_reads() {
        let root=std::env::temp_dir().join(format!("lumo-preview-access-{}",uuid::Uuid::new_v4()));
        std::fs::create_dir_all(root.join("workspace")).unwrap();
        let file=root.join("outside.pdf");std::fs::write(&file,b"%PDF-test").unwrap();
        let cwd=root.join("workspace");let path=file.to_str().unwrap();
        assert!(asset(cwd.to_str().unwrap(),path).is_err());
        assert_eq!(preview_asset(cwd.to_str().unwrap(),path).unwrap()["bytes"],9);
        assert_eq!(preview_asset("",path).unwrap()["bytes"],9);
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn mobile_images_are_bound_to_the_message_and_resize_real_pixels() {
        let root = std::env::temp_dir().join(format!("lumo-mobile-image-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let image = root.join("shot.png");
        image::RgbaImage::from_pixel(960, 600, image::Rgba([42, 56, 78, 255]))
            .save(&image)
            .unwrap();
        let state = root.join("state.json");
        std::fs::write(&state,serde_json::to_vec(&json!({"sessions":[{"id":"chat","messages":[{"id":"one","blocks":[{"id":"tool","type":"tool","text":json!({"type":"imageView","path":image}).to_string()}],"attachments":[{"id":"attachment","path":image,"mime":"image/png"}]},{"id":"two","blocks":[]}]}]})).unwrap()).unwrap();
        let thumb = message_image(&state, "chat", "one", "tool", false, true).unwrap();
        assert_eq!(thumb["width"], 320);
        assert_eq!(thumb["height"], 200);
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(thumb["data"].as_str().unwrap())
            .unwrap();
        assert_eq!(image::load_from_memory(&bytes).unwrap().width(), 320);
        assert_eq!(
            message_image(&state, "chat", "one", "attachment", true, false).unwrap()["width"],
            960
        );
        assert!(message_image(&state, "chat", "two", "tool", false, true).is_err());
        assert!(message_image(&state, "chat", "one", "/etc/passwd", true, true).is_err());
        assert!(message_image(&state, "missing", "one", "tool", false, true).is_err());
        std::fs::remove_dir_all(root).unwrap();
    }
}

/// Preview only images explicitly returned by a tool in the selected chat.
/// This permits temporary screenshot paths outside the workspace without
/// granting the file viewer unrestricted filesystem access.
pub fn tool_image(
    state_file: &std::path::Path,
    session_id: &str,
    path: &str,
) -> Result<Value, String> {
    let snapshot: Value =
        serde_json::from_slice(&std::fs::read(state_file).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?;
    let session = snapshot["sessions"]
        .as_array()
        .and_then(|items| items.iter().find(|s| s["id"] == session_id))
        .ok_or("会话不存在")?;
    let permitted = session["messages"]
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|m| m["blocks"].as_array().into_iter().flatten())
        .any(|block| {
            if block["type"] != "tool" {
                return false;
            }
            let Ok(data) = serde_json::from_str::<Value>(block["text"].as_str().unwrap_or(""))
            else {
                return false;
            };
            let name = data["tool"]
                .as_str()
                .or(data["name"].as_str())
                .or(block["title"].as_str())
                .unwrap_or("");
            (data["type"] == "imageView" || ["view_image", "image_view"].contains(&name))
                && data["path"]
                    .as_str()
                    .or(data["input"]["path"].as_str())
                    .or(data["arguments"]["path"].as_str())
                    == Some(path)
        });
    if !permitted {
        return Err("此图片不属于当前会话的工具产物".into());
    }
    let workspace = snapshot["workspaces"]
        .as_array()
        .and_then(|items| items.iter().find(|w| w["id"] == session["workspaceId"]));
    let cwd = workspace
        .and_then(|w| w["path"].as_str())
        .or(session["directory"].as_str())
        .ok_or("会话目录不存在")?;
    let target = std::path::Path::new(path);
    let target = if target.is_absolute() {
        target.to_path_buf()
    } else {
        std::path::Path::new(cwd).join(target)
    };
    decode_image(&target, None)
}

pub fn message_image(
    state_file: &std::path::Path,
    session_id: &str,
    message_id: &str,
    reference: &str,
    attachment: bool,
    thumbnail: bool,
) -> Result<Value, String> {
    let snapshot: Value =
        serde_json::from_slice(&std::fs::read(state_file).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?;
    let session = snapshot["sessions"]
        .as_array()
        .and_then(|a| a.iter().find(|s| s["id"] == session_id))
        .ok_or("会话不存在")?;
    let message = session["messages"]
        .as_array()
        .and_then(|a| a.iter().find(|m| m["id"] == message_id))
        .ok_or("消息不存在")?;
    let path = if attachment {
        let file = message["attachments"]
            .as_array()
            .and_then(|a| a.iter().find(|f| f["id"] == reference))
            .ok_or("图片附件不存在")?;
        if !file["mime"].as_str().unwrap_or("").starts_with("image/") {
            return Err("此附件不是图片".into());
        }
        file["path"].as_str().ok_or("图片附件不可读")?.to_string()
    } else {
        let block = message["blocks"]
            .as_array()
            .and_then(|a| {
                a.iter()
                    .find(|b| b["id"] == reference && b["type"] == "tool")
            })
            .ok_or("图片执行记录不存在")?;
        let data: Value = serde_json::from_str(block["text"].as_str().unwrap_or(""))
            .map_err(|_| "执行记录不是图片")?;
        let name = data["tool"]
            .as_str()
            .or(data["name"].as_str())
            .or(block["title"].as_str())
            .unwrap_or("");
        if data["type"] != "imageView" && !["view_image", "image_view"].contains(&name) {
            return Err("执行记录不是图片".into());
        }
        data["path"]
            .as_str()
            .or(data["input"]["path"].as_str())
            .or(data["arguments"]["path"].as_str())
            .ok_or("图片路径不存在")?
            .to_string()
    };
    let cwd = snapshot["workspaces"]
        .as_array()
        .and_then(|a| a.iter().find(|w| w["id"] == session["workspaceId"]))
        .and_then(|w| w["path"].as_str())
        .or(session["directory"].as_str())
        .unwrap_or("");
    let target = std::path::Path::new(&path);
    let target = if target.is_absolute() {
        target.to_path_buf()
    } else {
        std::path::Path::new(cwd).join(target)
    };
    decode_image(&target, Some(if thumbnail { 320 } else { 1600 }))
}

fn decode_image(target: &std::path::Path, max_side: Option<u32>) -> Result<Value, String> {
    let metadata = std::fs::metadata(target).map_err(|_| "图片已被移除或暂不可读")?;
    if !metadata.is_file() || metadata.len() > 8 * 1024 * 1024 {
        return Err("请选择不超过 8 MB 的图片".into());
    }
    let bytes = std::fs::read(target).map_err(|e| e.to_string())?;
    let format = image::guess_format(&bytes).map_err(|_| "文件不是可预览的图片")?;
    // Decode within limits, then return PNG so MIME and payload agree.
    let mut reader = image::ImageReader::with_format(std::io::Cursor::new(bytes), format);
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(16384);
    limits.max_image_height = Some(16384);
    limits.max_alloc = Some(160 * 1024 * 1024);
    reader.limits(limits);
    let image = reader.decode().map_err(|_| "图片损坏或尺寸过大")?;
    let image = if let Some(side) =
        max_side.filter(|side| image.width() > *side || image.height() > *side)
    {
        image.thumbnail(side, side)
    } else {
        image
    };
    let (width, height) = (image.width(), image.height());
    let mut output = std::io::Cursor::new(Vec::new());
    image
        .write_to(&mut output, image::ImageFormat::Png)
        .map_err(|e| e.to_string())?;
    if output.get_ref().len() > 16 * 1024 * 1024 {
        return Err("图片解码后过大".into());
    }
    Ok(
        json!({"data":base64::engine::general_purpose::STANDARD.encode(output.into_inner()),"mime":"image/png","width":width,"height":height}),
    )
}

/// Resolve imports by session and id, never by an arbitrary path from the renderer.
pub fn chat_attachment(
    state_file: &std::path::Path,
    session_id: &str,
    attachment_id: &str,
) -> Result<Value, String> {
    let path = chat_attachment_path(state_file, session_id, attachment_id)?;
    asset(path.parent().and_then(|p| p.to_str()).ok_or("附件目录无效")?, path.to_str().ok_or("附件路径无效")?)
}
pub fn chat_attachment_path(
    state_file: &std::path::Path,
    session_id: &str,
    attachment_id: &str,
) -> Result<std::path::PathBuf, String> {
    let snapshot: Value =
        serde_json::from_slice(&std::fs::read(state_file).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?;
    let session = snapshot["sessions"]
        .as_array()
        .and_then(|items| items.iter().find(|s| s["id"] == session_id))
        .ok_or("会话不存在")?;
    let attachment = session["messages"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|message| message["role"] == "user")
        .flat_map(|message| message["attachments"].as_array().into_iter().flatten())
        .find(|item| item["id"] == attachment_id)
        .ok_or("此来源不属于当前会话")?;
    if attachment_id.is_empty()
        || !attachment_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-')
    {
        return Err("来源标识无效".into());
    }
    let root = state_file
        .parent()
        .ok_or("附件目录不存在")?
        .join("attachments")
        .join(attachment_id);
    let path = attachment["path"].as_str().ok_or("来源路径不存在")?;
    // Legacy attachments remain readable even when their original project is offline.
    let allowed = if std::path::Path::new(path).starts_with(&root) {
        root
    } else {
        let scoped = crate::data_paths::attachment_root(state_file, Some(session_id))?.join("attachments").join(attachment_id);
        if !std::path::Path::new(path).starts_with(&scoped) { return Err("来源路径不属于当前会话".into()); }
        scoped
    };
    crate::storage::within(allowed.to_str().ok_or("附件目录无效")?, path)
}

#[cfg(test)]
mod source_tests {
    use super::*;
    #[test]
    fn imported_source_requires_session_membership_and_managed_path() {
        let root = std::env::temp_dir().join(format!("lumo-source-{}", uuid::Uuid::new_v4()));
        let attachment = crate::attachments::save(&root, "notes.md", b"source content").unwrap();
        let file = root.join("workspace.json");
        let mut state = json!({"sessions":[{"id":"owner","messages":[{"role":"user","attachments":[attachment]}]},{"id":"other","messages":[]}]});
        std::fs::write(&file, state.to_string()).unwrap();
        let id = state["sessions"][0]["messages"][0]["attachments"][0]["id"]
            .as_str()
            .unwrap()
            .to_owned();
        assert!(
            chat_attachment(&file, "owner", &id).unwrap()["data"]
                .as_str()
                .unwrap()
                .len()
                > 0
        );
        assert!(chat_attachment(&file, "other", &id).is_err());
        assert!(chat_attachment(&file, "owner", "../outside").is_err());
        // Offline projects must not prevent reading existing global attachments.
        state["workspaces"] = json!([{"id":"project","path":root.join("offline")}]);
        state["sessions"][0]["workspaceId"] = json!("project");
        std::fs::write(&file, state.to_string()).unwrap();
        assert!(chat_attachment(&file, "owner", &id).is_ok());
        // New project attachments are still tied to the saved session membership.
        let project = root.join("project");
        std::fs::create_dir(&project).unwrap();
        state["workspaces"][0]["path"] = json!(project);
        std::fs::write(&file, state.to_string()).unwrap();
        let scoped = crate::data_paths::attachment_root(&file, Some("owner")).unwrap();
        let attachment = crate::attachments::save(&scoped, "brief.md", b"project source").unwrap();
        let scoped_id = attachment.id.clone();
        state["sessions"][0]["messages"][0]["attachments"] = json!([attachment]);
        std::fs::write(&file, state.to_string()).unwrap();
        assert!(chat_attachment(&file, "owner", &scoped_id).is_ok());
        assert!(chat_attachment(&file, "other", &scoped_id).is_err());
        state["sessions"][0]["messages"][0]["attachments"][0]["path"] = json!(file);
        std::fs::write(&file, state.to_string()).unwrap();
        assert!(chat_attachment(&file, "owner", &scoped_id).is_err());
        std::fs::remove_dir_all(root).unwrap();
    }
}
