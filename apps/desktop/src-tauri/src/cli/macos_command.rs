use std::{
    ffi::OsStr,
    fs::{self, OpenOptions},
    io::{self, Read, Write},
    os::unix::fs::symlink,
    path::Path,
};

const BIN_DIRECTORY: &str = ".local/bin";
const PATH_BLOCK: &str = r#"
# Lumo command line
case ":${PATH-}:" in
    *":$HOME/.local/bin:"*) ;;
    *) export PATH="${PATH:+$PATH:}$HOME/.local/bin" ;;
esac
"#;

pub(crate) fn register(home: &Path) -> io::Result<()> {
    let executable = std::env::current_exe()?.canonicalize()?;
    if !is_installed_bundle(&executable) {
        return Ok(());
    }

    let shell = std::env::var_os("SHELL");
    let zdotdir = std::env::var_os("ZDOTDIR");
    install(
        home,
        &executable,
        shell.as_deref(),
        zdotdir.as_deref().map(Path::new),
    )
}

fn is_installed_bundle(executable: &Path) -> bool {
    // Skip development binaries, mounted disk images and Gatekeeper translocation.
    executable.ends_with("Contents/MacOS/lumo")
        && executable
            .ancestors()
            .nth(3)
            .and_then(Path::extension)
            .is_some_and(|extension| extension == "app")
        && !executable.starts_with("/Volumes")
        && !executable
            .components()
            .any(|part| part.as_os_str() == "AppTranslocation")
}

fn install(
    home: &Path,
    executable: &Path,
    shell: Option<&OsStr>,
    zdotdir: Option<&Path>,
) -> io::Result<()> {
    let bin = home.join(BIN_DIRECTORY);
    fs::create_dir_all(&bin)?;
    link_command(executable, &bin.join("lumo"))?;
    link_command(executable, &bin.join("Lumo"))?;

    match shell
        .and_then(|shell| Path::new(shell).file_name())
        .and_then(OsStr::to_str)
    {
        None | Some("zsh") => {
            let config = zdotdir.filter(|path| path.is_absolute()).unwrap_or(home);
            add_path(&config.join(".zprofile"))?;
            add_path(&config.join(".zshrc"))
        }
        Some("bash") => {
            // Bash only reads the first existing login profile.
            let profile = [".bash_profile", ".bash_login"]
                .into_iter()
                .find(|name| home.join(name).is_file())
                .unwrap_or(".profile");
            add_path(&home.join(profile))?;
            add_path(&home.join(".bashrc"))
        }
        _ => Ok(()),
    }
}

fn link_command(executable: &Path, link: &Path) -> io::Result<()> {
    match symlink(executable, link) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
            if fs::read_link(link).is_ok_and(|target| target == executable) {
                return Ok(());
            }
            Err(io::Error::new(
                error.kind(),
                format!("命令路径已被占用：{}", link.display()),
            ))
        }
        Err(error) => Err(error),
    }
}

fn add_path(profile: &Path) -> io::Result<()> {
    let mut file = OpenOptions::new()
        .read(true)
        .append(true)
        .create(true)
        .open(profile)?;
    file.lock()?;
    let mut content = String::new();
    file.read_to_string(&mut content)?;
    if content.contains(PATH_BLOCK.trim())
        || content
            .lines()
            .any(|line| line.trim() == r#"export PATH="$HOME/.local/bin:$PATH""#)
    {
        return Ok(());
    }
    file.write_all(PATH_BLOCK.as_bytes())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{os::unix::fs::PermissionsExt, process::Command};

    #[test]
    fn installs_both_command_names_and_loads_them_in_new_shells() {
        let root = std::env::temp_dir().join(format!("lumo-command-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&root).unwrap();
        let executable = root.join("Lumo.app/Contents/MacOS/lumo");
        fs::create_dir_all(executable.parent().unwrap()).unwrap();
        fs::write(&executable, "#!/bin/sh\nexec /bin/echo \"$@\"\n").unwrap();
        fs::set_permissions(&executable, fs::Permissions::from_mode(0o755)).unwrap();
        assert!(is_installed_bundle(&executable));
        assert!(!is_installed_bundle(Path::new(
            "/Volumes/Lumo/Lumo.app/Contents/MacOS/lumo"
        )));
        assert!(!is_installed_bundle(Path::new("/repo/target/debug/lumo")));
        assert!(!is_installed_bundle(Path::new(
            "/private/var/folders/x/AppTranslocation/y/d/Lumo.app/Contents/MacOS/lumo"
        )));

        for shell in ["/bin/zsh", "/bin/bash"] {
            let home = root.join(Path::new(shell).file_name().unwrap());
            fs::create_dir(&home).unwrap();
            fs::write(home.join(".profile"), "export LUMO_TEST_PROFILE=kept").unwrap();
            for _ in 0..2 {
                install(&home, &executable, Some(OsStr::new(shell)), None).unwrap();
            }
            let profile = home.join(if shell.ends_with("zsh") {
                ".zshrc"
            } else {
                ".profile"
            });
            assert_eq!(
                fs::read_to_string(profile)
                    .unwrap()
                    .matches(PATH_BLOCK.trim())
                    .count(),
                1
            );
            for args in [
                ["-lic", "lumo --version && Lumo --help"],
                ["-ic", "lumo --version && Lumo --help"],
            ] {
                let output = Command::new(shell)
                    .args(args)
                    .env_clear()
                    .env("HOME", &home)
                    .env("PATH", "/usr/bin:/bin")
                    .current_dir(&home)
                    .output()
                    .unwrap();
                assert!(
                    output.status.success(),
                    "{}",
                    String::from_utf8_lossy(&output.stderr)
                );
                assert_eq!(output.stdout, b"--version\n--help\n");
            }
            let link = home.join(BIN_DIRECTORY).join("lumo");
            fs::remove_file(&link).unwrap();
            let user_command = root.join("user-command");
            symlink(&user_command, &link).unwrap();
            assert!(install(&home, &executable, Some(OsStr::new(shell)), None).is_err());
            assert_eq!(fs::read_link(link).unwrap(), user_command);
        }
        fs::remove_dir_all(root).unwrap();
    }
}
