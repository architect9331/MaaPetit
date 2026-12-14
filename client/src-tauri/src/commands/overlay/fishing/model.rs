//! Only this module owns the state lock. Native calls and event delivery run outside it.
use super::super::{
    build_layout_event, compute_anchor_position, OverlayAnchor, OverlayGeometryState,
    OverlayLayoutEvent, OverlaySizeLimits, ScreenRect,
};
use super::super::{compute_custom_drag_offset, Measurement, ResolvedOverlayGeometry};
use super::{
    default_header_height, FishingOverlayDragResult, FishingOverlayOptions, DEFAULT_POSITION,
};
use std::sync::{Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

pub(super) const DEFAULT_WIDTH_LOGICAL: f64 = 520.0;
pub(super) const DEFAULT_HEIGHT_LOGICAL: f64 = 40.0;

const DESTROY_WAIT_TIMEOUT: Duration = Duration::from_secs(2);
const CREATE_BACKOFF_BASE_MS: u64 = 250;
const CREATE_BACKOFF_MAX_MS: u64 = 5_000;

const FISHING_SIZE_LIMITS: OverlaySizeLimits = OverlaySizeLimits {
    min_css_width: 220.0,
    max_css_width: 1200.0,
    min_css_height: 28.0,
    max_css_height: 1600.0,
    min_header_css_height: 20.0,
    max_header_css_height: 120.0,
};

const TRACKER_POLL_MS: u64 = 55;
const HIDDEN_POLL_MS: u64 = TRACKER_POLL_MS * 4;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum DragKind {
    GameWindow,
    DesktopPreview,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct ActiveDragSession {
    kind: DragKind,
    generation: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum DragFinishOutcome {
    PersistGameOffset,
    StoreTransientPreview,
    Discard,
}

struct OverlayState {
    options: FishingOverlayOptions,
    geometry: OverlayGeometryState,
    drag_session: Option<ActiveDragSession>,
    shutdown: bool,
    lifecycle_gen: u64,
    last_sync_session: u64,
    last_sync_seq: Option<u64>,
    last_preview_reset_nonce: Option<u64>,
    /// 每次接收有效配置递增；与 `emitted_options_revision` 对比，确保同生命周期内新配置永不被旧提交覆盖
    options_revision: u64,
    emitted_options_revision: u64,
    emitted_visibility: Option<bool>,
    /// 每次接收尺寸测量或锚点缩放导致尺寸变化递增；与 `applied_geometry_revision` 对比防止旧动作或取消动作吞掉 resize
    geometry_revision: u64,
    applied_geometry_revision: u64,
    /// 未成功下发的布局事件缓存，动作被取消或 emit 失败时保留到下一轮补发
    pending_layout_event: Option<OverlayLayoutEvent>,
    /// 每次需要强制重定位递增；与 `applied_reposition_revision` 对比防止旧动作清掉新重定位请求
    reposition_revision: u64,
    applied_reposition_revision: u64,
    config_seq: u64,
    window_id: u64,
    /// 已实际应用到原生窗口的隐藏状态（仅在原生 hide/show 执行成功后提交，且先于事件广播供快照查询读取）
    window_is_hidden: bool,
    hidden_by_game_state: bool,

    destroying_since: Option<Instant>,
    next_coordinator_id: u64,
    coordinator_owner_id: Option<u64>,
    /// 外部输入到达时置 true，协调线程每次循环消费后清零，避免待发配置造成无等待空转
    wakeup_requested: bool,
    cursor_sync_dirty: bool,
    create_failure_count: u32,
    create_retry_after: Option<Instant>,
    preview_custom_pos: Option<(f64, f64)>,
    last_anchor: Option<ScreenRect>,
    last_placed: Option<(i32, i32)>,
}

impl Default for OverlayState {
    fn default() -> Self {
        Self {
            options: FishingOverlayOptions::default(),
            geometry: OverlayGeometryState::new(
                DEFAULT_WIDTH_LOGICAL,
                DEFAULT_HEIGHT_LOGICAL,
                default_header_height(),
            ),
            drag_session: None,
            shutdown: false,
            lifecycle_gen: 0,
            last_sync_session: 0,
            last_sync_seq: None,
            last_preview_reset_nonce: None,
            options_revision: 0,
            emitted_options_revision: 0,
            emitted_visibility: None,
            geometry_revision: 0,
            applied_geometry_revision: 0,
            pending_layout_event: None,
            reposition_revision: 0,
            applied_reposition_revision: 0,
            config_seq: 0,
            window_id: 0,
            window_is_hidden: true,
            hidden_by_game_state: false,

            destroying_since: None,
            next_coordinator_id: 0,
            coordinator_owner_id: None,
            wakeup_requested: false,
            cursor_sync_dirty: false,
            create_failure_count: 0,
            create_retry_after: None,
            preview_custom_pos: None,
            last_anchor: None,
            last_placed: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub(super) enum ReconcileAction {
    None,
    WaitDestroy,
    Destroy,
    Create,
    Hide {
        generation: u64,
        due_to_game_state: bool,
    },
    ShowAndUpdate {
        generation: u64,
        need_show: bool,
        resize: Option<(u32, u32)>,
        position: Option<(i32, i32)>,
        anchor: ScreenRect,
        geometry_revision: u64,
        reposition_revision: u64,
        layout_event: Option<OverlayLayoutEvent>,
        need_config_emit: bool,
    },
}

static OVERLAY_STATE: OnceLock<(Mutex<OverlayState>, Condvar)> = OnceLock::new();

fn state_pair() -> &'static (Mutex<OverlayState>, Condvar) {
    OVERLAY_STATE.get_or_init(|| (Mutex::new(OverlayState::default()), Condvar::new()))
}

pub(super) struct CoordinatorGuard {
    owner_id: u64,
}

impl CoordinatorGuard {
    fn new(owner_id: u64) -> Self {
        Self { owner_id }
    }

    fn release_locked(&mut self, st: &mut OverlayState) {
        if self.owner_id != 0 {
            if st.coordinator_owner_id == Some(self.owner_id) {
                st.coordinator_owner_id = None;
            }
            self.owner_id = 0;
        }
    }
}

impl Drop for CoordinatorGuard {
    fn drop(&mut self) {
        if self.owner_id == 0 {
            return;
        }
        let (lock, _) = state_pair();
        if let Ok(mut st) = lock.lock() {
            self.release_locked(&mut st);
        }
    }
}

fn next_create_backoff(failures: u32) -> Duration {
    let shift = failures.saturating_sub(1).min(5);
    let ms = CREATE_BACKOFF_BASE_MS
        .saturating_mul(1u64 << shift)
        .min(CREATE_BACKOFF_MAX_MS);
    Duration::from_millis(ms)
}

fn should_display_for_anchor(
    options: &FishingOverlayOptions,
    anchor: OverlayAnchor,
    require_game_on_platform: bool,
) -> bool {
    if !options.enabled || !options.visible {
        return false;
    }
    if options.preview {
        return true;
    }
    match anchor {
        OverlayAnchor::GameActive(_) => true,
        OverlayAnchor::GameMinimized(_) | OverlayAnchor::GameNotReady(_) => false,
        OverlayAnchor::NoGameWindow(_) => !require_game_on_platform,
    }
}

fn options_with_effective_visibility(
    options: &FishingOverlayOptions,
    effectively_visible: bool,
    config_seq: u64,
) -> FishingOverlayOptions {
    let mut out = options.clone();
    out.visible = effectively_visible;
    out.config_seq = config_seq;
    out
}

fn build_config_snapshot(st: &OverlayState) -> FishingOverlayOptions {
    let effectively_visible =
        !st.shutdown && st.options.enabled && st.options.visible && !st.window_is_hidden;
    options_with_effective_visibility(&st.options, effectively_visible, st.config_seq)
}

fn needs_config_emit(st: &OverlayState, target_visible: bool) -> bool {
    st.emitted_visibility != Some(target_visible)
        || st.emitted_options_revision < st.options_revision
}

fn classify_drag_start(
    options: &FishingOverlayOptions,
    anchor_state: OverlayAnchor,
) -> Option<DragKind> {
    if !options.enabled || !options.visible {
        return None;
    }
    if options.preview {
        return Some(DragKind::DesktopPreview);
    }
    if matches!(anchor_state, OverlayAnchor::GameActive(_)) {
        Some(DragKind::GameWindow)
    } else {
        None
    }
}

fn decide_drag_finish(
    session: Option<ActiveDragSession>,
    current_gen: u64,
    current_preview: bool,
    end_anchor: OverlayAnchor,
) -> DragFinishOutcome {
    let Some(drag) = session else {
        return DragFinishOutcome::Discard;
    };
    if drag.generation != current_gen {
        return DragFinishOutcome::Discard;
    }
    match drag.kind {
        DragKind::GameWindow => {
            if !current_preview && matches!(end_anchor, OverlayAnchor::GameActive(_)) {
                DragFinishOutcome::PersistGameOffset
            } else {
                DragFinishOutcome::Discard
            }
        }
        DragKind::DesktopPreview => {
            if current_preview {
                DragFinishOutcome::StoreTransientPreview
            } else {
                DragFinishOutcome::Discard
            }
        }
    }
}

/// 将前端同步的新配置应用到内存状态；按 `(sync_session, sync_seq)` 丢弃旧会话或乱序请求。
fn apply_synced_options(st: &mut OverlayState, mut options: FishingOverlayOptions) -> bool {
    if st.shutdown {
        return false;
    }

    match (options.sync_session, options.sync_seq) {
        (Some(session), Some(seq)) => {
            if session < st.last_sync_session {
                return false;
            }
            if session > st.last_sync_session {
                st.last_sync_session = session;
                st.last_sync_seq = Some(seq);
            } else {
                if st.last_sync_seq.is_some_and(|prev| seq < prev) {
                    return false;
                }
                st.last_sync_seq = Some(seq);
            }
        }
        (Some(session), None) => {
            if session < st.last_sync_session {
                return false;
            }
            if session > st.last_sync_session {
                st.last_sync_session = session;
                st.last_sync_seq = None;
            }
        }
        (None, Some(seq)) => {
            if st.last_sync_session > 0 {
                return false;
            }
            if st.last_sync_seq.is_some_and(|prev| seq < prev) {
                return false;
            }
            st.last_sync_seq = Some(seq);
        }
        (None, None) => {}
    }

    // 保留前端已实测的抬头高度，防止主窗口周期性配置同步用默认 36px 覆写实测热区。
    if st.geometry.has_measured_size {
        options.header_height = st.geometry.last_request.header_css_height;
    }

    let lifecycle_changed = st.options.enabled != options.enabled
        || st.options.visible != options.visible
        || st.options.preview != options.preview;
    let position_changed = st.options.position != options.position
        || st.options.custom_x != options.custom_x
        || st.options.custom_y != options.custom_y;
    let preview_reset_changed = options.preview_reset_nonce.is_some()
        && options.preview_reset_nonce != st.last_preview_reset_nonce;

    if preview_reset_changed {
        st.last_preview_reset_nonce = options.preview_reset_nonce;
    }
    if !options.preview || position_changed || preview_reset_changed {
        st.preview_custom_pos = None;
    }

    options.config_seq = st.config_seq;
    st.options = options;

    if lifecycle_changed {
        st.lifecycle_gen = st.lifecycle_gen.wrapping_add(1);
        st.create_failure_count = 0;
        st.create_retry_after = None;
    }
    st.options_revision = st.options_revision.wrapping_add(1);
    st.reposition_revision = st.reposition_revision.wrapping_add(1);
    st.wakeup_requested = true;
    true
}

fn compute_fishing_anchor_position(
    anchor: ScreenRect,
    width_px: i32,
    height_px: i32,
    scale: f64,
    options: &FishingOverlayOptions,
    preview_custom_pos: Option<(f64, f64)>,
) -> (i32, i32) {
    if options.preview {
        if let Some((px, py)) = preview_custom_pos {
            return compute_anchor_position(
                anchor,
                width_px,
                height_px,
                scale,
                "custom",
                DEFAULT_POSITION,
                Some(px),
                Some(py),
            );
        }
    }
    compute_anchor_position(
        anchor,
        width_px,
        height_px,
        scale,
        options.position.as_str(),
        DEFAULT_POSITION,
        options.custom_x,
        options.custom_y,
    )
}

/// 纯状态机决策：优先采纳实测 `native_visible` 做双向自愈，且不提前提交未执行的显隐或配置确认。

fn plan_reconcile_step(
    st: &mut OverlayState,
    window_exists: bool,
    native_visible: Option<bool>,
    anchor_state: OverlayAnchor,
    scale: f64,
    require_game_on_platform: bool,
    now: Instant,
) -> ReconcileAction {
    st.wakeup_requested = false;

    if st.shutdown {
        if window_exists && st.destroying_since.is_none() {
            st.destroying_since = Some(now);
            return ReconcileAction::Destroy;
        }
        return ReconcileAction::None;
    }

    if let Some(since) = st.destroying_since {
        if !window_exists || now.saturating_duration_since(since) >= DESTROY_WAIT_TIMEOUT {
            st.destroying_since = None;
        } else {
            return ReconcileAction::WaitDestroy;
        }
    }

    if !st.options.enabled {
        st.drag_session = None;
        st.hidden_by_game_state = false;
        st.preview_custom_pos = None;
        st.emitted_visibility = None;
        st.create_failure_count = 0;
        st.create_retry_after = None;
        if window_exists {
            st.geometry.reset();
            st.pending_layout_event = None;
            st.last_anchor = None;
            st.last_placed = None;
            st.window_is_hidden = true;

            st.destroying_since = Some(now);
            return ReconcileAction::Destroy;
        }
        st.window_is_hidden = true;
        return ReconcileAction::None;
    }

    // 双向自愈：原生查询成功时以真实窗口可见性为准，失败时回退到缓存
    let currently_hidden = if !window_exists {
        true
    } else if let Some(visible) = native_visible {
        !visible
    } else {
        st.window_is_hidden
    };

    if !st.options.visible {
        st.drag_session = None;
        st.hidden_by_game_state = false;
        if window_exists {
            if !currently_hidden || needs_config_emit(st, false) {
                return ReconcileAction::Hide {
                    generation: st.lifecycle_gen,
                    due_to_game_state: false,
                };
            }
            return ReconcileAction::None;
        }
        st.window_is_hidden = true;
        return ReconcileAction::None;
    }

    if st.drag_session.is_some() {
        return ReconcileAction::None;
    }

    let should_display =
        should_display_for_anchor(&st.options, anchor_state, require_game_on_platform);
    if !should_display {
        if window_exists {
            if !currently_hidden || !st.hidden_by_game_state || needs_config_emit(st, false) {
                return ReconcileAction::Hide {
                    generation: st.lifecycle_gen,
                    due_to_game_state: true,
                };
            }
            return ReconcileAction::None;
        }
        st.window_is_hidden = true;
        st.hidden_by_game_state = true;
        return ReconcileAction::None;
    }

    if !window_exists {
        if st.create_retry_after.is_some_and(|until| now < until) {
            return ReconcileAction::None;
        }
        return ReconcileAction::Create;
    }

    let need_show = currently_hidden || st.hidden_by_game_state;
    let anchor = anchor_state.rect();
    let outcome = st
        .geometry
        .recompute_for_anchor(FISHING_SIZE_LIMITS, anchor, scale);
    if outcome.size_changed {
        st.geometry_revision = st.geometry_revision.wrapping_add(1);
    }
    if st.geometry.has_measured_size
        && (outcome.size_changed || outcome.fit_scale_changed || outcome.scale_factor_changed)
    {
        let prev_resync = st
            .pending_layout_event
            .as_ref()
            .is_some_and(|prev| prev.resync_requested);
        st.pending_layout_event = Some(build_layout_event(
            outcome.resolved,
            scale,
            outcome.scale_factor_changed || prev_resync,
        ));
    }

    let width_px = st.geometry.width_px();
    let height_px = st.geometry.height_px();
    let pos = compute_fishing_anchor_position(
        anchor,
        width_px,
        height_px,
        scale,
        &st.options,
        st.preview_custom_pos,
    );
    let geometry_revision = st.geometry_revision;
    let reposition_revision = st.reposition_revision;
    let pending_resize = st.applied_geometry_revision < geometry_revision;
    let pending_reposition = st.applied_reposition_revision < reposition_revision;

    let moved = pending_reposition
        || need_show
        || outcome.size_changed
        || pending_resize
        || st.last_anchor != Some(anchor)
        || st.last_placed != Some(pos);

    let resize = if outcome.size_changed || pending_resize {
        Some((outcome.resolved.width_px, outcome.resolved.height_px))
    } else {
        None
    };

    let layout_event = st.pending_layout_event.clone();

    let need_config_emit = need_show || needs_config_emit(st, true);

    ReconcileAction::ShowAndUpdate {
        generation: st.lifecycle_gen,
        need_show,
        resize,
        position: if moved { Some(pos) } else { None },
        anchor,
        geometry_revision,
        reposition_revision,
        layout_event,
        need_config_emit,
    }
}

/// 原生隐藏成功后先提交快照状态并分配 `config_seq`，再由调用方在锁外广播事件，消除冷启动丢终态窗口。
fn commit_hide_and_prepare_emit(
    st: &mut OverlayState,
    generation: u64,
    due_to_game_state: bool,
) -> Option<(FishingOverlayOptions, u64)> {
    if st.shutdown || st.lifecycle_gen != generation {
        return None;
    }
    st.window_is_hidden = true;
    st.hidden_by_game_state = due_to_game_state;
    if needs_config_emit(st, false) {
        st.config_seq = st.config_seq.wrapping_add(1);
        let rev = st.options_revision;
        let cfg = options_with_effective_visibility(&st.options, false, st.config_seq);
        Some((cfg, rev))
    } else {
        None
    }
}

/// 原生显示/定位/缩放完成后先提交快照与已确认修订号，再由调用方在锁外广播事件。

fn commit_show_and_prepare_emit(
    st: &mut OverlayState,
    generation: u64,
    anchor: ScreenRect,
    placed: Option<(i32, i32)>,
    geometry_revision: u64,
    reposition_revision: u64,
    force_emit: bool,
) -> Option<(FishingOverlayOptions, u64)> {
    if st.shutdown || st.lifecycle_gen != generation {
        return None;
    }
    st.window_is_hidden = false;
    st.hidden_by_game_state = false;
    st.applied_geometry_revision = st.applied_geometry_revision.max(geometry_revision);
    st.applied_reposition_revision = st.applied_reposition_revision.max(reposition_revision);
    st.last_anchor = Some(anchor);
    if let Some(pos) = placed {
        st.last_placed = Some(pos);
    }
    if force_emit || needs_config_emit(st, true) {
        st.config_seq = st.config_seq.wrapping_add(1);
        let rev = st.options_revision;
        let cfg = options_with_effective_visibility(&st.options, true, st.config_seq);
        Some((cfg, rev))
    } else {
        None
    }
}

/// 仅在 `window.emit("fishing-overlay-layout", ...)` 成功后清除对应的待发布局事件（新事件不被旧确认清掉）。
fn confirm_layout_emitted(st: &mut OverlayState, emitted: &OverlayLayoutEvent) {
    if st.pending_layout_event.as_ref() == Some(emitted) {
        st.pending_layout_event = None;
    }
}

/// 仅在 `window.emit("fishing-overlay-config", ...)` 实际返回 `Ok(())` 后确认已广播修订号与可见性。
fn confirm_config_emitted(st: &mut OverlayState, emitted_revision: u64, emitted_visible: bool) {
    if st.shutdown {
        return;
    }
    st.emitted_options_revision = st.emitted_options_revision.max(emitted_revision);
    st.emitted_visibility = Some(emitted_visible);
}

fn record_create_failure(st: &mut OverlayState, now: Instant) -> Duration {
    st.create_failure_count = st.create_failure_count.saturating_add(1);
    let backoff = next_create_backoff(st.create_failure_count);
    st.create_retry_after = Some(now + backoff);
    backoff
}

fn should_coordinator_exit(st: &OverlayState, window_exists: bool) -> bool {
    if st.shutdown {
        return !window_exists || st.destroying_since.is_some();
    }
    if st.wakeup_requested || st.destroying_since.is_some() {
        return false;
    }
    if !st.options.enabled {
        return !window_exists;
    }
    if !st.options.visible {
        return !window_exists || (st.window_is_hidden && !needs_config_emit(st, false));
    }
    false
}

pub(super) fn claim_coordinator() -> Option<CoordinatorGuard> {
    let (lock, cvar) = state_pair();
    let spawned_owner_id = {
        let mut st = lock.lock().unwrap();
        if st.shutdown || st.coordinator_owner_id.is_some() {
            None
        } else {
            st.next_coordinator_id = st.next_coordinator_id.wrapping_add(1).max(1);
            let id = st.next_coordinator_id;
            st.coordinator_owner_id = Some(id);
            Some(id)
        }
    };
    cvar.notify_one();

    spawned_owner_id.map(CoordinatorGuard::new)
}
impl CoordinatorGuard {
    pub(super) fn should_poll(&self, window_exists: bool, tick: u32) -> bool {
        let (lock, _) = state_pair();
        let st = lock.lock().unwrap();
        // 隐藏/未建窗时本就按 220ms 休眠，每轮直接探测游戏窗口，避免 220ms*4=880ms 双重降频
        st.wakeup_requested
            || st.shutdown
            || st.destroying_since.is_some()
            || !window_exists
            || st.window_is_hidden
            || tick.is_multiple_of(4)
    }
    pub(super) fn plan(
        &self,
        window_exists: bool,
        native_visible: Option<bool>,
        anchor_state: OverlayAnchor,
        scale: f64,
        now: Instant,
    ) -> ReconcileAction {
        let (lock, _) = state_pair();
        let mut st = lock.lock().unwrap();
        plan_reconcile_step(
            &mut st,
            window_exists,
            native_visible,
            anchor_state,
            scale,
            cfg!(target_os = "windows"),
            now,
        )
    }
    pub(super) fn next_poll(&mut self, window_exists: bool, now: Instant) -> Option<Poll> {
        let (lock, _) = state_pair();
        let mut st = lock.lock().unwrap();
        if should_coordinator_exit(&st, window_exists) {
            self.release_locked(&mut st);
            return None;
        }
        let dirty_cursor = st.cursor_sync_dirty;
        st.cursor_sync_dirty = false;
        let visible_now = window_exists
            && st.options.enabled
            && st.options.visible
            && !st.window_is_hidden
            && st.destroying_since.is_none()
            && !st.shutdown;
        let wait = if visible_now {
            Duration::from_millis(TRACKER_POLL_MS)
        } else if st.destroying_since.is_some() {
            Duration::from_millis(TRACKER_POLL_MS * 2)
        } else if let Some(until) = st.create_retry_after {
            let remaining = until.saturating_duration_since(now);
            remaining.max(Duration::from_millis(HIDDEN_POLL_MS))
        } else {
            Duration::from_millis(HIDDEN_POLL_MS)
        };

        Some(Poll {
            can_poll_cursor: visible_now,
            dragging: st.drag_session.is_some(),
            locked: st.options.click_through_locked,
            header_px: st.geometry.header_height_px(),
            cursor_dirty: dirty_cursor,
            wait_duration: wait,
        })
    }
    pub(super) fn wait(&self, wait_duration: Duration) {
        let (lock, cvar) = state_pair();
        let st = lock.lock().unwrap();
        if !st.wakeup_requested && !st.shutdown {
            let _ = cvar.wait_timeout(st, wait_duration);
        }
    }
}
pub(super) struct Poll {
    pub can_poll_cursor: bool,
    pub dragging: bool,
    pub locked: bool,
    pub header_px: i32,
    pub cursor_dirty: bool,
    pub wait_duration: Duration,
}
pub(super) fn is_generation_current(generation: u64) -> bool {
    let (lock, _) = state_pair();
    let st = lock.lock().unwrap();
    !st.shutdown && st.lifecycle_gen == generation
}

pub(super) fn create_failed(now: Instant) -> Duration {
    let (lock, _) = state_pair();
    let mut st = lock.lock().unwrap();
    record_create_failure(&mut st, now)
}

#[derive(Clone, Copy)]
pub(super) struct WindowId(u64);

impl OverlayState {
    fn created(&mut self) -> WindowId {
        self.window_id = self.window_id.wrapping_add(1);
        self.create_failure_count = 0;
        self.create_retry_after = None;
        self.window_is_hidden = true;
        self.emitted_visibility = None;
        // A fresh native window needs a full placement even if the last size was acknowledged.
        self.geometry_revision = self.geometry_revision.wrapping_add(1);
        self.cursor_sync_dirty = true;
        self.wakeup_requested = true;
        WindowId(self.window_id)
    }
    fn destroyed(&mut self, id: WindowId) {
        if self.window_id != id.0 {
            return;
        }
        self.lifecycle_gen = self.lifecycle_gen.wrapping_add(1);
        self.drag_session = None;
        self.destroying_since = None;
        self.window_is_hidden = true;
        self.emitted_visibility = None;
        self.wakeup_requested = true;
    }
}
pub(super) fn created() -> Option<WindowId> {
    let mut st = state_pair().0.lock().unwrap();
    if st.shutdown {
        return None;
    }
    Some(st.created())
}
pub(super) fn destroyed(id: WindowId) {
    let (lock, cvar) = state_pair();
    if let Ok(mut st) = lock.lock() {
        st.destroyed(id);
    }
    cvar.notify_all();
}
pub(super) fn shutdown() {
    let (lock, cvar) = state_pair();
    {
        let mut st = lock.lock().unwrap();
        st.shutdown = true;
        st.options.enabled = false;
        st.options.visible = false;
        st.options.preview = false;
        st.lifecycle_gen = st.lifecycle_gen.wrapping_add(1);
        st.geometry.reset();
        st.pending_layout_event = None;
        st.drag_session = None;

        st.window_is_hidden = true;
        st.hidden_by_game_state = false;
        st.emitted_visibility = None;

        st.destroying_since = Some(Instant::now());
        st.wakeup_requested = true;
        st.create_failure_count = 0;
        st.create_retry_after = None;
        st.preview_custom_pos = None;
        st.last_anchor = None;
        st.last_placed = None;
    }
    cvar.notify_all();
}
pub(super) fn sync(options: FishingOverlayOptions) -> Option<bool> {
    let (lock, cvar) = state_pair();
    let mut st = lock.lock().unwrap();
    if !apply_synced_options(&mut st, options) {
        return None;
    }
    let need = st.options.enabled || st.destroying_since.is_some();
    cvar.notify_one();
    Some(need)
}
pub(super) fn snapshot() -> FishingOverlayOptions {
    let (lock, _) = state_pair();
    let st = lock.lock().unwrap();
    build_config_snapshot(&st)
}
pub(super) fn measure(measurement: Measurement) -> (ResolvedOverlayGeometry, bool) {
    let (lock, cvar) = state_pair();
    let mut st = lock.lock().unwrap();
    let header = st.options.header_height;
    let (resolved, changed) = measurement.apply(&mut st.geometry, FISHING_SIZE_LIMITS, header);
    st.options.header_height = resolved.header_css_height;
    st.geometry_revision = st.geometry_revision.wrapping_add(1);
    st.reposition_revision = st.reposition_revision.wrapping_add(1);
    st.wakeup_requested = true;
    cvar.notify_one();
    (resolved, changed)
}
pub(super) fn begin_drag(anchor_state: OverlayAnchor) -> bool {
    let (lock, cvar) = state_pair();
    let mut st = lock.lock().unwrap();
    if st.shutdown {
        return false;
    }
    if let Some(kind) = classify_drag_start(&st.options, anchor_state) {
        st.drag_session = Some(ActiveDragSession {
            kind,
            generation: st.lifecycle_gen,
        });
        st.cursor_sync_dirty = true;
        st.wakeup_requested = true;
        cvar.notify_one();
        true
    } else {
        false
    }
}
pub(super) fn cancel_drag() {
    let (lock, cvar) = state_pair();
    let mut st = lock.lock().unwrap();
    st.drag_session = None;
    st.cursor_sync_dirty = true;
    st.wakeup_requested = true;
    cvar.notify_one();
}
pub(super) fn finish_drag(
    anchor_state: OverlayAnchor,
    scale: f64,
    (origin_x, origin_y): (i32, i32),
) -> (Option<FishingOverlayDragResult>, Option<OverlayLayoutEvent>) {
    let anchor = anchor_state.rect();
    let (lock, cvar) = state_pair();
    let mut st = lock.lock().unwrap();
    let session = st.drag_session.take();
    st.cursor_sync_dirty = true;
    let outcome = st
        .geometry
        .recompute_for_anchor(FISHING_SIZE_LIMITS, anchor, scale);
    let width_px = st.geometry.width_px();
    let height_px = st.geometry.height_px();
    let (cx, cy) =
        compute_custom_drag_offset(anchor, origin_x, origin_y, width_px, height_px, scale);
    st.last_anchor = Some(anchor);
    st.last_placed = Some((origin_x, origin_y));
    st.wakeup_requested = true;
    if outcome.size_changed {
        st.geometry_revision = st.geometry_revision.wrapping_add(1);
    }

    let finish_outcome =
        decide_drag_finish(session, st.lifecycle_gen, st.options.preview, anchor_state);
    let persist = match finish_outcome {
        DragFinishOutcome::PersistGameOffset => {
            st.preview_custom_pos = None;
            st.options.position = "custom".to_string();
            st.options.custom_x = Some(cx);
            st.options.custom_y = Some(cy);
            Some(FishingOverlayDragResult {
                position: "custom".to_string(),
                custom_x: cx,
                custom_y: cy,
            })
        }
        DragFinishOutcome::StoreTransientPreview => {
            st.preview_custom_pos = Some((cx, cy));
            None
        }
        DragFinishOutcome::Discard => {
            st.reposition_revision = st.reposition_revision.wrapping_add(1);
            None
        }
    };

    let layout = if st.geometry.has_measured_size
        && (outcome.size_changed || outcome.fit_scale_changed || outcome.scale_factor_changed)
    {
        Some(build_layout_event(
            outcome.resolved,
            scale,
            outcome.scale_factor_changed,
        ))
    } else {
        None
    };
    cvar.notify_one();

    (persist, layout)
}
pub(super) fn may_focus_game() -> bool {
    !state_pair().0.lock().unwrap().options.preview
}

pub(super) fn hidden(
    generation: u64,
    due_to_game_state: bool,
) -> Option<(FishingOverlayOptions, u64)> {
    commit_hide_and_prepare_emit(
        &mut state_pair().0.lock().unwrap(),
        generation,
        due_to_game_state,
    )
}
pub(super) fn shown(
    generation: u64,
    anchor: ScreenRect,
    position: Option<(i32, i32)>,
    geometry_revision: u64,
    reposition_revision: u64,
    need_config_emit: bool,
) -> Option<(FishingOverlayOptions, u64)> {
    commit_show_and_prepare_emit(
        &mut state_pair().0.lock().unwrap(),
        generation,
        anchor,
        position,
        geometry_revision,
        reposition_revision,
        need_config_emit,
    )
}
pub(super) fn layout_sent(event: &OverlayLayoutEvent) {
    confirm_layout_emitted(&mut state_pair().0.lock().unwrap(), event)
}
pub(super) fn config_sent(rev: u64, visible: bool) {
    confirm_config_emitted(&mut state_pair().0.lock().unwrap(), rev, visible)
}
#[cfg(test)]
mod tests;
