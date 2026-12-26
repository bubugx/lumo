//! Transfer workspace snapshots without materializing a large IPC JSON object.
use flate2::{read::GzDecoder, write::GzEncoder, Compression};
use serde_json::{json, Value};
use std::io::{BufWriter, Read};

pub fn preview(snapshot: &Value, preferred_session: Option<&str>, preferred_workspace: Option<&str>) -> Option<Value> {
    let sessions = snapshot["sessions"].as_array()?;
    let preferred = preferred_session.zip(preferred_workspace).and_then(|(id, workspace)| {
        snapshot["workspaces"].as_array()?.iter().any(|value| value["id"] == workspace)
            .then(|| sessions.iter().find(|session| session["id"] == id && session["workspaceId"] == workspace))
            .flatten()
    });
    let active = preferred
        .or_else(|| sessions.iter().find(|session| session["id"] == snapshot["activeSession"]))
        .filter(|session| session["skydive"] != true)?;
    let messages: Vec<_> = active["messages"].as_array()?.iter().rev().take(8)
        .filter_map(|message| {
            let text = message["blocks"].as_array()?.iter()
                .filter(|block| block["type"] == "text")
                .filter_map(|block| block["text"].as_str())
                .flat_map(|text| text.chars().chain(std::iter::once('\n')))
                .take(1200)
                .collect::<String>();
            (!text.trim().is_empty()).then(|| json!({
                "id":message["id"].as_str().unwrap_or_default(),
                "name":message["name"].as_str().unwrap_or_default(),
                "text":text
            }))
        }).rev().collect();
    let navigation: Vec<_> = sessions.iter()
        .filter(|session| session["skydive"] != true && session["archivedAt"].is_null() && session["scheduleId"].is_null())
        .take(32)
        .map(|session| json!({"id":session["id"],"name":session["name"].as_str().unwrap_or("未命名会话")}))
        .collect();
    Some(json!({"id":active["id"],"name":active["name"].as_str().unwrap_or("未命名会话"),"messages":messages,"navigation":navigation}))
}

pub fn encode(snapshot: &Value, gzip: bool) -> Result<Vec<u8>, String> {
    if !gzip {
        return serde_json::to_vec(snapshot).map_err(|e| e.to_string());
    }
    let encoder = GzEncoder::new(Vec::new(), Compression::fast());
    let mut writer = BufWriter::with_capacity(64 * 1024, encoder);
    serde_json::to_writer(&mut writer, snapshot).map_err(|e| e.to_string())?;
    writer
        .into_inner()
        .map_err(|e| e.to_string())?
        .finish()
        .map_err(|e| e.to_string())
}

pub fn decode(bytes: &[u8]) -> Result<Value, String> {
    if bytes.starts_with(&[0x1f, 0x8b]) {
        let mut json = Vec::new();
        GzDecoder::new(bytes).read_to_end(&mut json).map_err(|e| e.to_string())?;
        return serde_json::from_slice(&json).map_err(|e| e.to_string());
    }
    serde_json::from_slice(bytes).map_err(|e| e.to_string())
}

pub(crate) fn sqlite_json(row: &rusqlite::Row<'_>, index: usize) -> rusqlite::Result<Value> {
    let raw = row.get_ref(index)?;
    let bytes = match raw {
        rusqlite::types::ValueRef::Text(bytes) | rusqlite::types::ValueRef::Blob(bytes) => bytes,
        _ => return Err(rusqlite::Error::InvalidColumnType(index, "JSON".into(), raw.data_type())),
    };
    decode(bytes).map_err(|error| rusqlite::Error::FromSqlConversionFailure(
        index, raw.data_type(), Box::new(std::io::Error::new(std::io::ErrorKind::InvalidData, error)),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preview_prioritizes_requested_session_and_bounds_visible_text() {
        let fixture = json!({"activeSession":"first","workspaces":[{"id":"w"}],"sessions":[
            {"id":"first","name":"First","messages":[{"id":"private","blocks":[{"type":"text","text":"other transcript"}]}]},
            {"id":"latest","workspaceId":"w","name":"Latest","messages":[{"id":"tail","name":"Agent","blocks":[
                {"type":"thought","text":"hidden reasoning"},
                {"type":"text","text":"好".repeat(4000)}
            ]}]}
        ]});
        let small = preview(&fixture, Some("latest"), Some("w")).unwrap();
        assert_eq!(small["id"], "latest");
        assert_eq!(small["messages"][0]["text"].as_str().unwrap().chars().count(), 1200);
        assert_eq!(small["navigation"].as_array().unwrap().len(), 2);
        assert!(!small.to_string().contains("other transcript"));
        assert!(!small.to_string().contains("hidden reasoning"));
        assert_eq!(preview(&fixture, Some("missing"), Some("w")).unwrap()["id"], "first");
        assert_eq!(preview(&fixture, Some("latest"), Some("old")).unwrap()["id"], "first");
    }

    #[test]
    fn binary_snapshot_preserves_unicode_nulls_and_large_histories() {
        let data = serde_json::json!({
            "sessions": [{
                "id": "日本語-中文-👩‍💻",
                "messages": [{"text": "本地消息，不能截断。".repeat(20000), "value": null}]
            }],
            "plugins": [],
            "cursor": 9007199254740991u64
        });
        let raw = encode(&data, false).unwrap();
        let compressed = encode(&data, true).unwrap();
        assert!(compressed.len() < raw.len() / 10);
        assert_eq!(decode(&raw).unwrap(), data);
        assert_eq!(decode(&compressed).unwrap(), data);
        assert!(decode(&compressed[..compressed.len() - 4]).is_err());
    }
}
