//! MaaPetit 核心业务命令与运行时服务模块（无 Tauri 依赖）

pub(crate) mod types;
pub(crate) mod utils;

pub(crate) mod file_ops;
pub(crate) mod library_diagnostics;
pub(crate) mod maa_agent;
pub(crate) mod maa_core;
pub(crate) mod maa_library;
pub(crate) mod state;
pub(crate) mod storage_cleanup;
pub(crate) mod system;
pub(crate) mod update;
mod window_diagnostics;
pub(crate) mod window_hold;
