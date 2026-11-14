//! These tests must actually execute on Windows before the write backend can be
//! enabled. Cross compilation checks bindings and linking only.
use super::*;
use std::{fs, os::windows::fs::symlink_dir};

struct Fixture(std::path::PathBuf);
impl Fixture {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!(
            "lumo-windows-capabilities-{}",
            uuid::Uuid::new_v4()
        ));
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
fn reads_with_a_pinned_ancestor_chain_and_bounds() {
    let f = Fixture::new();
    fs::create_dir(f.0.join("src")).unwrap();
    fs::write(f.0.join("src/设计稿.txt"), b"hello").unwrap();
    let Lookup::Found(node) = Anchor::open(&f.0)
        .unwrap()
        .lookup("src/设计稿.txt")
        .unwrap()
    else {
        panic!("missing file")
    };
    assert_eq!(node.kind, Kind::File);
    assert_eq!(node.read(5).unwrap(), b"hello");
    assert_eq!(
        node.read(5).unwrap(),
        b"hello",
        "reads must not share a mutable cursor"
    );
    assert!(fs::write(f.0.join("src/设计稿.txt"), b"changed").is_err());
    // A handle pins the directory entry and every ancestor against deletion.
    assert!(fs::rename(f.0.join("src"), f.0.join("elsewhere")).is_err());
    drop(node);
    let Lookup::Found(node) = Anchor::open(&f.0)
        .unwrap()
        .lookup("src/设计稿.txt")
        .unwrap()
    else {
        panic!("missing file")
    };
    assert!(node.read(4).is_err());
    drop(node);
    fs::rename(f.0.join("src"), f.0.join("elsewhere")).unwrap();
}

#[test]
fn missing_blocked_directory_and_enumeration_are_distinct() {
    let f = Fixture::new();
    fs::write(f.0.join("plain.txt"), b"data").unwrap();
    fs::create_dir(f.0.join("folder")).unwrap();
    assert!(matches!(
        Anchor::open(&f.0).unwrap().lookup("missing/child").unwrap(),
        Lookup::Missing
    ));
    assert!(
        matches!(Anchor::open(&f.0).unwrap().lookup("plain.txt/child").unwrap(), Lookup::Blocked(p) if p == "plain.txt")
    );
    let Lookup::Found(dir) = Anchor::open(&f.0).unwrap().lookup("").unwrap() else {
        panic!()
    };
    assert_eq!(
        dir.entries().unwrap(),
        [("folder".into(), true), ("plain.txt".into(), false)]
    );
    assert!(dir.read(10).is_err());
}

#[test]
fn identities_survive_rename_and_distinguish_replacements() {
    let f = Fixture::new();
    fs::create_dir(f.0.join("a")).unwrap();
    let a = Anchor::open(&f.0.join("a")).unwrap().identity().unwrap();
    fs::rename(f.0.join("a"), f.0.join("b")).unwrap();
    assert_eq!(a, Anchor::open(&f.0.join("b")).unwrap().identity().unwrap());
    fs::create_dir(f.0.join("a")).unwrap();
    assert_ne!(a, Anchor::open(&f.0.join("a")).unwrap().identity().unwrap());
    let json = serde_json::to_value(a).unwrap();
    assert_eq!(json["file_id"].as_array().unwrap().len(), 16);
}

#[test]
fn rejects_alternate_streams_even_when_the_base_file_exists() {
    let f = Fixture::new();
    fs::write(f.0.join("file.txt"), b"public").unwrap();
    fs::write(f.0.join("file.txt:hidden"), b"private stream").unwrap();
    assert!(Anchor::open(&f.0)
        .unwrap()
        .lookup("file.txt:hidden")
        .is_err());
    assert!(crate::checkpoints::git::safe_read(&f.0, "file.txt:hidden").is_err());
    // Reject a snapshot of the ordinary path too: otherwise its unrepresented
    // alternate data would silently disappear in a supposedly complete restore.
    let Lookup::Found(node) = Anchor::open(&f.0).unwrap().lookup("file.txt").unwrap() else {
        panic!()
    };
    assert!(node.read(64).unwrap_err().contains("命名数据流"));
    drop(node);
    assert_eq!(fs::read(f.0.join("file.txt")).unwrap(), b"public");
    assert_eq!(
        fs::read(f.0.join("file.txt:hidden")).unwrap(),
        b"private stream"
    );
    fs::create_dir(f.0.join("folder")).unwrap();
    fs::write(f.0.join("folder:annotation"), b"directory stream").unwrap();
    let Lookup::Found(node) = Anchor::open(&f.0).unwrap().lookup("folder").unwrap() else {
        panic!()
    };
    assert!(node.entries().unwrap_err().contains("命名数据流"));
    drop(node);
    assert_eq!(
        fs::read(f.0.join("folder:annotation")).unwrap(),
        b"directory stream"
    );
}

