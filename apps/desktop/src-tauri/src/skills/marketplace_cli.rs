use super::{
    cli::{install_target_args, project_directory, target, url_parts, utf8_path},
    online::{package_path, source_name, Remote},
    repository::{join, Repository},
};
use crate::{
    cli::{self, Output},
    storage,
};
use clap::{Arg, ArgAction, ArgMatches, Command};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
};

const MARKETPLACE_MANIFESTS: &[&str] = &[
    ".agents/plugins/marketplace.json",
    ".claude-plugin/marketplace.json",
    ".codex-plugin/marketplace.json",
];

pub(crate) fn command(group: Command) -> Command {
    group
        .about("Install skills distributed through Codex or Claude Code plugin marketplaces")
        .visible_alias("plugins")
        .subcommand_required(true)
        .subcommand(
            Command::new("marketplace")
                .about("Register skill marketplaces")
                .subcommand_required(true)
                .subcommand(install_target_args(
                    Command::new("add")
                        .about("Register a local or GitHub marketplace")
                        .arg(Arg::new("source").required(true))
                        .arg(Arg::new("ref").long("ref").value_name("REF"))
                        .arg(
                            Arg::new("sparse")
                                .long("sparse")
                                .value_name("DIRECTORY")
                                .action(ArgAction::Append)
                                .help("Accept Codex sparse checkout paths for GitHub sources"),
                        ),
                    "user",
                )),
        )
        .subcommand(install_target_args(
            Command::new("install")
                .about("Install the skills provided by a marketplace plugin")
                .visible_aliases(["add", "i"])
                .arg(
                    Arg::new("plugin")
                        .value_name("PLUGIN[@MARKETPLACE]")
                        .required(true),
                )
                .arg(
                    Arg::new("marketplace")
                        .short('m')
                        .long("marketplace")
                        .value_name("MARKETPLACE"),
                ),
            "user",
        ))
}

pub(crate) fn run(args: &ArgMatches) -> Result<Output, String> {
    let home = crate::user_home::directory()?;
    cli::block_on(async {
        match args.subcommand() {
            Some(("marketplace", args)) => {
                let args = args.subcommand_matches("add").unwrap();
                let cwd = project_directory(args)?;
                let (_, registry_root) = target(args, &cwd)?;
                add(args, &cwd, &registry_root).await
            }
            Some(("install", args)) => install(args, &home).await,
            _ => unreachable!("clap requires a registered plugin command"),
        }
    })
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum Origin {
    Local {
        directory: PathBuf,
    },
    GitHub {
        repository: String,
        revision: String,
    },
}

impl Origin {
    fn parse(cwd: &Path, input: &str, revision: Option<&str>) -> Result<Self, String> {
        let local = cwd.join(input);
        if local.is_dir() || local.is_file() {
            if revision.is_some() {
                return Err("本地市场不使用 --ref".into());
            }
            let mut directory = dunce::canonicalize(local).map_err(|error| error.to_string())?;
            if directory.is_file() {
                let manifest = MARKETPLACE_MANIFESTS
                    .iter()
                    .find(|path| directory.ends_with(path))
                    .ok_or("请选择市场目录或其 marketplace.json")?;
                for _ in Path::new(manifest).components() {
                    directory.pop();
                }
            }
            return Ok(Self::Local { directory });
        }
        let (repository, inline_ref) = if input.contains("://") {
            let (url, parts) = url_parts(input)?;
            match (url.host_str(), parts.as_slice()) {
                (Some("github.com"), [owner, repo]) => {
                    (format!("{owner}/{repo}"), url.fragment().map(str::to_owned))
                }
                (Some("github.com"), [owner, repo, kind, branch]) if kind == "tree" => {
                    (format!("{owner}/{repo}"), Some(branch.clone()))
                }
                _ => return Err("市场来源需要本地目录、GitHub owner/repo 或仓库 URL".into()),
            }
        } else {
            let (repo, branch) = input.split_once('@').unwrap_or((input, ""));
            (
                repo.to_owned(),
                (!branch.is_empty()).then(|| branch.to_owned()),
            )
        };
        let repository = source_name(repository.trim_end_matches(".git"))?.to_owned();
        Ok(Self::GitHub {
            repository,
            revision: revision
                .map(str::to_owned)
                .or(inline_ref)
                .unwrap_or_else(|| "HEAD".into()),
        })
    }

    async fn snapshot<'a>(&self, remote: &'a Remote) -> Result<Repository<'a>, String> {
        match self {
            Self::Local { directory } => Ok(Repository::Local(directory.clone())),
            Self::GitHub {
                repository,
                revision,
            } => Ok(Repository::GitHub(
                remote,
                remote.snapshot(repository, revision).await?,
            )),
        }
    }
}

