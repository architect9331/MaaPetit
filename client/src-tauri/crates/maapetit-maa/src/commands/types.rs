//! 类型定义
//!
//! 包含 Tauri 命令使用的数据结构和枚举

use std::collections::{BTreeMap, HashMap, VecDeque};
use std::path::PathBuf;
use std::process::Child;
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};

use maa_framework::resource::Resource;
use maapetit_hdr::{BoundAgentClient, BoundTasker, ManagedController};

// ============================================================================
// 数据类型定义
// ============================================================================

/// ADB 设备信息
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AdbDevice {
    pub name: String,
    pub adb_path: String,
    pub address: String,
    #[serde(with = "u64_as_string")]
    pub screencap_methods: u64,
    #[serde(with = "u64_as_string")]
    pub input_methods: u64,
    pub config: String,
}

/// 将 u64 序列化/反序列化为字符串，避免 JavaScript 精度丢失
mod u64_as_string {
    use serde::{self, Deserialize, Deserializer, Serializer};

    pub fn serialize<S>(value: &u64, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: Serializer,
    {
        serializer.serialize_str(&value.to_string())
    }

    pub fn deserialize<'de, D>(deserializer: D) -> Result<u64, D::Error>
    where
        D: Deserializer<'de>,
    {
        let s = String::deserialize(deserializer)?;
        s.parse::<u64>().map_err(serde::de::Error::custom)
    }
}

/// Win32 窗口信息
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Win32Window {
    pub handle: u64,
    pub class_name: String,
    pub window_name: String,
}

/// gamescope 实例（同一 display 上的截图节点 + libei 输入 socket）
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GamescopeInstance {
    pub display_no: u32,
    pub pipewire_node_id: u32,
    pub eis_socket_path: String,
}

/// 控制器类型
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(tag = "type")]
pub enum ControllerConfig {
    Adb {
        adb_path: String,
        address: String,
        screencap_methods: String, // u64 作为字符串传递，避免 JS 精度丢失
        input_methods: String,     // u64 作为字符串传递
        config: String,
        #[serde(default)]
        display_short_side: Option<i32>,
    },
    Win32 {
        handle: u64,
        screencap_method: u64,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        screencap_fallbacks: Vec<u64>,
        mouse_method: u64,
        keyboard_method: u64,
        #[serde(default)]
        display_short_side: Option<i32>,
        /// 前端可选透传的 HDR 模式（入池前会同步至全局原子配置并归约为 `hdr_proxy`）。
        #[serde(default, skip_serializing_if = "Option::is_none")]
        hdr_mode: Option<String>,
        /// 前端可选透传的 HDR 亮度补偿 50..=150（不参与池键区分，拖动滑块不重建控制器）。
        #[serde(default, skip_serializing_if = "Option::is_none")]
        hdr_brightness: Option<u16>,
        /// 标准化后的池键标志：仅区分 `Off` (`false`) 与 `Auto|Force` (`true`)。
        #[serde(default, skip_serializing_if = "Option::is_none")]
        hdr_proxy: Option<bool>,
    },
    MacOS {
        handle: u64,
        screencap_method: u64,
        input_method: u64,
        #[serde(default)]
        display_short_side: Option<i32>,
    },
    WlRoots {
        wlr_socket_path: String,
        #[serde(default)]
        use_win32_vk_code: bool,
        #[serde(default)]
        display_short_side: Option<i32>,
    },
    Gamepad {
        handle: u64,
        #[serde(default)]
        gamepad_type: Option<String>,
        #[serde(default)]
        screencap_method: Option<u64>,
        #[serde(default)]
        display_short_side: Option<i32>,
    },
    PlayCover {
        address: String,
        #[serde(default)]
        uuid: Option<String>,
        #[serde(default)]
        display_short_side: Option<i32>,
    },
    /// Linux 原生控制器（截图：Wlr/PipeWire，输入：Wlr/UInput/Libei）
    Linux {
        screencap_method: u64,
        input_method: u64,
        #[serde(default)]
        pipewire_source: Option<String>,
        #[serde(default)]
        wlr_socket_path: Option<String>,
        #[serde(default)]
        pw_socket_fd: Option<i32>,
        #[serde(default)]
        pw_node_id: Option<u32>,
        #[serde(default)]
        uinput_path: Option<String>,
        #[serde(default)]
        uinput_screen_width: Option<i32>,
        #[serde(default)]
        uinput_screen_height: Option<i32>,
        #[serde(default)]
        eis_socket_path: Option<String>,
        #[serde(default)]
        use_win32_vk_code: Option<bool>,
        #[serde(default)]
        display_short_side: Option<i32>,
    },
}

