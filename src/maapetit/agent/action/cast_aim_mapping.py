"""Cast-retune calibration action for the independent cast-aim entry.

The fishing cast area is a third-person forward fan, not the full screen.  When
no explicit probe points are supplied, the calibration measures the reticle's
reachable boundary first, then samples inside that measured fan.  Unmatched
targets fall back to the actual reticle position.  This is a manual
experimental task: a valid cache is reused by default, while normal fishing
does not start calibration automatically and instead fails when the cache is
missing.  The action holds the cast button, probes the reticle, and uses the
existing land-pull cancel path before releasing.
"""
from __future__ import annotations

import math
from dataclasses import dataclass
from typing import Any, cast

import numpy as np

from maa.custom_action import CustomAction

from maapetit.agent.client_config import parse_custom_param
from maapetit.agent.cast_aim_calibration import (
    CastAimGainStore,
    mark_cast_aim_cache_used_in_process,
    normalize_cast_aim_mode,
)
from maapetit.agent.cast_aim_mapping_diagnostic import (
    MappingDiagnosticResult,
    run_input_mapping_diagnostic,
)
from maapetit.agent.coastal_vision import (
    CoastalAdaptiveTracker,
    CoastalVision,
    detect_ocean_side,
    segment_open_ocean,
)
from maapetit.agent.daily.runtime import Runtime
from maapetit.agent.fishing_vision import FishingVision, ensure_fishing_rod_equipped
from maapetit.agent.game_view import DisplayProfile
from maapetit.agent.navigation.controller import ForegroundInput, relative_camera
from maapetit.agent.navigation.line_contour import plan_white_line_contour_2d
from maapetit.agent.registration import agent_action


# Player screen center is ~(640, 420).  When no explicit target points are
# supplied, the diagnostic measures the reachable cast fan and samples at safe
# midpoints inside it instead of assuming a full-screen rectangle.


def _target_points(raw: object) -> tuple[tuple[float, float], ...] | None:
    if not isinstance(raw, (list, tuple)):
        return None
    points: list[tuple[float, float]] = []
    for item in raw:
        if not isinstance(item, (list, tuple)) or len(item) != 2:
            continue
        try:
            x, y = float(cast(Any, item[0])), float(cast(Any, item[1]))
        except (TypeError, ValueError):
            continue
        if 0.0 <= x <= 1280.0 and 0.0 <= y <= 720.0:
            points.append((x, y))
    return tuple(points) or None


@dataclass(frozen=True)
class CastAimCalibrationRun:
    skipped: bool
    succeeded: bool
    result: MappingDiagnosticResult | None = None


def cast_aim_cache_ready(
    mode: str,
    content_size: tuple[int, int] | None,
) -> bool:
    """Return True only when the mode's global calibration has both axes."""
    if content_size is None or mode not in ("coastal", "pond"):
        return False
    state = CastAimGainStore(
        normalize_cast_aim_mode(mode), content_size
    ).load_state()
    return state is not None and state.complete


def _check_calibration_water_edge(
    runtime: Runtime,
    mode: str,
    *,
    search_rotation: bool = False,
) -> tuple[bool, str | None]:
    """Reuse the existing shoreline / pond-route checks before calibrating.

    When the player is at the water's edge but currently facing inland, the
    current frame legitimately contains no water.  A calibration may rotate
    the camera around the player to find the sea/pond before failing.
    """
    rotated_steps = 0
    attempts = 12 if search_rotation else 1
    for attempt in range(attempts):
        frame = runtime.capture()
        if mode == "coastal":
            ocean = segment_open_ocean(frame, tracker=CoastalAdaptiveTracker())
            if np.count_nonzero(ocean) >= 8000:
                side = detect_ocean_side(frame, ocean_mask=ocean)
                return True, side
        else:
            plan = plan_white_line_contour_2d(frame)
            if plan.found and float(plan.dist_to_line_px) <= 220.0:
                return True, None
        if attempt + 1 >= attempts:
            break
        if runtime.stopped:
            break
        if not relative_camera(runtime.controller, 600, 0, humanize=False):
            break
        rotated_steps += 1
        runtime.sleep(0.12)
    if rotated_steps:
        for _ in range(rotated_steps):
            if runtime.stopped:
                break
            relative_camera(runtime.controller, -600, 0, humanize=False)
            runtime.sleep(0.06)
    if mode == "coastal":
        runtime.log("抛竿标定未检测到海岸水边，任务终止。")
    else:
        runtime.log("抛竿标定未检测到鱼塘水边路线，任务终止。")
    return False, None


def _seed_tracker_from_store(
    tracker: CoastalAdaptiveTracker | None,
    store: CastAimGainStore,
) -> None:
    if tracker is None:
        return
    seed = store.load_seed()
    if seed is not None:
        tracker.record_reticle_gain(
            seed.x,
            seed.y,
            observed=(seed.observed_x, seed.observed_y),
        )


