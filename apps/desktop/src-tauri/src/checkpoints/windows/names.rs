//! Kept platform-independent so ambiguous Windows names and native directory
//! record boundaries are tested on every host, not only cross-compiled.

pub(super) fn component(value: &str) -> Result<(), String> {
    if value.is_empty()
        || value == "."
        || value == ".."
        || value.ends_with([' ', '.'])
        || value.encode_utf16().count() > 255
        || value
            .chars()
            .any(|c| c <= '\u{1f}' || "<>:\"/\\|?*".contains(c))
    {
        return Err("Windows 检查点路径包含无效名称、备用数据流或路径别名".into());
    }
    let stem = value
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end_matches(' ')
        .to_uppercase();
    let reserved = ["CON", "PRN", "AUX", "NUL", "CLOCK$", "CONIN$", "CONOUT$"]
        .contains(&stem.as_str())
        || ["COM", "LPT"].iter().any(|prefix| {
            stem.strip_prefix(prefix).is_some_and(|n| {
                matches!(
                    n,
                    "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
                )
            })
        });
    if reserved {
        return Err("Windows 检查点路径不能使用系统设备名称".into());
    }
    Ok(())
}

pub(super) fn relative(path: &str) -> Result<Vec<&str>, String> {
    // Empty is reserved for explicitly opening the anchor directory itself.
    if path.is_empty() {
        return Err("Windows 检查点相对路径为空".into());
    }
    let parts = path.split('/').collect::<Vec<_>>();
    for part in &parts {
        component(part)?;
        if part.eq_ignore_ascii_case(".git") {
            return Err("工作区检查点路径不能进入 Git 内部目录".into());
        }
    }
    Ok(parts)
}

/// Decode a single FILE_NAMES_INFORMATION record. NtQueryDirectoryFile is
/// requested with ReturnSingleEntry, so chained/truncated records are errors.
pub(super) fn directory_name(record: &[u8]) -> Result<String, String> {
    if record.len() < 12 {
        return Err("Windows 目录记录不完整".into());
    }
    let next = u32::from_le_bytes(record[0..4].try_into().unwrap());
    let length = u32::from_le_bytes(record[8..12].try_into().unwrap()) as usize;
    if next != 0 || length == 0 || length % 2 != 0 || length > record.len() - 12 {
        return Err("Windows 目录记录边界无效".into());
    }
    let units = record[12..12 + length]
        .chunks_exact(2)
        .map(|v| u16::from_le_bytes([v[0], v[1]]))
        .collect::<Vec<_>>();
    let name = String::from_utf16(&units).map_err(|_| "Windows 目录包含无效 Unicode 名称")?;
    if name != "." && name != ".." {
        component(&name)?;
    }
    Ok(name)
}

