"""Android-only aiming helper for the MuMu ring-pond profile.

On the Windows client the player holds the primary mouse button and moves the
pointer to steer a cast reticle.  On the Android client they hold the action
button, which becomes an aiming joystick, then slide that same finger to move
the teal landing reticle.  The reticle is also a different art asset from the
PC one, so the PC reticle detector cannot see it.

This module implements a small, closed-loop touch equivalent:
  1. hold the action button and let the Android teal reticle settle,
  2. track its centre with a small half-resolution template match,
  3. slide the held action-button finger toward the target fish shadow,
  4. re-check the reticle after each short slide and converge,
  5. release to cast.
"""

from __future__ import annotations

import math
import time as wall_time
from dataclasses import dataclass
from functools import lru_cache
from typing import Any, Callable

import cv2
import numpy as np

from maapetit.paths import app_root

_RETICLE_TEMPLATE = ("resource", "image", "fishing_android", "cast_reticle.png")
_DASHED_RETICLE_TEMPLATE = ("resource", "image", "fishing_android", "cast_reticle_dashed.png")
_DASHED_COAST_RETICLE_TEMPLATE = ("resource", "image", "fishing_android", "cast_reticle_dashed_coast.png")
_IDLE_TOOL_TEMPLATE = ("resource", "image", "fishing_android", "idle_rod_tool.png")
_RETICLE_HALF_SIZE = 60
_DASHED_RETICLE_HALF_SIZE = 80
_DASHED_COAST_RETICLE_HALF_SIZE = 80
_RETICLE_SCORE_THRESHOLD = 0.56
_RETICLE_TRACK_SCORE_THRESHOLD = 0.45
_RETICLE_WEAK_NEAR_SCORE_THRESHOLD = 0.33
_RETICLE_TRACK_RADIUS_PX = 280
_RETICLE_MIN_CENTER_X = 300
_RETICLE_SCALES = (1.0, 0.8, 0.9, 0.7, 1.1, 1.15, 1.2, 0.85, 0.95, 1.05, 1.25, 1.3, 1.4, 1.5)
# Native Android reticle can reach the very bottom of the screen and become
# partially clipped just as it closes the last ~10px to a low fish shadow.
# In that pose the previous 48px tolerance rejected an actually well-placed
# cast (05:16:39, 578,646 vs 580,701 = 55px; the ring was centred around ~672).
# 56px still requires overlap and avoids the old 150-300px out_of_range cases.
_AIM_TOLERANCE_PX = 56.0
_AIM_EARLY_ABORT_BEST_ERR_PX = 170.0
_AIM_STEP_SECONDS = 0.25
# The bottom-right Android aim pad is a ~165px-radius circle.  An earlier
# 76px cap kept the held finger inside its inner dot, which made the reticle
# stop well short of fish that were still visibly on the pond.  Dragging to
# the outer ring (verified against MuMu controller screenshots) moves the
# reticle much farther toward a distant fish.
_AIM_MAX_DRAG_PX = 150.0
_AIM_BASE_GAIN = 0.45
_MAX_AIM_SECONDS = 11.0
_TARGET_TRACK_MAX_STEP_PX = 140.0
_POST_ZOOM_TARGET_MATCH_PX = 220.0
# The template includes the surrounding HUD.  With two wooden fence posts
# behind the tool area the verified idle screen scored 0.775 (roi max) and was
# misread as an active fishing line, causing an endless "line still out" loop.
# Active cast/bite/reel frames score only ~0.45-0.52; keep a wide safety gap.
_ANDROID_IDLE_SCORE_THRESHOLD = 0.70


@lru_cache(maxsize=1)
def _reticle_template() -> np.ndarray:
    path = app_root().joinpath(*_RETICLE_TEMPLATE)
    data = np.fromfile(str(path), dtype=np.uint8)
    frame = cv2.imdecode(data, cv2.IMREAD_GRAYSCALE)
    if frame is None:
        raise RuntimeError(f"无法读取安卓抛竿落点模板：{path}")
    return cv2.resize(
        frame,
        (_RETICLE_HALF_SIZE, _RETICLE_HALF_SIZE),
        interpolation=cv2.INTER_AREA,
    )


