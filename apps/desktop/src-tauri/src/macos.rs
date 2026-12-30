use block2::RcBlock;
use objc2::{
    rc::Retained,
    runtime::{AnyObject, ProtocolObject},
};
use objc2_app_kit::{NSApplicationDidResignActiveNotification, NSApplicationWillTerminateNotification, NSEvent, NSEventMask, NSEventModifierFlags, NSEventType};
use objc2_foundation::{NSNotification, NSNotificationCenter, NSObjectProtocol};
use std::{cell::RefCell, ptr::NonNull};
use tauri::{AppHandle, Emitter};

pub(crate) fn enable_overlay_scrollbars() {
    use objc2_foundation::{NSMutableCopying, NSArgumentDomain, NSString, NSUserDefaults};
    let defaults = NSUserDefaults::standardUserDefaults();
    // AppKit and WKWebView use the app's scroller preference. Keep the override
    // in the process-only argument domain, above the system scroll bar setting.
    unsafe {
        let domain = defaults.volatileDomainForName(NSArgumentDomain).mutableCopy();
        let style = NSString::from_str("WhenScrolling");
        let key = NSString::from_str("AppleShowScrollBars");
        domain.setObject_forKey(&style, ProtocolObject::from_ref(&*key));
        defaults.setVolatileDomain_forName(&domain, NSArgumentDomain);
    }
}

pub fn editor_edit(action: &str) {
    use objc2::{msg_send, runtime::AnyClass, sel, MainThreadMarker};
    use objc2_app_kit::{NSApplication, NSView};
    use objc2_foundation::NSString;
    let Some(marker) = MainThreadMarker::new() else {
        return;
    };
    let application = NSApplication::sharedApplication(marker);
    let Some(window) = application.keyWindow() else {
        return;
    };
    let Some(responder) = window.firstResponder() else {
        return;
    };
    let selector = match action {
        "redo" => sel!(redo:),
        "selectAll" => sel!(selectAll:),
        _ => sel!(undo:),
    };
    let fallback = {
        let responder = responder.clone();
        move || unsafe {
            if window
                .firstResponder()
                .as_deref()
                .is_some_and(|current| std::ptr::eq(current, &*responder))
            {
                let _: bool = msg_send![&*responder, tryToPerform: selector, with: std::ptr::null::<AnyObject>()];
            }
        }
    };
    let mut candidate = responder.downcast::<NSView>().ok();
    let Some(webview_class) = AnyClass::get(c"WKWebView") else {
        fallback();
        return;
    };
    while let Some(view) = candidate {
        if view.isKindOfClass(webview_class) {
            let script = include_str!(concat!(
                env!("OUT_DIR"),
                "/editor_extensions/edit-shortcut.js"
            ))
            .replace("__LUMO_EDIT_ACTION__", &serde_json::json!(action).to_string());
            let callback = RcBlock::new(move |result: *mut AnyObject, error: *mut AnyObject| {
                let handled =
                    error.is_null() && !result.is_null() && unsafe { msg_send![result, boolValue] };
                if !handled {
                    fallback();
                }
            });
            unsafe {
                let _: () = msg_send![&*view, evaluateJavaScript: &*NSString::from_str(&script), completionHandler: &*callback];
            }
            return;
        }
        candidate = unsafe { view.superview() };
    }
    fallback();
}

pub(crate) fn editor_control_paste(event: &NSEvent) -> bool {
    use objc2::{msg_send, sel, MainThreadMarker};
    use objc2_app_kit::{NSApplication, NSView};
    let flags = event.modifierFlags();
    if event.r#type() != NSEventType::KeyDown || event.keyCode() != 9 ||
        !flags.contains(NSEventModifierFlags::Control) ||
        flags.intersects(NSEventModifierFlags::Command | NSEventModifierFlags::Option | NSEventModifierFlags::Shift) {
        return false;
    }
    let Some(marker) = MainThreadMarker::new() else { return false; };
    let application = NSApplication::sharedApplication(marker);
    let Some(window) = application.keyWindow() else { return false; };
    let Some(responder) = window.firstResponder() else { return false; };
    let mut candidate = responder.clone().downcast::<NSView>().ok();
    while let Some(view) = candidate {
        if view.downcast_ref::<crate::editor_extensions::mac_surface::LumoEditorSurface>().is_some() {
            // WebKit clipboard reads lose the user gesture across the extension-host round trip.
            return unsafe { msg_send![&*responder, tryToPerform: sel!(paste:), with: std::ptr::null::<AnyObject>()] };
        }
        candidate = unsafe { view.superview() };
    }
    false
}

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

struct NotificationObserver(Retained<ProtocolObject<dyn NSObjectProtocol>>);

impl Drop for NotificationObserver {
    fn drop(&mut self) {
        // This token was created by this notification center on the main thread.
        unsafe { NSNotificationCenter::defaultCenter().removeObserver((*self.0).as_ref()) };
    }
}

