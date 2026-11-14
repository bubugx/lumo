//! ZIP payloads use the same bounded, fresh-directory policy as tar payloads.
//! Reject Windows aliases even when the verifier runs on a Unix host.
use crate::installations::Context;
use std::{
    collections::HashSet,
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
};

fn relative(name: &str, prefix: &str) -> Result<PathBuf, String> {
    let name = name.strip_suffix('/').unwrap_or(name);
    if name.is_empty()
        || name.contains('\\')
        || name.split('/').any(|s| {
            s.is_empty()
                || s == "."
                || s == ".."
                || s.ends_with(['.', ' '])
                || s.chars().any(|c| c.is_control() || "<>:\"|?*".contains(c))
                || {
                    let stem = s.split('.').next().unwrap_or("").to_ascii_uppercase();
                    matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
                        || ["COM", "LPT"].iter().any(|p| {
                            stem.strip_prefix(p).is_some_and(|n| {
                                n.len() == 1 && n.as_bytes()[0].is_ascii_digit() && n != "0"
                            })
                        })
                }
        })
    {
        return Err("官方 ZIP 包包含不安全路径".into());
    }
    let path = Path::new(name);
    if prefix.is_empty() {
        return Ok(path.to_owned());
    }
    path.strip_prefix(prefix)
        .map(Path::to_owned)
        .map_err(|_| "官方 ZIP 包根目录与计划不符".into())
}

pub(super) fn extract(
    file: &Path,
    target: &Path,
    prefix: &str,
    context: Option<&Context>,
) -> Result<(), String> {
    let mut zip = ::zip::ZipArchive::new(fs::File::open(file).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    if zip.is_empty() || zip.len() > 100_000 {
        return Err("官方 ZIP 包文件数无效".into());
    }
    let mut seen = HashSet::new();
    let mut total = 0u64;
    for index in 0..zip.len() {
        if context.is_some_and(Context::cancelled) {
            return Err("安装已取消".into());
        }
        let mut entry = zip.by_index(index).map_err(|e| e.to_string())?;
        let path = relative(entry.name(), prefix)?;
        let kind = entry.unix_mode().unwrap_or(0) & 0o170000;
        if ![0, 0o100000, 0o040000].contains(&kind) {
            return Err("官方 ZIP 包包含链接或特殊文件".into());
        }
        if path.as_os_str().is_empty() {
            if !entry.is_dir() {
                return Err("ZIP 根目录不是目录".into());
            }
            continue;
        }
        if !seen.insert(path.to_string_lossy().to_lowercase()) {
            return Err("官方 ZIP 包包含重复路径".into());
        }
        total = total.checked_add(entry.size()).ok_or("ZIP 大小溢出")?;
        if total > 4 * 1024 * 1024 * 1024 {
            return Err("官方 ZIP 包超过解压限制".into());
        }
        let destination = target.join(&path);
        if entry.is_dir() {
            fs::create_dir_all(destination).map_err(|e| e.to_string())?;
            continue;
        }
        fs::create_dir_all(destination.parent().ok_or("无效 ZIP 路径")?)
            .map_err(|e| e.to_string())?;
        let mut output = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(destination)
            .map_err(|e| e.to_string())?;
        let expected = entry.size();
        let mut written = 0u64;
        let mut buffer = [0; 64 * 1024];
        loop {
            if context.is_some_and(Context::cancelled) {
                return Err("安装已取消".into());
            }
            let n = entry.read(&mut buffer).map_err(|e| e.to_string())?;
            if n == 0 {
                break;
            }
            written += n as u64;
            if written > expected {
                return Err("ZIP 文件超过声明大小".into());
            }
            output.write_all(&buffer[..n]).map_err(|e| e.to_string())?;
        }
        if written != expected {
            return Err("ZIP 文件内容不完整".into());
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn archive(root: &Path, names: &[(&str, &[u8])]) -> PathBuf {
        let file = root.join("test.zip");
        let mut out = ::zip::ZipWriter::new(fs::File::create(&file).unwrap());
        for (name, data) in names {
            out.start_file(
                *name,
                ::zip::write::SimpleFileOptions::default()
                    .compression_method(::zip::CompressionMethod::Stored),
            )
            .unwrap();
            out.write_all(data).unwrap();
        }
        out.finish().unwrap();
        file
    }
    #[test]
    fn windows_aliases_traversal_and_nonmatching_roots_are_rejected() {
        for name in [
            "../escape",
            "/absolute",
            "root/../escape",
            "root/file:stream",
            "root/a\\b",
            "root/NUL.txt",
            "root/COM1",
            "root/file.",
            "root/file ",
            "root//file",
            "elsewhere/file",
        ] {
            assert!(relative(name, "root").is_err(), "{name}");
        }
        assert_eq!(
            relative("root/目录/file.js", "root").unwrap(),
            Path::new("目录/file.js")
        );
    }
    #[test]
    fn actual_zip_extracts_and_rejects_case_aliases_and_corrupt_crc() {
        let root = std::env::temp_dir().join(format!("lumo-zip-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        let file = archive(&root, &[("dist-package/node.exe", b"MZ-fixture")]);
        extract(&file, &root.join("ok"), "dist-package", None).unwrap();
        assert_eq!(fs::read(root.join("ok/node.exe")).unwrap(), b"MZ-fixture");
        let mut bytes = fs::read(&file).unwrap();
        let i = bytes.windows(10).position(|s| s == b"MZ-fixture").unwrap();
        bytes[i + 3] ^= 1;
        fs::write(&file, bytes).unwrap();
        assert!(extract(&file, &root.join("corrupt"), "dist-package", None).is_err());
        let file = archive(&root, &[("root/File", b"a"), ("root/file", b"b")]);
        assert!(extract(&file, &root.join("alias"), "root", None).is_err());
        fs::remove_dir_all(root).unwrap();
    }
}
