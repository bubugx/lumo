use super::*;

#[tokio::test]
async fn codex_file_approval_shares_only_targets_with_host_and_ui() {
    let (process, mut events) = peer("codex", "cancel", None).await;
    let path = std::path::Path::new(&process.request.cwd).join("资料.txt");
    process
        .incoming(json!({"method":"item/started","params":{
            "threadId":"codex1","turnId":"turn1","item":{"id":"patch","type":"fileChange",
            "changes":[{"path":path,"kind":{"type":"add"},"diff":"private text"}]}
        }}))
        .await;
    process
        .incoming(
            json!({"id":17,"method":"item/fileChange/requestApproval","params":{
                "threadId":"codex1","turnId":"turn1","itemId":"patch","grantRoot":"docs","reason":"Review"
            }}),
        )
        .await;
    let event = timeout(Duration::from_secs(2), async {
        loop {
            let event = events.recv().await.unwrap();
            if event.kind == "approval" {
                break event.data;
            }
        }
    })
    .await
    .unwrap();
    let record = process.approvals.lock().await["17"].clone();
    let host = crate::remote_tasks::approval_data(&record);
    assert_eq!(host["title"], "apply_patch");
    assert_eq!(host["input"], event["input"]);
    assert_eq!(host["description"], "apply_patch (1/1)\n+ 资料.txt\nReview\ndocs");
    assert_eq!(host["input"]["fileChangePreview"], "apply_patch (1/1)\n+ 资料.txt");
    assert!(!host.to_string().contains("private text"));
    for (allow, decision) in [(false, "decline"), (true, "accept")] {
        let response = process
            .adapter
            .approval_response(&record, allow, None)
            .unwrap();
        assert_eq!(
            response,
            json!({"jsonrpc":"2.0","id":17,"result":{"decision":decision}})
        );
    }
    process.cancel.send_replace(true);
}
