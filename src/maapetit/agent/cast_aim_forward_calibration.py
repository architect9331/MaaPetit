"""One real forward reticle sweep for the turn-then-reach decision.

This action deliberately writes no gain, local-gain or legacy reach cache.
It returns the measured anchor and forward endpoint; the caller stores that
real measurement in the persistent forward-reach store for the fish direction.
"""
from __future__ import annotations

from dataclasses import dataclass, replace
from typing import cast

from maapetit.agent.cast_aim_calibration import (
    CalibrationAudit,
    CastAimGainStore,
    normalize_cast_aim_mode,
)
from maapetit.agent.cast_aim_forward_reach import CalibrationAuditSink
from maapetit.agent.cast_aim_mapping_diagnostic import run_input_mapping_diagnostic
from maapetit.agent.cast_aim_user_guard import CastAimUserInputGuard, guarded_relative_move
from maapetit.agent.coastal_vision import (
    CoastalAdaptiveTracker,
    CoastalVision,
    detect_ocean_side,
    segment_open_ocean,
)
from maapetit.agent.daily.runtime import Runtime
from maapetit.agent.fishing_shared import FishingModeConfig, pitch_to_top_down
from maapetit.agent.fishing_vision import FishingVision, ensure_fishing_rod_equipped
from maapetit.agent.navigation.controller import ForegroundInput, relative_camera
from maapetit.agent.task_control import TaskStopped

_CALIBRATION_VIEW_CONFIG = FishingModeConfig(mode_label="抛竿标定")
FORWARD_DIRECTION = "up"


@dataclass(frozen=True)
class ForwardReachCalibrationRun:
    succeeded: bool = False
    anchor: tuple[float, float] | None = None
    endpoint: tuple[float, float] | None = None
    reason: str = ""
    cancelled: bool = False


def _resolve_ocean_side(
    runtime: Runtime,
    mode: str,
    ocean_side: str | None,
    audit: CalibrationAuditSink,
    content_size: tuple[int, int],
) -> str:
    if mode != "coastal" or ocean_side not in (None, "auto"):
        return ocean_side or "right"
    frame = runtime.capture()
    ocean_mask = segment_open_ocean(frame, tracker=CoastalAdaptiveTracker())
    detected = detect_ocean_side(frame, ocean_mask=ocean_mask) or "right"
    runtime.log(
        f"前向可达标定自动识别海洋方向：{'左' if detected == 'left' else '右'}。",
        detail=True,
    )
    audit.emit(
        "ocean_side",
        side=detected,
        auto=True,
        mode=normalize_cast_aim_mode(mode),
        res=list(content_size),
        src="detected",
    )
    return detected


