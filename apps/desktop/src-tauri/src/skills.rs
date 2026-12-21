use crate::{storage, types::Resource};
use std::{
    fs,
    io::{Read, Write},
    path::{Component, Path, PathBuf},
};

const MAX_BYTES: usize = 50 * 1024 * 1024;
const MAX_FILES: usize = 1000;

pub(crate) mod cli;
pub(crate) mod marketplace_cli;
pub(crate) mod online;
mod repository;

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
    if name.is_empty() || name.len() > 100 || name.starts_with('.') || !safe_component(name) {
        return Err("Skill 名称无效".into());
    }
    Ok(name)
}

fn safe_component(name: &str) -> bool {
    !matches!(name, "" | "." | "..")
        && !name
            .chars()
            .any(|c| c.is_control() || "/\\<>:\"|?*".contains(c))
        && !name.ends_with(['.', ' '])
        && !matches!(
            name.split('.')
                .next()
                .unwrap_or_default()
                .to_ascii_uppercase()
                .as_str(),
            "CON"
                | "PRN"
                | "AUX"
                | "NUL"
                | "COM1"
                | "COM2"
                | "COM3"
                | "COM4"
                | "COM5"
                | "COM6"
                | "COM7"
                | "COM8"
                | "COM9"
                | "LPT1"
                | "LPT2"
                | "LPT3"
                | "LPT4"
                | "LPT5"
                | "LPT6"
                | "LPT7"
                | "LPT8"
                | "LPT9"
        )
}

#[derive(Clone, PartialEq, Eq)]
struct PackageFile {
    path: PathBuf,
    bytes: Vec<u8>,
    executable: bool,
}

impl PackageFile {
    fn new(path: impl Into<PathBuf>, bytes: Vec<u8>, executable: bool) -> Self {
        Self {
            path: path.into(),
            bytes,
            executable: cfg!(unix) && executable,
        }
    }
}

struct DirectoryReader {
    root: PathBuf,
    excluded: Option<PathBuf>,
    files: Vec<PackageFile>,
    total: usize,
    directories: usize,
    ancestors: Vec<PathBuf>,
}

impl DirectoryReader {
    fn read(&mut self, dir: &Path, relative: &Path) -> Result<(), String> {
        // Track ancestors rather than all visited paths: separate aliases of
        // the same directory each need their own copy at the original path.
        if self.ancestors.iter().any(|ancestor| ancestor == dir) {
            return Err(format!("Skill 包包含循环符号链接：{}", relative.display()));
        }
        if self.ancestors.len() >= 128 {
            return Err(format!(
                "Skill 包文件夹层级超过 128：{}",
                relative.display()
            ));
        }
        self.directories += 1;
        if self.directories > MAX_FILES {
            return Err("Skill 包文件夹数量超过 1000".into());
        }
        self.ancestors.push(dir.to_path_buf());
        for entry in fs::read_dir(dir).map_err(|e| e.to_string())? {
            let entry = entry.map_err(|e| e.to_string())?;
            let name = entry.file_name();
            // Repository and OS metadata are not package dependencies, even
            // when they are links to missing or external locations.
            if name == ".git" || name == "__MACOSX" || name == ".DS_Store" {
                continue;
            }
            let relative = relative.join(name);
            let resolved = fs::canonicalize(entry.path()).map_err(|e| {
                format!(
                    "Skill 包路径无法读取（文件缺失或链接循环）：{}：{e}",
                    relative.display()
                )
            })?;
            if self.excluded.as_ref() == Some(&resolved) {
                continue;
            }
            if !resolved.starts_with(&self.root) {
                return Err(format!(
                    "Skill 包链接目标超出包目录：{}",
                    relative.display()
                ));
            }
            let metadata = fs::metadata(&resolved).map_err(|e| e.to_string())?;
            if metadata.is_dir() {
                self.read(&resolved, &relative)?;
            } else if metadata.is_file() {
                if self.files.len() >= MAX_FILES {
                    return Err("Skill 包文件数量超过 1000".into());
                }
                let remaining = MAX_BYTES - self.total;
                if metadata.len() > remaining as u64 {
                    return Err("Skill 包展开后不能超过 50 MiB".into());
                }
                let mut bytes = vec![];
                fs::File::open(&resolved)
                    .map_err(|e| e.to_string())?
                    .take((remaining + 1) as u64)
                    .read_to_end(&mut bytes)
                    .map_err(|e| e.to_string())?;
                if bytes.len() > remaining {
                    return Err("Skill 包展开后不能超过 50 MiB".into());
                }
                self.total += bytes.len();
                // Store bytes under the logical path, so the shared package
                // keeps its relative references without retaining symlinks.
                #[cfg(unix)]
                let executable = {
                    use std::os::unix::fs::PermissionsExt;
                    metadata.permissions().mode() & 0o111 != 0
                };
                #[cfg(not(unix))]
                let executable = false;
                self.files
                    .push(PackageFile::new(relative, bytes, executable));
            } else {
                return Err(format!(
                    "Skill 包只支持普通文件和文件夹：{}",
                    relative.display()
                ));
            }
        }
        self.ancestors.pop();
        Ok(())
    }
}

