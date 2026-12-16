//! A single input owner per OS user, shared by primary and preview clients.
//! Adapted from Freefall 3008523 safety/acting.py. Observation never claims it.
use std::{
    fs::{File, OpenOptions},
    path::Path,
    sync::{Arc, Mutex, OnceLock, Weak},
};

struct Owner {
    token: String,
    run: Weak<crate::engine::Process>,
    file: Arc<File>,
}
static OWNER: OnceLock<Mutex<Option<Owner>>> = OnceLock::new();
const BUSY: &str = "另一项 Lumo 任务正在操作这台电脑，请先停止该任务再操作；仍可读取应用和界面";

fn lease(path: &Path) -> Result<Arc<File>, String> {
    std::fs::create_dir_all(path.parent().ok_or("电脑操作锁路径无效")?)
        .map_err(|_| "无法创建电脑操作锁，未发送任何输入")?;
    let mut options = OpenOptions::new();
    options.read(true).write(true).create(true).truncate(false);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600).custom_flags(libc::O_NOFOLLOW);
    }
    let file = options
        .open(path)
        .map_err(|_| "无法打开电脑操作锁，未发送任何输入")?;
    if !file.metadata().map_err(|_| "无法检查电脑操作锁")?.is_file() {
        return Err("电脑操作锁不是普通文件，未发送任何输入".into());
    }
    match file.try_lock() {
        Ok(()) => Ok(Arc::new(file)),
        Err(std::fs::TryLockError::WouldBlock) => Err(BUSY.into()),
        Err(std::fs::TryLockError::Error(_)) => Err("无法锁定电脑操作，未发送任何输入".into()),
    }
}

pub(super) fn claim(run: &Arc<crate::engine::Process>) -> Result<Arc<File>, String> {
    let mut owner = OWNER
        .get_or_init(Default::default)
        .lock()
        .map_err(|_| "电脑操作锁不可用")?;
    if *run.done.borrow() || *run.cancel.borrow() {
        return Err("任务已结束".into());
    }
    if let Some(current) = owner.as_ref() {
        if let Some(active) = current
            .run
            .upgrade()
            .filter(|active| !*active.done.borrow() && !*active.cancel.borrow())
        {
            return if Arc::ptr_eq(&active, run) {
                Ok(current.file.clone())
            } else {
                Err(BUSY.into())
            };
        }
    }
    *owner = None;
    // No project/data-directory override: two app instances use the same lease.
    let path = crate::user_home::directory()?.join(".lumo/computer-control.lock");
    let file = lease(&path)?;
    let token = uuid::Uuid::new_v4().to_string();
    *owner = Some(Owner {
        token: token.clone(),
        run: Arc::downgrade(run),
        file: file.clone(),
    });
    let done = run.done.subscribe();
    let cancel = run.cancel.subscribe();
    tauri::async_runtime::spawn(async move {
        wait_for_end(done, cancel).await;
        if let Ok(mut owner) = OWNER.get_or_init(Default::default).lock() {
            if owner.as_ref().is_some_and(|current| current.token == token) {
                *owner = None;
            }
        }
    });
    // Keep this handle through the current dispatch: a cancel releases ownership
    // for later calls, but must not unlock an AX operation still returning.
    Ok(file)
}

async fn wait_for_end(
    mut done: tokio::sync::watch::Receiver<bool>,
    mut cancel: tokio::sync::watch::Receiver<bool>,
) {
    loop {
        if *done.borrow_and_update() || *cancel.borrow_and_update() {
            return;
        }
        tokio::select! {
            changed = done.changed() => if changed.is_err() { return; },
            changed = cancel.changed() => if changed.is_err() { return; },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn independent_handles_exclude_input_until_the_last_operation_returns() {
        let root = std::env::temp_dir().join(format!("lumo-acting-{}", uuid::Uuid::new_v4()));
        let path = root.join("acting.lock");
        let owner = lease(&path).unwrap();
        let operation = owner.clone();
        assert!(lease(&path).is_err());
        drop(owner);
        assert!(
            lease(&path).is_err(),
            "ending ownership cannot overlap an in-flight operation"
        );
        drop(operation);
        assert!(lease(&path).is_ok());
        std::fs::remove_dir_all(root).unwrap();
    }
    #[tokio::test]
    async fn completion_cancellation_and_disconnection_all_release_the_owner() {
        for reason in ["done", "cancel", "disconnected"] {
            let (done, d) = tokio::sync::watch::channel(false);
            let (cancel, c) = tokio::sync::watch::channel(false);
            let waiter = tokio::spawn(wait_for_end(d, c));
            match reason {
                "done" => {
                    done.send(true).unwrap();
                }
                "cancel" => {
                    cancel.send(true).unwrap();
                }
                _ => {
                    drop(done);
                    drop(cancel);
                }
            }
            tokio::time::timeout(std::time::Duration::from_secs(1), waiter)
                .await
                .unwrap()
                .unwrap();
        }
    }
    #[test]
    #[ignore = "subprocess helper, invoked by cross_process_exclusion_and_crash_release"]
    fn holds_lease_in_child() {
        let path = std::env::var_os("LUMO_TEST_ACTING_CHILD").expect("test-only lock path");
        let _lease = lease(Path::new(&path)).unwrap();
        println!("ACTING_READY");
        use std::io::Write;
        std::io::stdout().flush().unwrap();
        let mut line = String::new();
        std::io::stdin().read_line(&mut line).unwrap();
    }
    #[test]
    fn cross_process_exclusion_and_crash_release() {
        use std::{
            io::BufRead,
            process::{Command, Stdio},
        };
        let root =
            std::env::temp_dir().join(format!("lumo-acting-process-{}", uuid::Uuid::new_v4()));
        let path = root.join("acting.lock");
        let mut child = Command::new(std::env::current_exe().unwrap())
            .args([
                "--ignored",
                "--exact",
                "computer_tools::acting::tests::holds_lease_in_child",
                "--nocapture",
            ])
            .env("LUMO_TEST_ACTING_CHILD", &path)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let stdout = child.stdout.take().unwrap();
        let ready = std::io::BufReader::new(stdout)
            .lines()
            .any(|line| line.unwrap().contains("ACTING_READY"));
        assert!(ready, "child did not acquire the lease");
        let blocked = lease(&path).is_err();
        child.kill().unwrap();
        child.wait().unwrap();
        assert!(
            blocked,
            "another process must not send input while the child owns it"
        );
        assert!(
            lease(&path).is_ok(),
            "OS releases the lease even after a forced exit"
        );
        std::fs::remove_dir_all(root).unwrap();
    }
    #[cfg(unix)]
    #[test]
    fn symbolic_lock_path_is_refused() {
        let root = std::env::temp_dir().join(format!("lumo-acting-link-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let target = root.join("target");
        std::fs::write(&target, "unchanged").unwrap();
        let path = root.join("acting.lock");
        std::os::unix::fs::symlink(&target, &path).unwrap();
        assert!(lease(&path).is_err());
        assert_eq!(std::fs::read_to_string(target).unwrap(), "unchanged");
        std::fs::remove_dir_all(root).unwrap();
    }
}
