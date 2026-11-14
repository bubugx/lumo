//! Bounded, batched durable publication. Disk I/O stays off protocol readers;
//! live events are published only after the corresponding outbox commit.
use crate::{host_store::HostStore, types::AgentEvent};
use serde_json::json;
use std::sync::{
    atomic::{AtomicUsize, Ordering},
    mpsc::{sync_channel, SyncSender},
    Arc,
};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::watch;

const MAX_BYTES: usize = 32 * 1024 * 1024;
const MAX_EVENT: usize = 8 * 1024 * 1024;
const MAX_BATCH: usize = 128;
const BATCH_WINDOW: Duration = Duration::from_millis(12);
type Publish = Arc<dyn Fn(&AgentEvent, u64) + Send + Sync>;

pub struct Publisher {
    sender: SyncSender<(AgentEvent, usize)>,
    bytes: Arc<AtomicUsize>,
    failure: watch::Sender<u8>,
}
impl Publisher {
    pub fn submit(&self, event: AgentEvent) {
        if *self.failure.borrow() != 0 {
            return;
        }
        let size = serde_json::to_vec(&event)
            .map(|v| v.len())
            .unwrap_or(MAX_EVENT + 1);
        if size > MAX_EVENT
            || self
                .bytes
                .try_update(Ordering::AcqRel, Ordering::Acquire, |current| {
                    current
                        .checked_add(size)
                        .filter(|total| *total <= MAX_BYTES)
                })
                .is_err()
        {
            let _ = self.failure.send(1);
            return;
        }
        if self.sender.try_send((event, size)).is_err() {
            self.bytes.fetch_sub(size, Ordering::AcqRel);
            let _ = self.failure.send(1);
        }
    }
}

fn start(store: HostStore, publish: Publish) -> (Publisher, watch::Receiver<u8>) {
    let (sender, receiver) = sync_channel::<(AgentEvent, usize)>(2048);
    let bytes = Arc::new(AtomicUsize::new(0));
    let queued = bytes.clone();
    let (failure, failed) = watch::channel(0u8);
    let fail = failure.clone();
    // Tauri's blocking pool is independent of the WebView lifecycle. The
    // receiver drains after sender drop, including a CLI's final done event.
    tauri::async_runtime::spawn_blocking(move || {
        while let Ok((first, size)) = receiver.recv() {
            let mut batch = vec![first];
            let mut batch_bytes = size;
            let deadline = Instant::now() + BATCH_WINDOW;
            while batch.len() < MAX_BATCH && !batch.last().is_some_and(|e| e.kind == "done") {
                let Some(remaining) = deadline.checked_duration_since(Instant::now()) else {
                    break;
                };
                match receiver.recv_timeout(remaining) {
                    Ok((event, size)) => {
                        batch.push(event);
                        batch_bytes += size;
                    }
                    Err(_) => break,
                }
            }
            let stored = store.record_agent_events(&batch);
            queued.fetch_sub(batch_bytes, Ordering::AcqRel);
            match stored {
                Ok(records) => {
                    // Stored records exclude late callbacks after a done event.
                    // Pair by stream position, not kind: repeated text/tool
                    // deltas intentionally have the same kind.
                    for (event, record) in batch.iter().zip(records.iter()) {
                        publish(event, record.sequence);
                    }
                    if records
                        .last()
                        .is_some_and(|record| record.kind == "agent.done")
                    {
                        let _ = fail.send(2);
                        break;
                    }
                }
                Err(_) => {
                    let _ = fail.send(1);
                    break;
                }
            }
        }
    });
    (
        Publisher {
            sender,
            bytes,
            failure,
        },
        failed,
    )
}

pub fn for_app(app: AppHandle, store: HostStore) -> (Publisher, watch::Receiver<u8>) {
    start(
        store,
        Arc::new(move |event, sequence| {
            // Existing clients continue to consume normalized events. New clients
            // can use the durable sequence to bridge live delivery and replay.
            let _ = app.emit("host-event", json!({"sequence":sequence,"event":event}));
            let _ = app.emit("agent-event", event);
            if event.kind == "done" {
                app.state::<Arc<crate::host_team_runtime::Runtime>>()
                    .changed
                    .notify_waiters();
                app.state::<Arc<crate::host_execution::Runtime>>()
                    .changed
                    .notify_waiters();
                app.state::<Arc<crate::host_queue_runtime::Runtime>>()
                    .changed
                    .notify_waiters();
            }
        }),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;
    #[tokio::test]
    async fn stream_publication_observes_committed_receipts_and_outbox() {
        let root = std::env::temp_dir().join(format!("lumo-outbox-{}", uuid::Uuid::new_v4()));
        let store = HostStore::open(&root).unwrap();
        store.claim("r", "s", "agent.run", &json!({})).unwrap();
        store.transition("r", "running", &Value::Null).unwrap();
        let check = store.clone();
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let (publisher, failed) = start(
            store.clone(),
            Arc::new(move |event, sequence| {
                let replay = check.replay(sequence - 1, None, 1).unwrap();
                assert_eq!(replay.events[0].sequence, sequence);
                if event.kind == "done" {
                    assert_eq!(check.get("r").unwrap().unwrap().status, "succeeded");
                }
                tx.send((event.kind.clone(), sequence)).unwrap();
            }),
        );
        for kind in ["ready", "text", "done"] {
            publisher.submit(AgentEvent {
                run_id: "r".into(),
                session_id: "s".into(),
                kind: kind.into(),
                data: if kind == "done" {
                    json!({"status":"completed"})
                } else {
                    json!({"text":"ok"})
                },
            });
        }
        drop(publisher);
        let mut received = vec![];
        while let Some(event) = tokio::time::timeout(Duration::from_secs(3), rx.recv())
            .await
            .unwrap()
        {
            received.push(event);
        }
        assert_eq!(
            received.iter().map(|e| e.0.as_str()).collect::<Vec<_>>(),
            vec!["ready", "text", "done"]
        );
        assert!(received.windows(2).all(|w| w[1].1 > w[0].1));
        assert_eq!(*failed.borrow(), 2);
        std::fs::remove_dir_all(root).unwrap();
    }
    #[tokio::test]
    async fn refuses_oversized_events_instead_of_unbounded_memory_growth() {
        let root = std::env::temp_dir().join(format!("lumo-outbox-size-{}", uuid::Uuid::new_v4()));
        let store = HostStore::open(&root).unwrap();
        let (publisher, failed) =
            start(store, Arc::new(|_, _| panic!("oversized event published")));
        publisher.submit(AgentEvent {
            run_id: "r".into(),
            session_id: "s".into(),
            kind: "text".into(),
            data: json!({"text":"x".repeat(MAX_EVENT)}),
        });
        assert_eq!(*failed.borrow(), 1);
        drop(publisher);
        std::fs::remove_dir_all(root).unwrap();
    }
}
