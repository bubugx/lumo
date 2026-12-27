use super::*;

#[tokio::test]
#[ignore = "Uses an explicitly supplied LUMO_QA_MODEL_KEY for a small real inference"]
async fn live_model_probe() {
    let key = std::env::var("LUMO_QA_MODEL_KEY").expect("supply test key through environment");
    let started = std::time::Instant::now();
    let p = profile("https://api.deepseek.com", "openai");
    let p = Profile {
        model: "deepseek-v4-pro".into(),
        ..p
    };
    let result = probe(&p, &key).await;
    println!(
        "live probe {} ms: {:?}",
        started.elapsed().as_millis(),
        result
    );
    assert!(result.is_ok(), "real model probe failed");
}
use axum::extract::Request;

const LUMO_SEARCH_TOOL: &str = "mcp__lumo_tools__tools_search";

#[tokio::test]
async fn direct_completion_reuses_gateway_adapter_and_rejects_partial_tools() {
    let (_cancel, stop) = watch::channel(false);
    for upstream in [Api::Chat, Api::Responses, Api::Messages] {
        let server = fixture(upstream, "hold_after_done").await;
        let direct = Direct::new(&profile(&server.url, upstream.label()), "upstream-secret", stop.clone()).unwrap();
        let text = Mutex::new(String::new());
        let response = tokio::time::timeout(Duration::from_secs(2), direct.complete(&request(Api::Chat, true), &|delta| {
            text.try_lock().unwrap().push_str(delta);
        })).await.unwrap().unwrap();
        let reply = &response["choices"][0]["message"];
        assert_eq!(reply["tool_calls"][0]["function"]["name"], "fetch_doc");
        assert_eq!(reply["content"].as_str().unwrap(), text.lock().await.as_str());
    }
    let server = fixture(Api::Chat, "done_without_finish").await;
    let direct = Direct::new(&profile(&server.url, "openai"), "upstream-secret", stop).unwrap();
    assert!(direct.complete(&request(Api::Chat, true), &|_| {}).await.is_err());
}

#[tokio::test]
async fn completed_streams_release_tools_without_waiting_for_http_eof() {
    for to in [Api::Chat, Api::Messages, Api::Responses] {
        for from in [Api::Chat, Api::Messages, Api::Responses] {
            let server = fixture(to, "hold_after_done").await;
            let gateway = Gateway::start(&profile(&server.url, to.label()), "upstream-secret")
                .await
                .unwrap();
            let response = reqwest::Client::builder()
                .no_proxy()
                .build()
                .unwrap()
                .post(format!("{}/{}", gateway.base_url, from.path()))
                .bearer_auth(&gateway.token)
                .json(&request(from, true))
                .send()
                .await
                .unwrap();
            let wire = tokio::time::timeout(Duration::from_secs(2), response.text())
                .await
                .expect("Agent was held waiting for HTTP EOF after the model's terminal frame")
                .unwrap();
            assert!(wire.contains("fetch_doc"), "{from:?} -> {to:?}: {wire}");
            assert!(wire.contains("call_fixture"));
            assert!(!wire.contains("model_bridge_error"));
            assert!(
                wire.contains("17") && wire.contains("9"),
                "usage must arrive before completion"
            );
        }
    }
}

#[tokio::test]
async fn done_sentinel_does_not_authorize_truncated_tool_calls() {
    let server = fixture(Api::Chat, "done_without_finish").await;
    let gateway = Gateway::start(&profile(&server.url, "openai"), "upstream-secret")
        .await
        .unwrap();
    let response = reqwest::Client::builder()
        .no_proxy()
        .build()
        .unwrap()
        .post(format!("{}/messages", gateway.base_url))
        .bearer_auth(&gateway.token)
        .json(&request(Api::Messages, true))
        .send()
        .await
        .unwrap();
    let wire = tokio::time::timeout(Duration::from_secs(2), response.text())
        .await
        .unwrap()
        .unwrap();
    assert!(wire.contains("完成事件前中断"));
    assert!(!wire.contains("\"type\":\"tool_use\""));
}

#[test]
fn sse_decoder_accepts_a_fragmented_bom_and_cr_only_frames_before_eof() {
    for separator in ["\r", "\n", "\r\n"] {
        let text =
            format!("\u{feff}data: 中文{separator}{separator}data: [DONE]{separator}{separator}");
        let mut frames = SseFrames::default();
        let mut result = vec![];
        for byte in text.as_bytes() {
            result.extend(frames.push(&[*byte]).unwrap());
        }
        assert_eq!(result, ["中文", "[DONE]"]);
        assert_eq!(frames.complete_through, text.len());
        assert!(frames.finish().unwrap().is_empty());
    }
}

