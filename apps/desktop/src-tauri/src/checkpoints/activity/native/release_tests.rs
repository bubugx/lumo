//! Global finalization against the actual platform lock/ledger. These tests
//! exercise the internal protocol without opening Windows public restoration.
use super::*;
use crate::checkpoints::tests::Repo;

struct Fixture {
    repo: Repo,
    request: RunRequest,
    stamp: Stamp,
}
impl Fixture {
    fn new() -> Self {
        let repo = Repo::new();
        repo.baseline();
        let request: RunRequest = serde_json::from_value(json!({
            "runId":"source-run", "sessionId":"source-session", "cwd":repo.project,
            "prompt":"isolated release fixture", "agent":{
                "id":"codex", "name":"Codex", "command":"node", "args":[], "protocol":"codex"
            }
        }))
        .unwrap();
        let scope = discover(&request.cwd).unwrap().unwrap();
        let lock = exclusive(&request.cwd, scope.git.to_str().unwrap()).unwrap();
        lock.begin_restore(&repo.store, "release").unwrap();
        lock.restore_state(&repo.store, "release", "files-applied", false)
            .unwrap();
        let stamp = lock
            .advance_native(&repo.store, "release", &request, "branch", "verified-fork")
            .unwrap();
        drop(lock);
        Self {
            repo,
            request,
            stamp,
        }
    }
    fn proof(&self) -> PublishedContext<'_> {
        PublishedContext {
            id: "release",
            request: &self.request,
            session: "branch",
            thread: "verified-fork",
            stamp: &self.stamp,
            digest: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        }
    }
    fn finish(&self) -> Result<(), String> {
        let scope = discover(&self.request.cwd)?.ok_or("missing fixture scope")?;
        finish(
            &self.repo.store,
            &self.request.cwd,
            scope.git.to_str().unwrap(),
            &self.proof(),
        )
    }
    fn ledger<T>(&self, action: impl FnOnce(&rusqlite::Connection) -> T) -> T {
        let lock = platform::Lock::open(discover(&self.request.cwd).unwrap().unwrap()).unwrap();
        lock.shared().unwrap();
        let db = lock.db().unwrap();
        action(&db)
    }
    fn start(&self, id: &str, resume: Option<&str>) -> (Lease, RunRequest) {
        let mut request = self.request.clone();
        request.run_id = id.into();
        request.session_id = "branch".into();
        request.resume_id = resume.map(String::from);
        self.repo
            .store
            .claim(id, "branch", "agent.run", &json!({}))
            .unwrap();
        let lease = registered_run(&self.repo.store, &request.cwd, id, "branch")
            .unwrap()
            .unwrap();
        (lease, request)
    }
    fn assert_protected(&self) {
        self.ledger(|db| {
            let active: bool = db
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM restores WHERE id='release' AND active=1)",
                    [],
                    |row| row.get(0),
                )
                .unwrap();
            assert!(active);
            let count: i64 = db
                .query_row("SELECT COUNT(*) FROM native_releases", [], |r| r.get(0))
                .unwrap();
            assert_eq!(count, 0);
        });
        assert!(registered_terminal(&self.request.cwd, "terminal").is_err());
    }
}

#[test]
fn release_requires_exact_scope_authorization_and_native_binding() {
    for changed in [
        "authorization",
        "epoch",
        "binding",
        "owner",
        "phase",
        "context",
        "stamp",
        "thread",
        "digest",
    ] {
        let f = Fixture::new();
        f.ledger(|db| match changed {
            "authorization" => db.execute("DELETE FROM native_restores", []).unwrap(),
            "epoch" => db.execute("UPDATE native_epoch SET epoch=2", []).unwrap(),
            "binding" => db
                .execute("UPDATE native_restores SET binding='other'", [])
                .unwrap(),
            "owner" => db
                .execute("UPDATE native_restores SET owner='other'", [])
                .unwrap(),
            "phase" => db
                .execute("UPDATE restores SET state='restoring'", [])
                .unwrap(),
            "context" => db.execute("DELETE FROM native_contexts", []).unwrap(),
            _ => 0,
        });
        let mut proof = f.proof();
        let mut stamp = f.stamp.clone();
        match changed {
            "stamp" => {
                stamp.scope = "different-worktree".into();
                proof.stamp = &stamp;
            }
            "thread" => proof.thread = "not-the-authorized-fork",
            "digest" => proof.digest = "not-a-publication-digest",
            _ => (),
        }
        let scope = discover(&f.request.cwd).unwrap().unwrap();
        assert!(
            finish(
                &f.repo.store,
                &f.request.cwd,
                scope.git.to_str().unwrap(),
                &proof
            )
            .is_err(),
            "{changed}"
        );
        f.assert_protected();
    }
}

