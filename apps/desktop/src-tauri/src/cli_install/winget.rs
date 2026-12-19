//! WinGet owns system files. Ownership is tied to a specific portable ARP entry,
//! never to a matching command on PATH or a localized `winget list` table.
use super::*;

const SOURCE: &str = "Microsoft.Winget.Source_8wekyb3d8bbwe";
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Package {
    pub scope: String,
    pub view: String,
    pub product_code: String,
    pub package: String,
    pub source: String,
    pub installer_type: String,
    pub version: String,
    pub installed_at: String,
    pub location: String,
    pub target: String,
    pub link: String,
    pub sha256: String,
    pub actual_sha256: Option<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Snapshot {
    pub package: String,
    pub entries: Vec<Package>,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Receipt {
    pub snapshot: Snapshot,
    pub owned: bool,
}
fn text(value: &str, limit: usize) -> bool {
    !value.is_empty() && value.len() <= limit && !value.chars().any(char::is_control)
}
fn windows_path(value: &str) -> bool {
    let bytes = value.as_bytes();
    // Registry values are absolute local paths; reject device/UNC namespaces,
    // alternate streams and path traversal rather than interpreting them here.
    bytes.len() > 3
        && bytes[0].is_ascii_alphabetic()
        && &bytes[1..3] == b":\\"
        && !value[2..].contains(':')
        && !value.contains('/')
        && !value.split('\\').any(|p| p == ".." || p == ".")
        && text(value, 32768)
}
fn hash(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|b| b.is_ascii_hexdigit())
}
pub(super) fn valid(snapshot: &Snapshot, method: &crate::cli_catalog::Method) -> bool {
    method.kind == Kind::Winget
        && method.package_id.as_deref() == Some(snapshot.package.as_str())
        && snapshot.entries.len() <= 16
        && snapshot.entries.iter().all(|p| {
            p.package == snapshot.package
                && p.product_code == format!("{}_{}", p.package, p.source)
                && p.source == SOURCE
                && ["user", "machine"].contains(&p.scope.as_str())
                && ["64", "32"].contains(&p.view.as_str())
                && p.installer_type == "portable"
                && text(&p.version, 200)
                && p.installed_at.len() == 8
                && p.installed_at.bytes().all(|b| b.is_ascii_digit())
                && windows_path(&p.location)
                && windows_path(&p.target)
                && p.target.starts_with(&(p.location.clone() + "\\"))
                && p.target.to_ascii_lowercase().ends_with(".exe")
                && (p.link.is_empty() || windows_path(&p.link))
                && hash(&p.sha256)
                && p.actual_sha256.as_deref().is_none_or(hash)
        })
        && {
            let mut ids = std::collections::HashSet::new();
            snapshot
                .entries
                .iter()
                .all(|p| ids.insert((&p.scope, &p.view, &p.product_code)))
        }
}
fn parse(bytes: &[u8], method: &crate::cli_catalog::Method) -> Result<Snapshot, String> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    struct Inventory {
        schema: u32,
        entries: Vec<Package>,
    }
    let data: Inventory =
        serde_json::from_slice(bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes))
            .map_err(|_| "WinGet 安装状态格式无效，未改变安装记录。")?;
    if data.schema != 1 {
        return Err("WinGet 安装状态版本不受支持。".into());
    }
    let mut snapshot = Snapshot {
        package: method.package_id.clone().ok_or("缺少 WinGet 包标识")?,
        entries: data.entries,
    };
    snapshot.entries.sort_by(|a, b| {
        (&a.scope, &a.view, &a.product_code).cmp(&(&b.scope, &b.view, &b.product_code))
    });
    if !valid(&snapshot, method) {
        return Err("WinGet 包记录缺少可靠身份、来源或便携安装信息；请使用原安装方式管理。".into());
    }
    Ok(snapshot)
}

