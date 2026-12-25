use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, LazyLock, Mutex},
    time::{Duration, Instant},
};
use tokio::sync::Mutex as AsyncMutex;

const REUSE: Duration = Duration::from_secs(2);
const BATCH: Duration = Duration::from_millis(35);
const MAX_PROJECTS: usize = 32;
static SCANS: LazyLock<Scans> = LazyLock::new(Scans::default);

#[derive(Default)]
struct Scans(Mutex<HashMap<PathBuf, (Instant, Arc<AsyncMutex<Project>>)>>);

#[derive(Default)]
struct Project {
    details: Option<Sample>,
    baseline: Option<Sample>,
}

struct Sample {
    started: Instant,
    completed: Instant,
    value: Value,
}

impl Sample {
    fn usable(&self, since: Option<Instant>) -> bool {
        match since {
            Some(boundary) => self.started >= boundary,
            None => self.completed.elapsed() < REUSE,
        }
    }
}

impl Scans {
    fn project(&self, cwd: &Path) -> Arc<AsyncMutex<Project>> {
        let mut projects = self.0.lock().unwrap();
        while projects.len() >= MAX_PROJECTS && !projects.contains_key(cwd) {
            let oldest = projects
                .iter()
                .filter(|(_, (_, project))| Arc::strong_count(project) == 1)
                .min_by_key(|(_, (used, _))| *used)
                .map(|(cwd, _)| cwd.clone());
            if let Some(oldest) = oldest {
                projects.remove(&oldest);
            } else {
                break;
            }
        }
        let (used, project) = projects
            .entry(cwd.to_owned())
            .or_insert_with(|| (Instant::now(), Arc::default()));
        *used = Instant::now();
        project.clone()
    }

