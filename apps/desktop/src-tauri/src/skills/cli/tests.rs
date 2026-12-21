use super::*;
use std::fs;

#[test]
fn accepts_curated_names_repo_paths_and_skill_urls() {
    for (args, repository, skill, path, revision) in [
        (
            vec!["cli-creator"],
            "openai/skills",
            "cli-creator",
            Some("skills/.curated/cli-creator"),
            "HEAD",
        ),
        (
            vec![
                "--repo",
                "anthropics/skills",
                "--path",
                "skills/pdf",
                "--ref",
                "release/v1",
            ],
            "anthropics/skills",
            "pdf",
            Some("skills/pdf"),
            "release/v1",
        ),
        (
            vec![
                "--url",
                "https://github.com/anthropics/skills/blob/main/skills/pdf/SKILL.md",
            ],
            "anthropics/skills",
            "pdf",
            Some("skills/pdf"),
            "main",
        ),
        (
            vec!["https://github.com/anthropics/skills/tree/topic%2Fv2/skills/pdf"],
            "anthropics/skills",
            "pdf",
            Some("skills/pdf"),
            "topic/v2",
        ),
        (
            vec!["anthropics/skills@pdf"],
            "anthropics/skills",
            "pdf",
            None,
            "HEAD",
        ),
        (
            vec!["https://skills.sh/anthropics/skills/pdf"],
            "anthropics/skills",
            "pdf",
            None,
            "HEAD",
        ),
        (
            vec!["owner/example", "--path", "."],
            "owner/example",
            "example",
            Some(""),
            "HEAD",
        ),
    ] {
        let matches = command(Command::new("skill"))
            .try_get_matches_from(["skill", "inspect"].into_iter().chain(args))
            .unwrap();
        let args = matches.subcommand_matches("inspect").unwrap();
        let (input, _) = source(args).unwrap();
        let source = GitHubSkill::parse(input, &Options::from_args(args)).unwrap();
        assert_eq!(
            (
                source.repository.as_str(),
                source.skill.as_str(),
                source.path.as_deref(),
                source.revision.as_str()
            ),
            (repository, skill, path, revision)
        );
    }
}

#[test]
fn rejects_invalid_links_and_repository_paths() {
    let options = Options::default();
    for source in [
        "https://github.com.example.org/owner/repo/tree/main/skills/sample",
        "https://user@github.com/owner/repo",
        "https://github.com/owner/repo/blob/main/README.md",
        "https://github.com/owner/repo/tree/main/skills/sample%3Astream",
    ] {
        assert!(GitHubSkill::parse(source, &options).is_err(), "{source}");
    }
    let options = Options {
        path: Some("../sample".into()),
        ..Options::default()
    };
    assert!(GitHubSkill::parse("owner/repo", &options).is_err());
}

#[tokio::test]
async fn installs_local_skill_manifest_with_its_package_and_reuses_the_path() {
    let workspace = std::env::temp_dir().join(format!("lumo-skill-cli-{}", uuid::Uuid::new_v4()));
    let source = &workspace;
    fs::create_dir_all(source.join("scripts")).unwrap();
    fs::write(
        source.join("SKILL.md"),
        "---\nname: example\n---\nExample skill",
    )
    .unwrap();
    let script = source.join("scripts/run.sh");
    fs::write(&script, "#!/bin/sh\nexit 0\n").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&script, fs::Permissions::from_mode(0o755)).unwrap();
    }
    let matches = command(Command::new("skill"))
        .try_get_matches_from([
            "skill",
            "install",
            "SKILL.md",
            "--cwd",
            utf8_path(&workspace).unwrap(),
        ])
        .unwrap();
    let args = matches.subcommand_matches("install").unwrap();
    let installed = install(args).await.unwrap().data;
    assert_eq!(installed["scope"], "project");
    let package = Path::new(installed["packagePath"].as_str().unwrap());
    assert!(package.ends_with(".lumo/skills/example"));
    let installed_script = package.join("scripts/run.sh");
    assert_eq!(
        fs::read(&installed_script).unwrap(),
        fs::read(&script).unwrap()
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_ne!(
            fs::metadata(installed_script).unwrap().permissions().mode() & 0o111,
            0
        );
    }
    let again = install(args).await.unwrap().data;
    assert_eq!(installed, again);
    assert!(crate::storage::scan(utf8_path(&workspace).unwrap())
        .iter()
        .any(|skill| skill.path == installed["resource"]["path"]));
    fs::remove_dir_all(workspace).unwrap();
}
