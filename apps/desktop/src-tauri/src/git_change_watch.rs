use notify::{Event, RecommendedWatcher, RecursiveMode, Watcher};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, OnceLock, Weak},
    time::{Duration, Instant},
};
use tokio::sync::watch;

const SAMPLE_INTERVAL: Duration = Duration::from_secs(5);
const BATCH_DELAY: Duration = Duration::from_millis(100);
static DIRECTORIES: OnceLock<Mutex<HashMap<PathBuf, Weak<Directory>>>> = OnceLock::new();

struct Directory {
    updated: watch::Receiver<Option<Instant>>,
    _watcher: RecommendedWatcher,
}

fn relevant(event: &Event, root: &Path, admin: Option<&Path>) -> bool {
    event.need_rescan()
        || (event.kind.is_create() || event.kind.is_modify() || event.kind.is_remove())
            && event.paths.iter().any(|path| {
                if admin.is_some_and(|admin| {
                    path.strip_prefix(admin)
                        .is_ok_and(|name| name == Path::new("index") || name == Path::new("HEAD"))
                }) {
                    return true;
                }
                let Ok(path) = path.strip_prefix(root) else {
                    return false;
                };
                if path.starts_with(".lumo/sessions") {
                    return false;
                }
                let mut components = path.components();
                if !components.any(|part| part.as_os_str() == ".git") {
                    return true;
                }
                let git = components.as_path();
                // Object packing and reflog writes cannot change the worktree status.
                git.as_os_str().is_empty()
                    || git == Path::new("index")
                    || git == Path::new("HEAD")
                    || git == Path::new("packed-refs")
                    || git.starts_with("refs/heads")
            })
}

async fn relay(
    mut dirty: watch::Receiver<Option<Instant>>,
    updates: watch::Sender<Option<Instant>>,
) {
    while dirty.changed().await.is_ok() {
        tokio::time::sleep(BATCH_DELAY).await;
        let since = *dirty.borrow_and_update();
        if updates.send(since).is_err() {
            break;
        }
        tokio::time::sleep(SAMPLE_INTERVAL).await;
    }
}

fn directory(cwd: String) -> Option<Arc<Directory>> {
    let root = dunce::canonicalize(cwd).ok()?;
    let registry = DIRECTORIES.get_or_init(Mutex::default);
    if let Some(existing) = registry.lock().ok()?.get(&root).and_then(Weak::upgrade) {
        return Some(existing);
    }
    // Recursive registration may walk the whole project. Don't block other roots.
    let (signal, dirty) = watch::channel(None);
    let watched = root.clone();
    let admin = crate::plugin_git::worktree_git_directory(&root)
        .and_then(|path| dunce::canonicalize(path).ok())
        .filter(|path| !path.starts_with(&root));
    let watched_admin = admin.clone();
    let handler = move |event: notify::Result<Event>| {
        if event.is_ok_and(|event| relevant(&event, &watched, watched_admin.as_deref())) {
            signal.send_replace(Some(Instant::now()));
        }
    };
    let config = notify::Config::default().with_follow_symlinks(false);
    let mut watcher = RecommendedWatcher::new(handler, config).ok()?;
    watcher.watch(&root, RecursiveMode::Recursive).ok()?;
    if let Some(admin) = admin {
        let _ = watcher.watch(&admin, RecursiveMode::NonRecursive);
    }
    let mut directories = registry.lock().ok()?;
    if let Some(existing) = directories.get(&root).and_then(Weak::upgrade) {
        return Some(existing);
    }
    directories.retain(|_, directory| directory.strong_count() > 0);
    let (updates, updated) = watch::channel(None);
    tauri::async_runtime::spawn(relay(dirty, updates));
    let directory = Arc::new(Directory {
        updated,
        _watcher: watcher,
    });
    directories.insert(root, Arc::downgrade(&directory));
    Some(directory)
}

/// Each run keeps its own cursor while listeners for one directory share a native watcher.
pub(crate) struct Watch {
    directory: Arc<Directory>,
    seen: Option<Instant>,
}

