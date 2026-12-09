use super::*;
use crate::{host_authority::Policies, host_queue_runtime::PreparedTurn, types::PermissionMode};

struct Executing(Writing);
impl Executing {
    fn new(scopes: &str) -> Self {
        let s = Writing::new(scopes);
        crate::host_queue::schema(&s.sandbox.tools.store).unwrap();
        crate::checkpoints::schema(&s.sandbox.tools.store).unwrap();
        let fixture: Value = serde_json::from_str(include_str!(
            "../../../../../../../packages/protocol/fixtures/single-turn-preparation-v1.json"
        ))
        .unwrap();
        {
            let mut saved = s.sandbox.snapshot.lock().unwrap();
            saved["agents"] = fixture["samples"][0]["input"]["configuration"]["agents"].clone();
            saved["sessions"][0]["mode"] = json!("single");
            saved["sessions"][0]["agentId"] = json!("codex");
            saved["sessions"][0]["profileId"] = json!("");
            saved["sessions"][0]["permissionMode"] = json!("full");
            saved["sessions"][0]["nativeIds"] = json!({});
            saved["sessions"][0]["messages"][0]["blocks"] =
                json!([{"id":"saved-text","type":"text","text":"保存的回答"}]);
            crate::host_snapshot::save(&s.file, &s.sandbox.tools.store, &mut saved.clone()).unwrap();
        }
        Self(s)
    }
    fn store(&self) -> &HostStore {
        &self.0.sandbox.tools.store
    }
    fn args(&self, id: &str) -> Value {
        json!({"requestId":id,"threadId":"sa","text":"修复界面并验证"})
    }
    fn submit(&self, args: Value) -> Result<writes::Scheduled, String> {
        let _lock = self.0.sandbox.snapshot.lock().unwrap();
        writes::submit(self.store(), &self.0.file, &self.0.sandbox.context, args)
    }
    fn stop(&self, result: &Value, id: &str) -> Result<writes::Scheduled, String> {
        let _lock = self.0.sandbox.snapshot.lock().unwrap();
        writes::stop(
            self.store(),
            &self.0.file,
            &self.0.sandbox.context,
            json!({"requestId":id,"threadId":"sa","commandId":result["commandId"]}),
        )
    }
    fn prepared(&self, result: &Value) -> PreparedTurn {
        let raw: String = self
            .store()
            .connection()
            .unwrap()
            .query_row(
                "SELECT document FROM host_queue_jobs WHERE message_id=?1",
                [result["messageId"].as_str().unwrap()],
                |r| r.get(0),
            )
            .unwrap();
        serde_json::from_str(&raw).unwrap()
    }
    fn running(&self, result: &Value) {
        let db = self.store().connection().unwrap();
        db.execute(
            "UPDATE host_queue SET status='running' WHERE message_id=?1",
            [result["messageId"].as_str().unwrap()],
        )
        .unwrap();
        db.execute(
            "UPDATE host_queue_jobs SET run_id=?2,state='running' WHERE message_id=?1",
            params![result["messageId"].as_str(), result["commandId"].as_str()],
        )
        .unwrap();
    }
    fn check(&self, result: &Value) -> Result<(), String> {
        let snapshot = crate::host_snapshot::load(&self.0.file, self.store())?;
        Policies::new(vec![crate::control_mcp::authority_policy()])?.check(
            &self.store().connection()?,
            &snapshot,
            &self.prepared(result).request,
        )
    }
    fn change(&self, f: impl FnOnce(&mut Value)) {
        let mut saved = self.0.sandbox.snapshot.lock().unwrap();
        f(&mut saved);
        crate::host_snapshot::save(&self.0.file, self.store(), &mut saved.clone()).unwrap();
    }
}