#[test]
fn sse_decoder_preserves_fragmented_utf8_crlf_and_multiline_data() {
    let text = ": heartbeat\r\ndata: {\"text\":\"中文\",\r\ndata: \"ok\":true}\r\n\r\ndata: [DONE]";
    let mut frames = SseFrames::default();
    let mut result = vec![];
    for (index, byte) in text.as_bytes().iter().enumerate() {
        result.extend(frames.push(&[*byte]).unwrap());
        if index + 1 == ": heartbeat\r\n".len() {
            assert_eq!(frames.complete_through, index + 1);
        }
    }
    result.extend(frames.finish().unwrap());
    assert_eq!(result, vec!["{\"text\":\"中文\",\n\"ok\":true}", "[DONE]"]);
    assert!(terminal_event(&result[1], Api::Chat));
    assert!(!terminal_event(&result[1], Api::Messages));
}
struct Fixture {
    url: String,
    requests: Arc<Mutex<Vec<(String, Value, HeaderMap)>>>,
    task: JoinHandle<()>,
}
impl Drop for Fixture {
    fn drop(&mut self) {
        self.task.abort();
    }
}
async fn fixture(api: Api, mode: &str) -> Fixture {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/v1", listener.local_addr().unwrap());
    let requests = Arc::new(Mutex::new(vec![]));
    let seen = requests.clone();
    let mode = mode.to_owned();
    const BEARER_REQUIRED: &str =
        "Authentication required. Provide Wx-Ac-Ticket, Authorization Bearer, or X-Ac-Token header.";
    let app=Router::new().fallback(move |req:Request| {let seen=seen.clone();let mode=mode.clone();async move {
        let path=req.uri().path().to_owned();let headers=req.headers().clone();let bytes=axum::body::to_bytes(req.into_body(),LIMIT).await.unwrap();let body:Value=serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        let bearer = headers.get("authorization").is_some_and(|value| value == "Bearer upstream-secret");
        seen.lock().await.push((path.clone(),body.clone(),headers));
        if matches!(mode.as_str(), "bearer_gate" | "bearer_rejected") && !bearer {
            return error(StatusCode::UNAUTHORIZED,BEARER_REQUIRED)
        }
        if mode=="route_auth" && (!bearer || !path.ends_with(api.path())) {
            return error(StatusCode::UNAUTHORIZED,BEARER_REQUIRED)
        }
        if mode=="route_model_missing" {
            if path.ends_with("messages") {return error(StatusCode::UNAUTHORIZED,BEARER_REQUIRED)}
            if path.ends_with(api.path()) {return Json(json!({"error":{"type":"model_not_found","message":"模型不存在"}})).into_response()}
        }
        if mode=="invalid_key" {
            return (StatusCode::UNAUTHORIZED,Json(json!({"error":{"code":"invalid_api_key","message":"Authentication required. Invalid Bearer token."}}))).into_response()
        }
        if mode=="invalid_token_message" {
            return (StatusCode::UNAUTHORIZED,Json(json!({"error":{"message":"Authentication required. Invalid Bearer token."}}))).into_response()
        }
        if mode=="invalid_token_header" {
            return (StatusCode::UNAUTHORIZED,[("www-authenticate",r#"Bearer realm="models", error="invalid_token""#)],Json(json!({"message":"Authentication required"}))).into_response()
        }
        if mode=="soft_invalid_token" {
            return Json(json!({"error":{"code":"invalid_token","message":"Token expired"}})).into_response()
        }
        if mode=="rate_limit" {return (StatusCode::TOO_MANY_REQUESTS,[("retry-after","60")],"busy").into_response()}
        if mode=="soft_limit" {return Json(json!({"error":{"code":"rate_limit_error","message":"busy"}})).into_response()}
        if mode=="bearer_rejected" {return error(StatusCode::UNAUTHORIZED,"Invalid token")}
        if mode=="bearer_forbidden" {return error(StatusCode::FORBIDDEN,BEARER_REQUIRED)}
        if mode=="bearer_soft_error" {return Json(json!({"error":{"code":"authentication_error","message":BEARER_REQUIRED}})).into_response()}
        if mode=="auth" {return error(StatusCode::UNAUTHORIZED,"upstream-secret is invalid")}
        if mode=="forbidden" {return error(StatusCode::FORBIDDEN,"upstream-secret has no model access")}
        if mode=="html" {return ([("content-type","text/html")],"<html>proxy or login page</html>").into_response()}
        if mode=="empty" {return (StatusCode::BAD_GATEWAY,"").into_response()}
        if mode=="empty_answer" {return Json(json!({"choices":[{"message":{"content":""},"finish_reason":"length"}]})).into_response()}
        if mode=="soft_auth" {return Json(json!({"error":{"code":"authentication_error","message":"upstream-secret is invalid"}})).into_response()}
        if mode=="header_error" {return error(StatusCode::FORBIDDEN,"Invalid credentials: fixture-header-secret and fixture-bearer-secret")}
        if mode=="wrong_json" {return Json(json!({"ok":true,"data":[]})).into_response()}
        if mode=="soft_model_missing" {return Json(json!({"error":{"code":"model_not_found","message":"model not found"}})).into_response()}
        if mode=="empty_sse" {return ([("content-type","text/event-stream")],"").into_response()}
        if mode == "also_messages" && path.ends_with(Api::Messages.path()) {
            return Json(json!({
                "id":"msg-native","type":"message","role":"assistant","model":"configured-model",
                "content":[{"type":"text","text":"Native document accepted"}],
                "stop_reason":"end_turn","usage":{"input_tokens":2,"output_tokens":1}
            })).into_response();
        }
        if !path.ends_with(api.path()) {
            if mode=="soft_missing" {return Json(json!({"error":{"code":"not_found_error","message":"Not Found"}})).into_response()}
            return error(StatusCode::NOT_FOUND,"endpoint not found")
        }
        if mode=="model_missing" {return (StatusCode::NOT_FOUND,Json(json!({"error":{"code":"model_not_found","message":"model not found"}}))).into_response()}
        if mode=="message_json" {return Json(json!({"id":"msg-json","type":"message","role":"assistant","model":"configured-model","content":[{"type":"thinking","thinking":"vendor thought","signature":"signed-thought"},{"type":"text","text":"你好，Lumo"},{"type":"tool_use","id":"call-original","name":"fetch_doc","input":{"query":"资料"}}],"stop_reason":"tool_use","stop_sequence":null,"usage":{"input_tokens":17,"output_tokens":9}})).into_response()}
        if api==Api::Chat && body["stream"]==false {return Json(json!({"id":"chat-json","object":"chat.completion","choices":[{"index":0,"message":{"role":"assistant","content":"OK"},"finish_reason":"stop"}],"usage":{"prompt_tokens":2,"completion_tokens":1}})).into_response()}
        let name=match api {Api::Chat=>body["tools"][0]["function"]["name"].as_str(),Api::Responses=>body["tools"][0]["name"].as_str(),Api::Messages=>body["tools"][0]["name"].as_str()}.unwrap_or("fetch_doc");
        let name = if mode == "original_mcp_name" { LUMO_SEARCH_TOOL } else { name };
        let use_tools=body["tools"].as_array().is_some_and(|t|!t.is_empty());let args="{\"query\":\"中文资料\"}";
        let mut events=vec![];
        match api {
            Api::Chat=>{events.push(json!({"choices":[{"index":0,"delta":{"content":"你好，"},"finish_reason":null}]}));events.push(json!({"choices":[{"index":0,"delta":{"content":"Lumo"},"finish_reason":null}]}));if use_tools {events.push(json!({"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_fixture","function":{"name":name,"arguments":args}}]}}]}))}events.push(json!({"choices":[{"index":0,"delta":{},"finish_reason":if use_tools{"tool_calls"}else{"stop"}}],"usage":{"prompt_tokens":17,"completion_tokens":9}}));},
            Api::Messages=>{events.push(json!({"type":"message_start","message":{"usage":{"input_tokens":17}}}));events.push(json!({"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}));events.push(json!({"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"你好，Lumo"}}));events.push(json!({"type":"content_block_stop","index":0}));if use_tools {events.push(json!({"type":"content_block_start","index":1,"content_block":{"type":"tool_use","id":"call_fixture","name":name,"input":{}}}));events.push(json!({"type":"content_block_delta","index":1,"delta":{"type":"input_json_delta","partial_json":args}}));events.push(json!({"type":"content_block_stop","index":1}));}events.push(json!({"type":"message_delta","delta":{"stop_reason":if use_tools{"tool_use"}else{"end_turn"}},"usage":{"output_tokens":9}}));events.push(json!({"type":"message_stop"}));},
            Api::Responses=>{events.push(json!({"type":"response.output_text.delta","delta":"你好，Lumo"}));if use_tools {events.push(json!({"type":"response.output_item.added","output_index":1,"item":{"type":"function_call","call_id":"call_fixture","name":name,"arguments":""}}));events.push(json!({"type":"response.function_call_arguments.delta","output_index":1,"delta":args}));events.push(json!({"type":"response.output_item.done","output_index":1,"item":{"type":"function_call","call_id":"call_fixture","name":name,"arguments":args}}));}events.push(json!({"type":"response.completed","response":{"status":"completed","usage":{"input_tokens":17,"output_tokens":9}}}));},
        }
        if mode=="header_stream_error" {events.insert(0,json!({"error":{"message":"Invalid credentials: fixture-header-secret and fixture-bearer-secret"}}));}
        if mode=="truncated" || mode=="done_without_finish" {events.pop();}
        // Frame every byte separately, including multibyte Chinese characters.
        let mut wire=events.iter().map(|e|format!("data: {e}\r\n\r\n")).collect::<String>();
        if api==Api::Chat && ["hold_after_done", "done_without_finish"].contains(&mode.as_str()) {wire.push_str("data: [DONE]\r\n\r\n");}
        let chunks=wire.into_bytes().into_iter().map(|b|Ok::<_,Infallible>(Bytes::from(vec![b]))).collect::<Vec<_>>();
        let stream=stream::iter(chunks);
        let body=if ["hold_after_done", "done_without_finish"].contains(&mode.as_str()) {
            Body::from_stream(futures_util::StreamExt::chain(stream, stream::pending()))
        } else {Body::from_stream(stream)};
        ([("content-type","text/event-stream")],body).into_response()
    }});
    let task = tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    Fixture {
        url,
        requests,
        task,
    }
}

#[tokio::test]
async fn claude_uses_bearer_when_the_upstream_requires_it_before_routing() {
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    for (upstream_api, protocol) in [(Api::Chat, "auto"), (Api::Messages, "anthropic")] {
        let server = fixture(upstream_api, "bearer_gate").await;
        let config = profile(&server.url, protocol);
        for _ in 0..2 {
            let gateway = Gateway::start(&config, "upstream-secret").await.unwrap();
            let response = client
                .post(format!("{}/messages", gateway.base_url))
                .bearer_auth(&gateway.token)
                .json(&request(Api::Messages, true))
                .send()
                .await
                .unwrap();
            let status = response.status();
            let body = response.text().await.unwrap();
            assert_eq!(status, StatusCode::OK, "{body}");
            assert!(body.contains("message_stop"));
        }
        let records = server.requests.lock().await;
        let paths = records.iter().map(|entry| entry.0.as_str()).collect::<Vec<_>>();
        assert_eq!(paths, if upstream_api == Api::Chat {
            vec!["/v1/messages", "/v1/messages", "/v1/chat/completions", "/v1/chat/completions"]
        } else {
            vec!["/v1/messages", "/v1/messages", "/v1/messages"]
        });
        assert_eq!(records[0].2["x-api-key"], "upstream-secret");
        assert!(!records[0].2.contains_key("authorization"));
        for (_, _, headers) in &records[1..] {
            assert_eq!(headers["authorization"], "Bearer upstream-secret");
            assert!(!headers.contains_key("x-api-key"));
        }
        assert_eq!(records[1].2["anthropic-version"], "2023-06-01");
    }
}

