"""Water-edge Pure Pursuit 2D navigator for the inland-lake pond patrol (《星布谷地》).

Replaces white-line tracking when the bank surface changes colour (e.g. snow turns grass white).
Instead of the painted route ribbon, this plans along the *shoreline of the pond*:

1. Takes the `inland_water` semantic mask (`inland_seg.onnx`), cleans small holes (fish shadows,
   ripples, bobber) and computes a land-side Euclidean distance transform.
2. Keeps a narrow land ribbon whose distance to the nearest water pixel equals a small stand-off
   (`WATER_EDGE_STANDOFF_PX`) so the character walks parallel to, and close along, the bank.
   Only HUD corners are masked out of the ribbon — the ribbon comes from the water mask rather
   than image colours, so the player's own sprite does not need to be cut away. The contour
   therefore stays visible right under the feet, allowing short true lookaheads (no blind torso
   gap) and tight corner-following instead of diagonal corner-cutting.
3. Runs a forward-only quarter-resolution geodesic BFS Pure Pursuit along the ribbon. With a
   short near lookahead (~90 px) and a far preview (~160 px) the plan hugs the bank: on straight
   sides bearings stay near zero, and a 90° corner raises the bearing past the patrol pivot
   threshold just before the corner so `_ContinuousLinePatrol.step` stops and turns in place.
4. Direction convention (locked for the whole run): water on the character's left -> clockwise
   patrol; water on its right -> counter-clockwise. If a later frame's planned travel puts the
   water on the opposite side (character turned around after fishing etc.), the planner returns
   a U-turn plan (`±176°`) in the loop-preserving turn direction instead of quietly reversing.

Registration-free module safe to import from actions and unit tests.
"""
from __future__ import annotations

import math

import cv2
import numpy as np
import numpy.typing as npt

from maapetit.agent.img_types import Frame
from maapetit.agent.navigation.line_contour import (
    LineContour2DPlan,
    _DOWNSCALE,
    _MAX_ATTACH_DIST_PX,
    _MIN_FORWARD_REACH_PX,
    _check_offtrack_reacquire,
    _check_overshot_side_arm,
    _geodesic_bfs,
    _sample_frontier_point,
)
from maapetit.agent.tree_chopping_vision import PLAYER_TILE_CENTER_XY

# Screen-space stand-off (1280x720 px) from the water/land boundary onto the bank. Fifty pixels
# keeps the character close enough to the bank lip; larger offsets left some side casts out of reach
# or hid the reticle behind bank grass.
WATER_EDGE_STANDOFF_PX: float = 50.0
# Half width of the offset ribbon; narrower = stays tighter on the contour line.
# 34..66 px from the water at standoff 50 (4 cells at 4x downscale, still continuous).
WATER_EDGE_BAND_HALF_PX: float = 16.0
# Short near/far lookaheads: true distance from the player (no torso-gap discount), which keeps
# the walk tightly parallel to the shore and triggers an in-place corner pivot before cutting.
WATER_EDGE_LOOKAHEAD_PX: float = 80.0
WATER_EDGE_PREVIEW_PX: float = 160.0
# Minimum full-resolution water pixels required before trusting the segmentation.
WATER_EDGE_MIN_WATER_PX: int = 3000
# Fish may only be fished when its shadow is at / slightly behind the character's row
# (aligned along the bank, "齐平"), never while it is still far ahead up the bank. Forward-side
# casts beyond ~55 px lose reach and more often land near bank grass.
WATER_EDGE_FISH_ALIGN_TOL_Y_PX: float = 55.0
# While a fish is farther than this many px ahead of the character's row, patrol keeps sprinting;
# inside the band it drops to walk for clean alignment.
WATER_EDGE_SPRINT_BRAKE_AHEAD_PX: float = 230.0
# The tracked shoreline must be the bank right under the character's feet. Reject distant seeds
# (which could grab the opposite bank) and any seed whose straight path from the feet crosses water.
WATER_EDGE_MAX_ATTACH_DIST_PX: float = 220.0
WATER_EDGE_SEARCH_TURN_DEG: float = 88.0
_MIN_RIBBON_PX: int = 120
_FULL_REF_W: float = 1280.0
_FULL_REF_H: float = 720.0


