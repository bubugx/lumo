//! Inbound OAuth MCP is separate from the outbound MCP OAuth client. This
//! module owns grants and adapts approved operations to the existing host.
mod auth;
mod authority;
mod commands;
mod http;
mod tools;
mod proposal_test;
pub use proposal_test::*;
pub(crate) use authority::policy as authority_policy;
pub use commands::*;