fn relative(path: &str) -> Result<&str, String> {
    if path.is_empty() || path.starts_with('/') {
        return Err("插件路径需要相对市场目录".into());
    }
    let path = path
        .strip_prefix("./")
        .unwrap_or(path)
        .trim_end_matches('/');
    if matches!(path, "" | ".") {
        Ok("")
    } else {
        package_path(path)
    }
}

#[derive(Deserialize)]
struct Manifest {
    name: String,
    plugins: Vec<Plugin>,
}

#[derive(Deserialize)]
struct Plugin {
    name: String,
    source: Value,
    #[serde(default)]
    skills: Option<Value>,
}

async fn marketplace(repository: &Repository<'_>) -> Result<Manifest, String> {
    let paths: Vec<_> = MARKETPLACE_MANIFESTS
        .iter()
        .map(|path| (*path).to_owned())
        .collect();
    let bytes = repository
        .read_first(&paths)
        .await?
        .ok_or("来源没有 Codex 或 Claude Code marketplace.json")?;
    let manifest: Manifest = serde_json::from_slice(&bytes)
        .map_err(|error| format!("无法读取 marketplace.json：{error}"))?;
    super::safe_name(&manifest.name)?;
    Ok(manifest)
}

const REGISTRY: &str = ".lumo/skill-marketplaces";

fn registered_origin(root: &Path, name: &str) -> Result<Option<Origin>, String> {
    let root = utf8_path(root)?;
    let path = format!("{REGISTRY}/{name}.json");
    if !Path::new(root).join(&path).is_file() {
        return Ok(None);
    }
    let data = storage::read_text(&storage::within(root, &path)?)?;
    serde_json::from_str(&data)
        .map(Some)
        .map_err(|error| format!("无法读取已登记的技能市场：{error}"))
}

async fn add(args: &ArgMatches, cwd: &Path, registry_root: &Path) -> Result<Output, String> {
    let input = args.get_one::<String>("source").unwrap();
    if let Some(paths) = args.get_many::<String>("sparse") {
        for path in paths {
            relative(path)?;
        }
    }
    let origin = Origin::parse(
        cwd,
        input,
        args.get_one::<String>("ref").map(String::as_str),
    )?;
    let remote = Remote::new()?;
    let repository = origin.snapshot(&remote).await?;
    let manifest = marketplace(&repository).await?;
    let root = utf8_path(registry_root)?;
    fs::create_dir_all(storage::within(root, ".lumo")?).map_err(|error| error.to_string())?;
    fs::create_dir_all(storage::within(root, REGISTRY)?).map_err(|error| error.to_string())?;
    let path = storage::within(root, &format!("{REGISTRY}/{}.json", manifest.name))?;
    storage::save(&path, &json!(origin))?;
    Ok(Output {
        data: json!({"name": manifest.name, "registryPath":path}),
        text: format!("已添加技能市场 {}", manifest.name),
    })
}

fn skill_entries(value: &Value) -> Result<Vec<&str>, String> {
    match value {
        Value::String(path) => Ok(vec![path]),
        Value::Array(paths) => paths
            .iter()
            .map(|path| {
                path.as_str()
                    .ok_or_else(|| "技能声明需要目录路径".to_owned())
            })
            .collect(),
        _ => Err("技能声明需要目录路径".into()),
    }
}