/// 连接状态
#[derive(Debug, Clone, Serialize, Deserialize)]
pub enum ConnectionStatus {
    Disconnected,
    Connecting,
    Connected,
    Failed(String),
}

/// 任务状态
#[derive(Debug, Clone, Serialize, Deserialize)]
pub enum TaskStatus {
    Pending,
    Running,
    Succeeded,
    Failed,
}

/// 任务运行状态（后端管理，作为单一真相来源）
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct TaskRunState {
    /// selectedTaskId → status ("idle"/"pending"/"running"/"succeeded"/"failed")
    pub statuses: HashMap<String, String>,
    /// maaTaskId → selectedTaskId
    pub mappings: HashMap<i64, String>,
    /// 任务队列（maaTaskId 列表，执行顺序）
    pub pending_task_ids: Vec<i64>,
    /// 当前执行到的任务索引
    pub current_task_index: usize,
    /// 实例级整体状态（None/"Running"/"Succeeded"/"Failed"）
    pub overall_status: Option<String>,
}

impl TaskRunState {
    pub(super) fn register(&mut self, id: i64, selected: Option<&str>) {
        self.pending_task_ids.push(id);
        if let Some(key) = selected {
            self.mappings.insert(id, key.into());
            self.statuses.insert(key.into(), "pending".into());
        }
        self.overall_status = Some("Running".into());
    }
}

/// Host dispatch source, persisted with the same spelling as the live state.
#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RunTrigger {
    Manual,
    Schedule,
    Startup,
}

/// Stable metadata visible from preparation until the native group settles.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveRun {
    pub id: String,
    pub trigger: RunTrigger,
    pub started_at: i64,
    pub policy: Option<Box<str>>,
}

/// The native tasker may still be idle during launch and connection.
#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RunPhase {
    Idle,
    Preparing,
    Running,
    Stopping,
}

/// 实例运行时状态（用于前端查询）
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InstanceState {
    pub active_run: Option<ActiveRun>,
    pub phase: RunPhase,
    /// 控制器是否已连接（通过 MaaControllerConnected API 查询）
    pub connected: bool,
    /// 资源是否已加载（通过 MaaResourceLoaded API 查询）
    pub resource_loaded: bool,
    /// Tasker 是否已初始化
    pub tasker_inited: bool,
    /// 是否有任务正在运行（通过 MaaTaskerRunning API 查询）
    pub is_running: bool,
    /// 任务运行状态（后端管理，包含逐任务状态、映射、队列）
    pub task_run_state: TaskRunState,
}

/// 所有实例状态的快照
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AllInstanceStates {
    pub instances: HashMap<String, InstanceState>,
    pub cached_adb_devices: Vec<AdbDevice>,
    pub cached_win32_windows: Vec<Win32Window>,
    pub cached_wlroots_sockets: Vec<String>,
    pub cached_gamescope_instances: Vec<GamescopeInstance>,
}