    async fn read(
        &self,
        cwd: PathBuf,
        details: bool,
        since: Option<Instant>,
        scan: impl FnOnce(&str, bool) -> Result<Value, String> + Send + 'static,
    ) -> Result<Value, String> {
        let cwd = scope(cwd).await?;
        let mut project = self.project(&cwd).lock_owned().await;
        if details {
            if let Some(sample) = project
                .details
                .as_ref()
                .filter(|sample| sample.usable(since))
            {
                return Ok(sample.value.clone());
            }
        } else {
            if let Some(sample) = project
                .baseline
                .as_ref()
                .filter(|sample| sample.usable(since))
            {
                return Ok(sample.value.clone());
            }
            if let Some(sample) = project
                .details
                .as_ref()
                .filter(|sample| sample.usable(since))
            {
                let files: Vec<_> = sample.value["files"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .map(|file| json!({"path":file["path"],"stamp":file["stamp"]}))
                    .collect();
                return Ok(
                    json!({"repository":sample.value["repository"],"branch":"","files":files}),
                );
            }
        }

        // Coalesce boundaries raised by one filesystem burst. Once Git has
        // started, a later boundary must get a new observation.
        tokio::time::sleep(BATCH).await;
        tokio::task::spawn_blocking(move || {
            let started = Instant::now();
            let result = scan(&cwd.to_string_lossy(), details);
            let sample = result.as_ref().ok().map(|value| Sample {
                started,
                completed: Instant::now(),
                value: value.clone(),
            });
            if details {
                project.details = sample;
                project.baseline = None;
            } else {
                project.baseline = sample;
            }
            result
        })
        .await
        .map_err(|error| error.to_string())?
    }

    async fn cached(&self, cwd: PathBuf) -> Result<Value, String> {
        let cwd = scope(cwd).await?;
        let project = self.0.lock().unwrap().get_mut(&cwd).map(|(used, project)| {
            *used = Instant::now();
            project.clone()
        });
        let Some(project) = project else {
            return Ok(Value::Null);
        };
        let project = project.lock().await;
        Ok(project
            .details
            .as_ref()
            .map_or(Value::Null, |sample| sample.value.clone()))
    }
}

async fn scope(cwd: PathBuf) -> Result<PathBuf, String> {
    // Aliases to the same directory share one observation. Worktrees and
    // subfolder scopes keep their own relative file lists.
    tokio::task::spawn_blocking(move || dunce::canonicalize(&cwd).unwrap_or(cwd))
        .await
        .map_err(|error| error.to_string())
}

pub(crate) async fn read(
    cwd: String,
    details: bool,
    since: Option<Instant>,
) -> Result<Value, String> {
    SCANS
        .read(cwd.into(), details, since, crate::read_git_snapshot)
        .await
}

pub(crate) async fn cached(cwd: String) -> Result<Value, String> {
    // An event sent after a native scan must never start a second scan if
    // WebView delivery was delayed beyond the normal reuse interval.
    SCANS.cached(cwd.into()).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    fn directory() -> PathBuf {
        let root = std::env::temp_dir().join(format!("lumo-git-cache-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        root
    }

    fn counted(
        calls: Arc<AtomicUsize>,
    ) -> impl FnOnce(&str, bool) -> Result<Value, String> + Send + 'static {
        move |_, _| Ok(json!(calls.fetch_add(1, Ordering::SeqCst)))
    }

    #[tokio::test]
    async fn shares_reads_across_aliases_and_keeps_other_projects_separate() {
        let scans = Scans::default();
        let a = directory();
        let b = directory();
        let calls = Arc::new(AtomicUsize::new(0));
        let (first, second) = tokio::join!(
            scans.read(a.clone(), true, None, counted(calls.clone())),
            scans.read(a.join("."), true, None, counted(calls.clone())),
        );
        assert_eq!(first.unwrap(), 0);
        assert_eq!(second.unwrap(), 0);
        assert_eq!(
            scans
                .read(b.clone(), true, None, counted(calls.clone()))
                .await
                .unwrap(),
            1
        );
        assert_eq!(
            scans
                .read(a.clone(), true, None, counted(calls.clone()))
                .await
                .unwrap(),
            0
        );
        assert_eq!(calls.load(Ordering::SeqCst), 2);
        std::fs::remove_dir(a).unwrap();
        std::fs::remove_dir(b).unwrap();
    }

    #[tokio::test]
    async fn a_terminal_boundary_does_not_reuse_a_scan_already_underway() {
        let scans = Arc::new(Scans::default());
        let cwd = directory();
        let (start, started) = tokio::sync::oneshot::channel();
        let (finish, wait) = std::sync::mpsc::channel();
        let first = tokio::spawn({
            let scans = scans.clone();
            let cwd = cwd.clone();
            async move {
                scans
                    .read(cwd, true, None, move |_, _| {
                        start.send(()).unwrap();
                        wait.recv_timeout(Duration::from_secs(2)).unwrap();
                        Ok(json!("old"))
                    })
                    .await
            }
        });
        started.await.unwrap();
        let boundary = Instant::now();
        finish.send(()).unwrap();
        let count = Arc::new(AtomicUsize::new(0));
        let (terminal, panel) = tokio::join!(
            scans.read(cwd.clone(), true, Some(boundary), counted(count.clone())),
            scans.read(cwd.clone(), true, Some(boundary), counted(count.clone())),
        );
        assert_eq!(first.await.unwrap().unwrap(), "old");
        assert_eq!(terminal.unwrap(), 0);
        assert_eq!(panel.unwrap(), 0);
        assert_eq!(count.load(Ordering::SeqCst), 1);
        std::fs::remove_dir(cwd).unwrap();
    }

    #[tokio::test]
    async fn detailed_observation_can_seed_a_baseline_but_older_data_cannot() {
        let scans = Scans::default();
        let cwd = directory();
        let boundary = Instant::now();
        scans
            .read(cwd.clone(), true, Some(boundary), |_, _| {
                Ok(json!({"repository":true,"branch":"main","files":[
                    {"path":"notes.md","stamp":"first","additions":4}
                ]}))
            })
            .await
            .unwrap();
        let baseline = scans
            .read(cwd.clone(), false, Some(boundary), |_, _| {
                panic!("the detailed scan already started after this boundary")
            })
            .await
            .unwrap();
        assert_eq!(
            baseline,
            json!({"repository":true,"branch":"","files":[
                {"path":"notes.md","stamp":"first"}
            ]})
        );

        let error = scans
            .read(cwd.clone(), true, Some(Instant::now()), |_, _| {
                Err("unavailable".into())
            })
            .await
            .unwrap_err();
        assert_eq!(error, "unavailable");
        let retried = scans
            .read(cwd.clone(), true, None, |_, _| Ok(json!("retried")))
            .await
            .unwrap();
        assert_eq!(retried, "retried");
        std::fs::remove_dir(cwd).unwrap();
    }

    #[tokio::test]
    async fn observed_reads_can_use_an_expired_sample_and_return_null_on_miss() {
        let scans = Scans::default();
        let cwd = directory();
        assert!(scans.cached(cwd.clone()).await.unwrap().is_null());
        scans
            .read(cwd.clone(), true, None, |_, _| Ok(json!("old")))
            .await
            .unwrap();
        let key = scope(cwd.clone()).await.unwrap();
        {
            let project = scans.project(&key);
            let mut project = project.lock().await;
            project.details.as_mut().unwrap().completed -= REUSE;
        }
        assert_eq!(scans.cached(cwd.clone()).await.unwrap(), "old");
        assert_eq!(
            scans
                .read(cwd.clone(), true, None, |_, _| Ok(json!("new")))
                .await
                .unwrap(),
            "new"
        );
        std::fs::remove_dir(cwd).unwrap();
    }
}
