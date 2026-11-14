//! Exercise the shared durable mover/compensator against each platform's real
//! filesystem backend. An interrupted internal intent is seeded explicitly;
//! this does not bypass or claim availability of Windows public admission.
use super::*;
use crate::checkpoints::tests::Repo;

fn interrupted(r: &Repo) -> (Backend, Journal) {
    let after = r.capture("writer-run", "after");
    assert_eq!(after.state, "captured", "{:?}", after.reason);
    let manifest = r.manifest(&after);
    let locked = Locked::acquire(&manifest.root, &manifest.git_dir).unwrap();
    let (root_identity, git_identity) = locked.identities().unwrap();
    let mut journal = Journal {
        version: 1,
        stage: format!("lumo-restore-{}", uuid::Uuid::new_v4()),
        format: manifest.format,
        root_identity,
        git_identity,
        stage_identity: None,
    };
    locked.claim_barrier(&r.store, "writer-restore").unwrap();
    let backend = locked.create(&journal).unwrap();
    journal.stage_identity = Some(backend.stage_identity().unwrap());
    let intent = Intent {
        version: 1,
        id: "writer-restore".into(),
        request_digest: "internal-interrupted-fixture".into(),
        session_id: "session".into(),
        run_id: "writer-run".into(),
        root: manifest.root,
        before_id: after.id.clone(),
        after_id: after.id,
        plan_fingerprint: "internal-interrupted-fixture".into(),
        boundary: NativeBoundary {
            protocol: "codex".into(),
            thread_id: "fixture-thread".into(),
            turn_id: "fixture-turn".into(),
        },
        phase: Phase::FilesApplying,
        fork: None,
        branch: None,
        rescue: None,
        files: Some(journal.clone()),
        publication: None,
        completed: false,
        compensated: false,
        detail: None,
    };
    r.store
        .connection()
        .unwrap()
        .execute(
            "INSERT INTO task_checkpoint_restores(id,root,state,document) VALUES(?1,?2,?3,?4)",
            params![
                intent.id,
                intent.root,
                intent.phase.key(),
                serde_json::to_string(&intent).unwrap()
            ],
        )
        .unwrap();
    (backend, journal)
}
fn writer<'a>(r: &'a Repo, backend: Backend, journal: &Journal) -> Writer<'a> {
    Writer {
        store: &r.store,
        id: "writer-restore",
        backend,
        format: journal.format.clone(),
        next: 0,
    }
}

#[test]
fn persistent_steps_restore_exact_file_and_original_index_after_unacknowledged_rename() {
    let r = Repo::new();
    r.baseline();
    r.write("a.txt", b"user staged\n");
    r.git(&["add", "a.txt"]);
    r.write("a.txt", b"user unstaged\r\n");
    let original_file = fs::read(r.project.join("a.txt")).unwrap();
    let original_index = fs::read(r.project.join(".git/index")).unwrap();
    let original_head = r.git(&["rev-parse", "HEAD"]);
    let (backend, journal) = interrupted(&r);
    let file = backend
        .inspect(&Address::worktree("a.txt"), &journal.format)
        .unwrap()
        .unwrap();
    let index = backend
        .inspect(&Address::git("index"), &journal.format)
        .unwrap()
        .unwrap();
    let mut w = writer(&r, backend, &journal);
    let target_file = Spec::bytes(&journal.format, b"replacement\n");
    let target_index = Spec::bytes(&journal.format, b"replacement index fixture");
    w.backend
        .prepare(
            "file-target",
            &target_file,
            b"replacement\n",
            &journal.format,
        )
        .unwrap();
    w.backend
        .prepare(
            "index-target",
            &target_index,
            b"replacement index fixture",
            &journal.format,
        )
        .unwrap();
    for (from, to, spec) in [
        (
            Address::worktree("a.txt"),
            Address::stage("file-backup"),
            &file.spec,
        ),
        (
            Address::stage("file-target"),
            Address::worktree("a.txt"),
            &target_file,
        ),
        (
            Address::git("index"),
            Address::stage("index-backup"),
            &index.spec,
        ),
        (
            Address::stage("index-target"),
            Address::git("index"),
            &target_index,
        ),
    ] {
        w.move_checked(from, to, spec).unwrap();
    }
    drop(w);
    let mut saved = moves(&r.store, "writer-restore", &journal).unwrap();
    assert_eq!(saved.len(), 4);
    assert!(saved.iter().all(|m| m.state == MoveState::Moved));
    // Simulate termination after rename and before the durable moved receipt.
    saved[3].state = MoveState::Planned;
    save_move(&r.store, "writer-restore", &saved[3]).unwrap();
    let reopened = HostStore::open(r.store.identity().parent().unwrap()).unwrap();
    super::super::super::recover(&reopened).unwrap();
    assert_eq!(
        read(&reopened.connection().unwrap(), "writer-restore")
            .unwrap()
            .unwrap()
            .phase,
        Phase::RecoveryRequired
    );
    let result = compensate(&reopened, "writer-restore").unwrap();
    assert_eq!(result.phase, Phase::Failed);
    assert!(result.compensated);
    assert_eq!(fs::read(r.project.join("a.txt")).unwrap(), original_file);
    assert_eq!(
        fs::read(r.project.join(".git/index")).unwrap(),
        original_index
    );
    assert_eq!(r.git(&["rev-parse", "HEAD"]), original_head);
    assert!(moves(&reopened, "writer-restore", &journal)
        .unwrap()
        .iter()
        .all(|m| m.state == MoveState::Reversed));
    compensate(&reopened, "writer-restore").unwrap();
    assert_eq!(fs::read(r.project.join("a.txt")).unwrap(), original_file);
}

