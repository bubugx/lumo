//! The effective policy is frozen on the run. Old documents omit it and keep
//! their original command fingerprint when re-serialized.
use super::{Member, Workflow};
use crate::model_gateway::backoff::{self, Account};
use rusqlite::{OptionalExtension, Transaction};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "lowercase", deny_unknown_fields)]
pub enum Concurrency {
    #[default]
    Auto,
    Unlimited,
    Custom {
        limit: usize,
    },
}

impl Concurrency {
    pub(super) fn is_auto(&self) -> bool {
        matches!(self, Self::Auto)
    }

    pub(super) fn validate(self) -> Result<(), String> {
        if matches!(self, Self::Custom { limit } if !(1..=256).contains(&limit)) {
            return Err("团队并发数应为 1 到 256 之间的整数".into());
        }
        Ok(())
    }

    pub(crate) fn from_settings(snapshot: &Value) -> Self {
        serde_json::from_value::<Self>(snapshot["teamConcurrency"].clone())
            .ok()
            .filter(|policy| policy.validate().is_ok())
            .unwrap_or_default()
    }

    pub(super) fn cooling(self, member: &Member) -> bool {
        self != Self::Unlimited && backoff::cooling(&Account::of(&member.request))
    }
}

impl Workflow {
    pub(super) fn remaining_slots(&self) -> usize {
        match self.spec.team.concurrency {
            Concurrency::Custom { limit } => limit.saturating_sub(self.active.len()),
            _ => usize::MAX,
        }
    }
}

// Only a terminal error from the executor can signal rate limiting here.
// An assistant mentioning a 429 in ordinary text is not a provider failure.
pub(super) fn rate_limited(
    tx: &Transaction<'_>,
    run: &str,
    member: &Member,
) -> Result<bool, String> {
    let raw: Option<String> = tx.query_row(
        "SELECT data FROM host_events WHERE command_id=?1 AND kind='agent.done' ORDER BY sequence DESC LIMIT 1",
        [run], |r| r.get(0),
    ).optional().map_err(crate::host_queue::database)?;
    let Some(data) = raw.and_then(|raw| serde_json::from_str::<Value>(&raw).ok()) else {
        return Ok(false);
    };
    let error = data["error"]
        .as_str()
        .unwrap_or_default()
        .to_ascii_lowercase();
    if ![
        "http 429",
        "status 429",
        "429 too many requests",
        "rate_limit_error",
        "rate limit exceeded",
        "rate limit reached",
    ]
    .iter()
    .any(|marker| error.contains(marker))
    {
        return Ok(false);
    }
    let account = Account::of(&member.request);
    if !backoff::cooling(&account) {
        backoff::record(account, None);
    }
    Ok(true)
}

// Read a system pressure signal before entering the SQLite write transaction.
// An unavailable probe must not invent a capacity limit.
#[cfg(target_os = "macos")]
pub(super) fn memory_pressure() -> bool {
    let mut level: libc::c_int = 0;
    let mut len = std::mem::size_of_val(&level);
    // SAFETY: sysctl writes at most len bytes to the local integer. Passing a
    // null new-value pointer makes this a read-only query.
    let status = unsafe {
        libc::sysctlbyname(
            c"kern.memorystatus_vm_pressure_level".as_ptr(),
            std::ptr::addr_of_mut!(level).cast(),
            &mut len,
            std::ptr::null_mut(),
            0,
        )
    };
    // Darwin reports normal=1, warning=2 or critical=4.
    status == 0 && matches!(level, 2 | 4)
}

#[cfg(target_os = "windows")]
pub(super) fn memory_pressure() -> bool {
    use windows_sys::Win32::{
        Foundation::CloseHandle,
        System::Memory::{
            CreateMemoryResourceNotification, LowMemoryResourceNotification,
            QueryMemoryResourceNotification,
        },
    };
    // SAFETY: the handle is checked before use, closed once and never retained.
    unsafe {
        let handle = CreateMemoryResourceNotification(LowMemoryResourceNotification);
        if handle.is_null() {
            return false;
        }
        let mut low = 0;
        let ok = QueryMemoryResourceNotification(handle, &mut low);
        CloseHandle(handle);
        ok != 0 && low != 0
    }
}

#[cfg(target_os = "linux")]
pub(super) fn memory_pressure() -> bool {
    std::fs::read_to_string("/proc/meminfo").is_ok_and(|text| linux_low_memory(&text))
}

#[cfg(any(target_os = "linux", test))]
fn linux_low_memory(text: &str) -> bool {
    let kib = |key| {
        text.lines().find_map(|line| {
            line.strip_prefix(key)?
                .split_whitespace()
                .next()?
                .parse::<u64>()
                .ok()
        })
    };
    matches!((kib("MemAvailable:"), kib("MemTotal:")), (Some(free), Some(total))
        if total > 0 && free < 512 * 1024 && free.saturating_mul(20) < total)
}

#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
pub(super) fn memory_pressure() -> bool {
    false
}

#[cfg(test)]
#[test]
fn linux_uses_reclaimable_memory_and_requires_both_relative_and_absolute_pressure() {
    assert!(linux_low_memory(
        "MemTotal: 8000000 kB\nMemAvailable: 120000 kB"
    ));
    assert!(!linux_low_memory(
        "MemTotal: 1000000 kB\nMemAvailable: 120000 kB"
    ));
    assert!(!linux_low_memory(
        "MemTotal: 64000000 kB\nMemAvailable: 900000 kB"
    ));
    assert!(!linux_low_memory("MemTotal: 8000000 kB\nMemFree: 100 kB"));
    assert!(!linux_low_memory(""));
}
