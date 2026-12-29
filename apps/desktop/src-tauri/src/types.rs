// Wire definitions are generated from packages/protocol/native-schema.json.
include!("native_wire.rs");

fn serialize_execution_profile<S: serde::Serializer>(
    profile: &Option<Profile>,
    serializer: S,
) -> Result<S::Ok, S::Error> {
    // The gateway receives these at launch. Persist the execution's profile metadata only.
    if let Some(profile) = profile
        .as_ref()
        .filter(|profile| !profile.headers.is_empty())
    {
        let mut metadata = profile.clone();
        metadata.headers.clear();
        return Some(metadata).serialize(serializer);
    }
    profile.serialize(serializer)
}

pub(crate) fn model_header_secrets(profile: Option<&Profile>) -> Vec<String> {
    profile
        .into_iter()
        .flat_map(|profile| &profile.headers)
        .flat_map(|(name, value)| {
            let trimmed = value.trim_matches([' ', '\t']);
            let credential = if name.eq_ignore_ascii_case("authorization") {
                trimmed
                    .split_once([' ', '\t'])
                    .map(|(_, credential)| credential.trim_start_matches([' ', '\t']))
            } else {
                None
            };
            [
                Some(value.as_str()),
                (trimmed != value).then_some(trimmed),
                credential,
            ]
            .into_iter()
            .flatten()
            .filter(|value| !value.trim_matches([' ', '\t']).is_empty())
            .map(str::to_owned)
        })
        .collect()
}

impl std::fmt::Debug for Profile {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("Profile")
            .field("id", &self.id)
            .field("name", &self.name)
            .field("protocol", &self.protocol)
            .field("base_url", &self.base_url)
            .field("model", &self.model)
            .field("has_key", &self.has_key)
            .finish_non_exhaustive()
    }
}

impl PermissionMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Ask => "ask",
            Self::Auto => "auto",
            Self::Full => "full",
        }
    }

    pub fn codex(self) -> (&'static str, &'static str) {
        match self {
            Self::Ask => ("untrusted", "workspace-write"),
            Self::Auto => ("on-request", "workspace-write"),
            Self::Full => ("never", "danger-full-access"),
        }
    }
    pub fn claude(self) -> &'static str {
        match self {
            Self::Ask => "default",
            Self::Auto => "acceptEdits",
            Self::Full => "bypassPermissions",
        }
    }
}
