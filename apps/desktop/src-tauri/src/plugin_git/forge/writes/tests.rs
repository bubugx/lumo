use super::*;
use crate::plugin_git::forge::{self, http, Provider};
use axum::{
    body::Body,
    extract::State,
    http::{Request, StatusCode},
    response::{IntoResponse, Response},
    Router,
};
use serde_json::{json, Value};
use std::sync::{
    atomic::{AtomicUsize, Ordering},
    Arc, Mutex,
};
const HEAD: &str = "aabbccddeeff00112233445566778899aabbccdd";
struct Sandbox {
    root: std::path::PathBuf,
    store: HostStore,
}
impl Sandbox {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!("lumo-forge-write-{}", uuid::Uuid::new_v4()));
        let store = HostStore::open(&root.join("host-runtime")).unwrap();
        Self { root, store }
    }
    fn auth(&self, p: Provider) -> String {
        forge::save_credential(
            &self.root,
            p,
            "synthetic-secret".into(),
            &json!({"login":"alice","username":"alice"}),
        )
        .unwrap();
        forge::status(&self.root, p).unwrap().identity.unwrap()
    }
    fn request(&self, repo: &Repository, action: Action) -> WriteRequest {
        WriteRequest {
            command_id: uuid::Uuid::new_v4().to_string(),
            repository_url: repo.web_url.clone(),
            account_identity: self.auth(repo.provider),
            action,
        }
    }
}
impl Drop for Sandbox {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}
#[derive(Clone)]
struct Fixture {
    calls: Arc<Mutex<Vec<(String, String, String, Value)>>>,
    mode: Arc<Mutex<String>>,
    writes: Arc<AtomicUsize>,
    revoke: Arc<Mutex<Option<(std::path::PathBuf, Provider)>>>,
}
struct Server {
    base: String,
    fixture: Fixture,
    task: tokio::task::JoinHandle<()>,
}
impl Drop for Server {
    fn drop(&mut self) {
        self.task.abort();
    }
}
async fn server() -> Server {
    let fixture = Fixture {
        calls: Default::default(),
        mode: Default::default(),
        writes: Default::default(),
        revoke: Default::default(),
    };
    async fn handle(State(s): State<Fixture>, request: Request<Body>) -> Response {
        let method = request.method().to_string();
        let path = request.uri().path().to_string();
        let auth = request
            .headers()
            .get("authorization")
            .or(request.headers().get("private-token"))
            .unwrap()
            .to_str()
            .unwrap()
            .to_string();
        let bytes = axum::body::to_bytes(request.into_body(), 1024 * 1024)
            .await
            .unwrap();
        let body: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        s.calls
            .lock()
            .unwrap()
            .push((method.clone(), path.clone(), auth, body.clone()));
        let github = path.starts_with("/repos/");
        let repo = Repository::parse(if github {
            "https://github.com/acme/lumo"
        } else {
            "https://gitlab.com/acme/nested/lumo"
        })
        .unwrap();
        let url = mapping::request_url(&repo, 7);
        if method == "GET" {
            if let Some((root, p)) = s.revoke.lock().unwrap().take() {
                forge::revoke(&root, p).unwrap();
            }
            let mode = s.mode.lock().unwrap().clone();
            return axum::Json(if github {json!({"number":7,"id":100,"head":{"sha":if mode=="stale" {"00112233445566778899aabbccddeeff00112233"}else{HEAD},"ref":"topic"},"base":{"ref":if mode=="retarget" {"other"} else {"main"}},"state":"open","html_url":url})} else {json!({"iid":7,"id":100,"sha":HEAD,"source_branch":"topic","target_branch":"main","state":"opened","web_url":url})}).into_response();
        }
        s.writes.fetch_add(1, Ordering::SeqCst);
        let mode = s.mode.lock().unwrap().clone();
        if mode == "hold" {
            tokio::time::sleep(std::time::Duration::from_secs(25)).await;
        }
        if mode == "slow" {
            tokio::time::sleep(std::time::Duration::from_millis(60)).await;
        }
        if mode == "lost" {
            return Response::builder()
                .status(200)
                .body(Body::from_stream(futures_util::stream::iter([Err::<
                    String,
                    std::io::Error,
                >(
                    std::io::Error::other("accepted then disconnected"),
                )])))
                .unwrap();
        }
        if mode == "invalid" {
            return (StatusCode::OK, "synthetic-secret invalid JSON").into_response();
        }
        if mode == "large" {
            return (StatusCode::OK, "x".repeat(8 * 1024 * 1024 + 1)).into_response();
        }
        if let Ok(code) = mode.parse::<u16>() {
            return (
                StatusCode::from_u16(code).unwrap(),
                [("location", "/must-not-follow"), ("retry-after", "12")],
                "synthetic-secret",
            )
                .into_response();
        }
        let value = if path.ends_with("/merge") {
            if github {
                json!({"merged":mode!="not-merged","sha":HEAD})
            } else {
                json!({"iid":7,"id":100,"state":"merged","web_url":url})
            }
        } else if path.ends_with("/approve") {
            json!({"iid":7,"id":100,"approved_by":[{"user":{"username":"alice"}}]})
        } else if path.ends_with("/reviews") {
            json!({"id":123,"state":match body["event"].as_str().unwrap(){"APPROVE"=>"APPROVED","REQUEST_CHANGES"=>"CHANGES_REQUESTED",_=>"COMMENTED"},"commit_id":body["commit_id"],"html_url":format!("{url}#pullrequestreview-123")})
        } else if path.ends_with("/comments") || path.ends_with("/notes") {
            json!({"id":123,"body":body["body"],"html_url":format!("{}/issues/7#issuecomment-123",repo.web_url)})
        } else if github {
            json!({"number":7,"id":100,"head":{"ref":body["head"]},"base":{"ref":body["base"]},"html_url":url})
        } else {
            json!({"iid":7,"id":100,"source_branch":body["source_branch"],"target_branch":body["target_branch"],"web_url":url})
        };
        axum::Json(value).into_response()
    }
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let app = Router::new().fallback(handle).with_state(fixture.clone());
    let task = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    Server {
        base,
        fixture,
        task,
    }
}
async fn run(
    s: &Sandbox,
    server: &Server,
    repo: &Repository,
    request: WriteRequest,
) -> Result<WriteReceipt, String> {
    request.action.validate(repo)?;
    if let Some(r) = journal::existing(&s.store, &request)? {
        return Ok(r);
    }
    let reader = http::Reader::fixture(
        repo.provider,
        server.base.clone(),
        "synthetic-secret".into(),
    );
    execute_with(&s.root, &s.store, request, repo, &reader, None).await
}

