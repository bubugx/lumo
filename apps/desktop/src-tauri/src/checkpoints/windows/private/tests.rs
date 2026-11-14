use super::*;
use std::{fs, io::Write};

struct Fixture(std::path::PathBuf);
impl Fixture {
    fn new() -> Self {
        let path =
            std::env::temp_dir().join(format!("lumo-private-windows-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&path).unwrap();
        Self(fs::canonicalize(path).unwrap())
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

#[test]
fn creates_protected_tree_and_refuses_to_replace_existing_child() {
    let f = Fixture::new();
    let dir = PrivateDirectory::open_or_create(&f.0.join("private")).unwrap();
    dir.validate().unwrap();
    let child = dir.create_child("stage").unwrap();
    let file = child.file("content", true).unwrap();
    file.file().write_all(b"preserved").unwrap();
    file.file().sync_all().unwrap();
    assert!(child.file("content", true).is_err());
    assert!(dir.create_child("stage").is_err());
    let reopened = child.file("content", false).unwrap();
    assert_eq!(reopened.file().metadata().unwrap().len(), 9);
    assert!(child.file("content:stream", false).is_err());
    drop((file, reopened));
    drop(child);
    drop(dir);
    PrivateDirectory::open_or_create(&f.0.join("private"))
        .unwrap()
        .validate()
        .unwrap();
    assert_eq!(
        fs::read(f.0.join("private/stage/content")).unwrap(),
        b"preserved"
    );
}

#[test]
fn refuses_existing_unprotected_directory_instead_of_rewriting_permissions() {
    let f = Fixture::new();
    fs::create_dir(f.0.join("inherited")).unwrap();
    fs::write(f.0.join("inherited/keep"), b"original").unwrap();
    assert!(PrivateDirectory::open_or_create(&f.0.join("inherited")).is_err());
    assert_eq!(fs::read(f.0.join("inherited/keep")).unwrap(), b"original");
}

#[test]
fn refuses_hardlinked_records_without_removing_either_name() {
    let f = Fixture::new();
    let dir = PrivateDirectory::open_or_create(&f.0.join("private")).unwrap();
    let file = dir.file("record", true).unwrap();
    file.file().write_all(b"keep").unwrap();
    drop(file);
    fs::hard_link(f.0.join("private/record"), f.0.join("alias")).unwrap();
    assert!(dir.file("record", false).is_err());
    assert_eq!(fs::read(f.0.join("alias")).unwrap(), b"keep");
    assert_eq!(fs::read(f.0.join("private/record")).unwrap(), b"keep");
}
