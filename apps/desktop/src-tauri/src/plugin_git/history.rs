use super::{
    command::{git, run, value},
    permitted, repository, PLUGIN,
};
use crate::{
    host_store::{fingerprint, now, HostStore},
    types::RunRequest,
};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

fn scope(cwd: &Path) -> String {
    format!("refs/lumo/agent-runs/{}/", repository::identity(cwd))
}

pub(super) fn recording(root: &Path, cwd: &Path, enabled: Option<bool>) -> Result<bool, String> {
    let key = json!({"collection":"git-history","key":repository::identity(cwd),"value":enabled});
    if enabled.is_some() {
        crate::client_storage::records(root, PLUGIN, "set", &key)?;
    }
    Ok(crate::client_storage::records(root, PLUGIN, "get", &key)?
        .as_bool()
        .unwrap_or(true))
}

pub(crate) struct Capture {
    cwd: PathBuf,
    head: Option<String>,
    started: u64,
}

pub(crate) async fn start(file: &Path, request: &RunRequest) -> Option<Capture> {
    let root = file.parent()?;
    let data = crate::plugin_authorization::read(file).ok()?;
    if !permitted(&data, PLUGIN, "git.write") {
        return None;
    }
    let cwd = repository::discover(Path::new(&request.cwd)).await.ok()??;
    if !recording(root, &cwd, None).ok()? {
        return None;
    }
    let head = repository::head(&cwd).await.ok()?;
    Some(Capture {
        cwd,
        head,
        started: now(),
    })
}

impl Capture {
    pub(crate) async fn finish(
        self,
        file: &Path,
        store: &HostStore,
        request: &RunRequest,
    ) -> Result<(), String> {
        let root = file.parent().ok_or("数据目录不存在")?;
        if !permitted(
            &crate::plugin_authorization::read(file)?,
            PLUGIN,
            "git.write",
        ) || !recording(root, &self.cwd, None)?
            || repository::discover(&self.cwd).await?.as_ref() != Some(&self.cwd)
        {
            return Ok(());
        }
        let receipt = store.get(&request.run_id)?.ok_or("Agent 执行记录不存在")?;
        let head = repository::head(&self.cwd).await?;
        let reference = format!(
            "{}{}",
            scope(&self.cwd),
            fingerprint(&json!(request.run_id))
        );
        let record = json!({
            "version":1,
            "runId":request.run_id,"sessionId":request.session_id,"agent":request.agent.name,
            "status":receipt.status,"startedAt":self.started,"finishedAt":receipt.updated_at,
            "before":self.head,"after":head,
        });
        let tree = run(&self.cwd, &["mktree"], Some("")).await?.check()?.text;
        let info = record.to_string();
        let mut command = vec![
            "-c",
            "user.name=Lumo Agent History",
            "-c",
            "user.email=agent-history@lumo.invalid",
            "-c",
            "commit.gpgSign=false",
            "commit-tree",
            tree.trim(),
            "-F",
            "-",
        ];
        for parent in [
            self.head.as_ref(),
            head.as_ref()
                .filter(|after| Some(*after) != self.head.as_ref()),
        ]
        .into_iter()
        .flatten()
        {
            command.extend(["-p", parent]);
        }
        let commit = run(&self.cwd, &command, Some(&info)).await?.check()?.text;
        let hash = commit.trim();
        let zero = "0".repeat(hash.len());
        let update = git(&self.cwd, &["update-ref", &reference, hash, &zero]).await?;
        if !update.success()
            && !git(&self.cwd, &["show-ref", "--verify", "--quiet", &reference])
                .await?
                .success()
        {
            update.check()?;
        }
        Ok(())
    }
}

pub(super) async fn list(cwd: &Path) -> Result<Value, String> {
    let data = value(
        cwd,
        &[
            "for-each-ref",
            "--sort=-creatordate",
            "--count=100",
            "--format=%(contents:subject)",
            &scope(cwd),
        ],
    )
    .await?;
    let mut records = data
        .lines()
        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        .filter(|row| row["version"] == 1 && row["finishedAt"].is_u64())
        .collect::<Vec<_>>();
    records.sort_by_key(|row| std::cmp::Reverse(row["finishedAt"].as_u64()));
    Ok(json!(records))
}
