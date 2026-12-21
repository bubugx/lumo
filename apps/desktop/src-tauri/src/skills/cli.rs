use super::online::{package_path, source_name, Remote};
use super::repository::Repository;
use crate::cli::{self, Output};
use clap::{
    builder::PossibleValuesParser, value_parser, Arg, ArgAction, ArgGroup, ArgMatches, Command,
};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

const SOURCES: &str = "\
Sources:
  OpenAI curated skill name
  GitHub owner/repo, owner/repo@skill, directory URL, or SKILL.md URL
  skills.sh skill URL
  Local skill directory, Markdown file, .skill package or ZIP (install only)";

pub(crate) fn command(group: Command) -> Command {
    let install = install_target_args(
        source_args(
            Command::new("install")
                .about("Install skill packages into Lumo's shared library")
                .visible_aliases(["add", "a"]),
        ),
        "project",
    )
    .mut_arg("scope", |arg| arg.short('S'))
    .mut_arg("skill", |arg| {
        arg.short('s').num_args(1..).action(ArgAction::Append)
    })
    .mut_arg("path", |arg| arg.num_args(1..).action(ArgAction::Append))
    .arg(
        Arg::new("agent")
            .short('a')
            .long("agent")
            .num_args(1..)
            .action(ArgAction::Append)
            .value_parser(PossibleValuesParser::new([
                "lumo",
                "codex",
                "claude-code",
                "*",
            ]))
            .help("Install into the directory shared by Lumo agents"),
    )
    .arg(
        Arg::new("yes")
            .short('y')
            .long("yes")
            .action(ArgAction::SetTrue)
            .help("Accept non-interactive skills.sh syntax"),
    )
    .arg(
        Arg::new("all")
            .long("all")
            .action(ArgAction::SetTrue)
            .conflicts_with_all(["skill", "path"])
            .help("Select all skills in a repository"),
    )
    .arg(
        Arg::new("list")
            .short('l')
            .long("list")
            .action(ArgAction::SetTrue)
            .help("List matching repository skills"),
    );
    group
        .about("Search, inspect and install shared skills")
        .visible_alias("skills")
        .arg_required_else_help(true)
        .subcommand_required(true)
        .subcommand(
            Command::new("search")
                .about("Search for skills on skills.sh")
                .arg(Arg::new("query").required(true).help("Search keyword")),
        )
        .subcommand(source_args(
            Command::new("inspect").about("Read a remote skill and resolve its commit"),
        ))
        .subcommand(install)
}

pub(super) fn install_target_args(command: Command, default_scope: &'static str) -> Command {
    command
        .arg(
            Arg::new("cwd")
                .long("cwd")
                .value_name("DIRECTORY")
                .value_parser(value_parser!(PathBuf))
                .help("Project directory and base for local paths (default: current directory)"),
        )
        .arg(
            Arg::new("global")
                .short('g')
                .long("global")
                .action(ArgAction::SetTrue)
                .conflicts_with("scope")
                .help("Use ~/.lumo"),
        )
        .arg(
            Arg::new("scope")
                .short('s')
                .long("scope")
                .default_value(default_scope)
                .value_parser(PossibleValuesParser::new([
                    "project", "global", "user", "local",
                ]))
                .help("Use .lumo in the project (project/local) or home directory (user/global)"),
        )
}

fn source_args(command: Command) -> Command {
    command
        .after_help(SOURCES)
        .arg(Arg::new("source").value_name("SOURCE").help("Skill source"))
        .arg(
            Arg::new("repo")
                .long("repo")
                .value_name("OWNER/REPO")
                .help("GitHub repository"),
        )
        .arg(
            Arg::new("url")
                .long("url")
                .value_name("URL")
                .help("GitHub or skills.sh URL"),
        )
        .group(
            ArgGroup::new("skill-source")
                .args(["source", "repo", "url"])
                .required(true),
        )
        .arg(
            Arg::new("skill")
                .long("skill")
                .value_name("NAME")
                .help("Select a skill by name in the repository"),
        )
        .arg(
            Arg::new("path")
                .long("path")
                .value_name("DIRECTORY")
                .help("Select a directory in the repository (use . for the root)"),
        )
        .arg(
            Arg::new("ref")
                .long("ref")
                .value_name("REF")
                .help("GitHub branch, tag, or commit (default: repository HEAD)"),
        )
}

#[derive(Default)]
struct Options {
    skill: Option<String>,
    path: Option<String>,
    revision: Option<String>,
}

impl Options {
    fn from_args(args: &ArgMatches) -> Self {
        Self {
            skill: args.get_one::<String>("skill").cloned(),
            path: args.get_one::<String>("path").cloned(),
            revision: args.get_one::<String>("ref").cloned(),
        }
    }
}

