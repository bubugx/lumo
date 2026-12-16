//! Small durable projection of the latest saved role lifecycle. Dispatch reads
//! this table, never the potentially large workspace transcript.
use super::*;

pub fn schema(store: &HostStore) -> Result<(), String> {
    store.connection()?.execute_batch("CREATE TABLE IF NOT EXISTS host_role_policy(id TEXT PRIMARY KEY,name TEXT NOT NULL,automatic_paused INTEGER NOT NULL,archived INTEGER NOT NULL); CREATE TABLE IF NOT EXISTS host_role_policy_meta(id INTEGER PRIMARY KEY CHECK(id=1),initialized INTEGER NOT NULL); CREATE TABLE IF NOT EXISTS host_role_policy_projection(id INTEGER PRIMARY KEY CHECK(id=1),fingerprint TEXT NOT NULL);").map_err(database)
}

pub fn publish(store: &HostStore, snapshot: &Value) -> Result<(), String> {
    let Some(roles) = snapshot["roles"].as_array() else {
        return Ok(());
    };
    schema(store)?;
    let mut db = store.connection()?;
    let projection = fingerprint(&json!(roles
        .iter()
        .map(|role| json!([
            role["id"],
            role["name"],
            role["automaticPaused"] == true,
            role["archivedAt"].is_number()
        ]))
        .collect::<Vec<_>>()));
    let previous: Option<String> = db
        .query_row(
            "SELECT fingerprint FROM host_role_policy_projection WHERE id=1",
            [],
            |row| row.get(0),
        )
        .optional()
        .map_err(database)?;
    if previous.as_deref() == Some(projection.as_str()) {
        return Ok(());
    }
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate).map_err(database)?;
    // Another publisher may have committed this same configuration while we waited.
    let current: Option<String> = tx.query_row("SELECT fingerprint FROM host_role_policy_projection WHERE id=1", [], |r| r.get(0)).optional().map_err(database)?;
    if current.as_deref() == Some(projection.as_str()) { return Ok(()); }
    tx.execute("DELETE FROM host_role_policy", [])
        .map_err(database)?;
    for role in roles {
        let Some(id) = role["id"].as_str().filter(|id| !id.is_empty()) else {
            continue;
        };
        tx.execute("INSERT OR REPLACE INTO host_role_policy(id,name,automatic_paused,archived) VALUES(?1,?2,?3,?4)",params![id,role["name"].as_str().unwrap_or(id),role["automaticPaused"]==true,role["archivedAt"].is_number()]).map_err(database)?;
    }
    tx.execute("INSERT INTO host_role_policy_meta(id,initialized) VALUES(1,1) ON CONFLICT(id) DO UPDATE SET initialized=1",[]).map_err(database)?;
    tx.execute("INSERT INTO host_role_policy_projection(id,fingerprint) VALUES(1,?1) ON CONFLICT(id) DO UPDATE SET fingerprint=excluded.fingerprint",[projection]).map_err(database)?;
    tx.commit().map_err(database)
}

