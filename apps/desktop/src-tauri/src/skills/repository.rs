use super::{
    cli::utf8_path,
    online::{package_path, Remote, Snapshot},
};
use crate::{storage, types::Resource};
use std::{
    fs,
    path::{Path, PathBuf},
};

pub(super) enum Repository<'a> {
    Local(PathBuf),
    GitHub(&'a Remote, Snapshot),
}

impl Repository<'_> {
    pub(super) async fn read_first(&self, paths: &[String]) -> Result<Option<Vec<u8>>, String> {
        match self {
            Self::Local(root) => {
                for path in paths {
                    let file = storage::within(utf8_path(root)?, path);
                    if let Ok(file) = file {
                        if file.is_file() {
                            return storage::read_text(&file)
                                .map(|content| Some(content.into_bytes()));
                        }
                    }
                }
                Ok(None)
            }
            Self::GitHub(remote, snapshot) => snapshot.read_first(remote, paths).await,
        }
    }

    pub(super) fn skill_paths(&self, base: &str) -> Result<Vec<String>, String> {
        match self {
            Self::Local(root) => local_skill_paths(root, base),
            Self::GitHub(_, snapshot) => Ok(snapshot
                .skill_paths(base)
                .into_iter()
                .map(str::to_owned)
                .collect()),
        }
    }

    async fn install(&self, root: &str, path: &str) -> Result<Resource, String> {
        if !path.is_empty() {
            package_path(path)?;
        }
        match self {
            Self::Local(directory) => {
                let path = storage::within(utf8_path(directory)?, path)?;
                if !path.join("SKILL.md").is_file() {
                    return Err(format!("技能目录 {} 缺少 SKILL.md", path.display()));
                }
                super::import(root, &path)
            }
            Self::GitHub(remote, snapshot) => {
                let name = path
                    .rsplit('/')
                    .find(|part| !part.is_empty())
                    .unwrap_or_else(|| snapshot.source.rsplit('/').next().unwrap());
                let inspected = remote.inspect_snapshot(snapshot, name, Some(path)).await?;
                let files = remote.download(&inspected).await?;
                super::install_package(root, files, name)
            }
        }
    }

    pub(super) async fn install_paths(
        &self,
        root: &str,
        paths: Vec<String>,
    ) -> Result<Vec<Resource>, String> {
        let mut resources = Vec::new();
        for path in paths {
            match self.install(root, &path).await {
                Ok(resource) => resources.push(resource),
                Err(error) if resources.is_empty() => return Err(error),
                Err(error) => {
                    let installed = resources
                        .iter()
                        .map(|resource| resource.path.as_str())
                        .collect::<Vec<_>>()
                        .join("\n");
                    return Err(format!(
                        "部分技能已安装：\n{installed}\n{path} 安装失败：{error}"
                    ));
                }
            }
        }
        Ok(resources)
    }

    pub(super) async fn skill_name(&self, path: &str) -> Result<String, String> {
        if !path.is_empty() {
            package_path(path)?;
        }
        let manifest = self
            .read_first(&[join(path, "SKILL.md")])
            .await?
            .ok_or("技能包缺少 SKILL.md")?;
        let manifest = String::from_utf8(manifest).map_err(|_| "SKILL.md 需要 UTF-8 文本")?;
        Ok(super::metadata(&manifest)?
            .0
            .unwrap_or_else(|| path.rsplit('/').next().unwrap_or_default().to_owned()))
    }
}

fn local_skill_paths(root: &Path, base: &str) -> Result<Vec<String>, String> {
    let directory = if base.is_empty() {
        root.to_owned()
    } else {
        storage::within(utf8_path(root)?, base)?
    };
    let mut pending = vec![(directory, base.to_owned())];
    let mut skills = Vec::new();
    let mut visited = 0;
    while let Some((directory, relative)) = pending.pop() {
        if !directory.is_dir() {
            continue;
        }
        visited += 1;
        if visited > 10_000 {
            return Err("本地仓库目录太多，请指定技能目录".into());
        }
        if directory.join("SKILL.md").is_file() {
            skills.push(relative);
            continue;
        }
        for entry in fs::read_dir(&directory).map_err(|error| error.to_string())? {
            let entry = entry.map_err(|error| error.to_string())?;
            let name = entry.file_name();
            let Some(name) = name
                .to_str()
                .filter(|name| !name.starts_with('.') && *name != "node_modules")
            else {
                continue;
            };
            if entry
                .file_type()
                .map_err(|error| error.to_string())?
                .is_dir()
            {
                pending.push((entry.path(), join(&relative, name)));
            }
        }
    }
    skills.sort_unstable();
    Ok(skills)
}

pub(super) fn join(base: &str, path: &str) -> String {
    if base.is_empty() {
        path.to_owned()
    } else if path.is_empty() {
        base.to_owned()
    } else {
        format!("{base}/{path}")
    }
}
