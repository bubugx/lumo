#[cfg(target_os = "macos")]
mod native {
    use core_foundation::{
        base::{CFRelease, CFTypeRef, TCFType},
        string::{CFString, CFStringRef},
    };
    #[link(name = "IOKit", kind = "framework")]
    unsafe extern "C" {
        fn IOPMAssertionCreateWithName(
            kind: CFStringRef,
            level: u32,
            name: CFStringRef,
            id: *mut u32,
        ) -> i32;
        fn IOPMAssertionRelease(id: u32) -> i32;
        fn IOPSCopyPowerSourcesInfo() -> CFTypeRef;
        fn IOPSGetProvidingPowerSourceType(info: CFTypeRef) -> CFStringRef;
    }
    #[derive(Default)]
    pub struct PowerGuard(Option<u32>);
    impl PowerGuard {
        pub fn active(&self) -> bool {
            self.0.is_some()
        }
        pub fn set(&mut self, active: bool) -> Result<(), String> {
            if active == self.active() {
                return Ok(());
            }
            if active {
                let kind = CFString::new("PreventUserIdleSystemSleep");
                let name = CFString::new("Lumo remote availability");
                let mut id = 0;
                let result = unsafe {
                    IOPMAssertionCreateWithName(
                        kind.as_concrete_TypeRef(),
                        255,
                        name.as_concrete_TypeRef(),
                        &mut id,
                    )
                };
                if result != 0 {
                    return Err(format!("系统未接受保持运行请求：{result}"));
                }
                self.0 = Some(id);
            } else if let Some(id) = self.0.take() {
                unsafe {
                    IOPMAssertionRelease(id);
                }
            }
            Ok(())
        }
    }
    impl Drop for PowerGuard {
        fn drop(&mut self) {
            let _ = self.set(false);
        }
    }
    pub fn on_ac() -> Option<bool> {
        unsafe {
            let info = IOPSCopyPowerSourcesInfo();
            if info.is_null() {
                return None;
            }
            let source = IOPSGetProvidingPowerSourceType(info);
            let value = if source.is_null() {
                None
            } else {
                Some(CFString::wrap_under_get_rule(source).to_string() == "AC Power")
            };
            CFRelease(info);
            value
        }
    }
}
#[cfg(target_os = "windows")]
mod native {
    #[repr(C)]
    struct PowerStatus {
        ac: u8,
        flags: u8,
        percent: u8,
        reserved: u8,
        life: u32,
        full: u32,
    }
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn SetThreadExecutionState(flags: u32) -> u32;
        fn GetSystemPowerStatus(status: *mut PowerStatus) -> i32;
    }
    #[derive(Default)]
    pub struct PowerGuard(bool);
    impl PowerGuard {
        pub fn active(&self) -> bool {
            self.0
        }
        pub fn set(&mut self, active: bool) -> Result<(), String> {
            // Called repeatedly on this dedicated OS thread, including after resume.
            let result =
                unsafe { SetThreadExecutionState(0x80000000 | if active { 1 } else { 0 }) };
            if result == 0 {
                self.0 = false;
                return Err("Windows 未接受保持运行请求".into());
            }
            self.0 = active;
            Ok(())
        }
    }
    impl Drop for PowerGuard {
        fn drop(&mut self) {
            let _ = self.set(false);
        }
    }
    pub fn on_ac() -> Option<bool> {
        let mut s = PowerStatus {
            ac: 255,
            flags: 0,
            percent: 0,
            reserved: 0,
            life: 0,
            full: 0,
        };
        if unsafe { GetSystemPowerStatus(&mut s) } == 0 {
            return None;
        }
        match s.ac {
            0 => Some(false),
            1 => Some(true),
            _ => None,
        }
    }
}
#[cfg(not(any(target_os = "macos", target_os = "windows")))]
mod native {
    #[derive(Default)]
    pub struct PowerGuard;
    impl PowerGuard {
        pub fn active(&self) -> bool {
            false
        }
        pub fn set(&mut self, active: bool) -> Result<(), String> {
            if active {
                Err("此系统尚未接入电源保护".into())
            } else {
                Ok(())
            }
        }
    }
    pub fn on_ac() -> Option<bool> {
        None
    }
}
pub use native::*;