def run_forward_reach_calibration(
    runtime: Runtime,
    adapter: ForegroundInput,
    fishing_vision: FishingVision,
    coastal_vision: CoastalVision,
    *,
    mode: str = "pond",
    ocean_side: str | None = None,
    step_px: int = 80,
    audit: CalibrationAuditSink | None = None,
) -> ForwardReachCalibrationRun:
    """Measure one forward (screen up) reach boundary from the current view."""
    if mode not in ("coastal", "pond"):
        raise ValueError(f"Unsupported calibration mode: {mode}")
    calibration_mode = normalize_cast_aim_mode(mode)
    audit = audit if audit is not None else CalibrationAudit(runtime)

    def _finish(
        ok: bool,
        reason: str,
        *,
        stage: str,
        res: tuple[int, int] | None = None,
        ocean: str | None = None,
        result: object | None = None,
        endpoint: tuple[float, float] | None = None,
    ) -> ForwardReachCalibrationRun:
        fields: dict[str, object] = {
            "ok": ok,
            "reason": reason,
            "stage": stage,
            "mode": calibration_mode,
            "saved": False,
        }
        if res is not None:
            fields["res"] = list(res)
        if ocean is not None:
            fields["ocean_side"] = ocean
        if endpoint is not None:
            fields["endpoint"] = list(endpoint)
        if result is not None:
            fields["samples_n"] = len(getattr(result, "samples", ()))
            fields["range_anchor"] = getattr(result, "range_anchor", None)
            fields["range_endpoints_n"] = len(getattr(result, "range_endpoints", ()))
        audit.emit("forward_reach_calibration_finish", **fields)
        return ForwardReachCalibrationRun(
            succeeded=ok,
            anchor=getattr(result, "range_anchor", None) if ok else None,
            endpoint=endpoint if ok else None,
            reason=reason,
            cancelled=bool(getattr(result, "cancelled", False)),
        )

    runtime.capture()
    raw_size = getattr(getattr(runtime, "frame_viewport", None), "content_size", None)
    if raw_size is None:
        runtime.log("前向可达标定失败：无法读取游戏分辨率。", detail=True)
        return _finish(False, "resolution_unavailable", stage="resolution")
    content_size = (int(raw_size[0]), int(raw_size[1]))
    if runtime.stopped:
        return _finish(False, "stopped", stage="start", res=content_size)

    resolved_side = _resolve_ocean_side(runtime, mode, ocean_side, audit, content_size)
    if not ensure_fishing_rod_equipped(runtime, adapter, fishing_vision):
        runtime.log("前向可达标定失败：未能切换到鱼竿。", detail=True)
        return _finish(False, "rod_unavailable", stage="rod", res=content_size, ocean=resolved_side)

    gain_store = CastAimGainStore(calibration_mode, content_size)
    seed = gain_store.load_seed()
    navigation_gain = (seed.x, seed.y) if seed is not None else None
    audit.emit(
        "forward_reach_calibration_start",
        mode=calibration_mode,
        res=list(content_size),
        auto_range=True,
        range_only=True,
        direction=FORWARD_DIRECTION,
        ocean_side=resolved_side,
        step_px=step_px,
        navigation_gain=navigation_gain is not None,
    )
    runtime.log("前向可达标定开始：仅测量正前方边界，不写入倍率或旧可达图缓存。", detail=True)
    pitch_to_top_down(runtime, adapter, _CALIBRATION_VIEW_CONFIG)
    if runtime.stopped:
        return _finish(False, "stopped", stage="pitch", res=content_size, ocean=resolved_side)

    user_input_guard = CastAimUserInputGuard()

    def _guarded_move(controller: object, dx: int, dy: int, *, humanize: bool | None = False) -> bool:
        return guarded_relative_move(
            user_input_guard, relative_camera, controller, dx, dy, humanize=humanize
        )

    try:
        result = run_input_mapping_diagnostic(
            runtime,
            adapter,
            coastal_vision,
            fishing_vision=fishing_vision,
            target_points=None,
            auto_range=True,
            range_directions=(FORWARD_DIRECTION,),
            range_only=True,
            ocean_side=resolved_side,
            step_px=step_px,
            calibration_mode=mode,
            local_table_path=None,
            navigation_gain=navigation_gain,
            move_fn=_guarded_move,
            interference_check=lambda: user_input_guard.interfered,
            on_measurement_end=user_input_guard.close,
            audit=cast(CalibrationAudit, audit),
        )
    except TaskStopped:
        raise
    except Exception as exc:  # noqa: BLE001 - calibration must not abort fishing
        runtime.log(
            f"前向可达标定失败：执行异常 {type(exc).__name__}: {exc}",
            detail=True,
            after_stop=runtime.stopped,
        )
        return _finish(False, "exception", stage="diagnostic", res=content_size, ocean=resolved_side)
    finally:
        user_input_guard.close()

    if user_input_guard.interfered:
        audit.emit(
            "input_interference",
            reason="user_mouse",
            previous_reason=result.reason,
            previous_cancelled=result.cancelled,
            samples_n=len(result.samples),
            direction=FORWARD_DIRECTION,
        )
        result = replace(
            result,
            cancelled=True,
            reason="user_mouse",
            global_gain_x=None,
            global_gain_y=None,
        )

    endpoint: tuple[float, float] | None = None
    for name, ex, ey in result.range_endpoints:
        if name == FORWARD_DIRECTION:
            endpoint = (float(ex), float(ey))
            break
    succeeded = (
        not result.cancelled
        and not runtime.stopped
        and result.range_anchor is not None
        and endpoint is not None
    )
    if succeeded:
        assert result.range_anchor is not None and endpoint is not None
        runtime.log(
            "前向可达标定完成：锚点 "
            f"({result.range_anchor[0]:.0f},{result.range_anchor[1]:.0f})，边界 "
            f"({endpoint[0]:.0f},{endpoint[1]:.0f})。",
            detail=True,
        )
        return _finish(
            True,
            "ok",
            stage="done",
            res=content_size,
            ocean=resolved_side,
            result=result,
            endpoint=endpoint,
        )
    reason = result.reason or ("endpoint_missing" if not result.cancelled else "cancelled")
    outcome = "已取消" if result.cancelled else "失败"
    runtime.log(
        f"前向可达标定{outcome}：{reason}",
        detail=True,
        after_stop=result.reason == "stopped",
    )
    return _finish(
        False,
        reason,
        stage="done",
        res=content_size,
        ocean=resolved_side,
        result=result,
        endpoint=endpoint,
    )
