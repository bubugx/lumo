//! Native accessibility APIs avoid slow per-property Apple Events round trips.
use core_foundation::{
    array::CFArray,
    base::{CFType, CFTypeRef, TCFType},
    boolean::CFBoolean,
    number::CFNumber,
    string::{CFString, CFStringRef},
};
use serde_json::{json, Value};
use std::{
    ptr,
    time::{Duration, Instant},
};
#[link(name = "ApplicationServices", kind = "framework")]
unsafe extern "C" {
    fn AXIsProcessTrusted() -> bool;
    fn AXUIElementCreateApplication(pid: i32) -> CFTypeRef;
    fn AXUIElementCopyAttributeValue(
        element: CFTypeRef,
        attribute: CFStringRef,
        value: *mut CFTypeRef,
    ) -> i32;
    fn AXUIElementCopyMultipleAttributeValues(
        element: CFTypeRef,
        attributes: CFTypeRef,
        options: u32,
        values: *mut CFTypeRef,
    ) -> i32;
    fn AXUIElementSetAttributeValue(
        element: CFTypeRef,
        attribute: CFStringRef,
        value: CFTypeRef,
    ) -> i32;
    fn AXUIElementPerformAction(element: CFTypeRef, action: CFStringRef) -> i32;
    fn AXUIElementSetMessagingTimeout(element: CFTypeRef, timeout: f32) -> i32;
    fn CGEventCreateKeyboardEvent(
        source: *const std::ffi::c_void,
        key: u16,
        down: bool,
    ) -> CFTypeRef;
    fn CGEventSetFlags(event: CFTypeRef, flags: u64);
    fn CGEventPostToPid(pid: i32, event: CFTypeRef);
}
fn attribute(element: &CFType, name: &str) -> Option<CFType> {
    let mut value = ptr::null();
    let key = CFString::new(name);
    let status = unsafe {
        AXUIElementCopyAttributeValue(
            element.as_CFTypeRef(),
            key.as_concrete_TypeRef(),
            &mut value,
        )
    };
    if status == 0 && !value.is_null() {
        Some(unsafe { CFType::wrap_under_create_rule(value) })
    } else {
        None
    }
}
fn children(element: &CFType, name: &str) -> Vec<(usize, CFType)> {
    children_value(attribute(element, name).as_ref())
}
// Read several attributes in one AX round trip. Unsupported batch reads fall
// back to individual reads; no write is retried through this fallback.
fn attributes(element: &CFType, names: &[&str]) -> Vec<Option<CFType>> {
    let keys = names
        .iter()
        .map(|name| CFString::new(name))
        .collect::<Vec<_>>();
    let keys = CFArray::from_CFTypes(&keys);
    let mut pointer = ptr::null();
    let status = unsafe {
        AXUIElementCopyMultipleAttributeValues(
            element.as_CFTypeRef(),
            keys.as_CFTypeRef(),
            0,
            &mut pointer,
        )
    };
    if status == 0 && !pointer.is_null() {
        let values: CFArray = unsafe { CFArray::wrap_under_create_rule(pointer.cast()) };
        if values.len() as usize == names.len() {
            return values
                .get_all_values()
                .into_iter()
                .map(|value| {
                    if value.is_null() {
                        None
                    } else {
                        Some(unsafe { CFType::wrap_under_get_rule(value) })
                    }
                })
                .collect();
        }
    } else if !pointer.is_null() {
        drop(unsafe { CFType::wrap_under_create_rule(pointer) });
    }
    names.iter().map(|name| attribute(element, name)).collect()
}
fn as_string(value: &Option<CFType>) -> String {
    value
        .as_ref()
        .and_then(|v| v.downcast::<CFString>())
        .map(|s| s.to_string().chars().take(1500).collect())
        .unwrap_or_default()
}
fn identity(element: &CFType) -> (Value, bool) {
    let values = attributes(
        element,
        &[
            "AXRole",
            "AXSubrole",
            "AXTitle",
            "AXDescription",
            "AXIdentifier",
            "AXPlaceholderValue",
            "AXEnabled",
        ],
    );
    let enabled = values[6]
        .as_ref()
        .and_then(|v| v.downcast::<CFBoolean>())
        .map(bool::from)
        .unwrap_or(true);
    (
        json!({"role":as_string(&values[0]),"subrole":as_string(&values[1]),"name":as_string(&values[2]),"description":as_string(&values[3]),"identifier":as_string(&values[4]),"placeholder":as_string(&values[5])}),
        enabled,
    )
}
fn children_value(value: Option<&CFType>) -> Vec<(usize, CFType)> {
    value
        .and_then(|v| v.downcast::<CFArray>())
        .map(|array| {
            array
                .get_all_values()
                .into_iter()
                .take(250)
                .enumerate()
                .filter(|(_, p)| !p.is_null())
                .map(|(index, p)| (index, unsafe { CFType::wrap_under_get_rule(p) }))
                .collect()
        })
        .unwrap_or_default()
}
fn child(element: &CFType, name: &str, index: usize) -> Option<CFType> {
    if index >= 250 {
        return None;
    }
    let array = attribute(element, name)?.downcast::<CFArray>()?;
    // Retain only the requested child, not every sibling along each path level.
    let pointer = *array.get(index as isize)?;
    if pointer.is_null() {
        None
    } else {
        Some(unsafe { CFType::wrap_under_get_rule(pointer) })
    }
}
pub(super) fn check_permission() -> Result<(), String> {
    if unsafe { AXIsProcessTrusted() } {
        Ok(())
    } else {
        Err(super::permissions::denied("辅助功能"))
    }
}

