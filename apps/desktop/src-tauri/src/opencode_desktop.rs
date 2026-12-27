//! OpenCode Desktop's native Windows installer (2.6+) ships its own ACP
//! binary beside the GUI. Never add that directory to PATH or install state.
use crate::{cli_catalog::Probe, types::Agent};
use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
    time::{Duration, Instant, SystemTime},
};

const GUIDE: &str = "请更新 OpenCode 桌面版，或在安装管理中安装独立 OpenCode CLI。";

pub(crate) fn default_agent(a: &Agent) -> bool {
    a.id == "opencode"
        && a.command == "opencode"
        && a.protocol == "acp"
        && a.args == ["acp"]
        && a.instance_id.is_none()
        && a.env.is_empty()
        && a.a2a.is_none()
}

// A legacy Electron GUI can shadow a CLI in the same or a later PATH directory.
pub(crate) fn is_gui(p: &Path) -> bool {
    p.extension().is_some_and(|s| s.eq_ignore_ascii_case("exe"))
        && p.parent()
            .is_some_and(|dir| dir.join("resources/app.asar").is_file())
}

#[derive(PartialEq)]
struct Bundle {
    program: String,
    version: String,
    binary: (u64, Option<SystemTime>),
}

struct FailedProbe {
    bundle: Bundle,
    retry_at: Option<Instant>,
}

// The inbox can run before the UI starts a scan. Exclude only a known bad
// runtime, without probing from the synchronous candidate loop.
#[derive(Default)]
struct ProbeHistory {
    generation: u64,
    failed: Option<FailedProbe>,
}

impl ProbeHistory {
    fn begin(&mut self) -> u64 {
        self.generation = self.generation.wrapping_add(1);
        self.generation
    }

    fn finish(&mut self, generation: u64, failure: Option<FailedProbe>) {
        if generation == self.generation {
            self.failed = failure;
        }
    }

    fn allows(&self, current: &Bundle, now: Instant) -> bool {
        self.failed.as_ref().is_none_or(|failed| {
            current != &failed.bundle || failed.retry_at.is_some_and(|at| now >= at)
        })
    }
}

fn history() -> std::sync::MutexGuard<'static, ProbeHistory> {
    use std::sync::{LazyLock, Mutex};
    static STATE: LazyLock<Mutex<ProbeHistory>> = LazyLock::new(Default::default);
    STATE.lock().unwrap_or_else(|e| e.into_inner())
}

fn root() -> Option<PathBuf> {
    dirs::data_local_dir()
        .filter(|p| p.is_absolute())
        .map(|p| p.join("Programs/ai.opencode.desktop"))
}

// Re-evaluate the stable install on every launch, including after updates.
// Never execute a path from the installer JSON or a versioned staging cache.
fn bundle(dir: &Path) -> Option<Bundle> {
    let base = dunce::canonicalize(dir.parent()?)
        .ok()?
        .join("ai.opencode.desktop");
    if dunce::canonicalize(dir).ok()? != base {
        return None;
    }
    let file = |name: &str| {
        let p = base.join(name);
        let metadata = p.metadata().ok()?;
        (metadata.is_file() && dunce::canonicalize(&p).ok()? == p).then_some((p, metadata))
    };
    let small = |name: &str, max: u64| {
        let (p, metadata) = file(name)?;
        if metadata.len() > max {
            return None;
        }
        fs::read_to_string(p).ok()
    };
    file("opencode-desktop.exe")?;
    file("opencode-desktop.dll")?;
    let info: Value = serde_json::from_str(&small("install.json", 4096)?).ok()?;
    if info["app_id"] != "ai.opencode.desktop"
        || info["app"] != "opencode"
        || info["artifact"] != "desktop"
        || info["channel"] != "stable"
    {
        return None;
    }
    let version = semver::Version::parse(small("opencode-cli.version", 80)?.trim()).ok()?;
    let (program, metadata) = file("opencode-cli.exe")?;
    Some(Bundle {
        program: program.to_str()?.to_owned(),
        version: version.to_string(),
        binary: (metadata.len(), metadata.modified().ok()),
    })
}

fn resolve(search: &str, dir: Option<&Path>) -> Option<String> {
    crate::resolve_command("opencode", search).or_else(|| dir.and_then(bundle).map(|b| b.program))
}

