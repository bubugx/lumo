//! Bounded FILE_STREAM_INFO and attribute policy. The checkpoint manifest only
//! represents ordinary unnamed file data, so unrepresented metadata must never
//! silently become a supposedly complete snapshot. Native queries stay in handles.
const HEADER: usize = 24;
const DIRECTORY: u32 = 0x10;
const ARCHIVE: u32 = 0x20;
const NORMAL: u32 = 0x80;
const READONLY: u32 = 1;

pub(super) fn attributes(value: u32, directory: bool) -> Result<(), String> {
    // Windows ignores the directory read-only flag for ordinary file access;
    // it is nevertheless unrepresented metadata when moving that directory.
    if value & READONLY != 0 {
        return Err("Windows 检查点暂不保存只读属性，已保留原文件或目录。".into());
    }
    if (value & DIRECTORY != 0) != directory
        || value & !(DIRECTORY | ARCHIVE | NORMAL) != 0
        || value & NORMAL != 0 && value != NORMAL
    {
        return Err("Windows 文件含检查点尚未保存的属性，未将其视为可完整恢复的普通文件。".into());
    }
    Ok(())
}

/// GetFileInformationByHandleEx has no byte-count output: the final entry's
/// NextEntryOffset=0 terminates the list; unused buffer tail is not another row.
pub(super) fn unnamed_size(bytes: &[u8]) -> Result<Option<u64>, String> {
    if bytes.len() > 128 * 1024 {
        return Err("Windows 数据流记录超过检查上限".into());
    }
    let mut at = 0usize;
    let mut unnamed = None;
    loop {
        let row = bytes
            .get(at..)
            .filter(|b| b.len() >= HEADER)
            .ok_or("Windows 数据流记录不完整")?;
        let next = u32::from_le_bytes(row[..4].try_into().unwrap()) as usize;
        let name_len = u32::from_le_bytes(row[4..8].try_into().unwrap()) as usize;
        let size = i64::from_le_bytes(row[8..16].try_into().unwrap());
        let allocated = i64::from_le_bytes(row[16..24].try_into().unwrap());
        let end = HEADER
            .checked_add(name_len)
            .ok_or("Windows 数据流名称溢出")?;
        if name_len % 2 != 0
            || size < 0
            || allocated < 0
            || next != 0 && (next % 8 != 0 || next < end || next >= row.len())
        {
            return Err("Windows 数据流记录长度或偏移无效".into());
        }
        let name = row.get(HEADER..end).ok_or("Windows 数据流名称不完整")?;
        let name = String::from_utf16(
            &name
                .chunks_exact(2)
                .map(|b| u16::from_le_bytes([b[0], b[1]]))
                .collect::<Vec<_>>(),
        )
        .map_err(|_| "Windows 数据流名称编码无效")?;
        // The documented default stream can have either spelling; NTFS uses
        // ::$DATA, while other supporting filesystems may return an empty name.
        if !name.is_empty() && name != "::$DATA" {
            return Err(
                "Windows 文件或目录包含命名数据流，检查点暂不保存这些数据，已保留原内容。".into(),
            );
        }
        if unnamed.replace(size as u64).is_some() {
            return Err("Windows 数据流记录重复，不能确认文件完整性".into());
        }
        if next == 0 {
            return Ok(unnamed);
        }
        at = at.checked_add(next).ok_or("Windows 数据流偏移溢出")?;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn record(name: &str, size: i64) -> Vec<u8> {
        let units = name.encode_utf16().collect::<Vec<_>>();
        let mut bytes = vec![0; HEADER];
        bytes[4..8].copy_from_slice(&(units.len() as u32 * 2).to_le_bytes());
        bytes[8..16].copy_from_slice(&size.to_le_bytes());
        bytes[16..24].copy_from_slice(&size.to_le_bytes());
        for unit in units {
            bytes.extend(unit.to_le_bytes());
        }
        bytes
    }
    fn pair(a: &[u8], b: &[u8]) -> Vec<u8> {
        let mut bytes = a.to_vec();
        bytes.resize((bytes.len() + 7) / 8 * 8, 0);
        let next = bytes.len() as u32;
        bytes[..4].copy_from_slice(&next.to_le_bytes());
        bytes.extend(b);
        bytes
    }
    #[test]
    fn unnamed_data_accepts_zero_and_large_sizes_and_ignores_unused_buffer_tail() {
        for size in [0, 42, i64::MAX] {
            for name in ["", "::$DATA"] {
                let mut bytes = record(name, size);
                bytes.resize(4096, 0);
                assert_eq!(unnamed_size(&bytes).unwrap(), Some(size as u64));
            }
        }
    }
    #[test]
    fn named_streams_and_duplicate_unnamed_records_are_rejected_in_any_order() {
        let main = record("::$DATA", 12);
        for name in [
            ":Zone.Identifier:$DATA",
            ":hidden:$DATA",
            ":交互:$DATA",
            ":$INDEX_ALLOCATION",
        ] {
            let named = record(name, 0);
            assert!(unnamed_size(&named).unwrap_err().contains("命名数据流"));
            assert!(unnamed_size(&pair(&main, &named)).is_err());
            assert!(unnamed_size(&pair(&named, &main)).is_err());
        }
        assert!(unnamed_size(&pair(&main, &main)).is_err());
    }
    #[test]
    fn malformed_stream_headers_lengths_offsets_and_utf16_fail_closed() {
        let good = record("::$DATA", 5);
        for length in 0..good.len() {
            assert!(unnamed_size(&good[..length]).is_err());
        }
        for offset in [1u32, 8, 24, 32, u32::MAX] {
            let mut bad = pair(&good, &good);
            bad[..4].copy_from_slice(&offset.to_le_bytes());
            assert!(unnamed_size(&bad).is_err());
        }
        for length in [1u32, u32::MAX] {
            let mut bad = good.clone();
            bad[4..8].copy_from_slice(&length.to_le_bytes());
            assert!(unnamed_size(&bad).is_err());
        }
        for at in [8usize, 16] {
            let mut bad = good.clone();
            bad[at..at + 8].copy_from_slice(&(-1i64).to_le_bytes());
            assert!(unnamed_size(&bad).is_err());
        }
        let mut bad = good.clone();
        bad[HEADER..HEADER + 2].copy_from_slice(&0xd800u16.to_le_bytes());
        assert!(unnamed_size(&bad).is_err());
        assert!(unnamed_size(&vec![0; 128 * 1024 + 1]).is_err());
    }
    #[test]
    fn only_represented_ordinary_attributes_are_accepted() {
        for value in [0, NORMAL, ARCHIVE] {
            attributes(value, false).unwrap();
        }
        for value in [DIRECTORY, DIRECTORY | ARCHIVE] {
            attributes(value, true).unwrap();
        }
        for bit in 0..32 {
            let flag = 1u32 << bit;
            if ![DIRECTORY, ARCHIVE, NORMAL].contains(&flag) {
                assert!(attributes(ARCHIVE | flag, false).is_err(), "{flag:x}");
                assert!(attributes(DIRECTORY | flag, true).is_err(), "{flag:x}");
            }
        }
        assert!(attributes(DIRECTORY, false).is_err());
        assert!(attributes(ARCHIVE, true).is_err());
        assert!(attributes(NORMAL | ARCHIVE, false).is_err());
    }
}
