"""2D Pure Pursuit inland-lake auto-fishing state machine for 《星布谷地》(Petit Planet).

White-line following remains the default patrol source. Opt in with
``patrol_source="water_edge"`` to follow the land-side offset contour of the segmented pond
water instead; this optional mode is useful when snow or bank colours obscure the white line,
and keeps white-line tracking as a transient-segmentation fallback.

Combines two high-cohesion subsystems without requiring inland water segmentation:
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

from collections import Counter
from collections.abc import Callable
from dataclasses import dataclass, field
import math
import os
from pathlib import Path
from typing import Any, Literal, assert_never
import time as wall_time

import cv2
import numpy as np
import numpy.typing as npt
from maa.custom_action import CustomAction

from maapetit.agent import debug_hud
from maapetit.agent.claim_assist import (
    CollectionAssistVision,
    HudFootprintsClaimState,
    is_scheduled_footprints_claim_due,
    maybe_claim_hud_footprints,
    warn_if_invalid_scheduled_footprints_time,
)
from maapetit.agent.client_config import parse_custom_param
from maapetit.agent.coastal_ai import get_fish_detector
from maapetit.agent.coastal_samples import CoastalSampleCollector, submit_aim_samples
from maapetit.agent.coastal_vision import (
    COAST_RED_LINE_ROI,
    AimResult,
    CastAimTuning,
    CoastalAdaptiveTracker,
    CoastalVision,
    FishShadow,
    RouteRecast,
    aim_and_cast_reticle,
    detect_runtime_reticle,
    match_fish_shadow,
    normalize_fish_target_quality,
    reacquire_nearby_fish,
    resolve_coastal_cast_strategy,
)
from maapetit.agent.daily.exploration import DialogueDetector
from maapetit.agent.daily.runtime import Runtime
from maapetit.agent.fishing_shared import (
    CastCaught,
    CastDurationReached,
    CastEscaped,
    CastMiss,
    CastNetworkFailed,
    CastNetworkRecovered,
    CastReelOutcome,
    CastReelPolicy,
    CastReelTiming,
    CastStamina,
    CastStopped,
    FallbackEatBlocked,
    FallbackEatStopped,
    FallbackEatUnconfirmed,
    FishingModeConfig,
    StaminaExhausted,
    check_network_guard,
    ensure_stamina,
    finish_cast_and_reel,
    try_fallback_eat,
)
from maapetit.agent.fishing_stats import FishingSessionTracker
from maapetit.agent.fishing_stop import (
    FishingStopController,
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
    make_pre_eat_ready_fn,
    radiant_screenshot_dir,
    recognize_catch_info,
    recover_unknown_fishing_overlay,
    retract_cast_and_wait,
    retract_if_line_still_active,
    run_reel_loop,
)
from maapetit.agent.food_vision import FoodVision, dismiss_overeat_confirm, perform_safe_eat
from maapetit.agent.game_keys import Binding
from maapetit.agent.game_view import DisplayProfile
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
    SKIP_ZONE_OUT_OF_RANGE_TTL_S,
    SKIP_ZONE_RADIUS_PX,
    SKIP_ZONE_TTL_S,
    SkipZone,
    detect_inland_bobber,
    detect_inland_bobber_ripple,
    detect_inland_fish_shadows,
    filter_castable_inland_fishes,
    infer_cancel_hint,
    inland_cancel_cooldown_s,
    is_fish_separated_by_land_barrier,
    is_ready_to_cast_inland,
    shift_skip_zones,
)
from maapetit.agent.navigation.beacon_nav import SPRINT_GLOW_ROI, VK_LSHIFT, _is_sprinting
from maapetit.agent.navigation.controller import ForegroundInput, relative_camera
from maapetit.agent.navigation.line_contour import (
    LineContour2DPlan,
    plan_white_line_contour_2d,
    should_white_line_sprint,
    smooth_white_line_turnaround,
    white_line_steer_step,
)
from maapetit.agent.navigation.water_edge import (
    WATER_EDGE_BAND_HALF_PX,
    WATER_EDGE_FISH_ALIGN_TOL_Y_PX,
    WATER_EDGE_LOOKAHEAD_PX,
    WATER_EDGE_MIN_WATER_PX,
    WATER_EDGE_PREVIEW_PX,
    WATER_EDGE_SPRINT_BRAKE_AHEAD_PX,
    WATER_EDGE_STANDOFF_PX,
    detect_water_side,
    plan_water_edge_contour_2d,
)
from maapetit.agent.navigation.line_route import (
    ensure_walk_mode,
    light_zh,
    pitch_to_top_down,
    release_binding,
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
from maapetit.agent.tree_chopping_vision import PLAYER_TILE_CENTER_XY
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

PATROL_TICK_S: float = 0.12
STEP_UNIT_S: float = 0.24
FISH_CONFIRM_SETTLE_S: float = 0.035
# At most two pre-release recenter nudges: the first drives the landing reticle onto the fish
# center; before the second, tracked velocity decides between a moving-fish lead and centering.
INLAND_MAX_CENTER_NUDGES: int = 2
# Pond-only bounds: up to 64 px per recenter, 20 px trigger, and up to 56 px moving-target lead.
INLAND_CENTER_STEP_FRACTION: float = 1.0
INLAND_CENTER_MAX_STEP_PX: float = 64.0
INLAND_CENTER_MIN_OFFSET_PX: float = 20.0
INLAND_CENTER_LEAD_MIN_SPEED_PX_S: float = 26.0
INLAND_CENTER_LEAD_TIME_S: float = 0.45
INLAND_CENTER_LEAD_MAX_PX: float = 56.0
FISH_CONFIRM_MATCH_PX: float = 95.0
# B-plan: reject confirmation matches that jump to a clearly out-of-band fish,
# but still tolerate tiny band-edge drift (e.g. cy 256 -> 250) within this radius.
INLAND_CONFIRM_READY_TOLERANCE: float = 1.12
FISH_CONFIRM_IDENTITY_JUMP_PX: float = 45.0
# B-plan: aim-state camera-shift re-anchor must land inside (slightly loosened) cast band.
INLAND_REANCHOR_READY_TOLERANCE: float = 1.12
RIPPLE_CHECK_AFTER_S: float = 1.0  # Skip the initial splash as the cast lands.
ESCAPE_CHECK_AFTER_S: float = 2.6
ESCAPE_CHECK_INTERVAL_S: float = 0.35
# Round-3 (吃漂等待 / 不吃漂马上重甩): every check classifies whether the float is being
# nibbled / dragged / dipped, or a fish shadow is at / approaching it. No positive cue for
# N consecutive checks after the grace window -> cast missed / fish left -> retract quickly.
# Every retract logs a 「提前收竿诊断」 line with bobber tracking + fish metrics for tuning;
# the first hold of each cast logs a 「提前收竿抑制」 line.
ESCAPE_IDLE_STREAK: int = 4
ESCAPE_FISH_NEAR_PX: float = 130.0
ESCAPE_APPROACHING_MAX_RADIUS_PX: float = 190.0
ESCAPE_APPROACHING_MIN_STEP_PX: float = 10.0
ESCAPE_BOBBER_WINDOW_S: float = 1.8
ESCAPE_BOBBER_MOVE_PX: float = 3.0
ESCAPE_BOBBER_DRIFT_PX: float = 16.0
ESCAPE_BOBBER_MISS_HOLD_S: float = 1.2
# If the float cannot be detected at all (occlusion / night), do not call the cast wrong
# before this much bite-wait time; only then fall back to fish-shadow cues alone.
# Passive proximity cues (fish shadow near/approaching the bobber) hold the wait only this long;
# active bobber cues (jitter/drag/dip) still reset the idle streak.
ESCAPE_PASSIVE_CUE_MAX_S: float = 8.5
ESCAPE_BOBBER_UNKNOWN_HOLD_S: float = 6.0
ESCAPE_MIN_WATER_PX_FOR_EMPTY: int = 10000
RECAST_SEARCH_RADIUS_PX: float = 300.0
MAX_CHAINED_SCHOOL_CATCHES: int = 5
MAX_MISSING_LINE_TICKS: int = 12
# Stuck guard. When sprint is wanted on a straight bank but pressing Shift never
# puts the character into sprint (blocked against an obstacle / residual camera tilt), the old
# code repeated "开启奔跑" every ~1s for the full 5-minute no-catch timeout. Detect N failed
# sprint attempts, reset the top-down camera, back away briefly, and give up fast if still stuck.
STUCK_SPRINT_FAIL_STREAK: int = 4
STUCK_MAX_RESCUES: int = 4
STUCK_RESCUE_COOLDOWN_S: float = 6.0
# Motion-aware stall watchdog: 85 s without a cast/catch AND without meaningful ground motion
# triggers one top-down camera reset, brief backward step and patrol-state reset. Normal patrol
# never triggers it, and it never terminates a run itself; the configured no-catch stop decides.
STUCK_NO_PROGRESS_RESCUE_S: float = 85.0
STUCK_NO_PROGRESS_MAX_RESCUES: int = 1
STUCK_WATCHDOG_MIN_GAP_S: float = 8.0
STUCK_WATCHDOG_MIN_MOTION_PX: float = 2.5


# Pond-only opt-in policies. Shared coastal / bazaar defaults remain byte-for-byte in effect.
INLAND_CAST_AIM_TUNING = CastAimTuning(
    center_recheck_headroom_s=0.05,
    aim_step_settle_s=0.016,
    direct_settle_s=0.050,
    direct_sample_gap_s=0.010,
    response_timeout_s=0.24,
    chunk_gap_s=0.004,
    cast_hold_min_s=0.12,
    cast_hold_max_s=0.16,
    recheck_retry_sleep_s=0.030,
    approach_far_scale_red=0.95,
    approach_far_scale=0.92,
    approach_far_max_dx_red=460,
    approach_far_max_dx=420,
    approach_far_max_dy_red=260,
    approach_far_max_dy=260,
    approach_mid_scale=0.88,
    approach_mid_max_dx=340,
    approach_mid_max_dy=230,
    approach_near_scale_center=0.90,
    approach_near_scale=0.84,
    approach_near_max_dx=220,
    approach_near_max_dy=170,
    approach_uncalibrated_scale_cap=0.90,
    approach_uncalibrated_max_dx_cap=420,
    max_center_nudges=INLAND_MAX_CENTER_NUDGES,
    center_lead_after_first=True,
    center_step_fraction=INLAND_CENTER_STEP_FRACTION,
    center_max_step=INLAND_CENTER_MAX_STEP_PX,
    center_min_offset=INLAND_CENTER_MIN_OFFSET_PX,
    center_lead_min_speed=INLAND_CENTER_LEAD_MIN_SPEED_PX_S,
    center_lead_time_s=INLAND_CENTER_LEAD_TIME_S,
    center_lead_max_px=INLAND_CENTER_LEAD_MAX_PX,
    enhanced_local_fish_detection=True,
    blind_accept_after_reanchor_misses=True,
    track_seen_reticle=True,
    cancel_pull_attempts=5,
    cancel_settle_on_red_s=0.50,
    cancel_settle_over_water_s=0.80,
    cancel_retract_timeout_s=1.6,
    cancel_retract_retries=1,
)

INLAND_CAST_REEL_TIMING = CastReelTiming(
    confirm_timeout_s=1.5,
    confirm_poll_s=0.05,
    bite_poll_s=0.04,
    settle_no_toast_wait_s=0.08,
)


def _inland_stuck_watchdog_decision(
    now: float,
    *,
    last_progress_at: float,
    rescues: int,
    last_rescue_at: float,
    last_action_at: float,
    moving: bool = False,
    target_quality: str = "all",
) -> Literal["rescue"] | None:
    """Return ``"rescue"`` only for a physically motionless patrol episode.

    This is deliberately not a no-cast timer: normal patrols can move for minutes looking for
    a rare target (especially ``gold_only``) without casting. It never ends the task itself;
    an unrecovered stall is left to the user's configured ``no_catch_stop_minutes``.
    """
    if moving or target_quality == "gold_only":
        return None
    if (now - last_action_at) < STUCK_WATCHDOG_MIN_GAP_S:
        return None
    if rescues >= STUCK_NO_PROGRESS_MAX_RESCUES:
        return None
    if rescues > 0 and (now - last_rescue_at) < STUCK_NO_PROGRESS_RESCUE_S:
        return None
    return "rescue" if (now - last_progress_at) >= STUCK_NO_PROGRESS_RESCUE_S else None
MAX_TURNAROUND_STREAK: int = 2
DEAD_END_CONFIRM_TICKS: int = 3
SHORE_APPROACH_MAX_PULSES: int = 6
SHORE_APPROACH_FIRST_PULSE_S: float = 0.36
SHORE_APPROACH_PULSE_S: float = 0.24
SHORE_APPROACH_SETTLE_S: float = 0.04
SHORE_AIRWALL_STALL_PX: float = 9.0
SHORE_AIRWALL_CONFIRM_STREAK: int = 2
SHORE_ALREADY_AT_EDGE_PX: float = 90.0
SHORE_APPROACH_MAX_DISPLACEMENT_PX: float = 220.0
SHORE_APPROACH_MAX_LINE_DIST_PX: float = 290.0
SHORE_APPROACH_CLOSE_FISH_PX: float = 155.0
SHORE_RETURN_FIRST_PULSE_S: float = 0.34
SHORE_RETURN_PULSE_S: float = 0.22
SHORE_RETURN_DONE_LINE_DIST_PX: float = 55.0
_OPPOSITE_MOVE_KEY: dict[str, str] = {
    "left": "right",
    "right": "left",
    "forward": "backward",
    "backward": "forward",
}
_LSHIFT_BINDING = Binding("key", VK_LSHIFT)

_INLAND_MODE_CONFIG = FishingModeConfig(
    mode_label="鱼塘自动钓鱼",
    pitch_steps=7,
    pitch_dy=200,
    pitch_settle_s=0.10,
)

_INLAND_CAST_REEL_POLICY = CastReelPolicy(
    unconfirmed_cast_log_fmt="第 {cast_idx} 次抛竿未确认入水，继续沿白线巡逻。",
    escaped_retract_log_fmt="第 {cast_idx} 竿落点附近鱼影已游走，提前收竿重寻。",
    incomplete_reel_log_fmt="第 {cast_idx} 竿收线未完成（{reel_outcome}），继续沿白线巡逻。",
    red_line_bounds=COAST_RED_LINE_ROI,
)


def _safe_is_sprinting(frame: Frame) -> bool:
    if frame.ndim != 3 or frame.size == 0:
        return False
    rx, ry, rw, rh = SPRINT_GLOW_ROI
    if frame.shape[0] < ry + rh or frame.shape[1] < rx + rw:
        return False
    return bool(_is_sprinting(frame))


@dataclass(frozen=True)
class InlandLakeFishingResult:
    succeeded: bool
    catches: int
    casts: int
    eats: int
    grid_steps: int
    stop_reason: str


@dataclass
class _SessionCounters:
    casts: int = 0
    catches: int = 0
    eats: int = 0
    gold_catches: int = 0
    new_catches: int = 0
    aim_cancels: int = 0
    cancel_reasons: Counter[str] = field(default_factory=Counter)
    escaped: int = 0
    misses: int = 0
    stop_reason: str = ""
    telemetry_stop_reason: str = ""
    post_eat_grace_until: float = 0.0
    range_retry: RouteRecast | None = None
    hud_recheck_false_stops: int = 0


@dataclass
class _PatrolPopupState:
    """Per-session popup and HUD-occlusion guard state aligned with coastal patrol."""

    consecutive_skip_ticks: int = 0
    dialogue_recovery_failures: int = 0
    last_incoming_call_check_at: float = -999.0
    next_social_popup_check_at: float = -999.0
    blurred_rod_occluded_streak: int = 0
    next_blurred_recovery_at: float = -999.0
    hidden_hud_miss_streak: int = 0
    hidden_hud_diag_logged: bool = False
    retract_attempts: int = 0


@dataclass(frozen=True)
class _FishAttemptOutcome:
    status: Literal["caught", "cancelled", "retry_route", "miss", "stop", "stopped", "network_recovered", "network_failed"]
    cancel_reason: str | None = None


@dataclass(frozen=True)
class _ShoreApproachResult:
    target: FishShadow | None
    frame: Frame
    keys: tuple[str, ...]
    moved_pulses: int
    cum_dx: float
    cum_dy: float
    hit_airwall: bool


def _measure_ground_shift_px(prev_frame: Frame, cur_frame: Frame) -> tuple[float, float]:
    """Measure signed world shift `(dx, dy)` in 1280×720 px via phase correlation (excluding HUD & player)."""
    if prev_frame.ndim < 2 or cur_frame.ndim < 2 or prev_frame.shape[:2] != cur_frame.shape[:2]:
        return (0.0, 0.0)
    h, w = prev_frame.shape[:2]
    y0, y1 = int(round(h * 120.0 / 720.0)), int(round(h * 600.0 / 720.0))
    x0, x1 = int(round(w * 200.0 / 1280.0)), int(round(w * 1080.0 / 1280.0))
    if y1 <= y0 + 20 or x1 <= x0 + 20:
        return (0.0, 0.0)

    def _prep(img: Frame) -> npt.NDArray[np.float32]:
        crop = img[y0:y1, x0:x1]
        gray = cv2.cvtColor(crop, cv2.COLOR_BGR2GRAY) if crop.ndim == 3 else crop
        small = cv2.resize(gray, (440, 240), interpolation=cv2.INTER_AREA).astype(np.float32)
        # Mask out the center player body so running-in-place leg/hair animation doesn't read as motion.
        med = float(np.median(small))
        small[92:182, 182:258] = med
        return small

    p1 = _prep(prev_frame)
    p2 = _prep(cur_frame)
    win = cv2.createHanningWindow((440, 240), cv2.CV_32F)
    (sx, sy), response = cv2.phaseCorrelate(p1, p2, window=win)
    if not (math.isfinite(sx) and math.isfinite(sy)) or response < 0.05:
        return (0.0, 0.0)
    scale_x = float(x1 - x0) / 440.0 * (1280.0 / max(1, w))
    scale_y = float(y1 - y0) / 240.0 * (720.0 / max(1, h))
    return (float(sx) * scale_x, float(sy) * scale_y)


# Empirical cast-reach envelope around PLAYER_TILE_CENTER_XY (640x450 in the 1280x720 reference),
# fitted on logged pond attempts: the cast reticle reaches |dx| ~500 at dy>=0 (abreast /
# behind), ~480 for dy -50..0, only ~355 when the fish is >50px ahead (screen up), and only
# ~310-360 on the far side (opposite the locked water side). Cast attempts beyond these were
# mostly out_of_range/timeout; the gate makes the character walk on until the fish drifts
# abreast where the ellipse is largest instead of holding a failed aim for 4-6 s.
INLAND_REACH_ANCHOR_X: float = 640.0
INLAND_REACH_ANCHOR_Y: float = 450.0


def _inland_cast_reach_limit_px(dy: float, *, opposite_side: bool = False) -> float:
    if opposite_side:
        return 330.0 if dy < 0.0 else 360.0
    if dy < -50.0:
        return max(220.0, 365.0 - (-dy - 50.0) * 0.35)
    if dy < 0.0:
        return 480.0
    if dy < 50.0:
        return 515.0
    if dy < 120.0:
        return 535.0
    return 515.0


def _inland_cast_reachable(
    fish: FishShadow,
    *,
    water_side: int = 0,
    frame_size: tuple[int, int] = (1280, 720),
) -> bool:
    """Gate a cast using the empirical 1280x720 envelope, scaled to the live frame."""
    fw, fh = max(1, int(frame_size[0])), max(1, int(frame_size[1]))
    sx, sy = fw / 1280.0, fh / 720.0
    dx = (float(fish.cx) - INLAND_REACH_ANCHOR_X * sx) / sx
    dy = (float(fish.cy) - INLAND_REACH_ANCHOR_Y * sy) / sy
    opposite = False
    if water_side < 0 and dx > 0.0:
        opposite = True
    elif water_side > 0 and dx < 0.0:
        opposite = True
    elif water_side == 0:
        dx = abs(dx)
    return abs(dx) <= _inland_cast_reach_limit_px(dy, opposite_side=opposite)


def _hold_keys_pulse(adapter: ForegroundInput, keys: tuple[str, ...], duration_s: float) -> None:
    """Simultaneously hold 1–2 logical movement bindings for `duration_s`, always releasing cleanly."""
    if not keys or duration_s <= 0.0:
        return
    adapter.check()
    bindings = [adapter.bindings.get(k) for k in keys]
    held: list[Binding] = []
    try:
        for b in bindings:
            adapter._down(b)
            held.append(b)
        adapter.wait(duration_s, restore=False)
    finally:
        for b in reversed(held):
            release_binding(adapter, b)


def _choose_shore_approach_keys(
    target: FishShadow,
    water_mask: Frame | None = None,
) -> tuple[str, ...]:
    """Choose logical W/A/S/D key(s) pointing from player `(640, 450)` toward the nearest water edge of `target`."""
    aim_x, aim_y = float(target.cx), float(target.cy)
    if water_mask is not None and water_mask.ndim >= 2 and water_mask.size > 0:
        h, w = water_mask.shape[:2]
        for i in range(1, 25):
            t = i / 25.0
            rx = 640.0 + (aim_x - 640.0) * t
            ry = 450.0 + (aim_y - 450.0) * t
            ix = max(0, min(w - 1, int(round(rx * w / 1280.0))))
            iy = max(0, min(h - 1, int(round(ry * h / 720.0))))
            if water_mask[iy, ix] > 0:
                aim_x, aim_y = rx, ry
                break

    dx = aim_x - 640.0
    dy = aim_y - 450.0
    keys: list[str] = []
    if dx < -65.0:
        keys.append("left")
    elif dx > 65.0:
        keys.append("right")
    if dy < -125.0:
        # When stepping sideways already reaches the adjacent bank, avoid stepping forward
        # prematurely so lower/beside fish do not scroll off the bottom of the frame.
        if (not keys) or (dy < -165.0 and abs(dy) > abs(dx) * 0.75):
            keys.append("forward")
    elif dy > 105.0:
        keys.append("backward")
    if not keys:
        if abs(dx) >= abs(dy):
            keys.append("left" if dx < 0.0 else "right")
        else:
            keys.append("forward" if dy <= 0.0 else "backward")
    return tuple(keys)


def _measure_shore_distance_px(
    target_xy: tuple[float, float],
    water_mask: Frame | None,
    *,
    player_xy: tuple[float, float] = (640.0, 450.0),
) -> float | None:
    """Measure 1280×720 pixel distance from `player_xy` to the first water pixel along the ray to `target_xy`."""
    if water_mask is None or water_mask.ndim < 2 or water_mask.size == 0:
        return None
    h, w = water_mask.shape[:2]
    px, py = float(player_xy[0]), float(player_xy[1])
    tx, ty = float(target_xy[0]), float(target_xy[1])
    total = math.hypot(tx - px, ty - py)
    if total < 1.0:
        return 0.0
    for i in range(1, 33):
        t = i / 32.0
        rx = px + (tx - px) * t
        ry = py + (ty - py) * t
        ix = max(0, min(w - 1, int(round(rx * w / 1280.0))))
        iy = max(0, min(h - 1, int(round(ry * h / 720.0))))
        if water_mask[iy, ix] > 0:
            return total * t
    return None


def _approach_shore_airwall(
    runtime: Runtime,
    adapter: ForegroundInput,
    target: FishShadow,
    frame: Frame,
    *,
    detect_fish: FishDetectorFn,
    plan_line_fn: PlanLineFn,
    target_quality: str,
    skip_zones: list[SkipZone],
    water_mask: Frame | None = None,
    segment_frame: Callable[[Frame], InlandSegResult | None] | None = None,
) -> _ShoreApproachResult:
    """Walk toward the fish/water until bumped against the shoreline air-wall, then reacquire the fish."""
    init_shore_dist = _measure_shore_distance_px((target.cx, target.cy), water_mask)
    if init_shore_dist is not None:
        if init_shore_dist <= SHORE_ALREADY_AT_EDGE_PX:
            return _ShoreApproachResult(target, frame, (), 0, 0.0, 0.0, True)
    elif target.dist_to_player <= SHORE_APPROACH_CLOSE_FISH_PX:
        return _ShoreApproachResult(target, frame, (), 0, 0.0, 0.0, False)

    keys = _choose_shore_approach_keys(target, water_mask=water_mask)
    prev_frame = frame
    exp_x, exp_y = float(target.cx), float(target.cy)
    cum_dx = 0.0
    cum_dy = 0.0
    moved_pulses = 0
    stall_streak = 0
    hit_airwall = False

    for pulse_idx in range(SHORE_APPROACH_MAX_PULSES):
        if runtime.stopped:
            return _ShoreApproachResult(None, prev_frame, keys, moved_pulses, cum_dx, cum_dy, hit_airwall)
        dur = SHORE_APPROACH_FIRST_PULSE_S if pulse_idx == 0 else SHORE_APPROACH_PULSE_S
        _hold_keys_pulse(adapter, keys, dur)
        runtime.sleep(SHORE_APPROACH_SETTLE_S)
        cur_frame = runtime.capture()
        if cur_frame is None:
            break
        sdx, sdy = _measure_ground_shift_px(prev_frame, cur_frame)
        step_dist = math.hypot(sdx, sdy)
        prev_frame = cur_frame
        cum_dx += sdx
        cum_dy += sdy
        exp_x += sdx
        exp_y += sdy
        if step_dist < SHORE_AIRWALL_STALL_PX:
            stall_streak += 1
            at_water_edge = False
            if moved_pulses >= 1 and segment_frame is not None:
                seg_now = segment_frame(cur_frame)
                wm_now = seg_now.water_mask if (seg_now is not None and seg_now.water_px >= 2000) else None
                cur_shore_dist = _measure_shore_distance_px((exp_x, exp_y), wm_now)
                at_water_edge = cur_shore_dist is not None and cur_shore_dist <= SHORE_ALREADY_AT_EDGE_PX
            # Pulse 0 often spends most of its duration turning the character 90° from the white-line
            # heading toward the pond; require a confirming stall (or confirmed water-edge contact after
            # already stepping) so we don't falsely abort while still standing on the white line.
            if stall_streak >= SHORE_AIRWALL_CONFIRM_STREAK or at_water_edge:
                hit_airwall = True
                break
            continue
        stall_streak = 0
        moved_pulses += 1
        plan = plan_line_fn(cur_frame)
        if not plan.found or plan.dist_to_line_px > SHORE_APPROACH_MAX_LINE_DIST_PX:
            break
        if math.hypot(cum_dx, cum_dy) >= SHORE_APPROACH_MAX_DISPLACEMENT_PX:
            break
        if water_mask is None and math.hypot(exp_x - 640.0, exp_y - 450.0) <= SHORE_APPROACH_CLOSE_FISH_PX:
            break

    if moved_pulses > 0 or hit_airwall:
        runtime.sleep(0.08)
        settled = runtime.capture()
        if settled is not None:
            prev_frame = settled
        if cum_dx != 0.0 or cum_dy != 0.0:
            skip_zones[:] = shift_skip_zones(
                skip_zones, shift_dx=cum_dx, shift_dy=cum_dy, now=task_time.monotonic()
            )
        wall_note = "已贴近水边空气墙" if hit_airwall else f"已向水边靠拢 {moved_pulses} 步"
        runtime.log(f"{wall_note}（累计位移 {int(round(math.hypot(cum_dx, cum_dy)))}px），准备瞄准抛竿。", detail=True)

    fishes = filter_castable_inland_fishes(
        detect_fish(prev_frame),
        target_quality=target_quality,
        skip_zones=skip_zones,
        now=task_time.monotonic(),
    )
    matched = match_fish_shadow(fishes, (exp_x, exp_y), max_distance=185.0, is_gold=target.is_gold)
    if matched is None and fishes:
        ready = [f for f in fishes if is_ready_to_cast_inland(f)]
        matched = ready[0] if ready else fishes[0]
    return _ShoreApproachResult(matched, prev_frame, keys, moved_pulses, cum_dx, cum_dy, hit_airwall)


def _return_to_white_line(
    runtime: Runtime,
    adapter: ForegroundInput,
    approach: _ShoreApproachResult,
    *,
    plan_line_fn: PlanLineFn,
    skip_zones: list[SkipZone],
) -> None:
    """Step cleanly back toward the white line after leaving it to fish from the shoreline air-wall."""
    if (
        runtime.stopped
        or not approach.keys
        or (approach.moved_pulses <= 0 and math.hypot(approach.cum_dx, approach.cum_dy) < 15.0)
    ):
        return
    frame = runtime.capture()
    if frame is None:
        return
    plan = plan_line_fn(frame)
    if plan.found and plan.dist_to_line_px <= SHORE_RETURN_DONE_LINE_DIST_PX:
        return

    back_keys = tuple(_OPPOSITE_MOVE_KEY[k] for k in approach.keys if k in _OPPOSITE_MOVE_KEY)
    if not back_keys:
        return
    max_pulses = min(SHORE_APPROACH_MAX_PULSES + 1, max(2, approach.moved_pulses + 2))
    prev_frame = frame
    cum_dx = 0.0
    cum_dy = 0.0
    stall_streak = 0
    for pulse_idx in range(max_pulses):
        if runtime.stopped:
            break
        dur = SHORE_RETURN_FIRST_PULSE_S if pulse_idx == 0 else SHORE_RETURN_PULSE_S
        _hold_keys_pulse(adapter, back_keys, dur)
        runtime.sleep(SHORE_APPROACH_SETTLE_S)
        nxt = runtime.capture()
        if nxt is None:
            break
        sdx, sdy = _measure_ground_shift_px(prev_frame, nxt)
        prev_frame = nxt
        cum_dx += sdx
        cum_dy += sdy
        nxt_plan = plan_line_fn(nxt)
        if nxt_plan.found and nxt_plan.dist_to_line_px <= SHORE_RETURN_DONE_LINE_DIST_PX:
            break
        if math.hypot(sdx, sdy) < SHORE_AIRWALL_STALL_PX:
            stall_streak += 1
            if stall_streak >= SHORE_AIRWALL_CONFIRM_STREAK:
                break
        else:
            stall_streak = 0
    if cum_dx != 0.0 or cum_dy != 0.0:
        skip_zones[:] = shift_skip_zones(
            skip_zones, shift_dx=cum_dx, shift_dy=cum_dy, now=task_time.monotonic()
        )


FishDetectorFn = Callable[[Frame], list[FishShadow]]
PlanLineFn = Callable[[Frame], LineContour2DPlan]
RouteEndMode = Literal["turnaround", "stop"]


def _normalize_route_end_mode(raw: object) -> RouteEndMode:
    val = str(raw or "turnaround").strip().lower()
    return "stop" if val == "stop" else "turnaround"


def _timed_stop_label(stop_ctrl: FishingStopController) -> str:
    if stop_ctrl.timed_stop() == "no_catch_reached":
        return stop_ctrl.no_catch_reason_label()
    return stop_ctrl.duration_reason_label()


class _ContinuousLinePatrol:
    """Continuous `W` + Pure Pursuit + smart `Shift` sprint controller for white-line routes."""

    def __init__(
        self,
        *,
        plan_fn: PlanLineFn = plan_white_line_contour_2d,
        camera_move_fn: Callable[..., object] | None = None,
        sunrise_h: float = GAME_DEFAULT_SUNRISE_H,
        sunset_h: float = GAME_DEFAULT_SUNSET_H,
        dead_end_confirm_ticks: int = DEAD_END_CONFIRM_TICKS,
    ) -> None:
        self._plan_fn = plan_fn
        self._cam = (lambda *a, **kw: relative_camera(*a, **kw)) if camera_move_fn is None else camera_move_fn
        self._sunrise_h: float = float(sunrise_h)
        self._sunset_h: float = float(sunset_h)
        self._dead_end_confirm_ticks: int = max(1, int(dead_end_confirm_ticks))
        self.walking: bool = False
        self.walk_seconds: float = 0.0
        self.last_bearing_deg: float = 0.0
        self.straight_ticks: int = 0
        self.missing_ticks: int = 0
        self.dead_end_ticks: int = 0
        self.turnaround_streak: int = 0
        self.last_sprint_toggle_at: float = -999.0
        self.last_sprint_stop_at: float = -999.0
        self.last_sprint_frame: Frame | None = None
        self.currently_sprinting: bool = False
        self.pivot_lock_sign: int = 0
        self._pivot_lock_ticks: int = 0
        self._pivot_cum_dx: int = 0
        # Anti-oscillation state for in-place camera pivots (inland patrol).
        self._pivot_prev_episode_sign: int = 0
        self._pivot_prev_episode_at: float = -999.0
        self._pivot_flip_times: list[float] = []
        self._pivot_cooldown_until: float = 0.0
        self._osc_guard_until: float = 0.0
        self._osc_guard_sign: int = 0
        self._osc_guard_logged_at: float = -999.0
        self.water_edge_mode: bool = False
        self.source_label: str = "白线"
        self.using_white_fallback: bool = False
        self._water_log_tick: int = 0
        # Stuck guard state.
        self._sprint_fail_streak: int = 0
        self._stuck_rescue_count: int = 0
        self._last_stuck_rescue_at: float = -999.0

    def reset_stuck_state(self) -> None:
        """Clear transient turn/sprint/stall guards after a watchdog recovery."""
        self.pivot_lock_sign = 0
        self._pivot_lock_ticks = 0
        self._pivot_cum_dx = 0
        self._pivot_cooldown_until = 0.0
        self._osc_guard_until = 0.0
        self._osc_guard_sign = 0
        self._pivot_flip_times = []
        self._sprint_fail_streak = 0
        self._stuck_rescue_count = 0
        self.missing_ticks = 0
        self.straight_ticks = 0

    @property
    def grid_steps(self) -> int:
        return int(round(self.walk_seconds / STEP_UNIT_S))

    def refresh_lighting(self) -> LineLight:
        light = line_light(game_hour_now(), self._sunrise_h, self._sunset_h)
        set_line_light(light)
        return light

    def start_walk(self, adapter: ForegroundInput) -> None:
        if self.walking:
            return
        adapter.check()
        adapter._down(adapter.bindings.get("forward"))
        self.walking = True

    def stop_walk(self, adapter: ForegroundInput) -> None:
        if not self.walking:
            return
        release_binding(adapter, adapter.bindings.get("forward"))
        self.walking = False

    def sync_sprint(
        self,
        runtime: Runtime,
        adapter: ForegroundInput,
        frame: Frame,
        now: float,
        *,
        want: bool,
        reason: str = "",
    ) -> bool:
        if runtime.stopped or frame is self.last_sprint_frame:
            return False
        sprinting_now = _safe_is_sprinting(frame)
        self.currently_sprinting = sprinting_now
        if sprinting_now == want:
            if want:
                # Real sprint state is visible -> the character is moving; clear stuck counters.
                self._sprint_fail_streak = 0
                self._stuck_rescue_count = 0
            return False
        if want and (now - self.last_sprint_toggle_at) < 0.9:
            return False
        if (not want) and (now - self.last_sprint_stop_at) < 0.40:
            return False
        if not adapter.foreground():
            return False

        sprint_b = adapter.bindings.get("sprint")
        bind = sprint_b if sprint_b.kind == "key" else _LSHIFT_BINDING
        adapter._down(bind)
        try:
            wall_time.sleep(0.04)
        finally:
            release_binding(adapter, bind)
        self.last_sprint_frame = frame
        self.last_sprint_toggle_at = now
        if not want:
            self.last_sprint_stop_at = now
        self.currently_sprinting = want
        if want:
            # Count every Shift press that still did not produce visible sprint on the next
            # frames; only presses (not cooldown waits) increment the streak.
            self._sprint_fail_streak += 1
        reason_txt = f"（{reason}）" if reason else ""
        runtime.log(f"鱼塘沿线巡逻自动{'开启' if want else '退出'}奔跑{reason_txt}。", detail=True)
        return True

    def restore_pitch_quick(self, runtime: Runtime, adapter: ForegroundInput) -> None:
        # Aiming pans/tilts the camera; 1x200 left residual pitch now and then, which
        # broke the screen-space bank plan (character pressed forward into the pond edge for 5
        # minutes). Restore the proven 3x180 top-down reset after every catch/cancel.
        pitch_to_top_down(runtime, adapter, steps=3, dy_step=180, camera_move_fn=self._cam)

    def startup(
        self,
        runtime: Runtime,
        adapter: ForegroundInput,
        *,
        align_camera: bool,
    ) -> tuple[bool, str, Frame | None, LineLight]:
        light = self.refresh_lighting()
        pitch_to_top_down(runtime, adapter, camera_move_fn=self._cam)
        if runtime.stopped:
            return (False, "stopped", None, light)
        frame = runtime.capture()
        if frame is None:
            return (False, "empty_frame", None, light)
        ensure_walk_mode(runtime, adapter, frame)

        plan = self._plan_fn(frame)
        # If starting sideways or at a dead end, smoothly rotate up to 360° to lock onto a forward ribbon.
        if (not plan.found or plan.at_dead_end or abs(plan.bearing_deg) > 40.0) and align_camera:
            scanned = 0
            self.pivot_lock_sign = (
                (1 if plan.bearing_deg >= 0.0 else -1)
                if (plan.found and not plan.at_dead_end and abs(plan.bearing_deg) > 40.0)
                else 1
            )
            self._pivot_lock_ticks = 0
            while scanned < 24 and not runtime.stopped:
                if plan.found and not plan.at_dead_end and abs(plan.bearing_deg) <= 22.0 and plan.reach_px >= 90.0:
                    break
                if plan.found and not plan.at_dead_end:
                    dx = int(max(-240, min(240, round(plan.bearing_deg * 8.5))))
                    if self.pivot_lock_sign != 0 and abs(plan.bearing_deg) > 40.0 and dx * self.pivot_lock_sign < 0:
                        dx = self.pivot_lock_sign * max(160, abs(dx))
                    if abs(dx) < 30:
                        dx = 30 if plan.bearing_deg >= 0.0 else -30
                else:
                    dx = 210 * (self.pivot_lock_sign if self.pivot_lock_sign != 0 else 1)
                self._cam(runtime.controller, dx, 0)
                runtime.sleep(0.07)
                scanned += 1
                nxt = runtime.capture()
                if nxt is None:
                    return (False, "empty_frame", None, light)
                frame = nxt
                plan = self._plan_fn(frame)
            self.pivot_lock_sign = 0
            self._pivot_lock_ticks = 0
            pitch_to_top_down(runtime, adapter, steps=2, dy_step=160, camera_move_fn=self._cam)

        if not plan.found or plan.at_dead_end:
            if self.water_edge_mode and not self.using_white_fallback:
                runtime.log(
                    "未在角色前方识别到可跟随的水域岸线（也未能回退到白线）。水岸寻路依靠识别"
                    "水面后向岸内偏移约 "
                    f"{WATER_EDGE_STANDOFF_PX:.0f}px 作为行走线；请站在鱼塘岸边的巡逻路上、"
                    "确认镜头能看到水面与岸线后重试。"
                )
            else:
                runtime.log(
                    "未在角色脚下找到白线。鱼塘自动钓鱼需要在鱼塘岸边铺设「耕种土路」并在路中间印上"
                    "「印花 → 绿茵场」白线（可铺成环湖闭环，也可沿湖岸铺成往返折返线）；"
                    "请站在白线上并确认前方一段不被树冠挡住后重试。"
                )
            return (False, "no_start_line", frame, light)
        if not align_camera and abs(plan.bearing_deg) > 45.0:
            runtime.log(f"巡逻路线（{self.source_label}）没有朝屏幕上方延伸，且未开启自动转镜头：请把镜头转到路线朝前的方向再启动。")
            return (False, "no_camera", frame, light)

        self.last_bearing_deg = plan.bearing_deg
        return (True, "", frame, light)

    def step(
        self,
        runtime: Runtime,
        adapter: ForegroundInput,
        frame: Frame,
        plan: LineContour2DPlan,
        *,
        now: float,
        align_camera: bool,
        loop_at_end: bool,
        has_fish_candidate: bool,
        enable_sprint: bool,
        tick_s: float = PATROL_TICK_S,
    ) -> tuple[Literal["moved", "pivoted", "turned_around", "route_end", "corner_needs_camera", "line_lost"], float]:
        """Execute one continuous Pure Pursuit step; returns `(status, approx_forward_px)`."""
        if plan.at_dead_end:
            self.pivot_lock_sign = 0
            self._pivot_lock_ticks = 0
            self._pivot_cum_dx = 0
            if self.dead_end_ticks == 0:
                runtime.log("【巡逻】白线前方到达尽头，停步确认（可能触发掉头）。", detail=True)
            self.dead_end_ticks += 1
            self.straight_ticks = 0
            self.sync_sprint(runtime, adapter, frame, now, want=False, reason="白线尽头")
            if self.dead_end_ticks < self._dead_end_confirm_ticks:
                self.stop_walk(adapter)
                runtime.sleep(0.06)
                return ("pivoted", 0.0)
            self.stop_walk(adapter)
            if loop_at_end:
                if not align_camera:
                    return ("corner_needs_camera", 0.0)
                if self.turnaround_streak >= MAX_TURNAROUND_STREAK:
                    return ("route_end", 0.0)
                self.turnaround_streak += 1
                self.dead_end_ticks = 0
                self.missing_ticks = 0
                self.last_bearing_deg = 0.0
                runtime.log("已到达白线终点，平滑旋转 180° 掉头沿白线往返巡逻。", detail=True)
                smooth_white_line_turnaround(
                    runtime,
                    adapter,
                    plan_fn=self._plan_fn,
                    camera_move_fn=self._cam,
                )
                return ("turned_around", 0.0)
            return ("route_end", 0.0)

        self.dead_end_ticks = 0
        if not plan.found:
            self.pivot_lock_sign = 0
            self._pivot_lock_ticks = 0
            self._pivot_cum_dx = 0
            self.missing_ticks += 1
            if self.missing_ticks == 1:
                if self.water_edge_mode:
                    runtime.log("【水岸巡逻】前方水域岸线暂未锁定（水域分割缺口或遮挡），先停步观察再小幅摆头找岸线。", detail=True)
                else:
                    runtime.log("【巡逻】前方白线丢失，开始原地小幅摆头找线。", detail=True)
            self.straight_ticks = 0
            self.sync_sprint(runtime, adapter, frame, now, want=False, reason="路线丢失")
            if self.water_edge_mode:
                # Never walk blind toward unknown ground (the pond lies right beside the bank):
                # hold position, wait for the next frame, then peek left/right.
                self.stop_walk(adapter)
                if self.missing_ticks <= 6:
                    runtime.sleep(0.07)
                    return ("pivoted", 0.0)
                if align_camera and self.missing_ticks <= 10:
                    peek_dx = 110 if (self.missing_ticks % 2 == 1) else -140
                    self._cam(runtime.controller, peek_dx, 0)
                    runtime.sleep(0.07)
                    return ("pivoted", 0.0)
                if self.missing_ticks > MAX_MISSING_LINE_TICKS:
                    return ("line_lost", 0.0)
                runtime.sleep(0.06)
                return ("pivoted", 0.0)
            if self.missing_ticks <= 6:
                self.start_walk(adapter)
                adapter.wait(tick_s, restore=False)
                self.walk_seconds += tick_s
                return ("moved", 26.0)
            self.stop_walk(adapter)
            if align_camera and self.missing_ticks <= 10:
                peek_dx = 110 if (self.missing_ticks % 2 == 1) else -140
                self._cam(runtime.controller, peek_dx, 0)
                runtime.sleep(0.07)
                return ("pivoted", 0.0)
            if self.missing_ticks > MAX_MISSING_LINE_TICKS:
                return ("line_lost", 0.0)
            runtime.sleep(0.06)
            return ("pivoted", 0.0)

        self.missing_ticks = 0
        if plan.reach_px >= 120.0:
            self.turnaround_streak = 0

        need_pivot, yaw_dx = white_line_steer_step(plan.bearing_deg, self.last_bearing_deg)
        prev_bearing_deg = self.last_bearing_deg
        self.last_bearing_deg = plan.bearing_deg
        if need_pivot:
            if not align_camera:
                self.pivot_lock_sign = 0
                self._pivot_lock_ticks = 0
                self._pivot_cum_dx = 0
                self.stop_walk(adapter)
                return ("corner_needs_camera", 0.0)
            # After an exhausted pivot sweep, hold position briefly and re-plan instead of
            # immediately picking a blind new direction.
            if now < self._pivot_cooldown_until:
                self.stop_walk(adapter)
                self.sync_sprint(runtime, adapter, frame, now, want=False, reason="转向冷却")
                runtime.sleep(0.08)
                return ("pivoted", 0.0)
            if getattr(plan, "search_turn", False):
                # An in-place water-edge search turn must follow the planner's
                # loop-preserving sign, even if a previous corner pivot left the lock pointing
                # the opposite way. Otherwise the two fight: the step forces the old locked
                # direction ("方位变号…保持锁定方向"), the planner keeps returning ±88/±176, and
                # it burns the full 14-frame budget before recovering.
                desired_sign = 1 if plan.bearing_deg >= 0.0 else -1
                if self.pivot_lock_sign not in (0, desired_sign):
                    self.pivot_lock_sign = 0
                    self._pivot_lock_ticks = 0
                    self._pivot_cum_dx = 0
                self._osc_guard_until = 0.0
            if self.pivot_lock_sign == 0:
                if now < self._osc_guard_until and self._osc_guard_sign != 0:
                    start_sign = self._osc_guard_sign
                else:
                    start_sign = 1 if plan.bearing_deg >= 0.0 else -1
                # Detect repeated alternating pivot episodes inside a short window: this is the
                # "route line lies abeam / corner overshoot" limit cycle where the planner flips
                # between the two arms (e.g. -82° <-> +65°) and the camera swings left-right.
                if (
                    self._pivot_prev_episode_sign not in (0, start_sign)
                    and (now - self._pivot_prev_episode_at) <= 3.0
                ):
                    self._pivot_flip_times.append(now)
                    self._pivot_flip_times = [t for t in self._pivot_flip_times if now - t <= 4.0]
                    if len(self._pivot_flip_times) >= 2:
                        self._osc_guard_until = now + 3.0
                        self._osc_guard_sign = start_sign
                        if now - self._osc_guard_logged_at >= 1.5:
                            self._osc_guard_logged_at = now
                            runtime.log(
                                f"【巡逻转向】检测到镜头来回摆（方位反复变号，最近 {len(self._pivot_flip_times)} 次），"
                                f"临时锁定单方向转向（{'向右' if start_sign > 0 else '向左'}，步幅收敛）抑制摆动。",
                                detail=True,
                            )
                self._pivot_prev_episode_sign = start_sign
                self._pivot_prev_episode_at = now
                self.pivot_lock_sign = start_sign
                self._pivot_lock_ticks = 0
                self._pivot_cum_dx = 0
            self._pivot_lock_ticks += 1
            raw_sign = 1 if yaw_dx >= 0 else -1
            direction_mismatch = raw_sign != self.pivot_lock_sign
            if self._pivot_lock_ticks == 1:
                tag = "【水岸拐角】" if self.water_edge_mode else "【巡逻转向】"
                runtime.log(
                    f"{tag}{self.source_label}走向 {prev_bearing_deg:+.0f}° → {plan.bearing_deg:+.0f}°，"
                    f"停步原地转镜头（yaw_dx={yaw_dx}，锁定方向={'右' if self.pivot_lock_sign > 0 else '左'}）。",
                    detail=True,
                )
                self._sprint_fail_streak = 0
            elif direction_mismatch and self._pivot_lock_ticks <= 4:
                runtime.log(
                    f"【巡逻转向】方位变号（{plan.bearing_deg:+.0f}°）但保持锁定方向"
                    f"{'向右' if self.pivot_lock_sign > 0 else '向左'}继续转（第 {self._pivot_lock_ticks} 帧）。",
                    detail=True,
                )
            # Keep ONE rotation direction for the whole pivot episode. Re-locking to the opposite
            # sign on a planner arm flip / overshoot is what produced the left-right camera swing.
            # Cap the step while abeam/mismatched or in the oscillation guard so we stop near the
            # aligned heading instead of overshooting past it.
            step_mag = abs(yaw_dx)
            if direction_mismatch or abs(plan.bearing_deg) >= 70.0 or now < self._osc_guard_until:
                step_mag = min(step_mag, 170)
            step_mag = max(150, step_mag)
            yaw_dx = self.pivot_lock_sign * step_mag
            self._pivot_cum_dx += step_mag
            # Hard budget (~1 full circle at low sensitivity): pause and re-seek instead of
            # spinning forever if the planner cannot resolve the line (corner/occlusion).
            if self._pivot_lock_ticks >= 14 or self._pivot_cum_dx >= 3000:
                runtime.log(
                    f"【巡逻转向】连续转向 {self._pivot_lock_ticks} 帧（{self._pivot_cum_dx}px）仍未对准，"
                    "暂停转向并重新找线。",
                    detail=True,
                )
                self.pivot_lock_sign = 0
                self._pivot_lock_ticks = 0
                self._pivot_cum_dx = 0
                self._pivot_cooldown_until = now + 0.45
            self.stop_walk(adapter)
            self.straight_ticks = 0
            self.sync_sprint(runtime, adapter, frame, now, want=False, reason="转弯/转向")
            self._cam(runtime.controller, yaw_dx, 0)
            runtime.sleep(0.055)
            return ("pivoted", 0.0)

        if abs(plan.bearing_deg) <= 38.0:
            self.pivot_lock_sign = 0
            self._pivot_lock_ticks = 0
            self._pivot_cum_dx = 0

        self.start_walk(adapter)
        if (
            abs(plan.bearing_deg) <= 10.0
            and abs(plan.preview_bearing_deg) <= 16.0
            and plan.dist_to_line_px <= 75.0
            and plan.reach_px >= 235.0
        ):
            self.straight_ticks += 1
        else:
            self.straight_ticks = 0

        want_sprint = enable_sprint and should_white_line_sprint(
            walking=self.walking,
            plan=plan,
            has_fish_candidate=has_fish_candidate,
            turn_in_place=False,
            stall_ticks=0,
            currently_sprinting=self.currently_sprinting,
            straight_ticks=self.straight_ticks,
        )
        if want_sprint:
            sprint_reason = "直道无障碍"
        elif not enable_sprint:
            sprint_reason = "疾跑关闭/冷却抑制中"
        elif has_fish_candidate:
            sprint_reason = "有鱼影候选"
        else:
            sprint_reason = "弯道/非直道"
        self.sync_sprint(runtime, adapter, frame, now, want=want_sprint, reason=sprint_reason)
        if (
            self.water_edge_mode
            and want_sprint
            and self._sprint_fail_streak >= STUCK_SPRINT_FAIL_STREAK
            and (now - self._last_stuck_rescue_at) >= STUCK_RESCUE_COOLDOWN_S
        ):
            self._last_stuck_rescue_at = now
            self._stuck_rescue_count += 1
            runtime.log(
                f"【巡逻防卡】连续 {self._sprint_fail_streak} 次尝试开启奔跑都未进入奔跑状态"
                f"（直道无拐角、疑似被岸边障碍/镜头残留顶住）；停步完整复位俯视镜头并后退脱困"
                f"（第 {self._stuck_rescue_count}/{STUCK_MAX_RESCUES} 次）。",
                detail=True,
            )
            self.stop_walk(adapter)
            self.sync_sprint(runtime, adapter, frame, now, want=False, reason="防卡脱困")
            self.straight_ticks = 0
            self._sprint_fail_streak = 0
            pitch_to_top_down(runtime, adapter, steps=4, dy_step=200, camera_move_fn=self._cam)
            _hold_keys_pulse(adapter, ("backward",), 0.35)
            runtime.sleep(0.05)
            if self._stuck_rescue_count >= STUCK_MAX_RESCUES:
                runtime.log(
                    f"【巡逻防卡】连续 {STUCK_MAX_RESCUES} 次脱困仍未恢复移动，"
                    "按路线丢失提前结束本轮，避免空等 5 分钟。",
                    detail=True,
                )
                return ("line_lost", 0.0)
            return ("pivoted", 0.0)
        if yaw_dx != 0 and align_camera:
            self._cam(runtime.controller, yaw_dx, 0)
        if self.water_edge_mode:
            self._water_log_tick += 1
            if self._water_log_tick % 50 == 0:
                mode_zh = "白线回退" if self.using_white_fallback else "水岸寻路"
                runtime.log(
                    f"【水岸巡逻】模式={mode_zh} 岸线方位={plan.bearing_deg:+.1f}° "
                    f"预览={plan.preview_bearing_deg:+.1f}° 离线={plan.dist_to_line_px:.0f}px "
                    f"前向可达={plan.reach_px:.0f}px 岸边带={plan.mask_px}px "
                    f"{'奔跑' if self.currently_sprinting else '步行'}。",
                    detail=True,
                )
        adapter.wait(tick_s, restore=False)
        self.walk_seconds += tick_s
        approx_px = 52.0 if self.currently_sprinting else 30.0
        return ("moved", approx_px)

    def close(self, adapter: ForegroundInput) -> None:
        self.stop_walk(adapter)
        set_line_light(LineLight())


def _confirm_inland_fish(
    runtime: Runtime,
    candidate: FishShadow,
    detect_fish: FishDetectorFn,
    *,
    target_quality: str,
    skip_zones: list[SkipZone],
) -> tuple[FishShadow, Frame] | None:
    """Confirm a candidate fish shadow on a second settled frame without turning the camera."""
    runtime.sleep(FISH_CONFIRM_SETTLE_S)
    if runtime.stopped:
        return None
    frame2 = runtime.capture()
    if frame2 is None:
        return None
    fishes2 = filter_castable_inland_fishes(
        detect_fish(frame2),
        target_quality=target_quality,
        skip_zones=skip_zones,
        now=task_time.monotonic(),
    )
    matched = match_fish_shadow(
        fishes2,
        (candidate.cx, candidate.cy),
        max_distance=FISH_CONFIRM_MATCH_PX,
        is_gold=candidate.is_gold,
    )
    if matched is None:
        return None
    if not _inland_confirm_match_ok(candidate, matched):
        drift = math.hypot(matched.cx - candidate.cx, matched.cy - candidate.cy)
        runtime.log(
            f"鱼影二次确认偏离可抛范围：候选=({int(candidate.cx)},{int(candidate.cy)}) "
            f"距={candidate.dist_to_player:.0f}px cy={int(candidate.cy)} → "
            f"确认=({int(matched.cx)},{int(matched.cy)}) 距={matched.dist_to_player:.0f}px "
            f"cy={int(matched.cy)} 漂移={drift:.0f}px，不确认该目标。",
            detail=True,
        )
        return None
    return (matched, frame2)


def _inland_confirm_match_ok(candidate: FishShadow, matched: FishShadow) -> bool:
    """B-plan: a confirmed target must stay in the cast band (unless only nudged at a band edge)."""
    if is_ready_to_cast_inland(
        matched, water_mask=None, distance_tolerance=INLAND_CONFIRM_READY_TOLERANCE,
    ):
        return True
    drift = math.hypot(matched.cx - candidate.cx, matched.cy - candidate.cy)
    return drift <= FISH_CONFIRM_IDENTITY_JUMP_PX


def _inland_aim_reanchor_ok(fish: FishShadow) -> bool:
    """B-plan: allow cast-state re-anchor only onto fish still inside the inland cast band."""
    return is_ready_to_cast_inland(
        fish, water_mask=None, distance_tolerance=INLAND_REANCHOR_READY_TOLERANCE,
    )


def _make_inland_escape_checker(
    detect_fish: FishDetectorFn,
    drop_xy: tuple[int, int] | None,
    *,
    segment_frame: Callable[[Frame], InlandSegResult | None] | None = None,
    detect_fish_with_water: Callable[[Frame, Frame | None], list[FishShadow]] | None = None,
    runtime: Runtime | None = None,
) -> tuple[Callable[[Frame, float, float], bool], Callable[[], None]]:
    """Build `(check_escape, reset_escape)` for `finish_cast_and_reel` on an inland lake.

    Round-3: every ~0.35 s after `ESCAPE_CHECK_AFTER_S`, classify whether the float is
    *being eaten* (bobber jitter / drag / brief dip, fish shadow near or approaching the
    bobber). Any such cue waits. Only when no cue survives `ESCAPE_IDLE_STREAK` consecutive
    checks does the cast retract as a miss, so a wrong cast recasts quickly.
    Every retract emits a 「提前收竿诊断」 detail log (bobber track + fish distances) and
    the first hold of each cast emits a 「提前收竿抑制」 detail log.
    """
    idle_streak = 0
    last_check_at: float | None = None
    prev_nearest_dist: float | None = None
    bobber_anchor_xy: tuple[int, int] | None = None
    bobber_last_xy: tuple[int, int] | None = None
    bobber_last_seen_at: float | None = None
    bobber_track: list[tuple[float, int, int]] = []
    bobber_seen_count = 0
    pending_bobber_xy: tuple[int, int] | None = None
    hold_logged = False

    def _reset() -> None:
        nonlocal idle_streak, prev_nearest_dist, hold_logged
        idle_streak = 0
        prev_nearest_dist = None
        hold_logged = False

    def _check(frame: Frame, now_b: float, bite_start: float) -> bool:
        nonlocal idle_streak, last_check_at, prev_nearest_dist
        nonlocal bobber_anchor_xy, bobber_last_xy, bobber_last_seen_at, bobber_track
        nonlocal bobber_seen_count, pending_bobber_xy, hold_logged
        elapsed = now_b - bite_start
        if elapsed < ESCAPE_CHECK_AFTER_S:
            return False
        if last_check_at is not None and (now_b - last_check_at) < ESCAPE_CHECK_INTERVAL_S:
            return False
        last_check_at = now_b

        water_mask: Frame | None = None
        water_px = 0
        if segment_frame is not None:
            seg = segment_frame(frame)
            if seg is not None and seg.water_px >= 2000:
                water_mask = seg.water_mask
                water_px = int(seg.water_px)
        if segment_frame is not None and water_px < ESCAPE_MIN_WATER_PX_FOR_EMPTY:
            # Water segmentation collapsed (night/sunset): cannot judge nibble/escape reliably.
            idle_streak = 0
            return False

        # ---- float (bobber) tracking: movement / drag / brief disappearance = being eaten ----
        bobber_now: tuple[int, int] | None = None
        if water_mask is not None:
            bobber_now = detect_inland_bobber(frame, water_mask)
        if bobber_now is not None:
            bx, by = bobber_now
            if bobber_anchor_xy is None:
                near_drop = drop_xy is not None and math.hypot(bx - drop_xy[0], by - drop_xy[1]) <= 120.0
                confirmed_static = (
                    pending_bobber_xy is not None
                    and math.hypot(bx - pending_bobber_xy[0], by - pending_bobber_xy[1]) <= 30.0
                )
                if near_drop or confirmed_static:
                    bobber_anchor_xy = (bx, by)
                    if runtime is not None and drop_xy is not None and not near_drop:
                        runtime.log(
                            f"实测浮标位置 ({bx},{by}) 与瞄准落点 ({drop_xy[0]},{drop_xy[1]}) 偏差较大，已改用真实浮标监控吃漂。",
                            detail=True,
                        )
                else:
                    pending_bobber_xy = (bx, by)
            continuous = (
                bobber_last_xy is None
                or math.hypot(bx - bobber_last_xy[0], by - bobber_last_xy[1]) <= 150.0
            )
            if bobber_last_xy is None and bobber_anchor_xy is None:
                continuous = False
            if continuous:
                bobber_last_xy = (bx, by)
                bobber_last_seen_at = now_b
                bobber_seen_count += 1
                bobber_track.append((now_b, bx, by))
        cutoff = now_b - ESCAPE_BOBBER_WINDOW_S
        while bobber_track and bobber_track[0][0] < cutoff:
            bobber_track.pop(0)
        if len(bobber_track) >= 2:
            xs = [p[1] for p in bobber_track]
            ys = [p[2] for p in bobber_track]
            bobber_rx = float(max(xs) - min(xs))
            bobber_ry = float(max(ys) - min(ys))
        else:
            bobber_rx = bobber_ry = 0.0
        bobber_missing_age: float | None = (
            (now_b - bobber_last_seen_at) if bobber_last_seen_at is not None else None
        )
        bobber_drift: float | None = None
        if bobber_now is not None and bobber_anchor_xy is not None:
            bobber_drift = math.hypot(bobber_now[0] - bobber_anchor_xy[0], bobber_now[1] - bobber_anchor_xy[1])
        bobber_moving = max(bobber_rx, bobber_ry) >= ESCAPE_BOBBER_MOVE_PX
        bobber_dragged = bobber_drift is not None and bobber_drift >= ESCAPE_BOBBER_DRIFT_PX
        bobber_dipped = (
            bobber_now is None
            and bobber_last_seen_at is not None
            and bobber_missing_age is not None
            and bobber_seen_count >= 2
            and bobber_missing_age <= ESCAPE_BOBBER_MISS_HOLD_S
        )
        bobber_unknown_hold = (
            water_mask is not None
            and bobber_now is None
            and elapsed < ESCAPE_BOBBER_UNKNOWN_HOLD_S
        )

        ref_xy = bobber_anchor_xy if bobber_anchor_xy is not None else drop_xy
        if ref_xy is None:
            # No landing reference and no float seen: cannot prove a miss.
            idle_streak = 0
            return False
        dx0, dy0 = ref_xy
        detected = (
            detect_fish_with_water(frame, water_mask)
            if detect_fish_with_water is not None and water_mask is not None
            else detect_fish(frame)
        )
        nearest_fish: FishShadow | None = None
        nearest_dist: float | None = None
        if detected:
            nearest_fish = min(detected, key=lambda f: math.hypot(f.cx - dx0, f.cy - dy0))
            nearest_dist = math.hypot(nearest_fish.cx - dx0, nearest_fish.cy - dy0)

        prev_for_log = prev_nearest_dist
        passive_ok = elapsed <= ESCAPE_PASSIVE_CUE_MAX_S
        fish_near = passive_ok and nearest_dist is not None and nearest_dist <= ESCAPE_FISH_NEAR_PX
        approaching = (
            passive_ok
            and nearest_dist is not None
            and nearest_dist <= ESCAPE_APPROACHING_MAX_RADIUS_PX
            and prev_nearest_dist is not None
            and (prev_nearest_dist - nearest_dist) >= ESCAPE_APPROACHING_MIN_STEP_PX
        )
        prev_nearest_dist = nearest_dist

        # A ripple ring around the float after the landing splash = a fish nibbling: hold.
        bobber_ripple = (
            water_mask is not None
            and elapsed >= RIPPLE_CHECK_AFTER_S
            and detect_inland_bobber_ripple(frame, water_mask, (int(dx0), int(dy0)))
        )

        cue_parts: list[str] = []
        if bobber_ripple:
            cue_parts.append("浮标周围水波纹")
        if fish_near:
            cue_parts.append(f"鱼影距浮标{nearest_dist:.0f}px≤{ESCAPE_FISH_NEAR_PX:.0f}")
        if approaching:
            cue_parts.append(f"鱼影靠近{prev_for_log:.0f}→{nearest_dist:.0f}px")
        if bobber_moving:
            cue_parts.append(f"浮标晃动({bobber_rx:.1f},{bobber_ry:.1f})px")
        if bobber_dragged:
            cue_parts.append(f"浮标偏离锚点{bobber_drift:.0f}px")
        if bobber_dipped:
            cue_parts.append(f"浮标短暂消失{bobber_missing_age:.1f}s")
        if bobber_unknown_hold:
            cue_parts.append("浮标未检出(无法判断吃漂,先等)")

        if cue_parts:
            idle_streak = 0
            if runtime is not None and not hold_logged:
                hold_logged = True
                runtime.log(
                    f"【提前收竿抑制】等待{elapsed:.1f}s 检测到吃漂迹象：{'、'.join(cue_parts)}，继续等待。",
                    detail=True,
                )
            return False

        idle_streak += 1
        if idle_streak < ESCAPE_IDLE_STREAK:
            return False

        if runtime is not None:
            btxt = f"({bobber_now[0]},{bobber_now[1]})" if bobber_now is not None else "未检出"
            atxt = f"({bobber_anchor_xy[0]},{bobber_anchor_xy[1]})" if bobber_anchor_xy is not None else "未锚定"
            ntxt = (
                f"{nearest_dist:.0f}px@({nearest_fish.cx:.0f},{nearest_fish.cy:.0f})"
                if nearest_fish is not None and nearest_dist is not None
                else "无"
            )
            ptxt = f"{prev_for_log:.0f}px" if prev_for_log is not None else "—"
            ddtxt = f"{bobber_drift:.0f}px" if bobber_drift is not None else "—"
            agetxt = f"{bobber_missing_age:.1f}s" if bobber_missing_age is not None else "从未"
            runtime.log(
                f"【提前收竿诊断】等待{elapsed:.1f}s 连续{idle_streak}次无吃漂迹象→收竿重甩 | "
                f"落点={drop_xy} 鱼影参考点=({dx0},{dy0}) 浮标锚点={atxt} 当前浮标={btxt} "
                f"上次见到距今={agetxt} 轨迹={len(bobber_track)}点/累计{bobber_seen_count}次 "
                f"幅度=({bobber_rx:.1f},{bobber_ry:.1f})px(阈值{ESCAPE_BOBBER_MOVE_PX:.1f}) "
                f"偏离={ddtxt}(阈值{ESCAPE_BOBBER_DRIFT_PX:.0f}) 被动线索上限={ESCAPE_PASSIVE_CUE_MAX_S:.1f}s | "
                f"鱼影={len(detected)}只 最近={ntxt} 上一帧={ptxt} | 水面积={water_px}px",
                detail=True,
            )
        return True

    return (_check, _reset)


def _fish_confirmed_target(
    runtime: Runtime,
    adapter: ForegroundInput,
    coastal_vision: CoastalVision,
    fishing_vision: FishingVision,
    detector: DialogueDetector,
    food_vision: FoodVision,
    adaptive_tracker: CoastalAdaptiveTracker,
    stop_ctrl: FishingStopController,
    network_guard: NetworkReconnectGuard,
    stats_tracker: FishingSessionTracker,
    harvest_counts: Counter[str],
    counters: _SessionCounters,
    skip_zones: list[SkipZone],
    *,
    target: FishShadow,
    target_frame: Frame,
    detect_fish: FishDetectorFn,
    segment_frame: Callable[[Frame], InlandSegResult | None] | None = None,
    detect_fish_with_water: Callable[[Frame, Frame | None], list[FishShadow]] | None = None,
    target_quality: str,
    verify_fish_before_release: bool,
    predictive_lead: bool,
    direct_first_move: bool = False,
    bite_timeout: float,
    reel_timeout: float,
    auto_eat: bool,
    record_harvest: bool,
    screenshot_dir: Path | None = None,
    mask_screenshot_uid: bool = True,
    footprints_vision: CollectionAssistVision | None,
    footprints_state: HudFootprintsClaimState,
    sampler: CoastalSampleCollector | None = None,
    cast_strategy_key: str = "",
    recast_used: bool = False,
) -> _FishAttemptOutcome:
    """Run strict reticle aim -> cast -> bite wait -> reel -> settle for one confirmed inland fish."""
    exhausted_recoveries = 0
    cur_target = target
    cur_frame = target_frame

    def _timed_stop_pending() -> bool:
        return stop_ctrl.timed_stop() is not None

    def _retry_candidates(img: Frame) -> list[FishShadow]:
        return filter_castable_inland_fishes(
            detect_fish(img),
            target_quality=target_quality,
            skip_zones=skip_zones,
            now=task_time.monotonic(),
        )

    gold_tag = "金边高品质" if cur_target.is_gold else ""
    runtime.log(
        f"沿线发现并确认{gold_tag}鱼影（位置 {int(cur_target.cx)},{int(cur_target.cy)}，距 {int(cur_target.dist_to_player)}px），开始闭环瞄准抛竿。",
        detail=True,
    )

    while True:
        if _timed_stop_pending():
            counters.stop_reason = _timed_stop_label(stop_ctrl)
            return _FishAttemptOutcome("stop")

        if direct_first_move:
            adaptive_tracker.begin_flick(runtime, "pond")
        ocean_side, cancel_dir = infer_cancel_hint(cur_target)
        aim_started_at = task_time.monotonic()
        with timed("aim"):
            aim_res: AimResult = aim_and_cast_reticle(
                runtime,
                adapter,
                coastal_vision,
                fishing_vision,
                mode="strict",
                initial_target=cur_target,
                ocean_side=ocean_side,
                cancel_direction=cancel_dir,
                target_quality=target_quality,
                fish_detector=detect_fish,
                tracker=adaptive_tracker,
                abort_check=lambda _frame, _ret: stop_ctrl.timed_stop(),
                verify_fish_before_release=verify_fish_before_release,
                predictive_lead=predictive_lead,
                direct_first_move=direct_first_move,
                unhide_upward_on_miss=True,
                reanchor_filter=_inland_aim_reanchor_ok,
                tuning=INLAND_CAST_AIM_TUNING,
            )
        if direct_first_move:
            adaptive_tracker.finish_flick(runtime, aim_res)
        if aim_res.status == "stopped" or runtime.stopped:
            counters.stop_reason = "手动停止"
            return _FishAttemptOutcome("stopped")
        if aim_res.status == "cancelled" and aim_res.cancel_reason in ("duration_reached", "no_catch_reached"):
            counters.stop_reason = _timed_stop_label(stop_ctrl)
            return _FishAttemptOutcome("stop")
        if aim_res.status == "cancelled":
            counters.aim_cancels += 1
            reason = aim_res.cancel_reason or "timeout"
            counters.cancel_reasons[reason] += 1
            if sampler is not None:
                submit_aim_samples(
                    sampler,
                    aim_res,
                    pre_aim_frame=cur_frame,
                    target=cur_target,
                    extra_meta={"cast_strategy": cast_strategy_key or None},
                    miss_event="inland_reticle_miss",
                )
            if reason == "out_of_range" and not recast_used:
                # Defer the skip zone: the same fish must remain detectable on the route.
                return _FishAttemptOutcome("retry_route", cancel_reason=reason)
            runtime.log(
                f"鱼塘鱼影瞄准未锁定实线（{reason}），本次瞄准结束。",
                detail=True,
            )
            runtime.log(
                f"【瞄准失败诊断】原因={reason} 目标=({int(cur_target.cx)},{int(cur_target.cy)}) "
                f"距屏幕中心={cur_target.dist_to_player:.0f}px "
                f"角色参考距={math.hypot(cur_target.cx - 640.0, cur_target.cy - 450.0):.0f}px "
                f"面积={cur_target.area_px} 金边={'是' if cur_target.is_gold else '否'} "
                f"落点={aim_res.drop_xy} 耗时={task_time.monotonic() - aim_started_at:.1f}s",
                detail=True,
            )
            return _FishAttemptOutcome("cancelled", cancel_reason=reason)

        loop_outcome: CastReelOutcome
        if aim_res.status == "stamina":
            loop_outcome = CastStamina(frame=aim_res.frame)
        else:
            check_escape, reset_escape = _make_inland_escape_checker(
                detect_fish,
                aim_res.drop_xy,
                segment_frame=segment_frame,
                detect_fish_with_water=detect_fish_with_water,
                runtime=runtime,
            )
            loop_outcome = finish_cast_and_reel(
                runtime,
                adapter,
                fishing_vision,
                detector,
                food_vision,
                policy=_INLAND_CAST_REEL_POLICY,
                bite_timeout=bite_timeout,
                reel_timeout=reel_timeout,
                record_harvest=record_harvest,
                cast_idx=counters.casts + 1,
                screenshot_dir=screenshot_dir,
                mask_screenshot_uid=mask_screenshot_uid,
                detect_reticle=(
                    (lambda img: detect_runtime_reticle(coastal_vision, runtime, img))
                    if coastal_vision.reticle_ready
                    else None
                ),
                duration_expired_fn=_timed_stop_pending,
                network_guard=network_guard,
                check_escape=check_escape,
                reset_escape=reset_escape,
                timing=INLAND_CAST_REEL_TIMING,
            )

        if isinstance(loop_outcome, CastStopped) or (runtime.stopped and not isinstance(loop_outcome, CastCaught)):
            counters.stop_reason = "手动停止"
            return _FishAttemptOutcome("stopped")
        if isinstance(loop_outcome, CastNetworkFailed):
            counters.stop_reason = loop_outcome.message
            return _FishAttemptOutcome("network_failed")
        if isinstance(loop_outcome, CastNetworkRecovered):
            return _FishAttemptOutcome("network_recovered")
        if isinstance(loop_outcome, CastDurationReached):
            counters.stop_reason = _timed_stop_label(stop_ctrl)
            return _FishAttemptOutcome("stop")

        if isinstance(loop_outcome, CastStamina):
            stamina_frame = loop_outcome.frame if loop_outcome.frame is not None else cur_frame
            eat_frame = _prepare_stamina_eat_frame(runtime, adapter, fishing_vision, stamina_frame)
            eat_res = try_fallback_eat(
                runtime,
                food_vision,
                eat_frame,
                auto_eat=auto_eat,
                exhausted_recoveries=exhausted_recoveries,
                reason="抛竿时检测到角色没有力气",
                mode=_INLAND_MODE_CONFIG,
                fishing_vision=fishing_vision,
                adapter=adapter,
                dialogue_detector=detector,
            )
            exhausted_recoveries = eat_res.next_recoveries
            if isinstance(eat_res, FallbackEatUnconfirmed) and not runtime.stopped and exhausted_recoveries < 2:
        # Pre-eat HUD wait timed out once (rod still busy / HUD covered);
                # give the character a moment to fully stow the rod, then try eating one more time.
                runtime.log("进食未成功（工具/界面未空闲），等待角色收起钓竿后重试一次。", detail=True)
                runtime.sleep(0.45)
                retry_cap = runtime.capture()
                retry_frame = retry_cap if retry_cap is not None else eat_frame
                retry_frame = _prepare_stamina_eat_frame(runtime, adapter, fishing_vision, retry_frame)
                eat_res = try_fallback_eat(
                    runtime,
                    food_vision,
                    retry_frame,
                    auto_eat=auto_eat,
                    exhausted_recoveries=exhausted_recoveries,
                    reason="抛竿时检测到角色没有力气",
                    mode=_INLAND_MODE_CONFIG,
                    fishing_vision=fishing_vision,
                    adapter=adapter,
                    dialogue_detector=detector,
                )
                exhausted_recoveries = eat_res.next_recoveries
            if isinstance(eat_res, FallbackEatStopped) or runtime.stopped:
                counters.stop_reason = "手动停止"
                return _FishAttemptOutcome("stopped")
            if isinstance(eat_res, (FallbackEatBlocked, FallbackEatUnconfirmed)):
                if isinstance(eat_res, FallbackEatUnconfirmed):
                    runtime.log(f"进食后未能确认体力恢复，{_INLAND_MODE_CONFIG.mode_label}安全停止。")
                counters.stop_reason = "体力耗尽"
                return _FishAttemptOutcome("stop")
            counters.eats += eat_res.eaten
            counters.post_eat_grace_until = task_time.monotonic() + 5.0
            runtime.log("体力已恢复，原地重新确认刚才的鱼影。", detail=True)
            refreshed = reacquire_nearby_fish(runtime, cur_target, _retry_candidates)
            if refreshed is None:
                return _FishAttemptOutcome("miss")
            cur_target, cur_frame = refreshed
            continue

        counters.casts += 1
        if isinstance(loop_outcome, CastCaught):
            counters.catches += 1
            stop_ctrl.note_catch()
            if sampler is not None:
                submit_aim_samples(
                    sampler,
                    aim_res,
                    pre_aim_frame=cur_frame,
                    target=cur_target,
                    bite_outcome="new_catch" if loop_outcome.is_new else "caught",
                    catch_name=loop_outcome.name,
                    catch_rarity=loop_outcome.rarity,
                    catch_badge_bgr=loop_outcome.badge_bgr,
                    extra_meta={"cast_strategy": cast_strategy_key or None},
                    miss_event="inland_reticle_miss",
                )
            if record_harvest and loop_outcome.name:
                harvest_counts[loop_outcome.name] += 1
            if cur_target.is_gold:
                counters.gold_catches += 1
            if loop_outcome.is_new:
                counters.new_catches += 1
            stats_tracker.try_detect_account(runtime)
            stats_tracker.record_catch(
                loop_outcome.name,
                is_gold=cur_target.is_gold,
                rarity=loop_outcome.rarity,
                is_radiant=loop_outcome.is_radiant,
                is_new=loop_outcome.is_new,
                casts=counters.casts,
                eats=counters.eats,
                timeouts=counters.misses,
            )
            if loop_outcome.stopped or runtime.stopped:
                counters.stop_reason = "手动停止"
                return _FishAttemptOutcome("stopped")
            if footprints_vision is not None and not runtime.stopped:
                cap = runtime.capture()
                if cap is not None:
                    acct: object = getattr(stats_tracker, "account_key", None)
                    fp_account = acct if (isinstance(acct, str) and acct and acct != "default") else None
                    maybe_claim_hud_footprints(
                        runtime,
                        cap,
                        footprints_vision,
                        footprints_state,
                        adapter=adapter,
                        now_fn=task_time.monotonic,
                        account_key=fp_account,
                    )
            return _FishAttemptOutcome("caught")

        if isinstance(loop_outcome, CastEscaped):
            counters.escaped += 1
            bite_out_tag = "escaped"
        else:
            counters.misses += 1
            bite_out_tag = "miss"
        # 补抛可能紧接着开始，先保存本竿结果，避免等到下一次钓获才更新。
        stats_tracker.try_detect_account(runtime, frame=cur_frame)
        stats_tracker.sync(
            casts=counters.casts, eats=counters.eats,
            escaped=counters.escaped, timeouts=counters.misses,
        )
        stats_tracker.flush(force=True)
        if sampler is not None:
            submit_aim_samples(
                sampler,
                aim_res,
                pre_aim_frame=cur_frame,
                target=cur_target,
                bite_outcome=bite_out_tag,
                extra_meta={"cast_strategy": cast_strategy_key or None},
                miss_event="inland_reticle_miss",
            )
        if (
            not recast_used
            and not _timed_stop_pending()
            and (isinstance(loop_outcome, CastEscaped) or loop_outcome.frame is not None)
        ):
            refreshed = reacquire_nearby_fish(
                runtime,
                cur_target,
                _retry_candidates,
                first_frame=loop_outcome.frame,
                search_radius_px=RECAST_SEARCH_RADIUS_PX,
            )
            if refreshed is not None:
                recast_used = True
                runtime.log("鱼影游离落点，收竿后原地快速补抛一次。", detail=True)
                cur_target, cur_frame = refreshed
                continue
        skip_zones.append((cur_target.cx, cur_target.cy, task_time.monotonic() + SKIP_ZONE_TTL_S))
        return _FishAttemptOutcome("miss")


def _dismiss_stuck_map_overlay(runtime: Runtime, frame: Frame) -> bool:
    """Close an accidentally lingering `M` world map safely: press `M` first, click close only if OCR re-confirms."""
    if not is_map_overlay_frame(frame):
        return False
    from maapetit.agent.navigation.beacon_nav import MAP_CLOSE_PT, VK_M, _is_map_open

    if not _is_map_open(runtime, frame):
        return False
    runtime.log("检测到 M 地图意外滞留（OCR 二次确认），优先按 M 键关闭恢复巡逻。", detail=True)
    runtime.press_key(VK_M, post_delay=0.38)
    if not runtime.stopped:
        after_m = runtime.capture()
        if after_m is not None and _is_map_open(runtime, after_m):
            runtime.click(MAP_CLOSE_PT[0], MAP_CLOSE_PT[1], post_delay=0.32)
    return True


def _is_blurred_rod_occluded(f_vision: FishingVision, frame: Frame) -> bool:
    """Detect translucent/blurred modals (e.g. monthly/season card) where Tab stays visible while the rod icon disappears."""
    return (
        bool(getattr(f_vision, "tool_tab_ready", False))
        and bool(getattr(f_vision, "rod_action_ready", False))
        and f_vision.is_tool_visible(frame)
        and not f_vision.is_fishing_rod_equipped(frame)
    )


def _reset_patrol_after_overlay(
    patrol: _ContinuousLinePatrol,
    popup_state: _PatrolPopupState,
) -> None:
    patrol.missing_ticks = 0
    patrol.dead_end_ticks = 0
    popup_state.consecutive_skip_ticks = 0
    popup_state.dialogue_recovery_failures = 0
    popup_state.blurred_rod_occluded_streak = 0
    popup_state.hidden_hud_miss_streak = 0
    popup_state.hidden_hud_diag_logged = False
    popup_state.retract_attempts = 0


def _recover_stuck_hidden_hud(
    runtime: Runtime,
    adapter: ForegroundInput,
    patrol: _ContinuousLinePatrol,
    frame: Frame,
    *,
    f_vision: FishingVision,
    net_guard: NetworkReconnectGuard,
    counters: _SessionCounters,
    skip_zones: list[SkipZone],
    state: _PatrolPopupState,
    include_blurred_occlusion: bool = False,
) -> tuple[
    Literal["continue", "stopped", "rod_equip_failed", "network_disconnected", "overlay_blocked"],
    Frame,
]:
    """Run force-OCR network check + full-screen unknown-overlay recovery, converging to `overlay_blocked` on failure."""
    state.hidden_hud_diag_logged = True
    fallback_net = net_guard.check_and_recover(
        runtime,
        frame,
        fishing_vision=f_vision,
        adapter=adapter,
        force_ocr=True,
        dismiss_overlay_fn=lambda img: bool(
            dismiss_fishing_blocking_popup(
                runtime, img, defer_monthly_card_with_skip=True
            )[0]
        ),
    )
    match fallback_net:
        case NetworkFatal(message=msg):
            counters.stop_reason = msg
            counters.telemetry_stop_reason = "network_disconnected"
            return ("network_disconnected", frame)
        case NetworkStopped():
            counters.stop_reason = "手动停止"
            return ("stopped", frame)
        case NetworkRecovered() | NetworkOk() if runtime.stopped:
            counters.stop_reason = "手动停止"
            return ("stopped", frame)
        case NetworkRecovered():
            if not ensure_fishing_rod_equipped(runtime, adapter, f_vision):
                return ("rod_equip_failed", frame)
            patrol.restore_pitch_quick(runtime, adapter)
            _reset_patrol_after_overlay(patrol, state)
            skip_zones.clear()
            return ("continue", frame)
        case NetworkOk():
            pass
        case _ as unreachable:
            assert_never(unreachable)
    if callable(getattr(runtime, "diagnostic", None)):
        runtime.diagnostic("inland_hidden_hud_stuck", "主界面工具栏持续被未知界面遮挡")
    recovered = recover_unknown_fishing_overlay(
        runtime,
        frame,
        is_blocked=lambda img: (
            not is_cast_line_active(f_vision, img)
            and (
                not is_idle_hud(f_vision, img)
                or (include_blurred_occlusion and _is_blurred_rod_occluded(f_vision, img))
            )
        ),
    )
    if runtime.stopped:
        counters.stop_reason = "手动停止"
        return ("stopped", frame)
    if not recovered:
        counters.stop_reason = "页面被阻挡,无法继续运行"
        counters.telemetry_stop_reason = "overlay_blocked"
        runtime.log(counters.stop_reason)
        return ("overlay_blocked", frame)
    patrol.restore_pitch_quick(runtime, adapter)
    _reset_patrol_after_overlay(patrol, state)
    runtime.log("界面已恢复，继续鱼塘巡逻。", detail=True)
    after_rec = runtime.capture()
    return ("continue", after_rec if after_rec is not None else frame)


def _clear_startup_blocking_popup(
    runtime: Runtime,
    f_vision: FishingVision,
    *,
    allow_blurred_rod_hint: bool = False,
) -> bool:
    """Clear incoming calls, stuck map, or daily card/guide popups before startup scan or rod-equip retry."""
    if runtime.stopped or not callable(getattr(runtime, "capture", None)):
        return False
    init_frame = runtime.capture()
    if init_frame is None:
        return False
    cleared_any = False

    call_xy = detect_incoming_call_popup(init_frame)
    if call_xy is not None and not runtime.stopped:
        runtime.log("寻线前检测到友邻来电，挂断后重新获取游戏画面。")
        runtime.click(call_xy[0], call_xy[1], post_delay=0.45, hold_alt=True)
        if runtime.stopped:
            return True
        cleared_any = True
        nxt = runtime.capture()
        if nxt is not None:
            init_frame = nxt

    if _dismiss_stuck_map_overlay(runtime, init_frame):
        if runtime.stopped:
            return True
        cleared_any = True
        nxt = runtime.capture()
        if nxt is not None:
            init_frame = nxt

    hud_checkable = bool(getattr(f_vision, "tool_tab_ready", False)) or bool(
        getattr(f_vision, "rod_action_ready", False)
    )
    blurred_hint = allow_blurred_rod_hint and _is_blurred_rod_occluded(f_vision, init_frame)
    if (
        has_fishing_blocking_popup_cue(init_frame)
        or (hud_checkable and not is_idle_hud(f_vision, init_frame))
        or blurred_hint
    ):
        cleared, refreshed = dismiss_fishing_blocking_popup(
            runtime, init_frame, defer_monthly_card_with_skip=True
        )
        latest = refreshed if refreshed is not None else init_frame
        if runtime.stopped:
            return True
        if cleared:
            return True
        still_blocked = hud_checkable and (
            not is_idle_hud(f_vision, latest)
            or (allow_blurred_rod_hint and _is_blurred_rod_occluded(f_vision, latest))
        )
        if still_blocked and not is_cast_line_active(f_vision, latest):
            recovered = recover_unknown_fishing_overlay(
                runtime,
                latest,
                is_blocked=lambda img: (
                    not is_cast_line_active(f_vision, img)
                    and (
                        not is_idle_hud(f_vision, img)
                        or (allow_blurred_rod_hint and _is_blurred_rod_occluded(f_vision, img))
                    )
                ),
            )
            if recovered:
                return True
    return cleared_any


def _guard_patrol_frame(
    runtime: Runtime,
    adapter: ForegroundInput,
    patrol: _ContinuousLinePatrol,
    frame: Frame,
    *,
    f_vision: FishingVision,
    fd_vision: FoodVision,
    detector: DialogueDetector,
    net_guard: NetworkReconnectGuard,
    counters: _SessionCounters,
    skip_zones: list[SkipZone],
    auto_eat: bool,
    popup_state: _PatrolPopupState | None = None,
) -> tuple[
    Literal["ok", "continue", "stop", "stopped", "rod_equip_failed", "network_disconnected", "overlay_blocked"],
    Frame,
]:
    """Handle network reconnect, dialogue/popups, vitality limit, and stamina checks on one patrol frame."""
    state = popup_state if popup_state is not None else _PatrolPopupState()

    net_res = check_network_guard(net_guard, runtime, frame, f_vision, adapter)
    match net_res:
        case NetworkOk():
            pass
        case NetworkRecovered():
            patrol.stop_walk(adapter)
            if not ensure_fishing_rod_equipped(runtime, adapter, f_vision):
                return ("rod_equip_failed", frame)
            patrol.restore_pitch_quick(runtime, adapter)
            _reset_patrol_after_overlay(patrol, state)
            skip_zones.clear()
            return ("continue", frame)
        case NetworkFatal(message=msg):
            counters.stop_reason = msg
            counters.telemetry_stop_reason = "network_disconnected"
            return ("network_disconnected", frame)
        case NetworkStopped():
            counters.stop_reason = "手动停止"
            return ("stopped", frame)
        case _ as unreachable:
            assert_never(unreachable)

    now = task_time.monotonic()
    hud_checkable = f_vision.tool_tab_ready or f_vision.rod_action_ready
    d_hit = detector.detect(frame)
    if d_hit is not None:
        patrol.stop_walk(adapter)
        patrol.sync_sprint(runtime, adapter, frame, now, want=False)
        if d_hit.kind == "choice" and dismiss_overeat_confirm(runtime, frame):
            _reset_patrol_after_overlay(patrol, state)
            refreshed = runtime.capture()
            return ("continue", refreshed if refreshed is not None else frame)
        state.consecutive_skip_ticks += 1
        if state.consecutive_skip_ticks >= 3 and state.consecutive_skip_ticks % 3 == 0:
            # Throttled every 3rd skip tick: if repeated skip keys didn't clear the overlay
            # (e.g. warm-colored monthly/season card modal falsely matching DialogueDetector),
            # attempt full blocking-popup dismissal instead of looping the skip key forever.
            cleared_d, after_d = dismiss_fishing_blocking_popup(
                runtime, frame, defer_monthly_card_with_skip=True
            )
            after_frame = after_d if after_d is not None else frame
            if runtime.stopped:
                counters.stop_reason = "手动停止"
                return ("stopped", after_frame)
            if cleared_d:
                _reset_patrol_after_overlay(patrol, state)
                patrol.restore_pitch_quick(runtime, adapter)
                return ("continue", after_frame)
            if (
                state.consecutive_skip_ticks >= 6
                and state.consecutive_skip_ticks % 6 == 0
                and hud_checkable
                and (
                    not is_idle_hud(f_vision, after_frame)
                    or _is_blurred_rod_occluded(f_vision, after_frame)
                )
                and not is_cast_line_active(f_vision, after_frame)
            ):
                if state.dialogue_recovery_failures >= 1:
                    # 2nd consecutive full-screen recovery failure (12 skip ticks with HUD still
                    # blocked): run force-OCR network check + final recovery and converge to
                    # `overlay_blocked` so unrecoverable risky modals never loop `skip` forever.
                    return _recover_stuck_hidden_hud(
                        runtime,
                        adapter,
                        patrol,
                        after_frame,
                        f_vision=f_vision,
                        net_guard=net_guard,
                        counters=counters,
                        skip_zones=skip_zones,
                        state=state,
                        include_blurred_occlusion=True,
                    )
                recovered_d = recover_unknown_fishing_overlay(
                    runtime,
                    after_frame,
                    is_blocked=lambda img: (
                        not is_cast_line_active(f_vision, img)
                        and (
                            not is_idle_hud(f_vision, img)
                            or _is_blurred_rod_occluded(f_vision, img)
                        )
                    ),
                )
                if runtime.stopped:
                    counters.stop_reason = "手动停止"
                    return ("stopped", after_frame)
                if recovered_d:
                    _reset_patrol_after_overlay(patrol, state)
                    patrol.restore_pitch_quick(runtime, adapter)
                    runtime.log("界面已恢复，继续鱼塘巡逻。", detail=True)
                    refreshed = runtime.capture()
                    return ("continue", refreshed if refreshed is not None else after_frame)
                state.dialogue_recovery_failures += 1
        runtime.press_key("skip", post_delay=0.45)
        refreshed = runtime.capture()
        return ("continue", refreshed if refreshed is not None else frame)
    state.consecutive_skip_ticks = 0
    state.dialogue_recovery_failures = 0

    # Auto-dismiss top-right incoming friend-call capsule (1.5s throttled, <0.1ms OpenCV).
    if (now - state.last_incoming_call_check_at) >= 1.5:
        state.last_incoming_call_check_at = now
        call_xy = detect_incoming_call_popup(frame)
        if call_xy is not None:
            patrol.stop_walk(adapter)
            patrol.sync_sprint(runtime, adapter, frame, now, want=False)
            runtime.log("检测到右上角「友邻来电」弹窗，自动按住 Alt 点击挂断恢复巡逻。")
            runtime.click(call_xy[0], call_xy[1], post_delay=0.45, hold_alt=True)
            if runtime.stopped:
                counters.stop_reason = "手动停止"
                return ("stopped", frame)
            patrol.restore_pitch_quick(runtime, adapter)
            _reset_patrol_after_overlay(patrol, state)
            refreshed = runtime.capture()
            return ("continue", refreshed if refreshed is not None else frame)

    # Guard against blocking popups (06:00 monthly/season card, stacked guide, reward, friend
    # summary, overeat confirm) or lingering cast line BEFORE checking hunger HUD / white line.
    popup_hint = now >= state.next_social_popup_check_at and has_fishing_blocking_popup_cue(frame)
    if _is_blurred_rod_occluded(f_vision, frame):
        state.blurred_rod_occluded_streak += 1
    else:
        state.blurred_rod_occluded_streak = 0
    blurred_modal_hint = state.blurred_rod_occluded_streak >= 4

    if (hud_checkable and not is_idle_hud(f_vision, frame)) or popup_hint or blurred_modal_hint:
        patrol.sync_sprint(runtime, adapter, frame, now, want=False)
        patrol.stop_walk(adapter)
        runtime.sleep(0.22)
        if runtime.stopped:
            counters.stop_reason = "手动停止"
            return ("stopped", frame)
        rechk = runtime.capture()
        if rechk is None:
            return ("continue", frame)
        if _dismiss_stuck_map_overlay(runtime, rechk):
            _reset_patrol_after_overlay(patrol, state)
            return ("continue", rechk)
        if detector.detect(rechk) is not None:
            return ("continue", rechk)
        rechk_popup = now >= state.next_social_popup_check_at and has_fishing_blocking_popup_cue(rechk)
        if (hud_checkable and not is_idle_hud(f_vision, rechk)) or rechk_popup or blurred_modal_hint:
            cleared, refreshed = dismiss_fishing_blocking_popup(
                runtime, rechk, defer_monthly_card_with_skip=True
            )
            if refreshed is not None:
                rechk = refreshed
            if runtime.stopped:
                counters.stop_reason = "手动停止"
                return ("stopped", rechk)
            if cleared:
                patrol.restore_pitch_quick(runtime, adapter)
                _reset_patrol_after_overlay(patrol, state)
                return ("continue", rechk)
            if popup_hint or rechk_popup:
                state.next_social_popup_check_at = task_time.monotonic() + 5.0

            if not hud_checkable or is_idle_hud(f_vision, rechk):
                # Translucent/blurred modal (e.g. stacked Skip guide over monthly/season card)
                # where Tab stays visible while the rod icon disappears: try bounded full-screen
                # recovery without false-aborting if the player simply unequipped the rod.
                if (
                    hud_checkable
                    and blurred_modal_hint
                    and _is_blurred_rod_occluded(f_vision, rechk)
                    and now >= state.next_blurred_recovery_at
                ):
                    recovered_blur = recover_unknown_fishing_overlay(
                        runtime,
                        rechk,
                        is_blocked=lambda img: (
                            not is_cast_line_active(f_vision, img)
                            and (
                                not is_idle_hud(f_vision, img)
                                or _is_blurred_rod_occluded(f_vision, img)
                            )
                        ),
                    )
                    if runtime.stopped:
                        counters.stop_reason = "手动停止"
                        return ("stopped", rechk)
                    if recovered_blur:
                        patrol.restore_pitch_quick(runtime, adapter)
                        _reset_patrol_after_overlay(patrol, state)
                        runtime.log("界面已恢复，继续鱼塘巡逻。", detail=True)
                        after_rec = runtime.capture()
                        return ("continue", after_rec if after_rec is not None else rechk)
                    state.next_blurred_recovery_at = task_time.monotonic() + 8.0
                state.hidden_hud_miss_streak = 0
                state.hidden_hud_diag_logged = False
                state.blurred_rod_occluded_streak = 0
                counters.hud_recheck_false_stops += 1
                frame = rechk
            elif not is_cast_line_active(f_vision, rechk):
                state.hidden_hud_miss_streak += 1
                if state.hidden_hud_miss_streak == 12 and not state.hidden_hud_diag_logged:
                    return _recover_stuck_hidden_hud(
                        runtime,
                        adapter,
                        patrol,
                        rechk,
                        f_vision=f_vision,
                        net_guard=net_guard,
                        counters=counters,
                        skip_zones=skip_zones,
                        state=state,
                    )
                runtime.sleep(0.25)
                return ("continue", rechk)
            else:
                state.hidden_hud_miss_streak = 0
                state.retract_attempts += 1
                runtime.log("检测到鱼线仍处于抛出状态，先自动收竿再继续巡逻。", detail=True)
                retracted = retract_cast_and_wait(
                    runtime, adapter, f_vision, timeout_s=2.6, retries=1
                )
                if retracted:
                    state.retract_attempts = 0
                elif state.retract_attempts >= 2:
                    runtime.sleep(1.2)
                    state.retract_attempts = 0
                return ("continue", rechk)
        else:
            state.retract_attempts = 0
            state.hidden_hud_miss_streak = 0
            state.hidden_hud_diag_logged = False
            state.blurred_rod_occluded_streak = 0
            counters.hud_recheck_false_stops += 1
            frame = rechk
    else:
        state.retract_attempts = 0
        state.hidden_hud_miss_streak = 0
        state.hidden_hud_diag_logged = False

    if (
        runtime.find_text(
            MULTIPLAYER_VITALITY_EXHAUSTED_KEYWORDS,
            roi=CENTER_TOAST_ROI,
            frame=frame,
            ignore_case=True,
        )
        is not None
    ):
        counters.stop_reason = "联机生机值已耗尽"
        runtime.log("检测到「联机生机值已耗尽」提示，鱼塘自动钓鱼安全停止。")
        return ("stop", frame)

    # 与海岸巡逻一致，忽略进食动画尾部短暂重现的 0；抛竿时的体力不足提示仍正常处理。
    if task_time.monotonic() < counters.post_eat_grace_until:
        return ("ok", frame)
    stam = ensure_stamina(
        runtime,
        adapter,
        fd_vision,
        frame,
        auto_eat=auto_eat,
        mode=_INLAND_MODE_CONFIG,
        fishing_vision=f_vision,
        dialogue_detector=detector,
    )
    if isinstance(stam, StaminaExhausted):
        patrol.stop_walk(adapter)
        if runtime.stopped:
            counters.stop_reason = "手动停止"
            return ("stopped", stam.frame)
        counters.stop_reason = "体力耗尽"
        return ("stop", frame)
    # 即使未消耗食物（例如取消过饱确认），ensure_stamina 也已释放前进键。
    if stam.released:
        patrol.walking = False
        counters.post_eat_grace_until = task_time.monotonic() + 5.0
    counters.eats += stam.eats_added
    return ("ok", stam.frame)


def _prepare_stamina_eat_frame(
    runtime: Runtime,
    adapter: ForegroundInput,
    fishing_vision: FishingVision,
    frame: Frame,
) -> Frame:
    """Clear leftover aim/rod UI state before pressing Z after an aim-time no-stamina abort.

    The no-stamina toast fires while the cast reticle was just released. On rare frames the game
    keeps the rod/aim HUD active for several seconds, so `perform_safe_eat` times out waiting
    for an idle HUD and the whole patrol stops. Release inputs, wait briefly for the idle HUD,
    dismiss blocking popups and (last resort) click to retract/cancel once before eating.
    """
    cur = frame
    try:
        adapter.release()
    except TaskStopped:
        raise
    except Exception:
        pass
    deadline = task_time.monotonic() + 1.8
    while not runtime.stopped and task_time.monotonic() < deadline:
        if is_idle_hud(fishing_vision, cur) and not is_cast_line_active(fishing_vision, cur):
            return cur
        if has_fishing_blocking_popup_cue(cur):
            tried, cur2 = dismiss_fishing_blocking_popup(runtime, cur)
            if cur2 is not None:
                cur = cur2
            if tried:
                continue
        runtime.sleep(0.12)
        nxt = runtime.capture()
        if nxt is not None:
            cur = nxt
    if fishing_vision.rod_action_ready and fishing_vision.is_fishing_rod_active(cur):
        try:
            retract_cast_and_wait(runtime, adapter, fishing_vision, timeout_s=1.8, retries=1)
        except TaskStopped:
            raise
        except Exception:
            pass
        nxt = runtime.capture()
        if nxt is not None:
            cur = nxt
    return cur


def _retry_out_of_range_ahead(
    runtime: Runtime,
    adapter: ForegroundInput,
    patrol: _ContinuousLinePatrol,
    cur_target: FishShadow,
    *,
    plan_frame: Callable[[Frame], LineContour2DPlan],
    segment_frame: Callable[[Frame], InlandSegResult | None],
    detect_fish: FishDetectorFn,
    detect_fish_with_water: Callable[[Frame, Frame | None], list[FishShadow]],
    target_quality: str,
    skip_zones: list[SkipZone],
) -> tuple[float, tuple[FishShadow, Frame] | None]:
    """After out_of_range, walk one or two slow steps along the route and retry the same fish once."""
    moved_px = 0.0
    frame: Frame | None = runtime.capture()
    for _ in range(4):
        if runtime.stopped or frame is None:
            break
        plan = plan_frame(frame)
        if not plan.found:
            break
        status, fwd = patrol.step(
            runtime,
            adapter,
            frame,
            plan,
            now=task_time.monotonic(),
            align_camera=True,
            loop_at_end=False,
            has_fish_candidate=True,
            enable_sprint=False,
        )
        if status == "moved":
            moved_px += fwd
            skip_zones[:] = shift_skip_zones(skip_zones, shift_dy=fwd, now=task_time.monotonic())
        elif status != "pivoted":
            break
        frame = runtime.capture()
        if moved_px >= 24.0:
            break
    if runtime.stopped or frame is None or moved_px <= 0.0:
        return (moved_px, None)
    runtime.sleep(0.10)
    match_radius = max(220.0, moved_px + 120.0)

    def _retry_candidates(img: Frame) -> list[FishShadow]:
        seg = segment_frame(img)
        water = seg.water_mask if (seg is not None and seg.water_px >= 2000) else None
        fishes = filter_castable_inland_fishes(
            detect_fish_with_water(img, water),
            target_quality=target_quality,
            skip_zones=skip_zones,
            now=task_time.monotonic(),
        )
        return [
            f
            for f in fishes
            if is_ready_to_cast_inland(f, water_mask=water)
            and math.hypot(f.cx - cur_target.cx, f.cy - cur_target.cy) <= match_radius
        ]

    refreshed = reacquire_nearby_fish(
        runtime, cur_target, _retry_candidates, search_radius_px=match_radius,
    )
    if refreshed is None:
        return (moved_px, None)
    candidate, _cand_frame = refreshed
    confirmed = _confirm_inland_fish(
        runtime,
        candidate,
        detect_fish,
        target_quality=target_quality,
        skip_zones=skip_zones,
    )
    if confirmed is None:
        return (moved_px, None)
    return (moved_px, confirmed)


def _run_confirmed_school_session(
    runtime: Runtime,
    adapter: ForegroundInput,
    patrol: _ContinuousLinePatrol,
    *,
    initial_target: FishShadow,
    initial_frame: Frame,
    water_mask: Frame | None,
    approach_shore: bool,
    segment_frame: Callable[[Frame], InlandSegResult | None],
    plan_frame: Callable[[Frame], LineContour2DPlan],
    detect_fish: FishDetectorFn,
    detect_fish_with_water: Callable[[Frame, Frame | None], list[FishShadow]],
    c_vision: CoastalVision,
    f_vision: FishingVision,
    detector: DialogueDetector,
    fd_vision: FoodVision,
    adaptive_tracker: CoastalAdaptiveTracker,
    stop_ctrl: FishingStopController,
    net_guard: NetworkReconnectGuard,
    tracker: FishingSessionTracker,
    harvest_counts: Counter[str],
    counters: _SessionCounters,
    skip_zones: list[SkipZone],
    target_quality: str,
    verify_fish_before_release: bool,
    predictive_lead: bool,
    direct_first_move: bool = False,
    bite_timeout: float,
    reel_timeout: float,
    auto_eat: bool,
    record_harvest: bool,
    screenshot_dir: Path | None = None,
    mask_screenshot_uid: bool = True,
    footprints_vision: CollectionAssistVision | None,
    footprints_state: HudFootprintsClaimState,
    sampler: CoastalSampleCollector | None = None,
    cast_strategy_key: str = "",
    fish_align_tol_y: float = 0.0,
    fish_align_row_y: float = float(PLAYER_TILE_CENTER_XY[1]),
    reach_gate: bool = False,
    reach_water_side: int = 0,
) -> tuple[Literal["continue", "stop", "stopped", "network_disconnected", "rod_equip_failed"], float]:
    """Approach shoreline air-wall, chain catches in the same pond, then step back onto the white line."""
    retrying_range = counters.range_retry is not None
    counters.range_retry = None
    cur_target, cur_frame = initial_target, initial_frame
    approach_res: _ShoreApproachResult | None = None
    next_skip_until = 0.0

    if approach_shore:
        with timed("approach"):
            approach_res = _approach_shore_airwall(
                runtime,
                adapter,
                cur_target,
                cur_frame,
                detect_fish=detect_fish,
                plan_line_fn=plan_frame,
                target_quality=target_quality,
                skip_zones=skip_zones,
                water_mask=water_mask,
                segment_frame=segment_frame,
            )
        if runtime.stopped:
            counters.stop_reason = "手动停止"
            return ("stopped", next_skip_until)
        post_seg = segment_frame(approach_res.frame)
        post_water = post_seg.water_mask if (post_seg is not None and post_seg.water_px >= 2000) else None
        if approach_res.target is None or is_fish_separated_by_land_barrier(approach_res.target, post_water):
            with timed("approach"):
                _return_to_white_line(runtime, adapter, approach_res, plan_line_fn=plan_frame, skip_zones=skip_zones)
            return ("continue", task_time.monotonic() + 1.2)
        cur_target, cur_frame = approach_res.target, approach_res.frame

    chained = 0
    cancel_switches = 0
    oor_retry_used = False
    while chained < MAX_CHAINED_SCHOOL_CATCHES:
        outcome = _fish_confirmed_target(
            runtime,
            adapter,
            c_vision,
            f_vision,
            detector,
            fd_vision,
            adaptive_tracker,
            stop_ctrl,
            net_guard,
            tracker,
            harvest_counts,
            counters,
            skip_zones,
            target=cur_target,
            target_frame=cur_frame,
            detect_fish=detect_fish,
            segment_frame=segment_frame,
            detect_fish_with_water=detect_fish_with_water,
            target_quality=target_quality,
            verify_fish_before_release=verify_fish_before_release,
            predictive_lead=predictive_lead,
            direct_first_move=direct_first_move,
            bite_timeout=bite_timeout,
            reel_timeout=reel_timeout,
            auto_eat=auto_eat,
            record_harvest=record_harvest,
            screenshot_dir=screenshot_dir,
            mask_screenshot_uid=mask_screenshot_uid,
            footprints_vision=footprints_vision,
            footprints_state=footprints_state,
            sampler=sampler,
            cast_strategy_key=cast_strategy_key,
            recast_used=retrying_range,
        )
        retrying_range = False
        if outcome.status == "retry_route":
            patrol.restore_pitch_quick(runtime, adapter)
            # Use the fish's original route coordinates, not its position at the water's edge.
            if approach_res is not None:
                _return_to_white_line(runtime, adapter, approach_res, plan_line_fn=plan_frame, skip_zones=skip_zones)
            if not runtime.stopped and stop_ctrl.timed_stop() is None:
                origin = initial_target if not chained and not cancel_switches else cur_target
                counters.range_retry = RouteRecast(origin, patrol.walk_seconds, task_time.monotonic())
                runtime.log("鱼塘抛竿越界，继续沿白线巡逻，靠近原鱼影后再试。", detail=True)
            return ("continue", next_skip_until)
        if outcome.status == "stopped":
            return ("stopped", next_skip_until)
        if outcome.status == "network_failed":
            return ("network_disconnected", next_skip_until)
        if outcome.status == "stop":
            return ("stop", next_skip_until)
        if outcome.status == "network_recovered":
            if not ensure_fishing_rod_equipped(runtime, adapter, f_vision):
                return ("rod_equip_failed", next_skip_until)
            skip_zones.clear()
            patrol.restore_pitch_quick(runtime, adapter)
            break
        if outcome.status == "cancelled":
            patrol.restore_pitch_quick(runtime, adapter)
            reason = outcome.cancel_reason or "timeout"
            retry_moved_px = 0.0
            if (
                reason == "out_of_range"
                and not oor_retry_used
                and stop_ctrl.check(counters.catches) is None
                and stop_ctrl.timed_stop() is None
            ):
                oor_retry_used = True
                runtime.log(
                    f"【重试】out_of_range：沿白线前进一小段后重找同一鱼影 "
                    f"({int(cur_target.cx)},{int(cur_target.cy)}) 再瞄一次。",
                    detail=True,
                )
                moved_px, retried = _retry_out_of_range_ahead(
                    runtime,
                    adapter,
                    patrol,
                    cur_target,
                    plan_frame=plan_frame,
                    segment_frame=segment_frame,
                    detect_fish=detect_fish,
                    detect_fish_with_water=detect_fish_with_water,
                    target_quality=target_quality,
                    skip_zones=skip_zones,
                )
                retry_moved_px = moved_px
                if retried is not None:
                    new_target, new_frame = retried
                    runtime.log(
                        f"【重试结果】前进 {moved_px:.0f}px 后重新确认原鱼影 "
                        f"({int(cur_target.cx)},{int(cur_target.cy)})→({int(new_target.cx)},{int(new_target.cy)})，继续瞄准。",
                        detail=True,
                    )
                    cur_target, cur_frame = new_target, new_frame
                    continue
                runtime.log(
                    f"【重试结果】前进 {moved_px:.0f}px 后未再确认到原鱼影，按失败跳过。",
                    detail=True,
                )
            skip_now = task_time.monotonic()
            skip_ttl = SKIP_ZONE_OUT_OF_RANGE_TTL_S if reason == "out_of_range" else SKIP_ZONE_TTL_S
            # The player may have advanced during the out_of_range retry; static screen objects
            # shift downward (larger y) by roughly the walked distance.
            skip_xy = (cur_target.cx, cur_target.cy + retry_moved_px)
            skip_zones.append((skip_xy[0], skip_xy[1], skip_now + skip_ttl))
            runtime.log(
                f"鱼塘鱼影瞄准未锁定实线（{reason}），已跳过该位置并继续沿白线巡逻。",
                detail=True,
            )
            runtime.log(
                f"【跳过该位置】原因={reason} 鱼影=({int(skip_xy[0])},{int(skip_xy[1])}) "
                f"(重试前进 {retry_moved_px:.0f}px) 距屏幕中心={cur_target.dist_to_player:.0f}px "
                f"跳过半径={SKIP_ZONE_RADIUS_PX:.0f}px TTL={skip_ttl:.1f}s "
                f"前进冷却={inland_cancel_cooldown_s(reason):.1f}s",
                detail=True,
            )
            if cancel_switches < 1 and stop_ctrl.check(counters.catches) is None and stop_ctrl.timed_stop() is None:
                alt_cap = runtime.capture()
                if alt_cap is not None:
                    alt_seg = segment_frame(alt_cap)
                    alt_water = (
                        alt_seg.water_mask
                        if (alt_seg is not None and alt_seg.water_px >= 2000)
                        else None
                    )
                    alt_ready = [
                        f
                        for f in filter_castable_inland_fishes(
                            detect_fish_with_water(alt_cap, alt_water),
                            target_quality=target_quality,
                            skip_zones=skip_zones,
                            now=task_time.monotonic(),
                        )
                        if is_ready_to_cast_inland(f, water_mask=alt_water)
                        and (
                            fish_align_tol_y <= 0.0
                            or float(f.cy) >= float(fish_align_row_y) - float(fish_align_tol_y)
                        )
                        and (
                            not reach_gate
                            or _inland_cast_reachable(
                                f,
                                water_side=reach_water_side,
                                frame_size=(alt_cap.shape[1], alt_cap.shape[0]),
                            )
                        )
                    ]
                    if alt_ready:
                        alt_confirmed = _confirm_inland_fish(
                            runtime,
                            alt_ready[0],
                            detect_fish,
                            target_quality=target_quality,
                            skip_zones=skip_zones,
                        )
                        if alt_confirmed is not None:
                            cancel_switches += 1
                            cur_target, cur_frame = alt_confirmed
                            continue
            next_skip_until = task_time.monotonic() + inland_cancel_cooldown_s(reason)
            break
        if outcome.status == "miss":
            next_skip_until = task_time.monotonic() + 1.0
            patrol.restore_pitch_quick(runtime, adapter)
            break

        chained += 1
        oor_retry_used = False
        patrol.restore_pitch_quick(runtime, adapter)
        if stop_ctrl.check(counters.catches) is not None or stop_ctrl.timed_stop() is not None:
            break
        after_cap = runtime.capture()
        if after_cap is None:
            break
        after_seg = segment_frame(after_cap)
        after_water = after_seg.water_mask if (after_seg is not None and after_seg.water_px >= 2000) else None
        nearby_ready = [
            f
            for f in filter_castable_inland_fishes(
                detect_fish_with_water(after_cap, after_water),
                target_quality=target_quality,
                skip_zones=skip_zones,
                now=task_time.monotonic(),
            )
            if is_ready_to_cast_inland(f, water_mask=after_water)
            and (
                fish_align_tol_y <= 0.0
                or float(f.cy) >= float(fish_align_row_y) - float(fish_align_tol_y)
            )
            and (
                not reach_gate
                or _inland_cast_reachable(
                    f,
                    water_side=reach_water_side,
                    frame_size=(after_cap.shape[1], after_cap.shape[0]),
                )
            )
        ]
        if not nearby_ready:
            break
        next_confirmed = _confirm_inland_fish(
            runtime,
            nearby_ready[0],
            detect_fish,
            target_quality=target_quality,
            skip_zones=skip_zones,
        )
        if next_confirmed is None:
            break
        cur_target, cur_frame = next_confirmed

    if approach_res is not None:
        with timed("approach"):
            _return_to_white_line(runtime, adapter, approach_res, plan_line_fn=plan_frame, skip_zones=skip_zones)
    return ("continue", next_skip_until)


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
    if req_model == "v4":
        seg = get_inland_segmenter("v4")
        if seg is not None:
            return (seg, "v4", str(seg.backend))
        runtime.log("经典轻量白线模型（v4）不可用，已自动回退至默认 4 类模型（v6）。")
        fallback = get_inland_segmenter()
        if fallback is not None:
            return (fallback, "v4_fallback_v6", str(fallback.backend))
        return (None, "cv", "cv")
    seg = get_inland_segmenter()
    if seg is not None:
        return (seg, "v6", str(seg.backend))
    return (None, "cv", "cv")


def _format_inland_seg_label(active_line_model: str, seg: InlandSegmenterAI | None) -> str:
    if seg is None:
        return "纯白线视觉"
    if active_line_model == "v4":
        return f"AI 语义分割 v4 320×192 经典混合({seg.backend})"
    return f"AI 语义分割 v6 480×288({seg.backend})"


def _emit_inland_telemetry(
    counters: _SessionCounters,
    *,
    runtime: Runtime,
    patrol: _ContinuousLinePatrol,
    budget: TimeBudget | None,
    target_quality: str,
    cast_strategy_key: str,
    route_end_mode: str,
    enable_sprint: bool,
    line_model: str,
    seg_backend: str,
) -> None:
    from maapetit.agent.telemetry import record_task_metrics

    t_stop_reason = counters.telemetry_stop_reason or (
        "stopped" if runtime.stopped else ("user_goal" if counters.stop_reason else "completed")
    )
    extra: dict[str, object] = {}
    if budget is not None:
        seg_stats = budget.stats("seg")
        if int(seg_stats["count"]) > 0:
            extra["seg_ms_p50"] = round(float(seg_stats["p50_ms"]), 1)
            extra["seg_ms_p95"] = round(float(seg_stats["p95_ms"]), 1)
        patrol_s = round(budget.get("patrol"), 1)
        approach_s = round(budget.get("approach"), 1)
        aim_s = round(budget.get("aim"), 1)
        bite_s = round(budget.get("bite_wait") + budget.get("settle"), 1)
        eat_s = round(budget.get("eat"), 1)
        if patrol_s > 0.0:
            extra["patrol_s"] = patrol_s
        if approach_s > 0.0:
            extra["approach_s"] = approach_s
        if aim_s > 0.0:
            extra["aim_s"] = aim_s
        if bite_s > 0.0:
            extra["bite_s"] = bite_s
        if eat_s > 0.0:
            extra["eat_s"] = eat_s
    if counters.hud_recheck_false_stops > 0:
        extra["hud_recheck_false_stops"] = counters.hud_recheck_false_stops
    record_task_metrics(
        mode="inland_lake",
        casts=counters.casts,
        catches=counters.catches,
        gold_catches=counters.gold_catches,
        eats=counters.eats,
        grid_steps=patrol.grid_steps,
        aim_cancels=counters.aim_cancels,
        cancel_reasons=dict(counters.cancel_reasons),
        escaped=counters.escaped,
        misses=counters.misses,
        timeouts=counters.misses,
        target_quality=target_quality,
        cast_strategy=cast_strategy_key,
        route_end_mode=route_end_mode,
        enable_sprint=enable_sprint,
        line_model=line_model,
        seg_backend=seg_backend,
        stop_reason=t_stop_reason,
        **extra,
    )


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
    """Execute smooth 2D Pure Pursuit white-line inland-lake auto-fishing loop."""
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
    adaptive_tracker = CoastalAdaptiveTracker()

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
    fuse_cv_white_line = active_line_model == "v4"
    route_end_mode = _normalize_route_end_mode(params.get("route_end_mode", "turnaround"))
    # Water-edge following is an explicit opt-in. White-line patrol stays the default so
    # existing projects keep every route-end behavior without silent changes.
    patrol_source = str(
        params.get("patrol_source")
        or os.environ.get("MAAPETIT_INLAND_PATROL", "")
        or "white_line"
    ).strip().lower()
    if patrol_source not in ("water_edge", "white_line"):
        patrol_source = "white_line"
    # Water-edge mode treats the whole pond bank as one closed loop and has no concept of an
    # open line's route end. Respect the UI's stop-at-end contract by falling back visibly.
    if patrol_source == "water_edge" and route_end_mode == "stop":
        runtime.log(
            "已选择「沿塘水岸」巡逻，但当前终点动作是「走到白线终点自动停止」；"
            "水岸模式只支持环塘闭环，本次自动改用白线路线以保留终点停止行为。"
        )
        patrol_source = "white_line"
    # Only meaningful when the built-in AI segmenter and default contour planner are active.
    water_edge_patrol = patrol_source == "water_edge" and inland_seg is not None and use_default_plan
    if patrol_source == "water_edge" and not water_edge_patrol:
        runtime.log("当前没有可用的水域分割/默认寻路器，「沿塘水岸」不可用，本次改用白线路线。", detail=True)

    def _segment_frame(img: Frame) -> InlandSegResult | None:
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
    _plan_state: dict[str, Any] = {
        "water_miss_streak": 0,
        "in_fallback": False,
        "fallback_logged_at": -999.0,
        "align_log_at": -999.0,
        "search_log_at": -999.0,
    }
    # Water-edge direction lock: -1 = bank on the character's left (clockwise), +1 = right
    # (counter-clockwise), 0 = not yet determined. Locked once after startup and kept for the
    # whole run; only a reversed heading triggers an in-place U-turn back to the locked loop.
    water_dir_state: dict[str, Any] = {
        "side": 0,
        "armed": False,
        "last_uturn_log_at": -999.0,
    }
    water_fish_row_y = float(PLAYER_TILE_CENTER_XY[1])
    water_px_scale_y = 1.0

    def _fish_aligned_for_cast(f: FishShadow) -> bool:
        if not water_edge_patrol:
            return True
        return float(f.cy) >= water_fish_row_y - WATER_EDGE_FISH_ALIGN_TOL_Y_PX * water_px_scale_y

    def _plan_white_line(img: Frame, seg_res: InlandSegResult | None = None) -> LineContour2DPlan:
        sr = _segment_frame(img) if seg_res is None else seg_res
        wl_m = sr.white_line_mask if (sr is not None and sr.white_line_px >= 600) else None
        pref = patrol_ref[0].pivot_lock_sign if patrol_ref else 0
        return plan_white_line_contour_2d(
            img,
            seg_white_line_mask=wl_m,
            preferred_side_sign=pref,
            fuse_cv_white_line=fuse_cv_white_line,
        )

    def _plan_water_edge(img: Frame, seg_res: InlandSegResult | None = None) -> LineContour2DPlan | None:
        sr = _segment_frame(img) if seg_res is None else seg_res
        if sr is None or sr.water_px < WATER_EDGE_MIN_WATER_PX or sr.water_mask is None:
            return None
        pref = patrol_ref[0].pivot_lock_sign if patrol_ref else 0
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
        if wp.search_turn:
            now_mono = task_time.monotonic()
            if now_mono - float(_plan_state["search_log_at"]) >= 2.5:
                _plan_state["search_log_at"] = now_mono
                runtime.log(
                    "【水岸寻路】正前方看不到脚下岸线（隔水的对岸岸线已忽略），"
                    f"停步原地向{'右' if wp.bearing_deg > 0 else '左'}转找脚下岸线。",
                    detail=True,
                )
        if water_dir_state["armed"] and locked_side == 0:
            # Startup could not tell the water side; lock it from the first stable plan.
            sx, sy = img.shape[1] / 1280.0, img.shape[0] / 720.0
            anchor_x, anchor_y = float(PLAYER_TILE_CENTER_XY[0]) * sx, float(PLAYER_TILE_CENTER_XY[1]) * sy
            probe_h = (
                wp.preview_xy[0] - anchor_x,
                wp.preview_xy[1] - anchor_y,
            )
            side = detect_water_side(
                sr.water_mask,
                (anchor_x, anchor_y),
                probe_h,
                standoff_px=WATER_EDGE_STANDOFF_PX,
            )
            if side != 0:
                water_dir_state["side"] = side
                locked_side = side
                runtime.log(
                    f"【水岸方向】河岸在人物{'左侧 → 顺时针（CW）' if side < 0 else '右侧 → 逆时针（CCW）'}巡岸，"
                    "方向已锁定（不随意反向；仅在朝向相反时原地掉头）。",
                    detail=True,
                )
        if (
            locked_side != 0
            and wp.found
            and abs(wp.bearing_deg) >= 170.0
        ):
            now_mono = task_time.monotonic()
            if now_mono - float(water_dir_state["last_uturn_log_at"]) >= 1.5:
                water_dir_state["last_uturn_log_at"] = now_mono
                runtime.log(
                    f"【水岸方向】当前朝向与锁定巡岸方向相反（水域在另一侧），"
                    f"停步原地掉头{'向右' if wp.bearing_deg > 0 else '向左'}回到锁定方向。",
                    detail=True,
                )
        return wp

    def _plan_frame(img: Frame, seg_res: InlandSegResult | None = None) -> LineContour2DPlan:
        if not use_default_plan:
            return plan_line_fn(img)
        if not water_edge_patrol:
            return _plan_white_line(img, seg_res)
        wp = _plan_water_edge(img, seg_res)
        if wp is not None and wp.found:
            if _plan_state["in_fallback"]:
                runtime.log("【水岸巡逻】水域岸线重新锁定，已从白线回退切回水岸寻路。", detail=True)
            _plan_state["in_fallback"] = False
            _plan_state["water_miss_streak"] = 0
            if patrol_ref:
                patrol_ref[0].using_white_fallback = False
            return wp
        miss_streak = int(_plan_state["water_miss_streak"]) + 1
        _plan_state["water_miss_streak"] = miss_streak
        now_mono = task_time.monotonic()
        if miss_streak < 3:
            # Transient segmentation flicker (1-2 ticks): hold position and retry water-edge next
            # tick instead of trusting a white-line plan that snow may have turned into noise.
            if patrol_ref:
                patrol_ref[0].using_white_fallback = False
            return LineContour2DPlan(found=False, at_dead_end=False)
        plan = _plan_white_line(img, seg_res)
        if (not _plan_state["in_fallback"]) or (now_mono - float(_plan_state["fallback_logged_at"])) >= 20.0:
            _plan_state["in_fallback"] = True
            _plan_state["fallback_logged_at"] = now_mono
            runtime.log(
                f"【水岸巡逻】水域岸线连续 {miss_streak} 次未锁定（水域不足或岸线带缺失），"
                f"回退白线寻路（回退结果：{'找到白线' if plan.found else '未找到'}）。",
                detail=True,
            )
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

        def _detect_fish_default(img: Frame) -> list[FishShadow]:
            return detect_inland_fish_shadows(
                img,
                use_inland_seg=(inland_seg is not None),
                inland_segmenter=inland_seg,
            )

        detect_fish = _detect_fish_default

    def _detect_fish_with_water(
        img: Frame,
        water_mask: Frame | None = None,
        *,
        for_escape: bool = False,
    ) -> list[FishShadow]:
        if fish_detector_fn is not None:
            return detect_fish(img)
        return detect_inland_fish_shadows(
            img,
            conf_fish=INLAND_AI_ESCAPE_CONF_FISH if for_escape else INLAND_AI_CONF_FISH,
            mask_route_line=not for_escape,
            water_mask=water_mask,
            use_inland_seg=(water_mask is None and inland_seg is not None),
            inland_segmenter=inland_seg,
        )

    bite_timeout = max(8.0, min(40.0, float(params.get("bite_timeout", 20.0))))
    reel_timeout = max(15.0, min(60.0, float(params.get("reel_timeout", 45.0))))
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
    approach_shore = bool(params.get("approach_shore", True))
    target_quality = normalize_fish_target_quality(params.get("target_quality", "all"))
    cast_strategy = resolve_coastal_cast_strategy(params.get("cast_strategy"))
    max_grid_steps = max(0, int(params.get("max_grid_steps", 0)))
    footprints_vision = CollectionAssistVision() if bool(params.get("auto_claim_footprints", False)) else None
    footprints_state = HudFootprintsClaimState.from_params(params)
    if footprints_vision is not None:
        warn_if_invalid_scheduled_footprints_time(runtime, footprints_state)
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
    patrol.source_label = "水域岸线" if water_edge_patrol else "白线"
    patrol_ref.append(patrol)
    counters = _SessionCounters()
    harvest_counts: Counter[str] = Counter()
    skip_zones: list[SkipZone] = []
    skip_fish_until: float = 0.0
    tracker = (
        FishingSessionTracker(
            "inland_lake",
            record_harvest=record_harvest,
            meta={
                "target_quality": target_quality,
                "cast_strategy": cast_strategy.key,
                "route_end_mode": route_end_mode,
                "line_model": active_line_model,
                "patrol_profile": "water_edge_2d" if water_edge_patrol else "line_contour_2d",
                "maa_task_id": maa_task_id,
            },
            clock=active_clock(),
        )
        if stats_tracker is None
        else stats_tracker
    )
    stop_ctrl = FishingStopController(stop_policy)
    sampler = CoastalSampleCollector(mode="inland_lake", controller=runtime.controller)

    def _summary(ending: str) -> str:
        reason_tag = "" if ending == "已停止" else format_stop_reason_tag(counters.stop_reason)
        eat_note = f"，自动进食 {counters.eats} 次" if counters.eats > 0 else ""
        fp_note = f"，顺手领足迹 {footprints_state.total_claimed} 项" if footprints_state.total_claimed > 0 else ""
        harvest_summary = format_harvest_summary(
            harvest_counts, counters.catches, fish_rarity=tracker.fish_rarity
        )
        harvest_note = f"；渔获统计：{harvest_summary}" if harvest_summary else ""
        return (
            f"鱼塘自动钓鱼{ending}{reason_tag}：沿巡逻路线走 {patrol.grid_steps} 步，"
            f"共抛竿 {counters.casts} 次，完成收竿 {counters.catches} 条{eat_note}{fp_note}{harvest_note}。"
        )

    def _footprints_account_key() -> str | None:
        acct: object = getattr(tracker, "account_key", None)
        if isinstance(acct, str) and acct and acct != "default":
            return acct
        return None

    popup_state = _PatrolPopupState()
    budget: TimeBudget | None = None

    try:
        budget = start_budget()
        if not ensure_fishing_rod_equipped(runtime, adapter, f_vision):
            if not runtime.stopped and _clear_startup_blocking_popup(
                runtime, f_vision, allow_blurred_rod_hint=False
            ):
                if runtime.stopped:
                    counters.stop_reason = "手动停止"
                    counters.telemetry_stop_reason = "stopped"
                    return InlandLakeFishingResult(False, 0, 0, 0, 0, "stopped")
                if not ensure_fishing_rod_equipped(runtime, adapter, f_vision):
                    counters.telemetry_stop_reason = "rod_equip_failed"
                    return InlandLakeFishingResult(False, 0, 0, 0, 0, "rod_equip_failed")
            else:
                counters.telemetry_stop_reason = "rod_equip_failed"
                return InlandLakeFishingResult(False, 0, 0, 0, 0, "rod_equip_failed")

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
            return InlandLakeFishingResult(False, 0, 0, 0, 0, "stopped")

        ok, start_reason, start_frame, light = patrol.startup(
            runtime, adapter, align_camera=align_camera
        )
        if not ok:
            if start_reason == "empty_frame":
                runtime.log("未获取到游戏画面，鱼塘自动钓鱼停止。")
            counters.telemetry_stop_reason = start_reason or "no_start_line"
            return InlandLakeFishingResult(False, 0, 0, 0, 0, counters.telemetry_stop_reason)
        if start_frame is None:
            counters.telemetry_stop_reason = "empty_frame"
            runtime.log("未获取到游戏画面，鱼塘自动钓鱼停止。")
            return InlandLakeFishingResult(False, 0, 0, 0, 0, "empty_frame")
        water_px_scale_y = max(1, start_frame.shape[0]) / 720.0
        water_fish_row_y = float(PLAYER_TILE_CENTER_XY[1]) * water_px_scale_y

        sampler.submit(
            start_frame,
            "inland_startup",
            meta={
                "frame_kind": "startup",
                "line_model": active_line_model,
                "seg_backend": seg_backend,
                "route_end_mode": route_end_mode,
            },
        )

        if water_edge_patrol:
            water_dir_state["armed"] = True
            start_seg = _segment_frame(start_frame)
            start_wm = (
                start_seg.water_mask
                if (start_seg is not None and start_seg.water_px >= WATER_EDGE_MIN_WATER_PX)
                else None
            )
            start_side = (
                detect_water_side(
                    start_wm,
                    heading_xy=(0.0, -1.0),
                    standoff_px=WATER_EDGE_STANDOFF_PX,
                )
                if start_wm is not None
                else 0
            )
            water_dir_state["side"] = start_side
            if start_side != 0:
                runtime.log(
                    f"【水岸方向】启动时河岸在人物{'左侧 → 顺时针（CW）' if start_side < 0 else '右侧 → 逆时针（CCW）'}，"
                    "巡岸方向已锁定（不随意反向；仅在朝向相反时原地掉头）。"
                )
            else:
                runtime.log("【水岸方向】启动时水域左右侧别暂不明确，将在首次稳定锁定岸线后确定巡岸方向。", detail=True)

        stop_ctrl.start()
        tracker.try_detect_account(runtime, frame=start_frame)
        if water_edge_patrol:
            runtime.log(
                "已启用鱼塘专属快速瞄准与贴岸巡逻参数："
                f"水岸带宽 {WATER_EDGE_STANDOFF_PX:.0f}±{WATER_EDGE_BAND_HALF_PX:.0f}px、"
                f"最多 {INLAND_MAX_CENTER_NUDGES} 次抛前收心/移动预判、"
                f"鱼影齐平容差 {WATER_EDGE_FISH_ALIGN_TOL_Y_PX:.0f}px；"
                "水岸模式沿整塘岸线循环，不执行白线终点动作。",
                detail=True,
            )
        end_mode_zh = "终点自动掉头往返" if route_end_mode == "turnaround" else "到达白线终点停止"
        quality_zh = {
            "all": "全部鱼影",
            "gold_priority": "优先金边",
            "gold_only": "仅钓金边",
        }.get(target_quality, target_quality)
        sprint_zh = "直道自动奔跑" if enable_sprint else "全程步行"
        seg_zh = _format_inland_seg_label(active_line_model, inland_seg)
        if footprints_vision is not None and footprints_vision.ready:
            fp_zh = (
                f"，每日 {footprints_state.normalized_scheduled_time} 定时领足迹"
                if footprints_state.is_scheduled_mode
                else "，自动领足迹"
            )
        else:
            fp_zh = ""
        if water_edge_patrol:
            patrol_zh = (
                f"2D 贴岸平行水岸线追踪（水域岸线向陆侧偏移 {WATER_EDGE_STANDOFF_PX:.0f}px、带宽 ±{WATER_EDGE_BAND_HALF_PX:.0f}px，"
                "短前瞻贴边行走、拐角原地转；河岸左→顺时针/右→逆时针锁定方向；"
                f"鱼影走到与人物齐平（行 y≥{water_fish_row_y - WATER_EDGE_FISH_ALIGN_TOL_Y_PX * water_px_scale_y:.0f}）再抛竿并瞄准鱼影中心；"
                "白线寻路作容错回退）"
            )
            end_mode_note = "沿塘岸线闭环（不执行开放白线终点动作）"
        else:
            patrol_zh = "2D 连续沿线追踪"
            end_mode_note = end_mode_zh
        runtime.log(
            f"鱼塘自动钓鱼已启动（{stop_policy.startup_target_note()}，抛竿策略：{cast_strategy.label_zh}，"
            f"{quality_zh}，{end_mode_note}，{sprint_zh}{fp_zh}；"
            f"{patrol_zh} + {seg_zh}，{light_zh(light, sunrise_h, sunset_h)}）。"
        )

        # Motion-aware stall watchdog state.
        wd_last_casts = counters.casts
        wd_last_catches = counters.catches
        wd_last_progress_at = task_time.monotonic()
        wd_last_rescue_at = -999.0
        wd_last_action_at = -999.0
        wd_no_progress_rescues = 0
        wd_prev_frame: Frame | None = start_frame.copy()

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

            # A no-cast gap is only a stall when the world stops moving too. Normal patrol
            # looking for rare fish keeps shifting the ground and must never be interrupted.
            now_wd = task_time.monotonic()
            wd_motion_px = 0.0
            if wd_prev_frame is not None and wd_prev_frame.shape[:2] == frame.shape[:2]:
                wd_shift = _measure_ground_shift_px(wd_prev_frame, frame)
                wd_motion_px = math.hypot(wd_shift[0], wd_shift[1])
            wd_prev_frame = frame.copy()
            wd_moving = wd_motion_px >= STUCK_WATCHDOG_MIN_MOTION_PX
            counters_changed = (
                counters.casts != wd_last_casts or counters.catches != wd_last_catches
            )
            if wd_moving or counters_changed:
                wd_last_progress_at = now_wd
                wd_no_progress_rescues = 0
            if counters_changed:
                wd_last_casts = counters.casts
                wd_last_catches = counters.catches
            wd_decision = _inland_stuck_watchdog_decision(
                now_wd,
                last_progress_at=wd_last_progress_at,
                rescues=wd_no_progress_rescues,
                last_rescue_at=wd_last_rescue_at,
                last_action_at=wd_last_action_at,
                moving=wd_moving,
                target_quality=target_quality,
            )
            if wd_decision == "rescue":
                idle_s = now_wd - wd_last_progress_at
                wd_no_progress_rescues += 1
                wd_last_rescue_at = now_wd
                wd_last_action_at = now_wd
                runtime.log(
                    f"【防卡看门狗】画面位移仅 {wd_motion_px:.1f}px/帧，已 {idle_s:.0f}s 没有有效移动或抛竿（疑似顶墙/卡岸），"
                    f"执行第 {wd_no_progress_rescues}/{max(1, STUCK_NO_PROGRESS_MAX_RESCUES)} 次脱困："
                    "停步、完整俯视复位镜头、后退 0.45s、清转向锁，再重新规划。",
                    detail=True,
                )
                patrol.stop_walk(adapter)
                wd_frame = runtime.capture()
                if wd_frame is not None:
                    try:
                        patrol.sync_sprint(runtime, adapter, wd_frame, now_wd, want=False, reason="防卡看门狗")
                    except TaskStopped:
                        raise
                    except Exception:
                        pass
                patrol.reset_stuck_state()
                skip_zones.clear()
                skip_fish_until = 0.0
                wd_prev_frame = None
                pitch_to_top_down(runtime, adapter, steps=4, dy_step=200, camera_move_fn=patrol._cam)
                _hold_keys_pulse(adapter, ("backward",), 0.45)
                runtime.sleep(0.08)
                continue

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
            )
            if guard_status == "continue":
                continue
            if guard_status == "stop":
                break
            if guard_status in ("stopped", "rod_equip_failed", "network_disconnected", "overlay_blocked"):
                return InlandLakeFishingResult(
                    False, counters.catches, counters.casts, counters.eats, patrol.grid_steps, guard_status
                )

            now_t = task_time.monotonic()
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

            seg_res = _segment_frame(frame)
            water_mask = seg_res.water_mask if (seg_res is not None and seg_res.water_px >= 2000) else None
            can_scan_fish = now_t >= skip_fish_until
            castable = (
                filter_castable_inland_fishes(
                    _detect_fish_with_water(frame, water_mask=water_mask),
                    target_quality=target_quality,
                    skip_zones=skip_zones,
                    now=now_t,
                )
                if can_scan_fish
                else []
            )

            retry = counters.range_retry
            if retry is not None:
                if retry.expired(patrol.walk_seconds, now_t):
                    runtime.log("沿白线未能靠近原鱼影，结束本次越界追踪。", detail=True)
                    skip_zones.append((retry.target.cx, retry.target.cy, now_t + SKIP_ZONE_OUT_OF_RANGE_TTL_S))
                    counters.range_retry = None
                    castable = []
                else:
                    closer = retry.observe(castable, patrol.walk_seconds)
                    castable = [closer] if closer is not None else []
            approaching_fish = counters.range_retry is not None
            if castable:
                ready_fishes = [
                    f
                    for f in castable
                    if is_ready_to_cast_inland(f, water_mask=water_mask)
                    and _fish_aligned_for_cast(f)
                    and (
                        not water_edge_patrol
                        or _inland_cast_reachable(
                            f,
                            water_side=int(water_dir_state["side"]),
                            frame_size=(frame.shape[1], frame.shape[0]),
                        )
                    )
                ]
                if ready_fishes:
                    best_fish = ready_fishes[0]
                    patrol.stop_walk(adapter)
                    patrol.sync_sprint(runtime, adapter, frame, now_t, want=False)
                    confirmed = _confirm_inland_fish(
                        runtime,
                        best_fish,
                        detect_fish,
                        target_quality=target_quality,
                        skip_zones=skip_zones,
                    )
                    if runtime.stopped:
                        counters.stop_reason = "手动停止"
                        return InlandLakeFishingResult(
                            False, counters.catches, counters.casts, counters.eats, patrol.grid_steps, "stopped"
                        )
                    if confirmed is not None:
                        if counters.range_retry is not None:
                            runtime.log("沿白线已靠近原鱼影，复核通过，补抛一次。", detail=True)
                        school_status, new_skip_until = _run_confirmed_school_session(
                            runtime,
                            adapter,
                            patrol,
                            initial_target=confirmed[0],
                            initial_frame=confirmed[1],
                            water_mask=water_mask,
                            # Water-edge patrol already hugs the bank, so
                            # skip stepping to the air-wall and back (saves ~0.5-1.5 s per fish).
                            approach_shore=(approach_shore and not water_edge_patrol),
                            segment_frame=_segment_water_only,
                            plan_frame=_plan_frame,
                            detect_fish=detect_fish,
                            detect_fish_with_water=lambda img, wm: _detect_fish_with_water(
                                img, water_mask=wm, for_escape=True
                            ),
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
                            direct_first_move=cast_strategy.direct_first_move,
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
                            fish_align_tol_y=(
                                WATER_EDGE_FISH_ALIGN_TOL_Y_PX * water_px_scale_y if water_edge_patrol else 0.0
                            ),
                            fish_align_row_y=water_fish_row_y,
                            reach_gate=water_edge_patrol,
                            reach_water_side=int(water_dir_state["side"]),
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
                    approaching_fish = True
                    if water_edge_patrol:
                        ahead_ready = [
                            f for f in castable
                            if is_ready_to_cast_inland(f, water_mask=water_mask) and not _fish_aligned_for_cast(f)
                        ]
                        w_side = int(water_dir_state["side"])
                        unreachable_ready = [
                            f
                            for f in castable
                            if is_ready_to_cast_inland(f, water_mask=water_mask)
                            and _fish_aligned_for_cast(f)
                            and not _inland_cast_reachable(
                                f,
                                water_side=w_side,
                                frame_size=(frame.shape[1], frame.shape[0]),
                            )
                        ] if water_edge_patrol else []
                        if (ahead_ready or unreachable_ready) and (now_t - float(_plan_state["align_log_at"])) >= 2.5:
                            _plan_state["align_log_at"] = now_t
                            if ahead_ready:
                                f0 = ahead_ready[0]
                                runtime.log(
                                    f"【水岸找鱼】鱼影=({int(f0.cx)},{int(f0.cy)}) 还在人物前方"
                                    f"（角色行 y≈{water_fish_row_y:.0f}，齐平线 y≥{water_fish_row_y - WATER_EDGE_FISH_ALIGN_TOL_Y_PX * water_px_scale_y:.0f}），"
                                    "继续贴岸平行走到齐平再抛竿。",
                                    detail=True,
                                )
                            else:
                                f0 = unreachable_ready[0]
                                sx, sy = frame.shape[1] / 1280.0, frame.shape[0] / 720.0
                                anchor_x, anchor_y = INLAND_REACH_ANCHOR_X * sx, INLAND_REACH_ANCHOR_Y * sy
                                fdx = abs(float(f0.cx) - anchor_x) / sx
                                fdy = (float(f0.cy) - anchor_y) / sy
                                opp = (w_side < 0 and f0.cx > anchor_x) or (w_side > 0 and f0.cx < anchor_x)
                                lim = _inland_cast_reach_limit_px(fdy, opposite_side=bool(opp))
                                runtime.log(
                                    f"【水岸找鱼】鱼影=({int(f0.cx)},{int(f0.cy)}) 已齐平但超出当前站位落点可达范围"
                                    f"（横向 {fdx:.0f}px > 上限≈{lim:.0f}px），继续贴岸走到更易甩到的位置再抛。",
                                    detail=True,
                                )

            plan = _plan_frame(frame, seg_res=seg_res)
            if debug_hud.is_active():
                debug_hud.update_fishing(
                    mode="inland_lake",
                    phase="patrolling",
                    phase_label=("鱼塘 水岸巡逻" if water_edge_patrol else "鱼塘 2D 沿线巡逻"),
                    detail=(
                        f"bearing={plan.bearing_deg:+.1f}° preview={plan.preview_bearing_deg:+.1f}° "
                        f"reach={int(plan.reach_px)}px {'RUN' if patrol.currently_sprinting else 'WALK'}"
                    ),
                    cast_no=counters.casts,
                    catches=counters.catches,
                )

            if water_edge_patrol:
                # Only brake for a fish that is close enough to align soon; far
                # up-bank fish (> brake distance) no longer force the patrol down to walking.
                fish_brake = any(
                    float(f.cy) >= water_fish_row_y - WATER_EDGE_SPRINT_BRAKE_AHEAD_PX * water_px_scale_y
                    for f in castable
                )
            else:
                fish_brake = approaching_fish or bool(castable)
            with timed("patrol"):
                step_status, fwd_px = patrol.step(
                    runtime,
                    adapter,
                    frame,
                    plan,
                    now=now_t,
                    align_camera=align_camera,
                    loop_at_end=(route_end_mode == "turnaround"),
                    has_fish_candidate=fish_brake,
                    # Do not sprint away from a skipped fish or an out-of-range target being retried.
                    enable_sprint=enable_sprint and now_t >= skip_fish_until and counters.range_retry is None,
                )
            if step_status == "moved":
                skip_zones = shift_skip_zones(skip_zones, shift_dy=fwd_px, now=task_time.monotonic())
            elif step_status == "turned_around":
                skip_zones.clear()
                skip_fish_until = 0.0
            elif step_status == "corner_needs_camera":
                counters.stop_reason = "需要自动转镜头"
                counters.telemetry_stop_reason = "corner_needs_camera"
                runtime.log(f"巡逻路线（{patrol.source_label}）在此转弯或到达终点，但未开启自动转镜头，鱼塘自动钓鱼停止。")
                return InlandLakeFishingResult(
                    False, counters.catches, counters.casts, counters.eats, patrol.grid_steps, "corner_needs_camera"
                )
            elif step_status == "line_lost":
                counters.stop_reason = "丢失巡逻路线"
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
                if water_edge_patrol:
                    runtime.log(
                        f"前方水域岸线与回退白线均不可用，鱼塘自动钓鱼停止（共钓获 {counters.catches} 条）。"
                        "请确认镜头能看清鱼塘水面与岸线（未被弹窗/遮挡物挡住）后重试。"
                    )
                else:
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
        if not counters.telemetry_stop_reason:
            counters.telemetry_stop_reason = "user_goal" if counters.stop_reason else "completed"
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
        if budget is not None:
            stop_budget()
        patrol.close(adapter)
        adapter.release()
        finish_status = (
            "stopped"
            if runtime.stopped or counters.stop_reason in ("手动停止", "丢失白线", "丢失巡逻路线")
            else (
                "interrupted"
                if counters.telemetry_stop_reason in ("overlay_blocked", "network_disconnected")
                else "completed"
            )
        )
        tracker.finish(
            status=finish_status,
            stop_reason=counters.stop_reason,
            casts=counters.casts,
            catches=counters.catches,
            gold_catches=counters.gold_catches,
            eats=counters.eats,
            escaped=counters.escaped,
            timeouts=counters.misses,
            fish=harvest_counts,
        )
        _emit_inland_telemetry(
            counters,
            runtime=runtime,
            patrol=patrol,
            budget=budget,
            target_quality=target_quality,
            cast_strategy_key=cast_strategy.key,
            route_end_mode=route_end_mode,
            enable_sprint=enable_sprint,
            line_model=active_line_model,
            seg_backend=seg_backend,
        )
        if runtime.stopped:
            runtime.log(_summary("已停止"), after_stop=True)
        else:
            runtime.log(_summary("已完成"))


@agent_action("maapetit.inland_lake_fishing")
class InlandLakeFishingAction(CustomAction):
    """CustomAction entry for white-line inland-lake patrol auto-fishing."""

    def run(self, context, argv) -> bool:
        runtime = Runtime(context)
        adapter = runtime._foreground_input()
        params = parse_custom_param(argv.custom_action_param)
        result = run_inland_lake_fishing(
            runtime, adapter, params, context=context,
            maa_task_id=getattr(getattr(argv, "task_detail", None), "task_id", None),
        )
        return bool(result.succeeded)