fn source(args: &ArgMatches) -> Result<(&str, bool), String> {
    if let Some(repo) = args.get_one::<String>("repo") {
        source_name(repo.trim_end_matches(".git"))?;
        return Ok((repo, true));
    }
    if let Some(url) = args.get_one::<String>("url") {
        url_parts(url)?;
        return Ok((url, true));
    }
    Ok((
        args.get_one::<String>("source")
            .expect("a source is required"),
        false,
    ))
}

struct GitHubSkill {
    repository: String,
    skill: String,
    path: Option<String>,
    revision: String,
}

impl GitHubSkill {
    fn parse(input: &str, options: &Options) -> Result<Self, String> {
        let mut path = None;
        let mut revision = None;
        let mut skill = None;
        let repository = if input.contains("://") {
            let (url, parts) = url_parts(input)?;
            let [owner, repo, rest @ ..] = parts.as_slice() else {
                return Err("技能链接缺少仓库".into());
            };
            match (url.host_str(), rest) {
                (Some("github.com"), []) => {}
                (Some("github.com"), [kind, git_ref, package @ ..])
                    if kind == "tree" || kind == "blob" =>
                {
                    let package = if kind == "blob" {
                        package
                            .split_last()
                            .filter(|(name, _)| *name == "SKILL.md")
                            .map(|(_, parent)| parent)
                            .ok_or("GitHub 文件链接必须指向 SKILL.md")?
                    } else {
                        package
                    };
                    revision = Some(git_ref.clone());
                    path = Some(package.join("/"));
                }
                (Some("skills.sh"), [name]) => skill = Some(name.clone()),
                _ => {
                    return Err(
                        "请输入 GitHub 仓库、技能目录、SKILL.md 或 skills.sh 技能链接".into(),
                    )
                }
            }
            format!("{owner}/{}", repo.trim_end_matches(".git"))
        } else if input.contains('/') {
            let (repo, selected) = input.split_once('@').unwrap_or((input, ""));
            if input.contains('@') {
                skill = Some(super::safe_name(selected)?.to_owned());
            }
            repo.trim_end_matches(".git").to_owned()
        } else {
            let name = super::safe_name(input)?;
            if options.path.is_some() || options.skill.is_some() {
                return Err("使用 --path 或 --skill 时请指定 GitHub 仓库".into());
            }
            path = Some(format!("skills/.curated/{name}"));
            "openai/skills".into()
        };
        source_name(&repository)?;
        if let Some(explicit) = &options.path {
            path = Some(if explicit == "." {
                String::new()
            } else {
                explicit.clone()
            });
        }
        if let Some(path) = path.as_deref().filter(|path| !path.is_empty()) {
            package_path(path)?;
        }
        let skill = options.skill.clone().or(skill).unwrap_or_else(|| {
            path.as_deref()
                .filter(|path| !path.is_empty())
                .unwrap_or(&repository)
                .rsplit('/')
                .next()
                .unwrap_or_default()
                .to_owned()
        });
        super::safe_name(&skill)?;
        Ok(Self {
            repository,
            skill,
            path,
            revision: options
                .revision
                .clone()
                .or(revision)
                .unwrap_or_else(|| "HEAD".into()),
        })
    }

    async fn inspect(&self, remote: &Remote) -> Result<Value, String> {
        remote
            .inspect(
                &self.repository,
                &self.skill,
                self.path.as_deref(),
                &self.revision,
            )
            .await
    }
}

pub(super) fn url_parts(input: &str) -> Result<(reqwest::Url, Vec<String>), String> {
    let url = reqwest::Url::parse(input).map_err(|_| "技能链接无效")?;
    if url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
    {
        return Err("技能链接必须使用 GitHub 或 skills.sh 的 HTTPS 地址".into());
    }
    let parts = url
        .path()
        .trim_matches('/')
        .split('/')
        .map(|part| {
            percent_encoding::percent_decode_str(part)
                .decode_utf8()
                .map(|decoded| decoded.into_owned())
                .map_err(|_| "技能链接包含无效的路径编码".to_owned())
        })
        .collect::<Result<Vec<_>, _>>()?;
    Ok((url, parts))
}

fn local_source(cwd: &Path, source: &str) -> Result<Option<PathBuf>, String> {
    if source.contains("://") {
        return Ok(None);
    }
    let path = cwd.join(source);
    if path.exists() {
        return Ok(Some(
            if path.is_file() && path.file_name().is_some_and(|name| name == "SKILL.md") {
                path.parent().unwrap().to_path_buf()
            } else {
                path
            },
        ));
    }
    if Path::new(source).is_absolute()
        || source.starts_with('.')
        || source.contains('\\')
        || ["zip", "skill", "md"].iter().any(|extension| {
            path.extension()
                .is_some_and(|value| value.eq_ignore_ascii_case(extension))
        })
    {
        return Err(format!("找不到本地技能包 {}", path.display()));
    }
    Ok(None)
}

