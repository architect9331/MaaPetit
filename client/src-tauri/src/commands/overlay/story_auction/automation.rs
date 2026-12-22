//! One opt-in worker per desktop. Stories never enter command lines, files or the worker pipe.
use super::{super::win32_overlay::probe_game_window, clipboard, require_main};
use serde::Serialize;
use std::{
    io::{BufRead, BufReader, Write},
    os::windows::process::CommandExt,
    process::{Command, Stdio},
    sync::{
        atomic::{AtomicU8, Ordering},
        mpsc,
    },
    time::{Duration, Instant},
};
use tauri::{ipc::Channel, WebviewWindow};

const IDLE: u8 = 0;
const ACTIVE: u8 = 1;
const STOPPING: u8 = 2;
static STATE: AtomicU8 = AtomicU8::new(IDLE);
const FAILED: &str = "automation";

#[derive(Default, Serialize)]
pub(crate) struct Outcome {
    count: usize,
    pending: bool,
    reason: Option<&'static str>,
}

impl Outcome {
    fn confirm(&mut self) -> Result<(), &'static str> {
        if !self.pending {
            return Err(FAILED);
        }
        self.pending = false;
        self.count += 1;
        Ok(())
    }
}

struct Session;
impl Drop for Session {
    fn drop(&mut self) {
        STATE.store(IDLE, Ordering::Release);
    }
}

pub(super) fn cancel() {
    let _ = STATE.compare_exchange(ACTIVE, STOPPING, Ordering::AcqRel, Ordering::Acquire);
}

#[tauri::command]
pub(crate) fn story_auction_auto_stop(window: WebviewWindow) -> Result<(), &'static str> {
    require_main(&window)?;
    cancel();
    Ok(())
}

fn game() -> Option<usize> {
    probe_game_window()
        .filter(|g| g.is_foreground && !g.minimized && g.client_rect.is_some())
        .map(|g| g.hwnd)
}

fn valid([min, max]: [f64; 2]) -> bool {
    0.5 <= min && min <= max && max <= 60.
}

#[tauri::command]
pub(crate) async fn story_auction_auto_run(
    window: WebviewWindow,
    lines: Vec<String>,
    solo: [f64; 2],
    free: [f64; 2],
    events: Channel<String>,
) -> Result<Outcome, &'static str> {
    require_main(&window)?;
    if !valid(solo) || !valid(free) || lines.is_empty() {
        return Err(FAILED);
    }
    let hwnd = game().ok_or_else(|| {
        log::info!("Story auction: shortcut outside game");
        "background"
    })?;
    STATE
        .compare_exchange(IDLE, ACTIVE, Ordering::AcqRel, Ordering::Acquire)
        .map_err(|_| FAILED)?;
    let session = Session;
    tauri::async_runtime::spawn_blocking(move || {
        let _session = session;
        log::info!("Story auction: worker starting");
        let result = run(window, hwnd, lines, solo, free, events);
        log::info!(
            "Story auction: worker stopped ({})",
            match &result {
                Ok(outcome) => outcome.reason.unwrap_or("finished"),
                Err(reason) => reason,
            }
        );
        result
    })
    .await
    .map_err(|_| FAILED)?
}