pub fn execute(
    pid: i32,
    request: &Value,
    before_write: impl Fn() -> Result<(), String>,
) -> Result<Value, String> {
    check_permission()?;
    let pointer = unsafe { AXUIElementCreateApplication(pid) };
    if pointer.is_null() {
        return Err("应用已退出".into());
    }
    let app = unsafe { CFType::wrap_under_create_rule(pointer) };
    unsafe {
        AXUIElementSetMessagingTimeout(pointer, 0.25);
    }
    match request["action"].as_str().unwrap_or("") {
        "snapshot" => {
            fn walk(
                element: CFType,
                path: Vec<usize>,
                nodes: &mut Vec<Value>,
                deadline: Instant,
                truncated: &mut bool,
                compact: bool,
                visited: &mut usize,
            ) {
                *visited += 1;
                if nodes.len() >= 250 || *visited >= 4000 || Instant::now() >= deadline {
                    *truncated = true;
                    return;
                }
                let (mut node, enabled) = identity(&element);
                node["path"] = json!(path);
                // NSSecureTextField commonly reports AXTextField + secure subrole.
                // Freefall prunes the entire secure subtree before reading its value.
                if node["role"].as_str().unwrap_or("").is_empty()
                    || node["role"] == "AXSecureTextField"
                    || node["subrole"] == "AXSecureTextField"
                {
                    return;
                }
                // Secure role/subrole was checked above before asking for AXValue
                // or children. Keep this as a separate batch for privacy.
                let detail = attributes(&element, &["AXValue", "AXChildren"]);
                node["value"] = detail[0]
                    .as_ref()
                    .map(|v| {
                        if let Some(s) = v.downcast::<CFString>() {
                            json!(s.to_string().chars().take(1500).collect::<String>())
                        } else if let Some(n) = v.downcast::<CFNumber>() {
                            json!(n.to_f64())
                        } else if let Some(b) = v.downcast::<CFBoolean>() {
                            json!(bool::from(b))
                        } else {
                            Value::Null
                        }
                    })
                    .unwrap_or(Value::Null);
                node["enabled"] = json!(enabled);
                let useful = !compact
                    || node["role"] == "AXWindow"
                    || !node["name"].as_str().unwrap_or("").is_empty()
                    || !node["description"].as_str().unwrap_or("").is_empty()
                    || !node["value"].as_str().unwrap_or("").is_empty()
                    || [
                        "AXTextField",
                        "AXTextArea",
                        "AXComboBox",
                        "AXButton",
                        "AXCheckBox",
                        "AXRadioButton",
                        "AXLink",
                        "AXPopUpButton",
                    ]
                    .contains(&node["role"].as_str().unwrap_or(""));
                if useful {
                    nodes.push(node);
                }
                if path.len() >= if compact { 20 } else { 8 } {
                    *truncated = true;
                    return;
                }
                for (index, child) in children_value(detail[1].as_ref()) {
                    if nodes.len() >= 250 || *visited >= 4000 || Instant::now() >= deadline {
                        *truncated = true;
                        break;
                    }
                    let mut next = path.clone();
                    next.push(index);
                    walk(child, next, nodes, deadline, truncated, compact, visited);
                }
            }
            let mut nodes = Vec::new();
            let mut truncated = false;
            let compact = request["compact"] == true;
            let mut visited = 0;
            let deadline = Instant::now() + Duration::from_secs(8);
            for (i, window) in children(&app, "AXWindows").into_iter().take(5) {
                walk(
                    window,
                    vec![i],
                    &mut nodes,
                    deadline,
                    &mut truncated,
                    compact,
                    &mut visited,
                );
            }
            if nodes.is_empty() {
                check_permission()?;
                return Err("辅助功能已授权，但目标应用没有返回可读取的窗口。请打开目标窗口，关闭系统弹窗后重试；部分应用不支持读取界面。".into());
            }
            Ok(json!({"nodes":nodes,"truncated":truncated}))
        }
        "click" | "fill" => {
            let path = request["path"]
                .as_array()
                .filter(|p| !p.is_empty() && p.len() <= 20)
                .ok_or("界面节点路径无效")?;
            let mut element = app;
            for (i, index) in path.iter().enumerate() {
                element = child(
                    &element,
                    if i == 0 { "AXWindows" } else { "AXChildren" },
                    index.as_u64().ok_or("节点路径无效")? as usize,
                )
                .ok_or("界面已变化，请重新读取快照")?;
            }
            let (current, enabled) = identity(&element);
            if current != request["identity"] {
                return Err("界面已变化，请重新读取快照再操作".into());
            }
            if current["role"] == "AXSecureTextField" || current["subrole"] == "AXSecureTextField" {
                return Err("密码控件请由用户操作".into());
            }
            if !enabled {
                return Err("控件已禁用，请重新读取界面".into());
            }
            before_write()?;
            let result = if request["action"] == "click" {
                unsafe {
                    AXUIElementPerformAction(
                        element.as_CFTypeRef(),
                        CFString::new("AXPress").as_concrete_TypeRef(),
                    )
                }
            } else {
                if !["AXTextField", "AXTextArea", "AXComboBox"]
                    .contains(&current["role"].as_str().unwrap_or(""))
                {
                    return Err("此节点不是可填写的文本控件".into());
                }
                let text = CFString::new(request["text"].as_str().ok_or("缺少文本")?);
                unsafe {
                    AXUIElementSetAttributeValue(
                        element.as_CFTypeRef(),
                        CFString::new("AXValue").as_concrete_TypeRef(),
                        text.as_CFTypeRef(),
                    )
                }
            };
            if result != 0 {
                return Err(format!(
                    "应用不支持此操作或界面已变化（辅助功能错误 {result}），请重新读取快照"
                ));
            }
            Ok(json!({"done":true,"next":"重新读取应用界面确认操作结果"}))
        }
        "key" => {
            let key = request["key"].as_str().ok_or("缺少按键")?.to_lowercase();
            let code = match key.as_str() {
                "a" => 0,
                "s" => 1,
                "d" => 2,
                "f" => 3,
                "h" => 4,
                "g" => 5,
                "z" => 6,
                "x" => 7,
                "c" => 8,
                "v" => 9,
                "b" => 11,
                "q" => 12,
                "w" => 13,
                "e" => 14,
                "r" => 15,
                "y" => 16,
                "t" => 17,
                "1" => 18,
                "2" => 19,
                "3" => 20,
                "4" => 21,
                "6" => 22,
                "5" => 23,
                "9" => 25,
                "7" => 26,
                "8" => 28,
                "0" => 29,
                "o" => 31,
                "u" => 32,
                "i" => 34,
                "p" => 35,
                "l" => 37,
                "j" => 38,
                "k" => 40,
                "n" => 45,
                "m" => 46,
                "enter" => 36,
                "tab" => 48,
                "space" => 49,
                "backspace" => 51,
                "escape" => 53,
                "home" => 115,
                "pageup" => 116,
                "delete" => 117,
                "end" => 119,
                "pagedown" => 121,
                "left" => 123,
                "right" => 124,
                "down" => 125,
                "up" => 126,
                _ => return Err("不支持的快捷键".into()),
            };
            let mut flags = 0;
            for modifier in request["modifiers"].as_array().into_iter().flatten() {
                flags |= match modifier.as_str() {
                    Some("command") => 1 << 20,
                    Some("control") => 1 << 18,
                    Some("option") => 1 << 19,
                    Some("shift") => 1 << 17,
                    _ => return Err("无效的快捷键修饰键".into()),
                };
            }
            // Once a key-down is posted, always post its matching key-up.
            before_write()?;
            for down in [true, false] {
                let event = unsafe { CGEventCreateKeyboardEvent(ptr::null(), code, down) };
                if event.is_null() {
                    return Err("无法创建键盘事件".into());
                }
                let event = unsafe { CFType::wrap_under_create_rule(event) };
                unsafe {
                    CGEventSetFlags(event.as_CFTypeRef(), flags);
                    CGEventPostToPid(pid, event.as_CFTypeRef());
                }
            }
            Ok(json!({"sent":true,"next":"重新读取应用界面确认快捷键已生效"}))
        }
        _ => Err("未知辅助功能操作".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn sparse_children_preserve_their_actual_path_indices() {
        let first = CFString::new("first");
        let second = CFString::new("second");
        let array =
            CFArray::from_copyable(&[first.as_CFTypeRef(), ptr::null(), second.as_CFTypeRef()]);
        let children = children_value(Some(&array.as_CFType()));
        assert_eq!(
            children.iter().map(|(index, _)| *index).collect::<Vec<_>>(),
            vec![0, 2]
        );
        assert_eq!(
            children[1].1.downcast::<CFString>().unwrap().to_string(),
            "second"
        );
    }
}
