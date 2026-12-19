//! Password geometry only, adapted from Freefall 4ddb9ab SecureFieldMask.
//! A focused field that cannot be classified prevents returning an image.
use core_foundation::{
    array::CFArray,
    base::{CFType, CFTypeRef, TCFType},
    string::{CFString, CFStringRef},
};
use std::{
    collections::HashSet,
    ptr,
    time::{Duration, Instant},
};

#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct Region(pub [f64; 4]);
impl Region {
    pub(super) fn valid(self) -> bool {
        self.0.iter().all(|v| v.is_finite()) && self.0[2] > 0.0 && self.0[3] > 0.0
    }
}
#[derive(PartialEq)]
pub(super) struct Scan {
    pub regions: Vec<Region>,
    pub limited: bool,
    pub focused_secure: bool,
}

#[derive(Clone)]
pub(super) enum Scope {
    Foreground,
    Windows(Vec<Region>),
}
#[derive(Clone, Debug)]
enum Read<T> {
    Value(T),
    Absent,
    Failed(i32),
}
const UNKNOWN: &str =
    "无法确认当前焦点是否为密码控件，未返回截图；可先用 computer_snapshot 读取界面";
const NO_BOUNDS: &str = "当前密码控件的位置无法确认，未返回截图";
fn required_focus<T>(value: Read<T>) -> Result<T, String> {
    match value {
        Read::Value(app) => Ok(app),
        // A missing application or focus is unknown, not a clean screen.
        Read::Absent | Read::Failed(_) => Err(UNKNOWN.into()),
    }
}
fn require_exposed_container(role: Option<&str>, children: usize) -> Result<(), String> {
    if matches!(role, Some("AXWindow" | "AXWebArea")) && children == 0 {
        return Err("窗口或网页内容暂不可核验，未返回截图".into());
    }
    Ok(())
}
#[link(name = "ApplicationServices", kind = "framework")]
unsafe extern "C" {
    fn AXIsProcessTrusted() -> bool;
    fn AXUIElementCreateApplication(pid: i32) -> CFTypeRef;
    fn AXUIElementGetTypeID() -> usize;
    fn CFGetTypeID(value: CFTypeRef) -> usize;
    fn AXUIElementCopyAttributeValue(
        element: CFTypeRef,
        attribute: CFStringRef,
        value: *mut CFTypeRef,
    ) -> i32;
    fn AXUIElementSetMessagingTimeout(element: CFTypeRef, seconds: f32) -> i32;
    fn AXValueGetTypeID() -> usize;
    fn AXValueGetType(value: CFTypeRef) -> u32;
    fn AXValueGetValue(value: CFTypeRef, kind: u32, output: *mut std::ffi::c_void) -> u8;
    fn AXTextMarkerRangeGetTypeID() -> usize;
    fn AXTextMarkerRangeCopyStartMarker(range: CFTypeRef) -> CFTypeRef;
    fn AXUIElementCopyParameterizedAttributeValue(
        element: CFTypeRef,
        key: CFStringRef,
        parameter: CFTypeRef,
        value: *mut CFTypeRef,
    ) -> i32;
    fn AXUIElementGetAttributeValueCount(
        element: CFTypeRef,
        key: CFStringRef,
        count: *mut isize,
    ) -> i32;
    fn AXUIElementGetPid(element: CFTypeRef, pid: *mut i32) -> i32;
}
fn read(element: &CFType, key: &str) -> Read<CFType> {
    let key = CFString::new(key);
    let mut pointer = ptr::null();
    let status = unsafe {
        AXUIElementCopyAttributeValue(
            element.as_CFTypeRef(),
            key.as_concrete_TypeRef(),
            &mut pointer,
        )
    };
    if status == 0 && !pointer.is_null() {
        return Read::Value(unsafe { CFType::wrap_under_create_rule(pointer) });
    }
    if !pointer.is_null() {
        drop(unsafe { CFType::wrap_under_create_rule(pointer) });
    }
    if [-25205, -25212].contains(&status) {
        Read::Absent
    } else {
        Read::Failed(status)
    }
}
fn element(value: Read<CFType>) -> Read<CFType> {
    match value {
        Read::Value(v) if unsafe { CFGetTypeID(v.as_CFTypeRef()) == AXUIElementGetTypeID() } => {
            unsafe {
                AXUIElementSetMessagingTimeout(v.as_CFTypeRef(), 0.08);
            };
            Read::Value(v)
        }
        Read::Value(_) => Read::Failed(-25201),
        other => other,
    }
}
fn text(value: Read<CFType>) -> Read<String> {
    match value {
        Read::Value(v) => v
            .downcast::<CFString>()
            .map(|v| Read::Value(v.to_string()))
            .unwrap_or(Read::Failed(-25201)),
        Read::Absent => Read::Absent,
        Read::Failed(e) => Read::Failed(e),
    }
}
fn pair(value: Read<CFType>, kind: u32) -> Option<[f64; 2]> {
    let Read::Value(value) = value else {
        return None;
    };
    let pointer = value.as_CFTypeRef();
    if unsafe { CFGetTypeID(pointer) != AXValueGetTypeID() || AXValueGetType(pointer) != kind } {
        return None;
    }
    let mut out = [0.0; 2];
    if unsafe { AXValueGetValue(pointer, kind, out.as_mut_ptr().cast()) } == 0 {
        return None;
    }
    Some(out)
}
fn geometry(element: &CFType) -> Option<Region> {
    let [x, y] = pair(read(element, "AXPosition"), 1)?;
    let [w, h] = pair(read(element, "AXSize"), 2)?;
    let region = Region([x, y, w, h]);
    region.valid().then_some(region)
}
fn focused_region(
    role: Read<String>,
    subrole: Read<String>,
    bounds: impl FnOnce() -> Option<Region>,
) -> Result<Option<Region>, String> {
    let role = match role {
        Read::Value(v) if !v.is_empty() => v,
        _ => return Err(UNKNOWN.into()),
    };
    let subrole = match subrole {
        Read::Value(v) => v,
        Read::Absent => String::new(),
        Read::Failed(_) => return Err(UNKNOWN.into()),
    };
    if role != "AXSecureTextField" && subrole != "AXSecureTextField" {
        return Ok(None);
    }
    bounds()
        .filter(|v| v.valid())
        .map(Some)
        .ok_or_else(|| NO_BOUNDS.into())
}
fn children(element: &CFType, key: &str) -> (Vec<CFType>, bool) {
    let value = match read(element, key) {
        Read::Value(value) => value,
        Read::Absent => return (vec![], false),
        Read::Failed(_) => return (vec![], true),
    };
    let Some(array) = value.downcast::<CFArray>() else {
        return (vec![], true);
    };
    let len = array.len();
    let values: Vec<_> = (0..len.min(1500))
        .filter_map(|i| array.get(i).map(|value| *value))
        .filter(|p| !p.is_null())
        .filter_map(|p| {
            if unsafe { CFGetTypeID(p) != AXUIElementGetTypeID() } {
                return None;
            }
            let child = unsafe { CFType::wrap_under_get_rule(p) };
            unsafe {
                AXUIElementSetMessagingTimeout(p, 0.08);
            }
            Some(child)
        })
        .collect();
    let limited = values.len() != len as usize;
    (values, limited)
}
// Keep visited AX references alive and compare using CF equality. Pointer-only
// sets can mistake a reused allocation for a different, unvisited element.
struct SeenElement(CFType);
impl PartialEq for SeenElement {
    fn eq(&self, other: &Self) -> bool {
        self.0 == other.0
    }
}
impl Eq for SeenElement {}
impl std::hash::Hash for SeenElement {
    fn hash<H: std::hash::Hasher>(&self, state: &mut H) {
        use core_foundation::base::CFHash;
        state.write_usize(unsafe { CFHash(self.0.as_CFTypeRef()) });
    }
}
const WEB_UNKNOWN: &str =
    "无法确认网页中的焦点是否为密码控件，未返回截图；请先聚焦可识别的普通控件";
