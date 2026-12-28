use crate::{
    data_paths, file_access, file_preview, projects, remote_tasks::str_arg, transcript_payload,
};
use pulldown_cmark::{Event, Parser, Tag};
use serde_json::{json, Value};
use std::path::{Component, Path, PathBuf};

fn link_path(href: &str) -> Option<String> {
    let path = if href
        .get(..5)
        .is_some_and(|value| value.eq_ignore_ascii_case("file:"))
    {
        let url = reqwest::Url::parse(href).ok()?;
        if url.has_host() {
            return None;
        }
        url.path().to_owned()
    } else {
        if href.starts_with('#') || href.starts_with("//") || href.starts_with("\\\\") {
            return None;
        }
        href.to_owned()
    };
    let path = percent_encoding::percent_decode_str(&path)
        .decode_utf8()
        .ok()?;
    #[cfg(windows)]
    let path = if path.as_bytes().get(2) == Some(&b':') {
        path.strip_prefix('/').unwrap_or(&path)
    } else {
        &path
    };
    let path = path.replace('\\', "/");
    let drive = cfg!(windows) && path.as_bytes().get(1..3) == Some(b":/");
    if path.trim().is_empty()
        || path.chars().any(char::is_control)
        || path.starts_with("//")
        || path
            .split('/')
            .any(|component| component == ".." || component.eq_ignore_ascii_case(".git"))
        || path[usize::from(drive) * 2..].contains(':')
    {
        return None;
    }
    Some(path)
}

fn links(message: &Value) -> Vec<String> {
    if message["role"] != "assistant" {
        return vec![];
    }
    message["blocks"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|block| block["type"] == "text")
        .filter_map(|block| block["text"].as_str())
        .flat_map(Parser::new)
        .filter_map(|event| match event {
            Event::Start(Tag::Link { dest_url, .. }) => link_path(&dest_url),
            _ => None,
        })
        .take(200)
        .collect()
}

pub(super) fn cards(message: &Value) -> Vec<Value> {
    let mut seen = std::collections::BTreeSet::new();
    links(message)
        .into_iter()
        .filter_map(|path| {
            let name = Path::new(&path).file_name()?.to_str()?;
            let extension = name.rsplit_once('.')?.1.to_ascii_uppercase();
            if !matches!(
                extension.as_str(),
                "MD" | "MDX"
                    | "MARKDOWN"
                    | "PDF"
                    | "PPT"
                    | "PPTX"
                    | "DOC"
                    | "DOCX"
                    | "XLS"
                    | "XLSX"
                    | "CSV"
                    | "ODS"
                    | "ODT"
                    | "ODP"
                    | "HTML"
                    | "HTM"
                    | "SVG"
                    | "PNG"
                    | "JPG"
                    | "JPEG"
                    | "WEBP"
                    | "GIF"
                    | "AVIF"
                    | "FIG"
                    | "SKETCH"
                    | "DESIGN"
                    | "MP4"
                    | "WEBM"
                    | "MOV"
                    | "MP3"
                    | "WAV"
                    | "M4A"
                    | "ZIP"
            ) || !seen.insert(path.clone())
            {
                return None;
            }
            Some(json!({"path":path,"name":name,"extension":extension}))
        })
        .take(30)
        .collect()
}

pub(super) fn roots(
    file: &Path,
    snapshot: &Value,
    session: &Value,
    cwd: &str,
) -> Result<Vec<PathBuf>, String> {
    let mut roots = vec![PathBuf::from(cwd)];
    if let Ok(project) = crate::remote_tasks::composer::workspace(
        snapshot,
        session["workspaceId"].as_str().unwrap_or(""),
    ) {
        if project["roots"].is_array() {
            let base = file.parent().ok_or("项目数据目录不可用")?;
            roots.push(projects::managed_home(base, str_arg(project, "id")?)?);
        }
        if let Some(legacy) = project["legacyPath"]
            .as_str()
            .map(PathBuf::from)
            .filter(|path| path.is_absolute() && path.is_dir())
        {
            roots.push(legacy);
        }
    }
    Ok(roots)
}

fn same_path(root: &str, left: &str, right: &str) -> bool {
    fn absolute(root: &str, path: &str) -> PathBuf {
        Path::new(root).join(path)
    }
    let left = absolute(root, left);
    let right = absolute(root, right);
    if cfg!(windows) {
        left.to_string_lossy()
            .eq_ignore_ascii_case(&right.to_string_lossy())
    } else {
        left == right
    }
}

fn message_links(
    file: &Path,
    session: &Value,
    id: &str,
) -> Result<(Option<String>, Vec<String>), String> {
    let mut message = session["messages"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|message| message["id"] == id && message["role"] == "assistant")
        .cloned()
        .ok_or("此消息不属于当前会话")?;
    transcript_payload::expand_message(file.parent().ok_or("会话目录不可用")?, &mut message)?;
    Ok((
        message["runId"].as_str().map(str::to_owned),
        links(&message),
    ))
}