@lru_cache(maxsize=32)
def _scaled_reticle_template(scale: float) -> np.ndarray:
    side = max(8, round(_RETICLE_HALF_SIZE * scale))
    return cv2.resize(_reticle_template(), (side, side), interpolation=cv2.INTER_AREA)


@lru_cache(maxsize=1)
def _dashed_reticle_template() -> np.ndarray:
    path = app_root().joinpath(*_DASHED_RETICLE_TEMPLATE)
    data = np.fromfile(str(path), dtype=np.uint8)
    frame = cv2.imdecode(data, cv2.IMREAD_GRAYSCALE)
    if frame is None:
        raise RuntimeError(f"无法读取安卓抛竿落点虚线模板：{path}")
    return cv2.resize(
        frame,
        (_DASHED_RETICLE_HALF_SIZE, _DASHED_RETICLE_HALF_SIZE),
        interpolation=cv2.INTER_AREA,
    )


@lru_cache(maxsize=32)
def _scaled_dashed_reticle_template(scale: float) -> np.ndarray:
    side = max(8, round(_DASHED_RETICLE_HALF_SIZE * scale))
    return cv2.resize(_dashed_reticle_template(), (side, side), interpolation=cv2.INTER_AREA)


@lru_cache(maxsize=1)
def _dashed_coast_reticle_template() -> np.ndarray:
    """Coastal-water variant of the white dotted reticle (captured 2026-12-15).

    The inland dashed template has a dark-teal background.  On the bright coast
    water it peaked at only ~0.30, so the hold looked like ``no_reticle`` even
    though the ring was visible.  The same ring over coastal water is kept as a
    separate template so the inland asset stays untouched.
    """
    path = app_root().joinpath(*_DASHED_COAST_RETICLE_TEMPLATE)
    data = np.fromfile(str(path), dtype=np.uint8)
    frame = cv2.imdecode(data, cv2.IMREAD_GRAYSCALE)
    if frame is None:
        raise RuntimeError(f"无法读取安卓海岸抛竿落点虚线模板：{path}")
    return cv2.resize(
        frame,
        (_DASHED_COAST_RETICLE_HALF_SIZE, _DASHED_COAST_RETICLE_HALF_SIZE),
        interpolation=cv2.INTER_AREA,
    )


@lru_cache(maxsize=32)
def _scaled_dashed_coast_reticle_template(scale: float) -> np.ndarray:
    side = max(8, round(_DASHED_COAST_RETICLE_HALF_SIZE * scale))
    return cv2.resize(_dashed_coast_reticle_template(), (side, side), interpolation=cv2.INTER_AREA)