#[test]
fn compensation_preserves_conflicting_new_file_and_keeps_barrier_until_explicit_resolution() {
    let r = Repo::new();
    r.baseline();
    let (backend, journal) = interrupted(&r);
    let spec = Spec::bytes(&journal.format, b"base\n");
    let mut w = writer(&r, backend, &journal);
    w.move_checked(Address::worktree("a.txt"), Address::stage("backup"), &spec)
        .unwrap();
    drop(w);
    r.write("a.txt", b"concurrent user edit");
    assert!(compensate(&r.store, "writer-restore").is_err());
    assert_eq!(
        fs::read(r.project.join("a.txt")).unwrap(),
        b"concurrent user edit"
    );
    assert_eq!(
        fs::read(r.project.join(".git").join(&journal.stage).join("backup")).unwrap(),
        b"base\n"
    );
    assert_eq!(
        read(&r.store.connection().unwrap(), "writer-restore")
            .unwrap()
            .unwrap()
            .phase,
        Phase::RecoveryRequired
    );
    assert!(assert_unblocked(&r.store, r.project.to_str().unwrap()).is_err());
    // The user explicitly saves the conflicting file before requesting rescue.
    fs::rename(
        r.project.join("a.txt"),
        r.project.join("keep-user-edit.txt"),
    )
    .unwrap();
    compensate(&r.store, "writer-restore").unwrap();
    assert_eq!(fs::read(r.project.join("a.txt")).unwrap(), b"base\n");
    assert_eq!(
        fs::read(r.project.join("keep-user-edit.txt")).unwrap(),
        b"concurrent user edit"
    );
    assert_unblocked(&r.store, r.project.to_str().unwrap()).unwrap();
}

#[test]
fn reversing_receipt_reconciles_a_completed_reverse_without_overwriting_later_edits() {
    let r = Repo::new();
    r.baseline();
    let (backend, journal) = interrupted(&r);
    let mut w = writer(&r, backend, &journal);
    w.move_checked(
        Address::worktree("a.txt"),
        Address::stage("backup"),
        &Spec::bytes(&journal.format, b"base\n"),
    )
    .unwrap();
    let mut step = moves(&r.store, "writer-restore", &journal)
        .unwrap()
        .remove(0);
    step.state = MoveState::Reversing;
    save_move(&r.store, "writer-restore", &step).unwrap();
    w.backend
        .move_node(
            &step.to,
            &step.from,
            &step.node,
            &journal.format,
            MovePurpose::Compensate,
        )
        .unwrap();
    drop(w);
    // The reverse moved the original identity, but its receipt was not saved.
    r.write("a.txt", b"edit after reverse");
    let reopened = HostStore::open(r.store.identity().parent().unwrap()).unwrap();
    compensate(&reopened, "writer-restore").unwrap();
    assert_eq!(
        fs::read(r.project.join("a.txt")).unwrap(),
        b"edit after reverse"
    );
    assert_eq!(
        moves(&reopened, "writer-restore", &journal).unwrap()[0].state,
        MoveState::Reversed
    );
}
