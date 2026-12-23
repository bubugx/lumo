//! Short-lived admission hints for the team scheduler. Never store credentials,
//! prompts or response bodies here. The provider CLI owns in-flight retries.
use crate::types::RunRequest;
use std::{
    collections::HashMap,
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};

#[derive(Clone, Debug, Eq, Hash, PartialEq)]
pub(crate) enum Account {
    Profile(String),
    Native(String, Option<String>),
}

impl Account {
    pub(crate) fn of(request: &RunRequest) -> Self {
        match &request.profile {
            Some(profile) => Self::Profile(profile.id.clone()),
            None => Self::Native(request.agent.id.clone(), request.agent.instance_id.clone()),
        }
    }
}

#[derive(Default)]
struct Backoff {
    until: HashMap<Account, (Instant, u32)>,
}

impl Backoff {
    fn record(&mut self, account: Account, seconds: Option<u64>, now: Instant) {
        self.until.retain(|_, (until, _)| {
            now.saturating_duration_since(*until) < Duration::from_secs(60)
        });
        let (last, count) = self.until.get(&account).copied().unwrap_or((now, 0));
        let delay = seconds.unwrap_or(5 << count.min(4)).clamp(1, 3600);
        self.until.insert(
            account,
            (
                last.max(now + Duration::from_secs(delay)),
                count.saturating_add(1),
            ),
        );
    }

    fn cooling(&self, account: &Account, now: Instant) -> bool {
        self.until
            .get(account)
            .is_some_and(|(until, _)| *until > now)
    }
}

fn registry() -> &'static Mutex<Backoff> {
    static REGISTRY: OnceLock<Mutex<Backoff>> = OnceLock::new();
    REGISTRY.get_or_init(Default::default)
}

pub(crate) fn record(account: Account, seconds: Option<u64>) {
    registry()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .record(account, seconds, Instant::now());
}

pub(crate) fn cooling(account: &Account) -> bool {
    registry()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .cooling(account, Instant::now())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn account_local_retry_after_expires_and_later_signals_never_shorten_it() {
        let mut state = Backoff::default();
        let now = Instant::now();
        let a = Account::Profile("a".into());
        state.record(a.clone(), Some(20), now);
        state.record(a.clone(), Some(2), now);
        assert!(state.cooling(&a, now + Duration::from_secs(19)));
        assert!(!state.cooling(&a, now + Duration::from_secs(20)));
        assert!(!state.cooling(&Account::Profile("b".into()), now));
        assert!(!state.cooling(&Account::Native("a".into(), None), now));
    }

    #[test]
    fn repeated_rejections_back_off_and_a_quiet_period_resets_the_delay() {
        let mut state = Backoff::default();
        let now = Instant::now();
        let a = Account::Native("agent".into(), Some("instance".into()));
        let time = |seconds| now + Duration::from_secs(seconds);
        state.record(a.clone(), None, now);
        assert!(!state.cooling(&a, time(5)));
        state.record(a.clone(), None, time(6));
        assert!(state.cooling(&a, time(15)));
        assert!(!state.cooling(&a, time(16)));
        state.record(a.clone(), None, time(80));
        assert!(!state.cooling(&a, time(85)));
    }
}

#[cfg(test)]
pub(crate) fn expire_for_test(account: Account) {
    registry().lock().unwrap().until.remove(&account);
}
