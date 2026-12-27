use std::{env, io, path::Path, ptr};
use windows_sys::Win32::{
    System::Environment::ExpandEnvironmentStringsW,
    UI::WindowsAndMessaging::{
        SendMessageTimeoutW, HWND_BROADCAST, SMTO_ABORTIFHUNG, WM_SETTINGCHANGE,
    },
};
use winreg::{
    enums::{RegType, HKEY_CURRENT_USER, KEY_QUERY_VALUE, KEY_SET_VALUE, REG_EXPAND_SZ, REG_SZ},
    types::{FromRegValue, ToRegValue},
    RegKey,
};

const ENVIRONMENT_KEY: &str = "Environment";
const CLI_KEY: &str = r"Software\Lumo\CLI";
const MANAGED_PATH: &str = "ManagedPath";

pub(super) fn register(directory: &Path) -> io::Result<()> {
    let entry = path_entry(directory)?;
    let user = RegKey::predef(HKEY_CURRENT_USER);
    let (environment, _) = user.create_subkey(ENVIRONMENT_KEY)?;
    let (ownership, _) = user.create_subkey(CLI_KEY)?;
    let previous: Option<String> = optional(ownership.get_value(MANAGED_PATH))?;
    let (current, kind) = read_path(&environment)?;
    let owned_path_removed = previous
        .as_deref()
        .and_then(|owned| remove_entry(&current, owned));

    if previous.as_deref() == Some(&entry) && owned_path_removed.is_some() {
        return Ok(());
    }

    let path = owned_path_removed.as_deref().unwrap_or(&current);
    if contains_directory(path, directory, kind == REG_EXPAND_SZ) {
        if path != current {
            write_path(&environment, kind, path)?;
            broadcast_change();
        }
        return clear_ownership(&ownership);
    }

    let updated = if path.is_empty() {
        entry.clone()
    } else {
        format!("{entry};{path}")
    };
    ownership.set_value(MANAGED_PATH, &entry)?;
    if let Err(error) = write_path(&environment, kind, &updated) {
        if let Some(previous) = previous {
            let _ = ownership.set_value(MANAGED_PATH, &previous);
        } else {
            let _ = clear_ownership(&ownership);
        }
        return Err(error);
    }
    broadcast_change();
    Ok(())
}

pub(super) fn unregister(directory: &Path) -> io::Result<()> {
    let user = RegKey::predef(HKEY_CURRENT_USER);
    let access = KEY_QUERY_VALUE | KEY_SET_VALUE;
    let Some(ownership) = optional(user.open_subkey_with_flags(CLI_KEY, access))? else {
        return Ok(());
    };
    let entry = path_entry(directory)?;
    let owned: Option<String> = optional(ownership.get_value(MANAGED_PATH))?;
    if owned.as_deref() != Some(&entry) {
        return Ok(());
    }
    if let Some(environment) = optional(user.open_subkey_with_flags(ENVIRONMENT_KEY, access))? {
        let (current, kind) = read_path(&environment)?;
        if let Some(path) = remove_entry(&current, &entry) {
            write_path(&environment, kind, &path)?;
            broadcast_change();
        }
    }
    clear_ownership(&ownership)
}

fn path_entry(directory: &Path) -> io::Result<String> {
    env::join_paths([directory])
        .map_err(io::Error::other)?
        .into_string()
        .map_err(|_| {
            io::Error::new(
                io::ErrorKind::InvalidInput,
                "invalid Unicode in CLI directory",
            )
        })
}

fn optional<T>(result: io::Result<T>) -> io::Result<Option<T>> {
    match result {
        Ok(value) => Ok(Some(value)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

fn read_path(environment: &RegKey) -> io::Result<(String, RegType)> {
    let Some(raw) = optional(environment.get_raw_value("Path"))? else {
        return Ok((String::new(), REG_SZ));
    };
    if raw.vtype != REG_SZ && raw.vtype != REG_EXPAND_SZ {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "user PATH is not a string",
        ));
    }
    Ok((String::from_reg_value(&raw)?, raw.vtype))
}

fn write_path(environment: &RegKey, kind: RegType, path: &str) -> io::Result<()> {
    if path.is_empty() {
        return optional(environment.delete_value("Path")).map(|_| ());
    }
    if path.encode_utf16().count() >= 32_767 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "user PATH exceeds the Windows limit",
        ));
    }
    let mut value = path.to_reg_value();
    value.vtype = kind;
    environment.set_raw_value("Path", &value)
}

fn clear_ownership(ownership: &RegKey) -> io::Result<()> {
    optional(ownership.delete_value(MANAGED_PATH)).map(|_| ())
}

fn contains_directory(path: &str, directory: &Path, expandable: bool) -> bool {
    fn normalize(path: &Path) -> String {
        path.to_string_lossy()
            .replace('/', "\\")
            .trim_end_matches('\\')
            .to_lowercase()
    }
    let expanded = expandable.then(|| expand(path)).flatten();
    let directory = normalize(directory);
    env::split_paths(expanded.as_deref().unwrap_or(path)).any(|item| normalize(&item) == directory)
}

fn expand(path: &str) -> Option<String> {
    let source: Vec<_> = path.encode_utf16().chain([0]).collect();
    let len = unsafe { ExpandEnvironmentStringsW(source.as_ptr(), ptr::null_mut(), 0) };
    if len == 0 {
        return None;
    }
    let mut buffer = vec![0; len as usize];
    let written = unsafe { ExpandEnvironmentStringsW(source.as_ptr(), buffer.as_mut_ptr(), len) };
    if written == 0 || written > len {
        return None;
    }
    String::from_utf16(&buffer[..written as usize - 1]).ok()
}

fn remove_entry(path: &str, entry: &str) -> Option<String> {
    // Preserve adjacent entries verbatim, including quotes, empty entries and variables.
    if entry.is_empty() {
        return None;
    }
    let (start, _) = path.match_indices(entry).find(|&(start, _)| {
        let end = start + entry.len();
        (start == 0 || path.as_bytes()[start - 1] == b';')
            && (end == path.len() || path.as_bytes()[end] == b';')
            && path[..start].bytes().filter(|&byte| byte == b'"').count() % 2 == 0
    })?;
    let end = start + entry.len();
    if end < path.len() {
        Some(format!("{}{}", &path[..start], &path[end + 1..]))
    } else {
        Some(path[..start.saturating_sub(1)].to_owned())
    }
}

fn broadcast_change() {
    let environment: Vec<_> = ENVIRONMENT_KEY.encode_utf16().chain([0]).collect();
    unsafe {
        SendMessageTimeoutW(
            HWND_BROADCAST,
            WM_SETTINGCHANGE,
            0,
            environment.as_ptr() as isize,
            SMTO_ABORTIFHUNG,
            200,
            ptr::null_mut(),
        );
    }
}
