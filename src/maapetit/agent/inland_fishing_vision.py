"""Inland lake fish detection, land-barrier filtering, and bobber localization helpers for 《星布谷地》(Petit Planet).

Combines the bundled YOLOv8n fish shadow detector (`FishDetectorAI`, `resource/model/fish/fish_det.onnx`)
with the lightweight 3-class inland semantic segmenter (`InlandSegmenterAI`,
`resource/model/inland/inland_seg.onnx`, outputting `land / white_line / inland_water`) while masking out
HUD overlays, the player sprite/nickname strip, and the white-line soil road directly beneath the player.
Also provides ray-based grass land-bridge / peninsula barrier rejection, asymmetric cast-ready gating
(tight upper window for sunken ponds, wide lower window leveraging downward camera pan), and real
red-and-white floating bobber detection inside the inland water mask.

Registration-free module safe to import from actions and unit tests.
"""
from __future__ import annotations

from collections.abc import Iterable, Sequence
import math

import cv2
import numpy as np

from maapetit.agent.coastal_ai import get_fish_detector
from maapetit.agent.coastal_vision import (
    PLAYER_SCREEN_CENTER,
    FishShadow,
    _fish_hud_mask,
    _has_nearby_bullseye_beacon,
    select_fish_shadows,
)
from maapetit.agent.img_types import Frame
from maapetit.agent.inland_ai import get_inland_segmenter
from maapetit.agent.tree_chopping_line import detect_route_line
from maapetit.agent.tree_chopping_vision import PLAYER_TILE_CENTER_XY, build_player_sprite_mask

INLAND_FISH_MIN_Y: float = 115.0
INLAND_FISH_MAX_Y: float = 685.0
INLAND_FISH_MAX_DIST_PX: float = 540.0
INLAND_READY_MIN_Y: float = 255.0
INLAND_READY_MAX_Y: float = 685.0
INLAND_READY_MAX_DIST_PX: float = 355.0
INLAND_SIDE_READY_MIN_Y: float = 275.0
INLAND_SIDE_READY_MAX_Y: float = 685.0
INLAND_SIDE_READY_MAX_DIST_PX: float = 395.0
INLAND_LOWER_READY_MIN_Y: float = 430.0
INLAND_LOWER_READY_MAX_Y: float = 685.0
INLAND_LOWER_READY_MAX_DIST_PX: float = 500.0

INLAND_AI_CONF_FISH: float = 0.30
INLAND_AI_CONF_GOLD: float = 0.36
INLAND_WATER_MAX_DIST_PX: float = 28.0
INLAND_LAND_BARRIER_MAX_SPAN_PX: float = 180.0
_BARRIER_RAY_SAMPLES: int = 32

SKIP_ZONE_RADIUS_PX: float = 110.0
SKIP_ZONE_TTL_S: float = 14.0
SKIP_ZONE_OUT_OF_RANGE_TTL_S: float = 8.0
AHEAD_CANCEL_HALF_W_PX: float = 90.0
AHEAD_CANCEL_MAX_Y_PX: float = 380.0

SkipZone = tuple[float, float, float]  # (cx, cy, expire_at_monotonic)


def _build_inland_exclusion_mask(
    bgr: Frame,
    *,
    player_xy: tuple[float, float] = PLAYER_SCREEN_CENTER,
    mask_route_line: bool = True,
) -> Frame:
    """Mask HUD, player sprite + nickname strip, and the narrow white-line strip on the road."""
    h, w = bgr.shape[:2]
    mask = _fish_hud_mask(bgr).copy()
    mask[build_player_sprite_mask(h, w) > 0] = 255

    px_i, py_i = int(round(player_xy[0])), int(round(player_xy[1]))
    cv2.circle(mask, (px_i, py_i), 52, (255,), -1)
    # Own-nickname bar directly above the character's head.
    mask[max(0, py_i - 128) : max(0, py_i - 88), max(0, px_i - 72) : min(w, px_i + 72)] = 255

    if mask_route_line:
        line = detect_route_line(bgr)
        if int(np.count_nonzero(line)) > 0:
            # Dilate ~24 px around the white line (stays inside the ~90 px soil road, rejecting dirt-bank edges).
            road_strip = cv2.dilate(line, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (49, 49)))
            mask[road_strip > 0] = 255
    return mask


