use super::*;
use tokio::{
    io::{AsyncBufReadExt, BufReader},
    process::Command,
};
#[tokio::test]
async fn network_http_mcp_accepts_transport_but_never_reuses_an_oauth_token() {
    let url = "http://mcp.example.test:8080/tools";
    let server = json!({"url":url,"headers":{"X-Service-Key":"configured-value"}});
    let endpoint = transport_url(url).unwrap();
    assert_eq!(endpoint.scheme(), "http");
    assert!(checked(url).is_err());
    let root = Path::new(".");
    token_write(root, &account(&server), &json!({
        "access_token":"cached-token","expires_at":now()+3600
    }).to_string()).unwrap();
    let transport = client(url).unwrap();
    assert!(stored_token(root, &transport, &server).await.unwrap().is_none());
    let mut config = vec![server.clone()];
    assert!(inject(root, &mut config).await.is_empty());
    assert_eq!(config[0], server);
}

#[tokio::test]
async fn discovers_pkce_registers_handles_callback_refreshes_and_injects() {
    let mut child = Command::new("node")
        .arg(format!(
            "{}/tests/fixtures/mcp_oauth.mjs",
            env!("CARGO_MANIFEST_DIR")
        ))
        .stdout(std::process::Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .unwrap();
    let mut reader = BufReader::new(child.stdout.take().unwrap()).lines();
    let port = reader.next_line().await.unwrap().unwrap();
    let server = json!({"name":"fixture","url":format!("http://127.0.0.1:{port}/mcp")});
    assert_eq!(
        authorization_status(Path::new("."), &server).await.unwrap()["required"],
        true
    );
    let public = json!({"url":format!("http://127.0.0.1:{port}/public")});
    assert_eq!(
        authorization_status(Path::new("."), &public).await.unwrap()["required"],
        false
    );
    assert_eq!(
        authorization_status(Path::new("."), &json!({"command":"fixture"}))
            .await
            .unwrap()["required"],
        false
    );
    let endpoint = format!("http://127.0.0.1:{port}");
    let http = client(&endpoint).unwrap();
    assert!(inspect(Path::new("."), &server).await.unwrap_err().contains("需要授权"));
    assert_eq!(metadata(&http, &format!("{endpoint}/metrics")).await.unwrap()["registrations"], 0);
    assert!(discover_issuer(&http, &format!("{endpoint}/foreign")).await.unwrap_err().contains("不一致"));
    let result = connect(Path::new("."), &server, |url| {
        tokio::spawn(async move {
            let c = client(&url).unwrap();
            let response = c.get(url).send().await.unwrap();
            let redirect = response.headers()["location"].to_str().unwrap().to_string();
            let redirect_url = Url::parse(&redirect).unwrap();
            let _preconnect = tokio::net::TcpStream::connect(("127.0.0.1", redirect_url.port().unwrap())).await.unwrap();
            let response = tokio::time::timeout(Duration::from_secs(2), c.get(redirect).send()).await.unwrap().unwrap();
            assert_eq!(response.status(), 200);
        });
        Ok(())
    })
    .await
    .unwrap();
    assert_eq!(result["tools"], 1);
    assert_eq!(result["authenticated"], true);
    assert_eq!(result["toolList"].as_array().unwrap().len(), 1);
    assert_eq!(
        authorization_status(Path::new("."), &server).await.unwrap()["required"],
        false
    );
    let mut configs = vec![server.clone()];
    assert!(inject(Path::new("."), &mut configs).await.is_empty());
    assert_eq!(
        configs[0]["headers"]["Authorization"],
        "Bearer fixture-access"
    );
    let id = account(&server);
    let mut token: Value = serde_json::from_str(&token_read(Path::new("."), &id).unwrap()).unwrap();
    token["expires_at"] = json!(0);
    token_write(Path::new("."), &id, &token.to_string()).unwrap();
    let expired = json!({"name":"expired","url":format!("{endpoint}/expired")});
    token_write(Path::new("."), &account(&expired), &json!({"expires_at":0}).to_string()).unwrap();
    let mut configs = vec![expired, server.clone()];
    let skipped = inject(Path::new("."), &mut configs).await;
    assert!(skipped[0].contains("expired"));
    assert_eq!(configs.len(), 1);
    assert_eq!(configs[0]["headers"]["Authorization"], "Bearer fixture-access");
    token_write(Path::new("."), &id, &token.to_string()).unwrap();
    let result = connect(Path::new("."), &server, |_| {
        panic!("cached refresh should not open browser")
    })
    .await
    .unwrap();
    assert_eq!(result["tools"], 1);
    child.kill().await.unwrap();
}
#[tokio::test]
async fn rejects_wrong_state_until_valid_callback() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let job = tokio::spawn(async move { callback(listener, "correct").await });
    let c = client(&format!("http://127.0.0.1:{port}")).unwrap();
    c.get(format!(
        "http://127.0.0.1:{port}/callback?state=wrong&code=stolen"
    ))
    .send()
    .await
    .unwrap();
    c.get(format!(
        "http://127.0.0.1:{port}/callback?state=correct&code=valid"
    ))
    .send()
    .await
    .unwrap();
    assert_eq!(job.await.unwrap().unwrap(), "valid");
}

#[tokio::test]
async fn inventories_all_pages_over_http_and_legacy_sse_with_utf8() {
    let mut child=Command::new("node").arg(format!("{}/tests/fixtures/mcp_oauth.mjs",env!("CARGO_MANIFEST_DIR"))).stdout(std::process::Stdio::piped()).kill_on_drop(true).spawn().unwrap();
    let mut reader=BufReader::new(child.stdout.take().unwrap()).lines();let port=reader.next_line().await.unwrap().unwrap();
    let root=std::env::temp_dir().join(format!("lumo-inventory-{}",uuid::Uuid::new_v4()));std::fs::create_dir_all(&root).unwrap();
    for (kind,path) in [("http","paged"),("sse","events")] {
      let value=connect(&root,&json!({"type":kind,"url":format!("http://127.0.0.1:{port}/{path}")}),|_|Err("unexpected auth".into())).await.unwrap();
      assert_eq!(value["tools"],2);assert_eq!(value["toolList"][0]["description"],"中文工具");assert_eq!(value["toolList"][1]["name"],"second");
    }
    child.kill().await.unwrap();std::fs::remove_dir_all(root).unwrap();
}
