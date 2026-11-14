//! FILE_RENAME_INFORMATION has pointer-sized alignment. Keep its construction
//! portable so both 32/64-bit layouts and every no-replace flag are tested even
//! when no Windows runtime is available. The OS call itself remains native.
use super::names;

pub(super) struct RenameRecord {
    storage: Vec<u64>,
    length: u32,
}
impl RenameRecord {
    pub fn new(name: &str, root: u64, pointer_bytes: usize) -> Result<Self, String> {
        names::component(name)?;
        if ![4, 8].contains(&pointer_bytes)
            || root == 0
            || (pointer_bytes == 4 && root > u32::MAX as u64)
        {
            return Err("Windows 恢复目标目录句柄无效".into());
        }
        let root_offset = pointer_bytes; // 4-byte union then pointer alignment.
        let length_offset = root_offset + pointer_bytes;
        let name_offset = length_offset + 4;
        let units = name.encode_utf16().collect::<Vec<_>>();
        let name_bytes = units.len() * 2;
        let length = name_offset + name_bytes;
        let mut storage = vec![0u64; length.div_ceil(8)];
        let bytes = unsafe {
            std::slice::from_raw_parts_mut(storage.as_mut_ptr().cast::<u8>(), storage.len() * 8)
        };
        // The entire union remains zero: ReplaceIfExists=false and no POSIX or
        // ignore-readonly flags can be injected by a caller or persisted name.
        bytes[root_offset..root_offset + pointer_bytes]
            .copy_from_slice(&root.to_le_bytes()[..pointer_bytes]);
        bytes[length_offset..length_offset + 4].copy_from_slice(&(name_bytes as u32).to_le_bytes());
        for (i, unit) in units.iter().enumerate() {
            bytes[name_offset + i * 2..name_offset + i * 2 + 2]
                .copy_from_slice(&unit.to_le_bytes());
        }
        Ok(Self {
            storage,
            length: length as u32,
        })
    }
    pub fn as_ptr(&self) -> *const std::ffi::c_void {
        self.storage.as_ptr().cast()
    }
    pub fn len(&self) -> u32 {
        self.length
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn native_rename_packets_preserve_unicode_alignment_and_no_replace() {
        for pointer in [4, 8] {
            let record = RenameRecord::new("设计稿🦀.txt", 0x12345678, pointer).unwrap();
            let bytes = unsafe {
                std::slice::from_raw_parts(record.as_ptr().cast::<u8>(), record.len() as usize)
            };
            assert!(bytes[..pointer].iter().all(|b| *b == 0));
            assert_eq!(
                &bytes[pointer..pointer * 2],
                &0x12345678u64.to_le_bytes()[..pointer]
            );
            let n = u32::from_le_bytes(bytes[pointer * 2..pointer * 2 + 4].try_into().unwrap())
                as usize;
            assert_eq!(n, "设计稿🦀.txt".encode_utf16().count() * 2);
            let units = bytes[pointer * 2 + 4..]
                .chunks_exact(2)
                .map(|v| u16::from_le_bytes([v[0], v[1]]))
                .collect::<Vec<_>>();
            assert_eq!(String::from_utf16(&units).unwrap(), "设计稿🦀.txt");
            assert_eq!(record.len() as usize, pointer * 2 + 4 + n);
        }
    }
    #[test]
    fn packets_reject_paths_aliases_devices_and_invalid_handles() {
        for name in ["", "..", "a/b", "a\\b", "a:stream", "NUL", "x.", "x "] {
            assert!(RenameRecord::new(name, 1, 8).is_err());
        }
        for (handle, pointer) in [(0, 8), (1, 0), (1, 16), (u32::MAX as u64 + 1, 4)] {
            assert!(RenameRecord::new("file", handle, pointer).is_err());
        }
        assert!(RenameRecord::new("file", u64::MAX, 8).is_ok());
    }
}