#[test]
fn execute_uses_saved_configuration_ask_ceiling_and_idempotent_queue_receipt() {
    let s = Executing::new("lumo:execute lumo:read");
    let one = s.submit(s.args("one")).unwrap();
    assert_eq!(one.value["status"], "queued");
    assert!(!one.events.is_empty());
    let prepared = s.prepared(&one.value);
    assert_eq!(prepared.request.permission_mode, PermissionMode::Ask);
    assert_eq!(prepared.request.agent.command, "codex");
    assert!(prepared.request.prompt.contains("修复界面并验证"));
    assert!(prepared.request.prompt.contains("保存的回答"));
    assert_eq!(
        prepared.request.cwd,
        s.0.sandbox.context.grant.projects[0].root
    );
    assert!(prepared.request.goal.is_none());
    let retry = s.submit(s.args("one")).unwrap();
    assert_eq!(retry.value, one.value);
    assert!(retry.events.is_empty());
    assert!(!one.value.to_string().contains("SECRET"));
    assert_eq!(
        auth::audit(s.store())
            .unwrap()
            .iter()
            .filter(|a| a.action == "task.queued")
            .count(),
        1
    );
    assert!(s.check(&one.value).is_err(), "pending is not dispatchable");
    s.running(&one.value);
    s.check(&one.value).unwrap();
    let head = s.store().head().unwrap();
    let mut bad = s.args("one");
    bad["text"] = json!("不同内容");
    assert!(s.submit(bad).err().unwrap().contains("不同内容"));
    assert!(
        s.0.create(s.0.args("one")).is_err(),
        "request IDs are shared across tools"
    );
    assert_eq!(s.store().head().unwrap(), head);
}

#[test]
fn admission_rejects_untrusted_launch_fields_scope_and_nonordinary_sessions() {
    let read = Executing::new("lumo:read");
    assert!(read.submit(read.args("no-scope")).is_err());
    let s = Executing::new("lumo:execute");
    for (key, value) in [
        ("cwd", json!("/")),
        ("env", json!({})),
        ("permissionMode", json!("full")),
        ("agentId", json!("claude")),
        ("text", json!(" ")),
        ("threadId", json!("sb")),
    ] {
        let mut bad = s.args("bad");
        bad[key] = value;
        assert!(s.submit(bad).is_err(), "{key}");
    }
    for (key, value) in [
        ("mode", json!("team")),
        ("execution", json!({"kind":"goal","status":"active"})),
        ("archivedAt", json!(42)),
    ] {
        s.change(|saved| saved["sessions"][0][key] = value);
        assert!(s.submit(s.args("bad-owner")).is_err());
        s.change(|saved| {
            saved["sessions"][0]["mode"] = json!("single");
            saved["sessions"][0]
                .as_object_mut()
                .unwrap()
                .remove("execution");
            saved["sessions"][0]
                .as_object_mut()
                .unwrap()
                .remove("archivedAt");
        });
    }
    assert_eq!(s.store().head().unwrap(), 0);
}

#[test]
fn durable_grant_outlives_access_but_never_revocation_scope_reduction_or_disabled_client() {
    for cause in [
        "access-expired",
        "revoked",
        "disabled",
        "scope-reduced",
        "family-expired",
    ] {
        let s = Executing::new("lumo:execute lumo:read");
        let one = s.submit(s.args("one")).unwrap().value;
        s.running(&one);
        let db = s.store().connection().unwrap();
        match cause {
            "access-expired" => {
                db.execute(
                    "UPDATE control_oauth_tokens SET expires_at=0 WHERE kind='access'",
                    [],
                )
                .unwrap();
            }
            "revoked" => auth::revoke(s.store(), &s.0.sandbox.context.grant.id).unwrap(),
            "disabled" => {
                auth::revoke_client(s.store(), &s.0.sandbox.context.grant.client_id).unwrap()
            }
            "scope-reduced" => {
                auth::refresh(
                    s.store(),
                    &s.0.sandbox.refresh_token,
                    &s.0.sandbox.context.grant.client_id,
                    RESOURCE,
                    Some("lumo:read"),
                )
                .unwrap();
            }
            "family-expired" => {
                db.execute(
                    "UPDATE control_oauth_grants SET document=json_set(document,'$.expiresAt',0)",
                    [],
                )
                .unwrap();
            }
            _ => unreachable!(),
        }
        assert_eq!(s.check(&one).is_ok(), cause == "access-expired", "{cause}");
        assert!(s.submit(s.args("new")).is_err(), "{cause}");
    }
}

