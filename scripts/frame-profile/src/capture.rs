//! Own ETW sessions only for the measurement window. Preserve raw inputs for re-export.
use crate::cdp::Page;
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use std::{
    ffi::OsString,
    fs,
    os::windows::ffi::OsStringExt,
    path::{Path, PathBuf},
    process::{Child, Command},
    thread::sleep,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use windows_sys::Win32::{
    Foundation::{CloseHandle, HWND, RECT},
    System::Performance::{QueryPerformanceCounter, QueryPerformanceFrequency},
    System::Threading::{
        OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW,
    },
    UI::{
        HiDpi::{DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2, SetThreadDpiAwarenessContext},
        WindowsAndMessaging::{
            GetWindowRect, GetWindowThreadProcessId, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOZORDER,
            SetWindowPos,
        },
    },
};

#[derive(Serialize, Deserialize)]
pub struct Target {
    pub hwnd: isize,
    pub app: u32,
    pub app_path: Option<PathBuf>,
    pub renderer: u32,
    pub gpu: u32,
    pub browser: u32,
    pub dwm: u32,
    pub edge: String,
}

// Get-Process.Path can be empty when the desktop app runs elevated.
fn executable_path(pid: u32) -> Option<PathBuf> {
    let mut buffer = vec![0u16; 32768];
    let mut len = buffer.len() as u32;
    // SAFETY: the handle is used only while open, and len bounds the writable UTF-16 buffer.
    let success = unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return None;
        }
        let ok = QueryFullProcessImageNameW(handle, 0, buffer.as_mut_ptr(), &mut len);
        CloseHandle(handle);
        ok
    };
    (success != 0).then(|| OsString::from_wide(&buffer[..len as usize]).into())
}

impl Target {
    /// Resolve one MaaPetit process and its own WebView subprocesses.
    fn find() -> Result<Self> {
        let query = r#"
$ErrorActionPreference='Stop'
$apps=@(Get-Process mxu | Where-Object {$_.SessionId -eq (Get-Process -Id $PID).SessionId -and $_.MainWindowHandle})
if($env:PROFILE_PID){$apps=@($apps|Where-Object Id -eq ([int]$env:PROFILE_PID))}
if($apps.Count -ne 1){throw 'Expected one mxu window, set PROFILE_PID to select one'}
$a=$apps[0]
$all=Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'"
$b=$all|Where-Object ParentProcessId -eq $a.Id|Select-Object -First 1
$child=$all|Where-Object ParentProcessId -eq $b.ProcessId
$gpu=$child|Where-Object CommandLine -match 'type=gpu-process'|Select-Object -First 1
$r=$child|Where-Object CommandLine -match 'type=renderer'|Sort-Object WorkingSetSize -Descending|Select-Object -First 1
$d=Get-CimInstance Win32_Process -Filter "Name='dwm.exe'"|Where-Object SessionId -eq $a.SessionId|Sort-Object WorkingSetSize -Descending|Select-Object -First 1
@{hwnd=$a.MainWindowHandle.ToInt64();app=$a.Id;browser=$b.ProcessId;gpu=$gpu.ProcessId;renderer=$r.ProcessId;dwm=$d.ProcessId;edge=(Join-Path (Split-Path $b.ExecutablePath) msedge.dll)}|ConvertTo-Json -Compress
"#;
        let out = Command::new("pwsh")
            .args(["-NoProfile", "-Command", query])
            .output()?;
        ensure!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        let mut target: Self = serde_json::from_slice(&out.stdout)?;
        target.app_path = executable_path(target.app);
        if let Some(path) = &target.app_path {
            eprintln!("Host executable: {}", path.display());
        }
        Ok(target)
    }
}

/// Microseconds on the Windows performance counter clock.
fn now() -> i64 {
    let (mut ticks, mut freq) = (0, 0);
    // SAFETY: both output pointers point to initialized i64 locals.
    unsafe {
        QueryPerformanceCounter(&mut ticks);
        QueryPerformanceFrequency(&mut freq);
    }
    (i128::from(ticks) * 1_000_000 / i128::from(freq)) as i64
}

#[derive(Serialize, Deserialize)]
struct Frontend {
    vite_client: bool,
    entry: Option<String>,
}

#[derive(Serialize, Deserialize)]
pub struct Run {
    frontend: Option<Frontend>,
    #[serde(default)]
    pub timing_only: bool,
    #[serde(default)]
    pub stall_ms: Option<u8>,
    pub target: Target,
    pub epoch_us: i64,
    pub start: i64,
    pub end: i64,
    pub inputs: Vec<(i64, i32)>,
    pub scenario: String,
}