/// 实例运行时状态（持有 MaaFramework 对象句柄）
#[derive(Default)]
pub struct InstanceRuntime {
    pub(super) active_run: Option<ActiveRun>,
    pub(super) preparing: bool,
    /// Replaced whenever a connection or reservation supersedes an in-flight attempt.
    pub(super) connection: Option<Arc<()>>,
    pub resource: Option<Resource>,
    pub controller: Option<ManagedController>,
    /// 当前控制器的配置（用于 ControllerPool 引用管理）
    pub controller_config: Option<ControllerConfig>,
    pub tasker: Option<BoundTasker>,
    pub agent_clients: Vec<BoundAgentClient>,
    pub agent_children: Vec<Child>,
    /// 启动批次代数（用于识别 Agent 启动期间穿插的 stop/重启请求）
    pub start_generation: u64,
    /// Present only until the client hands its prepared task list to the host.
    pub(super) pending: Option<tokio::sync::oneshot::Sender<super::update::Prepared>>,
    /// New allocation per run, shared with preparation and the native group.
    pub(super) stop: StopSignal,
    /// 任务运行状态（后端管理，单一真相来源）
    pub task_run_state: TaskRunState,
}

impl InstanceRuntime {
    /// Preparation and result collection still own the instance when the native queue is idle.
    pub(super) fn busy(&self) -> bool {
        self.active_run.is_some() || self.tasker.as_ref().is_some_and(|t| t.running())
    }
    pub(super) fn check_setup(&self, run: Option<&str>) -> Result<(), String> {
        match (&self.active_run, run) {
            (None, None) if !self.tasker.as_ref().is_some_and(|t| t.running()) => Ok(()),
            (Some(active), Some(id))
                if self.preparing && active.id == id && !self.stop.requested() =>
            {
                Ok(())
            }
            _ => Err("MXU_PRE_ACTION_CANCELLED".into()),
        }
    }
    pub(super) fn begin_connection(&mut self, run: Option<&str>) -> Result<Arc<()>, String> {
        self.check_setup(run)?;
        let ticket = Arc::new(());
        self.connection = Some(ticket.clone());
        Ok(ticket)
    }
    pub(super) fn finish_connection(&mut self, ticket: &Arc<()>) -> Result<(), String> {
        if !self
            .connection
            .as_ref()
            .is_some_and(|pending| Arc::ptr_eq(pending, ticket))
        {
            return Err("MXU_PRE_ACTION_CANCELLED".into());
        }
        self.connection = None;
        Ok(())
    }
}

impl Drop for InstanceRuntime {
    fn drop(&mut self) {
        // 断开并销毁所有 agent
        for client in &self.agent_clients {
            let _ = client.disconnect();
        }
        self.agent_clients.clear();

        // 终止并回收所有 agent 子进程
        for mut child in self.agent_children.drain(..) {
            let _ = child.kill();
            let _ = child.wait();
        }

        if let Some(tasker) = self.tasker.take() {
            drop(tasker);
        }
        if let Some(controller) = self.controller.take() {
            drop(controller);
        }
        if let Some(resource) = self.resource.take() {
            drop(resource);
        }
    }
}

/// 前端运行日志条目（用于跨页面刷新持久化）
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LogEntryDto {
    pub id: String,
    pub timestamp: String,
    #[serde(rename = "type")]
    pub log_type: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub html: Option<String>,
}

/// 每个实例的日志缓冲区默认上限
const DEFAULT_MAX_LOGS: usize = 2000;

/// 运行日志缓冲区（按实例隔离，支持容量限制）
pub struct LogBuffer {
    logs: HashMap<String, VecDeque<LogEntryDto>>,
    max_per_instance: usize,
}

impl Default for LogBuffer {
    fn default() -> Self {
        Self {
            logs: HashMap::new(),
            max_per_instance: DEFAULT_MAX_LOGS,
        }
    }
}

impl LogBuffer {
    pub fn push(&mut self, instance_id: &str, entry: LogEntryDto) {
        let entries = self.logs.entry(instance_id.to_string()).or_default();
        entries.push_back(entry);
        while entries.len() > self.max_per_instance {
            entries.pop_front();
        }
    }

    pub fn get_all(&self) -> &HashMap<String, VecDeque<LogEntryDto>> {
        &self.logs
    }

    pub fn clear_instance(&mut self, instance_id: &str) {
        if let Some(entries) = self.logs.get_mut(instance_id) {
            entries.clear();
        }
    }
}

