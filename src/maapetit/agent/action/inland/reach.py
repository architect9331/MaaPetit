from __future__ import annotations

import math
import os
from dataclasses import replace
from typing import TYPE_CHECKING

from maapetit.agent.cast_aim_reach import CastAimReachMap, CastAimReachStore, default_reach
from maapetit.agent.coastal_vision import FishShadow
from maapetit.agent.daily.runtime import Runtime

if TYPE_CHECKING:
    from .audit import _FishAudit


_REACH_FILTER_MARGIN_PX = 16.0
_REACH_MAP_SIDE_BIAS_MIN_FRACTION = 0.05
_REACH_MAP_SIDE_BIAS_MIN_PX = 24.0
_REACH_MAP_REFERENCE_SIZE = (1280.0, 720.0)


def _reach_filter_margin_px(motion_lead: bool) -> float:
    return _REACH_FILTER_MARGIN_PX * 2.0 if motion_lead else _REACH_FILTER_MARGIN_PX


def _inland_reach_map_bias(reach_map: CastAimReachMap) -> tuple[float, float]:
    """Return the endpoint-mean offset from the player centre in reference pixels."""
    points = [(float(x), float(y)) for _name, x, y in reach_map.endpoints]
    if not points:
        points = [(float(reach_map.anchor[0]), float(reach_map.anchor[1]))]
    mean_x = sum(x for x, _y in points) / len(points)
    mean_y = sum(y for _x, y in points) / len(points)
    return (
        mean_x - float(reach_map.player_center[0]),
        mean_y - float(reach_map.player_center[1]),
    )


def _inland_reach_map_side(reach_map: CastAimReachMap) -> int:
    """Infer the screen side a reach fan was measured for (-1 left, +1 right, 0 symmetric).

    Older reach caches do not persist the facing used during calibration. The sweep keeps the
    boundary endpoints of the reticle, so their horizontal mean is offset toward the side the
    character was facing when calibration measured a side fan. A near-symmetric fan (for
    example one measured facing upward) is not a left/right fan and reports 0; compare
    `_inland_reach_map_facing` when choosing whether mirroring makes sense.
    """
    bias_x, _bias_y = _inland_reach_map_bias(reach_map)
    width = _REACH_MAP_REFERENCE_SIZE[0]
    threshold = max(_REACH_MAP_SIDE_BIAS_MIN_PX, _REACH_MAP_SIDE_BIAS_MIN_FRACTION * width)
    if abs(bias_x) < threshold:
        return 0
    return 1 if bias_x > 0.0 else -1


def _inland_reach_map_facing(reach_map: CastAimReachMap) -> str:
    """Infer the calibrated facing as ``left``/``right``/``up``/``down``/``unknown``.

    Calibration previously faced the water to the side, while the current flow first uses
    WASD to face water ahead (screen up) and only then measures the fan. The dominant
    normalized endpoint bias tells those geometries apart; a fan measured facing upward is
    not a left/right fan and must not be horizontally mirrored during patrol.
    """
    bias_x, bias_y = _inland_reach_map_bias(reach_map)
    x_threshold = max(
        _REACH_MAP_SIDE_BIAS_MIN_PX,
        _REACH_MAP_SIDE_BIAS_MIN_FRACTION * _REACH_MAP_REFERENCE_SIZE[0],
    )
    y_threshold = max(
        _REACH_MAP_SIDE_BIAS_MIN_PX,
        _REACH_MAP_SIDE_BIAS_MIN_FRACTION * _REACH_MAP_REFERENCE_SIZE[1],
    )
    x_strength = abs(bias_x) / x_threshold
    y_strength = abs(bias_y) / y_threshold
    if x_strength < 1.0 and y_strength < 1.0:
        return "unknown"
    if x_strength >= y_strength:
        return "right" if bias_x > 0.0 else "left"
    return "down" if bias_y > 0.0 else "up"


def _mirror_inland_reach_map(reach_map: CastAimReachMap) -> CastAimReachMap:
    """Mirror a reach fan left/right around the player centre, in memory only.

    The endpoint names are kept as labels of the original calibration rays; only the
    geometry used by reach filtering changes. The user's calibration cache file is untouched.
    """
    center_x = float(reach_map.player_center[0])
    return replace(
        reach_map,
        anchor=(2.0 * center_x - float(reach_map.anchor[0]), float(reach_map.anchor[1])),
        endpoints=tuple(
            (name, 2.0 * center_x - float(x), float(y)) for name, x, y in reach_map.endpoints
        ),
        source=f"{reach_map.source}(mirrored)",
    )


def _orient_inland_reach_map(
    reach_map: CastAimReachMap | None, water_side: int
) -> tuple[CastAimReachMap | None, bool]:
    """Return the reach map oriented to the current screen water side.

    `water_side` uses the `detect_water_side` convention: -1 water on the screen left,
    +1 water on the screen right, 0 unknown. Only a fan calibrated while facing a screen
    side is mirrored; fans calibrated facing up/down (or with no reliable axis) are left
    untouched so their vertical reach is never flipped into a side fan.
    """
    side = int(water_side)
    if reach_map is None or side == 0:
        return reach_map, False
    if _inland_reach_map_facing(reach_map) not in ("left", "right"):
        return reach_map, False
    bias_side = _inland_reach_map_side(reach_map)
    if bias_side == 0 or bias_side == side:
        return reach_map, False
    return _mirror_inland_reach_map(reach_map), True


