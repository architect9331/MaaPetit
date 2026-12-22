"""Inland-lake auto-fishing state machine for 《星布谷地》(Petit Planet).

The default patrol uses a painted white line. The optional inner-bank route
uses the same fish detector and follows the water mask around a central island.

1. `plan_white_line_contour_2d` (`maapetit.agent.navigation.line_contour`): continuous
   Pure Pursuit along a 耕种土路 + 绿茵场 white line in top-down view — holds `W`
   continuously, smoothly glides diagonally across shoreline staircases and bends,
   automatically engages `Shift` sprint on verified straight stretches (braking ahead
   of corners, fish sightings, and dead ends), and performs a smooth closed-loop 180°
   turnaround at open route ends.
2. `detect_inland_fish_shadows` + `aim_and_cast_reticle(mode="strict")` + `finish_cast_and_reel`:
   continuously scans the top-down frame for fish shadows / gold-rimmed fish while
   patrolling, slows from sprint to walk when approaching distant fish, stops cleanly
   when a fish enters comfortable cast reach, chains nearby school catches before
   resuming patrol, and enforces a mandatory forward cooldown after cancelled aims.
"""
from __future__ import annotations

from collections import Counter, deque
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field, replace
import json
import math
from pathlib import Path
import statistics
import sys
import tempfile
import traceback
from typing import Any, Literal, assert_never
import time as wall_time

import cv2
import numpy as np
import numpy.typing as npt
from maa.custom_action import CustomAction

from maapetit.agent import debug_hud, video_annotations
from maapetit.agent.adaptive_flick import bank_offset, raw_size, scene_sample
from maapetit.agent.claim_assist import (
    CollectionAssistVision,
    HudFootprintsClaimState,
    is_scheduled_footprints_claim_due,
    maybe_claim_hud_footprints,
    warn_if_invalid_scheduled_footprints_time,
)
from maapetit.agent.client_config import parse_custom_param
from maapetit.agent.client_events import emit_radiant_catch
from maapetit.agent.cast_aim_forward_calibration import run_forward_reach_calibration
from maapetit.agent.cast_aim_forward_learning import sync_learning_export
from maapetit.agent.cast_aim_reach import CastAimReachMap
from maapetit.agent.coastal_ai import get_fish_detector
from maapetit.agent.coastal_samples import CoastalSampleCollector, submit_aim_samples
from maapetit.agent.coastal_vision import (
    COAST_RED_LINE_ROI,
    AimResult,
    CoastalAdaptiveTracker,
    CoastalVision,
    FishShadow,
    RouteRecast,
    aim_and_cast_reticle,
    capture_view_scale,
    detect_runtime_reticle,
    match_fish_shadow,
    normalize_fish_target_quality,
    reacquire_nearby_fish,
    resolve_inland_cast_strategy,
)
from maapetit.agent.inland_turn_reach import (
    InlandTurnReachGate,
    PendingTurnTarget,
    apply_side_posture,
    fresh_turn_scan,
    idle_hud_checkable,
    make_forward_reach_store,
    reacquire_pending_target,
    recenter_for_aim,
    safe_idle_for_turn,
    side_posture_key,
    turn_to_forward_view,
)
from maapetit.agent.daily.exploration import DialogueDetector
from maapetit.agent.daily.runtime import Runtime
from maapetit.agent.fishing_audio import KNOCK_SILENCE_SECONDS, KnockGate, KnockMonitor
from maapetit.agent.fishing_shared import (
    CastCaught,
    CastDurationReached,
    CastEscaped,
    CastMiss,
    CastNetworkFailed,
    CastNetworkRecovered,
    CastReelOutcome,
    CastReelPolicy,
    CastStamina,
    CastStopped,
    FallbackEatBlocked,
    FallbackEatStopped,
    FallbackEatUnconfirmed,
    FishingEatMetrics,
    FishingModeConfig,
    StaminaExhausted,
    check_network_guard,
    ensure_stamina,
    fishing_summary_ending,
    finish_cast_and_reel,
    try_fallback_eat,
)
from maapetit.agent.fishing_bite import BiteProbe, BiteSessionStats
from maapetit.agent.fishing_stats import FishingSessionTracker
from maapetit.agent.fishing_stop import (
    FishingStopController,
    FishingStopPolicy,
    format_stop_reason_tag,
    parse_fishing_stop_policy,
)
from maapetit.agent.fishing_vision import (
    CENTER_TOAST_ROI,
    MULTIPLAYER_VITALITY_EXHAUSTED_KEYWORDS,
    FishingVision,
    detect_incoming_call_popup,
    dismiss_fishing_blocking_popup,
    ensure_fishing_rod_equipped,
    finish_catch_dialogue,
    format_harvest_summary,
    has_fishing_blocking_popup_cue,
    inspect_catch_toast_rarity,
    is_cast_line_active,
    is_idle_hud,
    is_map_overlay_frame,
    make_idle_hud_ready_fn,
    radiant_screenshot_dir,
    recognize_catch_info,
    recover_unknown_fishing_overlay,
    retract_cast_and_wait,
    retract_if_line_still_active,
    run_reel_loop,
)
from maapetit.agent.ui_overlays import dismiss_line_loss_reward
from maapetit.agent.stamina import FoodVision, dismiss_overeat_confirm
from maapetit.agent.game_keys import Binding
from maapetit.agent.game_view import DisplayProfile, hud_roi
from maapetit.agent.img_types import Frame
from maapetit.agent.inland_ai import (
    InlandSegmenterAI,
    InlandSegResult,
    get_inland_segmenter,
    normalize_inland_line_model,
)
from maapetit.agent.inland_fishing_vision import (
    INLAND_AI_CONF_FISH,
    INLAND_AI_ESCAPE_CONF_FISH,
    INLAND_CORNER_TURN_MIN_DEG,
    INLAND_LOWER_READY_MIN_Y,
    INLAND_READY_MAX_DIST_PX,
    SKIP_ZONE_OUT_OF_RANGE_TTL_S,
    SKIP_ZONE_RADIUS_PX,
    SKIP_ZONE_TTL_S,
    SkipZone,
    build_inland_exclusion_mask,
    detect_inland_bobber,
    detect_inland_bobber_ripple,
    detect_inland_fish_shadows,
    filter_castable_inland_fishes,
    infer_cancel_hint,
    inland_cancel_cooldown_s,
    is_fish_separated_by_land_barrier,
    is_ready_to_cast_inland,
    shift_skip_zones,
    within_pond_cast_reach,
)
from maapetit.agent.navigation.beacon_nav import SPRINT_GLOW_ROI, VK_LSHIFT, _is_sprinting
from maapetit.agent.navigation.controller import (
    ForegroundInput,
    is_win32_controller_info,
    relative_camera,
)
from maapetit.agent.navigation.inner_bank import BankSightings, InnerBankRoute
from maapetit.agent.navigation.inner_bank_cast import bank_targets
from maapetit.agent.navigation.inner_bank_fishing import (
    confirm_ring_school, eligible_shadows, paired_bank_scan, position_ring_cast, recent_sighting,
)
from maapetit.agent.navigation.line_contour import (
    LineContour2DPlan,
    plan_white_line_contour_2d,
    should_white_line_sprint,
    smooth_white_line_turnaround,
    white_line_corner_ahead_px,
    white_line_corner_leg_slope,
    white_line_corner_turn_deg,
    white_line_pivot_dx,
    white_line_rejoin_offset_px,
    white_line_steer_step,
)
from maapetit.agent.runtime_paths import data_directory
from maapetit.paths import app_root
from maapetit.agent.navigation.line_route import (
    ensure_walk_mode,
    light_zh,
    pitch_to_top_down,
    release_binding,
)
from maapetit.agent.navigation.water_edge import (
    WATER_EDGE_BAND_HALF_PX,
    WATER_EDGE_LOOKAHEAD_PX,
    WATER_EDGE_MIN_WATER_PX,
    WATER_EDGE_PREVIEW_PX,
    WATER_EDGE_STANDOFF_PX,
    detect_water_ahead,
    detect_water_side,
    plan_water_edge_contour_2d,
)
from maapetit.agent.navigation.models import NavigationError
from maapetit.agent.network_recovery import (
    NetworkFatal,
    NetworkOk,
    NetworkReconnectGuard,
    NetworkRecovered,
    NetworkStopped,
)
from maapetit.agent.registration import agent_action
from maapetit.agent.task_control import TaskStopped, active_clock, task_time
from maapetit.agent.time_budget import TimeBudget, start_budget, stop_budget, timed
from maapetit.agent.tree_chopping_line import (
    GAME_DEFAULT_SUNRISE_H,
    GAME_DEFAULT_SUNSET_H,
    LineLight,
    LineRouteView,
    game_hour_now,
    line_light,
    observe_line_route,
    parse_sun_hours,
    set_line_light,
)
from maapetit.agent.tree_chopping_vision import PLAYER_TILE_CENTER_XY