/// MaaFramework 运行时状态
#[derive(Default)]
pub struct MaaState {
    /// All accepted runs, including reporting after the requesting client disconnects.
    pub runs: tokio_util::task::TaskTracker,
    pub library: Mutex<super::maa_library::LibraryState>,
    pub resource_dir: Mutex<Option<PathBuf>>,
    pub(crate) instances: Mutex<HashMap<String, InstanceRuntime>>,
    /// 协调更新安装/重启与任务启动，避免在任务运行或启动窗口期触发自动重启
    pub(super) installing: Mutex<bool>,
    /// Controller 连接池：相同配置的 Controller 复用同一个 MaaControllerHandle
    pub controller_pool: Mutex<HashMap<ControllerConfig, ManagedController>>,
    /// 缓存的 ADB 设备列表（全局共享，避免重复搜索）
    pub cached_adb_devices: Mutex<Vec<AdbDevice>>,
    /// 缓存的 Win32 窗口列表（全局共享）
    pub cached_win32_windows: Mutex<Vec<Win32Window>>,
    /// 缓存的 WlRoots socket 列表（全局共享）
    pub cached_wlroots_sockets: Mutex<Vec<String>>,
    /// 缓存的 gamescope 实例列表（全局共享）
    pub cached_gamescope_instances: Mutex<Vec<GamescopeInstance>>,
    /// Portal ScreenCast 会话的 restore token（仅存内存，不落盘）
    pub portal_restore_token: Mutex<Option<String>>,
    /// 运行日志缓冲区（前端推送，页面刷新后恢复）
    pub log_buffer: Mutex<LogBuffer>,
    /// 后端统一截图服务（确保每实例只有一份 post_screencap 在运行）
    pub screenshot_service: crate::screenshot_service::ScreenshotService,
    /// 开始任务期间对游戏窗口的占用（桌面端与 WebUI 共用），空闲断开时跳过被占用的实例
    pub window_holds: Mutex<super::window_hold::WindowHolds>,
}

impl MaaState {
    /// 清理所有实例的 agent 子进程
    pub fn cleanup_all_agent_children(&self) {
        if let Ok(mut instances) = self.instances.lock() {
            for (id, instance) in instances.iter_mut() {
                for mut child in instance.agent_children.drain(..) {
                    log::info!("Killing agent child process for instance: {}", id);
                    if let Err(e) = child.kill() {
                        log::warn!(
                            "Failed to kill agent child process for instance {}: {:?}",
                            id,
                            e
                        );
                    }
                    // 回收子进程，避免 *nix 上产生僵尸进程
                    let _ = child.wait();
                }
            }
        }
    }
}

/// Maa回调事件
#[derive(Clone, Serialize, Deserialize, Debug, Eq, PartialEq)]
pub struct MaaCallbackEvent {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub instance_id: Option<String>,
    pub message: String,
    pub details: String,
}

/// 实例状态变更事件（用于 Tauri WebView 端监听）
#[derive(Clone, Serialize, Deserialize)]
pub struct StateChangedEvent {
    pub instance_id: String,
    pub kind: String,
}

/// Agent 配置
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgentConfig {
    pub child_exec: String,
    pub child_args: Option<Vec<String>>,
    pub identifier: Option<String>,
    /// 连接超时时间（毫秒），-1 表示无限等待
    pub timeout: Option<i64>,
}

/// 任务配置
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TaskConfig {
    pub entry: String,
    pub pipeline_override: String,
    /// 对应的前端选中任务 ID（用于后端跟踪 per-task 状态）
    #[serde(default)]
    pub selected_task_id: Option<String>,
    /// interface 任务名（如 `SwitchTeam`），仅用于遥测埋点
    #[serde(default)]
    pub task_name: Option<String>,
    /// 任务选项摘要（已由前端脱敏），仅用于遥测埋点
    #[serde(default)]
    pub options: Option<BTreeMap<String, String>>,
}

/// 版本检查结果
#[derive(Serialize)]
pub struct VersionCheckResult {
    /// 当前 MaaFramework 版本
    pub current: String,
    /// 最小支持版本
    pub minimum: String,
    /// 是否满足最小版本要求
    pub is_compatible: bool,
}