def detect_inland_fish_shadows(
    bgr: Frame,
    *,
    conf_fish: float = INLAND_AI_CONF_FISH,
    conf_gold: float = INLAND_AI_CONF_GOLD,
    max_y: int = int(INLAND_FISH_MAX_Y),
    player_xy: tuple[float, float] = PLAYER_SCREEN_CENTER,
    exclude_xy: tuple[float, float] | None = None,
    mask_route_line: bool = True,
    water_mask: Frame | None = None,
    use_inland_seg: bool = True,
) -> list[FishShadow]:
    """Detect fish shadows and gold-rimmed fish on an inland lake (using `inland_seg` water mask if present)."""
    fish_ai = get_fish_detector()
    if fish_ai is None or bgr.size == 0:
        return []

    eff_water = water_mask
    if eff_water is None and use_inland_seg:
        seg = get_inland_segmenter()
        if seg is not None:
            seg_res = seg.segment(bgr)
            if seg_res is not None and seg_res.water_px >= 2500:
                eff_water = seg_res.water_mask

    hud_and_land = _build_inland_exclusion_mask(
        bgr,
        player_xy=player_xy,
        mask_route_line=mask_route_line,
    )
    ai_hits = fish_ai.detect(
        bgr,
        conf_fish=conf_fish,
        conf_gold=conf_gold,
        min_y=65,
        max_y=max_y,
        hud_mask=hud_and_land,
        exclude_xy=exclude_xy,
        water_mask=eff_water,
        max_water_dist_px=INLAND_WATER_MAX_DIST_PX if eff_water is not None else None,
        pier_mask=None,
        player_xy=player_xy,
    )
    if not ai_hits:
        return []

    hsv_ai = (
        cv2.cvtColor(bgr, cv2.COLOR_BGR2HSV)
        if any(d.is_gold and max(d.box[2], d.box[3]) <= 45 for d in ai_hits)
        else None
    )
    filtered: list[FishShadow] = []
    for d in ai_hits:
        if (
            d.is_gold
            and hsv_ai is not None
            and max(d.box[2], d.box[3]) <= 45
            and _has_nearby_bullseye_beacon(
                hsv_ai[:, :, 0], hsv_ai[:, :, 1], hsv_ai[:, :, 2], d.cx, d.cy
            )
        ):
            continue
        filtered.append(
            FishShadow(
                cx=d.cx,
                cy=d.cy,
                area_px=d.area_px,
                peak_contrast=round(d.confidence * 100.0, 1),
                box=d.box,
                dist_to_player=d.dist_to_player,
                is_gold=d.is_gold,
                source="ai_gold" if d.is_gold else "ai_fish",
            )
        )
    return filtered


def filter_castable_inland_fishes(
    fishes: Sequence[FishShadow],
    *,
    target_quality: str = "all",
    skip_zones: Iterable[SkipZone] = (),
    now: float = 0.0,
) -> list[FishShadow]:
    """Apply quality policy, cast-reach limits, and active spatial skip zones."""
    active_zones = [(zx, zy) for zx, zy, exp in skip_zones if exp > now]
    ranked = select_fish_shadows(list(fishes), target_quality=target_quality)
    out: list[FishShadow] = []
    for fish in ranked:
        if not (INLAND_FISH_MIN_Y <= fish.cy <= INLAND_FISH_MAX_Y and fish.dist_to_player <= INLAND_FISH_MAX_DIST_PX):
            continue
        if any(math.hypot(fish.cx - zx, fish.cy - zy) <= SKIP_ZONE_RADIUS_PX for zx, zy in active_zones):
            continue
        out.append(fish)
    return out


