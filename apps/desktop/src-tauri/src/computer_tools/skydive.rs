//! Skydive-style native lane, adapted from Freefall's element-table approach.
//! No subprocess, additional model, or separately installed runtime is required.
//! See plugins/skydive/THIRD_PARTY_NOTICES.md for the pinned upstream reference.
use serde_json::{json, Value};

pub(crate) const PLUGIN: &str = "lumo.skydive";

// Reuse the small authorization projection, bound to the exact file generation
// (including Unix ctime). Every call and pre-write check re-stats the file; no
// TTL is involved, and same-size/mtime in-place revocations invalidate it too.
pub(super) fn enabled_at(file: &std::path::Path) -> bool {
    #[cfg(unix)]
    let state = crate::plugin_authorization::read(file).ok();
    // Skydive executes only on macOS. Keep fresh reads on platforms without
    // the Unix change-time generation used by this projection.
    #[cfg(not(unix))]
    let state = std::fs::read(file)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok());
    state.is_some_and(|state| {
        state["plugins"].as_array().into_iter().flatten().any(|p| {
            p["id"] == PLUGIN
                && p["enabled"] == true
                && p["manifest"]["id"] == PLUGIN
                && p["manifest"]["permissions"].as_array().is_some_and(|ps| {
                    ps.iter().all(Value::is_string) && ps.iter().any(|v| v == "computer.control")
                })
        })
    })
}

