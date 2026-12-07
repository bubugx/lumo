//! Explicit writes, with a durable dispatch receipt. The journal is the source
//! of truth; neither a lost IPC response nor a restart grants permission to send
//! again. Transport, provider mappings and persistence remain separate.
mod journal;
mod mapping;
use super::{
    api, credential_identity, http::Reader, local_credential, operations, services, types::*,
    Credential,
};
use crate::host_store::HostStore;
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Action {
    Create {
        title: String,
        body: String,
        source: String,
        target: String,
        draft: bool,
    },
    Comment {
        number: u64,
        body: String,
    },
    Review {
        number: u64,
        head: String,
        target: String,
        decision: String,
        body: String,
    },
    Merge {
        number: u64,
        head: String,
        target: String,
        method: String,
    },
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WriteRequest {
    pub command_id: String,
    pub repository_url: String,
    pub account_identity: String,
    pub action: Action,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WriteReceipt {
    pub command_id: String,
    pub repository_url: String,
    pub account: String,
    pub action: String,
    pub number: Option<u64>,
    pub status: String,
    pub message: String,
    pub url: String,
    pub remote_id: Option<String>,
    pub acknowledged_at: Option<u64>,
    pub created_at: u64,
    pub updated_at: u64,
}
pub fn valid_sha(s: &str) -> bool {
    matches!(s.len(), 40 | 64) && s.bytes().all(|b| b.is_ascii_hexdigit())
}
fn text(s: &str, min: usize, max: usize, name: &str) -> Result<(), String> {
    if s.trim().len() < min || s.len() > max || s.contains('\0') {
        return Err(format!("{name}为空、过长或含无效字符"));
    }
    Ok(())
}
fn branch(s: &str) -> Result<(), String> {
    text(s, 1, 255, "分支")?;
    if s.chars().any(|c| c.is_control() || c.is_whitespace())
        || s.contains("..")
        || s.contains("@{")
        || s.contains(['~', '^', ':', '?', '*', '[', '\\'])
        || s.starts_with(['-', '/', '.'])
        || s.ends_with(['/', '.'])
        || s.ends_with(".lock")
        || s.contains("//")
    {
        return Err("分支名称无效；请使用当前仓库中已推送的分支".into());
    }
    Ok(())
}
impl Action {
    fn kind(&self) -> &'static str {
        match self {
            Self::Create { .. } => "create",
            Self::Comment { .. } => "comment",
            Self::Review { .. } => "review",
            Self::Merge { .. } => "merge",
        }
    }
    fn number(&self) -> Option<u64> {
        match self {
            Self::Create { .. } => None,
            Self::Comment { number, .. }
            | Self::Review { number, .. }
            | Self::Merge { number, .. } => Some(*number),
        }
    }
    fn version(&self) -> Option<(&str, &str)> {
        match self {
            Self::Review { head, target, .. } | Self::Merge { head, target, .. } => {
                Some((head, target))
            }
            _ => None,
        }
    }
    fn validate(&self, repo: &Repository) -> Result<(), String> {
        if repo.provider == Provider::Gitee
            && matches!(
                self,
                Self::Review { .. } | Self::Merge { .. } | Self::Create { draft: true, .. }
            )
        {
            return Err("Gitee 暂不提供草稿创建和版本绑定评审、合并，请在平台完成这些操作".into());
        }
        if let Some(n) = self.number() {
            repo.request_path(n)?;
        }
        if let Some((head, target)) = self.version() {
            if !valid_sha(head) {
                return Err("缺少有效的源提交版本，请刷新后重新确认".into());
            }
            branch(target)?;
        }
        match self {
            Self::Create {
                title,
                body,
                source,
                target,
                ..
            } => {
                text(title, 1, 255, "标题")?;
                text(body, 0, 60000, "说明")?;
                branch(source)?;
                branch(target)?;
                if source == target {
                    return Err("源分支和目标分支不能相同".into());
                }
            }
            Self::Comment { body, .. } => text(body, 1, 60000, "评论")?,
            Self::Review { decision, body, .. } => {
                if !["approve", "request_changes", "comment"].contains(&decision.as_str()) {
                    return Err("不支持此评审结论".into());
                }
                if repo.provider == Provider::Gitlab && (decision != "approve" || !body.is_empty())
                {
                    return Err(
                        "GitLab 在此提供版本绑定审批；其他意见请使用讨论评论，不模拟阻止合并的评审"
                            .into(),
                    );
                }
                text(
                    body,
                    if decision == "approve" { 0 } else { 1 },
                    60000,
                    "评审意见",
                )?;
            }
            Self::Merge { method, .. } => {
                if (repo.provider == Provider::Github
                    && !["merge", "squash", "rebase"].contains(&method.as_str()))
                    || (repo.provider == Provider::Gitlab && method != "project")
                {
                    return Err("不支持此合并方式；GitLab 使用项目既有合并策略".into());
                }
            }
        }
        Ok(())
    }
}

pub async fn execute(
    root: &Path,
    store: &HostStore,
    mut request: WriteRequest,
    search_path: &str,
) -> Result<WriteReceipt, String> {
    let (service, repo) = services::repository(root, &request.repository_url)?;
    request.repository_url = repo.web_url.clone();
    request.action.validate(&repo)?;
    uuid::Uuid::parse_str(&request.command_id).map_err(|_| "写操作标识无效")?;
    if let Some(previous) = journal::existing(store, &request)? {
        return Ok(previous);
    }
    let saved = services::credential(root, &service)?;
    let system = if saved.is_none() {
        local_credential(&service, &repo, search_path).await?
    } else {
        None
    };
    let auth = saved
        .as_ref()
        .or(system.as_ref())
        .ok_or("需要有写权限的托管账号")?;
    if credential_identity(&auth) != request.account_identity {
        return Err("账号连接已变化，请重新打开操作并确认账号".into());
    }
    let reader = Reader::at(repo.provider, service.api(), auth.token.clone())?;
    execute_with(root, store, request, &repo, &reader, system.as_ref()).await
}
async fn execute_with(
    root: &Path,
    store: &HostStore,
    request: WriteRequest,
    repo: &Repository,
    reader: &Reader,
    system: Option<&Credential>,
) -> Result<WriteReceipt, String> {
    // Read-only preflight is safe to repeat. A failure here cannot have posted
    // anything, and does not consume a command ID.
    if let Some(number) = request.action.number() {
        let detail = api::detail(reader, repo, number).await?;
        if let Some((head, target)) = request.action.version() {
            if detail.head_sha.as_deref() != Some(head)
                || detail.target_branch != target
                || !["open", "opened"].contains(&detail.state.as_str())
                || detail.draft
            {
                return Err("请求的版本、目标分支或状态已变化，请刷新并重新确认".into());
            }
        }
    }
    let receipt = {
        // Serialize account commit/revocation with the durable dispatch boundary.
        // Revoking after dispatch cannot recall an HTTP request already approved.
        let _guard = operations().lock().map_err(|_| "账号连接锁不可用")?;
        let saved = services::credential(
            root,
            &services::Service {
                provider: repo.provider,
                host: repo.host.clone(),
            },
        )?;
        let auth = saved.as_ref().or(system).ok_or("账号已断开，请重新连接")?;
        if credential_identity(auth) != request.account_identity {
            return Err("账号连接已变化，本次操作未派发，请重新确认".into());
        }
        journal::dispatch(store, &request, repo, &auth.account)?
    };
    let (mut receipt, is_new) = receipt;
    if !is_new {
        return Ok(receipt);
    }
    let (method, path, body) = mapping::request(repo, &request.action)?;
    match reader
        .write(method, &path, &body)
        .await
        .and_then(|value| mapping::verify(repo, &request.action, &receipt.account, &value))
    {
        Ok(result) => {
            receipt.status = "succeeded".into();
            receipt.message = "平台已确认操作成功".into();
            receipt.number = Some(result.number);
            receipt.remote_id = Some(result.id);
            receipt.url = result.url;
        }
        Err(error) => {
            receipt.status = if error.uncertain {
                "uncertain"
            } else {
                "rejected"
            }
            .into();
            receipt.message = error.message;
        }
    }
    // If the process exits or this commit fails, the dispatch intent stays
    // uncertain. Never convert an observed remote success into a retry prompt.
    journal::finish(store, &mut receipt)?;
    Ok(receipt)
}
pub fn history(store: &HostStore, repo: &Repository) -> Result<Vec<WriteReceipt>, String> {
    journal::history(store, repo)
}
pub fn acknowledge(store: &HostStore, id: &str) -> Result<WriteReceipt, String> {
    journal::acknowledge(store, id)
}
#[cfg(test)]
mod tests;