def find_android_cast_reticle(
    frame: np.ndarray,
    *,
    score_threshold: float = _RETICLE_SCORE_THRESHOLD,
    near: tuple[int, int] | None = None,
    near_radius: int = _RETICLE_TRACK_RADIUS_PX,
) -> tuple[int, int, float] | None:
    """Return ``(cx, cy, score)`` of the Android hold-to-aim teal reticle.

    ``near`` restricts the search to a circle around the last known reticle.
    Once tracking has been established this lets us accept a lower match score
    (motion trails / the dashed-ring state) without risking a distant cyan UI
    element being mistaken for the reticle.
    """
    if not isinstance(frame, np.ndarray) or frame.ndim != 3 or frame.shape[:2] != (720, 1280):
        return None
    gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
    small = cv2.resize(gray, (640, 360), interpolation=cv2.INTER_AREA)
    best: tuple[int, int, float] | None = None
    # The held-button reticle has two visuals in the Android client: a solid
    # teal double ring (used by the original template) and a dotted white ring
    # that appears after the hold/drag animation.  The dotted state scored only
    # ~0.50 with the solid template (below threshold) on real screenshots while
    # being a perfect match to its own template.  Match both before deciding
    # "no_reticle".
    for scaled_fn in (
        _scaled_reticle_template,
        _scaled_dashed_reticle_template,
        _scaled_dashed_coast_reticle_template,
    ):
        for scale in _RETICLE_SCALES:
            template = scaled_fn(scale)
            side = template.shape[0]
            result = cv2.matchTemplate(small, template, cv2.TM_CCOEFF_NORMED)
            x_offset = 0
            if near is None:
                # The left-side HUD has round cyan widgets that can score just
                # above threshold against a reticle template.  A real cast
                # reticle lives over the pond further right, so mask that HUD
                # strip out.
                x_offset = max(0, math.ceil((_RETICLE_MIN_CENTER_X - side) / 2))
                result = result[:, x_offset:]
            if near is not None:
                # Use an actual circle, not its bounding square.  The square's
                # corners reach 1.41x radius and previously let the tracker jump
                # to a distant false ring on a corner even though the previous
                # circle mask would have rejected it.
                yy, xx = np.ogrid[: result.shape[0], : result.shape[1]]
                dx = xx * 2 + side - near[0]
                dy = yy * 2 + side - near[1]
                circle = (dx * dx + dy * dy) <= near_radius * near_radius
                if not bool(circle.any()):
                    continue
                masked = np.where(circle, result, np.float32(-1.0)).astype(np.float32, copy=False)
                _, score, _, location = cv2.minMaxLoc(masked)
            else:
                _, score, _, location = cv2.minMaxLoc(result)
                location = (x_offset + location[0], location[1])
            if best is None or score > best[2]:
                best = (location[0] * 2 + side, location[1] * 2 + side, float(score))
            if score >= score_threshold:
                # Early exit: this candidate is already strong enough.
                return best
    if best is not None and best[2] >= score_threshold:
        return best
    invalid = find_android_invalid_reticle(frame, near=near, near_radius=near_radius)
    if invalid is not None:
        return (invalid[0], invalid[1], 0.99)
    return None


def find_android_invalid_reticle(
    frame: np.ndarray,
    *,
    near: tuple[int, int] | None = None,
    near_radius: int = _RETICLE_TRACK_RADIUS_PX,
) -> tuple[int, int] | None:
    """Locate the red "cannot cast here" form of the held aim reticle.

    On Android, pressing the rod button while the camera faces a road/grass
    first shows a red dotted ring with an X instead of the white water reticle.
    The old tracker treated that as ``no_reticle`` and cancelled before any
    steering; treating the red ring as an (invalid) current aim point lets the
    touch stick pull it back over the pond toward the fish.
    """
    if not isinstance(frame, np.ndarray) or frame.ndim != 3 or frame.shape[:2] != (720, 1280):
        return None
    hsv = cv2.cvtColor(frame, cv2.COLOR_BGR2HSV)
    h, s, v = hsv[:, :, 0], hsv[:, :, 1], hsv[:, :, 2]
    mask = (((h <= 12) | (h >= 165)) & (s >= 90) & (v >= 150)).astype(np.uint8) * 255
    # HUD icons at the top and the red joystick thumb dot at the bottom right
    # are not the reticle.
    mask[:80, :] = 0
    mask[480:, 1000:] = 0
    mask = cv2.dilate(mask, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5)), iterations=1)
    count, _labels, stats, centroids = cv2.connectedComponentsWithStats(mask, 8)
    candidates: list[tuple[float, tuple[int, int]]] = []
    for index in range(1, count):
        x, y, w, hh, area = (int(vv) for vv in stats[index])
        if not (45 <= w <= 140 and 30 <= hh <= 120 and area >= 350):
            continue
        if not (0.45 <= w / max(1, hh) <= 2.6):
            continue
        center = (int(round(float(centroids[index][0]))), int(round(float(centroids[index][1]))))
        # Keep the same left-HUD exclusion as the normal reticle match.  In
        # bright daytime frames the old missing check let a left-column red
        # UI element at (167,106) be read as an "invalid reticle", pinning
        # every drag to that point and causing out_of_range.
        if center[0] < _RETICLE_MIN_CENTER_X:
            continue
        distance = math.hypot(center[0] - near[0], center[1] - near[1]) if near is not None else 0.0
        if near is not None and distance > near_radius:
            continue
        candidates.append((distance if near is not None else -float(area), center))
    if not candidates:
        return None
    candidates.sort(key=lambda item: item[0])
    return candidates[0][1]


