//! Bounded, batched durable publication. Disk I/O stays off protocol readers;
//! live events are published only after the corresponding outbox commit.
use crate::{host_store::HostStore, types::AgentEvent};
use serde_json::json;
use std::sync::{
    atomic::{AtomicUsize, Ordering},
    Arc, Mutex, Condvar,
};
use std::collections::VecDeque;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::watch;

const MAX_BYTES: usize = 32 * 1024 * 1024;
const MAX_EVENT: usize = 8 * 1024 * 1024;
const MAX_BATCH: usize = 128;
const BATCH_WINDOW: Duration = Duration::from_millis(12);
type Publish = Arc<dyn Fn(&AgentEvent, u64) + Send + Sync>;

pub struct Publisher {
    queue: Arc<(Mutex<Pending>, Condvar)>,
    bytes: Arc<AtomicUsize>,
    failure: watch::Sender<u8>,
}
#[derive(Default)]
struct Pending { events: VecDeque<(AgentEvent, usize)>, closed: bool }
fn merge_delta(previous: &mut AgentEvent, next: &AgentEvent) -> bool {
    if previous.run_id != next.run_id || previous.session_id != next.session_id || previous.kind != next.kind
        || !matches!(next.kind.as_str(), "text" | "thinking") || previous.data["delta"] != true || next.data["delta"] != true { return false; }
    let Some(a) = previous.data.as_object_mut() else { return false; };
    let Some(b) = next.data.as_object() else { return false; };
    if a.len() != b.len() || b.iter().any(|(k,v)| k != "text" && a.get(k) != Some(v)) { return false; }
    let Some(text) = b.get("text").and_then(|v| v.as_str()) else { return false; };
    let Some(serde_json::Value::String(current)) = a.get_mut("text") else { return false; };
    current.push_str(text);
    true
}
impl Drop for Publisher {
    fn drop(&mut self) {
        let (lock, ready) = &*self.queue;
        if let Ok(mut pending) = lock.lock() { pending.closed = true; ready.notify_one(); }
    }
}
impl Publisher {
    pub fn submit(&self, event: AgentEvent) {
        if *self.failure.borrow() != 0 {
            return;
        }
        let size = serde_json::to_vec(&event)
            .map(|v| v.len())
            .unwrap_or(MAX_EVENT + 1);
        if size > MAX_EVENT {
            // Large text snapshots are safely representable as one replacement
            // followed by ordered deltas. Never truncate output or split JSON
            // tool records whose meaning depends on the complete object.
            if matches!(event.kind.as_str(), "text" | "thinking") {
                if let Some(text) = event.data["text"].as_str() {
                    if text.len() > MAX_EVENT / 2 {
                        let mut start=0;
                        while start<text.len() {
                            let mut end=(start+MAX_EVENT/2).min(text.len());
                            while !text.is_char_boundary(end) {end-=1;}
                            let mut part=event.clone();part.data["text"]=json!(&text[start..end]);
                            if start>0 {part.data["delta"]=json!(true);}
                            self.submit(part);start=end;
                        }
                        return;
                    }
                }
            }
            let _ = self.failure.send(4); return;
        }
        if self
                .bytes
                .try_update(Ordering::AcqRel, Ordering::Acquire, |current| {
                    current
                        .checked_add(size)
                        .filter(|total| *total <= MAX_BYTES)
                })
                .is_err()
        {
            let _ = self.failure.send(3);
            return;
        }
        let (lock, ready) = &*self.queue;
        let Ok(mut pending) = lock.lock() else {
            self.bytes.fetch_sub(size, Ordering::AcqRel);
            let _ = self.failure.send(1);
            return;
        };
        if let Some((previous, previous_size)) = pending.events.back_mut() {
            if *previous_size + size <= MAX_EVENT && merge_delta(previous, &event) {
                *previous_size += size;
                ready.notify_one();
                return;
            }
        }
        if pending.closed || pending.events.len() >= 2048 {
            self.bytes.fetch_sub(size, Ordering::AcqRel);
            let _ = self.failure.send(3);
            return;
        }
        pending.events.push_back((event,size));
        ready.notify_one();
    }
}