fn directory_files(source: &Path, excluded: Option<PathBuf>) -> Result<Vec<PackageFile>, String> {
    // The selected package itself may be a CLI's link to its shared library.
    let root = fs::canonicalize(source).map_err(|e| e.to_string())?;
    let mut reader = DirectoryReader {
        root: root.clone(),
        excluded,
        files: vec![],
        total: 0,
        directories: 0,
        ancestors: vec![],
    };
    reader.read(&root, Path::new(""))?;
    Ok(reader.files)
}

fn zip_files(source: &Path) -> Result<Vec<PackageFile>, String> {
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
        if entry
            .name()
            .split('/')
            .any(|part| part == "." || part == "..")
            || entry.name().contains('\\')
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
        let executable = entry.unix_mode().is_some_and(|mode| mode & 0o111 != 0);
        files.push(PackageFile::new(path, bytes, executable));
    }
    Ok(files)
}

pub fn import(root: &str, source: &Path) -> Result<Resource, String> {
    let mut files = if source.is_dir() {
        // A skill can be installed from its own root. Keep the generated
        // library out of the incoming package when the command is repeated.
        let library = crate::data_home::resource_path(Path::new(root), "skills");
        let excluded = storage::within(root, &library.to_string_lossy())
            .or_else(|_| {
                storage::within(root, &library.parent().unwrap().to_string_lossy())
                    .map(|path| path.join("skills"))
            })
            .ok();
        directory_files(source, excluded)?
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
        vec![PackageFile::new(
            "SKILL.md",
            storage::read_text(source)?.into_bytes(),
            false,
        )]
    };
    if !files.iter().any(|file| file.path == Path::new("SKILL.md")) {
        let mut manifests = files
            .iter()
            .filter(|file| file.path.file_name().is_some_and(|name| name == "SKILL.md"));
        let manifest = manifests
            .next()
            .filter(|_| manifests.next().is_none())
            .ok_or("请选择包含一个 SKILL.md 的 Skill 文件夹或 ZIP 包")?;
        let package_root = manifest.path.parent().unwrap().to_path_buf();
        files.retain_mut(|file| {
            let Ok(relative) = file.path.strip_prefix(&package_root) else {
                return false;
            };
            file.path = relative.to_path_buf();
            true
        });
    }
    let fallback = if source.is_dir() {
        source.file_name()
    } else {
        source.file_stem()
    }
    .unwrap_or_default()
    .to_string_lossy();
    install_package(root, files, &fallback)
}