#[tokio::test]
async fn system_login_can_dispatch_without_saving_a_token() {
    let s = Sandbox::new();
    let server = server().await;
    let repo = Repository::parse("https://github.com/acme/lumo").unwrap();
    let auth = Credential {
        token: "synthetic-secret".into(),
        account: "alice".into(),
        identity: "current-system-login".into(),
    };
    let mut request = WriteRequest {
        command_id: uuid::Uuid::new_v4().to_string(),
        repository_url: repo.web_url.clone(),
        account_identity: "previous-system-login".into(),
        action: Action::Comment {
            number: 7,
            body: "Check the index".into(),
        },
    };
    let reader = Reader::fixture(repo.provider, server.base.clone(), auth.token.clone());
    assert!(execute_with(
        &s.root,
        &s.store,
        request.clone(),
        &repo,
        &reader,
        Some(&auth)
    )
    .await
    .is_err());
    assert_eq!(server.fixture.writes.load(Ordering::SeqCst), 0);
    request.account_identity = auth.identity.clone();
    let receipt = execute_with(&s.root, &s.store, request, &repo, &reader, Some(&auth))
        .await
        .unwrap();
    assert_eq!(
        (receipt.status.as_str(), receipt.account.as_str()),
        ("succeeded", "alice")
    );
    assert_eq!(server.fixture.writes.load(Ordering::SeqCst), 1);
    assert!(!forge::status(&s.root, repo.provider).unwrap().connected);
}
#[tokio::test]
async fn both_provider_writes_bind_exact_routes_bodies_and_verified_results() {
    let s = Sandbox::new();
    let server = server().await;
    for p in [Provider::Github, Provider::Gitlab] {
        let repo = Repository::parse(if p == Provider::Github {
            "https://github.com/acme/lumo"
        } else {
            "https://gitlab.com/acme/nested/lumo"
        })
        .unwrap();
        let actions = vec![
            Action::Create {
                title: "修复".into(),
                body: "说明".into(),
                source: "topic".into(),
                target: "main".into(),
                draft: true,
            },
            Action::Comment {
                number: 7,
                body: "核验通过".into(),
            },
            Action::Review {
                number: 7,
                head: HEAD.into(),
                target: "main".into(),
                decision: "approve".into(),
                body: "".into(),
            },
            Action::Merge {
                number: 7,
                head: HEAD.into(),
                target: "main".into(),
                method: if p == Provider::Github {
                    "squash"
                } else {
                    "project"
                }
                .into(),
            },
        ];
        for action in actions {
            let request = s.request(&repo, action);
            let result = run(&s, &server, &repo, request.clone()).await.unwrap();
            assert_eq!(result.status, "succeeded", "{result:?}");
            assert_eq!(result.number, Some(7));
            assert!(result.url.starts_with(&repo.web_url));
            let count = server.fixture.writes.load(Ordering::SeqCst);
            assert_eq!(
                run(&s, &server, &repo, request).await.unwrap().remote_id,
                result.remote_id
            );
            assert_eq!(server.fixture.writes.load(Ordering::SeqCst), count);
        }
    }
    let calls = server.fixture.calls.lock().unwrap();
    let writes: Vec<_> = calls.iter().filter(|c| c.0 != "GET").collect();
    assert_eq!(writes.len(), 8);
    assert_eq!(writes[0].1, "/repos/acme/lumo/pulls");
    assert_eq!(
        writes[0].3,
        json!({"title":"修复","body":"说明","head":"topic","base":"main","draft":true})
    );
    assert_eq!(writes[1].1, "/repos/acme/lumo/issues/7/comments");
    assert_eq!(
        writes[2].3,
        json!({"commit_id":HEAD,"event":"APPROVE","body":""})
    );
    assert_eq!(writes[3].0, "PUT");
    assert_eq!(writes[3].3, json!({"sha":HEAD,"merge_method":"squash"}));
    assert_eq!(writes[4].1, "/projects/acme%2Fnested%2Flumo/merge_requests");
    assert_eq!(writes[4].3["title"], "Draft: 修复");
    assert_eq!(writes[6].3, json!({"sha":HEAD}));
    assert_eq!(
        writes[7].3,
        json!({"sha":HEAD,"auto_merge":false,"should_remove_source_branch":false})
    );
    assert!(writes[..4].iter().all(|c| c.2 == "Bearer synthetic-secret"));
    assert!(writes[4..].iter().all(|c| c.2 == "synthetic-secret"));
}
#[tokio::test]
async fn concurrent_same_id_sends_once_and_conflicting_content_is_rejected() {
    let s = Sandbox::new();
    let server = server().await;
    *server.fixture.mode.lock().unwrap() = "slow".into();
    let repo = Repository::parse("https://github.com/acme/lumo").unwrap();
    let r = s.request(
        &repo,
        Action::Comment {
            number: 7,
            body: "一次".into(),
        },
    );
    let (a, b) = tokio::join!(
        run(&s, &server, &repo, r.clone()),
        run(&s, &server, &repo, r.clone())
    );
    let (a, b) = (a.unwrap(), b.unwrap());
    assert_eq!(a.command_id, b.command_id);
    assert_eq!(server.fixture.writes.load(Ordering::SeqCst), 1);
    let mut conflict = r;
    conflict.action = Action::Comment {
        number: 7,
        body: "其他".into(),
    };
    assert!(run(&s, &server, &repo, conflict)
        .await
        .unwrap_err()
        .contains("不同操作"));
    let history = history(&s.store, &repo).unwrap();
    assert_eq!(history.len(), 1);
    assert_eq!(history[0].status, "succeeded");
}
#[tokio::test]
async fn accepted_then_lost_and_invalid_receipts_stay_uncertain_after_restart_without_resend() {
    let s = Sandbox::new();
    let server = server().await;
    let repo = Repository::parse("https://github.com/acme/lumo").unwrap();
    for mode in ["lost", "invalid", "large", "500", "502", "302", "202"] {
        *server.fixture.mode.lock().unwrap() = mode.into();
        let r = s.request(
            &repo,
            Action::Comment {
                number: 7,
                body: "发出后中断".into(),
            },
        );
        let receipt = run(&s, &server, &repo, r.clone()).await.unwrap();
        assert_eq!(receipt.status, "uncertain", "{mode} {receipt:?}");
        assert!(!receipt.message.contains("synthetic"));
        let before = server.fixture.writes.load(Ordering::SeqCst);
        let reopened = HostStore::open(&s.root.join("host-runtime")).unwrap();
        reopened.recover_interrupted().unwrap();
        assert_eq!(
            journal::existing(&reopened, &r).unwrap().unwrap().status,
            "uncertain"
        );
        assert_eq!(
            run(&s, &server, &repo, r.clone()).await.unwrap().status,
            "uncertain"
        );
        let ack = acknowledge(&reopened, &r.command_id).unwrap();
        assert!(ack.acknowledged_at.is_some());
        assert_eq!(ack.status, "uncertain");
        assert_eq!(
            run(&s, &server, &repo, r).await.unwrap().status,
            "uncertain"
        );
        assert_eq!(server.fixture.writes.load(Ordering::SeqCst), before);
    }
    assert!(!server
        .fixture
        .calls
        .lock()
        .unwrap()
        .iter()
        .any(|c| c.1.contains("must-not-follow")));
}
#[tokio::test]
async fn definite_rejections_versions_and_account_revocation_do_not_resend_or_leak() {
    let s = Sandbox::new();
    let server = server().await;
    let repo = Repository::parse("https://github.com/acme/lumo").unwrap();
    for mode in [
        "401",
        "403",
        "404",
        "405",
        "409",
        "412",
        "400",
        "422",
        "429",
        "not-merged",
    ] {
        *server.fixture.mode.lock().unwrap() = mode.into();
        let r = s.request(
            &repo,
            Action::Merge {
                number: 7,
                head: HEAD.into(),
                target: "main".into(),
                method: "merge".into(),
            },
        );
        let receipt = run(&s, &server, &repo, r.clone()).await.unwrap();
        assert_eq!(receipt.status, "rejected", "{mode} {receipt:?}");
        assert!(!receipt.message.contains("synthetic"));
        run(&s, &server, &repo, r).await.unwrap();
    }
    let before = server.fixture.writes.load(Ordering::SeqCst);
    for mode in ["stale", "retarget"] {
        *server.fixture.mode.lock().unwrap() = mode.into();
        let r = s.request(
            &repo,
            Action::Merge {
                number: 7,
                head: HEAD.into(),
                target: "main".into(),
                method: "merge".into(),
            },
        );
        assert!(run(&s, &server, &repo, r)
            .await
            .unwrap_err()
            .contains("已变化"));
    }
    *server.fixture.mode.lock().unwrap() = "".into();
    let r = s.request(
        &repo,
        Action::Comment {
            number: 7,
            body: "不应发出".into(),
        },
    );
    *server.fixture.revoke.lock().unwrap() = Some((s.root.clone(), Provider::Github));
    assert!(run(&s, &server, &repo, r)
        .await
        .unwrap_err()
        .contains("断开"));
    let r = s.request(
        &repo,
        Action::Comment {
            number: 7,
            body: "旧账号".into(),
        },
    );
    s.auth(Provider::Github);
    assert!(run(&s, &server, &repo, r)
        .await
        .unwrap_err()
        .contains("已变化"));
    assert_eq!(server.fixture.writes.load(Ordering::SeqCst), before);
}
#[test]
fn journal_dispatch_survives_process_recovery_and_completion_keeps_private_evidence() {
    let s = Sandbox::new();
    let repo = Repository::parse("https://github.com/acme/lumo").unwrap();
    let r = s.request(
        &repo,
        Action::Comment {
            number: 7,
            body: "private-comment-not-in-journal".into(),
        },
    );
    let (mut receipt, new) = journal::dispatch(&s.store, &r, &repo, "alice").unwrap();
    assert!(new);
    assert_eq!(s.store.recover_interrupted().unwrap(), 1);
    let host = s.store.get(&r.command_id).unwrap().unwrap();
    assert_eq!(host.result["status"], "uncertain");
    let output = std::fs::read(s.store.identity()).unwrap();
    assert!(!String::from_utf8_lossy(&output).contains("private-comment-not-in-journal"));
    let reopened = HostStore::open(&s.root.join("host-runtime")).unwrap();
    assert!(!journal::dispatch(&reopened, &r, &repo, "alice").unwrap().1);
    receipt.status = "succeeded".into();
    receipt.remote_id = Some("123".into());
    journal::finish(&reopened, &mut receipt).unwrap();
    assert_eq!(
        reopened.get(&r.command_id).unwrap().unwrap().status,
        "succeeded"
    );
    assert!(journal::finish(&reopened, &mut receipt).is_err());
    assert!(acknowledge(&reopened, &r.command_id).is_err());
}
#[test]
fn provider_capabilities_inputs_and_remote_identities_are_strict() {
    let gh = Repository::parse("https://github.com/acme/lumo").unwrap();
    let gl = Repository::parse("https://gitlab.com/acme/nested/lumo").unwrap();
    for source in [
        "a:other",
        "../main",
        "main\nother",
        "-x",
        "a@{b",
        "/main",
        "a//b",
    ] {
        assert!(Action::Create {
            title: "x".into(),
            body: "".into(),
            source: source.into(),
            target: "main".into(),
            draft: false
        }
        .validate(&gh)
        .is_err());
    }
    let mut review = Action::Review {
        number: 7,
        head: HEAD.into(),
        target: "main".into(),
        decision: "request_changes".into(),
        body: "补测试".into(),
    };
    assert!(review.validate(&gh).is_ok());
    assert!(review.validate(&gl).is_err());
    let (_, _, body) = mapping::request(&gh, &review).unwrap();
    assert_eq!(body["event"], "REQUEST_CHANGES");
    assert!(mapping::verify(&gh,&review,"alice",&json!({"id":123,"state":"CHANGES_REQUESTED","commit_id":HEAD,"html_url":"https://github.com/other/repo/pull/7#pullrequestreview-123"})).unwrap_err().uncertain);
    if let Action::Review { decision, body, .. } = &mut review {
        *decision = "approve".into();
        *body = "".into();
    }
    assert!(review.validate(&gl).is_ok());
    assert!(
        mapping::verify(
            &gl,
            &review,
            "alice",
            &json!({"iid":7,"id":123,"approved_by":[{"user":{"username":"other"}}]})
        )
        .unwrap_err()
        .uncertain
    );
}

