use std::{
    collections::HashMap,
    sync::{Arc, Mutex, Weak},
};
use tokio::sync::{
    Mutex as AsyncMutex, OwnedMutexGuard, OwnedRwLockReadGuard, OwnedRwLockWriteGuard,
    OwnedSemaphorePermit, RwLock, Semaphore,
};

pub(super) struct Scheduler {
    desktop: Arc<RwLock<()>>,
    observation_slots: Arc<Semaphore>,
    runs: Mutex<HashMap<String, Weak<AsyncMutex<()>>>>,
    targets: Mutex<HashMap<String, Weak<AsyncMutex<()>>>>,
}

pub(super) enum Permit {
    Exclusive {
        _desktop: OwnedRwLockWriteGuard<()>,
    },
    Observation {
        _desktop: OwnedRwLockReadGuard<()>,
        _slot: OwnedSemaphorePermit,
        _run: OwnedMutexGuard<()>,
        _target: OwnedMutexGuard<()>,
    },
}

impl Default for Scheduler {
    fn default() -> Self {
        Self {
            desktop: Arc::default(),
            observation_slots: Arc::new(Semaphore::new(2)),
            runs: Mutex::default(),
            targets: Mutex::default(),
        }
    }
}

fn lane(
    lanes: &Mutex<HashMap<String, Weak<AsyncMutex<()>>>>,
    key: &str,
) -> Result<Arc<AsyncMutex<()>>, String> {
    let mut lanes = lanes.lock().map_err(|_| "电脑操作队列不可用")?;
    lanes.retain(|_, lane| lane.strong_count() != 0);
    if let Some(lane) = lanes.get(key).and_then(Weak::upgrade) {
        return Ok(lane);
    }
    let lane = Arc::new(AsyncMutex::new(()));
    lanes.insert(key.to_owned(), Arc::downgrade(&lane));
    Ok(lane)
}

impl Scheduler {
    pub(super) async fn acquire(
        &self,
        observation: Option<(&str, &str)>,
    ) -> Result<Permit, String> {
        let Some((run, target)) = observation else {
            return Ok(Permit::Exclusive {
                _desktop: self.desktop.clone().write_owned().await,
            });
        };
        // One latest snapshot per run, and one native AX walk per target.
        // Wait for those lanes before entering the fair desktop queue.
        let run = lane(&self.runs, run)?.lock_owned().await;
        let target = lane(&self.targets, target)?.lock_owned().await;
        let slot = self
            .observation_slots
            .clone()
            .acquire_owned()
            .await
            .map_err(|_| "电脑观察队列不可用")?;
        Ok(Permit::Observation {
            _desktop: self.desktop.clone().read_owned().await,
            _slot: slot,
            _run: run,
            _target: target,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[tokio::test]
    async fn snapshots_overlap_only_for_distinct_runs_and_targets() {
        let scheduler = Scheduler::default();
        let first = Arc::new(scheduler.acquire(Some(("a", "one"))).await.unwrap());
        let native = first.clone();
        drop(first);
        let second = scheduler.acquire(Some(("b", "two"))).await.unwrap();
        for request in [
            Some(("a", "three")),
            Some(("c", "one")),
            Some(("c", "three")),
            None,
        ] {
            assert!(
                tokio::time::timeout(Duration::from_millis(10), scheduler.acquire(request))
                    .await
                    .is_err()
            );
        }
        drop(second);
        drop(native);
        let _writer = scheduler.acquire(None).await.unwrap();
        assert!(
            tokio::time::timeout(
                Duration::from_millis(10),
                scheduler.acquire(Some(("a", "one")))
            )
            .await
            .is_err()
        );
    }
}
