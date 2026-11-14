//! Strict policy for the self-relative Windows security descriptors returned by
//! GetSecurityInfo. Pure parsing keeps malformed ACL coverage portable.
const FILE_ALL_ACCESS: u32 = 0x001f01ff;

#[derive(Debug, PartialEq, Eq)]
pub(super) struct Dacl {
    pub present: bool,
    pub protected: bool,
    pub bytes: Option<Vec<u8>>,
}
/// Generic, bounded DACL image for inheritance comparison. This is not the
/// private-storage policy below; native callers also require a valid OS SD.
pub(super) fn dacl(descriptor: &[u8]) -> Result<Dacl, String> {
    if descriptor.len() < 20 || descriptor[0] != 1 {
        return Err("Windows 访问控制记录无效".into());
    }
    let control = word(descriptor, 2)?;
    if control & 0x8000 == 0 {
        return Err("Windows 访问控制记录必须是自相对格式".into());
    }
    let present = control & 4 != 0;
    let protected = control & 0x1000 != 0;
    let offset = dword(descriptor, 16)? as usize;
    if !present || offset == 0 {
        if !present && offset != 0 {
            return Err("Windows 访问控制记录的存在标志不一致".into());
        }
        return Ok(Dacl {
            present,
            protected,
            bytes: None,
        });
    }
    if offset < 20 || offset % 4 != 0 {
        return Err("Windows 访问控制表偏移无效".into());
    }
    let tail = descriptor.get(offset..).ok_or("Windows 访问控制表缺失")?;
    if tail.len() < 8 || ![2, 4].contains(&tail[0]) {
        return Err("Windows 访问控制表版本无效".into());
    }
    let size = word(tail, 2)? as usize;
    let bytes = tail
        .get(..size)
        .filter(|v| v.len() >= 8)
        .ok_or("Windows 访问控制表长度无效")?;
    let mut at = 8usize;
    for _ in 0..word(bytes, 4)? {
        let size = word(bytes, at + 2)? as usize;
        if size < 4 || size % 4 != 0 {
            return Err("Windows 访问控制条目大小无效".into());
        }
        at = at.checked_add(size).ok_or("Windows 访问控制条目溢出")?;
        if at > bytes.len() {
            return Err("Windows 访问控制条目越界".into());
        }
    }
    Ok(Dacl {
        present,
        protected,
        bytes: Some(bytes.to_vec()),
    })
}

fn word(bytes: &[u8], at: usize) -> Result<u16, String> {
    let value = bytes.get(at..at + 2).ok_or("Windows 权限记录不完整")?;
    Ok(u16::from_le_bytes(value.try_into().unwrap()))
}
fn dword(bytes: &[u8], at: usize) -> Result<u32, String> {
    let value = bytes.get(at..at + 4).ok_or("Windows 权限记录不完整")?;
    Ok(u32::from_le_bytes(value.try_into().unwrap()))
}
pub(super) fn sid(bytes: &[u8]) -> Result<&[u8], String> {
    if bytes.len() < 8 || bytes[0] != 1 || bytes[1] > 15 {
        return Err("Windows 用户 SID 无效".into());
    }
    bytes
        .get(..8 + bytes[1] as usize * 4)
        .ok_or("Windows 用户 SID 不完整".into())
}
pub(super) fn sid_text(bytes: &[u8]) -> Result<String, String> {
    let bytes = sid(bytes)?;
    let authority = bytes[2..8]
        .iter()
        .fold(0u64, |n, v| n * 256 + u64::from(*v));
    let mut text = format!("S-1-{authority}");
    for value in bytes[8..].chunks_exact(4) {
        text.push_str(&format!(
            "-{}",
            u32::from_le_bytes(value.try_into().unwrap())
        ));
    }
    Ok(text)
}