#[tokio::test]
async fn a_rejected_bearer_does_not_retry_other_model_endpoints() {
    let server = fixture(Api::Chat, "bearer_rejected").await;
    let gateway = Gateway::start(&profile(&server.url, "auto"), "upstream-secret").await.unwrap();
    let response = reqwest::Client::builder().no_proxy().build().unwrap()
        .post(format!("{}/messages", gateway.base_url))
        .bearer_auth(&gateway.token)
        .json(&request(Api::Messages, true))
        .send().await.unwrap();
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
    assert!(response.text().await.unwrap().contains("Invalid token"));
    let records = server.requests.lock().await;
    assert_eq!(records.len(), 2);
    assert!(records.iter().all(|entry| entry.0 == "/v1/messages"));
}

#[tokio::test]
async fn claude_auto_detects_an_openai_endpoint_after_a_route_specific_auth_challenge() {
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    for api in [Api::Chat, Api::Responses] {
        let server = fixture(api, "route_auth").await;
        let config = profile(&server.url, "auto");
        // Use a fresh gateway first, before a model test or Codex can prime the cache.
        let gateway = Gateway::start(&config, "upstream-secret").await.unwrap();
        let response = client
            .post(format!("{}/messages", gateway.base_url))
            .bearer_auth(&gateway.token)
            .json(&request(Api::Messages, true))
            .send()
            .await
            .unwrap();
        let status = response.status();
        let reply = response.text().await.unwrap();
        assert_eq!(status, StatusCode::OK, "{reply}");
        assert!(reply.contains("message_stop"));

        let records = server.requests.lock().await;
        let paths: Vec<_> = records.iter().map(|record| record.0.as_str()).collect();
        let expected = if api == Api::Chat {
            vec!["/v1/messages", "/v1/messages", "/v1/chat/completions"]
        } else {
            vec![
                "/v1/messages",
                "/v1/messages",
                "/v1/chat/completions",
                "/v1/responses",
            ]
        };
        assert_eq!(paths, expected);
        assert_eq!(records[0].2["x-api-key"], "upstream-secret");
        assert!(records[1..]
            .iter()
            .all(|record| record.2["authorization"] == "Bearer upstream-secret"));
    }
}

#[tokio::test]
async fn model_errors_after_a_route_challenge_are_not_masked_by_the_first_401() {
    let server = fixture(Api::Chat, "route_model_missing").await;
    let config = profile(&format!("{}/messages", server.url), "auto");
    let error = probe(&config, "upstream-secret").await.unwrap_err();
    assert!(
        error.contains("HTTP 404") && error.contains("模型不存在"),
        "{error}"
    );
    let requests = server.requests.lock().await;
    let paths: Vec<_> = requests.iter().map(|record| record.0.as_str()).collect();
    assert_eq!(
        paths,
        ["/v1/messages", "/v1/messages", "/v1/chat/completions"]
    );
}

#[tokio::test]
async fn explicit_credential_rejections_return_401_without_retrying() {
    for mode in [
        "invalid_key",
        "soft_invalid_token",
        "invalid_token_header",
        "invalid_token_message",
    ] {
        let server = fixture(Api::Chat, mode).await;
        let error = probe(&profile(&server.url, "auto"), "upstream-secret")
            .await
            .unwrap_err();
        assert!(error.contains("HTTP 401"), "{mode}: {error}");
        assert_eq!(server.requests.lock().await.len(), 1, "{mode}");
    }
}

#[test]
fn string_credential_errors_are_unauthorized_without_guessing_unknown_error_codes() {
    for code in ["invalid_token", "invalid_api_key"] {
        assert_eq!(
            reported_status(&json!({"error":code})),
            StatusCode::UNAUTHORIZED
        );
    }
    assert_eq!(
        reported_status(&json!({"error":"404"})),
        StatusCode::BAD_GATEWAY
    );
    assert!(!headers_require_bearer(
        StatusCode::UNAUTHORIZED,
        &HeaderMap::new(),
        &json!({"message":"Authentication required. Bearer token has expired."})
    ));
}

#[tokio::test]
async fn full_api_urls_are_used_first_and_explicit_protocols_stay_pinned() {
    let server = fixture(Api::Chat, "route_auth").await;
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let url = format!("{}/chat/completions", server.url.trim_end_matches("/v1"));
    for (protocol, expected) in [
        ("auto", StatusCode::OK),
        ("anthropic", StatusCode::UNAUTHORIZED),
    ] {
        let gateway = Gateway::start(&profile(&url, protocol), "upstream-secret").await.unwrap();
        let response = client
            .post(format!("{}/messages", gateway.base_url))
            .bearer_auth(&gateway.token)
            .json(&request(Api::Messages, true))
            .send()
            .await
            .unwrap();
        let status = response.status();
        let body = response.text().await.unwrap();
        assert_eq!(status, expected, "{body}");
    }
    let records = server.requests.lock().await;
    let paths: Vec<_> = records.iter().map(|record| record.0.as_str()).collect();
    assert_eq!(paths, ["/chat/completions", "/messages", "/messages"]);
}

#[tokio::test]
async fn bearer_retries_require_an_explicit_http_401() {
    for (mode, status) in [
        ("bearer_forbidden", StatusCode::FORBIDDEN),
        ("bearer_soft_error", StatusCode::UNAUTHORIZED),
    ] {
        let server = fixture(Api::Chat, mode).await;
        let gateway = Gateway::start(&profile(&server.url, "auto"), "upstream-secret")
            .await
            .unwrap();
        let response = reqwest::Client::builder().no_proxy().build().unwrap()
            .post(format!("{}/messages", gateway.base_url))
            .bearer_auth(&gateway.token)
            .json(&request(Api::Messages, true))
            .send().await.unwrap();
        assert_eq!(response.status(), status);
        assert_eq!(server.requests.lock().await.len(), 1);
    }
}

#[tokio::test]
async fn claude_auto_detection_rejects_http_200_endpoint_errors_and_converts_the_working_api() {
    let server = fixture(Api::Chat, "soft_missing").await;
    let gateway = Gateway::start(&profile(&server.url, "auto"), "upstream-secret")
        .await
        .unwrap();
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    for streaming in [true, false] {
        let response = client
            .post(format!("{}/messages", gateway.base_url))
            .bearer_auth(&gateway.token)
            .json(&request(Api::Messages, streaming))
            .send()
            .await
            .unwrap();
        assert!(response.status().is_success());
        let wire = response.text().await.unwrap();
        assert!(wire.contains("你好") && wire.contains("Lumo"), "{wire}");
        assert!(
            wire.contains(if streaming {
                "message_stop"
            } else {
                "\"type\":\"message\""
            }),
            "{wire}"
        );
    }
    let records = server.requests.lock().await;
    assert_eq!(records.len(), 3);
    assert!(records[0].0.ends_with("messages"));
    assert!(records[1..]
        .iter()
        .all(|r| r.0.ends_with("chat/completions")));
}

#[tokio::test]
async fn http_200_auth_and_unrecognized_json_never_count_as_api_success_or_trigger_fallback() {
    for mode in ["soft_auth", "wrong_json", "soft_model_missing"] {
        let server = fixture(Api::Chat, mode).await;
        let p = profile(&server.url, "auto");
        let gateway = Gateway::start(&p, "upstream-secret").await.unwrap();
        let response = reqwest::Client::builder()
            .no_proxy()
            .build()
            .unwrap()
            .post(format!("{}/messages", gateway.base_url))
            .bearer_auth(&gateway.token)
            .json(&request(Api::Messages, false))
            .send()
            .await
            .unwrap();
        assert!(
            !response.status().is_success(),
            "{mode}: invalid JSON was exposed as HTTP 200"
        );
        assert!(!response.text().await.unwrap().contains("upstream-secret"));
        assert_eq!(server.requests.lock().await.len(), 1);
        assert!(cached_route(&p, "upstream-secret").is_none());
    }
}

