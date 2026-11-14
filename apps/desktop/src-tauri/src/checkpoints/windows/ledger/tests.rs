use super::*;
use std::{fs, io::Write, path::PathBuf};
struct Fixture {
    path: PathBuf,
}
impl Fixture {
    fn new() -> Self {
        let path =
            std::env::temp_dir().join(format!("lumo-private-ledger-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&path).unwrap();
        Self {
            path: fs::canonicalize(path).unwrap(),
        }
    }
    fn directory(&self) -> PrivateDirectory {
        PrivateDirectory::open_or_create(&self.path.join("private")).unwrap()
    }
    fn database(&self, dir: &PrivateDirectory) -> Result<Ledger, String> {
        Ledger::open(dir, &self.path.join("private/activity.sqlite"))
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.path).unwrap();
    }
}

#[test]
fn private_database_roundtrip_uses_actual_verified_sqlite_handles() {
    let f = Fixture::new();
    let dir = f.directory();
    let db = f.database(&dir).unwrap();
    db.execute_batch("CREATE TABLE data(value); INSERT INTO data VALUES('private');")
        .unwrap();
    assert!(fs::remove_file(f.path.join("private/activity.sqlite")).is_err());
    assert!(fs::remove_file(f.path.join("private/activity.sqlite-journal")).is_err());
    drop(db);
    let db = f.database(&dir).unwrap();
    assert_eq!(
        db.query_row("SELECT value FROM data", [], |r| r.get::<_, String>(0))
            .unwrap(),
        "private"
    );
}

#[test]
fn refuses_wal_and_hardlink_records_without_deleting_recovery_evidence() {
    let f = Fixture::new();
    let dir = f.directory();
    let wal = dir.file("activity.sqlite-wal", true).unwrap();
    wal.file().write_all(b"uncheckpointed evidence").unwrap();
    drop(wal);
    assert!(f.database(&dir).is_err());
    assert_eq!(
        fs::read(f.path.join("private/activity.sqlite-wal")).unwrap(),
        b"uncheckpointed evidence"
    );
    fs::remove_file(f.path.join("private/activity.sqlite-wal")).unwrap();
    let journal = dir.file("activity.sqlite-journal", true).unwrap();
    drop(journal);
    fs::hard_link(
        f.path.join("private/activity.sqlite-journal"),
        f.path.join("alias"),
    )
    .unwrap();
    assert!(f.database(&dir).is_err());
    assert!(f.path.join("alias").exists());
}