from .inland.settings import (
    PATROL_TICK_S,
    STEP_UNIT_S,
    FISH_CONFIRM_SETTLE_S,
    FISH_CONFIRM_WALKING_SETTLE_S,
    FISH_CONFIRM_STATIONARY_INTERVAL_S,
    FISH_CONFIRM_STATIONARY_MIN_WAIT_S,
    FLICK_CHAIN_INTERVAL_S,
    FLICK_CHAIN_MIN_WAIT_S,
    FISH_CONFIRM_MATCH_PX,
    RIPPLE_CHECK_AFTER_S,
    RIPPLE_SPLASH_END_S,
    ESCAPE_CHECK_AFTER_S,
    ESCAPE_EMPTY_CHECK_AFTER_S,
    ESCAPE_STALE_CHECK_AFTER_S,
    ESCAPE_CHECK_INTERVAL_S,
    ESCAPE_CHECK_RADIUS_PX,
    ESCAPE_FLICK_BOBBER_MAX_OFFSET_PX,
    ESCAPE_STALE_RADIUS_PX,
    ESCAPE_APPROACHING_MAX_RADIUS_PX,
    ESCAPE_APPROACHING_MIN_STEP_PX,
    ESCAPE_MISS_STREAK,
    ESCAPE_EMPTY_MISS_STREAK,
    ESCAPE_POST_RIPPLE_CHECK_AFTER_S,
    ESCAPE_POST_RIPPLE_CHECK_INTERVAL_S,
    ESCAPE_POST_RIPPLE_RADIUS_PX,
    ESCAPE_POST_RIPPLE_MISS_STREAK,
    ESCAPE_MIN_WATER_PX_FOR_EMPTY,
    ESCAPE_WEAK_RECHECK_CONF_FISH,
    RECAST_SEARCH_RADIUS_PX,
    RECAST_SAME_SPOT_MIN_DIST_PX,
    MAX_CHAINED_SCHOOL_CATCHES,
    MAX_MISSING_LINE_TICKS,
    MAX_TURNAROUND_STREAK,
    DEAD_END_CONFIRM_TICKS,
    CAREFUL_PREVIEW_DEG,
    CAREFUL_BEARING_DEG,
    CAREFUL_REACH_PX,
    CAREFUL_PULSE_S,
    PIVOT_EXIT_DEG,
    PIVOT_SETTLE_S,
    STEER_REF_PX_PER_DEG,
    STEER_MAX_SCALE,
    CAM_CALIBRATION_MIN_SAMPLES,
    CAM_CALIBRATION_MIN_DX,
    CAM_CALIBRATION_MIN_TURN_DEG,
    CAM_CALIBRATION_MIN_PX_PER_DEG,
    CAM_CALIBRATION_MAX_PX_PER_DEG,
    CAM_CALIBRATION_MAX_SYNTH_BEARING_DEG,
    CAM_CALIBRATION_MAX_DIST_JUMP_PX,
    PIVOT_DAMPED_MIN_DX,
    PIVOT_ESCAPE_FLIP_STREAK,
    PIVOT_ESCAPE_FLIP_MAX_BEARING_DEG,
    PIVOT_ESCAPE_MAX_TICKS,
    PIVOT_ESCAPE_MAX_BEARING_DEG,
    MISSING_LINE_RESET_STREAK,
    MISSING_LINE_STABLE_BEARING_DEG,
    MAX_NON_PROGRESS_SEARCH_TICKS,
    VITALITY_OCR_INTERVAL_S,
    VITALITY_PILL_OCR_COOLDOWN_S,
    _MISSING_SECTOR_SWEEP_STEPS,
    PIVOT_EXIT_MEASURED_DEG,
    PIVOT_ONE_SHOT_FRACTION,
    PIVOT_ONE_SHOT_MIN_DEG,
    PIVOT_ONE_SHOT_PIECE_DX,
    PIVOT_ONE_SHOT_PIECE_GAP_S,
    PIVOT_ONE_SHOT_SETTLE_S,
    CORNER_DIRECT_TURN_FRACTION,
    CORNER_PROBE_DX,
    FAST_CALIBRATION_MIN_TURN_DEG,
    HEADING_STEER_DEADBAND_DEG,
    HEADING_ALIGN_ENTER_DEG,
    HEADING_ALIGN_EXIT_DEG,
    HEADING_WALK_GAIN_FRACTION,
    HEADING_WALK_MAX_DX,
    HEADING_LATERAL_DEADBAND_PX,
    STAIRCASE_LATERAL_DEADBAND_PX,
    LATERAL_TRIM_GROUND_PX_PER_S,
    LATERAL_TRIM_MIN_S,
    LATERAL_TRIM_MAX_TICK_S,
    STAIRCASE_ALIGN_ENTER_DEG,
    STAIRCASE_ALIGN_EXIT_DEG,
    STAIRCASE_STEER_DEADBAND_DEG,
    STAIRCASE_DIRECT_TURN_FRACTION,
    CORNER_TAP_PX_PER_S,
    CORNER_TAP_PX_PER_S_MIN,
    CORNER_TAP_PX_PER_S_MAX,
    CORNER_TAP_MIN_S,
    CORNER_TAP_MAX_S,
    CORNER_ARRIVED_PX,
    CORNER_SETTLE_S,
    CORNER_TAP_FRESH_S,
    CORNER_PAUSE_S,
    CORNER_MAX_AHEAD_PX,
    CORNER_MIN_PROGRESS_PX,
    CORNER_STALL_TAPS,
    CORNER_MAX_STEPS,
    TURN_HINT_PREVIEW_DEG,
    TURN_HINT_BEARING_DEG,
    TURN_HINT_TICKS,
    BLIND_WALK_TICKS,
    SEARCH_STEP_DX,
    DEAD_END_CREEP_TICKS,
    DEAD_END_CREEP_STRAIGHT_TICKS,
    SHORE_APPROACH_MAX_PULSES,
    SHORE_APPROACH_FIRST_PULSE_S,
    SHORE_APPROACH_PULSE_S,
    SHORE_APPROACH_MIN_PULSE_S,
    SHORE_FACE_TURN_PULSE_S,
    SHORE_APPROACH_TURN_OVERHEAD_S,
    SHORE_APPROACH_STEP_OVERHEAD_S,
    SHORE_APPROACH_WALK_PX_PER_S,
    SHORE_APPROACH_SETTLE_S,
    SHORE_AIRWALL_STALL_PX,
    SHORE_AIRWALL_CONFIRM_STREAK,
    BANK_SLACK_MAX_LATERAL_PX,
    BANK_SLACK_STALL_STREAK,
    SHORE_ALREADY_AT_EDGE_PX,
    SHORE_EDGE_TARGET_PX,
    SHORE_EDGE_TOUCH_PX,
    SHORE_APPROACH_MAX_DISPLACEMENT_PX,
    SHORE_APPROACH_MAX_LINE_DIST_PX,
    SHORE_APPROACH_CLOSE_FISH_PX,
    SHORE_RETURN_FIRST_PULSE_S,
    SHORE_RETURN_PULSE_S,
    SHORE_RETURN_MAX_FIRST_PULSE_S,
    SHORE_RETURN_DONE_LINE_DIST_PX,
    WATER_BANK_RETURN_DONE_LINE_DIST_PX,
    _SHORE_FORESHORTENING_Y,
    _OPPOSITE_MOVE_KEY,
    _LSHIFT_BINDING,
    _INLAND_MODE_CONFIG,
    _INLAND_CAST_REEL_POLICY,
)
from .inland.state import (
    InlandLakeFishingResult,
    _AIM_WINDOW_DEFAULT_S,
    _AIM_WINDOW_FLOOR_S,
    _AIM_WINDOW_MARGIN_S,
    _AIM_WINDOW_MIN_SAMPLES,
    _AIM_WINDOW_MOVED_PX,
    _PondAimWindow,
    _SessionCounters,
    _PatrolPopupState,
    _FishAttemptOutcome,
    _ShoreApproachResult,
)
from .inland.shore import (
    _measure_bank_motion,
    _measure_ground_shift_px,
    _measure_ground_shift,
    _hold_keys_pulse,
    _choose_shore_approach_keys,
    _measure_shore_distance_px,
    _shore_move_dir_unit,
    _measure_shore_distance_along_keys,
    _effective_shore_distance_px,
    _estimate_shore_pulse_s,
    _show_approach,
    _approach_water_bank_side,
    _approach_shore_airwall,
    _return_to_white_line,
    FishDetectorFn,
    PlanLineFn,
    RouteEndMode,
)
from .inland.patrol import (
    _safe_is_sprinting,
    _plan_upcoming_turn_deg,
    _normalize_route_end_mode,
    PatrolStrategy,
    _normalize_patrol_strategy,
    _timed_stop_label,
    _ContinuousLinePatrol,
)
from .inland.aim import (
    _select_ready_inland_fishes,
    _make_locked_aim_fish_detector,
    _confirm_inland_fish,
    _make_pond_aim_scan,
)
from .inland.escape import _make_inland_escape_checker
from .inland.cast import _aim_cancel_log_text, _fish_confirmed_target
from .inland.audit import _FishAudit, _FishAuditTrack
from .inland.timing import (
    _BITE_TIMEOUT_DEFAULT_S,
    _BITE_TIMEOUT_MAX_S,
    _BITE_TIMEOUT_MIN_S,
    _INDEPENDENT_AIM_WINDOW_DEFAULT_S,
    _inland_aim_window_default_s,
    _inland_bite_timeout_s,
    _inland_empty_escape_check_after_s,
)
from .inland.reach import _load_inland_reach_map
from .inland.overlays import (
    _dismiss_stuck_map_overlay,
    _is_blurred_rod_occluded,
    _reset_patrol_after_overlay,
    _clear_line_loss_popup,
    _recover_stuck_hidden_hud,
    _clear_startup_blocking_popup,
    _guard_patrol_frame,
)
from .inland.school import _run_confirmed_school_session
from .inland.stall_guard import PatrolStallGuard
from .inland.telemetry import (
    _inland_stop_code,
    _emit_inland_telemetry,
    _finish_inland_tracker,
    _build_inland_tracker_meta,
)
from .inland.calibration import (
    _yaw_calibration_path,
    _load_saved_yaw_px_per_deg,
    _save_yaw_px_per_deg,
)


def _resolve_inland_segmenter(
    req_model: str,
    *,
    inland_segmenter: InlandSegmenterAI | None,
    fish_detector_fn: FishDetectorFn | None,
    runtime: Runtime,
) -> tuple[InlandSegmenterAI | None, str, str]:
    """Resolve the active white-line segmenter, effective model tag, and backend name."""
    if inland_segmenter is not None:
        return (inland_segmenter, req_model, str(inland_segmenter.backend))
    if fish_detector_fn is not None:
        return (None, "cv", "cv")
    if req_model in ("v6", "v4"):
        seg = get_inland_segmenter(req_model)
        if seg is not None:
            return (seg, req_model, str(seg.backend))
        label = "4 类模型（v6）" if req_model == "v6" else "经典轻量白线模型（v4）"
        runtime.log(f"{label}不可用，已自动回退至默认 4 类多光照模型（v7）。")
        fallback = get_inland_segmenter()
        if fallback is not None:
            return (fallback, f"{req_model}_fallback_v7", str(fallback.backend))
        return (None, "cv", "cv")
    seg = get_inland_segmenter()
    if seg is not None:
        return (seg, "v7", str(seg.backend))
    return (None, "cv", "cv")


CAST_AIM_WATER_FACING_MAX_MOVES: int = 16
CAST_AIM_WATER_FACING_MAX_ELAPSED_S: float = 6.0
CAST_AIM_WATER_FACING_STABLE_PX_REL_TOL: float = 0.25
CAST_AIM_WATER_FACING_REACH_PX: float = 150.0
CAST_AIM_WATER_FACING_HALF_ANGLE_DEG: float = 60.0
CAST_AIM_WATER_FACING_KEY_DEADBAND_PX: float = 16.0


def _cast_aim_water_nearest_xy(water_mask: Frame | None) -> tuple[float, float] | None:
    """Return the visible water pixel nearest the player centre in 1280x720 coordinates."""
    if water_mask is None or water_mask.ndim < 2 or water_mask.size == 0:
        return None
    height, width = water_mask.shape[:2]
    if height < 8 or width < 8:
        return None
    ys, xs = np.nonzero(water_mask)
    if xs.size == 0:
        return None
    scale_x = 1280.0 / float(width)
    scale_y = 720.0 / float(height)
    dx = xs.astype(np.float64) * scale_x - float(PLAYER_TILE_CENTER_XY[0])
    dy = ys.astype(np.float64) * scale_y - float(PLAYER_TILE_CENTER_XY[1])
    nearest = int(np.argmin(dx * dx + dy * dy))
    return (
        float(xs[nearest]) * scale_x,
        float(ys[nearest]) * scale_y,
    )


def _cast_aim_water_faces_heading(
    water_mask: Frame | None,
    heading_xy: tuple[float, float],
) -> bool:
    """Return True when the nearest visible water is within reach inside the forward cone.

    WASD turns the character toward the walked direction but does not rotate the
    camera, so after strafing to a bank the pond stays on the left/right of the
    screen.  A screen-up-only probe (``detect_water_ahead``) therefore rejects a
    character correctly facing the bank; this probe follows the walked heading.
    Water beyond reach or outside ``CAST_AIM_WATER_FACING_HALF_ANGLE_DEG``
    (directly beside or behind the character) does not count as facing water.
    """
    nearest = _cast_aim_water_nearest_xy(water_mask)
    if nearest is None:
        return False
    vx = nearest[0] - float(PLAYER_TILE_CENTER_XY[0])
    vy = nearest[1] - float(PLAYER_TILE_CENTER_XY[1])
    distance = math.hypot(vx, vy)
    if distance < 1.0 or distance > CAST_AIM_WATER_FACING_REACH_PX:
        return False
    hx, hy = float(heading_xy[0]), float(heading_xy[1])
    h_norm = math.hypot(hx, hy)
    if h_norm < 1e-6:
        return False
    cosine = (vx * hx + vy * hy) / (distance * h_norm)
    return cosine >= math.cos(math.radians(CAST_AIM_WATER_FACING_HALF_ANGLE_DEG))


def _cast_aim_face_water_keys(water_mask: Frame | None) -> tuple[str, ...]:
    """Choose the WASD key(s) that turn the character toward the nearest visible water."""
    nearest = _cast_aim_water_nearest_xy(water_mask)
    if nearest is None:
        return ()
    dx = nearest[0] - float(PLAYER_TILE_CENTER_XY[0])
    dy = nearest[1] - float(PLAYER_TILE_CENTER_XY[1])
    keys: list[str] = []
    if dx <= -CAST_AIM_WATER_FACING_KEY_DEADBAND_PX:
        keys.append("left")
    elif dx >= CAST_AIM_WATER_FACING_KEY_DEADBAND_PX:
        keys.append("right")
    if dy <= -CAST_AIM_WATER_FACING_KEY_DEADBAND_PX:
        keys.append("forward")
    elif dy >= CAST_AIM_WATER_FACING_KEY_DEADBAND_PX:
        keys.append("backward")
    if not keys:
        # Water at the player's feet: still turn along the dominant axis so an
        # already-adjacent bank is not treated as unreachable.
        if abs(dx) >= abs(dy):
            if dx < 0.0:
                keys.append("left")
            elif dx > 0.0:
                keys.append("right")
        elif dy < 0.0:
            keys.append("forward")
        elif dy > 0.0:
            keys.append("backward")
    return tuple(keys)


def _ensure_inland_cast_aim_faces_water(
    runtime: Runtime,
    adapter: ForegroundInput,
    segment_water_only: Callable[[Frame], InlandSegResult | None],
) -> bool:
    """Use existing WASD turn helpers before calibration until the pond is steadily ahead.

    Existing valid calibration never reaches this check: the caller reuses the
    cache before scanning.  For a needed calibration, each pulse goes through
    the existing logical movement helper `_hold_keys_pulse` with WASD keys
    chosen toward the nearest visible water, and is bounded by both pulse count
    and elapsed time.  No mouse camera input, pathfinding, clicking or cast is
    involved.  WASD never rotates the camera, so the facing confirmation checks
    the nearest water within cast reach inside a forward cone of the walked
    heading rather than only the screen-up walking corridor of
    `detect_water_ahead`.  A missing segmentation result or water mask fails
    immediately: there is nothing trustworthy to confirm, and blind movement
    could walk away from the bank.  Returning ``False`` means the caller must
    skip the mapping scan and must not write a cache made from an unverified
    view.
    """
    started = task_time.monotonic()
    move_count = 0
    previous_water_px: int | None = None
    search_logged = False
    heading_xy: tuple[float, float] = (0.0, -1.0)
    while True:
        if runtime.stopped:
            return False
        frame = runtime.capture()
        if frame is None:
            runtime.log(
                "标定前用 WASD 面向水面无法获取游戏画面，已取消本次标定扫描。",
                detail=True,
            )
            return False
        if runtime.stopped:
            return False
        segmented = segment_water_only(frame)
        if runtime.stopped:
            return False
        if segmented is None:
            # No segmentation result: no view can be confirmed.  Fail fast
            # instead of falling into a blind backward search that walks the
            # character away from the bank.
            runtime.log(
                "标定前用 WASD 面向水面无法获取水域分割结果（分割器不可用），"
                "已跳过本次标定扫描，不会在错误朝向下开始标定。",
                detail=True,
            )
            return False
        water_mask = segmented.water_mask
        if water_mask is None or water_mask.ndim < 2 or water_mask.size == 0:
            runtime.log(
                "标定前用 WASD 面向水面未获得有效水面掩膜，"
                "已跳过本次标定扫描，不会在错误朝向下开始标定。",
                detail=True,
            )
            return False
        water_px = int(np.count_nonzero(water_mask))
        facing = (
            water_px >= WATER_EDGE_MIN_WATER_PX
            and _cast_aim_water_faces_heading(water_mask, heading_xy)
        )
        elapsed_s = max(0.0, task_time.monotonic() - started)

        if facing:
            if previous_water_px is not None:
                px_base = max(1, previous_water_px, water_px)
                if (
                    abs(water_px - previous_water_px) / px_base
                    <= CAST_AIM_WATER_FACING_STABLE_PX_REL_TOL
                ):
                    if move_count > 0:
                        runtime.log(
                            f"标定前已用 WASD 面向水面：共移动 {move_count} 次，"
                            f"连续两帧确认正对稳定水面（水面像素 {water_px}）。",
                            detail=True,
                        )
                    else:
                        runtime.log(
                            "标定前已确认正对稳定水面，无需 WASD 移动"
                            f"（水面像素 {water_px}）。",
                            detail=True,
                        )
                    return True
            if (
                previous_water_px is not None
                and (
                    move_count >= CAST_AIM_WATER_FACING_MAX_MOVES
                    or elapsed_s >= CAST_AIM_WATER_FACING_MAX_ELAPSED_S
                )
            ):
                break
            previous_water_px = water_px
            runtime.sleep(SHORE_APPROACH_SETTLE_S)
            continue

        previous_water_px = None
        if (
            move_count >= CAST_AIM_WATER_FACING_MAX_MOVES
            or elapsed_s >= CAST_AIM_WATER_FACING_MAX_ELAPSED_S
        ):
            break

        keys = _cast_aim_face_water_keys(water_mask)
        if not keys:
            # No visible water can pick a turn direction.  Never fall back to a
            # blind backward pulse; skip the calibration scan instead.
            runtime.log(
                "标定前用 WASD 面向水面：当前画面未识别到可用于靠近的水面，"
                "已跳过本次标定扫描，不会在错误朝向下开始标定。",
                detail=True,
            )
            return False
        if not search_logged:
            runtime.log(
                "标定前先用 WASD 面向水面：当前画面未确认正对稳定水面，"
                f"开始短按移动键（每次 {SHORE_FACE_TURN_PULSE_S:.2f} 秒，"
                f"最多 {CAST_AIM_WATER_FACING_MAX_MOVES} 次、"
                f"{CAST_AIM_WATER_FACING_MAX_ELAPSED_S:.0f} 秒）。",
                detail=True,
            )
            search_logged = True
        runtime.log(
            f"标定前沿水面移动第 {move_count + 1} 次：{' + '.join(keys)}。",
            detail=True,
        )
        _show_approach(keys, SHORE_FACE_TURN_PULSE_S)
        try:
            _hold_keys_pulse(adapter, keys, SHORE_FACE_TURN_PULSE_S)
        except TaskStopped:
            raise
        except Exception as exc:  # noqa: BLE001 - movement errors must abort the prep
            runtime.log(
                "标定前用 WASD 面向水面移动失败，已取消本次标定扫描："
                f"{type(exc).__name__}: {exc}",
                detail=True,
            )
            return False
        move_count += 1
        direction = _shore_move_dir_unit(keys)
        if direction != (0.0, 0.0):
            heading_xy = direction
        if runtime.stopped:
            return False
        runtime.sleep(SHORE_APPROACH_SETTLE_S)

    runtime.log(
        f"标定前用 WASD 面向水面未成功：已移动 {move_count} 次、"
        f"用时 {max(0.0, task_time.monotonic() - started):.1f} 秒，仍未找到稳定水面；"
        "不会在错误朝向下开始标定扫描，请调整站位让鱼塘进入视野后重试。",
        detail=True,
    )
    return False