#[tokio::test]
async fn complete_native_messages_are_streamed_without_retry_and_keep_vendor_blocks() {
    let server = fixture(Api::Messages, "message_json").await;
    let gateway = Gateway::start(&profile(&server.url, "anthropic"), "upstream-secret")
        .await
        .unwrap();
    let response = reqwest::Client::builder()
        .no_proxy()
        .build()
        .unwrap()
        .post(format!("{}/messages", gateway.base_url))
        .bearer_auth(&gateway.token)
        .json(&request(Api::Messages, true))
        .send()
        .await
        .unwrap();
    assert!(response.headers()["content-type"]
        .to_str()
        .unwrap()
        .contains("text/event-stream"));
    let wire = response.text().await.unwrap();
    assert!(wire.contains("message_start") && wire.contains("message_stop"));
    assert!(wire.contains("你好，Lumo") && wire.contains("signed-thought"));
    assert!(wire.contains("fetch_doc") && wire.contains("call-original"));
    assert_eq!(server.requests.lock().await.len(), 1);
}

#[tokio::test]
async fn native_empty_stream_is_an_error_and_never_poisoned_into_the_capability_cache() {
    let server = fixture(Api::Messages, "empty_sse").await;
    let p = profile(&server.url, "auto");
    let gateway = Gateway::start(&p, "upstream-secret").await.unwrap();
    let response = reqwest::Client::builder()
        .no_proxy()
        .build()
        .unwrap()
        .post(format!("{}/messages", gateway.base_url))
        .bearer_auth(&gateway.token)
        .json(&request(Api::Messages, true))
        .send()
        .await
        .unwrap();
    let wire = response.text().await.unwrap();
    assert!(wire.contains("model_bridge_error"), "{wire}");
    assert!(cached_route(&p, "upstream-secret").is_none());
    assert_eq!(server.requests.lock().await.len(), 1);
}
fn profile(url: &str, protocol: &str) -> Profile {
    Profile {
        id: "fixture".into(),
        name: "Fixture".into(),
        protocol: protocol.into(),
        base_url: url.into(),
        model: "configured-model".into(),
        has_key: true,
        headers: BTreeMap::new(),
    }
}
fn request(api: Api, streaming: bool) -> Value {
    let schema =
        json!({"type":"object","properties":{"query":{"type":"string"}},"required":["query"]});
    match api {
        Api::Chat => {
            json!({"model":"ignored-model","messages":[{"role":"system","content":"fixture system"},{"role":"user","content":[{"type":"text","text":"请查资料"},{"type":"image_url","image_url":{"url":"data:image/png;base64,AA=="}}]}],"tools":[{"type":"function","function":{"name":"fetch_doc","parameters":schema}}],"stream":streaming})
        }
        Api::Responses => {
            json!({"model":"ignored-model","instructions":"fixture system","input":[{"role":"user","content":[{"type":"input_text","text":"请查资料"},{"type":"input_image","image_url":"data:image/png;base64,AA=="}]}],"tools":[{"type":"function","name":"fetch_doc","parameters":schema}],"stream":streaming})
        }
        Api::Messages => {
            json!({"model":"ignored-model","system":"fixture system","messages":[{"role":"user","content":[{"type":"text","text":"请查资料"},{"type":"image","source":{"type":"base64","media_type":"image/png","data":"AA=="}}]}],"tools":[{"name":"fetch_doc","input_schema":schema}],"max_tokens":100,"stream":streaming})
        }
    }
}
#[tokio::test]
async fn every_cross_api_pair_streams_utf8_preserves_tools_images_and_usage() {
    for from in [Api::Chat, Api::Responses, Api::Messages] {
        for to in [Api::Chat, Api::Responses, Api::Messages] {
            if from == to {
                continue;
            }
            let server = fixture(to, "normal").await;
            let gateway = Gateway::start(&profile(&server.url, to.label()), "upstream-secret")
                .await
                .unwrap();
            let result = reqwest::Client::builder()
                .no_proxy()
                .build()
                .unwrap()
                .post(format!("{}/{}", gateway.base_url, from.path()))
                .bearer_auth(&gateway.token)
                .json(&request(from, true))
                .send()
                .await
                .unwrap();
            assert!(result.status().is_success());
            let wire = result.text().await.unwrap();
            assert!(wire.contains("你好"));
            assert!(wire.contains("Lumo"));
            assert!(wire.contains("fetch_doc"));
            assert!(!wire.contains("lumo_tool_"));
            assert!(wire.contains("call_fixture"));
            assert!(
                !wire.contains("response.failed"),
                "{from:?} -> {to:?}: {wire}"
            );
            let records = server.requests.lock().await;
            let (_, body, headers) = records.last().unwrap();
            assert_eq!(body["model"], "configured-model");
            let serialized = body.to_string();
            assert!(serialized.contains("fixture system"));
            assert!(serialized.contains("AA=="));
            assert!(serialized.contains("请查资料"));
            assert!(serialized.contains("lumo_tool_0"));
            assert!(!headers
                .values()
                .any(|h| h.to_str().unwrap_or("").contains(&gateway.token)));
            assert_eq!(
                headers
                    .get(if to == Api::Messages {
                        "x-api-key"
                    } else {
                        "authorization"
                    })
                    .unwrap()
                    .to_str()
                    .unwrap(),
                if to == Api::Messages {
                    "upstream-secret"
                } else {
                    "Bearer upstream-secret"
                }
            );
        }
    }
}
#[tokio::test]
async fn json_clients_get_complete_converted_reply_and_restored_tool_names() {
    let server = fixture(Api::Chat, "normal").await;
    let gateway = Gateway::start(&profile(&server.url, "openai"), "upstream-secret")
        .await
        .unwrap();
    for from in [Api::Responses, Api::Messages] {
        let result: Value = reqwest::Client::builder()
            .no_proxy()
            .build()
            .unwrap()
            .post(format!("{}/{}", gateway.base_url, from.path()))
            .bearer_auth(&gateway.token)
            .json(&request(from, false))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert!(result.to_string().contains("fetch_doc"), "{result}");
        assert!(result.to_string().contains("你好，Lumo"));
        assert_eq!(result["usage"]["input_tokens"], 17);
        assert_eq!(result["usage"]["output_tokens"], 9);
    }
}

#[tokio::test]
async fn claude_accepts_the_original_mcp_name_only_when_declared() {
    let server = fixture(Api::Chat, "original_mcp_name").await;
    let gateway = Gateway::start(&profile(&server.url, "openai"), "upstream-secret")
        .await
        .unwrap();
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    for streaming in [true, false] {
        for declared in [true, false] {
            let mut body = request(Api::Messages, streaming);
            if declared {
                body["tools"][0]["name"] = json!(LUMO_SEARCH_TOOL);
            }
            let response = client
                .post(format!("{}/messages", gateway.base_url))
                .bearer_auth(&gateway.token)
                .json(&body)
                .send()
                .await
                .unwrap();
            let status = response.status();
            let wire = response.text().await.unwrap();
            if declared {
                assert_eq!(status, StatusCode::OK, "{wire}");
                assert!(
                    wire.contains(&format!("\"name\":\"{LUMO_SEARCH_TOOL}\"")),
                    "{wire}"
                );
                assert!(
                    wire.contains("call_fixture") && wire.contains("中文资料"),
                    "{wire}"
                );
            } else {
                let expected = if streaming {
                    StatusCode::OK
                } else {
                    StatusCode::BAD_GATEWAY
                };
                assert_eq!(status, expected);
                assert!(
                    wire.contains(&format!("模型返回未声明的工具 {LUMO_SEARCH_TOOL}")),
                    "{wire}"
                );
                assert!(!wire.contains("\"type\":\"tool_use\""), "{wire}");
            }
        }
    }
}

