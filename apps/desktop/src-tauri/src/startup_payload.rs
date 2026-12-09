//! Transfer workspace snapshots without materializing a large IPC JSON object.
use flate2::{read::GzDecoder, write::GzEncoder, Compression};
use serde_json::Value;
use std::io::{BufReader, BufWriter};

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
        let reader = BufReader::with_capacity(64 * 1024, GzDecoder::new(bytes));
        return serde_json::from_reader(reader).map_err(|e| e.to_string());
    }
    serde_json::from_slice(bytes).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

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
