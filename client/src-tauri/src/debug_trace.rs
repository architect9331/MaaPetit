//! Bounded, process-local replay buffer. The task thread never waits on a webview.
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    collections::VecDeque,
    sync::{
        atomic::{AtomicBool, Ordering},
        LazyLock, Mutex,
    },
    time::{SystemTime, UNIX_EPOCH},
};

static ENABLED: AtomicBool = AtomicBool::new(false);
static TRACE: LazyLock<Mutex<Trace>> = LazyLock::new(Mutex::default);
const CAP: usize = 2048;
const BYTE_CAP: usize = 2 * 1024 * 1024;

#[derive(Default)]
struct Trace {
    next: u64,
    entries: VecDeque<(usize, Value)>,
    bytes: usize,
    incidents: crate::debug_incidents::Capture,
}

impl Trace {
    fn append(&mut self, mut event: Value) {
        if !event.is_object() {
            return;
        }
        self.next += 1;
        event["cursor"] = self.next.into();
        event["at"] = json!(SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64);
        // Limit serialized payload, independent of the number of nested HUD fields.
        let mut size = serde_json::to_vec(&event).unwrap_or_default().len();
        if size > 16384 {
            event = json!({"cursor":self.next,"at":event["at"],"truncated":true,
                "level":"warning","message":"Oversized event","original_bytes":size});
            size = serde_json::to_vec(&event).unwrap_or_default().len();
        }
        while self.entries.len() >= CAP || self.bytes + size > BYTE_CAP {
            if let Some((old, _)) = self.entries.pop_front() {
                self.bytes -= old;
            } else {
                break;
            }
        }
        self.bytes += size;
        self.entries.push_back((size, event));
        self.incidents.record(&self.entries);
    }

    fn read(&self, after: u64) -> Page {
        let base = self.next - self.entries.len() as u64;
        let start = after.clamp(base, self.next);
        let events: Vec<_> = self
            .entries
            .range((start - base) as usize..)
            .take(256)
            .map(|(_, event)| event.clone())
            .collect();
        Page {
            cursor: start + events.len() as u64,
            missing: base.saturating_sub(after),
            events,
            oldest: base + 1,
            bytes: self.bytes,
        }
    }
}

#[derive(Serialize)]
pub(crate) struct Page {
    cursor: u64,
    missing: u64,
    events: Vec<Value>,
    oldest: u64,
    bytes: usize,
}

pub(crate) fn enable(active: bool) {
    let mut trace = TRACE.lock().unwrap();
    ENABLED.store(active, Ordering::Release);
    if !active {
        *trace = Trace::default();
    }
}

pub(crate) fn active() -> bool {
    ENABLED.load(Ordering::Acquire)
}

pub(crate) fn push(entry: &Value) {
    if !active() || !entry.is_object() {
        return;
    }
    let mut trace = TRACE.lock().unwrap();
    if active() {
        trace.append(entry.clone());
    }
}

pub(crate) fn callback(instance: Option<&str>, message: &str, details: &str) {
    if !active() {
        return;
    }
    // Never copy callback payloads wholesale: they can include OCR, credentials and custom args.
    let data = serde_json::from_str::<Value>(details).unwrap_or_default();
    let mut event = json!({"source":"Maa", "instance":instance, "message":message});
    for key in [
        "task_id",
        "node_id",
        "action_id",
        "reco_id",
        "recognition_id",
        "duration",
        "elapsed",
        "status",
        "code",
        "box",
        "score",
        "threshold",
        "cost",
        "controller_id",
    ] {
        if let Some(value) = data.get(key) {
            if value.is_number()
                || value.is_boolean()
                || value
                    .as_array()
                    .is_some_and(|a| a.len() == 4 && a.iter().all(Value::is_number))
            {
                event[key] = value.clone();
            }
        }
    }
    if let Some(error) = data["error"].as_str() {
        event["error"] = error.chars().take(1200).collect::<String>().into();
        if !error.is_empty() && message != "Node.Recognition.Failed" {
            event["level"] = json!("error");
        }
        event["truncated"] = json!(error.chars().count() > 1200);
    }
    for key in [
        "name",
        "entry",
        "node",
        "action",
        "recognition",
        "algorithm",
    ] {
        if let Some(value) = data[key].as_str() {
            event[key] = value.chars().take(160).collect::<String>().into();
        }
    }
    push(&event);
}

#[tauri::command]
pub(crate) fn read_debug_trace(window: tauri::Window, after: u64) -> Result<Page, String> {
    if window.label() != "debug-overlay" {
        return Err("debug overlay only".into());
    }
    Ok(TRACE.lock().unwrap().read(after))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn payload_budget_evicts_long_events_before_count_limit() {
        let mut trace = Trace::default();
        for _ in 0..500 {
            trace.append(json!({"message":"x".repeat(8000)}));
        }
        assert!(trace.bytes <= BYTE_CAP);
        assert!(trace.read(0).missing > 0);
        trace.append(json!({"message":"x".repeat(20000)}));
        assert_eq!(trace.read(500).events[0]["truncated"], true);
    }

    #[test]
    fn cursor_reports_eviction_and_never_replays_a_page() {
        let mut trace = Trace::default();
        for n in 0..CAP + 3 {
            trace.append(json!({"n":n}));
        }
        let first = trace.read(0);
        assert_eq!(first.missing, 3);
        assert_eq!(first.events[0]["n"], 3);
        assert_eq!(first.events.len(), 256);
        let second = trace.read(first.cursor);
        assert_eq!(second.events[0]["n"], 259);
        assert_eq!(second.missing, 0);
        assert!(trace.read(trace.next).events.is_empty());
    }
}
