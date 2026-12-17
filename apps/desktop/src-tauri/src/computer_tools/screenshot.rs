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
    fn CGDisplayBounds(display: u32) -> Rect;
    fn CGImageGetWidth(image: CFTypeRef) -> usize;
    fn CGImageGetHeight(image: CFTypeRef) -> usize;
    fn CGColorSpaceCreateDeviceRGB() -> *mut c_void;
    fn CGColorSpaceRelease(space: *mut c_void);
    fn CGBitmapContextCreate(
        data: *mut c_void,
        width: usize,
        height: usize,
        bits: usize,
        row_bytes: usize,
        space: *mut c_void,
        info: u32,
    ) -> *mut c_void;
    fn CGContextRelease(context: *mut c_void);
    fn CGContextDrawImage(context: *mut c_void, rect: Rect, image: CFTypeRef);
    fn CGContextSetRGBFillColor(context: *mut c_void, r: f64, g: f64, b: f64, a: f64);
    fn CGContextFillRect(context: *mut c_void, rect: Rect);
    fn CGBitmapContextCreateImage(context: *mut c_void) -> CFTypeRef;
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

#[repr(C)]
#[derive(Clone, Copy, Debug, PartialEq)]
struct Rect {
    origin: [f64; 2],
    size: [f64; 2],
}
impl Rect {
    fn new(x: f64, y: f64, width: f64, height: f64) -> Self {
        Self {
            origin: [x, y],
            size: [width, height],
        }
    }
}
struct Bitmap(*mut c_void);
impl Drop for Bitmap {
    fn drop(&mut self) {
        unsafe { CGContextRelease(self.0) }
    }
}
fn bitmap(width: usize, height: usize) -> Result<Bitmap, String> {
    unsafe {
        let space = CGColorSpaceCreateDeviceRGB();
        if space.is_null() {
            return Err("无法创建截图颜色空间".into());
        }
        // Explicit RGBA byte order; opaque mask pixels are independent of source alpha.
        let pointer =
            CGBitmapContextCreate(ptr::null_mut(), width, height, 8, 0, space, (4 << 12) | 1);
        CGColorSpaceRelease(space);
        if pointer.is_null() {
            return Err("无法分配密码遮挡缓冲区".into());
        }
        Ok(Bitmap(pointer))
    }
}
fn pixel_mask(
    region: super::secure::Region,
    display: Rect,
    width: usize,
    height: usize,
) -> Option<Rect> {
    if !region.valid()
        || display
            .origin
            .iter()
            .chain(&display.size)
            .any(|v| !v.is_finite())
        || display.size.iter().any(|v| *v <= 0.)
        || width == 0
        || height == 0
    {
        return None;
    }
    let [x, y, w, h] = region.0;
    let sx = width as f64 / display.size[0];
    let sy = height as f64 / display.size[1];
    let left = (((x - display.origin[0]) * sx).floor() - 2.).clamp(0., width as f64);
    let right = (((x + w - display.origin[0]) * sx).ceil() + 2.).clamp(0., width as f64);
    let top = (((y - display.origin[1]) * sy).floor() - 2.).clamp(0., height as f64);
    let bottom = (((y + h - display.origin[1]) * sy).ceil() + 2.).clamp(0., height as f64);
    (right > left && bottom > top)
        .then(|| Rect::new(left, height as f64 - bottom, right - left, bottom - top))
}
struct Captured {
    png: Vec<u8>,
    masked: usize,
    limited: bool,
    focused_secure: bool,
}
fn masked_encode(
    app: &tauri::AppHandle,
    image: CFTypeRef,
    display_id: u32,
    frontmost_pid: i32,
) -> Result<Captured, String> {
    if image.is_null() {
        return Err("macOS 未返回主屏幕图像".into());
    }
    // Inspect fresh focus before encoding any pixels. Unknown focus yields no image.
    let scan = super::secure::regions(app, frontmost_pid)?;
    let width = unsafe { CGImageGetWidth(image) };
    let height = unsafe { CGImageGetHeight(image) };
    let display = unsafe { CGDisplayBounds(display_id) };
    let masks = scan
        .regions
        .into_iter()
        .filter_map(|region| pixel_mask(region, display, width, height))
        .collect::<Vec<_>>();
    if masks.is_empty() {
        return Ok(Captured {
            png: encode(image)?,
            masked: 0,
            limited: scan.limited,
            focused_secure: scan.focused_secure,
        });
    }
    let context = bitmap(width, height)?;
    unsafe {
        CGContextDrawImage(
            context.0,
            Rect::new(0., 0., width as f64, height as f64),
            image,
        );
        CGContextSetRGBFillColor(context.0, 0., 0., 0., 1.);
        for mask in &masks {
            CGContextFillRect(context.0, *mask);
        }
        let output = CGBitmapContextCreateImage(context.0);
        if output.is_null() {
            return Err("无法生成已遮挡截图".into());
        }
        let output = CFType::wrap_under_create_rule(output);
        Ok(Captured {
            png: encode(output.as_CFTypeRef())?,
            masked: masks.len(),
            limited: scan.limited,
            focused_secure: scan.focused_secure,
        })
    }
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

async fn capture(app: tauri::AppHandle, frontmost_pid: i32) -> Result<Captured, String> {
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
            let mut captured =
                masked_encode(&app, image.as_CFTypeRef(), display_id, frontmost_pid)?;
            let picture = image::load_from_memory(&captured.png)
                .map_err(|_| "无法读取截图")?
                .thumbnail(1600, 1200);
            let mut png = std::io::Cursor::new(Vec::new());
            picture
                .write_to(&mut png, image::ImageFormat::Png)
                .map_err(|_| "无法编码截图")?;
            captured.png = png.into_inner();
            Ok(captured)
        })
        .await
        .map_err(|_| "截图处理失败")?;
    };
    capture_with_screen_capture_kit(app, manager, display_id, frontmost_pid)?
        .await
        .map_err(|_| "macOS 截图任务中断")?
}

