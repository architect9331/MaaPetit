#![forbid(unsafe_code)]

use super::*;

/// 核心退出收尾（无 Tauri 依赖）：清理 Agent 子进程、关闭鼠标守护并刷新遥测。
///
/// 各子步骤均幂等，可安全在无头守护进程退出或桌面壳退出/重启中重复调用。
pub fn cleanup_core_before_exit(maa_state: Option<&MaaState>) {
    if let Some(state) = maa_state {
        state.cleanup_all_agent_children();
    }
    #[cfg(windows)]
    maapetit_platform::shutdown_mouse_guard();
    maapetit_telemetry::on_app_exit();
}
