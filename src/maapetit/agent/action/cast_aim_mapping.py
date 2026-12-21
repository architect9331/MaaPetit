"""Cast-retune calibration action for the independent cast-aim entry.

The fishing cast area is a third-person forward fan, not the full screen.  When
no explicit probe points are supplied, the calibration measures the reticle's
reachable boundary first, then samples inside that measured fan.  Unmatched
targets fall back to the actual reticle position.  Fishing calls this helper
automatically before choosing the independent cast strategy with no usable
cache; failure or mouse interference falls back to the built-in default table
and never interrupts the fishing run.  The helper holds the cast button, probes
the reticle, and uses the existing land-pull cancel path before releasing.
"""
from __future__ import annotations

import math
from collections.abc import Callable
from dataclasses import dataclass, replace

from maapetit.agent.cast_aim_calibration import (
    CAST_AIM_GAIN_MAX,
    CAST_AIM_GAIN_MIN,
    CalibrationAudit,
    CastAimGainStore,
    normalize_cast_aim_mode,
)
from maapetit.agent.cast_aim_defaults import (
    default_gain as builtin_default_gain,
)
from maapetit.agent.cast_aim_direction_reach import CARDINAL_DIRECTIONS
from maapetit.agent.cast_aim_local_gain import CastAimLocalGainTable
from maapetit.agent.cast_aim_mapping_diagnostic import (
    MappingDiagnosticResult,
    run_input_mapping_diagnostic,
)
from maapetit.agent.cast_aim_reach import (
    CastAimReachMap,
    CastAimReachStore,
    default_reach,
    reach_from_calibration,
)
from maapetit.agent.coastal_vision import (
    CoastalAdaptiveTracker,
    CoastalVision,
    detect_ocean_side,
    segment_open_ocean,
)
from maapetit.agent.daily.runtime import Runtime
from maapetit.agent.fishing_vision import FishingVision, ensure_fishing_rod_equipped
from maapetit.agent.fishing_shared import FishingModeConfig, pitch_to_top_down
from maapetit.agent.cast_aim_user_guard import CastAimUserInputGuard, guarded_relative_move
from maapetit.agent.navigation.controller import ForegroundInput, relative_camera
from maapetit.agent.task_control import TaskStopped, task_time


# Player screen center is ~(640, 420).  When no explicit target points are
# supplied, the diagnostic measures the reachable cast fan and samples at safe
# midpoints inside it instead of assuming a full-screen rectangle.

_CALIBRATION_VIEW_CONFIG = FishingModeConfig(mode_label="抛竿标定")


@dataclass(frozen=True)
class CastAimCalibrationRun:
    skipped: bool
    succeeded: bool
    result: MappingDiagnosticResult | None = None


@dataclass(frozen=True)
class CastAimDirectionCalibrationRun:
    """Outcome of measuring one cardinal reach direction without persisting caches."""

    direction: str
    succeeded: bool
    result: MappingDiagnosticResult | None = None


_CALIBRATION_FAILURE_MESSAGES: dict[str, str] = {
    "reticle_not_found": (
        "初始连续找不到抛竿准星；请站在河边/鱼塘边，选择没有红色地面、"
        "红砖等干扰的区域，并调整视角让准星清晰可见后重试。"
    ),
    "reticle_lost": (
        "扫描过程中准星持续不可见；请选择河边/鱼塘边没有红色地面、红砖等"
        "干扰的区域，保持准星清晰可见后重试。"
    ),
    "reticle_missing": (
        "回退后仍找不到准星；请选择河边/鱼塘边没有红色地面、红砖等干扰的"
        "区域后重试。"
    ),
    "input_lost": "鼠标输入发送失败，标定已取消。",
    "user_mouse": "检测到标定期间鼠标被移动，已放弃本次标定。",
    "stopped": "标定被停止，未写入倍率。",
    "range_boundary_not_found": (
        "无法测量抛竿可达范围边界；请调整站位或视角后重试。"
    ),
    "range_return_not_converged": "准星无法回到标定起点，标定失败。",
}


def _calibration_failure_message(
    result: MappingDiagnosticResult,
    saved: bool,
) -> str:
    reason = _CALIBRATION_FAILURE_MESSAGES.get(result.reason)
    if reason is not None:
        return f"抛竿标定{'已取消' if result.cancelled else '失败'}：{reason}"
    if result.cancelled:
        return "抛竿标定已取消，未写入倍率。"
    if not result.samples:
        return "抛竿标定失败：没有采集到有效样本，请确认准星可见后重试。"
    if result.global_gain_x is None or result.global_gain_y is None:
        valid_x = sum(
            1
            for sample in result.samples
            if sample.gain_x is not None
            and CAST_AIM_GAIN_MIN <= sample.gain_x <= CAST_AIM_GAIN_MAX
        )
        valid_y = sum(
            1
            for sample in result.samples
            if sample.gain_y is not None
            and CAST_AIM_GAIN_MIN <= sample.gain_y <= CAST_AIM_GAIN_MAX
        )
        return (
            "抛竿标定失败：未获得完整的 X/Y 轴有效位移"
            f"（有效样本 X={valid_x}，Y={valid_y}），"
            "请保持最俯视视角、准星清晰可见后重试。"
        )
    if not saved:
        return "抛竿标定失败：标定缓存写入失败，请检查配置目录权限或磁盘空间。"
    return "抛竿标定失败，未写入有效倍率。"


