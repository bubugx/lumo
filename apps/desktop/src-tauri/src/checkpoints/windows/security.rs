use super::{handles, permissions};
use std::{
    fs::File,
    io,
    mem::size_of,
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
    ptr,
};
use windows_sys::Win32::{
    Foundation::{LocalFree, HLOCAL},
    Security::{Authorization::*, *},
    System::Threading::{GetCurrentProcess, OpenProcessToken},
};

struct Local(HLOCAL);
impl Drop for Local {
    fn drop(&mut self) {
        unsafe {
            LocalFree(self.0);
        }
    }
}

/// Owned aligned self-relative descriptor. No borrowed token pointers or local
/// allocations escape construction, so it can safely accompany a runtime lease.
pub(super) struct Descriptor {
    user: Vec<u8>,
    words: Vec<u64>,
}
impl Descriptor {
    pub fn current() -> Result<Self, String> {
        let mut raw = ptr::null_mut();
        if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut raw) } == 0 {
            return Err(format!(
                "Windows 无法读取当前用户：{}",
                io::Error::last_os_error()
            ));
        }
        let token = unsafe { OwnedHandle::from_raw_handle(raw) };
        let mut length = 0;
        unsafe {
            GetTokenInformation(
                token.as_raw_handle().cast(),
                TokenUser,
                ptr::null_mut(),
                0,
                &mut length,
            );
        }
        if length < size_of::<TOKEN_USER>() as u32 || length > 65536 {
            return Err("Windows 用户令牌长度无效".into());
        }
        let mut words = vec![0u64; (length as usize).div_ceil(8)];
        let mut written = length;
        if unsafe {
            GetTokenInformation(
                token.as_raw_handle().cast(),
                TokenUser,
                words.as_mut_ptr().cast(),
                length,
                &mut written,
            )
        } == 0
            || written > length
            || written < size_of::<TOKEN_USER>() as u32
        {
            return Err(format!(
                "Windows 无法读取用户 SID：{}",
                io::Error::last_os_error()
            ));
        }
        let info = unsafe { &*words.as_ptr().cast::<TOKEN_USER>() };
        let offset = (info.User.Sid as usize)
            .checked_sub(words.as_ptr() as usize)
            .ok_or("Windows 用户 SID 指针无效")?;
        let bytes =
            unsafe { std::slice::from_raw_parts(words.as_ptr().cast::<u8>(), written as usize) };
        let user =
            permissions::sid(bytes.get(offset..).ok_or("Windows 用户 SID 超出令牌")?)?.to_vec();
        let sid = permissions::sid_text(&user)?;
        let sddl = format!("O:{sid}D:P(A;OICI;FA;;;{sid})(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)")
            .encode_utf16()
            .chain(Some(0))
            .collect::<Vec<_>>();
        let mut raw = ptr::null_mut();
        let mut length = 0;
        if unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                sddl.as_ptr(),
                SDDL_REVISION_1,
                &mut raw,
                &mut length,
            )
        } == 0
        {
            return Err(format!(
                "Windows 私有权限构建失败：{}",
                io::Error::last_os_error()
            ));
        }
        let allocation = Local(raw);
        if !(20..=65536).contains(&length) {
            return Err("Windows 私有权限记录长度无效".into());
        }
        let bytes =
            unsafe { std::slice::from_raw_parts(allocation.0.cast::<u8>(), length as usize) };
        permissions::validate(bytes, &user)?;
        let mut words = vec![0u64; (length as usize).div_ceil(8)];
        unsafe {
            ptr::copy_nonoverlapping(bytes.as_ptr(), words.as_mut_ptr().cast::<u8>(), bytes.len());
        }
        Ok(Self { user, words })
    }
    pub fn as_ptr(&self) -> *const SECURITY_DESCRIPTOR {
        self.words.as_ptr().cast()
    }
    pub fn validate(&self, file: &File) -> Result<(), String> {
        let mut raw = ptr::null_mut();
        let error = unsafe {
            GetSecurityInfo(
                handles::handle(file),
                SE_FILE_OBJECT,
                OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
                ptr::null_mut(),
                ptr::null_mut(),
                ptr::null_mut(),
                ptr::null_mut(),
                &mut raw,
            )
        };
        if error != 0 {
            return Err(format!(
                "Windows 私有权限检查失败：{}",
                io::Error::from_raw_os_error(error as i32)
            ));
        }
        let allocation = Local(raw);
        if raw.is_null() || unsafe { IsValidSecurityDescriptor(raw) } == 0 {
            return Err("Windows 私有权限记录无效".into());
        }
        let length = unsafe { GetSecurityDescriptorLength(raw) } as usize;
        if !(20..=65536).contains(&length) {
            return Err("Windows 私有权限记录大小无效".into());
        }
        let bytes = unsafe { std::slice::from_raw_parts(allocation.0.cast::<u8>(), length) };
        permissions::validate(bytes, &self.user)
    }
}
