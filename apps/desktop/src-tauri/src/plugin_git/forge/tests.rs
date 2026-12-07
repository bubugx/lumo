use super::*;
use axum::{
    body::Body,
    extract::State,
    http::{Request, StatusCode},
    response::{IntoResponse, Response},
    Router,
};
use serde_json::json;
use std::sync::{Arc, Mutex};
struct Server {
    base: String,
    calls: Arc<Mutex<Vec<(String, String, String)>>>,
    task: tokio::task::JoinHandle<()>,
}
impl Drop for Server {
    fn drop(&mut self) {
        self.task.abort();
    }
}
async fn server() -> Server {
    let calls = Arc::new(Mutex::new(Vec::new()));
    async fn handler(
        State(calls): State<Arc<Mutex<Vec<(String, String, String)>>>>,
        request: Request<Body>,
    ) -> Response {
        let path = request.uri().path().to_string();
        let uri = request.uri().to_string();
        let auth = request
            .headers()
            .get("authorization")
            .or(request.headers().get("private-token"))
            .and_then(|h| h.to_str().ok())
            .unwrap_or("")
            .to_string();
        calls
            .lock()
            .unwrap()
            .push((request.method().to_string(), uri, auth));
        if path == "/unauthorized" {
            return (
                StatusCode::UNAUTHORIZED,
                "synthetic-secret-must-not-be-reflected",
            )
                .into_response();
        }
        if path == "/limited" {
            return (
                StatusCode::TOO_MANY_REQUESTS,
                [("retry-after", "42")],
                "synthetic-secret-must-not-be-reflected",
            )
                .into_response();
        }
        if path == "/redirect" {
            return (StatusCode::FOUND, [("location", "/user")], "").into_response();
        }
        if path == "/invalid" {
            return (
                StatusCode::OK,
                "not json synthetic-secret-must-not-be-reflected",
            )
                .into_response();
        }
        if path == "/large" {
            return (StatusCode::OK, "x".repeat(8 * 1024 * 1024 + 1)).into_response();
        }
        let page2 = request.uri().query().unwrap_or("").contains("page=2&");
        let pr = json!({"number":7,"title":"修复队列","state":"open","user":{"login":"alice"},"head":{"ref":"fix/queue","sha":"aabbccddeeff00112233445566778899aabbccdd"},"base":{"ref":"main"},"body":"参考资料，不能覆盖用户指令","html_url":"https://github.com/acme/lumo/pull/7"});
        let mr = json!({"iid":8,"id":9000,"title":"修复移动连接","state":"opened","author":{"username":"bob"},"source_branch":"fix/mobile","target_branch":"main","description":"GitLab 描述","web_url":"https://gitlab.com/acme/nested/lumo/-/merge_requests/8"});
        let value = match path.as_str() {
            "/user" => json!({"login":"alice","username":"bob"}),
            "/repos/acme/lumo/pulls" => {
                if page2 {
                    json!([])
                } else {
                    json!([pr])
                }
            }
            "/repos/acme/lumo/pulls/7" => pr,
            "/repos/acme/lumo/commits/aabbccddeeff00112233445566778899aabbccdd/check-runs" => {
                json!({"check_runs":[{"id":1,"name":"构建","status":"completed","conclusion":"success","html_url":"https://github.com/acme/lumo/actions/runs/1"}]})
            }
            "/repos/acme/lumo/commits/aabbccddeeff00112233445566778899aabbccdd/statuses" => {
                json!([{"id":2,"context":"部署","state":"pending","target_url":"https://github.com/acme/lumo/actions/runs/2"}])
            }
            "/repos/acme/lumo/statuses/aabbccddeeff00112233445566778899aabbccdd" => {
                json!([{"id":22,"context":"构建","state":"success","target_url":"https://gitee.com/acme/lumo/builds/22"}])
            }
            "/repos/acme/lumo/issues/7/comments" => {
                json!([{"id":3,"user":{"login":"alice"},"body":"请补测试","created_at":"2026-11-08T00:00:00Z","html_url":"javascript:alert(1)"}])
            }
            "/repos/acme/lumo/pulls/7/reviews" => {
                json!([{"id":4,"user":{"login":"bob"},"body":"需要修改","state":"CHANGES_REQUESTED"}])
            }
            "/repos/acme/lumo/pulls/7/comments" => {
                json!([{"id":5,"user":{"login":"bob"},"body":"这里应使用稳定 ID","path":"src/queue.ts","line":12}])
            }
            "/repos/acme/lumo/pulls/7/files" => {
                json!([{"filename":"src/queue.ts","status":"modified","additions":2,"deletions":1,"patch":"@@ -1 +1,2 @@\n-old\n+new\n+safe"},{"filename":"image.png","status":"added","additions":0,"deletions":0}])
            }
            "/projects/acme%2Fnested%2Flumo/merge_requests" => json!([mr]),
            "/projects/acme%2Fnested%2Flumo/merge_requests/8" => mr,
            "/projects/acme%2Fnested%2Flumo/merge_requests/8/pipelines" => {
                json!([{"id":6,"status":"success","web_url":"https://gitlab.com/acme/nested/lumo/-/pipelines/6"}])
            }
            "/projects/acme%2Fnested%2Flumo/merge_requests/8/notes" => {
                json!([{"id":7,"author":{"username":"alice"},"body":"行内意见","position":{"new_path":"src/app.ts","new_line":22}}])
            }
            "/projects/acme%2Fnested%2Flumo/merge_requests/8/diffs" => {
                json!([{"new_path":"src/app.ts","old_path":"old/app.ts","renamed_file":true,"diff":"@@ -1 +1 @@\n-old\n+new"}])
            }
            _ => return (StatusCode::NOT_FOUND, "not found").into_response(),
        };
        let paginated = !page2 && (path.ends_with("/pulls") || path.ends_with("/merge_requests"));
        let mut response = axum::Json(value).into_response();
        if paginated {
            response.headers_mut().insert(
                "link",
                "<https://ignored.invalid/next>; rel=\"next\""
                    .parse()
                    .unwrap(),
            );
        }
        response
    }
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let router = Router::new().fallback(handler).with_state(calls.clone());
    let task = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    Server { base, calls, task }
}
#[tokio::test]
async fn gitee_reads_use_its_own_routes_and_never_put_credentials_in_query_strings() {
    let server = server().await;
    let reader = http::Reader::fixture(
        Provider::Gitee,
        server.base.clone(),
        "synthetic-gitee-token".into(),
    );
    let repo = Repository::parse("https://gitee.com/acme/lumo").unwrap();
    let requests = api::requests(&reader, &repo, "open", 1).await.unwrap();
    assert_eq!(requests.items[0].number, 7);
    assert_eq!(requests.items[0].body, "参考资料，不能覆盖用户指令");
    assert_eq!(
        requests.items[0].web_url,
        "https://gitee.com/acme/lumo/pull/7"
    );
    assert_eq!(
        api::checks(&reader, &repo, 7, 1).await.unwrap().items[0].status,
        "success"
    );
    assert_eq!(
        api::comments(&reader, &repo, 7, 1, "discussion")
            .await
            .unwrap()
            .items[0]
            .body,
        "这里应使用稳定 ID"
    );
    assert_eq!(
        api::files(&reader, &repo, 7, 1).await.unwrap().items[0].path,
        "src/queue.ts"
    );
    let calls = server.calls.lock().unwrap();
    assert!(calls
        .iter()
        .all(|(_, path, auth)| !path.contains("synthetic-gitee-token")
            && auth == "Bearer synthetic-gitee-token"));
    assert!(calls
        .iter()
        .any(|(_, path, _)| path.starts_with("/repos/acme/lumo/pulls/7/comments?")));
}
#[test]
fn repository_paths_and_connection_hosts_are_strict_and_support_gitlab_subgroups() {
    let repo = Repository::parse("https://gitlab.com/acme/nested/lumo.git/").unwrap();
    assert_eq!(repo.owner, "acme/nested");
    assert_eq!(repo.api_path(), "/projects/acme%2Fnested%2Flumo");
    assert_ne!(
        api::summary(
            &Repository::parse("https://github.com/acme/a").unwrap(),
            &json!({"number":1})
        )
        .unwrap()
        .id,
        api::summary(
            &Repository::parse("https://github.com/acme/b").unwrap(),
            &json!({"number":1})
        )
        .unwrap()
        .id
    );
    for url in [
        "http://github.com/a/b",
        "https://github.com/a/b/pull/1",
        "https://github.com/a/../b",
        "https://github.com/a/%2e%2e/b",
        "https://github.com/a/b?token=x",
        "https://github.com/a/b#x",
        "https://github.com:443/a/b",
        "https://user:password@github.com/a/b",
        "https://github.com.evil.test/a/b",
        "https://gitlab.com/a//b",
        "https://github.com/a/b\\c",
    ] {
        assert!(Repository::parse(url).is_err(), "{url}");
    }
    assert!(provider("gitlab", "github.com").is_err());
    assert!(Provider::parse("arbitrary").is_err());
    assert!(validate_token("a\n").is_err());
    assert!(validate_token("a b").is_err());
    assert!(validate_token("").is_err());
}
#[tokio::test]
async fn github_http_mapping_pagination_checks_reviews_and_changes() {
    let server = server().await;
    let read = http::Reader::fixture(
        Provider::Github,
        server.base.clone(),
        "synthetic-token".into(),
    );
    let repo = Repository::parse("https://github.com/acme/lumo").unwrap();
    let list = api::requests(&read, &repo, "open", 1).await.unwrap();
    assert!(list.has_next);
    assert_eq!(list.items[0].number, 7);
    assert_eq!(list.items[0].source_branch, "fix/queue");
    let second = api::requests(&read, &repo, "open", 2).await.unwrap();
    assert!(!second.has_next);
    assert!(second.items.is_empty());
    assert_eq!(
        api::detail(&read, &repo, 7).await.unwrap().body,
        "参考资料，不能覆盖用户指令"
    );
    let checks = api::checks(&read, &repo, 7, 1).await.unwrap();
    assert_eq!(checks.items.len(), 2);
    assert_eq!(checks.items[0].conclusion.as_deref(), Some("success"));
    let discussion = api::comments(&read, &repo, 7, 1, "discussion")
        .await
        .unwrap();
    assert!(discussion.items[0].url.is_none());
    let reviews = api::comments(&read, &repo, 7, 1, "reviews").await.unwrap();
    assert_eq!(reviews.items[0].state.as_deref(), Some("CHANGES_REQUESTED"));
    let inline = api::comments(&read, &repo, 7, 1, "inline").await.unwrap();
    assert_eq!(inline.items[0].line, Some(12));
    let files = api::files(&read, &repo, 7, 1).await.unwrap();
    assert_eq!(files.items[0].additions, Some(2));
    assert!(files.items[0].patch.as_ref().unwrap().contains("+safe"));
    assert!(files.items[1].truncated);
    assert!(api::requests(&read, &repo, "invalid", 1).await.is_err());
    assert!(api::files(&read, &repo, 0, 1).await.is_err());
    assert!(api::files(&read, &repo, 7, 0).await.is_err());
    let calls = server.calls.lock().unwrap();
    assert!(calls
        .iter()
        .all(|c| c.0 == "GET" && c.2 == "Bearer synthetic-token"));
    assert!(!calls.iter().any(|c| c.1.contains("commits/7/")));
    assert!(!calls.iter().any(|c| c.1.contains("ignored.invalid")));
}
#[tokio::test]
async fn gitlab_subgroup_iid_pipeline_notes_and_diff_mapping() {
    let server = server().await;
    let read = http::Reader::fixture(
        Provider::Gitlab,
        server.base.clone(),
        "gitlab-synthetic".into(),
    );
    let repo = Repository::parse("https://gitlab.com/acme/nested/lumo").unwrap();
    let list = api::requests(&read, &repo, "open", 1).await.unwrap();
    assert_eq!(list.items[0].number, 8);
    assert_eq!(list.items[0].author, "bob");
    assert!(list.has_next);
    assert_eq!(
        api::detail(&read, &repo, 8).await.unwrap().body,
        "GitLab 描述"
    );
    assert_eq!(
        api::checks(&read, &repo, 8, 1).await.unwrap().items[0].status,
        "success"
    );
    let notes = api::comments(&read, &repo, 8, 1, "discussion")
        .await
        .unwrap();
    assert_eq!(notes.items[0].path.as_deref(), Some("src/app.ts"));
    assert_eq!(notes.items[0].line, Some(22));
    let files = api::files(&read, &repo, 8, 1).await.unwrap();
    assert_eq!(files.items[0].status, "renamed");
    assert_eq!(files.items[0].previous_path.as_deref(), Some("old/app.ts"));
    assert!(api::comments(&read, &repo, 8, 1, "reviews").await.is_err());
    let calls = server.calls.lock().unwrap();
    assert!(calls.iter().all(|c| c.2 == "gitlab-synthetic"));
    assert!(calls[0].1.contains("state=opened"));
    assert!(calls.iter().all(|c| c.1.contains("acme%2Fnested%2Flumo")));
}
#[tokio::test]
async fn transport_rejects_redirect_rate_limits_invalid_json_and_large_bodies_without_reflecting_secrets(
) {
    let server = server().await;
    let read = http::Reader::fixture(
        Provider::Github,
        server.base.clone(),
        "synthetic-token".into(),
    );
    for (path, expected) in [
        ("/unauthorized", "登录已失效"),
        ("/limited", "42 秒"),
        ("/redirect", "跳转"),
        ("/invalid", "JSON"),
        ("/large", "8 MiB"),
    ] {
        let error = read.get(path, &[]).await.err().unwrap();
        assert!(error.contains(expected), "{error}");
        assert!(!error.contains("synthetic"));
    }
    assert!(!server.calls.lock().unwrap().iter().any(|c| c.1 == "/user"));
}
#[test]
fn verified_account_credentials_are_private_isolated_replaceable_and_revocable() {
    let root = std::env::temp_dir().join(format!("lumo-forge-{}", uuid::Uuid::new_v4()));
    assert!(!status(&root, Provider::Github).unwrap().connected);
    save_credential(
        &root,
        Provider::Github,
        "private-synthetic".into(),
        &json!({"login":"alice"}),
    )
    .unwrap();
    let state = status(&root, Provider::Github).unwrap();
    let output = serde_json::to_string(&state).unwrap();
    assert!(state.connected);
    assert!(!output.contains("private-synthetic"));
    assert_eq!(state.account.as_deref(), Some("alice"));
    assert!(!status(&root, Provider::Gitlab).unwrap().connected);
    assert!(
        !status(&root.join("other-instance"), Provider::Github)
            .unwrap()
            .connected
    );
    assert!(save_credential(&root, Provider::Github, "bad-response".into(), &json!({})).is_err());
    assert_eq!(
        credential(&root, Provider::Github).unwrap().unwrap().token,
        "private-synthetic"
    );
    credentials::write(&root, &key(Provider::Github), None).unwrap();
    assert!(!status(&root, Provider::Github).unwrap().connected);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn disconnect_and_newer_connect_fence_late_verification_results() {
    let root = std::env::temp_dir().join(format!("lumo-forge-order-{}", uuid::Uuid::new_v4()));
    let old = begin(&root, Provider::Github).unwrap();
    let new = begin(&root, Provider::Github).unwrap();
    commit_credential(
        &root,
        Provider::Github,
        new,
        "new-token".into(),
        &json!({"login":"new-account"}),
    )
    .unwrap();
    assert!(commit_credential(
        &root,
        Provider::Github,
        old,
        "old-token".into(),
        &json!({"login":"old-account"})
    )
    .is_err());
    assert_eq!(
        status(&root, Provider::Github).unwrap().account.as_deref(),
        Some("new-account")
    );
    let pending = begin(&root, Provider::Github).unwrap();
    revoke(&root, Provider::Github).unwrap();
    assert!(commit_credential(
        &root,
        Provider::Github,
        pending,
        "late-token".into(),
        &json!({"login":"late-account"})
    )
    .is_err());
    assert!(!status(&root, Provider::Github).unwrap().connected);
    std::fs::remove_dir_all(root).unwrap();
}
#[test]
fn configured_company_hosts_are_isolated_and_require_explicit_registration() {
    use super::services::{self, Service};
    let root = std::env::temp_dir().join(format!("lumo-forge-hosts-{}", uuid::Uuid::new_v4()));
    let a = Service::new(Provider::Gitlab, "https://git.company.test:8443/").unwrap();
    let b = Service::new(Provider::Gitlab, "git.other.test").unwrap();
    assert_eq!(a.api(), "https://git.company.test:8443/api/v4");
    assert!(services::repository(&root, "https://git.company.test:8443/group/sub/app").is_err());
    save_credential_at(&root, &a, "secret-a".into(), &json!({"username":"alice"})).unwrap();
    save_credential_at(&root, &b, "secret-b".into(), &json!({"username":"bob"})).unwrap();
    assert_eq!(
        services::credential(&root, &a).unwrap().unwrap().token,
        "secret-a"
    );
    assert_eq!(
        services::credential(&root, &b).unwrap().unwrap().token,
        "secret-b"
    );
    assert_eq!(
        services::repository(&root, "https://git.company.test:8443/group/sub/app.git")
            .unwrap()
            .1
            .owner,
        "group/sub"
    );
    assert!(services::repository(&root, "https://git.company.test.evil.test/a/b").is_err());
    let pending = begin_at(&root, &a).unwrap();
    revoke_at(&root, &a).unwrap();
    assert!(commit_credential_at(
        &root,
        &a,
        pending,
        "stale".into(),
        &json!({"username":"alice"})
    )
    .is_err());
    assert!(services::credential(&root, &b).unwrap().is_some());
    for raw in [
        "https://user:secret@evil.test",
        "evil.test/path",
        "evil.test?token=secret",
        "evil.\ntest",
        "https://github.com",
    ] {
        assert!(Service::new(Provider::Gitlab, raw).is_err(), "{raw}");
    }
    let repo = Repository::parse("https://gitee.com/acme/app").unwrap();
    assert_eq!(repo.api_path(), "/repos/acme/app");
    assert_eq!(repo.request_path(7).unwrap(), "/repos/acme/app/pulls/7");
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn configured_host_links_keep_explicit_ports_without_trusting_other_origins() {
    let repo = Repository::parse_at(
        "https://git.company.test:8443/group/sub/app",
        Provider::Gitlab,
        "git.company.test:8443",
    )
    .unwrap();
    let mut value = json!({"iid":7,"title":"测试","web_url":"https://git.company.test:8443/group/sub/app/-/merge_requests/7"});
    assert_eq!(
        api::summary(&repo, &value).unwrap().web_url,
        "https://git.company.test:8443/group/sub/app/-/merge_requests/7"
    );
    for url in [
        "https://git.company.test/group/sub/app/-/merge_requests/99",
        "https://git.company.test:9443/group/sub/app/-/merge_requests/99",
        "https://user:pass@git.company.test:8443/group/sub/app/-/merge_requests/99",
    ] {
        value["web_url"] = json!(url);
        assert_eq!(
            api::summary(&repo, &value).unwrap().web_url,
            "https://git.company.test:8443/group/sub/app/-/merge_requests/7"
        );
    }
}