pub fn blocked(
    db: &rusqlite::Connection,
    spec: &Spec,
    role_id: &str,
) -> Result<Option<String>, String> {
    if spec.scoped_role_ids.iter().any(|id| id == role_id) {
        return Ok(None);
    }
    let initialized: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM host_role_policy_meta WHERE id=1 AND initialized=1)",
            [],
            |row| row.get(0),
        )
        .map_err(database)?;
    if !initialized {
        return Ok(None);
    }
    let policy: Option<(String, bool, bool)> = db
        .query_row(
            "SELECT name,automatic_paused,archived FROM host_role_policy WHERE id=?1",
            [role_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()
        .map_err(database)?;
    Ok(match policy {
        None => Some("负责角色已从目录移除，请恢复角色或明确重新安排；已运行的任务不会中断".into()),
        Some((name, _, true)) => Some(format!(
            "角色 {name} 已归档，不能开始新的执行；请恢复角色后继续"
        )),
        Some((name, true, false)) if !spec.explicit_role_ids.iter().any(|id| id == role_id) => {
            Some(format!(
                "角色 {name} 已暂停自动调用；请恢复自动调用，或在新任务中明确 @ 指派"
            ))
        }
        _ => None,
    })
}

/// Recheck immediately before CLI admission as role settings can change while
/// a workcopy is being prepared. Keep only this unstarted task pending.
pub fn check_launch(
    store: &HostStore,
    id: &str,
    run: &str,
) -> Result<(bool, Vec<StoredEvent>), String> {
    let mut db = store.connection()?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(database)?;
    let mut value = read(&tx, id)?;
    let Some(index) = value.active.iter().position(|a| a.run_id == run) else {
        return Ok((false, vec![]));
    };
    let task_id = value.active[index].task_id.clone();
    let task = value
        .spec
        .team
        .tasks
        .iter()
        .find(|t| t.id == task_id)
        .ok_or("执行任务不存在")?;
    let role_id = task.role_id.clone();
    let Some(reason) = blocked(&tx, &value.spec, &task.role_id)? else {
        return Ok((true, vec![]));
    };
    let attempt = value.active.remove(index);
    if let Some(task) = value.spec.team.tasks.iter_mut().find(|t| t.id == task_id) {
        task.status = "pending".into();
        task.message_id = None;
    }
    if let Some(target) = value
        .collaboration
        .as_mut()
        .and_then(|c| c.attempts.iter_mut().find(|a| a.attempt_id == run))
    {
        target.state = "not-started".into();
        target.result_status = Some("role-unavailable".into());
        target.finished_at = Some(now());
    }
    value.spec.team.detail = Some(reason);
    value
        .role_waiting
        .insert(role_id, value.spec.team.detail.clone().unwrap());
    if value.active.is_empty() {
        let completed = value
            .spec
            .team
            .tasks
            .iter()
            .filter(|t| t.status == "completed")
            .map(|t| t.id.as_str())
            .collect::<HashSet<_>>();
        let mut other_ready = false;
        for task in value.spec.team.tasks.iter().filter(|t| {
            t.status == "pending"
                && t.depends_on
                    .iter()
                    .all(|id| completed.contains(id.as_str()))
        }) {
            if blocked(&tx, &value.spec, &task.role_id)?.is_none() {
                other_ready = true;
                break;
            }
        }
        if !other_ready {
            value.spec.team.status = "waiting".into();
        }
    }
    sync_execution(&mut value);
    let events = save(
        &tx,
        &mut value,
        Some((
            "team.finished",
            json!({"runId":run,"messageId":attempt.message_id,"status":"cancelled","notStarted":true,"reason":"role-policy"}),
        )),
    )?;
    tx.commit().map_err(database)?;
    Ok((false, events))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::host_team::tests::{spec, task};
    struct Fixture {
        root: std::path::PathBuf,
        store: HostStore,
    }
    impl Fixture {
        fn new(mut specification: Spec) -> Self {
            let root =
                std::env::temp_dir().join(format!("lumo-role-policy-{}", uuid::Uuid::new_v4()));
            let store = HostStore::open(&root).unwrap();
            super::super::schema(&store).unwrap();
            specification.team.id = "team".into();
            submit(&store, specification).unwrap();
            Self { root, store }
        }
        fn publish(&self, paused: &[&str], archived: &[&str]) {
            publish(&self.store,&json!({"roles":(0..4).map(|i|{let id=format!("role{i}");json!({"id":id,"name":id,"automaticPaused":paused.contains(&id.as_str()),"archivedAt":if archived.contains(&id.as_str()){json!(1)}else{Value::Null}})}).collect::<Vec<_>>()})).unwrap();
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }
    #[test]
    fn latest_pause_blocks_only_future_automatic_work_and_other_ready_members_continue() {
        let mut spec = spec();
        spec.team.tasks = vec![
            task("a", "role1", "read", &[], &[]),
            task("b", "role2", "read", &[], &[]),
        ];
        let f = Fixture::new(spec);
        f.publish(&["role1"], &[]);
        let b = dispatch(&f.store, "team").unwrap().unwrap();
        assert_eq!(b.attempt.task_id, "b");
        assert_eq!(get(&f.store, "team").unwrap().spec.team.status, "active");
        finish(
            &f.store,
            "team",
            &b.attempt.run_id,
            TurnResult {
                status: "succeeded".into(),
                text: "<lumo-team>{\"state\":\"continue\",\"tasks\":[]}</lumo-team>".into(),
                thread: None,
                goal: None,
            },
        )
        .unwrap();
        let blocked = dispatch(&f.store, "team").unwrap().unwrap();
        assert!(blocked.attempt.run_id.is_empty());
        let waiting = get(&f.store, "team").unwrap();
        assert_eq!(waiting.spec.team.status, "waiting");
        assert_eq!(waiting.spec.team.tasks[0].status, "pending");
        assert!(waiting.spec.team.detail.unwrap().contains("暂停自动调用"));
        f.publish(&[], &[]);
        control(&f.store, "resume-role", "team", "session", "resume", None).unwrap();
        assert_eq!(
            dispatch(&f.store, "team").unwrap().unwrap().attempt.task_id,
            "a"
        );
    }
    #[test]
    fn settings_changes_preserve_running_attempts_and_preparation_race_only_releases_unstarted_attempt(
    ) {
        let mut spec = spec();
        spec.team.tasks = vec![
            task("a", "role1", "read", &[], &[]),
            task("b", "role2", "read", &[], &[]),
        ];
        let f = Fixture::new(spec);
        f.publish(&[], &[]);
        let a = dispatch(&f.store, "team").unwrap().unwrap();
        let b = dispatch(&f.store, "team").unwrap().unwrap();
        f.publish(&[], &["role1"]);
        let (allowed, _) = check_launch(&f.store, "team", &a.attempt.run_id).unwrap();
        assert!(!allowed);
        let value = get(&f.store, "team").unwrap();
        assert_eq!(value.spec.team.status, "active");
        assert!(value
            .active
            .iter()
            .any(|attempt| attempt.run_id == b.attempt.run_id));
        assert_eq!(value.spec.team.tasks[0].status, "pending");
        // Publishing another lifecycle change never sends stop to the already
        // admitted b. This test's explicit check is for admission only.
        f.publish(&["role2"], &["role1"]);
        assert!(get(&f.store, "team")
            .unwrap()
            .active
            .iter()
            .any(|attempt| attempt.run_id == b.attempt.run_id));
    }
    #[test]
    fn explicit_pause_exception_never_overrides_archive_and_scoped_workers_have_a_narrow_exemption()
    {
        let mut specification = spec();
        specification.explicit_role_ids = vec!["role1".into()];
        specification.team.tasks = vec![task("a", "role1", "read", &[], &[])];
        let f = Fixture::new(specification.clone());
        f.publish(&["role1"], &[]);
        assert!(
            dispatch(&f.store, "team")
                .unwrap()
                .unwrap()
                .attempt
                .run_id
                .len()
                > 0
        );
        let f = Fixture::new(specification);
        f.publish(&["role1"], &["role1"]);
        assert!(dispatch(&f.store, "team")
            .unwrap()
            .unwrap()
            .attempt
            .run_id
            .is_empty());
        let mut scoped = spec();
        scoped.members.truncate(1);
        scoped.members[0].id = "device-worker:device-task".into();
        scoped.members[0].message["roleId"] = json!(scoped.members[0].id);
        scoped.team.coordinator_id = scoped.members[0].id.clone();
        scoped.team.directed = true;
        scoped.scoped_role_ids = vec![scoped.members[0].id.clone()];
        scoped.team.tasks = vec![task(
            "remote",
            "device-worker:device-task",
            "read",
            &[],
            &[],
        )];
        let f = Fixture::new(scoped);
        publish(&f.store, &json!({"roles":[]})).unwrap();
        assert!(!dispatch(&f.store, "team")
            .unwrap()
            .unwrap()
            .attempt
            .run_id
            .is_empty());
    }
    #[test]
    fn legacy_uninitialized_policy_remains_compatible_but_initialized_deleted_roles_do_not_run() {
        let mut specification = spec();
        specification.team.tasks = vec![task("a", "role1", "read", &[], &[])];
        let f = Fixture::new(specification.clone());
        assert!(!dispatch(&f.store, "team")
            .unwrap()
            .unwrap()
            .attempt
            .run_id
            .is_empty());
        let f = Fixture::new(specification);
        publish(&f.store, &json!({"roles":[]})).unwrap();
        assert!(dispatch(&f.store, "team")
            .unwrap()
            .unwrap()
            .attempt
            .run_id
            .is_empty());
    }

    #[test]
    fn a_new_user_mention_allows_the_paused_role_only_for_that_guidance_generation() {
        let mut specification = spec();
        specification.team.tasks = vec![task("a", "role1", "read", &[], &[])];
        let f = Fixture::new(specification);
        f.publish(&["role1"], &[]);
        assert!(dispatch(&f.store, "team")
            .unwrap()
            .unwrap()
            .attempt
            .run_id
            .is_empty());
        let message = json!({"id":"explicit-user-guidance","role":"user","mentionIds":["role1"],"blocks":[{"id":"text","type":"text","text":"请你继续处理这个明确任务"}]});
        let (value, _) = control(
            &f.store,
            "explicit-mention",
            "team",
            "session",
            "guide",
            Some(message),
        )
        .unwrap();
        assert_eq!(value.spec.explicit_role_ids, vec!["role1".to_owned()]);
        let assigned = dispatch(&f.store, "team").unwrap().unwrap();
        assert!(!assigned.attempt.run_id.is_empty());
        assert_eq!(assigned.request.agent.id, "codex");
        control(
            &f.store,
            "pause-explicit-generation",
            "team",
            "session",
            "pause",
            None,
        )
        .unwrap();
        finish(
            &f.store,
            "team",
            &assigned.attempt.run_id,
            TurnResult {
                status: "cancelled".into(),
                text: String::new(),
                thread: None,
                goal: None,
            },
        )
        .unwrap();
        let message = json!({"id":"new-general-objective","role":"user","blocks":[{"id":"text","type":"text","text":"接下来重新安排整体目标"}]});
        let (value, _) = control(
            &f.store,
            "new-general-generation",
            "team",
            "session",
            "guide",
            Some(message),
        )
        .unwrap();
        assert!(value.spec.explicit_role_ids.is_empty());
    }
}

#[cfg(test)]
mod contention_tests {
    use super::*;
    #[test]
    fn unchanged_policy_reads_do_not_wait_for_an_unrelated_writer() {
        let root = std::env::temp_dir().join(format!("lumo-policy-lock-{}", uuid::Uuid::new_v4()));
        let store = HostStore::open(&root).unwrap();
        let snapshot = json!({"roles":[]});
        publish(&store, &snapshot).unwrap();
        let mut writer = store.connection().unwrap();
        let tx = writer.transaction_with_behavior(TransactionBehavior::Immediate).unwrap();
        let started = std::time::Instant::now();
        publish(&store, &snapshot).unwrap();
        assert!(started.elapsed() < std::time::Duration::from_secs(1));
        drop(tx); drop(writer); drop(store);
        std::fs::remove_dir_all(root).unwrap();
    }
}
