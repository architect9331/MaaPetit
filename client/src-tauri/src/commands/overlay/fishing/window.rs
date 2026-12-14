//! Execute the state machine’s decisions on Tauri windows and acknowledge completed effects.
use super::super::{
    apply_physical_size_if_needed, build_size_result, compute_custom_drag_offset,
    log_geometry_debug, resolve_overlay_anchor, sanitize_scale, win32_overlay, window_origin_px,
    HitArea, Measurement, OverlaySizeResult,
};
use super::*;
use std::sync::atomic::{AtomicU64, Ordering};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, WebviewUrl, WindowEvent};

pub const OVERLAY_WINDOW_LABEL: &str = "fishing-overlay";
const OVERLAY_LAYOUT_EVENT: &str = "fishing-overlay-layout";
const TRACKER_POLL_MS: u64 = 55;
const HIDDEN_POLL_MS: u64 = TRACKER_POLL_MS * 4;
static NEXT_SYNC_SESSION_ID: AtomicU64 = AtomicU64::new(1);
fn is_generation_current(generation: u64) -> bool {
    let (lock, _) = state_pair();
    let st = lock.lock().unwrap();
    !st.shutdown && st.lifecycle_gen == generation
}

fn create_overlay_window_for_coordinator(app: &AppHandle, generation: u64) {
    #[allow(unused_mut)]
    let mut builder = tauri::WebviewWindowBuilder::new(
        app,
        OVERLAY_WINDOW_LABEL,
        WebviewUrl::App("index.html?window=fishing-overlay".into()),
    )
    .title("MaaPetit Fishing Overlay")
    .inner_size(DEFAULT_WIDTH_LOGICAL, DEFAULT_HEIGHT_LOGICAL)
    .decorations(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .shadow(false)
    .resizable(false)
    .focused(false)
    .focusable(false)
    .visible(false);

    #[cfg(not(target_os = "macos"))]
    {
        builder = builder.transparent(true);
    }

    #[cfg(target_os = "windows")]
    {
        if let Ok(data_dir) = maapetit_storage::get_app_data_dir() {
            builder = builder.data_directory(data_dir.join("cache").join("webview_data"));
        }
    }

    let window = match builder.build() {
        Ok(w) => w,
        Err(err) => {
            let backoff = {
                let (lock, _) = state_pair();
                let mut st = lock.lock().unwrap();
                record_create_failure(&mut st, Instant::now())
            };
            log::warn!(
                "fishing_overlay: create window failed (retry in {}ms): {err}",
                backoff.as_millis()
            );
            return;
        }
    };

    window.on_window_event(|event| {
        if matches!(event, WindowEvent::Destroyed) {
            let (lock, cvar) = state_pair();
            if let Ok(mut st) = lock.lock() {
                st.has_live_window = false;
                st.window_destroying = false;
                st.destroying_since = None;
                st.window_is_hidden = true;
                st.emitted_visibility = None;
                st.wakeup_requested = true;
            }
            cvar.notify_all();
        }
    });

    // 建窗期间若应用退出或总开关已关，立即销毁且绝不显示。
    {
        let (lock, _) = state_pair();
        let mut st = lock.lock().unwrap();
        st.create_failure_count = 0;
        st.create_retry_after = None;
        if st.shutdown || !st.options.enabled {
            st.window_destroying = true;
            st.destroying_since = Some(Instant::now());
            st.has_live_window = false;
            st.window_is_hidden = true;
            st.emitted_visibility = None;
            drop(st);
            let _ = window.destroy();
            return;
        }
        st.has_live_window = true;
        st.window_is_hidden = true;
        st.emitted_visibility = None;
        if st.lifecycle_gen != generation || !st.options.visible {
            st.wakeup_requested = true;
            return;
        }
    }

    win32_overlay::configure_overlay_window(&window, "fishing_overlay");
    let _ = window.set_ignore_cursor_events(true);

    let scale = sanitize_scale(window.scale_factor().unwrap_or(1.0));
    let anchor_state = resolve_overlay_anchor(Some(&window));
    let anchor = anchor_state.rect();

    let init_plan = {
        let (lock, _) = state_pair();
        let mut st = lock.lock().unwrap();
        if st.shutdown || !st.options.enabled {
            st.window_destroying = true;
            st.destroying_since = Some(Instant::now());
            st.has_live_window = false;
            st.window_is_hidden = true;
            st.emitted_visibility = None;
            None
        } else if st.lifecycle_gen != generation || !st.options.visible {
            st.wakeup_requested = true;
            Some((false, None, 0, 0))
        } else {
            let should_display =
                should_display_for_anchor(&st.options, anchor_state, cfg!(target_os = "windows"));
            let outcome = st
                .geometry
                .recompute_for_anchor(FISHING_SIZE_LIMITS, anchor, scale);
            let width_px = outcome.resolved.width_px as i32;
            let height_px = outcome.resolved.height_px as i32;
            let pos = compute_fishing_anchor_position(
                anchor,
                width_px,
                height_px,
                scale,
                &st.options,
                st.preview_custom_pos,
            );
            Some((
                should_display,
                Some((pos, outcome.resolved.width_px, outcome.resolved.height_px)),
                st.geometry_revision,
                st.reposition_revision,
            ))
        }
    };

    match init_plan {
        None => {
            let _ = window.destroy();
        }
        Some((should_display, geom, geom_rev, repo_rev)) => {
            let placed = geom.map(|(pos, _, _)| pos);
            if let Some((pos, init_w_px, init_h_px)) = geom {
                apply_physical_size_if_needed(&window, init_w_px, init_h_px, false);
                let _ = window.set_position(PhysicalPosition::new(pos.0, pos.1));
            }
            if should_display {
                if !is_generation_current(generation) {
                    return;
                }
                if !win32_overlay::show_no_activate(&window) {
                    return;
                }
                // 先在锁内提交有效可见性与 config_seq，再在锁外广播事件
                let emit_payload = {
                    let (lock, _) = state_pair();
                    let mut st = lock.lock().unwrap();
                    commit_show_and_prepare_emit(
                        &mut st, generation, anchor, placed, geom_rev, repo_rev, true,
                    )
                };
                if let Some((cfg, rev)) = emit_payload {
                    if window.emit("fishing-overlay-config", &cfg).is_ok() {
                        let (lock, _) = state_pair();
                        let mut st = lock.lock().unwrap();
                        confirm_config_emitted(&mut st, rev, true);
                    }
                }
            } else {
                let emit_payload = {
                    let (lock, _) = state_pair();
                    let mut st = lock.lock().unwrap();
                    commit_hide_and_prepare_emit(&mut st, generation, true)
                };
                if let Some((cfg, rev)) = emit_payload {
                    if window.emit("fishing-overlay-config", &cfg).is_ok() {
                        let (lock, _) = state_pair();
                        let mut st = lock.lock().unwrap();
                        confirm_config_emitted(&mut st, rev, false);
                    }
                }
            }
        }
    }
}

fn ensure_coordinator_running(app: &AppHandle) {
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

    let Some(owner_id) = spawned_owner_id else {
        return;
    };

    let app_handle = app.clone();
    let spawn_result = std::thread::Builder::new()
        .name("maapetit-fishing-overlay".into())
        .spawn(move || {
            let mut guard = CoordinatorGuard::new(owner_id);
            let mut last_ignore: Option<bool> = None;
            let mut tick: u32 = 0;

            loop {
                let existing = app_handle.get_webview_window(OVERLAY_WINDOW_LABEL);
                let window_exists = existing.is_some();

                let (should_run_reconcile, destroy_timed_out, create_backoff_active) = {
                    let (lock, _) = state_pair();
                    let st = lock.lock().unwrap();
                    let now = Instant::now();
                    let timed_out = st.destroying_since.is_some_and(|since| {
                        now.saturating_duration_since(since) >= DESTROY_WAIT_TIMEOUT
                    });
                    let backoff_active = st.create_retry_after.is_some_and(|until| now < until);
                    // 隐藏/未建窗时本就按 220ms 休眠，每轮直接探测游戏窗口，避免 220ms*4=880ms 双重降频
                    let run = st.wakeup_requested
                        || st.shutdown
                        || st.window_destroying
                        || !window_exists
                        || st.window_is_hidden
                        || tick.is_multiple_of(4);
                    (run, timed_out, backoff_active)
                };

                if should_run_reconcile {
                    let scale = existing
                        .as_ref()
                        .and_then(|w| w.scale_factor().ok())
                        .map(sanitize_scale)
                        .unwrap_or(1.0);
                    let native_visible = existing.as_ref().and_then(|w| w.is_visible().ok());
                    let anchor_state = resolve_overlay_anchor(existing.as_ref());

                    let action = {
                        let (lock, _) = state_pair();
                        let mut st = lock.lock().unwrap();
                        plan_reconcile_step(
                            &mut st,
                            window_exists,
                            native_visible,
                            anchor_state,
                            scale,
                            cfg!(target_os = "windows"),
                            destroy_timed_out,
                            create_backoff_active,
                        )
                    };

                    match action {
                        ReconcileAction::None | ReconcileAction::WaitDestroy => {}
                        ReconcileAction::Destroy => {
                            if let Some(window) = existing.as_ref() {
                                let _ = window.destroy();
                            }
                            last_ignore = None;
                        }
                        ReconcileAction::Create { generation } => {
                            create_overlay_window_for_coordinator(&app_handle, generation);
                            last_ignore = None;
                        }
                        ReconcileAction::Hide {
                            generation,
                            due_to_game_state,
                        } => {
                            if let Some(window) = existing.as_ref() {
                                if is_generation_current(generation)
                                    && win32_overlay::hide_window(window)
                                {
                                    // 先提交快照与 config_seq，再在锁外广播事件
                                    let emit_payload = {
                                        let (lock, _) = state_pair();
                                        let mut st = lock.lock().unwrap();
                                        commit_hide_and_prepare_emit(
                                            &mut st,
                                            generation,
                                            due_to_game_state,
                                        )
                                    };
                                    if let Some((cfg, rev)) = emit_payload {
                                        if window.emit("fishing-overlay-config", &cfg).is_ok() {
                                            let (lock, _) = state_pair();
                                            let mut st = lock.lock().unwrap();
                                            confirm_config_emitted(&mut st, rev, false);
                                        }
                                    }
                                }
                            }
                        }
                        ReconcileAction::ShowAndUpdate {
                            generation,
                            need_show,
                            resize,
                            position,
                            anchor,
                            geometry_revision,
                            reposition_revision,
                            layout_event,
                            need_config_emit,
                        } => {
                            if let Some(window) = existing.as_ref() {
                                if is_generation_current(generation) {
                                    if need_show {
                                        win32_overlay::configure_overlay_window(
                                            window,
                                            "fishing_overlay",
                                        );
                                    }
                                    if let Some((w_px, h_px)) = resize {
                                        apply_physical_size_if_needed(window, w_px, h_px, true);
                                    }
                                    if let Some((x, y)) = position {
                                        let _ = window.set_position(PhysicalPosition::new(x, y));
                                    }
                                    if is_generation_current(generation)
                                        && (!need_show || win32_overlay::show_no_activate(window))
                                    {
                                        // 先提交有效可见性、修订号与快照序号，再在锁外广播事件
                                        let emit_payload = {
                                            let (lock, _) = state_pair();
                                            let mut st = lock.lock().unwrap();
                                            commit_show_and_prepare_emit(
                                                &mut st,
                                                generation,
                                                anchor,
                                                position,
                                                geometry_revision,
                                                reposition_revision,
                                                need_config_emit,
                                            )
                                        };
                                        if let Some(event) = layout_event {
                                            if window.emit(OVERLAY_LAYOUT_EVENT, &event).is_ok() {
                                                let (lock, _) = state_pair();
                                                let mut st = lock.lock().unwrap();
                                                confirm_layout_emitted(&mut st, &event);
                                            }
                                        }
                                        if let Some((cfg, rev)) = emit_payload {
                                            if window.emit("fishing-overlay-config", &cfg).is_ok() {
                                                let (lock, _) = state_pair();
                                                let mut st = lock.lock().unwrap();
                                                confirm_config_emitted(&mut st, rev, true);
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                // 每 ~55ms 更新一次智能鼠标穿透状态（仅窗口存活且可见时）
                let live_window = app_handle.get_webview_window(OVERLAY_WINDOW_LABEL);
                let (can_poll_cursor, dragging, locked, header_px, cursor_dirty, wait_duration) = {
                    let (lock, _) = state_pair();
                    let mut st = lock.lock().unwrap();
                    if should_coordinator_exit(&st, live_window.is_some()) {
                        guard.release_locked(&mut st);
                        break;
                    }
                    let dirty_cursor = st.cursor_sync_dirty;
                    st.cursor_sync_dirty = false;
                    let visible_now = live_window.is_some()
                        && st.options.enabled
                        && st.options.visible
                        && !st.window_is_hidden
                        && !st.window_destroying
                        && !st.shutdown;
                    let wait = if visible_now {
                        Duration::from_millis(TRACKER_POLL_MS)
                    } else if st.window_destroying {
                        Duration::from_millis(TRACKER_POLL_MS * 2)
                    } else if let Some(until) = st.create_retry_after {
                        let remaining = until.saturating_duration_since(Instant::now());
                        remaining.max(Duration::from_millis(HIDDEN_POLL_MS))
                    } else {
                        Duration::from_millis(HIDDEN_POLL_MS)
                    };
                    (
                        visible_now,
                        st.drag_session.is_some(),
                        st.options.click_through_locked,
                        st.geometry.header_height_px(),
                        dirty_cursor,
                        wait,
                    )
                };

                if cursor_dirty {
                    last_ignore = None;
                }

                if can_poll_cursor {
                    if let Some(window) = live_window.as_ref() {
                        HitArea::Header.update(
                            window,
                            dragging,
                            locked,
                            header_px,
                            &mut last_ignore,
                        );
                    }
                }

                tick = tick.wrapping_add(1);

                let (lock, cvar) = state_pair();
                let st = lock.lock().unwrap();
                if !st.wakeup_requested && !st.shutdown {
                    let _ = cvar.wait_timeout(st, wait_duration);
                }
            }
        });

    if spawn_result.is_err() {
        let (lock, _) = state_pair();
        if let Ok(mut st) = lock.lock() {
            if st.coordinator_owner_id == Some(owner_id) {
                st.coordinator_owner_id = None;
            }
        }
    }
}

/// 关闭并销毁悬浮窗（应用退出或重启时调用，绝不阻塞主事件循环）
pub fn destroy_overlay(app: &AppHandle) {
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
        st.has_live_window = false;
        st.window_is_hidden = true;
        st.hidden_by_game_state = false;
        st.emitted_visibility = None;
        st.window_destroying = true;
        st.destroying_since = Some(Instant::now());
        st.wakeup_requested = true;
        st.create_failure_count = 0;
        st.create_retry_after = None;
        st.preview_custom_pos = None;
        st.last_anchor = None;
        st.last_placed = None;
    }
    cvar.notify_all();
    if let Some(window) = app.get_webview_window(OVERLAY_WINDOW_LABEL) {
        let _ = window.destroy();
    }
}

/// 为主窗口同步队列分配单调递增的同步会话 ID，避免前端重载后 `syncSeq` 归零被旧状态拒绝
#[tauri::command]
pub fn begin_fishing_overlay_sync_session() -> u64 {
    NEXT_SYNC_SESSION_ID.fetch_add(1, Ordering::Relaxed)
}

/// 主窗口同步悬浮窗开关、显示状态、位置与外观参数（非阻塞写入期望态并唤醒单一协调线程）
#[tauri::command]
pub async fn sync_fishing_overlay(
    app: AppHandle,
    options: FishingOverlayOptions,
) -> Result<(), String> {
    // 悬浮窗依赖 Windows 的 WDA 截图排除、游戏窗口探测与 Win32 命中测试；非 Windows 平台不创建窗口。
    if !cfg!(target_os = "windows") {
        return Ok(());
    }

    let needs_coordinator = {
        let (lock, cvar) = state_pair();
        let mut st = lock.lock().unwrap();
        if !apply_synced_options(&mut st, options) {
            return Ok(());
        }
        let need = st.options.enabled || st.has_live_window || st.window_destroying;
        cvar.notify_one();
        need
    };

    if needs_coordinator || app.get_webview_window(OVERLAY_WINDOW_LABEL).is_some() {
        ensure_coordinator_running(&app);
    }
    Ok(())
}

/// 悬浮窗启动完成后拉取当前配置快照（携带单调 `config_seq` 防旧快照覆盖新事件）
#[tauri::command]
pub fn get_fishing_overlay_config() -> FishingOverlayOptions {
    let (lock, _) = state_pair();
    let st = lock.lock().unwrap();
    build_config_snapshot(&st)
}

/// 悬浮窗根据自然 CSS 尺寸与有效像素倍率精确调整原生窗口物理尺寸，并由协调线程重新锚定
#[tauri::command]
pub async fn fishing_overlay_set_size(
    app: AppHandle,
    width: f64,
    height: f64,
    header_height: Option<f64>,
    pixel_ratio: Option<f64>,
) -> Result<OverlaySizeResult, String> {
    let window = app.get_webview_window(OVERLAY_WINDOW_LABEL);
    let measurement = Measurement::read(window.as_ref(), width, height, header_height, pixel_ratio);
    let scale = measurement.scale;

    let (resolved, changed) = {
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
    };

    if changed {
        log_geometry_debug("fishing_overlay", resolved, scale);
    }

    if window.is_some() {
        ensure_coordinator_running(&app);
    }

    Ok(build_size_result(resolved, scale))
}

/// 开始鼠标拖动悬浮窗：记录拖动来源与生命周期代次，暂停自动锚定并保持交互（鼠标守护激活时不解除穿透）
#[tauri::command]
pub async fn fishing_overlay_begin_drag(app: AppHandle) -> Result<(), String> {
    let window = app.get_webview_window(OVERLAY_WINDOW_LABEL);
    let anchor_state = resolve_overlay_anchor(window.as_ref());
    let started = {
        let (lock, cvar) = state_pair();
        let mut st = lock.lock().unwrap();
        if st.shutdown {
            return Ok(());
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
    };
    if started && !super::super::mouse_guard_armed() {
        if let Some(window) = window {
            let _ = window.set_ignore_cursor_events(false);
        }
    }
    Ok(())
}

/// 结束鼠标拖动：仅起止均属于同一生命周期的有效游戏锚点拖动才持久化游戏相对偏移；预览拖动仅保留临时偏移
#[tauri::command]
pub async fn fishing_overlay_finish_drag(
    app: AppHandle,
) -> Result<Option<FishingOverlayDragResult>, String> {
    let Some(window) = app.get_webview_window(OVERLAY_WINDOW_LABEL) else {
        let (lock, cvar) = state_pair();
        let mut st = lock.lock().unwrap();
        st.drag_session = None;
        st.wakeup_requested = true;
        cvar.notify_one();
        return Ok(None);
    };

    let scale = sanitize_scale(window.scale_factor().unwrap_or(1.0));
    let anchor_state = resolve_overlay_anchor(Some(&window));
    let anchor = anchor_state.rect();
    let (origin_x, origin_y) = match window_origin_px(&window) {
        Ok(pos) => pos,
        Err(err) => {
            let (lock, cvar) = state_pair();
            let mut st = lock.lock().unwrap();
            st.drag_session = None;
            st.cursor_sync_dirty = true;
            st.wakeup_requested = true;
            cvar.notify_one();
            return Err(err);
        }
    };

    let (persist_result, should_focus_game, layout_event) = {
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

        let should_focus = matches!(finish_outcome, DragFinishOutcome::PersistGameOffset);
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
        (persist, should_focus, layout)
    };

    if let Some(event) = layout_event {
        let _ = window.emit(OVERLAY_LAYOUT_EVENT, &event);
    }

    if let Some(result) = persist_result {
        let _ = app.emit("fishing-overlay-position-changed", &result);
        if should_focus_game {
            win32_overlay::focus_game_window();
        }
        return Ok(Some(result));
    }

    Ok(None)
}

/// 点击抬头展开/收起或锁穿透后，仅在非预览态下将前台焦点归还游戏窗口，防止触发挂机失焦暂停
#[tauri::command]
pub fn fishing_overlay_focus_game() -> bool {
    let is_preview = {
        let (lock, _) = state_pair();
        lock.lock().unwrap().options.preview
    };
    if is_preview {
        return false;
    }
    win32_overlay::focus_game_window()
}
