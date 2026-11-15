//! Serialize on the blocking pool and transfer JSON as bytes, avoiding a large
//! JavaScript object response in the native IPC callback.
use serde_json::Value;
pub fn encode(snapshot: &Value) -> Result<Vec<u8>,String> {
    serde_json::to_vec(snapshot).map_err(|e|e.to_string())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn binary_snapshot_preserves_unicode_nulls_and_large_histories() {
        let data=serde_json::json!({"sessions":[{"id":"日本語-中文-👩‍💻","messages":[{"text":"本地消息，不能截断。".repeat(20000),"value":null}]}],"plugins":[],"cursor":9007199254740991u64});
        let bytes=encode(&data).unwrap();
        let restored:Value=serde_json::from_slice(&bytes).unwrap();
        assert_eq!(restored,data);
    }
}