def _format_inland_seg_label(active_line_model: str, seg: InlandSegmenterAI | None) -> str:
    if seg is None:
        return "纯白线视觉"
    if active_line_model == "v4":
        return f"AI 语义分割 v4 320×192 经典混合({seg.backend})"
    if active_line_model == "v6":
        return f"AI 语义分割 v6 480×288({seg.backend})"
    return f"AI 语义分割 v7 多光照 480×288({seg.backend})"


def _setup_knock_gate(
    runtime: Runtime, knock_silence_seconds: float
) -> tuple[KnockGate | None, KnockMonitor | None]:
    """Create and start the hook-knock audio gate for this task run.

    Falls back to vision-only fishing (with a log line) when the shared audio
    capture cannot be opened.  ``TaskStopped`` is re-raised so a stop request
    during startup is never swallowed.
    """
    monitor: KnockMonitor | None = None
    try:
        process_id: int | None = None
        try:
            info = runtime.controller.info
        except Exception:
            info = None
        if isinstance(info, dict) and is_win32_controller_info(info):
            from maapetit.agent.game_audio import window_process_id

            hwnd = info.get("hwnd")
            if type(hwnd) is int:
                process_id = window_process_id(hwnd)
        monitor = KnockMonitor(process_id)
        monitor.start(stopped=lambda: runtime.stopped)
        if not monitor.running:
            reason = monitor.failure_reason or "音频采集未能启动"
            runtime.log(f"碰钩声检测不可用（{reason}），本局回退为纯视觉钓鱼。", detail=True)
            monitor.stop()
            return None, None
        gate = KnockGate(monitor, silence_seconds=knock_silence_seconds)
        source = monitor.source
        where = "游戏进程音频" if source == "process" else "系统回环音频"
        runtime.log(
            f"碰钩声检测已启用（{where}，落水后连续 "
            f"{knock_silence_seconds:.0f} 秒未听到碰钩声则收竿重抛）。",
            detail=True,
        )
        if source == "system":
            runtime.log(
                "未能只采集游戏音频，已回退为系统回环；游戏外的音乐/语音可能干扰碰钩识别。",
                detail=True,
            )
        return gate, monitor
    except TaskStopped:
        if monitor is not None:
            monitor.stop()
        raise
    except (OSError, ValueError, RuntimeError) as exc:
        runtime.log(f"碰钩声检测初始化失败，本局回退为纯视觉钓鱼：{exc}")
        if monitor is not None:
            monitor.stop()
        return None, None


def _inland_session_ending(
    *,
    runtime_stopped: bool,
    bank_failed: bool,
    telemetry_stop_reason: str,
    stop_reason: str,
    exception: BaseException | None,
) -> tuple[str, str, str]:
    """Classify a session ending from the finally block, including a live exception.

    A TaskStopped unwinding through the finally block is a user stop; any other
    exception means the session is being aborted and must not be reported as a
    normal completion. Returns ``(summary_label, audit_ending, stop_reason)``.
    """
    if exception is not None and not isinstance(exception, TaskStopped):
        reason = stop_reason or f"程序异常：{type(exception).__name__}: {exception}"
        return "因程序异常中断", "exception", reason
    if exception is not None or runtime_stopped:
        return "已停止", "stopped", stop_reason or telemetry_stop_reason or "stopped"
    ending = "已停止" if bank_failed else "已完成"
    if telemetry_stop_reason and telemetry_stop_reason not in (
        "completed", "max_steps_reached", "route_end", "user_goal",
    ):
        code = "failed"
    else:
        code = "completed"
    return ending, code, stop_reason or telemetry_stop_reason or code


def run_inland_lake_fishing(
    runtime: Runtime,
    adapter: ForegroundInput,
    params: dict[str, Any],
    *,
    context: Any = None,
    fishing_vision: FishingVision | None = None,
    coastal_vision: CoastalVision | None = None,
    food_vision: FoodVision | None = None,
    dialogue_detector: DialogueDetector | None = None,
    network_guard: NetworkReconnectGuard | None = None,
    observe_route: Callable[[Frame], LineRouteView] = observe_line_route,
    plan_line_fn: PlanLineFn = plan_white_line_contour_2d,
    fish_detector_fn: FishDetectorFn | None = None,
    inland_segmenter: InlandSegmenterAI | None = None,
    stats_tracker: FishingSessionTracker | None = None,
    maa_task_id: int | None = None,
) -> InlandLakeFishingResult:
    """Patrol a painted line or the inner bank of a segmented pond."""
    del observe_route  # retained in signature for backwards compatibility
    f_vision = (
        FishingVision(
            fullscreen=runtime.display_profile == DisplayProfile.FULLSCREEN,
            horizontal_scale_fn=lambda: runtime.capture_horizontal_scale,
        )
        if fishing_vision is None
        else fishing_vision
    )
    c_vision = CoastalVision() if coastal_vision is None else coastal_vision
    fd_vision = (
        FoodVision(horizontal_scale_fn=lambda: runtime.capture_horizontal_scale)
        if food_vision is None else food_vision
    )
    detector = (
        DialogueDetector(
            vertical_scale_fn=lambda: runtime.capture_vertical_scale,
            horizontal_scale_fn=lambda: runtime.capture_horizontal_scale,
        )
        if dialogue_detector is None
        else dialogue_detector
    )
    net_guard = (
        NetworkReconnectGuard.from_context(context, params=params)
        if network_guard is None and context is not None
        else (NetworkReconnectGuard() if network_guard is None else network_guard)
    )
    stop_policy = parse_fishing_stop_policy(params, mode="inland_lake")
    if stop_policy.is_invalid_custom:
        runtime.log("已启用自定义停止条件，但未设置有效的钓获条数或最长执行时长，鱼塘自动钓鱼安全停止。")
        return InlandLakeFishingResult(False, 0, 0, 0, 0, "invalid_custom_stop")
    if not f_vision.bite_ready:
        runtime.log("缺少咬钩图标模板 resource/image/fishing/bite_icon.png，无法启动鱼塘自动钓鱼。")
        return InlandLakeFishingResult(False, 0, 0, 0, 0, "missing_bite_template")
    if not c_vision.reticle_ready:
        runtime.log("缺少抛竿落点指示器模板，无法启动鱼塘自动钓鱼。")
        return InlandLakeFishingResult(False, 0, 0, 0, 0, "missing_reticle_template")

    req_line_model = normalize_inland_line_model(params.get("line_model"))
    inland_seg, active_line_model, seg_backend = _resolve_inland_segmenter(
        req_line_model,
        inland_segmenter=inland_segmenter,
        fish_detector_fn=fish_detector_fn,
        runtime=runtime,
    )
    use_default_plan = plan_line_fn is plan_white_line_contour_2d
    route_end_mode = _normalize_route_end_mode(params.get("route_end_mode", "turnaround"))
    patrol_strategy = _normalize_patrol_strategy(params.get("patrol_strategy"))
    bank = None
    if use_default_plan and patrol_strategy == "inner_bank":
        if route_end_mode == "stop":
            runtime.log("已选择到达白线终点停止，本次沿白线巡逻。")
            patrol_strategy = "white_line"
        elif inland_seg is None:
            runtime.log("内岸巡逻需要鱼塘水面识别模型，请检查模型文件或改用白线路线。")
            return InlandLakeFishingResult(False, 0, 0, 0, 0, "missing_water_model")
        else:
            bank = InnerBankRoute()
    fuse_cv_white_line = active_line_model == "v4"
    water_edge_patrol = use_default_plan and patrol_strategy == "water_edge"
    water_dir_state: dict[str, Any] = {
        "side": 0,
        "armed": False,
        "last_uturn_log_at": -999.0,
    }
    water_plan_state: dict[str, Any] = {
        "miss_streak": 0,
        "in_fallback": False,
        "fallback_logged_at": -999.0,
        "plan_ticks": 0,
        "fallback_ticks": 0,
    }

    def _segment_frame(img: Frame) -> InlandSegResult | None:
        if bank is not None:
            return _segment_water_only(img)
        if inland_seg is None:
            return None
        with timed("seg"):
            return inland_seg.segment(img)

    def _segment_water_only(img: Frame) -> InlandSegResult | None:
        if inland_seg is None:
            return None
        with timed("seg"):
            return inland_seg.segment(img, refine_white_line_cv=False)

    patrol_ref: list[_ContinuousLinePatrol] = []

    def _plan_white_line(img: Frame, seg_res: InlandSegResult | None = None) -> LineContour2DPlan:
        sr = _segment_frame(img) if seg_res is None else seg_res
        if bank is not None:
            return bank.plan(sr.water_mask if sr is not None else None)
        wl_m = sr.white_line_mask if (sr is not None and sr.white_line_px >= 600) else None
        pref = patrol_ref[0].preferred_side_sign if patrol_ref else 0
        plan = plan_white_line_contour_2d(
            img,
            seg_white_line_mask=wl_m,
            preferred_side_sign=pref,
            fuse_cv_white_line=fuse_cv_white_line,
        )
        if plan.found and sr is not None and sr.water_mask is not None:
            player = (float(PLAYER_TILE_CENTER_XY[0]), float(PLAYER_TILE_CENTER_XY[1]))
            heading = (plan.preview_xy[0] - player[0], plan.preview_xy[1] - player[1])
            side = detect_water_side(sr.water_mask, player, heading, standoff_px=WATER_EDGE_STANDOFF_PX)
            ahead = detect_water_ahead(sr.water_mask, player)
            if side or ahead:
                plan = replace(plan, water_side=side, water_ahead=ahead)
        return plan

    def _plan_water_edge(img: Frame, seg_res: InlandSegResult | None = None) -> LineContour2DPlan | None:
        sr = _segment_frame(img) if seg_res is None else seg_res
        if sr is None or sr.water_px < WATER_EDGE_MIN_WATER_PX or sr.water_mask is None:
            return None
        pref = patrol_ref[0].preferred_side_sign if patrol_ref else 0
        locked_side = int(water_dir_state["side"]) if water_dir_state["armed"] else 0
        wp = plan_water_edge_contour_2d(
            img,
            sr.water_mask,
            standoff_px=WATER_EDGE_STANDOFF_PX,
            band_half_px=WATER_EDGE_BAND_HALF_PX,
            lookahead_px=WATER_EDGE_LOOKAHEAD_PX,
            preview_px=WATER_EDGE_PREVIEW_PX,
            preferred_side_sign=pref,
            locked_water_side=locked_side,
        )
        if wp is None or not wp.found:
            return wp
        if water_dir_state["armed"] and locked_side == 0:
            # Startup could not tell the water side; lock it from the first stable plan.
            probe_h = (
                wp.preview_xy[0] - float(PLAYER_TILE_CENTER_XY[0]),
                wp.preview_xy[1] - float(PLAYER_TILE_CENTER_XY[1]),
            )
            side = detect_water_side(
                sr.water_mask,
                (float(PLAYER_TILE_CENTER_XY[0]), float(PLAYER_TILE_CENTER_XY[1])),
                probe_h,
                standoff_px=WATER_EDGE_STANDOFF_PX,
            )
            if side != 0:
                water_dir_state["side"] = side
                runtime.log(
                    f"【水岸方向】河岸在人物{'左侧 → 顺时针（CW）' if side < 0 else '右侧 → 逆时针（CCW）'}巡岸，"
                    "方向已锁定（不随意反向；仅在朝向相反时原地掉头）。",
                    detail=True,
                )
        if locked_side != 0 and wp.found and abs(wp.bearing_deg) >= 170.0:
            now_mono = task_time.monotonic()
            if now_mono - float(water_dir_state["last_uturn_log_at"]) >= 1.5:
                water_dir_state["last_uturn_log_at"] = now_mono
                runtime.log(
                    "【水岸方向】当前朝向与锁定巡岸方向相反（水域在另一侧），"
                    f"停步原地掉头{'向右' if wp.bearing_deg > 0 else '向左'}回到锁定方向。",
                    detail=True,
                )
        return wp

    def _plan_frame(img: Frame, seg_res: InlandSegResult | None = None) -> LineContour2DPlan:
        if not use_default_plan:
            return plan_line_fn(img)
        if not water_edge_patrol:
            return _plan_white_line(img, seg_res)
        water_plan_state["plan_ticks"] = int(water_plan_state["plan_ticks"]) + 1
        wp = _plan_water_edge(img, seg_res)
        if wp is not None and wp.found:
            if water_plan_state["in_fallback"]:
                runtime.log("【水岸巡逻】水域岸线重新锁定，已从白线回退切回水岸寻路。", detail=True)
            water_plan_state["in_fallback"] = False
            water_plan_state["miss_streak"] = 0
            if patrol_ref:
                patrol_ref[0].using_white_fallback = False
            return wp
        miss_streak = int(water_plan_state["miss_streak"]) + 1
        water_plan_state["miss_streak"] = miss_streak
        now_mono = task_time.monotonic()
        if miss_streak < 3:
            # Transient segmentation flicker (1-2 ticks): hold position and retry water-edge next
            # tick instead of trusting a white-line plan that snow may have turned into noise.
            if patrol_ref:
                patrol_ref[0].using_white_fallback = False
            return LineContour2DPlan(found=False, at_dead_end=False)
        water_plan_state["fallback_ticks"] = int(water_plan_state["fallback_ticks"]) + 1
        plan = _plan_white_line(img, seg_res)
        if (not water_plan_state["in_fallback"]) or (
            now_mono - float(water_plan_state["fallback_logged_at"])
        ) >= 20.0:
            water_plan_state["fallback_logged_at"] = now_mono
            runtime.log(
                f"【水岸巡逻】水域岸线连续 {miss_streak} 次未锁定（水域不足或岸线带缺失），"
                f"回退白线寻路（回退结果：{'找到白线' if plan.found else '未找到'}）。",
                detail=True,
            )
        water_plan_state["in_fallback"] = True
        if patrol_ref:
            patrol_ref[0].using_white_fallback = True
        return plan

    detect_fish: FishDetectorFn
    if fish_detector_fn is not None:
        detect_fish = fish_detector_fn
    else:
        if get_fish_detector() is None:
            runtime.log("缺少鱼影识别 ONNX 模型 resource/model/fish/fish_det.onnx，无法启动鱼塘自动钓鱼。")
            return InlandLakeFishingResult(False, 0, 0, 0, 0, "missing_fish_model")

        direct_pond = resolve_inland_cast_strategy(params.get("cast_strategy")).key == "predictive_flick"

        def _detect_fish_default(img: Frame) -> list[FishShadow]:
            return detect_inland_fish_shadows(
                img,
                use_inland_seg=(inland_seg is not None),
                inland_segmenter=inland_seg,
                include_lead_water=direct_pond,
            )

        detect_fish = _detect_fish_default

    def _detect_fish_with_water(
        img: Frame,
        water_mask: Frame | None = None,
        *,
        for_escape: bool = False,
        conf_fish: float | None = None,
        allow_seg: bool = True,
    ) -> list[FishShadow]:
        if fish_detector_fn is not None:
            return detect_fish(img)
        eff_conf = (
            conf_fish
            if conf_fish is not None
            else (INLAND_AI_ESCAPE_CONF_FISH if for_escape else INLAND_AI_CONF_FISH)
        )
        return detect_inland_fish_shadows(
            img,
            conf_fish=eff_conf,
            mask_route_line=not for_escape,
            water_mask=water_mask,
            use_inland_seg=(allow_seg and water_mask is None and inland_seg is not None),
            inland_segmenter=inland_seg,
        )

    detect_weak_fish: Callable[[Frame, Frame], list[FishShadow]] | None = (
        (
            lambda img, wm: _detect_fish_with_water(
                img,
                water_mask=wm,
                for_escape=True,
                conf_fish=ESCAPE_WEAK_RECHECK_CONF_FISH,
            )
        )
        if fish_detector_fn is None
        else None
    )

    sunrise_h, sunset_h, sun_ok = parse_sun_hours(params.get("sunrise"), params.get("sunset"))
    if not sun_ok:
        runtime.log(
            f"游戏日照设置无效（日出 {params.get('sunrise')!s}，日落 {params.get('sunset')!s}），"
            "按游戏默认日出 07:00、日落 16:00 识别。"
        )

    patrol = _ContinuousLinePatrol(
        plan_fn=_plan_frame,
        camera_move_fn=lambda *a, **kw: relative_camera(*a, **kw),
        sunrise_h=sunrise_h,
        sunset_h=sunset_h,
        dead_end_confirm_ticks=2 if active_line_model == "v4" else DEAD_END_CONFIRM_TICKS,
    )
    patrol.water_edge_mode = water_edge_patrol
    patrol.legacy_white_line = (not water_edge_patrol) and bank is None and patrol_strategy == "white_line_legacy"
    patrol.inner_bank = bank
    if fish_detector_fn is None:
        saved_ppd = _load_saved_yaw_px_per_deg()
        if saved_ppd is not None:
            patrol._cam_px_per_deg_samples = [saved_ppd] * CAM_CALIBRATION_MIN_SAMPLES
    patrol_ref.append(patrol)
    try:
        return _run_inland_session(
            runtime, adapter, params, patrol,
            f_vision=f_vision, c_vision=c_vision, fd_vision=fd_vision, detector=detector, net_guard=net_guard,
            stop_policy=stop_policy, stats_tracker=stats_tracker, maa_task_id=maa_task_id,
            route_end_mode=route_end_mode,
            active_line_model=active_line_model, seg_backend=seg_backend,
            seg_label=_format_inland_seg_label(active_line_model, inland_seg),
            segment_frame=_segment_frame, segment_water_only=_segment_water_only, plan_frame=_plan_frame,
            use_pond_aim_scan=fish_detector_fn is None and inland_seg is not None,
            patrol_strategy=patrol_strategy, water_edge_patrol=water_edge_patrol,
            water_dir_state=water_dir_state, water_plan_state=water_plan_state,
            detect_fish=detect_fish, detect_patrol_fish=lambda img, wm: _detect_fish_with_water(img, wm, allow_seg=False),
            detect_escape_fish=lambda img, wm: _detect_fish_with_water(img, wm, for_escape=True, allow_seg=False),
            detect_weak_fish=detect_weak_fish,
        )
    finally:
        if fish_detector_fn is None and patrol.cam_px_per_deg is not None:
            _save_yaw_px_per_deg(patrol.cam_px_per_deg)