fn capture_with_screen_capture_kit(
    app: tauri::AppHandle,
    manager: &'static AnyClass,
    display_id: u32,
    frontmost_pid: i32,
) -> Result<oneshot::Receiver<Result<Captured, String>>, String> {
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
        let app = app.clone();
        let screenshot = RcBlock::new(move |image: *const c_void, error: *mut NSError| {
            if let Some(sender) = sender.lock().ok().and_then(|mut sender| sender.take()) {
                let _ = sender.send(match native_error(error) {
                    Some(error) => Err(error),
                    None => masked_encode(&app, image, display_id, frontmost_pid),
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

async fn frontmost_pid(app: &tauri::AppHandle) -> Result<i32, String> {
    let (sender, receiver) = oneshot::channel();
    app.run_on_main_thread(move || {
        let result = super::skydive::workspace(&json!({"action":"frontmost"}))
            .and_then(|value| {
                value["frontmostPid"]
                    .as_i64()
                    .and_then(|pid| i32::try_from(pid).ok())
                    .filter(|pid| *pid > 0)
                    .ok_or_else(|| "无法确认截图焦点所属应用，未返回截图".into())
            })
            .and_then(|pid| {
                super::capture_scope::check(pid)?;
                Ok(pid)
            });
        let _ = sender.send(result);
    })
    .map_err(|_| "无法确认截图焦点所属应用，未返回截图")?;
    tokio::time::timeout(Duration::from_secs(1), receiver)
        .await
        .map_err(|_| "截图焦点检查超时")?
        .map_err(|_| "截图焦点检查中断")?
}
fn confirm_owner(before: i32, after: i32) -> Result<(), String> {
    if before <= 0 || before != after {
        return Err("截图过程中前台焦点已变化，未返回截图".into());
    }
    Ok(())
}
pub(super) async fn screenshot(app: &tauri::AppHandle) -> Result<Value, String> {
    let before = frontmost_pid(app).await?;
    // ScreenCaptureKit is authoritative; CoreGraphics preflight can remain stale after authorization.
    let captured = tokio::time::timeout(Duration::from_secs(30), capture(app.clone(), before))
        .await
        .map_err(|_| "屏幕截图超时")??;
    confirm_owner(before, frontmost_pid(app).await?)?;
    super::capture_scope::check_secure_focus(
        super::capture_scope::secure_input(),
        captured.focused_secure,
    )?;
    Ok(
        json!({"image":{"mimeType":"image/png","data":base64::engine::general_purpose::STANDARD.encode(captured.png)},"captured":true,"maskedSecureFields":captured.masked,"secureScanLimited":captured.limited}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn capture_requires_the_same_live_frontmost_owner() {
        assert!(confirm_owner(17, 17).is_ok());
        for (before, after) in [(17, 18), (17, 0), (0, 0), (-1, -1)] {
            assert!(confirm_owner(before, after).is_err());
        }
    }

    #[test]
    fn masks_scale_round_outwards_clip_and_flip_the_global_origin() {
        use super::super::secure::Region;
        let display = Rect::new(-100., 50., 100., 100.);
        assert_eq!(
            pixel_mask(Region([-89.9, 60.1, 9.8, 9.8]), display, 200, 200),
            Some(Rect::new(18., 158., 24., 24.))
        );
        assert_eq!(
            pixel_mask(Region([-110., 40., 20., 20.]), display, 200, 200),
            Some(Rect::new(0., 178., 22., 22.))
        );
        assert_eq!(
            pixel_mask(Region([10., 60., 10., 10.]), display, 200, 200),
            None
        );
        for frame in [
            [0., 0., 0., 1.],
            [f64::NAN, 0., 1., 1.],
            [0., 0., 1., f64::INFINITY],
        ] {
            assert_eq!(pixel_mask(Region(frame), display, 200, 200), None);
        }
        assert_eq!(
            pixel_mask(Region([0., 0., 1., 1.]), Rect::new(0., 0., 0., 1.), 20, 20),
            None
        );
    }
    #[test]
    fn native_bitmap_masks_are_black_and_surrounding_pixels_are_preserved() {
        let context = bitmap(20, 20).unwrap();
        unsafe {
            CGContextSetRGBFillColor(context.0, 1., 1., 1., 1.);
            CGContextFillRect(context.0, Rect::new(0., 0., 20., 20.));
            CGContextSetRGBFillColor(context.0, 0., 0., 0., 1.);
            CGContextFillRect(context.0, Rect::new(4., 7., 8., 5.));
            let image = CFType::wrap_under_create_rule(CGBitmapContextCreateImage(context.0));
            let png = encode(image.as_CFTypeRef()).unwrap();
            let picture = image::load_from_memory(&png).unwrap().to_rgba8();
            for y in 0..20 {
                for x in 0..20 {
                    let black = (4..12).contains(&x) && (8..13).contains(&y);
                    assert_eq!(
                        picture.get_pixel(x, y).0,
                        if black {
                            [0, 0, 0, 255]
                        } else {
                            [255, 255, 255, 255]
                        }
                    );
                }
            }
        }
    }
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
