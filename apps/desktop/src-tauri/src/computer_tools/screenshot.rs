//! Capture through Lumo's own macOS permission identity.
use base64::Engine;
use block2::RcBlock;
use core_foundation::{
    base::{CFType, CFTypeRef, TCFType},
    data::CFData,
    string::{CFString, CFStringRef},
};
use objc2::{
    msg_send,
    rc::Retained,
    runtime::{AnyClass, AnyObject, Bool},
};
use objc2_foundation::{NSArray, NSError};
use serde_json::{json, Value};
use std::{
    ffi::c_void,
    ptr,
    sync::{Mutex, OnceLock},
    time::Duration,
};
use tokio::sync::oneshot;

#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" {
    fn CGPreflightScreenCaptureAccess() -> bool;
    fn CGRequestScreenCaptureAccess() -> bool;
    fn CGMainDisplayID() -> u32;
    fn CGDisplayCreateImage(display: u32) -> CFTypeRef;
    fn CGDisplayPixelsWide(display: u32) -> usize;
    fn CGDisplayPixelsHigh(display: u32) -> usize;
}

unsafe extern "C" {
    fn dlopen(path: *const std::ffi::c_char, flags: i32) -> *mut c_void;
}

fn screenshot_manager() -> Option<&'static AnyClass> {
    static FRAMEWORK_LOADED: OnceLock<bool> = OnceLock::new();
    // Older supported macOS versions may lack this framework or the class.
    if !*FRAMEWORK_LOADED.get_or_init(|| unsafe {
        !dlopen(
            c"/System/Library/Frameworks/ScreenCaptureKit.framework/ScreenCaptureKit".as_ptr(),
            1,
        )
        .is_null()
    }) {
        return None;
    }
    AnyClass::get(c"SCScreenshotManager")
}

#[link(name = "ImageIO", kind = "framework")]
unsafe extern "C" {
    fn CGImageDestinationCreateWithData(
        data: CFTypeRef,
        kind: CFStringRef,
        count: usize,
        options: CFTypeRef,
    ) -> CFTypeRef;
    fn CGImageDestinationAddImage(destination: CFTypeRef, image: CFTypeRef, options: CFTypeRef);
    fn CGImageDestinationFinalize(destination: CFTypeRef) -> bool;
}

#[link(name = "CoreFoundation", kind = "framework")]
unsafe extern "C" {
    fn CFDataCreateMutable(allocator: CFTypeRef, capacity: isize) -> CFTypeRef;
}

fn capture_error(domain: &str, code: isize, description: &str) -> String {
    if domain == "com.apple.ScreenCaptureKit.SCStreamErrorDomain" && code == -3801 {
        super::permissions::denied("录屏与系统录音")
    } else {
        format!("macOS 截图失败（{domain}，{code}）：{description}")
    }
}

fn native_error(error: *mut NSError) -> Option<String> {
    unsafe { error.as_ref() }.map(|error| {
        capture_error(
            &error.domain().to_string(),
            error.code(),
            &error.localizedDescription().to_string(),
        )
    })
}

fn encode(image: CFTypeRef) -> Result<Vec<u8>, String> {
    if image.is_null() {
        return Err("macOS 未返回主屏幕图像".into());
    }
    unsafe {
        let data = CFDataCreateMutable(ptr::null(), 0);
        if data.is_null() {
            return Err("无法分配截图缓冲区".into());
        }
        let data = CFData::wrap_under_create_rule(data.cast());
        let kind = CFString::new("public.png");
        let destination = CGImageDestinationCreateWithData(
            data.as_CFTypeRef(),
            kind.as_concrete_TypeRef(),
            1,
            ptr::null(),
        );
        if destination.is_null() {
            return Err("无法创建截图编码器".into());
        }
        let destination = CFType::wrap_under_create_rule(destination);
        CGImageDestinationAddImage(destination.as_CFTypeRef(), image, ptr::null());
        if !CGImageDestinationFinalize(destination.as_CFTypeRef()) {
            return Err("无法编码截图".into());
        }
        Ok(data.bytes().to_vec())
    }
}

async fn capture() -> Result<Vec<u8>, String> {
    let display_id = unsafe { CGMainDisplayID() };
    let Some(manager) = screenshot_manager() else {
        return tauri::async_runtime::spawn_blocking(move || unsafe {
            if !CGPreflightScreenCaptureAccess() && !CGRequestScreenCaptureAccess() {
                return Err(super::permissions::denied("录屏与系统录音"));
            }
            let image = CGDisplayCreateImage(display_id);
            if image.is_null() {
                return Err("macOS 未返回主屏幕图像".into());
            }
            let image = CFType::wrap_under_create_rule(image);
            let bytes = encode(image.as_CFTypeRef())?;
            let picture = image::load_from_memory(&bytes)
                .map_err(|_| "无法读取截图")?
                .thumbnail(1600, 1200);
            let mut png = std::io::Cursor::new(Vec::new());
            picture
                .write_to(&mut png, image::ImageFormat::Png)
                .map_err(|_| "无法编码截图")?;
            Ok(png.into_inner())
        })
        .await
        .map_err(|_| "截图处理失败")?;
    };
    capture_with_screen_capture_kit(manager, display_id)?
        .await
        .map_err(|_| "macOS 截图任务中断")?
}