def run_cast_aim_calibration(
    runtime: Runtime,
    adapter: ForegroundInput,
    fishing_vision: FishingVision,
    coastal_vision: CoastalVision,
    *,
    mode: str,
    ocean_side: str | None = None,
    cancel_direction: str | None = None,
    target_points: tuple[tuple[float, float], ...] | None = None,
    step_px: int = 80,
    force: bool = False,
    tracker: CoastalAdaptiveTracker | None = None,
    require_location: bool = True,
) -> CastAimCalibrationRun:
    """Run the independent cast calibration once, or reuse an existing cache.

    The manual calibration task uses this helper.  A missing/partial cache
    triggers the measurement; a complete cache only seeds the in-memory tracker.
    `force`, `require_location`, and `tracker` are internal test/advanced hooks,
    not exposed by the experimental task UI.
    """
    if mode not in ("coastal", "pond"):
        raise ValueError(f"Unsupported calibration mode: {mode}")
    calibration_mode = normalize_cast_aim_mode(mode)
    mark_cast_aim_cache_used_in_process()
    runtime.capture()
    viewport = getattr(runtime, "frame_viewport", None)
    content_size = getattr(viewport, "content_size", None)
    if content_size is None:
        runtime.log("无法读取游戏分辨率，跳过抛竿瞄准标定。", detail=True)
        return CastAimCalibrationRun(False, False)
    store = CastAimGainStore(calibration_mode, content_size)
    state = store.load_state()
    if not force and state is not None and state.complete:
        _seed_tracker_from_store(tracker, store)
        runtime.log(
            f"检测到已有 cast_aim_v2 标定（{mode} {content_size[0]}x{content_size[1]}），"
            "跳过标定，直接继续后续任务。",
        )
        return CastAimCalibrationRun(True, True)
    if require_location:
        water_ok, detected_side = _check_calibration_water_edge(
            runtime, mode, search_rotation=True
        )
        if not water_ok:
            return CastAimCalibrationRun(False, False)
        if mode == "coastal" and ocean_side in (None, "auto"):
            ocean_side = detected_side or "right"
            runtime.log(
                f"抛竿标定自动识别海洋方向：{'左' if ocean_side == 'left' else '右'}。",
                detail=True,
            )
    if ocean_side is None:
        ocean_side = "right"
    if not ensure_fishing_rod_equipped(runtime, adapter, fishing_vision):
        runtime.log("抛竿瞄准标定未切换到鱼竿，任务中止。", detail=True)
        return CastAimCalibrationRun(False, False)
    runtime.log(
        "标定期间请勿移动鼠标，等待标定完成；完成后将自动继续已添加的后续任务。"
    )

    seed = store.load_seed()
    navigation_gain = (seed.x, seed.y) if seed is not None else None
    table_path = store.path.with_name(f"local-{store.path.name}")
    result = run_input_mapping_diagnostic(
        runtime,
        adapter,
        coastal_vision,
        target_points=target_points,
        auto_range=target_points is None,
        ocean_side=ocean_side,
        cancel_direction=cancel_direction,
        step_px=step_px,
        calibration_mode=mode,
        local_table_path=table_path,
        navigation_gain=navigation_gain,
    )
    saved = False
    if (
        not result.cancelled
        and result.global_gain_x is not None
        and result.global_gain_y is not None
    ):
        saved = store.save(
            (result.global_gain_x, result.global_gain_y),
            needs_local=bool(result.needs_local and result.local_table_saved),
        )
        if saved:
            _seed_tracker_from_store(tracker, store)
            if not result.local_table_saved:
                try:
                    table_path.unlink(missing_ok=True)
                except OSError:
                    runtime.log(
                        "旧局部增益表清理失败；本次全局标定已禁用局部表，后续不会加载该旧文件。",
                        detail=True,
                    )
    if result.cancelled:
        runtime.log("抛竿映射标定已取消，未写入新倍率。", detail=True)
    observer_note = ""
    if result.observer_samples:
        first = result.observer_samples[0]
        last = result.observer_samples[-1]
        observer_note = (
            f"独立观测 {len(result.observer_samples)} 条，"
            f"首末准星 ({first.x:.0f},{first.y:.0f})→({last.x:.0f},{last.y:.0f})，"
        )
    range_note = ""
    if result.range_endpoints:
        radii = [
            math.hypot(ex - 640.0, ey - 420.0)
            for _name, ex, ey in result.range_endpoints
        ]
        range_note = f"可达边界半径 {min(radii):.0f}..{max(radii):.0f}px，"
    runtime.log(
        f"抛竿映射标定完成：样本 {len(result.samples)}，"
        f"{range_note}{observer_note}"
        f"全局倍率 ({result.global_gain_x},{result.global_gain_y})，"
        f"需要局部表={result.needs_local}，局部表写入={result.local_table_saved}，"
        f"缓存写入={saved}，取消={result.cancelled}，原因={result.reason or '-'}。",
        detail=True,
    )
    succeeded = (
        bool(result.samples)
        and not result.cancelled
        and result.global_gain_x is not None
        and result.global_gain_y is not None
        and saved
    )
    return CastAimCalibrationRun(False, succeeded, result)


@agent_action("maapetit.cast_aim_mapping_diagnostic")
class CastAimMappingDiagnosticAction(CustomAction):
    """Hold LMB, calibrate reticle input mapping, then safely cancel."""

    def run(self, context, argv):
        runtime = Runtime(context)
        params = parse_custom_param(getattr(argv, "custom_action_param", None), "抛竿瞄准标定参数")
        adapter = runtime._foreground_input()
        fishing_vision = FishingVision(
            fullscreen=runtime.display_profile == DisplayProfile.FULLSCREEN,
            horizontal_scale_fn=lambda: runtime.capture_horizontal_scale,
        )
        calibration_mode = str(params.get("calibration_mode") or "coastal").strip().lower()
        if calibration_mode not in ("coastal", "pond"):
            calibration_mode = "coastal"
        try:
            step_px = max(20, min(240, int(params.get("step_px", 80))))
        except (TypeError, ValueError):
            step_px = 80
        run = run_cast_aim_calibration(
            runtime,
            adapter,
            fishing_vision,
            CoastalVision(),
            mode=calibration_mode,
            ocean_side=(
                str(params["ocean_side"])
                if params.get("ocean_side") is not None
                else None
            ),
            cancel_direction=(
                str(params["cancel_direction"])
                if params.get("cancel_direction") is not None
                else None
            ),
            target_points=_target_points(params.get("target_points")),
            step_px=step_px,
            force=bool(params.get("force", False)),
        )
        return bool(run.succeeded)
