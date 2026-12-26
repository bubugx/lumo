//! Online discovery for the bundled Vercel find-skills skill. Installation
//! delegates to the existing shared-package importer, never an agent CLI home.
use super::{install_package, PackageFile};
use serde_json::{json, Value};
use std::{
    io::{Cursor, Read},
    path::{Component, Path, PathBuf},
    time::Duration,
};
use tauri::{Emitter, Manager};

pub(crate) const INSTRUCTIONS: &str =
    include_str!("../../../../../.lumo/skills/find-skills/SKILL.md");
const BUILTIN_FILES: &[(&str, &[u8])] = &[
    ("SKILL.md", INSTRUCTIONS.as_bytes()),
    (
        "references/upstream-SKILL.md",
        include_bytes!("../../../../../.lumo/skills/find-skills/references/upstream-SKILL.md"),
    ),
    (
        "LICENSE",
        include_bytes!("../../../../../.lumo/skills/find-skills/LICENSE"),
    ),
    (
        "UPSTREAM.json",
        include_bytes!("../../../../../.lumo/skills/find-skills/UPSTREAM.json"),
    ),
];

pub(crate) fn install_builtin(root: &str) -> Result<crate::types::Resource, String> {
    install_package(
        root,
        BUILTIN_FILES
            .iter()
            .map(|(path, bytes)| PackageFile::new(*path, bytes.to_vec(), false))
            .collect(),
        "find-skills",
    )
}
const MAX_JSON: usize = 8 * 1024 * 1024;
const MAX_DOWNLOAD: usize = 100 * 1024 * 1024;
const FALLBACK_SOURCES: [&str; 3] = [
    "vercel-labs/agent-skills",
    "anthropics/skills",
    "openai/skills",
];

pub(crate) fn tools() -> Vec<Value> {
    let source = json!({"type":"string","maxLength":200,"description":"GitHub owner/repo from the search result"});
    let skill = json!({"type":"string","minLength":1,"maxLength":100});
    let path = json!({"type":"string","maxLength":500,"description":"Package directory within the repository; use the inspected path"});
    vec![
        json!({"name":"skills_search","description":"联网搜索 skills.sh 开源技能索引（与 Vercel find-skills 相同），返回技能名、仓库、安装量和链接。索引不可达时明确标记 GitHub 官方技能仓库回退；不搜索本地技能。","inputSchema":{"type":"object","properties":{"query":{"type":"string","minLength":2,"maxLength":200},"limit":{"type":"integer","minimum":1,"maximum":20}},"required":["query"],"additionalProperties":false},"annotations":{"readOnlyHint":true}}),
        json!({"name":"skills_inspect","description":"读取网络技能的真实 SKILL.md、完整包文件清单、仓库星数和许可证，解析到固定 commit 供安装。source 为 GitHub owner/repo；可传 ref 或包内 path。","inputSchema":{"type":"object","properties":{"source":source,"skill":skill,"path":path,"ref":{"type":"string","minLength":1,"maxLength":200}},"required":["source","skill"],"additionalProperties":false},"annotations":{"readOnlyHint":true}}),
        json!({"name":"skills_install","description":"从已查看的 GitHub commit 下载所选完整技能包并导入 Lumo 共享目录，保留 scripts/references/assets；重复安装复用，同名不同内容另存。默认当前项目，全局仅在用户要求时使用；回执含实际路径和可立即读取的内容。","inputSchema":{"type":"object","properties":{"source":source,"skill":skill,"path":path,"commit":{"type":"string","pattern":"^[a-fA-F0-9]{40}$"},"scope":{"type":"string","enum":["project","global"]}},"required":["source","skill","commit"],"additionalProperties":false},"annotations":{"readOnlyHint":false,"destructiveHint":false}}),
    ]
}

pub(super) struct Remote {
    client: reqwest::Client,
    api: String,
    registry: String,
    download: String,
}

pub(super) struct Snapshot {
    pub(super) source: String,
    pub(super) commit: String,
    repository: Value,
    tree: Value,
}

