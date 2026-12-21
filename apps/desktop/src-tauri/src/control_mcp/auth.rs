//! Durable OAuth authorization-code/PKCE grants. Raw codes and bearer tokens
//! are returned once, never stored. Local consent is intentionally not an HTTP
//! operation. Tools must recheck their context inside the dispatch transaction.
mod store;
#[cfg(test)]
mod tests;
mod tokens;
use crate::host_store::HostStore;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;
pub(super) use store::audit_on;
pub use store::{
    approve, audit, deny, list_clients, list_grants, list_pending, register, revoke, revoke_client,
    update_client,
};
pub(crate) use tokens::recheck_family_on;
pub use tokens::{authenticate, exchange, recheck_on, refresh};
pub fn initialize(store: &HostStore) -> Result<()> {
    store::schema(store)
}

pub(super) const TASK_RECORD_SCOPE: &str = "lumo:task-record";
pub const SCOPES: [&str; 6] = [
    "lumo:read",
    "lumo:create",
    "lumo:execute",
    "lumo:files",
    "lumo:propose",
    TASK_RECORD_SCOPE,
];
const PENDING_MS: u64 = 10 * 60 * 1000;
const CODE_MS: u64 = 2 * 60 * 1000;
const ACCESS_MS: u64 = 5 * 60 * 1000;
const GRANT_MS: u64 = 30 * 24 * 60 * 60 * 1000;
#[derive(Debug, Clone, Serialize)]
pub struct AuthError {
    pub error: &'static str,
    pub error_description: String,
}
type Result<T> = std::result::Result<T, AuthError>;
fn fail(code: &'static str, message: &str) -> AuthError {
    AuthError {
        error: code,
        error_description: message.into(),
    }
}
fn database(_: impl std::fmt::Display) -> AuthError {
    fail("server_error", "本机授权存储不可用")
}
fn invalid(message: &str) -> AuthError {
    fail("invalid_request", message)
}
fn now() -> u64 {
    crate::host_store::now()
}
fn random(prefix: &str) -> String {
    format!(
        "{prefix}{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    )
}
fn hash(s: &str) -> String {
    format!("{:x}", Sha256::digest(s.as_bytes()))
}
fn bounded(s: &str, min: usize, max: usize) -> bool {
    s.len() >= min && s.len() <= max && !s.chars().any(char::is_control)
}
fn scopes(raw: &str) -> Result<Vec<String>> {
    if raw.len() > 128 {
        return Err(fail("invalid_scope", "权限范围过长"));
    }
    let values: BTreeSet<_> = raw.split_whitespace().map(String::from).collect();
    if values.is_empty() || values.iter().any(|s| !SCOPES.contains(&s.as_str())) {
        return Err(fail("invalid_scope", "请选择受支持的权限范围"));
    }
    Ok(values.into_iter().collect())
}
fn url(raw: &str, resource: bool) -> Result<String> {
    if raw.len() > 2048 || raw.chars().any(char::is_control) {
        return Err(invalid("授权地址无效"));
    }
    let u = reqwest::Url::parse(raw).map_err(|_| invalid("授权地址无效"))?;
    let local = matches!(u.host_str(), Some("127.0.0.1" | "localhost" | "[::1]"));
    if (!matches!(u.scheme(), "https") && !(u.scheme() == "http" && local))
        || u.host_str().is_none()
        || !u.username().is_empty()
        || u.password().is_some()
        || u.host_str().is_some_and(|host| host.contains('*'))
        || u.fragment().is_some()
        || (resource && (u.path() != "/mcp" || u.query().is_some()))
    {
        return Err(invalid(
            "仅支持 HTTPS 或本机回环 HTTP 地址，资源地址必须为 /mcp",
        ));
    }
    if !resource
        && u.query_pairs().any(|(key, _)| {
            matches!(
                key.as_ref(),
                "code" | "state" | "error" | "error_description"
            )
        })
    {
        return Err(invalid("回调地址不能预设 OAuth 结果参数"));
    }
    // Exact registered URI matching; no wildcard ports, fragment or redirect
    // pattern matching. Query strings in registered callbacks remain exact.
    Ok(u.into())
}
pub fn resource(raw: &str) -> Result<String> {
    url(raw, true)
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Client {
    pub id: String,
    pub name: String,
    pub redirect_uris: Vec<String>,
    pub created_at: u64,
    pub disabled: bool,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Project {
    pub id: String,
    pub name: String,
    pub root: String,
    #[serde(default)]
    pub file_path: Option<String>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Grant {
    pub id: String,
    pub client_id: String,
    pub client_name: String,
    pub resource: String,
    pub scopes: Vec<String>,
    pub projects: Vec<Project>,
    pub permission_mode: String,
    pub created_at: u64,
    pub expires_at: u64,
    pub revoked_at: Option<u64>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Pending {
    id: String,
    client_id: String,
    client_name: String,
    redirect_uri: String,
    resource: String,
    scopes: Vec<String>,
    challenge: String,
    state: String,
    poll_hash: String,
    created_at: u64,
    expires_at: u64,
    status: String,
    approved: Option<Approval>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Approval {
    projects: Vec<Project>,
    scopes: Vec<String>,
    permission_mode: String,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Consent {
    pub id: String,
    pub client_id: String,
    pub client_name: String,
    pub redirect_uri: String,
    pub resource: String,
    pub scopes: Vec<String>,
    pub created_at: u64,
    pub expires_at: u64,
}
impl Pending {
    fn view(&self) -> Consent {
        Consent {
            id: self.id.clone(),
            client_id: self.client_id.clone(),
            client_name: self.client_name.clone(),
            redirect_uri: self.redirect_uri.clone(),
            resource: self.resource.clone(),
            scopes: self.scopes.clone(),
            created_at: self.created_at,
            expires_at: self.expires_at,
        }
    }
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Started {
    pub id: String,
    pub poll_secret: String,
    pub expires_at: u64,
}
#[derive(Debug, Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum Poll {
    Waiting,
    Denied {
        redirect_uri: String,
        state: String,
    },
    Ready {
        redirect_uri: String,
        state: String,
        code: String,
    },
}
#[derive(Serialize, Deserialize)]
struct Code {
    client_id: String,
    redirect_uri: String,
    resource: String,
    challenge: String,
    approval: Approval,
    client_name: String,
    expires_at: u64,
    consumed: bool,
    family: Option<String>,
}
#[derive(Debug, Serialize)]
pub struct Tokens {
    pub access_token: String,
    pub token_type: &'static str,
    pub expires_in: u64,
    pub refresh_token: String,
    pub scope: String,
}
#[derive(Clone, Debug)]
pub struct Context {
    pub grant: Grant,
    pub(crate) token_hash: String,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Audit {
    pub id: u64,
    pub family: Option<String>,
    pub client_id: String,
    pub action: String,
    pub at: u64,
}

pub fn begin(
    store: &HostStore,
    client_id: &str,
    redirect_uri: &str,
    raw_resource: &str,
    scope: &str,
    challenge: &str,
    method: &str,
    state: &str,
) -> Result<Started> {
    if !bounded(state, 1, 1024)
        || method != "S256"
        || challenge.len() != 43
        || !challenge
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
    {
        return Err(invalid("授权申请需要 state 和 PKCE S256"));
    }
    let requested = scopes(scope)?;
    let resource = resource(raw_resource)?;
    let redirect = url(redirect_uri, false)?;
    let mut db = store::connection(store)?;
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(database)?;
    let client = store::client_on(&tx, client_id)?;
    if client.disabled || !client.redirect_uris.contains(&redirect) {
        return Err(invalid("客户端或回调地址未注册"));
    }
    let active: i64 = tx
        .query_row(
            "SELECT COUNT(*) FROM control_oauth_pending WHERE expires_at>?1",
            [now() as i64],
            |r| r.get(0),
        )
        .map_err(database)?;
    if active >= 64 {
        return Err(fail(
            "temporarily_unavailable",
            "待批准请求过多，请稍后再试",
        ));
    }
    let secret = random("lumo_poll_");
    let at = now();
    let pending = Pending {
        id: uuid::Uuid::new_v4().to_string(),
        client_id: client.id,
        client_name: client.name,
        redirect_uri: redirect,
        resource,
        scopes: requested,
        challenge: challenge.into(),
        state: state.into(),
        poll_hash: hash(&secret),
        created_at: at,
        expires_at: at + PENDING_MS,
        status: "pending".into(),
        approved: None,
    };
    tx.execute(
        "INSERT INTO control_oauth_pending(id,expires_at,document) VALUES (?1,?2,?3)",
        rusqlite::params![
            pending.id,
            pending.expires_at as i64,
            serde_json::to_string(&pending).map_err(database)?
        ],
    )
    .map_err(database)?;
    store::audit_on(&tx, None, &pending.client_id, "authorization.requested")?;
    tx.commit().map_err(database)?;
    Ok(Started {
        id: pending.id,
        poll_secret: secret,
        expires_at: pending.expires_at,
    })
}
pub fn poll(store: &HostStore, id: &str, secret: &str) -> Result<Poll> {
    let mut db = store::connection(store)?;
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(database)?;
    let mut pending = store::pending_on(&tx, id)?;
    if !bounded(secret, 1, 128) || hash(secret) != pending.poll_hash || pending.expires_at <= now()
    {
        return Err(invalid("授权申请已过期或验证无效"));
    }
    let client = store::client_on(&tx, &pending.client_id)?;
    if client.disabled {
        return Err(invalid("客户端已停用"));
    }
    match pending.status.as_str() {
        "pending" => Ok(Poll::Waiting),
        "denied" => Ok(Poll::Denied {
            redirect_uri: pending.redirect_uri,
            state: pending.state,
        }),
        "approved" => {
            let raw = random("lumo_code_");
            let code = Code {
                client_id: pending.client_id.clone(),
                redirect_uri: pending.redirect_uri.clone(),
                resource: pending.resource.clone(),
                challenge: pending.challenge.clone(),
                approval: pending
                    .approved
                    .take()
                    .ok_or_else(|| fail("server_error", "授权记录不完整"))?,
                client_name: pending.client_name.clone(),
                expires_at: now() + CODE_MS,
                consumed: false,
                family: None,
            };
            tx.execute(
                "INSERT INTO control_oauth_codes(hash,document) VALUES (?1,?2)",
                rusqlite::params![hash(&raw), serde_json::to_string(&code).map_err(database)?],
            )
            .map_err(database)?;
            pending.status = "delivered".into();
            store::save_pending(&tx, &pending)?;
            store::audit_on(&tx, None, &pending.client_id, "authorization.code_issued")?;
            tx.commit().map_err(database)?;
            Ok(Poll::Ready {
                redirect_uri: pending.redirect_uri,
                state: pending.state,
                code: raw,
            })
        }
        _ => Err(invalid(
            "授权码已交付；若未收到，请重新发起授权，不能重复领取",
        )),
    }
}