thread_local! {
    static ACTIVATION_OBSERVER: RefCell<Option<NotificationObserver>> = const { RefCell::new(None) };
    static TERMINATION_OBSERVER: RefCell<Option<NotificationObserver>> = const { RefCell::new(None) };
    static OUTSIDE_CLICK_MONITOR: RefCell<Option<MouseMonitor>> = const { RefCell::new(None) };
    static SEARCH_MONITOR: RefCell<Option<MouseMonitor>> = const { RefCell::new(None) };
    static SHIFT_TAPS: RefCell<ShiftTaps> = RefCell::new(ShiftTaps::default());
}

#[derive(Default)]
struct ShiftTaps { pressed: Option<f64>, previous: Option<f64> }
impl ShiftTaps {
    fn reset(&mut self) { *self = Self::default(); }
    fn shift(&mut self, down: bool, now: f64) -> bool {
        if down {
            if self.pressed.is_some() { self.reset(); }
            else { self.pressed = Some(now); }
            return false;
        }
        if self.pressed.take().is_none_or(|start| now - start > 0.3) { self.reset(); return false; }
        if self.previous.is_some_and(|previous| now - previous <= 0.4) { self.reset(); true }
        else { self.previous = Some(now); false }
    }
}

fn shortcut_binding(event: &NSEvent) -> Option<String> {
    let flags = event.modifierFlags();
    if !flags.intersects(NSEventModifierFlags::Command | NSEventModifierFlags::Control) {
        return None;
    }
    // Use hardware key codes, like KeyboardEvent.code, so Shift and Option do
    // not change the recorded key and the monitor never reads typed text.
    let key = match event.keyCode() {
        0 => "A",
        1 => "S",
        2 => "D",
        3 => "F",
        4 => "H",
        5 => "G",
        6 => "Z",
        7 => "X",
        8 => "C",
        9 => "V",
        11 => "B",
        12 => "Q",
        13 => "W",
        14 => "E",
        15 => "R",
        16 => "Y",
        17 => "T",
        18 => "1",
        19 => "2",
        20 => "3",
        21 => "4",
        22 => "6",
        23 => "5",
        24 => "Equal",
        25 => "9",
        26 => "7",
        27 => "Minus",
        28 => "8",
        29 => "0",
        30 => "BracketRight",
        31 => "O",
        32 => "U",
        33 => "BracketLeft",
        34 => "I",
        35 => "P",
        37 => "L",
        38 => "J",
        39 => "Quote",
        40 => "K",
        41 => "Semicolon",
        42 => "Backslash",
        43 => "Comma",
        44 => "Slash",
        45 => "N",
        46 => "M",
        47 => "Period",
        49 => "Space",
        50 => "Backquote",
        96 => "F5",
        97 => "F6",
        98 => "F7",
        99 => "F3",
        100 => "F8",
        101 => "F9",
        103 => "F11",
        109 => "F10",
        111 => "F12",
        118 => "F4",
        120 => "F2",
        122 => "F1",
        123 => "ArrowLeft",
        124 => "ArrowRight",
        125 => "ArrowDown",
        126 => "ArrowUp",
        _ => return None,
    };
    let mut binding = String::new();
    for (flag, label) in [
        (NSEventModifierFlags::Command, "Cmd+"),
        (NSEventModifierFlags::Control, "Ctrl+"),
        (NSEventModifierFlags::Option, "Alt+"),
        (NSEventModifierFlags::Shift, "Shift+"),
    ] {
        if flags.contains(flag) {
            binding.push_str(label);
        }
    }
    binding.push_str(key);
    Some(binding)
}

