//! Opt-in policy for future ordinary notifications. No timers, I/O or global state.
//! Own one window per run and exact receiver revision. Drop it on revocation or stop.
//! The caller supplies monotonic time and the latest channel cooldown across runs.
use std::{
    collections::BTreeMap,
    time::{Duration, Instant},
};

/// A bounded batch keyed by execution identity. A full window rejects new entries
/// rather than evicting facts and admitting their duplicates.
pub struct NotificationWindow<K, V> {
    delay: Duration,
    deadline: Option<Instant>,
    pending: BTreeMap<K, V>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Admission {
    Queued,
    Duplicate,
    Full,
}

impl<K: Ord, V> NotificationWindow<K, V> {
    pub fn new(delay: Duration) -> Self {
        Self {
            delay: delay.min(Duration::from_secs(300)),
            deadline: None,
            pending: BTreeMap::new(),
        }
    }

    pub fn offer(&mut self, now: Instant, execution: K, value: V) -> Admission {
        if self.pending.contains_key(&execution) {
            return Admission::Duplicate;
        }
        if self.pending.len() >= 128 {
            return Admission::Full;
        }
        self.deadline.get_or_insert_with(|| now + self.delay);
        self.pending.insert(execution, value);
        Admission::Queued
    }

    /// The first event anchors the window. A later event cannot extend it.
    /// Apply the strictest recipient deadline without consuming a quota here.
    pub fn take_due(&mut self, now: Instant, allowed_at: Instant) -> Option<BTreeMap<K, V>> {
        if now < self.deadline?.max(allowed_at) {
            return None;
        }
        self.deadline = None;
        Some(std::mem::take(&mut self.pending))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn merges_unique_executions_and_honours_the_recipient_deadline() {
        let t = Instant::now();
        let minute = Duration::from_secs(60);
        let mut window = NotificationWindow::new(minute);
        for id in 1..=3 {
            assert_eq!(
                window.offer(t + Duration::from_secs(id - 1), id, "same"),
                Admission::Queued
            );
        }
        assert_eq!(window.offer(t, 1, "duplicate"), Admission::Duplicate);
        assert_eq!(window.take_due(t, t), None);
        assert_eq!(window.take_due(t + minute, t + minute * 2), None);
        assert_eq!(
            window
                .take_due(t + minute * 2, t + minute * 2)
                .unwrap()
                .into_values()
                .collect::<Vec<_>>(),
            ["same"; 3]
        );
        assert!(window.take_due(t + minute * 2, t).is_none());
    }

    #[test]
    fn capacity_delay_and_ownership_are_bounded() {
        let t = Instant::now();
        let mut first = NotificationWindow::new(Duration::MAX);
        let mut second = NotificationWindow::new(Duration::ZERO);
        for id in 0..128 {
            assert_eq!(first.offer(t, id, ()), Admission::Queued);
        }
        assert_eq!(first.offer(t, 128, ()), Admission::Full);
        assert_eq!(second.offer(t, 0, ()), Admission::Queued);
        assert_eq!(second.take_due(t, t).unwrap().len(), 1);
        assert_eq!(
            first
                .take_due(t + Duration::from_secs(300), t)
                .unwrap()
                .len(),
            128
        );
    }
}