@lru_cache(maxsize=1)
def _android_idle_template() -> np.ndarray:
    path = app_root().joinpath(*_IDLE_TOOL_TEMPLATE)
    data = np.fromfile(str(path), dtype=np.uint8)
    frame = cv2.imdecode(data, cv2.IMREAD_GRAYSCALE)
    if frame is None:
        raise RuntimeError(f"无法读取安卓空闲 HUD 模板：{path}")
    return frame


def is_android_idle_hud(frame: np.ndarray) -> bool:
    """Detect the Android idle rod-tool button (upper-right cream circle).

    After a successful catch the bottom-right reeling UI disappears and this
    idle tool button returns.  During cast / bite / reeling the region scores
    0.45-0.52 against the template while idle scores ~0.995, so it gives
    ``run_reel_loop`` the idle-HUD signal that the PC templates supplied.
    """
    if not isinstance(frame, np.ndarray) or frame.ndim != 3 or frame.shape[:2] != (720, 1280):
        return False
    gray = cv2.cvtColor(frame, cv2.COLOR_BGR2GRAY)
    roi = gray[230:470, 1040:1280]
    template = _android_idle_template()
    if roi.shape[0] < template.shape[0] or roi.shape[1] < template.shape[1]:
        return False
    score = float(cv2.matchTemplate(roi, template, cv2.TM_CCOEFF_NORMED).max())
    return score >= _ANDROID_IDLE_SCORE_THRESHOLD


def _distance(a: tuple[int, int], b: tuple[float, float]) -> float:
    return math.hypot(float(a[0]) - float(b[0]), float(a[1]) - float(b[1]))


