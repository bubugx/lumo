use super::*;
use axum::{
    extract::{OriginalUri, State},
    http::StatusCode,
    routing::get,
    Router,
};
use base64::Engine;
use std::{io::Write, sync::Arc};

const SHA: &str = "1234567890abcdef1234567890abcdef12345678";
const MANIFEST: &str = "---\nname: sample\ndescription: Online test fixture\n---\nRead references/guide.md and run scripts/tool.py.\n";

fn zip(entries: &[(&str, &[u8])]) -> Vec<u8> {
    let mut archive = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for (path, content) in entries {
        archive
            .start_file(*path, zip::write::SimpleFileOptions::default())
            .unwrap();
        archive.write_all(content).unwrap();
    }
    archive.finish().unwrap().into_inner()
}

struct Fixture {
    registry_fails: bool,
    archive: Vec<u8>,
}
async fn endpoint(
    State(fixture): State<Arc<Fixture>>,
    OriginalUri(uri): OriginalUri,
) -> (StatusCode, Vec<u8>) {
    let path = uri.path();
    let value = if path == "/api/search" {
        if fixture.registry_fails {
            return (StatusCode::BAD_GATEWAY, Vec::new());
        }
        assert!(uri.query().unwrap().contains("q=react+performance"));
        json!({"skills":[{"id":"example/skills/sample","name":"sample","source":"example/skills","installs":1234}]})
    } else if path == "/repos/example/skills" {
        json!({"stargazers_count":4321,"license":{"spdx_id":"MIT"}})
    } else if path == "/repos/example/skills/commits/HEAD"
        || path == format!("/repos/example/skills/commits/{SHA}")
    {
        json!({"sha":SHA})
    } else if path == format!("/repos/example/skills/git/trees/{SHA}") {
        json!({"truncated":false,"tree":[
            {"path":"skills/sample/SKILL.md","type":"blob","mode":"100644","size":MANIFEST.len()},
            {"path":"skills/sample/references/guide.md","type":"blob","mode":"100644","size":9},
            {"path":"skills/sample/scripts/tool.py","type":"blob","mode":"100755","size":b"print('fixture')\n".len()},
            {"path":"skills/sample/assets/icon.bin","type":"blob","mode":"100644","size":4},
            {"path":"skills/sibling/SKILL.md","type":"blob","mode":"100644"}
        ]})
    } else if let Some(file) = path.strip_prefix("/repos/example/skills/contents/") {
        assert_eq!(
            uri.query(),
            Some(format!("ref={SHA}").as_str()),
            "inspection must read the pinned commit"
        );
        let bytes: &[u8] = match file {
            "skills/sample/SKILL.md" => MANIFEST.as_bytes(),
            "skills/sample/references/guide.md" => b"REFERENCE",
            "skills/sample/scripts/tool.py" => b"print('fixture')\n",
            "skills/sample/assets/icon.bin" => &[0, 1, 2, 255],
            "skills/sibling/SKILL.md" => b"---\nname: registry-alias\n---\n# Alias skill",
            _ => return (StatusCode::NOT_FOUND, Vec::new()),
        };
        json!({"content":base64::engine::general_purpose::STANDARD.encode(bytes)})
    } else if path == format!("/download/example/skills/zip/{SHA}") {
        return (StatusCode::OK, fixture.archive.clone());
    } else if path.ends_with("/git/trees/HEAD") {
        json!({"truncated":false,"tree":[{"path":"skills/react-guide/SKILL.md","type":"blob","mode":"100644"}]})
    } else {
        return (StatusCode::NOT_FOUND, Vec::new());
    };
    (StatusCode::OK, serde_json::to_vec(&value).unwrap())
}

async fn fixture(registry_fails: bool) -> (Remote, tokio::task::JoinHandle<()>) {
    let data = Fixture {
        registry_fails,
        archive: zip(&[
            ("repo/skills/sample/SKILL.md", MANIFEST.as_bytes()),
            ("repo/skills/sample/references/guide.md", b"REFERENCE"),
            ("repo/skills/sample/scripts/tool.py", b"print('fixture')\n"),
            ("repo/skills/sample/assets/icon.bin", &[0, 1, 2, 255]),
            ("repo/skills/sibling/SKILL.md", b"unrelated skill"),
            ("repo/README.md", b"unrelated repository file"),
        ]),
    };
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = format!("http://{}", listener.local_addr().unwrap());
    let server = tokio::spawn(async move {
        axum::serve(
            listener,
            Router::new()
                .route("/{*path}", get(endpoint))
                .with_state(Arc::new(data)),
        )
        .await
        .unwrap();
    });
    let remote = Remote {
        client: reqwest::Client::builder().no_proxy().build().unwrap(),
        api: address.clone(),
        registry: address.clone(),
        download: format!("{address}/download"),
    };
    (remote, server)
}