#[test]
fn tool_aliases_do_not_shadow_original_names_and_ambiguous_originals_are_rejected() {
    let request = json!({"tools":[
        {"type":"function","name":"fetch_doc"},
        {"type":"function","name":"lumo_tool_0"},
        {"type":"namespace","name":"alpha","tools":[{"type":"function","name":"search"}]},
        {"type":"namespace","name":"beta","tools":[{"type":"function","name":"search"}]},
        {"type":"function","name":""}
    ]});
    let (_, catalog) = model_formats::normalize(&request, Api::Responses).unwrap();
    let emit_call = |name: &str, arguments: &str| {
        let mut reply = Reply::default();
        reply
            .accept(
                Api::Chat,
                &json!({"choices":[{"message":{"tool_calls":[{
                    "id":"action","function":{"name":name,"arguments":arguments}
                }]},"finish_reason":"tool_calls"}]}),
            )
            .unwrap();
        Emitter::new(Api::Responses, "fixture").json(&reply, &catalog)
    };

    assert_eq!(
        emit_call("lumo_tool_0", "{}").unwrap()["output"][0]["name"],
        "lumo_tool_0"
    );
    assert_eq!(
        emit_call(&catalog[0].name, "").unwrap()["output"][0]["name"],
        "fetch_doc"
    );
    assert_eq!(
        emit_call(&catalog[2].name, "{}").unwrap()["output"][0]["namespace"],
        "alpha"
    );
    assert_eq!(
        emit_call("beta.search", "{}").unwrap()["output"][0]["namespace"],
        "beta"
    );
    assert_eq!(
        emit_call("search", "{}").unwrap_err(),
        "模型返回的工具名称有歧义 search"
    );
    assert!(emit_call("", "{}").is_err());
    for arguments in ["null", "[]", "42", "\"fixture\""] {
        assert!(emit_call("fetch_doc", arguments).is_err());
    }
}

#[tokio::test]
async fn automatic_detection_uses_native_route_when_conversion_fails() {
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let mut messages = request(Api::Messages, false);
    messages["messages"][0]["content"][1] = json!({
        "type":"document", "source":{"type":"text","media_type":"text/plain","data":"fixture document"}
    });

    for (mode, protocol, status, attempted_native) in [
        ("also_messages", "auto", StatusCode::OK, true),
        ("normal", "auto", StatusCode::UNPROCESSABLE_ENTITY, true),
        ("also_messages", "responses", StatusCode::UNPROCESSABLE_ENTITY, false),
    ] {
        let server = fixture(Api::Responses, mode).await;
        let auto = profile(&server.url, "auto");
        let seed = Gateway::start(&auto, "upstream-secret").await.unwrap();
        let first = client
            .post(format!("{}/responses", seed.base_url))
            .bearer_auth(&seed.token)
            .json(&request(Api::Responses, true))
            .send()
            .await
            .unwrap();
        assert!(first.text().await.unwrap().contains("response.completed"));
        assert!(
            cached_route(&auto, "upstream-secret").is_some_and(|route| route.api == Api::Responses)
        );

        let gateway = Gateway::start(&profile(&server.url, protocol), "upstream-secret")
            .await
            .unwrap();
        let response = client
            .post(format!("{}/messages", gateway.base_url))
            .bearer_auth(&gateway.token)
            .json(&messages)
            .send()
            .await
            .unwrap();
        let actual_status = response.status();
        let body = response.text().await.unwrap();
        assert_eq!(actual_status, status, "{mode} {protocol}: {body}");
        if status == StatusCode::OK {
            assert!(body.contains("Native document accepted"), "{body}");
        } else {
            assert!(body.contains("不支持内容类型 document"), "{body}");
        }

        let requests = server.requests.lock().await;
        if attempted_native {
            assert_eq!(requests.len(), 2);
            assert!(requests[1].0.ends_with(Api::Messages.path()));
            assert_eq!(requests[1].1["messages"], messages["messages"]);
            assert_eq!(requests[1].1["tools"], messages["tools"]);
        } else {
            assert_eq!(requests.len(), 1);
        }
    }
}

#[tokio::test]
async fn automatic_detection_caches_success_and_never_retries_auth_or_missing_model() {
    let server = fixture(Api::Chat, "normal").await;
    let gateway = Gateway::start(&profile(&server.url, "auto"), "upstream-secret")
        .await
        .unwrap();
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    for _ in 0..2 {
        let r = client
            .post(format!("{}/responses", gateway.base_url))
            .bearer_auth(&gateway.token)
            .json(&request(Api::Responses, true))
            .send()
            .await
            .unwrap();
        assert!(r.text().await.unwrap().contains("response.completed"));
    }
    let records = server.requests.lock().await;
    assert_eq!(records.len(), 3);
    assert!(records[0].0.ends_with("responses"));
    assert!(records[1..]
        .iter()
        .all(|r| r.0.ends_with("chat/completions")));
    drop(records);
    // A fresh CLI process uses the known API without another failed probe.
    let fresh = Gateway::start(&profile(&server.url, "auto"), "upstream-secret")
        .await
        .unwrap();
    let r = client
        .post(format!("{}/messages", fresh.base_url))
        .bearer_auth(&fresh.token)
        .json(&request(Api::Messages, true))
        .send()
        .await
        .unwrap();
    assert!(r.text().await.unwrap().contains("message_stop"));
    assert_eq!(server.requests.lock().await.len(), 4);
    assert!(server
        .requests
        .lock()
        .await
        .last()
        .unwrap()
        .0
        .ends_with("chat/completions"));
    // Capability hints must never cross credential boundaries.
    assert!(cached_route(&profile(&server.url, "auto"), "other-key").is_none());
    for mode in ["auth", "model_missing"] {
        let s = fixture(Api::Responses, mode).await;
        let g = Gateway::start(&profile(&s.url, "auto"), "upstream-secret")
            .await
            .unwrap();
        let r = client
            .post(format!("{}/responses", g.base_url))
            .bearer_auth(&g.token)
            .json(&request(Api::Responses, true))
            .send()
            .await
            .unwrap();
        assert!(!r.status().is_success());
        let text = r.text().await.unwrap();
        assert!(!text.contains("upstream-secret"));
        assert_eq!(s.requests.lock().await.len(), 1);
    }
}
#[tokio::test]
async fn gateway_diagnostics_distinguish_local_and_upstream_auth_errors() {
    let root = std::env::temp_dir().join(format!("lumo-gateway-logs-{}", uuid::Uuid::new_v4()));
    let diagnostics = Diagnostics::new(root.clone());
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    for (mode, expected) in [
        ("auth", StatusCode::UNAUTHORIZED),
        ("soft_auth", StatusCode::UNAUTHORIZED),
        ("forbidden", StatusCode::FORBIDDEN),
    ] {
        let server = fixture(Api::Chat, mode).await;
        let gateway = Gateway::start_with_diagnostics(
            &profile(&server.url, "openai"),
            "upstream-secret",
            Some(diagnostics.clone()),
        )
        .await
        .unwrap();
        let request = client
            .post(format!("{}/messages", gateway.base_url))
            .json(&request(Api::Messages, true));
        let local = request
            .try_clone()
            .unwrap()
            .bearer_auth("stale-token-fixture")
            .send()
            .await
            .unwrap();
        assert_eq!(local.status(), StatusCode::UNAUTHORIZED);
        assert_eq!(server.requests.lock().await.len(), 0);
        let upstream = request.bearer_auth(&gateway.token).send().await.unwrap();
        assert_eq!(upstream.status(), expected);
        assert_eq!(server.requests.lock().await.len(), 1);
    }
    let log = std::fs::read_dir(root.join("logs"))
        .unwrap()
        .map(|entry| std::fs::read_to_string(entry.unwrap().path()).unwrap())
        .collect::<String>();
    let _ = std::fs::remove_dir_all(root);
    assert_eq!(log.matches("model_gateway_local_unauthorized").count(), 3);
    assert_eq!(log.matches("model_gateway_upstream_unauthorized").count(), 2);
    assert_eq!(log.matches("model_gateway_upstream_forbidden").count(), 1);
    assert_eq!(log.matches("model_upstream_headers").count(), 3);
    assert_eq!(log.matches("native_error").count(), 9);
    for private in ["upstream-secret", "stale-token-fixture", "请查资料", "is invalid"] {
        assert!(!log.contains(private));
    }
}