/// App-local events cover native plugin and browser views too.
pub fn install_search_shortcut(app: AppHandle) {
    use tauri::Manager;
    let Some(window) = app.get_window("main") else {
        return;
    };
    let Ok(pointer) = window.ns_window() else {
        return;
    };
    let number = unsafe { (&*(pointer as *const objc2_app_kit::NSWindow)).windowNumber() };
    let callback = RcBlock::new(move |event: NonNull<NSEvent>| {
        let event_ref = unsafe { event.as_ref() };
        let flags = event_ref.modifierFlags();
        let menu = app.state::<crate::menu::ShortcutMenu>();
        let recording = menu.recording.load(std::sync::atomic::Ordering::Relaxed);
        let key_down =
            event_ref.windowNumber() == number && event_ref.r#type() == NSEventType::KeyDown;
        let binding = key_down
            .then(|| shortcut_binding(event_ref))
            .flatten();
        if let Some((binding, action)) = binding.as_deref().and_then(|binding| {
            if recording { Some((binding, None)) }
            else { menu.window_shortcut(binding).map(|action| (binding, Some(action))) }
        }) {
            SHIFT_TAPS.with(|state| state.borrow_mut().reset());
            if !event_ref.isARepeat() {
                if let Some(action) = action {
                    if let Some(main) = app.get_webview("main") {
                        let _ = main.set_focus();
                    }
                    let _ = app.emit_to("main", "app-menu", action);
                } else {
                    let _ = app.emit_to("main", "app-shortcut-recorded", binding);
                }
            }
            return std::ptr::null_mut();
        }
        if editor_control_paste(event_ref) {
            return std::ptr::null_mut();
        }
        let open = SHIFT_TAPS.with(|state| {
            let mut state = state.borrow_mut();
            if recording
                || event_ref.windowNumber() != number
                || event_ref.r#type() != NSEventType::FlagsChanged
                || !matches!(event_ref.keyCode(), 56 | 60)
                || flags.intersects(
                    NSEventModifierFlags::Command
                        | NSEventModifierFlags::Control
                        | NSEventModifierFlags::Option
                        | NSEventModifierFlags::Function,
                )
            {
                state.reset();
                return false;
            }
            state.shift(
                flags.contains(NSEventModifierFlags::Shift),
                event_ref.timestamp(),
            )
        });
        if open {
            if let Some(main) = app.get_webview("main") {
                let _ = main.set_focus();
            }
            let _ = app.emit_to("main", "app-menu", "search-gesture");
        }
        event.as_ptr()
    });
    let token = unsafe {
        NSEvent::addLocalMonitorForEventsMatchingMask_handler(
            NSEventMask::FlagsChanged
                | NSEventMask::KeyDown
                | NSEventMask::LeftMouseDown
                | NSEventMask::RightMouseDown
                | NSEventMask::OtherMouseDown,
            &callback,
        )
    };
    SEARCH_MONITOR.with(|monitor| *monitor.borrow_mut() = token.map(MouseMonitor));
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
        SHIFT_TAPS.with(|state| state.borrow_mut().reset());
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
        *observer.borrow_mut() = Some(NotificationObserver(token));
    });
}

pub fn observe_application_termination(diagnostics: crate::diagnostics::Diagnostics) {
    // AppKit can quit directly without Tauri's ExitRequested event.
    let callback = RcBlock::new(move |_: NonNull<NSNotification>| {
        diagnostics.phase("native_app_will_terminate", std::time::Instant::now());
    });
    let token = unsafe {
        NSNotificationCenter::defaultCenter().addObserverForName_object_queue_usingBlock(
            Some(NSApplicationWillTerminateNotification),
            None,
            None,
            &callback,
        )
    };
    TERMINATION_OBSERVER.with(|observer| {
        *observer.borrow_mut() = Some(NotificationObserver(token));
    });
}

#[cfg(test)]
mod search_tests {
    use super::ShiftTaps;
    #[test]
    fn only_two_clean_quick_shift_taps_open_search() {
        let mut taps = ShiftTaps::default();
        assert!(!taps.shift(true, 1.)); assert!(!taps.shift(false, 1.05));
        assert!(!taps.shift(true, 1.2)); assert!(taps.shift(false, 1.25));
        assert!(!taps.shift(false, 1.3));
        taps.shift(true, 2.); taps.shift(false, 2.05); taps.reset();
        taps.shift(true, 2.2); assert!(!taps.shift(false, 2.25));
        taps.shift(true, 3.); assert!(!taps.shift(false, 3.5));
        taps.shift(true, 3.6); assert!(!taps.shift(false, 3.65));
    }
}

/// Place standard controls on the same 24 pt center line as the 48 pt web header.
/// Use AppKit coordinate conversion instead of a fixed OS-dependent inset.
pub fn align_titlebar(app: &AppHandle) {
    use objc2_app_kit::{NSWindow, NSWindowButton, NSWindowStyleMask};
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
        if native.styleMask().contains(NSWindowStyleMask::FullScreen) {
            return;
        }
        let Some(content) = native.contentView() else {
            return;
        };
        let Some(close) = native.standardWindowButton(NSWindowButton::CloseButton) else {
            return;
        };
        let Some(parent) = (unsafe { close.superview() }) else {
            return;
        };
        let Some(container) = (unsafe { parent.superview() }) else {
            return;
        };
        // Own the container too: a configured Tauri inset would move it again on redraw.
        let mut titlebar = container.frame();
        titlebar.size.height = 48.0;
        titlebar.origin.y = native.frame().size.height - titlebar.size.height;
        container.setFrame(titlebar);
        let spacing = native.standardWindowButton(NSWindowButton::MiniaturizeButton)
            .map(|button| button.frame().origin.x - close.frame().origin.x)
            .unwrap_or(20.0);
        let top = content.bounds().size.height;
        for (index, kind) in [
            NSWindowButton::CloseButton,
            NSWindowButton::MiniaturizeButton,
            NSWindowButton::ZoomButton,
        ].into_iter().enumerate() {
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
            let mut adjusted = content.convertRect_toView(aligned, Some(&parent));
            adjusted.origin.x = 12.0 + index as f64 * spacing;
            button.setFrameOrigin(adjusted.origin);
        }
    });
}
