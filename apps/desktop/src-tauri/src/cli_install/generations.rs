//! Owned release retention. Child leases live in the generation; a stable
//! outer gate protects acquisition while directories are moved or deleted.
//! A launcher obtains its shared lease before collection or fails before spawn.
//! Unmarked legacy/external directories are deliberately never adopted.
use super::{agent_root, installed};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::Read,
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};

const MARKER: &str = ".lumo-generation.json";
const RETAIN_SECONDS: u64 = 7 * 24 * 60 * 60;
const MAX_ENTRIES: usize = 512;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Receipt {
    schema: u32,
    agent_id: String,
    generation: String,
    created_at: u64,
    #[serde(default)]
    retired_at: Option<u64>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    reclaiming: bool,
}

pub(crate) struct Lease {
    _file: fs::File,
    usage: Option<std::path::PathBuf>,
    child: std::sync::atomic::AtomicU32,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Usage {
    owner: u32,
    child: Option<u32>,
    pending: bool,
}

impl Lease {
    fn reader(file: fs::File, directory: &Path) -> Result<Self, String> {
        use std::io::Write;
        let path = directory.join(format!(".use-{}.json", uuid::Uuid::new_v4()));
        let mut marker = open(&path, true)?;
        let bytes = serde_json::to_vec(&Usage {
            owner: std::process::id(),
            child: None,
            pending: true,
        })
        .map_err(|e| e.to_string())?;
        marker
            .write_all(&bytes)
            .and_then(|_| marker.sync_all())
            .map_err(|e| e.to_string())?;
        Ok(Self {
            _file: file,
            usage: Some(path),
            child: std::sync::atomic::AtomicU32::new(0),
        })
    }
    pub(crate) fn bind_child(&self, pid: Option<u32>) {
        if let (Some(path), Some(pid)) = (&self.usage, pid) {
            self.child.store(pid, std::sync::atomic::Ordering::Release);
            // If persistence fails the pending record remains conservative:
            // after a host crash collection cannot prove this generation idle.
            let _ = crate::storage::save(
                path,
                &serde_json::json!({"owner":std::process::id(),"child":pid,"pending":false}),
            );
        }
    }
}

pub(crate) fn alive(pid: u32) -> bool {
    if pid == 0 {
        return true;
    }
    #[cfg(unix)]
    {
        unsafe {
            libc::kill(pid as i32, 0) == 0
                || std::io::Error::last_os_error().raw_os_error() != Some(libc::ESRCH)
        }
    }
    #[cfg(windows)]
    {
        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn OpenProcess(access: u32, inherit: i32, pid: u32) -> *mut std::ffi::c_void;
            fn GetExitCodeProcess(handle: *mut std::ffi::c_void, code: *mut u32) -> i32;
            fn CloseHandle(handle: *mut std::ffi::c_void) -> i32;
            fn GetLastError() -> u32;
        }
        unsafe {
            let handle = OpenProcess(0x1000, 0, pid);
            if handle.is_null() {
                return GetLastError() != 87;
            }
            let mut code = 0;
            let known = GetExitCodeProcess(handle, &mut code) != 0;
            CloseHandle(handle);
            !known || code == 259
        }
    }
    #[cfg(not(any(unix, windows)))]
    {
        true
    }
}

fn orphaned_child_may_live(directory: &Path) -> Result<bool, String> {
    let mut count = 0;
    for entry in fs::read_dir(directory).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        if !entry.file_name().to_string_lossy().starts_with(".use-") {
            continue;
        }
        count += 1;
        if count > MAX_ENTRIES {
            return Ok(true);
        }
        let file = match open(&entry.path(), false) {
            Ok(f) => f,
            Err(_) => return Ok(true),
        };
        let mut bytes = vec![];
        file.take(4097)
            .read_to_end(&mut bytes)
            .map_err(|e| e.to_string())?;
        let usage: Usage = match serde_json::from_slice(&bytes) {
            Ok(u) => u,
            Err(_) => return Ok(true),
        };
        // PID reuse only delays collection. A pending child is never assumed
        // absent merely because its launching host is no longer present.
        if usage.pending || usage.child.is_none_or(alive) {
            return Ok(true);
        }
    }
    Ok(false)
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}
fn plain_directory(path: &Path) -> Result<(), String> {
    let meta = fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    if !meta.is_dir() || meta.file_type().is_symlink() {
        return Err("CLI 版本目录不是本机独立目录".into());
    }
    Ok(())
}
fn open(path: &Path, create: bool) -> Result<fs::File, String> {
    let mut options = fs::OpenOptions::new();
    options.read(true).write(true).create_new(create);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options
            .mode(0o600)
            .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC);
    }
    let file = options.open(path).map_err(|e| e.to_string())?;
    let meta = fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    if !meta.is_file()
        || meta.file_type().is_symlink()
        || !file.metadata().map_err(|e| e.to_string())?.is_file()
    {
        return Err("CLI 版本归属文件无效".into());
    }
    Ok(file)
}