pub(super) fn utf8_path(path: &Path) -> Result<&str, String> {
    path.to_str()
        .ok_or_else(|| "技能目录路径需要有效的 UTF-8 字符".into())
}

pub(crate) fn run(args: &ArgMatches) -> Result<Output, String> {
    cli::block_on(async {
        match args.subcommand() {
            Some(("search", args)) => search(args).await,
            Some(("inspect", args)) => inspect(args).await,
            Some(("install", args)) => install(args).await,
            _ => unreachable!("clap requires a registered skill command"),
        }
    })
}

async fn search(args: &ArgMatches) -> Result<Output, String> {
    let query = args
        .get_one::<String>("query")
        .expect("a query is required");
    let data = Remote::new()?.search(query, 10).await?;
    let text = search_results(&data);
    Ok(Output { data, text })
}

async fn inspect(args: &ArgMatches) -> Result<Output, String> {
    let (input, _) = source(args)?;
    let skill = GitHubSkill::parse(input, &Options::from_args(args))?;
    let data = skill.inspect(&Remote::new()?).await?;
    let text = format!(
        "{}\nCommit {}\n\n{}",
        data["url"].as_str().unwrap_or_default(),
        data["commit"].as_str().unwrap_or_default(),
        data["content"].as_str().unwrap_or_default()
    );
    Ok(Output { data, text })
}

pub(super) fn project_directory(args: &ArgMatches) -> Result<PathBuf, String> {
    let cwd = dunce::canonicalize(
        args.get_one::<PathBuf>("cwd")
            .map(PathBuf::as_path)
            .unwrap_or(Path::new(".")),
    )
    .map_err(|error| format!("无法打开项目目录：{error}"))?;
    if !cwd.is_dir() {
        return Err(format!("项目路径不是目录 {}", cwd.display()));
    }
    Ok(cwd)
}

pub(super) fn target(args: &ArgMatches, cwd: &Path) -> Result<(&'static str, PathBuf), String> {
    let scope = args.get_one::<String>("scope").map(String::as_str);
    if args.get_flag("global") || matches!(scope, Some("user" | "global")) {
        Ok(("global", crate::user_home::directory()?))
    } else {
        Ok(("project", cwd.to_path_buf()))
    }
}

async fn install(args: &ArgMatches) -> Result<Output, String> {
    let (input, github) = source(args)?;
    let skills = args
        .get_many::<String>("skill")
        .into_iter()
        .flatten()
        .map(String::as_str)
        .collect::<Vec<_>>();
    let paths = args
        .get_many::<String>("path")
        .into_iter()
        .flatten()
        .map(String::as_str)
        .collect::<Vec<_>>();
    let options = Options {
        skill: skills.first().map(|value| (*value).to_owned()),
        path: paths.first().map(|value| (*value).to_owned()),
        revision: args.get_one::<String>("ref").cloned(),
    };
    let cwd = project_directory(args)?;
    let (scope, root) = target(args, &cwd)?;
    let root = utf8_path(&root)?;
    let local = if github {
        None
    } else {
        local_source(&cwd, input)?
    };
    let list = args.get_flag("list");
    let (resource, mut result) = if let Some(path) = local {
        if options.revision.is_some() {
            return Err("本地安装不使用 --ref".into());
        }
        if path.is_dir()
            && (list || !skills.is_empty() || !paths.is_empty() || !path.join("SKILL.md").is_file())
        {
            let repository = Repository::Local(path);
            return install_selected(&repository, root, scope, "", &skills, &paths, list).await;
        }
        if list || !skills.is_empty() || !paths.is_empty() {
            return Err("列出或选择多项技能时请提供目录或仓库".into());
        }
        (super::import(root, &path)?, json!({}))
    } else {
        let mut options = options;
        // With a separate selector, skills.sh uses owner/repo@ref.
        let input =
            if options.skill.is_some() && options.revision.is_none() && !input.contains("://") {
                if let Some((repo, revision)) =
                    input.split_once('@').filter(|(repo, _)| repo.contains('/'))
                {
                    options.revision = Some(revision.to_owned());
                    repo
                } else {
                    input
                }
            } else {
                input
            };
        let multiple_names =
            skills.len() > 1 || skills.iter().any(|skill| skill.contains(['*', '?', '[']));
        if multiple_names {
            options.skill = None;
        }
        let source = GitHubSkill::parse(input, &options)?;
        let remote = Remote::new()?;
        let unselected_repo = if input.contains("://") {
            let (url, parts) = url_parts(input)?;
            url.host_str() == Some("github.com") && parts.len() == 2
        } else {
            input.contains('/') && !input.contains('@')
        };
        if list
            || args.get_flag("all")
            || paths.len() > 1
            || multiple_names
            || unselected_repo && skills.is_empty() && paths.is_empty()
        {
            let snapshot = remote
                .snapshot(&source.repository, &source.revision)
                .await?;
            let repository = Repository::GitHub(&remote, snapshot);
            return install_selected(
                &repository,
                root,
                scope,
                source.path.as_deref().unwrap_or_default(),
                &skills,
                &paths,
                list,
            )
            .await;
        }
        let inspected = source.inspect(&remote).await?;
        let files = remote.download(&inspected).await?;
        let count = files.len();
        let resource = super::install_package(root, files, &source.skill)?;
        (
            resource,
            json!({
                "source": source.repository,
                "commit": inspected["commit"],
                "fileCount": count,
            }),
        )
    };
    let package = Path::new(&resource.path).parent().unwrap();
    let text = format!("已安装 {}\n{}", resource.name, package.display());
    result["installed"] = json!(true);
    result["scope"] = json!(scope);
    result["packagePath"] = json!(package);
    result["resource"] = json!(resource);
    Ok(Output { data: result, text })
}

