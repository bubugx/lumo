//! Clipboard actions for items explicitly copied from the main desktop window.
use base64::Engine;
use std::path::{Path, PathBuf};

#[cfg(windows)]
mod windows;

fn local_item(cwd: Option<&str>, path: &str) -> Result<PathBuf, String> {
    let path = crate::file_access::preview_path(cwd.unwrap_or_default(), path)?;
    let path = dunce::canonicalize(path).map_err(|_| "文件或目录已不存在")?;
    if !path.is_file() && !path.is_dir() {
        return Err("请选择本地文件或目录".into());
    }
    Ok(path)
}

fn decode_png(data: String) -> Result<Vec<u8>, String> {
    use image::ImageDecoder;

    if data.len() > 96 * 1024 * 1024 {
        return Err("图片副本过大".into());
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data)
        .map_err(|_| "图片内容无效")?;
    let decoder = image::codecs::png::PngDecoder::new(std::io::Cursor::new(&bytes))
        .map_err(|_| "图片副本必须为有效 PNG")?;
    let (width, height) = decoder.dimensions();
    if u64::from(width) * u64::from(height) > 32 * 1024 * 1024 {
        return Err("图片副本过大".into());
    }
    Ok(bytes)
}

#[tauri::command]
pub async fn copy_local_file_to_clipboard(
    view: tauri::Webview,
    path: String,
    cwd: Option<String>,
) -> Result<(), String> {
    if view.label() != "main" {
        return Err("只有客户端可以复制本地文件".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let file = local_item(cwd.as_deref(), &path)?;
        publish_file(&view, &file)
    })
    .await
    .map_err(|error| error.to_string())?
}

pub(crate) fn publish_file(view: &tauri::Webview, path: &Path) -> Result<(), String> {
    if !path.is_file() && !path.is_dir() {
        return Err("文件或目录已不存在".into());
    }
    copy_file(view, path)
}

