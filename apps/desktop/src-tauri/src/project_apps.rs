//! Discover installed applications and open a project using an allowlisted target.
use serde::Serialize;
use std::{
    path::{Path, PathBuf},
    process::Command,
};

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectApp {
    pub id: String,
    pub name: String,
    pub kind: String,
    #[serde(skip)]
    executable: PathBuf,
}
fn app(id: &str, name: &str, kind: &str, executable: PathBuf) -> ProjectApp {
    ProjectApp {
        id: id.into(),
        name: name.into(),
        kind: kind.into(),
        executable,
    }
}
#[cfg(target_os = "macos")]
fn mac_apps(roots: &[PathBuf]) -> Vec<ProjectApp> {
    let specs: &[(&str, &str, &[&str])] = &[
        (
            "terminal",
            "终端",
            &["Utilities/Terminal.app", "Terminal.app"],
        ),
        (
            "vscode",
            "Visual Studio Code",
            &[
                "Visual Studio Code.app",
                "Visual Studio Code - Insiders.app",
            ],
        ),
        ("cursor", "Cursor", &["Cursor.app"]),
        (
            "codebuddy",
            "CodeBuddy",
            &["CodeBuddy.app", "CodeBuddy CN.app"],
        ),
        ("trae", "Trae", &["Trae.app", "Trae CN.app", "TRAE.app"]),
        ("qoder", "Qoder", &["Qoder.app"]),
        ("iterm", "iTerm", &["iTerm.app"]),
        ("windsurf", "Windsurf", &["Windsurf.app"]),
        ("zed", "Zed", &["Zed.app"]),
    ];
    specs
        .iter()
        .filter_map(|(id, name, names)| {
            roots
                .iter()
                .flat_map(|root| names.iter().map(move |name| root.join(name)))
                .find(|path| path.join("Contents/Info.plist").is_file())
                .map(|path| {
                    app(
                        id,
                        name,
                        if *id == "terminal" || *id == "iterm" {
                            "terminal"
                        } else {
                            "editor"
                        },
                        path,
                    )
                })
        })
        .collect()
}
#[cfg(not(target_os = "macos"))]
fn executable(name: &str, path: &str) -> Option<PathBuf> {
    std::env::split_paths(path)
        .map(|dir| dir.join(name))
        .find(|path| {
            if !path.is_file() {
                return false;
            }
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                return std::fs::metadata(path).is_ok_and(|m| m.permissions().mode() & 0o111 != 0);
            }
            #[cfg(not(unix))]
            {
                true
            }
        })
}
pub fn detect(path: &str) -> Vec<ProjectApp> {
    #[cfg(target_os = "macos")]
    {
        let _ = path;
        let mut roots = vec![
            PathBuf::from("/Applications"),
            PathBuf::from("/System/Applications"),
        ];
        if let Some(home) = std::env::var_os("HOME") {
            roots.insert(0, PathBuf::from(home).join("Applications"));
        }
        mac_apps(&roots)
    }
    #[cfg(target_os = "windows")]
    {
        let specs = [
            ("terminal", "Windows Terminal", "wt.exe"),
            ("powershell", "PowerShell", "powershell.exe"),
            ("vscode", "Visual Studio Code", "Code.exe"),
            ("cursor", "Cursor", "Cursor.exe"),
            ("codebuddy", "CodeBuddy", "CodeBuddy.exe"),
            ("trae", "Trae", "Trae.exe"),
            ("qoder", "Qoder", "Qoder.exe"),
        ];
        let mut roots = vec![];
        for key in ["LOCALAPPDATA", "ProgramFiles", "ProgramFiles(x86)"] {
            if let Some(root) = std::env::var_os(key) {
                let root = PathBuf::from(root);
                roots.push(root.clone());
                roots.push(root.join("Programs"));
            }
        }
        specs
            .iter()
            .filter_map(|(id, name, exe)| {
                executable(exe, path)
                    .or_else(|| {
                        roots
                            .iter()
                            .flat_map(|root| {
                                [
                                    root.join(name).join(exe),
                                    root.join("Microsoft VS Code").join(exe),
                                ]
                            })
                            .find(|p| p.is_file())
                    })
                    .map(|p| {
                        app(
                            id,
                            name,
                            if *id == "terminal" || *id == "powershell" {
                                "terminal"
                            } else {
                                "editor"
                            },
                            p,
                        )
                    })
            })
            .collect()
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        [
            ("terminal", "终端", "x-terminal-emulator"),
            ("gnome-terminal", "GNOME Terminal", "gnome-terminal"),
            ("konsole", "Konsole", "konsole"),
            ("vscode", "Visual Studio Code", "code"),
            ("cursor", "Cursor", "cursor"),
            ("codebuddy", "CodeBuddy", "codebuddy"),
            ("trae", "Trae", "trae"),
            ("qoder", "Qoder", "qoder"),
            ("windsurf", "Windsurf", "windsurf"),
            ("zed", "Zed", "zed"),
        ]
        .iter()
        .filter_map(|(id, name, exe)| {
            executable(exe, path).map(|p| {
                app(
                    id,
                    name,
                    if id.contains("terminal") || *id == "konsole" {
                        "terminal"
                    } else {
                        "editor"
                    },
                    p,
                )
            })
        })
        .collect()
    }
}
fn project_directory(path: &str) -> Result<PathBuf, String> {
    if !Path::new(path).is_absolute() {
        return Err("项目路径必须是绝对路径".into());
    }
    let directory = std::fs::canonicalize(path).map_err(|_| "项目目录不存在或无法访问")?;
    if !directory.is_dir() {
        return Err("请选择项目目录".into());
    }
    Ok(directory)
}
fn launch_plan(target: &ProjectApp, directory: &Path) -> (PathBuf, Vec<std::ffi::OsString>) {
    #[cfg(target_os = "macos")]
    {
        (
            PathBuf::from("/usr/bin/open"),
            vec![
                "-a".into(),
                target.executable.clone().into_os_string(),
                directory.as_os_str().into(),
            ],
        )
    }
    #[cfg(not(target_os = "macos"))]
    {
        let mut args: Vec<std::ffi::OsString> = vec![];
        match target.id.as_str() {
            "terminal" if cfg!(target_os = "windows") => {
                args.extend(["-d".into(), directory.as_os_str().into()])
            }
            "powershell" => args.push("-NoExit".into()),
            "gnome-terminal" => {
                args.extend(["--working-directory".into(), directory.as_os_str().into()])
            }
            "konsole" => args.extend(["--workdir".into(), directory.as_os_str().into()]),
            "terminal" => args.extend([
                "-e".into(),
                "/bin/sh".into(),
                "-c".into(),
                "cd -- \"$1\" && exec \"${SHELL:-/bin/sh}\"".into(),
                "lumo".into(),
                directory.as_os_str().into(),
            ]),
            _ => args.push(directory.as_os_str().into()),
        }
        (target.executable.clone(), args)
    }
}
pub fn open(path: &str, target_id: &str, search_path: &str) -> Result<(), String> {
    let directory = project_directory(path)?;
    if target_id == "folder" {
        #[cfg(target_os = "macos")]
        let mut command = Command::new("open");
        #[cfg(target_os = "windows")]
        let mut command = Command::new("explorer");
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        let mut command = Command::new("xdg-open");
        let status = command.arg(&directory).status().map_err(|e| format!("无法打开文件夹：{e}"))?;
        return if status.success() { Ok(()) } else { Err("文件管理器未能打开项目".into()) };
    }
    let target = detect(search_path)
        .into_iter()
        .find(|target| target.id == target_id)
        .ok_or("应用未安装或已移除，请刷新打开方式")?;
    let (binary, args) = launch_plan(&target, &directory);
    let mut child = Command::new(binary)
        .args(args)
        .current_dir(&directory)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map_err(|e| format!("无法打开 {}：{e}", target.name))?;
    #[cfg(target_os = "macos")]
    {
        let result = child.wait().map_err(|e| e.to_string())?;
        if !result.success() {
            return Err(format!("{} 未能打开项目，请检查应用是否可用", target.name));
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        std::thread::spawn(move || {
            let _ = child.wait();
        });
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_relative_missing_file_and_unknown_targets() {
        assert!(project_directory("relative").is_err());
        assert!(project_directory("/not-a-lumo-project-unknown").is_err());
        let dir = std::env::temp_dir().join(format!("lumo-open-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&dir).unwrap();
        std::fs::write(dir.join("file"), "fixture").unwrap();
        assert!(project_directory(dir.join("file").to_str().unwrap()).is_err());
        assert!(open(dir.to_str().unwrap(), "untrusted-app-id", "").is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }
    #[cfg(target_os = "macos")]
    #[test]
    fn installed_only_and_launch_arguments_preserve_spaces_and_shell_characters() {
        let root = std::env::temp_dir().join(format!("lumo-apps-{}", uuid::Uuid::new_v4()));
        for name in [
            "Cursor.app",
            "Visual Studio Code.app",
            "Utilities/Terminal.app",
        ] {
            std::fs::create_dir_all(root.join(name).join("Contents")).unwrap();
            std::fs::write(root.join(name).join("Contents/Info.plist"), "fixture").unwrap();
        }
        std::fs::create_dir_all(root.join("Qoder.app")).unwrap();
        let found = mac_apps(&[root.clone(), root.clone()]);
        assert_eq!(
            found.iter().map(|a| a.id.as_str()).collect::<Vec<_>>(),
            vec!["terminal", "vscode", "cursor"]
        );
        let directory = Path::new("/tmp/project with spaces ' \" $(touch never) ; test");
        let (binary, args) = launch_plan(&found[1], directory);
        assert_eq!(binary, PathBuf::from("/usr/bin/open"));
        assert_eq!(args.len(), 3);
        assert_eq!(args[2], directory.as_os_str());
        assert_eq!(args[1], root.join("Visual Studio Code.app").as_os_str());
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn detects_local_apps() {
        let apps = detect(&std::env::var("PATH").unwrap_or_default());
        for a in &apps {
            assert!(a.executable.exists());
        }
        println!(
            "Installed project applications: {:?}",
            apps.iter().map(|a| &a.name).collect::<Vec<_>>()
        );
    }
}

#[cfg(all(test, target_os = "macos"))]
mod launch_smoke {
    #[test]
    #[ignore = "opens a real Terminal window; run explicitly for native acceptance"]
    fn opens_installed_terminal_at_fixture_project() {
        let root =
            std::env::temp_dir().join(format!("Lumo project launch {}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&root).unwrap();
        super::open(root.to_str().unwrap(), "terminal", "").unwrap();
        println!("Opened Terminal at {}", root.display());
    }
}
