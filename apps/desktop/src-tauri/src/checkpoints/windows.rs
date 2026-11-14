//! Windows checkpoint capabilities. The read side is handle-relative; enabling
//! restoration additionally requires private staging, locking and durable moves.
//! These primitives do not grant permission to enter the restore coordinator.
mod admission;
#[cfg(windows)]
mod handles;
#[cfg(windows)]
mod inheritance;
#[cfg(windows)]
mod ledger;
#[cfg(any(windows, test))]
mod ledger_vfs;
#[cfg(windows)]
mod lock;
#[cfg(windows)]
mod mutations;
mod names;
mod permissions;
#[cfg(windows)]
mod private;
mod rename_record;
#[cfg(windows)]
mod security;
mod streams;
#[cfg(windows)]
pub(super) use handles::Identity;
#[cfg(windows)]
pub(super) use handles::{Anchor, Kind, Lookup};
#[cfg(windows)]
pub(super) use mutations::{Directory as MutableDirectory, Entry as MutableEntry};
#[cfg(windows)]
pub(super) use private::PrivateDirectory;
#[cfg(windows)]
pub(super) use {ledger::Ledger, lock::FileLock};

#[cfg(windows)]
pub(super) fn valid_path(path: &str) -> Result<(), String> {
    names::relative(path).map(|_| ())
}
#[cfg(windows)]
pub(super) fn valid_component(name: &str) -> Result<(), String> {
    names::component(name)
}