// This inode stays outside release directories and is never replaced/deleted.
// It covers the short gap between locating a generation and acquiring its
// receipt lease, including when deletion has already removed the receipt.
fn acquisition(target: &Path, exclusive: bool) -> Result<Lease, String> {
    plain_directory(target)?;
    let path = target.join("launch.lock");
    let file = match open(&path, true) {
        Ok(file) => file,
        Err(_) => open(&path, false)?,
    };
    let locked = if exclusive {
        file.try_lock()
    } else {
        file.try_lock_shared()
    };
    locked.map_err(|_| "CLI 版本正在清理，请稍后重试。".to_string())?;
    Ok(Lease {
        _file: file,
        usage: None,
        child: std::sync::atomic::AtomicU32::new(0),
    })
}

/// Serializes directory mutation across app instances without holding the
/// in-memory startup lock through a long download or filesystem traversal.
pub(super) fn operation(target: &Path) -> Result<Lease, String> {
    fs::create_dir_all(target).map_err(|e| e.to_string())?;
    plain_directory(target)?;
    let path = target.join("operation.lock");
    let file = match open(&path, true) {
        Ok(file) => file,
        Err(_) => open(&path, false)?,
    };
    file.try_lock()
        .map_err(|_| "此 Agent 的版本目录正在安装或清理，请稍后重试。")?;
    Ok(Lease {
        _file: file,
        usage: None,
        child: std::sync::atomic::AtomicU32::new(0),
    })
}

pub(super) fn register(directory: &Path, agent: &str, generation: &str) -> Result<(), String> {
    use std::io::Write;
    let mut file = open(&directory.join(MARKER), true)?;
    let bytes = serde_json::to_vec(&Receipt {
        schema: 1,
        agent_id: agent.into(),
        generation: generation.into(),
        created_at: now(),
        retired_at: None,
        reclaiming: false,
    })
    .map_err(|e| e.to_string())?;
    file.write_all(&bytes)
        .and_then(|_| file.sync_all())
        .map_err(|e| e.to_string())
}

pub(super) fn protect(directory: &Path) -> Result<Lease, String> {
    let file = open(&directory.join(MARKER), false)?;
    file.try_lock_shared().map_err(|_| "CLI 版本正在清理")?;
    Lease::reader(file, directory)
}

fn receipt(file: &fs::File, agent: &str, generation: &str) -> Result<Receipt, String> {
    let mut bytes = vec![];
    file.take(4097)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.len() > 4096 {
        return Err("CLI 版本归属文件过大".into());
    }
    let value: Receipt = serde_json::from_slice(&bytes).map_err(|_| "CLI 版本归属文件损坏")?;
    if value.schema != 1 || value.agent_id != agent || value.generation != generation {
        return Err("CLI 版本归属不匹配".into());
    }
    Ok(value)
}

