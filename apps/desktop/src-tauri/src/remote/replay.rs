//! Keep every accepted nonce until its authenticated message expires.
//! A full live window fails closed; traffic from older windows is pruned.
use std::collections::HashMap;
#[derive(Default)]
pub struct ReplayWindow {
    entries: HashMap<String, u64>,
    next_prune: u64,
}
impl ReplayWindow {
    pub fn accept(&mut self, nonce: String, time: u64, now: u64) -> Result<bool, String> {
        if now >= self.next_prune {
            self.entries.retain(|_, expiry| *expiry >= now);
            self.next_prune = now.saturating_add(1_000);
        }
        if self
            .entries
            .get(&nonce)
            .is_some_and(|expiry| *expiry >= now)
        {
            return Ok(false);
        }
        if self.entries.len() >= 8192 {
            self.entries.retain(|_, expiry| *expiry >= now);
            if self.entries.len() >= 8192 {
                return Err("连接消息窗口已满，正在更新连接".into());
            }
        }
        self.entries.insert(nonce, time.saturating_add(120_000));
        Ok(true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn long_lived_connections_expire_history_but_keep_fresh_nonces() {
        let mut seen = ReplayWindow::default();
        for n in 0..10000u64 {
            let now = 1_000_000 + n * 50;
            assert!(seen.accept(n.to_string(), now, now).unwrap());
        }
        assert!(seen.entries.len() < 8192);
        assert!(!seen.accept("9999".into(), 1_499_950, 1_500_000).unwrap());
    }
    #[test]
    fn future_timestamps_remain_protected_until_their_actual_expiry() {
        let mut seen = ReplayWindow::default();
        assert!(seen.accept("future".into(), 120_000, 0).unwrap());
        assert!(!seen.accept("future".into(), 120_000, 180_000).unwrap());
        assert!(!seen.accept("future".into(), 120_000, 240_000).unwrap());
        assert!(seen.accept("future".into(), 240_001, 240_001).unwrap());
    }
    #[test]
    fn more_than_4096_fresh_packets_work_but_full_live_window_fails_closed() {
        let mut seen = ReplayWindow::default();
        for n in 0..8192 {
            assert!(seen.accept(n.to_string(), 1000, 1000).unwrap());
        }
        assert!(seen.accept("overflow".into(), 1000, 1000).is_err());
        assert!(!seen.accept("0".into(), 1000, 1000).unwrap());
    }
}
