use super::*;
fn channel(kind: &str) -> Channel {
    Channel {
        id: format!("test-{kind}"),
        kind: kind.into(),
        name: kind.into(),
        enabled: true,
        configured_secrets: vec![],
        config: BTreeMap::from([
            ("controlEnabled".into(), "true".into()),
            ("controlAgentId".into(), "agent".into()),
            ("controlWorkspaceId".into(), "workspace".into()),
            ("controlSince".into(), "1000".into()),
            ("allowedSenders".into(), "owner, member".into()),
            ("targetId".into(), "owner".into()),
            ("targetType".into(), "user".into()),
            ("controlChatId".into(), "chat".into()),
            ("chatId".into(), "chat".into()),
        ]),
    }
}
fn service(c: &Channel) -> Notifications {
    let state = Notifications::new(
        std::env::temp_dir().join(format!("lumo-control-test-{}", uuid::Uuid::new_v4())),
    );
    state.write(&[c.clone()]).unwrap();
    state
}
fn event() -> Event {
    Event {
        id: "event-1".into(),
        sender: "owner".into(),
        conversation: "chat".into(),
        text: "派发测试任务".into(),
        at: 2000,
        route: json!({"sessionWebhook":"private-credential"}),
    }
}
#[test]
fn proposals_preserve_multiline_content_deduplicate_and_recheck_authorization() {
    let mut c = channel("telegram");
    let state = service(&c);
    let store = crate::host_store::HostStore::open(&state.root).unwrap();
    crate::host_queue::schema(&store).unwrap();
    crate::task_inbox::schema(&store).unwrap();
    let mut incoming = event();
    incoming.text = "/propose\n整理报告\n保留第二行".into();
    ingest(&state, &c, incoming).unwrap();
    let id = pending(&state).unwrap()[0].id.clone();
    let item = propose(&state, &store, &id).unwrap();
    assert_eq!(item.draft.instruction, "整理报告\n保留第二行");
    assert_eq!(item.draft.title, "整理报告 保留第二行");
    assert_eq!(item.source.kind, "channel");
    assert_eq!(item.state, "pending");
    assert!(item.session_id.is_none());
    assert_eq!(propose(&state, &store, &id).unwrap().id, item.id);
    assert!(pending(&state).unwrap().is_empty());
    c.config
        .insert("allowedSenders".into(), "someone-else".into());
    state.write(&[c]).unwrap();
    assert!(propose(&state, &store, &id).is_err());
    drop(store);
    std::fs::remove_dir_all(&state.root).unwrap();
}
#[test]
fn sender_authorization_is_exact_and_wechat_stays_bound_to_qr_owner() {
    let c = channel("telegram");
    assert!(authorized(&c, "owner"));
    assert!(authorized(&c, "member"));
    assert!(!authorized(&c, "own"));
    assert!(!authorized(&c, "attacker"));
    assert!(!authorized(&c, ""));
    let c = channel("wechat");
    assert!(authorized(&c, "owner"));
    assert!(!authorized(&c, "member"));
}
#[test]
fn inbox_deduplicates_survives_restart_and_keeps_routes_private() {
    let c = channel("telegram");
    let state = service(&c);
    assert!(pending(&state).unwrap().is_empty());
    assert!(!state.root.join("notifications/control/inbox.sqlite").exists());
    assert!(ingest(&state, &c, event()).unwrap());
    assert!(!ingest(&state, &c, event()).unwrap());
    let pending = pending(&state).unwrap();
    assert_eq!(pending.len(), 1);
    assert!(!json!(pending[0]).to_string().contains("private-credential"));
    let conn = db(&state).unwrap();
    assert_eq!(
        conn.query_row("SELECT COUNT(*) FROM inbox", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        1
    );
    let id: String = conn
        .query_row("SELECT id FROM inbox", [], |r| r.get(0))
        .unwrap();
    let (public, route) = load(&state, &id).unwrap();
    assert!(!json!(public).to_string().contains("private-credential"));
    assert_eq!(route["sessionWebhook"], "private-credential");
    assert!(claim(&state, &id, "session-1").unwrap());
    assert!(!claim(&state, &id, "session-2").unwrap());
    let restored = Notifications::new(state.root.clone());
    ingest(&restored, &c, event()).unwrap();
    assert!(!claim(&restored, &id, "session-3").unwrap());
    assert_eq!(
        load(&restored, &id).unwrap().0.session_id.as_deref(),
        Some("session-1")
    );
    assert_eq!(
        conn.query_row(
            "SELECT COUNT(*) FROM inbox WHERE state='pending'",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
    drop(conn);
    std::fs::remove_dir_all(&state.root).unwrap();
}
#[test]
fn revoked_senders_old_messages_and_old_epochs_cannot_dispatch() {
    let mut c = channel("telegram");
    c.config.insert("controlSince".into(), "90000".into());
    let state = service(&c);
    ingest(&state, &c, event()).unwrap();
    assert_eq!(
        db(&state)
            .unwrap()
            .query_row("SELECT COUNT(*) FROM inbox", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        0
    );
    let mut e = event();
    e.at = 100000;
    ingest(&state, &c, e).unwrap();
    let conn = db(&state).unwrap();
    let id: String = conn
        .query_row("SELECT id FROM inbox", [], |r| r.get(0))
        .unwrap();
    c.config.insert("controlSince".into(), "110000".into());
    state.write(&[c.clone()]).unwrap();
    assert!(claim(&state, &id, "session").is_err());
    let mut e = event();
    e.id = "intruder".into();
    e.sender = "attacker".into();
    e.at = 120000;
    ingest(&state, &c, e).unwrap();
    assert_eq!(
        conn.query_row("SELECT COUNT(*) FROM inbox", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        1
    );
    drop(conn);
    std::fs::remove_dir_all(&state.root).unwrap();
}
#[test]
fn adapters_enforce_conversation_owner_mentions_and_ignore_bot_echoes() {
    let c = channel("telegram");
    let v = json!({"update_id":1,"message":{"message_id":3,"from":{"id":"owner"},"chat":{"id":"chat","type":"private"},"text":"/status@lumo"}});
    assert_eq!(adapters::parse(&c, &v).unwrap().text, "/status");
    let mut wrong = v.clone();
    wrong["message"]["chat"]["id"] = json!("other");
    assert!(adapters::parse(&c, &wrong).is_none());
    wrong = v.clone();
    wrong["message"]["from"]["is_bot"] = json!(true);
    assert!(adapters::parse(&c, &wrong).is_none());
    let mut c = channel("feishu");
    c.config.insert("botOpenId".into(), "bot".into());
    let mut v = json!({"header":{"event_type":"im.message.receive_v1"},"event":{"sender":{"sender_type":"user","sender_id":{"open_id":"owner"}},"message":{"message_id":"m","chat_id":"chat","chat_type":"group","message_type":"text","content":"{\"text\":\"@_user_1 hello\"}","mentions":[{"id":{"open_id":"other-bot"}}]}}});
    assert!(adapters::parse(&c, &v).is_none());
    v["event"]["message"]["mentions"][0]["id"]["open_id"] = json!("bot");
    assert_eq!(adapters::parse(&c, &v).unwrap().text, "hello");
    let c = channel("slack");
    let mut v = json!({"payload":{"event_id":"e","event":{"type":"app_mention","channel":"chat","user":"owner","text":"<@BOT> hello","ts":"123.1"}}});
    assert_eq!(adapters::parse(&c, &v).unwrap().text, "hello");
    v["payload"]["event"]["bot_id"] = json!("bot");
    assert!(adapters::parse(&c, &v).is_none());
    let c = channel("wechat");
    let v = json!({"message_id":42,"message_type":1,"from_user_id":"owner","item_list":[{"type":1,"text_item":{"text":"任务"}}]});
    assert_eq!(adapters::parse(&c, &v).unwrap().id, "42");
    let c = channel("qq");
    assert!(adapters::parse(&c,&json!({"t":"C2C_MESSAGE_CREATE","d":{"id":"q","author":{"user_openid":"owner"},"content":"任务"}})).is_some());
    let c = channel("dingtalk");
    assert!(adapters::parse(&c,&json!({"msgId":"d","msgtype":"text","senderId":"encrypted","senderStaffId":"owner","conversationId":"chat","conversationType":"2","isInAtList":true,"text":{"content":"任务"},"sessionWebhook":"private"})).is_some());
    let c = channel("wecom");
    assert!(adapters::parse(&c,&json!({"cmd":"aibot_msg_callback","body":{"msgid":"w","msgtype":"text","chattype":"group","chatid":"chat","from":{"userid":"owner"},"text":{"content":"任务"}}})).is_some());
}
#[tokio::test]
async fn onebot_ingress_to_durable_inbox_and_origin_reply_uses_plain_text_segments() {
    use axum::{extract::State, Json, Router};
    use std::sync::Arc;
    let captured = Arc::new(Mutex::new(Vec::<Value>::new()));
    async fn handler(
        State(values): State<Arc<Mutex<Vec<Value>>>>,
        Json(body): Json<Value>,
    ) -> Json<Value> {
        values.lock().await.push(body);
        Json(json!({"status":"ok","retcode":0,"data":{"message_id":9}}))
    }
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let values = captured.clone();
    let server = tokio::spawn(async move {
        axum::serve(listener, Router::new().fallback(handler).with_state(values))
            .await
            .unwrap();
    });
    let mut c = channel("qq-onebot");
    c.config.insert("targetId".into(), "123".into());
    c.config.insert("allowedSenders".into(), "123".into());
    c.config.insert("endpoint".into(), url);
    let state = service(&c);
    let v = json!({"post_type":"message","message_type":"private","self_id":999,"user_id":123,"message_id":1,"message":[{"type":"text","data":{"text":"执行任务"}}]});
    ingest(&state, &c, adapters::parse(&c, &v).unwrap()).unwrap();
    let id: String = db(&state)
        .unwrap()
        .query_row("SELECT id FROM inbox", [], |r| r.get(0))
        .unwrap();
    assert!(claim(&state, &id, "session").unwrap());
    let (item, route) = load(&state, &id).unwrap();
    adapters::reply(
        &state,
        &c,
        &item,
        &route,
        "result",
        &Notice {
            title: "任务完成".into(),
            text: "[CQ:at,qq=all] 只是文本".into(),
            locale: crate::language::Locale::Chinese,
        },
    )
    .await
    .unwrap();
    let body = &captured.lock().await[0];
    assert_eq!(body["user_id"], 123);
    assert_eq!(body["message"][0]["type"], "text");
    assert!(body["message"][0]["data"]["text"]
        .as_str()
        .unwrap()
        .contains("[CQ:at,qq=all]"));
    server.abort();
    std::fs::remove_dir_all(&state.root).unwrap();
}
#[tokio::test]
async fn wecom_reply_truncates_in_the_notice_language() {
    let c = channel("wecom");
    let state = service(&c);
    ingest(&state, &c, event()).unwrap();
    let (item, route) = load(&state, &pending(&state).unwrap()[0].id).unwrap();
    let (tx, mut rx) = mpsc::channel(1);
    state.control.sockets.lock().await.insert(c.id.clone(), tx);
    let notice = Notice {
        title: "Task completed".into(),
        text: "结果".repeat(3000),
        locale: crate::language::Locale::English,
    };
    let (result, payload) = tokio::join!(
        adapters::reply(&state, &c, &item, &route, "result", &notice),
        async {
            let (payload, ack) = tokio::time::timeout(Duration::from_secs(5), rx.recv())
                .await
                .unwrap()
                .unwrap();
            ack.send(Ok(())).unwrap();
            payload
        },
    );
    std::fs::remove_dir_all(&state.root).unwrap();
    result.unwrap();
    let content = payload["body"]["markdown"]["content"].as_str().unwrap();
    assert!(content.len() <= 14000);
    assert!(content.ends_with("… (See the full result in Lumo.)"));
}

#[tokio::test]
async fn control_policy_changes_rotate_epoch_and_preserve_redacted_credentials() {
    let mut c = channel("qq-onebot");
    c.config.extend(BTreeMap::from([
        ("targetId".into(), "123".into()),
        ("endpoint".into(), "http://127.0.0.1:3000".into()),
        ("receiveUrl".into(), "ws://127.0.0.1:3001/events".into()),
        ("token".into(), "private-bot-token".into()),
    ]));
    let state = service(&c);
    let mut public = state.save(c).await.unwrap();
    let original = public.get("controlSince").to_owned();
    assert!(!serde_json::to_string(&public)
        .unwrap()
        .contains("private-bot-token"));
    public.name = "仅重命名".into();
    let mut public = state.save(public).await.unwrap();
    assert_eq!(public.get("controlSince"), original);
    public
        .config
        .insert("controlPermissionMode".into(), "full".into());
    let mut public = state.save(public).await.unwrap();
    let changed = public.get("controlSince").to_owned();
    assert_ne!(changed, original);
    assert_eq!(state.read().unwrap()[0].get("token"), "private-bot-token");
    public
        .config
        .insert("controlEnabled".into(), "false".into());
    let mut public = state.save(public).await.unwrap();
    assert!(public.get("controlSince").is_empty());
    public.config.insert("controlEnabled".into(), "true".into());
    let public = state.save(public).await.unwrap();
    assert_ne!(public.get("controlSince"), changed);
    std::fs::remove_dir_all(state.root).unwrap();
}