def aim_and_cast_mumu(
    runtime: Any,
    adapter: Any,
    target: Any,
    frame: Any,
    *,
    abort_check: Callable[[], object] | None = None,
    detect_targets: Callable[[Any], list[Any]] | None = None,
) -> Any:
    """Android hold/button-drag aim loop returning a ``coastal_vision.AimResult``."""
    from maapetit.agent.coastal_vision import AimResult
    from maapetit.agent.navigation.android_control import AndroidControlSession

    control = AndroidControlSession(runtime)
    if control.adapter is not adapter:
        raise RuntimeError("Android aiming adapter is not the runtime foreground adapter")

    target_xy = (float(target.cx), float(target.cy))
    started = wall_time.monotonic()
    last_frame = frame
    last_reticle: tuple[int, int] | None = None
    pressed = False
    success = False
    had_aim = False

    def _base_fields() -> dict[str, Any]:
        fields: dict[str, Any] = {
            "frame": last_frame,
            "aim_frame": last_frame,
            "target_source": getattr(target, "source", None),
            "target_is_gold": bool(getattr(target, "is_gold", False)),
        }
        box = getattr(target, "box", None)
        if box is not None:
            try:
                fields["target_box"] = tuple(int(v) for v in box)
            except Exception:
                pass
        return fields

    def _cancel(reason: str) -> Any:
        fields = _base_fields()
        if last_reticle is not None:
            fields["miss_xy"] = last_reticle
        return AimResult(status="cancelled", cancel_reason=reason, **fields)

    def _capture() -> bool:
        nonlocal last_frame
        captured = runtime.capture()
        if captured is None:
            return False
        last_frame = captured
        return True

    def _aborted() -> bool:
        if runtime.stopped:
            return True
        if abort_check is not None and abort_check():
            return True
        return False

    target_matched = False

    def _refresh_target(max_step: float = _TARGET_TRACK_MAX_STEP_PX) -> bool:
        """Move the aim point with a fish that swims while the reticle is steered.

        The initial target comes from a frame captured before hold/settle.
        On the Android client the whole aiming sequence takes 1-3 seconds, so
        the old pixel position can already be a stale target (and the cast can
        land behind a fish that is still visibly nearby).  Re-detect only
        among fish within 140 px of the previous position; never jump to a
        different fish across the pond.
        """
        nonlocal target_xy, target_matched
        target_matched = False
        if detect_targets is None:
            return False
        try:
            fishes = detect_targets(last_frame)
        except Exception:
            return False
        if not fishes:
            return False
        nearest = min(
            fishes,
            key=lambda f: math.hypot(float(f.cx) - target_xy[0], float(f.cy) - target_xy[1]),
        )
        old = target_xy
        if math.hypot(float(nearest.cx) - old[0], float(nearest.cy) - old[1]) > max_step:
            return False
        target_matched = True
        target_xy = (float(nearest.cx), float(nearest.cy))
        moved = _distance(target_xy, old)
        if moved >= 3.0:
            runtime.log(
                f"MuMu 安卓目标跟踪：鱼影({old[0]:.0f},{old[1]:.0f}) → "
                f"({target_xy[0]:.0f},{target_xy[1]:.0f})，调整 {moved:.0f}px",
                detail=True,
            )
            return True
        return False

    def _settled_reticle(
        timeout_s: float,
        *,
        near: tuple[int, int] | None = None,
        near_radius: int = _RETICLE_TRACK_RADIUS_PX,
        score_threshold: float = _RETICLE_SCORE_THRESHOLD,
    ) -> tuple[int, int] | None:
        """Wait until two detections agree, avoiding fading motion-trail rings."""
        deadline = wall_time.monotonic() + timeout_s
        previous: tuple[int, int] | None = None
        latest: tuple[int, int] | None = None
        while wall_time.monotonic() < deadline:
            if _aborted():
                return previous
            runtime.sleep(0.10)
            if not _capture():
                continue
            found = find_android_cast_reticle(
                last_frame,
                score_threshold=score_threshold,
                near=near,
                near_radius=near_radius,
            )
            if found is None:
                previous = None
                continue
            center = (found[0], found[1])
            latest = center
            if previous is not None and math.hypot(
                center[0] - previous[0], center[1] - previous[1]
            ) < 2.5:
                return center
            previous = center
        return latest

    try:
        adapter.check()
        control.pointer_down(0)
        pressed = True
        # A press that never shows a settled reticle can still leave the game
        # in the cast/line-out state after the finger is released (observed as
        # repeated "检测到鱼线仍处于抛出状态" after no_reticle).  Therefore any
        # press counts as an aim attempt for cleanup/reel, even before the
        # reticle is found.
        had_aim = True

        # Wait for the hold animation to expose and settle the teal reticle.
        settled = _settled_reticle(2.8)
        if settled is None:
            return _cancel("no_reticle")
        current = settled
        last_reticle = current
        # The Android camera zooms/re-centres while the action button is held.
        # The target coordinate from the pre-hold patrol frame is therefore in
        # a different screen space and must not be used for steering.  Wait for
        # a fresh detection on the zoomed frame, allowing the larger initial
        # shifted distance (e.g. 892,619 -> 816,530 measured in the daytime
        # run) instead of accepting the stale pre-zoom x/y.  Only after the
        # fish has actually been detected in the aim view do we start aiming.
        if detect_targets is not None:
            for resync_attempt in range(5):
                _refresh_target(max_step=_POST_ZOOM_TARGET_MATCH_PX)
                if target_matched:
                    break
                if _aborted():
                    return _cancel("stopped" if runtime.stopped else "duration_reached")
                if resync_attempt < 4:
                    runtime.sleep(0.12)
                    _capture()
            if not target_matched:
                runtime.log(
                    "MuMu 安卓鱼影在按住缩放后未能重新锁定，取消本次瞄准"
                    "（避免使用缩放前的屏幕坐标）。",
                    detail=True,
                )
                return _cancel("target_lost")
        else:
            _refresh_target()

        runtime.log(
            f"MuMu 安卓瞄准初始：落点({current[0]},{current[1]}) "
            f"目标({target_xy[0]:.0f},{target_xy[1]:.0f}) 误差 {_distance(current, target_xy):.0f}px",
            detail=True,
        )

        best_error = _distance(current, target_xy)
        no_progress_steps = 0
        gain = _AIM_BASE_GAIN
        # Android's hold-and-drag aim pad is ABSOLUTE, not a velocity stick:
        # a given touch offset (relative to the action button) corresponds to
        # a fixed reticle offset from its centre pose.  Keep the accumulated
        # deflection here; using only the residual error as the next absolute
        # offset made the reticle bounce back toward centre whenever the error
        # shrank (observed 05:13:42: error 200 -> 84 -> 147).
        stick_x = 0.0
        stick_y = 0.0
        for step_index in range(10):
            if wall_time.monotonic() - started > _MAX_AIM_SECONDS:
                break
            if _aborted():
                return _cancel("stopped" if runtime.stopped else "duration_reached")
            if _refresh_target():
                best_error = _distance(current, target_xy)
                no_progress_steps = 0
            error_x = target_xy[0] - current[0]
            error_y = target_xy[1] - current[1]
            error = math.hypot(error_x, error_y)
            best_error = min(best_error, error)
            if error <= _AIM_TOLERANCE_PX:
                success = True
                break

            drag_length = math.hypot(stick_x + error_x * gain, stick_y + error_y * gain)
            if drag_length > _AIM_MAX_DRAG_PX:
                scale = _AIM_MAX_DRAG_PX / drag_length
            else:
                scale = 1.0
            stick_x = (stick_x + error_x * gain) * scale
            stick_y = (stick_y + error_y * gain) * scale
            control.aim_drag(round(stick_x), round(stick_y))
            runtime.sleep(_AIM_STEP_SECONDS)
            settled = _settled_reticle(
                1.4, near=current, score_threshold=_RETICLE_TRACK_SCORE_THRESHOLD
            )
            if settled is None:
                # A held reticle is often partly covered by the active aim pad
                # or by bright ripples after a drag, lowering the template score
                # to ~0.36-0.39.  Before throwing away all stick progress by
                # recentering, allow a weak match only inside a tight 90px
                # circle around the previous centre.  Real misses in the 185
                # frame benchmark were at 37-46px with score 0.36-0.39;
                # unrelated background false matches (e.g. frame14) were
                # 150+px away and stay excluded.
                recovered = _settled_reticle(
                    0.7,
                    near=current,
                    near_radius=90,
                    score_threshold=_RETICLE_WEAK_NEAR_SCORE_THRESHOLD,
                )
                if recovered is not None:
                    settled = recovered
                    runtime.log(
                        "MuMu 落点环被短暂遮挡：近域弱匹配恢复 "
                        f"({recovered[0]},{recovered[1]})",
                        detail=True,
                    )
            if settled is None:
                # Ease the stick back to the centre, then re-check once.
                control.aim_drag(0, 0)
                stick_x = 0.0
                stick_y = 0.0
                runtime.sleep(0.25)
                settled = _settled_reticle(
                    1.0, near=current, score_threshold=_RETICLE_TRACK_SCORE_THRESHOLD
                )
                if settled is None:
                    return _cancel("target_lost")
            new_center = settled
            new_error = _distance(new_center, target_xy)
            runtime.log(
                f"MuMu 安卓瞄准步进：拖动({round(stick_x)},{round(stick_y)}) → "
                f"落点({new_center[0]},{new_center[1]}) 剩余误差 {new_error:.0f}px",
                detail=True,
            )
            if new_error < best_error - 1.0:
                no_progress_steps = 0
            else:
                no_progress_steps += 1
            best_error = min(best_error, new_error)
            if no_progress_steps >= 2:
                # The reticle has hit its reachable boundary (or stopped following
                # the drag).  Repeating the same drag only burns seconds and
                # makes the input feel sluggish, so abandon this unreachable
                # target immediately after two non-improving steps.
                break
            if step_index >= 1 and best_error > _AIM_EARLY_ABORT_BEST_ERR_PX:
                # Calibrated on 30 successful + 16 failed logged aim trails:
                # after two closed-loop drags, a best error above 170px never
                # reached the 56px cast tolerance in any success (0/30 false
                # aborts), while 10/16 failures could be dropped early.
                runtime.log(
                    f"MuMu 安卓瞄准早退：两步后最佳误差仍 {best_error:.0f}px"
                    f"（>{_AIM_EARLY_ABORT_BEST_ERR_PX:.0f}px），放弃并转下一处。",
                    detail=True,
                )
                current = new_center
                last_reticle = current
                break
            if new_error > error + 2.0:
                gain = max(0.35, gain * 0.65)
            elif new_error < error - 2.0:
                gain = min(1.0, gain * 1.10)
            current = new_center
            last_reticle = current

        if not success:
            if _distance(current, target_xy) <= _AIM_TOLERANCE_PX:
                success = True
            else:
                return _cancel("out_of_range")

        # Release the held action-button finger to cast at the current reticle.
        control.pointer_up(0)
        pressed = False
        runtime.sleep(0.55)
        _capture()
        runtime.log("MuMu 安卓落点已锁定，松开按钮抛竿。", detail=True)
        fields = _base_fields()
        fields.update(
            {
                "frame": last_frame,
                "aim_frame": last_frame,
                "drop_xy": (int(current[0]), int(current[1])),
            }
        )
        return AimResult(status="hit_cast", **fields)
    except Exception as exc:
        try:
            runtime.log(f"MuMu 安卓瞄准异常：{exc}", detail=True)
        except Exception:
            pass
        return _cancel("timeout")
    finally:
        if pressed and 0 in getattr(adapter, "buttons", set()):
            try:
                control.release_pointer(0)
            except Exception:
                pass
            # Releasing a held action button during aim casts a line even when
            # the aim attempt was cancelled (out of range/timeout).  Retrieve
            # that accidental bobber with the Android tap-to-retract gesture
            # so the next patrol attempt starts from an idle rod.
            if had_aim and not runtime.stopped:
                try:
                    runtime.sleep(1.2)
                    control.click_pointer(0, seconds=0.08)
                    runtime.sleep(1.8)
                except Exception:
                    pass