struct Session(&'static str);
impl Session {
    fn start(name: &'static str, args: &[&str], file: &Path) -> Result<Self> {
        let status = Command::new("sudo")
            .arg("xperf")
            .args(args)
            .arg("-f")
            .arg(file)
            .status()?;
        ensure!(status.success(), "could not start {name} ETW session");
        Ok(Self(name))
    }
}
impl Drop for Session {
    fn drop(&mut self) {
        let mut stop = Command::new("sudo");
        stop.args(["xperf", "-stop"]);
        if !self.0.is_empty() {
            stop.arg(self.0);
        }
        if !stop.status().is_ok_and(|s| s.success()) {
            eprintln!("Check ETW session {}", self.0)
        }
    }
}
fn present(dir: &Path, name: &str, pid: u32, seconds: u64) -> Result<Child> {
    let exe = std::env::var_os("PRESENTMON")
        .context("set PRESENTMON to the PresentMon console executable")?;
    Ok(Command::new(exe)
        .arg("--process_id")
        .arg(pid.to_string())
        .args(["--v1_metrics", "--qpc_time_ms", "--timed"])
        .arg(seconds.to_string())
        .args(["--terminate_after_timed", "--session_name"])
        .arg(format!("Maa-{name}-{}", std::process::id()))
        .arg("--output_file")
        .arg(dir.join(format!("{name}.csv")))
        .arg("--no_console_stats")
        .spawn()?)
}

/// Validated native window. Restore the original dimensions even on capture failure.
struct Window(HWND, RECT);
impl Window {
    fn open(t: &Target) -> Result<Self> {
        let h = t.hwnd as HWND;
        let mut r = RECT::default();
        let mut owner = 0;
        // SAFETY: validate the OS-provided HWND and use live output buffers.
        unsafe {
            SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
            GetWindowThreadProcessId(h, &mut owner);
            ensure!(
                owner == t.app && GetWindowRect(h, &mut r) != 0,
                "MaaPetit window changed"
            )
        }
        Ok(Self(h, r))
    }
    fn set(&self, w: i32) -> Result<()> {
        // SAFETY: the HWND was checked above. Do not move, focus or reorder windows.
        ensure!(
            unsafe {
                SetWindowPos(
                    self.0,
                    std::ptr::null_mut(),
                    0,
                    0,
                    w,
                    self.1.bottom - self.1.top,
                    SWP_NOACTIVATE | SWP_NOZORDER | SWP_NOMOVE,
                )
            } != 0,
            "resize failed"
        );
        Ok(())
    }
}
impl Drop for Window {
    fn drop(&mut self) {
        let _ = self.set(self.1.right - self.1.left);
    }
}

pub fn record(dir: &Path, scenario: String, port: u16) -> Result<()> {
    ensure!(
        matches!(
            scenario.as_str(),
            "resize" | "pressure" | "stall" | "step" | "sidebar" | "manual"
        ),
        "expected resize, pressure, stall, step, sidebar or manual"
    );
    let stall_ms = if scenario == "stall" {
        let ms = std::env::var("PROFILE_STALL_MS")
            .unwrap_or_else(|_| "12".into())
            .parse::<u8>()?;
        ensure!((1..=50).contains(&ms), "PROFILE_STALL_MS must be 1..=50");
        Some(ms)
    } else {
        None
    };
    let target = Target::find()?;
    let mut page = Page::open(port)?;
    let scale: f64 = page.eval("devicePixelRatio")?;
    ensure!(
        page.eval::<bool>(
            "['localhost','tauri.localhost'].includes(location.hostname) && !!window.__TAURI__"
        )?,
        "wrong page"
    );
    let frontend: Frontend = page.eval(
        r#"(() => {
            const paths = Array.from(document.querySelectorAll('script[type="module"][src]'))
                .map(s => new URL(s.src))
                .filter(u => u.origin === location.origin)
                .map(u => u.pathname);
            return {
                vite_client: paths.includes('/@vite/client'),
                entry: paths.find(p => p.startsWith('/src/') || p.startsWith('/assets/')) ?? null
            };
        })()"#,
    )?;
    eprintln!("Frontend: {}", serde_json::to_string(&frontend)?);
    fs::create_dir(dir)?;
    let window = Window::open(&target)?;
    let mut gpu = present(dir, "app", target.gpu, 9)?;
    let mut dwm = present(dir, "desktop", target.dwm, 9)?;
    let timing_only = std::env::var_os("PROFILE_TIMING_ONLY").is_some();
    let sessions = if timing_only {
        None
    } else {
        Some(system_sessions(dir)?)
    };
    page.start(timing_only, stall_ms)?;
    let epoch_us = SystemTime::now().duration_since(UNIX_EPOCH)?.as_micros() as i64 - now();
    let start = now();
    let mut inputs = Vec::new();
    match scenario.as_str() {
        "manual" => sleep(Duration::from_secs(4)),
        "sidebar" => {
            page.eval::<()>(r#"(async()=>{for(let i=0;i<8;i++){document.querySelector('button[aria-label$="侧边栏"]').click();await new Promise(r=>setTimeout(r,440))}})()"#)?;
        }
        _ => {
            inputs = resize(
                &window,
                scale,
                scenario == "step",
                if scenario == "pressure" { 4 } else { 1 },
            )?;
        }
    }
    sleep(Duration::from_millis(250));
    let run = Run {
        frontend: Some(frontend),
        timing_only,
        stall_ms,
        target,
        epoch_us,
        start,
        end: now(),
        scenario,
        inputs,
    };
    fs::write(dir.join("run.json"), serde_json::to_vec_pretty(&run)?)?;
    drop(sessions);
    page.stop(dir, timing_only)?;
    drop(window);
    ensure!(
        gpu.wait()?.success() && dwm.wait()?.success(),
        "PresentMon failed"
    );
    Ok(())
}