def is_fish_separated_by_land_barrier(
    fish: FishShadow,
    water_mask: Frame | None,
    *,
    player_xy: tuple[float, float] = (float(PLAYER_TILE_CENTER_XY[0]), float(PLAYER_TILE_CENTER_XY[1])),
) -> bool:
    """Return True when a grass bridge or wide land peninsula separates the player from `fish`'s pond.

    Checks the straight ray from `player_xy` to `(fish.cx, fish.cy)` against `water_mask`:
    1. Water -> Land (>= 3 consecutive samples) -> Water crossing: a land bridge between two ponds.
    2. Wide initial land span (> 180 px before first water): the fish sits in the *next* pond ahead
       across a peninsula rather than in the pond immediately beside the player.
    """
    if water_mask is None or water_mask.ndim < 2 or water_mask.size == 0:
        return False
    h, w = water_mask.shape[:2]
    px, py = float(player_xy[0]), float(player_xy[1])
    fx, fy = float(fish.cx), float(fish.cy)
    total_dist = math.hypot(fx - px, fy - py)
    if total_dist < 60.0:
        return False

    samples: list[bool] = []
    for i in range(_BARRIER_RAY_SAMPLES):
        t = 0.06 + (0.90 * i / max(1, _BARRIER_RAY_SAMPLES - 1))
        sx = int(round((px + (fx - px) * t) * w / 1280.0))
        sy = int(round((py + (fy - py) * t) * h / 720.0))
        x0, x1 = max(0, sx - 2), min(w, sx + 3)
        y0, y1 = max(0, sy - 2), min(h, sy + 3)
        if x1 <= x0 or y1 <= y0:
            samples.append(False)
            continue
        samples.append(bool(np.any(water_mask[y0:y1, x0:x1] > 0)))

    # 1. Detect water -> land (>=3) -> water crossing (land bridge separating two ponds).
    state = 0  # 0=init_land, 1=first_water, 2=mid_land
    w1_run = 0
    land_run = 0
    w2_run = 0
    for in_w in samples:
        if state == 0:
            if in_w:
                w1_run += 1
                if w1_run >= 2:
                    state = 1
            else:
                w1_run = 0
        elif state == 1:
            if not in_w:
                land_run += 1
                if land_run >= 3:
                    state = 2
            else:
                land_run = 0
        else:
            if in_w:
                w2_run += 1
                if w2_run >= 2:
                    return True
            else:
                w2_run = 0

    # 2. Detect wide land peninsula separating player from the next pond ahead.
    first_w_idx = next((idx for idx, v in enumerate(samples) if v), None)
    if first_w_idx is None:
        return True
    first_t = 0.06 + (0.90 * first_w_idx / max(1, _BARRIER_RAY_SAMPLES - 1))
    land_span_px = first_t * total_dist
    if land_span_px > INLAND_LAND_BARRIER_MAX_SPAN_PX:
        return True
    return False


def is_ready_to_cast_inland(fish: FishShadow, *, water_mask: Frame | None = None) -> bool:
    """Return True when the fish is inside the asymmetric cast band (tight upper for sunken ponds, wide lower with camera pan)."""
    if is_fish_separated_by_land_barrier(fish, water_mask):
        return False
    if INLAND_READY_MIN_Y <= fish.cy <= INLAND_READY_MAX_Y and fish.dist_to_player <= INLAND_READY_MAX_DIST_PX:
        return True
    if INLAND_SIDE_READY_MIN_Y <= fish.cy <= INLAND_SIDE_READY_MAX_Y and fish.dist_to_player <= INLAND_SIDE_READY_MAX_DIST_PX:
        return True
    return (
        INLAND_LOWER_READY_MIN_Y <= fish.cy <= INLAND_LOWER_READY_MAX_Y
        and fish.dist_to_player <= INLAND_LOWER_READY_MAX_DIST_PX
    )


def inland_cancel_cooldown_s(cancel_reason: str | None) -> float:
    """Mandatory forward-patrol cooldown after a cancelled aim so the bot moves closer/past instead of retrying in place."""
    if cancel_reason in ("out_of_range", "on_target_miss"):
        return 2.2
    if cancel_reason in ("no_reticle", "target_lost"):
        return 1.4
    return 1.8


def infer_cancel_hint(target: FishShadow) -> tuple[str | None, str | None]:
    """Infer `(ocean_side, cancel_direction)` so a cancelled aim pulls the reticle back onto the white-line bank."""
    px = float(PLAYER_SCREEN_CENTER[0])
    if abs(target.cx - px) < AHEAD_CANCEL_HALF_W_PX and target.cy < AHEAD_CANCEL_MAX_Y_PX:
        return (None, "down")
    return ("left" if target.cx < px else "right", None)