#[test]
fn configuration_and_project_changes_before_dispatch_are_rejected() {
    for field in ["nativeModel", "agentId", "permission", "project", "removed"] {
        let s = Executing::new("lumo:execute");
        let one = s.submit(s.args("one")).unwrap().value;
        s.running(&one);
        s.change(|saved| match field {
            "nativeModel" => saved["sessions"][0]["nativeModel"] = json!("changed"),
            "agentId" => saved["sessions"][0]["agentId"] = json!("claude"),
            "permission" => saved["agents"][0]["env"] = json!({"CHANGED":"yes"}),
            "project" => saved["workspaces"][0]["path"] = saved["workspaces"][1]["path"].clone(),
            "removed" => saved["sessions"]
                .as_array_mut()
                .unwrap()
                .retain(|v| v["id"] != "sa"),
            _ => unreachable!(),
        });
        assert!(s.check(&one).is_err(), "{field}");
    }
}

#[test]
fn stop_keeps_queue_receipt_immutable_and_marks_running_tasks_without_global_pause() {
    for running in [false, true] {
        let s = Executing::new("lumo:execute");
        let one = s.submit(s.args("one")).unwrap().value;
        let two = s.submit(s.args("two")).unwrap().value;
        if running {
            s.running(&one);
        }
        let stopped = s.stop(&one, "stop").unwrap();
        assert_eq!(
            stopped.value["status"],
            if running {
                "cancel_requested"
            } else {
                "removed"
            }
        );
        let retry = s.stop(&one, "stop").unwrap();
        assert_eq!(retry.value, stopped.value);
        assert!(retry.events.is_empty());
        assert!(s.check(&one).err().unwrap().contains("取消"));
        let db = s.store().connection().unwrap();
        assert_eq!(
            db.query_row(
                "SELECT COUNT(*) FROM host_queue_sessions WHERE paused=1",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            0
        );
        assert_eq!(
            db.query_row(
                "SELECT status FROM host_queue WHERE message_id=?1",
                [two["messageId"].as_str().unwrap()],
                |r| r.get::<_, String>(0)
            )
            .unwrap(),
            "queued"
        );
        if running {
            assert_eq!(
                crate::host_authority::cancelled_runs(&db, "sa").unwrap(),
                vec![one["commandId"].as_str().unwrap()]
            );
        } else {
            let remove = format!("{}.remove", stopped.value["stopId"].as_str().unwrap());
            let receipt = s.store().get(&remove).unwrap().unwrap();
            assert_ne!(receipt.kind, "control.stop");
            let removed: crate::host_queue::QueueEntry =
                serde_json::from_value(receipt.result).unwrap();
            assert_eq!(removed.message_id, one["messageId"]);
            assert_eq!(removed.status, "removed");
        }
        assert_eq!(
            auth::audit(s.store())
                .unwrap()
                .iter()
                .filter(|a| a.action == "task.stop_requested")
                .count(),
            1
        );
    }
}

#[test]
fn queue_and_stop_audit_failures_roll_back_all_side_effects() {
    let s = Executing::new("lumo:execute");
    let db = s.store().connection().unwrap();
    db.execute_batch("CREATE TRIGGER fail_task_audit BEFORE INSERT ON control_oauth_audit WHEN NEW.action='task.queued' BEGIN SELECT RAISE(ABORT,'QA'); END;").unwrap();
    assert!(s.submit(s.args("one")).is_err());
    assert_eq!(s.store().head().unwrap(), 0);
    for table in [
        "host_queue",
        "host_queue_jobs",
        "host_task_authorities",
        "control_requests",
    ] {
        assert_eq!(
            db.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
    }
    db.execute_batch("DROP TRIGGER fail_task_audit").unwrap();
    let one = s.submit(s.args("one")).unwrap().value;
    let head = s.store().head().unwrap();
    db.execute_batch("CREATE TRIGGER fail_stop_audit BEFORE INSERT ON control_oauth_audit WHEN NEW.action='task.stop_requested' BEGIN SELECT RAISE(ABORT,'QA'); END;").unwrap();
    assert!(s.stop(&one, "stop").is_err());
    assert_eq!(s.store().head().unwrap(), head);
    assert_eq!(
        db.query_row(
            "SELECT status FROM host_queue WHERE message_id=?1",
            [one["messageId"].as_str().unwrap()],
            |r| r.get::<_, String>(0)
        )
        .unwrap(),
        "queued"
    );
    assert_eq!(
        db.query_row(
            "SELECT COUNT(*) FROM host_task_authorities WHERE cancelled_at IS NOT NULL",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
}

#[test]
fn final_dispatch_permit_is_durable_single_use_and_revocation_ordered() {
    for revoke_first in [false, true] {
        let s = Executing::new("lumo:execute");
        let result = s.submit(s.args("permit")).unwrap().value;
        s.running(&result);
        let request = s.prepared(&result).request;
        s.store()
            .claim(&request.run_id, "sa", "agent.run", &json!({}))
            .unwrap();
        let snapshot = crate::host_snapshot::load(&s.0.file, s.store()).unwrap();
        if revoke_first {
            auth::revoke(s.store(), &s.0.sandbox.context.grant.id).unwrap();
        }
        let mut db = s.store().connection().unwrap();
        let tx = db
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .unwrap();
        let policies = Policies::new(vec![crate::control_mcp::authority_policy()]).unwrap();
        assert_eq!(
            policies.authorize(&tx, &snapshot, &request).is_ok(),
            !revoke_first
        );
        tx.commit().unwrap();
        assert_eq!(
            db.query_row("SELECT COUNT(*) FROM host_task_dispatches", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            if revoke_first { 0 } else { 1 }
        );
        if !revoke_first {
            assert!(policies
                .authorize(&db, &snapshot, &request)
                .err()
                .unwrap()
                .contains("许可"));
            auth::revoke(s.store(), &s.0.sandbox.context.grant.id).unwrap();
            assert!(policies.authorize(&db, &snapshot, &request).is_err());
            // Revoking later doesn't erase the already committed dispatch.
            assert_eq!(
                db.query_row("SELECT COUNT(*) FROM host_task_dispatches", [], |r| r
                    .get::<_, i64>(0))
                    .unwrap(),
                1
            );
        }
    }
}

#[test]
fn changed_or_unknown_origin_and_another_grant_cannot_take_over_a_task() {
    let s = Executing::new("lumo:execute");
    let result = s.submit(s.args("owned")).unwrap().value;
    s.running(&result);
    let db = s.store().connection().unwrap();
    db.execute(
        "UPDATE host_task_authorities SET document=json_set(document,'$.family','another-family')",
        [],
    )
    .unwrap();
    assert!(s.check(&result).is_err());
    assert!(s
        .stop(&result, "forbidden-stop")
        .err()
        .unwrap()
        .contains("本授权"));
    assert!(crate::host_authority::cancelled_runs(&db, "sa")
        .unwrap()
        .is_empty());
    db.execute("UPDATE host_task_authorities SET kind='unknown-policy'", [])
        .unwrap();
    assert!(s.check(&result).err().unwrap().contains("策略不可用"));
}

#[test]
fn queue_task_query_and_deleted_thread_retries_never_requeue_or_resurrect() {
    let s = Executing::new("lumo:execute lumo:read");
    let first = s.submit(s.args("one")).unwrap().value;
    let task =
        s.0.sandbox
            .call(
                "lumo_task",
                json!({"threadId":"sa","commandId":first["commandId"]}),
            )
            .unwrap();
    assert_eq!(task["status"], "queued");
    assert!(!task.to_string().contains("修复界面"));
    let head = s.store().head().unwrap();
    s.change(|saved| {
        saved["sessions"]
            .as_array_mut()
            .unwrap()
            .retain(|v| v["id"] != "sa")
    });
    let retry = s.submit(s.args("one")).unwrap();
    assert_eq!(retry.value["threadExists"], false);
    assert!(retry.events.is_empty());
    assert_eq!(s.store().head().unwrap(), head);
    assert!(s.submit(s.args("new")).is_err());
}