fn resize(window: &Window, scale: f64, isolated: bool, rate: u64) -> Result<Vec<(i64, i32)>> {
    let mut inputs = Vec::new();
    let (count, period, lo, span) = if isolated {
        (40, 93000, 1110., 130.)
    } else {
        (160, 16667, 950., 530.)
    };
    window.set((lo * scale).round() as i32)?;
    sleep(Duration::from_millis(550));
    let timer = Instant::now();
    for i in 1..=count * rate {
        let width = ((lo + span * (1. - ((i % (80 * rate)) as f64 / rate as f64 / 40. - 1.).abs()))
            * scale)
            .round() as i32;
        inputs.push((now(), width));
        window.set(width)?;
        sleep(Duration::from_micros(i * period / rate).saturating_sub(timer.elapsed()));
    }
    Ok(inputs)
}

/// Measure display cadence without opening a WebView debugging port.
pub fn cadence(dir: &Path, rate: u64, native: bool) -> Result<()> {
    let target = Target::find()?;
    let window = Window::open(&target)?;
    // SAFETY: Window::open checked the process and window handle.
    let dpi = unsafe { windows_sys::Win32::UI::HiDpi::GetDpiForWindow(window.0) };
    ensure!(dpi != 0, "cannot determine window DPI");
    fs::create_dir(dir)?;
    let mut gpu = present(dir, "app", target.gpu, 8)?;
    let sessions = native.then(|| system_sessions(dir)).transpose()?;
    sleep(Duration::from_millis(850));
    let epoch_us = SystemTime::now().duration_since(UNIX_EPOCH)?.as_micros() as i64 - now();
    let start = now();
    let inputs = resize(&window, f64::from(dpi) / 96., false, rate)?;
    let run = Run {
        frontend: None,
        timing_only: !native,
        stall_ms: None,
        target,
        epoch_us,
        start,
        end: now(),
        scenario: if native {
            "native".into()
        } else {
            format!("cadence{}", rate * 60)
        },
        inputs,
    };
    drop(window);
    drop(sessions);
    ensure!(gpu.wait()?.success(), "PresentMon failed");
    fs::write(dir.join("run.json"), serde_json::to_vec_pretty(&run)?)?;
    crate::frames::cadence(dir, &run)
}

fn system_sessions(dir: &Path) -> Result<(Session, Session)> {
    let cpu = Session::start(
        "",
        &["-on", "PROC_THREAD+LOADER+PROFILE", "-stackwalk", "Profile"],
        &dir.join("cpu.etl"),
    )?;
    let dx = Session::start(
        "MaaDx",
        &[
            "-start",
            "MaaDx",
            "-on",
            "Microsoft-Windows-DxgKrnl:0xFFFF:5",
        ],
        &dir.join("gpu.etl"),
    )?;
    Ok((cpu, dx))
}
