//! Poll writes independently from reads. A congested write must never prevent
//! receiving peer changes, close frames or already-arriving replies.
use futures_util::{Sink, SinkExt};
use std::{
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::Message;

pub const WRITE_TIMEOUT: &str = "中继发送超时，正在恢复";
pub const QUEUE_FULL: &str = "连接发送队列繁忙，正在恢复";
pub const MAX_MESSAGE_BYTES: usize = 1024 * 1024;
/// Reserve priority for relay authentication and keepalives. Encrypted business
/// packets can be small too, and must not consume the keepalive queue.
pub fn relay_control(text: &str) -> bool {
    text.len() < 16 * 1024
        && serde_json::from_str::<serde_json::Value>(text)
            .is_ok_and(|value| matches!(value["type"].as_str(), Some("auth" | "ping" | "pong")))
}
struct Outbound {
    message: Message,
    epoch: Option<u64>,
}
pub struct Outbox {
    control: mpsc::Sender<Outbound>,
    data: mpsc::Sender<Outbound>,
    epoch: Arc<AtomicU64>,
    started: Arc<Mutex<Option<Instant>>>,
}
impl Outbox {
    pub fn peer(&self, message: Message, control: bool) -> Result<(), String> {
        self.send(message, control, Some(self.epoch.load(Ordering::Acquire)))
    }
    pub fn write_started(&self) -> Instant {
        self.started
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .unwrap_or_else(Instant::now)
    }
    pub fn set_epoch(&self, epoch: u64) {
        self.epoch.store(epoch, Ordering::Release);
    }
    pub fn send(&self, message: Message, control: bool, epoch: Option<u64>) -> Result<(), String> {
        if message.len() > MAX_MESSAGE_BYTES {
            return Err("远程消息过大".into());
        }
        let queue = if control { &self.control } else { &self.data };
        queue
            .try_send(Outbound { message, epoch })
            .map_err(|error| match error {
                mpsc::error::TrySendError::Full(_) => QUEUE_FULL.into(),
                mpsc::error::TrySendError::Closed(_) => "连接已断开".into(),
            })
    }
}

pub fn writer<S>(
    sink: S,
) -> (
    Outbox,
    impl std::future::Future<Output = Result<(), String>>,
)
where
    S: Sink<Message> + Unpin,
    S::Error: std::fmt::Display,
{
    writer_with_timeout(sink, Duration::from_secs(10))
}
fn writer_with_timeout<S>(
    mut sink: S,
    timeout: Duration,
) -> (
    Outbox,
    impl std::future::Future<Output = Result<(), String>>,
)
where
    S: Sink<Message> + Unpin,
    S::Error: std::fmt::Display,
{
    let (control, mut controls) = mpsc::channel::<Outbound>(8);
    let (data, mut packets) = mpsc::channel::<Outbound>(32);
    let epoch = Arc::new(AtomicU64::new(0));
    let current = epoch.clone();
    let started = Arc::new(Mutex::new(None));
    let writing = started.clone();
    (
        Outbox {
            control,
            data,
            epoch,
            started,
        },
        async move {
            loop {
                let pending = tokio::select! {
                    biased;
                    control = controls.recv() => control,
                    packet = packets.recv() => packet,
                }
                .ok_or("连接已断开")?;
                if pending
                    .epoch
                    .is_some_and(|epoch| current.load(Ordering::Acquire) != epoch)
                {
                    continue;
                }
                *writing.lock().unwrap_or_else(|error| error.into_inner()) = Some(Instant::now());
                tokio::time::timeout(timeout, sink.send(pending.message))
                    .await
                    .map_err(|_| WRITE_TIMEOUT.to_string())?
                    .map_err(|error| error.to_string())?;
                *writing.lock().unwrap_or_else(|error| error.into_inner()) = None;
            }
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        pin::Pin,
        task::{Context, Poll},
    };

    struct Stalled;
    struct Recording(Arc<Mutex<Vec<Message>>>);
    impl Sink<Message> for Recording {
        type Error = std::io::Error;
        fn poll_ready(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<Result<(), Self::Error>> {
            Poll::Ready(Ok(()))
        }
        fn start_send(self: Pin<&mut Self>, message: Message) -> Result<(), Self::Error> {
            self.0.lock().unwrap().push(message);
            Ok(())
        }
        fn poll_flush(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<Result<(), Self::Error>> {
            Poll::Ready(Ok(()))
        }
        fn poll_close(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<Result<(), Self::Error>> {
            Poll::Ready(Ok(()))
        }
    }
    impl Sink<Message> for Stalled {
        type Error = std::io::Error;
        fn poll_ready(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<Result<(), Self::Error>> {
            Poll::Pending
        }
        fn start_send(self: Pin<&mut Self>, _: Message) -> Result<(), Self::Error> {
            unreachable!()
        }
        fn poll_flush(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<Result<(), Self::Error>> {
            Poll::Pending
        }
        fn poll_close(self: Pin<&mut Self>, _: &mut Context<'_>) -> Poll<Result<(), Self::Error>> {
            Poll::Ready(Ok(()))
        }
    }
    #[tokio::test]
    async fn blocked_writes_allow_incoming_progress_and_expire() {
        let (outbox, write) = writer_with_timeout(Stalled, Duration::from_millis(60));
        outbox
            .send(Message::Text("blocked".into()), false, None)
            .unwrap();
        tokio::pin!(write);
        let mut reads = 0;
        let mut tick = tokio::time::interval(Duration::from_millis(5));
        let error = loop {
            tokio::select! {
                result = &mut write => break result.unwrap_err(),
                _ = tick.tick() => reads += 1,
            }
        };
        assert!(reads >= 3, "read loop was blocked by the pending write");
        assert_eq!(error, WRITE_TIMEOUT);
    }
    #[tokio::test]
    async fn control_traffic_has_reserved_capacity_and_full_queue_is_explicit() {
        let (outbox, _write) = writer(Stalled);
        for _ in 0..32 {
            outbox
                .send(Message::Text("data".into()), false, None)
                .unwrap();
        }
        assert_eq!(
            outbox
                .send(Message::Text("overflow".into()), false, None)
                .unwrap_err(),
            QUEUE_FULL
        );
        outbox
            .send(Message::Ping(vec![1].into()), true, None)
            .unwrap();
    }
    #[test]
    fn short_business_packets_do_not_compete_with_relay_keepalives() {
        assert!(relay_control(r#"{"type":"auth","role":"mobile"}"#));
        assert!(relay_control(r#"{"type":"ping"}"#));
        assert!(!relay_control(r#"{"type":"packet","payload":{"v":1}}"#));
        assert!(!relay_control("malformed"));
    }
    #[tokio::test]
    async fn queued_old_peer_replies_are_skipped_and_control_precedes_bulk() {
        let received = Arc::new(Mutex::new(Vec::new()));
        let (outbox, write) = writer(Recording(received.clone()));
        outbox
            .send(Message::Text("old-reply".into()), false, Some(1))
            .unwrap();
        outbox.set_epoch(2);
        outbox
            .send(Message::Text("bulk".into()), false, Some(2))
            .unwrap();
        outbox
            .send(Message::Text("control".into()), true, Some(2))
            .unwrap();
        tokio::pin!(write);
        assert!(futures_util::poll!(&mut write).is_pending());
        let received = received.lock().unwrap();
        assert_eq!(received.len(), 2);
        assert_eq!(received[0].to_text().unwrap(), "control");
        assert_eq!(received[1].to_text().unwrap(), "bulk");
    }
}
