//! Toolkit discovery, platform requirements and window selection.
use super::types::{AdbDevice, GamescopeInstance, MaaState, Win32Window};
use log::{info, warn};
#[cfg(target_os = "macos")]
use maa_framework::toolkit::MacOSPermission;
use maa_framework::toolkit::Toolkit;
use std::sync::Arc;

/// Linux 控制器所需的最小 MaaFramework 版本（libei 输入 / gamescope 发现 / Portal 辅助）
#[cfg(any(target_os = "linux", test))]
const MIN_LINUX_MAAFW_VERSION: &str = "5.13.0-beta.3";

#[cfg(target_os = "macos")]
const MIN_MACOS_MAAFW_VERSION: &str = "5.10.0-beta.1";

#[cfg(target_os = "macos")]
const MIN_MACOS_VERSION_MAJOR: u64 = 14;

#[cfg(target_os = "macos")]
pub(super) fn macos_window_id(handle: u64) -> Result<u32, String> {
    u32::try_from(handle)
        .map_err(|_| format!("Invalid macOS window handle '{handle}': value exceeds u32::MAX"))
}

#[cfg(target_os = "macos")]
fn macos_system_version_supported(current: &str) -> Result<bool, String> {
    let normalized = current.trim();
    if normalized.is_empty() {
        return Err("macOS version is empty".to_string());
    }

    let mut components = normalized.split('.');
    let major_component = components
        .next()
        .ok_or_else(|| format!("macOS version has no components: '{normalized}'"))?;
    let major = major_component.parse::<u64>().map_err(|e| {
        format!("invalid macOS major version '{major_component}' in '{normalized}': {e}")
    })?;

    for component in components {
        if component.is_empty() {
            return Err(format!("empty macOS version component in '{normalized}'"));
        }
        component.parse::<u64>().map_err(|e| {
            format!("invalid macOS version component '{component}' in '{normalized}': {e}")
        })?;
    }

    Ok(major >= MIN_MACOS_VERSION_MAJOR)
}

#[cfg(target_os = "macos")]
fn current_macos_system_version() -> Result<String, String> {
    const OS_PRODUCT_VERSION: &[u8] = b"kern.osproductversion\0";
    let mut buffer = [0_u8; 32];
    let mut size = buffer.len();

    // SAFETY: OS_PRODUCT_VERSION is NUL-terminated, buffer is valid for `size` bytes,
    // and this is a read-only sysctl call with no new value supplied.
    let result = unsafe {
        libc::sysctlbyname(
            OS_PRODUCT_VERSION.as_ptr().cast(),
            buffer.as_mut_ptr().cast(),
            &mut size,
            std::ptr::null_mut(),
            0,
        )
    };
    if result != 0 {
        return Err(std::io::Error::last_os_error().to_string());
    }
    if size == 0 || size > buffer.len() {
        return Err(format!("invalid kern.osproductversion size: {size}"));
    }

    let end = buffer[..size]
        .iter()
        .position(|byte| *byte == 0)
        .unwrap_or(size);
    if end == 0 {
        return Err("kern.osproductversion returned an empty value".to_string());
    }

    std::str::from_utf8(&buffer[..end])
        .map(str::to_owned)
        .map_err(|e| format!("invalid kern.osproductversion value: {e}"))
}

#[cfg(target_os = "macos")]
fn ensure_macos_system_version() -> Result<(), String> {
    let current = current_macos_system_version().map_err(|e| {
        format!(
            "MACOS_VERSION_REQUIRED: current=unknown, minimum={MIN_MACOS_VERSION_MAJOR}.0, error={e}"
        )
    })?;

    match macos_system_version_supported(&current) {
        Ok(true) => Ok(()),
        Ok(false) => Err(format!(
            "MACOS_VERSION_REQUIRED: current={current}, minimum={MIN_MACOS_VERSION_MAJOR}.0"
        )),
        Err(e) => {
            warn!("Failed to parse macOS system version '{current}': {e}");
            Err(format!(
                "MACOS_VERSION_DETECTION_FAILED: current={current}, error={e}"
            ))
        }
    }
}

#[cfg(target_os = "macos")]
fn macos_maafw_version_supported(current: &str) -> bool {
    let Ok(current) = semver::Version::parse(current.trim().trim_start_matches('v')) else {
        return false;
    };
    let Ok(minimum) = semver::Version::parse(MIN_MACOS_MAAFW_VERSION) else {
        return false;
    };

    current >= minimum
}

#[cfg(target_os = "macos")]
pub(super) fn catch_macos_maafw_ffi<T>(
    api: &str,
    call: impl FnOnce() -> T + std::panic::UnwindSafe,
) -> Result<T, String> {
    std::panic::catch_unwind(call).map_err(|_| {
        format!(
            "MACOS_MAAFW_VERSION_REQUIRED: {api} unavailable, minimum=v{MIN_MACOS_MAAFW_VERSION}"
        )
    })
}

