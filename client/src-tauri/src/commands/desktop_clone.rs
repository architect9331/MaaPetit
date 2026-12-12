use serde::Serialize;
use std::path::PathBuf;
use std::sync::Mutex;
use tauri::State;

const ERROR_NOT_FOUND: i32 = 1168;

#[derive(Default)]
pub struct DesktopCloneState {
    #[cfg(target_os = "windows")]
    process: Mutex<Option<HelperProcess>>,
}

#[cfg(target_os = "windows")]
struct HelperProcess {
    handle: isize,
    process_id: u32,
}

#[cfg(target_os = "windows")]
unsafe impl Send for HelperProcess {}

#[derive(Debug, Clone, Serialize)]
pub struct DesktopCloneStatus {
    pub supported: bool,
    pub child_sessions_enabled: bool,
    pub helper_running: bool,
    pub session_id: Option<u32>,
    pub clone_app_ready: bool,
    pub is_child_instance: bool,
}

#[tauri::command]
pub fn desktop_clone_is_supported() -> bool {
    cfg!(target_os = "windows") && helper_path().is_some()
}

#[tauri::command]
pub fn desktop_clone_is_child_instance() -> bool {
    crate::commands::system::is_desktop_clone_instance()
}

#[tauri::command]
pub fn desktop_clone_status(
    state: State<'_, DesktopCloneState>,
) -> Result<DesktopCloneStatus, String> {
    status_impl(&state)
}

#[tauri::command]
pub fn desktop_clone_start(state: State<'_, DesktopCloneState>) -> Result<(), String> {
    start_impl(&state)
}

#[tauri::command]
pub fn desktop_clone_stop(state: State<'_, DesktopCloneState>) -> Result<(), String> {
    stop_impl(&state)
}

#[tauri::command]
pub fn desktop_clone_mark_ready() -> Result<(), String> {
    if !crate::commands::system::is_desktop_clone_instance() {
        return Err("只有桌面分身实例可以报告启动就绪。".to_string());
    }
    Ok(())
}

pub fn stop_before_exit(state: &DesktopCloneState) {
    if let Err(error) = stop_impl(state) {
        log::error!("Failed to stop desktop clone during application exit: {error}");
    }
}

fn status_impl(state: &DesktopCloneState) -> Result<DesktopCloneStatus, String> {
    #[cfg(target_os = "windows")]
    {
        let mut process = state
            .process
            .lock()
            .map_err(|_| "桌面分身进程状态锁已损坏".to_string())?;
        let helper_running = match process.as_ref() {
            Some(helper) => {
                if helper_process_running(helper)? {
                    true
                } else {
                    if let Some(helper) = process.take() {
                        close_helper_process(helper);
                    }
                    false
                }
            }
            None => false,
        };
        drop(process);

        let session_id = try_get_child_session_id()?;
        Ok(DesktopCloneStatus {
            supported: helper_path().is_some(),
            child_sessions_enabled: child_sessions_enabled()?,
            helper_running,
            session_id,
            clone_app_ready: helper_running && session_id.is_some(),
            is_child_instance: crate::commands::system::is_desktop_clone_instance(),
        })
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = state;
        Ok(DesktopCloneStatus {
            supported: false,
            child_sessions_enabled: false,
            helper_running: false,
            session_id: None,
            clone_app_ready: false,
            is_child_instance: false,
        })
    }
}

fn start_impl(state: &DesktopCloneState) -> Result<(), String> {
    if crate::commands::system::is_desktop_clone_instance() {
        return Err("桌面分身实例不能再启动其他分身。".to_string());
    }

    #[cfg(target_os = "windows")]
    {
        let mut process = state
            .process
            .lock()
            .map_err(|_| "桌面分身进程状态锁已损坏".to_string())?;
        if let Some(helper) = process.as_ref() {
            if helper_process_running(helper)? {
                return Ok(());
            }
            if let Some(helper) = process.take() {
                close_helper_process(helper);
            }
        }

        let helper = helper_path().ok_or_else(|| {
            "找不到 DesktopCloneHost.exe，请先构建桌面分身辅助程序。".to_string()
        })?;
        let executable = desktop_clone_executable_path()?;
        if !executable.is_file() {
            return Err(format!(
                "找不到桌面分身启动程序：{}",
                executable.display()
            ));
        }

        let helper_process = launch_helper_elevated(&helper, &executable)?;
        log::info!(
            "Started desktop clone helper (pid={}, helper={}, target={})",
            helper_process.process_id,
            helper.display(),
            executable.display()
        );
        *process = Some(helper_process);
        Ok(())
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = state;
        Err("桌面分身目前仅支持 Windows。".to_string())
    }
}

