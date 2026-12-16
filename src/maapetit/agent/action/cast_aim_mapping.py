"""Developer action for the 0A cast-reticle input-mapping diagnostic.

The fishing cast area is a third-person forward fan, not the full screen.  When
no explicit probe points are supplied, the diagnostic measures the reticle's
reachable boundary first, then samples inside that measured fan.  Unmatched
targets fall back to the actual reticle position.  The action holds the cast
button, probes the reticle, and uses the existing land-pull cancel path before
releasing.
"""
from __future__ import annotations

import math
from typing import Any, cast

from maa.custom_action import CustomAction

from maapetit.agent.client_config import parse_custom_param
from maapetit.agent.cast_aim_calibration import CastAimGainStore
from maapetit.agent.cast_aim_mapping_diagnostic import run_input_mapping_diagnostic
from maapetit.agent.coastal_vision import CoastalVision
from maapetit.agent.daily.runtime import Runtime
from maapetit.agent.fishing_vision import FishingVision, ensure_fishing_rod_equipped
from maapetit.agent.game_view import DisplayProfile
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


@agent_action("maapetit.cast_aim_mapping_diagnostic")
class CastAimMappingDiagnosticAction(CustomAction):
    """Hold LMB, sample reticle input mapping, then safely cancel."""

    def run(self, context, argv):
        runtime = Runtime(context)
        params = parse_custom_param(getattr(argv, "custom_action_param", None), "抛竿映射诊断参数")
        # Runtime.frame_viewport is populated by the first capture.  Do not read
        # it before a frame exists or the diagnostic cannot create its stores.
        runtime.capture()
        adapter = runtime._foreground_input()
        fishing_vision = FishingVision(
            fullscreen=runtime.display_profile == DisplayProfile.FULLSCREEN,
            horizontal_scale_fn=lambda: runtime.capture_horizontal_scale,
        )
        if not ensure_fishing_rod_equipped(runtime, adapter, fishing_vision):
            runtime.log("抛竿映射诊断未切换到鱼竿，任务中止。")
            return False
        viewport = getattr(runtime, "frame_viewport", None)
        content_size = getattr(viewport, "content_size", None)
        calibration_mode = str(params.get("calibration_mode") or "coastal").strip().lower()
        if calibration_mode not in ("coastal", "pond"):
            calibration_mode = "coastal"
        try:
            step_px = max(20, min(240, int(params.get("step_px", 80))))
        except (TypeError, ValueError):
            step_px = 80
        table_path = None
        navigation_gain = None
        if content_size is not None:
            store = CastAimGainStore(calibration_mode, content_size)
            table_path = store.path.with_name(f"local-{store.path.name}")
            seed = store.load_seed()
            if seed is not None:
                navigation_gain = (seed.x, seed.y)
        else:
            store = None
            table_path = None
        target_points = _target_points(params.get("target_points"))
        result = run_input_mapping_diagnostic(
            runtime,
            adapter,
            CoastalVision(),
            target_points=target_points,
            auto_range=target_points is None,
            ocean_side=str(params.get("ocean_side") or "right"),
            step_px=step_px,
            calibration_mode=calibration_mode,
            local_table_path=table_path,
            navigation_gain=navigation_gain,
        )
        if (
            store is not None
            and not result.cancelled
            and result.global_gain_x is not None
            and result.global_gain_y is not None
        ):
            store.save((result.global_gain_x, result.global_gain_y))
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
            f"抛竿映射诊断完成：样本 {len(result.samples)}，"
            f"{range_note}{observer_note}"
            f"全局倍率 ({result.global_gain_x},{result.global_gain_y})，"
            f"需要局部表={result.needs_local}，局部表写入={result.local_table_saved}，"
            f"取消={result.cancelled}，原因={result.reason or '-'}。",
            detail=True,
        )
        return (
            bool(result.samples)
            and not result.cancelled
            and result.global_gain_x is not None
            and result.global_gain_y is not None
        )