/// Shared by the instance and the immutable submitted task group.
#[derive(Default, Clone)]
pub struct StopSignal(std::sync::Arc<std::sync::atomic::AtomicU8>);
impl StopSignal {
    const STOP: u8 = 1;
    const EXIT: u8 = 2;
    /// Duplicate requests are idempotent.
    pub(super) fn request(&self) {
        self.0
            .fetch_or(Self::STOP, std::sync::atomic::Ordering::Release);
    }
    pub(super) fn request_exit(&self) {
        self.0.store(
            Self::STOP | Self::EXIT,
            std::sync::atomic::Ordering::Release,
        );
    }
    pub(super) fn exit_requested(&self) -> bool {
        self.0.load(std::sync::atomic::Ordering::Acquire) & Self::EXIT != 0
    }
    /// A completed run always retains its own stop reason.
    pub fn requested(&self) -> bool {
        self.0.load(std::sync::atomic::Ordering::Acquire) != 0
    }
}

/// Own the originally submitted IDs and native handles through result collection.
pub struct TaskGroup {
    pub(super) jobs: Jobs,
    pub(super) reservation: super::update::Reservation,
}

pub(super) struct Jobs {
    #[cfg(windows)]
    pub(super) regular: bool,
    #[cfg(windows)]
    pub(super) power: Option<super::task_power::TaskPower>,
    pub(super) ids: Box<[i64]>,
    pub(super) tasker: BoundTasker,
    pub(super) _resource: Resource,
    pub(super) stop: StopSignal,
    pub(super) expected: usize,
}

impl TaskGroup {
    /// Apply the host setting only to groups with accepted non-resident tasks.
    #[cfg(windows)]
    pub fn hold_power(&mut self, mode: Option<&str>) {
        if self.jobs.regular && !self.stopped() && self.running() {
            self.jobs.power = super::task_power::TaskPower::for_queue(mode);
        }
    }

    /// Release before waiting for native cancellation to settle.
    #[cfg(windows)]
    pub fn release_power(&mut self) {
        self.jobs.power = None;
    }

    /// IDs accepted by MaaFramework.
    pub fn ids(&self) -> &[i64] {
        &self.jobs.ids
    }
    /// Includes failed submissions, which have no native ID.
    pub fn expected(&self) -> usize {
        self.jobs.expected
    }
    /// Query this group's task IDs even if the instance has since been replaced.
    pub fn statuses(&self) -> Box<[TaskStatus]> {
        self.jobs.ids
            .iter()
            .map(|id| super::maa_core::task_status(&self.jobs.tasker, *id).unwrap_or(TaskStatus::Failed))
            .collect()
    }
    /// The stop signal is scoped to the original group.
    pub fn stopped(&self) -> bool {
        self.jobs.stop.requested()
    }
    pub fn exit_requested(&self) -> bool {
        self.jobs.stop.exit_requested()
    }
    /// Target this group's retained handle even when the requesting client disconnects.
    pub fn request_stop(&self) -> Result<(), String> {
        self.jobs.tasker
            .post_stop()
            .map(|_| ())
            .map_err(|e| e.to_string())
    }
    /// Pending tasks are included while the framework processes the queue.
    pub fn running(&mut self) -> bool {
        // Serialize the final running check with post_task, including late additions.
        let Some(ids) = self.reservation.finished_ids(&self.jobs.tasker) else {
            return true;
        };
        self.jobs.expected += ids.len().saturating_sub(self.jobs.ids.len());
        self.jobs.ids = ids;
        false
    }
}

#[cfg(test)]
mod stop_tests {
    use super::*;
    #[test]
    fn old_observers_cannot_consume_the_next_stop() {
        let first = StopSignal::default();
        let observer = first.clone();
        first.request();
        let second = StopSignal::default();
        assert!(!second.requested());
        first.request();
        assert!(observer.requested());
        second.request();
        assert!(second.requested());
    }
}