#[test]
fn committed_release_is_idempotent_during_new_work_and_rejects_a_changed_receipt() {
    let f = Fixture::new();
    f.assert_protected();
    f.finish().unwrap();
    let reopened = HostStore::open(f.repo.store.identity().parent().unwrap()).unwrap();
    let (lease, request) = f.start("after-release", Some("verified-fork"));
    let native = admit(Some(&lease), &f.repo.store, &request)
        .unwrap()
        .unwrap();
    native.bind("verified-fork").unwrap();
    f.repo.write("a.txt", b"later user work\n");
    // Must acknowledge without demanding exclusive ownership from this live task.
    let scope = discover(&request.cwd).unwrap().unwrap();
    finish(
        &reopened,
        &request.cwd,
        scope.git.to_str().unwrap(),
        &f.proof(),
    )
    .unwrap();
    assert_eq!(
        fs::read(f.repo.project.join("a.txt")).unwrap(),
        b"later user work\n"
    );
    let mut proof = f.proof();
    proof.digest = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    assert!(finish(&reopened, &request.cwd, scope.git.to_str().unwrap(), &proof).is_err());
    f.ledger(|db| {
        assert_eq!(
            db.query_row("SELECT COUNT(*) FROM native_releases", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            1
        );
        assert_eq!(epoch(db).unwrap(), 1);
    });
    lease.complete().unwrap();
    let (lease, request) = f.start("old-context", Some("source-native-thread"));
    assert!(admit(Some(&lease), &f.repo.store, &request).is_err());
    drop(lease);
    let (lease, request) = f.start("fresh-context", None);
    let native = admit(Some(&lease), &f.repo.store, &request)
        .unwrap()
        .unwrap();
    assert!(native.requires_file_refresh());
    native.bind("new-context").unwrap();
    lease.complete().unwrap();
}

#[test]
#[ignore = "child entry for durable global release crash tests"]
fn release_child_exit() {
    let store = HostStore::open(Path::new(&std::env::var("LUMO_RELEASE_STORE").unwrap())).unwrap();
    let request: RunRequest =
        serde_json::from_str(&std::env::var("LUMO_RELEASE_REQUEST").unwrap()).unwrap();
    let stamp: Stamp = serde_json::from_str(&std::env::var("LUMO_RELEASE_STAMP").unwrap()).unwrap();
    let proof = PublishedContext {
        id: "release",
        request: &request,
        session: "branch",
        thread: "verified-fork",
        stamp: &stamp,
        digest: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    };
    let scope = discover(&request.cwd).unwrap().unwrap();
    finish(&store, &request.cwd, scope.git.to_str().unwrap(), &proof).unwrap();
    std::process::exit(83);
}

#[test]
fn actual_process_exit_rolls_back_partial_release_and_acknowledges_durable_release_once() {
    for point in ["barrier-updated", "release-recorded", "after"] {
        let f = Fixture::new();
        let status = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "checkpoints::activity::native::release::tests::release_child_exit",
                "--ignored",
                "--nocapture",
            ])
            .env("LUMO_FINISH_POINT", point)
            .env(
                "LUMO_RELEASE_STORE",
                f.repo.store.identity().parent().unwrap(),
            )
            .env(
                "LUMO_RELEASE_REQUEST",
                serde_json::to_string(&f.request).unwrap(),
            )
            .env(
                "LUMO_RELEASE_STAMP",
                serde_json::to_string(&f.stamp).unwrap(),
            )
            .status()
            .unwrap();
        assert_eq!(status.code(), Some(83), "{point}");
        if point != "after" {
            f.assert_protected();
        }
        f.finish().unwrap();
        f.finish().unwrap();
        f.ledger(|db| {
            assert_eq!(
                db.query_row("SELECT COUNT(*) FROM native_releases", [], |r| r
                    .get::<_, i64>(0))
                    .unwrap(),
                1
            );
            assert_eq!(
                db.query_row("SELECT active FROM restores WHERE id='release'", [], |r| {
                    r.get::<_, i64>(0)
                })
                .unwrap(),
                0
            );
            assert_eq!(epoch(db).unwrap(), 1);
        });
    }
}
