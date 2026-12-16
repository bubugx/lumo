use super::*;
use std::os::unix::fs::symlink;

struct Package {
    root: PathBuf,
    source: PathBuf,
    library: PathBuf,
}

impl Package {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!("lumo-skill-links-{}", uuid::Uuid::new_v4()));
        let source = root.join("source");
        let library = root.join("library");
        fs::create_dir_all(&source).unwrap();
        fs::create_dir(&library).unwrap();
        fs::write(
            source.join("SKILL.md"),
            "---\nname: linked-skill\n---\nRead references/guide.md",
        )
        .unwrap();
        Self {
            root,
            source,
            library,
        }
    }

    fn import(&self) -> Result<Resource, String> {
        import(self.library.to_str().unwrap(), &self.source)
    }

    fn rejects_before_writing(&self, path: &str) -> String {
        let error = self.import().err().expect("invalid links must fail");
        assert!(error.contains(path), "error must identify {path}: {error}");
        assert!(
            !self.library.join(".lumo").exists(),
            "validation must precede installation"
        );
        error
    }
}

impl Drop for Package {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

#[test]
fn materializes_internal_file_directory_and_chained_links_at_their_logical_paths() {
    let package = Package::new();
    fs::create_dir(package.source.join("assets")).unwrap();
    fs::create_dir(package.source.join("scripts")).unwrap();
    fs::write(package.source.join("assets/guide.md"), "REFERENCE_RETAINED").unwrap();
    fs::write(
        package.source.join("scripts/original.py"),
        "print('fixture')\n",
    )
    .unwrap();
    symlink("assets", package.source.join("references")).unwrap();
    symlink("original.py", package.source.join("scripts/run.py")).unwrap();
    symlink("run.py", package.source.join("scripts/chained.py")).unwrap();
    symlink(
        fs::canonicalize(package.source.join("assets/guide.md")).unwrap(),
        package.source.join("absolute.md"),
    )
    .unwrap();
    let resource = package.import().unwrap();
    let target = Path::new(&resource.path).parent().unwrap();
    for (path, expected) in [
        ("references/guide.md", "REFERENCE_RETAINED"),
        ("absolute.md", "REFERENCE_RETAINED"),
        ("scripts/run.py", "print('fixture')\n"),
        ("scripts/chained.py", "print('fixture')\n"),
    ] {
        assert_eq!(fs::read_to_string(target.join(path)).unwrap(), expected);
        assert!(!fs::symlink_metadata(target.join(path))
            .unwrap()
            .file_type()
            .is_symlink());
    }
    assert!(!fs::symlink_metadata(target.join("references"))
        .unwrap()
        .file_type()
        .is_symlink());
    assert_eq!(
        package.import().unwrap().path,
        resource.path,
        "identical reimports reuse the package"
    );
    assert_eq!(
        fs::read_link(package.source.join("references")).unwrap(),
        Path::new("assets")
    );
    assert_eq!(
        fs::read_link(package.source.join("scripts/run.py")).unwrap(),
        Path::new("original.py")
    );
    assert_eq!(
        fs::read_to_string(package.source.join("scripts/original.py")).unwrap(),
        "print('fixture')\n"
    );
}

#[test]
fn accepts_a_linked_package_root_and_skill_manifest() {
    let package = Package::new();
    fs::rename(
        package.source.join("SKILL.md"),
        package.source.join("instructions.md"),
    )
    .unwrap();
    symlink("instructions.md", package.source.join("SKILL.md")).unwrap();
    let alias = package.root.join("agent-skill");
    symlink(&package.source, &alias).unwrap();
    let resource = import(package.library.to_str().unwrap(), &alias).unwrap();
    assert_eq!(resource.name, "linked-skill");
    assert!(fs::symlink_metadata(&resource.path)
        .unwrap()
        .file_type()
        .is_file());
}

#[test]
fn ignores_metadata_links_before_resolving_them() {
    let package = Package::new();
    for name in [".git", "__MACOSX", ".DS_Store"] {
        symlink("missing-metadata", package.source.join(name)).unwrap();
    }
    let resource = package.import().unwrap();
    let target = Path::new(&resource.path).parent().unwrap();
    assert_eq!(fs::read_dir(target).unwrap().count(), 1);
}

#[test]
fn rejects_file_directory_and_chained_links_outside_the_package() {
    for kind in ["file", "directory", "chain"] {
        let package = Package::new();
        let outside = package.root.join("source-extra");
        fs::create_dir(&outside).unwrap();
        fs::write(outside.join("secret.txt"), "MUST_NOT_IMPORT").unwrap();
        match kind {
            "file" => symlink("../source-extra/secret.txt", package.source.join("escape")).unwrap(),
            "directory" => symlink(&outside, package.source.join("escape")).unwrap(),
            _ => {
                symlink(
                    "../source-extra/secret.txt",
                    package.source.join("external-target"),
                )
                .unwrap();
                symlink("external-target", package.source.join("escape")).unwrap();
                let error = package.import().err().unwrap();
                assert!(error.contains("超出包目录"), "{error}");
                assert!(
                    error.contains("escape") || error.contains("external-target"),
                    "{error}"
                );
                assert!(!package.library.join(".lumo").exists());
                continue;
            }
        }
        let error = package.rejects_before_writing("escape");
        assert!(error.contains("超出包目录"), "{error}");
    }
}

#[test]
fn rejects_missing_link_targets_with_the_relative_path() {
    let package = Package::new();
    fs::create_dir(package.source.join("references")).unwrap();
    symlink("missing.md", package.source.join("references/guide.md")).unwrap();
    package.rejects_before_writing("references/guide.md");
}

#[test]
fn rejects_directory_cycles_with_the_relative_path() {
    let package = Package::new();
    fs::create_dir(package.source.join("references")).unwrap();
    symlink("..", package.source.join("references/loop")).unwrap();
    let error = package.rejects_before_writing("references/loop");
    assert!(error.contains("循环"), "{error}");
}

#[test]
fn rejects_link_chain_cycles_before_writing() {
    let package = Package::new();
    symlink("loop-b", package.source.join("loop-a")).unwrap();
    symlink("loop-a", package.source.join("loop-b")).unwrap();
    package.rejects_before_writing("loop-");
}

#[test]
fn counts_materialized_link_files_against_the_file_limit() {
    let package = Package::new();
    fs::write(package.source.join("asset.txt"), "fixture").unwrap();
    for index in 0..MAX_FILES {
        symlink("asset.txt", package.source.join(format!("alias-{index}"))).unwrap();
    }
    let error = package.import().err().unwrap();
    assert!(error.contains("文件数量超过"), "{error}");
    assert!(!package.library.join(".lumo").exists());
}

#[test]
fn counts_materialized_link_bytes_against_the_size_limit() {
    let package = Package::new();
    fs::File::create(package.source.join("asset.bin"))
        .unwrap()
        .set_len((MAX_BYTES / 2 + 1) as u64)
        .unwrap();
    symlink("asset.bin", package.source.join("alias.bin")).unwrap();
    let error = package.import().err().unwrap();
    assert!(error.contains("50 MiB"), "{error}");
    assert!(!package.library.join(".lumo").exists());
}

#[test]
fn bounds_directory_alias_expansion_even_when_no_files_are_present() {
    let package = Package::new();
    fs::create_dir(package.source.join("empty")).unwrap();
    for index in 0..MAX_FILES {
        symlink("empty", package.source.join(format!("alias-{index}"))).unwrap();
    }
    let error = package.import().err().unwrap();
    assert!(error.contains("文件夹数量超过"), "{error}");
    assert!(!package.library.join(".lumo").exists());
}