#[cfg(target_os = "macos")]
fn ensure_macos_maafw_version() -> Result<(), String> {
    let current = catch_macos_maafw_ffi("MaaVersion", || maa_framework::maa_version().to_string())?;

    if macos_maafw_version_supported(&current) {
        Ok(())
    } else {
        Err(format!(
            "MACOS_MAAFW_VERSION_REQUIRED: current={current}, minimum=v{MIN_MACOS_MAAFW_VERSION}"
        ))
    }
}

#[cfg(any(target_os = "linux", test))]
fn linux_maafw_version_supported(current: &str) -> bool {
    let Ok(current) = semver::Version::parse(current.trim().trim_start_matches('v')) else {
        return false;
    };
    let Ok(minimum) = semver::Version::parse(MIN_LINUX_MAAFW_VERSION) else {
        return false;
    };

    current >= minimum
}

#[cfg(target_os = "linux")]
pub(super) fn ensure_linux_maafw_version() -> Result<(), String> {
    let current = maa_framework::maa_version().to_string();
    if linux_maafw_version_supported(&current) {
        Ok(())
    } else {
        Err(format!(
            "LINUX_MAAFW_VERSION_REQUIRED: current={current}, minimum=v{MIN_LINUX_MAAFW_VERSION}"
        ))
    }
}

#[cfg(not(target_os = "linux"))]
pub(super) fn ensure_linux_maafw_version() -> Result<(), String> {
    Ok(())
}

/// `CompositeLibrary` 对 `libMaaToolkit` 是静默可选加载；缺库时直接调用 FFI shim 会 panic。
/// 这里统一转成可读错误，避免整个客户端进程被终止。
pub(super) fn catch_toolkit_ffi<T>(api: &str, call: impl FnOnce() -> T) -> Result<T, String> {
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(call)).map_err(|_| {
        format!("{api} 调用失败：MaaFramework 工具库不可用（缺少 libMaaToolkit 或其依赖库）。")
    })
}

#[cfg(target_os = "macos")]
fn check_macos_permission(
    permission: MacOSPermission,
    name: &str,
    action: &str,
) -> Result<bool, String> {
    catch_macos_maafw_ffi("MaaToolkitMacOSCheckPermission", || {
        Toolkit::macos_check_permission(permission)
    })?
    .map_err(|e| format!("MACOS_PERMISSIONS_REQUIRED: failed to {action} {name}: {e}"))
}

#[cfg(target_os = "macos")]
pub(super) fn ensure_macos_requirements(require_accessibility: bool) -> Result<(), String> {
    ensure_macos_system_version()?;
    ensure_macos_maafw_version()?;

    let permissions = [
        (MacOSPermission::ScreenCapture, "ScreenCapture", true),
        (
            MacOSPermission::Accessibility,
            "Accessibility",
            require_accessibility,
        ),
    ];
    let mut missing = Vec::new();

    for (permission, name, required) in permissions {
        if !required {
            continue;
        }

        let granted = check_macos_permission(permission, name, "check")?;

        if granted {
            continue;
        }

        let request_error = catch_macos_maafw_ffi("MaaToolkitMacOSRequestPermission", || {
            Toolkit::macos_request_permission(permission)
        })
        .and_then(|result| result.map_err(|e| e.to_string()))
        .err();
        if let Some(e) = &request_error {
            warn!("Failed to request macOS {name} permission: {e}");
        }

        let granted = check_macos_permission(permission, name, "recheck")?;
        if !granted {
            if let Some(e) = request_error {
                if e.starts_with("MACOS_MAAFW_VERSION_REQUIRED") {
                    return Err(e);
                }
            }
            missing.push(name);
        }
    }

    if missing.is_empty() {
        Ok(())
    } else {
        Err(format!("MACOS_PERMISSIONS_REQUIRED: {}", missing.join(",")))
    }
}

// ============================================================================
// 设备搜索命令
// ============================================================================