def detect_inland_bobber(
    bgr: Frame,
    water_mask: Frame | None,
) -> tuple[int, int] | None:
    """Locate the floating red-and-white fishing bobber inside `water_mask` (returns `(cx, cy)` or `None`).

    Used during `wait_for_bite` so escape detection anchors on the *actual* bobber in the water
    even if a false-positive reticle hit produced a drifted `drop_xy`.
    """
    if bgr.ndim != 3 or bgr.size == 0 or water_mask is None or water_mask.ndim < 2 or water_mask.size == 0:
        return None
    h, w = bgr.shape[:2]
    wm = water_mask if water_mask.shape[:2] == (h, w) else cv2.resize(water_mask, (w, h), interpolation=cv2.INTER_NEAREST)
    wm_roi = wm.copy()
    wm_roi[: int(round(h * 110.0 / 720.0)), :] = 0
    wm_roi[int(round(h * 635.0 / 720.0)) :, :] = 0
    wm_roi[:, : int(round(w * 160.0 / 1280.0))] = 0
    wm_roi[:, int(round(w * 1160.0 / 1280.0)) :] = 0
    if int(np.count_nonzero(wm_roi)) < 1500:
        return None

    # Dilate water mask so the small non-water cutout around the bright bobber + fishing line stays included.
    wm_dilated = cv2.dilate(wm_roi, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (57, 57)))
    hsv = cv2.cvtColor(bgr, cv2.COLOR_BGR2HSV)
    h_ch, s_ch, v_ch = hsv[:, :, 0], hsv[:, :, 1], hsv[:, :, 2]
    red = (
        ((h_ch <= 15) | (h_ch >= 166))
        & (s_ch >= 75)
        & (v_ch >= 85)
        & (wm_dilated > 0)
    ).astype(np.uint8) * 255
    red = cv2.morphologyEx(red, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5)))
    num, _labels, stats, centroids = cv2.connectedComponentsWithStats(red)

    best_xy: tuple[int, int] | None = None
    best_score = 0.0
    for lbl in range(1, num):
        area = int(stats[lbl, cv2.CC_STAT_AREA])
        bw = int(stats[lbl, cv2.CC_STAT_WIDTH])
        bh = int(stats[lbl, cv2.CC_STAT_HEIGHT])
        if not (35 <= area <= 380 and 6 <= bw <= 30 and 6 <= bh <= 30):
            continue
        if max(bw, bh) / max(1.0, float(min(bw, bh))) > 2.2:
            continue
        cx, cy = float(centroids[lbl][0]), float(centroids[lbl][1])
        x0, x1 = max(0, int(cx) - 56), min(w, int(cx) + 57)
        y0, y1 = max(0, int(cy) - 56), min(h, int(cy) + 57)
        water_ring = float(np.mean(wm_roi[y0:y1, x0:x1] > 0))
        if water_ring < 0.45:
            continue
        lx0, lx1 = max(0, int(cx) - 24), min(w, int(cx) + 25)
        ly0, ly1 = max(0, int(cy) - 24), min(h, int(cy) + 25)
        white_px = int(np.count_nonzero((s_ch[ly0:ly1, lx0:lx1] <= 70) & (v_ch[ly0:ly1, lx0:lx1] >= 155)))
        if white_px < 40:
            continue
        score = min(float(area), 180.0) + min(float(white_px), 240.0) + water_ring * 120.0
        if score > best_score:
            best_score = score
            best_xy = (int(round(cx)), int(round(cy)))
    return best_xy


def shift_skip_zones(
    zones: list[SkipZone],
    *,
    shift_dx: float = 0.0,
    shift_dy: float = 0.0,
    now: float = 0.0,
) -> list[SkipZone]:
    """Translate active skip zones by on-screen ground motion and prune expired / off-screen entries."""
    kept: list[SkipZone] = []
    for zx, zy, exp in zones:
        if exp <= now:
            continue
        nx = zx + float(shift_dx)
        ny = zy + float(shift_dy)
        if -80.0 <= nx <= 1360.0 and -40.0 <= ny <= 740.0:
            kept.append((nx, ny, exp))
    return kept