impl Snapshot {
    fn entries(&self) -> &[Value] {
        self.tree["tree"].as_array().unwrap()
    }

    pub(super) fn skill_paths(&self, base: &str) -> Vec<&str> {
        self.entries()
            .iter()
            .filter(|entry| matches!(entry["mode"].as_str(), Some("100644" | "100755")))
            .filter_map(|entry| {
                let path = entry["path"].as_str()?;
                let directory = if path == "SKILL.md" {
                    ""
                } else {
                    path.strip_suffix("/SKILL.md")?
                };
                (base.is_empty()
                    || directory == base
                    || directory
                        .strip_prefix(base)
                        .is_some_and(|rest| rest.starts_with('/')))
                .then_some(directory)
            })
            .collect()
    }

    pub(super) async fn read_first(
        &self,
        remote: &Remote,
        paths: &[String],
    ) -> Result<Option<Vec<u8>>, String> {
        for path in paths {
            if let Some(entry) = self.entries().iter().find(|entry| {
                entry["path"] == *path
                    && matches!(entry["mode"].as_str(), Some("100644" | "100755"))
            }) {
                return remote.snapshot_content(self, entry, path).await.map(Some);
            }
        }
        Ok(None)
    }
}

pub(super) fn source_name(source: &str) -> Result<&str, String> {
    let parts: Vec<_> = source.split('/').collect();
    if parts.len() != 2
        || parts.iter().any(|part| {
            part.is_empty()
                || *part == "."
                || *part == ".."
                || part.len() > 100
                || !part
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c))
        })
    {
        return Err("技能来源必须是 GitHub owner/repo".into());
    }
    Ok(source)
}

pub(super) fn package_path(path: &str) -> Result<&str, String> {
    if path.contains('\\')
        || path.starts_with('/')
        || path.split('/').any(|part| !super::safe_component(part))
    {
        return Err("技能包路径必须是仓库内的相对目录".into());
    }
    Ok(path)
}

fn api_url(base: &str, segments: &[&str]) -> Result<reqwest::Url, String> {
    let mut url = reqwest::Url::parse(base).map_err(|_| "技能服务地址无效")?;
    url.path_segments_mut()
        .map_err(|_| "技能服务地址无效")?
        .pop_if_empty()
        .extend(segments);
    Ok(url)
}

impl Remote {
    pub(super) fn new() -> Result<Self, String> {
        Ok(Self {
            client: reqwest::Client::builder()
                .user_agent("Lumo-find-skills")
                .connect_timeout(Duration::from_secs(8))
                .timeout(Duration::from_secs(40))
                .build()
                .map_err(|e| e.to_string())?,
            api: "https://api.github.com".into(),
            registry: "https://skills.sh".into(),
            download: "https://codeload.github.com".into(),
        })
    }

    async fn bytes(&self, url: reqwest::Url, label: &str, max: usize) -> Result<Vec<u8>, String> {
        let mut response = self
            .client
            .get(url)
            .send()
            .await
            .map_err(|_| format!("{label}连接失败或超时"))?;
        if !response.status().is_success() {
            if label.starts_with("GitHub")
                && response
                    .headers()
                    .get("x-ratelimit-remaining")
                    .is_some_and(|value| value == "0")
            {
                return Err("当前网络已达到 GitHub API 请求上限，请等待额度恢复后重试".into());
            }
            return Err(format!(
                "{label}请求失败（HTTP {}）",
                response.status().as_u16()
            ));
        }
        if response
            .content_length()
            .is_some_and(|size| size > max as u64)
        {
            return Err(format!("{label}响应超过大小限制"));
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|_| format!("{label}下载中断"))?
        {
            if chunk.len() > max - bytes.len() {
                return Err(format!("{label}响应超过大小限制"));
            }
            bytes.extend_from_slice(&chunk);
        }
        Ok(bytes)
    }

    async fn json(&self, url: reqwest::Url, label: &str) -> Result<Value, String> {
        serde_json::from_slice(&self.bytes(url, label, MAX_JSON).await?)
            .map_err(|_| format!("{label}返回了无效 JSON"))
    }

