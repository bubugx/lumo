use super::*;
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
fn live(db: &Connection, id: &str, audience: &str) -> Result<Grant> {
    let g = store::grant_on(db, id)?;
    if g.revoked_at.is_some()
        || g.expires_at <= now()
        || g.resource != audience
        || store::client_on(db, &g.client_id)?.disabled
    {
        return Err(fail("invalid_token", "授权已过期、已撤销或资源不匹配"));
    }
    Ok(g)
}
fn issue(db: &Connection, g: &Grant) -> Result<Tokens> {
    let access = random("lumo_at_");
    let refresh = random("lumo_rt_");
    let at = now();
    let until = (at + ACCESS_MS).min(g.expires_at);
    db.execute(
        "INSERT INTO control_oauth_tokens(hash,family,kind,expires_at) VALUES (?1,?2,'access',?3)",
        params![hash(&access), g.id, until as i64],
    )
    .map_err(database)?;
    db.execute(
        "INSERT INTO control_oauth_tokens(hash,family,kind,expires_at) VALUES (?1,?2,'refresh',?3)",
        params![hash(&refresh), g.id, g.expires_at as i64],
    )
    .map_err(database)?;
    Ok(Tokens {
        access_token: access,
        token_type: "Bearer",
        expires_in: until.saturating_sub(at) / 1000,
        refresh_token: refresh,
        scope: g.scopes.join(" "),
    })
}
fn verifier_valid(verifier: &str, challenge: &str) -> bool {
    (43..=128).contains(&verifier.len())
        && verifier
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-._~".contains(&b))
        && URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes())) == challenge
}
pub fn exchange(
    store: &HostStore,
    code: &str,
    client_id: &str,
    redirect_uri: &str,
    raw_resource: &str,
    verifier: &str,
) -> Result<Tokens> {
    if !bounded(code, 1, 128) {
        return Err(fail("invalid_grant", "授权码无效"));
    }
    let resource = resource(raw_resource)?;
    let redirect = url(redirect_uri, false)?;
    let digest = hash(code);
    let mut db = store::connection(store)?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(database)?;
    let mut code = store::code_on(&tx, &digest)?;
    if code.client_id != client_id
        || code.redirect_uri != redirect
        || code.resource != resource
        || !verifier_valid(verifier, &code.challenge)
    {
        return Err(fail(
            "invalid_grant",
            "授权码、客户端、回调、资源或 PKCE 验证不匹配",
        ));
    }
    if code.consumed {
        if let Some(family) = &code.family {
            store::revoke_on(&tx, family, "authorization.code_reuse")?;
        }
        tx.commit().map_err(database)?;
        return Err(fail(
            "invalid_grant",
            "授权码已使用，相关授权已撤销，请重新批准",
        ));
    }
    if code.expires_at <= now() || store::client_on(&tx, client_id)?.disabled {
        return Err(fail("invalid_grant", "授权码已过期或客户端已停用"));
    }
    let grant = Grant {
        id: uuid::Uuid::new_v4().to_string(),
        client_id: client_id.into(),
        client_name: code.client_name.clone(),
        resource,
        scopes: code.approval.scopes.clone(),
        projects: code.approval.projects.clone(),
        permission_mode: code.approval.permission_mode.clone(),
        created_at: now(),
        expires_at: now() + GRANT_MS,
        revoked_at: None,
    };
    let count:i64=tx.query_row("SELECT COUNT(*) FROM control_oauth_grants WHERE json_extract(document,'$.revokedAt') IS NULL AND json_extract(document,'$.expiresAt')>?1",[now() as i64],|r|r.get(0)).map_err(database)?;
    if count >= 256 {
        return Err(fail(
            "temporarily_unavailable",
            "有效授权过多，请在客户端撤销不再使用的授权",
        ));
    }
    tx.execute(
        "INSERT INTO control_oauth_grants(id,document) VALUES (?1,?2)",
        params![grant.id, serde_json::to_string(&grant).map_err(database)?],
    )
    .map_err(database)?;
    code.consumed = true;
    code.family = Some(grant.id.clone());
    tx.execute(
        "UPDATE control_oauth_codes SET document=?2 WHERE hash=?1",
        params![digest, serde_json::to_string(&code).map_err(database)?],
    )
    .map_err(database)?;
    let tokens = issue(&tx, &grant)?;
    store::audit_on(&tx, Some(&grant.id), client_id, "token.issued")?;
    tx.commit().map_err(database)?;
    Ok(tokens)
}
pub fn refresh(
    store: &HostStore,
    token: &str,
    client_id: &str,
    raw_resource: &str,
    scope: Option<&str>,
) -> Result<Tokens> {
    if !bounded(token, 1, 128) {
        return Err(fail("invalid_grant", "刷新令牌无效"));
    }
    let resource = resource(raw_resource)?;
    let digest = hash(token);
    let mut db = store::connection(store)?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(database)?;
    let stored:Option<(String,u64,bool)>=tx.query_row("SELECT family,expires_at,used FROM control_oauth_tokens WHERE hash=?1 AND kind='refresh'",[&digest],|r|Ok((r.get(0)?,r.get::<_,i64>(1)? as u64,r.get(2)?))).optional().map_err(database)?;
    let (family, expires, used) = stored.ok_or_else(|| fail("invalid_grant", "刷新令牌无效"))?;
    let mut grant = live(&tx, &family, &resource)
        .map_err(|_| fail("invalid_grant", "刷新授权已过期或已撤销"))?;
    if grant.client_id != client_id || expires <= now() {
        return Err(fail("invalid_grant", "刷新客户端不匹配或令牌已过期"));
    }
    if used {
        store::revoke_on(&tx, &family, "token.refresh_reuse")?;
        tx.commit().map_err(database)?;
        return Err(fail(
            "invalid_grant",
            "刷新令牌被重复使用，整个授权已撤销，请重新批准",
        ));
    }
    if let Some(scope) = scope {
        let selected = scopes(scope)?;
        if selected.iter().any(|s| !grant.scopes.contains(s)) {
            return Err(fail("invalid_scope", "刷新不能增加原授权范围"));
        }
        grant.scopes = selected;
        store::save_grant(&tx, &grant)?;
    }
    tx.execute(
        "UPDATE control_oauth_tokens SET used=1 WHERE hash=?1",
        [digest],
    )
    .map_err(database)?;
    let tokens = issue(&tx, &grant)?;
    store::audit_on(&tx, Some(&family), client_id, "token.refreshed")?;
    tx.commit().map_err(database)?;
    Ok(tokens)
}
pub fn authenticate(store: &HostStore, token: &str, raw_resource: &str) -> Result<Context> {
    if !bounded(token, 1, 128) {
        return Err(fail("invalid_token", "缺少有效访问令牌"));
    }
    let audience = resource(raw_resource)?;
    let db = store::connection(store)?;
    let digest = hash(token);
    let family:Option<String>=db.query_row("SELECT family FROM control_oauth_tokens WHERE hash=?1 AND kind='access' AND expires_at>?2",params![digest,now() as i64],|r|r.get(0)).optional().map_err(database)?;
    let family = family.ok_or_else(|| fail("invalid_token", "访问令牌已过期或无效"))?;
    let grant = live(&db, &family, &audience)?;
    Ok(Context {
        grant,
        token_hash: digest,
    })
}
/// Revalidate after acquiring the same SQLite write transaction used to admit
/// a host command. Revocation and dispatch then have a single ordering.
pub fn recheck_on(db: &Connection, context: &Context, required_scope: &str) -> Result<Grant> {
    let family:Option<String>=db.query_row("SELECT family FROM control_oauth_tokens WHERE hash=?1 AND kind='access' AND expires_at>?2",params![context.token_hash,now() as i64],|r|r.get(0)).optional().map_err(database)?;
    if family.as_deref() != Some(&context.grant.id) {
        return Err(fail("invalid_token", "访问令牌已过期或无效"));
    }
    let grant = live(db, &context.grant.id, &context.grant.resource)?;
    if !grant.scopes.iter().any(|s| s == required_scope) {
        return Err(fail("insufficient_scope", "此授权不包含该操作需要的权限"));
    }
    Ok(grant)
}

/// Queued commands outlive access tokens but never outlive family authority.
pub(crate) fn recheck_family_on(
    db: &Connection,
    family: &str,
    audience: &str,
    scope: &str,
) -> Result<Grant> {
    let grant = live(db, family, audience)?;
    if !grant.scopes.iter().any(|value| value == scope) {
        return Err(fail("insufficient_scope", "排队任务的执行权限已被移除"));
    }
    Ok(grant)
}