pub(crate) fn command(search: &str) -> Result<String, String> {
    resolve(search, root().as_deref()).ok_or_else(|| GUIDE.into())
}

pub(crate) fn launchable(search: &str) -> bool {
    crate::resolve_command("opencode", search).is_some()
        || root()
            .and_then(|dir| bundle(&dir))
            .is_some_and(|current| history().allows(&current, Instant::now()))
}

pub(crate) async fn detect(search: &str) -> Value {
    let generation = history().begin();
    let (detection, failure) = probe(search).await;
    history().finish(generation, failure);
    detection
}

async fn probe(search: &str) -> (Value, Option<FailedProbe>) {
    let Some(dir) = root().filter(|d| d.join("opencode-desktop.exe").is_file()) else {
        return (json!({"id":"opencode","installed":false}), None);
    };
    let unavailable =
        || json!({"id":"opencode","installed":false,"desktopBundle":true,"detail":GUIDE});
    let Some(b) = bundle(&dir) else {
        return (unavailable(), None);
    };
    let result = crate::cli_install::probe::verify(
        &b.program,
        search,
        &Probe::AcpSubcommand,
        &Default::default(),
        None,
    )
    .await;
    if bundle(&dir).as_ref() != Some(&b) {
        return (unavailable(), None);
    }
    if result.as_deref().ok() != Some(b.version.as_str()) {
        // A confirmed version mismatch lasts until a rescan or update. A
        // transient startup failure must not disable an unattended agent forever.
        let retry_at = result
            .is_err()
            .then(|| Instant::now() + Duration::from_secs(60));
        return (
            unavailable(),
            Some(FailedProbe {
                bundle: b,
                retry_at,
            }),
        );
    }
    (
        json!({"id":"opencode","installed":true,"desktopBundle":true,
        "path":b.program,"version":b.version,"readiness":"unknown"}),
        None,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn agent() -> Agent {
        serde_json::from_value(json!({"id":"opencode","name":"OpenCode","command":"opencode","args":["acp"],"protocol":"acp"})).unwrap()
    }

    #[test]
    fn only_unmodified_builtin_can_use_the_private_binary() {
        assert!(default_agent(&agent()));
        let custom: [fn(&mut Agent); 6] = [
            |a| a.id = "custom".into(),
            |a| a.protocol = "claude".into(),
            |a| a.command = "C:\\custom\\opencode.cmd".into(),
            |a| a.args.push("--extra".into()),
            |a| {
                a.env.insert("OPENCODE_CONFIG".into(), "custom".into());
            },
            |a| a.instance_id = Some("named".into()),
        ];
        for change in custom {
            let mut a = agent();
            change(&mut a);
            assert!(!default_agent(&a));
        }
    }

    struct Fixture(PathBuf);
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn fixture() -> Fixture {
        let dir = std::env::temp_dir().join(format!("OpenCode 桌面 & {}", uuid::Uuid::new_v4()));
        let root = dir.join("ai.opencode.desktop");
        fs::create_dir_all(&root).unwrap();
        for name in [
            "opencode-desktop.exe",
            "opencode-desktop.dll",
            "opencode-cli.exe",
        ] {
            fs::write(root.join(name), b"fixture").unwrap();
        }
        fs::write(root.join("opencode-cli.version"), "2.6.7\r\n").unwrap();
        fs::write(root.join("install.json"),json!({"app":"opencode","app_id":"ai.opencode.desktop","artifact":"desktop","channel":"stable","root":"C:/untrusted"}).to_string()).unwrap();
        Fixture(dir)
    }

    #[test]
    fn automatic_selection_skips_only_the_last_failed_runtime() {
        let f = fixture();
        let root = f.0.join("ai.opencode.desktop");
        let current = || bundle(&root).unwrap();
        let failure = |retry_at| {
            Some(FailedProbe {
                bundle: current(),
                retry_at,
            })
        };
        let mut state = ProbeHistory::default();
        let now = Instant::now();
        assert!(state.allows(&current(), now));
        let old = state.begin();
        let newer = state.begin();
        state.finish(newer, None);
        state.finish(old, failure(None));
        assert!(state.allows(&current(), now));

        let failed = state.begin();
        state.finish(failed, failure(None));
        state.finish(newer, None);
        assert!(!state.allows(&current(), now));
        fs::write(root.join("opencode-cli.exe"), b"repaired runtime").unwrap();
        assert!(state.allows(&current(), now));

        let retry = state.begin();
        let later = now + Duration::from_secs(60);
        state.finish(retry, failure(Some(later)));
        assert!(!state.allows(&current(), now));
        assert!(state.allows(&current(), later));
        let success = state.begin();
        state.finish(success, None);
        assert!(state.allows(&current(), now));
    }

    #[test]
    fn rechecks_layout_and_version_after_desktop_updates() {
        let f = fixture();
        let root = f.0.join("ai.opencode.desktop");
        let bin = root.join("opencode-cli.exe");
        let first = bundle(&root).unwrap();
        assert_eq!(
            PathBuf::from(first.program),
            dunce::canonicalize(&bin).unwrap()
        );
        assert_eq!(first.version, "2.6.7");
        fs::write(root.join("opencode-cli.version"), "2.7.0").unwrap();
        assert_eq!(bundle(&root).unwrap().version, "2.7.0");
        for file in [
            "opencode-cli.exe",
            "opencode-desktop.exe",
            "opencode-desktop.dll",
            "opencode-cli.version",
            "install.json",
        ] {
            let p = root.join(file);
            let data = fs::read(&p).unwrap();
            fs::remove_file(&p).unwrap();
            assert!(bundle(&root).is_none(), "{file}");
            fs::write(p, data).unwrap();
        }
        fs::write(root.join("opencode-cli.version"), "../x.exe").unwrap();
        assert!(bundle(&root).is_none());
        fs::write(root.join("opencode-cli.version"), "2.6.7").unwrap();
        for body in [
            "{}",
            "not-json",
            r#"{"app":"opencode","app_id":"ai.opencode.desktop","artifact":"desktop","channel":"dev"}"#,
        ] {
            fs::write(root.join("install.json"), body).unwrap();
            assert!(bundle(&root).is_none());
        }
    }

    #[test]
    fn gui_does_not_hide_a_cli_shim_in_the_same_directory() {
        let f = fixture();
        let first = f.0.join("first");
        let later = f.0.join("later");
        fs::create_dir_all(first.join("resources")).unwrap();
        fs::create_dir_all(&later).unwrap();
        let gui = first.join("opencode.exe");
        let shim = first.join("opencode.cmd");
        fs::write(first.join("resources/app.asar"), b"").unwrap();
        fs::write(&gui, b"").unwrap();
        fs::write(&shim, b"").unwrap();
        fs::write(later.join("opencode.exe"), b"").unwrap();

        let search = std::env::join_paths([&first, &later]).unwrap();
        for path in [first.to_str().unwrap(), search.to_str().unwrap()] {
            let found = crate::resolve_command("opencode", path).unwrap();
            assert_eq!(
                dunce::canonicalize(found).unwrap(),
                dunce::canonicalize(&shim).unwrap()
            );
        }
        let explicit = gui.to_str().unwrap();
        assert_eq!(
            crate::resolve_command(explicit, first.to_str().unwrap()).as_deref(),
            Some(explicit)
        );
    }

    #[test]
    fn standalone_precedes_desktop_and_gui_cannot_shadow_it() {
        let f = fixture();
        let root = f.0.join("ai.opencode.desktop");
        let gui = f.0.join("gui");
        let cli = f.0.join("standalone");
        fs::create_dir_all(gui.join("resources")).unwrap();
        fs::create_dir_all(&cli).unwrap();
        fs::write(gui.join("resources/app.asar"), b"").unwrap();
        fs::write(gui.join("OpenCode.exe"), b"").unwrap();
        let wrapper = cli.join("opencode.cmd");
        fs::write(&wrapper, b"").unwrap();
        let search = std::env::join_paths([&gui, &cli])
            .unwrap()
            .to_string_lossy()
            .into_owned();
        assert_eq!(
            dunce::canonicalize(resolve(&search, Some(&root)).unwrap()).unwrap(),
            dunce::canonicalize(&wrapper).unwrap()
        );
        fs::remove_file(wrapper).unwrap();
        assert!(crate::resolve_command("opencode", &search).is_none());
        assert!(resolve(&search, None).is_none());
        assert_eq!(
            resolve(&search, Some(&root)).unwrap(),
            bundle(&root).unwrap().program
        );
    }
}