    async fn github(&self, source: &str, tail: &[&str]) -> Result<Value, String> {
        let mut parts = vec!["repos"];
        parts.extend(source_name(source)?.split('/'));
        parts.extend_from_slice(tail);
        self.json(api_url(&self.api, &parts)?, "GitHub").await
    }

    async fn tree(&self, source: &str, revision: &str) -> Result<Value, String> {
        let mut parts = vec!["repos"];
        parts.extend(source_name(source)?.split('/'));
        parts.extend(["git", "trees", revision]);
        let mut url = api_url(&self.api, &parts)?;
        url.query_pairs_mut().append_pair("recursive", "1");
        let tree = self.json(url, "GitHub 技能目录").await?;
        if tree["truncated"] == true {
            return Err("GitHub 仓库目录被截断，无法确认完整技能包".into());
        }
        if !tree["tree"].is_array() {
            return Err("GitHub 技能目录格式无效".into());
        }
        Ok(tree)
    }

    async fn content(&self, source: &str, path: &str, commit: &str) -> Result<Vec<u8>, String> {
        let mut parts = vec!["repos"];
        parts.extend(source.split('/'));
        parts.push("contents");
        parts.extend(path.split('/'));
        let mut url = api_url(&self.api, &parts)?;
        url.query_pairs_mut().append_pair("ref", commit);
        let data = self.json(url, "GitHub 技能文件").await?;
        decode_content(data)
    }

    async fn snapshot_content(
        &self,
        snapshot: &Snapshot,
        entry: &Value,
        path: &str,
    ) -> Result<Vec<u8>, String> {
        match self.content(&snapshot.source, path, &snapshot.commit).await {
            Ok(content) => Ok(content),
            Err(error) => {
                let Some(blob) = entry["sha"]
                    .as_str()
                    .filter(|sha| sha.len() == 40 && sha.chars().all(|c| c.is_ascii_hexdigit()))
                else {
                    return Err(error);
                };
                let result = self
                    .github(&snapshot.source, &["git", "blobs", blob])
                    .await
                    .and_then(decode_content);
                result.map_err(|fallback| format!("{error}，Git blob 下载也失败：{fallback}"))
            }
        }
    }

    pub(super) async fn search(&self, query: &str, limit: usize) -> Result<Value, String> {
        let query = query.trim();
        if query.chars().count() < 2 {
            return Err("请提供至少两个字符的网络技能关键词".into());
        }
        let mut url = api_url(&self.registry, &["api", "search"])?;
        url.query_pairs_mut().append_pair("q", query);
        let registry = async {
            let response = self.json(url, "skills.sh").await?;
            let skills = response["skills"].as_array().ok_or("skills.sh 搜索结果格式无效")?;
            Ok::<_, String>(skills.iter().filter_map(|item| {
                let source = item["source"].as_str().filter(|s| source_name(s).is_ok())?;
                let name = item["name"].as_str().filter(|s| super::safe_name(s).is_ok())?;
                Some(json!({"skill":name,"source":source,"installs":item["installs"].as_u64(),"url":format!("https://skills.sh/{source}/{name}")}))
            }).take(limit).collect::<Vec<_>>())
        }.await;
        match registry {
            Ok(skills) => {
                Ok(json!({"provider":"skills.sh","query":query,"skills":skills,"fallback":false}))
            }
            Err(reason) => {
                let terms: Vec<_> = query.split_whitespace().map(str::to_lowercase).collect();
                let catalogs =
                    futures_util::future::join_all(FALLBACK_SOURCES.iter().map(|source| async {
                        Ok::<_, String>((*source, self.tree(source, "HEAD").await?))
                    }))
                    .await;
                let mut skills = Vec::new();
                let mut failures = Vec::new();
                let mut searched = Vec::new();
                for catalog in catalogs {
                    match catalog {
                        Ok((source, tree)) => {
                            searched.push(source);
                            for entry in tree["tree"].as_array().unwrap() {
                                let Some(path) = entry["path"]
                                    .as_str()
                                    .and_then(|path| path.strip_suffix("/SKILL.md"))
                                else {
                                    continue;
                                };
                                let name = path.rsplit('/').next().unwrap_or(path);
                                if !terms
                                    .iter()
                                    .any(|term| name.to_lowercase().contains(term.as_str()))
                                {
                                    continue;
                                }
                                let matched = terms
                                    .iter()
                                    .filter(|term| name.to_lowercase().contains(term.as_str()))
                                    .count();
                                skills.push((matched, json!({"skill":name,"source":source,"path":path,"installs":null,"url":format!("https://github.com/{source}/tree/HEAD/{path}")})));
                            }
                        }
                        Err(error) => failures.push(error),
                    }
                }
                if searched.is_empty() {
                    return Err(format!(
                        "网络技能搜索失败：{reason}；GitHub 回退也不可用：{}",
                        failures.join("；")
                    ));
                }
                skills.sort_by(|a, b| b.0.cmp(&a.0));
                Ok(
                    json!({"provider":"github-catalogs","query":query,"fallback":true,"warning":format!("{reason}；当前仅按名称搜索列出的 GitHub 官方技能仓库，覆盖范围小于 skills.sh"),"sources":searched,"errors":failures,"skills":skills.into_iter().take(limit).map(|(_, skill)| skill).collect::<Vec<_>>()}),
                )
            }
        }
    }

