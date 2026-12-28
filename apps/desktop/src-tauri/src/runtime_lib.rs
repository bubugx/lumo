#![cfg_attr(not(feature = "desktop"), allow(dead_code))]

#[cfg(feature = "desktop")]
include!("lib.rs");

#[cfg(not(feature = "desktop"))]
include!("server_lib.rs");
