use crate::{storage, types::Resource};
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
};

const MAX_BYTES: usize = 50 * 1024 * 1024;
const MAX_FILES: usize = 1000;

pub fn metadata(content: &str) -> Result<(Option<String>, Option<String>), String> {
    let text = content.trim_start_matches('\u{feff}').replace("\r\n", "\n");
    if !text.starts_with("---\n") {
        return Ok((None, None));
    }
    let end = text[4..]
        .find("\n---")
        .ok_or("SKILL.md 的 YAML 头信息未结束")?
        + 4;
    let value: serde_yaml::Value =
        serde_yaml::from_str(&text[4..end]).map_err(|e| format!("Skill 头信息无效：{e}"))?;
    Ok((
        value["name"].as_str().map(str::to_owned),
        value["description"].as_str().map(str::to_owned),
    ))
}
fn safe_name(name: &str) -> Result<&str, String> {
    let name = name.trim();
    if name.is_empty()
        || name.len() > 100
        || name == "."
        || name == ".."
        || name
            .chars()
            .any(|c| c == '/' || c == '\\' || c.is_control())
    {
        return Err("Skill 名称无效".into());
    }
    Ok(name)
}
fn directory_files(
    root: &Path,
    dir: &Path,
    files: &mut Vec<(PathBuf, Vec<u8>)>,
    total: &mut usize,
) -> Result<(), String> {
    for entry in fs::read_dir(dir).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let kind = entry.file_type().map_err(|e| e.to_string())?;
        if kind.is_symlink() {
            return Err("Skill 包不能包含符号链接".into());
        }
        if entry.file_name() == ".git"
            || entry.file_name() == "__MACOSX"
            || entry.file_name() == ".DS_Store"
        {
            continue;
        }
        if kind.is_dir() {
            directory_files(root, &entry.path(), files, total)?;
        } else if kind.is_file() {
            if files.len() >= MAX_FILES {
                return Err("Skill 包文件数量超过 1000".into());
            }
            let size = entry.metadata().map_err(|e| e.to_string())?.len() as usize;
            *total = total.checked_add(size).ok_or("Skill 包过大")?;
            if *total > MAX_BYTES {
                return Err("Skill 包展开后不能超过 50 MiB".into());
            }
            files.push((
                entry
                    .path()
                    .strip_prefix(root)
                    .map_err(|e| e.to_string())?
                    .into(),
                fs::read(entry.path()).map_err(|e| e.to_string())?,
            ));
        }
    }
    Ok(())
}
fn zip_files(source: &Path) -> Result<Vec<(PathBuf, Vec<u8>)>, String> {
    if fs::metadata(source).map_err(|e| e.to_string())?.len() > MAX_BYTES as u64 {
        return Err("Skill ZIP 不能超过 50 MiB".into());
    }
    let file = fs::File::open(source).map_err(|e| e.to_string())?;
    let mut zip = zip::ZipArchive::new(file).map_err(|e| format!("无法读取 ZIP：{e}"))?;
    if zip.len() > MAX_FILES {
        return Err("Skill 包文件数量超过 1000".into());
    }
    let mut files = vec![];
    let mut total = 0;
    for index in 0..zip.len() {
        let mut entry = zip.by_index(index).map_err(|e| e.to_string())?;
        let path = entry
            .enclosed_name()
            .ok_or("ZIP 包含越界路径")?
            .to_path_buf();
        if entry.name().contains('\\')
            || entry
                .unix_mode()
                .is_some_and(|mode| mode & 0o170000 == 0o120000)
        {
            return Err("ZIP 包含不支持的路径或符号链接".into());
        }
        if entry.is_dir()
            || path.components().any(|c| {
                c.as_os_str() == "__MACOSX"
                    || c.as_os_str() == ".DS_Store"
                    || c.as_os_str() == ".git"
            })
        {
            continue;
        }
        let mut bytes = vec![];
        (&mut entry)
            .take((MAX_BYTES - total + 1) as u64)
            .read_to_end(&mut bytes)
            .map_err(|e| e.to_string())?;
        total += bytes.len();
        if total > MAX_BYTES {
            return Err("Skill 包展开后不能超过 50 MiB".into());
        }
        if files.iter().any(|(existing, _)| existing == &path) {
            return Err("ZIP 包含重复文件路径".into());
        }
        files.push((path, bytes));
    }
    Ok(files)
}

