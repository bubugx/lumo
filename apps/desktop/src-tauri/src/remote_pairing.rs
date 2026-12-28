use std::path::Path;

pub(crate) const PREFERENCE: &str = "remote:collaboration-enabled";
pub(crate) const LEGACY_PREFERENCE: &str = "remote:access-enabled";
pub(crate) const ENABLED: &str = "enabled-v1";
pub(crate) const DISABLED: &str = "disabled-v1";

pub(crate) fn device_channel(channel: &str, kind: &str) -> bool {
    channel == kind
        || channel
            .split_once(':')
            .is_some_and(|(prefix, id)| prefix == kind && uuid::Uuid::parse_str(id).is_ok())
}
pub(crate) fn remote_channel(channel: Option<String>) -> Result<String, String> {
    let channel = channel.unwrap_or_else(|| "desktop".into());
    if !["mobile", "desktop"]
        .iter()
        .any(|kind| device_channel(&channel, kind))
        && !channel
            .strip_prefix("assisted:")
            .is_some_and(|id| uuid::Uuid::parse_str(id).is_ok())
    {
        return Err("连接类型无效".into());
    }
    Ok(channel)
}

pub(crate) fn credential_key(channel: &str) -> String {
    match channel {
        "mobile" => "remote:pairing:mobile".into(),
        "desktop" => "remote:pairing".into(),
        _ => format!("remote:pairing:{channel}"),
    }
}
pub(crate) fn base(server: &str) -> Result<reqwest::Url, String> {
    let url = reqwest::Url::parse(server).map_err(|e| e.to_string())?;
    if url.scheme() != "https"
        && !(url.scheme() == "http"
            && matches!(url.host_str(), Some("127.0.0.1" | "localhost" | "[::1]")))
    {
        return Err("服务地址需要 HTTPS".into());
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("服务地址无效".into());
    }
    Ok(url)
}
pub(crate) fn configured_service() -> &'static str {
    option_env!("VITE_LUMO_API")
        .filter(|value| !value.is_empty())
        .unwrap_or("http://127.0.0.1:4545")
}

pub(crate) fn restore_collaboration(root: &Path) -> bool {
    use crate::credentials::{read, write};
    match read(root, PREFERENCE) {
        Ok(Some(value)) => return value == ENABLED,
        Err(_) => return false,
        Ok(None) => {}
    }

    let previously_enabled = match read(root, LEGACY_PREFERENCE) {
        Ok(Some(value)) => value == ENABLED,
        Ok(None) => ["mobile", "desktop"].into_iter().any(|channel| {
            // Before the access switch existed, a trusted pairing with no
            // scope already had conversation access.
            read(root, &credential_key(channel))
                .ok()
                .flatten()
                .and_then(|value| serde_json::from_str::<serde_json::Value>(&value).ok())
                .is_some_and(|value| {
                    value["trusted"] == true
                        && value["revokePending"] != true
                        && value.get("scope").is_none()
                })
        }),
        Err(_) => false,
    };
    previously_enabled && write(root, PREFERENCE, Some(ENABLED)).is_ok()
}