def _seed_tracker_from_store(
    tracker: CoastalAdaptiveTracker | None,
    store: CastAimGainStore,
    *,
    audit: CalibrationAudit | None = None,
) -> None:
    if tracker is None:
        return
    seed = store.load_seed()
    if seed is not None:
        tracker.record_reticle_gain(
            seed.x,
            seed.y,
            observed=(seed.observed_x, seed.observed_y),
            max_gain=CAST_AIM_GAIN_MAX,
        )
    if audit is not None:
        audit.emit(
            "gain_seed",
            ok=seed is not None,
            reason="seeded" if seed is not None else "no_seed",
            key=store.path.name,
            mode=store.mode,
            res=list(store.content_size),
            src=seed.source if seed is not None else None,
            gain=[seed.x, seed.y] if seed is not None else None,
            observed=[seed.observed_x, seed.observed_y] if seed is not None else None,
        )


def _save_builtin_reach(
    mode: str,
    content_size: tuple[int, int],
    *,
    audit: CalibrationAudit | None = None,
) -> CastAimReachMap | None:
    """Return the built-in reach map as an in-memory fallback only.

    Built-in endpoints are maintainer defaults, not this user's measured
    calibration.  Writing them to the reach cache made a later cache load look
    like a real measurement, so this helper never touches the cache file.
    """
    reach = default_reach(mode, content_size, audit=audit)
    if reach is None:
        if audit is not None:
            audit.emit(
                "builtin_reach",
                ok=False,
                reason="no_default",
                mode=mode,
                res=list(content_size),
            )
        return None
    if audit is not None:
        audit.emit(
            "builtin_reach",
            ok=True,
            reason="default",
            key=f"reach-{mode}-{content_size[0]}x{content_size[1]}.json",
            mode=mode,
            res=list(content_size),
            saved=False,
        )
    return reach


def _apply_builtin_cast_aim(
    mode: str,
    content_size: tuple[int, int],
    tracker: CoastalAdaptiveTracker | None,
    *,
    audit: CalibrationAudit | None = None,
) -> bool:
    """Seed a memory-only fallback from the maintainer's 1280x720 snapshot.

    The built-in table is not evidence that this user calibrated this mode.
    Writing it with ``observed=[True, True]`` made a later attempt to turn
    automatic calibration back on believe that a complete measured cache
    existed.  Never persist the fallback here: only a successful calibration
    may create an ``observed`` cache file.  Routine cast feedback can still
    create its own view-scoped learning files later.
    """
    gain = builtin_default_gain(mode, content_size)
    if audit is not None:
        audit.emit(
            "builtin_gain",
            ok=gain is not None,
            reason="builtin" if gain is not None else "no_default",
            mode=mode,
            res=list(content_size),
            gain=[gain[0], gain[1]] if gain is not None else None,
            tracker=tracker is not None,
            persisted=False,
        )
    if gain is None:
        return False
    if tracker is not None:
        tracker.reset_reticle_gain()
        tracker.record_reticle_gain(
            gain[0], gain[1], observed=(True, True), max_gain=CAST_AIM_GAIN_MAX
        )
    return True