const WEB_LIMIT: &str = "网页超出密码检查范围，未返回截图；请先聚焦可识别的普通控件";
fn checked<T>(value: Read<T>) -> Result<Option<T>, String> {
    match value {
        Read::Value(value) => Ok(Some(value)),
        Read::Absent => Ok(None),
        Read::Failed(_) => Err(WEB_UNKNOWN.into()),
    }
}
trait FocusAccess {
    type Node: Clone + PartialEq;
    fn text(&mut self, node: &Self::Node, key: &str) -> Read<String>;
    fn link(&mut self, node: &Self::Node, key: &str) -> Read<Self::Node>;
    fn count(&mut self, node: &Self::Node) -> Read<usize>;
}
enum WebFocus<E> {
    Element(E),
    Page(E),
}
fn web_focus<A: FocusAccess>(top: A::Node, access: &mut A) -> Result<WebFocus<A::Node>, String> {
    fn field<A: FocusAccess>(node: A::Node, a: &mut A) -> Result<A::Node, String> {
        let mut current = node.clone();
        for _ in 0..3 {
            let Some(parent) = checked(a.link(&current, "AXParent"))? else {
                break;
            };
            let role = checked(a.text(&parent, "AXRole"))?.ok_or(WEB_UNKNOWN)?;
            if role == "AXWebArea" {
                break;
            }
            let subrole = checked(a.text(&parent, "AXSubrole"))?;
            if role == "AXSecureTextField" || subrole.as_deref() == Some("AXSecureTextField") {
                return Ok(parent);
            }
            current = parent;
        }
        Ok(node)
    }
    if checked(access.text(&top, "AXRole"))?.as_deref() != Some("AXWebArea") {
        return Ok(WebFocus::Element(top));
    }
    let mut area = top;
    for _ in 0..4 {
        if checked(access.count(&area))?.unwrap_or(0) == 0 {
            return Err(WEB_UNKNOWN.into());
        }
        let mut inner = None;
        if let Some(focused) = checked(access.link(&area, "AXFocusedUIElement"))? {
            if focused != area {
                if checked(access.text(&focused, "AXRole"))?.as_deref() != Some("AXWebArea") {
                    return Ok(WebFocus::Element(field(focused, access)?));
                }
                inner = Some(focused);
            }
        }
        if let Some(caret) = checked(access.link(&area, "AXCaret"))? {
            if caret != area
                && checked(access.text(&caret, "AXRole"))?.as_deref() != Some("AXWebArea")
            {
                return Ok(WebFocus::Element(field(caret, access)?));
            }
        }
        match inner {
            Some(next) => area = next,
            None => return Ok(WebFocus::Page(area)),
        }
    }
    Err(WEB_UNKNOWN.into())
}
struct NativeFocus;
impl FocusAccess for NativeFocus {
    type Node = CFType;
    fn text(&mut self, node: &CFType, key: &str) -> Read<String> {
        text(read(node, key))
    }
    fn link(&mut self, node: &CFType, key: &str) -> Read<CFType> {
        if key != "AXCaret" {
            return element(read(node, key));
        }
        let range = match read(node, "AXSelectedTextMarkerRange") {
            Read::Value(v) => v,
            Read::Absent => return Read::Absent,
            Read::Failed(e) => return Read::Failed(e),
        };
        if unsafe { CFGetTypeID(range.as_CFTypeRef()) != AXTextMarkerRangeGetTypeID() } {
            return Read::Failed(-25201);
        }
        let pointer = unsafe { AXTextMarkerRangeCopyStartMarker(range.as_CFTypeRef()) };
        if pointer.is_null() {
            return Read::Failed(-25201);
        }
        let marker = unsafe { CFType::wrap_under_create_rule(pointer) };
        let key = CFString::new("AXUIElementForTextMarker");
        let mut pointer = ptr::null();
        let status = unsafe {
            AXUIElementCopyParameterizedAttributeValue(
                node.as_CFTypeRef(),
                key.as_concrete_TypeRef(),
                marker.as_CFTypeRef(),
                &mut pointer,
            )
        };
        if status == 0 && !pointer.is_null() {
            return element(Read::Value(unsafe {
                CFType::wrap_under_create_rule(pointer)
            }));
        }
        if !pointer.is_null() {
            drop(unsafe { CFType::wrap_under_create_rule(pointer) });
        }
        if [-25205, -25212, -25213].contains(&status) {
            Read::Absent
        } else {
            Read::Failed(status)
        }
    }
    fn count(&mut self, node: &CFType) -> Read<usize> {
        let key = CFString::new("AXChildren");
        let mut count = 0;
        match unsafe {
            AXUIElementGetAttributeValueCount(
                node.as_CFTypeRef(),
                key.as_concrete_TypeRef(),
                &mut count,
            )
        } {
            0 if count >= 0 => Read::Value(count as usize),
            -25205 | -25212 => Read::Absent,
            e => Read::Failed(e),
        }
    }
}
// Bound retained references as well as visited nodes. Wide trees must not
// grow an unbounded pending queue before the scan deadline is reached.
fn extend_scan<T>(stack: &mut Vec<T>, mut next: Vec<T>, visited: usize) -> bool {
    let remaining = 1500usize.saturating_sub(visited.saturating_add(stack.len()));
    let limited = next.len() > remaining;
    next.truncate(remaining);
    stack.extend(next);
    limited
}
// One-shot screenshots check an unresolved page afresh instead of retaining
// Freefall's streaming page TTL. Any password, error or limit withholds it.
fn clean_page(page: CFType) -> Result<(), String> {
    let end = Instant::now() + Duration::from_millis(300);
    let mut stack = vec![page];
    let mut seen = HashSet::new();
    let mut count = 0;
    while let Some(node) = stack.pop() {
        if count >= 1500 || Instant::now() >= end {
            return Err(WEB_LIMIT.into());
        }
        if !seen.insert(SeenElement(node.clone())) {
            continue;
        }
        count += 1;
        let role = checked(text(read(&node, "AXRole")))?;
        let subrole = checked(text(read(&node, "AXSubrole")))?;
        if role.as_deref() == Some("AXSecureTextField")
            || subrole.as_deref() == Some("AXSecureTextField")
        {
            return Err(WEB_UNKNOWN.into());
        }
        let (next, limited) = children(&node, "AXChildren");
        if limited {
            return Err(WEB_UNKNOWN.into());
        }
        require_exposed_container(role.as_deref(), next.len())?;
        if extend_scan(&mut stack, next, count) {
            return Err(WEB_LIMIT.into());
        }
    }
    Ok(())
}
fn scan_regions(pid: i32, scope: Scope) -> Result<Scan, String> {
    // Fresh permission and focus for every screenshot; no trust/geometry TTL.
    if unsafe { !AXIsProcessTrusted() } {
        return Err(super::permissions::denied("辅助功能"));
    }
    if pid <= 0 {
        return Err(UNKNOWN.into());
    }
    // NSWorkspace supplies this live PID on the main thread. The system-wide
    // AX focus can lag during a Space/fullscreen transition, so it must not
    // select a different application's password tree for this screenshot.
    let pointer = unsafe { AXUIElementCreateApplication(pid) };
    if pointer.is_null() {
        return Err(UNKNOWN.into());
    }
    let app = unsafe { CFType::wrap_under_create_rule(pointer) };
    unsafe { AXUIElementSetMessagingTimeout(pointer, 0.08) };
    let mut out = Scan {
        regions: vec![],
        limited: false,
        focused_secure: false,
    };
    if matches!(scope, Scope::Foreground) {
        let focused = required_focus(element(read(&app, "AXFocusedUIElement")))?;
        match web_focus(focused, &mut NativeFocus)? {
            WebFocus::Element(focused) => {
                let role = text(read(&focused, "AXRole"));
                let subrole = text(read(&focused, "AXSubrole"));
                if let Some(rect) = focused_region(role, subrole, || geometry(&focused))? {
                    out.regions.push(rect);
                    out.focused_secure = true;
                }
            }
            WebFocus::Page(page) => clean_page(page)?,
        }
    }
    super::capture_scope::check_secure_focus(
        super::capture_scope::secure_input(),
        out.focused_secure,
    )?;
    let mut owner = 0;
    if unsafe { AXUIElementGetPid(app.as_CFTypeRef(), &mut owner) } != 0 || owner != pid {
        return Err(UNKNOWN.into());
    }
    let deadline = Instant::now() + Duration::from_millis(300);
    let (windows, limited) = children(&app, "AXWindows");
    let mut stack = if let Scope::Windows(frames) = &scope {
        if limited {
            return Err(UNKNOWN.into());
        }
        let candidates: Vec<_> = windows
            .into_iter()
            .filter_map(|window| Some((geometry(&window)?, window)))
            .collect();
        frames
            .iter()
            .map(|frame| {
                let mut found = candidates.iter().filter(|(bounds, _)| {
                    bounds
                        .0
                        .iter()
                        .zip(frame.0)
                        .all(|(a, b)| (a - b).abs() <= 1.0)
                });
                let window = found.next().ok_or("无法核对截图窗口的辅助功能边界")?;
                if found.next().is_some() {
                    return Err("截图窗口的辅助功能边界不唯一");
                }
                Ok(window.1.clone())
            })
            .collect::<Result<Vec<_>, _>>()?
    } else {
        windows
    };
    out.limited |= limited;
    let mut visited = HashSet::new();
    let mut count = 0;
    while let Some(node) = stack.pop() {
        if count >= 1500 || Instant::now() >= deadline {
            out.limited = true;
            break;
        }
        if !visited.insert(SeenElement(node.clone())) {
            continue;
        }
        count += 1;
        let role = text(read(&node, "AXRole"));
        let subrole = text(read(&node, "AXSubrole"));
        let secure = matches!(&role,Read::Value(v) if v=="AXSecureTextField")
            || matches!(&subrole,Read::Value(v) if v=="AXSecureTextField");
        if secure {
            if let Some(rect) = geometry(&node) {
                out.regions.push(rect);
            } else {
                return Err(NO_BOUNDS.into());
            }
            continue;
        }
        if !matches!(&role, Read::Value(role) if !role.is_empty())
            || matches!(subrole, Read::Failed(_))
        {
            out.limited = true;
            continue;
        }
        // No value or descendants of a secure field are ever requested.
        let (next, limited) = children(&node, "AXChildren");
        require_exposed_container(
            match &role {
                Read::Value(value) => Some(value.as_str()),
                _ => None,
            },
            next.len(),
        )?;
        out.limited |= limited;
        out.limited |= extend_scan(&mut stack, next, count);
    }
    if matches!(scope, Scope::Windows(_)) && out.limited {
        return Err("未能完整核验目标窗口的密码控件，未返回截图".into());
    }
    out.regions.sort_by(|a, b| {
        for (a, b) in a.0.into_iter().zip(b.0) {
            let order = a.total_cmp(&b);
            if order.is_ne() {
                return order;
            }
        }
        std::cmp::Ordering::Equal
    });
    Ok(out)
}

