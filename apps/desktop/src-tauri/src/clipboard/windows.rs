use std::os::windows::ffi::OsStrExt;
use std::path::Path;
use std::{mem::size_of, ptr, slice};
use windows_sys::Win32::{
    Foundation::{GlobalFree, HGLOBAL},
    Graphics::Gdi::{BITMAPV5HEADER, BI_BITFIELDS, LCS_GM_IMAGES},
    System::{
        DataExchange::{
            CloseClipboard, EmptyClipboard, OpenClipboard, RegisterClipboardFormatW,
            SetClipboardData,
        },
        Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE},
        Ole::{CF_DIBV5, CF_HDROP},
    },
    UI::Shell::DROPFILES,
};

struct ClipboardMemory(HGLOBAL);
impl ClipboardMemory {
    fn new(data: &[u8]) -> Result<Self, String> {
        // The clipboard takes ownership of movable global memory on success.
        let memory = Self(unsafe { GlobalAlloc(GMEM_MOVEABLE, data.len()) });
        if memory.0.is_null() {
            return Err("无法为剪贴板分配内存".into());
        }
        let buffer = unsafe { GlobalLock(memory.0) }.cast::<u8>();
        if buffer.is_null() {
            return Err("无法写入剪贴板缓冲区".into());
        }
        unsafe {
            ptr::copy_nonoverlapping(data.as_ptr(), buffer, data.len());
            GlobalUnlock(memory.0);
        }
        Ok(memory)
    }

    fn publish(self, format: u32) -> Result<(), String> {
        if unsafe { SetClipboardData(format, self.0) }.is_null() {
            return Err("无法写入系统剪贴板".into());
        }
        std::mem::forget(self);
        Ok(())
    }
}
impl Drop for ClipboardMemory {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe { GlobalFree(self.0) };
        }
    }
}

struct OpenedClipboard;
impl Drop for OpenedClipboard {
    fn drop(&mut self) {
        unsafe { CloseClipboard() };
    }
}

fn open_empty(view: &tauri::Webview) -> Result<OpenedClipboard, String> {
    let hwnd = view.window().hwnd().map_err(|error| error.to_string())?;
    if unsafe { OpenClipboard(hwnd.0) } == 0 {
        return Err("系统剪贴板正忙，请重试".into());
    }
    let clipboard = OpenedClipboard;
    if unsafe { EmptyClipboard() } == 0 {
        return Err("无法更新系统剪贴板".into());
    }
    Ok(clipboard)
}

fn file_drop_payload(path: &Path) -> Vec<u8> {
    let header = DROPFILES {
        pFiles: size_of::<DROPFILES>() as u32,
        fWide: 1,
        ..Default::default()
    };
    // DROPFILES is packed and contains only initialized integer fields.
    let mut payload = unsafe {
        slice::from_raw_parts((&header as *const DROPFILES).cast(), size_of::<DROPFILES>())
    }
    .to_vec();
    for unit in path.as_os_str().encode_wide().chain([0, 0]) {
        payload.extend_from_slice(&unit.to_le_bytes());
    }
    payload
}

pub(super) fn copy_file(view: &tauri::Webview, path: &Path) -> Result<(), String> {
    let data = ClipboardMemory::new(&file_drop_payload(path))?;
    let _clipboard = open_empty(view)?;
    data.publish(CF_HDROP.into())
}

pub(super) fn copy_image(view: &tauri::Webview, bytes: Vec<u8>) -> Result<(), String> {
    let image = image::load_from_memory_with_format(&bytes, image::ImageFormat::Png)
        .map_err(|_| "无法读取 PNG 图片")?
        .into_rgba8();
    let header = BITMAPV5HEADER {
        bV5Size: size_of::<BITMAPV5HEADER>() as u32,
        bV5Width: image.width() as i32,
        bV5Height: -(image.height() as i32),
        bV5Planes: 1,
        bV5BitCount: 32,
        bV5Compression: BI_BITFIELDS,
        bV5SizeImage: image.as_raw().len() as u32,
        bV5RedMask: 0x00ff0000,
        bV5GreenMask: 0x0000ff00,
        bV5BlueMask: 0x000000ff,
        bV5AlphaMask: 0xff000000,
        bV5CSType: 0x73524742, // LCS_sRGB
        bV5Intent: LCS_GM_IMAGES as u32,
        ..Default::default()
    };
    // BITMAPV5HEADER has no padding and all of its fields are initialized.
    let header = unsafe {
        slice::from_raw_parts(
            (&header as *const BITMAPV5HEADER).cast(),
            size_of::<BITMAPV5HEADER>(),
        )
    };
    let mut pixels = image.into_raw();
    for pixel in pixels.chunks_exact_mut(4) {
        pixel.swap(0, 2);
    }
    let mut bitmap = Vec::with_capacity(header.len() + pixels.len());
    bitmap.extend_from_slice(header);
    bitmap.extend(pixels);
    let dib = ClipboardMemory::new(&bitmap)?;
    let png_format = unsafe { RegisterClipboardFormatW([80u16, 78, 71, 0].as_ptr()) };
    let png = if png_format != 0 {
        Some(ClipboardMemory::new(&bytes)?)
    } else {
        None
    };
    let _clipboard = open_empty(view)?;
    dib.publish(CF_DIBV5.into())?;
    if let Some(png) = png {
        let _ = png.publish(png_format);
    }
    Ok(())
}
