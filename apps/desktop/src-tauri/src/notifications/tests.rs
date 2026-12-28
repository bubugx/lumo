use super::*;
use std::sync::atomic::{AtomicUsize, Ordering};

fn fixture() -> Notifications {
    Notifications::new(
        std::env::temp_dir().join(format!("lumo-notifications-{}", uuid::Uuid::new_v4())),
    )
}
fn channel() -> Channel {
    Channel {
        id: "test-channel".into(),
        name: "测试".into(),
        kind: "webhook".into(),
        enabled: true,
        config: BTreeMap::from([
            (
                "webhookUrl".into(),
                "http://127.0.0.1:1234/hook?private=secret".into(),
            ),
            ("token".into(), "fixture-secret".into()),
        ]),
        configured_secrets: vec![],
    }
}
fn notice() -> Notice {
    Notice {
        title: "通知测试".into(),
        text: "测试正文".into(),
        locale: Locale::Chinese,
    }
}

#[cfg(unix)]
#[tokio::test(flavor = "current_thread")]
async fn slow_receipt_reads_leave_the_runtime_responsive_and_never_repeat_delivery() {
    use std::{ffi::CString, io::Write, os::unix::ffi::OsStrExt, time::Duration};
    let service = fixture();
    let path = service.receipt_path("slow-receipt", "system");
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    let name = CString::new(path.as_os_str().as_bytes()).unwrap();
    // A pipe holds the filesystem read open without relying on disk speed.
    assert_eq!(unsafe { libc::mkfifo(name.as_ptr(), 0o600) }, 0);
    let writer = std::thread::spawn(move || {
        let mut file = std::fs::OpenOptions::new().write(true).open(path).unwrap();
        std::thread::sleep(Duration::from_millis(250));
        let receipt = Delivery {
            channel_id: "system".into(),
            name: "系统通知".into(),
            status: "sent".into(),
            detail: None,
            at: 1,
        };
        file.write_all(&serde_json::to_vec(&receipt).unwrap())
            .unwrap();
    });
    let n = notice();
    let delivery = service.deliver_one("slow-receipt", "system", &n, |_| panic!("must not resend"));
    tokio::pin!(delivery);
    let mut pulse = tokio::time::interval(Duration::from_millis(15));
    let mut ticks = 0;
    let saved = loop {
        tokio::select! {
            result = &mut delivery => break result.unwrap(),
            _ = pulse.tick() => ticks += 1,
        }
    };
    writer.join().unwrap();
    assert_eq!(saved.status, "sent");
    assert!(
        ticks >= 5,
        "receipt read stalled the runtime: {ticks} ticks"
    );
    std::fs::remove_dir_all(service.root.clone()).unwrap();
    println!(
        "ASYNC_RECEIPT_PROBE {}",
        json!({"readHeldMs":250,"ticksDuringRead":ticks,"deliveryReplayed":false})
    );
}
#[tokio::test]
async fn credentials_are_redacted_preserved_replaced_and_cleared() {
    let service = fixture();
    let mut changes = service.configuration_changed.subscribe();
    assert!(!changes.has_changed().unwrap());
    let public = service.save(channel()).await.unwrap();
    assert!(changes.has_changed().unwrap());
    changes.borrow_and_update();
    let serialized = serde_json::to_string(&public).unwrap();
    assert!(!serialized.contains("fixture-secret"));
    assert!(!serialized.contains("private=secret"));
    assert!(public.configured_secrets.contains(&"webhookUrl".into()));
    let mut edited = public.clone();
    edited.name = "改名".into();
    edited.config.insert("token".into(), "".into());
    service.save(edited).await.unwrap();
    assert!(changes.has_changed().unwrap());
    assert_eq!(service.read().unwrap()[0].get("token"), "fixture-secret");
    let mut replacement = public;
    replacement
        .config
        .insert("token".into(), "new-token".into());
    service.save(replacement.clone()).await.unwrap();
    assert_eq!(service.read().unwrap()[0].get("token"), "new-token");
    replacement
        .config
        .insert("clearSecrets".into(), "token".into());
    service.save(replacement).await.unwrap();
    assert_eq!(service.read().unwrap()[0].get("token"), "");
    let reloaded = Notifications::new(service.root.clone());
    assert_eq!(
        reloaded.read().unwrap()[0].get("webhookUrl"),
        channel().get("webhookUrl")
    );
    std::fs::remove_dir_all(service.root).unwrap();
}
#[tokio::test]
async fn outbound_channel_keeps_qq_sandbox_and_rejects_inbound_controls() {
    let service = fixture();
    let mut qq = channel();
    qq.kind = "qq".into();
    qq.config = BTreeMap::from([
        ("appId".into(), "123".into()),
        ("appSecret".into(), "fixture-secret".into()),
        ("targetType".into(), "group".into()),
        ("targetId".into(), "fixture-group".into()),
        ("sandbox".into(), "true".into()),
    ]);
    let saved = service.save_outbound(qq.clone()).await.unwrap();
    assert_eq!(providers::qq_base(&saved), "https://sandbox.api.sgroup.qq.com");
    assert!(!saved.config.contains_key("appSecret"));
    qq.config.insert("controlEnabled".into(), "true".into());
    assert!(service.save_outbound(qq).await.is_err());
    assert_eq!(service.read().unwrap()[0].get("controlEnabled"), "");
    std::fs::remove_dir_all(service.root).unwrap();
}