#[cfg(target_os = "macos")]
pub(super) fn workspace(request: &Value) -> Result<Value, String> {
    use objc2::{
        msg_send,
        rc::Retained,
        runtime::{AnyClass, AnyObject, Bool},
    };
    use objc2_foundation::{NSArray, NSString, NSURL};
    objc2::rc::autoreleasepool(|_| unsafe {
        let class = AnyClass::get(c"NSWorkspace").ok_or("原生应用接口不可用")?;
        let workspace: Retained<AnyObject> = msg_send![class, sharedWorkspace];
        let mut apps: Vec<Retained<AnyObject>> = if request["action"] == "frontmost" {
            vec![]
        } else if request["action"] == "list" {
            let apps: Retained<NSArray<AnyObject>> = msg_send![&*workspace, runningApplications];
            apps.to_vec()
        } else {
            let running = AnyClass::get(c"NSRunningApplication").ok_or("原生应用接口不可用")?;
            if let Some(pid) = request["pid"].as_i64() {
                let app: Option<Retained<AnyObject>> =
                    msg_send![running, runningApplicationWithProcessIdentifier: pid as i32];
                app.into_iter().collect()
            } else {
                let bundle =
                    NSString::from_str(request["bundleId"].as_str().ok_or("缺少应用标识")?);
                let apps: Retained<NSArray<AnyObject>> =
                    msg_send![running, runningApplicationsWithBundleIdentifier: &*bundle];
                apps.to_vec()
            }
        };
        if apps.is_empty() && request["action"] != "frontmost" && request["action"] != "list" {
            // A persistent AppKit process can briefly get an empty direct lookup
            // after activation. Reconcile against the current application list
            // before any input; bundle and original PID are still checked below.
            let running: Retained<NSArray<AnyObject>> = msg_send![&*workspace, runningApplications];
            apps = running.to_vec();
        }
        let frontmost: Option<Retained<AnyObject>> = msg_send![&*workspace, frontmostApplication];
        let frontmost_bundle: Option<Retained<NSString>> = frontmost
            .as_ref()
            .and_then(|app| msg_send![&**app, bundleIdentifier]);
        let frontmost_pid: i32 = frontmost
            .as_ref()
            .map(|app| msg_send![&**app, processIdentifier])
            .unwrap_or(-1);
        if request["action"] == "frontmost" {
            return Ok(json!({"frontmostPid":frontmost_pid}));
        }
        let mut listed = Vec::new();
        for app in apps {
            let policy: isize = msg_send![&*app, activationPolicy];
            if policy != 0 && request["action"] == "list" {
                continue;
            }
            let bundle: Option<Retained<NSString>> = msg_send![&*app, bundleIdentifier];
            let name: Option<Retained<NSString>> = msg_send![&*app, localizedName];
            let pid: i32 = msg_send![&*app, processIdentifier];
            let active = pid == frontmost_pid;
            let bundle = bundle.map(|s| s.to_string()).unwrap_or_default();
            let info = json!({"pid":pid,"bundleId":bundle,"name":name.map(|s|s.to_string()).unwrap_or_default(),"active":active});
            if request["action"] == "list" {
                listed.push(info);
                continue;
            }
            if request["bundleId"] != bundle {
                continue;
            }
            if request["pid"]
                .as_i64()
                .is_some_and(|expected| expected != pid as i64)
            {
                return Err("应用已重新启动，请重新读取界面".into());
            }
            if request["action"] == "open-activate" {
                // Freefall #236 uses LaunchServices after an accepted activation
                // fails to take focus. Use the already-running app's native URL;
                // the caller still requires this original PID to be frontmost.
                let url: Option<Retained<NSURL>> = msg_send![&*app, bundleURL];
                let url = url.ok_or("无法读取目标应用位置，请重新获取应用列表")?;
                let opened: Bool = msg_send![&*workspace, openURL: &*url];
                if !opened.as_bool() {
                    return Err("系统应用打开接口拒绝了激活请求".into());
                }
                return Ok(json!({"app":info,"activationVia":"launch-services"}));
            }
            // Freefall's background lane targets the process, preserving focus.
            if request["action"] == "activate" {
                let activated: Bool = msg_send![&*app, activateWithOptions: 2usize];
                if !activated.as_bool() && !active && !super::macos::activate(pid)? {
                    return Err("应用无法切换到前台".into());
                }
            }
            return Ok(json!({"app":info,"activated":request["action"]=="activate"}));
        }
        if request["action"] == "list" {
            Ok(json!({"apps":listed,"frontmostBundleId":frontmost_bundle.map(|s|s.to_string())}))
        } else {
            Err("目标应用未运行，请重新获取应用列表".into())
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn provider_projection_is_fresh_and_ignores_unrelated_state() {
        let file =
            std::env::temp_dir().join(format!("lumo-skydive-state-{}.json", uuid::Uuid::new_v4()));
        let mut data = json!({"plugins":[{"id":PLUGIN,"enabled":true,"manifest":{"id":PLUGIN,"permissions":["computer.control"]}}],
            "sessions":[{"id":"other","messages":["x".repeat(1_000_000)]}],"unrelated":{"array":[false,null,1,{"nested":"data"}]}});
        std::fs::write(&file, data.to_string()).unwrap();
        assert!(enabled_at(&file));
        data["plugins"][0]["enabled"] = json!(false);
        std::fs::write(&file, data.to_string()).unwrap();
        assert!(!enabled_at(&file));
        data["plugins"][0]["enabled"] = json!(true);
        data["plugins"][0]["manifest"]["permissions"] = json!([]);
        std::fs::write(&file, data.to_string()).unwrap();
        assert!(!enabled_at(&file));
        data["plugins"][0]["manifest"]["permissions"] = json!(["computer.control"]);
        std::fs::write(&file, data.to_string()).unwrap();
        assert!(enabled_at(&file));
        // Same size and mtime must not hide a revocation.
        let on = data
            .to_string()
            .replace("\"enabled\":true", "\"enabled\":true ");
        let off = data
            .to_string()
            .replace("\"enabled\":true", "\"enabled\":false");
        assert_eq!(on.len(), off.len());
        std::fs::write(&file, &on).unwrap();
        assert!(enabled_at(&file));
        let modified = std::fs::metadata(&file).unwrap().modified().unwrap();
        std::fs::write(&file, &off).unwrap();
        std::fs::File::open(&file)
            .unwrap()
            .set_times(std::fs::FileTimes::new().set_modified(modified))
            .unwrap();
        assert!(!enabled_at(&file));
        std::fs::write(&file, b"{broken").unwrap();
        assert!(!enabled_at(&file));
        std::fs::remove_file(&file).unwrap();
        assert!(!enabled_at(&file));
    }
}