fn stop_impl(state: &DesktopCloneState) -> Result<(), String> {
    if crate::commands::system::is_desktop_clone_instance() {
        return Err("桌面分身实例不能关闭父级分身会话。".to_string());
    }

    #[cfg(target_os = "windows")]
    {
        let child_session = try_get_child_session_id()?;
        if let Some(session_id) = child_session {
            unsafe {
                if WTSLogoffSession(std::ptr::null_mut(), session_id, 1) == 0 {
                    let error = std::io::Error::last_os_error();
                    if error.raw_os_error() != Some(ERROR_NOT_FOUND) {
                        return Err(format!("注销桌面分身会话失败：{error}"));
                    }
                }
            }
        }

        let mut process = state
            .process
            .lock()
            .map_err(|_| "桌面分身进程状态锁已损坏".to_string())?;
        if let Some(helper) = process.take() {
            terminate_helper_process(helper)?;
        }
        log::info!("Stopped desktop clone");
        Ok(())
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = state;
        Err("桌面分身目前仅支持 Windows。".to_string())
    }
}

#[cfg(target_os = "windows")]
fn launch_helper_elevated(
    helper: &std::path::Path,
    executable: &std::path::Path,
) -> Result<HelperProcess, String> {
    use std::os::windows::ffi::OsStrExt;

    let verb: Vec<u16> = "runas".encode_utf16().chain(Some(0)).collect();
    let file: Vec<u16> = helper
        .as_os_str()
        .encode_wide()
        .chain(Some(0))
        .collect();
    let parameters_text = format!("\"{}\"", executable.display());
    let parameters: Vec<u16> = parameters_text.encode_utf16().chain(Some(0)).collect();
    let directory: Vec<u16> = helper
        .parent()
        .unwrap_or_else(|| std::path::Path::new("."))
        .as_os_str()
        .encode_wide()
        .chain(Some(0))
        .collect();

    let mut info: ShellExecuteInfoW = unsafe { std::mem::zeroed() };
    info.cb_size = std::mem::size_of::<ShellExecuteInfoW>() as u32;
    info.f_mask = SEE_MASK_NOCLOSEPROCESS;
    info.verb = verb.as_ptr();
    info.file = file.as_ptr();
    info.parameters = parameters.as_ptr();
    info.directory = directory.as_ptr();
    info.show = SW_SHOWNORMAL;

    unsafe {
        if ShellExecuteExW(&mut info) == 0 {
            let error = std::io::Error::last_os_error();
            if error.raw_os_error() == Some(1223) {
                return Err("用户取消了管理员权限请求，桌面分身未启动。".to_string());
            }
            return Err(format!(
                "请求以管理员权限启动 DesktopCloneHost.exe 失败：{error}"
            ));
        }
    }

    if info.process.is_null() {
        return Err("Windows 已启动辅助程序，但未返回进程句柄。".to_string());
    }

    let process_id = unsafe { GetProcessId(info.process) };
    if process_id == 0 {
        let error = std::io::Error::last_os_error();
        unsafe {
            CloseHandle(info.process);
        }
        return Err(format!("读取桌面分身辅助程序 PID 失败：{error}"));
    }

    Ok(HelperProcess {
        handle: info.process as isize,
        process_id,
    })
}

#[cfg(target_os = "windows")]
fn helper_process_running(helper: &HelperProcess) -> Result<bool, String> {
    let result = unsafe { WaitForSingleObject(helper.handle as *mut std::ffi::c_void, 0) };
    match result {
        WAIT_OBJECT_0 => Ok(false),
        WAIT_TIMEOUT => Ok(true),
        _ => Err(format!(
            "检查桌面分身辅助程序失败：{}",
            std::io::Error::last_os_error()
        )),
    }
}

#[cfg(target_os = "windows")]
fn close_helper_process(helper: HelperProcess) {
    unsafe {
        CloseHandle(helper.handle as *mut std::ffi::c_void);
    }
}

#[cfg(target_os = "windows")]
fn terminate_helper_process(helper: HelperProcess) -> Result<(), String> {
    let handle = helper.handle as *mut std::ffi::c_void;
    let running = helper_process_running(&helper)?;
    if running {
        unsafe {
            if TerminateProcess(handle, 0) == 0 {
                let error = std::io::Error::last_os_error();
                CloseHandle(handle);
                return Err(format!("关闭桌面分身辅助程序失败：{error}"));
            }
            if WaitForSingleObject(handle, 10_000) != WAIT_OBJECT_0 {
                let error = std::io::Error::last_os_error();
                CloseHandle(handle);
                return Err(format!("等待桌面分身辅助程序退出失败：{error}"));
            }
        }
    }
    unsafe {
        CloseHandle(handle);
    }
    Ok(())
}