def ensure_cast_aim_ready(
    runtime: Runtime,
    adapter: ForegroundInput,
    fishing_vision: FishingVision,
    coastal_vision: CoastalVision,
    *,
    mode: str,
    tracker: CoastalAdaptiveTracker | None,
    auto_calibrate: bool = True,
    status_out: dict[str, object] | None = None,
    prepare_view: Callable[[], bool] | None = None,
    audit: CalibrationAudit | None = None,
) -> bool:
    """Make the independent cast-aim entry usable, never stopping the fishing run.

    A complete existing cache is reused.  If its local table is missing, the
    cast-aim entry serves the built-in points as a read-only fallback; these
    defaults are never written as measured calibration here.  Without a cache,
    the same fishing task measures the reachable range and mouse/reticle gain
    first.  Any failure,
    including interference during the calibration, switches to the built-in
    default table and continues; later casts keep updating the gain from feedback.
    ``prepare_view`` lets a task-facing caller confirm the character/view is
    facing the water before any calibration probe; a false result skips the scan
    (and the cache is left untouched) instead of measuring the wrong view.
    """
    if audit is None:
        audit = CalibrationAudit(runtime)

    def _record_status(source: str, cal_s: float = 0.0) -> None:
        if status_out is None:
            return
        status_out["source"] = source
        if cal_s > 0.0:
            status_out["cal_s"] = round(cal_s, 1)

    audit.emit(
        "ensure_start",
        mode=mode,
        auto_calibrate=auto_calibrate,
        prepare_view=prepare_view is not None,
        status_tracked=status_out is not None,
    )
    try:
        calibration_mode = normalize_cast_aim_mode(mode)
    except ValueError:
        _record_status("none")
        audit.emit(
            "ready",
            ok=False,
            source="none",
            reason="mode_invalid",
            mode=mode,
            auto_calibrate=auto_calibrate,
        )
        return False
    viewport = getattr(runtime, "frame_viewport", None)
    content_size = getattr(viewport, "content_size", None)
    if content_size is None:
        runtime.log("无法读取游戏分辨率，抛竿瞄准本次使用通用倍率继续。", detail=True)
        _record_status("none")
        audit.emit(
            "ready",
            ok=False,
            source="none",
            reason="resolution_unavailable",
            mode=calibration_mode,
            auto_calibrate=auto_calibrate,
        )
        return False
    content_size = (int(content_size[0]), int(content_size[1]))
    store = CastAimGainStore(calibration_mode, content_size)
    state = store.load_state(audit=audit)
    if state is not None and state.complete:
        _seed_tracker_from_store(tracker, store, audit=audit)
        try:
            if CastAimReachStore(calibration_mode, content_size).load(audit=audit) is None:
                _save_builtin_reach(calibration_mode, content_size, audit=audit)
            # A missing local table is served by the cast-aim entry's read-only
            # built-in fallback.  Never persist those defaults here: they are
            # not measured device calibration, and the first real observations
            # must be allowed to replace them instead of being rejected by the
            # outlier guard against the wrong baseline.
        except (OSError, ValueError) as exc:
            audit.emit(
                "reach_cache_load",
                ok=False,
                reason="exception",
                exc=type(exc).__name__,
                key=f"reach-{calibration_mode}-{content_size[0]}x{content_size[1]}.json",
                mode=calibration_mode,
                res=list(content_size),
            )
        runtime.log("检测到已有抛竿标定，直接使用。", detail=True)
        _record_status("cache")
        audit.emit(
            "ready",
            ok=True,
            source="cache",
            reason="cache_complete",
            mode=calibration_mode,
            res=list(content_size),
            cal_attempted=False,
            cal_elapsed_s=0.0,
        )
        return True

    cal_attempted = False
    cal_elapsed_s = 0.0
    if auto_calibrate and not runtime.stopped:
        cal_attempted = True
        cal_started = task_time.monotonic()
        runtime.log(
            "首次使用独立标定瞄准：自动标定浮漂可达范围和鼠标移动倍率。"
            "标定期间请勿移动鼠标；失败会自动使用内置默认标定并继续钓鱼。"
        )
        try:
            run = run_cast_aim_calibration(
                runtime,
                adapter,
                fishing_vision,
                coastal_vision,
                mode=calibration_mode,
                tracker=tracker,
                prepare_view=prepare_view,
                audit=audit,
            )
        except TaskStopped:
            raise
        except Exception as exc:  # noqa: BLE001 - calibration must never abort fishing
            audit.emit(
                "ensure_error",
                stage="auto_calibration",
                exc=type(exc).__name__,
                mode=calibration_mode,
                res=list(content_size),
            )
            runtime.log(
                f"自动抛竿标定异常，将使用内置默认标定继续：{type(exc).__name__}: {exc}",
                detail=True,
            )
            run = None
        cal_elapsed_s = max(0.0, task_time.monotonic() - cal_started)
        if run is not None and run.succeeded:
            reach: CastAimReachMap | None = None
            reach_saved = False
            if run.result is not None:
                reach = reach_from_calibration(
                    calibration_mode,
                    content_size,
                    run.result.range_anchor,
                    run.result.range_endpoints,
                    source="measured",
                    audit=audit,
                )
            if reach is not None:
                reach_saved = bool(
                    CastAimReachStore(calibration_mode, content_size).save(reach, audit=audit)
                )
                if reach_saved:
                    runtime.log(
                        "自动抛竿标定成功：浮漂可达范围和鼠标移动倍率已实测并保存，开始使用实测标定。"
                    )
                else:
                    runtime.log(
                        "自动抛竿标定成功：浮漂移动倍率已实测并保存，但实测可达图保存失败，本次改用内置可达图继续。"
                    )
            else:
                _save_builtin_reach(calibration_mode, content_size, audit=audit)
                if run.result is not None:
                    runtime.log(
                        "自动抛竿标定成功：浮漂移动倍率已实测并保存，但实测可达图不可用，本次改用内置可达图继续。"
                    )
                else:
                    runtime.log(
                        "自动抛竿标定成功：浮漂可达范围和鼠标移动倍率已实测并保存，开始使用实测标定。"
                    )
            _record_status("calibrated", cal_elapsed_s)
            audit.emit(
                "ready",
                ok=True,
                source="calibrated",
                reason="measured" if reach is not None else "builtin_reach",
                mode=calibration_mode,
                res=list(content_size),
                cal_attempted=True,
                cal_elapsed_s=cal_elapsed_s,
                reach_built=reach is not None,
                reach_saved=reach_saved,
            )
            return True

    applied = _apply_builtin_cast_aim(calibration_mode, content_size, tracker, audit=audit)
    if applied:
        runtime.log(
            "自动抛竿标定未完成，已启用仅本次内存的内置默认标定并继续钓鱼；"
            "后续实际抛竿的反馈会继续优化倍率。"
        )
        _record_status("calibration_fallback" if cal_attempted else "builtin", cal_elapsed_s)
        audit.emit(
            "ready",
            ok=True,
            source="calibration_fallback" if cal_attempted else "builtin",
            reason="builtin_fallback",
            mode=calibration_mode,
            res=list(content_size),
            cal_attempted=cal_attempted,
            cal_elapsed_s=cal_elapsed_s,
        )
    else:
        runtime.log(
            "当前分辨率没有可用标定，也没有内置默认；"
            "本次使用通用倍率继续，实际抛竿会继续学习。",
            detail=True,
        )
        _record_status("calibration_failed" if cal_attempted else "none", cal_elapsed_s)
        audit.emit(
            "ready",
            ok=False,
            source="calibration_failed" if cal_attempted else "none",
            reason="no_usable_calibration",
            mode=calibration_mode,
            res=list(content_size),
            cal_attempted=cal_attempted,
            cal_elapsed_s=cal_elapsed_s,
        )
    return applied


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
    prepare_view: Callable[[], bool] | None = None,
    audit: CalibrationAudit | None = None,
) -> CastAimCalibrationRun:
    """Run the independent cast calibration once, or reuse an existing cache.

    Fishing calls this helper from inside its startup path. A missing/partial
    cache triggers the measurement; a complete cache only seeds the in-memory
    tracker. `force` and `tracker` are internal test/advanced hooks. Water/route
    discovery is intentionally left to the fishing task's startup search;
    calibration only needs the rod and a usable reticle mapping. ``prepare_view``
    is an optional task-supplied check that runs after the top-down lock and
    before the mapping scan; returning false aborts that scan without changing
    the cache or reach map.  The inland task uses it to face the pond with WASD
    (movement only) and then lets the original held-button float/reticle scan run.
    """
    if mode not in ("coastal", "pond"):
        raise ValueError(f"Unsupported calibration mode: {mode}")
    calibration_mode = normalize_cast_aim_mode(mode)
    if audit is None:
        audit = CalibrationAudit(runtime)
    runtime.capture()
    viewport = getattr(runtime, "frame_viewport", None)
    content_size = getattr(viewport, "content_size", None)
    if content_size is None:
        runtime.log("无法读取游戏分辨率，跳过抛竿瞄准标定。", detail=True)
        runtime.log("抛竿标定失败：无法读取游戏分辨率。")
        audit.emit(
            "calibration_finish",
            ok=False,
            skipped=False,
            cancelled=False,
            reason="resolution_unavailable",
            stage="resolution",
            mode=calibration_mode,
            saved=False,
            local_table_saved=False,
            samples_n=0,
            force=force,
            auto_range=target_points is None,
        )
        return CastAimCalibrationRun(False, False)
    store = CastAimGainStore(calibration_mode, content_size)
    state = store.load_state(audit=audit)
    if not force and state is not None and state.complete:
        _seed_tracker_from_store(tracker, store, audit=audit)
        runtime.log(
            f"检测到已有 cast_aim_v2 标定（{mode} {content_size[0]}x{content_size[1]}），"
            "跳过标定，直接继续后续任务。",
        )
        audit.emit(
            "calibration_skip",
            ok=True,
            skipped=True,
            reason="cache_complete",
            mode=calibration_mode,
            res=list(content_size),
            force=False,
            gain=[state.x, state.y],
            observed=[state.observed_x, state.observed_y],
            needs_local=state.needs_local,
        )
        return CastAimCalibrationRun(True, True)
    if mode == "coastal" and ocean_side in (None, "auto"):
        side_frame = runtime.capture()
        ocean_mask = segment_open_ocean(side_frame, tracker=CoastalAdaptiveTracker())
        ocean_side = detect_ocean_side(side_frame, ocean_mask=ocean_mask) or "right"
        runtime.log(
            f"抛竿标定自动识别海洋方向：{'左' if ocean_side == 'left' else '右'}。",
            detail=True,
        )
        audit.emit(
            "ocean_side",
            side=ocean_side,
            auto=True,
            mode=calibration_mode,
            res=list(content_size),
            src="detected",
        )
    if ocean_side is None:
        ocean_side = "right"
    if not ensure_fishing_rod_equipped(runtime, adapter, fishing_vision):
        runtime.log("抛竿瞄准标定未切换到鱼竿，任务中止。", detail=True)
        runtime.log("抛竿标定失败：未能切换到鱼竿，请确认当前可以装备鱼竿后重试。")
        audit.emit(
            "calibration_finish",
            ok=False,
            skipped=False,
            cancelled=False,
            reason="rod_unavailable",
            stage="rod",
            mode=calibration_mode,
            res=list(content_size),
            ocean_side=ocean_side,
            saved=False,
            local_table_saved=False,
            samples_n=0,
            force=force,
            auto_range=target_points is None,
        )
        return CastAimCalibrationRun(False, False)
    runtime.log("自动标定开始：先测浮漂可达范围，再测浮漂移动与鼠标输入的倍率。", detail=True)
    audit.emit(
        "calibration_start",
        mode=calibration_mode,
        res=list(content_size),
        force=force,
        ocean_side=ocean_side,
        auto_range=target_points is None,
        target_points_n=len(target_points) if target_points is not None else None,
        step_px=step_px,
        prepare_view=prepare_view is not None,
        tracker=tracker is not None,
    )
    # The production cast always fits in the top-down camera.  Measuring the
    # reticle in the third-person default view gives a different vertical gain
    # and a skewed reachable fan, so lock the same view before probing.
    pitch_to_top_down(runtime, adapter, _CALIBRATION_VIEW_CONFIG)
    if runtime.stopped:
        audit.emit(
            "calibration_finish",
            ok=False,
            skipped=False,
            cancelled=True,
            reason="stopped",
            stage="pitch",
            mode=calibration_mode,
            res=list(content_size),
            ocean_side=ocean_side,
            saved=False,
            local_table_saved=False,
            samples_n=0,
            force=force,
            auto_range=target_points is None,
        )
        return CastAimCalibrationRun(False, False)
    if prepare_view is not None:
        view_reason = "ok"
        try:
            view_ready = bool(prepare_view())
        except TaskStopped:
            raise
        except Exception as exc:  # noqa: BLE001 - a failed check must not start scanning
            view_reason = "exception"
            audit.emit(
                "prepare_view",
                ok=False,
                reason="exception",
                exc=type(exc).__name__,
                mode=calibration_mode,
                res=list(content_size),
            )
            runtime.log(
                f"抛竿标定前确认视角异常，跳过本次标定扫描：{type(exc).__name__}: {exc}",
                detail=True,
            )
            view_ready = False
        if runtime.stopped:
            audit.emit(
                "prepare_view",
                ok=False,
                reason="stopped",
                mode=calibration_mode,
                res=list(content_size),
            )
            audit.emit(
                "calibration_finish",
                ok=False,
                skipped=False,
                cancelled=True,
                reason="stopped",
                stage="prepare_view",
                mode=calibration_mode,
                res=list(content_size),
                ocean_side=ocean_side,
                saved=False,
                local_table_saved=False,
                samples_n=0,
                force=force,
                auto_range=target_points is None,
            )
            return CastAimCalibrationRun(False, False)
        if not view_ready:
            if view_reason == "ok":
                audit.emit(
                    "prepare_view",
                    ok=False,
                    reason="not_facing_water",
                    mode=calibration_mode,
                    res=list(content_size),
                )
            runtime.log(
                "抛竿标定未开始：未能确认当前正在观察稳定水面，已跳过标定扫描，"
                "不会在错误朝向下测量，也不会改写已有标定。",
                after_stop=runtime.stopped,
            )
            audit.emit(
                "calibration_finish",
                ok=False,
                skipped=False,
                cancelled=False,
                reason="view_unverified",
                stage="prepare_view",
                mode=calibration_mode,
                res=list(content_size),
                ocean_side=ocean_side,
                saved=False,
                local_table_saved=False,
                samples_n=0,
                force=force,
                auto_range=target_points is None,
            )
            return CastAimCalibrationRun(False, False)
        audit.emit(
            "prepare_view",
            ok=True,
            mode=calibration_mode,
            res=list(content_size),
        )
        runtime.log(
            "已用 WASD 面向水面，开始原来的长按左键浮漂/准星标定。",
            detail=True,
        )
    runtime.log("已自动锁定最俯视视角，开始测量准星映射。", detail=True)

    seed = store.load_seed()
    navigation_gain = (seed.x, seed.y) if seed is not None else None
    audit.emit(
        "navigation_gain",
        ok=seed is not None,
        reason="seed" if seed is not None else "no_seed",
        mode=calibration_mode,
        res=list(content_size),
        src=seed.source if seed is not None else None,
        gain=[seed.x, seed.y] if seed is not None else None,
        observed=[seed.observed_x, seed.observed_y] if seed is not None else None,
        has_seed_gain=navigation_gain is not None,
    )
    table_path = store.path.with_name(f"local-{store.path.name}")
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
            target_points=target_points,
            auto_range=target_points is None,
            ocean_side=ocean_side,
            cancel_direction=cancel_direction,
            step_px=step_px,
            calibration_mode=mode,
            local_table_path=table_path,
            navigation_gain=navigation_gain,
            move_fn=_guarded_move,
            interference_check=lambda: user_input_guard.interfered,
            on_measurement_end=user_input_guard.close,
            audit=audit,
        )
    except TaskStopped:
        raise
    except Exception as exc:
        audit.emit(
            "calibration_finish",
            ok=False,
            skipped=False,
            cancelled=False,
            reason="exception",
            stage="diagnostic",
            exc=type(exc).__name__,
            mode=calibration_mode,
            res=list(content_size),
            ocean_side=ocean_side,
            saved=False,
            local_table_saved=False,
            samples_n=0,
            force=force,
            auto_range=target_points is None,
        )
        runtime.log(
            "抛竿标定失败：标定执行过程中发生异常，将使用内置默认标定继续。",
            after_stop=runtime.stopped,
        )
        return CastAimCalibrationRun(False, False)
    finally:
        user_input_guard.close()
    if user_input_guard.interfered:
        audit.emit(
            "input_interference",
            reason="user_mouse",
            previous_reason=result.reason,
            previous_cancelled=result.cancelled,
            samples_n=len(result.samples),
        )
        result = replace(
            result,
            cancelled=True,
            reason="user_mouse",
            global_gain_x=None,
            global_gain_y=None,
        )
    saved = False
    local_table_saved = False
    if (
        not result.cancelled
        and result.global_gain_x is not None
        and result.global_gain_y is not None
    ):
        gain = (result.global_gain_x, result.global_gain_y)
        if result.needs_local and result.points:
            # First make the global cache usable with local disabled.  Only
            # after the local table is safely on disk do we flip the global
            # flag to enable it.  A failed second write leaves local ignored,
            # never a new local table paired with an old/missing global file.
            saved = store.save(gain, needs_local=False, audit=audit)
            if saved:
                table = CastAimLocalGainTable(
                    calibration_mode,
                    content_size,
                    path=table_path,
                    audit=lambda line: runtime.log(line, detail=True),
                )
                local_table_saved = bool(table.save(result.points))
                audit.emit(
                    "local_table_save",
                    ok=local_table_saved,
                    reason="written" if local_table_saved else "save_returned_false",
                    key=table_path.name,
                    mode=calibration_mode,
                    res=list(content_size),
                    points_n=len(result.points),
                    stage="before_global_enable",
                )
                if local_table_saved:
                    if not store.save(gain, needs_local=True, audit=audit):
                        local_table_saved = False
                        try:
                            table_path.unlink(missing_ok=True)
                            audit.emit(
                                "local_table_cleanup",
                                ok=True,
                                reason="rolled_back",
                                key=table_path.name,
                                mode=calibration_mode,
                                res=list(content_size),
                            )
                        except OSError as exc:
                            audit.emit(
                                "local_table_cleanup",
                                ok=False,
                                reason="unlink_failed",
                                exc=type(exc).__name__,
                                key=table_path.name,
                                mode=calibration_mode,
                                res=list(content_size),
                            )
                            runtime.log(
                                "启用局部表时全局缓存更新失败，且旧局部表清理失败；"
                                "当前全局缓存仍为禁用局部表状态。",
                                detail=True,
                            )
        else:
            saved = store.save(gain, needs_local=False, audit=audit)
        if saved:
            _seed_tracker_from_store(tracker, store, audit=audit)
            if not local_table_saved:
                try:
                    table_path.unlink(missing_ok=True)
                    audit.emit(
                        "local_table_cleanup",
                        ok=True,
                        reason="stale_removed",
                        key=table_path.name,
                        mode=calibration_mode,
                        res=list(content_size),
                    )
                except OSError as exc:
                    audit.emit(
                        "local_table_cleanup",
                        ok=False,
                        reason="unlink_failed",
                        exc=type(exc).__name__,
                        key=table_path.name,
                        mode=calibration_mode,
                        res=list(content_size),
                    )
                    runtime.log(
                        "旧局部增益表清理失败；本次全局标定已禁用局部表，后续不会加载该旧文件。",
                        detail=True,
                    )
    reach_built = False
    reach_saved = False
    if saved:
        reach = reach_from_calibration(
            calibration_mode,
            store.content_size,
            result.range_anchor,
            result.range_endpoints,
            source="measured",
            audit=audit,
        )
        if reach is not None:
            reach_built = True
            reach_saved = bool(
                CastAimReachStore(calibration_mode, store.content_size).save(reach, audit=audit)
            )
            if not reach_saved:
                runtime.log("实测可达图保存失败；后续抛竿将回退到内置可达图。", detail=True)
        else:
            _save_builtin_reach(calibration_mode, store.content_size, audit=audit)
    if local_table_saved != result.local_table_saved:
        result = replace(result, local_table_saved=local_table_saved)
    succeeded = (
        bool(result.samples)
        and not result.cancelled
        and result.global_gain_x is not None
        and result.global_gain_y is not None
        and saved
    )
    if result.cancelled:
        runtime.log("抛竿映射标定已取消，未写入新倍率。", detail=True)
    elif not succeeded:
        runtime.log("抛竿映射标定未成功，未写入有效倍率。", detail=True)
    if not succeeded:
        runtime.log(
            _calibration_failure_message(result, saved),
            after_stop=result.reason == "stopped",
        )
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
    outcome = "完成" if succeeded else ("已取消" if result.cancelled else "失败")
    runtime.log(
        f"抛竿映射标定{outcome}：样本 {len(result.samples)}，"
        f"{range_note}{observer_note}"
        f"全局倍率 ({result.global_gain_x},{result.global_gain_y})，"
        f"需要局部表={result.needs_local}，局部表写入={local_table_saved}，"
        f"缓存写入={saved}，取消={result.cancelled}，原因={result.reason or '-'}。",
        detail=True,
    )
    audit.emit(
        "calibration_finish",
        ok=succeeded,
        skipped=False,
        cancelled=result.cancelled,
        reason=result.reason or ("ok" if succeeded else "not_saved_or_invalid"),
        mode=calibration_mode,
        res=list(content_size),
        samples_n=len(result.samples),
        points_n=len(result.points),
        needs_local=result.needs_local,
        global_gain_x=result.global_gain_x,
        global_gain_y=result.global_gain_y,
        saved=saved,
        reach_built=reach_built,
        reach_saved=reach_saved,
        local_table_saved=local_table_saved,
        local_table=table_path.name,
        observer_n=len(result.observer_samples),
        range_anchor=result.range_anchor,
        range_endpoints_n=len(result.range_endpoints),
        ocean_side=ocean_side,
        force=force,
        auto_range=target_points is None,
        stage="done",
    )
    return CastAimCalibrationRun(False, succeeded, result)


