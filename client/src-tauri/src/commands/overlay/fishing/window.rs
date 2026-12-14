//! Execute the state machine’s decisions on Tauri windows and acknowledge completed effects.
use super::super::{
    apply_physical_size_if_needed, build_size_result, log_geometry_debug, resolve_overlay_anchor,
    sanitize_scale, win32_overlay, window_origin_px, HitArea, Measurement, OverlaySizeResult,
};
use super::{model::*, FishingOverlayDragResult, FishingOverlayOptions};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Instant;
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, WebviewUrl, WindowEvent};

pub const OVERLAY_WINDOW_LABEL: &str = "fishing-overlay";
const OVERLAY_LAYOUT_EVENT: &str = "fishing-overlay-layout";
static NEXT_SYNC_SESSION_ID: AtomicU64 = AtomicU64::new(1);
fn create_overlay_window_for_coordinator(app: &AppHandle) {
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
            let backoff = create_failed(Instant::now());
            log::warn!(
                "fishing_overlay: create window failed (retry in {}ms): {err}",
                backoff.as_millis()
            );
            return;
        }
    };

    let Some(id) = created() else {
        let _ = window.destroy();
        return;
    };
    window.on_window_event(move |event| {
        if matches!(event, WindowEvent::Destroyed) {
            destroyed(id);
        }
    });
    win32_overlay::configure_overlay_window(&window, "fishing_overlay");
    let _ = window.set_ignore_cursor_events(true);
}
fn ensure_coordinator_running(app: &AppHandle) {
    let Some(mut guard) = claim_coordinator() else {
        return;
    };
    let app_handle = app.clone();
    let _ = std::thread::Builder::new()
        .name("maapetit-fishing-overlay".into())
        .spawn(move || {
            let mut last_ignore: Option<bool> = None;
            let mut tick: u32 = 0;

            loop {
                let existing = app_handle.get_webview_window(OVERLAY_WINDOW_LABEL);
                let window_exists = existing.is_some();

                if guard.should_poll(window_exists, tick) {
                    let scale = existing
                        .as_ref()
                        .and_then(|w| w.scale_factor().ok())
                        .map(sanitize_scale)
                        .unwrap_or(1.0);
                    let native_visible = existing.as_ref().and_then(|w| w.is_visible().ok());
                    let anchor_state = resolve_overlay_anchor(existing.as_ref());

                    let action = guard.plan(
                        window_exists,
                        native_visible,
                        anchor_state,
                        scale,
                        Instant::now(),
                    );
                    match action {
                        ReconcileAction::None | ReconcileAction::WaitDestroy => {}
                        ReconcileAction::Destroy => {
                            if let Some(window) = existing.as_ref() {
                                let _ = window.destroy();
                            }
                            last_ignore = None;
                        }
                        ReconcileAction::Create => {
                            create_overlay_window_for_coordinator(&app_handle);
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
                                    let emit_payload = { hidden(generation, due_to_game_state) };
                                    if let Some((cfg, rev)) = emit_payload {
                                        if window.emit("fishing-overlay-config", &cfg).is_ok() {
                                            config_sent(rev, false);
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
                                            shown(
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
                                                layout_sent(&event);
                                            }
                                        }
                                        if let Some((cfg, rev)) = emit_payload {
                                            if window.emit("fishing-overlay-config", &cfg).is_ok() {
                                                config_sent(rev, true);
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

                let Some(Poll {
                    can_poll_cursor,
                    dragging,
                    locked,
                    header_px,
                    cursor_dirty,
                    wait_duration,
                }) = guard.next_poll(live_window.is_some(), Instant::now())
                else {
                    break;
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

                guard.wait(wait_duration);
            }
        });
}

/// 关闭并销毁悬浮窗（应用退出或重启时调用，绝不阻塞主事件循环）
pub fn destroy_overlay(app: &AppHandle) {
    shutdown();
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

    let Some(needs_coordinator) = sync(options) else {
        return Ok(());
    };

    if needs_coordinator || app.get_webview_window(OVERLAY_WINDOW_LABEL).is_some() {
        ensure_coordinator_running(&app);
    }
    Ok(())
}

/// 悬浮窗启动完成后拉取当前配置快照（携带单调 `config_seq` 防旧快照覆盖新事件）
#[tauri::command]
pub fn get_fishing_overlay_config() -> FishingOverlayOptions {
    snapshot()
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

    let (resolved, changed) = measure(measurement);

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
    let started = begin_drag(anchor_state);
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
        cancel_drag();
        return Ok(None);
    };

    let scale = sanitize_scale(window.scale_factor().unwrap_or(1.0));
    let anchor_state = resolve_overlay_anchor(Some(&window));
    let (origin_x, origin_y) = match window_origin_px(&window) {
        Ok(pos) => pos,
        Err(err) => {
            cancel_drag();
            return Err(err);
        }
    };

    let (persist_result, layout_event) = finish_drag(anchor_state, scale, (origin_x, origin_y));
    if let Some(event) = layout_event {
        let _ = window.emit(OVERLAY_LAYOUT_EVENT, &event);
    }

    if let Some(result) = persist_result {
        let _ = app.emit("fishing-overlay-position-changed", &result);
        win32_overlay::focus_game_window();
        return Ok(Some(result));
    }

    Ok(None)
}

/// 点击抬头展开/收起或锁穿透后，仅在非预览态下将前台焦点归还游戏窗口，防止触发挂机失焦暂停
#[tauri::command]
pub fn fishing_overlay_focus_game() -> bool {
    if !may_focus_game() {
        return false;
    }
    win32_overlay::focus_game_window()
}
