//! Homebrew owns its files; Lumo only owns a receipt for a package it added.
//! Never adopt an existing package or infer ownership from an executable name.
use super::*;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Snapshot {
    pub prefix: String,
    pub package: String,
    pub cask: bool,
    pub versions: Vec<Version>,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Version {
    pub version: String,
    pub installed_at: Option<u64>,
}
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Receipt {
    pub snapshot: Snapshot,
    pub owned: bool,
}
pub(super) fn environment() -> BTreeMap<String, String> {
    BTreeMap::from([
        ("HOMEBREW_NO_AUTO_UPDATE".into(), "1".into()),
        ("HOMEBREW_NO_INSTALL_CLEANUP".into(), "1".into()),
        ("HOMEBREW_NO_AUTOREMOVE".into(), "1".into()),
        ("HOMEBREW_NO_ANALYTICS".into(), "1".into()),
    ])
}
fn matches_package(name: &str, expected: &str, cask: bool) -> bool {
    name == expected
        || name.strip_prefix(if cask {
            "homebrew/cask/"
        } else {
            "homebrew/core/"
        }) == Some(expected)
}
pub(super) fn valid(snapshot: &Snapshot, method: &crate::cli_catalog::Method) -> bool {
    method.kind == Kind::Homebrew
        && method.formula.as_deref() == Some(snapshot.package.as_str())
        && method.cask == snapshot.cask
        && Path::new(&snapshot.prefix).is_absolute()
        && snapshot
            .versions
            .iter()
            .all(|v| !v.version.is_empty() && v.version.len() <= 200)
}
fn parse(bytes: &[u8], prefix: String, package: &str, cask: bool) -> Result<Snapshot, String> {
    let value: Value = serde_json::from_slice(bytes)
        .map_err(|_| "Homebrew 未返回有效的安装清单，未改变安装记录。")?;
    let records = value[if cask { "casks" } else { "formulae" }]
        .as_array()
        .ok_or("Homebrew 安装清单缺少包类型，无法确认安装状态。")?;
    let identity = if cask { "full_token" } else { "full_name" };
    if records
        .iter()
        .any(|record| record[identity].as_str().is_none_or(str::is_empty))
    {
        return Err("Homebrew 安装清单缺少包标识，无法确认安装状态。".into());
    }
    let matching = records
        .iter()
        .filter(|r| {
            r[identity]
                .as_str()
                .is_some_and(|name| matches_package(name, package, cask))
        })
        .collect::<Vec<_>>();
    if matching.len() > 1 {
        return Err("Homebrew 返回重复的包记录，无法确认安装状态。".into());
    }
    let mut versions = Vec::new();
    if let Some(record) = matching.first() {
        let version = |text: &str, time: Option<u64>| -> Result<Version, String> {
            if text.is_empty() || text.len() > 200 || text.chars().any(char::is_control) {
                return Err("Homebrew 安装版本无效。".into());
            }
            Ok(Version {
                version: text.into(),
                installed_at: time.filter(|t| *t > 0),
            })
        };
        if cask {
            match &record["installed"] {
                Value::Null => {}
                Value::String(text) => {
                    versions.push(version(text, record["installed_time"].as_u64())?)
                }
                _ => return Err("Homebrew Cask 安装记录格式不受支持。".into()),
            }
        } else {
            for item in record["installed"]
                .as_array()
                .ok_or("Homebrew Formula 安装记录格式不受支持。")?
            {
                versions.push(version(
                    item["version"]
                        .as_str()
                        .ok_or("Homebrew 安装记录缺少版本。")?,
                    item["time"].as_u64(),
                )?);
            }
        }
    }
    versions.sort();
    Ok(Snapshot {
        prefix,
        package: package.into(),
        cask,
        versions,
    })
}
async fn query(program: &str, args: &[&str], path: &str) -> Result<Vec<u8>, String> {
    let mut command = Command::new(program);
    command
        .args(args)
        .envs(environment())
        .env("PATH", path)
        .env("NONINTERACTIVE", "1")
        .current_dir(std::env::temp_dir());
    let output = crate::cli_process::output_with_limits(
        &mut command,
        Duration::from_secs(30),
        16 * 1024 * 1024,
        64 * 1024,
    )
    .await
    .map_err(|error| format!("Homebrew 安装状态查询失败，未改变安装记录：{error}"))?;
    if !output.status.success() {
        return Err(
            "Homebrew 安装状态查询失败，请先在终端检查 brew info --json=v2 --installed。".into(),
        );
    }
    Ok(output.stdout)
}
pub(super) async fn snapshot(
    program: &str,
    path: &str,
    method: &crate::cli_catalog::Method,
) -> Result<Snapshot, String> {
    let prefix = query(program, &["--prefix"], path).await?;
    let prefix = std::str::from_utf8(&prefix)
        .map_err(|_| "Homebrew 路径编码无效。")?
        .trim();
    if !Path::new(prefix).is_absolute() || prefix.chars().any(char::is_control) {
        return Err("Homebrew 安装前缀无效。".into());
    }
    let bytes = query(program, &["info", "--json=v2", "--installed"], path).await?;
    parse(
        &bytes,
        prefix.into(),
        method.formula.as_deref().ok_or("缺少 Homebrew 包名称")?,
        method.cask,
    )
}
pub(super) fn receipt(before: &Snapshot, after: Snapshot, previous: Option<&Receipt>) -> Receipt {
    let owned = !after.versions.is_empty()
        && after.versions.iter().all(|v| v.installed_at.is_some())
        && (before.versions.is_empty()
            || previous.is_some_and(|r| r.owned && r.snapshot == *before));
    Receipt {
        snapshot: after,
        owned,
    }
}
pub(super) fn check_remove(record: &Installed, current: &Snapshot) -> Result<(), String> {
    let receipt = record
        .homebrew
        .as_ref()
        .filter(|r| r.owned)
        .ok_or("此 Homebrew 包不是由 Lumo 新安装的，请使用原安装方式卸载。")?;
    if receipt.snapshot != *current && !current.versions.is_empty() {
        return Err(
            "Homebrew 包的版本、安装时间或前缀已被外部修改；请使用 Homebrew 管理，Lumo 不会卸载。"
                .into(),
        );
    }
    Ok(())
}
pub(super) fn command(
    method: &crate::cli_catalog::Method,
    action: &str,
) -> Result<Vec<String>, String> {
    let action = match action {
        "install" => "install",
        "update" => "upgrade",
        "remove" => "uninstall",
        _ => return Err("未知 Homebrew 操作".into()),
    };
    let mut args = vec![
        action.into(),
        if method.cask {
            "--cask".into()
        } else {
            "--formula".into()
        },
        method.formula.clone().ok_or("缺少 Homebrew 包名称")?,
    ];
    // Formula upgrades retain older kegs when automatic cleanup is disabled.
    // All installed versions must match the ownership receipt before reaching
    // this call. Homebrew's --force selects all of those kegs; never use it for
    // Casks, where it has broader overwrite/error-suppression semantics.
    if action == "uninstall" && !method.cask {
        args.push("--force".into());
    }
    Ok(args)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn official_formula_and_cask_shapes_preserve_ownership_evidence() {
        let formula = parse(br#"{"formulae":[{"full_name":"homebrew/core/gemini-cli","installed":[{"version":"1.2.3","time":123}]}]}"#, "/opt/homebrew".into(), "gemini-cli", false).unwrap();
        assert_eq!(
            formula.versions,
            [Version {
                version: "1.2.3".into(),
                installed_at: Some(123)
            }]
        );
        let cask = parse(
            br#"{"casks":[{"full_token":"codex","installed":"2.3.4","installed_time":456}]}"#,
            "/opt/homebrew".into(),
            "codex",
            true,
        )
        .unwrap();
        assert_eq!(cask.versions[0].installed_at, Some(456));
        let absent = Snapshot {
            versions: vec![],
            ..formula.clone()
        };
        let own = receipt(&absent, formula.clone(), None);
        assert!(own.owned);
        assert!(
            !receipt(&formula, formula.clone(), None).owned,
            "must not adopt an existing package"
        );
        assert!(receipt(&formula, formula.clone(), Some(&own)).owned);
        let changed = Snapshot {
            prefix: "/different/prefix".into(),
            ..formula.clone()
        };
        assert!(!receipt(&changed, changed.clone(), Some(&own)).owned);
        let unknown_time = Snapshot {
            versions: vec![Version {
                version: "1".into(),
                installed_at: None,
            }],
            ..formula
        };
        assert!(!receipt(&absent, unknown_time, None).owned);
    }
    #[test]
    fn malformed_or_ambiguous_inventory_is_never_absence_evidence() {
        for data in [
            r#"{}"#,
            r#"{"formulae":null}"#,
            r#"{"formulae":[{"full_name":"gemini-cli","installed":null}]}"#,
            r#"{"formulae":[{"full_name":"gemini-cli","installed":[]},{"full_name":"gemini-cli","installed":[] }]}"#,
        ] {
            assert!(parse(data.as_bytes(), "/opt/homebrew".into(), "gemini-cli", false).is_err());
        }
        let other_tap = parse(br#"{"formulae":[{"full_name":"someone/else/gemini-cli","installed":[{"version":"1","time":1}]}]}"#, "/opt/homebrew".into(), "gemini-cli", false).unwrap();
        assert!(other_tap.versions.is_empty());
        assert!(parse(
            br#"{"casks":[{"full_token":"codex","installed":[]}]}"#,
            "/opt/homebrew".into(),
            "codex",
            true
        )
        .is_err());
    }
    #[test]
    fn uninstall_selects_all_owned_formula_versions_without_zap_or_dependency_removal() {
        let catalog = Catalog::bundled().unwrap();
        for method in catalog
            .agents
            .iter()
            .flat_map(|a| &a.methods)
            .filter(|m| m.kind == Kind::Homebrew)
        {
            let args = command(method, "remove").unwrap();
            assert_eq!(
                &args[..3],
                [
                    "uninstall",
                    if method.cask { "--cask" } else { "--formula" },
                    method.formula.as_deref().unwrap()
                ]
            );
            assert_eq!(args.contains(&"--force".into()), !method.cask);
            assert!(!args
                .iter()
                .any(|arg| ["--zap", "--ignore-dependencies"].contains(&arg.as_str())));
            assert_eq!(environment()["HOMEBREW_NO_AUTOREMOVE"], "1");
            assert_eq!(environment()["HOMEBREW_NO_INSTALL_CLEANUP"], "1");
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn subprocess_install_update_remove_preserves_external_packages_and_receipts_on_failure()
    {
        use std::os::unix::fs::PermissionsExt;
        let root = std::env::temp_dir().join(format!("lumo homebrew {}", uuid::Uuid::new_v4()));
        let prefix = root.join("prefix");
        let bin = prefix.join("bin");
        let store = root.join("store");
        std::fs::create_dir_all(&bin).unwrap();
        let empty = r#"{"formulae":[],"casks":[]}"#;
        std::fs::write(prefix.join("inventory.json"), empty).unwrap();
        let script = r##"#!/bin/sh
set -eu
prefix=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
case "$1" in
--version) echo 'Homebrew 5.0.0'; exit 0;;
--prefix) printf '%s\n' "$prefix"; exit 0;;
info) cat "$prefix/inventory.json"; exit 0;;
update)
  printf '%s\n' "$*" >> "$prefix/actions"
  [ ! -f "$prefix/fail-refresh" ] || exit 8
  if [ -f "$prefix/change-refresh" ]; then
    sed 's/111/112/g' "$prefix/inventory.json" > "$prefix/changed.json"
    mv "$prefix/changed.json" "$prefix/inventory.json"
  fi
  touch "$prefix/refreshed"
  exit 0;;
esac
[ "$2" = '--formula' ] && [ "$3" = 'gemini-cli' ]
[ "$HOMEBREW_NO_AUTOREMOVE" = 1 ] && [ "$HOMEBREW_NO_INSTALL_CLEANUP" = 1 ]
printf '%s\n' "$*" >> "$prefix/actions"
case "$1" in
install)
  [ ! -f "$prefix/version" ] || exit 0
  echo '1.0.0' > "$prefix/version"
  echo '{"formulae":[{"full_name":"gemini-cli","installed":[{"version":"1.0.0","time":111}]}],"casks":[]}' > "$prefix/inventory.json";;
upgrade)
  [ -f "$prefix/refreshed" ] || exit 7
  rm "$prefix/refreshed"
  echo '2.0.0' > "$prefix/version"
  echo '{"formulae":[{"full_name":"gemini-cli","installed":[{"version":"1.0.0","time":111},{"version":"2.0.0","time":222}]}],"casks":[]}' > "$prefix/inventory.json";;
uninstall)
  [ "$4" = '--force' ]
  [ ! -f "$prefix/fail" ] || exit 9
  [ ! -f "$prefix/noop" ] || exit 0
  echo '{"formulae":[],"casks":[]}' > "$prefix/inventory.json"
  rm "$prefix/version";;
