//! Skydive-style native lane, adapted from Freefall's element-table approach.
//! No subprocess, additional model, or separately installed runtime is required.
//! See plugins/skydive/THIRD_PARTY_NOTICES.md for the pinned upstream reference.
use serde_json::{json, Value};

pub(crate) const PLUGIN: &str = "lumo.skydive";

// Deserialize only installation metadata. Conversation payload and design grants
// are unrelated to this provider and must not be materialized or queried here.
// No timestamp/TTL cache: a same-size rewrite revoking permission takes effect
// on the next read, including between steps of a batch.
#[derive(serde::Deserialize, Default)]
#[serde(default)]
struct ProviderState {
    plugins: Vec<Provider>,
}
#[derive(serde::Deserialize, Default)]
#[serde(default)]
struct Provider {
    id: String,
    enabled: bool,
    manifest: Option<Manifest>,
}
#[derive(serde::Deserialize, Default)]
#[serde(default)]
struct Manifest {
    id: String,
    permissions: Vec<String>,
}
pub(super) fn enabled_at(file: &std::path::Path) -> bool {
    std::fs::read(file)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<ProviderState>(&bytes).ok())
        .is_some_and(|state| {
            state.plugins.iter().any(|p| {
                p.id == PLUGIN
                    && p.enabled
                    && p.manifest.as_ref().is_some_and(|m| {
                        m.id == PLUGIN && m.permissions.iter().any(|p| p == "computer.control")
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
    use objc2_foundation::{NSArray, NSString};
    objc2::rc::autoreleasepool(|_| unsafe {
        let class = AnyClass::get(c"NSWorkspace").ok_or("原生应用接口不可用")?;
        let workspace: Retained<AnyObject> = msg_send![class, sharedWorkspace];
        let apps: Retained<NSArray<AnyObject>> = if request["action"] == "list" {
            msg_send![&*workspace, runningApplications]
        } else {
            let running = AnyClass::get(c"NSRunningApplication").ok_or("原生应用接口不可用")?;
            let bundle = NSString::from_str(request["bundleId"].as_str().ok_or("缺少应用标识")?);
            msg_send![running, runningApplicationsWithBundleIdentifier: &*bundle]
        };
        let frontmost: Option<Retained<AnyObject>> = msg_send![&*workspace, frontmostApplication];
        let frontmost_bundle: Option<Retained<NSString>> = frontmost
            .as_ref()
            .and_then(|app| msg_send![&**app, bundleIdentifier]);
        let mut listed = Vec::new();
        for app in apps.to_vec() {
            let policy: isize = msg_send![&*app, activationPolicy];
            if policy != 0 {
                continue;
            }
            let bundle: Option<Retained<NSString>> = msg_send![&*app, bundleIdentifier];
            let name: Option<Retained<NSString>> = msg_send![&*app, localizedName];
            let pid: i32 = msg_send![&*app, processIdentifier];
            let active: Bool = msg_send![&*app, isActive];
            let bundle = bundle.map(|s| s.to_string()).unwrap_or_default();
            let info = json!({"pid":pid,"bundleId":bundle,"name":name.map(|s|s.to_string()).unwrap_or_default(),"active":active.as_bool()});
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
            // Freefall's background lane targets the process, preserving focus.
            if request["action"] == "activate" {
                let activated: Bool = msg_send![&*app, activateWithOptions: 2usize];
                if !activated.as_bool() && !active.as_bool() {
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