/// 查找 ADB 设备（结果会缓存到 MaaState）
/// 查找 ADB 设备的内部实现（可从 Tauri 命令和 HTTP 处理器共享调用）
pub async fn find_adb_devices(state: Arc<MaaState>) -> Result<Vec<AdbDevice>, String> {
    state.library.ensure_loaded()?;

    tokio::task::spawn_blocking(move || {
        let devices = Toolkit::find_adb_devices().map_err(|e| e.to_string())?;

        let result_devices: Vec<AdbDevice> = devices
            .into_iter()
            .map(|d| AdbDevice {
                name: d.name,
                adb_path: d.adb_path.to_string_lossy().to_string(),
                address: d.address,
                screencap_methods: d.screencap_methods,
                input_methods: d.input_methods,
                config: d.config.to_string(),
            })
            .collect();

        if let Ok(mut cached) = state.cached_adb_devices.lock() {
            *cached = result_devices.clone();
        }

        info!("find_adb_devices: {} device(s)", result_devices.len());
        Ok(result_devices)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
#[derive(Debug, Clone)]
struct DesktopWindowCandidate {
    handle: u64,
    class_name: String,
    window_name: String,
    visible: bool,
    iconic: bool,
    cloaked: bool,
    client_width: i32,
    client_height: i32,
    window_rect: Option<[i32; 4]>,
    primary_monitor: Option<bool>,
    from_enum_windows: bool,
}

fn select_matching_desktop_windows<'a>(
    candidates: &'a [DesktopWindowCandidate],
    class_re: Option<&regex::Regex>,
    window_re: Option<&regex::Regex>,
) -> Vec<(usize, &'a DesktopWindowCandidate)> {
    let mut matched: Vec<(usize, &DesktopWindowCandidate)> = candidates
        .iter()
        .enumerate()
        .filter(|(_, w)| {
            if !w.visible {
                return false;
            }
            if let Some(re) = class_re {
                if !re.is_match(&w.class_name) {
                    return false;
                }
            }
            if let Some(re) = window_re {
                if !re.is_match(&w.window_name) {
                    return false;
                }
            }
            true
        })
        .collect();

    // 优先把可见、未跨虚拟桌面隐藏、未最小化且具备正常客户区尺寸的真实游戏窗口排在最前
    matched.sort_by(|(idx_a, a), (idx_b, b)| {
        let area_a = i64::from(a.client_width.max(0)) * i64::from(a.client_height.max(0));
        let area_b = i64::from(b.client_width.max(0)) * i64::from(b.client_height.max(0));
        let usable_a = a.client_width >= 320 && a.client_height >= 180;
        let usable_b = b.client_width >= 320 && b.client_height >= 180;

        a.cloaked
            .cmp(&b.cloaked)
            .then_with(|| a.iconic.cmp(&b.iconic))
            .then_with(|| usable_b.cmp(&usable_a))
            .then_with(|| area_b.cmp(&area_a))
            .then_with(|| idx_a.cmp(idx_b))
    });

    matched
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn collect_near_miss_windows<'a>(
    candidates: &'a [DesktopWindowCandidate],
    class_re: Option<&regex::Regex>,
    window_re: Option<&regex::Regex>,
) -> Vec<&'a DesktopWindowCandidate> {
    candidates
        .iter()
        .filter(|w| {
            let class_hit = class_re.is_some_and(|re| re.is_match(&w.class_name));
            let title_hit = window_re.is_some_and(|re| re.is_match(&w.window_name));
            let class_lower = w.class_name.to_ascii_lowercase();
            let title_lower = w.window_name.to_ascii_lowercase();
            let keyword_hit = class_lower.contains("unity")
                || class_lower.contains("unreal")
                || title_lower.contains("petit")
                || w.window_name.contains("星布谷地");
            class_hit || title_hit || keyword_hit
        })
        .take(12)
        .collect()
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn merge_window_candidates(
    primary: Vec<DesktopWindowCandidate>,
    fallback_toolkit: Vec<DesktopWindowCandidate>,
) -> Vec<DesktopWindowCandidate> {
    let mut merged = Vec::with_capacity(primary.len() + fallback_toolkit.len());
    let mut seen = std::collections::HashSet::with_capacity(primary.len() + fallback_toolkit.len());
    for item in primary.into_iter().chain(fallback_toolkit) {
        if item.handle != 0 && seen.insert(item.handle) {
            merged.push(item);
        }
    }
    merged
}

#[cfg(target_os = "windows")]
pub(super) mod win32_window_probe {
    use super::DesktopWindowCandidate;
    use std::ffi::c_void;
    use std::mem::size_of;

    const MONITOR_DEFAULTTONEAREST: u32 = 2;
    const MONITORINFOF_PRIMARY: u32 = 1;
    const DWMWA_CLOAKED: u32 = 14;
    const DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2: isize = -4;

    #[repr(C)]
    #[derive(Clone, Copy, Default)]
    struct Rect {
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct MonitorInfo {
        cb_size: u32,
        rc_monitor: Rect,
        rc_work: Rect,
        dw_flags: u32,
    }

    impl Default for MonitorInfo {
        fn default() -> Self {
            Self {
                cb_size: size_of::<MonitorInfo>() as u32,
                rc_monitor: Rect::default(),
                rc_work: Rect::default(),
                dw_flags: 0,
            }
        }
    }

    #[link(name = "user32")]
    extern "system" {
        fn EnumWindows(
            cb: unsafe extern "system" fn(*mut c_void, isize) -> i32,
            lparam: isize,
        ) -> i32;
        fn EnumDisplayMonitors(
            hdc: *mut c_void,
            lprc_clip: *const Rect,
            cb: unsafe extern "system" fn(*mut c_void, *mut c_void, *mut Rect, isize) -> i32,
            dw_data: isize,
        ) -> i32;
        fn IsWindow(hwnd: *mut c_void) -> i32;
        fn IsWindowVisible(hwnd: *mut c_void) -> i32;
        fn IsIconic(hwnd: *mut c_void) -> i32;
        fn GetClassNameW(hwnd: *mut c_void, lp_class_name: *mut u16, n_max_count: i32) -> i32;
        fn GetWindowTextLengthW(hwnd: *mut c_void) -> i32;
        fn GetWindowTextW(hwnd: *mut c_void, lp_string: *mut u16, n_max_count: i32) -> i32;
        fn GetWindowRect(hwnd: *mut c_void, lp_rect: *mut Rect) -> i32;
        fn GetClientRect(hwnd: *mut c_void, lp_rect: *mut Rect) -> i32;
        fn MonitorFromWindow(hwnd: *mut c_void, dw_flags: u32) -> *mut c_void;
        fn GetMonitorInfoW(hmonitor: *mut c_void, lpmi: *mut MonitorInfo) -> i32;
        fn SetThreadDpiAwarenessContext(dpi_context: isize) -> isize;
    }

    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmGetWindowAttribute(
            hwnd: *mut c_void,
            dw_attribute: u32,
            pv_attribute: *mut c_void,
            cb_attribute: u32,
        ) -> i32;
    }

    struct PerMonitorDpiGuard {
        prev: isize,
    }

    impl PerMonitorDpiGuard {
        fn enter() -> Self {
            let prev =
                unsafe { SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) };
            Self { prev }
        }
    }

    impl Drop for PerMonitorDpiGuard {
        fn drop(&mut self) {
            if self.prev != 0 {
                unsafe {
                    let _ = SetThreadDpiAwarenessContext(self.prev);
                }
            }
        }
    }

    unsafe fn is_cloaked(hwnd: *mut c_void) -> bool {
        let mut cloaked: u32 = 0;
        let hr = DwmGetWindowAttribute(
            hwnd,
            DWMWA_CLOAKED,
            (&mut cloaked as *mut u32).cast::<c_void>(),
            size_of::<u32>() as u32,
        );
        hr == 0 && cloaked != 0
    }

    unsafe fn monitor_info_for_hwnd(hwnd: *mut c_void) -> Option<(bool, Rect)> {
        let hmon = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
        if hmon.is_null() {
            return None;
        }
        let mut mi = MonitorInfo::default();
        if GetMonitorInfoW(hmon, &mut mi) == 0 {
            return None;
        }
        Some(((mi.dw_flags & MONITORINFOF_PRIMARY) != 0, mi.rc_monitor))
    }

    unsafe fn read_window_candidate(hwnd: *mut c_void) -> DesktopWindowCandidate {
        let mut class_buf = [0u16; 256];
        let class_len = GetClassNameW(hwnd, class_buf.as_mut_ptr(), class_buf.len() as i32);
        let class_name = if class_len > 0 {
            String::from_utf16_lossy(&class_buf[..class_len as usize])
        } else {
            String::new()
        };

        let title_len = GetWindowTextLengthW(hwnd);
        let window_name = if title_len > 0 {
            let cap = (title_len as usize).saturating_add(1).min(1024);
            let mut title_buf = vec![0u16; cap];
            let copied = GetWindowTextW(hwnd, title_buf.as_mut_ptr(), cap as i32);
            if copied > 0 {
                String::from_utf16_lossy(&title_buf[..copied as usize])
            } else {
                String::new()
            }
        } else {
            String::new()
        };

        let mut wrect = Rect::default();
        let window_rect = if GetWindowRect(hwnd, &mut wrect) != 0 {
            Some([wrect.left, wrect.top, wrect.right, wrect.bottom])
        } else {
            None
        };

        let mut crect = Rect::default();
        let (client_width, client_height) = if GetClientRect(hwnd, &mut crect) != 0 {
            (crect.right - crect.left, crect.bottom - crect.top)
        } else {
            (0, 0)
        };

        let primary_monitor = monitor_info_for_hwnd(hwnd).map(|(is_primary, _)| is_primary);

        DesktopWindowCandidate {
            handle: hwnd as usize as u64,
            class_name,
            window_name,
            visible: IsWindowVisible(hwnd) != 0,
            iconic: IsIconic(hwnd) != 0,
            cloaked: is_cloaked(hwnd),
            client_width,
            client_height,
            window_rect,
            primary_monitor,
            from_enum_windows: true,
        }
    }

    unsafe extern "system" fn enum_windows_cb(hwnd: *mut c_void, lparam: isize) -> i32 {
        if hwnd.is_null() || lparam == 0 {
            return 1;
        }
        let out = &mut *(lparam as *mut Vec<DesktopWindowCandidate>);
        out.push(read_window_candidate(hwnd));
        1
    }

    unsafe extern "system" fn enum_monitors_cb(
        hmon: *mut c_void,
        _hdc: *mut c_void,
        _rect: *mut Rect,
        lparam: isize,
    ) -> i32 {
        if hmon.is_null() || lparam == 0 {
            return 1;
        }
        let out = &mut *(lparam as *mut Vec<(bool, [i32; 4])>);
        let mut mi = MonitorInfo::default();
        if GetMonitorInfoW(hmon, &mut mi) != 0 {
            out.push((
                (mi.dw_flags & MONITORINFOF_PRIMARY) != 0,
                [
                    mi.rc_monitor.left,
                    mi.rc_monitor.top,
                    mi.rc_monitor.right,
                    mi.rc_monitor.bottom,
                ],
            ));
        }
        1
    }

    /// 使用原子化的 Win32 `EnumWindows` 枚举全部显示器上的顶层窗口（规避 GetTopWindow/GetNextWindow Z-order 断链）。
    pub(super) fn enumerate_all_windows() -> Result<Vec<DesktopWindowCandidate>, String> {
        let _dpi_guard = PerMonitorDpiGuard::enter();
        let mut windows = Vec::with_capacity(256);
        let ok = unsafe {
            EnumWindows(
                enum_windows_cb,
                (&mut windows as *mut Vec<DesktopWindowCandidate>) as isize,
            )
        };
        if ok == 0 {
            return Err("Win32 EnumWindows failed".to_string());
        }
        Ok(windows)
    }

    /// 采集当前全部活跃显示器的物理坐标拓扑，用于双屏排障日志。
    pub(in crate::commands) fn describe_monitors() -> String {
        let _dpi_guard = PerMonitorDpiGuard::enter();
        let mut monitors: Vec<(bool, [i32; 4])> = Vec::new();
        unsafe {
            let _ = EnumDisplayMonitors(
                std::ptr::null_mut(),
                std::ptr::null(),
                enum_monitors_cb,
                (&mut monitors as *mut Vec<(bool, [i32; 4])>) as isize,
            );
        }
        if monitors.is_empty() {
            return "monitors=unknown".to_string();
        }
        let parts: Vec<String> = monitors
            .iter()
            .enumerate()
            .map(|(idx, (is_primary, r))| {
                let role = if *is_primary { "primary" } else { "secondary" };
                format!(
                    "#{idx}({role}: {}x{} @ [{},{},{},{}])",
                    r[2] - r[0],
                    r[3] - r[1],
                    r[0],
                    r[1],
                    r[2],
                    r[3]
                )
            })
            .collect();
        format!("monitors({}): [{}]", monitors.len(), parts.join(", "))
    }

    /// 采集目标窗口句柄在多屏中的坐标与状态摘要。
    pub(in crate::commands) fn describe_hwnd(handle: u64) -> String {
        if handle == 0 {
            return "hwnd=0x0(null)".to_string();
        }
        let _dpi_guard = PerMonitorDpiGuard::enter();
        let hwnd = handle as usize as *mut c_void;
        unsafe {
            if IsWindow(hwnd) == 0 {
                return format!("hwnd=0x{handle:X}(invalid)");
            }
            let c = read_window_candidate(hwnd);
            let mon_desc = match monitor_info_for_hwnd(hwnd) {
                Some((is_primary, mr)) => {
                    let role = if is_primary { "primary" } else { "secondary" };
                    format!("{role}[{},{},{},{}]", mr.left, mr.top, mr.right, mr.bottom)
                }
                None => "unknown".to_string(),
            };
            format!(
                "hwnd=0x{handle:X} class={:?} title={:?} visible={} iconic={} cloaked={} client={}x{} rect={:?} monitor={}",
                c.class_name,
                c.window_name,
                c.visible,
                c.iconic,
                c.cloaked,
                c.client_width,
                c.client_height,
                c.window_rect,
                mon_desc
            )
        }
    }
}

/// 查找桌面窗口的内部实现（可从 Tauri 命令和 HTTP 处理器共享调用）
pub async fn find_win32_windows(
    state: Arc<MaaState>,
    class_regex: Option<String>,
    window_regex: Option<String>,
) -> Result<Vec<Win32Window>, String> {
    discover_desktop_windows(state, class_regex, window_regex, false)
        .await
        .map(|(windows, _)| windows)
}

pub async fn diagnose_win32_windows(
    state: Arc<MaaState>,
    class_regex: Option<String>,
    window_regex: Option<String>,
) -> Result<&'static str, String> {
    discover_desktop_windows(state, class_regex, window_regex, true)
        .await
        .map(|(_, reason)| reason)
}