def run_cast_aim_direction_calibration(
    runtime: Runtime,
    adapter: ForegroundInput,
    fishing_vision: FishingVision,
    coastal_vision: CoastalVision,
    *,
    mode: str,
    direction: str,
    ocean_side: str | None = None,
    step_px: int = 80,
    audit: CalibrationAudit | None = None,
) -> CastAimDirectionCalibrationRun:
    """Measure the measured reach boundary of one cardinal direction only.

    This deliberately writes no gain table, no local table and no reach cache.
    The caller stores the returned endpoint in its station-scoped directional
    group only after checking that the run succeeded in a safe idle state.
    ``prepare_view`` is intentionally not used here: the caller already picked
    this station and any WASD turn would move the anchor away from the fish it
    reacted to.  The existing held-button scan still uses its own cancel pull
    before releasing the left button.
    """
    if mode not in ("coastal", "pond"):
        raise ValueError(f"Unsupported calibration mode: {mode}")
    if direction not in CARDINAL_DIRECTIONS:
        raise ValueError(f"Unsupported reach direction: {direction!r}")
    calibration_mode = normalize_cast_aim_mode(mode)
    if audit is None:
        audit = CalibrationAudit(runtime)
    runtime.capture()
    content_size_raw = getattr(getattr(runtime, "frame_viewport", None), "content_size", None)
    if content_size_raw is None:
        runtime.log("方向可达标定失败：无法读取游戏分辨率。", detail=True)
        audit.emit(
            "direction_calibration_finish",
            ok=False,
            direction=direction,
            reason="resolution_unavailable",
            stage="resolution",
            mode=calibration_mode,
            saved=False,
        )
        return CastAimDirectionCalibrationRun(direction, False)
    content_size = (int(content_size_raw[0]), int(content_size_raw[1]))
    if runtime.stopped:
        audit.emit(
            "direction_calibration_finish",
            ok=False,
            direction=direction,
            reason="stopped",
            stage="start",
            mode=calibration_mode,
            res=list(content_size),
            saved=False,
        )
        return CastAimDirectionCalibrationRun(direction, False)
    if mode == "coastal" and ocean_side in (None, "auto"):
        side_frame = runtime.capture()
        ocean_mask = segment_open_ocean(side_frame, tracker=CoastalAdaptiveTracker())
        ocean_side = detect_ocean_side(side_frame, ocean_mask=ocean_mask) or "right"
        runtime.log(
            f"方向可达标定自动识别海洋方向：{'左' if ocean_side == 'left' else '右'}。",
            detail=True,
        )
        audit.emit(
            "ocean_side",
            side=ocean_side,
            auto=True,
            mode=calibration_mode,
            res=list(content_size),
            src="detected",
        )
    if ocean_side is None:
        ocean_side = "right"
    if not ensure_fishing_rod_equipped(runtime, adapter, fishing_vision):
        runtime.log("方向可达标定失败：未能切换到鱼竿。", detail=True)
        audit.emit(
            "direction_calibration_finish",
            ok=False,
            direction=direction,
            reason="rod_unavailable",
            stage="rod",
            mode=calibration_mode,
            res=list(content_size),
            ocean_side=ocean_side,
            saved=False,
        )
        return CastAimDirectionCalibrationRun(direction, False)
    store = CastAimGainStore(calibration_mode, content_size)
    seed = store.load_seed()
    navigation_gain = (seed.x, seed.y) if seed is not None else None
    runtime.log(
        f"方向可达标定开始：{direction}（仅测量该方向边界，不写入倍率或可达图缓存）。",
        detail=True,
    )
    audit.emit(
        "direction_calibration_start",
        direction=direction,
        mode=calibration_mode,
        res=list(content_size),
        auto_range=True,
        range_only=True,
        ocean_side=ocean_side,
        step_px=step_px,
        navigation_gain=navigation_gain is not None,
    )
    # The production cast fits in the top-down camera.  Do not turn with WASD;
    # the caller chose this station from a real fish detection.
    pitch_to_top_down(runtime, adapter, _CALIBRATION_VIEW_CONFIG)
    if runtime.stopped:
        audit.emit(
            "direction_calibration_finish",
            ok=False,
            direction=direction,
            reason="stopped",
            stage="pitch",
            mode=calibration_mode,
            res=list(content_size),
            ocean_side=ocean_side,
            saved=False,
        )
        return CastAimDirectionCalibrationRun(direction, False)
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
            range_directions=(direction,),
            range_only=True,
            ocean_side=ocean_side,
            step_px=step_px,
            calibration_mode=mode,
            local_table_path=None,
            navigation_gain=navigation_gain,
            move_fn=_guarded_move,
            interference_check=lambda: user_input_guard.interfered,
            on_measurement_end=user_input_guard.close,
            audit=audit,
        )
    except TaskStopped:
        raise
    except Exception as exc:  # noqa: BLE001 - calibration must not abort fishing
        audit.emit(
            "direction_calibration_finish",
            ok=False,
            direction=direction,
            reason="exception",
            stage="diagnostic",
            exc=type(exc).__name__,
            mode=calibration_mode,
            res=list(content_size),
            ocean_side=ocean_side,
            saved=False,
        )
        runtime.log(
            f"方向可达标定失败（{direction}）：执行异常 {type(exc).__name__}: {exc}",
            detail=True,
            after_stop=runtime.stopped,
        )
        return CastAimDirectionCalibrationRun(direction, False)
    finally:
        user_input_guard.close()
    if user_input_guard.interfered:
        audit.emit(
            "input_interference",
            reason="user_mouse",
            previous_reason=result.reason,
            previous_cancelled=result.cancelled,
            samples_n=len(result.samples),
            direction=direction,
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
        if name == direction:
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
            f"方向可达标定完成（{direction}）：锚点 "
            f"({result.range_anchor[0]:.0f},{result.range_anchor[1]:.0f})，边界 "
            f"({endpoint[0]:.0f},{endpoint[1]:.0f})。",
            detail=True,
        )
    else:
        reason = result.reason or ("endpoint_missing" if not result.cancelled else "cancelled")
        message = _CALIBRATION_FAILURE_MESSAGES.get(reason)
        outcome = "已取消" if result.cancelled else "失败"
        runtime.log(
            f"方向可达标定{outcome}（{direction}）：{message or reason}",
            detail=True,
            after_stop=result.reason == "stopped",
        )
    audit.emit(
        "direction_calibration_finish",
        ok=succeeded,
        direction=direction,
        cancelled=result.cancelled,
        reason=result.reason or ("ok" if succeeded else "endpoint_missing"),
        mode=calibration_mode,
        res=list(content_size),
        samples_n=len(result.samples),
        observer_n=len(result.observer_samples),
        range_anchor=result.range_anchor,
        range_endpoints_n=len(result.range_endpoints),
        endpoint=list(endpoint) if endpoint is not None else None,
        ocean_side=ocean_side,
        saved=False,
        stage="done",
    )
    return CastAimDirectionCalibrationRun(direction, succeeded, result)