impl Watch {
    pub(crate) async fn new(cwd: String) -> Option<Self> {
        let directory = tauri::async_runtime::spawn_blocking(move || directory(cwd))
            .await
            .ok()??;
        let seen = *directory.updated.borrow();
        Some(Self { directory, seen })
    }

    pub(crate) fn take_due(&mut self) -> Option<Instant> {
        let updated = *self.directory.updated.borrow();
        if updated <= self.seen {
            return None;
        }
        self.seen = updated;
        updated
    }

    pub(crate) async fn wait_due(&self) {
        let mut receiver = self.directory.updated.clone();
        if receiver.wait_for(|at| *at > self.seen).await.is_err() {
            // A closed OS watcher leaves terminal capture available. It must
            // not repeatedly wake the task's select loop.
            std::future::pending::<()>().await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn session_storage_and_private_refs_do_not_trigger_a_git_sample() {
        use notify::{event::ModifyKind, EventKind};

        let root = Path::new("workspace");
        let changed = |path| {
            relevant(
                &Event::new(EventKind::Modify(ModifyKind::Any)).add_path(root.join(path)),
                root,
                None,
            )
        };
        assert!(!changed(".lumo/sessions/session-id/transcript.jsonl"));
        assert!(!changed("repo/.git/refs/lumo/checkpoints/current"));
        assert!(!changed(".git/objects/pack"));
        assert!(changed("repo/.git/index"));
        assert!(changed(".lumo/rules/git.md"));
        assert!(changed("repo/src/main.rs"));
    }

    #[tokio::test]
    async fn a_closed_watcher_does_not_wake_the_run_repeatedly() {
        let (updates, updated) = watch::channel(None);
        let watch = Watch {
            directory: Arc::new(Directory {
                updated,
                _watcher: notify::recommended_watcher(|_: notify::Result<Event>| {}).unwrap(),
            }),
            seen: None,
        };
        drop(updates);
        assert!(
            tokio::time::timeout(Duration::from_millis(20), watch.wait_due())
                .await
                .is_err()
        );
    }

    #[tokio::test]
    async fn an_idle_shared_directory_only_requests_a_sample_after_changes() {
        let root = std::env::temp_dir().join(format!("lumo-git-watch-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        let cwd = root.to_str().unwrap().to_owned();
        let (first, second) = tokio::join!(Watch::new(cwd.clone()), Watch::new(format!("{cwd}/.")));
        let (mut first, mut second) = (first.unwrap(), second.unwrap());
        assert!(Arc::ptr_eq(&first.directory, &second.directory));
        assert_eq!(first.take_due(), None);
        assert_eq!(second.take_due(), None);

        std::fs::write(root.join("tracked.md"), "an edit").unwrap();
        tokio::time::timeout(Duration::from_secs(4), first.wait_due())
            .await
            .unwrap();
        let changed = first.take_due().unwrap();
        assert_eq!(second.take_due(), Some(changed));
        assert_eq!(first.take_due(), None);

        std::fs::write(root.join("tracked.md"), "a second edit").unwrap();
        assert!(
            tokio::time::timeout(Duration::from_millis(250), first.wait_due())
                .await
                .is_err()
        );
        assert_eq!(first.take_due(), None);
        assert_eq!(second.take_due(), None);
        drop((first, second));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[tokio::test]
    async fn a_linked_worktree_observes_index_changes_outside_its_working_directory() {
        let root = std::env::temp_dir().join(format!("lumo-git-index-{}", uuid::Uuid::new_v4()));
        let repo = root.join("repo");
        let admin = root.join("admin");
        std::fs::create_dir_all(&repo).unwrap();
        std::fs::create_dir(&admin).unwrap();
        std::fs::write(repo.join(".git"), "gitdir: ../admin\n").unwrap();
        let nested = repo.join("nested");
        std::fs::create_dir(&nested).unwrap();
        let mut watch = Watch::new(nested.to_str().unwrap().to_owned())
            .await
            .unwrap();

        std::fs::write(admin.join("index"), "staged").unwrap();
        tokio::time::timeout(Duration::from_secs(4), watch.wait_due())
            .await
            .unwrap();
        assert!(watch.take_due().is_some());
        drop(watch);
        std::fs::remove_dir_all(root).unwrap();
    }
}
