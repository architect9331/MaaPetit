//! MaaFramework runtime, agents, callbacks and task lifecycle.

mod commands;
mod events;
mod mxu_actions;
mod stream;
mod screenshot_service;
pub use screenshot_service::{screenshot_subscribe, screenshot_unsubscribe};

pub use commands::library_diagnostics::FailureNotice;
pub use commands::maa_agent::resolve_agent_exec_path;
pub use commands::maa_agent::{stop_agent, TaskStart};
pub use commands::maa_core::{
    check_version, connect_controller, create_instance, destroy_instance, destroy_resource,
    diagnose_win32_windows, find_adb_devices, find_gamescope_instances, find_win32_windows,
    find_wlroots_sockets, get_cached_image, get_connection_status, get_resource_hash,
    get_task_status, get_version, init, is_resource_loaded, is_running, load_resource,
    override_pipeline, post_click, post_screencap, release_controller, run_task,
    set_hdr_capture_settings, set_resource_dir,
    request_stop, stop_task, ReleaseControllerOutcome, StopOutcome,
};
pub use commands::maa_library::{
    check_vcredist_missing, configure_logging, ensure_loaded,
    failure_notice as maa_library_failure, maa_set_save_draw,
};
pub use commands::maa_library::{initialized_version, load as load_maa_library};
pub use commands::state::{
    clear_instance_logs, get_all_logs, get_all_states, get_instance_state, log_to_stdout, push_log,
};
pub use commands::types::{
    ActiveRun, AdbDevice, AgentConfig, AllInstanceStates, ConnectionStatus, ControllerConfig,
    GamescopeInstance, InstanceState, LogEntryDto, MaaState, RunPhase,
    RunTrigger, StopReason, StopSignal, TaskConfig, TaskGroup, TaskStatus,
    VersionCheckResult, Win32Window,
};
pub use commands::update::{
    end_update_install, try_begin_update_install, verify_update_restart, AdmissionError, Prepared, Reservation,
};
pub use commands::utils::maa_library_filename;
pub use commands::utils::{emit_callback_event, emit_config_changed, emit_state_changed};
pub use commands::window_hold::{acquire_window_hold, release_window_hold};
pub use events::{AgentOutputEvent, MaaCallbackEvent, StateChangedEvent, CoreEvent, EventBus, EventSink};

pub use commands::{maa_core::capture_frame_size, shop_ocr};

#[cfg(test)]
pub(crate) use commands::maa_core::stop_from_action;
