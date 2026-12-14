//! Each search publishes only its own successful result. No native work holds the cache lock.
use super::toolkit::{self, DesktopWindowCandidate, LinuxToolkit};
mod window_diagnostics;
use log::info;
#[cfg(windows)]
use log::warn;
use maa_framework::toolkit::Toolkit;
use serde::{Deserialize, Serialize};
use std::sync::Mutex;
/// ADB 设备信息
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AdbDevice {
    pub name: String,
    pub adb_path: String,
    pub address: String,
    #[serde(with = "u64_as_string")]
    pub screencap_methods: u64,
    #[serde(with = "u64_as_string")]
    pub input_methods: u64,
    pub config: String,
}

/// 将 u64 序列化/反序列化为字符串，避免 JavaScript 精度丢失
mod u64_as_string {
    use serde::{self, Deserialize, Deserializer, Serializer};

    pub fn serialize<S>(value: &u64, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: Serializer,
    {
        serializer.serialize_str(&value.to_string())
    }

    pub fn deserialize<'de, D>(deserializer: D) -> Result<u64, D::Error>
    where
        D: Deserializer<'de>,
    {
        let s = String::deserialize(deserializer)?;
        s.parse::<u64>().map_err(serde::de::Error::custom)
    }
}

/// Win32 窗口信息
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Win32Window {
    pub handle: u64,
    pub class_name: String,
    pub window_name: String,
}

/// gamescope 实例（同一 display 上的截图节点 + libei 输入 socket）
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GamescopeInstance {
    pub display_no: u32,
    pub pipewire_node_id: u32,
    pub eis_socket_path: String,
}

#[derive(Default, Clone)]
pub(super) struct Snapshot {
    pub adb: Vec<AdbDevice>,
    pub windows: Vec<Win32Window>,
    pub sockets: Vec<String>,
    pub gamescope: Vec<GamescopeInstance>,
}
#[derive(Default)]
pub(super) struct Devices(Mutex<Snapshot>);

impl Devices {
    pub(super) fn snapshot(&self) -> Result<Snapshot, String> {
        self.0
            .lock()
            .map(|data| data.clone())
            .map_err(|e| e.to_string())
    }
    fn publish<T: Clone>(
        &self,
        result: Vec<T>,
        dest: fn(&mut Snapshot) -> &mut Vec<T>,
    ) -> Result<Vec<T>, String> {
        let copy = result.clone();
        let mut data = self.0.lock().map_err(|e| e.to_string())?;
        *dest(&mut data) = copy;
        Ok(result)
    }
    pub(super) fn find_adb(&self) -> Result<Vec<AdbDevice>, String> {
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
        info!("find_adb_devices: {} device(s)", result_devices.len());
        self.publish(result_devices, |s| &mut s.adb)
    }
    pub(super) fn find_windows(
        &self,
        class_regex: Option<String>,
        window_regex: Option<String>,
    ) -> Result<Vec<Win32Window>, String> {
        let (windows, _) = discover_desktop_windows(class_regex, window_regex, false)?;
        self.publish(windows, |s| &mut s.windows)
    }
    pub(super) fn find_sockets(&self) -> Result<Vec<String>, String> {
        let result_sockets = toolkit::wlroots_sockets()?;
        info!(
            "find_wlroots_sockets: {} wlroots socket(s)",
            result_sockets.len()
        );
        self.publish(result_sockets, |s| &mut s.sockets)
    }
    pub(super) fn find_gamescope(&self) -> Result<Vec<GamescopeInstance>, String> {
        let instances = LinuxToolkit::load()?.gamescope_instances()?;

        let result_instances: Vec<GamescopeInstance> = instances
            .into_iter()
            .map(|i| GamescopeInstance {
                display_no: i.display_no,
                pipewire_node_id: i.pipewire_node_id,
                eis_socket_path: i.eis_socket_path,
            })
            .collect();

        info!(
            "find_gamescope_instances: {} instance(s)",
            result_instances.len()
        );
        self.publish(result_instances, |s| &mut s.gamescope)
    }
}
pub(super) fn diagnose_windows(
    class_regex: Option<String>,
    window_regex: Option<String>,
) -> Result<&'static str, String> {
    discover_desktop_windows(class_regex, window_regex, true).map(|(_, reason)| reason)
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

fn discover_desktop_windows(
    class_regex: Option<String>,
    window_regex: Option<String>,
    diagnostics: bool,
) -> Result<(Vec<Win32Window>, &'static str), String> {
    let class_re = class_regex.as_ref().and_then(|r| regex::Regex::new(r).ok());
    let window_re = window_regex
        .as_ref()
        .and_then(|r| regex::Regex::new(r).ok());

    #[cfg(target_os = "windows")]
    let (all_candidates, enum_count, toolkit_count) = {
        let enum_res = toolkit::enumerate_all_windows();
        let toolkit_res = toolkit::desktop_windows();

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
        let windows = toolkit::desktop_windows()?;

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
                window_diagnostics::mismatch_reason(
                    all_candidates
                        .iter()
                        .filter(|window| window.visible)
                        .map(|window| {
                            (
                                class.is_match(&window.class_name),
                                title.is_match(&window.window_name),
                            )
                        }),
                )
            }
            _ => "noWindowsHint",
        };
        return Ok((result_windows, reason));
    }

    #[cfg(target_os = "windows")]
    {
        if result_windows.is_empty() {
            let near_misses =
                collect_near_miss_windows(&all_candidates, class_re.as_ref(), window_re.as_ref());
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
                    toolkit::describe_monitors(),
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
                toolkit::describe_monitors(),
                matched_summary.join("; ")
            );
        }
    }

    #[cfg(not(target_os = "windows"))]
    info!("find_win32_windows: {} window(s)", result_windows.len());

    Ok((result_windows, "noWindowsHint"))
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
}