#[tauri::command]
pub async fn copy_chat_attachment_to_clipboard(
    view: tauri::Webview,
    state: tauri::State<'_, crate::Hub>,
    session_id: String,
    attachment_id: String,
) -> Result<(), String> {
    if view.label() != "main" {
        return Err("只有客户端可以复制附件".into());
    }
    let snapshot = state.file.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let path =
            crate::file_preview::chat_attachment_path(&snapshot, &session_id, &attachment_id)?;
        let path = dunce::canonicalize(path).map_err(|_| "附件已不存在")?;
        publish_file(&view, &path)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn copy_image_to_clipboard(view: tauri::Webview, data: String) -> Result<(), String> {
    if view.label() != "main" {
        return Err("只有客户端可以复制图片".into());
    }
    tauri::async_runtime::spawn_blocking(move || copy_image(&view, decode_png(data)?))
        .await
        .map_err(|error| error.to_string())?
}

#[cfg(target_os = "macos")]
fn copy_file(_: &tauri::Webview, path: &Path) -> Result<(), String> {
    macos_write_file(&objc2_app_kit::NSPasteboard::generalPasteboard(), path)
}

#[cfg(target_os = "macos")]
fn macos_write_file(pasteboard: &objc2_app_kit::NSPasteboard, path: &Path) -> Result<(), String> {
    use objc2::runtime::ProtocolObject;
    use objc2_foundation::{NSArray, NSString, NSURL};

    let path_text = path.to_str().ok_or("文件路径包含无法表示的字符")?;
    let url = NSURL::fileURLWithPath_isDirectory(&NSString::from_str(path_text), path.is_dir());
    let items = NSArray::from_slice(&[ProtocolObject::from_ref(&*url)]);
    pasteboard.clearContents();
    pasteboard
        .writeObjects(&items)
        .then_some(())
        .ok_or_else(|| "无法把文件写入系统剪贴板".into())
}

#[cfg(target_os = "macos")]
fn copy_image(_: &tauri::Webview, bytes: Vec<u8>) -> Result<(), String> {
    macos_write_image(&objc2_app_kit::NSPasteboard::generalPasteboard(), bytes)
}

#[cfg(target_os = "macos")]
fn macos_write_image(
    pasteboard: &objc2_app_kit::NSPasteboard,
    bytes: Vec<u8>,
) -> Result<(), String> {
    use objc2::AnyThread;
    use objc2_app_kit::{NSBitmapImageRep, NSPasteboardTypePNG, NSPasteboardTypeTIFF};
    use objc2_foundation::NSData;

    let png = NSData::from_vec(bytes);
    let bitmap = NSBitmapImageRep::initWithData(NSBitmapImageRep::alloc(), &png)
        .ok_or("无法读取 PNG 图片")?;
    let tiff = bitmap.TIFFRepresentation();
    pasteboard.clearContents();
    // The framework defines these immutable type strings.
    if !pasteboard.setData_forType(Some(&png), unsafe { NSPasteboardTypePNG }) {
        return Err("无法把图片写入系统剪贴板".into());
    }
    if let Some(tiff) = tiff {
        pasteboard.setData_forType(Some(&tiff), unsafe { NSPasteboardTypeTIFF });
    }
    Ok(())
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;
    use objc2_app_kit::{
        NSPasteboard, NSPasteboardTypeFileURL, NSPasteboardTypePNG, NSPasteboardTypeString,
        NSPasteboardTypeTIFF,
    };
    use objc2_foundation::{NSString, NSURL};

    #[test]
    fn macos_clipboard_copies_file_urls_and_image_pixels_on_an_isolated_pasteboard() {
        let pasteboard = NSPasteboard::pasteboardWithUniqueName();
        let root = std::env::temp_dir();
        let file = root.join(format!("lumo clipboard 原件 {}.txt", uuid::Uuid::new_v4()));
        std::fs::write(&file, b"original attachment").unwrap();
        let file = local_item(root.to_str(), file.file_name().unwrap().to_str().unwrap()).unwrap();
        macos_write_file(&pasteboard, &file).unwrap();

        let url =
            NSURL::fileURLWithPath_isDirectory(&NSString::from_str(file.to_str().unwrap()), false);
        assert_eq!(
            pasteboard.stringForType(unsafe { NSPasteboardTypeFileURL }),
            url.absoluteString(),
        );
        assert!(pasteboard
            .stringForType(unsafe { NSPasteboardTypeString })
            .is_none());
        std::fs::remove_file(&file).unwrap();

        let mut bytes = std::io::Cursor::new(Vec::new());
        image::RgbaImage::from_pixel(2, 2, image::Rgba([1, 2, 3, 4]))
            .write_to(&mut bytes, image::ImageFormat::Png)
            .unwrap();
        let bytes = bytes.into_inner();
        macos_write_image(&pasteboard, bytes.clone()).unwrap();
        assert_eq!(
            pasteboard
                .dataForType(unsafe { NSPasteboardTypePNG })
                .unwrap()
                .to_vec(),
            bytes
        );
        assert!(pasteboard
            .dataForType(unsafe { NSPasteboardTypeTIFF })
            .is_some());
        assert!(pasteboard
            .stringForType(unsafe { NSPasteboardTypeFileURL })
            .is_none());
        pasteboard.clearContents();
    }
}

#[cfg(windows)]
use windows::{copy_file, copy_image};

#[cfg(not(any(target_os = "macos", windows)))]
fn copy_file(_: &tauri::Webview, _: &Path) -> Result<(), String> {
    Err("此系统暂不支持复制文件到系统剪贴板".into())
}

#[cfg(not(any(target_os = "macos", windows)))]
fn copy_image(_: &tauri::Webview, _: Vec<u8>) -> Result<(), String> {
    Err("此系统暂不支持通过 Lumo 写入系统图片剪贴板".into())
}
