use super::*;
use axum::{body::Body, http::Response, routing::post, Json, Router};

#[tokio::test]
async fn a2a_status_updates_survive_final_answer_and_artifact_chunks() {
    for modern in [false, true] {
        let update = |state: &str, content: &str, final_event: bool| {
            let state = if modern {
                format!("TASK_STATE_{}", state.to_ascii_uppercase())
            } else {
                state.to_string()
            };
            let status = json!({"taskId":"task","contextId":"context","final":final_event,
                "status":{"state":state,"message":{"messageId":"reused-message","parts":[{"text":content}]}}});
            if modern {
                json!({"statusUpdate":status})
            } else {
                let mut status = status;
                status["kind"] = json!("status-update");
                status
            }
        };
        let artifact = |content: &str, append: bool, last: bool| {
            let artifact = json!({"taskId":"task","contextId":"context","append":append,"lastChunk":last,
                "artifact":{"artifactId":"report","parts":[{"text":content}]}});
            if modern {
                json!({"artifactUpdate":artifact})
            } else {
                let mut artifact = artifact;
                artifact["kind"] = json!("artifact-update");
                artifact
            }
        };
        let long_progress = format!("凭证 test-fixture-token 已脱敏。{}", "🙂".repeat(12_000));
        let boundary = "中".repeat(10_920);
        let frames = [
            update("working", "开始核对告警。", false),
            update("working", "开始核对告警。正在比较变更。", false),
            update("working", "开始核对告警。正在比较变更。", false),
            update("working", &long_progress, false),
            update("working", &format!("{long_progress}比对完成。"), false),
            artifact(&format!("{boundary}test-fixture-token"), false, false),
            artifact("报告结束。", true, true),
            update("completed", "最终结论：变更无关。", true),
        ];
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let router = Router::new().route(
            "/",
            post(move |Json(request): Json<Value>| async move {
                assert_eq!(
                    request["method"],
                    if modern {
                        "SendStreamingMessage"
                    } else {
                        "message/stream"
                    }
                );
                let stream = futures_util::stream::iter(frames.into_iter().map(move |frame| {
                    Ok::<_, std::convert::Infallible>(format!(
                        "data: {}\r\n\r\n",
                        json!({"jsonrpc":"2.0","id":request["id"],"result":frame})
                    ))
                }));
                Response::builder()
                    .header("content-type", "text/event-stream")
                    .body(Body::from_stream(stream))
                    .unwrap()
            }),
        );
        let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        let request: RunRequest = serde_json::from_value(json!({
            "runId":"a2a-stream","sessionId":"a2a-chat","cwd":std::env::temp_dir(),"prompt":"核对告警",
            "agent":{"id":"fixture-a2a","name":"A2A 测试","protocol":"a2a","command":"","args":[],
                "a2a":{"url":url,"version":if modern { "1.0" } else { "0.3" },"binding":"JSONRPC","streaming":true}}
        })).unwrap();
        let (send, receive) = mpsc::unbounded_channel();
        let process = launch_with_sink(
            request,
            Some("test-fixture-token".into()),
            String::new(),
            Arc::new(move |event| {
                let _ = send.send(event);
            }),
        )
        .await
        .unwrap();
        timeout(Duration::from_secs(10), execute(process.clone()))
            .await
            .unwrap()
            .unwrap();
        let events = collect(&process, receive, true).await;
        server.abort();

        let progress = events
            .iter()
            .filter(|event| event.kind == "thought")
            .collect::<Vec<_>>();
        assert_eq!(progress[0].data["text"], "开始核对告警。");
        assert_eq!(progress[1].data["text"], "正在比较变更。");
        assert_eq!(progress[0].data["id"], progress[1].data["id"]);
        assert_ne!(progress[1].data["id"], progress[2].data["id"]);
        let mut block_sizes = std::collections::HashMap::new();
        for event in &progress {
            *block_sizes
                .entry(event.data["id"].as_str().unwrap())
                .or_insert(0) += event.data["text"].as_str().unwrap().len();
        }
        assert!(block_sizes.values().all(|length| *length <= 16 * 1024));
        assert_eq!(
            progress[2..]
                .iter()
                .map(|event| event.data["text"].as_str().unwrap())
                .collect::<String>(),
            format!(
                "{}比对完成。",
                long_progress.replace("test-fixture-token", "[redacted]")
            )
        );
        let answer = events
            .iter()
            .filter(|event| event.kind == "text")
            .collect::<Vec<_>>();
        assert!(answer
            .iter()
            .all(|event| event.data["delta"] == true && event.data["id"] == "a2a-answer"));
        assert_eq!(
            answer
                .iter()
                .map(|event| event.data["text"].as_str().unwrap())
                .collect::<String>(),
            format!("{boundary}[redacted]报告结束。\n\n最终结论：变更无关。")
        );
        assert_eq!(
            events
                .iter()
                .find(|event| event.kind == "done")
                .unwrap()
                .data["status"],
            "completed"
        );
    }
}
