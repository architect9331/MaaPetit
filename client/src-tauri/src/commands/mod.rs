//! Tauri 桌面壳命令模块
//!
//! 桌面专属模块（托盘、悬浮窗、系统重启）保留在 `mxu` 壳中；
//! 所有核心业务命令均通过 `core_bridge` / `system` 薄封装委托给 `maapetit_core`。

pub(crate) mod core_bridge;
pub(crate) mod debug_overlay;
pub(crate) mod fishing_overlay;
pub(crate) mod system;
pub(crate) mod tray;
pub(crate) mod minimap;
pub(crate) mod minimap_logic;
pub(crate) mod window_pin;
pub(crate) mod overlay_common;