#[test]
fn unrepresented_readonly_and_hidden_attributes_are_not_reported_as_complete_snapshots() {
    use std::os::windows::ffi::OsStrExt;
    let f = Fixture::new();
    let path = f.0.join("original.txt");
    fs::write(&path, b"preserve bytes and attributes").unwrap();
    let wide = path
        .as_os_str()
        .encode_wide()
        .chain(Some(0))
        .collect::<Vec<_>>();
    for flag in [FILE_ATTRIBUTE_READONLY, FILE_ATTRIBUTE_HIDDEN] {
        assert_ne!(unsafe { SetFileAttributesW(wide.as_ptr(), flag) }, 0);
        let Lookup::Found(node) = Anchor::open(&f.0).unwrap().lookup("original.txt").unwrap()
        else {
            panic!()
        };
        assert!(node.read(128).is_err());
        drop(node);
        let actual = unsafe { GetFileAttributesW(wide.as_ptr()) };
        assert_eq!(actual & flag, flag);
        assert_eq!(fs::read(&path).unwrap(), b"preserve bytes and attributes");
        assert_ne!(
            unsafe { SetFileAttributesW(wide.as_ptr(), FILE_ATTRIBUTE_NORMAL) },
            0
        );
    }
    let Lookup::Found(node) = Anchor::open(&f.0).unwrap().lookup("original.txt").unwrap() else {
        panic!()
    };
    assert_eq!(node.read(128).unwrap(), b"preserve bytes and attributes");
}

/// Windows developer mode (or symlink privilege) is needed for this test. It is
/// deliberately explicit rather than silently treating a privilege error as a pass.
#[test]
#[ignore = "requires Windows symlink privilege or developer mode"]
fn rejects_reparse_points_in_the_root_and_every_child() {
    let f = Fixture::new();
    let outside = Fixture::new();
    fs::write(outside.0.join("secret.txt"), b"outside").unwrap();
    symlink_dir(&outside.0, f.0.join("link")).unwrap();
    assert!(Anchor::open(&f.0.join("link")).is_err());
    assert!(Anchor::open(&f.0)
        .unwrap()
        .lookup("link/secret.txt")
        .is_err());
    assert!(crate::checkpoints::git::safe_read(&f.0, "link/secret.txt").is_err());
    // remove the link itself; never recursively delete its target during cleanup.
    fs::remove_dir(f.0.join("link")).unwrap();
}

#[test]
fn pinned_directory_changed_to_junction_cannot_redirect_a_relative_read() {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::System::IO::DeviceIoControl;
    let f = Fixture::new();
    let outside = Fixture::new();
    fs::write(
        outside.0.join("secret.txt"),
        b"outside must remain untouched",
    )
    .unwrap();
    let path = f.0.join("pinned");
    fs::create_dir(&path).unwrap();
    let anchor = Anchor::open(&path).unwrap();
    let wide = path
        .as_os_str()
        .encode_wide()
        .chain(Some(0))
        .collect::<Vec<_>>();
    let raw = unsafe {
        CreateFileW(
            wide.as_ptr(),
            FILE_GENERIC_WRITE,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            ptr::null(),
            OPEN_EXISTING,
            FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT,
            ptr::null_mut(),
        )
    };
    assert_ne!(raw, INVALID_HANDLE_VALUE);
    let writer = unsafe { File::from_raw_handle(raw) };
    // Native mount-point buffer: convert an already pinned empty directory,
    // rather than merely trying to replace it (which denied delete sharing blocks).
    let target = outside.0.to_str().unwrap().strip_prefix(r"\\?\").unwrap();
    let substitute = format!(r"\??\{target}").encode_utf16().collect::<Vec<_>>();
    let print = target.encode_utf16().collect::<Vec<_>>();
    let data_len = 8 + (substitute.len() + print.len() + 2) * 2;
    let mut data = Vec::new();
    data.extend_from_slice(&0xa0000003u32.to_le_bytes());
    for value in [
        data_len as u16,
        0,
        0,
        (substitute.len() * 2) as u16,
        ((substitute.len() + 1) * 2) as u16,
        (print.len() * 2) as u16,
    ] {
        data.extend_from_slice(&value.to_le_bytes());
    }
    for value in substitute
        .into_iter()
        .chain(Some(0))
        .chain(print)
        .chain(Some(0))
    {
        data.extend_from_slice(&value.to_le_bytes());
    }
    let mut returned = 0;
    assert_ne!(
        unsafe {
            DeviceIoControl(
                writer.as_raw_handle().cast(),
                0x000900a4,
                data.as_ptr().cast(),
                data.len() as u32,
                ptr::null_mut(),
                0,
                &mut returned,
                ptr::null_mut(),
            )
        },
        0,
        "{}",
        io::Error::last_os_error()
    );
    drop(writer);
    assert!(anchor.lookup("secret.txt").is_err());
    assert_eq!(
        fs::read(outside.0.join("secret.txt")).unwrap(),
        b"outside must remain untouched"
    );
    fs::remove_dir(&path).unwrap();
}
