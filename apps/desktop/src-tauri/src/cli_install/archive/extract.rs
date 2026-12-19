use crate::installations::Context;
use std::{
    collections::HashSet,
    fs,
    io::{self, Read, Write},
    path::{Component, Path},
};

pub(super) fn extract(
    file: &Path,
    target: &Path,
    prefix: &str,
    context: Option<&Context>,
) -> Result<(), String> {
    extract_inner(file, target, prefix, context, false)
}

pub(crate) fn extract_node(
    file: &Path,
    target: &Path,
    prefix: &str,
    context: Option<&Context>,
) -> Result<(), String> {
    extract_inner(file, target, prefix, context, true)
}

fn extract_inner(
    file: &Path,
    target: &Path,
    prefix: &str,
    context: Option<&Context>,
    node: bool,
) -> Result<(), String> {
    let file = fs::File::open(file).map_err(|e| e.to_string())?;
    let mut archive = tar::Archive::new(flate2::read::GzDecoder::new(file));
    let mut total = 0u64;
    let mut count = 0usize;
    let mut seen = HashSet::new();
    for entry in archive.entries().map_err(|e| e.to_string())? {
        if context.is_some_and(Context::cancelled) {
            return Err("安装已取消".into());
        }
        let mut entry = entry.map_err(|e| e.to_string())?;
        count += 1;
        total = total.checked_add(entry.size()).ok_or("压缩包大小溢出")?;
        if count > 100_000 || total > 4 * 1024 * 1024 * 1024 {
            return Err("官方压缩包超过解压限制".into());
        }
        let path = entry.path().map_err(|e| e.to_string())?.into_owned();
        if entry.path_bytes().contains(&b'\\')
            || path
                .components()
                .any(|p| !matches!(p, Component::Normal(_) | Component::CurDir))
        {
            return Err("官方压缩包包含不安全路径".into());
        }
        let relative = path
            .strip_prefix(prefix)
            .map_err(|_| "官方压缩包根目录与计划不符")?;
        let kind = entry.header().entry_type();
        // Official Node archives contain these npm/Corepack command links.
        // Do not create filesystem links; the runtime recipe writes launchers.
        let npm_link = node
            && kind.is_symlink()
            && [
                ("bin/npm", "../lib/node_modules/npm/bin/npm-cli.js"),
                ("bin/npx", "../lib/node_modules/npm/bin/npx-cli.js"),
                (
                    "bin/corepack",
                    "../lib/node_modules/corepack/dist/corepack.js",
                ),
            ]
            .iter()
            .any(|(name, link)| {
                relative == Path::new(name)
                    && entry
                        .link_name()
                        .ok()
                        .flatten()
                        .is_some_and(|value| value == Path::new(link))
            });
        if !kind.is_file() && !kind.is_dir() && !npm_link {
            return Err("官方压缩包包含链接或特殊文件，未解压".into());
        }
        if relative.as_os_str().is_empty() {
            if !kind.is_dir() {
                return Err("压缩包根目录不是目录".into());
            }
            continue;
        }
        let destination = target.join(relative);
        if !seen.insert(relative.to_owned()) {
            return Err("官方压缩包包含重复路径".into());
        }
        if npm_link {
            continue;
        }
        if kind.is_dir() {
            fs::create_dir_all(&destination).map_err(|e| e.to_string())?;
        } else {
            fs::create_dir_all(destination.parent().ok_or("无效解压路径")?)
                .map_err(|e| e.to_string())?;
            let mut output = fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&destination)
                .map_err(|e| e.to_string())?;
            let mode = entry.header().mode().map_err(|e| e.to_string())?;
            let expected = entry.size();
            let mut written = 0u64;
            let mut buffer = [0u8; 64 * 1024];
            loop {
                if context.is_some_and(Context::cancelled) {
                    return Err("安装已取消".into());
                }
                let n = entry.read(&mut buffer).map_err(|e| e.to_string())?;
                if n == 0 {
                    break;
                }
                output.write_all(&buffer[..n]).map_err(|e| e.to_string())?;
                written += n as u64;
            }
            if written != expected {
                return Err("压缩包文件内容不完整".into());
            }
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(
                    &destination,
                    fs::Permissions::from_mode(if mode & 0o111 != 0 { 0o755 } else { 0o644 }),
                )
                .map_err(|e| e.to_string())?;
            }
            #[cfg(not(unix))]
            let _ = mode;
        }
    }
    if count == 0 {
        return Err("官方压缩包为空".into());
    }
    // tar's logical end can precede the gzip footer. Drain bounded padding so
    // a missing footer or a corrupt gzip checksum cannot look successful.
    let mut remaining = archive.into_inner().take(1024 * 1024 + 1);
    if io::copy(&mut remaining, &mut io::sink()).map_err(|e| e.to_string())? > 1024 * 1024 {
        return Err("官方压缩包包含过多尾随数据".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn node_extraction_allows_only_known_npm_links_without_creating_links() {
        let root = std::env::temp_dir().join(format!("lumo-node-extract-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        for (name, link, allowed) in [
            ("bin/npm", "../lib/node_modules/npm/bin/npm-cli.js", true),
            ("bin/npx", "../lib/node_modules/npm/bin/npx-cli.js", true),
            (
                "bin/corepack",
                "../lib/node_modules/corepack/dist/corepack.js",
                true,
            ),
            ("bin/npm", "../../outside", false),
            ("bin/other", "../lib/node_modules/npm/bin/npm-cli.js", false),
        ] {
            let file = root.join("node.tgz");
            let mut tar = tar::Builder::new(flate2::write::GzEncoder::new(
                Vec::new(),
                flate2::Compression::fast(),
            ));
            let mut header = tar::Header::new_gnu();
            header.set_size(0);
            header.set_mode(0o755);
            header.set_entry_type(tar::EntryType::Symlink);
            header.set_link_name(link).unwrap();
            header.set_cksum();
            tar.append_data(&mut header, format!("node/{name}"), &b""[..])
                .unwrap();
            fs::write(&file, tar.into_inner().unwrap().finish().unwrap()).unwrap();
            assert_eq!(
                extract_node(&file, &root.join("payload"), "node", None).is_ok(),
                allowed
            );
            assert!(!root.join("payload").join(name).exists());
            assert!(extract(&file, &root.join("generic"), "node", None).is_err());
        }
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn traversal_duplicate_paths_and_truncated_gzip_fail_without_escape() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        fs::create_dir_all(&root).unwrap();
        let file = root.join("archive.tgz");
        for names in [
            vec!["payload/../escaped"],
            vec!["/payload/absolute"],
            vec!["payload/file", "payload/file"],
        ] {
            let mut tar = tar::Builder::new(flate2::write::GzEncoder::new(
                Vec::new(),
                flate2::Compression::fast(),
            ));
            for name in names {
                // Build raw hostile headers; append_data itself rejects some
                // of these names and would not exercise our reader.
                let mut header = tar::Header::new_gnu();
                header.set_size(2);
                header.set_mode(0o644);
                header.as_mut_bytes()[..100].fill(0);
                header.as_mut_bytes()[..name.len()].copy_from_slice(name.as_bytes());
                header.set_cksum();
                tar.append(&header, &b"ok"[..]).unwrap();
            }
            fs::write(&file, tar.into_inner().unwrap().finish().unwrap()).unwrap();
            let target = root.join(uuid::Uuid::new_v4().to_string());
            assert!(extract(&file, &target, "payload", None).is_err());
            assert!(!root.join("escaped").exists());
        }
        let mut bytes = package(tar::EntryType::Regular, "payload/file");
        bytes.truncate(bytes.len() - 6);
        fs::write(&file, bytes).unwrap();
        assert!(extract(&file, &root.join("truncated"), "payload", None).is_err());
        fs::remove_dir_all(root).unwrap();
    }
    fn package(kind: tar::EntryType, name: &str) -> Vec<u8> {
        let mut tar = tar::Builder::new(flate2::write::GzEncoder::new(
            Vec::new(),
            flate2::Compression::fast(),
        ));
        let mut header = tar::Header::new_gnu();
        header.set_entry_type(kind);
        header.set_mode(0o4755);
        if kind.is_file() {
            header.set_size(2);
        } else {
            header.set_size(0);
            header.set_link_name("../escape").unwrap();
        }
        // Keep hostile spelling verbatim. append_data normalizes backslashes
        // on Windows and would turn the intended attack into an ordinary path.
        header.as_mut_bytes()[..100].fill(0);
        header.as_mut_bytes()[..name.len()].copy_from_slice(name.as_bytes());
        header.set_cksum();
        tar.append(&header, if kind.is_file() { &b"ok"[..] } else { &b""[..] })
            .unwrap();
        tar.into_inner().unwrap().finish().unwrap()
    }
    #[test]
    fn rejects_links_wrong_roots_and_preserves_only_ordinary_executable_permissions() {
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        fs::create_dir_all(&root).unwrap();
        let file = root.join("archive.tgz");
        for (kind, path) in [
            (tar::EntryType::Symlink, "payload/link"),
            (tar::EntryType::Link, "payload/link"),
            (tar::EntryType::Regular, "other/file"),
            (tar::EntryType::Regular, "payload/a\\b"),
        ] {
            fs::write(&file, package(kind, path)).unwrap();
            assert!(extract(&file, &root.join("out"), "payload", None).is_err());
        }
        fs::write(&file, package(tar::EntryType::Regular, "payload/bin/tool")).unwrap();
        extract(&file, &root.join("valid"), "payload", None).unwrap();
        assert_eq!(fs::read(root.join("valid/bin/tool")).unwrap(), b"ok");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(root.join("valid/bin/tool"))
                    .unwrap()
                    .permissions()
                    .mode()
                    & 0o7777,
                0o755
            );
        }
        fs::remove_dir_all(root).unwrap();
    }
}