# The Android client has no PC-style `[Z]` keycap on the food gauge.  The
# vanilla mobile HUD puts an orange hunger number to the left of the round
# quick-food bowl (~1157,254 at 1280x720) and tapping the bowl eats one item.
_ANDROID_FOOD_ZERO_ROI = (1070, 240, 40, 40)  # x, y, w, h in 1280x720 reference
_ANDROID_FOOD_BOWL_XY = (1157, 254)


@dataclass(frozen=True)
class AndroidStaminaOutcome:
    state: str  # "ok" | "ate" | "exhausted" | "stopped"
    frame: Any
    eaten: int = 0
    released: bool = False


def android_hunger_zero(frame: Any) -> bool:
    """Recognize the standalone orange 0 of the Android hungry-state HUD.

    The Android UI has no keyboard keycap.  Its hunger digit is an orange
    hollow glyph at about (1087,260) in the 1280x720 stream.  Require a single
    tall, hollow orange component inside that small ROI; the zero's centre is
    empty while a solid digit (3/5/etc.) is not, and a hidden HUD (full
    stamina) has no orange component there at all.
    """
    if frame is None or getattr(frame, "ndim", 0) < 3:
        return False
    h, w = frame.shape[:2]
    if h < 360 or w < 640:
        return False
    sx, sy = w / 1280.0, h / 720.0
    x, y, rw, rh = _ANDROID_FOOD_ZERO_ROI
    x0, y0 = int(round(x * sx)), int(round(y * sy))
    x1, y1 = min(w, int(round((x + rw) * sx))), min(h, int(round((y + rh) * sy)))
    roi = frame[y0:y1, x0:x1]
    if roi.size == 0:
        return False
    b, g, r = cv2.split(roi.astype(np.int16))
    orange = ((r - g > 35) & (r - b > 60)).astype(np.uint8)
    n, labels, stats, _ = cv2.connectedComponentsWithStats(orange, connectivity=8)
    for idx in range(1, n):
        bx, by, bw, bh, area = (int(v) for v in stats[idx])
        if not (10 <= bw <= 26 and 14 <= bh <= 34 and 90 <= area <= 520):
            continue
        glyph = labels[by:by + bh, bx:bx + bw] == idx
        # The hollow middle must be background; solid orange digits do not pass.
        cy0, cy1 = bh // 3, max(bh // 3 + 1, 2 * bh // 3)
        cx0, cx1 = bw // 3, max(bw // 3 + 1, 2 * bw // 3)
        if float(glyph[cy0:cy1, cx0:cx1].mean()) < 0.35:
            return True
    return False


