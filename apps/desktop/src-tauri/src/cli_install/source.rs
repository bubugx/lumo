//! Reviewed source recipes share checkout, cancellation and activation with
//! other installers. Vendor code builds its own runtime; no global publication.
mod hermes;
use super::*;
use crate::cli_catalog::{AgentInstaller, Method, SourceRecipe};

pub(super) fn stable_prefix(method: &Method) -> bool {
    method.source_recipe == Some(SourceRecipe::Hermes)
}
fn release_tag(value: &Value) -> Result<&str, String> {
    let tag = value["tag_name"].as_str().ok_or("官方稳定发布缺少标签")?;
    let suffix = tag.strip_prefix('v').ok_or("官方稳定发布标签无效")?;
    if value["draft"] == true
        || value["prerelease"] == true
        || suffix.split('.').count() != 3
        || !suffix
            .split('.')
            .all(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()))
        || tag.len() > 60
    {
        return Err("官方稳定发布标签无效".into());
    }
    Ok(tag)
}
fn revision(output: &[u8], reference: &str) -> Result<String, String> {
    let text = String::from_utf8_lossy(output);
    for wanted in [format!("{reference}^{{}}"), reference.into()] {
        for line in text.lines() {
            let mut parts = line.split_whitespace();
            let (Some(sha), Some(name)) = (parts.next(), parts.next()) else {
                continue;
            };
            if name == wanted
                && parts.next().is_none()
                && sha.len() == 40
                && sha.bytes().all(|b| b.is_ascii_hexdigit())
            {
                return Ok(sha.to_ascii_lowercase());
            }
        }
    }
    Err("无法读取官方源码提交".into())
}
fn git_object(value: &Value) -> Result<(&str, &str), String> {
    let sha = value["sha"].as_str().ok_or("官方 Git 对象缺少摘要")?;
    let kind = value["type"].as_str().ok_or("官方 Git 对象缺少类型")?;
    if sha.len() != 40
        || !sha.bytes().all(|b| b.is_ascii_hexdigit())
        || !["tag", "commit"].contains(&kind)
    {
        return Err("官方 Git 对象无效".into());
    }
    Ok((sha, kind))
}
async fn stable_commit(tag: &str) -> Result<String, String> {
    let base = "https://api.github.com/repos/NousResearch/hermes-agent/git";
    let mut value: Value =
        serde_json::from_slice(&bytes(&format!("{base}/ref/tags/{tag}"), 128 * 1024).await?)
            .map_err(|_| "官方 Git 标签格式无效")?;
    if value["ref"] != format!("refs/tags/{tag}") {
        return Err("官方 Git 标签与稳定发布不一致".into());
    }
    for _ in 0..4 {
        let (sha, kind) = git_object(&value["object"])?;
        if kind == "commit" {
            return Ok(sha.to_ascii_lowercase());
        }
        let sha = sha.to_owned();
        value = serde_json::from_slice(&bytes(&format!("{base}/tags/{sha}"), 128 * 1024).await?)
            .map_err(|_| "官方 Git 标签对象格式无效")?;
        if value["sha"] != sha {
            return Err("官方 Git 标签对象摘要不一致".into());
        }
    }
    Err("官方 Git 标签嵌套过深".into())
}
pub(super) async fn prepare(method: &Method, path: &str, plan: &mut Plan) -> Result<(), String> {
    dependency("git", None, path, plan).await;
    let reference = if stable_prefix(method) {
        if cfg!(windows) {
            dependency("powershell.exe", None, path, plan).await;
            #[cfg(windows)]
            hermes::prerequisites(path, plan).await;
            if !plan.blockers.is_empty() {
                return Ok(());
            }
        } else {
            dependency("bash", None, path, plan).await;
            dependency("curl", None, path, plan).await;
        }
        let metadata: Value = serde_json::from_slice(
            &bytes(
                "https://api.github.com/repos/NousResearch/hermes-agent/releases/latest",
                256 * 1024,
            )
            .await?,
        )
        .map_err(|_| "官方稳定发布元数据格式无效")?;
        let tag = release_tag(&metadata)?;
        plan.packages.insert("sourceTag".into(), tag.into());
        plan.packages
            .insert("sourceRevision".into(), stable_commit(tag).await?);
        format!("refs/tags/{tag}")
    } else {
        dependency("node", method.node.as_deref(), path, plan).await;
        dependency("pnpm", method.pnpm.as_deref(), path, plan).await;
        "HEAD".into()
    };
    if let Some(git) = plan
        .dependencies
        .get("git")
        .filter(|_| !stable_prefix(method))
    {
        let mut command = Command::new(git);
        command.args([
            "ls-remote",
            method.repository.as_deref().ok_or("缺少官方源码仓库")?,
            &reference,
        ]);
        if reference != "HEAD" {
            command.arg(format!("{reference}^{{}}"));
        }
        command
            .env("PATH", path)
            .env("GIT_TERMINAL_PROMPT", "0")
            .current_dir(std::env::temp_dir());
        let output = crate::cli_process::output(&mut command, Duration::from_secs(30))
            .await
            .map_err(|e| format!("读取官方源码版本失败：{e}"))?;
        if !output.status.success() {
            return Err("无法读取官方源码提交".into());
        }
        plan.packages.insert(
            "sourceRevision".into(),
            revision(&output.stdout, &reference)?,
        );
    }
    plan.notice = if stable_prefix(method) {
        "按官方稳定发布的确切源码提交安装 Hermes CLI，使用官方依赖阶段及启动器；账号配置保存在 Lumo 独立目录并跨更新保留，不发布到用户 PATH。首次需下载官方 uv、Python 与依赖，耗时和磁盘占用可能较大。"
    } else {
        "下载指定官方源码提交并按官方流程构建，耗时和磁盘占用可能较大。构建脚本会在本机执行，失败不会替换当前版本。"
    }.into();
    Ok(())
}
fn shell_quote(value: &Path) -> String {
    format!("'{}'", value.to_string_lossy().replace('\'', "'\\''"))
}
fn build_environment(environment: &BTreeMap<String, String>) -> BTreeMap<String, String> {
    // Official Node build scripts also use fetch(), which otherwise ignores
    // HTTPS_PROXY even when Git and pnpm honor it. Opt into Node's native proxy
    // support only when a proxy was explicitly configured, preserving opt-outs.
    if !environment.contains_key("NODE_USE_ENV_PROXY")
        && ["HTTPS_PROXY", "HTTP_PROXY", "https_proxy", "http_proxy"]
            .iter()
            .any(|key| environment.get(*key).is_some_and(|v| !v.is_empty()))
    {
        BTreeMap::from([("NODE_USE_ENV_PROXY".into(), "1".into())])
    } else {
        BTreeMap::new()
    }
}
async fn executable(file: &Path, contents: &str) -> Result<(), String> {
    tokio::fs::write(file, contents)
        .await
        .map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        tokio::fs::set_permissions(file, std::fs::Permissions::from_mode(0o755))
            .await
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}
pub(super) async fn install(
    stage: &Path,
    target: &Path,
    path: &str,
    plan: &Plan,
    method: &Method,
    agent: &AgentInstaller,
    context: &Context,
) -> Result<(), String> {
    let source = stage.join("source");
    tokio::fs::create_dir_all(&source)
        .await
        .map_err(|e| e.to_string())?;
    let git = plan.dependencies.get("git").ok_or("缺少 git")?;
    run(git, &arguments(&["init"]), &source, path, context).await?;
    #[cfg(windows)]
    {
        // Source generations intentionally live below Lumo's private instance
        // directory. Upstream repositories can exceed MAX_PATH there even
        // when the same checkout works at a drive root. Configure only this
        // newly created repository, including Git invoked by vendor builds.
        run(
            git,
            &arguments(&["config", "--local", "core.longpaths", "true"]),
            &source,
            path,
            context,
        )
        .await?;
    }
    let expected = plan.packages.get("sourceRevision").ok_or("缺少源码版本")?;
    let mut reused = false;
    if let Some(previous) = plan
        .previous
        .as_ref()
        .filter(|record| record.managed && record.packages.get("sourceRevision") == Some(expected))
    {
        let prior = target
            .join("releases")
            .join(&previous.generation)
            .join("source");
        if prior.join(".git").is_dir() {
            context.log(
                "复用同提交的本地 Git 对象；重新检出确切提交，不复制旧源码目录中的未提交修改。",
            )?;
            reused = run(
                git,
                &arguments(&["fetch", "--depth=1", &prior.to_string_lossy(), expected]),
                &source,
                path,
                context,
            )
            .await
            .is_ok();
            if context.cancelled() {
                return Err("安装已取消".into());
            }
        }
    }
    let mut fetch = arguments(&[
        "-c",
        "http.lowSpeedLimit=1024",
        "-c",
        "http.lowSpeedTime=45",
        "fetch",
        "--depth=1",
        method.repository.as_deref().ok_or("缺少官方源码仓库")?,
        plan.packages.get("sourceRevision").ok_or("缺少源码版本")?,
    ]);
    if !reused {
        if let Err(error) = run(git, &fetch, &source, path, context).await {
            if context.cancelled() {
                return Err(error);
            }
            context
                .log("官方源码传输未完成，使用 HTTP/1.1 重试同一提交一次；未修改全局 Git 配置。")?;
            fetch.splice(0..0, arguments(&["-c", "http.version=HTTP/1.1"]));
            run(git, &fetch, &source, path, context).await?;
        }
    }
    run(
        git,
        &arguments(&["checkout", "--detach", "FETCH_HEAD"]),
        &source,
        path,
        context,
    )
    .await?;
    tokio::fs::create_dir_all(stage.join("bin"))
        .await
        .map_err(|e| e.to_string())?;
    if stable_prefix(method) {
        return hermes::install(stage, target, path, plan, context).await;
    }
    let environment = build_environment(
        &[
            "NODE_USE_ENV_PROXY",
            "HTTPS_PROXY",
            "HTTP_PROXY",
            "https_proxy",
            "http_proxy",
        ]
        .into_iter()
        .filter_map(|key| std::env::var(key).ok().map(|value| (key.into(), value)))
        .collect(),
    );
    for step in &method.build {
        run_with_environment(
            plan.dependencies.get("pnpm").ok_or("缺少 pnpm")?,
            &step[1..],
            &source,
            path,
            context,
            &environment,
        )
        .await?;
    }
    let entry = method.entry.as_deref().ok_or("缺少源码入口")?;
    if !source.join(entry).is_file() {
        return Err("官方构建未生成 CLI 入口".into());
    }
    let relative = format!("../source/{entry}");
    executable(
        &stage.join("bin").join(&agent.bins[0]),
        &format!(
            "#!/usr/bin/env node\nrequire(require('path').join(__dirname,{}));\n",
            serde_json::to_string(&relative).unwrap(),
        ),
    )
    .await?;
    #[cfg(windows)]
    {
        tokio::fs::write(
            stage.join("bin").join(format!("{}.cmd", agent.bins[0])),
            format!("@echo off\r\nnode \"%~dp0{}\" %*\r\n", agent.bins[0]),
        )
        .await
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn node_builds_honor_configured_proxy_without_changing_explicit_opt_outs() {
        assert!(build_environment(&BTreeMap::new()).is_empty());
        let proxy = BTreeMap::from([("HTTPS_PROXY".into(), "http://proxy.example:3128".into())]);
        assert_eq!(
            build_environment(&proxy)
                .get("NODE_USE_ENV_PROXY")
                .map(String::as_str),
            Some("1")
        );
        let mut opted_out = proxy;
        opted_out.insert("NODE_USE_ENV_PROXY".into(), "0".into());
        assert!(build_environment(&opted_out).is_empty());
        assert!(build_environment(&BTreeMap::from([("HTTP_PROXY".into(), "".into())])).is_empty());
    }
    #[tokio::test]
    #[ignore = "Reads live official GitHub metadata; requires network access"]
    async fn official_hermes_metadata_resolves_stable_commit() {
        let release: Value = serde_json::from_slice(
            &bytes(
                "https://api.github.com/repos/NousResearch/hermes-agent/releases/latest",
                256 * 1024,
            )
            .await
            .expect("official release metadata"),
        )
        .unwrap();
        let tag = release_tag(&release).unwrap();
        let commit = stable_commit(tag)
            .await
            .expect("official stable tag resolution");
        assert_eq!(commit.len(), 40);
        println!("Official Hermes metadata: {tag} -> {commit}");
    }
    #[test]
    fn stable_release_and_git_resolution_bind_exact_nonpreview_commits() {
        for tag in ["v1.2.3", "v0.23.0"] {
            assert_eq!(release_tag(&json!({"tag_name":tag})).unwrap(), tag);
        }
        for value in [
            json!({"tag_name":"v1.2.3","prerelease":true}),
            json!({"tag_name":"v1.2.3","draft":true}),
            json!({"tag_name":"v1.2.3;code"}),
            json!({"tag_name":"../../main"}),
            json!({"tag_name":"v1.2"}),
        ] {
            assert!(release_tag(&value).is_err());
        }
        let direct = "a".repeat(40);
        let peeled = "b".repeat(40);
        assert_eq!(
            revision(
                format!("{direct}\trefs/tags/v1.2.3\n{peeled}\trefs/tags/v1.2.3^{{}}\n").as_bytes(),
                "refs/tags/v1.2.3"
            )
            .unwrap(),
            peeled
        );
        assert!(revision(format!("{direct}\tHEAD\n").as_bytes(), "refs/tags/v1.2.3").is_err());
        assert!(revision(b"bad\tHEAD\n", "HEAD").is_err());
        assert!(git_object(&json!({"sha":"a".repeat(40),"type":"commit"})).is_ok());
        for value in [
            json!({"sha":"../bad","type":"tag"}),
            json!({"sha":"a".repeat(40),"type":"blob"}),
            json!({}),
        ] {
            assert!(git_object(&value).is_err());
        }
    }
}
