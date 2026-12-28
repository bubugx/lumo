use percent_encoding::{utf8_percent_encode, AsciiSet, NON_ALPHANUMERIC};
use serde_json::{json, Value};

const ID: &AsciiSet = &NON_ALPHANUMERIC
    .remove(b'-')
    .remove(b'_')
    .remove(b'.')
    .remove(b'~');

fn page_link(value: &mut Value, path: &str) {
    if let Some(object) = value.as_object_mut() {
        object.insert("openUrl".into(), json!(format!("lumo://open/{path}")));
    }
}

fn record_url(path: &str, id: Option<&str>) -> Option<String> {
    let id = id.filter(|id| !id.is_empty() && !id.chars().any(char::is_control))?;
    Some(format!(
        "lumo://open/{path}/{}",
        utf8_percent_encode(id, ID)
    ))
}

fn record_link(value: &mut Value, path: &str, id: Option<String>) {
    if let (Some(object), Some(url)) = (value.as_object_mut(), record_url(path, id.as_deref())) {
        object.insert("openUrl".into(), json!(url));
    }
}

fn field_link(value: &mut Value, path: &str, field: &str) {
    let id = value[field].as_str().map(str::to_owned);
    record_link(value, path, id);
}

fn record_list(value: &mut Value, collection: &str, path: &str, field: &str) {
    if let Some(items) = value.get_mut(collection).and_then(Value::as_array_mut) {
        for item in items {
            field_link(item, path, field);
        }
    }
}

pub(super) fn work_url(work: &Value) -> Option<String> {
    match work["kind"].as_str() {
        Some("session") => record_url("session", work["sessionId"].as_str()),
        Some("task") if work["status"] != "deleted" => record_url("task", work["id"].as_str()),
        _ => None,
    }
}

fn work_link(work: &mut Value) {
    if let Some(url) = work_url(work) {
        work["openUrl"] = json!(url);
    }
}

fn resource_link(resource: &mut Value) {
    if let Some(kind @ ("rule" | "skill" | "mcp" | "knowledge")) = resource["kind"].as_str() {
        field_link(resource, &format!("settings/{kind}"), "id");
    }
}

pub(crate) fn tool_result(tool: &str, mut value: Value) -> Value {
    match tool {
        "task_inbox_list" | "role_list" | "schedule_list" | "plugin_list" => {
            let path = match tool {
                "task_inbox_list" => "task",
                "role_list" => "role",
                "schedule_list" => "schedule",
                _ => "settings/plugins",
            };
            page_link(&mut value, path);
            record_list(&mut value, "items", path, "id");
        }
        "task_inbox_update" if value["source"]["id"] == "deleted" => {
            page_link(&mut value, "task");
        }
        "task_inbox_get" | "task_inbox_propose" | "task_inbox_update" => {
            field_link(&mut value, "task", "id");
        }
        "task_inbox_defaults_get" | "task_inbox_defaults_save" => {
            page_link(&mut value, "task-defaults");
        }
        "role_get" | "role_create" | "role_update" => {
            let id = value["role"]["id"].as_str().map(str::to_owned);
            record_link(&mut value, "role", id);
        }
        "session_list" => record_list(&mut value, "items", "session", "id"),
        "session_search" => record_list(&mut value, "items", "session", "sessionId"),
        "session_get" | "session_create" | "session_update" => {
            let id = value["session"]["id"].as_str().map(str::to_owned);
            record_link(&mut value, "session", id);
        }
        "schedule_get" | "schedule_create" | "schedule_update" => {
            field_link(&mut value, "schedule", "id");
        }
        "project_list" | "lumo_projects" => record_list(&mut value, "items", "project", "id"),
        "project_get" | "project_create" | "project_update" => {
            field_link(&mut value, "project", "id");
        }
        "lumo_project_setup" => field_link(&mut value, "project", "workspaceId"),
        "lumo_roles" => {
            page_link(&mut value, "role");
            record_list(&mut value, "roles", "role", "id");
        }
        "lumo_task" => {
            if let Some(items) = value.get_mut("items").and_then(Value::as_array_mut) {
                for item in items {
                    work_link(item);
                }
                page_link(&mut value, "task");
            } else {
                work_link(&mut value);
            }
        }
        "lumo_dispatch" => work_link(&mut value),
        "lumo_continue" => {
            if let Some(work) = value.get_mut("work") {
                work_link(work);
            }
        }
        "lumo_team_dispatch" => field_link(&mut value, "session", "sessionId"),
        "lumo_find_work" => {
            if let Some(tasks) = value.get_mut("tasks") {
                record_list(tasks, "items", "task", "id");
            }
            if let Some(sessions) = value.get_mut("sessions") {
                record_list(sessions, "items", "session", "id");
            }
        }
        "resource_list" => {
            if let Some(items) = value.get_mut("items").and_then(Value::as_array_mut) {
                for item in items {
                    resource_link(item);
                }
            }
        }
        "resource_get"
        | "resource_create"
        | "resource_update"
        | "resource_import"
        | "resource_save_knowledge" => resource_link(&mut value),
        "account_list" | "account_health" => page_link(&mut value, "settings/agents"),
        "notification_channel_list" | "notification_channel_get" | "notification_channel_save" => {
            page_link(&mut value, "settings/notifications");
        }
        "plugin_set_enabled" | "plugin_install" => {
            field_link(&mut value, "settings/plugins", "id");
        }
        _ => {}
    }
    format_result(value)
}