    pub(super) async fn inspect(
        &self,
        source: &str,
        skill: &str,
        path: Option<&str>,
        revision: &str,
    ) -> Result<Value, String> {
        let snapshot = self.snapshot(source, revision).await?;
        self.inspect_snapshot(&snapshot, skill, path).await
    }

    pub(super) async fn snapshot(&self, source: &str, revision: &str) -> Result<Snapshot, String> {
        let repository = self.github(source, &[]).await?;
        let commit = self.github(source, &["commits", revision]).await?;
        let sha = commit["sha"]
            .as_str()
            .filter(|sha| sha.len() == 40 && sha.chars().all(|c| c.is_ascii_hexdigit()))
            .ok_or("无法解析技能来源 commit")?;
        let tree = self.tree(source, sha).await?;
        Ok(Snapshot {
            source: source.to_owned(),
            commit: sha.to_owned(),
            repository,
            tree,
        })
    }

    pub(super) async fn inspect_snapshot(
        &self,
        snapshot: &Snapshot,
        skill: &str,
        path: Option<&str>,
    ) -> Result<Value, String> {
        super::safe_name(skill)?;
        let source = &snapshot.source;
        let sha = &snapshot.commit;
        let repository = &snapshot.repository;
        let entries = snapshot.entries();
        let manifests = snapshot.skill_paths("");
        let candidates: Vec<_> = manifests
            .iter()
            .copied()
            .filter(|candidate| {
                path.map_or_else(
                    || {
                        candidate.rsplit('/').next() == Some(skill)
                            || (candidate.is_empty() && source.rsplit('/').next() == Some(skill))
                    },
                    |path| *candidate == path,
                )
            })
            .collect();
        let mut resolved_content = None;
        let path = if candidates.len() == 1 {
            candidates[0]
        } else if candidates.is_empty() && path.is_none() && manifests.len() <= 128 {
            // Registry names are YAML names; e.g. vercel-react-best-practices
            // lives in skills/react-best-practices. Resolve the actual metadata.
            let paths: Vec<_> = manifests
                .iter()
                .map(|directory| {
                    if directory.is_empty() {
                        "SKILL.md".to_owned()
                    } else {
                        format!("{directory}/SKILL.md")
                    }
                })
                .collect();
            let mut matches = Vec::new();
            for (directories, paths) in manifests.chunks(4).zip(paths.chunks(4)) {
                let results = futures_util::future::join_all(
                    paths.iter().map(|path| self.content(source, path, sha)),
                )
                .await;
                for (directory, bytes) in directories.iter().zip(results) {
                    let content =
                        String::from_utf8(bytes?).map_err(|_| "SKILL.md 需要 UTF-8 文本")?;
                    let (name, _) = super::metadata(&content)?;
                    if name.as_deref() == Some(skill) {
                        matches.push((*directory, content));
                    }
                }
            }
            let mut matches = matches.into_iter();
            let (directory, content) = matches
                .next()
                .ok_or("未在仓库找到此技能；可明确指定包含 SKILL.md 的 path")?;
            if matches.next().is_some() {
                return Err("多个技能使用相同名称，请指定 path".into());
            }
            resolved_content = Some(content);
            directory
        } else {
            return Err("无法唯一定位技能；请从搜索结果或仓库指定包含 SKILL.md 的 path".into());
        };
        if !path.is_empty() {
            package_path(path)?;
        }
        let manifest = if path.is_empty() {
            "SKILL.md".to_owned()
        } else {
            format!("{path}/SKILL.md")
        };
        let manifest_entry = entries
            .iter()
            .find(|item| item["path"] == manifest)
            .ok_or("技能清单不存在")?;
        if manifest_entry["mode"] != "100644" && manifest_entry["mode"] != "100755" {
            return Err("网络技能清单必须是普通文件".into());
        }
        let content = match resolved_content {
            Some(content) => content,
            None => String::from_utf8(
                self.snapshot_content(snapshot, manifest_entry, &manifest)
                    .await?,
            )
            .map_err(|_| "SKILL.md 需要 UTF-8 文本")?,
        };
        let (name, description) = super::metadata(&content)?;
        let prefix = if path.is_empty() {
            String::new()
        } else {
            format!("{path}/")
        };
        let files: Vec<_> = entries
            .iter()
            .filter(|item| item["type"] != "tree")
            .filter_map(|item| item["path"].as_str()?.strip_prefix(&prefix))
            .collect();
        if files.len() > super::MAX_FILES {
            return Err("技能包文件数量超过 1000".into());
        }
        Ok(
            json!({"source":source,"skill":skill,"name":name,"description":description,"path":path,"commit":sha,"content":content,"files":files,"stars":repository["stargazers_count"],"license":repository["license"]["spdx_id"],"url":format!("https://github.com/{source}/tree/{sha}/{}",path),"next":"确认适合任务后，将 source、skill、path、commit 传给 skills_install；安装完整包后可直接读取使用"}),
        )
    }