fn helper_path() -> Option<PathBuf> {
    let project_dir = crate::commands::utils::normalize_path(
        &crate::commands::utils::get_exe_directory().ok()?.to_string_lossy(),
    );
    let mut candidates = vec![
        project_dir.join("DesktopCloneHost.exe"),
        project_dir
            .join(".build")
            .join("desktop-clone-host-publish")
            .join("DesktopCloneHost.exe"),
    ];

    if let Ok(current_exe) = std::env::current_exe() {
        if let Some(parent) = current_exe.parent() {
            candidates.insert(0, parent.join("DesktopCloneHost.exe"));
        }
    }

    candidates.into_iter().find(|path| path.is_file())
}

/// 调试模式复用当前的 target/debug 可执行文件；正式构建启动发布目录中的 MaaPetit.exe。
fn desktop_clone_executable_path() -> Result<PathBuf, String> {
    #[cfg(debug_assertions)]
    {
        return std::env::current_exe()
            .map_err(|error| format!("获取当前调试程序路径失败：{error}"));
    }

    #[cfg(not(debug_assertions))]
    {
        Ok(crate::commands::utils::get_exe_directory()
            .map_err(|error| format!("获取项目根目录失败：{error}"))?
            .join("MaaPetit.exe"))
    }
}

#[cfg(target_os = "windows")]
fn child_sessions_enabled() -> Result<bool, String> {
    let mut enabled = 0;
    unsafe {
        if WTSIsChildSessionsEnabled(&mut enabled) == 0 {
            return Err(format!(
                "读取 Windows Child Session 状态失败：{}",
                std::io::Error::last_os_error()
            ));
        }
    }
    Ok(enabled != 0)
}

#[cfg(not(target_os = "windows"))]
fn child_sessions_enabled() -> Result<bool, String> {
    Ok(false)
}

#[cfg(target_os = "windows")]
fn try_get_child_session_id() -> Result<Option<u32>, String> {
    let mut session_id = u32::MAX;
    unsafe {
        if WTSGetChildSessionId(&mut session_id) == 0 {
            let error = std::io::Error::last_os_error();
            if error.raw_os_error() == Some(ERROR_NOT_FOUND) {
                return Ok(None);
            }
            return Err(format!(
                "读取 Windows Child Session ID 失败：{error}"
            ));
        }
    }
    Ok((session_id != u32::MAX).then_some(session_id))
}

#[cfg(target_os = "windows")]
const SEE_MASK_NOCLOSEPROCESS: u32 = 0x0000_0040;
#[cfg(target_os = "windows")]
const SW_SHOWNORMAL: i32 = 1;
#[cfg(target_os = "windows")]
const WAIT_OBJECT_0: u32 = 0;
#[cfg(target_os = "windows")]
const WAIT_TIMEOUT: u32 = 258;

#[cfg(target_os = "windows")]
#[repr(C)]
struct ShellExecuteInfoW {
    cb_size: u32,
    f_mask: u32,
    hwnd: *mut std::ffi::c_void,
    verb: *const u16,
    file: *const u16,
    parameters: *const u16,
    directory: *const u16,
    show: i32,
    h_inst_app: *mut std::ffi::c_void,
    id_list: *mut std::ffi::c_void,
    class: *const u16,
    hkey_class: *mut std::ffi::c_void,
    hot_key: u32,
    icon_or_monitor: *mut std::ffi::c_void,
    process: *mut std::ffi::c_void,
}

#[cfg(target_os = "windows")]
#[link(name = "shell32")]
extern "system" {
    fn ShellExecuteExW(info: *mut ShellExecuteInfoW) -> i32;
}

#[cfg(target_os = "windows")]
#[link(name = "kernel32")]
extern "system" {
    fn GetProcessId(process: *mut std::ffi::c_void) -> u32;
    fn WaitForSingleObject(handle: *mut std::ffi::c_void, milliseconds: u32) -> u32;
    fn TerminateProcess(process: *mut std::ffi::c_void, exit_code: u32) -> i32;
    fn CloseHandle(handle: *mut std::ffi::c_void) -> i32;
}

#[cfg(target_os = "windows")]
#[link(name = "wtsapi32")]
extern "system" {
    fn WTSIsChildSessionsEnabled(enabled: *mut i32) -> i32;
    fn WTSGetChildSessionId(session_id: *mut u32) -> i32;
    fn WTSLogoffSession(server: *mut std::ffi::c_void, session_id: u32, wait: i32) -> i32;
}
