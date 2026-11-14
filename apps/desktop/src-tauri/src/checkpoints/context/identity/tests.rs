use super::*;

struct Fixture {
    root: std::path::PathBuf,
    request: RunRequest,
    auth: std::path::PathBuf,
}
impl Fixture {
    fn new() -> Self {
        let root =
            std::env::temp_dir().join(format!("lumo-restore-identity-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        let cli = root.join("cli");
        fs::write(&cli, b"original cli fixture").unwrap();
        let mut request: RunRequest = serde_json::from_value(json!({"runId":"task","sessionId":"chat","cwd":root,"prompt":"","agent":{"id":"codex","name":"Codex","command":cli,"args":[],"protocol":"codex","instanceId":uuid::Uuid::new_v4().to_string()}})).unwrap();
        request.state_root = Some(root.join("state").to_string_lossy().into());
        let (_, account) = crate::agent_storage::prepare_agent(
            Path::new(request.state_root.as_ref().unwrap()),
            &request.agent,
        )
        .unwrap()
        .unwrap();
        let auth = account.join("auth.json");
        fs::write(&auth, br#"{"auth_mode":"chatgpt","tokens":{"account_id":"account-one","access_token":"first","refresh_token":"first"},"last_refresh":"first"}"#).unwrap();
        Self {
            root,
            request,
            auth,
        }
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

#[test]
fn refresh_of_same_account_is_accepted_but_account_switch_is_rejected() {
    let f = Fixture::new();
    let saved = capture(&f.request, None);
    verify(&saved, &f.request, None).unwrap();
    fs::write(&f.auth, br#"{"auth_mode":"chatgpt","tokens":{"account_id":"account-one","access_token":"refreshed","refresh_token":"refreshed"},"last_refresh":"later"}"#).unwrap();
    verify(&saved, &f.request, None).unwrap();
    fs::write(&f.auth, br#"{"auth_mode":"chatgpt","tokens":{"account_id":"account-two","access_token":"refreshed"}}"#).unwrap();
    assert!(verify(&saved, &f.request, None)
        .unwrap_err()
        .contains("已改变"));
}

#[test]
fn cli_replacement_launcher_script_change_and_configuration_change_are_rejected() {
    let mut f = Fixture::new();
    let script = f.root.join("launcher.js");
    fs::write(&script, "original").unwrap();
    f.request.agent.args = vec!["launcher.js".into()];
    let saved = capture(&f.request, None);
    fs::write(&script, "changed script").unwrap();
    assert!(verify(&saved, &f.request, None).is_err());
    let saved = capture(&f.request, None);
    fs::write(
        &f.request.agent.command,
        "new executable with different bytes",
    )
    .unwrap();
    assert!(verify(&saved, &f.request, None).is_err());
    let saved = capture(&f.request, None);
    fs::write(
        f.auth.parent().unwrap().join("config.toml"),
        "model='changed'",
    )
    .unwrap();
    assert!(verify(&saved, &f.request, None).is_err());
}

#[test]
fn configured_model_binds_actual_key_without_requiring_native_login_or_persisting_key() {
    let mut f = Fixture::new();
    f.request.profile = Some(serde_json::from_value(json!({"id":"custom","name":"Custom","model":"test","baseUrl":"https://example.test/v1","protocol":"openai"})).unwrap());
    fs::remove_file(&f.auth).unwrap();
    let saved = capture(&f.request, Some("synthetic-private-model-key"));
    verify(&saved, &f.request, Some("synthetic-private-model-key")).unwrap();
    assert!(verify(&saved, &f.request, Some("replacement-key")).is_err());
    assert!(verify(&saved, &f.request, None).is_err());
    let raw = serde_json::to_string(&saved).unwrap();
    assert!(!raw.contains("synthetic-private-model-key"));
    assert!(!raw.contains("example.test"));
}

#[test]
fn absent_invalid_and_unknown_auth_formats_do_not_become_anonymous_equal_identities() {
    let f = Fixture::new();
    fs::remove_file(&f.auth).unwrap();
    let saved = capture(&f.request, None);
    assert!(verify(&saved, &f.request, None).is_err());
    fs::write(&f.auth, b"not json").unwrap();
    assert!(capture(&f.request, None).digest.is_none());
    fs::write(&f.auth, br#"{"new_auth_format":{"token":"first"}}"#).unwrap();
    let saved = capture(&f.request, None);
    verify(&saved, &f.request, None).unwrap();
    fs::write(&f.auth, br#"{"new_auth_format":{"token":"second"}}"#).unwrap();
    assert!(verify(&saved, &f.request, None).is_err());
}

#[test]
fn oversized_config_and_nonregular_auth_are_rejected_with_bounded_reads() {
    let f = Fixture::new();
    fs::write(
        f.auth.parent().unwrap().join("config.toml"),
        vec![b'x'; 4 * 1024 * 1024 + 1],
    )
    .unwrap();
    assert!(capture(&f.request, None).digest.is_none());
    fs::remove_file(f.auth.parent().unwrap().join("config.toml")).unwrap();
    fs::remove_file(&f.auth).unwrap();
    fs::create_dir(&f.auth).unwrap();
    assert!(capture(&f.request, None).digest.is_none());
}