def _format_inland_startup_log(
    stop_policy: FishingStopPolicy,
    *,
    cast_strategy_label: str,
    target_quality: str,
    route_end_mode: str,
    enable_sprint: bool,
    footprints_vision: CollectionAssistVision | None,
    footprints_state: HudFootprintsClaimState,
    seg_label: str,
    light_desc: str,
    patrol_strategy: str = "white_line",
    inner_bank: InnerBankRoute | None = None,
) -> str:
    end_mode_zh = "终点自动掉头往返" if route_end_mode == "turnaround" else "到达白线终点停止"
    if inner_bank is not None:
        end_mode_zh = "顺时针沿内岸巡逻" if inner_bank.inward > 0 else "逆时针沿内岸巡逻"
    quality_zh = {
        "all": "全部鱼影",
        "gold_priority": "优先金边",
        "gold_only": "仅钓金边",
    }.get(target_quality, target_quality)
    sprint_zh = "直道自动奔跑" if enable_sprint else "全程步行"
    if footprints_vision is not None and footprints_vision.ready:
        if footprints_state.is_scheduled_mode:
            fp_zh = f"，每日 {footprints_state.normalized_scheduled_time} 定时领足迹"
        elif footprints_state.is_periodic_mode:
            fp_zh = f"，{footprints_state.periodic_interval_label_zh}周期领足迹"
        else:
            fp_zh = "，自动领足迹"
    else:
        fp_zh = ""
    if inner_bank is not None:
        route_zh = "分段环塘内岸巡逻"
        strategy_zh = "分段环塘内岸"
    elif patrol_strategy == "water_edge":
        route_zh = (
            f"2D 贴岸水岸线寻路（水域岸线向陆侧偏移 {WATER_EDGE_STANDOFF_PX:.0f}px、"
            f"带宽 ±{WATER_EDGE_BAND_HALF_PX:.0f}px、白线寻路回退保底）"
        )
        strategy_zh = "水岸寻路（白线保底）"
    elif patrol_strategy == "white_line_legacy":
        route_zh = "2D 经典沿线追踪（旧版）"
        strategy_zh = "白线寻路（旧版）"
    else:
        route_zh = "2D 连续沿线追踪"
        strategy_zh = "白线寻路"
    return (
        f"鱼塘自动钓鱼已启动（{stop_policy.startup_target_note()}，寻路策略：{strategy_zh}，"
        f"抛竿策略：{cast_strategy_label}，"
        f"{quality_zh}，{end_mode_zh}，{sprint_zh}{fp_zh}；"
        f"{route_zh} + {seg_label}，{light_desc}）。"
    )


def _update_inland_patrol_hud(
    plan: LineContour2DPlan,
    patrol: _ContinuousLinePatrol,
    counters: _SessionCounters,
) -> None:
    lane = plan.video_lane
    if not lane and plan.seed_xy != (0, 0):
        lane = tuple(p for p in (plan.seed_xy, plan.target_xy, plan.preview_xy, plan.far_preview_xy) if p != (0, 0))
    video_annotations.publish_route(
        PLAYER_TILE_CENTER_XY, plan.target_xy, plan.preview_xy, found=plan.found, lane=lane,
    )
    if not debug_hud.is_active():
        return
    geom_tag = ""
    if plan.staircase_like and plan.line_heading_deg is not None:
        geom_tag = f" stair={plan.line_heading_deg:+.1f}° lat={plan.signed_lateral_px:+.0f}px"
    elif plan.line_heading_deg is not None:
        geom_tag = f" head={plan.line_heading_deg:+.1f}° lat={plan.signed_lateral_px:+.0f}px"
    debug_hud.update_fishing(
        mode="inland_lake",
        phase="patrolling",
        phase_label="鱼塘内岸巡逻" if patrol.inner_bank is not None else "鱼塘 2D 沿线巡逻",
        detail=(
            f"bearing={plan.bearing_deg:+.1f}° preview={plan.preview_bearing_deg:+.1f}°{geom_tag} "
            f"reach={int(plan.reach_px)}px {'RUN' if patrol.currently_sprinting else 'WALK'}"
        ),
        cast_no=counters.casts,
        catches=counters.catches,
    )


def _ensure_inland_rod_ready(
    runtime: Runtime,
    adapter: ForegroundInput,
    f_vision: FishingVision,
    counters: _SessionCounters,
) -> InlandLakeFishingResult | None:
    if ensure_fishing_rod_equipped(runtime, adapter, f_vision):
        return None
    if not runtime.stopped and _clear_startup_blocking_popup(
        runtime, f_vision, allow_blurred_rod_hint=False
    ):
        if runtime.stopped:
            counters.stop_reason = "手动停止"
            counters.telemetry_stop_reason = "stopped"
            return InlandLakeFishingResult(False, 0, 0, 0, 0, "stopped")
        if ensure_fishing_rod_equipped(runtime, adapter, f_vision):
            return None
    counters.telemetry_stop_reason = "rod_equip_failed"
    return InlandLakeFishingResult(False, 0, 0, 0, 0, "rod_equip_failed")


def _init_water_edge_direction(
    runtime: Runtime,
    start_frame: Frame | None,
    segment_frame: Callable[[Frame], InlandSegResult | None],
    water_dir: dict[str, Any],
) -> None:
    water_dir["armed"] = True
    start_seg = segment_frame(start_frame) if start_frame is not None else None
    start_wm = (
        start_seg.water_mask
        if (start_seg is not None and start_seg.water_px >= WATER_EDGE_MIN_WATER_PX)
        else None
    )
    start_side = (
        detect_water_side(
            start_wm,
            (float(PLAYER_TILE_CENTER_XY[0]), float(PLAYER_TILE_CENTER_XY[1])),
            (0.0, -1.0),
            standoff_px=WATER_EDGE_STANDOFF_PX,
        )
        if start_wm is not None
        else 0
    )
    water_dir["side"] = start_side
    if start_side != 0:
        runtime.log(
            f"【水岸方向】启动时河岸在人物{'左侧 → 顺时针（CW）' if start_side < 0 else '右侧 → 逆时针（CCW）'}，"
            "巡岸方向已锁定（不随意反向；仅在朝向相反时原地掉头）。"
        )
    else:
        runtime.log("【水岸方向】启动时水域左右侧别暂不明确，将在首次稳定锁定岸线后确定巡岸方向。", detail=True)