fn temp() -> PathBuf {
    let path = std::env::temp_dir().join(format!("lumo-online-test-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&path).unwrap();
    path
}

#[tokio::test]
async fn online_registry_returns_remote_candidates_and_quality_signals() {
    let (remote, server) = fixture(false).await;
    let found = remote.search("react performance", 5).await.unwrap();
    assert_eq!(found["provider"], "skills.sh");
    assert_eq!(found["fallback"], false);
    assert_eq!(found["skills"][0]["source"], "example/skills");
    assert_eq!(found["skills"][0]["installs"], 1234);
    let inspected = remote
        .inspect("example/skills", "sample", None, "HEAD")
        .await
        .unwrap();
    assert_eq!(inspected["commit"], SHA);
    assert_eq!(inspected["content"], MANIFEST);
    assert_eq!(inspected["stars"], 4321);
    assert_eq!(inspected["files"].as_array().unwrap().len(), 4);
    let alias = remote
        .inspect("example/skills", "registry-alias", None, "HEAD")
        .await
        .unwrap();
    assert_eq!(alias["path"], "skills/sibling");
    assert!(remote
        .inspect("example/skills", "missing", None, "HEAD")
        .await
        .is_err());
    server.abort();
}

#[tokio::test]
async fn online_archive_transport_failure_downloads_all_files_at_the_same_commit() {
    let (mut remote, server) = fixture(false).await;
    remote.download.push_str("/unavailable");
    let inspected = remote
        .inspect("example/skills", "sample", None, "HEAD")
        .await
        .unwrap();
    let files = remote.download(&inspected).await.unwrap();
    assert_eq!(files.len(), 4);
    assert!(files
        .iter()
        .any(|file| file.path == Path::new("assets/icon.bin") && file.bytes == [0, 1, 2, 255]));
    let mut wrong_manifest = inspected.clone();
    wrong_manifest["content"] = json!("changed");
    assert!(remote.download(&wrong_manifest).await.is_err());
    let mut incomplete = inspected;
    incomplete["files"]
        .as_array_mut()
        .unwrap()
        .push(json!("missing-file"));
    assert!(remote.download(&incomplete).await.is_err());
    server.abort();
}

#[tokio::test]
async fn online_fallback_reads_github_and_reports_coverage() {
    let (remote, server) = fixture(true).await;
    let found = remote.search("react", 2).await.unwrap();
    assert_eq!(found["provider"], "github-catalogs");
    assert_eq!(found["fallback"], true);
    assert_eq!(found["sources"].as_array().unwrap().len(), 3);
    assert_eq!(found["skills"].as_array().unwrap().len(), 2);
    assert_eq!(found["skills"][0]["path"], "skills/react-guide");
    assert!(found["skills"][0]["installs"].is_null());
    assert!(found["warning"].as_str().unwrap().contains("HTTP 502"));
    server.abort();
}

#[tokio::test]
async fn online_download_installs_complete_package_without_siblings_and_deduplicates() {
    let (remote, server) = fixture(false).await;
    let inspected = remote
        .inspect("example/skills", "sample", Some("skills/sample"), "HEAD")
        .await
        .unwrap();
    let files = remote.download(&inspected).await.unwrap();
    assert_eq!(files.len(), 4);
    let root = temp();
    let resource = install_package(root.to_str().unwrap(), files.clone(), "sample").unwrap();
    let again = install_package(root.to_str().unwrap(), files.clone(), "sample").unwrap();
    assert_eq!(resource.path, again.path);
    let package = Path::new(&resource.path).parent().unwrap();
    assert!(package.ends_with(".lumo/skills/sample"));
    assert_eq!(
        std::fs::read(package.join("assets/icon.bin")).unwrap(),
        [0, 1, 2, 255]
    );
    assert_eq!(
        std::fs::read_to_string(package.join("references/guide.md")).unwrap(),
        "REFERENCE"
    );
    assert!(package.join("scripts/tool.py").is_file());
    assert!(!package.join("README.md").exists());
    assert!(!package.join("skills/sibling").exists());
    std::fs::write(package.join("references/guide.md"), "LOCAL EDIT").unwrap();
    let changed = install_package(root.to_str().unwrap(), files, "sample").unwrap();
    assert_ne!(resource.path, changed.path);
    assert_eq!(
        std::fs::read_to_string(package.join("references/guide.md")).unwrap(),
        "LOCAL EDIT"
    );
    assert!(crate::storage::scan(root.to_str().unwrap())
        .iter()
        .any(|item| item.path == changed.path));
    std::fs::remove_dir_all(root).unwrap();
    server.abort();
}

#[test]
fn online_archive_rejects_traversal_and_manifest_mismatch_before_install() {
    for entries in [
        vec![
            ("repo/skills/sample/SKILL.md", MANIFEST.as_bytes()),
            ("repo/skills/sample/../escape", b"bad".as_slice()),
        ],
        vec![("repo/skills/sample/SKILL.md", b"mutated".as_slice())],
    ] {
        assert!(archive_package(&zip(&entries), "skills/sample", MANIFEST).is_err());
    }
    assert!(source_name("../repo").is_err());
    assert!(source_name("owner/repo/extra").is_err());
    assert!(package_path("../escape").is_err());
    assert!(package_path("scripts/../../escape").is_err());
    assert!(package_path("scripts\\escape").is_err());
}

#[test]
fn bundled_find_skills_is_complete_discoverable_and_preserves_local_edits() {
    let root = temp();
    std::fs::write(root.join(crate::data_home::MARKER), "1").unwrap();
    let resource = install_builtin(root.to_str().unwrap()).unwrap();
    let again = install_builtin(root.to_str().unwrap()).unwrap();
    assert_eq!(resource.path, again.path);
    let package = Path::new(&resource.path).parent().unwrap();
    assert!(package.ends_with("skills/find-skills"));
    for (path, bytes) in BUILTIN_FILES {
        assert_eq!(&std::fs::read(package.join(path)).unwrap(), bytes);
    }
    assert_eq!(
        super::super::metadata(INSTRUCTIONS).unwrap().0.as_deref(),
        Some("find-skills")
    );
    assert!(crate::storage::scan(root.to_str().unwrap())
        .iter()
        .any(|item| item.name == "find-skills" && item.enabled));
    std::fs::write(package.join("SKILL.md"), "local changes").unwrap();
    assert_ne!(
        resource.path,
        install_builtin(root.to_str().unwrap()).unwrap().path
    );
    assert_eq!(
        std::fs::read_to_string(&resource.path).unwrap(),
        "local changes"
    );
    std::fs::remove_dir_all(root).unwrap();
}

#[tokio::test]
#[ignore = "Requires public skills.sh and GitHub connectivity"]
async fn live_online_search_inspection_and_complete_install() {
    let remote = Remote::new().unwrap();
    let found = remote.search("react", 5).await.unwrap();
    assert!(!found["skills"].as_array().unwrap().is_empty());
    println!("LIVE_SEARCH {}", found);
    let first = &found["skills"][0];
    let selected = remote
        .inspect(
            first["source"].as_str().unwrap(),
            first["skill"].as_str().unwrap(),
            first["path"].as_str(),
            "HEAD",
        )
        .await
        .unwrap();
    println!(
        "LIVE_RESULT_INSPECT {}",
        json!({"skill":selected["skill"],"path":selected["path"],"commit":selected["commit"]})
    );
    let inspected = remote
        .inspect("anthropics/skills", "pdf", Some("skills/pdf"), "HEAD")
        .await
        .unwrap();
    let files = remote.download(&inspected).await.unwrap();
    assert!(files.iter().any(|file| file.path.starts_with("scripts")));
    let count = files.len();
    let root = temp();
    let installed = install_package(root.to_str().unwrap(), files, "pdf").unwrap();
    println!(
        "LIVE_INSTALL {}",
        json!({"source":inspected["source"],"commit":inspected["commit"],"files":count,"path":installed.path,"verified":Path::new(&installed.path).is_file()})
    );
    std::fs::remove_dir_all(root).unwrap();
}
