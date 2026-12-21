//! Wry updates the WebView2 controller and its child HWND synchronously on
//! WM_SIZE. Pace bursts against the monitor period, keeping the latest size.
use std::{
    cell::Cell,
    mem::size_of,
    time::{Duration, Instant},
};
use windows::{
    core::PCWSTR,
    Win32::{
        Foundation::{HWND, LPARAM, LRESULT, WPARAM},
        Graphics::Gdi::{
            EnumDisplaySettingsW, GetMonitorInfoW, MonitorFromWindow, DEVMODEW,
            ENUM_CURRENT_SETTINGS, MONITORINFOEXW, MONITOR_DEFAULTTONEAREST,
        },
        UI::{
            Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
            WindowsAndMessaging::{
                KillTimer, SetTimer, SIZE_RESTORED, WM_DISPLAYCHANGE, WM_DPICHANGED,
                WM_ENTERSIZEMOVE, WM_EXITSIZEMOVE, WM_NCDESTROY, WM_SIZE, WM_TIMER,
            },
        },
    },
};

// Only the main window uses this subclass. Never hold a borrow over Win32
// calls, since a child reposition can synchronously reenter the window proc.
thread_local! {
    static PERIOD: Cell<Duration> = const { Cell::new(Duration::ZERO) };
    static NEXT: Cell<Option<Instant>> = const { Cell::new(None) };
    static PENDING: Cell<Option<LPARAM>> = const { Cell::new(None) };
}

fn refresh_period(hwnd: HWND) -> Duration {
    let mut info = MONITORINFOEXW::default();
    info.monitorInfo.cbSize = size_of::<MONITORINFOEXW>() as u32;
    let mut mode = DEVMODEW {
        dmSize: size_of::<DEVMODEW>() as u16,
        ..Default::default()
    };
    // SAFETY: The window is live and both structures have initialized sizes.
    let known = unsafe {
        let monitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
        GetMonitorInfoW(monitor, &mut info.monitorInfo).as_bool()
            && EnumDisplaySettingsW(
                PCWSTR(info.szDevice.as_ptr()),
                ENUM_CURRENT_SETTINGS,
                &mut mode,
            )
            .as_bool()
    };
    if known && mode.dmDisplayFrequency > 1 {
        Duration::from_secs_f64(1.0 / f64::from(mode.dmDisplayFrequency))
    } else {
        Duration::ZERO
    }
}

pub(super) fn install(hwnd: HWND) {
    PERIOD.set(refresh_period(hwnd));
    // SAFETY: Installed immediately after main window creation on its owner thread.
    if !unsafe { SetWindowSubclass(hwnd, Some(resize), 0, 0) }.as_bool() {
        log::warn!("Failed to install main window resize pacing");
    }
}

unsafe extern "system" fn resize(
    hwnd: HWND,
    msg: u32,
    w: WPARAM,
    l: LPARAM,
    id: usize,
    _: usize,
) -> LRESULT {
    let timer = resize as *const () as usize;
    // SAFETY: Only called by comctl32 for this live HWND. Deferred WM_SIZE
    // contains only integer dimensions, and is delivered on the same thread.
    unsafe {
        match msg {
            WM_SIZE if w.0 == SIZE_RESTORED as usize => {
                let now = Instant::now();
                let period = PERIOD.get();
                let mut next = NEXT.get().unwrap_or(now);
                // Keep a single trailing timer. Restarting it for every message
                // would postpone delivery until the stream stops.
                if next > now + Duration::from_millis(1) {
                    let delay = (next - now).as_millis() as u32;
                    if PENDING.get().is_some() || SetTimer(Some(hwnd), timer, delay, None) != 0 {
                        PENDING.set(Some(l));
                        return LRESULT(0);
                    }
                    next = now;
                }
                if PENDING.take().is_some() {
                    let _ = KillTimer(Some(hwnd), timer);
                }
                // Anchor to the previous deadline to avoid accumulating jitter.
                NEXT.set(Some(if now.saturating_duration_since(next) < period {
                    next + period
                } else {
                    now + period
                }));
            }
            WM_TIMER if w.0 == timer => {
                if let Some(size) = PENDING.take() {
                    let _ = KillTimer(Some(hwnd), timer);
                    NEXT.set(Some(Instant::now() + PERIOD.get()));
                    DefSubclassProc(hwnd, WM_SIZE, WPARAM(SIZE_RESTORED as usize), size);
                }
                return LRESULT(0);
            }
            WM_SIZE | WM_NCDESTROY | WM_EXITSIZEMOVE | WM_DPICHANGED | WM_DISPLAYCHANGE
            | WM_ENTERSIZEMOVE => {
                NEXT.set(None);
                if let Some(size) = PENDING.take() {
                    let _ = KillTimer(Some(hwnd), timer);
                    if msg != WM_SIZE && msg != WM_NCDESTROY {
                        DefSubclassProc(hwnd, WM_SIZE, WPARAM(SIZE_RESTORED as usize), size);
                    }
                }
                if msg == WM_NCDESTROY {
                    let _ = RemoveWindowSubclass(hwnd, Some(resize), id);
                } else if msg != WM_SIZE {
                    PERIOD.set(refresh_period(hwnd));
                }
            }
            _ => {}
        }
        DefSubclassProc(hwnd, msg, w, l)
    }
}
