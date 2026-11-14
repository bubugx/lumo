use super::*;
use crate::checkpoints::tests::Repo;
fn backend(r: &Repo) -> (Backend, Journal) {
    let locked = Locked::acquire(
        r.project.to_str().unwrap(),
        r.project.join(".git").to_str().unwrap(),
    )
    .unwrap();
    let (root_identity, git_identity) = locked.identities().unwrap();
    let mut j = Journal {
        version: 1,
        stage: format!("lumo-restore-{}", uuid::Uuid::new_v4()),
        format: "sha1".into(),
        root_identity,
        git_identity,
        stage_identity: None,
    };
    let backend = locked.create(&j).unwrap();
    j.stage_identity = Some(backend.stage_identity().unwrap());
    (backend, j)
}
#[test]
fn backend_uses_full_identity_and_checks_contents_under_the_mutation_handle() {
    let r = Repo::new();
    r.baseline();
    let (b, _) = backend(&r);
    let from = Address::worktree("a.txt");
    let expected = b.inspect(&from, "sha1").unwrap().unwrap();
    let value = serde_json::to_value(&expected).unwrap();
    assert_eq!(value["identity"]["file_id"].as_array().unwrap().len(), 16);
    assert_eq!(serde_json::from_value::<Node>(value).unwrap(), expected);
    r.write("a.txt", b"later edit");
    assert!(b
        .move_node(
            &from,
            &Address::stage("backup"),
            &expected,
            "sha1",
            MovePurpose::Apply
        )
        .is_err());
    assert_eq!(fs::read(r.project.join("a.txt")).unwrap(), b"later edit");
    assert!(b
        .inspect(&Address::stage("backup"), "sha1")
        .unwrap()
        .is_none());
}
#[test]
fn prepared_publication_and_original_backup_compensation_keep_exact_objects() {
    let r = Repo::new();
    r.baseline();
    let (b, _) = backend(&r);
    let a = Address::worktree("a.txt");
    let original = b.inspect(&a, "sha1").unwrap().unwrap();
    b.move_node(
        &a,
        &Address::stage("original"),
        &original,
        "sha1",
        MovePurpose::Apply,
    )
    .unwrap();
    let spec = Spec::bytes("sha1", b"restored");
    let fresh = b.prepare("target", &spec, b"restored", "sha1").unwrap();
    b.move_node(
        &Address::stage("target"),
        &a,
        &fresh,
        "sha1",
        MovePurpose::Apply,
    )
    .unwrap();
    assert_eq!(b.inspect(&a, "sha1").unwrap(), Some(fresh.clone()));
    b.move_node(
        &a,
        &Address::stage("target"),
        &fresh,
        "sha1",
        MovePurpose::Compensate,
    )
    .unwrap();
    b.move_node(
        &Address::stage("original"),
        &a,
        &original,
        "sha1",
        MovePurpose::Compensate,
    )
    .unwrap();
    assert_eq!(b.inspect(&a, "sha1").unwrap(), Some(original));
    assert_eq!(fs::read(r.project.join("a.txt")).unwrap(), b"base\n");
}
#[test]
fn collisions_unsafe_addresses_and_unverified_file_modes_never_replace_data() {
    let r = Repo::new();
    r.baseline();
    let (b, _) = backend(&r);
    let spec = Spec::bytes("sha1", b"target");
    let fresh = b.prepare("target", &spec, b"target", "sha1").unwrap();
    assert!(b
        .move_node(
            &Address::stage("target"),
            &Address::worktree("a.txt"),
            &fresh,
            "sha1",
            MovePurpose::Apply
        )
        .is_err());
    assert_eq!(fs::read(r.project.join("a.txt")).unwrap(), b"base\n");
    assert_eq!(
        b.inspect(&Address::stage("target"), "sha1").unwrap(),
        Some(fresh)
    );
    for address in [
        Address::git("config"),
        Address::stage("../a.txt"),
        Address::worktree(".git/config"),
        Address::worktree("a.txt:stream"),
    ] {
        assert!(b.inspect(&address, "sha1").is_err());
    }
    for mode in ["100755", "120000"] {
        let spec = Spec::File {
            mode: mode.into(),
            oid: git::oid("sha1", b"target"),
            size: 6,
        };
        assert!(b.prepare("unsupported", &spec, b"target", "sha1").is_err());
        assert!(b
            .inspect(&Address::stage("unsupported"), "sha1")
            .unwrap()
            .is_none());
    }
}
#[test]
fn reopened_stage_requires_the_saved_identity_and_missing_stage_is_not_recreated() {
    let r = Repo::new();
    let (b, j) = backend(&r);
    drop(b);
    let stage = r.project.join(".git").join(&j.stage);
    fs::remove_dir(&stage).unwrap();
    let locked = Locked::acquire(
        r.project.to_str().unwrap(),
        r.project.join(".git").to_str().unwrap(),
    )
    .unwrap();
    assert!(locked.open(&j, true).is_err());
    assert!(!stage.exists());
}
