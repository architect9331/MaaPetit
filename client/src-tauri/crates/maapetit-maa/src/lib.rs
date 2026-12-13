//! MaaFramework runtime, agents, callbacks and task lifecycle.

mod commands;
mod events;
mod mxu_actions;
mod screenshot_service;

pub use commands::library_diagnostics::FailureNotice;
pub use commands::maa_agent::resolve_child_exec_path;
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
pub use commands::maa_library::{
    check_vcredist_missing, configure_logging, ensure_loaded, get_maa_library_failure_impl,
    maa_set_save_draw_impl, retry_load_maa_library_impl,
};
pub use commands::maa_library::{initialized_version, load as load_maa_library};
pub use commands::state::{
    clear_instance_logs_impl, get_all_logs_impl, get_all_states_impl, get_instance_state_impl,
    log_to_stdout, push_log_impl,
};
pub use commands::types::{
    AdbDevice, AgentConfig, AllInstanceStates, ConnectionStatus, ControllerConfig,
    GamescopeInstance, InstanceState, LogEntryDto, MaaCallbackEvent, MaaState, StateChangedEvent,
    TaskConfig, TaskStatus, VersionCheckResult, Win32Window,
};
pub use commands::update::{
    end_update_install_impl, try_begin_update_install, verify_update_restart,
};
pub use commands::utils::maa_library_filename;
pub use commands::utils::{emit_callback_event, emit_config_changed, emit_state_changed};
pub use commands::window_hold::{acquire_window_hold, release_window_hold};
pub use events::{CoreEvent, EventBus, EventSink};