#[tokio::test]
async fn isolated_tokens_shutdown_and_incomplete_stream_are_enforced() {
    let server = fixture(Api::Chat, "truncated").await;
    let gateway = Gateway::start(&profile(&server.url, "openai"), "upstream-secret")
        .await
        .unwrap();
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let r = client
        .get(format!("{}/models", gateway.base_url))
        .send()
        .await
        .unwrap();
    assert_eq!(r.status(), 401);
    assert!(server.requests.lock().await.is_empty());
    let r = client
        .post(format!("{}/responses", gateway.base_url))
        .bearer_auth(&gateway.token)
        .json(&request(Api::Responses, true))
        .send()
        .await
        .unwrap();
    let wire = r.text().await.unwrap();
    assert!(wire.contains("response.failed"));
    assert!(!wire.contains("response.completed"));
    let address = gateway.base_url.clone();
    drop(gateway);
    tokio::task::yield_now().await;
    assert!(client
        .get(format!("{address}/models"))
        .send()
        .await
        .is_err());
}
#[test]
fn custom_namespaces_history_and_approval_boundaries_survive_conversion() {
    let input = json!({"model":"x","tools":[{"type":"namespace","name":"functions","tools":[{"type":"custom","name":"apply_patch","description":"Apply exactly this patch"}]}],"input":[{"type":"custom_tool_call","namespace":"functions","name":"apply_patch","call_id":"previous","input":"*** patch"},{"type":"custom_tool_call_output","call_id":"previous","output":"done"},{"role":"user","content":"continue"}]});
    let (chat, tools) = model_formats::normalize(&input, Api::Responses).unwrap();
    assert_eq!(
        chat["messages"][0]["tool_calls"][0]["function"]["arguments"],
        "{\"input\":\"*** patch\"}"
    );
    assert_eq!(chat["messages"][1]["role"], "tool");
    let mut reply = Reply::default();
    reply.calls.insert(
        0,
        crate::model_stream::Call {
            id: "next".into(),
            name: "lumo_tool_0".into(),
            args: "{\"input\":\"*** next patch\"}".into(),
        },
    );
    reply.ended = true;
    let mut emitter = Emitter::new(Api::Responses, "x");
    let wire = emitter.finish(&reply, &tools).unwrap();
    assert!(wire.contains("custom_tool_call_input.delta"));
    assert!(wire.contains("*** next patch"));
    assert!(wire.contains("functions"));
    reply.calls.get_mut(&0).unwrap().args = "{broken".into();
    assert!(emitter.finish(&reply, &tools).is_err());
    let messages = model_formats::encode(&chat, Api::Messages).unwrap();
    assert_eq!(messages["messages"][0]["content"][0]["type"], "tool_use");
    assert_eq!(messages["messages"][1]["content"][0]["type"], "tool_result");
}

#[test]
fn claude_tool_search_results_can_be_replayed_on_other_model_apis() {
    let body = json!({
        "tools":[
            {"name":"ToolSearch","input_schema":{"type":"object"}},
            {"name":LUMO_SEARCH_TOOL,"input_schema":{"type":"object"},"defer_loading":true}
        ],
        "messages":[
            {"role":"assistant","content":[{"type":"tool_use","id":"call_search","name":"ToolSearch","input":{"query":"fixture"}}]},
            {"role":"user","content":[{"type":"tool_result","tool_use_id":"call_search","content":[
                {"type":"tool_reference","tool_name":LUMO_SEARCH_TOOL},
                {"type":"tool_reference","tool_name":"mcp__removed__tool"},
                {"type":"text","text":"Search complete"}
            ]}]}
        ]
    });
    let (chat, catalog) = model_formats::normalize(&body, Api::Messages).unwrap();
    let id = &chat["messages"][0]["tool_calls"][0]["id"];
    let result = &chat["messages"][1];
    assert_eq!(&result["tool_call_id"], id);
    let parts = &result["content"];
    assert!(parts[0]["text"].as_str().unwrap().contains(&catalog[1].name));
    assert!(parts[1]["text"].as_str().unwrap().contains("unavailable"));
    assert_eq!(parts[2]["text"], "Search complete");
    let responses = model_formats::encode(&chat, Api::Responses).unwrap();
    assert_eq!(&responses["input"][1]["call_id"], id);
    assert_eq!(responses["input"][1]["output"][0]["type"], "input_text");
    assert_eq!(responses["tools"].as_array().unwrap().len(), 2);
}

#[test]
fn cross_api_requests_preserve_an_explicit_single_tool_limit() {
    let mut messages = request(Api::Messages, true);
    messages["tool_choice"] = json!({"type":"auto","disable_parallel_tool_use":true});
    let (chat, _) = model_formats::normalize(&messages, Api::Messages).unwrap();
    for api in [Api::Chat, Api::Responses] {
        let upstream = model_formats::encode(&chat, api).unwrap();
        assert_eq!(upstream["parallel_tool_calls"], false);
    }

    for api in [Api::Chat, Api::Responses] {
        let mut body = request(api, true);
        body["parallel_tool_calls"] = json!(false);
        let (chat, _) = model_formats::normalize(&body, api).unwrap();
        let upstream = model_formats::encode(&chat, Api::Messages).unwrap();
        assert_eq!(upstream["tool_choice"], json!({"type":"auto","disable_parallel_tool_use":true}));
    }
}

#[test]
fn tool_result_images_keep_parallel_results_together_on_chat() {
    let input = json!({"messages":[
        {"role":"assistant","content":[
            {"type":"tool_use","id":"call_image","name":"screenshot","input":{}},
            {"type":"tool_use","id":"call_other","name":"lookup","input":{}}
        ]},
        {"role":"user","content":[
            {"type":"tool_result","tool_use_id":"call_image","content":[
                {"type":"image","source":{"type":"base64","media_type":"image/png","data":"AA=="}}
            ]},
            {"type":"tool_result","tool_use_id":"call_other","is_error":true,"content":"Lookup timed out"},
            {"type":"text","text":"Continue with the image"}
        ]}
    ]});
    let (chat, _) = model_formats::normalize(&input, Api::Messages).unwrap();
    let upstream = model_formats::encode(&chat, Api::Chat).unwrap();
    let messages = upstream["messages"].as_array().unwrap();
    assert_eq!(messages.len(), 5);
    assert_eq!(messages[1]["tool_call_id"], "call_image");
    assert_eq!(messages[1]["content"][0]["type"], "text");
    assert_eq!(messages[2]["tool_call_id"], "call_other");
    assert_eq!(messages[2]["content"], "Tool execution failed.\nLookup timed out");
    assert_eq!(messages[3]["role"], "user");
    assert!(messages[3]["content"][0]["text"].as_str().unwrap().contains("call_image"));
    assert_eq!(messages[3]["content"][1]["image_url"]["url"], "data:image/png;base64,AA==");
    assert_eq!(messages[4]["content"][0]["text"], "Continue with the image");

    let responses = model_formats::encode(&chat, Api::Responses).unwrap();
    assert_eq!(responses["input"][2]["type"], "function_call_output");
    assert_eq!(responses["input"][2]["output"][0]["type"], "input_image");
}

#[tokio::test]
async fn ending_an_agent_cancels_an_inflight_upstream_request() {
    use tokio::io::AsyncReadExt;
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}/v1", listener.local_addr().unwrap());
    let (started_tx, started) = tokio::sync::oneshot::channel();
    let server = tokio::spawn(async move {
        let (mut connection, _) = listener.accept().await.unwrap();
        let mut buffer = [0u8; 4096];
        assert!(connection.read(&mut buffer).await.unwrap() > 0);
        let _ = started_tx.send(());
        loop {
            if connection.read(&mut buffer).await.unwrap_or(0) == 0 {
                break;
            }
        }
    });
    let gateway = Gateway::start(&profile(&base, "openai"), "upstream-secret")
        .await
        .unwrap();
    let address = gateway.base_url.clone();
    let token = gateway.token.clone();
    let request = tokio::spawn(async move {
        reqwest::Client::builder()
            .no_proxy()
            .build()
            .unwrap()
            .post(format!("{address}/responses"))
            .bearer_auth(token)
            .json(&request(Api::Responses, true))
            .send()
            .await
    });
    started.await.unwrap();
    drop(gateway);
    tokio::time::timeout(Duration::from_secs(3), server)
        .await
        .expect("upstream socket remained open after task ended")
        .unwrap();
    let _ = request.await;
}