pub(super) fn validate(descriptor: &[u8], current_user: &[u8]) -> Result<(), String> {
    if descriptor.len() < 20 || descriptor[0] != 1 || sid(current_user)? != current_user {
        return Err("Windows 私有权限记录无效".into());
    }
    let control = word(descriptor, 2)?;
    // SELF_RELATIVE, DACL_PRESENT and DACL_PROTECTED. A null DACL would grant
    // everyone access; inherited permissions must not expand our private root.
    if control & 0x9004 != 0x9004 {
        return Err("Windows 私有目录必须使用受保护的访问控制表".into());
    }
    let owner_at = dword(descriptor, 4)? as usize;
    let acl_at = dword(descriptor, 16)? as usize;
    if owner_at < 20 || acl_at < 20 || owner_at % 4 != 0 || acl_at % 4 != 0 {
        return Err("Windows 私有权限记录偏移无效".into());
    }
    let owner = sid(descriptor.get(owner_at..).ok_or("Windows 目录所有者缺失")?)?;
    if owner != current_user {
        return Err("Windows 私有目录不属于当前用户".into());
    }
    let acl = descriptor
        .get(acl_at..)
        .ok_or("Windows 私有访问控制表缺失")?;
    if acl.len() < 8 || ![2, 4].contains(&acl[0]) {
        return Err("Windows 私有访问控制表版本无效".into());
    }
    let size = word(acl, 2)? as usize;
    let acl = acl
        .get(..size)
        .filter(|v| v.len() >= 8)
        .ok_or("Windows 私有访问控制表长度无效")?;
    // SYSTEM and local Administrators have the same privilege boundary as root
    // on Unix. No other trustee, including Users/Everyone, is accepted.
    let system = [1, 1, 0, 0, 0, 0, 0, 5, 18, 0, 0, 0];
    let administrators = [1, 2, 0, 0, 0, 0, 0, 5, 32, 0, 0, 0, 32, 2, 0, 0];
    let mut offset = 8;
    let mut user_full_control = false;
    for _ in 0..word(acl, 4)? {
        let size = word(acl, offset + 2)? as usize;
        if size < 16 || size % 4 != 0 {
            return Err("Windows 私有权限条目大小无效".into());
        }
        let entry = acl
            .get(offset..offset.checked_add(size).ok_or("Windows 权限偏移溢出")?)
            .ok_or("Windows 私有权限条目不完整")?;
        if entry[0] != 0 || entry[1] & !0x1f != 0 {
            return Err("Windows 私有目录包含不支持的访问控制条目".into());
        }
        let trustee = sid(&entry[8..])?;
        if trustee.len() != entry.len() - 8
            || (trustee != current_user && trustee != system && trustee != administrators)
        {
            return Err("Windows 私有目录允许其他用户访问".into());
        }
        if trustee == current_user
            && entry[1] & 8 == 0
            && dword(entry, 4)? & FILE_ALL_ACCESS == FILE_ALL_ACCESS
        {
            user_full_control = true;
        }
        offset += size;
    }
    if !user_full_control {
        return Err("Windows 私有目录未给予当前用户完整访问权限".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    const USER: [u8; 16] = [1, 2, 0, 0, 0, 0, 0, 5, 21, 0, 0, 0, 42, 0, 0, 0];
    const WORLD: [u8; 12] = [1, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0];
    fn descriptor(entries: &[(&[u8], u8, u32)]) -> Vec<u8> {
        let mut bytes = vec![0; 20];
        bytes[0] = 1;
        bytes[2..4].copy_from_slice(&0x9004u16.to_le_bytes());
        bytes[4..8].copy_from_slice(&20u32.to_le_bytes());
        bytes.extend(USER);
        let acl_at = bytes.len();
        bytes[16..20].copy_from_slice(&(acl_at as u32).to_le_bytes());
        bytes.extend([2, 0, 0, 0, entries.len() as u8, 0, 0, 0]);
        for (sid, flags, access) in entries {
            bytes.extend([0, *flags]);
            bytes.extend((8u16 + sid.len() as u16).to_le_bytes());
            bytes.extend(access.to_le_bytes());
            bytes.extend(*sid);
        }
        let acl_size = (bytes.len() - acl_at) as u16;
        bytes[acl_at + 2..acl_at + 4].copy_from_slice(&acl_size.to_le_bytes());
        bytes
    }
    #[test]
    fn requires_private_owner_protected_acl_and_effective_full_control() {
        let good = descriptor(&[(&USER, 3, FILE_ALL_ACCESS)]);
        validate(&good, &USER).unwrap();
        assert!(validate(&good, &WORLD).is_err());
        assert!(validate(&descriptor(&[(&USER, 8, FILE_ALL_ACCESS)]), &USER).is_err());
        assert!(validate(&descriptor(&[(&USER, 3, 1)]), &USER).is_err());
        assert!(validate(
            &descriptor(&[(&USER, 3, FILE_ALL_ACCESS), (&WORLD, 0, 1)]),
            &USER
        )
        .is_err());
        for control in [0x8004u16, 0x9000, 0x1004] {
            let mut bad = good.clone();
            bad[2..4].copy_from_slice(&control.to_le_bytes());
            assert!(validate(&bad, &USER).is_err());
        }
        let mut bad = good.clone();
        bad[16..20].fill(0);
        assert!(validate(&bad, &USER).is_err());
        let mut bad = good.clone();
        bad[44] = 1; // deny ACE is not silently ignored
        assert!(validate(&bad, &USER).is_err());
    }
    #[test]
    fn malformed_offsets_lengths_sids_and_aces_fail_closed() {
        let good = descriptor(&[(&USER, 3, FILE_ALL_ACCESS)]);
        for length in 0..good.len() {
            assert!(validate(&good[..length], &USER).is_err());
        }
        for (at, value) in [(4, u32::MAX), (16, u32::MAX), (4, 19), (16, 21)] {
            let mut bad = good.clone();
            bad[at..at + 4].copy_from_slice(&value.to_le_bytes());
            assert!(validate(&bad, &USER).is_err());
        }
        for (at, value) in [(20, 2), (21, 255), (44, 9), (45, 0x80), (46, 1)] {
            let mut bad = good.clone();
            bad[at] = value;
            assert!(validate(&bad, &USER).is_err(), "byte {at}");
        }
    }
    #[test]
    fn sid_text_has_only_numeric_fields() {
        assert_eq!(sid_text(&USER).unwrap(), "S-1-5-21-42");
        assert_eq!(sid_text(&WORLD).unwrap(), "S-1-1-0");
        assert!(sid_text(&[1; 7]).is_err());
        let mut bad = USER;
        bad[1] = 16;
        assert!(sid_text(&bad).is_err());
    }
    #[test]
    fn inherited_dacl_images_keep_protection_and_null_distinct_without_weakening_private_policy() {
        let protected = descriptor(&[(&USER, 3, FILE_ALL_ACCESS), (&WORLD, 0x10, 1)]);
        let image = dacl(&protected).unwrap();
        assert!(image.present && image.protected && image.bytes.is_some());
        assert!(validate(&protected, &USER).is_err());
        let mut inherited = protected.clone();
        inherited[2..4].copy_from_slice(&0x8004u16.to_le_bytes());
        let other = dacl(&inherited).unwrap();
        assert!(!other.protected);
        assert_eq!(other.bytes, image.bytes);
        let mut null = vec![0; 20];
        null[0] = 1;
        null[2..4].copy_from_slice(&0x8004u16.to_le_bytes());
        assert_eq!(
            dacl(&null).unwrap(),
            Dacl {
                present: true,
                protected: false,
                bytes: None
            }
        );
        null[2..4].copy_from_slice(&0x8000u16.to_le_bytes());
        assert_eq!(
            dacl(&null).unwrap(),
            Dacl {
                present: false,
                protected: false,
                bytes: None
            }
        );
        null[16..20].copy_from_slice(&20u32.to_le_bytes());
        assert!(dacl(&null).is_err());
    }
    #[test]
    fn dacl_images_reject_truncated_misaligned_and_overflowing_records() {
        let good = descriptor(&[(&USER, 3, FILE_ALL_ACCESS)]);
        for length in 0..good.len() {
            assert!(dacl(&good[..length]).is_err());
        }
        let acl_at = u32::from_le_bytes(good[16..20].try_into().unwrap()) as usize;
        for value in [1u32, 19, 21, u32::MAX] {
            let mut bad = good.clone();
            bad[16..20].copy_from_slice(&value.to_le_bytes());
            assert!(dacl(&bad).is_err());
        }
        for size in [0u16, 1, 7, u16::MAX] {
            let mut bad = good.clone();
            bad[acl_at + 2..acl_at + 4].copy_from_slice(&size.to_le_bytes());
            assert!(dacl(&bad).is_err());
        }
        for size in [0u16, 1, 3, 5, u16::MAX] {
            let mut bad = good.clone();
            bad[acl_at + 10..acl_at + 12].copy_from_slice(&size.to_le_bytes());
            assert!(dacl(&bad).is_err());
        }
    }
}
