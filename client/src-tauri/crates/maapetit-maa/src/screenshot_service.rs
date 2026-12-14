//! One capture worker per subscribed instance. Removing the stream cancels its worker.
use crate::commands::types::MaaState;
use std::{
    collections::HashMap,
    sync::{Arc, Weak},
    time::{Duration, Instant},
};
use tokio::task::JoinHandle;

const TTL: Duration = Duration::from_secs(30);
const MIN_INTERVAL: Duration = Duration::from_millis(100);

struct Subscriber {
    interval: Duration,
    updated: Instant,
}

pub(crate) struct Stream {
    subscribers: HashMap<String, Subscriber>,
    worker: JoinHandle<()>,
}

impl Drop for Stream {
    fn drop(&mut self) {
        self.worker.abort();
    }
}

impl Stream {
    fn interval(&mut self, now: Instant) -> Option<Duration> {
        self.subscribers
            .retain(|_, sub| now.duration_since(sub.updated) < TTL);
        self.subscribers.values().map(|sub| sub.interval).min()
    }
}

/// Renewal replaces the previous interval for the same subscriber.
pub fn screenshot_subscribe(
    state: Arc<MaaState>,
    instance_id: String,
    subscriber_id: String,
    interval_ms: u64,
) -> Result<(), String> {
    let handle = tokio::runtime::Handle::try_current().map_err(|e| e.to_string())?;
    let mut instances = state.instances.lock().map_err(|e| e.to_string())?;
    let instance = instances
        .get_mut(&instance_id)
        .ok_or("Instance not found")?;
    if !instance.controller.as_ref().is_some_and(|c| c.connected()) {
        return Err("Controller not connected".into());
    }
    let stream = instance.stream.get_or_insert_with(|| Stream {
        subscribers: HashMap::new(),
        worker: handle.spawn(capture(Arc::downgrade(&state), instance_id)),
    });
    stream.subscribers.insert(
        subscriber_id,
        Subscriber {
            interval: Duration::from_millis(interval_ms).max(MIN_INTERVAL),
            updated: Instant::now(),
        },
    );
    Ok(())
}

pub fn screenshot_unsubscribe(
    state: &MaaState,
    instance_id: &str,
    subscriber_id: &str,
) -> Result<(), String> {
    let mut instances = state.instances.lock().map_err(|e| e.to_string())?;
    if let Some(instance) = instances.get_mut(instance_id) {
        if let Some(stream) = &mut instance.stream {
            stream.subscribers.remove(subscriber_id);
            if stream.subscribers.is_empty() {
                instance.stream = None;
            }
        }
    }
    Ok(())
}

async fn capture(state: Weak<MaaState>, id: String) {
    let mut last = None;
    while let Some(delay) = tick(&state, &id, &mut last) {
        tokio::time::sleep(delay).await;
    }
}

fn tick(state: &Weak<MaaState>, id: &str, last: &mut Option<Instant>) -> Option<Duration> {
    let state = state.upgrade()?;
    let mut instances = state.instances.lock().ok()?;
    let instance = instances.get_mut(id)?;
    let stream = instance.stream.as_mut()?;
    // A cancelled worker may already be waiting on the lock when the ID is reused.
    if stream.worker.id() != tokio::task::id() {
        return None;
    }
    let now = Instant::now();
    let controller = instance.controller.as_ref().filter(|c| c.connected());
    let (Some(interval), Some(controller)) = (stream.interval(now), controller) else {
        instance.stream = None;
        return None;
    };
    if let Some(previous) = last {
        let remaining = interval.saturating_sub(now.duration_since(*previous));
        if !remaining.is_zero() {
            return Some(remaining.min(TTL));
        }
    }
    if !instance.tasker.as_ref().is_some_and(|t| t.running()) {
        let _ = controller.post_screencap();
    }
    *last = Some(now);
    Some(interval.min(TTL))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn disconnected_instances_never_start_workers() {
        let state = Arc::new(MaaState::default());
        let subscribe = || screenshot_subscribe(Arc::clone(&state), "i".into(), "s".into(), 100);
        assert!(subscribe().is_err());
        assert!(state.instances.lock().unwrap().is_empty());
        crate::create_instance(&state, "i").unwrap();
        assert!(subscribe().is_err());
        assert!(state.instances.lock().unwrap()["i"].stream.is_none());
    }

    #[tokio::test]
    async fn last_unsubscribe_cancels_the_worker_and_expired_rates_are_ignored() {
        let state = MaaState::default();
        crate::create_instance(&state, "i").unwrap();
        let worker = tokio::spawn(std::future::pending());
        let handle = worker.abort_handle();
        let now = Instant::now();
        let mut stream = Stream {
            worker,
            subscribers: HashMap::from([
                (
                    "idle".into(),
                    Subscriber {
                        interval: MIN_INTERVAL,
                        updated: now,
                    },
                ),
                (
                    "live".into(),
                    Subscriber {
                        interval: Duration::from_secs(1),
                        updated: now + MIN_INTERVAL,
                    },
                ),
            ]),
        };
        assert_eq!(stream.interval(now + MIN_INTERVAL), Some(MIN_INTERVAL));
        assert_eq!(stream.interval(now + TTL), Some(Duration::from_secs(1)));
        state.instances.lock().unwrap().get_mut("i").unwrap().stream = Some(stream);
        screenshot_unsubscribe(&state, "i", "live").unwrap();
        tokio::task::yield_now().await;
        assert!(handle.is_finished());
    }
}
