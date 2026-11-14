//! A per-connection SQLite VFS for two already-created, pinned private files.
//! Main/journal I/O uses SQLite's native VFS, with actual handle verification on
//! Windows. Journal deletion becomes a durable truncate: a crashed connection
//! can recover its hot journal without unpinning or recreating its pathname.
use rusqlite::{ffi as sql, Connection, OpenFlags};
use std::{
    ffi::{c_char, c_int, c_void, CStr, CString},
    fs::File,
    ops::Deref,
    path::Path,
    ptr,
};

type Verify = unsafe fn(*mut sql::sqlite3_file, &File) -> bool;
struct Context {
    parent: *mut sql::sqlite3_vfs,
    main_name: CString,
    journal_name: CString,
    main: File,
    journal: File,
    verify: Verify,
}
struct LedgerVfs {
    raw: Box<sql::sqlite3_vfs>,
    _context: Box<Context>,
    name: CString,
}
/// The immutable connection view cannot be moved out of this guard. In
/// particular, it must not implement DerefMut: swapping out a Connection would
/// otherwise let safe Rust drop the VFS while SQLite still refers to it.
pub(in crate::checkpoints) struct Database {
    connection: Connection,
    _vfs: LedgerVfs,
}
impl Deref for Database {
    type Target = Connection;
    fn deref(&self) -> &Connection {
        &self.connection
    }
}
impl Database {
    pub fn transaction_with_behavior(
        &mut self,
        behavior: rusqlite::TransactionBehavior,
    ) -> rusqlite::Result<rusqlite::Transaction<'_>> {
        self.connection.transaction_with_behavior(behavior)
    }
}
impl Drop for LedgerVfs {
    fn drop(&mut self) {
        // The enclosing database owns and closes its connection first. SQLite
        // never retains this per-connection VFS after its final xClose.
        unsafe { sql::sqlite3_vfs_unregister(&mut *self.raw) };
    }
}
unsafe fn context<'a>(vfs: *mut sql::sqlite3_vfs) -> &'a Context {
    &*((*vfs).pAppData.cast::<Context>())
}
impl Context {
    unsafe fn approved(&self, name: *const c_char) -> Option<&File> {
        if name.is_null() {
            return None;
        }
        let name = CStr::from_ptr(name);
        if name == self.main_name.as_c_str() {
            Some(&self.main)
        } else if name == self.journal_name.as_c_str() {
            Some(&self.journal)
        } else {
            None
        }
    }
}
unsafe extern "C" fn open(
    vfs: *mut sql::sqlite3_vfs,
    name: *const c_char,
    file: *mut sql::sqlite3_file,
    flags: c_int,
    output: *mut c_int,
) -> c_int {
    let ctx = context(vfs);
    let Some(expected) = ctx.approved(name) else {
        return sql::SQLITE_CANTOPEN;
    };
    let allowed = sql::SQLITE_OPEN_MAIN_DB | sql::SQLITE_OPEN_MAIN_JOURNAL;
    if flags & allowed == 0
        || flags & (sql::SQLITE_OPEN_DELETEONCLOSE | sql::SQLITE_OPEN_EXCLUSIVE) != 0
    {
        return sql::SQLITE_CANTOPEN;
    }
    let Some(call) = (*ctx.parent).xOpen else {
        return sql::SQLITE_CANTOPEN;
    };
    // Both names already exist with explicit ACLs. The native VFS may open
    // them, but may never create a replacement or an unapproved temporary file.
    let result = call(
        ctx.parent,
        name,
        file,
        flags & !sql::SQLITE_OPEN_CREATE,
        output,
    );
    if result != sql::SQLITE_OK {
        return result;
    }
    if !(ctx.verify)(file, expected) {
        if let Some(close) = (*file).pMethods.as_ref().and_then(|m| m.xClose) {
            close(file);
        }
        (*file).pMethods = ptr::null();
        return sql::SQLITE_CANTOPEN;
    }
    sql::SQLITE_OK
}
unsafe extern "C" fn delete(
    vfs: *mut sql::sqlite3_vfs,
    name: *const c_char,
    _sync_directory: c_int,
) -> c_int {
    let ctx = context(vfs);
    if name.is_null() || CStr::from_ptr(name) != ctx.journal_name.as_c_str() {
        return sql::SQLITE_IOERR_DELETE;
    }
    if ctx
        .journal
        .set_len(0)
        .and_then(|_| ctx.journal.sync_all())
        .is_ok()
    {
        sql::SQLITE_OK
    } else {
        sql::SQLITE_IOERR_TRUNCATE
    }
}
unsafe extern "C" fn access(
    vfs: *mut sql::sqlite3_vfs,
    name: *const c_char,
    flags: c_int,
    output: *mut c_int,
) -> c_int {
    let ctx = context(vfs);
    if ctx.approved(name).is_none() {
        *output = 0;
        return sql::SQLITE_OK;
    }
    match (*ctx.parent).xAccess {
        Some(call) => call(ctx.parent, name, flags, output),
        None => sql::SQLITE_IOERR_ACCESS,
    }
}
unsafe extern "C" fn full_path(
    vfs: *mut sql::sqlite3_vfs,
    name: *const c_char,
    size: c_int,
    output: *mut c_char,
) -> c_int {
    let parent = context(vfs).parent;
    match (*parent).xFullPathname {
        Some(call) => call(parent, name, size, output),
        None => sql::SQLITE_CANTOPEN,
    }
}
unsafe extern "C" fn randomness(vfs: *mut sql::sqlite3_vfs, n: c_int, out: *mut c_char) -> c_int {
    let parent = context(vfs).parent;
    (*parent).xRandomness.map_or(0, |call| call(parent, n, out))
}
unsafe extern "C" fn sleep(vfs: *mut sql::sqlite3_vfs, micros: c_int) -> c_int {
    let parent = context(vfs).parent;
    (*parent).xSleep.map_or(0, |call| call(parent, micros))
}
unsafe extern "C" fn time(vfs: *mut sql::sqlite3_vfs, out: *mut f64) -> c_int {
    let parent = context(vfs).parent;
    (*parent)
        .xCurrentTime
        .map_or(sql::SQLITE_ERROR, |call| call(parent, out))
}
unsafe extern "C" fn time64(vfs: *mut sql::sqlite3_vfs, out: *mut i64) -> c_int {
    let parent = context(vfs).parent;
    (*parent)
        .xCurrentTimeInt64
        .map_or(sql::SQLITE_ERROR, |call| call(parent, out))
}
unsafe extern "C" fn last_error(vfs: *mut sql::sqlite3_vfs, n: c_int, out: *mut c_char) -> c_int {
    let parent = context(vfs).parent;
    (*parent)
        .xGetLastError
        .map_or(0, |call| call(parent, n, out))
}
unsafe extern "C" fn authorize(
    _: *mut c_void,
    action: c_int,
    name: *const c_char,
    value: *const c_char,
    _: *const c_char,
    _: *const c_char,
) -> c_int {
    if action == sql::SQLITE_ATTACH || action == sql::SQLITE_DETACH {
        return sql::SQLITE_DENY;
    }
    if action == sql::SQLITE_PRAGMA
        && !name.is_null()
        && CStr::from_ptr(name)
            .to_bytes()
            .eq_ignore_ascii_case(b"journal_mode")
        && !value.is_null()
        && !CStr::from_ptr(value)
            .to_bytes()
            .eq_ignore_ascii_case(b"persist")
    {
        return sql::SQLITE_DENY;
    }
    sql::SQLITE_OK
}