/// Covers the actual CLI child, including idle pooled connections. External
/// commands and generations installed before this schema have no marker.
pub(crate) fn use_program(program: &str) -> Result<Option<Lease>, String> {
    let program = Path::new(program);
    for directory in program.ancestors().skip(1) {
        let Some(parent) = directory.parent() else {
            continue;
        };
        if parent.file_name().and_then(|s| s.to_str()) != Some("releases") {
            continue;
        }
        let Some(target) = parent.parent() else {
            continue;
        };
        if target
            .parent()
            .and_then(|p| p.file_name())
            .and_then(|s| s.to_str())
            != Some("cli")
        {
            continue;
        }
        let Some(agent) = target.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        let Some(generation) = directory.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        if !uuid::Uuid::parse_str(generation).is_ok_and(|id| id.to_string() == generation) {
            continue;
        }
        plain_directory(parent)?;
        let _acquisition = acquisition(target, false)?;
        plain_directory(directory)?;
        let marker = directory.join(MARKER);
        if !marker.try_exists().map_err(|e| e.to_string())? {
            return Ok(None);
        }
        let file = open(&marker, false)?;
        file.try_lock_shared()
            .map_err(|_| "此 CLI 旧版本正在回收，请刷新后重新执行。")?;
        if receipt(&file, agent, generation)?.reclaiming {
            return Err("CLI 版本已进入回收，请刷新后重试。".into());
        }
        // Collection may have renamed the directory between open and lock.
        if !program.exists() || !marker.is_file() {
            return Err("CLI 版本已被回收，请刷新后重试。".into());
        }
        return Ok(Some(Lease::reader(file, directory)?));
    }
    Ok(None)
}

/// A shell can launch any CLI from its inherited PATH later. Keep all managed
/// PATH generations until the PTY and its output pipes have actually exited.
pub(crate) fn use_search_path(path: &str) -> Result<Vec<Lease>, String> {
    std::env::split_paths(path)
        .filter_map(|p| match use_program(&p.to_string_lossy()) {
            Ok(Some(lease)) => Some(Ok(lease)),
            Ok(None) => None,
            Err(e) => Some(Err(e)),
        })
        .collect()
}

/// At most one directory is reclaimed per Agent per sweep. Rename first so
/// interrupted deletion is retryable and no new launch can enter that path.
pub(super) fn collect_agent(root: &Path, agent: &str, clock: u64) -> Result<usize, String> {
    let target = agent_root(root, agent)?;
    if !target.exists() {
        return Ok(0);
    }
    plain_directory(&root.join("cli"))?;
    let _operation = match operation(&target) {
        Ok(v) => v,
        Err(_) => return Ok(0),
    };
    let current = installed(root, agent)?.map(|r| r.generation);
    for name in ["trash", "releases"] {
        let directory = target.join(name);
        if !directory.exists() {
            continue;
        }
        plain_directory(&directory)?;
        for entry in fs::read_dir(&directory)
            .map_err(|e| e.to_string())?
            .take(MAX_ENTRIES)
        {
            let entry = entry.map_err(|e| e.to_string())?;
            let label = entry.file_name();
            let Some(label) = label.to_str() else {
                continue;
            };
            let id = label.strip_prefix(".stage-").unwrap_or(label);
            if !uuid::Uuid::parse_str(id).is_ok_and(|v| v.to_string() == id)
                || current.as_deref() == Some(id)
            {
                continue;
            }
            let path = entry.path();
            if plain_directory(&path).is_err() {
                continue;
            }
            let _acquisition = match acquisition(&target, true) {
                Ok(file) => file,
                Err(_) => continue,
            };
            let mut file = match open(&path.join(MARKER), false) {
                Ok(f) => f,
                Err(_) => continue,
            };
            if file.try_lock().is_err() {
                continue;
            }
            let mut owner = match receipt(&file, agent, id) {
                Ok(r) => r,
                Err(_) => continue,
            };
            let Some(retired) = owner.retired_at else {
                use std::io::{Seek, SeekFrom, Write};
                owner.retired_at = Some(clock);
                let bytes = serde_json::to_vec(&owner).map_err(|e| e.to_string())?;
                // Keep this inode and its exclusive lock. Replacing the marker
                // atomically would let a launcher lock a different inode.
                file.seek(SeekFrom::Start(0))
                    .and_then(|_| file.set_len(0))
                    .and_then(|_| file.write_all(&bytes))
                    .and_then(|_| file.sync_all())
                    .map_err(|e| e.to_string())?;
                continue;
            };
            let since = retired.max(owner.created_at);
            if clock < since || clock - since < RETAIN_SECONDS {
                continue;
            }
            if orphaned_child_may_live(&path)? {
                continue;
            }
            // Windows refuses to rename a directory with an open receipt,
            // even when its handle permits deletion. Persist a tombstone under
            // the exclusive lease before closing it: a new launcher must read
            // and reject it, so closing the handle creates no launch race.
            // Older readers deny unknown receipt fields and also fail closed.
            // A crash leaves a marked directory for the next sweep to retry.
            {
                use std::io::{Seek, SeekFrom, Write};
                owner.reclaiming = true;
                let bytes = serde_json::to_vec(&owner).map_err(|e| e.to_string())?;
                file.seek(SeekFrom::Start(0))
                    .and_then(|_| file.set_len(0))
                    .and_then(|_| file.write_all(&bytes))
                    .and_then(|_| file.sync_all())
                    .map_err(|e| e.to_string())?;
            }
            drop(file);
            let trash = if name == "trash" {
                path
            } else {
                let trash_root = target.join("trash");
                fs::create_dir_all(&trash_root).map_err(|e| e.to_string())?;
                plain_directory(&trash_root)?;
                let destination = trash_root.join(label);
                if destination.exists() {
                    continue;
                }
                fs::rename(&path, &destination)
                    .map_err(|e| format!("CLI 旧版本移入回收目录失败：{e}"))?;
                destination
            };
            fs::remove_dir_all(trash).map_err(|e| format!("CLI 旧版本回收失败：{e}"))?;
            return Ok(1);
        }
    }
    Ok(0)
}

