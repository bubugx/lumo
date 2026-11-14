use super::*;
use rusqlite::params;
const RESOURCE: &str = "http://127.0.0.1:3773/mcp";
const CALLBACK: &str = "http://127.0.0.1:54321/callback?existing=1";
const VERIFIER: &str = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~";
#[test]
fn native_callback_edit_revokes_grants_pending_and_codes_before_accepting_new_exact_uri() {
    let s = Sandbox::new();
    let tokens = s.tokens("lumo:read");
    let pending = s.start("lumo:read");
    let code = s.code("lumo:read");
    let next = "http://127.0.0.1:54321/callback/new-nonce";
    assert!(update_client(
        &s.store,
        &s.client.id,
        vec!["https://*.example/callback".into()]
    )
    .is_err());
    assert!(authenticate(&s.store, &tokens.access_token, RESOURCE).is_ok());
    let client = update_client(&s.store, &s.client.id, vec![next.into()]).unwrap();
    assert_eq!(client.id, s.client.id);
    assert!(authenticate(&s.store, &tokens.access_token, RESOURCE).is_err());
    assert!(poll(&s.store, &pending.id, &pending.poll_secret).is_err());
    assert!(exchange(&s.store, &code, &client.id, CALLBACK, RESOURCE, VERIFIER).is_err());
    assert!(begin(
        &s.store,
        &client.id,
        CALLBACK,
        RESOURCE,
        "lumo:read",
        &URL_SAFE_NO_PAD.encode(Sha256::digest(VERIFIER.as_bytes())),
        "S256",
        "state"
    )
    .is_err());
    let p = begin(
        &s.store,
        &client.id,
        next,
        RESOURCE,
        "lumo:read",
        &URL_SAFE_NO_PAD.encode(Sha256::digest(VERIFIER.as_bytes())),
        "S256",
        "state",
    )
    .unwrap();
    approve(&s.store, &p.id, vec![s.project.clone()], "lumo:read", "ask").unwrap();
    let code = match poll(&s.store, &p.id, &p.poll_secret).unwrap() {
        Poll::Ready { code, .. } => code,
        _ => panic!(),
    };
    assert!(exchange(&s.store, &code, &client.id, next, RESOURCE, VERIFIER).is_ok());
}
struct Sandbox {
    root: std::path::PathBuf,
    store: HostStore,
    client: Client,
    project: Project,
}
impl Sandbox {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!("lumo-control-auth-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(root.join("project")).unwrap();
        let root = std::fs::canonicalize(root).unwrap();
        let store = HostStore::open(&root.join("host-runtime")).unwrap();
        initialize(&store).unwrap();
        let client = register(&store, "本机测试客户端", vec![CALLBACK.into()]).unwrap();
        let project = Project {
            id: "project-a".into(),
            name: "验收项目".into(),
            root: root.join("project").to_string_lossy().into(),
            file_path: None,
        };
        Self {
            root,
            store,
            client,
            project,
        }
    }
    fn start(&self, scope: &str) -> Started {
        begin(
            &self.store,
            &self.client.id,
            CALLBACK,
            RESOURCE,
            scope,
            &URL_SAFE_NO_PAD.encode(Sha256::digest(VERIFIER.as_bytes())),
            "S256",
            "user-state-123",
        )
        .unwrap()
    }
    fn code(&self, scope: &str) -> String {
        let p = self.start(scope);
        approve(&self.store, &p.id, vec![self.project.clone()], scope, "ask").unwrap();
        match poll(&self.store, &p.id, &p.poll_secret).unwrap() {
            Poll::Ready { code, .. } => code,
            _ => panic!("not approved"),
        }
    }
    fn tokens(&self, scope: &str) -> Tokens {
        exchange(
            &self.store,
            &self.code(scope),
            &self.client.id,
            CALLBACK,
            RESOURCE,
            VERIFIER,
        )
        .unwrap()
    }
}
impl Drop for Sandbox {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}
#[test]
fn explicit_consent_preserves_exact_callback_state_projects_scopes_and_permission_ceiling() {
    let s = Sandbox::new();
    let p = s.start("lumo:read lumo:execute lumo:read");
    assert!(matches!(
        poll(&s.store, &p.id, &p.poll_secret).unwrap(),
        Poll::Waiting
    ));
    let pending = list_pending(&s.store).unwrap();
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].redirect_uri, CALLBACK);
    assert_eq!(pending[0].scopes, vec!["lumo:execute", "lumo:read"]);
    assert!(approve(
        &s.store,
        &p.id,
        vec![s.project.clone()],
        "lumo:files",
        "full"
    )
    .is_err());
    assert!(approve(&s.store, &p.id, vec![], "lumo:read", "ask").is_err());
    approve(&s.store, &p.id, vec![s.project.clone()], "lumo:read", "ask").unwrap();
    assert!(list_pending(&s.store).unwrap().is_empty());
    assert!(approve(
        &s.store,
        &p.id,
        vec![s.project.clone()],
        "lumo:read",
        "full"
    )
    .is_err());
    let code = match poll(&s.store, &p.id, &p.poll_secret).unwrap() {
        Poll::Ready {
            code,
            state,
            redirect_uri,
        } => {
            assert_eq!(state, "user-state-123");
            assert_eq!(redirect_uri, CALLBACK);
            code
        }
        _ => panic!(),
    };
    assert!(poll(&s.store, &p.id, &p.poll_secret).is_err());
    let tokens = exchange(&s.store, &code, &s.client.id, CALLBACK, RESOURCE, VERIFIER).unwrap();
    assert_eq!(tokens.expires_in, 300);
    let context = authenticate(&s.store, &tokens.access_token, RESOURCE).unwrap();
    assert_eq!(context.grant.projects, vec![s.project.clone()]);
    assert_eq!(context.grant.permission_mode, "ask");
    assert_eq!(context.grant.scopes, vec!["lumo:read"]);
    assert_eq!(
        recheck_on(&s.store.connection().unwrap(), &context, "lumo:execute")
            .unwrap_err()
            .error,
        "insufficient_scope"
    );
}
#[test]
fn wrong_pkce_redirect_client_resource_and_unsupported_flows_do_not_consume_the_code() {
    let s = Sandbox::new();
    let code = s.code("lumo:read");
    for (client, redirect, resource, verifier) in [
        ("other", CALLBACK, RESOURCE, VERIFIER),
        (
            s.client.id.as_str(),
            "http://127.0.0.1:54321/callback",
            RESOURCE,
            VERIFIER,
        ),
        (
            s.client.id.as_str(),
            CALLBACK,
            "https://other.example/mcp",
            VERIFIER,
        ),
        (s.client.id.as_str(), CALLBACK, RESOURCE, "wrong"),
    ] {
        assert!(exchange(&s.store, &code, client, redirect, resource, verifier).is_err());
    }
    assert!(exchange(&s.store, &code, &s.client.id, CALLBACK, RESOURCE, VERIFIER).is_ok());
    for endpoint in [
        "http://192.168.1.2/mcp",
        "http://localhost.evil.test/mcp",
        "https://user:pass@host/mcp",
        "https://host/mcp#secret",
        "https://host/mcp?x=1",
        "https://host/other",
        "file:///tmp/mcp",
    ] {
        assert!(resource(endpoint).is_err(), "{endpoint}");
    }
    assert!(register(
        &s.store,
        "wildcard",
        vec!["https://*.example/callback".into()]
    )
    .is_err());
    assert!(begin(
        &s.store,
        &s.client.id,
        CALLBACK,
        RESOURCE,
        "lumo:read",
        "plain-verifier",
        "plain",
        "s"
    )
    .is_err());
    assert!(begin(
        &s.store,
        &s.client.id,
        "https://foreign.example/callback",
        RESOURCE,
        "lumo:read",
        &"a".repeat(43),
        "S256",
        "s"
    )
    .is_err());
    assert!(begin(
        &s.store,
        &s.client.id,
        CALLBACK,
        RESOURCE,
        "lumo:admin",
        &"a".repeat(43),
        "S256",
        "s"
    )
    .is_err());
}
#[test]
fn refresh_rotates_reduces_permissions_and_replay_revokes_both_old_and_new_access() {
    let s = Sandbox::new();
    let first = s.tokens("lumo:read lumo:execute");
    let context = authenticate(&s.store, &first.access_token, RESOURCE).unwrap();
    assert!(refresh(
        &s.store,
        &first.refresh_token,
        &s.client.id,
        RESOURCE,
        Some("lumo:files")
    )
    .is_err());
    let second = refresh(
        &s.store,
        &first.refresh_token,
        &s.client.id,
        RESOURCE,
        Some("lumo:read"),
    )
    .unwrap();
    assert_ne!(first.refresh_token, second.refresh_token);
    assert_ne!(first.access_token, second.access_token);
    assert_eq!(second.scope, "lumo:read");
    assert_eq!(
        recheck_on(&s.store.connection().unwrap(), &context, "lumo:execute")
            .unwrap_err()
            .error,
        "insufficient_scope"
    );
    assert!(authenticate(&s.store, &second.access_token, RESOURCE).is_ok());
    assert!(refresh(&s.store, &first.refresh_token, &s.client.id, RESOURCE, None).is_err());
    for token in [&first.access_token, &second.access_token] {
        assert!(authenticate(&s.store, token, RESOURCE).is_err());
    }
    assert!(refresh(
        &s.store,
        &second.refresh_token,
        &s.client.id,
        RESOURCE,
        None
    )
    .is_err());
    assert!(audit(&s.store)
        .unwrap()
        .iter()
        .any(|a| a.action == "token.refresh_reuse"));
}
#[test]
fn code_replay_revokes_its_family_and_reopen_keeps_tokens_consumed() {
    let s = Sandbox::new();
    let code = s.code("lumo:read");
    let tokens = exchange(&s.store, &code, &s.client.id, CALLBACK, RESOURCE, VERIFIER).unwrap();
    let reopened = HostStore::open(&s.root.join("host-runtime")).unwrap();
    initialize(&reopened).unwrap();
    assert!(authenticate(&reopened, &tokens.access_token, RESOURCE).is_ok());
    assert!(exchange(&reopened, &code, &s.client.id, CALLBACK, RESOURCE, VERIFIER).is_err());
    assert!(authenticate(&reopened, &tokens.access_token, RESOURCE).is_err());
    assert!(list_grants(&reopened).unwrap()[0].revoked_at.is_some());
}
#[test]
fn raw_tokens_codes_poll_secrets_and_pkce_verifiers_are_absent_from_database_and_audit() {
    let s = Sandbox::new();
    let p = s.start("lumo:read");
    approve(&s.store, &p.id, vec![s.project.clone()], "lumo:read", "ask").unwrap();
    let code = match poll(&s.store, &p.id, &p.poll_secret).unwrap() {
        Poll::Ready { code, .. } => code,
        _ => panic!(),
    };
    let tokens = exchange(&s.store, &code, &s.client.id, CALLBACK, RESOURCE, VERIFIER).unwrap();
    let audit = serde_json::to_string(&audit(&s.store).unwrap()).unwrap();
    for entry in std::fs::read_dir(s.root.join("host-runtime"))
        .unwrap()
        .flatten()
    {
        if entry.path().is_file() {
            let bytes = std::fs::read(entry.path()).unwrap();
            let raw = String::from_utf8_lossy(&bytes);
            for secret in [
                &tokens.access_token,
                &tokens.refresh_token,
                &code,
                &p.poll_secret,
                &VERIFIER.to_string(),
            ] {
                assert!(!raw.contains(secret));
                assert!(!audit.contains(secret));
            }
        }
    }
}
#[test]
fn denied_expired_and_revoked_client_requests_cannot_become_grants() {
    let s = Sandbox::new();
    let p = s.start("lumo:read");
    deny(&s.store, &p.id).unwrap();
    assert!(matches!(
        poll(&s.store, &p.id, &p.poll_secret).unwrap(),
        Poll::Denied { .. }
    ));
    assert!(approve(&s.store, &p.id, vec![s.project.clone()], "lumo:read", "ask").is_err());
    let p = s.start("lumo:read");
    let db = s.store.connection().unwrap();
    let mut pending = store::pending_on(&db, &p.id).unwrap();
    pending.expires_at = 0;
    store::save_pending(&db, &pending).unwrap();
    assert!(poll(&s.store, &p.id, &p.poll_secret).is_err());
    assert!(approve(&s.store, &p.id, vec![s.project.clone()], "lumo:read", "ask").is_err());
    let code = s.code("lumo:read");
    let tokens = s.tokens("lumo:read");
    let p = s.start("lumo:read");
    revoke_client(&s.store, &s.client.id).unwrap();
    assert!(poll(&s.store, &p.id, &p.poll_secret).is_err());
    assert!(exchange(&s.store, &code, &s.client.id, CALLBACK, RESOURCE, VERIFIER).is_err());
    assert!(authenticate(&s.store, &tokens.access_token, RESOURCE).is_err());
    assert!(begin(
        &s.store,
        &s.client.id,
        CALLBACK,
        RESOURCE,
        "lumo:read",
        &"a".repeat(43),
        "S256",
        "s"
    )
    .is_err());
}
#[test]
fn expiry_is_checked_for_code_access_refresh_and_absolute_grant_lifetime() {
    let s = Sandbox::new();
    let code = s.code("lumo:read");
    let db = s.store.connection().unwrap();
    let mut c = store::code_on(&db, &hash(&code)).unwrap();
    c.expires_at = 0;
    db.execute(
        "UPDATE control_oauth_codes SET document=?2 WHERE hash=?1",
        params![hash(&code), serde_json::to_string(&c).unwrap()],
    )
    .unwrap();
    assert!(exchange(&s.store, &code, &s.client.id, CALLBACK, RESOURCE, VERIFIER).is_err());
    let tokens = s.tokens("lumo:read");
    let context = authenticate(&s.store, &tokens.access_token, RESOURCE).unwrap();
    db.execute(
        "UPDATE control_oauth_tokens SET expires_at=0 WHERE hash=?1",
        [hash(&tokens.access_token)],
    )
    .unwrap();
    assert!(authenticate(&s.store, &tokens.access_token, RESOURCE).is_err());
    assert!(recheck_on(&db, &context, "lumo:read").is_err());
    let mut g = store::grant_on(&db, &context.grant.id).unwrap();
    g.expires_at = 0;
    store::save_grant(&db, &g).unwrap();
    assert!(refresh(
        &s.store,
        &tokens.refresh_token,
        &s.client.id,
        RESOURCE,
        None
    )
    .is_err());
}
#[test]
fn concurrent_refresh_has_one_issuer_then_revokes_the_family_on_reuse() {
    let s = Sandbox::new();
    let tokens = s.tokens("lumo:read");
    let barrier = std::sync::Arc::new(std::sync::Barrier::new(3));
    let mut threads = Vec::new();
    for _ in 0..2 {
        let store = s.store.clone();
        let token = tokens.refresh_token.clone();
        let id = s.client.id.clone();
        let barrier = barrier.clone();
        threads.push(std::thread::spawn(move || {
            barrier.wait();
            refresh(&store, &token, &id, RESOURCE, None)
        }));
    }
    barrier.wait();
    let results: Vec<_> = threads.into_iter().map(|t| t.join().unwrap()).collect();
    assert_eq!(results.iter().filter(|r| r.is_ok()).count(), 1);
    let issued = results
        .into_iter()
        .find_map(std::result::Result::ok)
        .unwrap();
    assert!(authenticate(&s.store, &issued.access_token, RESOURCE).is_err());
}
#[test]
fn dispatch_recheck_and_revoke_share_the_same_sqlite_ordering() {
    let s = Sandbox::new();
    let token = s.tokens("lumo:read");
    let context = authenticate(&s.store, &token.access_token, RESOURCE).unwrap();
    let mut db = s.store.connection().unwrap();
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .unwrap();
    assert!(recheck_on(&tx, &context, "lumo:read").is_ok());
    let (started, ready) = std::sync::mpsc::channel();
    let store = s.store.clone();
    let id = context.grant.id.clone();
    let thread = std::thread::spawn(move || {
        started.send(()).unwrap();
        revoke(&store, &id).unwrap();
    });
    ready.recv().unwrap();
    // Dispatch admission and its audit can commit together before revocation.
    store::audit_on(&tx, Some(&context.grant.id), &s.client.id, "test.dispatch").unwrap();
    tx.commit().unwrap();
    thread.join().unwrap();
    assert_eq!(
        recheck_on(&db, &context, "lumo:read").unwrap_err().error,
        "invalid_token"
    );
    let records = audit(&s.store).unwrap();
    let dispatched = records
        .iter()
        .find(|r| r.action == "test.dispatch")
        .unwrap();
    let revoked = records
        .iter()
        .find(|r| r.action == "grant.revoked")
        .unwrap();
    assert!(dispatched.id < revoked.id);
}