#[test]
#[ignore = "launched by the process-exit parent with an isolated journal"]
fn write_process_child() {
    let Some(root) = std::env::var_os("LUMO_FORGE_WRITE_CHILD_ROOT") else {
        return;
    };
    let root = std::path::PathBuf::from(root);
    let request: WriteRequest =
        serde_json::from_slice(&std::fs::read(root.join("request.json")).unwrap()).unwrap();
    let repo = Repository::parse(&request.repository_url).unwrap();
    let store = HostStore::open(&root.join("host-runtime")).unwrap();
    if let Some(receipt) = journal::existing(&store, &request).unwrap() {
        assert_eq!(receipt.status, "uncertain");
        return;
    }
    let reader = Reader::fixture(
        repo.provider,
        std::env::var("LUMO_FORGE_WRITE_CHILD_URL").unwrap(),
        "synthetic-secret".into(),
    );
    tokio::runtime::Runtime::new()
        .unwrap()
        .block_on(execute_with(&root, &store, request, &repo, &reader, None))
        .unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn kill_after_remote_acceptance_recovers_uncertainty_and_child_restart_does_not_post_again() {
    let s = Sandbox::new();
    let server = server().await;
    *server.fixture.mode.lock().unwrap() = "hold".into();
    let repo = Repository::parse("https://github.com/acme/lumo").unwrap();
    let request = s.request(
        &repo,
        Action::Comment {
            number: 7,
            body: "accepted-before-process-exit".into(),
        },
    );
    std::fs::write(
        s.root.join("request.json"),
        serde_json::to_vec(&request).unwrap(),
    )
    .unwrap();
    let (_, module) = module_path!().split_once("::").unwrap();
    let test = format!("{module}::write_process_child");
    let child = || {
        std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", &test, "--ignored", "--nocapture"])
            .env("LUMO_FORGE_WRITE_CHILD_ROOT", &s.root)
            .env("LUMO_FORGE_WRITE_CHILD_URL", &server.base)
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .unwrap()
    };
    let mut active = child();
    let mut accepted = false;
    for _ in 0..250 {
        if server.fixture.writes.load(Ordering::SeqCst) == 1 {
            accepted = true;
            break;
        }
        if let Some(status) = active.try_wait().unwrap() {
            panic!("writer exited before acceptance: {status}");
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    active.kill().unwrap();
    active.wait().unwrap();
    assert!(accepted, "child never dispatched");
    let reopened = HostStore::open(&s.root.join("host-runtime")).unwrap();
    assert_eq!(reopened.recover_interrupted().unwrap(), 1);
    let receipt = journal::existing(&reopened, &request).unwrap().unwrap();
    assert_eq!(receipt.status, "uncertain");
    assert!(receipt.remote_id.is_none());
    let mut restarted = child();
    let status = restarted.wait().unwrap();
    assert!(status.success());
    assert_eq!(server.fixture.writes.load(Ordering::SeqCst), 1);
    assert_eq!(history(&reopened, &repo).unwrap().len(), 1);
}