def _track_pond_scans(
    tracker: CoastalAdaptiveTracker,
    detect: FishDetectorFn,
    patrol: Callable[[Frame, Frame | None], list[FishShadow]],
) -> tuple[FishDetectorFn, Callable[[Frame, Frame | None], list[FishShadow]]]:
    """Use the existing patrol, confirmation and shoreline scans without extra captures."""
    history = tracker.start_pond_patrol()

    def scan(frame: Frame) -> list[FishShadow]:
        if tracker.has_active_trial:
            return detect(frame)
        now = task_time.monotonic()
        fishes = detect(frame)
        history.observe(frame, fishes, now)
        return fishes

    def scan_water(frame: Frame, water: Frame | None) -> list[FishShadow]:
        now = task_time.monotonic()
        fishes = patrol(frame, water)
        history.observe(frame, fishes, now)
        return fishes

    return scan, scan_water


def _run_inland_session(
    runtime: Runtime,
    adapter: ForegroundInput,
    params: dict[str, Any],
    patrol: _ContinuousLinePatrol,
    *,
    f_vision: FishingVision,
    c_vision: CoastalVision,
    fd_vision: FoodVision,
    detector: DialogueDetector,
    net_guard: NetworkReconnectGuard,
    stop_policy: FishingStopPolicy,
    stats_tracker: FishingSessionTracker | None,
    maa_task_id: int | None,
    route_end_mode: RouteEndMode,
    active_line_model: str,
    seg_backend: str,
    seg_label: str,
    segment_frame: Callable[[Frame], InlandSegResult | None],
    segment_water_only: Callable[[Frame], InlandSegResult | None],
    plan_frame: Callable[[Frame, InlandSegResult | None], LineContour2DPlan],
    patrol_strategy: str = "white_line",
    water_edge_patrol: bool = False,
    water_dir_state: dict[str, Any] | None = None,
    water_plan_state: Mapping[str, object] | None = None,
    detect_fish: FishDetectorFn,
    detect_patrol_fish: Callable[[Frame, Frame | None], list[FishShadow]],
    detect_escape_fish: Callable[[Frame, Frame | None], list[FishShadow]],
    detect_weak_fish: Callable[[Frame, Frame], list[FishShadow]] | None,
    use_pond_aim_scan: bool = False,
) -> InlandLakeFishingResult:
    """Run the patrol and fishing lifecycle with the selected vision backends."""
    water_dir = water_dir_state if water_dir_state is not None else {"side": 0, "armed": False, "last_uturn_log_at": -999.0}
    adaptive_tracker = CoastalAdaptiveTracker()
    reel_timeout = max(15.0, min(60.0, float(params.get("reel_timeout", 45.0))))
    # Hook-knock silence window: users may tune it (4-20 s) for slow fish schools.
    try:
        knock_silence_seconds = max(
            4.0, min(20.0, float(params.get("knock_silence_seconds", KNOCK_SILENCE_SECONDS)))
        )
    except (TypeError, ValueError):
        knock_silence_seconds = KNOCK_SILENCE_SECONDS
    auto_eat = bool(params.get("auto_eat", True))
    record_harvest = bool(params.get("record_harvest", True))
    screenshot_dir: Path | None = None
    mask_screenshot_uid = params.get("radiant_screenshot_mask_uid") is not False
    if params.get("auto_radiant_screenshot") is True:
        try:
            screenshot_dir = radiant_screenshot_dir(params.get("radiant_screenshot_dir"))
        except (ValueError, RuntimeError) as exc:
            runtime.log(f"焕彩截图目录无效，本次不保存截图：{exc}")
    align_camera = bool(params.get("align_camera", True))
    enable_sprint = bool(params.get("enable_sprint", True))
    bank = patrol.inner_bank
    effective_patrol_strategy = (
        "inner_bank"
        if bank is not None
        else (
            "water_edge"
            if water_edge_patrol
            else ("white_line_legacy" if patrol.legacy_white_line else "white_line")
        )
    )
    route_label = "内岸" if bank is not None else "白线"
    approach_shore = bank is None and bool(params.get("approach_shore", True))
    target_quality = normalize_fish_target_quality(params.get("target_quality", "all"))
    cast_strategy = resolve_inland_cast_strategy(params.get("cast_strategy"))
    bite_timeout = _inland_bite_timeout_s(params, cast_strategy.key)
    if cast_strategy.key == "predictive_flick":
        detect_fish, detect_patrol_fish = _track_pond_scans(adaptive_tracker, detect_fish, detect_patrol_fish)
    motion_lead = cast_strategy.key == "adaptive_flick" and params.get("motion_lead") is True
    independent_tracker = (
        CoastalAdaptiveTracker() if cast_strategy.aim_engine == "independent" else None
    )
    adaptive_predict = bool(params.get("cast_aim_adaptive_predict", False))
    knock_sound_requested = bool(params.get("knock_sound_gate", False))
    cast_aim_status: dict[str, object] = {}
    max_grid_steps = max(0, int(params.get("max_grid_steps", 0)))
    footprints_vision = CollectionAssistVision() if bool(params.get("auto_claim_footprints", False)) else None
    footprints_state = HudFootprintsClaimState.from_params(params)
    if footprints_vision is not None:
        warn_if_invalid_scheduled_footprints_time(runtime, footprints_state)
    fast_bite_enabled = params.get("fast_bite") is True
    counters = _SessionCounters(bite_stats=BiteSessionStats(fast=fast_bite_enabled))
    audit = _FishAudit(
        runtime,
        strategy=cast_strategy.key,
        target_quality=target_quality,
        route=route_label,
        patrol_mode=effective_patrol_strategy,
        water_edge=water_edge_patrol,
        approach_shore=approach_shore,
        motion_lead=motion_lead,
    )
    harvest_counts: Counter[str] = Counter()
    skip_zones: list[SkipZone] = []
    skip_fish_until: float = 0.0
    tracker = (
        FishingSessionTracker(
            "inland_lake",
            record_harvest=record_harvest,
            meta=_build_inland_tracker_meta(
                target_quality=target_quality,
                cast_strategy_key=cast_strategy.key,
                route_end_mode=route_end_mode,
                patrol_strategy=effective_patrol_strategy,
                active_line_model=active_line_model,
                patrol_profile="inner_bank" if bank is not None else "line_contour_2d",
                maa_task_id=maa_task_id,
                knock_sound_gate=knock_sound_requested,
                motion_lead=motion_lead,
                adaptive_predict=adaptive_predict,
            ),
            clock=active_clock(),
        )
        if stats_tracker is None
        else stats_tracker
    )
    stop_ctrl = FishingStopController(stop_policy)
    sampler = CoastalSampleCollector(mode="inland_lake", controller=runtime.controller)

    def _summary(ending: str) -> str:
        ending = fishing_summary_ending(ending, counters.stop_reason)
        reason_tag = "" if ending == "已停止" else format_stop_reason_tag(counters.stop_reason)
        eat_note = f"，自动进食 {counters.eats} 次" if counters.eats > 0 else ""
        fp_note = f"，顺手领足迹 {footprints_state.total_claimed} 项" if footprints_state.total_claimed > 0 else ""
        harvest_summary = format_harvest_summary(
            harvest_counts, counters.catches, fish_rarity=tracker.fish_rarity
        )
        harvest_note = f"；渔获统计：{harvest_summary}" if harvest_summary else ""
        return (
            f"鱼塘自动钓鱼{ending}{reason_tag}：沿{route_label}走 {patrol.grid_steps} 步，"
            f"共抛竿 {counters.casts} 次，完成收竿 {counters.catches} 条{eat_note}{fp_note}{harvest_note}。"
        )

    def _footprints_account_key() -> str | None:
        acct: object = getattr(tracker, "account_key", None)
        if isinstance(acct, str) and acct and acct != "default":
            return acct
        return None

    popup_state = _PatrolPopupState()
    retried_line_loss = False
    budget: TimeBudget | None = None
    knock_gate: KnockGate | None = None
    knock_monitor: KnockMonitor | None = None

    try:
        budget = start_budget()
        if knock_sound_requested:
            knock_gate, knock_monitor = _setup_knock_gate(runtime, knock_silence_seconds)
        rod_err = _ensure_inland_rod_ready(runtime, adapter, f_vision, counters)
        if rod_err is not None:
            audit.emit(
                "session_start",
                ok=False,
                stage="rod_ready",
                reason="rod_equip_failed",
                ret=str(getattr(rod_err, "reason", "") or ""),
            )
            return rod_err

        if footprints_vision is not None and not runtime.stopped:
            init_cap = runtime.capture()
            if init_cap is not None:
                tracker.try_detect_account(runtime, frame=init_cap)
                maybe_claim_hud_footprints(
                    runtime,
                    init_cap,
                    footprints_vision,
                    footprints_state,
                    adapter=adapter,
                    now_fn=task_time.monotonic,
                    account_key=_footprints_account_key(),
                )

        if not runtime.stopped:
            _clear_startup_blocking_popup(runtime, f_vision, allow_blurred_rod_hint=True)
        if runtime.stopped:
            counters.stop_reason = "手动停止"
            counters.telemetry_stop_reason = "stopped"
            audit.emit(
                "session_start",
                ok=False,
                stage="prepare",
                reason="stopped_before_start",
                strategy=cast_strategy.key,
                route=route_label,
                patrol_mode=effective_patrol_strategy,
                water_edge=bool(water_edge_patrol),
            )
            return InlandLakeFishingResult(False, 0, 0, 0, 0, "stopped")

        ok, start_reason, start_frame, light = patrol.startup(
            runtime, adapter, align_camera=align_camera
        )
        if not ok:
            if start_reason == "empty_frame":
                runtime.log("未获取到游戏画面，鱼塘自动钓鱼停止。")
            if start_reason == "no_start_bank":
                counters.stop_reason = "未找到内岸"
            counters.telemetry_stop_reason = start_reason or "no_start_line"
            audit.emit(
                "session_start",
                ok=False,
                stage="patrol_startup",
                reason=counters.telemetry_stop_reason,
                strategy=cast_strategy.key,
                route=route_label,
                patrol_mode=effective_patrol_strategy,
                water_edge=bool(water_edge_patrol),
            )
            return InlandLakeFishingResult(False, 0, 0, 0, 0, counters.telemetry_stop_reason)

        audit.emit(
            "session_start",
            ok=True,
            stage="patrol_startup",
            reason="started",
            strategy=cast_strategy.key,
            route=route_label,
            patrol_mode=effective_patrol_strategy,
            target_quality=target_quality,
            water_edge=bool(water_edge_patrol),
            approach_shore=bool(approach_shore),
            motion_lead=bool(motion_lead),
            cast_aim_independent=independent_tracker is not None,
            align_camera=bool(align_camera),
            enable_sprint=bool(enable_sprint),
            line_model=active_line_model,
            seg=seg_backend,
        )

        sampler.submit(
            start_frame,
            "inland_startup",
            meta={
                "frame_kind": "startup",
                "line_model": active_line_model,
                "seg_backend": seg_backend,
                "route_end_mode": route_end_mode,
                "patrol_strategy": effective_patrol_strategy,
            },
        )

        reach_map: CastAimReachMap | None = None
        if independent_tracker is not None:
            from maapetit.agent.action.cast_aim_mapping import ensure_cast_aim_ready

            ensure_cast_aim_ready(
                runtime,
                adapter,
                f_vision,
                c_vision,
                mode="pond",
                tracker=independent_tracker,
                auto_calibrate=bool(params.get("cast_aim_auto_calibrate", True)),
                status_out=cast_aim_status,
                prepare_view=lambda: _ensure_inland_cast_aim_faces_water(
                    runtime, adapter, segment_water_only
                ),
            )

            # The reach map is only used by the independent aim engine. Legacy cast
            # strategies must not inherit the right-side default fan and drop left-side
            # fish just because a 1280x720 default exists.
            reach_map = _load_inland_reach_map(runtime, audit=audit)
            if reach_map is None:
                runtime.log(
                    "独立瞄准未找到有效可达图（无法识别画面分辨率或无内置默认标定），本轮跳过目标可达性筛选。",
                    detail=True,
                )
            else:
                source_kind = "内置默认" if reach_map.source.startswith("builtin") else "标定缓存"
                runtime.log(
                    f"独立瞄准加载可达图（仅供瞄准规划器使用，不参与目标筛选）：外边界={reach_map.outer_model}，"
                    f"测点={len(reach_map.endpoints)}，来源={source_kind}（{reach_map.source}）。",
                    detail=True,
                )
        else:
            audit.note_reach_map(
                stage="load",
                source=None,
                cache="skipped",
                reason="legacy_no_independent_aim",
                ok=False,
            )
        if water_edge_patrol:
            _init_water_edge_direction(runtime, start_frame, segment_frame, water_dir)
            audit.note_water_direction(stage="init", water_dir=water_dir, source="water_edge_detect")

        hud_checkable = idle_hud_checkable(f_vision)
        forward_store = (
            make_forward_reach_store(runtime, audit=audit) if hud_checkable else None
        )
        if forward_store is not None:
            measured = forward_store.measured_directions()
            failed = {
                direction: count
                for direction in ("up", "down", "left", "right")
                if (count := forward_store.failure_count(direction)) > 0
            }
            runtime.log(
                f"前向可达实测缓存已加载：已标定={list(measured) or '无'}，"
                f"失败次数={failed or '无'}；只接受真实标定，缺失方向不筛选。",
                detail=True,
            )
            sync_learning_export(forward_store, audit=audit)
        elif hud_checkable:
            runtime.log("无法读取画面尺寸，前向可达实测本次不可用；缺失数据不参与筛选。", detail=True)

        pending_turn: PendingTurnTarget | None = None

        def _scan_turn_view():
            return fresh_turn_scan(
                runtime,
                segment_water_only=segment_water_only,
                detect_patrol_fish=detect_patrol_fish,
            )

        def _calibrate_forward_reach():
            try:
                result = run_forward_reach_calibration(
                    runtime,
                    adapter,
                    f_vision,
                    c_vision,
                    mode="pond",
                    audit=audit,
                )
            finally:
                if not runtime.stopped:
                    patrol.restore_pitch_quick(runtime, adapter)
            if forward_store is not None:
                sync_learning_export(forward_store, audit=audit)
            return result

        turn_gate = (
            InlandTurnReachGate(
                runtime,
                f_vision,
                forward_store,
                audit=audit,
                calibrate_fn=_calibrate_forward_reach,
            )
            if forward_store is not None
            else None
        )

        def _accept_switched_target(fish: FishShadow) -> bool:
            # Mid-session target switches (approach fallback, posture rematch,
            # cancel-switch) must obey the same measured forward reach as the
            # initial turn judgment; otherwise they can jump to a fish the gate
            # would have rejected and end in out_of_range aim cancels.
            return turn_gate is None or turn_gate.accepts_switched_target(
                fish, motion_lead=motion_lead
            )

        target_reach_filter = _accept_switched_target if turn_gate is not None else None
        stall_guard = PatrolStallGuard()
        stall_guard.note_progress(task_time.monotonic())
        stop_ctrl.start(maa_task_id)
        tracker.try_detect_account(runtime, frame=start_frame)
        runtime.log(
            _format_inland_startup_log(
                stop_policy,
                cast_strategy_label=cast_strategy.label_zh,
                target_quality=target_quality,
                route_end_mode=route_end_mode,
                enable_sprint=enable_sprint,
                footprints_vision=footprints_vision,
                footprints_state=footprints_state,
                seg_label=seg_label,
                light_desc=patrol.light_description(light),
                patrol_strategy=patrol_strategy,
                inner_bank=bank,
            )
        )

        last_guard_status = "ok"
        water_side_logged: int | None = None
        water_side_logged_at = -999.0

        while not runtime.stopped:
            if max_grid_steps > 0 and patrol.grid_steps >= max_grid_steps:
                counters.stop_reason = "达到最大步数上限"
                runtime.log(f"已达到最大步数保护上限（{max_grid_steps} 步），鱼塘自动钓鱼完成。")
                return InlandLakeFishingResult(
                    True, counters.catches, counters.casts, counters.eats, patrol.grid_steps, "max_steps_reached"
                )

            reached_reason = stop_ctrl.check(counters.catches)
            if reached_reason is None and stop_ctrl.timed_stop() is not None:
                reached_reason = _timed_stop_label(stop_ctrl)
            if reached_reason is not None:
                counters.stop_reason = reached_reason
                runtime.log(f"已满足停止条件（{reached_reason}），鱼塘自动钓鱼安全收尾。")
                break

            patrol.refresh_lighting()
            frame = runtime.capture()
            if frame is None:
                return InlandLakeFishingResult(
                    False, counters.catches, counters.casts, counters.eats, patrol.grid_steps, "empty_frame"
                )
            patrol_frame_at = task_time.monotonic()
            frame_before_guard = frame

            with timed("guard"):
                guard_status, frame = _guard_patrol_frame(
                    runtime,
                    adapter,
                    patrol,
                    frame,
                    f_vision=f_vision,
                    fd_vision=fd_vision,
                    detector=detector,
                    net_guard=net_guard,
                    counters=counters,
                    skip_zones=skip_zones,
                    auto_eat=auto_eat,
                    popup_state=popup_state,
                    cast_strategy_key=cast_strategy.key,
                )
            if frame is not frame_before_guard:
                patrol_frame_at = task_time.monotonic()
            if guard_status != last_guard_status:
                last_guard_status = guard_status
                if guard_status != "ok":
                    audit.emit(
                        "guard",
                        status=guard_status,
                        skip_zones=len(skip_zones),
                        bank_failed=bool(counters.bank_failed),
                        casts=counters.casts,
                        catches=counters.catches,
                    )
            elif guard_status == "ok":
                last_guard_status = "ok"
            if guard_status == "continue":
                continue
            if guard_status == "stop":
                break
            if guard_status in ("stopped", "rod_equip_failed", "network_disconnected", "overlay_blocked"):
                return InlandLakeFishingResult(
                    False, counters.catches, counters.casts, counters.eats, patrol.grid_steps, guard_status
                )

            now_t = task_time.monotonic()
            if stall_guard.exploring(now_t):
                # Repeated target attempts failed without a cast: walk to a new
                # view instead of re-selecting the same unreachable fish.
                skip_fish_until = max(skip_fish_until, stall_guard.skip_until(now_t))
            if (
                footprints_vision is not None
                and footprints_vision.ready
                and is_scheduled_footprints_claim_due(
                    footprints_state,
                    now_fn=lambda: now_t,
                    account_key=_footprints_account_key(),
                )
            ):
                patrol.stop_walk(adapter)
                patrol.sync_sprint(runtime, adapter, frame, now_t, want=False)
                fp_res = maybe_claim_hud_footprints(
                    runtime,
                    frame,
                    footprints_vision,
                    footprints_state,
                    adapter=adapter,
                    now_fn=task_time.monotonic,
                    account_key=_footprints_account_key(),
                )
                if runtime.stopped:
                    counters.stop_reason = "手动停止"
                    return InlandLakeFishingResult(
                        False, counters.catches, counters.casts, counters.eats, patrol.grid_steps, "stopped"
                    )
                if fp_res.triggered:
                    patrol.restore_pitch_quick(runtime, adapter)
                    continue

            if not runtime.stopped:
                stop_ctrl.patrol()
            with timed("patrol_scan"):
                seg_res = segment_frame(frame)
                water_mask = seg_res.water_mask if (seg_res is not None and seg_res.water_px >= 2000) else None
                # Resolve a side path before choosing a fish. The detector always
                # receives the original water mask, never the bridged steering mask.
                bank_plan = bank.plan(water_mask) if bank is not None else None
            water_side = 0
            if water_edge_patrol:
                water_side = int(water_dir.get("side", 0) or 0)
            elif water_mask is not None:
                water_side = detect_water_side(
                    water_mask,
                    (float(PLAYER_TILE_CENTER_XY[0]), float(PLAYER_TILE_CENTER_XY[1])),
                    (0.0, -1.0),
                    standoff_px=WATER_EDGE_STANDOFF_PX,
                )
            if water_side != water_side_logged and (
                water_side_logged is None or now_t - water_side_logged_at >= 1.0
            ):
                water_side_logged = water_side
                water_side_logged_at = now_t
                audit.note_water_direction(
                    stage="loop",
                    water_dir={
                        "side": water_side,
                        "water_px": int(getattr(seg_res, "water_px", 0) or 0),
                        "source": "water_edge" if water_edge_patrol else "detect_water_side",
                        "reason": "transition",
                    },
                    detected=bool(water_side),
                    bank_side=bank.side or None if bank is not None else None,
                    bank_plan_found=bool(bank_plan.found) if bank_plan is not None else None,
                    water_mask_px=int(getattr(seg_res, "water_px", 0) or 0) if water_mask is not None else 0,
                )
            if bank is not None and bank.rejoin_dx:
                if not patrol.rejoin_bank(runtime, adapter, frame, now_t):
                    if runtime.stopped:
                        break
                    counters.stop_reason = "未能返回内岸"
                    counters.telemetry_stop_reason = "bank_rejoin_failed"
                    runtime.log("多次尝试后仍在塘间小路上，请检查返回内岸的路线是否被挡住。")
                    return InlandLakeFishingResult(False, counters.catches, counters.casts, counters.eats,
                                                   patrol.grid_steps, "bank_rejoin_failed")
                skip_zones.clear()
                continue
            can_scan_fish = now_t >= skip_fish_until and (bank_plan is None or bank_plan.found)
            scan_skip_reason = ""
            if not can_scan_fish:
                scan_skip_reason = "skip_fish_until" if now_t < skip_fish_until else "bank_plan_not_found"
            scan_discards: dict[str, int] = {}
            scan_discard_details: list[tuple[FishShadow, str]] = []
            with timed("patrol_scan"):
                detected = detect_patrol_fish(frame, water_mask) if can_scan_fish else []
                if not can_scan_fish:
                    castable = []
                elif bank is not None:
                    castable = eligible_shadows(detected, target_quality, skip_zones, now_t)
                    bank_removed = max(0, len(detected) - len(castable))
                    if bank_removed:
                        scan_discards["bank_eligible"] = bank_removed
                else:
                    castable = filter_castable_inland_fishes(
                        detected,
                        target_quality=target_quality,
                        skip_zones=skip_zones,
                        now=now_t,
                        direct_cast=cast_strategy.key == "predictive_flick",
                        water_mask=water_mask,
                        bank_aware=cast_strategy.key == "adaptive_flick",
                        discard_counts=scan_discards,
                        discard_details=scan_discard_details,
                    )

            retry = counters.range_retry
            switching_from_retry_target: FishShadow | None = None
            if isinstance(retry, RouteRecast):
                if retry.expired(patrol.walk_seconds, now_t):
                    runtime.log(f"沿{route_label}未能靠近原鱼影，结束本次越界追踪。", detail=True)
                    skip_zones.append((retry.target.cx, retry.target.cy, now_t + SKIP_ZONE_OUT_OF_RANGE_TTL_S))
                    counters.range_retry = None
                    castable = []
                else:
                    prev_retry_target = retry.target
                    closer = retry.observe(castable, patrol.walk_seconds)
                    if closer is not None:
                        castable = [closer]
                    else:
                        observed_retry_target = retry.target
                        other_ready = [
                            f
                            for f in castable
                            if f is not observed_retry_target
                            and is_ready_to_cast_inland(
                                f, water_mask=water_mask, bank_aware=cast_strategy.key == "adaptive_flick",
                            )
                            and math.hypot(f.cx - prev_retry_target.cx, f.cy - prev_retry_target.cy)
                            > SKIP_ZONE_RADIUS_PX
                            and math.hypot(f.cx - observed_retry_target.cx, f.cy - observed_retry_target.cy)
                            > SKIP_ZONE_RADIUS_PX
                        ]
                        if other_ready:
                            switching_from_retry_target = observed_retry_target
                            castable = other_ready
                        else:
                            castable = []
            approaching_fish = counters.range_retry is not None
            pending_ready_fish: FishShadow | None = None
            pending_ready_side = ""
            pending_ready_direction = ""
            if pending_turn is not None:
                if turn_gate is None:
                    pending_turn = None
                elif not turn_gate.safe_idle(frame, guard_status):
                    pending_turn = None
                    castable = []
                    skip_fish_until = max(skip_fish_until, now_t + PATROL_TICK_S)
                else:
                    fresh_target, lost_reason = reacquire_pending_target(
                        pending_turn, detected, now=now_t, scanned=can_scan_fish,
                    )
                    if fresh_target is None and lost_reason == "scan_skipped":
                        # A gated scan (skip interval / missing plan) is not evidence
                        # that the target left: keep the pending target for the next scan.
                        skip_fish_until = max(skip_fish_until, now_t + PATROL_TICK_S)
                    elif fresh_target is None:
                        turn_gate.note_skip_lost(lost_reason)
                        skip_zones.append(
                            (
                                pending_turn.target.cx,
                                pending_turn.target.cy,
                                now_t + SKIP_ZONE_TTL_S,
                            )
                        )
                        pending_turn = None
                        castable = []
                        skip_fish_until = max(skip_fish_until, now_t + PATROL_TICK_S)
                        stall_guard.note_failure(now_t)
                    else:
                        action, _verdict = turn_gate.assess(
                            pending_turn, fresh_target, motion_lead=motion_lead,
                        )
                        if action == "unreachable":
                            skip_zones.append(
                                (
                                    fresh_target.cx,
                                    fresh_target.cy,
                                    now_t + SKIP_ZONE_TTL_S,
                                )
                            )
                            pending_turn = None
                            castable = []
                            skip_fish_until = max(skip_fish_until, now_t + PATROL_TICK_S)
                            stall_guard.note_failure(now_t)
                        elif action == "needs_calibration":
                            calibration_status = turn_gate.attempt_calibration(
                                pending_turn.direction
                            )
                            if calibration_status in ("unavailable", "disabled"):
                                runtime.log(
                                    f"{pending_turn.direction}方向前向标定不可用，"
                                    "本次按无数据放行。",
                                    detail=True,
                                )
                                pending_ready_side = side_posture_key(
                                    pending_turn.direction
                                )
                                pending_ready_direction = pending_turn.direction
                                pending_turn = None
                                pending_ready_fish = fresh_target
                            else:
                                pending_turn = PendingTurnTarget(
                                    pending_turn.direction,
                                    fresh_target,
                                    task_time.monotonic(),
                                )
                                castable = []
                                runtime.sleep(PATROL_TICK_S)
                                continue
                        else:
                            pending_ready_side = side_posture_key(
                                pending_turn.direction
                            )
                            pending_ready_direction = pending_turn.direction
                            pending_turn = None
                            pending_ready_fish = fresh_target
            if pending_ready_fish is not None:
                castable = [pending_ready_fish]
            bank_ready: list[FishShadow] = []
            if pending_ready_fish is None and bank is not None and can_scan_fish and water_mask is not None:
                careful = bank.anticipate(detected, now_t)
                if careful:
                    patrol.sync_sprint(runtime, adapter, frame, now_t, want=False)
                adjust = bank.advance_once
                bank.advance_once = False
                approaching_fish = approaching_fish or careful or adjust
                if not adjust:
                    bank_ready = bank_targets(castable, water_mask, side=bank.side, quality=target_quality)
                    back = (recent_sighting(bank, water_mask, now_t, bank_ready)
                            if counters.range_retry is None and not runtime.stopped else None)
                    if back is not None:
                        patrol.stop_walk(adapter)
                        patrol.sync_sprint(runtime, adapter, frame, now_t, want=False)
                        duration = min(0.55, back.length / 270 + 0.04)
                        runtime.log(f"后方有鱼影，沿内岸回看 {duration:.2f} 秒后重新识别。", detail=True)
                        bank.last_reverse = now_t
                        video_annotations.publish("path", back.path)
                        patrol.walk_bank(adapter, back.keys, duration)
                        skip_zones[:] = shift_skip_zones(
                            skip_zones, shift_dx=-back.dx, shift_dy=-back.dy, now=task_time.monotonic(),
                        )
                        continue
            def _audit_scan(
                ready_list: list[FishShadow],
                selected_fish: FishShadow | None,
                *,
                selected_rule: str = "",
            ) -> None:
                try:
                    detected_sorted = sorted(detected, key=lambda f: float(f.dist_to_player))
                    detected_refs = [item for fish in detected_sorted[:3] if (item := audit.fish_ref(fish))]
                    castable_refs = [item for fish in castable[:3] if (item := audit.fish_ref(fish))]
                    ready_refs = [item for fish in ready_list[:3] if (item := audit.fish_ref(fish))]
                    selected_ref = audit.fish_ref(selected_fish)
                    discard_refs = [
                        {"why": reason, **ref}
                        for fish, reason in scan_discard_details[:4]
                        if (ref := audit.fish_ref(fish))
                    ]
                    source_counts: dict[str, int] = {}
                    for fish in detected:
                        key = str(getattr(fish, "source", ""))
                        source_counts[key] = source_counts.get(key, 0) + 1
                    retry_payload: dict[str, Any] | None = None
                    if isinstance(retry, RouteRecast):
                        retry_payload = {
                            "target": audit.fish_ref(retry.target),
                            "walk_s": round(max(0.0, patrol.walk_seconds - retry.start_walk), 2),
                            "ready": bool(retry.ready),
                        }
                    active_skip_zones = sum(1 for _x, _y, exp in skip_zones if exp > now_t)
                    signature = (
                        bool(can_scan_fish),
                        scan_skip_reason,
                        len(detected),
                        len(castable),
                        len(ready_list),
                        selected_ref.get("id") if selected_ref else None,
                        tuple(ref.get("id") for ref in detected_refs),
                        tuple(ref.get("id") for ref in castable_refs),
                        tuple(ref.get("id") for ref in ready_refs),
                        int(water_side),
                        bool(scan_discards),
                        tuple(sorted(scan_discards.items())),
                        bool(counters.range_retry),
                        len(skip_zones),
                    )
                    audit.note_scan(
                        now=now_t,
                        signature=signature,
                        can_scan=can_scan_fish,
                        skip_reason=scan_skip_reason,
                        detected_count=len(detected),
                        castable_count=len(castable),
                        ready_count=len(ready_list),
                        strategy=audit.strategy,
                        route=audit.route,
                        quality=target_quality,
                        scope="inner_bank" if bank is not None else ("water_edge" if water_edge_patrol else "white_line"),
                        detected=len(detected),
                        eligible=len(castable),
                        ready=len(ready_list),
                        selected=selected_ref,
                        selected_rule=selected_rule or ("bank_ready" if bank is not None else "pond_ready"),
                        detected_fish=detected_refs,
                        castable_fish=castable_refs,
                        ready_fish=ready_refs,
                        discarded=discard_refs or None,
                        discard=dict(scan_discards) or None,
                        discard_scope="bank_eligible" if bank is not None else "pond_filter_pre_retry",
                        detected_by=source_counts or None,
                        why=scan_skip_reason or None,
                        skip_remaining_s=round(max(0.0, skip_fish_until - now_t), 1),
                        skip_zones=active_skip_zones,
                        bank_side=bank.side or None if bank is not None else None,
                        has_water_mask=bool(water_mask is not None),
                        water_px=int(getattr(seg_res, "water_px", 0) or 0) if seg_res is not None else 0,
                        water_side=int(water_side),
                        range_retry=retry_payload,
                    )
                except Exception:
                    audit.enabled = False

            plan: LineContour2DPlan | None = None
            if not castable:
                _audit_scan([], None)
            if detected and not castable:
                video_annotations.publish_fish(detected, eligible=())
            if castable:
                if pending_ready_fish is not None:
                    ready_fishes = [pending_ready_fish]
                elif bank is not None:
                    ready_fishes = list(bank_ready)
                else:
                    ready_fishes, plan = _select_ready_inland_fishes(
                        castable,
                        frame=frame,
                        seg_res=seg_res,
                        water_mask=water_mask,
                        approach_shore=approach_shore,
                        bank_aware=cast_strategy.key == "adaptive_flick",
                        direct_cast=cast_strategy.key == "predictive_flick",
                        allow_corner_rescue=not patrol.legacy_white_line,
                        plan_frame=plan_frame,
                        view_scale=capture_view_scale(runtime),
                    )
                _audit_scan(
                    ready_fishes,
                    ready_fishes[0] if ready_fishes else None,
                    selected_rule=(
                        "turn_reach" if pending_ready_fish is not None
                        else ("bank_ready" if bank is not None else "pond_ready")
                    ),
                )
                video_annotations.publish_fish(
                    detected, ready_fishes[0] if ready_fishes else None, eligible=ready_fishes,
                )
                turn_was_walking: bool | None = None
                turn_stopped_at: float | None = None
                if ready_fishes and pending_ready_fish is None and turn_gate is not None:
                    if not turn_gate.safe_idle(frame, guard_status):
                        ready_fishes = []
                        skip_fish_until = max(skip_fish_until, now_t + PATROL_TICK_S)
                    else:
                        turn_was_walking = patrol.walking
                        patrol.stop_walk(adapter)
                        turn_stopped_at = task_time.monotonic()
                        patrol.sync_sprint(runtime, adapter, frame, now_t, want=False)
                        turn_result = turn_to_forward_view(
                            runtime,
                            f_vision,
                            ready_fishes[0],
                            frame,
                            guard_status=guard_status,
                            scan_view=_scan_turn_view,
                        )
                        turn_gate.note_turn(turn_result)
                        if (
                            turn_result.status == "aligned"
                            and turn_result.target is not None
                            and turn_result.frame is not None
                        ):
                            posture_result = apply_side_posture(
                                runtime,
                                f_vision,
                                turn_result.target,
                                turn_result.frame,
                                side=side_posture_key(turn_result.direction),
                                guard_status=guard_status,
                                pulse_fn=lambda keys, duration: _hold_keys_pulse(
                                    adapter, keys, duration
                                ),
                                scan_view=_scan_turn_view,
                            )
                            if posture_result.status in ("applied", "skipped"):
                                pending_turn = PendingTurnTarget(
                                    turn_result.direction,
                                    posture_result.target or turn_result.target,
                                    task_time.monotonic(),
                                )
                                runtime.sleep(PATROL_TICK_S)
                                continue
                            if posture_result.reason == "stopped" or runtime.stopped:
                                ready_fishes = []
                                continue
                            if posture_result.status == "abandoned":
                                lost = (
                                    posture_result.target
                                    or turn_result.target
                                    or ready_fishes[0]
                                )
                                skip_zones.append(
                                    (
                                        lost.cx,
                                        lost.cy,
                                        task_time.monotonic() + SKIP_ZONE_TTL_S,
                                    )
                                )
                                stall_guard.note_failure(now_t)
                            skip_fish_until = max(
                                skip_fish_until, now_t + PATROL_TICK_S
                            )
                            ready_fishes = []
                        else:
                            if turn_result.reason == "stopped" or runtime.stopped:
                                ready_fishes = []
                                continue
                            if (
                                turn_result.status == "abandoned"
                                or turn_result.reason == "user_mouse"
                            ):
                                lost = turn_result.target or ready_fishes[0]
                                skip_zones.append(
                                    (
                                        lost.cx,
                                        lost.cy,
                                        task_time.monotonic() + SKIP_ZONE_TTL_S,
                                    )
                                )
                                stall_guard.note_failure(now_t)
                            skip_fish_until = max(
                                skip_fish_until, now_t + PATROL_TICK_S
                            )
                            ready_fishes = []
                if ready_fishes:
                    best_fish = ready_fishes[0]
                    braking = bank is not None and (
                        turn_was_walking if turn_was_walking is not None else patrol.walking
                    )
                    if bank is not None:
                        bank.sightings.clear()
                        bank.sightings.observe(detected, best_fish, task_time.monotonic(), target_quality)
                    video_annotations.publish("path", ())
                    was_walking = (
                        turn_was_walking if turn_was_walking is not None else patrol.walking
                    )
                    if turn_stopped_at is None:
                        patrol.stop_walk(adapter)
                        stopped_walk_at = task_time.monotonic()
                        patrol.sync_sprint(runtime, adapter, frame, now_t, want=False)
                    else:
                        stopped_walk_at = turn_stopped_at
                    # The patrol frame was captured while still moving. Measure the bank
                    # on the settled confirmation frame and share that mask with detection.
                    # _confirm_inland_fish segments that frame once, then invokes the detector,
                    # so the mask is captured in the segment call instead of segmented again.
                    confirmed_water: Frame | None = None
                    confirmed_water_ready = False

                    def segment_confirmed(img: Frame) -> InlandSegResult | None:
                        nonlocal confirmed_water, confirmed_water_ready
                        seg = segment_water_only(img)
                        confirmed_water = seg.water_mask if seg is not None and seg.water_px >= 2000 else None
                        confirmed_water_ready = True
                        return seg

                    if bank is not None:
                        locked = confirm_ring_school(
                            runtime, lambda keys, duration: patrol.walk_bank(adapter, keys, duration),
                            bank, ready_fishes, moving=braking, initial_frame=frame, segment=segment_water_only,
                            detect=detect_patrol_fish, quality=target_quality, skip_zones=skip_zones,
                        )
                        if locked is None:
                            if audit is not None:
                                audit.note_confirm(
                                    ok=False,
                                    stage="主循环",
                                    cause="school_not_locked",
                                    candidate=audit.fish_ref(best_fish),
                                    detected=len(detected),
                                    eligible=len(ready_fishes),
                                    water_side=int(water_side),
                                    bank_side=bank.side or None,
                                )
                            skip_fish_until = (0.0 if bank.sightings.pending is not None
                                               else task_time.monotonic() + 0.25)
                            continue
                        if audit is not None:
                            audit.note_confirm(
                                ok=True,
                                stage="主循环",
                                cause=None,
                                candidate=audit.fish_ref(best_fish),
                                matched=audit.fish_ref(locked[0]),
                                detected=len(detected),
                                eligible=len(ready_fishes),
                                water_side=int(water_side),
                                bank_side=bank.side or None,
                            )
                        confirmed = locked[0], locked[1]
                        confirmed_water = locked[2]
                        confirmed_water_ready = True
                    else:
                        confirm_with_water = approach_shore or use_pond_aim_scan
                        pending_reach_override = None
                        if (
                            pending_ready_fish is not None
                            and pending_ready_direction
                            and turn_gate is not None
                        ):
                            pending_reach_override = (
                                lambda fish, _direction=pending_ready_direction: turn_gate.judge(
                                    _direction, fish, motion_lead=motion_lead
                                )
                            )
                        with timed("confirm"):
                            confirmed = _confirm_inland_fish(
                                runtime,
                                best_fish,
                                detect_fish,
                                target_quality=target_quality,
                                skip_zones=skip_zones,
                                require_reach=(
                                    pending_ready_fish is None
                                    and cast_strategy.key == "predictive_flick"
                                    and not approach_shore
                                    and not water_edge_patrol
                                ),
                                direct_cast=cast_strategy.key == "predictive_flick",
                                reach_override=pending_reach_override,
                                frame_at=patrol_frame_at,
                                was_walking=was_walking,
                                stopped_at=stopped_walk_at,
                                segment_frame=segment_confirmed if confirm_with_water else segment_water_only,
                                detect_fish_with_water=detect_patrol_fish if confirm_with_water else None,
                                bank_aware=cast_strategy.key == "adaptive_flick",
                                audit=audit,
                                audit_stage="主循环",
                            )
                    if runtime.stopped:
                        counters.stop_reason = "手动停止"
                        return InlandLakeFishingResult(
                            False, counters.catches, counters.casts, counters.eats, patrol.grid_steps, "stopped"
                        )
                    if confirmed is not None:
                        if switching_from_retry_target is not None:
                            runtime.log("越界追踪期间沿途发现其他可钓鱼影，改钓新目标。", detail=True)
                            skip_zones.append(
                                (
                                    switching_from_retry_target.cx,
                                    switching_from_retry_target.cy,
                                    task_time.monotonic() + SKIP_ZONE_OUT_OF_RANGE_TTL_S,
                                )
                            )
                            counters.range_retry = None
                        elif counters.range_retry is not None:
                            runtime.log(f"沿{route_label}已靠近原鱼影，复核通过，补抛一次。", detail=True)
                        locked_aim_factory = (
                            (
                                lambda seed_f=None, seed_wm=None: _make_locked_aim_fish_detector(
                                    segment_water_only,
                                    seed_frame=seed_f,
                                    seed_water_mask=seed_wm,
                                    include_lead_water=cast_strategy.key == "predictive_flick",
                                )
                            )
                            if (cast_strategy.key != "adaptive_flick" and use_pond_aim_scan)
                            else None
                        )
                        prev_cancels_for_vitality = counters.aim_cancels
                        prev_misses_for_vitality = counters.misses
                        progress_before = (
                            counters.casts,
                            counters.catches,
                            counters.aim_cancels,
                            counters.misses,
                        )
                        direct_escape = stall_guard.force_direct_cast(
                            task_time.monotonic()
                        )
                        if direct_escape and (
                            (approach_shore and not water_edge_patrol)
                            or (water_edge_patrol and int(water_dir.get("side", 0)) != 0)
                        ):
                            runtime.log(
                                "连续靠岸或定位未取得进展，本竿跳过靠岸，在当前站位直接瞄准抛竿。",
                                detail=True,
                            )
                        school_status, new_skip_until = _run_confirmed_school_session(
                            runtime,
                            adapter,
                            patrol,
                            initial_target=confirmed[0],
                            initial_frame=confirmed[1],
                            water_mask=confirmed_water,
                            initial_water_mask_ready=confirmed_water_ready,
                            side_posture=pending_ready_side,
                            reach_direction=pending_ready_direction,
                            forward_reach_store=forward_store,
                            posture_scan_view=_scan_turn_view,
                            preaim_recenter=(
                                (
                                    lambda target, frame: recenter_for_aim(
                                        runtime,
                                        f_vision,
                                        target,
                                        frame,
                                        guard_status=guard_status,
                                        scan_view=_scan_turn_view,
                                        turn_fn=turn_to_forward_view,
                                    )
                                )
                                if (approach_shore or water_edge_patrol)
                                else None
                            ),
                            guard_status=guard_status,
                            approach_shore=(
                                approach_shore and not water_edge_patrol and not direct_escape
                            ),
                            water_bank_side=(
                                int(water_dir.get("side", 0))
                                if (water_edge_patrol and not direct_escape)
                                else 0
                            ),
                            segment_frame=segment_water_only,
                            plan_frame=lambda img: plan_frame(img, None),
                            plan_frame_with_seg=plan_frame,
                            aim_scan_factory=(
                                (lambda: _make_pond_aim_scan(segment_water_only, detect_patrol_fish, motion_lead=motion_lead))
                                if cast_strategy.key == "adaptive_flick" and use_pond_aim_scan else None
                            ),
                            make_locked_aim_detector=locked_aim_factory,
                            detect_fish=detect_fish,
                            detect_fish_with_water=detect_escape_fish,
                            detect_patrol_fish_with_water=detect_patrol_fish,
                            detect_weak_fish=detect_weak_fish,
                            c_vision=c_vision,
                            f_vision=f_vision,
                            detector=detector,
                            fd_vision=fd_vision,
                            adaptive_tracker=adaptive_tracker,
                            stop_ctrl=stop_ctrl,
                            net_guard=net_guard,
                            tracker=tracker,
                            harvest_counts=harvest_counts,
                            counters=counters,
                            skip_zones=skip_zones,
                            target_quality=target_quality,
                            verify_fish_before_release=cast_strategy.verify_fish_before_release,
                            predictive_lead=cast_strategy.predictive_lead,
                            motion_lead=motion_lead,
                            planner_reach_map=reach_map,
                            direct_first_move=cast_strategy.direct_first_move,
                            fast_bite=fast_bite_enabled,
                            bite_timeout=bite_timeout,
                            reel_timeout=reel_timeout,
                            auto_eat=auto_eat,
                            record_harvest=record_harvest,
                            screenshot_dir=screenshot_dir,
                            mask_screenshot_uid=mask_screenshot_uid,
                            footprints_vision=footprints_vision,
                            footprints_state=footprints_state,
                            sampler=sampler,
                            cast_strategy_key=cast_strategy.key,
                            knock_gate=knock_gate,
                            independent_tracker=independent_tracker,
                            adaptive_predict=adaptive_predict,
                            audit=audit,
                            target_reach_filter=target_reach_filter,
                        )
                        if (
                            counters.aim_cancels > prev_cancels_for_vitality
                            or counters.misses > prev_misses_for_vitality
                        ):
                            popup_state.next_vitality_check_at = 0.0
                        now_school_done = task_time.monotonic()
                        if (
                            counters.casts,
                            counters.catches,
                            counters.aim_cancels,
                            counters.misses,
                        ) != progress_before:
                            stall_guard.note_progress(now_school_done)
                        elif stall_guard.note_failure(now_school_done):
                            skip_fish_until = max(
                                skip_fish_until, stall_guard.skip_until(now_school_done)
                            )
                        if new_skip_until > skip_fish_until:
                            skip_fish_until = new_skip_until
                        if school_status == "stop":
                            break
                        if school_status in ("stopped", "network_disconnected", "rod_equip_failed"):
                            counters.telemetry_stop_reason = school_status
                            return InlandLakeFishingResult(
                                False,
                                counters.catches,
                                counters.casts,
                                counters.eats,
                                patrol.grid_steps,
                                school_status,
                            )
                        continue
                    else:
                        now_failed = task_time.monotonic()
                        failure_centers = [best_fish]
                        if pending_ready_fish is not None:
                            failure_centers.append(pending_ready_fish)
                        for failed in failure_centers:
                            skip_zones.append(
                                (failed.cx, failed.cy, now_failed + SKIP_ZONE_TTL_S)
                            )
                        skip_fish_until = max(skip_fish_until, now_failed + PATROL_TICK_S)
                        if stall_guard.note_failure(now_failed):
                            skip_fish_until = max(
                                skip_fish_until, stall_guard.skip_until(now_failed)
                            )
                else:
                    approaching_fish = True

            if plan is None:
                with timed("patrol_scan"):
                    plan = bank_plan if bank_plan is not None else plan_frame(frame, seg_res)
            _update_inland_patrol_hud(plan, patrol, counters)

            with timed("patrol"):
                step_status, fwd_px = patrol.step(
                    runtime,
                    adapter,
                    frame,
                    plan,
                    now=now_t,
                    align_camera=align_camera,
                    loop_at_end=(route_end_mode == "turnaround"),
                    has_fish_candidate=(
                        (approaching_fish or bool(castable))
                        and not stall_guard.exploring(now_t)
                    ),
                    enable_sprint=enable_sprint and counters.range_retry is None,
                )
            audit.note_patrol(
                now=now_t,
                signature=(
                    str(step_status),
                    bool(plan.found),
                    bool(plan.at_dead_end),
                    bool(plan.staircase_like),
                    bool(plan.water_ahead),
                    str(route_end_mode),
                    bool(approaching_fish),
                    bool(castable),
                    int(water_side),
                    int(plan.water_side),
                    bool(bank_plan.found) if bank_plan is not None else None,
                ),
                status=str(step_status),
                fwd_px=round(float(fwd_px or 0.0), 1),
                plan_found=bool(plan.found),
                plan_dead_end=bool(plan.at_dead_end),
                plan_dist_px=round(float(plan.dist_to_line_px), 1),
                plan_bearing=round(float(plan.bearing_deg), 1),
                plan_preview=round(float(plan.preview_bearing_deg), 1),
                plan_reach_px=round(float(plan.reach_px), 1),
                plan_target=[round(float(plan.target_xy[0]), 1), round(float(plan.target_xy[1]), 1)],
                plan_stair=bool(plan.staircase_like),
                plan_water_side=int(plan.water_side),
                plan_water_ahead=bool(plan.water_ahead),
                route_end=route_end_mode,
                loop_at_end=(route_end_mode == "turnaround"),
                at_shore=bool(approach_shore),
                water_side=int(water_side),
                bank_side=bank.side or None if bank is not None else None,
                fish_candidates=len(castable),
                has_fish=bool(approaching_fish or castable),
                range_retry=counters.range_retry is not None,
                grid_steps=patrol.grid_steps,
            )
            if step_status == "moved":
                if plan.found:
                    retried_line_loss = False
                skip_zones = shift_skip_zones(skip_zones, shift_dy=fwd_px, now=task_time.monotonic())
            elif step_status == "turned_around":
                skip_zones.clear()
                skip_fish_until = 0.0
            elif step_status == "corner_needs_camera":
                counters.stop_reason = "需要自动转镜头"
                counters.telemetry_stop_reason = "corner_needs_camera"
                runtime.log(f"{route_label}在此转弯或到达终点，但未开启自动转镜头，鱼塘自动钓鱼停止。")
                return InlandLakeFishingResult(
                    False, counters.catches, counters.casts, counters.eats, patrol.grid_steps, "corner_needs_camera"
                )
            elif step_status == "line_lost":
                if not retried_line_loss and _clear_line_loss_popup(runtime, f_vision):
                    retried_line_loss = True
                    _reset_patrol_after_overlay(patrol, popup_state)
                    patrol.reset_line_search()
                    patrol.restore_pitch_quick(runtime, adapter)
                    runtime.log(f"{route_label}丢失前检测到弹窗，已关闭并重新寻找{route_label}。", detail=True)
                    continue
                if runtime.stopped:
                    break
                if bank is not None:
                    counters.stop_reason = "丢失内岸"
                    counters.telemetry_stop_reason = "bank_lost"
                    runtime.log("无法确认内岸位置，鱼塘自动钓鱼停止。请检查脚边的水面是否被遮挡。")
                    return InlandLakeFishingResult(False, counters.catches, counters.casts, counters.eats,
                                                   patrol.grid_steps, "bank_lost")
                counters.stop_reason = "丢失白线"
                counters.telemetry_stop_reason = "line_lost"
                sampler.submit(
                    frame,
                    "inland_line_lost",
                    meta={
                        "frame_kind": "patrol",
                        "grid_steps": patrol.grid_steps,
                        "line_model": active_line_model,
                        "seg_backend": seg_backend,
                    },
                    priority=True,
                )
                runtime.log(
                    f"看不到脚下的白线，鱼塘自动钓鱼停止（共钓获 {counters.catches} 条）。"
                    "请检查白线是否连续、有没有被物件挡住。"
                )
                return InlandLakeFishingResult(
                    False, counters.catches, counters.casts, counters.eats, patrol.grid_steps, "line_lost"
                )
            elif step_status == "route_end":
                counters.stop_reason = "到达路线终点"
                counters.telemetry_stop_reason = "route_end"
                break

        if runtime.stopped:
            counters.stop_reason = "手动停止"
            counters.telemetry_stop_reason = "stopped"
            return InlandLakeFishingResult(
                False, counters.catches, counters.casts, counters.eats, patrol.grid_steps, "stopped"
            )
        if counters.eat_metrics.blocked:
            counters.telemetry_stop_reason = counters.eat_metrics.stop_code
            return InlandLakeFishingResult(
                False, counters.catches, counters.casts, counters.eats, patrol.grid_steps, counters.telemetry_stop_reason
            )
        if not counters.telemetry_stop_reason:
            counters.telemetry_stop_reason = _inland_stop_code(counters, runtime.stopped)
        return InlandLakeFishingResult(
            True,
            counters.catches,
            counters.casts,
            counters.eats,
            patrol.grid_steps,
            counters.stop_reason or "completed",
        )
    except NavigationError as exc:
        if runtime.stopped:
            counters.stop_reason = "手动停止"
            counters.telemetry_stop_reason = "stopped"
            return InlandLakeFishingResult(
                False, counters.catches, counters.casts, counters.eats, patrol.grid_steps, "stopped"
            )
        counters.telemetry_stop_reason = "navigation_error"
        runtime.log(f"鱼塘自动钓鱼因操作异常安全停止：{exc}")
        return InlandLakeFishingResult(
            False, counters.catches, counters.casts, counters.eats, patrol.grid_steps, "navigation_error"
        )
    finally:
        active_exception = sys.exc_info()[1]
        if active_exception is not None and not isinstance(active_exception, TaskStopped):
            # The session summary below still runs while the exception unwinds;
            # mark this session as crashed and keep the full stack for diagnosis
            # instead of reporting a normal “completed” ending.
            runtime.log(
                f"鱼塘自动钓鱼发生未处理异常，正在中止本局（{type(active_exception).__name__}: "
                f"{active_exception}）。完整堆栈：\n{traceback.format_exc()}",
                detail=True,
            )
            counters.stop_reason = f"程序异常：{type(active_exception).__name__}: {active_exception}"
        summary_ending, summary_code, summary_stop_reason = _inland_session_ending(
            runtime_stopped=runtime.stopped,
            bank_failed=counters.bank_failed,
            telemetry_stop_reason=counters.telemetry_stop_reason,
            stop_reason=counters.stop_reason,
            exception=active_exception,
        )
        summary_text = _summary(summary_ending)
        audit.finish(
            ending=summary_code,
            stop_reason=summary_stop_reason,
            counters=counters,
            runtime_stopped=runtime.stopped,
            summary_text=summary_text,
            grid_steps=patrol.grid_steps,
            cast_retry_range=counters.range_retry is not None,
        )
        if knock_monitor is not None:
            knock_monitor.stop()
        if budget is not None:
            stop_budget()
        patrol.close(adapter)
        adapter.release()
        _finish_inland_tracker(runtime, tracker, counters, harvest_counts)
        _emit_inland_telemetry(
            counters,
            runtime=runtime,
            patrol=patrol,
            budget=budget,
            target_quality=target_quality,
            cast_strategy_key=cast_strategy.key,
            patrol_strategy=effective_patrol_strategy,
            route_end_mode=route_end_mode,
            enable_sprint=enable_sprint,
            line_model=active_line_model,
            seg_backend=seg_backend,
            motion_lead=motion_lead,
            cast_aim_adaptive_predict=adaptive_predict,
            cast_aim_status=cast_aim_status,
            knock_sound_requested=knock_sound_requested,
            knock_sound_active=knock_gate is not None,
            water_plan_state=water_plan_state,
        )
        if runtime.stopped or counters.bank_failed:
            runtime.log(summary_text, after_stop=True)
        else:
            runtime.log(summary_text)


@agent_action("maapetit.inland_lake_fishing")
class InlandLakeFishingAction(CustomAction):
    """CustomAction entry for inland-lake patrol auto-fishing."""

    def run(self, context, argv) -> bool:
        runtime = Runtime(context)
        runtime.retry_empty_capture = True
        adapter = runtime._foreground_input()
        params = parse_custom_param(argv.custom_action_param)
        result = run_inland_lake_fishing(
            runtime, adapter, params, context=context,
            maa_task_id=getattr(getattr(argv, "task_detail", None), "task_id", None),
        )
        return bool(result.succeeded)