/// FILE_NAME_INFO returns the long path associated with an opened handle.
/// Checking its final component prevents an 8.3 alias from bypassing path rules.
pub(super) fn opened_name(record: &[u8], requested: &str) -> Result<(), String> {
    if record.len() < 4 {
        return Err("Windows 文件名称记录不完整".into());
    }
    let length = u32::from_le_bytes(record[..4].try_into().unwrap()) as usize;
    if length == 0 || length % 2 != 0 || length > record.len() - 4 {
        return Err("Windows 文件名称记录边界无效".into());
    }
    let units = record[4..4 + length]
        .chunks_exact(2)
        .map(|v| u16::from_le_bytes([v[0], v[1]]))
        .collect::<Vec<_>>();
    let path = String::from_utf16(&units).map_err(|_| "Windows 文件名称编码无效")?;
    let actual = path.rsplit('\\').next().ok_or("Windows 文件名称为空")?;
    component(actual)?;
    // Git preserves spelling. Accept ASCII case differences, but never guess
    // a Unicode case mapping or accept a short name as a different long name.
    if !actual.eq_ignore_ascii_case(requested) {
        return Err("Windows 检查点路径使用短文件名别名，或名称在打开时已改变".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_windows_namespace_and_device_aliases() {
        for name in [
            "",
            ".",
            "..",
            "x.",
            "x ",
            "a:b",
            "C:",
            "a/b",
            "a\\b",
            "a\0b",
            "a\nb",
            "a?",
            "a*",
            "a|",
            "a<",
            "a>",
            "a\"",
            "CON",
            "nul.txt",
            "con .txt",
            "COM1.log",
            "lpt9",
            "COM¹",
            "LPT².txt",
            "CONIN$",
            "CONOUT$.txt",
            "CLOCK$",
        ] {
            assert!(component(name).is_err(), "{name:?}");
        }
        for name in [
            "hello.ts",
            "设计稿.png",
            "read me.md",
            "COM10",
            "console",
            "a..b",
            "résumé",
            "🦀.txt",
            "x~1",
        ] {
            assert!(component(name).is_ok(), "{name:?}");
        }
        assert!(component(&"🦀".repeat(128)).is_err());
        assert!(component(&"x".repeat(255)).is_ok());
        assert!(component(&"x".repeat(256)).is_err());
    }

    #[test]
    fn relative_paths_cannot_escape_or_enter_git() {
        for path in [
            "",
            "/x",
            "x/",
            "x//y",
            "x/../y",
            "./x",
            "C:/x",
            "\\\\server\\x",
            "a/.GIT/config",
            "a/.git /config",
            "x/COM1",
        ] {
            assert!(relative(path).is_err(), "{path:?}");
        }
        assert_eq!(relative("src/设计稿.md").unwrap(), ["src", "设计稿.md"]);
    }

    fn record(name: &str) -> Vec<u8> {
        let units = name.encode_utf16().collect::<Vec<_>>();
        let mut bytes = vec![0; 12];
        bytes[8..12].copy_from_slice(&(units.len() as u32 * 2).to_le_bytes());
        bytes.extend(units.iter().flat_map(|v| v.to_le_bytes()));
        bytes
    }

    #[test]
    fn directory_records_require_valid_lengths_and_unicode() {
        for name in [".", "..", "hello.ts", "设计稿🦀.png"] {
            assert_eq!(directory_name(&record(name)).unwrap(), name);
        }
        let bytes = record("hello.ts");
        for length in 0..bytes.len() {
            assert!(directory_name(&bytes[..length]).is_err());
        }
        let mut bad = bytes.clone();
        bad[0..4].copy_from_slice(&12u32.to_le_bytes());
        assert!(directory_name(&bad).is_err());
        bad = bytes.clone();
        bad[8..12].copy_from_slice(&u32::MAX.to_le_bytes());
        assert!(directory_name(&bad).is_err());
        bad = record("x");
        bad[12..14].copy_from_slice(&0xd800u16.to_le_bytes());
        assert!(directory_name(&bad).is_err());
        assert!(directory_name(&record("a:b")).is_err());
    }

    #[test]
    fn opened_long_names_cannot_be_replaced_with_short_aliases() {
        let file_record = |name: &str| {
            let units = name.encode_utf16().collect::<Vec<_>>();
            let mut bytes = (units.len() as u32 * 2).to_le_bytes().to_vec();
            bytes.extend(units.iter().flat_map(|v| v.to_le_bytes()));
            bytes
        };
        let bytes = file_record("\\repo\\Long File Name.txt");
        assert!(opened_name(&bytes, "long file name.TXT").is_ok());
        assert!(opened_name(&bytes, "LONGFI~1.TXT").is_err());
        assert!(opened_name(&file_record("\\repo\\.git"), "GIT~1").is_err());
        assert!(opened_name(&file_record("\\repo\\设计稿🦀.png"), "设计稿🦀.png").is_ok());
        for length in 0..bytes.len() {
            assert!(opened_name(&bytes[..length], "Long File Name.txt").is_err());
        }
        assert!(opened_name(&file_record("\\repo\\"), "anything").is_err());
        assert!(opened_name(&file_record("\\repo\\file.txt:hidden"), "file.txt:hidden").is_err());
    }
}
