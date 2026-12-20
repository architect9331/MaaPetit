use std::collections::HashMap;
use std::sync::LazyLock;
use std::time::{Duration, Instant};

/// Both queues measure deadlines from the same monotonic origin.
pub(super) fn now() -> Duration {
    static ORIGIN: LazyLock<Instant> = LazyLock::new(Instant::now);
    ORIGIN.elapsed()
}

#[derive(PartialEq)]
pub(super) enum Claim {
    Live,
    Expired,
}

/// Expired requests retain their slot until the timeout task owns the receipt.
/// Callers hold one lock across inspection and removal.
pub(super) struct PendingTable<T> {
    entries: HashMap<String, T>,
    limit: usize,
    ttl: Duration,
    created: fn(&T) -> Duration,
}

impl<T> PendingTable<T> {
    pub(super) fn new(limit: usize, ttl: Duration, created: fn(&T) -> Duration) -> Self {
        Self {
            entries: HashMap::new(),
            limit,
            ttl,
            created,
        }
    }

    pub(super) fn insert(&mut self, id: String, value: T) -> bool {
        if self.entries.len() >= self.limit || self.entries.contains_key(&id) {
            return false;
        }
        self.entries.insert(id, value);
        true
    }

    fn time_left(&self, value: &T, now: Duration) -> Duration {
        ((self.created)(value) + self.ttl).saturating_sub(now)
    }

    pub(super) fn remaining(&self, id: &str, now: Duration) -> Option<Duration> {
        self.entries.get(id).map(|value| self.time_left(value, now))
    }

    pub(super) fn any_live(&self, now: Duration, matches: impl Fn(&T) -> bool) -> bool {
        self.entries
            .values()
            .any(|value| !self.time_left(value, now).is_zero() && matches(value))
    }

    pub(super) fn claim(&mut self, id: &str, now: Duration, owner: Claim) -> Option<T> {
        if self.remaining(id, now)?.is_zero() != (owner == Claim::Expired) {
            return None;
        }
        self.entries.remove(id)
    }

    pub(super) fn get(&self, id: &str) -> Option<&T> {
        self.entries.get(id)
    }
    pub(super) fn get_mut(&mut self, id: &str) -> Option<&mut T> {
        self.entries.get_mut(id)
    }
    pub(super) fn remove(&mut self, id: &str) {
        self.entries.remove(id);
    }
}
