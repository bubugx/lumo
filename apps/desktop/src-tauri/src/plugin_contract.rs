//! Compile the same plugin contract used by publication and build tooling.
use serde::Deserialize;
use std::sync::OnceLock;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Contract {
    pub api_version: u64,
    pub permissions: Vec<String>,
    #[cfg(feature = "desktop")]
    pub process_targets: Vec<String>,
    pub limits: Limits,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Limits {
    pub asset_bytes: usize,
    pub icon_bytes: usize,
    pub archive_bytes: usize,
    pub expanded_bytes: u64,
    pub entries: usize,
}

pub(crate) fn contract() -> &'static Contract {
    static CONTRACT: OnceLock<Contract> = OnceLock::new();
    CONTRACT.get_or_init(|| {
        serde_json::from_str(include_str!(
            "../../../../packages/protocol/plugin-contract.json"
        ))
        .expect("bundled plugin contract must be valid")
    })
}

pub(crate) fn process_asset(name: &str) -> bool {
    name.strip_prefix("process-")
        .and_then(|suffix| {
            suffix
                .parse::<usize>()
                .ok()
                .filter(|index| index.to_string() == suffix)
        })
        .is_some()
}