pub(crate) fn maintain(root: &Path) {
    let Ok(catalog) = crate::cli_catalog::Catalog::bundled() else {
        return;
    };
    for agent in catalog.agents {
        // Malformed ownership retains files; a later maintenance cycle retries
        // transient locks and I/O errors without changing an install receipt.
        let _ = collect_agent(root, &agent.id, now());
    }
}

impl Drop for Lease {
    fn drop(&mut self) {
        if self.usage.is_none() {
            // An unrelated concurrent fork may still hold this CLOEXEC open
            // description until exec. Closing just our descriptor would leave
            // its operation lock behind, spuriously blocking the next install.
            // Operation ownership ends here; readers keep their child-aware
            // lifetime and durable usage evidence below.
            let _ = self._file.unlock();
            return;
        }
        let child = self.child.load(std::sync::atomic::Ordering::Acquire);
        if child != 0 && alive(child) {
            return;
        }
        if let Some(path) = &self.usage {
            let _ = fs::remove_file(path);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::io::Write;

    struct Fixture {
        root: std::path::PathBuf,
    }
    impl Fixture {
        fn new() -> Self {
            let root =
                std::env::temp_dir().join(format!("lumo-generations-{}", uuid::Uuid::new_v4()));
            fs::create_dir_all(&root).unwrap();
            Self {
                root: fs::canonicalize(root).unwrap(),
            }
        }
        fn release(&self, stage: bool) -> (String, std::path::PathBuf) {
            let id = uuid::Uuid::new_v4().to_string();
            let name = if stage {
                format!(".stage-{id}")
            } else {
                id.clone()
            };
            let directory = self.root.join("cli/qwen/releases").join(name);
            fs::create_dir_all(directory.join("bin")).unwrap();
            register(&directory, "qwen", &id).unwrap();
            let marker = directory.join(MARKER);
            let mut owner: Receipt = serde_json::from_slice(&fs::read(&marker).unwrap()).unwrap();
            owner.retired_at = Some(now());
            fs::write(marker, serde_json::to_vec(&owner).unwrap()).unwrap();
            fs::write(directory.join("bin/qwen"), "fixture").unwrap();
            (id, directory)
        }
        fn current(&self, id: &str) {
            crate::storage::save(
                &self.root.join("cli/qwen/current.json"),
                &json!({
                    "agentId":"qwen", "methodId":if cfg!(windows) {"managed-npm"} else {"official-installer"}, "generation":id,
                    "managed":true, "version":"1", "bins":["qwen"], "entry":null,
                    "packages":{}, "installedAt":now()
                }),
            )
            .unwrap();
        }
        fn collect(&self) -> Result<usize, String> {
            collect_agent(&self.root, "qwen", now() + RETAIN_SECONDS + 10)
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.root);
        }
    }

    #[test]
    fn acquisition_gate_covers_missing_receipt_during_deletion() {
        let f = Fixture::new();
        let (_, directory) = f.release(false);
        let target = f.root.join("cli/qwen");
        let program = directory.join("bin/qwen");
        let reader = acquisition(&target, false).unwrap();
        assert_eq!(f.collect().unwrap(), 0);
        drop(reader);
        let deleting = acquisition(&target, true).unwrap();
        fs::remove_file(directory.join(MARKER)).unwrap();
        assert!(use_program(program.to_str().unwrap()).is_err());
        drop(deleting);
        // Truly unmarked legacy installations remain usable and uncollected.
        assert!(use_program(program.to_str().unwrap()).unwrap().is_none());
        assert_eq!(f.collect().unwrap(), 0);
        assert!(program.exists());
    }

    #[test]
    fn interrupted_reclamation_blocks_new_launches_and_resumes_collection() {
        let f = Fixture::new();
        let (_, directory) = f.release(false);
        let marker = directory.join(MARKER);
        let mut owner: Receipt = serde_json::from_slice(&fs::read(&marker).unwrap()).unwrap();
        owner.reclaiming = true;
        fs::write(&marker, serde_json::to_vec(&owner).unwrap()).unwrap();
        let error = use_program(directory.join("bin/qwen").to_str().unwrap())
            .err()
            .expect("a generation marked for deletion must never launch again");
        assert!(error.contains("回收"), "{error}");
        assert_eq!(f.collect().unwrap(), 1);
        assert!(!directory.exists());
    }

    #[test]
    fn retains_current_recent_unowned_and_malformed_releases() {
        let f = Fixture::new();
        let (id, current) = f.release(false);
        f.current(&id);
        let (_, old) = f.release(false);
        let (_, unowned) = f.release(false);
        fs::remove_file(unowned.join(MARKER)).unwrap();
        let (_, malformed) = f.release(false);
        fs::write(malformed.join(MARKER), "{}").unwrap();
        assert_eq!(collect_agent(&f.root, "qwen", now()).unwrap(), 0);
        assert_eq!(f.collect().unwrap(), 1);
        assert!(!old.exists());
        assert!(current.exists() && unowned.exists() && malformed.exists());
        assert_eq!(f.collect().unwrap(), 0);
        fs::remove_file(f.root.join("cli/qwen/current.json")).unwrap();
        assert_eq!(
            f.collect().unwrap(),
            1,
            "unregistered release is now collectable"
        );
    }

    #[test]
    fn staging_and_interrupted_trash_are_retried_but_bad_current_retains_all() {
        let f = Fixture::new();
        let (_, stage) = f.release(true);
        fs::write(f.root.join("cli/qwen/current.json"), "{}").unwrap();
        assert!(f.collect().is_err());
        assert!(stage.exists());
        fs::remove_file(f.root.join("cli/qwen/current.json")).unwrap();
        let trash = f.root.join("cli/qwen/trash");
        fs::create_dir_all(&trash).unwrap();
        let destination = trash.join(stage.file_name().unwrap());
        fs::rename(&stage, &destination).unwrap();
        assert_eq!(f.collect().unwrap(), 1);
        assert!(!destination.exists());
    }

    #[test]
    fn installation_lock_and_multiple_readers_prevent_collection() {
        let f = Fixture::new();
        let (_, old) = f.release(false);
        let command = old.join("bin/qwen").to_string_lossy().into_owned();
        let a = use_program(&command).unwrap().unwrap();
        let b = use_search_path(&old.join("bin").to_string_lossy()).unwrap();
        assert_eq!(f.collect().unwrap(), 0);
        drop(a);
        assert_eq!(f.collect().unwrap(), 0);
        drop(b);
        let operation = operation(&f.root.join("cli/qwen")).unwrap();
        assert!(super::operation(&f.root.join("cli/qwen")).is_err());
        assert_eq!(f.collect().unwrap(), 0);
        drop(operation);
        assert_eq!(f.collect().unwrap(), 1);
        assert!(use_program(&command).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn completed_operation_unlocks_even_while_a_fork_still_holds_the_description() {
        let f = Fixture::new();
        let target = f.root.join("cli/qwen");
        let lease = operation(&target).unwrap();
        let mut gate = [0; 2];
        assert_eq!(unsafe { libc::pipe(gate.as_mut_ptr()) }, 0);
        let child = unsafe { libc::fork() };
        if child == 0 {
            // Between fork and exec only async-signal-safe operations are legal.
            // Keep the inherited lock description alive until the parent has
            // attempted its next operation; do not execute any Rust destructors.
            unsafe {
                libc::close(gate[1]);
                libc::alarm(5);
                let mut byte = 0u8;
                let read = libc::read(gate[0], (&mut byte as *mut u8).cast(), 1);
                libc::_exit(if read == 1 { 0 } else { 1 });
            }
        }
        if child < 0 {
            unsafe {
                libc::close(gate[0]);
                libc::close(gate[1]);
            }
            panic!("failed to create lock inheritance fixture");
        }
        unsafe {
            libc::close(gate[0]);
        }
        drop(lease);
        let next = operation(&target);
        let mut status = 0;
        let sent = unsafe {
            let byte = 1u8;
            let sent = libc::write(gate[1], (&byte as *const u8).cast(), 1);
            libc::close(gate[1]);
            libc::waitpid(child, &mut status, 0);
            sent
        };
        assert_eq!(sent, 1);
        assert_eq!(status, 0);
        assert!(
            next.is_ok(),
            "a completed installation must release its lock before an unrelated fork execs"
        );
    }

    #[cfg(unix)]
    #[test]
    fn symlinks_are_not_adopted_and_nested_external_links_are_not_followed() {
        use std::os::unix::fs::symlink;
        let f = Fixture::new();
        let (_, old) = f.release(false);
        let external = f.root.join("external");
        fs::create_dir_all(&external).unwrap();
        fs::write(external.join("keep"), "user data").unwrap();
        symlink(&external, old.join("linked-data")).unwrap();
        let (_, aliased_marker) = f.release(false);
        fs::remove_file(aliased_marker.join(MARKER)).unwrap();
        symlink(external.join("keep"), aliased_marker.join(MARKER)).unwrap();
        let alias = f
            .root
            .join("cli/qwen/releases")
            .join(uuid::Uuid::new_v4().to_string());
        symlink(&external, &alias).unwrap();
        assert_eq!(f.collect().unwrap(), 1);
        assert_eq!(
            fs::read_to_string(external.join("keep")).unwrap(),
            "user data"
        );
        assert!(aliased_marker.exists() && alias.exists());
    }

    #[test]
    #[ignore = "subprocess entry; invoked by cross_instance_lease_blocks_collection"]
    fn generation_lease_peer() {
        let program = std::env::var("LUMO_GENERATION_PEER").unwrap();
        let _lease = use_program(&program).unwrap().unwrap();
        println!("LEASE_READY");
        std::io::stdout().flush().unwrap();
        let mut line = String::new();
        std::io::stdin().read_line(&mut line).unwrap();
    }

    #[test]
    fn cross_instance_lease_blocks_collection() {
        use std::io::{BufRead, BufReader};
        use std::process::{Command, Stdio};
        let f = Fixture::new();
        let (_, old) = f.release(false);
        let mut child = Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "cli_install::generations::tests::generation_lease_peer",
                "--ignored",
                "--nocapture",
            ])
            .env("LUMO_GENERATION_PEER", old.join("bin/qwen"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let mut reader = BufReader::new(child.stdout.take().unwrap());
        let mut line = String::new();
        loop {
            assert!(
                reader.read_line(&mut line).unwrap() > 0,
                "peer did not acquire lease"
            );
            if line.contains("LEASE_READY") {
                break;
            }
            line.clear();
        }
        assert_eq!(f.collect().unwrap(), 0);
        child.stdin.take().unwrap().write_all(b"exit\n").unwrap();
        assert!(child.wait().unwrap().success());
        assert_eq!(f.collect().unwrap(), 1);
    }

    #[cfg(unix)]
    #[test]
    #[ignore = "subprocess entry; exits without running lease destructors"]
    fn orphan_peer() {
        let program = std::env::var("LUMO_GENERATION_PEER").unwrap();
        let lease = use_program(&program).unwrap().unwrap();
        let child = std::process::Command::new(&program)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .unwrap();
        lease.bind_child(Some(child.id()));
        println!("ORPHAN_PID={}", child.id());
        std::io::stdout().flush().unwrap();
        std::process::exit(0);
    }

    #[cfg(unix)]
    #[test]
    fn crashed_host_retains_live_child_and_collects_after_child_exit() {
        use std::{
            io::{BufRead, BufReader},
            os::unix::fs::PermissionsExt,
            process::{Command, Stdio},
        };
        let f = Fixture::new();
        let (_, old) = f.release(false);
        let program = old.join("bin/qwen");
        fs::write(&program, "#!/bin/sh\nexec sleep 30\n").unwrap();
        fs::set_permissions(&program, fs::Permissions::from_mode(0o755)).unwrap();
        let mut owner = Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "cli_install::generations::tests::orphan_peer",
                "--ignored",
                "--nocapture",
            ])
            .env("LUMO_GENERATION_PEER", &program)
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let mut reader = BufReader::new(owner.stdout.take().unwrap());
        let pid = loop {
            let mut line = String::new();
            assert!(reader.read_line(&mut line).unwrap() > 0);
            if let Some(pid) = line.trim().strip_prefix("ORPHAN_PID=") {
                break pid.parse::<u32>().unwrap();
            }
        };
        assert!(owner.wait().unwrap().success());
        assert_eq!(
            f.collect().unwrap(),
            0,
            "child outlives all host file locks"
        );
        unsafe {
            libc::kill(pid as i32, libc::SIGKILL);
        }
        for _ in 0..500 {
            if !alive(pid) {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        assert!(
            !alive(pid),
            "orphan child must exit before retention can proceed"
        );
        assert_eq!(f.collect().unwrap(), 1);
    }

    #[test]
    fn ambiguous_crash_and_clock_regression_retain_releases() {
        let f = Fixture::new();
        let (_, old) = f.release(false);
        fs::write(
            old.join(".use-unknown.json"),
            b"{\"owner\":0,\"child\":null,\"pending\":true}",
        )
        .unwrap();
        assert_eq!(f.collect().unwrap(), 0);
        fs::remove_file(old.join(".use-unknown.json")).unwrap();
        assert_eq!(collect_agent(&f.root, "qwen", 0).unwrap(), 0);
        assert_eq!(f.collect().unwrap(), 1);
    }

    #[test]
    fn retention_begins_when_release_is_retired_not_when_it_was_installed() {
        let f = Fixture::new();
        let (_, old) = f.release(false);
        let path = old.join(MARKER);
        let mut value: Receipt = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        value.created_at = 0;
        value.retired_at = None;
        fs::write(&path, serde_json::to_vec(&value).unwrap()).unwrap();
        assert_eq!(collect_agent(&f.root, "qwen", 1000).unwrap(), 0);
        let receipt: Receipt = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
        assert_eq!(receipt.retired_at, Some(1000));
        assert_eq!(
            collect_agent(&f.root, "qwen", 1000 + RETAIN_SECONDS - 1).unwrap(),
            0
        );
        assert_eq!(
            collect_agent(&f.root, "qwen", 1000 + RETAIN_SECONDS).unwrap(),
            1
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn abandoned_query_holds_generation_until_timeout_and_actual_child_exit() {
        use std::os::unix::fs::PermissionsExt;
        let f = Fixture::new();
        let (_, old) = f.release(false);
        let command = old.join("bin/qwen");
        let pid_file = f.root.join("pid");
        fs::write(
            &command,
            "#!/bin/sh\necho $$ > \"$LUMO_TEST_PID.tmp\"\nmv \"$LUMO_TEST_PID.tmp\" \"$LUMO_TEST_PID\"\nexec sleep 30\n",
        )
        .unwrap();
        fs::set_permissions(&command, fs::Permissions::from_mode(0o755)).unwrap();
        let mut cmd = tokio::process::Command::new(&command);
        cmd.env("LUMO_TEST_PID", &pid_file);
        let caller = tokio::spawn(async move {
            crate::cli_process::output(&mut cmd, std::time::Duration::from_secs(15)).await
        });
        for _ in 0..2000 {
            if pid_file.exists() {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        }
        let pid: i32 = fs::read_to_string(&pid_file)
            .unwrap()
            .trim()
            .parse()
            .unwrap();
        caller.abort();
        let _ = caller.await;
        assert_eq!(f.collect().unwrap(), 0);
        for _ in 0..4000 {
            if unsafe { libc::kill(pid, 0) } == -1 {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        }
        assert_eq!(
            unsafe { libc::kill(pid, 0) },
            -1,
            "timed-out child must be reaped"
        );
        for _ in 0..100 {
            if f.collect().unwrap() == 1 {
                return;
            }
            tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        }
        panic!("query leaked generation lease");
    }
}