pub fn import(root: &str, source: &Path) -> Result<Resource, String> {
    let mut files = if source.is_dir() {
        let mut files = vec![];
        directory_files(source, source, &mut files, &mut 0)?;
        files
    } else if source
        .extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("zip") || e.eq_ignore_ascii_case("skill"))
    {
        zip_files(source)?
    } else {
        if !source
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("md"))
        {
            return Err("请选择 Markdown、ZIP / .skill 包或 Skill 文件夹".into());
        }
        vec![(
            PathBuf::from("SKILL.md"),
            storage::read_text(source)?.into_bytes(),
        )]
    };
    let skills: Vec<_> = files
        .iter()
        .enumerate()
        .filter(|(_, (p, _))| p.file_name().is_some_and(|n| n == "SKILL.md"))
        .map(|(i, _)| i)
        .collect();
    if skills.len() != 1 {
        return Err("请选择包含一个 SKILL.md 的 Skill 文件夹或 ZIP 包".into());
    }
    let (skill_path, data) = &files[skills[0]];
    let package_root = skill_path.parent().unwrap_or(Path::new("")).to_path_buf();
    let content = String::from_utf8(data.clone()).map_err(|_| "SKILL.md 需要 UTF-8 文本")?;
    let fallback = if source.is_dir() {
        source.file_name()
    } else {
        source.file_stem()
    }
    .unwrap_or_default()
    .to_string_lossy();
    let (name, _) = metadata(&content)?;
    let name = safe_name(name.as_deref().unwrap_or(&fallback))?.to_string();
    let base = crate::data_home::resource_path(Path::new(root), "skills");
    fs::create_dir_all(&base).map_err(|e| e.to_string())?;
    let base = storage::within(root, &base.to_string_lossy())?;
    // Reuse the entire shared package, including its assets, on repeated installs.
    // A changed package gets a separate directory so local edits are preserved.
    let candidates = fs::read_dir(&base).map_err(|e| e.to_string())?;
    for candidate in candidates.flatten() {
        let candidate_name = candidate.file_name().to_string_lossy().into_owned();
        if candidate_name != name && !candidate_name.starts_with(&format!("{name}-")) { continue; }
        if !candidate.file_type().map_err(|e|e.to_string())?.is_dir() { continue; }
        let target = storage::within(root, &candidate.path().to_string_lossy())?;
        let mut existing = vec![];
        if directory_files(&target, &target, &mut existing, &mut 0).is_ok() {
            let mut incoming: Vec<_> = files.iter().filter_map(|(path, bytes)| {
                path.strip_prefix(&package_root).ok().map(|p| (p.to_path_buf(), bytes.clone()))
            }).collect();
            existing.sort_by(|a,b| a.0.cmp(&b.0));
            incoming.sort_by(|a,b| a.0.cmp(&b.0));
            if existing == incoming {
                let path = target.join("SKILL.md").to_string_lossy().to_string();
                return Ok(Resource { id: path.clone(), name, kind: "skill".into(), path, content, enabled: false });
            }
        }
    }
    let directory_name = if base.join(&name).exists() {
        format!("{name}-{}", &uuid::Uuid::new_v4().to_string()[..6])
    } else {
        name.clone()
    };
    let stage = base.join(format!(".import-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&stage).map_err(|e| e.to_string())?;
    let target = base.join(directory_name);
    let result = (|| {
        for (path, bytes) in files.drain(..) {
            if !path.starts_with(&package_root) {
                continue;
            }
            let relative = path
                .strip_prefix(&package_root)
                .map_err(|e| e.to_string())?;
            let destination = stage.join(relative);
            fs::create_dir_all(destination.parent().ok_or("无效包路径")?)
                .map_err(|e| e.to_string())?;
            fs::write(destination, bytes).map_err(|e| e.to_string())?;
        }
        fs::rename(&stage, &target).map_err(|e| e.to_string())
    })();
    if result.is_err() {
        let _ = fs::remove_dir_all(&stage);
    }
    result?;
    let path = target.join("SKILL.md").to_string_lossy().to_string();
    Ok(Resource {
        id: path.clone(),
        name,
        kind: "skill".into(),
        path,
        content,
        enabled: false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn imports_skill_package_with_assets_and_frontmatter() {
        let root = std::env::temp_dir().join(format!("lumo-skill-test-{}", uuid::Uuid::new_v4()));
        let source = root.join("source");
        let library = root.join("library");
        fs::create_dir_all(source.join("references")).unwrap();
        fs::create_dir(&library).unwrap();
        fs::write(
            source.join("SKILL.md"),
            "---\nname: sample\ndescription: A package\n---\n# Instructions",
        )
        .unwrap();
        fs::write(source.join("references/notes.md"), "reference retained").unwrap();
        let r = import(library.to_str().unwrap(), &source).unwrap();
        let again = import(library.to_str().unwrap(), &source).unwrap();
        assert_eq!(again.path, r.path, "identical packages must share one location");
        fs::write(source.join("references/notes.md"), "updated reference").unwrap();
        let changed = import(library.to_str().unwrap(), &source).unwrap();
        assert_ne!(changed.path, r.path, "different assets must not overwrite a shared package");
        assert_eq!(r.name, "sample");
        assert_eq!(
            fs::read_to_string(
                Path::new(&r.path)
                    .parent()
                    .unwrap()
                    .join("references/notes.md")
            )
            .unwrap(),
            "reference retained"
        );
        assert!(metadata("---\nname: [broken\n---\n").is_err());
        assert!(safe_name("../escape").is_err());
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn one_importer_accepts_markdown_and_both_archive_extensions_with_assets() {
        use std::io::Write;
        let root =
            std::env::temp_dir().join(format!("lumo-skill-formats-{}", uuid::Uuid::new_v4()));
        let library = root.join("library");
        fs::create_dir_all(&library).unwrap();
        let markdown = root.join("single.md");
        fs::write(&markdown, "---\nname: standalone\n---\n# Standalone skill").unwrap();
        assert_eq!(
            import(library.to_str().unwrap(), &markdown).unwrap().name,
            "standalone"
        );
        for extension in ["zip", "skill"] {
            let source = root.join(format!("package.{extension}"));
            let mut archive = zip::ZipWriter::new(fs::File::create(&source).unwrap());
            archive
                .start_file("package/SKILL.md", zip::write::SimpleFileOptions::default())
                .unwrap();
            archive
                .write_all(
                    b"---\nname: packaged\ndescription: Archive fixture\n---\n# Packaged skill",
                )
                .unwrap();
            archive
                .start_file(
                    "package/references/guide.md",
                    zip::write::SimpleFileOptions::default(),
                )
                .unwrap();
            archive.write_all(b"REFERENCE_RETAINED").unwrap();
            archive.finish().unwrap();
            let before = fs::read(&source).unwrap();
            let resource = import(library.to_str().unwrap(), &source).unwrap();
            assert_eq!(resource.name, "packaged");
            assert_eq!(
                fs::read_to_string(
                    Path::new(&resource.path)
                        .parent()
                        .unwrap()
                        .join("references/guide.md")
                )
                .unwrap(),
                "REFERENCE_RETAINED"
            );
            assert_eq!(fs::read(&source).unwrap(), before);
        }
        let invalid = root.join("not-a-skill.json");
        fs::write(&invalid, "{}").unwrap();
        assert!(import(library.to_str().unwrap(), &invalid).is_err());
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn rejects_zip_traversal_before_writing() {
        use std::io::Write;
        let path = std::env::temp_dir().join(format!("lumo-zip-test-{}.zip", uuid::Uuid::new_v4()));
        let mut zip = zip::ZipWriter::new(fs::File::create(&path).unwrap());
        zip.start_file("../escape", zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(b"bad").unwrap();
        zip.finish().unwrap();
        assert!(zip_files(&path).is_err());
        fs::remove_file(path).unwrap();
    }
}
