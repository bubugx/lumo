use super::*;
use std::{fs, path::PathBuf, process::Command};

struct Fixture(PathBuf);

#[tokio::test]
async fn logical_project_discovers_and_switches_independent_mounted_repositories() {
    let fixture = Fixture::new();
    let web = fixture.0.join("web"); let api = fixture.0.join("api");
    fs::create_dir_all(&web).unwrap(); fs::create_dir_all(&api).unwrap();
    setup(&web); setup(&api);
    let app = fixture.0.join("app"); fs::create_dir_all(&app).unwrap();
    let store = HostStore::open(&app.join("host-runtime")).unwrap();
    let manifest: Value = serde_json::from_str(include_str!("../../../../../plugins/git-workspace/lumo.plugin.json")).unwrap();
    let mut data = json!({"plugins":[{"id":PLUGIN,"enabled":true,"manifest":manifest}],
        "workspaces":[{"id":"project","name":"商城","path":web,"roots":[
            {"id":"web","name":"web","path":web},{"id":"api","name":"api","path":api}]}],
        "sessions":[{"id":"chat","workspaceId":"project","name":"task"}]});
    let context = execute(&app,&store,&data,PLUGIN,"chat","context",&json!({}),false).await.unwrap();
    assert_eq!(context["repositories"].as_array().unwrap().len(),2);
    let second = context["repositories"].as_array().unwrap().iter().find(|repo|repo["root"]==json!(api)).unwrap();
    execute(&app,&store,&data,PLUGIN,"chat","selectRepository",&json!({"repositoryId":second["id"]}),false).await.unwrap();
    let switched = execute(&app,&store,&data,PLUGIN,"chat","context",&json!({}),false).await.unwrap();
    assert_eq!(switched["repository"]["root"],json!(api));
    // Ordinary conversations browse the current project; task views retain their snapshot.
    data["sessions"][0]["projectDirectories"] = data["workspaces"][0]["roots"].clone();
    data["workspaces"][0]["roots"] = json!([]);
    let empty = execute(&app,&store,&data,PLUGIN,"chat","context",&json!({}),false).await.unwrap();
    assert!(empty["repository"].is_null());
    data["sessions"][0]["inboxId"] = json!("task");
    data["sessions"][0]["directory"] = json!(web);
    let pinned = execute(&app,&store,&data,PLUGIN,"chat","context",&json!({}),false).await.unwrap();
    assert_eq!(pinned["repositories"].as_array().unwrap().len(), 2);
    assert!(web.join(".git").is_dir() && api.join(".git").is_dir());
}
impl Fixture {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!("lumo-git-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&path).unwrap();
        Self(dunce::canonicalize(path).unwrap())
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn git(cwd: &Path, args: &[&str]) -> String {
    let result = Command::new("git")
        .current_dir(cwd)
        .args(args)
        .output()
        .unwrap();
    assert!(
        result.status.success(),
        "{args:?}: {}",
        String::from_utf8_lossy(&result.stderr)
    );
    String::from_utf8(result.stdout)
        .unwrap()
        .trim_end()
        .to_owned()
}

fn setup(cwd: &Path) {
    git(cwd, &["init", "-b", "main"]);
    git(cwd, &["config", "user.name", "Lumo Git QA"]);
    git(cwd, &["config", "user.email", "qa@example.test"]);
    git(cwd, &["config", "commit.gpgSign", "false"]);
    // Checkout and stash assertions compare exact bytes across all platforms.
    git(cwd, &["config", "core.autocrlf", "false"]);
    fs::create_dir_all(cwd.join("src")).unwrap();
    fs::write(cwd.join("src/base.txt"), "root\n").unwrap();
    git(cwd, &["add", "src"]);
    git(cwd, &["commit", "-m", "first commit"]);
}

#[test]
fn branch_labels_read_head_for_nested_unborn_detached_and_linked_worktrees() {
    let fixture = Fixture::new();
    let cwd = &fixture.0;
    git(cwd, &["init", "-b", "main"]);
    assert_eq!(repository::branch_label(cwd), Some(Some("main".into())));
    setup(cwd);
    assert_eq!(repository::branch_label(&cwd.join("src")), Some(Some("main".into())));
    git(cwd, &["switch", "--detach"]);
    assert_eq!(repository::branch_label(cwd), Some(None));
    git(cwd, &["switch", "main"]);
    let linked = Fixture::new();
    git(cwd, &["worktree", "add", "-b", "feature/linked", linked.0.to_str().unwrap()]);
    assert_eq!(repository::branch_label(&linked.0), Some(Some("feature/linked".into())));
    git(&linked.0, &["switch", "-c", "feature/switched"]);
    assert_eq!(repository::branch_label(&linked.0), Some(Some("feature/switched".into())));
    let other = Fixture::new();
    assert_eq!(repository::branch_label(&other.0), None);
}

#[tokio::test]
async fn project_info_returns_the_session_branch_and_linked_worktree() {
    let fixture = Fixture::new();
    let cwd = &fixture.0;
    git(cwd, &["init", "-b", "main"]);
    assert_eq!(
        repository::project_info(cwd).await.unwrap(),
        json!({"repository": true, "branch": "main", "worktree": null})
    );
    setup(cwd);
    git(cwd, &["tag", "main"]);
    assert_eq!(
        repository::project_info(&cwd.join("src")).await.unwrap(),
        json!({"repository": true, "branch": "main", "worktree": null})
    );
    let linked = Fixture::new();
    git(cwd, &["worktree", "add", "-b", "feature/mobile", linked.0.to_str().unwrap()]);
    assert_eq!(
        repository::project_info(&linked.0.join("src")).await.unwrap(),
        json!({"repository": true, "branch": "feature/mobile", "worktree": repository::name(&linked.0)})
    );
    git(&linked.0, &["switch", "--detach"]);
    assert_eq!(
        repository::project_info(&linked.0).await.unwrap()["branch"],
        git(&linked.0, &["rev-parse", "--short", "HEAD"])
    );
    let other = Fixture::new();
    assert_eq!(
        repository::project_info(&other.0).await.unwrap(),
        json!({"repository": false})
    );
}

async fn perform(cwd: &Path, store: &HostStore, op: &str, fields: Value) -> Value {
    let repo = repository::summary(cwd).await.unwrap();
    let mut args = json!({
        "operation":op,"commandId":uuid::Uuid::new_v4().to_string(),
        "expectedHead":repo["head"],"expectedBranch":repo["branch"],"expectedVersion":repo["version"]
    });
    args.as_object_mut()
        .unwrap()
        .extend(fields.as_object().unwrap().clone());
    write(store, cwd, repo["id"].as_str().unwrap(), "qa", &args)
        .await
        .unwrap_or_else(|error| panic!("{op}: {error}"))
}

#[tokio::test]
async fn file_workbench_git_commits_only_the_linked_checkout_index() {
    let source = Fixture::new();
    setup(&source.0);
    let linked = Fixture::new();
    git(
        &source.0,
        &[
            "worktree",
            "add",
            "-b",
            "viewer",
            linked.0.to_str().unwrap(),
        ],
    );
    let data = Fixture::new();
    let store = HostStore::open(&data.0).unwrap();
    let cwd = linked.0.join("src");
    let path = "src/base.txt";
    fs::write(linked.0.join(path), "staged\n").unwrap();
    let status = workbench::execute(&store, &cwd, "viewer", "status", &Value::Null)
        .await
        .unwrap();
    assert_eq!(status["root"], json!(linked.0));
    assert_eq!(status["branch"], "viewer");
    let stage = json!({
        "operation":"stage","commandId":"stage",
        "repositoryId":status["id"],"expectedHead":status["head"],
        "expectedBranch":status["branch"],"expectedVersion":status["version"],"paths":[path]
    });
    assert!(
        workbench::execute(&store, &source.0, "viewer", "write", &stage)
            .await
            .is_err()
    );
    workbench::execute(&store, &cwd, "viewer", "write", &stage)
        .await
        .unwrap();
    fs::write(linked.0.join(path), "working copy\n").unwrap();
    let status = workbench::execute(&store, &cwd, "viewer", "status", &Value::Null)
        .await
        .unwrap();
    assert_eq!(status["files"][0]["index"], "M");
    assert_eq!(status["files"][0]["tree"], "M");
    let mut commit = json!({
        "operation":"commit","commandId":"stale",
        "repositoryId":status["id"],"expectedHead":status["head"],
        "expectedBranch":status["branch"],"expectedVersion":stage["expectedVersion"],"message":"viewer commit"
    });
    assert!(workbench::execute(&store, &cwd, "viewer", "write", &commit)
        .await
        .is_err());
    commit["commandId"] = json!("commit");
    commit["expectedVersion"] = status["version"].clone();
    workbench::execute(&store, &cwd, "viewer", "write", &commit)
        .await
        .unwrap();
    assert_eq!(git(&linked.0, &["show", "HEAD:src/base.txt"]), "staged");
    assert_eq!(
        fs::read_to_string(linked.0.join(path)).unwrap(),
        "working copy\n"
    );
    assert_eq!(git(&source.0, &["show", "HEAD:src/base.txt"]), "root");
    let graph = workbench::execute(
        &store,
        &cwd,
        "viewer",
        "graph",
        &json!({"repositoryId":status["id"]}),
    )
    .await
    .unwrap();
    assert_eq!(graph["commits"][0]["subject"], "viewer commit");
    let diff = workbench::execute(&store, &cwd, "viewer", "commitDiff", &json!({
        "repositoryId":status["id"],"target":graph["commits"][0]["sha"],"path":path,"editor":true
    })).await.unwrap();
    assert_eq!(diff["original"], "root\n");
    assert_eq!(diff["modified"], "staged\n");
}

#[tokio::test]
async fn file_workbench_git_lists_and_switches_branches_in_the_selected_worktree() {
    let source = Fixture::new();
    setup(&source.0);
    let data = Fixture::new();
    let store = HostStore::open(&data.0).unwrap();
    let source_context = || workbench::execute(&store, &source.0, "viewer", "context", &Value::Null);
    assert_eq!(source_context().await.unwrap()["hasOtherWorktrees"], false);
    let linked = Fixture::new();
    let path = linked.0.join("linked checkout");
    git(
        &source.0,
        &["worktree", "add", "-b", "viewer", path.to_str().unwrap()],
    );
    git(&path, &["branch", "review"]);
    let initial_source_branch = git(&source.0, &["branch", "--show-current"]);
    assert_eq!(source_context().await.unwrap()["hasOtherWorktrees"], true);
    let cwd = path.join("src");
    let read = |action, args| workbench::execute(&store, &cwd, "viewer", action, args);
    let status = read("status", &Value::Null).await.unwrap();
    let context = read("context", &Value::Null).await.unwrap();
    assert_eq!(context["id"], status["id"]);
    assert_eq!(context["branch"], "viewer");
    assert_eq!(context["root"], json!(path));
    assert_eq!(context["hasOtherWorktrees"], true);
    let args = json!({"repositoryId":context["id"]});
    let branches = read("branches", &args).await.unwrap();
    assert!(branches.as_array().unwrap().contains(&json!("review")));
    let trees = read("worktrees", &args).await.unwrap();
    let trees = trees.as_array().unwrap();
    assert_eq!(trees.len(), 2);
    assert!(trees.iter().any(|tree| tree["path"] == json!(path) && tree["current"] == true));
    assert!(trees.iter().any(|tree| tree["path"] == json!(source.0) && tree["current"] == false));
    let switch = json!({
        "repositoryId":context["id"],"operation":"switch","commandId":"switch","branch":"review",
        "expectedHead":status["head"],"expectedBranch":status["branch"],"expectedVersion":status["version"]
    });
    read("write", &switch).await.unwrap();
    assert_eq!(git(&path, &["branch", "--show-current"]), "review");
    assert_eq!(git(&source.0, &["branch", "--show-current"]), initial_source_branch);
    fs::remove_dir_all(&path).unwrap();
    assert_eq!(source_context().await.unwrap()["hasOtherWorktrees"], false);
}

#[tokio::test]
async fn editor_diffs_use_head_index_and_worktree_as_separate_revisions() {
    let fixture = Fixture::new();
    let cwd = &fixture.0;
    setup(cwd);
    let path = "src/base.txt";
    fs::write(cwd.join(path), "index\n").unwrap();
    git(cwd, &["add", path]);
    fs::write(cwd.join(path), "worktree\n").unwrap();
    for (section, original, modified) in [
        ("index", "root\n", "index\n"),
        ("tree", "index\n", "worktree\n"),
    ] {
        let diff = operations::read(cwd, "diff", &json!({"path":path,"section":section,"editor":true}))
            .await.unwrap();
        assert_eq!(diff, json!({"path":path,"original":original,"modified":modified}));
    }
    fs::remove_file(cwd.join(path)).unwrap();
    let diff = operations::read(cwd, "diff", &json!({"path":path,"section":"tree","editor":true}))
        .await.unwrap();
    assert_eq!(diff["original"], "index\n");
    assert_eq!(diff["modified"], "");
}

#[tokio::test]
async fn discard_is_limited_to_the_confirmed_file_and_preserves_the_index() {
    let fixture = Fixture::new();
    let cwd = fixture.0.join("repo");
    fs::create_dir(&cwd).unwrap();
    setup(&cwd);
    let store = HostStore::open(&fixture.0.join("data")).unwrap();
    let tracked = "src/base.txt";
    let untracked = "src/image [1].png";
    fs::write(cwd.join(tracked), "staged\n").unwrap();
    git(&cwd, &["add", tracked]);
    fs::write(cwd.join(tracked), "working\n").unwrap();
    fs::write(cwd.join(untracked), "image").unwrap();
    fs::write(cwd.join("src/keep.png"), "keep").unwrap();

    let status = repository::status(&cwd).await.unwrap();
    let version = |path: &str| {
        status["files"].as_array().unwrap().iter()
            .find(|file| file["path"] == path).unwrap()["worktreeVersion"].clone()
    };
    fs::write(cwd.join(untracked), "new image contents").unwrap();
    let stale = json!({"path":untracked,"expectedWorktreeVersion":version(untracked)});
    assert!(operations::discard(&cwd, &status["files"], &stale).await.is_err());
    assert_eq!(fs::read_to_string(cwd.join(untracked)).unwrap(), "new image contents");

    perform(&cwd, &store, "discard", json!({"path":tracked,"expectedWorktreeVersion":version(tracked)})).await;
    assert_eq!(fs::read_to_string(cwd.join(tracked)).unwrap(), "staged\n");
    assert_eq!(git(&cwd, &["show", ":src/base.txt"]), "staged");

    let approved = repository::worktree_version(&cwd.join(untracked), "?").unwrap();
    perform(&cwd, &store, "discard", json!({"path":untracked,"expectedWorktreeVersion":approved})).await;
    assert!(!cwd.join(untracked).exists());
    assert_eq!(fs::read_to_string(cwd.join("src/keep.png")).unwrap(), "keep");
}

#[tokio::test]
async fn real_repository_operations_graph_and_remote_round_trip() {
    let fixture = Fixture::new();
    let cwd = fixture.0.join("River");
    let data_root = fixture.0.join("data");
    fs::create_dir_all(&cwd).unwrap();
    fs::create_dir_all(&data_root).unwrap();
    let store = HostStore::open(&data_root).unwrap();
    assert!(repository::discover(&cwd).await.unwrap().is_none());
    setup(&cwd);
    assert_eq!(
        repository::discover(&cwd.join("src")).await.unwrap(),
        Some(cwd.clone())
    );
    let root_commit = git(&cwd, &["rev-parse", "HEAD"]);
    let empty_graph = operations::read(&cwd, "graph", &json!({})).await.unwrap();
    assert_eq!(empty_graph["commits"][0]["sha"], root_commit);
    assert_eq!(
        operations::read(&cwd, "commitDiff", &json!({"target":root_commit}))
            .await
            .unwrap()["files"][0]["path"],
        "src/base.txt"
    );
    assert!(operations::read(
        &cwd,
        "commitDiff",
        &json!({"target":root_commit,"path":"src/base.txt"})
    )
    .await
    .unwrap()["patch"]
        .as_str()
        .unwrap()
        .contains("+root"));

    fs::write(cwd.join("src/带 空格.txt"), "added line\n").unwrap();
    assert!(operations::read(
        &cwd,
        "diff",
        &json!({"path":"src/带 空格.txt","section":"untracked"})
    )
    .await
    .unwrap()["patch"]
        .as_str()
        .unwrap()
        .contains("+added line"));
    assert!(operations::read(
        &cwd,
        "diff",
        &json!({"path":"../outside","section":"untracked"})
    )
    .await
    .is_err());
    perform(&cwd, &store, "stage", json!({"paths":["src/带 空格.txt"]})).await;
    assert!(operations::read(
        &cwd,
        "diff",
        &json!({"path":"src/带 空格.txt","section":"index"})
    )
    .await
    .unwrap()["patch"]
        .as_str()
        .unwrap()
        .contains("+added line"));
    perform(
        &cwd,
        &store,
        "unstage",
        json!({"paths":["src/带 空格.txt"]}),
    )
    .await;
    assert_eq!(
        repository::summary(&cwd).await.unwrap()["files"][0]["index"],
        "?"
    );
    perform(&cwd, &store, "stage", json!({"paths":["src/带 空格.txt"]})).await;
    perform(
        &cwd,
        &store,
        "commit",
        json!({"message":"add multilingual file"}),
    )
    .await;
    assert!(git(&cwd, &["status", "--porcelain"]).is_empty());

    perform(
        &cwd,
        &store,
        "branchCreate",
        json!({"branch":"feature/stream"}),
    )
    .await;
    perform(&cwd, &store, "switch", json!({"branch":"feature/stream"})).await;
    fs::write(cwd.join("src/base.txt"), "root\nfeature\n").unwrap();
    perform(&cwd, &store, "stage", json!({"paths":["src/base.txt"]})).await;
    perform(&cwd, &store, "commit", json!({"message":"stream index"})).await;
    let feature = git(&cwd, &["rev-parse", "HEAD"]);
    let compare = operations::read(
        &cwd,
        "compare",
        &json!({"base":"main","target":"feature/stream","mode":"mergeBase"}),
    )
    .await
    .unwrap();
    assert_eq!(compare["files"][0]["path"], "src/base.txt");
    assert!(operations::read(
        &cwd,
        "compare",
        &json!({"base":"main","target":"feature/stream","path":"src/base.txt"})
    )
    .await
    .unwrap()["patch"]
        .as_str()
        .unwrap()
        .contains("+feature"));

    perform(&cwd, &store, "switch", json!({"branch":"main"})).await;
    git(
        &cwd,
        &["merge", "--no-ff", "-m", "merge stream", "feature/stream"],
    );
    let graph = operations::read(&cwd, "graph", &json!({"limit":2}))
        .await
        .unwrap();
    assert_eq!(graph["commits"][0]["parents"][1], feature);
    assert_eq!(graph["hasMore"], true);
    perform(
        &cwd,
        &store,
        "branchDelete",
        json!({"branch":"feature/stream"}),
    )
    .await;
    perform(&cwd, &store, "branchCreate", json!({"branch":"next"})).await;
    git(&cwd, &["tag", "-a", "cleanup-tag", "-m", "tag cleanup"]);
    let tag = git(&cwd, &["rev-parse", "refs/tags/cleanup-tag"]);
    assert!(operations::write(&cwd, "tagDelete", &json!({"tag":"cleanup-tag","sha":"0000000000000000000000000000000000000000"})).await.is_err());
    assert!(operations::write(&cwd, "tagDelete", &json!({"tag":"cleanup-tag","sha":"1111111111111111111111111111111111111111"})).await.is_err());
    assert_eq!(git(&cwd, &["rev-parse", "refs/tags/cleanup-tag"]), tag);
    perform(&cwd, &store, "tagDelete", json!({"tag":"cleanup-tag","sha":tag})).await;
    assert!(!git(&cwd, &["tag", "--list"]).lines().any(|name| name == "cleanup-tag"));
    assert!(operations::write(&cwd, "tagDelete", &json!({"tag":"../heads/main","sha":tag})).await.is_err());
    perform(&cwd, &store, "switch", json!({"branch":"next"})).await;
    git(&cwd, &["commit", "--allow-empty", "-m", "fast forward me"]);
    perform(&cwd, &store, "switch", json!({"branch":"main"})).await;
    perform(&cwd, &store, "merge", json!({"target":"next"})).await;
    assert_eq!(
        git(&cwd, &["rev-parse", "main"]),
        git(&cwd, &["rev-parse", "next"])
    );

    fs::write(cwd.join("draft.txt"), "draft\n").unwrap();
    perform(
        &cwd,
        &store,
        "stashSave",
        json!({"message":"work in progress"}),
    )
    .await;
    assert!(!cwd.join("draft.txt").exists());
    let stashes = operations::read(&cwd, "stashes", &json!({})).await.unwrap();
    let stash = &stashes[0]["sha"];
    perform(&cwd, &store, "stashApply", json!({"sha":stash})).await;
    assert_eq!(
        fs::read_to_string(cwd.join("draft.txt")).unwrap(),
        "draft\n"
    );
    perform(&cwd, &store, "stashDrop", json!({"sha":stash})).await;
    assert!(git(&cwd, &["stash", "list"]).is_empty());

    let remote = fixture.0.join("river.git");
    git(
        &fixture.0,
        &["init", "--bare", "-b", "main", remote.to_str().unwrap()],
    );
    git(&cwd, &["remote", "add", "origin", remote.to_str().unwrap()]);
    perform(&cwd, &store, "push", json!({"remote":"origin"})).await;
    assert_eq!(
        git(&remote, &["rev-parse", "main"]),
        git(&cwd, &["rev-parse", "main"])
    );
    let peer = fixture.0.join("peer");
    git(
        &fixture.0,
        &["clone", remote.to_str().unwrap(), peer.to_str().unwrap()],
    );
    git(&peer, &["config", "user.name", "Peer"]);
    git(&peer, &["config", "user.email", "peer@example.test"]);
    git(
        &peer,
        &[
            "-c",
            "commit.gpgSign=false",
            "commit",
            "--allow-empty",
            "-m",
            "remote advance",
        ],
    );
    git(&peer, &["push"]);
    perform(&cwd, &store, "fetch", json!({"remote":"origin"})).await;
    assert_eq!(repository::summary(&cwd).await.unwrap()["behind"], 1);
    perform(&cwd, &store, "pull", json!({})).await;
    assert_eq!(
        git(&cwd, &["rev-parse", "HEAD"]),
        git(&peer, &["rev-parse", "HEAD"])
    );
    let worktree = fixture.0.join("linked");
    git(
        &cwd,
        &["worktree", "add", worktree.to_str().unwrap(), "next"],
    );
    assert_eq!(
        repository::summary(&worktree).await.unwrap()["worktree"],
        true
    );
}

#[tokio::test]
async fn project_binding_agent_scope_receipts_and_git_run_records() {
    let fixture = Fixture::new();
    let cwd = fixture.0.join("repo");
    let manual = fixture.0.join("manual");
    fs::create_dir_all(&cwd).unwrap();
    fs::create_dir_all(&manual).unwrap();
    setup(&cwd);
    setup(&manual);
    let data_root = fixture.0.join("app");
    fs::create_dir_all(&data_root).unwrap();
    let file = data_root.join("workspace.json");
    let manifest: Value = serde_json::from_str(include_str!(
        "../../../../../plugins/git-workspace/lumo.plugin.json"
    ))
    .unwrap();
    crate::plugin_tools::validate(&manifest).unwrap();
    let mut data = json!({
        "plugins":[{"id":PLUGIN,"manifest":manifest,"enabled":true}],
        "workspaces":[{"id":"project","path":cwd.join("src")}],
        "sessions":[{"id":"qa","workspaceId":"project","name":"River task","permissionMode":"ask","pluginContexts":[]}]
    });
    fs::create_dir_all(data_root.join("host-runtime")).unwrap();
    let store = HostStore::open(&data_root.join("host-runtime")).unwrap();
    let context = agent(&data_root, &data, "qa", "context", &json!({}))
        .await
        .unwrap();
    assert_eq!(context["repository"]["root"], json!(cwd));
    let args = json!({
        "repositoryId":context["repository"]["id"],"expectedHead":context["repository"]["head"],
        "expectedBranch":"main","expectedVersion":context["repository"]["version"],
        "commandId":"create","operation":"branchCreate","branch":"agent/stream"
    });
    assert!(agent(&data_root, &data, "qa", "write", &args)
        .await
        .unwrap_err()
        .contains("审批模式"));
    assert_eq!(agent_availability(&data, "qa"), (true, false));
    data["sessions"][0]["permissionMode"] = json!("auto");
    assert_eq!(agent_availability(&data, "qa"), (true, true));
    let result = agent(&data_root, &data, "qa", "write", &args)
        .await
        .unwrap();
    assert_eq!(
        result,
        agent(&data_root, &data, "qa", "write", &args)
            .await
            .unwrap()
    );
    perform(
        &cwd,
        &store,
        "branchCreate",
        json!({"branch":"feature/checkout","start":"HEAD","checkout":true}),
    )
    .await;
    assert_eq!(git(&cwd, &["branch", "--show-current"]), "feature/checkout");
    perform(&cwd, &store, "switch", json!({"branch":"main"})).await;
    assert!(git(&cwd, &["branch", "--list", "agent/stream"]).contains("agent/stream"));
    let mut other = args.clone();
    other["branch"] = json!("different");
    assert!(agent(&data_root, &data, "qa", "write", &other)
        .await
        .unwrap_err()
        .contains("不同"));
    let key = binding_key(Some(&data["workspaces"][0]), Some(&data["sessions"][0]));
    binding(&data_root, &key, "set", Some(&manual)).unwrap();
    let context = agent(&data_root, &data, "qa", "context", &json!({}))
        .await
        .unwrap();
    assert_eq!(context["repository"]["root"], json!(manual));
    assert_eq!(context["source"], "manual");
    assert!(agent(&data_root, &data, "qa", "write", &args)
        .await
        .is_err());
    binding(&data_root, &key, "delete", None).unwrap();
    assert_eq!(
        agent(&data_root, &data, "qa", "context", &json!({}))
            .await
            .unwrap()["source"],
        "auto"
    );

    fs::write(&file, data.to_string()).unwrap();
    let request: crate::types::RunRequest = serde_json::from_value(json!({
        "runId":"run-1","sessionId":"qa","cwd":cwd,"prompt":"PRIVATE_PROMPT",
        "agent":{"id":"codex","name":"Codex QA","protocol":"codex","command":"codex","args":[]},
        "permissionMode":"auto"
    }))
    .unwrap();
    store.claim("run-1", "qa", "agent.run", &json!({})).unwrap();
    store.transition("run-1", "running", &Value::Null).unwrap();
    let before = git(&cwd, &["rev-parse", "HEAD"]);
    let capture = history::start(&file, &request).await.unwrap();
    git(&cwd, &["commit", "--allow-empty", "-m", "Agent progress"]);
    store
        .transition("run-1", "succeeded", &Value::Null)
        .unwrap();
    capture.finish(&file, &store, &request).await.unwrap();
    let records = history::list(&cwd).await.unwrap();
    assert_eq!(records[0]["before"], before);
    assert_eq!(records[0]["after"], git(&cwd, &["rev-parse", "HEAD"]));
    assert_eq!(records[0]["status"], "succeeded");
    assert!(!records.to_string().contains("PRIVATE_PROMPT"));
    assert!(git(&cwd, &["status", "--porcelain"]).is_empty());
    assert!(git(&cwd, &["for-each-ref", "refs/lumo/agent-runs"]).contains("refs/lumo/agent-runs"));
    assert_eq!(
        operations::read(&cwd, "graph", &json!({})).await.unwrap()["commits"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    history::recording(&data_root, &cwd, Some(false)).unwrap();
    assert!(history::start(&file, &request).await.is_none());
}

#[tokio::test]
async fn task_worktrees_keep_plugin_reads_and_branch_writes_out_of_the_source_project() {
    let fixture = Fixture::new();
    let source = fixture.0.join("source");
    let tree = fixture.0.join("task-tree");
    let root = fixture.0.join("app");
    fs::create_dir_all(&source).unwrap();
    fs::create_dir_all(&root).unwrap();
    setup(&source);
    git(&source, &["worktree", "add", "-b", "lumo/tasks/isolated", tree.to_str().unwrap(), "HEAD"]);
    let data = json!({
        "plugins":[{"id":PLUGIN,"enabled":true,"manifest":{"permissions":[READ,WRITE]}}],
        "workspaces":[{"id":"project","path":source}],
        "sessions":[{"id":"task-session","workspaceId":"project","inboxId":"task","directory":tree,"permissionMode":"auto"}]
    });
    let store = HostStore::open(&root.join("host-runtime")).unwrap();
    let project_key = binding_key(Some(&data["workspaces"][0]), None);
    let task_key = binding_key(Some(&data["workspaces"][0]), Some(&data["sessions"][0]));
    assert_ne!(project_key, task_key);
    binding(&root, &project_key, "set", Some(&source)).unwrap();
    binding(&root, &task_key, "set", Some(&source)).unwrap();
    let context = execute(&root, &store, &data, PLUGIN, "task-session", "context", &json!({}), false).await.unwrap();
    assert_eq!(context["repository"]["root"], json!(tree));
    assert_eq!(context["repository"]["branch"], "lumo/tasks/isolated");
    assert_eq!(agent(&root, &data, "task-session", "context", &json!({})).await.unwrap()["repository"]["root"], json!(tree));
    let repo = &context["repository"];
    let args = json!({"repositoryId":repo["id"],"expectedHead":repo["head"],"expectedBranch":repo["branch"],"expectedVersion":repo["version"],"commandId":"task-branch","operation":"branchCreate","branch":"task/checked","checkout":true});
    agent(&root, &data, "task-session", "write", &args).await.unwrap();
    assert_eq!(git(&tree, &["branch", "--show-current"]), "task/checked");
    assert_eq!(git(&source, &["branch", "--show-current"]), "main");
    assert!(execute(&root, &store, &data, PLUGIN, "task-session", "unbind", &json!({}), false).await.unwrap_err().contains("独立工作区"));
}

#[test]
fn credentials_are_redacted_from_remote_error_urls() {
    let error =
        "fatal: unable to access 'https://name:token@example.test/repo?access_token=private'";
    assert_eq!(
        command::redact_urls(error),
        "fatal: unable to access 'https://example.test/repo'"
    );
}

/// Production Git services behind a line transport for interactive UI regression.
#[tokio::test]
#[ignore = "interactive UI integration; requires LUMO_GIT_QA_ROOT"]
async fn fixture_rpc() {
    use std::io::{BufRead, Write};
    let root = PathBuf::from(std::env::var("LUMO_GIT_QA_ROOT").expect("QA directory required"));
    let cwd = root.join("repo");
    assert!(cwd.join(".git").exists(), "Use an isolated QA repository");
    let store = HostStore::open(&root.join("data")).unwrap();
    println!("GIT_QA_READY");
    std::io::stdout().flush().unwrap();
    for line in std::io::stdin().lock().lines() {
        let request: Value = serde_json::from_str(&line.unwrap()).unwrap();
        let action = request["action"].as_str().unwrap();
        let args = &request["args"];
        let result = if action == "context" {
            repository::summary(&cwd).await.map(|repo| json!({"sessionId":"plugin-ui-qa","repository":repo,"repositories":[],"source":"project","canWrite":true,"recording":true,"projects":[]}))
        } else if action == "write" {
            let repo = repository::summary(&cwd).await.unwrap();
            write(&store, &cwd, repo["id"].as_str().unwrap(), "plugin-ui-qa", args).await
        } else if action == "history" {
            Ok(json!([]))
        } else {
            operations::read(&cwd, action, args).await
        };
        let reply = match result {
            Ok(value) => json!({"id":request["id"],"result":value}),
            Err(error) => json!({"id":request["id"],"error":error}),
        };
        println!("GIT_QA {reply}");
        std::io::stdout().flush().unwrap();
    }
}
