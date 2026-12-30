//! pi.dev/roam/install.ps1 switches the .cmd launcher between immutable builds.
//! Read the selected id each time. Never execute the batch file or guess the
//! most recent version (a different channel may be installed alongside it).
use std::path::{Path, PathBuf};

const INVALID: &str = "Pi Roam Windows 安装不完整，请使用官方安装程序更新后重新检测。";

pub(super) fn installer_runtime(command: &Path) -> Result<Option<(PathBuf, String)>, String> {
    if !command
        .file_name()
        .is_some_and(|n| n.eq_ignore_ascii_case("pi-roam.cmd"))
    {
        return Ok(None);
    }
    // Keep the same path representation for the launcher and every file
    // in its build, even when only the deepest file needs a verbatim prefix.
    let launcher = std::fs::canonicalize(command).map_err(|_| INVALID)?;
    let bin = launcher.parent().ok_or(INVALID)?;
    if !bin
        .file_name()
        .is_some_and(|n| n.eq_ignore_ascii_case("bin"))
    {
        return Ok(None);
    }
    let install = bin.parent().ok_or(INVALID)?;
    const PREFIX: &str = "set \"build=%~dp0..\\pi-roam\\";
    // The installer writes a small ASCII file. Avoid reading arbitrary large
    // payloads during discovery; an unrecognized npm shim uses the usual path.
    if launcher.metadata().map_err(|_| INVALID)?.len() > 4096 {
        return Ok(None);
    }
    let source = std::fs::read_to_string(&launcher).unwrap_or_default();
    let Some(id) = source.lines().find_map(|line| line.strip_prefix(PREFIX)) else {
        return Ok(None);
    };
    let id = id
        .strip_suffix('"')
        .filter(|s| s.len() == 12 && s.bytes().all(|c| c.is_ascii_digit()))
        .ok_or(INVALID)?;
    let build = install.join("pi-roam").join(id);
    let node = build.join("node/bin/node.exe");
    let package = build.join("node_modules/@earendil-works/pi-roam");
    // An incomplete or redirected build must not run with a different Node
    // from PATH, nor silently pick up a parent project's npm installation.
    for file in [
        node.clone(),
        package.join("package.json"),
        package.join("dist/pi-roam.js"),
        package.join("dist/src/api/v1/index.js"),
        package.join("dist/src/local-socket.js"),
    ] {
        if !file.is_file() || std::fs::canonicalize(&file).map_err(|_| INVALID)? != file {
            return Err(INVALID.into());
        }
    }
    if !super::valid_package(&package) {
        return Err(INVALID.into());
    }
    Ok(Some((
        dunce::simplified(&package).to_owned(),
        dunce::simplified(&node).to_string_lossy().into_owned(),
    )))
}
