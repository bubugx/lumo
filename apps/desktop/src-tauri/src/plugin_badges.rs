use serde_json::Value;
use std::{collections::BTreeMap, sync::Mutex};
use tauri::{AppHandle, Emitter, Manager, Runtime, State, Webview};

pub(crate) const EVENT: &str = "plugin-sidebar-badges";
pub(crate) type Counts = BTreeMap<String, u32>;

#[derive(Default)]
pub(crate) struct Badges(Mutex<Counts>);

fn eligible(plugin: &Value) -> bool {
    let manifest = &plugin["manifest"];
    plugin["enabled"] == true
        && manifest["panel"].is_string()
        && manifest["contributes"]["sidebar"].is_object()
        && manifest["permissions"]
            .as_array()
            .is_some_and(|permissions| permissions.iter().any(|p| p == "sidebar.badge"))
}

fn authorized(snapshot: &Value, id: &str) -> bool {
    snapshot["plugins"]
        .as_array()
        .into_iter()
        .flatten()
        .any(|plugin| plugin["id"] == id && eligible(plugin))
}

impl Badges {
    fn set(&self, id: &str, count: u32) -> Option<Counts> {
        let mut values = self.0.lock().expect("sidebar badge state");
        if values.get(id).copied().unwrap_or(0) == count {
            return None;
        }
        if count == 0 {
            values.remove(id);
        } else {
            values.insert(id.into(), count);
        }
        Some(values.clone())
    }

    pub(crate) fn reconcile<R: Runtime>(&self, app: &AppHandle<R>, snapshot: &Value) {
        let mut values = self.0.lock().expect("sidebar badge state");
        let before = values.len();
        values.retain(|id, _| authorized(snapshot, id));
        if before != values.len() {
            let _ = app.emit_to("main", EVENT, &*values);
        }
    }

    pub(crate) fn catalog_changed<R: Runtime>(&self, app: &AppHandle<R>, id: &str, plugin: &Value) {
        if !eligible(plugin) {
            if let Some(values) = self.set(id, 0) {
                let _ = app.emit_to("main", EVENT, values);
            }
        }
    }
}

pub(crate) async fn update<R: Runtime>(
    app: &AppHandle<R>,
    id: &str,
    count: u32,
    background: Option<&str>,
) -> Result<(), String> {
    let hub = app.state::<crate::Hub>();
    let _lock = hub.save_lock.lock().await;
    let (file, host) = (hub.file.clone(), hub.host.clone());
    let snapshot = tauri::async_runtime::spawn_blocking(move || {
        let persisted = crate::plugin_authorization::read(&file)?;
        if host.validate_projection(&persisted).is_ok() {
            return Ok(persisted);
        }
        crate::host_snapshot::load_headers(&file, &host)
    })
    .await
    .map_err(|error| error.to_string())??;
    if let Some(release) = background {
        crate::plugin_background::authorize_origin(&snapshot, id, release)?;
    }
    if !authorized(&snapshot, id) {
        return Err("插件需启用左侧入口并声明 sidebar.badge 权限".into());
    }
    // Publish under the save lock so an older badge cannot arrive after a clear.
    if let Some(values) = app.state::<Badges>().set(id, count) {
        let _ = app.emit_to("main", EVENT, values);
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn plugin_sidebar_set_badge(
    view: Webview,
    app: AppHandle,
    plugin_id: String,
    count: u32,
) -> Result<(), String> {
    if view.label() != "main" {
        return Err("徽标仅接受宿主认证的插件调用".into());
    }
    update(&app, &plugin_id, count, None).await
}

#[tauri::command]
pub(crate) fn plugin_sidebar_badges(
    view: Webview,
    badges: State<'_, Badges>,
) -> Result<Counts, String> {
    if view.label() != "main" {
        return Err("徽标仅供主工作台读取".into());
    }
    Ok(badges.0.lock().expect("sidebar badge state").clone())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_enabled_sidebar_plugins_can_own_badges_and_zero_clears_only_the_caller() {
        let mut data = json!({"plugins":[{"id":"one","enabled":true,"manifest":{
            "panel":"panel.html","contributes":{"sidebar":{"id":"one"}},"permissions":["sidebar.badge"]
        }}]});
        assert!(authorized(&data, "one"));
        assert!(!authorized(&data, "two"));
        data["plugins"][0]["enabled"] = json!(false);
        assert!(!authorized(&data, "one"));
        data["plugins"][0]["enabled"] = json!(true);
        data["plugins"][0]["manifest"]["contributes"] = json!({"tool":{"id":"one"}});
        assert!(!authorized(&data, "one"));

        let badges = Badges::default();
        assert_eq!(
            badges.set("one", 1),
            Some(Counts::from([("one".into(), 1)]))
        );
        assert_eq!(badges.set("one", 1), None);
        badges.set("two", 7);
        assert_eq!(
            badges.set("one", 0),
            Some(Counts::from([("two".into(), 7)]))
        );
    }
}