async fn discover_desktop_windows(
    state: Arc<MaaState>,
    class_regex: Option<String>,
    window_regex: Option<String>,
    diagnostics: bool,
) -> Result<(Vec<Win32Window>, &'static str), String> {
    state.library.ensure_loaded()?;
    tokio::task::spawn_blocking(move || {
        let class_re = class_regex.as_ref().and_then(|r| regex::Regex::new(r).ok());
        let window_re = window_regex
            .as_ref()
            .and_then(|r| regex::Regex::new(r).ok());

        #[cfg(target_os = "windows")]
        let (all_candidates, enum_count, toolkit_count) = {
            let enum_res = win32_window_probe::enumerate_all_windows();
            let toolkit_res = Toolkit::find_desktop_windows().map_err(|e| e.to_string());

            let enum_list = match enum_res {
                Ok(list) => list,
                Err(err) => {
                    warn!("Win32 EnumWindows failed, falling back to Toolkit only: {err}");
                    Vec::new()
                }
            };
            let toolkit_list: Vec<DesktopWindowCandidate> = match toolkit_res {
                Ok(list) => list
                    .into_iter()
                    .map(|w| DesktopWindowCandidate {
                        handle: w.hwnd as u64,
                        class_name: w.class_name,
                        window_name: w.window_name,
                        visible: true,
                        iconic: false,
                        cloaked: false,
                        client_width: 0,
                        client_height: 0,
                        window_rect: None,
                        primary_monitor: None,
                        from_enum_windows: false,
                    })
                    .collect(),
                Err(err) => {
                    if enum_list.is_empty() {
                        return Err(err);
                    }
                    warn!("Toolkit::find_desktop_windows failed, using EnumWindows results: {err}");
                    Vec::new()
                }
            };
            let ec = enum_list.len();
            let tc = toolkit_list.len();
            (merge_window_candidates(enum_list, toolkit_list), ec, tc)
        };

        #[cfg(not(target_os = "windows"))]
        let all_candidates: Vec<DesktopWindowCandidate> = {
            #[cfg(target_os = "macos")]
            ensure_macos_requirements(false)?;

            #[cfg(target_os = "macos")]
            let windows = catch_macos_maafw_ffi("MaaToolkitDesktopWindowFindAll", || {
                Toolkit::find_desktop_windows()
            })?
            .map_err(|e| e.to_string())?;
            #[cfg(not(target_os = "macos"))]
            let windows = Toolkit::find_desktop_windows().map_err(|e| e.to_string())?;

            windows
                .into_iter()
                .map(|w| DesktopWindowCandidate {
                    handle: w.hwnd as u64,
                    class_name: w.class_name,
                    window_name: w.window_name,
                    visible: true,
                    iconic: false,
                    cloaked: false,
                    client_width: 0,
                    client_height: 0,
                    window_rect: None,
                    primary_monitor: None,
                    from_enum_windows: false,
                })
                .collect()
        };

        let matched =
            select_matching_desktop_windows(&all_candidates, class_re.as_ref(), window_re.as_ref());

        let result_windows: Vec<Win32Window> = matched
            .iter()
            .map(|(_, w)| Win32Window {
                handle: w.handle,
                class_name: w.class_name.clone(),
                window_name: w.window_name.clone(),
            })
            .collect();

        if diagnostics {
            let reason = match (class_re.as_ref(), window_re.as_ref()) {
                (Some(class), Some(title)) if result_windows.is_empty() => {
                    super::window_diagnostics::mismatch_reason(
                        all_candidates.iter().filter(|window| window.visible).map(|window| {
                            (class.is_match(&window.class_name), title.is_match(&window.window_name))
                        }),
                    )
                }
                _ => "noWindowsHint",
            };
            return Ok((result_windows, reason));
        }

        if let Ok(mut cached) = state.cached_win32_windows.lock() {
            *cached = result_windows.clone();
        }

        #[cfg(target_os = "windows")]
        {
            if result_windows.is_empty() {
                let near_misses = collect_near_miss_windows(
                    &all_candidates,
                    class_re.as_ref(),
                    window_re.as_ref(),
                );
                let near_summary: Vec<String> = near_misses
                    .iter()
                    .map(|w| {
                        format!(
                            "0x{:X}(class={:?}, title={:?}, vis={}, iconic={}, cloaked={}, client={}x{}, primary={:?})",
                            w.handle,
                            w.class_name,
                            w.window_name,
                            w.visible,
                            w.iconic,
                            w.cloaked,
                            w.client_width,
                            w.client_height,
                            w.primary_monitor
                        )
                    })
                    .collect();
                warn!(
                    "find_win32_windows: 0 matched window(s) (enum_total={}, toolkit_total={}, {}, class_regex={:?}, window_regex={:?}, near_misses=[{}])",
                    enum_count,
                    toolkit_count,
                    win32_window_probe::describe_monitors(),
                    class_regex,
                    window_regex,
                    near_summary.join("; ")
                );
            } else {
                let matched_summary: Vec<String> = matched
                    .iter()
                    .map(|(_, w)| {
                        format!(
                            "0x{:X}(title={:?}, client={}x{}, iconic={}, cloaked={}, primary={:?}, src={})",
                            w.handle,
                            w.window_name,
                            w.client_width,
                            w.client_height,
                            w.iconic,
                            w.cloaked,
                            w.primary_monitor,
                            if w.from_enum_windows { "EnumWindows" } else { "Toolkit" }
                        )
                    })
                    .collect();
                info!(
                    "find_win32_windows: {} window(s) (enum_total={}, toolkit_total={}, {}): [{}]",
                    result_windows.len(),
                    enum_count,
                    toolkit_count,
                    win32_window_probe::describe_monitors(),
                    matched_summary.join("; ")
                );
            }
        }

        #[cfg(not(target_os = "windows"))]
        info!(
            "find_win32_windows: {} window(s)",
            result_windows.len()
        );

        Ok((result_windows, "noWindowsHint"))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 查找 WlRoots 可用的 Wayland socket（结果会缓存到 MaaState）
/// 内部实现（可从 Tauri 命令和 HTTP 处理器共享调用）
pub async fn find_wlroots_sockets(state: Arc<MaaState>) -> Result<Vec<String>, String> {
    state.library.ensure_loaded()?;

    tokio::task::spawn_blocking(move || {
        // Linux 平台上，Toolkit::find_desktop_windows 返回项中的 window_name
        // 即为可用的 wayland socket 名称。
        let windows =
            catch_toolkit_ffi("MaaToolkitDesktopWindowList", Toolkit::find_desktop_windows)
                .and_then(|result| result.map_err(|e| e.to_string()))?;

        let mut result_sockets = Vec::new();
        for w in windows {
            let socket = w.window_name.trim();
            if !socket.is_empty() {
                result_sockets.push(socket.to_string());
            }
        }

        if let Ok(mut cached) = state.cached_wlroots_sockets.lock() {
            *cached = result_sockets.clone();
        }

        info!(
            "find_wlroots_sockets: {} wlroots socket(s)",
            result_sockets.len()
        );
        Ok(result_sockets)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 查找 gamescope 实例（同一 display 上的 PipeWire 截图节点 + libei EIS socket）
/// 内部实现（可从 Tauri 命令和 HTTP 处理器共享调用）
pub async fn find_gamescope_instances(
    state: Arc<MaaState>,
) -> Result<Vec<GamescopeInstance>, String> {
    state.library.ensure_loaded()?;

    tokio::task::spawn_blocking(move || {
        ensure_linux_maafw_version()?;
        let instances = catch_toolkit_ffi(
            "MaaToolkitFindGamescopeInstances",
            Toolkit::find_gamescope_instances,
        )
        .and_then(|result| result.map_err(|e| e.to_string()))?;

        let result_instances: Vec<GamescopeInstance> = instances
            .into_iter()
            .map(|i| GamescopeInstance {
                display_no: i.display_no,
                pipewire_node_id: i.pipewire_node_id,
                eis_socket_path: i.eis_socket_path,
            })
            .collect();

        if let Ok(mut cached) = state.cached_gamescope_instances.lock() {
            *cached = result_instances.clone();
        }

        info!(
            "find_gamescope_instances: {} instance(s)",
            result_instances.len()
        );
        Ok(result_instances)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn merges_enum_windows_and_toolkit_without_duplicates() {
        let enum_list = vec![
            DesktopWindowCandidate {
                handle: 0x1001,
                class_name: "UnityWndClass".into(),
                window_name: "星布谷地".into(),
                visible: true,
                iconic: false,
                cloaked: false,
                client_width: 1920,
                client_height: 1080,
                window_rect: Some([-1920, 0, 0, 1080]),
                primary_monitor: Some(false),
                from_enum_windows: true,
            },
            DesktopWindowCandidate {
                handle: 0x2002,
                class_name: "Chrome_WidgetWin_1".into(),
                window_name: "Browser".into(),
                visible: true,
                iconic: false,
                cloaked: false,
                client_width: 1200,
                client_height: 800,
                window_rect: Some([0, 0, 1200, 800]),
                primary_monitor: Some(true),
                from_enum_windows: true,
            },
        ];
        // 模拟 MaaToolkit GetTopWindow 断链漏掉副屏 0x1001，仅返回 0x2002 与一个额外句柄 0x3003
        let toolkit_list = vec![
            DesktopWindowCandidate {
                handle: 0x2002,
                class_name: "Chrome_WidgetWin_1".into(),
                window_name: "Browser".into(),
                visible: true,
                iconic: false,
                cloaked: false,
                client_width: 0,
                client_height: 0,
                window_rect: Some([0, 0, 0, 0]),
                primary_monitor: None,
                from_enum_windows: false,
            },
            DesktopWindowCandidate {
                handle: 0x3003,
                class_name: "UnityWndClass".into(),
                window_name: "PetitPlanet".into(),
                visible: true,
                iconic: false,
                cloaked: false,
                client_width: 0,
                client_height: 0,
                window_rect: Some([0, 0, 0, 0]),
                primary_monitor: None,
                from_enum_windows: false,
            },
        ];

        let merged = merge_window_candidates(enum_list, toolkit_list);
        assert_eq!(merged.len(), 3);
        assert_eq!(merged[0].handle, 0x1001);
        assert!(merged[0].from_enum_windows);
        assert_eq!(merged[1].handle, 0x2002);
        assert!(merged[1].from_enum_windows);
        assert_eq!(merged[2].handle, 0x3003);
        assert!(!merged[2].from_enum_windows);
    }

    #[test]
    fn prefers_visible_full_size_secondary_monitor_game_window() {
        let class_re = regex::Regex::new("^(UnityWndClass|UnrealWindow)$").unwrap();
        let window_re = regex::Regex::new(r"^\s*(Petit\s*Planet|星布谷地)\s*$").unwrap();

        let candidates = vec![
            // 隐形 Unity 辅助窗口（不可见应被过滤）
            DesktopWindowCandidate {
                handle: 0x10,
                class_name: "UnityWndClass".into(),
                window_name: "星布谷地".into(),
                visible: false,
                iconic: false,
                cloaked: false,
                client_width: 1280,
                client_height: 720,
                window_rect: Some([0, 0, 1280, 720]),
                primary_monitor: Some(true),
                from_enum_windows: true,
            },
            // 位于其他虚拟桌面的 cloaked 窗口
            DesktopWindowCandidate {
                handle: 0x11,
                class_name: "UnityWndClass".into(),
                window_name: "星布谷地".into(),
                visible: true,
                iconic: false,
                cloaked: true,
                client_width: 1920,
                client_height: 1080,
                window_rect: Some([0, 0, 1920, 1080]),
                primary_monitor: Some(true),
                from_enum_windows: true,
            },
            // 0x0 占位子窗
            DesktopWindowCandidate {
                handle: 0x12,
                class_name: "UnityWndClass".into(),
                window_name: "星布谷地".into(),
                visible: true,
                iconic: false,
                cloaked: false,
                client_width: 0,
                client_height: 0,
                window_rect: Some([0, 0, 0, 0]),
                primary_monitor: Some(true),
                from_enum_windows: true,
            },
            // 最小化窗口
            DesktopWindowCandidate {
                handle: 0x13,
                class_name: "UnityWndClass".into(),
                window_name: "PetitPlanet".into(),
                visible: true,
                iconic: true,
                cloaked: false,
                client_width: 0,
                client_height: 0,
                window_rect: Some([-32000, -32000, -31840, -31972]),
                primary_monitor: Some(false),
                from_enum_windows: true,
            },
            // 位于左侧副屏（负坐标）的真实 1920x1080 游戏窗口
            DesktopWindowCandidate {
                handle: 0x14,
                class_name: "UnityWndClass".into(),
                window_name: "星布谷地".into(),
                visible: true,
                iconic: false,
                cloaked: false,
                client_width: 1920,
                client_height: 1080,
                window_rect: Some([-1920, 0, 0, 1080]),
                primary_monitor: Some(false),
                from_enum_windows: true,
            },
        ];

        let matched =
            select_matching_desktop_windows(&candidates, Some(&class_re), Some(&window_re));
        let handles: Vec<u64> = matched.iter().map(|(_, w)| w.handle).collect();
        assert_eq!(handles, vec![0x14, 0x12, 0x13, 0x11]);
    }

    #[test]
    fn collects_near_miss_candidates_for_zero_match_diagnostics() {
        let class_re = regex::Regex::new("^(UnityWndClass|UnrealWindow)$").unwrap();
        let window_re = regex::Regex::new(r"^\s*(Petit\s*Planet|星布谷地)\s*$").unwrap();

        let candidates = vec![
            DesktopWindowCandidate {
                handle: 0x21,
                class_name: "Chrome_WidgetWin_1".into(),
                window_name: "HoYoPlay".into(),
                visible: true,
                iconic: false,
                cloaked: false,
                client_width: 1280,
                client_height: 720,
                window_rect: Some([0, 0, 1280, 720]),
                primary_monitor: Some(true),
                from_enum_windows: true,
            },
            DesktopWindowCandidate {
                handle: 0x22,
                class_name: "UnityWndClass".into(),
                window_name: "星布谷地".into(),
                visible: false,
                iconic: false,
                cloaked: false,
                client_width: 1920,
                client_height: 1080,
                window_rect: Some([-1920, 0, 0, 1080]),
                primary_monitor: Some(false),
                from_enum_windows: true,
            },
            DesktopWindowCandidate {
                handle: 0x23,
                class_name: "Qt5152QWindowIcon".into(),
                window_name: "PetitPlanet Launcher".into(),
                visible: true,
                iconic: false,
                cloaked: false,
                client_width: 1280,
                client_height: 720,
                window_rect: Some([0, 0, 1280, 720]),
                primary_monitor: Some(true),
                from_enum_windows: true,
            },
        ];

        assert!(
            select_matching_desktop_windows(&candidates, Some(&class_re), Some(&window_re))
                .is_empty()
        );
        let near = collect_near_miss_windows(&candidates, Some(&class_re), Some(&window_re));
        let handles: Vec<u64> = near.iter().map(|w| w.handle).collect();
        assert_eq!(handles, vec![0x22, 0x23]);
    }

    #[test]
    fn toolkit_panics_become_readable_errors() {
        let result = catch_toolkit_ffi::<()>("MaaToolkitDesktopWindowList", || panic!("boom"));
        let error = result.unwrap_err();
        assert!(error.contains("MaaToolkitDesktopWindowList"));
        assert!(error.contains("libMaaToolkit"));
        assert_eq!(catch_toolkit_ffi("ok", || 7), Ok(7));
    }

    #[test]
    fn linux_version_gate_accepts_supported_and_rejects_old() {
        assert!(linux_maafw_version_supported("5.14.2"));
        assert!(linux_maafw_version_supported("v5.13.0-beta.3"));
        assert!(!linux_maafw_version_supported("5.12.1"));
        assert!(!linux_maafw_version_supported("garbage"));
    }
}