def _inland_reach_filter_map(
    reach_map: CastAimReachMap | None,
    *,
    water_side: int,
    water_ahead: bool,
    has_water_mask: bool,
) -> CastAimReachMap | None:
    """Return the reach map that may reject fish for the current frame, or ``None``.

    Filtering only makes sense when the calibrated fan and the observed water geometry
    point the same way. Without a water mask or a reliable side, or when an upward-facing
    calibration is used while water sits left/right/below the player, the fan would discard
    reachable fish on the other side, so filtering stays off for that frame. A fan measured
    facing a screen side is flipped to the observed side; an upward-facing fan is only used
    when water is confirmed ahead of the player.
    """
    if reach_map is None or not has_water_mask:
        return None
    side = int(water_side)
    facing = _inland_reach_map_facing(reach_map)
    if facing in ("left", "right"):
        if side == 0:
            return None
        oriented, _mirrored = _orient_inland_reach_map(reach_map, side)
        return oriented
    if facing == "up" and bool(water_ahead):
        return reach_map
    return None


def _filter_reach_inland_candidates(
    fishes: list[FishShadow],
    reach_map: CastAimReachMap | None,
    *,
    motion_lead: bool = False,
) -> tuple[list[FishShadow], list[FishShadow]]:
    if reach_map is None:
        return list(fishes), []
    return _filter_out_of_reach_inland_fishes(
        fishes,
        reach_map,
        margin_px=_reach_filter_margin_px(motion_lead),
    )


def _reach_filter_disabled_by_env() -> bool:
    """Local A/B override: set MAAPETIT_DISABLE_REACH_FILTER=1 to skip reach filtering."""
    raw = os.environ.get("MAAPETIT_DISABLE_REACH_FILTER", "")
    return raw.strip().lower() in {"1", "true", "yes", "on"}


def _log_reach_filtered(
    runtime: Runtime,
    kept: list[FishShadow],
    skipped: list[FishShadow],
    reach_map: CastAimReachMap,
    *,
    stage: str,
) -> None:
    if not skipped:
        return
    skipped_text = "、".join(f"({fish.cx:.0f},{fish.cy:.0f})" for fish in skipped[:4])
    runtime.log(
        f"可达图筛除 {len(skipped)} 个明显不可达鱼影，保留 {len(kept)} 个"
        f"（外边界={reach_map.outer_model}，来源={reach_map.source}，阶段={stage}）：{skipped_text}",
        detail=True,
    )


def _filter_out_of_reach_inland_fishes(
    fishes: list[FishShadow],
    reach: CastAimReachMap,
    *,
    margin_px: float = _REACH_FILTER_MARGIN_PX,
) -> tuple[list[FishShadow], list[FishShadow]]:
    """Drop clearly unreachable fish while retaining a margin for targets entering reach."""
    if not reach.valid:
        return list(fishes), []
    kept: list[FishShadow] = []
    skipped: list[FishShadow] = []
    margin = max(0.0, float(margin_px))
    center_x, center_y = reach.player_center
    for fish in fishes:
        if reach.is_reachable(fish.cx, fish.cy):
            kept.append(fish)
            continue
        dx = fish.cx - center_x
        dy = fish.cy - center_y
        distance = math.hypot(dx, dy)
        if distance <= margin:
            skipped.append(fish)
            continue
        # The reachable fan is radial around the player centre. A point pulled
        # toward that centre is still outside only when this fish is clearly
        # beyond the boundary, including targets moving in from the edge.
        scale = (distance - margin) / distance
        inside_test = reach.is_reachable(center_x + dx * scale, center_y + dy * scale)
        if inside_test:
            kept.append(fish)
        else:
            skipped.append(fish)
    return kept, skipped


def _load_inland_reach_map(
    runtime: Runtime, *, audit: _FishAudit | None = None
) -> CastAimReachMap | None:
    """Load the cached pond reach map, falling back to the built-in default when unavailable."""
    viewport = getattr(runtime, "frame_viewport", None)
    content_size = getattr(viewport, "content_size", None)
    if not isinstance(content_size, (tuple, list)) or len(content_size) != 2:
        if audit is not None:
            audit.note_reach_map(stage="load", source=None, cache="miss", reason="no_content_size", ok=False)
        return None
    try:
        width, height = content_size
        if int(width) <= 0 or int(height) <= 0:
            if audit is not None:
                audit.note_reach_map(stage="load", source=None, cache="miss", reason="invalid_content_size", ok=False)
            return None
        size = (int(width), int(height))
    except (TypeError, ValueError):
        if audit is not None:
            audit.note_reach_map(stage="load", source=None, cache="miss", reason="invalid_content_size", ok=False)
        return None
    cache_error = ""
    try:
        cached = CastAimReachStore("pond", size).load()
    except (OSError, TypeError, ValueError) as exc:
        cached = None
        cache_error = type(exc).__name__
    if cached is not None:
        if audit is not None:
            audit.note_reach_map(
                stage="load", source=cached.source, cache="hit", ok=bool(cached.valid), reach_map=cached
            )
        return cached
    fallback = default_reach("pond", size)
    if audit is not None:
        audit.note_reach_map(
            stage="load",
            source=fallback.source if fallback is not None else None,
            cache="miss",
            reason=f"cache_error:{cache_error}" if cache_error else "cache_miss",
            ok=bool(fallback is not None and fallback.valid),
            reach_map=fallback,
        )
    return fallback