    pub(super) async fn download(&self, inspected: &Value) -> Result<Vec<PackageFile>, String> {
        let source = inspected["source"].as_str().ok_or("缺少来源")?;
        let sha = inspected["commit"].as_str().ok_or("缺少 commit")?;
        let mut parts: Vec<_> = source.split('/').collect();
        parts.extend(["zip", sha]);
        let bytes = self
            .bytes(
                api_url(&self.download, &parts)?,
                "GitHub 技能包",
                MAX_DOWNLOAD,
            )
            .await;
        let path = inspected["path"].as_str().ok_or("缺少技能路径")?.to_owned();
        let expected = inspected["content"]
            .as_str()
            .ok_or("缺少技能正文")?
            .to_owned();
        let files = match bytes {
            Ok(bytes) => tauri::async_runtime::spawn_blocking(move || {
                archive_package(&bytes, &path, &expected)
            })
            .await
            .map_err(|e| e.to_string())??,
            Err(archive_error) => self
                .download_contents(inspected)
                .await
                .map_err(|error| format!("{archive_error}；逐文件下载也失败：{error}"))?,
        };
        // Both transports must retain every file that inspection reported.
        let actual: std::collections::BTreeSet<_> = files
            .iter()
            .map(|file| file.path.to_string_lossy().replace('\\', "/"))
            .collect();
        let expected: std::collections::BTreeSet<_> = inspected["files"]
            .as_array()
            .ok_or("技能文件清单缺失")?
            .iter()
            .filter_map(Value::as_str)
            .filter(|path| !ignored_path(Path::new(path)))
            .map(str::to_owned)
            .collect();
        if actual != expected {
            return Err("下载的技能文件清单与查看结果不一致，未安装".into());
        }
        Ok(files)
    }

