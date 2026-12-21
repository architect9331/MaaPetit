use super::*;

/// 获取宿主机架构（macOS 上优先识别真实硬件架构，避免 Rosetta 误判）
fn detect_host_arch() -> String {
    #[cfg(target_os = "macos")]
    {
        use std::ffi::CString;
        use std::ptr;

        // SAFETY: The CString and integer output remain live and size matches the output storage.
        unsafe {
            let name = CString::new("hw.optional.arm64").expect("valid sysctl name");
            let mut value: libc::c_int = 0;
            let mut size = std::mem::size_of::<libc::c_int>() as libc::size_t;

            if libc::sysctlbyname(
                name.as_ptr(),
                &mut value as *mut _ as *mut libc::c_void,
                &mut size,
                ptr::null_mut(),
                0,
            ) == 0
            {
                return if value == 1 {
                    "arm64".to_string()
                } else {
                    "x86_64".to_string()
                };
            }
        }
    }

    std::env::consts::ARCH.to_string()
}

/// 检查当前进程是否以管理员权限运行
pub fn is_elevated() -> bool {
    #[cfg(windows)]
    {
        use winsafe::co::{TOKEN, TOKEN_INFORMATION_CLASS};
        use winsafe::{TokenInfo, HPROCESS};

        if let Ok(token_handle) = HPROCESS::GetCurrentProcess().OpenProcessToken(TOKEN::QUERY) {
            let result = token_handle.GetTokenInformation(TOKEN_INFORMATION_CLASS::Elevation);
            if let Ok(TokenInfo::Elevation(elevation)) = result {
                elevation.TokenIsElevated()
            } else {
                false
            }
        } else {
            false
        }
    }

    #[cfg(not(windows))]
    {
        // 非 Windows 平台：检查是否为 root
        // SAFETY: geteuid takes no arguments and has no caller preconditions.
        unsafe { libc::geteuid() == 0 }
    }
}

/// 检查当前 Windows 工作站是否处于锁屏状态（仅 Windows 生效，其他平台恒为 false）
///
/// 原理：锁屏时输入桌面会切换到 Winlogon 安全桌面，普通用户进程无法打开该桌面，
/// `OpenInputDesktop` 返回 Err；未锁屏时可正常打开 "Default" 输入桌面。
pub fn is_workstation_locked() -> bool {
    #[cfg(windows)]
    {
        use winsafe::co::DESKTOP_RIGHTS;
        use winsafe::HDESK;

        HDESK::OpenInputDesktop(None, false, DESKTOP_RIGHTS::READOBJECTS).is_err()
    }

    #[cfg(not(windows))]
    {
        false
    }
}

/// 获取系统架构
pub fn get_arch() -> String {
    detect_host_arch()
}

/// 获取操作系统类型
pub fn get_os() -> String {
    std::env::consts::OS.to_string()
}

/// 获取系统信息（无 Tauri 依赖，由调用方传入宿主运行时版本标识）
pub fn get_system_info_with_runtime(tauri_version: String) -> SystemInfo {
    // 获取操作系统名称
    let os = std::env::consts::OS.to_string();

    // 获取操作系统版本
    let info = os_info::get();
    let os_version = format!("{} {}", info.os_type(), info.version());

    // 获取系统架构
    let arch = detect_host_arch();

    SystemInfo {
        os,
        os_version,
        arch,
        tauri_version,
    }
}

/// 获取系统信息（无 Tauri 依赖，使用 `utils::runtime_version()` 作为运行时版本标识）
pub fn get_system_info_core() -> SystemInfo {
    get_system_info_with_runtime(maapetit_platform::runtime_version())
}

/// 获取当前使用的 WebView2 目录
pub fn get_webview2_dir() -> WebView2DirInfo {
    if let Ok(folder) = std::env::var("WEBVIEW2_BROWSER_EXECUTABLE_FOLDER") {
        WebView2DirInfo {
            path: folder,
            system: false,
        }
    } else {
        // 没有设置自定义目录，使用系统 WebView2
        WebView2DirInfo {
            path: String::new(),
            system: true,
        }
    }
}

#[cfg(windows)]
// SAFETY: This declaration matches the Win32 SHORT WINAPI GetAsyncKeyState(int) ABI.
unsafe extern "system" {
    fn GetAsyncKeyState(vkey: i32) -> i16;
}

#[cfg(windows)]
pub(super) fn mouse_key_down(vk: i32) -> bool {
    // SAFETY: GetAsyncKeyState accepts an integer virtual key and retains no references.
    unsafe { (GetAsyncKeyState(vk) as u16) & 0x8000 != 0 }
}