fn install_package(
    root: &str,
    mut files: Vec<PackageFile>,
    fallback: &str,
) -> Result<Resource, String> {
    let mut paths = std::collections::HashSet::new();
    for file in &files {
        let valid = file.path.components().all(|component| {
            matches!(component, Component::Normal(name) if name.to_str().is_some_and(safe_component))
        });
        if !valid || !paths.insert(file.path.to_string_lossy().to_lowercase()) {
            return Err(format!(
                "Skill 包含无效或重复文件路径：{}",
                file.path.display()
            ));
        }
    }
    let manifest = files
        .iter()
        .find(|file| file.path == Path::new("SKILL.md"))
        .ok_or("技能包缺少 SKILL.md")?;
    let content =
        String::from_utf8(manifest.bytes.clone()).map_err(|_| "SKILL.md 需要 UTF-8 文本")?;
    let (name, _) = metadata(&content)?;
    let name = safe_name(name.as_deref().unwrap_or(fallback))?.to_string();
    let directory = crate::data_home::resource_path(Path::new(root), "skills");
    // Resolve each directory before creating it so an existing .lumo link
    // outside the selected workspace cannot cause a write there.
    let parent = storage::within(root, &directory.parent().unwrap().to_string_lossy())?;
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let base = storage::within(root, &directory.to_string_lossy())?;
    fs::create_dir_all(&base).map_err(|e| e.to_string())?;

    let mut options = fs::OpenOptions::new();
    options.read(true).write(true).create(true).truncate(false);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600).custom_flags(libc::O_NOFOLLOW);
    }
    let lock = options
        .open(base.join(".install.lock"))
        .map_err(|e| e.to_string())?;
    lock.lock().map_err(|e| e.to_string())?;

    let resource = |target: &Path| {
        let path = target.join("SKILL.md").to_string_lossy().into_owned();
        Resource {
            id: path.clone(),
            name: name.clone(),
            kind: "skill".into(),
            path,
            content: content.clone(),
            enabled: false,
        }
    };
    files.sort_unstable_by(|a, b| a.path.cmp(&b.path));
    let prefix = format!("{name}-");
    for candidate in fs::read_dir(&base).map_err(|e| e.to_string())?.flatten() {
        let candidate_name = candidate.file_name();
        if candidate_name != name.as_str() && !candidate_name.to_string_lossy().starts_with(&prefix)
        {
            continue;
        }
        if candidate.file_type().map_err(|e| e.to_string())?.is_dir() {
            let target = storage::within(root, &candidate.path().to_string_lossy())?;
            if let Ok(mut existing) = directory_files(&target, None) {
                existing.sort_unstable_by(|a, b| a.path.cmp(&b.path));
                if existing == files {
                    return Ok(resource(&target));
                }
            }
        }
    }
    let mut target = base.join(&name);
    while target.symlink_metadata().is_ok() {
        target = base.join(format!("{name}-{}", &uuid::Uuid::new_v4().to_string()[..6]));
    }
    let stage = base.join(format!(".import-{}", uuid::Uuid::new_v4()));
    fs::create_dir(&stage).map_err(|e| e.to_string())?;
    let result = (|| -> std::io::Result<()> {
        for file in files {
            let destination = stage.join(file.path);
            fs::create_dir_all(destination.parent().unwrap())?;
            let mut options = fs::OpenOptions::new();
            options.write(true).create_new(true);
            #[cfg(unix)]
            if file.executable {
                use std::os::unix::fs::OpenOptionsExt;
                options.mode(0o755);
            }
            options.open(destination)?.write_all(&file.bytes)?;
        }
        fs::rename(&stage, &target)
    })();
    if result.is_err() {
        let _ = fs::remove_dir_all(&stage);
    }
    result.map_err(|e| e.to_string())?;
    Ok(resource(&target))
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
        assert_eq!(
            again.path, r.path,
            "identical packages must share one location"
        );
        fs::write(source.join("references/notes.md"), "updated reference").unwrap();
        let changed = import(library.to_str().unwrap(), &source).unwrap();
        assert_ne!(
            changed.path, r.path,
            "different assets must not overwrite a shared package"
        );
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

#[cfg(all(test, unix))]
#[path = "skills/link_tests.rs"]
mod link_tests;
