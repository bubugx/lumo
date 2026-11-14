//! Native range operations for the shared Windows admission protocol.
use super::{
    admission::{Lease, Ranges},
    handles::handle,
    private::PrivateFile,
};
use std::io;
use windows_sys::Win32::{
    Foundation::ERROR_LOCK_VIOLATION,
    Storage::FileSystem::*,
    System::IO::{OVERLAPPED, OVERLAPPED_0, OVERLAPPED_0_0},
};

pub(in crate::checkpoints) struct FileLock {
    lease: Lease<WindowsRanges>,
}
struct WindowsRanges(PrivateFile);
fn position(byte: u32) -> OVERLAPPED {
    OVERLAPPED {
        Anonymous: OVERLAPPED_0 {
            Anonymous: OVERLAPPED_0_0 {
                Offset: byte,
                OffsetHigh: 0,
            },
        },
        ..Default::default()
    }
}
impl Ranges for WindowsRanges {
    fn lock(&self, byte: u32, exclusive: bool) -> Result<bool, String> {
        let mut overlap = position(byte);
        let flags = LOCKFILE_FAIL_IMMEDIATELY
            | if exclusive {
                LOCKFILE_EXCLUSIVE_LOCK
            } else {
                0
            };
        if unsafe { LockFileEx(handle(self.0.file()), flags, 0, 1, 0, &mut overlap) } != 0 {
            return Ok(true);
        }
        let error = io::Error::last_os_error();
        if error.raw_os_error() == Some(ERROR_LOCK_VIOLATION as i32) {
            return Ok(false);
        }
        Err(format!("Windows 工作区锁定失败：{error}"))
    }
    fn unlock(&self, byte: u32) -> Result<(), String> {
        let mut overlap = position(byte);
        if unsafe { UnlockFileEx(handle(self.0.file()), 0, 1, 0, &mut overlap) } == 0 {
            return Err(format!(
                "Windows 工作区锁释放失败：{}",
                io::Error::last_os_error()
            ));
        }
        Ok(())
    }
}
impl FileLock {
    pub fn new(file: PrivateFile) -> Self {
        Self {
            lease: Lease::new(WindowsRanges(file)),
        }
    }
    pub fn exclusive(&self) -> Result<bool, String> {
        self.lease.exclusive()
    }
    pub fn shared(&self) -> Result<bool, String> {
        self.lease.shared()
    }
}
// Closing the owned non-inheritable handle releases both ranges, including on
// process termination. No unlock-on-drop race can affect a new owner's handle.
#[cfg(test)]
mod tests;
