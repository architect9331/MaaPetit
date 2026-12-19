//! Only error snapshots and their immediate aftermath cross the disk boundary.
use serde_json::{json, Value};
use std::{
    collections::{HashMap, VecDeque},
    fs::{self, OpenOptions},
    io::{self, BufRead, BufReader, BufWriter, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{self, SyncSender},
        OnceLock,
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const DAY: u64 = 86_400_000;
const TAIL: u64 = 10_000;
const MAX_FILES: usize = 50;
const MAX_BYTES: u64 = 64 * 1024 * 1024;
static DIR: OnceLock<PathBuf> = OnceLock::new();
static TX: OnceLock<SyncSender<Batch>> = OnceLock::new();
static FAILED: AtomicBool = AtomicBool::new(false);

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

struct Batch {
    name: String,
    events: Vec<Value>,
    create: bool,
}
struct Active {
    name: String,
    until: u64,
    task: Option<u64>,
}
#[derive(Default)]
pub(super) struct Capture {
    active: HashMap<String, Active>,
}

fn is_failure(e: &Value) -> bool {
    if e["outcome"] == "stopped" {
        return false;
    }
    let msg = e["message"].as_str().unwrap_or_default();
    e["level"] == "error"
        || msg == "Tasker.Task.Failed"
        || matches!(
            e["outcome"].as_str(),
            Some("failed" | "timeout" | "exception" | "network_failed")
        )
        || (e["source"] == "Agent"
            && (msg.contains("[ERROR]")
                || msg.contains("[ERR]")
                || msg.starts_with("Traceback (most recent call last)")))
}

impl Capture {
    fn batch(&mut self, entries: &VecDeque<(usize, Value)>) -> Option<Batch> {
        let (_, e) = entries.back()?;
        let at = e["at"].as_u64()?;
        let instance = e["instance"].as_str().unwrap_or_default();
        let task = e["task_id"].as_u64();
        self.active.retain(|_, a| a.until >= at);
        if e["message"] == "Tasker.Task.Starting" {
            self.active.remove(instance);
        }
        if let Some(active) = self.active.get_mut(instance) {
            if task.is_none() || active.task.is_none() || active.task == task {
                if active.task.is_none() {
                    active.task = task;
                }
                return Some(Batch {
                    name: active.name.clone(),
                    events: vec![e.clone()],
                    create: false,
                });
            }
        }
        if !is_failure(e) {
            return None;
        }
        let name = format!(
            "incident-{at}-{}-{}.jsonl",
            std::process::id(),
            e["cursor"].as_u64()?
        );
        let mut events = Vec::new();
        for (_, v) in entries.iter().rev() {
            if v["instance"] != e["instance"] {
                continue;
            }
            let id = v["task_id"].as_u64();
            if task.is_none() && at.saturating_sub(v["at"].as_u64().unwrap_or_default()) > 30000 {
                break;
            }
            if id.is_none() || id == task || task.is_none() {
                events.push(v.clone());
            }
            if v["message"] == "Tasker.Task.Starting" {
                break;
            }
        }
        events.reverse();
        self.active.insert(
            instance.into(),
            Active {
                name: name.clone(),
                until: at + TAIL,
                task,
            },
        );
        Some(Batch {
            name,
            events,
            create: true,
        })
    }

    pub(super) fn record(&mut self, entries: &VecDeque<(usize, Value)>) {
        if let Some(tx) = TX.get() {
            if let Some(batch) = self.batch(entries) {
                if tx.try_send(batch).is_err() {
                    FAILED.store(true, Ordering::Relaxed);
                }
            }
        }
    }
}

/// Whole-word match so `uid` is redacted but `uuid`/`guid`/`guide` are kept.
fn has_word(text: &str, word: &str) -> bool {
    text.match_indices(word).any(|(i, _)| {
        let before = text[..i].chars().next_back();
        let after = text[i + word.len()..].chars().next();
        !before.is_some_and(|c| c.is_ascii_alphanumeric()) && !after.is_some_and(|c| c.is_ascii_alphanumeric())
    })
}

// Don't persist tokens, player identifiers, user paths or arbitrary OCR payloads.
fn sanitize(value: &mut Value) {
    match value {
        Value::Object(obj) => {
            obj.retain(|k, _| {
                let key = k.to_ascii_lowercase();
                ![
                    "token",
                    "password",
                    "authorization",
                    "clipboard",
                    "ocr",
                    "star_code",
                    "cookie",
                    "secret",
                ]
                .iter()
                .any(|word| key.contains(word))
                    && !has_word(&key.replace('_', " "), "uid")
            });
            for v in obj.values_mut() {
                sanitize(v);
            }
        }
        Value::Array(a) => {
            for v in a {
                sanitize(v)
            }
        }
        Value::String(s) => {
            let lower = s.to_lowercase();
            if [
                "token",
                "bearer ",
                "authorization",
                "cookie",
                "password",
                "secret",
                "星空码",
                "兑换码",
                "clipboard",
                "users\\",
                "/users/",
                "/home/",
                "api_key",
                "api-key",
            ]
            .iter()
            .any(|word| lower.contains(word))
                || has_word(&lower, "uid")
            {
                *s = "[redacted]".into();
            }
        }
        _ => {}
    }
}

/// Keep the archive bounded even when a task loops through failures.
fn trim(dir: &Path, reserve: usize) {
    let Ok(list) = inventory(dir, now(), false) else {
        return;
    };
    let mut total = 0u64;
    for (index, (_, name)) in list.iter().enumerate() {
        let size = fs::metadata(dir.join(name)).map(|m| m.len()).unwrap_or(0);
        total += size;
        if index + reserve >= MAX_FILES || total > MAX_BYTES {
            let _ = fs::remove_file(dir.join(name));
        }
    }
}

fn write_batch(dir: &Path, mut batch: Batch) -> io::Result<()> {
    fs::create_dir_all(dir)?;
    if batch.create {
        trim(dir, 1);
    }
    let path = dir.join(batch.name);
    if !batch.create && !fs::symlink_metadata(&path)?.file_type().is_file() {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let file = OpenOptions::new()
        .append(true)
        .create_new(batch.create)
        .open(path)?;
    let mut out = BufWriter::new(file);
    for e in &mut batch.events {
        sanitize(e);
        serde_json::to_writer(&mut out, e)?;
        out.write_all(b"\n")?;
    }
    out.flush()
}

fn timestamp(name: &str) -> Option<u64> {
    let mut parts = name
        .strip_prefix("incident-")?
        .strip_suffix(".jsonl")?
        .split('-');
    let at = parts.next()?.parse().ok()?;
    parts.next()?.parse::<u32>().ok()?;
    parts.next()?.parse::<u64>().ok()?;
    parts.next().is_none().then_some(at)
}

fn inventory(dir: &Path, at: u64, clean: bool) -> io::Result<Vec<(u64, String)>> {
    let mut list = Vec::new();
    if !dir.exists() {
        return Ok(list);
    }
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let name = entry.file_name().to_string_lossy().into_owned();
        let Some(start) = timestamp(&name) else {
            continue;
        };
        if !entry.file_type()?.is_file() {
            continue;
        }
        if at.saturating_sub(start) >= DAY {
            if clean && fs::remove_file(entry.path()).is_err() {
                FAILED.store(true, Ordering::Relaxed);
            }
        } else {
            list.push((start, name));
        }
    }
    list.sort_unstable_by(|a, b| b.cmp(a));
    Ok(list)
}

pub(super) fn start(dir: PathBuf) {
    if DIR.set(dir.clone()).is_err() {
        return;
    }
    let (tx, rx) = mpsc::sync_channel(128);
    let _ = TX.set(tx);
    let started = std::thread::Builder::new()
        .name("debug-incident-writer".into())
        .spawn(move || {
            let mut sweep = Instant::now();
            loop {
                if Instant::now() >= sweep {
                    if inventory(&dir, now(), true).is_err() {
                        FAILED.store(true, Ordering::Relaxed);
                    }
                    sweep = Instant::now() + Duration::from_secs(60);
                }
                match rx.recv_timeout(sweep.saturating_duration_since(Instant::now())) {
                    Ok(batch) => {
                        // A half-written tail must not poison later incidents.
                        if write_batch(&dir, batch).is_err() {
                            FAILED.store(true, Ordering::Relaxed);
                        } else {
                            FAILED.store(false, Ordering::Relaxed);
                        }
                    }
                    Err(mpsc::RecvTimeoutError::Timeout) => {}
                    Err(_) => break,
                }
            }
        });
    if started.is_err() {
        FAILED.store(true, Ordering::Relaxed);
    }
}

#[tauri::command]
pub(crate) async fn debug_incidents(
    window: tauri::Window,
    id: Option<String>,
) -> Result<Value, String> {
    if window.label() != "debug-overlay" {
        return Err("debug overlay only".into());
    }
    let dir = DIR.get().ok_or("unavailable")?.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<Value, String> {
        let list = inventory(&dir, now(), false).map_err(|e| e.to_string())?;
        if let Some(name) = id {
            if !list.iter().any(|(_, k)| k == &name) {
                return Err("expired".into());
            }
            let file = fs::File::open(dir.join(name)).map_err(|e| e.to_string())?;
            let mut events = Vec::new();
            for line in BufReader::new(file).lines() {
                // A torn trailing line from an in-flight write is tolerated.
                let Ok(line) = line else { break };
                let Ok(e) = serde_json::from_str::<Value>(&line) else {
                    continue;
                };
                if e["cursor"].is_u64() && e["at"].is_u64() {
                    events.push(e);
                }
            }
            return Ok(json!(events));
        }
        Ok(json!({"items":list,"failed":FAILED.load(Ordering::Relaxed)}))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn errors_only_scoped_context_and_expiry() {
        let mut capture = Capture::default();
        let mut q = VecDeque::new();
        for i in 0..4 {
            q.push_back((0,json!({"cursor":i,"task_id":4,"at":100+i,"instance":if i==1{"b"}else{"a"},"message":if i==2{"Node.Recognition.Failed"}else{"ok"}})));
            assert!(capture.batch(&q).is_none());
        }
        q.push_back((0,json!({"cursor":4,"task_id":4,"instance":"a","at":104,"level":"error","message":"token=private"})));
        let first = capture.batch(&q).unwrap();
        assert_eq!(first.events.len(), 4);
        let dir = std::env::temp_dir().join(format!("mp-island-{}-{}", std::process::id(), now()));
        let path = dir.join(&first.name);
        write_batch(&dir, first).unwrap();
        q.push_back((
            0,
            json!({"cursor":5,"instance":"a","at":108,"message":"cleanup"}),
        ));
        write_batch(&dir, capture.batch(&q).unwrap()).unwrap();
        let content = fs::read_to_string(&path).unwrap();
        assert!(!content.contains("private"));
        assert!(content.contains("cleanup"));
        let other = dir.join("keep.jsonl");
        fs::write(&other, "keep").unwrap();
        assert_eq!(inventory(&dir, DAY + 103, true).unwrap().len(), 1);
        assert!(inventory(&dir, DAY + 104, true).unwrap().is_empty());
        assert!(!path.exists() && other.exists());
        fs::remove_file(other).unwrap();
        fs::remove_dir(dir).unwrap();
    }
}