#[tokio::test]
async fn duplicate_and_restarted_deliveries_do_not_repeat_side_effects() {
    let service = fixture();
    let count = AtomicUsize::new(0);
    let n = notice();
    let send = |_: &Notice| {
        count.fetch_add(1, Ordering::SeqCst);
        Ok(())
    };
    let (a, b) = tokio::join!(
        service.deliver_one("run-1", "system", &n, send),
        service.deliver_one("run-1", "system", &n, send)
    );
    assert_eq!(a.unwrap().status, "sent");
    assert_eq!(b.unwrap().status, "sent");
    assert_eq!(count.load(Ordering::SeqCst), 1);
    let reloaded = Notifications::new(service.root.clone());
    assert_eq!(
        reloaded
            .deliver_one("run-1", "system", &n, send)
            .await
            .unwrap()
            .status,
        "sent"
    );
    assert_eq!(count.load(Ordering::SeqCst), 1);
    assert_eq!(
        reloaded
            .deliver_one("run-2", "system", &n, send)
            .await
            .unwrap()
            .status,
        "sent"
    );
    assert_eq!(count.load(Ordering::SeqCst), 2);
    std::fs::remove_dir_all(service.root).unwrap();
}
#[tokio::test]
async fn interrupted_reservation_reports_unknown_and_never_replays() {
    let service = fixture();
    let p = service.receipt_path("run", "system");
    crate::storage::save(
        &p,
        &json!(Delivery {
            channel_id: "system".into(),
            name: "系统通知".into(),
            status: "sending".into(),
            detail: None,
            at: 1
        }),
    )
    .unwrap();
    let result = service
        .deliver_one("run", "system", &notice(), |_| panic!("must not replay"))
        .await
        .unwrap();
    assert_eq!(result.status, "unknown");
    assert!(result.detail.unwrap().contains("未自动重发"));
    std::fs::remove_dir_all(service.root).unwrap();
}
#[tokio::test]
async fn missing_and_disabled_channels_have_durable_failure_receipts() {
    let service = fixture();
    assert_eq!(
        service
            .deliver_one("run", "missing", &notice(), |_| panic!())
            .await
            .unwrap()
            .status,
        "error"
    );
    let mut c = channel();
    c.enabled = false;
    service.save(c).await.unwrap();
    let receipt = service
        .deliver_one("run", "test-channel", &notice(), |_| panic!())
        .await
        .unwrap();
    assert_eq!(receipt.status, "error");
    assert_eq!(receipt.detail.as_deref(), Some("渠道已停用"));
    std::fs::remove_dir_all(service.root).unwrap();
}
#[tokio::test]
async fn failed_system_delivery_is_observable_and_not_repeated() {
    let service = fixture();
    let result = service
        .deliver_one("run", "system", &notice(), |_| {
            Err("permission denied".into())
        })
        .await
        .unwrap();
    assert_eq!(result.status, "error");
    let result = service
        .deliver_one("run", "system", &notice(), |_| panic!("must not retry"))
        .await
        .unwrap();
    assert_eq!(result.detail.as_deref(), Some("permission denied"));
    std::fs::remove_dir_all(service.root).unwrap();
}