*) exit 98;;
esac
"##;
        for (name, body) in [
            ("brew", script),
            (
                "gemini",
                "#!/bin/sh\ncat \"$(dirname -- \"$0\")/../version\"\n",
            ),
        ] {
            std::fs::write(bin.join(name), body).unwrap();
            std::fs::set_permissions(bin.join(name), std::fs::Permissions::from_mode(0o755))
                .unwrap();
        }
        let path = format!("{}:/usr/bin:/bin", bin.display());
        let manager = crate::installations::Installations::open(&root.join("tasks")).unwrap();
        let plan = |action| {
            prepare(
                &store,
                &path,
                "gemini",
                "homebrew",
                action,
                system(),
                std::env::consts::ARCH,
            )
        };
        let begin = || {
            let Begin::New(lease) = manager
                .begin(
                    &uuid::Uuid::new_v4().to_string(),
                    Target {
                        kind: TargetKind::Cli,
                        id: "gemini".into(),
                    },
                    &json!({}),
                )
                .unwrap()
            else {
                panic!()
            };
            lease
        };
        let install = plan("install").await.unwrap();
        let lease = begin();
        let result = execute(&store, &path, &install, &lease.context()).await;
        assert_eq!(result, Ok(()));
        lease.complete(result).await.unwrap();
        let first = installed(&store, "gemini").unwrap().unwrap();
        assert!(first.homebrew.as_ref().unwrap().owned);
        assert!(!first.managed);
        assert_eq!(first.version, "1.0.0");

        let remove = plan("remove").await.unwrap();
        let inventory = std::fs::read(prefix.join("inventory.json")).unwrap();
        std::fs::write(
            prefix.join("inventory.json"),
            String::from_utf8(inventory.clone())
                .unwrap()
                .replace("111", "112"),
        )
        .unwrap();
        let lease = begin();
        let result = execute(&store, &path, &remove, &lease.context()).await;
        assert!(result.as_ref().unwrap_err().contains("安装状态已变化"));
        lease.complete(result).await.unwrap();
        assert!(plan("remove").await.unwrap_err().contains("外部修改"));
        assert!(!std::fs::read_to_string(prefix.join("actions"))
            .unwrap()
            .contains("uninstall"));
        std::fs::write(prefix.join("inventory.json"), inventory).unwrap();

        for marker in ["fail-refresh", "change-refresh"] {
            let inventory = std::fs::read(prefix.join("inventory.json")).unwrap();
            std::fs::write(prefix.join(marker), "1").unwrap();
            let update = plan("update").await.unwrap();
            let lease = begin();
            let result = execute(&store, &path, &update, &lease.context()).await;
            assert!(
                result.is_err(),
                "refresh failure or package migration must stop upgrade"
            );
            lease.complete(result).await.unwrap();
            assert_eq!(installed(&store, "gemini").unwrap().unwrap(), first);
            assert_eq!(
                std::fs::read_to_string(prefix.join("version"))
                    .unwrap()
                    .trim(),
                "1.0.0"
            );
            assert!(!std::fs::read_to_string(prefix.join("actions"))
                .unwrap()
                .contains("upgrade"));
            std::fs::remove_file(prefix.join(marker)).unwrap();
            std::fs::write(prefix.join("inventory.json"), inventory).unwrap();
        }
        let update = plan("update").await.unwrap();
        let lease = begin();
        let result = execute(&store, &path, &update, &lease.context()).await;
        assert_eq!(result, Ok(()));
        lease.complete(result).await.unwrap();
        let updated = installed(&store, "gemini").unwrap().unwrap();
        assert_ne!(first.generation, updated.generation);
        assert!(updated.homebrew.as_ref().unwrap().owned);
        assert_eq!(updated.version, "2.0.0");
        assert!(std::fs::read_to_string(prefix.join("actions"))
            .unwrap()
            .contains("update\nupgrade --formula gemini-cli"));
        assert_eq!(
            updated.homebrew.as_ref().unwrap().snapshot.versions.len(),
            2
        );

        for marker in ["fail", "noop"] {
            let remove = plan("remove").await.unwrap();
            std::fs::write(prefix.join(marker), "1").unwrap();
            let lease = begin();
            let result = execute(&store, &path, &remove, &lease.context()).await;
            assert!(
                result.is_err(),
                "failed or no-op uninstall must not discard ownership"
            );
            lease.complete(result).await.unwrap();
            assert_eq!(installed(&store, "gemini").unwrap().unwrap(), updated);
            std::fs::remove_file(prefix.join(marker)).unwrap();
        }
        let remove = plan("remove").await.unwrap();
        let lease = begin();
        let result = execute(&store, &path, &remove, &lease.context()).await;
        assert_eq!(result, Ok(()));
        lease.complete(result).await.unwrap();
        assert!(installed(&store, "gemini").unwrap().is_none());
        assert!(!prefix.join("version").exists());

        // A package already present before Lumo's install is never adopted,
        // even if brew install returns success and its CLI is runnable.
        std::fs::write(prefix.join("version"), "3.0.0").unwrap();
        std::fs::write(prefix.join("inventory.json"), r#"{"formulae":[{"full_name":"gemini-cli","installed":[{"version":"3.0.0","time":333}]}],"casks":[]}"#).unwrap();
        let install = plan("install").await.unwrap();
        let lease = begin();
        let result = execute(&store, &path, &install, &lease.context()).await;
        assert_eq!(result, Ok(()));
        lease.complete(result).await.unwrap();
        assert!(
            !installed(&store, "gemini")
                .unwrap()
                .unwrap()
                .homebrew
                .unwrap()
                .owned
        );
        assert!(plan("remove").await.is_err());
        assert!(prefix.join("version").exists());
        std::fs::remove_dir_all(root).unwrap();
    }
}