fn start(store: HostStore, publish: Publish) -> (Publisher, watch::Receiver<u8>) {
    let queue = Arc::new((Mutex::new(Pending::default()), Condvar::new()));
    let receive = queue.clone();
    let bytes = Arc::new(AtomicUsize::new(0));
    let queued = bytes.clone();
    let (failure, failed) = watch::channel(0u8);
    let fail = failure.clone();
    // Tauri's blocking pool is independent of the WebView lifecycle. The
    // receiver drains after sender drop, including a CLI's final done event.
    tauri::async_runtime::spawn_blocking(move || {
        loop {
            let (lock, ready) = &*receive;
            let mut pending = lock.lock().unwrap();
            while pending.events.is_empty() && !pending.closed { pending = ready.wait(pending).unwrap(); }
            let Some((first, size)) = pending.events.pop_front() else { break; };
            let mut batch = vec![first];
            let mut batch_bytes = size;
            let deadline = Instant::now() + BATCH_WINDOW;
            while batch.len() < MAX_BATCH && !batch.last().is_some_and(|e| e.kind == "done") {
                let Some(remaining) = deadline.checked_duration_since(Instant::now()) else {
                    break;
                };
                if let Some((event,size)) = pending.events.pop_front() {
                        batch.push(event);
                        batch_bytes += size;
                } else if pending.closed { break; }
                else {
                    let (next, timed) = ready.wait_timeout(pending, remaining).unwrap();
                    pending = next;
                    if timed.timed_out() { break; }
                }
            }
            drop(pending);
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
                Err(error) => {
                    let error=error.to_lowercase();
                    let code=if error.contains("locked") || error.contains("busy") {5}
                        else if error.contains("disk is full") || error.contains("disk full") {6}
                        else if error.contains("readonly") || error.contains("permission") {7}
                        else {1};
                    let _ = fail.send(code);
                    break;
                }
            }
        }
    });
    (
        Publisher {
            queue,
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
    #[test]
    fn merges_only_adjacent_deltas_for_the_same_block_without_losing_content() {
        let event = |id: &str, text: &str| AgentEvent { run_id: "r".into(), session_id: "s".into(), kind: "text".into(), data: json!({"id":id,"text":text,"delta":true}) };
        let mut first = event("one", "你好");
        assert!(merge_delta(&mut first, &event("one", "世界")));
        assert_eq!(first.data["text"], "你好世界");
        assert!(!merge_delta(&mut first, &event("two", "不应合并")));
        let mut replacement = event("one", "完整快照"); replacement.data["delta"] = json!(false);
        assert!(!merge_delta(&mut first, &replacement));
    }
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
            kind: "tool".into(),
            data: json!({"text":"x".repeat(MAX_EVENT)}),
        });
        assert_eq!(*failed.borrow(), 4);
        drop(publisher);
        std::fs::remove_dir_all(root).unwrap();
    }
    #[tokio::test]
    async fn burst_deltas_preserve_all_text_and_commit_completion() {
        let root=std::env::temp_dir().join(format!("lumo-outbox-burst-{}",uuid::Uuid::new_v4()));
        let store=HostStore::open(&root).unwrap();store.claim("r","s","agent.run",&json!({})).unwrap();
        store.transition("r","running",&Value::Null).unwrap();
        let output=Arc::new(Mutex::new(String::new()));let seen=output.clone();
        let (publisher,mut failed)=start(store,Arc::new(move |event,_| {
            if event.kind=="text" {seen.lock().unwrap().push_str(event.data["text"].as_str().unwrap());}
        }));
        for _ in 0..12000 {publisher.submit(AgentEvent{run_id:"r".into(),session_id:"s".into(),kind:"text".into(),data:json!({"id":"body","text":"中a","delta":true})});}
        publisher.submit(AgentEvent{run_id:"r".into(),session_id:"s".into(),kind:"done".into(),data:json!({"status":"completed"})});
        tokio::time::timeout(Duration::from_secs(10),failed.wait_for(|status|*status!=0)).await.unwrap().unwrap();
        assert_eq!(*failed.borrow(),2);assert_eq!(*output.lock().unwrap(),"中a".repeat(12000));
        drop(publisher);std::fs::remove_dir_all(root).unwrap();
    }
}