async fn install(args: &ArgMatches, home: &Path) -> Result<Output, String> {
    let selector = args.get_one::<String>("plugin").unwrap();
    let explicit_market = args.get_one::<String>("marketplace").map(String::as_str);
    let (name, market) = match (selector.split_once('@'), explicit_market) {
        (Some(selection), None) => selection,
        (None, Some(market)) => (selector.as_str(), market),
        _ => return Err("请使用 插件@市场 或 插件 --marketplace 市场".into()),
    };
    super::safe_name(name)?;
    let cwd = project_directory(args)?;
    let (scope, root) = target(args, &cwd)?;
    let root = utf8_path(&root)?;
    let remote = Remote::new()?;
    let origin = if market.contains('/') || market.contains('\\') || market.starts_with('.') {
        Origin::parse(&cwd, market, None)?
    } else {
        super::safe_name(market)?;
        match registered_origin(&cwd, market)?.or(registered_origin(home, market)?) {
            Some(origin) => origin,
            None => {
                let source = match market {
                    "claude-plugins-official" => "anthropics/claude-plugins-official",
                    "openai-curated" => "openai/plugins",
                    _ => {
                        return Err(format!(
                            "技能市场 {market} 未注册，请先运行 lumo plugin marketplace add"
                        ))
                    }
                };
                Origin::parse(&cwd, source, Some("HEAD"))?
            }
        }
    };
    let repository = origin.snapshot(&remote).await?;
    let manifest = marketplace(&repository).await?;
    let plugin = manifest
        .plugins
        .into_iter()
        .find(|entry| entry.name == name)
        .ok_or_else(|| format!("市场 {} 中没有插件 {name}", manifest.name))?;
    let (external, base) = plugin_source(&plugin.source, &cwd)?;
    let external_repository = match external {
        Some(origin) => Some(origin.snapshot(&remote).await?),
        None => None,
    };
    let repository = external_repository.as_ref().unwrap_or(&repository);
    let skills = plugin_skills(repository, &base, plugin.skills.as_ref()).await?;
    if skills.is_empty() {
        return Err(format!("插件 {name} 未提供可安装的 Skill"));
    }
    let resources = repository.install_paths(root, skills).await?;
    Ok(Output {
        text: resources
            .iter()
            .map(|resource| format!("已安装 {}\n{}", resource.name, resource.path))
            .collect::<Vec<_>>()
            .join("\n"),
        data: json!({"installed":true,"plugin":name,"marketplace":manifest.name,"scope":scope,"resources":resources}),
    })
}

fn plugin_source(source: &Value, cwd: &Path) -> Result<(Option<Origin>, String), String> {
    if let Some(path) = source.as_str() {
        return Ok((None, relative(path)?.to_owned()));
    }
    let (input, path) = match source["source"].as_str() {
        Some("local") => {
            return Ok((
                None,
                relative(source["path"].as_str().ok_or("本地插件缺少 path")?)?.to_owned(),
            ))
        }
        Some("github") => (source["repo"].as_str(), ""),
        Some("url" | "git") => (source["url"].as_str(), ""),
        Some("git-subdir") => (
            source["url"].as_str(),
            relative(source["path"].as_str().ok_or("插件缺少 path")?)?,
        ),
        _ => return Err("插件来源需要市场内目录或 GitHub 仓库".into()),
    };
    let input = input.ok_or("插件清单缺少仓库地址")?;
    let revision = source["sha"].as_str().or_else(|| source["ref"].as_str());
    let origin = Origin::parse(cwd, input, revision)?;
    if !matches!(origin, Origin::GitHub { .. }) {
        return Err("外部插件来源需要 GitHub 仓库".into());
    }
    Ok((Some(origin), path.to_owned()))
}

async fn plugin_skills(
    repository: &Repository<'_>,
    base: &str,
    declared: Option<&Value>,
) -> Result<Vec<String>, String> {
    let manifest = if declared.is_none() {
        let paths = [
            join(base, ".codex-plugin/plugin.json"),
            join(base, ".claude-plugin/plugin.json"),
        ];
        repository
            .read_first(&paths)
            .await?
            .map(|bytes| {
                serde_json::from_slice::<Value>(&bytes)
                    .map_err(|error| format!("无法读取 plugin.json：{error}"))
            })
            .transpose()?
    } else {
        None
    };
    let declared = declared.or_else(|| manifest.as_ref().and_then(|value| value.get("skills")));
    let mut skills = Vec::new();
    if let Some(declared) = declared {
        for path in skill_entries(declared)? {
            let path = relative(path)?;
            let path = path
                .strip_suffix("/SKILL.md")
                .unwrap_or(if path == "SKILL.md" { "" } else { path });
            let found = repository.skill_paths(&join(base, path))?;
            if found.is_empty() {
                return Err(format!("插件声明的目录 {path} 中没有 SKILL.md"));
            }
            skills.extend(found);
        }
    } else {
        skills = repository.skill_paths(&join(base, "skills"))?;
        if skills.is_empty()
            && repository
                .read_first(&[join(base, "SKILL.md")])
                .await?
                .is_some()
        {
            skills.push(base.to_owned());
        }
    }
    skills.sort_unstable();
    skills.dedup();
    Ok(skills)
}
