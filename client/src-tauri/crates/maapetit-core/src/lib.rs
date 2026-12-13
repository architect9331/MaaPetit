//! Host integration and lifecycle for desktop and daemon.
mod commands;

pub use commands::file_ops::{
    check_exe_path, cleanup_expired_logs, clear_log_files, export_logs, get_cwd, get_data_dir,
    get_exe_dir, local_file_exists, read_local_file, read_local_file_base64,
    resolve_local_file_path, set_executable, ExportClientContext,
};
pub use commands::storage_cleanup::{
    cleanup_cache_artifacts_impl, clear_unused_webview2_runtime_impl, enforce_log_size_budgets_at,
    get_storage_usage_impl, run_pre_window_cleanup, trim_log_budgets_impl, CacheCleanupResult,
    CleanupStats, StorageUsageReport,
};
#[cfg(windows)]
pub use commands::system::migrate_legacy_autostart;
pub use commands::system::{
    autostart_disable, autostart_enable, autostart_is_enabled, cleanup_core_before_exit, get_arch,
    get_os, get_process_path_from_hwnd, get_start_instance, get_system_info_with_runtime,
    get_webview2_dir, has_quit_after_run_flag, init_cli, is_autostart, is_elevated,
    is_workstation_locked, run_action_impl, run_and_wait, run_pretask_impl, set_mouse_hotkeys_impl,
    set_pre_action_stop_impl, MouseHotkeyBinding,
};
pub use commands::types::{SystemInfo, WebView2DirInfo};