fn run(
    window: WebviewWindow,
    hwnd: usize,
    lines: Vec<String>,
    solo: [f64; 2],
    free: [f64; 2],
    events: Channel<String>,
) -> Result<Outcome, &'static str> {
    let root = maapetit_storage::get_exe_directory().map_err(|_| FAILED)?;
    let python =
        maapetit_maa::resolve_agent_exec_path("./python/python.exe", &root.to_string_lossy());
    let mut command = Command::new(python);
    // A source checkout uses the Maa wheel's own binaries, a package uses maafw/.
    let binaries = root.join("maafw");
    if binaries.is_dir() {
        command.env("MAAFW_BINARY_PATH", binaries);
    }
    let mut child = command
        .creation_flags(0x08000000)
        .args(["-m", "maapetit.agent.story_auction"])
        .arg(hwnd.to_string())
        .args(solo.into_iter().chain(free).map(|s| s.to_string()))
        .current_dir(&root)
        .env("MAAPETIT_ROOT", &root)
        .env("PYTHONUTF8", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| FAILED)?;
    let output = child.stdout.take().ok_or(FAILED)?;
    let (tx, rx) = mpsc::sync_channel(4);
    std::thread::spawn(move || {
        for line in BufReader::new(output).lines().map_while(Result::ok) {
            if tx.send(line).is_err() {
                break;
            }
        }
    });
    let mut outcome = Outcome::default();
    let result = (|| {
        let input = child.stdin.as_mut().ok_or(FAILED)?;
        let start = Instant::now();
        let mut heartbeat = start;
        let mut pasted = false;
        loop {
            let message = match rx.recv_timeout(Duration::from_millis(100)) {
                Ok(message) => message,
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    if STATE.load(Ordering::Acquire) != ACTIVE {
                        break;
                    }
                    if heartbeat.elapsed().as_secs() > 15 {
                        return Err(FAILED);
                    }
                    continue;
                }
                Err(_) => return Err(FAILED),
            };
            heartbeat = Instant::now();
            if message == "sent" {
                outcome.confirm()?;
                pasted = false;
                events.send(message.clone()).map_err(|_| FAILED)?;
                if outcome.count == lines.len() {
                    break;
                }
            }
            if STATE.load(Ordering::Acquire) != ACTIVE || start.elapsed().as_secs() > 300 {
                break;
            }
            if game() != Some(hwnd) {
                return Err("focusLost");
            }
            let reply = match message.as_str() {
                "check" | "sent" => 0,
                "confirming" if pasted && !outcome.pending => {
                    outcome.pending = true;
                    events.send(message).map_err(|_| FAILED)?;
                    0
                }
                _ if message.starts_with("regions:") && message.len() <= 52 => {
                    events.send(message).map_err(|_| FAILED)?;
                    0
                }
                "paused" => break,
                "noTimer" => return Err("noTimer"),
                "inputBlocked" => return Err("inputBlocked"),
                "clipboardChanged" => return Err("clipboardChanged"),
                "pasteFailed" => return Err("pasteFailed"),
                "sendFailed" => return Err("sendFailed"),
                "waiting" | "solo" | "free" => {
                    log::info!("Story auction: {message}");
                    events.send(message).map_err(|_| FAILED)?;
                    0
                }
                "paste" if !pasted => {
                    pasted = true;
                    clipboard::write_for_paste(&window, &lines[outcome.count])?
                }
                _ => return Err(FAILED),
            };
            writeln!(input, "{reply}").map_err(|_| FAILED)?;
        }
        Ok(())
    })();
    // Always reconcile the final position, even if a pause raced a channel event.
    outcome.reason = result.err();
    // EOF stops the worker at the next guard. Allow key-release finally blocks to run.
    drop(child.stdin.take());
    drop(rx);
    for _ in 0..30 {
        if matches!(child.try_wait(), Ok(Some(_))) {
            return Ok(outcome);
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    let _ = child.kill();
    let _ = child.wait();
    Ok(outcome)
}

#[cfg(test)]
mod tests {
    use super::{valid, Outcome};

    #[test]
    fn only_confirmed_lines_advance_the_cursor() {
        let mut outcome = Outcome::default();
        assert!(outcome.confirm().is_err());
        outcome.pending = true;
        assert_eq!(outcome.count, 0);
        outcome.confirm().unwrap();
        assert_eq!(outcome.count, 1);
        assert!(!outcome.pending);
        assert!(outcome.confirm().is_err());
    }

    #[test]
    fn checks_both_ends_of_the_interval() {
        assert!(valid([0.5, 0.5]));
        assert!(valid([1.2, 60.0]));
        for range in [[0., 2.], [3., 2.], [2., 61.], [f64::NAN, 1.]] {
            assert!(!valid(range));
        }
    }
}
