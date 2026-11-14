//! Destination inheritance for newly prepared restore objects only. Original
//! backup objects keep their security descriptor in both directions.
use super::{handles, permissions};
use std::{
    fs::File,
    io,
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
    ptr,
};
use windows_sys::Win32::{
    Foundation::{LocalFree, HLOCAL},
    Security::{Authorization::*, *},
    Storage::FileSystem::{
        DELETE, FILE_ALL_ACCESS, FILE_GENERIC_EXECUTE, FILE_GENERIC_READ, FILE_GENERIC_WRITE,
        WRITE_DAC,
    },
    System::Threading::{GetCurrentProcess, OpenProcessToken},
};
const MAX_DESCRIPTOR: usize = 128 * 1024;
struct Local(HLOCAL);
impl Drop for Local {
    fn drop(&mut self) {
        unsafe {
            LocalFree(self.0);
        }
    }
}
struct Private(PSECURITY_DESCRIPTOR);
impl Drop for Private {
    fn drop(&mut self) {
        unsafe {
            DestroyPrivateObjectSecurity(&self.0);
        }
    }
}
struct Snapshot {
    words: Vec<u64>,
    length: usize,
}
impl Snapshot {
    unsafe fn copy(raw: PSECURITY_DESCRIPTOR) -> Result<Self, String> {
        if raw.is_null() || IsValidSecurityDescriptor(raw) == 0 {
            return Err("Windows 目标权限记录无效".into());
        }
        let length = GetSecurityDescriptorLength(raw) as usize;
        if !(20..=MAX_DESCRIPTOR).contains(&length) {
            return Err("Windows 目标权限记录超过上限".into());
        }
        let mut words = vec![0u64; length.div_ceil(8)];
        ptr::copy_nonoverlapping(raw.cast::<u8>(), words.as_mut_ptr().cast::<u8>(), length);
        let value = Self { words, length };
        permissions::dacl(value.bytes())?;
        Ok(value)
    }
    fn of(file: &File) -> Result<Self, String> {
        let mut raw = ptr::null_mut();
        let error = unsafe {
            GetSecurityInfo(
                handles::handle(file),
                SE_FILE_OBJECT,
                OWNER_SECURITY_INFORMATION | GROUP_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
                ptr::null_mut(),
                ptr::null_mut(),
                ptr::null_mut(),
                ptr::null_mut(),
                &mut raw,
            )
        };
        if error != 0 {
            return Err(format!(
                "Windows 目标权限读取失败：{}",
                io::Error::from_raw_os_error(error as i32)
            ));
        }
        let _owner = Local(raw);
        unsafe { Self::copy(raw) }
    }
    fn raw(&self) -> PSECURITY_DESCRIPTOR {
        self.words.as_ptr().cast_mut().cast()
    }
    fn bytes(&self) -> &[u8] {
        unsafe { std::slice::from_raw_parts(self.words.as_ptr().cast(), self.length) }
    }
    fn dacl(&self) -> Result<permissions::Dacl, String> {
        permissions::dacl(self.bytes())
    }
}
fn token() -> Result<OwnedHandle, String> {
    let mut raw = ptr::null_mut();
    if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY | TOKEN_DUPLICATE, &mut raw) }
        == 0
    {
        return Err(format!(
            "Windows 继承权限无法读取当前用户：{}",
            io::Error::last_os_error()
        ));
    }
    Ok(unsafe { OwnedHandle::from_raw_handle(raw) })
}
fn mapping() -> GENERIC_MAPPING {
    GENERIC_MAPPING {
        GenericRead: FILE_GENERIC_READ,
        GenericWrite: FILE_GENERIC_WRITE,
        GenericExecute: FILE_GENERIC_EXECUTE,
        GenericAll: FILE_ALL_ACCESS,
    }
}
fn usable(snapshot: &Snapshot, token: &OwnedHandle) -> Result<(), String> {
    let mut raw = ptr::null_mut();
    if unsafe {
        DuplicateToken(
            token.as_raw_handle().cast(),
            SecurityImpersonation,
            &mut raw,
        )
    } == 0
    {
        return Err(format!(
            "Windows 继承权限无法校验当前用户：{}",
            io::Error::last_os_error()
        ));
    }
    let impersonation = unsafe { OwnedHandle::from_raw_handle(raw) };
    let mut privileges = vec![0u64; 8192];
    let mut size = (privileges.len() * 8) as u32;
    let mut granted = 0;
    let mut allowed = 0;
    let desired = FILE_GENERIC_READ | FILE_GENERIC_WRITE | DELETE | WRITE_DAC;
    let mut mapping = mapping();
    let ok = unsafe {
        AccessCheck(
            snapshot.raw(),
            impersonation.as_raw_handle().cast(),
            desired,
            &mut mapping,
            privileges.as_mut_ptr().cast(),
            &mut size,
            &mut granted,
            &mut allowed,
        )
    };
    if ok == 0 {
        return Err(format!(
            "Windows 目标继承权限校验失败：{}",
            io::Error::last_os_error()
        ));
    }
    if allowed == 0 || granted & desired != desired {
        return Err("Windows 目标目录的继承权限不允许安全完成恢复，未移动准备文件".into());
    }
    Ok(())
}
pub(super) struct Inheritance {
    parent: Snapshot,
    child: Snapshot,
}
impl Inheritance {
    pub fn prepare(parent: &File, directory: bool) -> Result<Self, String> {
        let parent = Snapshot::of(parent)?;
        let token = token()?;
        let mut raw = ptr::null_mut();
        let ok = unsafe {
            CreatePrivateObjectSecurityEx(
                parent.raw(),
                ptr::null_mut(),
                &mut raw,
                ptr::null(),
                i32::from(directory),
                SEF_DACL_AUTO_INHERIT,
                token.as_raw_handle().cast(),
                &mapping(),
            )
        };
        if ok == 0 {
            return Err(format!(
                "Windows 无法推导目标目录的继承权限：{}",
                io::Error::last_os_error()
            ));
        }
        let _allocation = Private(raw);
        let child = unsafe { Snapshot::copy(raw)? };
        let dacl = child.dacl()?;
        if !dacl.present || dacl.protected {
            return Err("Windows 目标继承权限没有生成可用访问控制表".into());
        }
        usable(&child, &token)?;
        Ok(Self { parent, child })
    }
    pub fn apply(&self, file: &File, parent: &File) -> Result<(), String> {
        self.check_parent(parent)?;
        let mut present = 0;
        let mut defaulted = 0;
        let mut dacl = ptr::null_mut();
        if unsafe {
            GetSecurityDescriptorDacl(self.child.raw(), &mut present, &mut dacl, &mut defaulted)
        } == 0
            || present == 0
        {
            return Err("Windows 目标继承访问控制表已无效".into());
        }
        // This runs after the no-replace rename, so Win32 automatic inheritance
        // uses the destination parent, never the private staging directory.
        let error = unsafe {
            SetSecurityInfo(
                handles::handle(file),
                SE_FILE_OBJECT,
                DACL_SECURITY_INFORMATION | UNPROTECTED_DACL_SECURITY_INFORMATION,
                ptr::null_mut(),
                ptr::null_mut(),
                dacl,
                ptr::null(),
            )
        };
        if error != 0 {
            return Err(format!(
                "Windows 目标权限设置失败，已保留恢复日志：{}",
                io::Error::from_raw_os_error(error as i32)
            ));
        }
        if Snapshot::of(file)?.dacl()? != self.child.dacl()? {
            return Err("Windows 目标继承权限复核不一致，已保留恢复日志".into());
        }
        self.check_parent(parent)
    }
    fn check_parent(&self, parent: &File) -> Result<(), String> {
        if Snapshot::of(parent)?.dacl()? != self.parent.dacl()? {
            return Err("Windows 目标目录权限在恢复期间改变，已停止发布".into());
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests;
