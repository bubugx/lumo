//! Admission transitions are independent of Win32 calls, so downgrade failures
//! and interleavings can be exercised on every host with an ownership model.
use std::sync::Mutex;

pub(super) trait Ranges {
    fn lock(&self, byte: u32, exclusive: bool) -> Result<bool, String>;
    fn unlock(&self, byte: u32) -> Result<(), String>;
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Mode {
    None,
    Shared,
    Exclusive,
    Failed,
}
pub(super) struct Lease<R> {
    ranges: R,
    mode: Mutex<Mode>,
}
impl<R: Ranges> Lease<R> {
    pub fn new(ranges: R) -> Self {
        Self {
            ranges,
            mode: Mutex::new(Mode::None),
        }
    }
    pub fn exclusive(&self) -> Result<bool, String> {
        let mut mode = self.mode.lock().map_err(|_| "Windows 工作区锁状态不可用")?;
        match *mode {
            Mode::Exclusive => return Ok(true),
            Mode::Shared => return Ok(false),
            Mode::Failed => return Err("Windows 工作区锁转换失败，必须关闭当前租约".into()),
            Mode::None => (),
        }
        if !self.ranges.lock(0, true)? {
            return Ok(false);
        }
        match self.ranges.lock(1, true) {
            Ok(true) => {
                *mode = Mode::Exclusive;
                Ok(true)
            }
            result => {
                if let Err(e) = self.ranges.unlock(0) {
                    *mode = Mode::Failed;
                    return Err(e);
                }
                result
            }
        }
    }
    pub fn shared(&self) -> Result<bool, String> {
        let mut mode = self.mode.lock().map_err(|_| "Windows 工作区锁状态不可用")?;
        match *mode {
            Mode::Shared => return Ok(true),
            Mode::Failed => return Err("Windows 工作区锁转换失败，必须关闭当前租约".into()),
            Mode::Exclusive => {
                // Admission stays exclusive while the activity range changes
                // mode. Partial failure keeps admission until handle closure.
                *mode = Mode::Failed;
                self.ranges.unlock(1)?;
                if !self.ranges.lock(1, false)? {
                    return Err("Windows 工作区锁降级被异常占用".into());
                }
                self.ranges.unlock(0)?;
                *mode = Mode::Shared;
                return Ok(true);
            }
            Mode::None => (),
        }
        if !self.ranges.lock(0, true)? {
            return Ok(false);
        }
        let result = self.ranges.lock(1, false);
        if let Err(e) = self.ranges.unlock(0) {
            *mode = Mode::Failed;
            return Err(e);
        }
        if result.as_ref().is_ok_and(|v| *v) {
            *mode = Mode::Shared;
        }
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        collections::BTreeMap,
        sync::{
            atomic::{AtomicBool, Ordering},
            Arc,
        },
    };
    #[derive(Default)]
    struct Kernel {
        owned: BTreeMap<u32, Vec<(u8, bool)>>,
        downgrade_was_guarded: Vec<bool>,
    }
    struct Model {
        kernel: Arc<Mutex<Kernel>>,
        owner: u8,
        fail_shared: Arc<AtomicBool>,
        fail_unlock_gate: Arc<AtomicBool>,
    }
    impl Ranges for Model {
        fn lock(&self, byte: u32, exclusive: bool) -> Result<bool, String> {
            if byte == 1 && !exclusive && self.fail_shared.load(Ordering::SeqCst) {
                return Err("injected native failure".into());
            }
            let mut kernel = self.kernel.lock().unwrap();
            let held = kernel.owned.entry(byte).or_default();
            if held.iter().any(|(_, x)| *x || exclusive) {
                return Ok(false);
            }
            held.push((self.owner, exclusive));
            Ok(true)
        }
        fn unlock(&self, byte: u32) -> Result<(), String> {
            if byte == 0 && self.fail_unlock_gate.load(Ordering::SeqCst) {
                return Err("injected unlock failure".into());
            }
            let mut kernel = self.kernel.lock().unwrap();
            if byte == 1 {
                let guarded = kernel
                    .owned
                    .get(&0)
                    .is_some_and(|v| v.contains(&(self.owner, true)));
                kernel.downgrade_was_guarded.push(guarded);
            }
            let held = kernel.owned.entry(byte).or_default();
            let at = held
                .iter()
                .position(|(owner, _)| *owner == self.owner)
                .ok_or("unowned range")?;
            held.remove(at);
            Ok(())
        }
    }
    impl Drop for Model {
        fn drop(&mut self) {
            for held in self.kernel.lock().unwrap().owned.values_mut() {
                held.retain(|(owner, _)| *owner != self.owner);
            }
        }
    }
    fn lease(kernel: &Arc<Mutex<Kernel>>, owner: u8) -> Lease<Model> {
        Lease::new(Model {
            kernel: kernel.clone(),
            owner,
            fail_shared: Arc::new(AtomicBool::new(false)),
            fail_unlock_gate: Arc::new(AtomicBool::new(false)),
        })
    }
    #[test]
    fn shared_exclusive_and_downgrade_preserve_admission() {
        let kernel = Arc::new(Mutex::new(Kernel::default()));
        let a = lease(&kernel, 1);
        let b = lease(&kernel, 2);
        let c = lease(&kernel, 3);
        assert!(a.shared().unwrap());
        assert!(b.shared().unwrap());
        assert!(!a.exclusive().unwrap());
        assert!(!c.exclusive().unwrap());
        assert_eq!(
            kernel.lock().unwrap().owned[&0],
            [],
            "busy acquisition releases admission"
        );
        drop((a, b));
        assert!(c.exclusive().unwrap());
        let d = lease(&kernel, 4);
        assert!(!d.shared().unwrap());
        assert!(c.shared().unwrap());
        assert!(d.shared().unwrap());
        assert_eq!(kernel.lock().unwrap().downgrade_was_guarded, [true]);
        let e = lease(&kernel, 5);
        assert!(!e.exclusive().unwrap());
        drop((c, d));
        assert!(e.exclusive().unwrap());
    }
    #[test]
    fn failed_downgrade_retains_admission_until_owner_closes() {
        let kernel = Arc::new(Mutex::new(Kernel::default()));
        let a = lease(&kernel, 1);
        let b = lease(&kernel, 2);
        assert!(a.exclusive().unwrap());
        a.ranges.fail_shared.store(true, Ordering::SeqCst);
        assert!(a.shared().is_err());
        assert!(a.shared().is_err());
        assert!(a.exclusive().is_err());
        assert!(!b.exclusive().unwrap());
        assert!(!b.shared().unwrap());
        drop(a);
        assert!(b.exclusive().unwrap());
    }
    #[test]
    fn unlock_errors_do_not_publish_an_unprotected_shared_lease() {
        let kernel = Arc::new(Mutex::new(Kernel::default()));
        let a = lease(&kernel, 1);
        let b = lease(&kernel, 2);
        a.ranges.fail_unlock_gate.store(true, Ordering::SeqCst);
        assert!(a.shared().is_err());
        assert!(a.shared().is_err());
        assert!(!b.shared().unwrap());
        drop(a);
        assert!(b.shared().unwrap());
    }
}
