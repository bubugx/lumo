//! Freefall 4ddb9ab: distinguish real focus from NSWorkspace foreground state.
use core_foundation::{
    base::{CFType, CFTypeRef, TCFType},
    string::{CFString, CFStringRef},
};
#[link(name = "Carbon", kind = "framework")]
unsafe extern "C" {
    fn IsSecureEventInputEnabled() -> u8;
}
#[link(name = "ApplicationServices", kind = "framework")]
unsafe extern "C" {
    fn AXUIElementCreateSystemWide() -> CFTypeRef;
    fn AXUIElementSetMessagingTimeout(element: CFTypeRef, seconds: f32) -> i32;
    fn AXUIElementCopyAttributeValue(
        element: CFTypeRef,
        key: CFStringRef,
        value: *mut CFTypeRef,
    ) -> i32;
    fn AXUIElementGetTypeID() -> usize;
    fn AXUIElementGetPid(element: CFTypeRef, pid: *mut i32) -> i32;
}
enum FocusOwner {
    Confirmed(i32),
    CannotComplete,
    Unknown,
}
fn focus_owner() -> FocusOwner {
    let pointer = unsafe { AXUIElementCreateSystemWide() };
    if pointer.is_null() {
        return FocusOwner::Unknown;
    }
    let system = unsafe { CFType::wrap_under_create_rule(pointer) };
    unsafe { AXUIElementSetMessagingTimeout(pointer, 0.08) };
    let key = CFString::new("AXFocusedApplication");
    let mut pointer = std::ptr::null();
    let status = unsafe {
        AXUIElementCopyAttributeValue(
            system.as_CFTypeRef(),
            key.as_concrete_TypeRef(),
            &mut pointer,
        )
    };
    let value = (!pointer.is_null()).then(|| unsafe { CFType::wrap_under_create_rule(pointer) });
    if status == -25204 {
        return FocusOwner::CannotComplete;
    }
    if status != 0 {
        return FocusOwner::Unknown;
    }
    let Some(value) = value else {
        return FocusOwner::Unknown;
    };
    if value.type_of() != unsafe { AXUIElementGetTypeID() } {
        return FocusOwner::Unknown;
    }
    let mut pid = 0;
    if unsafe { AXUIElementGetPid(value.as_CFTypeRef(), &mut pid) } == 0 && pid > 0 {
        FocusOwner::Confirmed(pid)
    } else {
        FocusOwner::Unknown
    }
}
fn confirm_focus(owner: FocusOwner, front: i32) -> bool {
    front > 0
        && match owner {
            FocusOwner::Confirmed(pid) => pid == front,
            // Preserve Lumo's existing direct-PID scan when this system-wide
            // query is unavailable. That fresh target scan still requires a
            // readable focus, masks passwords, and rejects unknown Secure Input.
            FocusOwner::CannotComplete => true,
            FocusOwner::Unknown => false,
        }
}
pub(crate) fn secure_input() -> bool {
    // Carbon reports the login session's Secure Input state and documents the
    // query as not thread-safe.
    static CHECK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _guard = CHECK.lock().unwrap_or_else(|error| error.into_inner());
    (unsafe { IsSecureEventInputEnabled() }) != 0
}
pub(super) fn check_secure_focus(secure_input: bool, focused_secure: bool) -> Result<(), String> {
    if secure_input && !focused_secure {
        return Err("系统正在接收敏感输入，但焦点无法确认为已遮挡密码框，未返回截图".into());
    }
    Ok(())
}
pub(super) fn check(front: i32) -> Result<(), String> {
    if !confirm_focus(focus_owner(), front) {
        return Err("系统焦点可能属于其他应用浮层，未返回截图；请关闭浮层后重试".into());
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn confirmed_foreign_focus_and_unknown_errors_cannot_borrow_foreground_identity() {
        assert!(confirm_focus(FocusOwner::Confirmed(17), 17));
        assert!(!confirm_focus(FocusOwner::Confirmed(18), 17));
        assert!(!confirm_focus(FocusOwner::Unknown, 17));
        assert!(confirm_focus(FocusOwner::CannotComplete, 17));
        for owner in [
            FocusOwner::Confirmed(0),
            FocusOwner::CannotComplete,
            FocusOwner::Unknown,
        ] {
            assert!(!confirm_focus(owner, 0));
        }
    }
    #[test]
    fn secure_input_requires_a_confirmed_password_focus_but_plain_input_remains_available() {
        assert!(check_secure_focus(false, false).is_ok());
        assert!(check_secure_focus(false, true).is_ok());
        assert!(check_secure_focus(true, true).is_ok());
        assert!(check_secure_focus(true, false).is_err());
    }
}
