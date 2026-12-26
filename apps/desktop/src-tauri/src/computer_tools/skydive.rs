//! Skydive-style native lane, adapted from Freefall's element-table approach.
//! No subprocess, additional model, or separately installed runtime is required.
//! See plugins/skydive/THIRD_PARTY_NOTICES.md for the pinned upstream reference.
use serde_json::{Value, json};

pub(crate) const PLUGIN: &str = "lumo.skydive";
const VOICE_PERMISSION: &str = "skydive.voice";

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(super) struct Policy {
    pub enabled: bool,
    pub background_only: bool,
    revision: Option<String>,
    voice_enabled: bool,
}
impl Policy {
    fn from_state(state: &Value) -> Result<Self, String> {
        let mut matches = state["plugins"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|p| p["id"] == PLUGIN);
        let Some(plugin) = matches.next() else {
            return Ok(Self::default());
        };
        if matches.next().is_some() {
            return Err("Skydive 安装记录重复，请检查插件设置".into());
        }
        let settings = &plugin["settings"];
        if !settings.is_null() && !settings.is_object() {
            return Err("Skydive 执行设置无效，请重新保存设置".into());
        }
        let background_only = match settings.get("backgroundOnly") {
            None => false,
            Some(Value::Bool(value)) => *value,
            _ => return Err("Skydive 后台设置必须为开关值，请重新保存设置".into()),
        };
        let revision = match settings.get("backgroundOnlyRevision") {
            None => None,
            Some(Value::String(value)) if !value.is_empty() && value.len() <= 128 => {
                Some(value.clone())
            }
            _ => return Err("Skydive 执行设置版本无效，请重新保存设置".into()),
        };
        let enabled = plugin["enabled"] == true
            && plugin["manifest"]["id"] == PLUGIN
            && plugin["manifest"]["permissions"]
                .as_array()
                .is_some_and(|ps| {
                    ps.iter().all(Value::is_string) && ps.iter().any(|v| v == "computer.control")
                });
        let manifest = &plugin["manifest"];
        let voice_enabled = enabled
            && manifest["permissions"]
                .as_array()
                .is_some_and(|ps| ps.iter().any(|v| v == VOICE_PERMISSION))
            && manifest["contributes"].get("agentTools").is_none()
            && crate::storage::validate_plugin_compatibility(manifest).is_ok();
        Ok(Self {
            enabled,
            background_only,
            revision,
            voice_enabled,
        })
    }
    pub fn preflight(&self, method: &str, args: &Value) -> Result<(), String> {
        if !self.background_only {
            return Ok(());
        }
        let action = method.strip_prefix("computer_").unwrap_or(method);
        if action == "activate" || action == "open-activate" {
            return Err(
                "已开启仅后台执行，不能把应用切换到前台；可在 Skydive 权限与设置中关闭此限制"
                    .into(),
            );
        }
        if action == "screenshot" && args.get("bundleId").is_none() {
            return Err(
                "已开启仅后台执行，不读取用户主屏幕；请用 computer_snapshot 读取目标应用界面"
                    .into(),
            );
        }
        if args["backend"] == "computer-use" {
            return Err("已开启仅后台执行，不能使用 Computer Use 前台路径".into());
        }
        if action == "key"
            && args["modifiers"]
                .as_array()
                .is_some_and(|values| !values.is_empty())
        {
            return Err(
                "仅后台执行不发送带修饰键的快捷键；请优先使用目标控件操作，或关闭此限制".into(),
            );
        }
        if action != "apps" && !self.enabled {
            return Err(
                "仅后台执行设置仍生效；请启用 Skydive 或关闭该设置，不会自动改用前台路径".into(),
            );
        }
        Ok(())
    }
    pub fn route(&self, action: &str, native: bool) -> Result<(), String> {
        if self.background_only && action != "apps" && !native {
            return Err(
                "仅后台执行需要原生后台路径，请重新读取 Skydive 快照；不会切换到前台执行".into(),
            );
        }
        Ok(())
    }
    pub fn recheck(&self, file: &std::path::Path) -> Result<(), String> {
        if *self != policy_at(file)? {
            return Err(
                "Skydive 执行设置或启用状态已变化，当前操作已停止；请重新观察后发起操作".into(),
            );
        }
        Ok(())
    }
    pub fn mode(&self) -> &'static str {
        if self.background_only {
            "background-only"
        } else {
            "unrestricted"
        }
    }
}

// Reuse the small authorization projection, bound to the exact file generation
// (including Unix ctime). Every call and pre-write check re-stats the file; no
// TTL is involved, and same-size/mtime in-place revocations invalidate it too.
pub(crate) fn enabled_at(file: &std::path::Path) -> bool {
    policy_at(file).is_ok_and(|policy| policy.enabled)
}

