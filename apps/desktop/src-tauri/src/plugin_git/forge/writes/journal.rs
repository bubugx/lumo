use super::{HostStore, Repository, WriteReceipt, WriteRequest};
use crate::host_store::{fingerprint, now};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
fn error(_: impl std::fmt::Display) -> String {
    "无法保存代码托管操作回执；请在平台核对结果后查看操作记录，勿直接重复提交".into()
}
fn db(store: &HostStore) -> Result<Connection, String> {
    let db = store.connection()?;
    db.execute_batch("CREATE TABLE IF NOT EXISTS forge_writes (command_id TEXT PRIMARY KEY REFERENCES host_commands(command_id), fingerprint TEXT NOT NULL, repository_url TEXT NOT NULL, receipt TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS forge_writes_repo ON forge_writes(repository_url);").map_err(error)?;
    Ok(db)
}
fn read(db: &Connection, id: &str) -> Result<Option<(String, WriteReceipt)>, String> {
    let raw: Option<(String, String)> = db
        .query_row(
            "SELECT fingerprint,receipt FROM forge_writes WHERE command_id=?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(error)?;
    raw.map(|(hash, raw)| serde_json::from_str(&raw).map(|r| (hash, r)).map_err(error))
        .transpose()
}
fn request_hash(request: &WriteRequest) -> Result<String, String> {
    Ok(fingerprint(&serde_json::to_value(request).map_err(error)?))
}
pub fn existing(store: &HostStore, request: &WriteRequest) -> Result<Option<WriteReceipt>, String> {
    let hash = request_hash(request)?;
    match read(&db(store)?, &request.command_id)? {
        Some((previous, receipt)) if previous == hash => Ok(Some(receipt)),
        Some(_) => Err("该命令标识已用于不同操作，请重新打开并确认内容".into()),
        None => Ok(None),
    }
}
pub fn dispatch(
    store: &HostStore,
    request: &WriteRequest,
    repo: &Repository,
    account: &str,
) -> Result<(WriteReceipt, bool), String> {
    let hash = request_hash(request)?;
    let mut db = db(store)?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(error)?;
    if let Some((old, r)) = read(&tx, &request.command_id)? {
        if old != hash {
            return Err("该命令标识已用于不同操作".into());
        }
        return Ok((r, false));
    }
    let at = now();
    let receipt = WriteReceipt {
        command_id: request.command_id.clone(),
        repository_url: repo.web_url.clone(),
        account: account.into(),
        action: request.action.kind().into(),
        number: request.action.number(),
        status: "uncertain".into(),
        message: "操作已派发，尚未获得可靠回执；请先在平台核对，勿重复提交".into(),
        url: request
            .action
            .number()
            .map(|n| super::mapping::request_url(repo, n))
            .unwrap_or_else(|| repo.web_url.clone()),
        remote_id: None,
        acknowledged_at: None,
        created_at: at,
        updated_at: at,
    };
    let raw = serde_json::to_string(&receipt).map_err(error)?;
    // Store the intent, host receipt and audit event in one FULL-synchronous
    // transaction. Bodies/tokens do not appear in any of these records.
    tx.execute("INSERT INTO host_commands(command_id,session_id,kind,fingerprint,status,result,created_at,updated_at) VALUES (?1,'forge','forge.write',?2,'running',?3,?4,?4)",params![request.command_id,hash,raw,at as i64]).map_err(error)?;
    tx.execute("INSERT INTO forge_writes(command_id,fingerprint,repository_url,receipt) VALUES (?1,?2,?3,?4)",params![request.command_id,hash,repo.web_url,raw]).map_err(error)?;
    tx.execute("INSERT INTO host_events(command_id,session_id,kind,data,at) VALUES (?1,'forge','forge.dispatched',?2,?3)",params![request.command_id,raw,at as i64]).map_err(error)?;
    tx.commit().map_err(error)?;
    Ok((receipt, true))
}
pub fn finish(store: &HostStore, receipt: &mut WriteReceipt) -> Result<(), String> {
    let mut db = db(store)?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(error)?;
    let (_, old) = read(&tx, &receipt.command_id)?.ok_or("操作回执不存在")?;
    if old.status != "uncertain" || old.remote_id.is_some() {
        return Err("操作回执已结束，拒绝覆盖".into());
    }
    // Preserve an acknowledgement made while the bounded request was in flight.
    receipt.acknowledged_at = old.acknowledged_at;
    receipt.updated_at = now();
    let raw = serde_json::to_string(receipt).map_err(error)?;
    tx.execute(
        "UPDATE forge_writes SET receipt=?2 WHERE command_id=?1",
        params![receipt.command_id, raw],
    )
    .map_err(error)?;
    let status = match receipt.status.as_str() {
        "succeeded" => "succeeded",
        "rejected" => "failed",
        _ => "interrupted",
    };
    tx.execute("UPDATE host_commands SET status=?2,result=?3,updated_at=?4 WHERE command_id=?1 AND kind='forge.write' AND status IN ('running','interrupted')",params![receipt.command_id,status,raw,receipt.updated_at as i64]).map_err(error)?;
    tx.execute("INSERT INTO host_events(command_id,session_id,kind,data,at) VALUES (?1,'forge','forge.finished',?2,?3)",params![receipt.command_id,raw,receipt.updated_at as i64]).map_err(error)?;
    tx.commit().map_err(error)
}
pub fn history(store: &HostStore, repo: &Repository) -> Result<Vec<WriteReceipt>, String> {
    let db = db(store)?;
    let mut query = db
        .prepare(
            "SELECT receipt FROM forge_writes WHERE repository_url=?1 ORDER BY rowid DESC LIMIT 50",
        )
        .map_err(error)?;
    let rows = query
        .query_map([&repo.web_url], |r| r.get::<_, String>(0))
        .map_err(error)?;
    rows.map(|row| serde_json::from_str(&row.map_err(error)?).map_err(error))
        .collect()
}
pub fn acknowledge(store: &HostStore, id: &str) -> Result<WriteReceipt, String> {
    uuid::Uuid::parse_str(id).map_err(|_| "操作标识无效")?;
    let mut db = db(store)?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(error)?;
    let (_, mut receipt) = read(&tx, id)?.ok_or("操作回执不存在")?;
    if receipt.status != "uncertain" {
        return Err("此操作不需要核对".into());
    }
    if receipt.acknowledged_at.is_none() {
        receipt.acknowledged_at = Some(now());
        let raw = serde_json::to_string(&receipt).map_err(error)?;
        tx.execute(
            "UPDATE forge_writes SET receipt=?2 WHERE command_id=?1",
            params![id, raw],
        )
        .map_err(error)?;
        tx.execute("INSERT INTO host_events(command_id,session_id,kind,data,at) VALUES (?1,'forge','forge.acknowledged',?2,?3)",params![id,raw,now() as i64]).map_err(error)?;
        // Acknowledgement records a user's check; it is not remote success and
        // does not erase the original uncertainty or authorize a resend.
    }
    tx.commit().map_err(error)?;
    Ok(receipt)
}
