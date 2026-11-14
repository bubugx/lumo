use super::*;
use crate::checkpoints::windows::{mutations::Directory, security::Descriptor};
use std::{fs, os::windows::fs::OpenOptionsExt, path::PathBuf};
use windows_sys::Win32::Storage::FileSystem::{FILE_FLAG_BACKUP_SEMANTICS, READ_CONTROL};
struct Fixture(PathBuf);
impl Fixture {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!("lumo-inheritance-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&path).unwrap();
        Self(fs::canonicalize(path).unwrap())
    }
    fn permissions_handle(&self) -> File {
        fs::OpenOptions::new()
            .access_mode(READ_CONTROL | WRITE_DAC)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
            .open(&self.0)
            .unwrap()
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}
fn set(file: &File, snapshot: &Snapshot, protected: bool) {
    let mut present = 0;
    let mut defaulted = 0;
    let mut acl = ptr::null_mut();
    assert_ne!(
        unsafe {
            GetSecurityDescriptorDacl(snapshot.raw(), &mut present, &mut acl, &mut defaulted)
        },
        0
    );
    assert_ne!(present, 0);
    assert_eq!(
        unsafe {
            SetSecurityInfo(
                handles::handle(file),
                SE_FILE_OBJECT,
                DACL_SECURITY_INFORMATION
                    | if protected {
                        PROTECTED_DACL_SECURITY_INFORMATION
                    } else {
                        UNPROTECTED_DACL_SECURITY_INFORMATION
                    },
                ptr::null_mut(),
                ptr::null_mut(),
                acl,
                ptr::null(),
            )
        },
        0
    );
}
struct Restore<'a> {
    file: &'a File,
    before: Snapshot,
}
impl Drop for Restore<'_> {
    fn drop(&mut self) {
        set(
            self.file,
            &self.before,
            self.before.dacl().unwrap().protected,
        );
    }
}

#[test]
fn published_file_inherits_like_native_creation_and_backup_reverse_keeps_original_acl() {
    let f = Fixture::new();
    fs::write(f.0.join("native"), b"baseline").unwrap();
    let native = Snapshot::of(&File::open(f.0.join("native")).unwrap())
        .unwrap()
        .dacl()
        .unwrap();
    let root = Directory::open(&f.0).unwrap();
    let stage = root.private_child("stage", true).unwrap();
    let entry = stage.create_file("prepared", b"restored").unwrap();
    let id = entry.identity().unwrap();
    let moved = entry.publish_to(&root, "published").unwrap();
    assert_eq!(moved.identity().unwrap(), id);
    assert_eq!(
        Snapshot::of(&File::open(f.0.join("published")).unwrap())
            .unwrap()
            .dacl()
            .unwrap(),
        native
    );
    assert!(Descriptor::current()
        .unwrap()
        .validate(&File::open(f.0.join("published")).unwrap())
        .is_err());
    drop(moved);
    let backup = root
        .entry("published", Some(&id))
        .unwrap()
        .unwrap()
        .rename_to(&stage, "backup")
        .unwrap();
    drop(backup);
    let restored = stage
        .entry("backup", Some(&id))
        .unwrap()
        .unwrap()
        .rename_to(&root, "published")
        .unwrap();
    drop(restored);
    assert_eq!(
        Snapshot::of(&File::open(f.0.join("published")).unwrap())
            .unwrap()
            .dacl()
            .unwrap(),
        native
    );
}
#[test]
fn ordinary_source_cannot_be_misclassified_as_a_fresh_publication() {
    let f = Fixture::new();
    fs::write(f.0.join("original"), b"keep").unwrap();
    let root = Directory::open(&f.0).unwrap();
    assert!(root
        .entry("original", None)
        .unwrap()
        .unwrap()
        .publish_to(&root, "new")
        .is_err());
    assert_eq!(fs::read(f.0.join("original")).unwrap(), b"keep");
    assert!(!f.0.join("new").exists());
}
#[test]
fn changed_parent_permissions_abort_before_child_acl_application() {
    let f = Fixture::new();
    let parent = f.permissions_handle();
    let before = Snapshot::of(&parent).unwrap();
    let inheritance = Inheritance::prepare(&parent, false).unwrap();
    let restore = Restore {
        file: &parent,
        before,
    };
    set(
        &parent,
        &restore.before,
        !restore.before.dacl().unwrap().protected,
    );
    let child = fs::File::create(f.0.join("child")).unwrap();
    assert!(inheritance
        .apply(&child, &parent)
        .unwrap_err()
        .contains("权限在恢复期间改变"));
    drop(child);
    drop(restore);
}
#[test]
fn deny_inherited_permissions_fail_before_any_prepared_file_move() {
    let f = Fixture::new();
    let parent = f.permissions_handle();
    let restore = Restore {
        file: &parent,
        before: Snapshot::of(&parent).unwrap(),
    };
    let text = "D:P(D;OICI;FA;;;WD)"
        .encode_utf16()
        .chain(Some(0))
        .collect::<Vec<_>>();
    let mut raw = ptr::null_mut();
    let mut size = 0;
    assert_ne!(
        unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                text.as_ptr(),
                SDDL_REVISION_1,
                &mut raw,
                &mut size,
            )
        },
        0
    );
    let _owner = Local(raw);
    let deny = unsafe { Snapshot::copy(raw).unwrap() };
    set(&parent, &deny, true);
    assert!(Inheritance::prepare(&parent, false).is_err());
    drop(restore);
}
