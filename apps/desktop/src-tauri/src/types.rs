// Wire definitions are generated from packages/protocol/native-schema.json.
include!("native_wire.rs");

impl PermissionMode {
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