#[tokio::test]
async fn external_failures_fall_back_to_system_once_without_repeating_successful_recipients() {
    use axum::{http::StatusCode, routing::post, Router};
    let service = fixture();
    let count = AtomicUsize::new(0);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let router = Router::new()
        .route("/ok", post(|| async { StatusCode::ACCEPTED }))
        .route("/bad", post(|| async { StatusCode::FORBIDDEN }));
    let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    for (id, path) in [("good", "ok"), ("bad", "bad")] {
        let mut c = channel();
        c.id = id.into();
        c.config
            .insert("webhookUrl".into(), format!("{base}/{path}"));
        service.save(c).await.unwrap();
    }
    let send = |n: &Notice| {
        assert!(n.text.contains("外部通知未全部送达"));
        count.fetch_add(1, Ordering::SeqCst);
        Ok(())
    };
    let first = service
        .deliver(
            "run".into(),
            vec!["good".into(), "bad".into(), "bad".into()],
            notice(),
            send,
        )
        .await
        .unwrap();
    assert_eq!(first.len(), 3);
    assert_eq!(
        first
            .iter()
            .find(|r| r.channel_id == "good")
            .unwrap()
            .status,
        "sent"
    );
    assert_eq!(
        first.iter().find(|r| r.channel_id == "bad").unwrap().status,
        "error"
    );
    assert_eq!(
        first
            .iter()
            .find(|r| r.channel_id == "system")
            .unwrap()
            .status,
        "sent"
    );
    assert_eq!(count.load(Ordering::SeqCst), 1);
    service
        .deliver(
            "run".into(),
            vec!["good".into(), "bad".into()],
            notice(),
            send,
        )
        .await
        .unwrap();
    assert_eq!(count.load(Ordering::SeqCst), 1);
    server.abort();
    std::fs::remove_dir_all(service.root).unwrap();
}
#[tokio::test]
async fn english_delivery_localizes_system_fallback_without_changing_the_result() {
    let service = fixture();
    let result = service
        .deliver(
            "english-run".into(),
            vec!["deleted-channel".into()],
            Notice {
                locale: Locale::English,
                ..notice()
            },
            |notice| {
                assert!(notice
                    .text
                    .starts_with("Some external notifications were not delivered."));
                assert!(notice.text.ends_with("测试正文"));
                Ok(())
            },
        )
        .await
        .unwrap();
    assert_eq!(
        result[0].detail.as_deref(),
        Some("通知渠道已删除，请重新绑定")
    );
    assert_eq!(result[1].status, "sent");
    std::fs::remove_dir_all(service.root).unwrap();
}

#[tokio::test]
async fn empty_bindings_deliver_to_system_by_default() {
    let service = fixture();
    let count = AtomicUsize::new(0);
    let result = service
        .deliver("run".into(), vec![], notice(), |_| {
            count.fetch_add(1, Ordering::SeqCst);
            Ok(())
        })
        .await
        .unwrap();
    assert_eq!(result.len(), 1);
    assert_eq!(result[0].channel_id, "system");
    assert_eq!(count.load(Ordering::SeqCst), 1);
    std::fs::remove_dir_all(service.root).unwrap();
}
