use super::*;
use tokio::{
    io::{AsyncBufReadExt, BufReader},
    process::Command,
};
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
    let result = connect(Path::new("."), &server, |url| {
        tokio::spawn(async move {
            let c = client(&url).unwrap();
            let response = c.get(url).send().await.unwrap();
            let redirect = response.headers()["location"].to_str().unwrap().to_string();
            c.get(redirect).send().await.unwrap();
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
    inject(Path::new("."), &mut configs).await.unwrap();
    assert_eq!(
        configs[0]["headers"]["Authorization"],
        "Bearer fixture-access"
    );
    let id = account(&server);
    let mut token: Value = serde_json::from_str(&token_read(Path::new("."), &id).unwrap()).unwrap();
    token["expires_at"] = json!(0);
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
