"""Controlled input-mapping diagnostic for the independent cast-aim entry.

The diagnostic holds the cast button, positions the reticle at controlled
screen points, sends open-loop probes, and records the observed reticle motion.
It never aims at a fish and attempts the existing safe land-pull cancel before
releasing the button on every non-user failure.  An explicit user stop releases
LMB immediately and sends no further mouse input.  It uses the legacy reticle
detector only as the authoritative observation for this diagnostic; it does not
write the legacy gain cache.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field
from pathlib import Path
from statistics import median
from typing import Iterable, Sequence

from maapetit.agent.bobber_reticle_motion import (
    BobberReticleDetector,
    BobberReticleMotionTracker,
    BobberReticleSample,
)
from maapetit.agent.cast_aim_entry import _CastAimReticleServo
from maapetit.agent.cast_aim_local_gain import CastAimLocalGainTable, LocalGainPoint
from maapetit.agent.coastal_vision import (
    CastReticle,
    CoastalAdaptiveTracker,
    _AimEvidence,
    _ExitNeedCancelPull,
    _execute_cancel_pull,
    detect_runtime_reticle,
)
from maapetit.agent.fishing_vision import set_left_hold
from maapetit.agent.img_types import Frame
from maapetit.agent.navigation.controller import relative_camera
from maapetit.agent.protocols import (
    CoastalVisionProtocol,
    ForegroundInputProtocol,
    RuntimeProtocol,
)


@dataclass(frozen=True)
class MappingSample:
    target_x: float
    target_y: float
    sent_dx: int
    sent_dy: int
    observed_dx: float
    observed_dy: float
    gain_x: float | None
    gain_y: float | None


@dataclass(frozen=True)
class MappingDiagnosticResult:
    samples: tuple[MappingSample, ...]
    points: tuple[LocalGainPoint, ...]
    global_gain_x: float | None
    global_gain_y: float | None
    needs_local: bool
    cancelled: bool
    reason: str = ""
    observer_samples: tuple[BobberReticleSample, ...] = field(default_factory=tuple)
    range_anchor: tuple[float, float] | None = None
    range_endpoints: tuple[tuple[str, float, float], ...] = field(default_factory=tuple)
    local_table_saved: bool = False


def _safe_gain(sent: int, observed: float) -> float | None:
    if abs(sent) < 20 or abs(observed) < 4.0:
        return None
    magnitude = abs(sent) / abs(observed)
    if sent * observed <= 0 or not (0.35 <= magnitude <= 12.0):
        return None
    return float(magnitude)


def _store_gain_y(sent_dy: int, observed_dy: float, vertical_scale: float) -> float | None:
    """Convert a normalized-frame y gain to the pre-viewport store unit."""
    gain = _safe_gain(sent_dy, observed_dy)
    return None if gain is None else gain * float(vertical_scale)


def build_local_points(samples: Iterable[MappingSample]) -> tuple[LocalGainPoint, ...]:
    """Group samples by target point and return median local gain points."""
    grouped: dict[tuple[int, int], list[MappingSample]] = {}
    for sample in samples:
        key = (int(round(sample.target_x)), int(round(sample.target_y)))
        grouped.setdefault(key, []).append(sample)
    points: list[LocalGainPoint] = []
    for (x, y), group in sorted(grouped.items()):
        gx = [s.gain_x for s in group if s.gain_x is not None and 0.5 <= s.gain_x <= 10.0]
        gy = [s.gain_y for s in group if s.gain_y is not None and 0.5 <= s.gain_y <= 10.0]
        if not gx or not gy:
            continue
        count = min(len(gx), len(gy))
        confidence = min(1.0, count / 5.0)
        points.append(
            LocalGainPoint(
                float(x),
                float(y),
                float(median(gx)),
                float(median(gy)),
                confidence,
                count,
            )
        )
    return tuple(points)


def analyze_samples(samples: Sequence[MappingSample]) -> tuple[float | None, float | None, bool]:
    """Compute a global model and flag a meaningful spatial residual.

    A position-dependent table is only recommended when repeated target points
    differ from the global median by more than 15%.  This is a diagnostic
    heuristic, not a hit-rate promise; callers should inspect the raw samples.
    """
    gx = [s.gain_x for s in samples if s.gain_x is not None]
    gy = [s.gain_y for s in samples if s.gain_y is not None]
    if not gx or not gy:
        return None, None, False
    global_x = float(median(gx))
    global_y = float(median(gy))
    points = build_local_points(samples)
    if len(points) < 2:
        return global_x, global_y, False
    spatial = max(
        max(abs(p.mouse_per_screen_px_x / global_x - 1.0), abs(p.mouse_per_screen_px_y / global_y - 1.0))
        for p in points
    )
    return global_x, global_y, spatial > 0.15


def run_input_mapping_diagnostic(
    runtime: RuntimeProtocol,
    adapter: ForegroundInputProtocol,
    coastal: CoastalVisionProtocol,
    *,
    target_points: Sequence[tuple[float, float]] | None = None,
    ocean_side: str = "right",
    step_px: int = 80,
    calibration_mode: str = "coastal",
    local_table_path: Path | None = None,
    sleep_s: float = 0.075,
    navigation_gain: tuple[float, float] | None = None,
    auto_range: bool = False,
    cancel_direction: str | None = None,
) -> MappingDiagnosticResult:
    """Run the 0A controlled reticle probe without casting.

    ``runtime`` and ``adapter`` follow the same foreground input contract as
    the normal aiming entry.  If the game leaves the foreground or stops, the
    function releases the button and reports a cancelled result.
    """
    if calibration_mode not in ("coastal", "pond"):
        raise ValueError(f"Unsupported diagnostic mode: {calibration_mode}")
    targets = tuple(target_points or ((640.0, 420.0),))
    first_frame = runtime.capture()
    vertical_scale = float(runtime.capture_vertical_scale)
    viewport = getattr(runtime, "frame_viewport", None)
    content_size = getattr(viewport, "content_size", None)
    tracker = CoastalAdaptiveTracker()
    servo = _CastAimReticleServo(tracker, vertical_scale)
    if navigation_gain is not None:
        try:
            gx, gy = float(navigation_gain[0]), float(navigation_gain[1])
        except (TypeError, ValueError):
            gx = gy = 0.0
        if 0.5 <= gx <= 10.0 and 0.5 <= gy <= 10.0:
            servo.gain_x = gx
            servo.gain_y = gy / vertical_scale
            servo.calibrated = True
    evidence = _AimEvidence(last_frame=first_frame)
    samples: list[MappingSample] = []
    cancelled = False
    reason = ""
    held = False
    range_anchor: tuple[float, float] | None = None
    range_endpoints: tuple[tuple[str, float, float], ...] = ()

    observer_tracker = BobberReticleMotionTracker(
        BobberReticleDetector(vertical_scale=vertical_scale)
    )

    def detect(frame: Frame, hint: tuple[int, int] | None = None) -> CastReticle | None:
        return detect_runtime_reticle(coastal, runtime, frame, hint_xy=hint)

    def observe(frame: Frame, ret: CastReticle | None) -> None:
        """Sample the independent observer only when there is an old-reticle hint.

        Running the template observer on every input-response frame made the
        automatic range sweep needlessly expensive (and could fall back to a
        full-frame scan on every miss).  The old reticle gives the observer a
        local crop hint, and sampling is limited to the anchor, boundaries and
        target rounds.
        """
        if ret is None:
            return
        observer_tracker.observe(frame, hint_xy=(int(ret.cx), int(ret.cy)))

    def close() -> None:
        nonlocal held
        if held:
            set_left_hold(adapter, False, allow_background=False)
            held = False

    try:
        adapter.release()
        adapter.check()
        set_left_hold(adapter, True, allow_background=False)
        held = True
        # Wait for the first stable reticle frame rather than sampling the
        # camera pan/zoom transition.
        previous: CastReticle | None = None
        for _ in range(18):
            if runtime.stopped:
                cancelled = True
                reason = "stopped"
                break
            frame = runtime.capture()
            ret = detect(frame)
            evidence.last_frame, evidence.last_ret = frame, ret
            if ret is not None:
                if previous is not None and abs(ret.cx - previous.cx) <= 2 and abs(ret.cy - previous.cy) <= 2:
                    break
                previous = ret
            runtime.sleep(sleep_s)
        if not cancelled and previous is None and calibration_mode == "coastal":
            side = -1 if ocean_side == "left" else 1
            runtime.log(
                "未找到初始准星，尝试向海面方向搜索有效落点。",
                detail=True,
            )
            for _ in range(10):
                if runtime.stopped:
                    cancelled, reason = True, "stopped"
                    break
                if not relative_camera(
                    runtime.controller, side * 300, 0, humanize=False
                ):
                    cancelled, reason = True, "input_lost"
                    break
                runtime.sleep(sleep_s)
                frame = runtime.capture()
                candidate = detect(frame)
                evidence.last_frame, evidence.last_ret = frame, candidate
                if candidate is not None:
                    previous = candidate
                    ret = candidate
                    runtime.log(
                        f"初始准星已搜索到落点 ({candidate.cx:.0f},{candidate.cy:.0f})，"
                        f"状态 {candidate.state}。",
                        detail=True,
                    )
                    break
        if cancelled or previous is None:
            cancelled = True
            reason = reason or "reticle_not_found"
            return _result(
                samples,
                calibration_mode,
                content_size,
                local_table_path,
                cancelled,
                reason,
                observer_tracker.samples,
            )

        anchor = ret if ret is not None else previous
        observe(evidence.last_frame, anchor)

        def navigate_to(tx: float, ty: float, start: CastReticle) -> CastReticle | None:
            nonlocal cancelled, reason
            current = start
            for _ in range(40):
                if runtime.stopped:
                    cancelled, reason = True, "stopped"
                    return None
                ex, ey = tx - current.cx, ty - current.cy
                if abs(ex) <= 6 and abs(ey) <= 6:
                    return current
                dx = int(max(-240, min(240, round(ex * servo.gain_x))))
                dy = int(max(-200, min(200, round(ey * servo.gain_y))))
                if not relative_camera(runtime.controller, dx, dy, humanize=False):
                    cancelled, reason = True, "input_lost"
                    return None
                runtime.sleep(sleep_s)
                frame = runtime.capture()
                expected_hint = (
                    int(round(current.cx + dx / max(servo.gain_x, 1.0))),
                    int(round(current.cy + dy / max(servo.gain_y, 1.0))),
                )
                current = detect(frame)
                if current is None:
                    current = detect(frame, expected_hint)
                for _ in range(5):
                    if current is not None or runtime.stopped:
                        break
                    runtime.sleep(sleep_s)
                    frame = runtime.capture()
                    current = detect(frame, expected_hint)
                    evidence.last_frame, evidence.last_ret = frame, current
                evidence.last_frame, evidence.last_ret = frame, current
                if current is None:
                    cancelled, reason = True, "reticle_lost"
                    return None
            if abs(tx - current.cx) <= 6 and abs(ty - current.cy) <= 6:
                return current
            # Never accept a drifted anchor: subsequent endpoints and 55%
            # interior targets would all be relative to the wrong point.
            cancelled, reason = True, "range_return_not_converged"
            return None

        def sweep_to_boundary(
            ux: float, uy: float, start: CastReticle,
        ) -> tuple[CastReticle | None, bool]:
            nonlocal cancelled, reason
            current = start
            no_motion = 0
            edge_boundary = False
            for _ in range(40):
                if runtime.stopped:
                    cancelled, reason = True, "stopped"
                    return None, False
                before = current
                # Keep each relative-move chunk within the controller's
                # MAX_CAMERA_PIXELS / 300-y limit.  The 40-iteration cap is the
                # retry budget for devices with higher real gain; 300 is still
                # a valid single input, unlike a 360/720-y chunk.
                dx, dy = int(round(ux * 300.0)), int(round(uy * 300.0))
                if not relative_camera(runtime.controller, dx, dy, humanize=False):
                    cancelled, reason = True, "input_lost"
                    return None, False
                runtime.sleep(sleep_s)
                frame = runtime.capture()
                current = detect(frame)
                if current is None:
                    expected_hint = (
                        int(round(before.cx + dx / max(servo.gain_x, 1.0))),
                        int(round(before.cy + dy / max(servo.gain_y, 1.0))),
                    )
                    current = detect(frame, expected_hint)
                for _ in range(5):
                    if current is not None or runtime.stopped:
                        break
                    runtime.sleep(sleep_s)
                    frame = runtime.capture()
                    current = detect(frame, expected_hint)
                    evidence.last_frame, evidence.last_ret = frame, current
                evidence.last_frame, evidence.last_ret = frame, current
                if current is None:
                    if runtime.stopped:
                        cancelled, reason = True, "stopped"
                        return None, False
                    # The far edge can sit behind/at the top HUD (the legacy
                    # reticle detector masks y < 90).  The last visible reticle
                    # is then the usable visible boundary, not a lost target.
                    near_visible_edge = (
                        (uy < 0 and before.cy <= 190.0)
                        or (ux < 0 and before.cx <= 70.0)
                        or (ux > 0 and before.cx >= float(frame.shape[1]) - 70.0)
                    )
                    lost_toward_shore = calibration_mode == "coastal" and (
                        (ocean_side == "right" and ux < 0)
                        or (ocean_side == "left" and ux > 0)
                    )
                    # A red marker means the current landing point is out of
                    # range.  If the game stops drawing it as the scan moves
                    # farther, that last red position is the range boundary,
                    # not a failed detection.  This is common when the player
                    # is facing inland/away from the sea.
                    lost_red_range_edge = before.state == "red"
                    if (
                        not near_visible_edge
                        and not lost_toward_shore
                        and not lost_red_range_edge
                    ):
                        cancelled, reason = True, "reticle_lost"
                        return None, False
                    if lost_red_range_edge:
                        runtime.log(
                            f"红色准星在扫描中持续不可见，最后一帧 "
                            f"({before.cx:.0f},{before.cy:.0f})，按可达边界处理。",
                            detail=True,
                        )
                    elif lost_toward_shore:
                        runtime.log(
                            f"向岸方向扫描时准星变为不可见/不可抛，最后一帧 "
                            f"({before.cx:.0f},{before.cy:.0f})，按边界处理。",
                            detail=True,
                        )
                    else:
                        runtime.log(
                            f"可达边界探测到达可见/HUD 边缘：最后一帧准星 "
                            f"({before.cx:.0f},{before.cy:.0f})，按可见边界处理。",
                            detail=True,
                        )
                    current = before
                    evidence.last_ret = current
                    edge_boundary = True
                    break
                moved = math.hypot(current.cx - before.cx, current.cy - before.cy)
                if moved < 3.0:
                    no_motion += 1
                    if no_motion >= 2:
                        break
                else:
                    no_motion = 0
            # Reaching the iteration cap is not evidence of a boundary: the
            # reticle may still be moving inside the fan (higher real gain
            # means each 180-count input moves less).  Do not publish such an
            # interior point as a range endpoint.
            if no_motion < 2 and not edge_boundary:
                cancelled, reason = True, "range_boundary_not_found"
                return None, False
            return current, True

        if auto_range:
            # Measure the reticle's reachable fan directly instead of assuming
            # a screen rectangle.  The reticle clamps at the real fan/pole
            # boundary; use two no-motion confirmations to avoid treating one
            # skipped input as the edge.  Midpoints of the measured rays are
            # safe mapping targets inside the fan.
            direction_specs = (
                ("up", 0.0, -1.0),
                ("up_right", 1.0, -1.0),
                ("right", 1.0, 0.0),
                ("left", -1.0, 0.0),
                ("up_left", -1.0, -1.0),
            )
            endpoints: list[tuple[str, float, float]] = []
            runtime.log(
                f"可达范围测量开始：准星锚点 ({anchor.cx:.0f},{anchor.cy:.0f})。",
                detail=True,
            )
            for name, ux, uy in direction_specs:
                if cancelled:
                    break
                runtime.log(
                    f"可达范围扫描 {name}：起点 ({anchor.cx:.0f},{anchor.cy:.0f})。",
                    detail=True,
                )
                edge, boundary_found = sweep_to_boundary(ux, uy, anchor)
                if edge is None:
                    break
                if not boundary_found:
                    cancelled, reason = True, "range_boundary_not_found"
                    break
                endpoints.append((name, edge.cx, edge.cy))
                observe(evidence.last_frame, edge)
                returned = navigate_to(anchor.cx, anchor.cy, edge)
                if returned is None:
                    break
                anchor = returned
            if not cancelled and anchor is not None:
                range_anchor = (anchor.cx, anchor.cy)
                range_endpoints = tuple(endpoints)
                measured: list[tuple[float, float]] = []
                for _name, ex, ey in range_endpoints:
                    if math.hypot(ex - anchor.cx, ey - anchor.cy) < 18.0:
                        continue
                    measured.append(
                        (
                            anchor.cx + (ex - anchor.cx) * 0.55,
                            anchor.cy + (ey - anchor.cy) * 0.55,
                        )
                    )
                if measured:
                    targets = ((anchor.cx, anchor.cy), *measured)
                else:
                    targets = ((anchor.cx, anchor.cy),)
                player_center = (640.0, 420.0)
                radii = [
                    math.hypot((ex - player_center[0]) / 640.0, (ey - player_center[1]) / 420.0)
                    for _name, ex, ey in range_endpoints
                ]
                runtime.log(
                    "可达范围测量：锚点 "
                    f"({anchor.cx:.0f},{anchor.cy:.0f})，"
                    + "，".join(f"{name}=({ex:.0f},{ey:.0f})" for name, ex, ey in range_endpoints)
                    + f"；玩家中心归一化半径 {min(radii):.2f}..{max(radii):.2f}，"
                    f"映射采样点 {len(targets)} 个。",
                    detail=True,
                )

        if cancelled:
            return _result(
                samples,
                calibration_mode,
                content_size,
                local_table_path,
                cancelled,
                reason,
                observer_tracker.samples,
                range_anchor,
                range_endpoints,
            )

        probes = ((step_px, 0), (0, step_px), (step_px, step_px))
        for tx, ty in targets:
            ret = detect(runtime.capture())
            if ret is None:
                cancelled, reason = True, "reticle_lost"
                break
            for _ in range(8):
                if runtime.stopped:
                    cancelled, reason = True, "stopped"
                    break
                ex, ey = tx - ret.cx, ty - ret.cy
                if abs(ex) <= 6 and abs(ey) <= 6:
                    break
                dx = int(max(-240, min(240, round(ex * servo.gain_x))))
                dy = int(max(-200, min(200, round(ey * servo.gain_y))))
                if not relative_camera(runtime.controller, dx, dy, humanize=False):
                    cancelled, reason = True, "input_lost"
                    break
                runtime.sleep(sleep_s)
                frame = runtime.capture()
                expected_hint = (
                    int(round(ret.cx + dx / max(servo.gain_x, 1.0))),
                    int(round(ret.cy + dy / max(servo.gain_y, 1.0))),
                )
                ret = detect(frame)
                if ret is None:
                    ret = detect(frame, expected_hint)
                for _ in range(5):
                    if ret is not None or runtime.stopped:
                        break
                    runtime.sleep(sleep_s)
                    frame = runtime.capture()
                    ret = detect(frame, expected_hint)
                    evidence.last_frame, evidence.last_ret = frame, ret
                if ret is None:
                    cancelled, reason = True, "reticle_lost"
                    break
                evidence.last_frame, evidence.last_ret = frame, ret
            if cancelled:
                break
            base = ret
            if base is None:
                cancelled, reason = True, "reticle_lost"
                break
            if abs(base.cx - tx) > 8.0 or abs(base.cy - ty) > 8.0:
                # Navigation can miss when the current environment differs from
                # the frozen gain prior.  Keep probing at the actual reticle
                # position and label the sample with that real position, rather
                # than dropping every target and producing an empty diagnostic.
                runtime.log(
                    f"映射目标 ({tx:.0f},{ty:.0f}) 未收敛，改在实际准星 "
                    f"({base.cx},{base.cy}) 采样。",
                    detail=True,
                )
            sample_target_x, sample_target_y = base.cx, base.cy
            observe(evidence.last_frame, base)
            for probe_dx, probe_dy in probes:
                if runtime.stopped:
                    cancelled, reason = True, "stopped"
                    break
                frame = runtime.capture()
                before = detect(frame)
                if before is None:
                    cancelled, reason = True, "reticle_lost"
                    break
                if not relative_camera(runtime.controller, probe_dx, probe_dy, humanize=False):
                    cancelled, reason = True, "input_lost"
                    break
                runtime.sleep(sleep_s)
                frame = runtime.capture()
                after = detect(frame)
                if after is None:
                    cancelled, reason = True, "reticle_lost"
                    break
                samples.append(
                    MappingSample(
                        target_x=sample_target_x,
                        target_y=sample_target_y,
                        sent_dx=probe_dx,
                        sent_dy=probe_dy,
                        observed_dx=after.cx - before.cx,
                        observed_dy=after.cy - before.cy,
                        gain_x=_safe_gain(probe_dx, after.cx - before.cx),
                        # Global/local y values are stored before viewport
                        # scaling; the production servo divides them again.
                        gain_y=_store_gain_y(probe_dy, after.cy - before.cy, vertical_scale),
                    )
                )
                # Return to the base reticle so the next probe starts from the
                # same controlled position.  Do not add this return move as a
                # calibration sample.
                if not relative_camera(runtime.controller, -probe_dx, -probe_dy, humanize=False):
                    cancelled, reason = True, "input_lost"
                    break
                runtime.sleep(sleep_s)
                evidence.last_frame = runtime.capture()
                evidence.last_ret = detect(evidence.last_frame)
                if evidence.last_ret is None:
                    cancelled, reason = True, "reticle_lost"
                    break
            if cancelled:
                break
    finally:
        # Every non-user failure performs the land-pull before releasing.  A user
        # stop deliberately skips further mouse input and releases immediately.
        try:
            if held and not runtime.stopped:
                _execute_cancel_pull(
                    _ExitNeedCancelPull(reason="input_mapping_diagnostic", abort_triggered=True, target=None),
                    runtime=runtime,
                    servo=servo,
                    evidence=evidence,
                    detect_reticle=lambda frame, hint=None: detect(frame, hint),
                    move_fn=relative_camera,
                    ocean_side=ocean_side,
                    cancel_direction=cancel_direction,
                    verify_fish_before_release=True,
                    quality_policy="all",
                    track_coastal_target=False,
                )
        finally:
            close()
    return _result(
        samples,
        calibration_mode,
        content_size,
        local_table_path,
        cancelled,
        reason,
        observer_tracker.samples,
        range_anchor,
        range_endpoints,
    )


def _result(
    samples: list[MappingSample],
    mode: str,
    content_size: tuple[int, int] | None,
    table_path: Path | None,
    cancelled: bool,
    reason: str,
    observer_samples: tuple[BobberReticleSample, ...] = (),
    range_anchor: tuple[float, float] | None = None,
    range_endpoints: tuple[tuple[str, float, float], ...] = (),
) -> MappingDiagnosticResult:
    global_x, global_y, needs_local = analyze_samples(samples)
    points = build_local_points(samples) if needs_local else ()
    local_table_saved = False
    if points and table_path is not None and content_size is not None and not cancelled:
        table = CastAimLocalGainTable(mode, content_size, path=table_path)
        local_table_saved = bool(table.save(points))
    return MappingDiagnosticResult(
        samples=tuple(samples),
        points=points,
        global_gain_x=global_x,
        global_gain_y=global_y,
        needs_local=needs_local,
        cancelled=cancelled,
        reason=reason,
        observer_samples=observer_samples,
        range_anchor=range_anchor,
        range_endpoints=range_endpoints,
        local_table_saved=local_table_saved,
    )
