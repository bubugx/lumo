use block2::RcBlock;
use objc2::{
    rc::Retained,
    runtime::{AnyObject, ProtocolObject},
};
use objc2_app_kit::{NSApplicationDidResignActiveNotification, NSEvent, NSEventMask};
use objc2_foundation::{NSNotification, NSNotificationCenter, NSObjectProtocol};
use std::{cell::RefCell, ptr::NonNull};
use tauri::{AppHandle, Emitter};

pub fn pick_skills() -> Result<Vec<String>, String> {
    use objc2::MainThreadMarker;
    use objc2_app_kit::{NSModalResponseOK, NSOpenPanel};
    use objc2_foundation::{NSArray, NSString};
    let marker = MainThreadMarker::new().ok_or("文件选择器需要在主线程打开")?;
    let panel = NSOpenPanel::openPanel(marker);
    panel.setTitle(Some(&NSString::from_str("导入 Skill")));
    panel.setMessage(Some(&NSString::from_str(
        "选择 Markdown、ZIP / .skill 包或 Skill 文件夹，可多选。",
    )));
    panel.setPrompt(Some(&NSString::from_str("导入")));
    panel.setCanChooseFiles(true);
    panel.setCanChooseDirectories(true);
    panel.setAllowsMultipleSelection(true);
    panel.setResolvesAliases(false);
    panel.setCanCreateDirectories(false);
    let extensions = [
        NSString::from_str("md"),
        NSString::from_str("zip"),
        NSString::from_str("skill"),
    ];
    let types = NSArray::from_slice(&extensions.iter().map(|s| s.as_ref()).collect::<Vec<_>>());
    #[allow(deprecated)]
    panel.setAllowedFileTypes(Some(&types));
    if panel.runModal() != NSModalResponseOK {
        return Ok(vec![]);
    }
    let paths = panel
        .URLs()
        .iter()
        .filter_map(|url| url.path().map(|p| p.to_string()))
        .collect::<Vec<_>>();
    if paths.len() > 30 {
        return Err("一次最多导入 30 个 Skill".into());
    }
    Ok(paths)
}

struct ActivationObserver(Retained<ProtocolObject<dyn NSObjectProtocol>>);

impl Drop for ActivationObserver {
    fn drop(&mut self) {
        // This token was created by this notification center on the main thread.
        unsafe { NSNotificationCenter::defaultCenter().removeObserver((*self.0).as_ref()) };
    }
}

thread_local! {
    static ACTIVATION_OBSERVER: RefCell<Option<ActivationObserver>> = const { RefCell::new(None) };
    static OUTSIDE_CLICK_MONITOR: RefCell<Option<MouseMonitor>> = const { RefCell::new(None) };
}

struct MouseMonitor(Retained<AnyObject>);

impl Drop for MouseMonitor {
    fn drop(&mut self) {
        unsafe { NSEvent::removeMonitor(&self.0) };
    }
}

pub fn watch_pet_overlay(app: AppHandle, open: bool) {
    OUTSIDE_CLICK_MONITOR.with(|monitor| {
        let mut monitor = monitor.borrow_mut();
        if !open {
            *monitor = None;
        } else if monitor.is_none() {
            // A floating window may be clicked while its application remains
            // inactive. Focus notifications alone miss the next outside click.
            // Observe only mouse-down events while an overlay is open; no
            // coordinates, keystrokes or event data are read or retained.
            let callback = RcBlock::new(move |_: NonNull<NSEvent>| {
                let _ = app.emit_to("pet", "pet-dismiss-overlays", ());
            });
            *monitor = NSEvent::addGlobalMonitorForEventsMatchingMask_handler(
                NSEventMask::LeftMouseDown
                    | NSEventMask::RightMouseDown
                    | NSEventMask::OtherMouseDown,
                &callback,
            )
            .map(MouseMonitor);
        }
    });
}

pub fn observe_application_activation(app: AppHandle) {
    let callback = RcBlock::new(move |_: NonNull<NSNotification>| {
        let _ = app.emit_to("pet", "pet-dismiss-overlays", ());
    });
    // AppKit posts this notification when another application becomes active.
    // AppHandle is Send + Sync; the block touches no AppKit or WebView state.
    let token = unsafe {
        NSNotificationCenter::defaultCenter().addObserverForName_object_queue_usingBlock(
            Some(NSApplicationDidResignActiveNotification),
            None,
            None,
            &callback,
        )
    };
    ACTIVATION_OBSERVER.with(|observer| {
        *observer.borrow_mut() = Some(ActivationObserver(token));
    });
}

/// Place standard controls on the same 24 pt center line as the 48 pt web header.
/// Use AppKit coordinate conversion instead of a fixed OS-dependent inset.
pub fn align_titlebar(app: &AppHandle) {
    use objc2_app_kit::{NSWindow, NSWindowButton};
    use tauri::Manager;
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let Some(window) = handle.get_window("main") else {
            return;
        };
        let Ok(pointer) = window.ns_window() else {
            return;
        };
        // This callback runs on AppKit's main thread, and Tauri owns the NSWindow.
        let native = unsafe { &*(pointer as *const NSWindow) };
        let Some(content) = native.contentView() else {
            return;
        };
        let top = content.bounds().size.height;
        for kind in [
            NSWindowButton::CloseButton,
            NSWindowButton::MiniaturizeButton,
            NSWindowButton::ZoomButton,
        ] {
            let Some(button) = native.standardWindowButton(kind) else {
                continue;
            };
            let Some(parent) = (unsafe { button.superview() }) else {
                continue;
            };
            let frame = button.frame();
            let position = parent.convertRect_toView(frame, Some(&content));
            let mut aligned = position;
            aligned.origin.y = if content.isFlipped() {
                24.0 - position.size.height / 2.0
            } else {
                top - 24.0 - position.size.height / 2.0
            };
            let adjusted = content.convertRect_toView(aligned, Some(&parent));
            button.setFrameOrigin(adjusted.origin);
        }
    });
}
