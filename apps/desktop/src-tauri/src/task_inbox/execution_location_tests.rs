use super::*;

#[test]
fn logical_project_expands_all_mounts_and_virtual_projects_keep_one_owner() {
    let (dir, store) = store();
    let file = launch_fixture(&dir);
    let web = dir.path().join("web");
    let api = dir.path().join("api");
    std::fs::create_dir_all(&web).unwrap();
    std::fs::create_dir_all(&api).unwrap();
    let home = crate::projects::managed_home(dir.path(), "project").unwrap();
    let mut snapshot = crate::host_snapshot::load(&file, &store).unwrap();
    snapshot["workspaces"] = json!([{"id":"project","name":"商城","revision":1,"path":web,"homePath":home,"roots":[
        {"id":"root-web","name":"web","path":web},{"id":"root-api","name":"api","path":api}
    ]}]);
    crate::storage::save(&file,&snapshot).unwrap();
    let mut proposal = ready_proposal("logical-mounts");
    proposal.draft.workspace_id = "project".into();
    let item = submit(&store,proposal,source()).unwrap();
    let (started,_) = dispatch::start(&store,&file,&item.id,item.revision,item.draft.clone(),|_|unreachable!()).unwrap();
    let active = crate::host_snapshot::load(&file,&store).unwrap();
    let session = active["sessions"].as_array().unwrap().iter().find(|s|s["id"].as_str() == started.session_id.as_deref()).unwrap();
    assert_eq!(session["workspaceId"],"project");
    assert_eq!(session["projectDirectories"].as_array().unwrap().len(),2);
    assert_eq!(session["directory"],json!(dunce::canonicalize(&web).unwrap()));
    assert_eq!(started.management.workspace.as_ref().unwrap().additional.len(),1);
    assert!(std::path::Path::new(&started.management.workspace.as_ref().unwrap().output_root).starts_with(&home));
    complete_queue(&store, &started);
    let mut review = get_on(&store.connection().unwrap(), &started.id).unwrap();
    workspace::checkpoint(&file, &mut review).unwrap();
    // Changing the definition must not rewrite the already published execution.
    let mut next = active.clone();
    next["workspaces"][0]["roots"] = json!([]);
    next["workspaces"][0]["path"] = json!(home);
    next["workspaces"][0]["revision"] = json!(2);
    crate::storage::save(&file,&next).unwrap();
    let mut change = action(&review, "mounted-rework", "rework");
    change.note = Some("在原来的两个目录中继续验证".into());
    let (reworked, _) = dispatch::rework(&store, &file, &change).unwrap();
    assert_eq!(reworked.management.workspace.as_ref().unwrap().path, started.management.workspace.as_ref().unwrap().path);
    let saved_scope = crate::host_snapshot::load(&file, &store).unwrap();
    let continued = saved_scope["sessions"].as_array().unwrap().iter().find(|entry| entry["id"] == session["id"]).unwrap();
    assert_eq!(continued["projectDirectories"], session["projectDirectories"]);
    complete_queue(&store, &reworked);
    let mut proposal = ready_proposal("virtual-project");
    proposal.draft.workspace_id = "project".into();
    let item = submit(&store,proposal,source()).unwrap();
    let (virtual_task,_) = dispatch::start(&store,&file,&item.id,item.revision,item.draft.clone(),|_|unreachable!()).unwrap();
    assert_eq!(virtual_task.draft.workspace_id,"project");
    assert_eq!(std::path::Path::new(&virtual_task.management.workspace.as_ref().unwrap().path),dunce::canonicalize(&home).unwrap());
    let saved = crate::host_snapshot::load(&file,&store).unwrap();
    let original = saved["sessions"].as_array().unwrap().iter().find(|s|s["id"] == session["id"]).unwrap();
    assert_eq!(original["projectDirectories"],session["projectDirectories"]);
    assert!(web.is_dir() && api.is_dir());
}

#[test]
fn custom_location_requires_a_path_before_any_task_is_saved() {
    let (_dir, store) = store();
    for path in ["", "   ", "relative/path"] {
        let mut proposal = ready_proposal("invalid-custom-location");
        proposal.draft.workspace_mode = Some("custom".into());
        proposal.draft.workspace_path = path.into();
        assert!(submit(&store, proposal, source())
            .unwrap_err()
            .contains("绝对路径"));
    }
    assert_eq!(
        store
            .connection()
            .unwrap()
            .query_row("SELECT COUNT(*) FROM task_inbox", [], |row| row
                .get::<_, i64>(0))
            .unwrap(),
        0
    );
}