#[tokio::test]
async fn model_test_performs_a_bounded_inference_for_each_provider_api() {
    for api in [Api::Chat, Api::Responses, Api::Messages] {
        let server = fixture(api, "normal").await;
        let result = probe(&profile(&server.url, api.label()), "upstream-secret")
            .await
            .unwrap();
        assert_eq!(result["ok"], true);
        assert_eq!(result["protocol"], api.label());
        let records = server.requests.lock().await;
        let body = &records.last().unwrap().1;
        assert_eq!(body["model"], "configured-model");
        assert_eq!(
            body.get("max_tokens")
                .or(body.get("max_output_tokens"))
                .unwrap(),
            256
        );
    }
}

#[tokio::test]
async fn probe_reports_http_and_format_failures_and_rejects_empty_inference() {
    for (mode, expected) in [
        ("html", "正文不是 JSON"),
        ("empty", "HTTP 502"),
        ("empty_answer", "测试输出额度用尽"),
    ] {
        let server = fixture(Api::Chat, mode).await;
        let error = probe(&profile(&server.url, "openai"), "upstream-secret")
            .await
            .unwrap_err();
        assert!(error.contains(expected), "{mode}: {error}");
        assert!(!error.contains("upstream-secret"));
    }
}

#[tokio::test]
async fn native_api_keeps_vendor_fields_and_uses_only_the_host_credential() {
    let server = fixture(Api::Responses, "normal").await;
    let gateway = Gateway::start(&profile(&server.url, "responses"), "upstream-secret")
        .await
        .unwrap();
    let mut input = request(Api::Responses, true);
    input["reasoning"] = json!({"effort":"medium"});
    input["prompt_cache_key"] = json!("fixture-key");
    input["text"] = json!({"format":{"type":"json_object"}});
    let result = reqwest::Client::builder()
        .no_proxy()
        .build()
        .unwrap()
        .post(format!("{}/responses", gateway.base_url))
        .bearer_auth(&gateway.token)
        .json(&input)
        .send()
        .await
        .unwrap();
    let status = result.status();
    let wire = result.text().await.unwrap();
    assert!(
        status.is_success() && wire.contains("response.completed"),
        "native response {status}: {wire}"
    );
    let first_event = json!({"type":"response.output_text.delta","delta":"你好，Lumo"});
    assert!(wire.starts_with(&format!("data: {first_event}\r\n\r\n")), "{wire}");
    let records = server.requests.lock().await;
    let body = &records[0].1;
    assert_eq!(body["tools"], input["tools"]);
    assert_eq!(body["reasoning"], input["reasoning"]);
    assert_eq!(body["prompt_cache_key"], input["prompt_cache_key"]);
    assert_eq!(body["text"], input["text"]);
}

#[tokio::test]
async fn anthropic_feature_headers_are_preserved_only_on_native_messages() {
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    for (from, to) in [
        (Api::Messages, Api::Messages),
        (Api::Messages, Api::Chat),
        (Api::Chat, Api::Messages),
    ] {
        let server = fixture(to, "normal").await;
        let gateway = Gateway::start(&profile(&server.url, to.label()), "upstream-secret")
            .await
            .unwrap();
        let response = client
            .post(format!("{}/{}", gateway.base_url, from.path()))
            .header("x-api-key", gateway.token.as_str())
            .bearer_auth("ignored-authorization")
            .header("anthropic-version", "2099-01-01")
            .header("anthropic-beta", "advanced-tool-use-2025-11-20")
            .header("anthropic-beta", "context-management-2025-06-27")
            .header("x-client-private", "client-only")
            .json(&request(from, true))
            .send()
            .await
            .unwrap();
        assert!(response.status().is_success());
        assert!(!response
            .text()
            .await
            .unwrap()
            .contains("model_bridge_error"));

        let records = server.requests.lock().await;
        assert_eq!(records.len(), 1);
        let (_, _, headers) = &records[0];
        assert!(!headers.contains_key("x-client-private"));
        assert_eq!(headers["content-type"], "application/json");
        if to == Api::Messages {
            assert_eq!(headers["x-api-key"], "upstream-secret");
            assert!(!headers.contains_key("authorization"));
        } else {
            assert_eq!(headers["authorization"], "Bearer upstream-secret");
            assert!(!headers.contains_key("x-api-key"));
        }
        if from == Api::Messages && to == Api::Messages {
            assert_eq!(headers["anthropic-version"], "2099-01-01");
            let feature_flags = headers
                .get_all("anthropic-beta")
                .iter()
                .map(|header| header.to_str().unwrap())
                .collect::<Vec<_>>();
            assert_eq!(
                feature_flags,
                ["advanced-tool-use-2025-11-20", "context-management-2025-06-27"]
            );
        } else {
            assert!(!headers.contains_key("anthropic-beta"));
            if to == Api::Messages {
                assert_eq!(headers["anthropic-version"], "2023-06-01");
            } else {
                assert!(!headers.contains_key("anthropic-version"));
            }
        }
    }
}

#[test]
fn configured_headers_reject_unsafe_or_invalid_input() {
    for name in [
        "Accept-Encoding",
        "Connection",
        "CONTENT-LENGTH",
        "Host",
        "HTTP2-Settings",
        "Keep-Alive",
        "Proxy-Authenticate",
        "Proxy-Authorization",
        "Proxy-Connection",
        "TE",
        "Trailer",
        "Transfer-Encoding",
        "Upgrade",
    ] {
        let headers = BTreeMap::from([(name.into(), "fixture-secret".into())]);
        let error = configured_headers(&headers).unwrap_err();
        assert!(error.contains("模型网关管理"), "{name}: {error}");
        assert!(!error.contains("fixture-secret"));
    }
    let invalid = [
        ("invalid name", "fixture-secret"),
        ("x-token", "fixture-secret\r\nx-forwarded: injected"),
        ("x-token", "fixture-secret\0"),
    ];
    for (name, value) in invalid {
        let headers = BTreeMap::from([(name.into(), value.into())]);
        assert!(!configured_headers(&headers).unwrap_err().contains("fixture-secret"));
    }
    let duplicates = BTreeMap::from([
        ("User-Agent".into(), "fixture-one".into()),
        ("user-agent".into(), "fixture-two".into()),
    ]);
    assert!(configured_headers(&duplicates).unwrap_err().contains("重复"));

    let valid = BTreeMap::from([("X-Token".into(), "凭证\tfixture".into())]);
    let headers = configured_headers(&valid).unwrap();
    assert_eq!(headers["x-token"].as_bytes(), "凭证\tfixture".as_bytes());
    assert!(headers["x-token"].is_sensitive());
}

#[tokio::test]
async fn configured_headers_override_defaults_in_gateway_and_direct_requests() {
    let server = fixture(Api::Chat, "normal").await;
    let mut profile = profile(&server.url, "openai");
    profile.headers = BTreeMap::from([
        ("User-Agent".into(), "Fixture Agent".into()),
        ("X-Workspace".into(), "fixture workspace".into()),
        ("Authorization".into(), "Bearer fixture-header-token".into()),
        ("Content-Type".into(), "application/json; charset=utf-8".into()),
    ]);

    assert_eq!(probe(&profile, "upstream-secret").await.unwrap()["ok"], true);
    let (_stop, receiver) = watch::channel(false);
    let direct = Direct::new(&profile, "upstream-secret", receiver).unwrap();
    direct
        .complete(&request(Api::Chat, false), &|_| {})
        .await
        .unwrap();

    let records = server.requests.lock().await;
    assert_eq!(records.len(), 2);
    for (_, _, headers) in records.iter() {
        assert_eq!(headers["accept-encoding"], "identity");
        assert_eq!(headers["content-type"], "application/json; charset=utf-8");
        assert_eq!(headers["x-workspace"], "fixture workspace");
        assert_eq!(headers["user-agent"], "Fixture Agent");
        assert_eq!(headers["authorization"], "Bearer fixture-header-token");
        assert_eq!(headers.get_all("authorization").iter().count(), 1);
    }
}

#[tokio::test]
async fn route_cache_separates_different_header_configurations() {
    let server = fixture(Api::Chat, "normal").await;
    let mut profile = profile(&server.url, "auto");
    profile.headers.insert("X-Workspace".into(), "first".into());
    probe(&profile, "upstream-secret").await.unwrap();
    assert!(cached_route(&profile, "upstream-secret").is_some());

    profile.headers.insert("X-Workspace".into(), "second".into());
    assert!(cached_route(&profile, "upstream-secret").is_none());
    profile.headers.clear();
    assert!(cached_route(&profile, "upstream-secret").is_none());
}

