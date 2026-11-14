use super::*;
use crate::checkpoints::restore::tests::{fixture, fork, reserve_fixture};

pub(super) fn prepared() -> (crate::checkpoints::tests::Repo, RunRequest) {
    let (repo, fingerprint) = fixture();
    begin(&repo.store, "continue", "session", "restore", &fingerprint).unwrap();
    provider_ready(&repo.store, "continue", fork()).unwrap();
    reserve_fixture(&repo.store, "continue");
    let (mut request, _) = context::load(&repo.store, "restore", "session").unwrap();
    request.run_id = "next-run".into();
    request.session_id = "branch-continue".into();
    request.resume_id = Some("verified-fork".into());
    request.prompt = "new request".into();
    (repo, request)
}

// This simulates the eventual coordinator's commit. It does not expose any
// production API that can publish a session without restoring its files.
pub(super) fn published(store: &HostStore) {
    mutate(store, "continue", |intent| {
        intent.phase = Phase::Published;
        Ok(())
    })
    .unwrap();
}

#[test]
fn legacy_published_fork_without_goal_proof_cannot_resume_or_seed() {
    let (repo, mut request) = prepared();
    published(&repo.store);
    crate::checkpoints::restore::tests::remove_goal_proof(&repo.store, "continue");
    let reopened = HostStore::open(repo.store.identity().parent().unwrap()).unwrap();
    assert!(validate_launch(&reopened, &request, None)
        .unwrap_err()
        .contains("继承目标"));
    assert!(input_guard(&reopened, &request)
        .err()
        .unwrap()
        .contains("继承目标"));
    request.resume_id = None;
    validate_launch(&reopened, &request, None).unwrap();
    assert!(input_guard(&reopened, &request).unwrap().is_none());
}

#[test]
fn unpublished_draft_cannot_launch_even_with_a_fresh_native_context() {
    let (repo, mut request) = prepared();
    assert!(validate_launch(&repo.store, &request, None)
        .unwrap_err()
        .contains("尚未完成"));
    request.resume_id = None;
    assert!(validate_launch(&repo.store, &request, None).is_err());
    request.session_id = "ordinary-session".into();
    validate_launch(&repo.store, &request, None).unwrap();
}

#[test]
fn verified_fork_requires_actual_original_configuration_after_store_reopen() {
    let (repo, request) = prepared();
    published(&repo.store);
    let reopened = HostStore::open(repo.store.identity().parent().unwrap()).unwrap();
    validate_launch(&reopened, &request, None).unwrap();
    let mut changed = request.clone();
    changed
        .agent
        .env
        .insert("CODEX_TEST_ROUTING".into(), "changed".into());
    assert!(validate_launch(&reopened, &changed, None)
        .unwrap_err()
        .contains("实际配置已改变"));
    changed.resume_id = None;
    validate_launch(&reopened, &changed, None).unwrap();
    // The durable private journal, not a frontend provenance flag, authorizes
    // continuation even after the UI or the original agent process restarts.
    let db = reopened.connection().unwrap();
    let raw: String = db
        .query_row(
            "SELECT document FROM task_checkpoint_restores WHERE id='continue'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    let mut value: serde_json::Value = serde_json::from_str(&raw).unwrap();
    value["branch"]["session"]["agentId"] = json!("tampered");
    db.execute(
        "UPDATE task_checkpoint_restores SET document=?1 WHERE id='continue'",
        [value.to_string()],
    )
    .unwrap();
    assert!(validate_launch(&reopened, &request, None)
        .unwrap_err()
        .contains("完整性"));
}

#[test]
fn native_model_worktree_file_scope_and_account_cannot_silently_reuse_fork() {
    let (repo, request) = prepared();
    published(&repo.store);
    let mut changes = vec![];
    let mut changed = request.clone();
    changed.native_model = Some("another-model".into());
    changes.push(changed);
    let mut changed = request.clone();
    changed.cwd = repo.dir.to_string_lossy().into();
    changes.push(changed);
    let mut changed = request.clone();
    changed.project_file = Some(repo.project.join("a.txt").to_string_lossy().into());
    changes.push(changed);
    let mut changed = request.clone();
    changed.agent.instance_id = Some(uuid::Uuid::new_v4().to_string());
    changes.push(changed);
    for changed in changes {
        assert!(validate_launch(&repo.store, &changed, None).is_err());
    }
    assert_eq!(
        std::fs::read(repo.project.join("a.txt")).unwrap(),
        b"agent\n"
    );
}