#[test]
fn explicit_custom_location_is_saved_and_used_by_the_execution_session() {
    let (dir, store) = store();
    let file = launch_fixture(&dir);
    let custom = custom_directory();
    let path = custom.path().join("任务目录 with spaces");
    let mut proposal = ready_proposal("explicit-custom-location");
    proposal.draft.workspace_mode = Some("custom".into());
    proposal.draft.workspace_path = path.to_string_lossy().into();
    let item = submit(&store, proposal, source()).unwrap();
    let (started, _) = dispatch::start(
        &store,
        &file,
        &item.id,
        item.revision,
        item.draft.clone(),
        |_| Ok("unused".into()),
    )
    .unwrap();
    let work = started.management.workspace.as_ref().unwrap();
    assert!(work.custom);
    assert_eq!(
        std::path::Path::new(&work.path),
        dunce::canonicalize(path).unwrap()
    );
    let reopened = HostStore::open(dir.path()).unwrap();
    let saved = get_on(&reopened.connection().unwrap(), &started.id).unwrap();
    assert_eq!(saved.draft.workspace_mode.as_deref(), Some("custom"));
    let snapshot = crate::host_snapshot::load(&file, &store).unwrap();
    assert_eq!(snapshot["sessions"][0]["directory"], work.path);
}

#[test]
fn changing_custom_location_to_project_or_worktree_uses_the_selected_mode() {
    for mode in ["project", "worktree"] {
        let (dir, store) = store();
        let file = launch_fixture(&dir);
        let custom = custom_directory();
        let mut proposal = ready_proposal(&format!("switch-location-{mode}"));
        proposal.draft.workspace_id = "project".into();
        proposal.draft.workspace_mode = Some("custom".into());
        proposal.draft.workspace_path = custom.path().to_string_lossy().into();
        let item = submit(&store, proposal, source()).unwrap();
        let mut draft = item.draft.clone();
        draft.workspace_mode = Some(mode.into());
        draft.workspace_path.clear();
        let saved = update(&store, &item.id, item.revision, "edit", Some(draft)).unwrap();
        let (started, _) = dispatch::start(
            &store,
            &file,
            &saved.id,
            saved.revision,
            saved.draft.clone(),
            |_| unreachable!(),
        )
        .unwrap();
        let work = started.management.workspace.as_ref().unwrap();
        assert_eq!(work.kind, mode);
        if mode == "project" {
            assert_eq!(
                std::path::Path::new(&work.path),
                dunce::canonicalize(dir.path()).unwrap()
            );
        } else {
            assert!(!work.custom);
            assert!(work.path.contains("task-workspaces"));
            assert_ne!(
                std::path::Path::new(&work.path),
                dunce::canonicalize(dir.path()).unwrap()
            );
        }
        assert!(std::fs::read_dir(custom.path()).unwrap().next().is_none());
    }
}

#[test]
fn explicit_custom_location_keeps_additional_projects_in_place() {
    let (dir, store) = store();
    let file = launch_fixture(&dir);
    let other = custom_directory();
    let custom = custom_directory();
    let mut snapshot = crate::host_snapshot::load(&file, &store).unwrap();
    snapshot["workspaces"].as_array_mut().unwrap().push(json!({"id":"other","name":"其他项目","path":other.path(),"kind":"directory","hidden":false}));
    crate::storage::save(&file, &snapshot).unwrap();
    let mut proposal = ready_proposal("custom-multiple-projects");
    proposal.draft.workspace_id = "project".into();
    proposal.draft.workspace_ids = vec!["project".into(), "other".into()];
    proposal.draft.workspace_mode = Some("custom".into());
    proposal.draft.workspace_path = custom
        .path()
        .join("selected-worktree")
        .to_string_lossy()
        .into();
    let item = submit(&store, proposal, source()).unwrap();
    let (started, _) = dispatch::start(
        &store,
        &file,
        &item.id,
        item.revision,
        item.draft.clone(),
        |_| unreachable!(),
    )
    .unwrap();
    let work = started.management.workspace.as_ref().unwrap();
    assert_eq!(work.kind, "worktree");
    assert!(work.custom);
    assert_eq!(work.additional[0].kind, "project");
    assert_eq!(
        std::path::Path::new(&work.additional[0].path),
        dunce::canonicalize(other.path()).unwrap()
    );
}