def ensure_android_stamina(
    runtime: Any,
    adapter: Any,
    frame: Any,
    *,
    auto_eat: bool,
) -> AndroidStaminaOutcome:
    """Android auto-eat: when hunger is 0, tap the quick-food bowl and verify.

    Called from the same pre-cast gate as the PC Z-key path, only while the
    line is already reeled in and no bite/reel is active.  No keyboard `Z`
    is sent on Android; the touch lands on the bowl icon instead.
    """
    if not android_hunger_zero(frame):
        return AndroidStaminaOutcome("ok", frame)
    adapter.release()
    if not auto_eat:
        runtime.log("检测到饥饿值为 0，但自动吃食物未开启，鱼塘自动钓鱼安全停止。")
        return AndroidStaminaOutcome("exhausted", frame, released=True)
    runtime.log(
        "MuMu 安卓检测到饥饿值为 0，点击右侧快捷食物碗自动进食。", detail=True
    )
    bx, by = _ANDROID_FOOD_BOWL_XY
    # Route the touch through the shared Android control facade instead of
    # reaching into the adapter directly.  This is the first ring-fishing
    # caller migrated to the common PC->Android control entry point.
    from maapetit.agent.navigation.android_control import AndroidControlSession

    control = AndroidControlSession(runtime)
    ok = control.tap(bx, by, post_delay=0.08)
    if not ok:
        runtime.log("点击安卓快捷食物碗发送失败，鱼塘自动钓鱼安全停止。")
        return AndroidStaminaOutcome("exhausted", frame, released=True)
    deadline = wall_time.monotonic() + 8.0
    latest = frame
    while wall_time.monotonic() < deadline and not runtime.stopped:
        runtime.sleep(0.25)
        captured = runtime.capture()
        if captured is None:
            continue
        latest = captured
        # The zero counter disappears *during* the eating animation too; that
        # alone is not completion.  Wait until the idle rod HUD is actually
        # back, otherwise the next patrol tick treats the animation as
        # "鱼线仍处于抛出状态" and clicks/retracts while the character is eating.
        if not android_hunger_zero(latest) and is_android_idle_hud(latest):
            runtime.log("MuMu 安卓自动进食成功，饥饿值已恢复。", detail=True)
            return AndroidStaminaOutcome("ate", latest, eaten=1, released=True)
    if runtime.stopped:
        return AndroidStaminaOutcome("stopped", latest, released=True)
    runtime.log("点击快捷食物碗后未能确认饥饿值恢复，鱼塘自动钓鱼安全停止。")
    return AndroidStaminaOutcome("exhausted", latest, released=True)