    async fn download_contents(&self, inspected: &Value) -> Result<Vec<PackageFile>, String> {
        let source = inspected["source"].as_str().ok_or("缺少来源")?;
        let commit = inspected["commit"].as_str().ok_or("缺少 commit")?;
        let package = inspected["path"].as_str().ok_or("缺少包路径")?;
        let tree = self.tree(source, commit).await?;
        let prefix = if package.is_empty() {
            String::new()
        } else {
            format!("{package}/")
        };
        let mut selected = Vec::new();
        let mut total = 0u64;
        for entry in tree["tree"].as_array().unwrap() {
            if entry["type"] == "tree" {
                continue;
            }
            let Some(path) = entry["path"].as_str() else {
                continue;
            };
            let Some(relative) = path.strip_prefix(&prefix) else {
                continue;
            };
            package_path(relative)?;
            if ignored_path(Path::new(relative)) {
                continue;
            }
            if entry["mode"] != "100644" && entry["mode"] != "100755" {
                return Err("网络技能包含不支持的链接或子模块".into());
            }
            let size = entry["size"].as_u64().ok_or("技能文件大小未知")?;
            total = total.checked_add(size).ok_or("技能包过大")?;
            if total > super::MAX_BYTES as u64 || selected.len() >= super::MAX_FILES {
                return Err("技能包超过 50 MiB 或 1000 文件限制".into());
            }
            selected.push((path, relative, size, entry["mode"] == "100755"));
        }
        let mut files = Vec::new();
        for chunk in selected.chunks(4) {
            let results = futures_util::future::join_all(
                chunk
                    .iter()
                    .map(|(path, ..)| self.content(source, path, commit)),
            )
            .await;
            for ((_, relative, size, executable), bytes) in chunk.iter().zip(results) {
                let bytes = bytes?;
                if bytes.len() as u64 != *size {
                    return Err("技能文件长度与固定 commit 不一致".into());
                }
                files.push(PackageFile::new(*relative, bytes, *executable));
            }
        }
        if !files.iter().any(|file| {
            file.path == Path::new("SKILL.md")
                && Some(file.bytes.as_slice()) == inspected["content"].as_str().map(str::as_bytes)
        }) {
            return Err("下载包与查看的 SKILL.md 不一致，未安装".into());
        }
        Ok(files)
    }
}

fn decode_content(data: Value) -> Result<Vec<u8>, String> {
    if data["encoding"] == "none" {
        return Err("此文件超过 GitHub 内容接口限制，请恢复 ZIP 下载后重试".into());
    }
    use base64::Engine;
    let encoded: String = data["content"]
        .as_str()
        .ok_or("GitHub 技能文件正文缺失")?
        .chars()
        .filter(|c| !c.is_whitespace())
        .collect();
    base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .map_err(|_| "GitHub 技能文件正文编码无效".into())
}

fn ignored_path(path: &Path) -> bool {
    path.components().any(|c| {
        matches!(
            c.as_os_str().to_str(),
            Some(".git" | ".DS_Store" | "__MACOSX")
        )
    })
}

