//! Rebase only missing contiguous creation and archival revisions. A complete
//! checkpoint publication is a barrier, never an increment we can skip.
use super::*;
use crate::host_store::HostStore;

pub(crate) fn rebase(store: &HostStore, snapshot: &Value) -> Result<Value, String> {
    rebase_owned(store, snapshot.clone()).map(|(projected, _)| projected)
}

/// Startup owns its parsed snapshot. Reuse it rather than copying every message
/// and plugin asset merely to discover that no revisions need replaying.
pub(crate) fn rebase_owned(store: &HostStore, snapshot: Value) -> Result<(Value, bool), String> {
    let mut db = store.connection()?;
    let tx = db.transaction().map_err(failure)?;
    rebase_owned_on(&tx, snapshot)
}

pub(crate) fn rebase_owned_on(tx: &Transaction<'_>, snapshot: Value) -> Result<(Value, bool), String> {
    crate::host_snapshot::valid_workspace(&snapshot)?;
    let current: u64 = tx
        .query_row(
            "SELECT value FROM host_meta WHERE key='session_revision'",
            [],
            |r| r.get::<_, i64>(0).map(|v| v as u64),
        )
        .map_err(failure)?;
    let mut revision = session_revision(&snapshot)?;
    if revision > current {
        return Err("会话结构版本超过宿主位置，原数据未被覆盖".into());
    }
    let changed = revision < current;
    let mut projected = snapshot;
    if revision < current {
        let mut query = tx.prepare("SELECT revision,command_id,mutation FROM host_session_creations WHERE revision>?1 ORDER BY revision").map_err(failure)?;
        let rows = query
            .query_map([revision as i64], |r| {
                Ok((
                    r.get::<_, i64>(0)? as u64,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                ))
            })
            .map_err(failure)?;
        for row in rows {
            let (next, command, raw) = row.map_err(failure)?;
            if next != revision + 1 || next > current {
                return Err("会话结构增量不连续，需要从完整宿主快照恢复".into());
            }
            let mutation: Mutation = serde_json::from_str(&raw).map_err(failure)?;
            let settings_reset = mutation.create.is_empty() && mutation.archive.is_empty()
                && mutation.relocate.is_empty()
                && matches!((&mutation.changes[..], &mutation.invalidate_native[..]),
                    ([change], [id]) if matches!(change.collection, Collection::Sessions)
                        && change.id == *id && change.value.as_object().is_some_and(|values|
                            values.keys().any(|key| matches!(key.as_str(),
                                "agentId" | "profileId" | "nativeModel" |
                                "providerInstanceId" | "permissionMode" | "mode"))));
            if (mutation.changes.is_empty() && mutation.create.is_empty()
                && mutation.archive.is_empty()
                && mutation.relocate.is_empty())
                || (!mutation.invalidate_native.is_empty() && !settings_reset)
            {
                return Err("会话结构增量无效，原数据未被覆盖".into());
            }
            projected = project(&projected, &mutation, &command)?;
            revision = next;
            projected["hostSessionRevision"] = json!(revision);
        }
        if revision != current {
            return Err("会话结构增量缺失，需要从完整宿主快照恢复".into());
        }
    }
    // Includes retention/checkpoint horizon validation, without changing the
    // original cursor. Unread Agent events remain in the replay suffix.
    host_store::validate_projection_on(tx, &projected)?;
    Ok((projected, changed))
}

#[cfg(test)]
mod tests;
