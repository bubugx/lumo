use super::*;
use std::{
    fs,
    io::Read,
    path::PathBuf,
    process::{Command, Stdio},
    time::{Duration, Instant},
};

struct Fixture {
    root: PathBuf,
    path: PathBuf,
    #[cfg(windows)]
    _private: Option<crate::checkpoints::windows::PrivateDirectory>,
}
impl Fixture {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!("lumo-ledger-vfs-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&root).unwrap();
        let root = fs::canonicalize(root).unwrap();
        let path = root.join("private/activity.sqlite");
        #[cfg(windows)]
        let private =
            crate::checkpoints::windows::PrivateDirectory::open_or_create(path.parent().unwrap())
                .unwrap();
        #[cfg(not(windows))]
        fs::create_dir(path.parent().unwrap()).unwrap();
        Self {
            root,
            path,
            #[cfg(windows)]
            _private: Some(private),
        }
    }
    fn files(path: &Path) -> (File, File) {
        #[cfg(windows)]
        {
            let dir = crate::checkpoints::windows::PrivateDirectory::open_or_create(
                path.parent().unwrap(),
            )
            .unwrap();
            let main = dir.file("activity.sqlite", false).unwrap();
            let journal = dir.file("activity.sqlite-journal", false).unwrap();
            (
                main.file().try_clone().unwrap(),
                journal.file().try_clone().unwrap(),
            )
        }
        #[cfg(not(windows))]
        {
            let open = |p: PathBuf| {
                fs::OpenOptions::new()
                    .read(true)
                    .write(true)
                    .create(true)
                    .truncate(false)
                    .open(p)
                    .unwrap()
            };
            (
                open(path.to_path_buf()),
                open(path.with_file_name("activity.sqlite-journal")),
            )
        }
    }
    fn database(path: &Path) -> Database {
        let (main, journal) = Self::files(path);
        #[cfg(windows)]
        let verify: Verify = super::super::handles::verify_sqlite;
        #[cfg(not(windows))]
        let verify: Verify = |_, _| true; // Portable SQLite journal tests, not Win32 identity evidence.
        open_database(path, main, journal, verify).unwrap()
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        #[cfg(windows)]
        drop(self._private.take());
        fs::remove_dir_all(&self.root).unwrap();
    }
}

#[test]
fn committed_rows_and_pinned_journal_survive_connection_reopen() {
    let f = Fixture::new();
    let db = Fixture::database(&f.path);
    db.execute_batch("CREATE TABLE payload(value INTEGER); INSERT INTO payload VALUES(1);")
        .unwrap();
    let journal = f.path.with_file_name("activity.sqlite-journal");
    assert!(journal.exists());
    #[cfg(windows)]
    {
        assert!(fs::rename(&f.path, f.root.join("moved.sqlite")).is_err());
        assert!(fs::remove_file(&journal).is_err());
    }
    let before = fs::metadata(&journal).unwrap();
    drop(db);
    let db = Fixture::database(&f.path);
    assert_eq!(
        db.query_row("SELECT value FROM payload", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        1
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        assert_eq!(before.ino(), fs::metadata(journal).unwrap().ino());
    }
    #[cfg(not(unix))]
    let _ = before;
}

#[test]
fn rejects_other_databases_and_journal_modes_without_mutating_original() {
    let f = Fixture::new();
    let db = Fixture::database(&f.path);
    db.execute_batch("CREATE TABLE payload(value); INSERT INTO payload VALUES('kept');")
        .unwrap();
    assert!(db
        .execute_batch("ATTACH DATABASE ':memory:' AS other")
        .is_err());
    for mode in ["WAL", "DELETE", "OFF", "MEMORY", "TRUNCATE"] {
        assert!(
            db.execute_batch(&format!("PRAGMA journal_mode={mode}"))
                .is_err(),
            "{mode}"
        );
    }
    assert_eq!(
        db.query_row("PRAGMA journal_mode", [], |r| r.get::<_, String>(0))
            .unwrap(),
        "persist"
    );
    assert_eq!(
        db.query_row("SELECT value FROM payload", [], |r| r.get::<_, String>(0))
            .unwrap(),
        "kept"
    );
    assert!(!f.path.with_file_name("activity.sqlite-wal").exists());
    assert!(!f.path.with_file_name("activity.sqlite-shm").exists());
}

#[test]
fn refuses_native_handle_mismatch_before_sqlite_reads_or_writes() {
    let f = Fixture::new();
    let (main, journal) = Fixture::files(&f.path);
    assert!(open_database(&f.path, main, journal, |_, _| false).is_err());
    assert_eq!(fs::metadata(&f.path).unwrap().len(), 0);
}

#[test]
#[ignore = "guarded SQLite crash subprocess, invoked by parent test"]
fn ledger_peer() {
    let path =
        PathBuf::from(std::env::var_os("LUMO_QA_LEDGER_PATH").expect("subprocess fixture only"));
    let db = Fixture::database(&path);
    db.execute_batch("PRAGMA cache_size=8; BEGIN IMMEDIATE; UPDATE payload SET value=2;")
        .unwrap();
    assert_eq!(
        unsafe { sql::sqlite3_db_cacheflush(db.handle()) },
        sql::SQLITE_OK
    );
    let journal = fs::read(path.with_file_name("activity.sqlite-journal")).unwrap();
    assert_eq!(
        &journal[..8],
        &[0xd9, 0xd5, 0x05, 0xf9, 0x20, 0xa1, 0x63, 0xd7]
    );
    fs::write(
        path.parent().unwrap().parent().unwrap().join("ready"),
        b"hot journal flushed",
    )
    .unwrap();
    let mut b = [0];
    let _ = std::io::stdin().read(&mut b);
    // Parent terminates this process, bypassing Connection and VFS destructors.
}

#[test]
fn actual_process_death_recovers_flushed_hot_journal_without_replacing_it() {
    let f = Fixture::new();
    let mut db = Fixture::database(&f.path);
    db.execute_batch("CREATE TABLE payload(value INTEGER, data BLOB);")
        .unwrap();
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .unwrap();
    for _ in 0..64 {
        tx.execute("INSERT INTO payload VALUES(1,zeroblob(4096))", [])
            .unwrap();
    }
    tx.commit().unwrap();
    let journal = f.path.with_file_name("activity.sqlite-journal");
    let before = fs::metadata(&journal).unwrap();
    drop(db);
    let mut peer = Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "checkpoints::windows::ledger_vfs::tests::ledger_peer",
            "--ignored",
            "--nocapture",
        ])
        .env("LUMO_QA_LEDGER_PATH", &f.path)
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
    let until = Instant::now() + Duration::from_secs(20);
    while !f.root.join("ready").exists() {
        assert!(
            peer.0.try_wait().unwrap().is_none(),
            "SQLite child exited before flushing journal"
        );
        assert!(Instant::now() < until, "SQLite child readiness timeout");
        std::thread::sleep(Duration::from_millis(5));
    }
    peer.0.kill().unwrap();
    peer.0.wait().unwrap();
    let db = Fixture::database(&f.path);
    assert_eq!(
        db.query_row("SELECT COUNT(*) FROM payload WHERE value=1", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        64
    );
    assert_eq!(
        db.query_row("SELECT COUNT(*) FROM payload WHERE value=2", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
    assert_eq!(
        db.query_row("PRAGMA integrity_check", [], |r| r.get::<_, String>(0))
            .unwrap(),
        "ok"
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        assert_eq!(before.ino(), fs::metadata(journal).unwrap().ino());
    }
    #[cfg(not(unix))]
    let _ = before;
}
