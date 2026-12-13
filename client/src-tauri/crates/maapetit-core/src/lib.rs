//! Shared runtime API for the desktop client and headless daemon.

mod commands;
mod events;
mod hdr;
mod mouse_guard;
mod mxu_actions;
mod screenshot_service;
mod web_server;

pub use commands::account_state::get_account_state_impl;
pub use commands::aggregator::{
    aggregator_cache_status_impl, aggregator_clear_cache_impl, aggregator_fetch_impl,
    aggregator_get_icon_impl, aggregator_mutate_impl, AggregatorCacheStatus, AggregatorError,
    AggregatorFetchRequest, AggregatorFetchResponse, AggregatorIconResponse,
    AggregatorMutateRequest, AggregatorMutateResponse, AggregatorState,
};
pub use commands::app_config::{
    notify_config_changed_impl, take_config_recovery_notice_impl, AppConfigState,
    ConfigRecoveryNotice,
};
pub use commands::credential::{
    credential_status_impl, delete_credential_impl, migrate_legacy_at_startup, set_credential_impl,
    CredentialStatus,
};
pub use commands::download::{
    cancel_download, download_file_impl, get_github_release_by_version_impl,
    get_github_releases_impl, GitHubFetchError,
};
pub use commands::file_ops::{
    check_exe_path, cleanup_expired_logs, clear_log_files, export_logs, get_cwd, get_data_dir,
    get_exe_dir, local_file_exists, read_local_file, read_local_file_base64, set_executable,
    ExportClientContext,
};
pub use commands::harvest_stats::{get_harvest_stats_impl,clear_harvest_stats_impl};
pub use commands::fishing_stats::{clear_fishing_stats_impl, get_fishing_stats_impl};
pub use commands::library_diagnostics::FailureNotice;
pub use commands::maa_agent::{start_tasks_impl, stop_agent_impl, AgentOutputEvent};
pub use commands::maa_core::{
    check_version_impl, connect_controller_impl, create_instance_impl, destroy_instance_impl,
    destroy_resource_impl, diagnose_win32_windows_impl, find_adb_devices_impl,
    find_gamescope_instances_impl, find_win32_windows_impl, find_wlroots_sockets_impl,
    get_cached_image_impl, get_connection_status_impl, get_resource_hash_impl,
    get_task_status_impl, get_version_impl, init_impl, is_resource_loaded_impl, is_running_impl,
    load_resource_impl, override_pipeline_impl, post_click_impl, post_screencap_impl,
    release_controller_impl, run_task_impl, screenshot_subscribe_impl, screenshot_unsubscribe_impl,
    set_hdr_capture_settings_impl, set_resource_dir_impl, stop_task_impl, take_stop_request_impl,
    ReleaseControllerOutcome,
};
pub use commands::maa_library::load as load_maa_library;
pub use commands::mirrorchyan::check_mirrorchyan_update_impl;
pub use commands::notification::{
    qq_bind_poll, qq_bind_start, send_external_notifications, send_external_notifications_v2,
    test_external_notification, test_external_notification_v2, ChannelDeliveryResult,
    NotificationChannelResult, NotificationConfig, QqBindPollResult, QqBindStartResult,
};
pub use commands::project_patch::apply_project_patch;
pub use commands::redeem_codes::{get_redeem_codes_state_impl, set_redeem_code_status_impl};
pub use commands::state::{
    clear_instance_logs_impl, get_all_logs_impl, get_all_states_impl, get_instance_state_impl,
    log_to_stdout, push_log_impl,
};
pub use commands::storage_cleanup::{
    cleanup_cache_artifacts_impl, clear_unused_webview2_runtime_impl, enforce_log_size_budgets_at,
    get_storage_usage_impl, run_pre_window_cleanup, trim_log_budgets_impl, CacheCleanupResult,
    CleanupStats, StorageUsageReport,
};
#[cfg(windows)]
pub use commands::system::migrate_legacy_autostart;
pub use commands::system::{
    autostart_disable, autostart_enable, autostart_is_enabled, check_vcredist_missing,
    cleanup_core_before_exit, get_arch, get_maa_library_failure_impl, get_os,
    get_process_path_from_hwnd, get_start_instance, get_system_info_with_runtime,
    get_web_server_info, get_web_server_port, get_webview2_dir, has_quit_after_run_flag, init_cli,
    is_autostart, is_elevated, is_process_running, is_workstation_locked, maa_set_save_draw_impl,
    retry_load_maa_library_impl, run_action_impl, run_and_wait, run_pretask_impl,
    set_mouse_hotkeys_impl, set_pre_action_stop_impl, MouseHotkeyBinding,
};
pub use commands::telemetry::{
    init_at_startup as init_telemetry_at_startup, telemetry_init, telemetry_set_enabled,
    TelemetryInitConfig,
};
pub use commands::types::{
    AdbDevice, AgentConfig, AllInstanceStates, ChangesJson, ConnectionStatus, ControllerConfig,
    ControllerInfo, DownloadResult, GamescopeInstance, GitHubRelease, InstanceState, LogEntryDto,
    MaaCallbackEvent, MaaState, StateChangedEvent, SystemInfo, TaskConfig, TaskStatus,
    VersionCheckResult, WebView2DirInfo, Win32Window,
};
pub use commands::update::{
    apply_full_update, apply_incremental_update, check_changes_json, cleanup_dir_contents,
    cleanup_extract_dir, cleanup_update_artifacts, end_update_install_impl, extract_zip,
    fallback_update, move_file_to_old, try_begin_update_install, verify_update_restart,
};
pub use commands::user_routes::{delete_user_route, list_routes, save_user_route};
pub use commands::utils::{
    emit_callback_event, emit_state_changed, get_app_data_dir, get_exe_directory, get_logs_dir,
    normalize_path, set_runtime_dirs, set_user_agent_runtime,
};
pub use commands::window_hold::{acquire_window_hold, release_window_hold};
pub use events::{CoreEvent, EventBus, EventSink};
pub use mouse_guard::{is_armed as mouse_guard_is_armed, maybe_run_cli as run_mouse_guard_cli};
pub use web_server::{set_web_server_enabled, start_web_server, WebServerInfo, DEFAULT_PORT};
