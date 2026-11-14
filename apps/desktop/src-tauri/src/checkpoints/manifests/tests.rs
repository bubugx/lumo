use super::*;
use crate::checkpoints::tests::Repo;
use rusqlite::OptionalExtension;
use serde_json::json;

fn raw(r: &Repo, c: &Checkpoint) -> String {
    r.store
        .connection()
        .unwrap()
        .query_row(
            "SELECT manifest FROM task_checkpoints WHERE id=?1",
            [&c.id],
            |r| r.get(0),
        )
        .unwrap()
}
fn inline(r: &Repo, c: &Checkpoint) -> String {
    assert_eq!(c.state, "captured", "{:?}", c.reason);
    let bytes = r.git(&[
        "cat-file",
        "blob",
        &format!("{}:manifest.json", c.commit.as_deref().unwrap()),
    ]);
    let raw = String::from_utf8(bytes).unwrap();
    r.store
        .connection()
        .unwrap()
        .execute(
            "UPDATE task_checkpoints SET manifest=?2 WHERE id=?1",
            params![c.id, raw],
        )
        .unwrap();
    raw
}
fn count(r: &Repo) -> usize {
    r.store.connection().unwrap().query_row("SELECT COUNT(*) FROM task_checkpoints WHERE json_extract(manifest,'$.storage')='git-manifest-v1'",[],|r|r.get::<_,i64>(0)).unwrap() as usize
}

#[test]
fn repeated_states_share_git_manifest_without_copying_large_file_lists_to_sqlite() {
    let r = Repo::new();
    r.baseline();
    for n in 0..120 {
        r.write(
            &format!("source/components/component-{n:03}.tsx"),
            b"export default 1;\n",
        );
    }
    let mut oids = std::collections::BTreeSet::new();
    let mut total = 0;
    let mut original = 0;
    let index = fs::read(r.project.join(".git/index")).unwrap();
    let head = r.git(&["rev-parse", "HEAD"]);
    for n in 0..4 {
        let c = r.capture(&format!("repeat-{n}"), "before");
        assert_eq!(c.state, "captured", "{:?}", c.reason);
        let saved = raw(&r, &c);
        let value: serde_json::Value = serde_json::from_str(&saved).unwrap();
        assert_eq!(value["storage"], STORAGE);
        assert!(value.get("index").is_none() && value.get("entries").is_none());
        oids.insert(value["oid"].as_str().unwrap().to_string());
        let loaded = manifest(&r.store, &c.id, "session").unwrap();
        assert_eq!(loaded.entries.len(), 122);
        assert_eq!(
            serde_json::to_vec(&loaded).unwrap(),
            r.git(&[
                "cat-file",
                "blob",
                &format!("{}:manifest.json", c.commit.unwrap())
            ])
        );
        total += saved.len();
        original += serde_json::to_vec(&loaded).unwrap().len();
    }
    assert_eq!(oids.len(), 1);
    assert!(total * 10 < original, "compact={total} inline={original}");
    assert_eq!(fs::read(r.project.join(".git/index")).unwrap(), index);
    assert_eq!(r.git(&["rev-parse", "HEAD"]), head);
    eprintln!(
        "manifest storage: inline={original} compact={total} shared_blobs={}",
        oids.len()
    );
}

#[test]
fn inline_reads_do_not_migrate_and_verified_background_migration_preserves_raw_index() {
    let r = Repo::new();
    r.baseline();
    r.write("a.txt", b"staged\n");
    r.git(&["add", "a.txt"]);
    r.write("a.txt", b"unstaged\r\n");
    let c = r.capture("legacy", "before");
    let legacy = inline(&r, &c);
    let loaded = manifest(&r.store, &c.id, "session").unwrap();
    assert_eq!(serde_json::to_string(&loaded).unwrap(), legacy);
    assert_eq!(raw(&r, &c), legacy);
    let reopened = HostStore::open(&r.dir.join("host")).unwrap();
    assert_eq!(compact(&reopened).unwrap(), 1);
    assert_eq!(
        serde_json::to_string(&manifest(&reopened, &c.id, "session").unwrap()).unwrap(),
        legacy
    );
    assert_eq!(compact(&reopened).unwrap(), 0);
    let index = base64::Engine::decode(
        &base64::engine::general_purpose::STANDARD,
        loaded.index.unwrap(),
    )
    .unwrap();
    assert_eq!(index, fs::read(r.project.join(".git/index")).unwrap());
}