// Bound a slow Accessibility probe without accumulating worker threads. A
// timeout returns no image; the busy worker must finish before another probe.
pub(super) fn regions(app: &tauri::AppHandle, pid: i32, scope: Scope) -> Result<Scan, String> {
    use std::sync::{
        OnceLock,
        atomic::{AtomicBool, Ordering},
        mpsc,
    };
    type Reply = (i32, Scope, mpsc::SyncSender<Result<Scan, String>>);
    static BUSY: AtomicBool = AtomicBool::new(false);
    static WORKER: OnceLock<Option<mpsc::SyncSender<Reply>>> = OnceLock::new();
    struct Done;
    impl Drop for Done {
        fn drop(&mut self) {
            BUSY.store(false, Ordering::Release);
        }
    }
    if BUSY
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
        .is_err()
    {
        return Err(UNKNOWN.into());
    }
    let done = Done;
    if pid == std::process::id() as i32 {
        // Freefall #1280: own WebKit/AppKit children must be read on main.
        // A worker can otherwise hold the AX lock while waiting for main.
        if objc2::MainThreadMarker::new().is_some() {
            return scan_regions(pid, scope);
        }
        let (sender, receiver) = mpsc::sync_channel(1);
        let deadline = Instant::now() + Duration::from_millis(500);
        app.run_on_main_thread(move || {
            let _done = done;
            if Instant::now() < deadline {
                let _ = sender.send(scan_regions(pid, scope));
            }
        })
        .map_err(|_| UNKNOWN.to_owned())?;
        return receiver
            .recv_timeout(Duration::from_millis(500))
            .map_err(|_| UNKNOWN.to_owned())?;
    }
    let worker = WORKER
        .get_or_init(|| {
            let (sender, receiver) = mpsc::sync_channel::<Reply>(1);
            std::thread::Builder::new()
                .name("lumo-secure-capture".into())
                .spawn(move || {
                    for (pid, scope, reply) in receiver {
                        let done = Done;
                        let result = scan_regions(pid, scope);
                        drop(done);
                        let _ = reply.send(result);
                    }
                })
                .ok()
                .map(|_| sender)
        })
        .as_ref()
        .ok_or(UNKNOWN)?;
    let (sender, receiver) = mpsc::sync_channel(1);
    if worker.send((pid, scope, sender)).is_err() {
        return Err(UNKNOWN.into());
    }
    // The worker owns the busy guard until the real AX call completes, even
    // if this receiver times out. No further probe can accumulate behind it.
    std::mem::forget(done);
    receiver
        .recv_timeout(Duration::from_millis(500))
        .map_err(|_| UNKNOWN.to_owned())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn opaque_windows_and_pages_cannot_be_mistaken_for_a_password_free_tree() {
        for role in ["AXWindow", "AXWebArea"] {
            assert!(require_exposed_container(Some(role), 0).is_err());
            assert!(require_exposed_container(Some(role), 1).is_ok());
        }
        for role in ["AXTextField", "AXButton", "AXStaticText", "AXGroup"] {
            assert!(require_exposed_container(Some(role), 0).is_ok());
        }
    }
    #[test]
    fn missing_focus_references_cannot_authorize_an_unmasked_capture() {
        assert!(required_focus::<u8>(Read::Absent).is_err());
        for status in [-25200, -25201, -25204, -25205, -25211, -25212] {
            assert!(required_focus::<u8>(Read::Failed(status)).is_err());
        }
        assert_eq!(required_focus(Read::Value(17)).unwrap(), 17);
    }
    #[test]
    fn pending_scan_references_share_the_node_budget() {
        let mut pending = vec![1; 20];
        assert!(!extend_scan(&mut pending, vec![2; 30], 100));
        assert_eq!(pending.len(), 50);
        assert!(extend_scan(&mut pending, vec![3; 2000], 100));
        assert_eq!(pending.len(), 1400);
        assert!(extend_scan(&mut pending, vec![4], 1500));
        assert_eq!(pending.len(), 1400);
        let mut pending = vec![];
        assert!(extend_scan(&mut pending, vec![1; 1600], 0));
        assert_eq!(pending.len(), 1500);
    }
    #[derive(Clone)]
    struct FakeNode {
        role: Read<String>,
        subrole: Read<String>,
        focus: Read<u8>,
        caret: Read<u8>,
        parent: Read<u8>,
        children: Read<usize>,
    }
    struct FakeFocus {
        nodes: std::collections::HashMap<u8, FakeNode>,
        keys: Vec<String>,
    }
    impl FakeFocus {
        fn new() -> Self {
            let mut nodes = std::collections::HashMap::new();
            for (id, role) in [
                (0, "AXWebArea"),
                (1, "AXTextField"),
                (2, "AXStaticText"),
                (3, "AXWebArea"),
                (4, "AXTextField"),
            ] {
                nodes.insert(
                    id,
                    FakeNode {
                        role: Read::Value(role.into()),
                        subrole: Read::Absent,
                        focus: Read::Absent,
                        caret: Read::Absent,
                        parent: Read::Absent,
                        children: Read::Value(1),
                    },
                );
            }
            nodes.get_mut(&4).unwrap().subrole = Read::Value("AXSecureTextField".into());
            Self {
                nodes,
                keys: vec![],
            }
        }
    }
    impl FocusAccess for FakeFocus {
        type Node = u8;
        fn text(&mut self, node: &u8, key: &str) -> Read<String> {
            self.keys.push(key.into());
            let n = &self.nodes[node];
            match key {
                "AXRole" => n.role.clone(),
                "AXSubrole" => n.subrole.clone(),
                _ => panic!("must never read values"),
            }
        }
        fn link(&mut self, node: &u8, key: &str) -> Read<u8> {
            self.keys.push(key.into());
            let n = &self.nodes[node];
            match key {
                "AXFocusedUIElement" => n.focus.clone(),
                "AXCaret" => n.caret.clone(),
                "AXParent" => n.parent.clone(),
                _ => panic!("unexpected link"),
            }
        }
        fn count(&mut self, node: &u8) -> Read<usize> {
            self.nodes[node].children.clone()
        }
    }
    #[test]
    fn browser_focus_resolves_fields_caret_secure_parents_and_nested_pages_without_values() {
        let mut ax = FakeFocus::new();
        assert!(matches!(
            web_focus(1, &mut ax).unwrap(),
            WebFocus::Element(1)
        ));
        ax.nodes.get_mut(&0).unwrap().focus = Read::Value(1);
        assert!(matches!(
            web_focus(0, &mut ax).unwrap(),
            WebFocus::Element(1)
        ));
        ax.nodes.get_mut(&0).unwrap().focus = Read::Value(3);
        ax.nodes.get_mut(&3).unwrap().caret = Read::Value(2);
        ax.nodes.get_mut(&2).unwrap().parent = Read::Value(4);
        assert!(matches!(
            web_focus(0, &mut ax).unwrap(),
            WebFocus::Element(4)
        ));
        assert!(!ax.keys.iter().any(|k| k == "AXValue"));
        ax.nodes.get_mut(&3).unwrap().caret = Read::Absent;
        assert!(matches!(web_focus(0, &mut ax).unwrap(), WebFocus::Page(3)));
    }
    #[test]
    fn browser_focus_holds_empty_or_unreadable_pages_and_never_loops_forever() {
        for failure in [-25200, -25201, -25202, -25211] {
            let mut ax = FakeFocus::new();
            ax.nodes.get_mut(&0).unwrap().focus = Read::Failed(failure);
            assert!(web_focus(0, &mut ax).is_err());
            let mut ax = FakeFocus::new();
            ax.nodes.get_mut(&0).unwrap().caret = Read::Failed(failure);
            assert!(web_focus(0, &mut ax).is_err());
            let mut ax = FakeFocus::new();
            ax.nodes.get_mut(&0).unwrap().children = Read::Failed(failure);
            assert!(web_focus(0, &mut ax).is_err());
        }
        let mut ax = FakeFocus::new();
        ax.nodes.get_mut(&0).unwrap().children = Read::Value(0);
        assert!(web_focus(0, &mut ax).is_err());
        let mut ax = FakeFocus::new();
        ax.nodes.get_mut(&0).unwrap().focus = Read::Value(0);
        assert!(matches!(web_focus(0, &mut ax).unwrap(), WebFocus::Page(0)));
        let mut ax = FakeFocus::new();
        ax.nodes.get_mut(&0).unwrap().focus = Read::Value(3);
        ax.nodes.get_mut(&3).unwrap().focus = Read::Value(0);
        assert!(web_focus(0, &mut ax).is_err());
    }
    #[test]
    fn focused_password_requires_valid_geometry_and_never_reads_normal_values() {
        let normal = focused_region(Read::Value("AXTextField".into()), Read::Absent, || {
            panic!("normal field geometry not needed")
        });
        assert_eq!(normal.unwrap(), None);
        for role_is_secure in [false, true] {
            let role = Read::Value(
                if role_is_secure {
                    "AXSecureTextField"
                } else {
                    "AXTextField"
                }
                .into(),
            );
            let subrole = Read::Value(
                if role_is_secure {
                    ""
                } else {
                    "AXSecureTextField"
                }
                .into(),
            );
            assert_eq!(
                focused_region(role, subrole, || Some(Region([1., 2., 30., 40.]))).unwrap(),
                Some(Region([1., 2., 30., 40.]))
            );
        }
        for frame in [
            None,
            Some(Region([1., 2., 0., 4.])),
            Some(Region([f64::NAN, 2., 3., 4.])),
            Some(Region([1., 2., 3., f64::INFINITY])),
        ] {
            assert!(
                focused_region(
                    Read::Value("AXSecureTextField".into()),
                    Read::Absent,
                    || frame
                )
                .is_err()
            );
        }
    }
    #[test]
    fn focus_errors_and_unreadable_roles_refuse_an_image() {
        for error in [-25200, -25201, -25202, -25204, -25211] {
            assert!(focused_region(Read::Failed(error), Read::Absent, || None).is_err());
            assert!(
                focused_region(
                    Read::Value("AXTextField".into()),
                    Read::Failed(error),
                    || None
                )
                .is_err()
            );
        }
        assert!(focused_region(Read::Absent, Read::Absent, || None).is_err());
        assert!(focused_region(Read::Value(String::new()), Read::Absent, || None).is_err());
    }
}
