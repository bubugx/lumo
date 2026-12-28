use crate::host_store::fingerprint;
use serde_json::json;
use std::sync::LazyLock;

static WRITERS: LazyLock<[tokio::sync::Mutex<()>; 32]> =
    LazyLock::new(|| std::array::from_fn(|_| tokio::sync::Mutex::new(())));

pub(crate) fn writer(common: &str) -> &'static tokio::sync::Mutex<()> {
    let hash = fingerprint(&json!(common.trim_end()));
    let index = usize::from_str_radix(&hash[..2], 16).unwrap_or_default() % WRITERS.len();
    &WRITERS[index]
}