def _mask_hud_only(mask: Frame) -> Frame:
    """Mask only the four HUD corner overlays (do NOT cut out the player sprite)."""
    h, w = mask.shape[:2]
    clean = mask.copy()
    clean[0 : int(round(h * 115.0 / 720.0)), 0 : int(round(w * 190.0 / 1280.0))] = 0
    clean[0 : int(round(h * 110.0 / 720.0)), int(round(w * 0.58)) : w] = 0
    clean[int(round(h * 0.72)) : h, int(round(w * 0.86)) : w] = 0
    clean[int(round(h * 0.85)) : h, 0 : int(round(w * 0.17))] = 0
    return clean


def build_water_edge_ribbon(
    frame_shape: tuple[int, ...],
    water_mask: Frame | None,
    *,
    standoff_px: float = WATER_EDGE_STANDOFF_PX,
    band_half_px: float = WATER_EDGE_BAND_HALF_PX,
) -> Frame | None:
    """Return a full-resolution `uint8` mask (255 = walkable band) at `standoff_px` landward of water.

    Returns `None` when the water mask is missing / too small or no land-side contour exists.
    """
    if water_mask is None or water_mask.ndim < 2 or water_mask.size == 0:
        return None
    if len(frame_shape) < 2 or frame_shape[0] <= 0 or frame_shape[1] <= 0:
        return None
    h, w = int(frame_shape[0]), int(frame_shape[1])
    wm = (
        water_mask
        if water_mask.shape[:2] == (h, w)
        else cv2.resize(water_mask, (w, h), interpolation=cv2.INTER_NEAREST)
    )
    if int(np.count_nonzero(wm)) < WATER_EDGE_MIN_WATER_PX:
        return None

    scale = _DOWNSCALE
    sw, sh = max(1, w // scale), max(1, h // scale)
    small = cv2.resize(wm, (sw, sh), interpolation=cv2.INTER_AREA)
    water_u8 = (small >= 128).astype(np.uint8) * 255
    k3 = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
    k5 = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
    # Remove salt specks (fish/ripples) and fill small holes inside the pond.
    water_u8 = cv2.morphologyEx(water_u8, cv2.MORPH_OPEN, k3)
    water_u8 = cv2.morphologyEx(water_u8, cv2.MORPH_CLOSE, k5)
    if int(np.count_nonzero(water_u8)) * scale * scale < WATER_EDGE_MIN_WATER_PX:
        return None

    land_u8 = (water_u8 == 0).astype(np.uint8) * 255
    dist_px = cv2.distanceTransform(land_u8, cv2.DIST_L2, 5) * float(scale)
    lo = max(0.0, float(standoff_px) - float(band_half_px))
    hi = float(standoff_px) + float(band_half_px)
    band = ((land_u8 > 0) & (dist_px >= lo) & (dist_px <= hi)).astype(np.uint8) * 255
    band = cv2.morphologyEx(band, cv2.MORPH_CLOSE, k3)

    num_lbl, labels, stats, _ = cv2.connectedComponentsWithStats(band, connectivity=8)
    keep = np.zeros_like(band)
    for lbl in range(1, num_lbl):
        if int(stats[lbl, cv2.CC_STAT_AREA]) >= 10:
            keep[labels == lbl] = 255
    if int(np.count_nonzero(keep)) < 8:
        return None
    return cv2.resize(keep, (w, h), interpolation=cv2.INTER_NEAREST)


def _segment_crosses_water(
    water_mask: Frame,
    a_xy: tuple[float, float],
    b_xy: tuple[float, float],
    *,
    samples: int = 28,
    min_ratio: float = 0.32,
) -> bool:
    """True when the straight line feet -> ribbon seed runs across the pond surface.

    Ignores the first 16% / last 14% of the segment (bank-edge segmentation noise around the
    feet and the seed itself) and requires a substantial water fraction in between.
    """
    if water_mask is None or water_mask.ndim < 2:
        return False
    ax, ay = float(a_xy[0]), float(a_xy[1])
    bx, by = float(b_xy[0]), float(b_xy[1])
    if math.hypot(bx - ax, by - ay) < 24.0:
        return False
    hits = 0
    total = 0
    for i in range(samples + 1):
        t = 0.16 + (0.86 - 0.16) * (i / float(samples))
        val = _water_fraction_at(water_mask, ax + (bx - ax) * t, ay + (by - ay) * t, win=1)
        if val is None:
            continue
        total += 1
        if val >= 0.5:
            hits += 1
    return total >= 4 and (float(hits) / float(total)) >= min_ratio


def _water_fraction_at(water_mask: Frame, x: float, y: float, win: int = 2) -> float | None:
    """Mean water coverage in a small window at pixel coordinate `(x, y)` of `water_mask`."""
    h, w = water_mask.shape[:2]
    ix = int(round(x))
    iy = int(round(y))
    if ix < win or iy < win or ix >= w - win or iy >= h - win:
        return None
    patch = water_mask[iy - win : iy + win + 1, ix - win : ix + win + 1]
    return float(np.count_nonzero(patch)) / float(patch.size)


def detect_water_side(
    water_mask: Frame | None,
    player_xy: tuple[float, float] | None = None,
    heading_xy: tuple[float, float] | None = None,
    *,
    standoff_px: float = WATER_EDGE_STANDOFF_PX,
) -> int:
    """Return `-1` when water lies to the left of `heading_xy`, `+1` right, `0` ambiguous.

    Samples several points beyond the expected shoreline stand-off on both sides of the heading
    so the result is driven by the actual pond surface, not nearby HUD/soil patches.
    """
    if water_mask is None or water_mask.ndim < 2 or water_mask.size == 0:
        return 0
    if player_xy is None:
        mh, mw = water_mask.shape[:2]
        px = float(PLAYER_TILE_CENTER_XY[0]) * mw / _FULL_REF_W
        py = float(PLAYER_TILE_CENTER_XY[1]) * mh / _FULL_REF_H
    else:
        px, py = float(player_xy[0]), float(player_xy[1])
    if heading_xy is None:
        hx, hy = 0.0, -1.0
    else:
        hx, hy = float(heading_xy[0]), float(heading_xy[1])
    norm = math.hypot(hx, hy)
    if norm < 10.0:
        hx, hy, norm = 0.0, -1.0, 1.0
    ux, uy = hx / norm, hy / norm
    # Right perpendicular of screen heading (forward = screen up (0,-1) -> right = (+1,0));
    # side sign -1 multiplies it into the left direction, +1 stays on the right.
    rx, ry = -uy, ux
    alongs = (0.0, 45.0, 90.0)
    lats = (standoff_px + 55.0, standoff_px + 100.0, standoff_px + 150.0)

    def _side_score(sign: float) -> float:
        total = 0.0
        count = 0
        for d in alongs:
            for lat in lats:
                x = px + ux * d + sign * rx * lat
                y = py + uy * d + sign * ry * lat
                val = _water_fraction_at(water_mask, x, y)
                if val is not None:
                    total += val
                    count += 1
        return total / count if count else 0.0

    left = _side_score(-1.0)
    right = _side_score(1.0)
    if left >= 0.25 and left >= right + 0.18:
        return -1
    if right >= 0.25 and right >= left + 0.18:
        return 1
    return 0


def plan_water_edge_contour_2d(
    frame: Frame,
    water_mask: Frame | None,
    *,
    standoff_px: float = WATER_EDGE_STANDOFF_PX,
    band_half_px: float = WATER_EDGE_BAND_HALF_PX,
    lookahead_px: float = WATER_EDGE_LOOKAHEAD_PX,
    preview_px: float = WATER_EDGE_PREVIEW_PX,
    player_xy: tuple[float, float] | None = None,
    preferred_side_sign: int = 0,
    locked_water_side: int = 0,
) -> LineContour2DPlan:
    """Compute a bank-hugging 2D Pure Pursuit plan along the land-side water-edge contour.

    The returned plan reuses `LineContour2DPlan` fields so the existing patrol stepper works
    unchanged. `at_dead_end` is never raised: a closed pond loop has no route end — a missing
    forward shore is reported as `found=False` so the patrol stops and looks around instead of
    spinning 180°.

    `locked_water_side` (-1 left / +1 right / 0 unlocked) enforces the fixed patrol direction:
    when the planned travel would leave the water on the opposite side, a `±176°` U-turn plan
    (sign `-locked_water_side`: water-left/CW turns right, water-right/CCW turns left) is
    returned so the character turns around instead of reversing the loop direction.
    """
    if frame.ndim < 2 or frame.size == 0:
        return LineContour2DPlan(found=False, at_dead_end=False)
    h, w = frame.shape[:2]
    if player_xy is None:
        px = float(PLAYER_TILE_CENTER_XY[0]) * w / _FULL_REF_W
        py = float(PLAYER_TILE_CENTER_XY[1]) * h / _FULL_REF_H
    else:
        px, py = float(player_xy[0]), float(player_xy[1])
    if water_mask is None:
        return LineContour2DPlan(found=False, at_dead_end=False)

    ribbon_full = build_water_edge_ribbon(
        frame.shape,
        water_mask,
        standoff_px=standoff_px,
        band_half_px=band_half_px,
    )
    if ribbon_full is None:
        return LineContour2DPlan(found=False, at_dead_end=False)

    # Ribbon already comes from the water mask; cut only HUD corners, keep the band under the
    # player's feet intact (no sprite cut -> no torso gap -> short true lookahead).
    clean = _mask_hud_only(ribbon_full)
    mask_px = int(np.count_nonzero(clean))
    if mask_px < _MIN_RIBBON_PX:
        return LineContour2DPlan(found=False, at_dead_end=False, mask_px=mask_px)

    scale = _DOWNSCALE
    sh, sw = max(1, h // scale), max(1, w // scale)
    small = (cv2.resize(clean, (sw, sh), interpolation=cv2.INTER_AREA) > 0).astype(np.uint8) * 255
    k5 = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
    ribbon = cv2.morphologyEx(small, cv2.MORPH_CLOSE, k5)

    px_s = int(round(px / scale))
    py_s = int(round(py / scale))
    rear_y = min(sh, py_s + 6)

    rear_strip = ribbon[min(sh, py_s + 4) : min(sh, py_s + 60), max(0, px_s - 50) : min(sw, px_s + 50)]
    rear_px = int(np.count_nonzero(rear_strip)) * (scale * scale)

    fwd = ribbon.copy()
    fwd[rear_y:, :] = 0
    num_lbl, labels, stats, _ = cv2.connectedComponentsWithStats(fwd, connectivity=8)

    # Rank forward ribbon components near the player's feet. Ignore tiny disconnected specks
    # (reach < ~110 px) and prefer the component closest to the feet with a long forward shore.
    candidates: list[tuple[float, float, int, int, int]] = []
    anchor_y_s = py_s - 6
    for lbl in range(1, num_lbl):
        area = int(stats[lbl, cv2.CC_STAT_AREA])
        bw = int(stats[lbl, cv2.CC_STAT_WIDTH])
        bh = int(stats[lbl, cv2.CC_STAT_HEIGHT])
        span = math.hypot(bw, bh) * scale
        if area < 6 or span < 36.0:
            continue
        ys, xs = np.where(labels == lbl)
        dists = np.hypot((xs - px_s) * scale, (ys - anchor_y_s) * scale)
        idx = int(np.argmin(dists))
        dmin = float(dists[idx])
        if dmin > min(float(_MAX_ATTACH_DIST_PX), float(WATER_EDGE_MAX_ATTACH_DIST_PX)):
            continue
        seed_full = (float(xs[idx] * scale), float(ys[idx] * scale))
        if _segment_crosses_water(water_mask, (px, py), seed_full):
            continue
        score = dmin + (120.0 if span < 100.0 else 0.0)
        if preferred_side_sign != 0:
            seed_dx = (float(xs[idx]) - px_s) * scale
            comp_dx = (float(np.mean(xs)) - px_s) * scale
            if seed_dx * preferred_side_sign < -18.0 and comp_dx * preferred_side_sign < -35.0:
                score += 95.0
        candidates.append((score, dmin, lbl, int(xs[idx]), int(ys[idx])))

    candidates.sort(key=lambda c: (c[0], c[1]))

    best_comp: int | None = None
    best_seed: tuple[int, int] | None = None
    chosen_dist_map: npt.NDArray[np.float32] | None = None
    chosen_max_d = 0.0
    min_reach_px = max(110.0, _MIN_FORWARD_REACH_PX + 8.0)
    evaluated: list[tuple[float, float, int, int, int, npt.NDArray[np.float32], float]] = []
    for score, dmin, lbl, sx, sy in candidates[:6]:
        dist_map, max_d_cells = _geodesic_bfs(labels == lbl, sx, sy)
        reach_px_c = float(max_d_cells) * scale
        if reach_px_c >= min_reach_px:
            evaluated.append((score, dmin, lbl, sx, sy, dist_map, reach_px_c))
    if evaluated:
        evaluated.sort(key=lambda e: (e[0], e[1]))
        _score, _dmin, best_comp, sx, sy, chosen_dist_map, chosen_max_d = evaluated[0]
        best_seed = (sx, sy)
        chosen_max_d = chosen_max_d / scale

    if best_comp is None or best_seed is None:
        if locked_water_side in (-1, 1):
            # The bank under the feet is not ahead (e.g. camera faces across the channel after a
            # catch): stop and turn in place toward the locked loop direction until the near
            # shoreline comes into view again. Never attach to the opposite bank.
            turn_sign = -int(locked_water_side)
            search_deg = float(WATER_EDGE_SEARCH_TURN_DEG) * float(turn_sign)
            return LineContour2DPlan(
                found=True,
                at_dead_end=False,
                bearing_deg=search_deg,
                preview_bearing_deg=search_deg,
                seed_xy=(px, py),
                target_xy=(px + turn_sign * 200.0, py),
                preview_xy=(px + turn_sign * 240.0, py),
                dist_to_line_px=0.0,
                reach_px=0.0,
                rear_px=rear_px,
                mask_px=mask_px,
                search_turn=True,
            )
        overshot = _check_overshot_side_arm(
            ribbon,
            px_s=px_s,
            py_s=py_s,
            scale=scale,
            player_xy=(px, py),
            rear_px=rear_px,
            mask_px=mask_px,
            preferred_side_sign=preferred_side_sign,
        )
        if overshot is not None:
            return overshot
        reacquire = _check_offtrack_reacquire(
            ribbon,
            px_s=px_s,
            py_s=py_s,
            scale=scale,
            player_xy=(px, py),
            rear_px=rear_px,
            mask_px=mask_px,
            preferred_side_sign=preferred_side_sign,
        )
        if reacquire is not None:
            return reacquire
        return LineContour2DPlan(found=False, at_dead_end=False, rear_px=rear_px, mask_px=mask_px)

    assert chosen_dist_map is not None
    dist_map, max_d_cells = chosen_dist_map, chosen_max_d
    sx, sy = best_seed
    raw_reach_px = max_d_cells * scale
    seed_x = float(sx * scale)
    seed_y = float(sy * scale)

    dist_to_line = max(0.0, math.hypot(seed_x - px, seed_y - py) - float(band_half_px))
    reach_px = raw_reach_px

    near_cells = max(10.0, float(lookahead_px)) / scale
    far_cells = max(24.0, float(preview_px)) / scale
    tx, ty, b_near = _sample_frontier_point(dist_map, max_d_cells, near_cells, player_xy=(px, py), scale=scale)
    ptx, pty, b_far = _sample_frontier_point(dist_map, max_d_cells, far_cells, player_xy=(px, py), scale=scale)

    if locked_water_side in (-1, 1):
        planned_side = detect_water_side(
            water_mask,
            (px, py),
            (ptx - px, pty - py),
            standoff_px=standoff_px,
        )
        if planned_side == -locked_water_side:
            # Planned forward travel would keep the water on the wrong side (character faces the
            # reverse loop direction): turn around in the loop-preserving direction instead.
            turn_sign = -int(locked_water_side)
            return LineContour2DPlan(
                found=True,
                at_dead_end=False,
                bearing_deg=turn_sign * 176.0,
                preview_bearing_deg=turn_sign * 176.0,
                seed_xy=(seed_x, seed_y),
                target_xy=(tx, ty),
                preview_xy=(ptx, pty),
                dist_to_line_px=dist_to_line,
                reach_px=0.0,
                rear_px=rear_px,
                mask_px=mask_px,
            )

    return LineContour2DPlan(
        found=True,
        at_dead_end=False,
        bearing_deg=b_near,
        preview_bearing_deg=b_far,
        seed_xy=(seed_x, seed_y),
        target_xy=(tx, ty),
        preview_xy=(ptx, pty),
        dist_to_line_px=dist_to_line,
        reach_px=reach_px,
        rear_px=rear_px,
        mask_px=mask_px,
    )
