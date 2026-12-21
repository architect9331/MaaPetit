//! Bounded dedupe for inbound command messages.
//!
//! QQ may redeliver an event and WeChat may replay a poll batch after a
//! reconnect. The gateway remembers recent channel-message identities so a
//! duplicate start/stop command is executed at most once.

use std::collections::{HashMap, VecDeque};
use std::sync::{LazyLock, Mutex};
use std::time::Duration;
use tokio::time::Instant;

const TTL: Duration = Duration::from_secs(300);
const LIMIT: usize = 256;

#[derive(Default)]
struct Seen {
    entries: HashMap<String, Instant>,
    order: VecDeque<String>,
}

impl Seen {
    fn prune(&mut self, now: Instant) {
        while let Some(key) = self.order.front() {
            let Some(seen_at) = self.entries.get(key).copied() else {
                self.order.pop_front();
                continue;
            };
            if now.saturating_duration_since(seen_at) < TTL {
                break;
            }
            let key = self.order.pop_front().unwrap_or_default();
            self.entries.remove(&key);
        }
    }

    fn claim(&mut self, key: &str) -> bool {
        let now = Instant::now();
        self.prune(now);
        if self.entries.contains_key(key) {
            return false;
        }
        self.entries.insert(key.to_string(), now);
        self.order.push_back(key.to_string());
        while self.entries.len() > LIMIT {
            if let Some(oldest) = self.order.pop_front() {
                self.entries.remove(&oldest);
            } else {
                break;
            }
        }
        true
    }
}

static SEEN: LazyLock<Mutex<Seen>> = LazyLock::new(|| Mutex::new(Seen::default()));

/// Returns true for the first occurrence of an inbound message identity.
/// Messages without an identity are not deduplicated.
pub fn claim_inbound(channel: &str, id: &str) -> bool {
    let id = id.trim();
    if id.is_empty() {
        return true;
    }
    let key = format!("{channel}:{id}");
    SEEN.lock().ok().is_none_or(|mut seen| seen.claim(&key))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test(start_paused = true)]
    async fn duplicate_inbound_message_is_rejected_until_ttl() {
        let mut seen = Seen::default();
        assert!(seen.claim("qq:m1"));
        tokio::time::advance(Duration::from_millis(299_999)).await;
        assert!(!seen.claim("qq:m1"));
        assert!(seen.claim("wechat:m1"));
        tokio::time::advance(Duration::from_millis(1)).await;
        assert!(seen.claim("qq:m1"));
        assert!(!seen.claim("wechat:m1"));
    }

    #[tokio::test(start_paused = true)]
    async fn dedupe_keeps_a_bounded_window() {
        let mut seen = Seen::default();
        for index in 0..256 {
            assert!(seen.claim(&format!("qq:{index}")));
        }
        assert!(!seen.claim("qq:0"));
        assert!(seen.claim("qq:256"));
        assert!(!seen.claim("qq:1"));
        assert!(seen.claim("qq:0"));
    }

    #[test]
    fn missing_identity_is_not_deduplicated() {
        assert!(claim_inbound("qq", ""));
        assert!(claim_inbound("qq", "   "));
    }
}