#[test]
fn corrupt_inline_manifest_missing_objects_and_changed_repository_are_not_migrated() {
    for problem in [
        "wrong-content",
        "missing-object",
        "changed-root",
        "invalid-json",
    ] {
        let r = Repo::new();
        r.baseline();
        let c = r.capture("legacy", "before");
        let original = inline(&r, &c);
        match problem {
            "wrong-content" => {
                let mut m: serde_json::Value = serde_json::from_str(&original).unwrap();
                m["entries"][0]["oid"] = json!("0".repeat(40));
                r.store
                    .connection()
                    .unwrap()
                    .execute("UPDATE task_checkpoints SET manifest=?1", [m.to_string()])
                    .unwrap();
            }
            "missing-object" => {
                let mut m: serde_json::Value =
                    serde_json::from_str(&serde_json::to_string(&c).unwrap()).unwrap();
                m["commit"] = json!("0".repeat(40));
                r.store
                    .connection()
                    .unwrap()
                    .execute("UPDATE task_checkpoints SET document=?1", [m.to_string()])
                    .unwrap();
            }
            "changed-root" => {
                fs::rename(&r.project, r.dir.join("offline")).unwrap();
                fs::create_dir(&r.project).unwrap();
                r.git(&["init"]);
            }
            "invalid-json" => {
                r.store
                    .connection()
                    .unwrap()
                    .execute("UPDATE task_checkpoints SET manifest='{bad'", [])
                    .unwrap();
            }
            _ => unreachable!(),
        }
        let before = raw(&r, &c);
        assert_eq!(compact(&r.store).unwrap(), 0, "{problem}");
        assert_eq!(raw(&r, &c), before, "{problem}");
    }
}

#[test]
fn compact_read_rejects_wrong_owner_commit_blob_digest_format_and_external_path() {
    for field in [
        "owner", "commit", "oid", "digest", "format", "root", "gitDir", "storage",
    ] {
        let r = Repo::new();
        r.baseline();
        let c = r.capture("capture", "before");
        if field == "owner" {
            assert!(manifest(&r.store, &c.id, "other").is_err());
            continue;
        }
        let mut saved: serde_json::Value = serde_json::from_str(&raw(&r, &c)).unwrap();
        saved[field] = json!(match field {
            "commit" | "oid" => "0".repeat(40),
            "digest" => "0".repeat(64),
            "format" => "unknown".into(),
            "storage" => "future-v2".into(),
            _ => "/nonexistent".into(),
        });
        r.store
            .connection()
            .unwrap()
            .execute(
                "UPDATE task_checkpoints SET manifest=?1",
                [saved.to_string()],
            )
            .unwrap();
        assert!(manifest(&r.store, &c.id, "session").is_err(), "{field}");
    }
}

#[test]
fn scan_cursor_passes_offline_records_and_resumes_after_reopen() {
    let r = Repo::new();
    r.baseline();
    for n in 0..BATCH + 1 {
        let c = r.capture(&format!("legacy-{n}"), "before");
        inline(&r, &c);
    }
    let db = r.store.connection().unwrap();
    // The first batch is permanently offline. It must not starve valid rows.
    db.execute(
        "UPDATE task_checkpoints SET document=json_set(document,'$.commit',?1) WHERE rowid<=?2",
        params!["0".repeat(40), BATCH as i64],
    )
    .unwrap();
    assert_eq!(compact(&r.store).unwrap(), 0);
    let reopened = HostStore::open(&r.dir.join("host")).unwrap();
    assert_eq!(compact(&reopened).unwrap(), 1);
    assert_eq!(count(&r), 1);
    assert_eq!(compact(&reopened).unwrap(), 0); // rewind to revisit offline rows
    assert_eq!(compact(&reopened).unwrap(), 0);
}

#[test]
#[ignore = "subprocess helper run by migration crash regression"]
fn migration_child() {
    let root = std::path::PathBuf::from(std::env::var_os("LUMO_QA_MANIFEST_ROOT").unwrap());
    let store = HostStore::open(&root.join("host")).unwrap();
    assert_eq!(compact(&store).unwrap(), BATCH);
    std::process::exit(79);
}

#[test]
fn background_migration_survives_process_exit_without_losing_remaining_inline_records() {
    let r = Repo::new();
    r.baseline();
    let mut saved = vec![];
    for n in 0..BATCH + 1 {
        let c = r.capture(&format!("old-{n}"), "before");
        let body = inline(&r, &c);
        saved.push((c, body));
    }
    let status = std::process::Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "checkpoints::manifests::tests::migration_child",
            "--ignored",
            "--nocapture",
        ])
        .env("LUMO_QA_MANIFEST_ROOT", &r.dir)
        .status()
        .unwrap();
    assert_eq!(status.code(), Some(79));
    assert_eq!(count(&r), BATCH);
    let reopened = HostStore::open(&r.dir.join("host")).unwrap();
    assert_eq!(compact(&reopened).unwrap(), 1);
    for (c, body) in saved {
        assert_eq!(
            serde_json::to_string(&manifest(&reopened, &c.id, "session").unwrap()).unwrap(),
            body
        );
    }
    assert_eq!(count(&r), BATCH + 1);
    assert!(reopened
        .connection()
        .unwrap()
        .query_row("PRAGMA integrity_check", [], |r| r.get::<_, String>(0))
        .optional()
        .unwrap()
        .is_some_and(|v| v == "ok"));
}
