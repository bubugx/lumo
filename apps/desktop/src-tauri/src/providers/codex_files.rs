//! Codex sends proposed paths on item notifications, separately from approval.
//! Retain only a bounded, one-shot display preview, never the patch or file body.
use serde_json::Value;
use std::collections::VecDeque;
use std::path::{Component, Path};

type Key = (String, String, String);

#[derive(Default)]
pub(crate) struct Previews(VecDeque<(Key, String)>);

fn key(data: &Value, item_id: &Value) -> Option<Key> {
    let id = |value: &Value| {
        value
            .as_str()
            .filter(|s| !s.trim().is_empty() && s.len() <= 256)
            .map(str::to_owned)
    };
    Some((id(&data["threadId"])?, id(&data["turnId"])?, id(item_id)?))
}

impl Previews {
    pub(super) fn observe(&mut self, method: &str, data: &Value, cwd: &str) {
        let (id, changes) = if method == "item/fileChange/patchUpdated" {
            (&data["itemId"], &data["changes"])
        } else {
            (&data["item"]["id"], &data["item"]["changes"])
        };
        let Some(key) = key(data, id) else { return };
        // A replacement (including an empty patch) invalidates the old preview.
        self.0.retain(|(k, _)| k != &key);
        if method == "item/completed" {
            return;
        }
        let Some(changes) = changes.as_array() else {
            return;
        };
        let lines: Vec<_> = changes
            .iter()
            .take(5)
            .filter_map(|change| line(change, cwd))
            .collect();
        if lines.is_empty() {
            return;
        }
        if self.0.len() >= 16 {
            self.0.pop_front();
        }
        let preview = format!(
            "apply_patch ({}/{})\n{}",
            lines.len(),
            changes.len(),
            lines.join("\n")
        );
        self.0.push_back((key, preview));
    }

    pub(super) fn take(&mut self, data: &Value) -> Option<String> {
        let key = key(data, &data["itemId"])?;
        let index = self.0.iter().position(|(k, _)| k == &key)?;
        self.0.remove(index).map(|(_, preview)| preview)
    }
}

fn line(change: &Value, cwd: &str) -> Option<String> {
    let path = display_path(change["path"].as_str()?, cwd)?;
    let kind = &change["kind"];
    Some(match kind["type"].as_str()? {
        "add" => format!("+ {path}"),
        "delete" => format!("- {path}"),
        "update" => match kind.get("move_path").or_else(|| kind.get("movePath")) {
            None | Some(Value::Null) => format!("~ {path}"),
            Some(to) => format!("{path} → {}", display_path(to.as_str()?, cwd)?),
        },
        _ => return None,
    })
}

// Pure display logic: targets can be new files, so do not probe the filesystem.
fn display_path(raw: &str, cwd: &str) -> Option<String> {
    let path = dunce::simplified(Path::new(raw));
    let relative = path
        .strip_prefix(dunce::simplified(Path::new(cwd)))
        .unwrap_or(path);
    let name = relative.file_name()?.to_str()?;
    let outside = relative
        .components()
        .any(|c| !matches!(c, Component::Normal(_) | Component::CurDir));
    let display = if outside {
        format!("…/{name}")
    } else {
        relative.to_str()?.to_owned()
    };
    (display.len() <= 256
        && !display.chars().any(|c| {
            c.is_control() || matches!(c, '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        }))
    .then_some(display)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn started(id: &str) -> Value {
        json!({"threadId":"t","turnId":"r","item":{"id":id,"changes":[
            {"path":"old","kind":{"type":"delete"},"diff":"private"}
        ]}})
    }

    #[test]
    fn codex_file_approval_requires_exact_one_shot_identity() {
        let mut cache = Previews::default();
        cache.observe("item/started", &started("a"), ".");
        let request = json!({"threadId":"t","turnId":"r","itemId":"a"});
        for field in ["threadId", "turnId", "itemId"] {
            for wrong in [json!("other"), json!(""), Value::Null] {
                let mut unrelated = request.clone();
                unrelated[field] = wrong;
                assert_eq!(cache.take(&unrelated), None);
            }
        }
        assert_eq!(cache.take(&request).unwrap(), "apply_patch (1/1)\n- old");
        assert_eq!(cache.take(&request), None);
        cache.observe("item/started", &started("a"), ".");
        cache.observe("item/completed", &started("a"), ".");
        assert_eq!(cache.take(&request), None);
    }

    #[test]
    fn codex_file_approval_replaces_paths_and_bounds_retained_data() {
        let mut cache = Previews::default();
        for i in 0..17 {
            cache.observe("item/started", &started(&i.to_string()), ".");
        }
        assert_eq!(cache.0.len(), 16);
        assert_eq!(
            cache.take(&json!({"threadId":"t","turnId":"r","itemId":"0"})),
            None
        );
        let mut update = json!({"threadId":"t","turnId":"r","itemId":"1","changes":[
            {"kind":{"type":"update","move_path":"new"},"path":"src","diff":"private"},
            {"kind":{"type":"add"},"path":"docs/资料 with spaces"},
            {"kind":{"type":"update"},"path":"../sensitive/name"},
            {"kind":{"type":"delete"},"path":"bad\nname"},
            {"kind":{"type":"add"},"path":"x".repeat(257)},
            {"kind":{"type":"add"},"path":"sixth"}
        ]});
        cache.observe("item/fileChange/patchUpdated", &update, ".");
        assert_eq!(
            cache.take(&update).unwrap(),
            "apply_patch (3/6)\nsrc → new\n+ docs/资料 with spaces\n~ …/name"
        );
        update["itemId"] = json!("2");
        update["changes"] = json!([]);
        cache.observe("item/fileChange/patchUpdated", &update, ".");
        assert_eq!(cache.take(&update), None);
    }
}