pub(crate) fn require_voice(file: &std::path::Path) -> Result<(), String> {
    if !policy_at(file)?.voice_enabled {
        return Err("请升级并启用支持语音指令的 Skydive 插件。".into());
    }
    Ok(())
}
pub(super) fn policy_at(file: &std::path::Path) -> Result<Policy, String> {
    #[cfg(unix)]
    let state = crate::plugin_authorization::read(file);
    // Skydive executes only on macOS. Keep fresh reads on platforms without
    // the Unix change-time generation used by this projection.
    #[cfg(not(unix))]
    let state = std::fs::read(file)
        .map_err(|e| e.to_string())
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).map_err(|e| e.to_string()));
    Policy::from_state(&state.map_err(|_| "无法读取 Skydive 执行设置，当前操作未执行".to_string())?)
}

#[cfg(target_os = "macos")]
pub(super) fn resolve_application(name: &str) -> Option<String> {
    use objc2::{
        msg_send,
        rc::Retained,
        runtime::{AnyClass, AnyObject},
    };
    use objc2_foundation::{NSString, NSURL};
    use std::{collections::BTreeSet, path::PathBuf};

    let bundle_id = |url: &NSURL| unsafe {
        let bundle = AnyClass::get(c"NSBundle")?;
        let bundle: Option<Retained<AnyObject>> = msg_send![bundle, bundleWithURL: url];
        let id: Option<Retained<NSString>> = msg_send![&*bundle?, bundleIdentifier];
        id.map(|id| id.to_string())
    };
    let browser = matches!(
        name.to_ascii_lowercase().as_str(),
        "浏览器" | "默认浏览器" | "browser" | "the browser" | "default browser"
    );
    objc2::rc::autoreleasepool(|_| {
        if browser {
            // Resolve the user's registered handler without opening this URL.
            let workspace = AnyClass::get(c"NSWorkspace")?;
            let url = NSURL::URLWithString(&NSString::from_str("https://example.invalid/"))?;
            let workspace: Retained<AnyObject> = unsafe { msg_send![workspace, sharedWorkspace] };
            let app: Option<Retained<NSURL>> =
                unsafe { msg_send![&*workspace, URLForApplicationToOpenURL: &*url] };
            return app.as_deref().and_then(bundle_id);
        }

        let list = workspace(&json!({"action":"list"})).ok()?;
        let mut matches = BTreeSet::new();
        for app in list["apps"].as_array()? {
            if app["name"]
                .as_str()
                .is_some_and(|value| value.eq_ignore_ascii_case(name))
            {
                if let Some(id) = app["bundleId"].as_str().filter(|value| !value.is_empty()) {
                    matches.insert(id.to_owned());
                }
            }
        }
        let filename = match name {
            "计算器" => "Calculator",
            "日历" => "Calendar",
            "备忘录" => "Notes",
            "提醒事项" => "Reminders",
            "邮件" => "Mail",
            "终端" => "Terminal",
            _ => name,
        };
        let roots = [
            "/Applications",
            "/System/Applications",
            "/System/Applications/Utilities",
        ]
        .into_iter()
        .map(PathBuf::from)
        .chain(std::env::var_os("HOME").map(|home| PathBuf::from(home).join("Applications")));
        for root in roots {
            let path = root.join(format!("{filename}.app"));
            if path.is_dir() {
                let url = NSURL::fileURLWithPath(&NSString::from_str(path.to_str()?));
                if let Some(id) = bundle_id(&url) {
                    matches.insert(id);
                }
            }
        }
        if matches.len() == 1 {
            matches.pop_first()
        } else {
            None
        }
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
        if request["uniqueTarget"] == true {
            let bundle = request["bundleId"].as_str().ok_or("缺少应用标识")?;
            let count = apps
                .iter()
                .filter(|app| {
                    let value: Option<Retained<NSString>> = msg_send![&***app, bundleIdentifier];
                    value.is_some_and(|value| value.to_string() == bundle)
                })
                .take(2)
                .count();
            if count > 1 {
                return Err("有多个同标识的运行实例，无法确认唯一目标应用".into());
            }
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

#[cfg(target_os = "macos")]
pub(super) fn open_background(
    bundle: &str,
    finish: impl Fn(Result<i32, String>) + 'static,
) -> Result<(), String> {
    use block2::RcBlock;
    use objc2::{
        msg_send,
        rc::Retained,
        runtime::{AnyClass, AnyObject, Bool},
    };
    use objc2_foundation::{NSError, NSString, NSURL};

    let workspace = AnyClass::get(c"NSWorkspace").ok_or("原生应用接口不可用")?;
    let config = AnyClass::get(c"NSWorkspaceOpenConfiguration").ok_or("原生应用打开配置不可用")?;
    let identifier = NSString::from_str(bundle);
    unsafe {
        let running = AnyClass::get(c"NSRunningApplication").ok_or("原生应用接口不可用")?;
        let apps: Retained<objc2_foundation::NSArray<AnyObject>> =
            msg_send![running, runningApplicationsWithBundleIdentifier: &*identifier];
        match apps.to_vec().as_slice() {
            [application] => {
                let pid: i32 = msg_send![&**application, processIdentifier];
                if pid > 0 {
                    finish(Ok(pid));
                    return Ok(());
                }
            }
            [] => {}
            _ => return Err("有多个同标识的运行实例，无法确认唯一目标应用".into()),
        }
        let workspace: Retained<AnyObject> = msg_send![workspace, sharedWorkspace];
        let url: Option<Retained<NSURL>> =
            msg_send![&*workspace, URLForApplicationWithBundleIdentifier: &*identifier];
        let url = url.ok_or("没有找到这个 bundleId 对应的已安装应用")?;
        let configuration: Retained<AnyObject> = msg_send![config, configuration];
        let _: () = msg_send![&*configuration, setActivates: Bool::NO];
        let _: () = msg_send![&*configuration, setCreatesNewApplicationInstance: Bool::NO];
        let completion = RcBlock::new(move |application: *mut AnyObject, error: *mut NSError| {
            if application.is_null() || !error.is_null() {
                finish(Err("系统未确认后台打开结果，请先查询应用状态".into()));
            } else {
                let pid: i32 = msg_send![&*application, processIdentifier];
                if pid > 0 {
                    finish(Ok(pid));
                } else {
                    finish(Err("无法确认后台打开的进程，请先查询应用状态".into()));
                }
            }
        });
        let _: () = msg_send![&*workspace, openApplicationAtURL: &*url, configuration: &*configuration, completionHandler: &*completion];
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn plugin() -> Value {
        json!({"plugins":[{"id":PLUGIN,"enabled":true,"manifest":{"id":PLUGIN,"permissions":["computer.control"]}}]})
    }
    #[test]
    fn background_is_opt_in_and_does_not_change_unrestricted_routes() {
        let policy = Policy::from_state(&plugin()).unwrap();
        assert!(policy.enabled);
        assert!(!policy.background_only);
        for method in ["activate", "screenshot", "fill", "key"] {
            assert!(
                policy
                    .preflight(method, &json!({"backend":"computer-use"}))
                    .is_ok()
            );
            assert!(policy.route(method, false).is_ok());
        }
        assert_eq!(
            Policy::from_state(&json!({"plugins":[]})).unwrap(),
            Policy::default()
        );
    }
    #[test]
    fn strict_policy_refuses_foreground_routes_and_stays_active_when_disabled() {
        let mut state = plugin();
        state["plugins"][0]["settings"] = json!({"backgroundOnly":true});
        let policy = Policy::from_state(&state).unwrap();
        for action in [
            "activate",
            "open-activate",
            "computer_activate",
            "screenshot",
        ] {
            assert!(policy.preflight(action, &json!({})).is_err());
        }
        assert!(
            policy
                .preflight("fill", &json!({"backend":"computer-use"}))
                .is_err()
        );
        assert!(policy.route("fill", false).is_err());
        assert!(policy.route("fill", true).is_ok());
        assert!(policy.preflight("key", &json!({"key":"right"})).is_ok());
        assert!(
            policy
                .preflight("key", &json!({"key":"s","modifiers":["command"]}))
                .is_err()
        );
        assert!(policy.preflight("snapshot", &json!({})).is_ok());
        state["plugins"][0]["enabled"] = json!(false);
        let disabled = Policy::from_state(&state).unwrap();
        assert!(disabled.background_only);
        assert!(disabled.preflight("fill", &json!({})).is_err());
        assert!(disabled.preflight("apps", &json!({})).is_ok());
    }
    #[test]
    fn invalid_settings_and_duplicate_records_do_not_reduce_restrictions() {
        for setting in [
            json!(true),
            json!({"backgroundOnly":"true"}),
            json!({"backgroundOnly":null}),
            json!({"backgroundOnlyRevision":42}),
        ] {
            let mut state = plugin();
            state["plugins"][0]["settings"] = setting;
            assert!(Policy::from_state(&state).is_err());
        }
        let mut state = plugin();
        let duplicate = state["plugins"][0].clone();
        state["plugins"].as_array_mut().unwrap().push(duplicate);
        assert!(Policy::from_state(&state).is_err());
    }
    #[test]
    fn policy_change_and_round_trip_toggle_invalidate_a_waiting_operation() {
        let dir = std::env::temp_dir().join(format!("lumo-policy-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("workspace.json");
        let mut state = plugin();
        state["plugins"][0]["settings"] =
            json!({"backgroundOnly":false,"backgroundOnlyRevision":"a"});
        crate::storage::save(&file, &state).unwrap();
        let waiting = policy_at(&file).unwrap();
        assert!(waiting.recheck(&file).is_ok());
        state["plugins"][0]["settings"] =
            json!({"backgroundOnly":true,"backgroundOnlyRevision":"b"});
        crate::storage::save(&file, &state).unwrap();
        assert!(waiting.recheck(&file).is_err());
        state["plugins"][0]["settings"] =
            json!({"backgroundOnly":false,"backgroundOnlyRevision":"c"});
        crate::storage::save(&file, &state).unwrap();
        assert!(waiting.recheck(&file).is_err());
        assert!(!policy_at(&file).unwrap().background_only);
        std::fs::write(&file, "broken").unwrap();
        assert!(policy_at(&file).is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn same_size_settings_change_with_restored_mtime_is_observed() {
        let dir =
            std::env::temp_dir().join(format!("lumo-policy-generation-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("workspace.json");
        let mut state = plugin();
        state["plugins"][0]["settings"] = json!({"backgroundOnly":false});
        let original = state.to_string();
        std::fs::write(&file, &original).unwrap();
        assert!(!policy_at(&file).unwrap().background_only);
        let modified = std::fs::metadata(&file).unwrap().modified().unwrap();
        let updated = original.replace("\"backgroundOnly\":false", "\"backgroundOnly\":true ");
        assert_eq!(original.len(), updated.len());
        std::fs::write(&file, updated).unwrap();
        std::fs::File::options()
            .write(true)
            .open(&file)
            .unwrap()
            .set_times(std::fs::FileTimes::new().set_modified(modified))
            .unwrap();
        assert!(policy_at(&file).unwrap().background_only);
        std::fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn provider_projection_is_fresh_and_ignores_unrelated_state() {
        let file =
            std::env::temp_dir().join(format!("lumo-skydive-state-{}.json", uuid::Uuid::new_v4()));
        let mut data = json!({"plugins":[{"id":PLUGIN,"enabled":true,"manifest":{"id":PLUGIN,"permissions":["computer.control"]}}],
            "sessions":[{"id":"other","messages":["x".repeat(1_000_000)]}],"unrelated":{"array":[false,null,1,{"nested":"data"}]}});
        std::fs::write(&file, data.to_string()).unwrap();
        assert!(policy_at(&file).unwrap().enabled);
        assert!(require_voice(&file).is_err());
        data["plugins"][0]["manifest"]["permissions"] = json!(["computer.control", VOICE_PERMISSION]);
        std::fs::write(&file, data.to_string()).unwrap();
        assert!(require_voice(&file).is_ok());
        data["plugins"][0]["enabled"] = json!(false);
        std::fs::write(&file, data.to_string()).unwrap();
        assert!(require_voice(&file).is_err());
        data["plugins"][0]["enabled"] = json!(true);
        data["plugins"][0]["manifest"]["permissions"] = json!([VOICE_PERMISSION]);
        std::fs::write(&file, data.to_string()).unwrap();
        assert!(require_voice(&file).is_err());
        data["plugins"][0]["manifest"]["permissions"] = json!(["computer.control", VOICE_PERMISSION]);
        std::fs::write(&file, data.to_string()).unwrap();
        assert!(require_voice(&file).is_ok());
        // Same size and mtime must not hide a revocation.
        let on = data
            .to_string()
            .replace("\"enabled\":true", "\"enabled\":true ");
        let off = data
            .to_string()
            .replace("\"enabled\":true", "\"enabled\":false");
        assert_eq!(on.len(), off.len());
        std::fs::write(&file, &on).unwrap();
        assert!(require_voice(&file).is_ok());
        let modified = std::fs::metadata(&file).unwrap().modified().unwrap();
        std::fs::write(&file, &off).unwrap();
        std::fs::File::options()
            .write(true)
            .open(&file)
            .unwrap()
            .set_times(std::fs::FileTimes::new().set_modified(modified))
            .unwrap();
        assert!(require_voice(&file).is_err());
        std::fs::write(&file, b"{broken").unwrap();
        assert!(require_voice(&file).is_err());
        std::fs::remove_file(&file).unwrap();
        assert!(require_voice(&file).is_err());
    }
}