#[tokio::test]
async fn upstream_errors_scrub_configured_credentials_even_across_stream_chunks() {
    for (mode, streaming) in [("header_error", false), ("header_stream_error", true)] {
        let server = fixture(Api::Chat, mode).await;
        let mut profile = profile(&server.url, "openai");
        profile.headers = BTreeMap::from([
            ("x-token".into(), " fixture-header-secret\t".into()),
            ("authorization".into(), "Bearer fixture-bearer-secret".into()),
        ]);
        let gateway = Gateway::start(&profile, "upstream-secret").await.unwrap();
        let response = reqwest::Client::builder()
            .no_proxy()
            .build()
            .unwrap()
            .post(format!("{}/chat/completions", gateway.base_url))
            .bearer_auth(&gateway.token)
            .json(&request(Api::Chat, streaming))
            .send()
            .await
            .unwrap();
        let wire = response.text().await.unwrap();
        assert!(!wire.contains("fixture-header-secret"));
        assert!(!wire.contains("fixture-bearer-secret"));
        assert!(wire.contains("Invalid credentials: [已隐藏] and [已隐藏]"), "{wire}");
        assert_eq!(wire.matches("Invalid credentials").count(), 1, "{wire}");
    }
}

#[test]
fn only_matching_openai_translations_forward_an_existing_routing_key() {
    let official = "https://api.openai.com/v1";
    let request = json!({"prompt_cache_key":"existing", "prompt_cache_retention":"24h"});
    for (base, from, to, expected) in [
        (official, Api::Chat, Api::Responses, true),
        (official, Api::Responses, Api::Chat, true),
        (official, Api::Messages, Api::Chat, false),
        (official, Api::Responses, Api::Messages, false),
        (
            "https://api.openai.com.example.org/v1",
            Api::Responses,
            Api::Chat,
            false,
        ),
        ("http://localhost:8888", Api::Chat, Api::Responses, false),
    ] {
        let mut body = json!({});
        forward_cache_key(base, from, to, &request, &mut body);
        assert_eq!(body.get("prompt_cache_key").is_some(), expected);
        assert!(body.get("prompt_cache_retention").is_none());
        let mut absent = json!({});
        forward_cache_key(base, from, to, &json!({}), &mut absent);
        assert_eq!(absent, json!({}));
    }
}

#[test]
fn parallel_calls_are_grouped_and_multiple_json_tool_calls_keep_their_arguments() {
    let request = json!({"model":"x","tools":[{"type":"function","name":"fetch_doc","parameters":{"type":"object"}}],"input":[{"type":"function_call","call_id":"a","name":"fetch_doc","arguments":"{\"id\":1}"},{"type":"function_call","call_id":"b","name":"fetch_doc","arguments":"{\"id\":2}"},{"type":"function_call_output","call_id":"a","output":"one"},{"type":"function_call_output","call_id":"b","output":"two"}]});
    let (chat, catalog) = model_formats::normalize(&request, Api::Responses).unwrap();
    assert_eq!(chat["messages"].as_array().unwrap().len(), 3);
    assert_eq!(
        chat["messages"][0]["tool_calls"].as_array().unwrap().len(),
        2
    );
    let mut reply = Reply::default();
    reply.accept(Api::Chat,&json!({"choices":[{"message":{"tool_calls":[{"id":"a","function":{"name":"lumo_tool_0","arguments":"{\"id\":1}"}},{"id":"b","function":{"name":"lumo_tool_0","arguments":"{\"id\":2}"}}]},"finish_reason":"tool_calls"}]})).unwrap();
    let value = Emitter::new(Api::Responses, "x")
        .json(&reply, &catalog)
        .unwrap();
    assert_eq!(value["output"].as_array().unwrap().len(), 2);
    assert_eq!(value["output"][1]["arguments"], "{\"id\":2}");
}

#[test]
fn reordered_namespaces_produce_identical_prefixes_and_route_tools_by_name() {
    let mut request = json!({
        "model":"fixture",
        "tools":[
            {"type":"namespace","name":"beta","tools":[{"type":"function","name":"search","description":"beta lookup","parameters":{"type":"object"}}]},
            {"type":"namespace","name":"alpha","tools":[{"type":"function","name":"search","description":"alpha lookup","parameters":{"type":"object"}}]}
        ],
        "tool_choice":{"type":"function","namespace":"beta","name":"search"},
        "input":[
            {"type":"function_call","namespace":"alpha","name":"search","arguments":"{}","call_id":"first"},
            {"type":"function_call_output","call_id":"first","output":"found"},
            {"role":"user","content":"continue"}
        ]
    });
    let (first, _) = model_formats::normalize(&request, Api::Responses).unwrap();
    request["tools"].as_array_mut().unwrap().reverse();
    let (second, catalog) = model_formats::normalize(&request, Api::Responses).unwrap();
    for api in [Api::Chat, Api::Messages] {
        assert_eq!(
            model_formats::encode(&first, api).unwrap().to_string(),
            model_formats::encode(&second, api).unwrap().to_string()
        );
    }
    let history = &second["messages"][0]["tool_calls"][0]["function"]["name"];
    let chosen = &second["tool_choice"]["function"]["name"];
    assert_ne!(history, chosen);
    assert_eq!(history, &second["tools"][0]["function"]["name"]);
    assert_eq!(chosen, &second["tools"][1]["function"]["name"]);
    let mut reply = Reply::default();
    reply
        .accept(
            Api::Chat,
            &json!({"choices":[{"message":{"tool_calls":[{
        "id":"action","function":{"name":chosen,"arguments":"{}"}
    }]},"finish_reason":"tool_calls"}]}),
        )
        .unwrap();
    let wire = Emitter::new(Api::Responses, "fixture")
        .json(&reply, &catalog)
        .unwrap();
    assert_eq!(wire["output"][0]["name"], "search");
    assert_eq!(wire["output"][0]["namespace"], "beta");

    request["tools"][1]["tools"][0]["parameters"]["required"] = json!(["path"]);
    let (changed, _) = model_formats::normalize(&request, Api::Responses).unwrap();
    assert_ne!(first["tools"], changed["tools"]);
}

#[test]
fn unqualified_history_and_tool_choice_prefer_the_top_level_tool() {
    let request = json!({
        "tools":[
            {"type":"namespace","name":"catalog","tools":[{"type":"function","name":"search"}]},
            {"type":"function","name":"search"}
        ],
        "tool_choice":{"type":"function","name":"search"},
        "input":[
            {"type":"function_call","name":"search","call_id":"root","arguments":"{}"},
            {"type":"function_call","namespace":"catalog","name":"search","call_id":"nested","arguments":"{}"}
        ]
    });
    let (chat, catalog) = model_formats::normalize(&request, Api::Responses).unwrap();
    let calls = &chat["messages"][0]["tool_calls"];
    assert_eq!(calls[0]["function"]["name"], catalog[1].name);
    assert_eq!(calls[1]["function"]["name"], catalog[0].name);
    assert_eq!(chat["tool_choice"]["function"]["name"], catalog[1].name);
}

#[tokio::test]
async fn explicit_429_hints_reach_the_scheduler_without_replaying_or_switching_endpoints() {
    for mode in ["rate_limit", "soft_limit"] {
        let server = fixture(Api::Chat, mode).await;
        let mut p = profile(&server.url, "auto");
        p.id = uuid::Uuid::new_v4().to_string();
        let account = backoff::Account::Profile(p.id.clone());
        let gateway = Gateway::start(&p, "upstream-secret").await.unwrap();
        let response = reqwest::Client::builder().no_proxy().build().unwrap()
            .post(format!("{}/messages", gateway.base_url))
            .bearer_auth(&gateway.token)
            .json(&request(Api::Messages, true))
            .send().await.unwrap();
        assert_eq!(response.status(), StatusCode::TOO_MANY_REQUESTS);
        assert!(backoff::cooling(&account));
        assert_eq!(server.requests.lock().await.len(), 1);
    }
}