pub(super) async fn snapshot(
    program: &str,
    path: &str,
    method: &crate::cli_catalog::Method,
) -> Result<Snapshot, String> {
    let package = method.package_id.as_deref().ok_or("缺少 WinGet 包标识")?;
    if !package
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b".-".contains(&b))
    {
        return Err("WinGet 包标识无效".into());
    }
    // No user-controlled script, profile, registry uninstall string, elevation,
    // or localized command output is executed. Registry errors fail closed.
    let script = include_str!("winget-inventory.ps1").replace("__PACKAGE__", package);
    let mut command = Command::new(program);
    command
        .args(["-NoProfile", "-NonInteractive", "-Command", &script])
        .env("PATH", path)
        .current_dir(std::env::temp_dir());
    let output = crate::cli_process::output(&mut command, Duration::from_secs(30))
        .await
        .map_err(|e| format!("无法读取 WinGet 安装状态：{e}"))?;
    if !output.status.success() {
        return Err(
            "无法读取 Windows 包注册信息，请确认 PowerShell 和注册表读取权限；未改变安装记录。"
                .into(),
        );
    }
    parse(&output.stdout, method)
}
pub(super) fn receipt(before: &Snapshot, after: Snapshot, previous: Option<&Receipt>) -> Receipt {
    let owned = ownable(&after)
        && ((before.entries.is_empty() && previous.is_none())
            || previous.is_some_and(|r| r.owned && r.snapshot == *before));
    Receipt {
        snapshot: after,
        owned,
    }
}
fn ownable(snapshot: &Snapshot) -> bool {
    snapshot.entries.len() == 1
        && snapshot.entries[0].scope == "user"
        && snapshot.entries[0].actual_sha256.as_deref() == Some(snapshot.entries[0].sha256.as_str())
}
pub(super) fn valid_receipt(receipt: &Receipt, method: &crate::cli_catalog::Method) -> bool {
    valid(&receipt.snapshot, method) && (!receipt.owned || ownable(&receipt.snapshot))
}
pub(super) fn check_remove(record: &Installed, current: &Snapshot) -> Result<(), String> {
    let receipt = record
        .winget
        .as_ref()
        .filter(|r| r.owned)
        .ok_or("此 WinGet 包不是由 Lumo 新安装的，请使用原安装方式卸载。")?;
    if !current.entries.is_empty() && receipt.snapshot != *current {
        return Err("WinGet 包的范围、版本、路径或文件摘要已被外部修改，Lumo 不会卸载。".into());
    }
    Ok(())
}
pub(super) fn command(
    method: &crate::cli_catalog::Method,
    action: &str,
    snapshot: &Snapshot,
) -> Result<Vec<String>, String> {
    if !valid(snapshot, method) {
        return Err("WinGet 包状态无效".into());
    }
    let mut args = if action == "remove" {
        let p = snapshot
            .entries
            .first()
            .filter(|p| snapshot.entries.len() == 1 && p.scope == "user")
            .ok_or("不能卸载未确认归属的 WinGet 包")?;
        arguments(&[
            "uninstall",
            "--product-code",
            &p.product_code,
            "--version",
            &p.version,
            "--scope",
            "user",
            "--exact",
        ])
    } else {
        let action = match action {
            "install" => "install",
            "update" => "upgrade",
            _ => return Err("未知 WinGet 操作".into()),
        };
        let mut args = arguments(&[
            action,
            "--id",
            &snapshot.package,
            "--exact",
            "--scope",
            "user",
            "--installer-type",
            "portable",
            "--accept-package-agreements",
        ]);
        // Upgrading the already-current version is a successful no-op. WinGet's
        // CLI exits with a special status for this case, handled by the runner.
        if action == "install" {
            args.push("--no-upgrade".into());
        }
        args
    };
    args.extend(arguments(&[
        "--source",
        "winget",
        "--accept-source-agreements",
        "--disable-interactivity",
    ]));
    Ok(args)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn method() -> crate::cli_catalog::Method {
        Catalog::bundled()
            .unwrap()
            .agents
            .into_iter()
            .find(|a| a.id == "claude")
            .unwrap()
            .methods
            .into_iter()
            .find(|m| m.kind == Kind::Winget)
            .unwrap()
    }
    fn package() -> Package {
        Package {
            scope: "user".into(),
            view: "64".into(),
            product_code: format!("Anthropic.ClaudeCode_{SOURCE}"),
            package: "Anthropic.ClaudeCode".into(),
            source: SOURCE.into(),
            installer_type: "portable".into(),
            version: "2.1.317".into(),
            installed_at: "20261109".into(),
            location: r"C:\Users\tester\AppData\Local\Microsoft\WinGet\Packages\Claude".into(),
            target: r"C:\Users\tester\AppData\Local\Microsoft\WinGet\Packages\Claude\claude.exe"
                .into(),
            link: r"C:\Users\tester\AppData\Local\Microsoft\WinGet\Links\claude.exe".into(),
            sha256: "a".repeat(64),
            actual_sha256: Some("a".repeat(64)),
        }
    }
    fn snapshot_of(entries: Vec<Package>) -> Snapshot {
        Snapshot {
            package: "Anthropic.ClaudeCode".into(),
            entries,
        }
    }
    fn record(receipt: Receipt) -> Installed {
        serde_json::from_value(json!({"agentId":"claude","methodId":"winget","generation":uuid::Uuid::new_v4().to_string(),"managed":false,"version":"2.1.317","bins":["claude"],"entry":null,"packages":{},"installedAt":1,"winget":receipt})).unwrap()
    }
    #[test]
    fn portable_contract_and_ownership_never_adopt_preexisting_or_changed_packages() {
        let m = method();
        let after = snapshot_of(vec![package()]);
        let absent = snapshot_of(vec![]);
        assert!(valid(&after, &m));
        let parsed = parse(
            &serde_json::to_vec(&json!({"schema":1,"entries":after.entries})).unwrap(),
            &m,
        )
        .unwrap();
        assert_eq!(parsed, after);
        let own = receipt(&absent, after.clone(), None);
        assert!(own.owned);
        assert!(!receipt(&after, after.clone(), None).owned);
        assert!(receipt(&after, after.clone(), Some(&own)).owned);
        assert!(
            !receipt(&absent, after.clone(), Some(&own)).owned,
            "external removal must not restore ownership implicitly"
        );
        let mut changed = after.clone();
        changed.entries[0].actual_sha256 = Some("b".repeat(64));
        assert!(!receipt(&changed, changed.clone(), Some(&own)).owned);
        assert!(check_remove(&record(own.clone()), &changed).is_err());
        assert!(check_remove(&record(own.clone()), &absent).is_ok());
        assert!(check_remove(&record(own), &after).is_ok());
        let mut machine = after.clone();
        machine.entries[0].scope = "machine".into();
        assert!(valid(&machine, &m));
        assert!(!valid_receipt(
            &Receipt {
                snapshot: machine.clone(),
                owned: true
            },
            &m
        ));
        assert!(!receipt(&absent, machine, None).owned);
        let mut missing = after;
        missing.entries[0].actual_sha256 = None;
        assert!(!valid_receipt(
            &Receipt {
                snapshot: missing.clone(),
                owned: true
            },
            &m
        ));
        assert!(!receipt(&absent, missing, None).owned);
    }
    #[test]
    fn ambiguous_unknown_or_malformed_registry_data_is_not_absence() {
        let m = method();
        for data in [
            json!({}),
            json!({"schema":2,"entries":[]}),
            json!({"schema":1,"entries":null}),
            json!({"schema":1,"entries":[package(),package()]}),
        ] {
            assert!(parse(&serde_json::to_vec(&data).unwrap(), &m).is_err());
        }
        for field in [
            "source",
            "productCode",
            "installerType",
            "target",
            "location",
            "sha256",
            "version",
            "scope",
        ] {
            let mut p = serde_json::to_value(package()).unwrap();
            p[field] = if field == "version" {
                json!("")
            } else {
                json!("untrusted")
            };
            assert!(
                parse(
                    &serde_json::to_vec(&json!({"schema":1,"entries":[p]})).unwrap(),
                    &m
                )
                .is_err(),
                "{field}"
            );
        }
        for path in [
            r"\\server\share\claude.exe",
            r"C:\folder\..\claude.exe",
            r"C:\folder\claude.exe:stream",
            r"C:/claude.exe",
        ] {
            assert!(!windows_path(path));
        }
    }
    #[test]
    fn commands_use_specific_user_package_without_purge_force_or_registry_uninstall_strings() {
        let m = method();
        let state = snapshot_of(vec![package()]);
        let remove = command(&m, "remove", &state).unwrap();
        assert_eq!(
            &remove[..3],
            [
                "uninstall",
                "--product-code",
                &state.entries[0].product_code
            ]
        );
        for action in ["install", "update", "remove"] {
            let args = command(&m, action, &state).unwrap();
            assert!(args.windows(2).any(|p| p == ["--scope", "user"]));
            assert!(args.windows(2).any(|p| p == ["--source", "winget"]));
            assert!(!args
                .iter()
                .any(|p| ["--force", "--purge", "--ignore-security-hash"].contains(&p.as_str())));
        }
    }
    #[cfg(unix)]
    #[tokio::test]
    async fn subprocess_state_guard_and_uninstall_failure_keep_receipts_until_absence() {
        use std::os::unix::fs::PermissionsExt;
        let root = std::env::temp_dir().join(format!("lumo winget {}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(root.join("bin")).unwrap();
        let query = root.join("bin/powershell.exe");
        let runner = root.join("bin/winget");
        std::fs::write(&query,"#!/bin/sh\nset -eu\nbase=$(CDPATH= cd -- \"$(dirname -- \"$0\")/..\" && pwd)\ncat \"$base/inventory.json\"\n").unwrap();
        std::fs::write(&runner,"#!/bin/sh\nset -eu\nbase=$(CDPATH= cd -- \"$(dirname -- \"$0\")/..\" && pwd)\nprintf '%s\\n' \"$*\" >> \"$base/actions\"\n[ ! -f \"$base/fail\" ] || exit 12\n[ ! -f \"$base/noop\" ] || exit 0\nprintf '%s' '{\"schema\":1,\"entries\":[]}' > \"$base/inventory.json\"\n").unwrap();
        for file in [&query, &runner] {
            std::fs::set_permissions(file, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let write_state = |p: Package| {
            std::fs::write(
                root.join("inventory.json"),
                serde_json::to_vec(&json!({"schema":1,"entries":[p]})).unwrap(),
            )
            .unwrap()
        };
        write_state(package());
        let m = method();
        let current = snapshot(&query.to_string_lossy(), "/usr/bin:/bin", &m)
            .await
            .unwrap();
        let installed_record = record(receipt(&snapshot_of(vec![]), current.clone(), None));
        let store = root.join("store");
        let target = agent_root(&store, "claude").unwrap();
        std::fs::create_dir_all(&target).unwrap();
        storage::save(
            &target.join("current.json"),
            &serde_json::to_value(&installed_record).unwrap(),
        )
        .unwrap();
        let plan = Plan {
            agent_id: "claude".into(),
            method_id: "winget".into(),
            action: "remove".into(),
            system: "windows".into(),
            architecture: "x86_64".into(),
            managed: false,
            packages: BTreeMap::new(),
            script_hash: None,
            dependencies: BTreeMap::from([
                ("winget".into(), runner.to_string_lossy().into_owned()),
                (
                    "powershell.exe".into(),
                    query.to_string_lossy().into_owned(),
                ),
            ]),
            blockers: vec![],
            notice: String::new(),
            previous: Some(installed_record.clone()),
            digest: String::new(),
            node_runtime: None,
            homebrew: None,
            winget: Some(current),
            archive: None,
            script: None,
        };
        let manager = crate::installations::Installations::open(&root.join("tasks")).unwrap();
        let begin = || {
            let Begin::New(lease) = manager
                .begin(
                    &uuid::Uuid::new_v4().to_string(),
                    Target {
                        kind: TargetKind::Cli,
                        id: "claude".into(),
                    },
                    &json!({}),
                )
                .unwrap()
            else {
                panic!()
            };
            lease
        };
        let mut changed = package();
        changed.version = "9.0.0".into();
        write_state(changed);
        let lease = begin();
        let result = execute(&store, "/usr/bin:/bin", &plan, &lease.context()).await;
        assert!(result.unwrap_err().contains("安装状态已变化"));
        lease.complete(Err("changed".into())).await.unwrap();
        assert!(!root.join("actions").exists());
        write_state(package());
        for marker in ["fail", "noop"] {
            std::fs::write(root.join(marker), "").unwrap();
            let lease = begin();
            let result = execute(&store, "/usr/bin:/bin", &plan, &lease.context()).await;
            assert!(result.is_err());
            lease.complete(result).await.unwrap();
            assert_eq!(
                installed(&store, "claude").unwrap(),
                Some(installed_record.clone())
            );
            std::fs::remove_file(root.join(marker)).unwrap();
        }
        let lease = begin();
        let result = execute(&store, "/usr/bin:/bin", &plan, &lease.context()).await;
        assert_eq!(result, Ok(()));
        lease.complete(result).await.unwrap();
        assert!(installed(&store, "claude").unwrap().is_none());
        assert!(std::fs::read_to_string(root.join("actions"))
            .unwrap()
            .lines()
            .all(|line| line.starts_with("uninstall --product-code Anthropic.ClaudeCode_")));
        std::fs::remove_dir_all(root).unwrap();
    }
}