async fn install_selected(
    repository: &Repository<'_>,
    root: &str,
    scope: &str,
    base: &str,
    names: &[&str],
    paths: &[&str],
    list: bool,
) -> Result<Output, String> {
    let mut selection = if paths.is_empty() {
        repository.skill_paths(base)?
    } else {
        paths
            .iter()
            .map(|path| {
                if *path == "." {
                    Ok(String::new())
                } else {
                    package_path(path).map(str::to_owned)
                }
            })
            .collect::<Result<Vec<_>, _>>()?
    };
    if paths.is_empty() {
        // A directory with its own SKILL.md represents one complete package.
        if selection.iter().any(|path| path == base) && names.is_empty() {
            selection.retain(|path| path == base);
        }
        selection.retain(|path| !path.split('/').any(|part| part.starts_with('.')));
    }
    selection.sort_unstable();
    selection.dedup();
    if selection.len() > super::MAX_FILES {
        return Err("仓库包含超过 1000 个技能，请指定技能目录".into());
    }
    if !names.is_empty() {
        let patterns = names
            .iter()
            .map(|name| glob::Pattern::new(name).map_err(|error| error.to_string()))
            .collect::<Result<Vec<_>, _>>()?;
        let mut matched = vec![false; patterns.len()];
        let mut selected = Vec::new();
        for path in selection {
            let name = repository.skill_name(&path).await?;
            let mut include = false;
            for (pattern, found) in patterns.iter().zip(&mut matched) {
                if pattern.matches(&name)
                    || path
                        .rsplit('/')
                        .next()
                        .is_some_and(|part| pattern.matches(part))
                {
                    *found = true;
                    include = true;
                }
            }
            if include {
                selected.push(path);
            }
        }
        if let Some(index) = matched.iter().position(|found| !found) {
            return Err(format!("找不到技能 {}", names[index]));
        }
        selection = selected;
    }
    if selection.is_empty() {
        return Err("来源没有可安装的 SKILL.md".into());
    }
    if list {
        return Ok(Output {
            text: selection.join("\n"),
            data: json!({"skills":selection}),
        });
    }
    let resources = repository.install_paths(root, selection).await?;
    let text = resources
        .iter()
        .map(|resource| format!("已安装 {}\n{}", resource.name, resource.path))
        .collect::<Vec<_>>()
        .join("\n");
    let mut data = json!({"installed":true,"scope":scope,"resources":resources});
    if let [resource] = resources.as_slice() {
        data["packagePath"] = json!(Path::new(&resource.path).parent());
        data["resource"] = json!(resource);
    }
    Ok(Output { data, text })
}

fn search_results(result: &Value) -> String {
    let mut lines = Vec::new();
    if let Some(warning) = result["warning"].as_str() {
        lines.push(warning.to_owned());
    }
    if let Some(skills) = result["skills"].as_array() {
        lines.extend(skills.iter().filter_map(|skill| {
            Some(format!(
                "{}@{}\t{}",
                skill["source"].as_str()?,
                skill["skill"].as_str()?,
                skill["url"].as_str()?
            ))
        }));
        if skills.is_empty() {
            lines.push("未找到匹配的技能".into());
        }
    }
    lines.join("\n")
}

#[cfg(test)]
mod tests;