fn capture_with_screen_capture_kit(
    manager: &'static AnyClass,
    display_id: u32,
) -> Result<oneshot::Receiver<Result<Vec<u8>, String>>, String> {
    let shareable = AnyClass::get(c"SCShareableContent").ok_or("屏幕截图接口不可用")?;
    let (sender, receiver) = oneshot::channel();
    let sender = Mutex::new(Some(sender));
    let content = RcBlock::new(move |content: *mut AnyObject, error: *mut NSError| {
        let Some(sender) = sender.lock().ok().and_then(|mut sender| sender.take()) else {
            return;
        };
        let prepare = || -> Result<(Retained<AnyObject>, Retained<AnyObject>), String> {
            if let Some(error) = native_error(error) {
                return Err(error);
            }
            let content = unsafe { content.as_ref() }.ok_or("macOS 无法枚举可录制的屏幕")?;
            let displays: Retained<NSArray<AnyObject>> = unsafe { msg_send![content, displays] };
            let display = displays
                .to_vec()
                .into_iter()
                .find(|display| {
                    let id: u32 = unsafe { msg_send![&**display, displayID] };
                    id == display_id
                })
                .ok_or("找不到可录制的主屏幕")?;
            let filter_class = AnyClass::get(c"SCContentFilter").ok_or("屏幕截图接口不可用")?;
            let config_class =
                AnyClass::get(c"SCStreamConfiguration").ok_or("屏幕截图接口不可用")?;
            let excluded = NSArray::<AnyObject>::new();
            let filter: Retained<AnyObject> = unsafe {
                let allocated: *mut AnyObject = msg_send![filter_class, alloc];
                Retained::from_raw(
                    msg_send![allocated, initWithDisplay: &*display, excludingWindows: &*excluded],
                )
                .ok_or("无法创建主屏幕截图筛选器")?
            };
            let config: Retained<AnyObject> = unsafe { msg_send![config_class, new] };
            let width = unsafe { CGDisplayPixelsWide(display_id) }.max(1);
            let height = unsafe { CGDisplayPixelsHigh(display_id) }.max(1);
            let scale = (1600. / width as f64).min(1200. / height as f64).min(1.);
            unsafe {
                let _: () =
                    msg_send![&*config, setWidth: ((width as f64 * scale).round() as usize).max(1)];
                let _: () = msg_send![&*config, setHeight: ((height as f64 * scale).round() as usize).max(1)];
            }
            Ok((filter, config))
        };
        let (filter, config) = match prepare() {
            Ok(config) => config,
            Err(error) => {
                let _ = sender.send(Err(error));
                return;
            }
        };
        let sender = Mutex::new(Some(sender));
        let screenshot = RcBlock::new(move |image: *const c_void, error: *mut NSError| {
            if let Some(sender) = sender.lock().ok().and_then(|mut sender| sender.take()) {
                let _ = sender.send(match native_error(error) {
                    Some(error) => Err(error),
                    None => encode(image),
                });
            }
        });
        unsafe {
            let _: () = msg_send![manager, captureImageWithFilter: &*filter, configuration: &*config, completionHandler: &*screenshot];
        }
    });
    unsafe {
        let _: () = msg_send![shareable, getShareableContentExcludingDesktopWindows: Bool::NO, onScreenWindowsOnly: Bool::YES, completionHandler: &*content];
    }
    drop(content);
    Ok(receiver)
}

pub(super) async fn screenshot() -> Result<Value, String> {
    // ScreenCaptureKit is authoritative; CoreGraphics preflight can remain stale after authorization.
    let bytes = tokio::time::timeout(Duration::from_secs(30), capture())
        .await
        .map_err(|_| "屏幕截图超时")??;
    Ok(
        json!({"image":{"mimeType":"image/png","data":base64::engine::general_purpose::STANDARD.encode(bytes)},"captured":true}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_real_capture_denial_requests_permission() {
        let domain = "com.apple.ScreenCaptureKit.SCStreamErrorDomain";
        assert!(capture_error(domain, -3801, "denied").contains("系统设置"));
        for (domain, code) in [(domain, -3802), ("OtherDomain", -3801)] {
            let message = capture_error(domain, code, "display disconnected");
            assert!(message.contains("display disconnected"));
            assert!(!message.contains("系统设置"));
        }
    }
}