fn archive_package(
    bytes: &[u8],
    package: &str,
    expected: &str,
) -> Result<Vec<PackageFile>, String> {
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes))
        .map_err(|e| format!("GitHub 技能包 ZIP 无效：{e}"))?;
    let mut files: Vec<PackageFile> = Vec::new();
    let mut total = 0;
    let mut wrapper = None;
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
        let name = entry.name().to_owned();
        let (top, relative) = name.split_once('/').ok_or("GitHub ZIP 缺少仓库目录")?;
        if wrapper.as_deref().is_some_and(|seen| seen != top) {
            return Err("GitHub ZIP 存在多个仓库根目录".into());
        }
        wrapper = Some(top.to_owned());
        let relative = if package.is_empty() {
            Some(relative)
        } else {
            relative.strip_prefix(&format!("{package}/"))
        };
        let Some(relative) = relative else {
            continue;
        };
        if relative.is_empty() || entry.is_dir() {
            continue;
        }
        package_path(relative)?;
        let relative = PathBuf::from(relative);
        if !relative
            .components()
            .all(|c| matches!(c, Component::Normal(_)))
        {
            return Err("技能包包含越界路径".into());
        }
        if ignored_path(&relative) {
            continue;
        }
        if entry
            .unix_mode()
            .is_some_and(|mode| mode & 0o170000 != 0 && mode & 0o170000 != 0o100000)
        {
            return Err("网络技能包含不支持的链接或特殊文件".into());
        }
        if files.len() >= super::MAX_FILES || files.iter().any(|file| file.path == relative) {
            return Err("技能包文件过多或包含重复路径".into());
        }
        let mut content = Vec::new();
        (&mut entry)
            .take((super::MAX_BYTES - total + 1) as u64)
            .read_to_end(&mut content)
            .map_err(|e| e.to_string())?;
        total += content.len();
        if total > super::MAX_BYTES {
            return Err("技能包展开后不能超过 50 MiB".into());
        }
        let executable = entry.unix_mode().is_some_and(|mode| mode & 0o111 != 0);
        files.push(PackageFile::new(relative, content, executable));
    }
    if !files
        .iter()
        .any(|file| file.path == Path::new("SKILL.md") && file.bytes == expected.as_bytes())
    {
        return Err("下载包与查看的 SKILL.md 不一致，未安装".into());
    }
    Ok(files)
}

pub(crate) async fn dispatch(
    app: &tauri::AppHandle,
    run: std::sync::Arc<crate::engine::Process>,
    name: &str,
    args: &Value,
) -> Result<Value, String> {
    let specs = tools();
    let spec = specs
        .iter()
        .find(|tool| tool["name"] == name)
        .ok_or("未知网络技能工具")?;
    crate::plugin_tools::validate_input(&spec["inputSchema"], args, 0)?;
    let remote = Remote::new()?;
    let mut cancelled = run.cancel.subscribe();
    let mut done = run.done.subscribe();
    let operation = async {
        if name == "skills_search" {
            return remote
                .search(
                    args["query"].as_str().unwrap(),
                    args["limit"].as_u64().unwrap_or(8) as usize,
                )
                .await;
        }
        let source = args["source"].as_str().ok_or("缺少来源")?;
        let skill = args["skill"].as_str().ok_or("缺少技能名称")?;
        let revision = args[if name == "skills_install" {
            "commit"
        } else {
            "ref"
        }]
        .as_str()
        .unwrap_or("HEAD");
        let inspected = remote
            .inspect(source, skill, args["path"].as_str(), revision)
            .await?;
        if name == "skills_inspect" {
            return Ok(inspected);
        }
        let scope = args["scope"].as_str().unwrap_or("project");
        let root = if scope == "global" {
            crate::resource_root(&app.state::<crate::Hub>().file)?
        } else {
            run.request.cwd.clone()
        };
        run.authorize_host_operation("安装网络技能到 Lumo 共享目录", json!({"tool":name,"source":source,"skill":skill,"commit":revision,"scope":scope,"directory":crate::data_home::resource_path(Path::new(&root), "skills")})).await?;
        let files = remote.download(&inspected).await?;
        let count = files.len();
        if *run.cancel.borrow() || *run.done.borrow() {
            return Err("任务已结束，未安装技能".into());
        }
        let resource = install_package(&root, files, skill)?;
        let _ = app.emit_to("main", "resources-changed", json!({"root":root}));
        Ok(
            json!({"installed":true,"scope":scope,"source":source,"commit":inspected["commit"],"packagePath":Path::new(&resource.path).parent(),"fileCount":count,"resource":resource,"next":"技能已安装；读取 resource.path 的 SKILL.md 和所需依赖后继续任务，后续资源扫描也会发现该包"}),
        )
    };
    if *cancelled.borrow() || *done.borrow() {
        return Err("任务已结束".into());
    }
    tokio::select! { result = operation => result, _ = cancelled.wait_for(|v| *v) => Err("已停止网络技能操作".into()), _ = done.wait_for(|v| *v) => Err("任务已结束".into()) }
}

#[cfg(test)]
#[path = "online_tests.rs"]
mod tests;
