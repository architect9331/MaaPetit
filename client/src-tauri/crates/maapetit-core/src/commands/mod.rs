//! MaaPetit 核心业务命令与运行时服务模块（无 Tauri 依赖）

pub(crate) mod types;
pub(crate) mod utils;

pub(crate) mod account_state;
pub(crate) mod aggregator;
pub(crate) mod app_config;
pub(crate) mod credential;
pub(crate) mod credential_store;
mod diagnostic_images;
mod diagnostic_upload;
pub(crate) mod download;
pub(crate) mod file_ops;
pub(crate) mod fishing_stats;
pub(crate) mod harvest_stats;
pub(crate) mod library_diagnostics;
pub(crate) mod maa_agent;
pub(crate) mod maa_core;
pub(crate) mod maa_library;
pub(crate) mod mirrorchyan;
pub(crate) mod notification;
pub(crate) mod project_patch;
pub(crate) mod redeem_codes;
pub(crate) mod state;
pub(crate) mod storage_cleanup;
pub(crate) mod system;
mod task_diagnostics;
pub(crate) mod telemetry;
pub(crate) mod update;
mod update_mirrors;
pub(crate) mod user_routes;
mod window_diagnostics;
pub(crate) mod window_hold;