pub(super) fn linked(
    file: &Path,
    session: &Value,
    roots: &[PathBuf],
    cwd: &str,
    id: &str,
    input: &str,
) -> Result<PathBuf, String> {
    let input = link_path(input).ok_or("产物路径无效")?;
    let (run, links) = message_links(file, session, id)?;
    let sid = str_arg(session, "id")?;
    data_paths::valid_id(sid)?;
    if let Some(run) = &run {
        data_paths::valid_id(run)?;
        for root in roots {
            let folder = if root.file_name().is_some_and(|name| name == sid)
                && root
                    .parent()
                    .and_then(Path::file_name)
                    .is_some_and(|name| name == "chats")
            {
                root.join("artifacts").join(run)
            } else {
                root.join(".lumo")
                    .join("sessions")
                    .join(sid)
                    .join("artifacts")
                    .join(run)
            };
            let candidate = Path::new(cwd).join(&input);
            if candidate.starts_with(&folder) {
                return file_access::linked_artifact_path(cwd, &input);
            }
        }
    }
    let path = links
        .iter()
        .find(|link| same_path(cwd, link, &input))
        .ok_or("此文件不属于当前消息产物")?;
    let path = file_access::linked_artifact_path(cwd, path)?;
    let profile = dunce::canonicalize(file.parent().ok_or("应用目录不可用")?)
        .map_err(|error| error.to_string())?;
    if path.starts_with(profile)
        && !roots
            .iter()
            .filter_map(|root| dunce::canonicalize(root).ok())
            .any(|root| path.starts_with(root))
    {
        return Err("不能通过产物链接读取 Server 数据".into());
    }
    Ok(path)
}

pub(super) fn list(
    file: &Path,
    session: &Value,
    roots: &[PathBuf],
    cwd: &str,
    args: &Value,
) -> Result<Vec<Value>, String> {
    let run = args["runId"].as_str();
    if run.is_some_and(|id| {
        !session["messages"]
            .as_array()
            .into_iter()
            .flatten()
            .any(|message| message["runId"] == id)
    }) {
        return Err("此执行不属于当前会话".into());
    }
    let sid = str_arg(session, "id")?;
    let paths = args["paths"]
        .as_array()
        .filter(|paths| paths.len() <= 200)
        .ok_or("产物请求无效")?
        .iter()
        .map(|path| path.as_str().map(str::to_owned).ok_or("产物路径无效"))
        .collect::<Result<Vec<_>, _>>()?;
    let mut entries = Vec::new();
    for root in roots {
        let home = root.to_str().ok_or("产物路径编码无效")?;
        let requested = if home == cwd { paths.as_slice() } else { &[] };
        for mut entry in data_paths::list_artifacts(home, sid, run, requested)? {
            let Some(path) = entry["path"].as_str() else {
                continue;
            };
            if super::files::workspace_file(home, path).is_err() {
                continue;
            }
            if home != cwd {
                entry["path"] = json!(root.join(path));
            }
            if !entries
                .iter()
                .any(|existing: &Value| existing["path"] == entry["path"])
            {
                entries.push(entry);
            }
        }
    }
    if let Some(id) = args["artifactMessageId"].as_str() {
        let (message_run, _) = message_links(file, session, id)?;
        if message_run.as_deref() != run {
            return Err("此消息不属于当前执行".into());
        }
        for path in paths {
            if entries.iter().any(|entry| {
                entry["path"]
                    .as_str()
                    .is_some_and(|existing| same_path(cwd, existing, &path))
            }) {
                continue;
            }
            let Ok(resolved) = linked(file, session, roots, cwd, id, &path) else {
                continue;
            };
            let Ok(metadata) = resolved.metadata() else {
                continue;
            };
            let modified = metadata
                .modified()
                .ok()
                .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|time| time.as_millis() as u64);
            entries.push(json!({"path":path,"size":metadata.len(),"modified":modified}));
        }
    }
    Ok(entries)
}

pub(super) fn inside_git(path: &Path) -> bool {
    path.components()
        .any(|part| matches!(part, Component::Normal(name) if name.eq_ignore_ascii_case(".git")))
}

pub(super) fn page(path: &Path, position: u64, format: &str) -> Result<Value, String> {
    match format {
        "metadata" => Ok(json!({"bytes":file_preview::binary_page(path, 0, 1)?["bytes"]})),
        "text" => file_preview::file_page(path, position, true),
        "binary" => file_preview::file_page(path, position, false),
        _ => Err("文件读取格式无效".into()),
    }
}