impl LedgerVfs {
    fn new(path: &Path, main: File, journal: File, verify: Verify) -> Result<Self, String> {
        let input = CString::new(path.to_str().ok_or("活动账本路径编码无效")?)
            .map_err(|_| "活动账本路径无效")?;
        // Initialize SQLite before looking up its built-in VFS. sqlite3_vfs_find
        // itself does not initialize the OS layer in all builds.
        if unsafe { sql::sqlite3_initialize() } != sql::SQLITE_OK {
            return Err("活动账本存储初始化失败".into());
        }
        let parent = unsafe { sql::sqlite3_vfs_find(ptr::null()) };
        if parent.is_null() {
            return Err("活动账本缺少本机文件系统接口".into());
        }
        let max = unsafe { (*parent).mxPathname };
        if !(1..=65536).contains(&max) {
            return Err("活动账本路径上限无效".into());
        }
        let mut full = vec![0u8; max as usize + 1];
        let Some(resolve) = (unsafe { (*parent).xFullPathname }) else {
            return Err("活动账本缺少路径解析接口".into());
        };
        if unsafe {
            resolve(
                parent,
                input.as_ptr(),
                full.len() as c_int,
                full.as_mut_ptr().cast(),
            )
        } != sql::SQLITE_OK
        {
            return Err("活动账本路径无法解析".into());
        }
        let main_name = CStr::from_bytes_until_nul(&full)
            .map_err(|_| "活动账本路径未正确终止")?
            .to_owned();
        let mut journal_name = main_name.as_bytes().to_vec();
        journal_name.extend_from_slice(b"-journal");
        let mut context = Box::new(Context {
            parent,
            main_name,
            journal_name: CString::new(journal_name).map_err(|_| "活动账本日志路径无效")?,
            main,
            journal,
            verify,
        });
        let name = CString::new(format!("lumo-ledger-{}", uuid::Uuid::new_v4()))
            .map_err(|_| "活动账本接口名称无效")?;
        let mut raw: Box<sql::sqlite3_vfs> = Box::new(unsafe { std::mem::zeroed() });
        raw.iVersion = if unsafe { (*parent).iVersion } >= 2 {
            2
        } else {
            1
        };
        raw.szOsFile = unsafe { (*parent).szOsFile };
        raw.mxPathname = max;
        raw.zName = name.as_ptr();
        raw.pAppData = (&mut *context as *mut Context).cast::<c_void>();
        raw.xOpen = Some(open);
        raw.xDelete = Some(delete);
        raw.xAccess = Some(access);
        raw.xFullPathname = Some(full_path);
        raw.xRandomness = Some(randomness);
        raw.xSleep = Some(sleep);
        raw.xCurrentTime = Some(time);
        raw.xGetLastError = Some(last_error);
        raw.xCurrentTimeInt64 = Some(time64);
        if unsafe { sql::sqlite3_vfs_register(&mut *raw, 0) } != sql::SQLITE_OK {
            return Err("活动账本接口注册失败".into());
        }
        Ok(Self {
            raw,
            _context: context,
            name,
        })
    }
    fn connect(&self, path: &Path) -> Result<Connection, String> {
        let flags = OpenFlags::SQLITE_OPEN_READ_WRITE
            | OpenFlags::SQLITE_OPEN_NO_MUTEX
            | OpenFlags::SQLITE_OPEN_PRIVATE_CACHE;
        let db = Connection::open_with_flags_and_vfs(path, flags, self.name.to_str().unwrap())
            .map_err(crate::checkpoints::failure)?;
        if unsafe { sql::sqlite3_set_authorizer(db.handle(), Some(authorize), ptr::null_mut()) }
            != sql::SQLITE_OK
        {
            return Err("活动账本存储策略设置失败".into());
        }
        db.busy_timeout(std::time::Duration::from_secs(5))
            .map_err(crate::checkpoints::failure)?;
        db.execute_batch(
            "PRAGMA temp_store=MEMORY; PRAGMA journal_mode=PERSIST; PRAGMA synchronous=FULL;",
        )
        .map_err(crate::checkpoints::failure)?;
        let mode: String = db
            .query_row("PRAGMA journal_mode", [], |r| r.get(0))
            .map_err(crate::checkpoints::failure)?;
        if mode != "persist" {
            return Err("活动账本未启用持久回滚日志".into());
        }
        Ok(db)
    }
}

pub(in crate::checkpoints) fn open_database(
    path: &Path,
    main: File,
    journal: File,
    verify: Verify,
) -> Result<Database, String> {
    let vfs = LedgerVfs::new(path, main, journal, verify)?;
    let connection = vfs.connect(path)?;
    Ok(Database {
        connection,
        _vfs: vfs,
    })
}

#[cfg(test)]
mod tests;
