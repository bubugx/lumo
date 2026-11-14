use super::*;
use crate::checkpoints::windows::PrivateDirectory;
use std::{
    fs,
    io::Read,
    process::{Command, Stdio},
    time::{Duration, Instant},
};

struct Fixture(std::path::PathBuf);
impl Fixture {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!("lumo-lock-windows-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&path).unwrap();
        Self(fs::canonicalize(path).unwrap())
    }
    fn lock(&self) -> FileLock {
        let directory = PrivateDirectory::open_or_create(&self.0.join("private")).unwrap();
        FileLock::new(directory.file("restore.lock", false).unwrap())
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

#[test]
fn shared_leases_exclude_restore_and_exclusive_downgrade_keeps_admission() {
    let f = Fixture::new();
    let a = f.lock();
    let b = f.lock();
    let c = f.lock();
    assert!(a.shared().unwrap());
    assert!(b.shared().unwrap());
    assert!(!c.exclusive().unwrap());
    assert!(
        !a.exclusive().unwrap(),
        "no shared lease may silently upgrade"
    );
    drop((a, b));
    assert!(c.exclusive().unwrap());
    let a = f.lock();
    assert!(!a.shared().unwrap());
    assert!(c.shared().unwrap());
    assert!(a.shared().unwrap());
    let d = f.lock();
    assert!(!d.exclusive().unwrap());
    drop((a, c));
    assert!(d.exclusive().unwrap());
}

#[test]
#[ignore = "Windows lock subprocess fixture, invoked by parent test"]
fn lock_peer() {
    let path = std::env::var_os("LUMO_QA_WINDOWS_LOCK_DIRECTORY").expect("subprocess fixture only");
    let path = std::path::PathBuf::from(path);
    let dir = PrivateDirectory::open_or_create(&path.join("private")).unwrap();
    let lease = FileLock::new(dir.file("restore.lock", false).unwrap());
    assert!(lease.shared().unwrap());
    fs::write(path.join("ready"), b"locked").unwrap();
    let mut byte = [0];
    let _ = std::io::stdin().read(&mut byte);
    drop(lease);
}

#[test]
fn actual_peer_death_releases_shared_worktree_ranges() {
    let f = Fixture::new();
    let mut peer = Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "checkpoints::windows::lock::tests::lock_peer",
            "--ignored",
            "--nocapture",
        ])
        .env("LUMO_QA_WINDOWS_LOCK_DIRECTORY", &f.0)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    struct Peer<'a>(&'a mut std::process::Child);
    impl Drop for Peer<'_> {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }
    let peer = Peer(&mut peer);
    let deadline = Instant::now() + Duration::from_secs(15);
    while !f.0.join("ready").exists() {
        assert!(
            peer.0.try_wait().unwrap().is_none(),
            "peer exited before locking"
        );
        assert!(Instant::now() < deadline, "peer readiness timeout");
        std::thread::sleep(Duration::from_millis(5));
    }
    let restore = f.lock();
    assert!(!restore.exclusive().unwrap());
    peer.0.kill().unwrap();
    peer.0.wait().unwrap();
    assert!(restore.exclusive().unwrap());
}