pub(super) fn format_result(value: Value) -> Value {
    #[cfg(feature = "desktop")]
    return crate::browser_tools::tool_result(value);
    #[cfg(not(feature = "desktop"))]
    return json!({"content":[{"type":"text","text":value.to_string()}]});
}

#[cfg(test)]
mod tests {
    use super::*;

    fn payload(tool: &str, value: Value) -> Value {
        let result = tool_result(tool, value);
        serde_json::from_str(result["content"][0]["text"].as_str().unwrap()).unwrap()
    }

    #[test]
    fn app_links_use_real_record_ids_and_leave_receipt_fields_intact() {
        let result = payload(
            "task_inbox_list",
            json!({"total":2,"items":[{"id":"qa/12#验收","title":"同名","stage":"review"},{"id":"other","title":"同名","stage":"ready"}]}),
        );
        assert_eq!(result["openUrl"], "lumo://open/task");
        assert_eq!(result["total"], 2);
        assert_eq!(result["items"][0]["stage"], "review");
        assert_eq!(
            result["items"][0]["openUrl"],
            "lumo://open/task/qa%2F12%23%E9%AA%8C%E6%94%B6"
        );
        assert_eq!(result["items"][1]["openUrl"], "lumo://open/task/other");
        for (tool, response, href) in [
            (
                "session_get",
                json!({"session":{"id":"chat"}}),
                "lumo://open/session/chat",
            ),
            (
                "role_get",
                json!({"role":{"id":"reviewer"}}),
                "lumo://open/role/reviewer",
            ),
            (
                "schedule_get",
                json!({"id":"plan"}),
                "lumo://open/schedule/plan",
            ),
            (
                "task_inbox_defaults_get",
                json!({"revision":3}),
                "lumo://open/task-defaults",
            ),
        ] {
            assert_eq!(payload(tool, response)["openUrl"], href);
        }
    }

    #[test]
    fn deleted_work_and_unrelated_tool_payloads_have_no_record_link() {
        let deleted = json!({"id":"removed","kind":"task","status":"deleted"});
        assert_eq!(payload("lumo_task", deleted.clone()), deleted);
        let plugin = json!({"id":"other","items":[{"id":"tool-data"}]});
        assert_eq!(payload("plugin_example", plugin.clone()), plugin);
    }
}
