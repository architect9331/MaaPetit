"""Registration-free OpenCV vision helpers for top-down coastal patrol fishing.

Provides four geometry- and optics-based detectors normalized to 1280x720:
1. `segment_open_ocean`: Segments deep fish-bearing ocean (strongly red-absorbed
   high-saturation cyan-blue water) while rejecting shallow green coral flats,
   dry/wet beach sand, rocks, and wooden piers.
2. `analyze_coastline`: Tracks the shoreline drop-off boundary on either side
   (`"left"` or `"right"`) and computes a pure-pursuit lookahead steering error
   so the character walks smoothly along curved coasts and shoals.
3. `detect_fish_shadows`: Finds dark single-fish silhouettes and fish schools
   inside the open ocean via local green-channel background subtraction.
4. `detect_cast_reticle`: Locates the held-LMB cast target indicator using
   high-pass bobber template matching + elliptical ring continuity to classify
   `"hit"` (solid glowing ring locked onto fish), `"miss"` (dashed ring on open
   water), or `"red"` (invalid hollow red ring on land).
"""
from __future__ import annotations

from dataclasses import dataclass
import math
from pathlib import Path

import cv2
import numpy as np

from daily.runtime import RESOURCE


COAST_RED_LINE_ROI = (80, 100, 1120, 480)
PLAYER_SCREEN_CENTER = (640.0, 420.0)

_BOBBER_SCALES = (0.80, 0.88, 0.96, 1.0, 1.08, 1.16)
_BOBBER_MATCH_THRESHOLD = 0.56
_ELLIPSE_THETAS = np.linspace(0.0, 2.0 * np.pi, 72, endpoint=False, dtype=np.float32)
_ELLIPSE_COS = np.cos(_ELLIPSE_THETAS)
_ELLIPSE_SIN = np.sin(_ELLIPSE_THETAS)
_RED_THETAS = np.linspace(0.0, 2.0 * np.pi, 36, endpoint=False, dtype=np.float32)
_RED_COS = np.cos(_RED_THETAS)
_RED_SIN = np.sin(_RED_THETAS)

_MICRO_SWEEP_OFFSETS: tuple[tuple[int, int], ...] = (
    (36, 0),
    (0, -32),
    (-36, 0),
    (0, 32),
    (52, -26),
    (-52, 26),
)

# Relative water-scan sweep for stationary fishing when no fish shadow is pre-localized.
# In Petit Planet, ~3.5-4.5 relative mouse counts move the reticle ~1 px on 1280x720, so
# ~280 counts steps ~70 px (~1 reticle radius) without skipping over a fish.
_STATIONARY_SWEEP_DELTAS: tuple[tuple[int, int], ...] = (
    (-280, 0),
    (-280, 0),
    (0, -210),
    (280, 0),
    (280, 0),
    (280, 0),
    (280, 0),
    (0, 210),
    (-280, 0),
    (-280, 0),
    (0, 200),
    (-280, 0),
    (520, 0),
)


@dataclass(frozen=True)
class CoastlineState:
    ocean_side: str  # "left" | "right"
    ocean_ratio: float
    ahead_x: float | None
    side_x: float | None
    steer_err_x: float | None  # >0: steer right, <0: steer left
    ahead_rows: int
    side_rows: int
    has_ahead_coast: bool


@dataclass(frozen=True)
class FishShadow:
    cx: float
    cy: float
    area_px: int
    peak_contrast: float
    box: tuple[int, int, int, int]
    dist_to_player: float
    is_gold: bool = False


FISH_TARGET_QUALITIES = ("all", "gold_priority", "gold_only")


def normalize_fish_target_quality(raw: object) -> str:
    """Normalize fish quality policy to `"all" | "gold_priority" | "gold_only"`."""
    val = str(raw or "all").strip().lower()
    return val if val in FISH_TARGET_QUALITIES else "all"


def select_fish_shadows(
    fishes: list[FishShadow],
    target_quality: str = "all",
) -> list[FishShadow]:
    """Filter and prioritize detected fish shadows according to `target_quality`.

    - `"all"`: keep original distance/size ranking.
    - `"gold_priority"`: place gold-rimmed high-quality fish shadows ahead of ordinary
      ones while preserving relative ordering within each tier.
    - `"gold_only"`: keep only gold-rimmed high-quality fish shadows.
    """
    policy = normalize_fish_target_quality(target_quality)
    if not fishes or policy == "all":
        return list(fishes)
    if policy == "gold_only":
        return [f for f in fishes if f.is_gold]
    gold = [f for f in fishes if f.is_gold]
    normal = [f for f in fishes if not f.is_gold]
    return gold + normal


@dataclass(frozen=True)
class ShoreFeatures:
    """Rotation- and translation-invariant ORB features on static shore scenery."""

    keypoints: tuple[cv2.KeyPoint, ...]
    descriptors: np.ndarray | None


_SHORE_ORB = cv2.ORB_create(nfeatures=500)
_SHORE_BF = cv2.BFMatcher(cv2.NORM_HAMMING, crossCheck=False)


@dataclass(frozen=True)
class CastReticle:
    state: str  # "hit" | "miss" | "red"
    cx: int
    cy: int
    score: float
    coverage: float
    transitions: int
    inner_bright: int


@dataclass(frozen=True)
class AimResult:
    status: str  # "hit_cast" | "fallback_cast" | "cancelled" | "stamina" | "stopped"
    frame: object
    drop_xy: tuple[int, int] | None = None


def build_hud_mask(h: int, w: int) -> np.ndarray:
    """Mask static HUD corners in 1280x720 (Esc/top bar, quest tracker, Q/C/Enter, Z/Tab)."""
    hud = np.zeros((h, w), dtype=np.uint8)
    hud[:90, :] = 255
    # Left-top quest tracker (title + multi-line yellow objectives & counters + 'V 切换追踪' hint).
    hud[:272, :420] = 255
    hud[272:318, :190] = 255
    hud[615:, :215] = 255
    hud[520:, 960:] = 255
    return hud


def whiteness_highpass(bgr: np.ndarray) -> np.ndarray:
    """Extract sharp white outlines invariant to cyan surf waves and deep-water gradients."""
    hsv = cv2.cvtColor(bgr, cv2.COLOR_BGR2HSV)
    v = hsv[:, :, 2].astype(np.float32)
    s = hsv[:, :, 1].astype(np.float32)
    wmap = np.clip(v - 0.45 * s, 0.0, 255.0)
    bg = cv2.GaussianBlur(wmap, (0, 0), sigmaX=5.0, sigmaY=5.0)
    return np.clip(wmap - bg, 0.0, 255.0).astype(np.uint8)


def segment_open_ocean(bgr: np.ndarray) -> np.ndarray:
    """Return binary uint8 mask (0/255) of deep fish-bearing ocean water across lighting modes.

    Uses lighting-adaptive red suppression (`R / B`), brightness-scaled blue-over-green
    dominance (`B - G`), and an adaptive per-frame brightness floor so deep ocean segments
    cleanly from bright noon and warm sunset through twilight, fog/snow, and very dark night,
    while excluding shallow green coral flats, wet/dry beach sand, boulders, and piers.
    Interior holes (fish shadows, cast reticles, moonlight reflections) are filled without
    bridging onto sand.
    """
    hsv = cv2.cvtColor(bgr, cv2.COLOR_BGR2HSV)
    b = bgr[:, :, 0].astype(np.float32)
    g = bgr[:, :, 1].astype(np.float32)
    r = bgr[:, :, 2].astype(np.float32)
    hh = hsv[:, :, 0]
    ss = hsv[:, :, 1]
    vv = hsv[:, :, 2]

    r_ratio = r / np.maximum(b, 1.0)
    bg_diff = b - g
    # Preserve the exact 14/10 px blue-over-green margins on sunlit water (B >= 117),
    # while scaling proportionally in dark night (B ~ 30..80) so dim navy ocean stays intact.
    bg_seed_floor = np.minimum(14.0, np.maximum(5.0, 0.12 * b))
    bg_core_floor = np.minimum(10.0, np.maximum(4.0, 0.09 * b))
    fh, fw = bgr.shape[:2]

    def _extract_ocean(
        seed_mask: np.ndarray,
        s_min: int,
        r_cap: float,
        *,
        h_lo: int = 92,
        h_hi: int = 122,
        v_min_cap: float = 32.0,
        min_comp_area: int = 8000,
        min_br_diff: float = 0.0,
    ) -> np.ndarray:
        seed_vs = vv[seed_mask]
        if seed_vs.size >= 3000:
            v_floor = max(v_min_cap, min(95.0, float(np.median(seed_vs)) * 0.65))
        else:
            v_floor = max(v_min_cap, 48.0)

        core_bool = (
            (hh >= h_lo)
            & (hh <= h_hi)
            & (ss >= s_min)
            & (vv >= v_floor)
            & (r_ratio <= r_cap)
            & (bg_diff >= bg_core_floor)
        )
        if min_br_diff > 0.0:
            core_bool = core_bool & ((b - r) >= min_br_diff)
        core = core_bool.astype(np.uint8) * 255

        core = cv2.morphologyEx(
            core, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7))
        )

        num, labels, stats, _ = cv2.connectedComponentsWithStats(core)
        ocean = np.zeros_like(core)
        for lbl in range(1, num):
            if stats[lbl, cv2.CC_STAT_AREA] >= min_comp_area:
                ocean[labels == lbl] = 255

        if not np.any(ocean):
            return ocean

        ocean = cv2.morphologyEx(
            ocean, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (31, 31))
        )

        # Fill enclosed interior holes (fish shadows, reticles, small wave foam / moon spots).
        inv = cv2.bitwise_not(ocean)
        num_h, lbl_h, st_h, _ = cv2.connectedComponentsWithStats(inv)
        for lbl in range(1, num_h):
            if st_h[lbl, cv2.CC_STAT_AREA] <= 28000:
                x, y, bw, bh, _ = st_h[lbl]
                if x > 0 and y > 0 and x + bw < fw and y + bh < fh:
                    ocean[lbl_h == lbl] = 255
        return ocean

    # Pass 1: Clear/sunlit/night ocean has high blue purity (R/B <= 0.24, S >= 165).
    strict_seed = (
        (hh >= 93)
        & (hh <= 122)
        & (ss >= 165)
        & (vv >= 24)
        & (r_ratio <= 0.24)
        & (bg_diff >= bg_seed_floor)
    )
    ocean = (
        _extract_ocean(strict_seed, 165, 0.24, v_min_cap=20.0)
        if int(np.count_nonzero(strict_seed)) >= 3000
        else np.zeros((fh, fw), dtype=np.uint8)
    )
    strict_area = int(np.count_nonzero(ocean))
    if strict_area >= 20000:
        return ocean

    # Pass 2: Snow, overcast mist, or deep-navy twilight lifts R/B to ~0.27..0.42.
    muted_seed = (
        (hh >= 93)
        & (hh <= 122)
        & (ss >= 140)
        & (vv >= 22)
        & (r_ratio <= 0.42)
        & (bg_diff >= bg_seed_floor)
    )
    if int(np.count_nonzero(muted_seed)) >= 3000:
        s_min = max(135, int(np.percentile(ss[muted_seed], 10)) - 10)
        r_cap = min(0.44, float(np.median(r_ratio[muted_seed])) + 0.09)
        muted_ocean = _extract_ocean(muted_seed, s_min, r_cap, v_min_cap=18.0)
        muted_area = int(np.count_nonzero(muted_ocean))
        if muted_area >= max(20000, strict_area * 2):
            return muted_ocean
        if strict_area == 0 and muted_area > 0:
            ocean = muted_ocean
            strict_area = muted_area

    # Pass 3: Conservative fallback for very dim night, thick fog, or warm sunset-tinted water
    # where atmospheric scatter lifts R/B up to ~0.60 or lowers saturation to ~85..135.
    dim_seed = (
        (hh >= 88)
        & (hh <= 126)
        & (ss >= 85)
        & (vv >= 20)
        & (r_ratio <= 0.60)
        & (bg_diff >= np.minimum(10.0, np.maximum(4.0, 0.09 * b)))
        & ((b - r) >= 14.0)
    )
    if int(np.count_nonzero(dim_seed)) >= 4000:
        s_min = max(80, int(np.percentile(ss[dim_seed], 10)) - 10)
        r_cap = min(0.62, float(np.median(r_ratio[dim_seed])) + 0.10)
        dim_ocean = _extract_ocean(
            dim_seed,
            s_min,
            r_cap,
            h_lo=88,
            h_hi=126,
            v_min_cap=16.0,
            min_comp_area=12000,
            min_br_diff=12.0,
        )
        dim_area = int(np.count_nonzero(dim_ocean))
        if dim_area >= max(20000, strict_area * 2) or (strict_area == 0 and dim_area > 0):
            return dim_ocean
    return ocean


def _fast_gaussian_blur(arr: np.ndarray, sigma: float, scale: int = 4) -> np.ndarray:
    """Compute large-sigma smooth fields via downsampled Gaussian blur (~20-50x faster)."""
    h, w = arr.shape[:2]
    if scale <= 1 or sigma < 8.0 or min(h, w) < scale * 16:
        return cv2.GaussianBlur(arr, (0, 0), sigmaX=sigma, sigmaY=sigma)
    small = cv2.resize(arr, (w // scale, h // scale), interpolation=cv2.INTER_AREA)
    blurred = cv2.GaussianBlur(small, (0, 0), sigmaX=sigma / scale, sigmaY=sigma / scale)
    return cv2.resize(blurred, (w, h), interpolation=cv2.INTER_LINEAR)


def compute_adaptive_water_projection(
    bgr: np.ndarray,
    ocean_mask: np.ndarray,
) -> tuple[np.ndarray, tuple[float, float, float]]:
    """Compute a minimum-variance dominant-water-color scalar projection `(proj, (wB, wG, wR))`.

    Weights each BGR channel by `max(median(I_c) - 6, 0) / max(local_noise_std(I_c), 3)^2`
    over interior ocean pixels. On bright turquoise/blue ocean this automatically prioritizes
    the clean Blue channel over noisy green shallow-water caustics; on warm sunset, dim night,
    or overcast gray-blue water it smoothly rebalances across all informative channels.
    """
    b = bgr[:, :, 0].astype(np.float32)
    g = bgr[:, :, 1].astype(np.float32)
    r = bgr[:, :, 2].astype(np.float32)
    ocean_px = ocean_mask > 0
    if int(np.count_nonzero(ocean_px)) < 500:
        weights = (0.55, 0.35, 0.10)
        return weights[0] * b + weights[1] * g + weights[2] * r, weights

    # Measure channel median & ripple noise at half resolution for fast per-frame execution.
    h, w = bgr.shape[:2]
    hw, hh_s = max(1, w // 2), max(1, h // 2)
    bgr_s = cv2.resize(bgr, (hw, hh_s), interpolation=cv2.INTER_AREA)
    ocean_s = cv2.resize(ocean_mask, (hw, hh_s), interpolation=cv2.INTER_NEAREST)
    inner_s = (
        cv2.erode(ocean_s, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7))) > 0
    )
    sample_mask = inner_s if int(np.count_nonzero(inner_s)) >= 150 else (ocean_s > 0)

    scores: list[float] = []
    for idx in range(3):
        ch = bgr_s[:, :, idx].astype(np.float32)
        smooth = cv2.GaussianBlur(ch, (0, 0), sigmaX=3.5, sigmaY=3.5)
        resid = np.abs(ch - smooth)[sample_mask]
        med_val = float(np.median(ch[sample_mask]))
        # MAD -> robust Gaussian noise estimate resistant to fish silhouettes.
        noise_std = max(3.0, 1.4826 * float(np.median(resid)))
        signal = max(0.0, med_val - 6.0)
        scores.append(signal / (noise_std * noise_std))

    total = sum(scores)
    if total <= 1e-6:
        weights = (0.50, 0.35, 0.15)
    else:
        weights = (scores[0] / total, scores[1] / total, scores[2] / total)

    proj = weights[0] * b + weights[1] * g + weights[2] * r
    return proj, weights


def detect_ocean_side(bgr: np.ndarray, ocean_mask: np.ndarray | None = None) -> str | None:
    """Infer whether deep ocean lies on the `"left"` or `"right"` half of the screen."""
    ocean = segment_open_ocean(bgr) if ocean_mask is None else ocean_mask
    band = ocean[110:600, :]
    mid = band.shape[1] // 2
    left_ratio = float(np.mean(band[:, :mid] > 0))
    right_ratio = float(np.mean(band[:, mid:] > 0))
    if max(left_ratio, right_ratio) < 0.04:
        return None
    if abs(left_ratio - right_ratio) < 0.02:
        return "left" if left_ratio >= right_ratio else "right"
    return "left" if left_ratio > right_ratio else "right"


def analyze_coastline(
    bgr: np.ndarray,
    ocean_side: str,
    *,
    desired_offset_px: float = 140.0,
    ocean_mask: np.ndarray | None = None,
) -> CoastlineState:
    """Measure the shoreline drop-off boundary and compute pure-pursuit steering error.

    When `ocean_side == "left"`, we trace the rightmost deep-ocean pixel per row and
    steer so the boundary stays near `x = 640 - desired_offset_px`.
    When `ocean_side == "right"`, we trace the leftmost deep-ocean pixel per row and
    steer so the boundary stays near `x = 640 + desired_offset_px`.
    In both orientations, `steer_err_x > 0` means yaw right (`dx > 0`) and
    `steer_err_x < 0` means yaw left (`dx < 0`).
    """
    ocean = segment_open_ocean(bgr) if ocean_mask is None else ocean_mask
    fh, fw = ocean.shape[:2]
    ocean_ratio = float(np.mean(ocean[110:600, :] > 0))

    # Select connected ocean component(s) belonging to the active coast side.
    num, labels, stats, _ = cv2.connectedComponentsWithStats(ocean)
    side_ocean = np.zeros_like(ocean)
    for lbl in range(1, num):
        if stats[lbl, cv2.CC_STAT_AREA] < 8000:
            continue
        x0 = stats[lbl, cv2.CC_STAT_LEFT]
        x1 = x0 + stats[lbl, cv2.CC_STAT_WIDTH]
        if ocean_side == "left" and x0 < fw // 2:
            side_ocean[labels == lbl] = 255
        elif ocean_side == "right" and x1 > fw // 2:
            side_ocean[labels == lbl] = 255

    ahead_xs: list[float] = []
    side_xs: list[float] = []
    for y in range(140, 500, 10):
        row = side_ocean[y, :]
        xs = np.nonzero(row)[0]
        if xs.size < 25:
            continue
        edge_x = float(xs[-1]) if ocean_side == "left" else float(xs[0])
        if y <= 330:
            ahead_xs.append(edge_x)
        elif y >= 360:
            side_xs.append(edge_x)

    ahead_x = float(np.median(ahead_xs)) if len(ahead_xs) >= 3 else None
    side_x = float(np.median(side_xs)) if len(side_xs) >= 3 else None

    side_sign = 1.0 if ocean_side == "left" else -1.0
    target_edge_x = 640.0 - side_sign * desired_offset_px

    steer_err_x: float | None = None
    if ahead_x is not None and side_x is not None:
        blended_x = 0.72 * ahead_x + 0.28 * side_x
        steer_err_x = blended_x - target_edge_x
    elif ahead_x is not None:
        steer_err_x = ahead_x - target_edge_x
    elif side_x is not None:
        steer_err_x = side_x - target_edge_x

    return CoastlineState(
        ocean_side=ocean_side,
        ocean_ratio=ocean_ratio,
        ahead_x=ahead_x,
        side_x=side_x,
        steer_err_x=steer_err_x,
        ahead_rows=len(ahead_xs),
        side_rows=len(side_xs),
        has_ahead_coast=len(ahead_xs) >= 4,
    )


def detect_fish_shadows(
    bgr: np.ndarray,
    *,
    ocean_mask: np.ndarray | None = None,
    max_y: int = 575,
    player_xy: tuple[float, float] = PLAYER_SCREEN_CENTER,
) -> list[FishShadow]:
    """Detect dark navy-indigo fish silhouettes & schools across varying time-of-day lighting.

    Lighting-adaptive invariants that work from bright noon and warm sunset to dark night
    while rejecting shore/wave/coral shadows and moonlight reflections:
    1. Relative local green-channel contrast (`dG / bg_G >= 0.18`) and relative luminance drop
       (`V <= bg_V - 7`) rather than fixed brightness ceilings, paired with the fish shader's
       navy-indigo hue shift (`dH = H - bg_H >= +3.2`, stricter `>= +4.2` near the drop-off).
    2. Distance transform from ocean boundary (`>= 8 px`) and dry/wet sand (`>= 46 px`) plus
       a 24-point surrounding ocean enclosure check (`>= 50%`) capture nearshore fish schools
       in bright turquoise water while rejecting wet-sand troughs and coral-edge caustics.
    """
    h, w = bgr.shape[:2]
    ocean = segment_open_ocean(bgr) if ocean_mask is None else ocean_mask
    hud = build_hud_mask(h, w)
    hsv = cv2.cvtColor(bgr, cv2.COLOR_BGR2HSV)

    b = bgr[:, :, 0].astype(np.float32)
    g = bgr[:, :, 1].astype(np.float32)
    r = bgr[:, :, 2].astype(np.float32)
    hh = hsv[:, :, 0].astype(np.float32)
    ss = hsv[:, :, 1].astype(np.float32)
    vv = hsv[:, :, 2].astype(np.float32)

    # Only treat desaturated pixels outside the segmented ocean as shore sand;
    # otherwise emissive pale-gold fish outlines in deep water self-mask as sand.
    sand_like = ((ocean == 0) & (ss <= 85.0) & (vv <= 220.0)).astype(np.uint8) * 255
    sand_like = cv2.morphologyEx(
        sand_like, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (9, 9))
    )

    dist_from_shore = cv2.distanceTransform(ocean, cv2.DIST_L2, 5)
    dist_from_sand = cv2.distanceTransform(cv2.bitwise_not(sand_like), cv2.DIST_L2, 5)

    search = (dist_from_shore >= 8.0) & (dist_from_sand >= 46.0) & (hud == 0)
    search[:105, :] = False
    if max_y < h:
        search[max_y:, :] = False

    # Adaptive local water baseline covering dark night through bright sunlit/moonlit/overcast water.
    r_ratio = r / np.maximum(b, 1.0)
    ocean_px = ocean > 0
    ocean_r_med = float(np.median(r_ratio[ocean_px])) if np.any(ocean_px) else 0.12
    w_r_cap = max(0.20, min(0.44, ocean_r_med + 0.08))
    w_f = (
        ocean_px
        & (vv >= 28.0)
        & (vv <= 220.0)
        & (r_ratio <= w_r_cap)
        & (hh >= 89.0)
        & (hh <= 118.0)
    ).astype(np.float32)
    den = cv2.GaussianBlur(w_f, (0, 0), sigmaX=30.0, sigmaY=30.0)
    bg_g = np.where(
        den > 0.05,
        cv2.GaussianBlur(g * w_f, (0, 0), sigmaX=30.0, sigmaY=30.0) / np.maximum(den, 1e-4),
        g,
    )
    bg_v = np.where(
        den > 0.05,
        cv2.GaussianBlur(vv * w_f, (0, 0), sigmaX=30.0, sigmaY=30.0) / np.maximum(den, 1e-4),
        vv,
    )
    bg_h = np.where(
        den > 0.05,
        cv2.GaussianBlur(hh * w_f, (0, 0), sigmaX=30.0, sigmaY=30.0) / np.maximum(den, 1e-4),
        98.0,
    )

    g_drop = bg_g - g
    g_rel_drop = g_drop / np.maximum(bg_g, 1.0)
    h_shift = hh - bg_h
    min_bg_diff = np.maximum(10.0, 0.17 * bg_v)

    fish_px = (
        search
        & (g_drop >= 8.5)
        & (g_rel_drop >= 0.17)
        & (vv <= bg_v - 7.0)
        & (h_shift >= 2.2)
        & (hh >= 99.0)
        & (hh <= 130.0)
        & ((b - g) >= min_bg_diff)
        & (r >= 2.0)
        & (r_ratio <= 0.44)
    ).astype(np.uint8) * 255

    fish_px = cv2.morphologyEx(
        fish_px, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
    )
    grouped = cv2.dilate(
        fish_px, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (23, 23))
    )
    num, labels, stats, _ = cv2.connectedComponentsWithStats(grouped)

    px0, py0 = player_xy
    ring_thetas = np.linspace(0.0, 2.0 * np.pi, 24, endpoint=False, dtype=np.float32)
    ring_cos = np.cos(ring_thetas)
    ring_sin = np.sin(ring_thetas)
    candidates: list[FishShadow] = []
    for lbl in range(1, num):
        x, y, bw, bh, _ = stats[lbl]
        if max(bw, bh) > 200:
            continue
        sub_lbl = labels[y : y + bh, x : x + bw] == lbl
        sub_raw = (fish_px[y : y + bh, x : x + bw] > 0) & sub_lbl
        raw_px = int(np.sum(sub_raw))
        if raw_px < 75 or raw_px > 4500:
            continue
        ys, xs = np.nonzero(sub_raw)
        cx = x + float(np.mean(xs))
        cy = y + float(np.mean(ys))
        peak_dg = float(np.percentile(g_drop[y + ys, x + xs], 90))
        peak_rel = float(np.percentile(g_rel_drop[y + ys, x + xs], 90))
        med_dh = float(np.median(h_shift[y + ys, x + xs]))
        if peak_dg < 11.0 or peak_rel < 0.22 or med_dh < 3.2:
            continue
        shore_d = float(dist_from_shore[int(round(cy)), int(round(cx))])
        if shore_d < 18.0 and med_dh < 4.2:
            continue
        pad_r = max(28, int(max(bw, bh) * 0.55) + 14)
        rxs = np.clip(np.round(cx + pad_r * ring_cos).astype(int), 0, w - 1)
        rys = np.clip(np.round(cy + pad_r * ring_sin).astype(int), 0, h - 1)
        if float(np.mean(ocean[rys, rxs] > 0)) < 0.50:
            continue
        dist = float(np.hypot(cx - px0, cy - py0))
        candidates.append(
            FishShadow(
                cx=cx,
                cy=cy,
                area_px=raw_px,
                peak_contrast=peak_dg,
                box=(int(x), int(y), int(bw), int(bh)),
                dist_to_player=dist,
            )
        )

    # Secondary branch A: neutral-hue / daytime dark aquatic silhouettes surrounded 360deg
    # by brighter open ocean. Under sunlit turquoise water, fish shadows drop strongly in
    # luminance and green channel while keeping nearly the same hue as surrounding water
    # (dH ~ -2..+2, B - G ~ 6..18), so the navy-indigo hue-shift branch alone misses them.
    # Requiring the 25th percentile of the 24-point surrounding ocean ring to remain clearly
    # brighter than the fish body separates real fish islands from wave troughs & shore edges.
    v_drop = bg_v - vv
    v_rel_drop = v_drop / np.maximum(bg_v, 1.0)
    search_day = (dist_from_shore >= 12.0) & (dist_from_sand >= 46.0) & (hud == 0)
    search_day[:105, :] = False
    if max_y < h:
        search_day[max_y:, :] = False
    day_px = (
        search_day
        & (v_drop >= 16.0)
        & (v_rel_drop >= 0.15)
        & (g_drop >= 13.0)
        & (g_rel_drop >= 0.14)
        & (hh >= 85.0)
        & (hh <= 130.0)
        & ((b - g) >= 2.0)
        & (r_ratio <= 0.48)
    ).astype(np.uint8) * 255
    day_px = cv2.morphologyEx(
        day_px, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
    )
    if int(np.count_nonzero(day_px)) >= 95:
        day_grouped = cv2.dilate(
            day_px, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (19, 19))
        )
        d_num, d_labels, d_stats, _ = cv2.connectedComponentsWithStats(day_grouped)
        for lbl in range(1, d_num):
            x, y, bw, bh, _ = d_stats[lbl]
            if max(bw, bh) > 220:
                continue
            sub_lbl = d_labels[y : y + bh, x : x + bw] == lbl
            sub_raw = (day_px[y : y + bh, x : x + bw] > 0) & sub_lbl
            raw_px = int(np.sum(sub_raw))
            if raw_px < 95 or raw_px > 5000:
                continue
            ys, xs = np.nonzero(sub_raw)
            cx = x + float(np.mean(xs))
            cy = y + float(np.mean(ys))
            body_v = float(np.median(vv[y + ys, x + xs]))
            body_g = float(np.median(g[y + ys, x + xs]))
            pad_r = max(28, int(max(bw, bh) * 0.55) + 14)
            rxs = np.clip(np.round(cx + pad_r * ring_cos).astype(int), 0, w - 1)
            rys = np.clip(np.round(cy + pad_r * ring_sin).astype(int), 0, h - 1)
            if float(np.mean(ocean[rys, rxs] > 0)) < 0.65:
                continue
            ring_v_p25 = float(np.percentile(vv[rys, rxs], 25))
            ring_g_p25 = float(np.percentile(g[rys, rxs], 25))
            dv25 = ring_v_p25 - body_v
            dg25 = ring_g_p25 - body_g
            if dv25 < 22.0 or dg25 < 20.0 or (dv25 / max(ring_v_p25, 1.0)) < 0.19:
                continue
            if any(float(np.hypot(existing.cx - cx, existing.cy - cy)) <= 45.0 for existing in candidates):
                continue
            dist = float(np.hypot(cx - px0, cy - py0))
            candidates.append(
                FishShadow(
                    cx=cx,
                    cy=cy,
                    area_px=raw_px,
                    peak_contrast=dv25,
                    box=(int(x), int(y), int(bw), int(bh)),
                    dist_to_player=dist,
                )
            )

    # Secondary branch C: illumination- and color-adaptive water-projection detector.
    # Uses inverse-variance dominant-water-color channel weights (`compute_adaptive_water_projection`)
    # paired with multiplicative-lighting-invariant log attenuation (`ln(bg_p / p)`) and clean-water
    # local Z-score normalization. Recovers fish silhouettes in very dim night water, warm sunset
    # tints, overcast haze, and noisy green shallow-water caustics without lowering daytime guards.
    if int(np.count_nonzero(ocean_px)) >= 2000:
        proj, _ = compute_adaptive_water_projection(bgr, ocean)
        ocean_p_med = float(np.median(proj[ocean_px]))
        p_hi = min(240.0, max(90.0, ocean_p_med * 1.45))
        p_lo = max(10.0, ocean_p_med * 0.45)
        ap_w = (
            ocean_px
            & (proj >= p_lo)
            & (proj <= p_hi)
            & (r_ratio <= min(0.70, ocean_r_med + 0.18))
        ).astype(np.float32)
        ap_den = _fast_gaussian_blur(ap_w, 28.0)
        bg_p = np.where(
            ap_den > 0.05,
            _fast_gaussian_blur(proj * ap_w, 28.0) / np.maximum(ap_den, 1e-4),
            proj,
        )
        # Estimate local water ripple std strictly on non-dark water pixels so a fish body
        # never inflates its own surrounding variance estimate.
        clean_w = ((ap_w > 0.5) & (proj >= bg_p * 0.88)).astype(np.float32)
        clean_den = _fast_gaussian_blur(clean_w, 28.0)
        bg_var = np.where(
            clean_den > 0.05,
            _fast_gaussian_blur(((proj - bg_p) ** 2) * clean_w, 28.0)
            / np.maximum(clean_den, 1e-4),
            16.0,
        )
        bg_std = np.maximum(np.sqrt(np.maximum(bg_var, 0.0)), np.maximum(2.0, 0.032 * bg_p))
        log_drop = np.log(np.maximum(bg_p, 6.0) / np.maximum(proj, 4.0))
        z_score = (bg_p - proj) / bg_std
        min_abs_drop = np.maximum(4.5, 0.07 * bg_p)

        search_adapt = (dist_from_shore >= 14.0) & (dist_from_sand >= 50.0) & (hud == 0)
        search_adapt[:105, :] = False
        if max_y < h:
            search_adapt[max_y:, :] = False
        adapt_px = (
            search_adapt
            & (log_drop >= 0.20)
            & (z_score >= 2.2)
            & ((bg_p - proj) >= min_abs_drop)
            & (r_ratio <= min(0.72, ocean_r_med + 0.26))
        ).astype(np.uint8) * 255
        adapt_px = cv2.morphologyEx(
            adapt_px, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
        )
        if int(np.count_nonzero(adapt_px)) >= 85:
            adapt_grouped = cv2.dilate(
                adapt_px, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (17, 17))
            )
            a_num, a_labels, a_stats, _ = cv2.connectedComponentsWithStats(adapt_grouped)
            for lbl in range(1, a_num):
                x, y, bw, bh, _ = a_stats[lbl]
                if max(bw, bh) > 195 or min(bw, bh) < 10:
                    continue
                if max(bw, bh) / max(1, min(bw, bh)) > 4.2:
                    continue
                sub_lbl = a_labels[y : y + bh, x : x + bw] == lbl
                sub_raw = (adapt_px[y : y + bh, x : x + bw] > 0) & sub_lbl
                raw_px = int(np.sum(sub_raw))
                if raw_px < 85 or raw_px > 4800:
                    continue
                # Reject bright yellow/orange UI labels or bobber contamination inside box.
                box_r = r[y : y + bh, x : x + bw]
                box_g = g[y : y + bh, x : x + bw]
                box_b = b[y : y + bh, x : x + bw]
                if int(np.count_nonzero((box_r >= 185.0) & (box_g >= 185.0) & (box_b <= 175.0))) >= 8:
                    continue
                ys, xs = np.nonzero(sub_raw)
                cx = x + float(np.mean(xs))
                cy = y + float(np.mean(ys))
                peak_z = float(np.percentile(z_score[y + ys, x + xs], 90))
                peak_log = float(np.percentile(log_drop[y + ys, x + xs], 90))
                body_p = float(np.median(proj[y + ys, x + xs]))
                if peak_z < 2.8 or peak_log < 0.24:
                    continue
                pad_r = max(28, int(max(bw, bh) * 0.55) + 14)
                rxs = np.clip(np.round(cx + pad_r * ring_cos).astype(int), 0, w - 1)
                rys = np.clip(np.round(cy + pad_r * ring_sin).astype(int), 0, h - 1)
                if float(np.mean(ocean[rys, rxs] > 0)) < 0.72:
                    continue
                ring_ps = proj[rys, rxs]
                ring_p25 = float(np.percentile(ring_ps, 25))
                ring_med = float(np.median(ring_ps))
                ring_std = max(2.0, 1.4826 * float(np.median(np.abs(ring_ps - ring_med))))
                ring_log = float(np.log(max(ring_p25, 6.0) / max(body_p, 4.0)))
                ring_z = (ring_p25 - body_p) / max(ring_std, 0.03 * ring_med)
                if ring_log < 0.21 or ring_z < 2.4:
                    continue
                if any(
                    float(np.hypot(existing.cx - cx, existing.cy - cy)) <= 45.0
                    for existing in candidates
                ):
                    continue
                dist = float(np.hypot(cx - px0, cy - py0))
                candidates.append(
                    FishShadow(
                        cx=cx,
                        cy=cy,
                        area_px=raw_px,
                        peak_contrast=float(ring_p25 - body_p),
                        box=(int(x), int(y), int(bw), int(bh)),
                        dist_to_player=dist,
                    )
                )

    # Secondary branch B: gold-rimmed high-quality fish silhouettes inside cool deep ocean.
    # Open ocean has B > G >> R (r - b << 0), while an emissive golden rim blended over cool
    # cyan-blue water produces a yellow/chartreuse-gold outline (H in [24, 54], S in [42, 98]
    # median, G >= R) rather than desaturated white sun-glint ripples (S ~ 26..33), red-orange
    # bobber floats (H ~ 13..20, R >> G), or hyper-saturated opaque UI waypoint/buff icons
    # (S > 105, R > G).
    search_gold = (dist_from_shore >= 10.0) & (dist_from_sand >= 50.0) & (hud == 0)
    search_gold[:105, :] = False
    if max_y < h:
        search_gold[max_y:, :] = False
    rb_diff = r - b
    gb_diff = g - b
    gold_px = (
        search_gold
        & (hh >= 24.0)
        & (hh <= 54.0)
        & (ss >= 34.0)
        & (vv >= np.maximum(bg_v + 24.0, 115.0))
        & (rb_diff >= 14.0)
        & (gb_diff >= 18.0)
    ).astype(np.uint8) * 255

    if int(np.count_nonzero(gold_px)) >= 55:
        gold_grouped = cv2.dilate(
            gold_px, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (19, 19))
        )
        g_num, g_labels, g_stats, _ = cv2.connectedComponentsWithStats(gold_grouped)
        for lbl in range(1, g_num):
            x, y, bw, bh, _ = g_stats[lbl]
            if max(bw, bh) > 210:
                continue
            sub_lbl = g_labels[y : y + bh, x : x + bw] == lbl
            sub_raw = (gold_px[y : y + bh, x : x + bw] > 0) & sub_lbl
            raw_px = int(np.sum(sub_raw))
            if raw_px < 55 or raw_px > 4500:
                continue
            ys, xs = np.nonzero(sub_raw)
            cx = x + float(np.mean(xs))
            cy = y + float(np.mean(ys))
            med_s = float(np.median(ss[y + ys, x + xs]))
            p90_s = float(np.percentile(ss[y + ys, x + xs], 90))
            if med_s < 42.0 or med_s > 98.0 or p90_s < 56.0:
                continue
            peak_gold = float(np.percentile(rb_diff[y + ys, x + xs], 90))
            peak_gb = float(np.percentile(gb_diff[y + ys, x + xs], 90))
            if peak_gold < 30.0 or peak_gb < 40.0 or peak_gb < peak_gold - 6.0:
                continue
            pad_r = max(30, int(max(bw, bh) * 0.58) + 14)
            rxs = np.clip(np.round(cx + pad_r * ring_cos).astype(int), 0, w - 1)
            rys = np.clip(np.round(cy + pad_r * ring_sin).astype(int), 0, h - 1)
            if float(np.mean(ocean[rys, rxs] > 0)) < 0.65:
                continue
            # Ensure the surrounding ring is genuinely cool blue/cyan water, not warm sunset shore/sand.
            if float(np.mean(rb_diff[rys, rxs])) > -18.0:
                continue

            # Merge with an overlapping dark-body fish shadow if both interior and gold rim matched.
            merged = False
            for idx, existing in enumerate(candidates):
                if float(np.hypot(existing.cx - cx, existing.cy - cy)) <= 45.0:
                    ex0, ey0, ebw, ebh = existing.box
                    nx0 = min(ex0, int(x))
                    ny0 = min(ey0, int(y))
                    nx1 = max(ex0 + ebw, int(x + bw))
                    ny1 = max(ey0 + ebh, int(y + bh))
                    candidates[idx] = FishShadow(
                        cx=existing.cx,
                        cy=existing.cy,
                        area_px=existing.area_px + raw_px,
                        peak_contrast=max(existing.peak_contrast, peak_gold),
                        box=(nx0, ny0, nx1 - nx0, ny1 - ny0),
                        dist_to_player=existing.dist_to_player,
                        is_gold=True,
                    )
                    merged = True
                    break
            if not merged:
                dist = float(np.hypot(cx - px0, cy - py0))
                candidates.append(
                    FishShadow(
                        cx=cx,
                        cy=cy,
                        area_px=raw_px,
                        peak_contrast=peak_gold,
                        box=(int(x), int(y), int(bw), int(bh)),
                        dist_to_player=dist,
                        is_gold=True,
                    )
                )

    # Prefer closer, well-positioned targets within castable range.
    candidates.sort(key=lambda c: c.dist_to_player - min(c.area_px, 1800) * 0.04)
    return candidates


def coastal_scene_motion(
    prev: np.ndarray | None,
    curr: np.ndarray,
    *,
    ocean_side: str | None = None,
    ocean_mask: np.ndarray | None = None,
) -> float:
    """Measure static-shore scrolling speed in top-down view (immune to surf caustics).

    Restricts sampling to the inland/shore half opposite `ocean_side` and filters to dry/solid
    scenery (`S <= 95`: sand, wooden piers, boulders, grass, coral tips) so shimmering shallow
    water and breaking surf waves beside a pier corner never mask a genuine movement stall.
    Falls back to Hann-windowed phase correlation on pure underwater shoals.
    """
    if prev is None or prev.shape != curr.shape:
        return 99.0

    if ocean_side == "left":
        p_roi = prev[130:580, 700:1180]
        c_roi = curr[130:580, 700:1180]
    elif ocean_side == "right":
        p_roi = prev[130:580, 100:580]
        c_roi = curr[130:580, 100:580]
    else:
        p_roi = prev[130:580, 180:1100]
        c_roi = curr[130:580, 180:1100]

    hsv = cv2.cvtColor(c_roi, cv2.COLOR_BGR2HSV)
    # Widened V range covers dark midnight boulders/piers through bright sunlit dry sand
    # while still rejecting all blue/green water and breaking surf foam.
    solid = (hsv[:, :, 1] <= 105) & (hsv[:, :, 2] >= 20) & (hsv[:, :, 2] <= 238)
    if ocean_side is None:
        solid[200:380, 380:540] = False

    diff = cv2.absdiff(p_roi, c_roi).mean(axis=2)
    if int(np.count_nonzero(solid)) >= 3000:
        return float(np.mean(diff[solid]))

    # Pure underwater coral flat fallback: coherent translation via phase correlation.
    pg = cv2.cvtColor(p_roi, cv2.COLOR_BGR2GRAY).astype(np.float32)
    cg = cv2.cvtColor(c_roi, cv2.COLOR_BGR2GRAY).astype(np.float32)
    hann = cv2.createHanningWindow((pg.shape[1], pg.shape[0]), cv2.CV_32F)
    (sx, sy), resp = cv2.phaseCorrelate(pg, cg, hann)
    shift_mag = float(math.hypot(sx, sy))
    if resp >= 0.22 and shift_mag <= 2.5:
        return 0.0
    ocean = segment_open_ocean(curr) if ocean_mask is None else ocean_mask
    if ocean_side == "left":
        o_roi = ocean[130:580, 700:1180]
    elif ocean_side == "right":
        o_roi = ocean[130:580, 100:580]
    else:
        o_roi = ocean[130:580, 180:1100]
    non_ocean = o_roi == 0
    if int(np.count_nonzero(non_ocean)) >= 3000:
        return float(np.mean(diff[non_ocean]))
    return float(np.mean(diff))


def extract_shore_features(
    frame: np.ndarray,
    *,
    ocean_mask: np.ndarray | None = None,
) -> ShoreFeatures:
    """Extract ORB landmarks from static shore scenery (masking HUD, ocean, and player/shadow)."""
    small = cv2.resize(frame, (640, 360), interpolation=cv2.INTER_AREA)
    gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
    ocean = segment_open_ocean(frame) if ocean_mask is None else ocean_mask
    ocean_s = cv2.resize(ocean, (640, 360), interpolation=cv2.INTER_NEAREST)
    hud_s = cv2.resize(
        build_hud_mask(frame.shape[0], frame.shape[1]),
        (640, 360),
        interpolation=cv2.INTER_NEAREST,
    )
    mask = np.full((360, 640), 255, dtype=np.uint8)
    mask[ocean_s > 0] = 0
    mask[hud_s > 0] = 0
    # Generous exclusion margins for top/bottom HUD, left quest memo, right Tab icon, and player+shadow.
    mask[:65, :] = 0
    mask[300:, :] = 0
    mask[:165, :185] = 0
    mask[235:, 555:] = 0
    cv2.circle(mask, (320, 205), 75, 0, -1)
    kps, desc = _SHORE_ORB.detectAndCompute(gray, mask)
    return ShoreFeatures(keypoints=tuple(kps or ()), descriptors=desc)


def match_shore_progress(
    old: ShoreFeatures,
    curr: ShoreFeatures,
) -> tuple[bool, int, float, float, float]:
    """Estimate rigid 2D shore displacement at player feet between an older keyframe and `curr`.

    Uses ORB + RANSAC 4-DOF similarity (`estimateAffinePartial2D`), making it invariant to
    camera yaw rotation and wide lateral sliding (`+-450 px`) along diagonal boulders/cliffs
    while accurately measuring true forward walking progress (`dy_1280 > 0`) on textured shores.

    Returns `(matched, inliers, dy_1280, dx_1280, angle_deg)`.
    """
    if (
        old.descriptors is None
        or curr.descriptors is None
        or len(old.keypoints) < 12
        or len(curr.keypoints) < 12
    ):
        return (False, 0, 0.0, 0.0, 0.0)
    raw_matches = _SHORE_BF.knnMatch(old.descriptors, curr.descriptors, k=2)
    good = [m[0] for m in raw_matches if len(m) == 2 and m[0].distance < 0.78 * m[1].distance]
    if len(good) < 10:
        return (False, 0, 0.0, 0.0, 0.0)
    pts1 = np.float32([old.keypoints[m.queryIdx].pt for m in good]).reshape(-1, 1, 2)
    pts2 = np.float32([curr.keypoints[m.trainIdx].pt for m in good]).reshape(-1, 1, 2)
    M, inliers = cv2.estimateAffinePartial2D(
        pts1,
        pts2,
        method=cv2.RANSAC,
        ransacReprojThreshold=4.0,
        maxIters=500,
    )
    if M is None or inliers is None:
        return (False, 0, 0.0, 0.0, 0.0)
    n_in = int(np.sum(inliers))
    scale = float(np.hypot(M[0, 0], M[0, 1]))
    angle_deg = float(np.degrees(np.arctan2(M[1, 0], M[0, 0])))
    if n_in < 14 or not (0.85 <= scale <= 1.18):
        return (False, n_in, 0.0, 0.0, angle_deg)
    # Measure ground displacement directly under the player's feet (640, 420) -> (320, 210) in 640x360.
    px2 = float(M[0, 0] * 320.0 + M[0, 1] * 210.0 + M[0, 2])
    py2 = float(M[1, 0] * 320.0 + M[1, 1] * 210.0 + M[1, 2])
    dx_1280 = (px2 - 320.0) * 2.0
    dy_1280 = (py2 - 210.0) * 2.0
    return (True, n_in, dy_1280, dx_1280, angle_deg)


def sky_visible_ratio(frame: np.ndarray) -> float:
    """Return sky pixel fraction in the top band (should be ~0 in full top-down view)."""
    hsv = cv2.cvtColor(frame[60:220, 140:1140], cv2.COLOR_BGR2HSV)
    sky = (
        ((hsv[:, :, 0] >= 94) & (hsv[:, :, 0] <= 116) & (hsv[:, :, 1] >= 40) & (hsv[:, :, 2] >= 165))
        | ((hsv[:, :, 0] >= 100) & (hsv[:, :, 0] <= 125) & (hsv[:, :, 1] >= 105) & (hsv[:, :, 2] >= 55))
    )
    # Exclude deep ocean (S >= 210) so looking at distant ocean isn't mistaken for sky.
    sky = sky & (hsv[:, :, 1] < 210)
    return float(np.mean(sky))


class CoastalVision:
    """Stateful template-backed detector for coastal cast reticles and coastline cues."""

    def __init__(self, image_root: Path = RESOURCE / "image" / "fishing"):
        self._image_root = image_root
        self._bobber_templates: list[tuple[str, float, np.ndarray]] = []
        self._load_templates()

    def _load_gray(self, filename: str) -> np.ndarray | None:
        path = self._image_root / filename
        if not path.is_file():
            return None
        raw = cv2.imdecode(np.fromfile(str(path), dtype=np.uint8), cv2.IMREAD_GRAYSCALE)
        if raw is None or raw.ndim != 2:
            return None
        return np.ascontiguousarray(raw)

    def _load_templates(self) -> None:
        for name, filename in (
            ("miss", "cast_bobber_miss.png"),
            ("hit", "cast_bobber_hit.png"),
        ):
            base = self._load_gray(filename)
            if base is None:
                continue
            th, tw = base.shape[:2]
            for scale in _BOBBER_SCALES:
                sw = max(8, int(round(tw * scale)))
                sh = max(8, int(round(th * scale)))
                if abs(scale - 1.0) < 1e-6:
                    scaled = base
                else:
                    interp = cv2.INTER_AREA if scale < 1.0 else cv2.INTER_CUBIC
                    scaled = cv2.resize(base, (sw, sh), interpolation=interp)
                self._bobber_templates.append((name, scale, np.ascontiguousarray(scaled)))

    @property
    def reticle_ready(self) -> bool:
        return bool(self._bobber_templates)

    def detect_cast_reticle(self, bgr: np.ndarray) -> CastReticle | None:
        """Locate the held-LMB fishing cast reticle and classify `"hit"`, `"miss"`, or `"red"`."""
        h, w = bgr.shape[:2]
        hud = build_hud_mask(h, w)
        hsv = cv2.cvtColor(bgr, cv2.COLOR_BGR2HSV)

        # 1. High-pass bobber template match + elliptical ring continuity check.
        if self._bobber_templates:
            hp = whiteness_highpass(bgr)
            hp[hud > 0] = 0
            best: tuple[float, float, int, int] | None = None
            for _, scale, tpl in self._bobber_templates:
                th, tw = tpl.shape[:2]
                if hp.shape[0] < th or hp.shape[1] < tw:
                    continue
                res = cv2.matchTemplate(hp, tpl, cv2.TM_CCOEFF_NORMED)
                _, mv, _, ml = cv2.minMaxLoc(res)
                score = float(mv)
                if best is None or score > best[0]:
                    best = (score, scale, int(ml[0]) + tw // 2, int(ml[1]) + th // 2)

            if best is not None and best[0] >= _BOBBER_MATCH_THRESHOLD:
                score, scale, cx, cy = best
                ry_center = cy + int(round(8.0 * scale))
                v = hsv[:, :, 2].astype(np.float32)
                s = hsv[:, :, 1].astype(np.float32)
                ring_map = np.clip(v - 0.35 * s, 0.0, 255.0)
                best_ring: dict[str, float | int] | None = None
                rx_lo = max(36, int(round(48.0 * scale)))
                rx_hi = min(92, int(round(72.0 * scale)))
                for rx in range(rx_lo, rx_hi, 2):
                    for aspect in (0.48, 0.56, 0.64, 0.72, 0.80):
                        ry = rx * aspect
                        vals = np.zeros(72, dtype=np.float32)
                        for dr in (-2, -1, 0, 1, 2):
                            x2 = np.clip(np.round(cx + (rx + dr) * _ELLIPSE_COS).astype(int), 0, w - 1)
                            y2 = np.clip(np.round(ry_center + (ry + dr * aspect) * _ELLIPSE_SIN).astype(int), 0, h - 1)
                            vals = np.maximum(vals, ring_map[y2, x2])
                        xi = np.clip(np.round(cx + rx * 0.72 * _ELLIPSE_COS).astype(int), 0, w - 1)
                        yi = np.clip(np.round(ry_center + ry * 0.72 * _ELLIPSE_SIN).astype(int), 0, h - 1)
                        contrast = vals - ring_map[yi, xi]
                        mean_c = float(np.mean(contrast))
                        if best_ring is None or mean_c > best_ring["mean_c"]:
                            on = (contrast >= 32.0) & (vals >= 145.0)
                            cov72 = float(np.mean(on))
                            tr = int(np.sum(on != np.roll(on, 1)))
                            best_ring = {
                                "mean_c": mean_c,
                                "cov72": cov72,
                                "tr": tr,
                                "p50": float(np.percentile(contrast, 50)),
                            }

                if best_ring is not None and best_ring["cov72"] >= 0.30 and best_ring["mean_c"] >= 22.0:
                    p_v = v[max(0, cy - 12) : min(h, cy + 13), max(0, cx - 12) : min(w, cx + 13)]
                    p_s = s[max(0, cy - 12) : min(h, cy + 13), max(0, cx - 12) : min(w, cx + 13)]
                    ib = int(np.sum((p_v >= 200.0) & (p_s <= 130.0)))
                    tr = int(best_ring["tr"])
                    cov = float(best_ring["cov72"])
                    p50 = float(best_ring["p50"])
                    is_hit = (cov >= 0.82 and tr <= 10) or (tr <= 10 and ib >= 170 and p50 >= 65.0)
                    return CastReticle(
                        state="hit" if is_hit else "miss",
                        cx=cx,
                        cy=ry_center,
                        score=score,
                        coverage=cov,
                        transitions=tr,
                        inner_bright=ib,
                    )

        # 2. Hollow red invalid cast indicator on dry land (rejects solid red lanterns/props).
        red = (
            ((hsv[:, :, 0] <= 8) | (hsv[:, :, 0] >= 172))
            & (hsv[:, :, 1] >= 120)
            & (hsv[:, :, 2] >= 150)
        ).astype(np.uint8) * 255
        red[hud > 0] = 0
        dil_r = cv2.dilate(red, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (9, 9)))
        num_r, _, stats_r, _ = cv2.connectedComponentsWithStats(dil_r)
        for lbl in range(1, num_r):
            x, y, bw, bh, _ = stats_r[lbl]
            if not (42 <= bw <= 130 and 32 <= bh <= 115):
                continue
            aspect = bw / max(1, bh)
            if not (0.85 <= aspect <= 1.55):
                continue
            sub = red[y : y + bh, x : x + bw]
            px = int(cv2.countNonZero(sub))
            fill_ratio = px / float(bw * bh)
            if not (180 <= px <= 2200 and 0.08 <= fill_ratio <= 0.42):
                continue
            rcx = x + bw / 2.0
            rcy = y + bh / 2.0
            rx_e = bw * 0.40
            ry_e = bh * 0.40
            ring_hits = 0
            mid_hits = 0
            for c_th, s_th in zip(_RED_COS, _RED_SIN):
                px1 = int(round(rcx + rx_e * float(c_th)))
                py1 = int(round(rcy + ry_e * float(s_th)))
                if 0 <= px1 < w and 0 <= py1 < h and np.any(red[max(0, py1 - 2) : py1 + 3, max(0, px1 - 2) : px1 + 3] > 0):
                    ring_hits += 1
                px2 = int(round(rcx + rx_e * 0.52 * float(c_th)))
                py2 = int(round(rcy + ry_e * 0.52 * float(s_th)))
                if 0 <= px2 < w and 0 <= py2 < h and red[py2, px2] > 0:
                    mid_hits += 1
            if ring_hits >= 16 and mid_hits <= 6:
                return CastReticle(
                    state="red",
                    cx=int(round(rcx)),
                    cy=int(round(rcy)),
                    score=fill_ratio,
                    coverage=ring_hits / 36.0,
                    transitions=mid_hits,
                    inner_bright=px,
                )
        return None


def aim_and_cast_reticle(
    runtime,
    adapter,
    coastal: CoastalVision,
    fishing_vision,
    *,
    mode: str = "stationary",
    initial_target: FishShadow | None = None,
    ocean_side: str | None = None,
    fallback_hold_s: float = 0.35,
    timeout_s: float = 4.5,
    target_quality: str = "all",
    fish_detector=None,
    cancel_direction: str | None = None,
) -> AimResult:
    """Hold Left Mouse Button and closed-loop steer the cast reticle onto a fish until solid HIT.

    Shared by both fixed-spot fishing (`mode="stationary"`) and coastal patrol fishing
    (`mode="strict"`):
    - While holding LMB, the camera locks in place and mouse deltas move the 2D cast reticle.
    - Tracks live fish velocity `(vx, vy)` on the frozen camera and applies a bounded predictive
      lead (`~0.55s` flight time, capped at `55 px`) so moving fish are intercepted ahead of
      their nose rather than behind their tail.
    - When `hit` (solid glowing ring) triggers on a swimming fish while the reticle is trailing
      behind its movement vector, applies one fast lead nudge before releasing.
    - `mode="strict"`: Servos onto `initial_target` (or live deep-water fish); fast-fails if
      the reticle covers the candidate without turning solid (proving it is not a real fish)
      or hits max cast radius, then drags onto dry land (`red`) before release to cancel cleanly.
    - `mode="stationary"`: Releases immediately if already solid; otherwise servos onto any
      detected fish shadow, and if none is detected (or target wasn't locked), sweeps across
      castable water watching for solid `hit` on every frame. If no fish is in range after the
      sweep, returns off dry land (`red`) onto valid water before releasing as a safe fallback.
    """
    from fishing_vision import CENTER_TOAST_ROI, NO_STAMINA_KEYWORDS, set_left_hold
    from navigation.controller import relative_camera
    from task_control import task_time

    strict = mode == "strict"
    quality_policy = normalize_fish_target_quality(target_quality)
    adapter.release()
    adapter.check()

    target_x = initial_target.cx if initial_target is not None else None
    target_y = initial_target.cy if initial_target is not None else None
    target_is_gold = bool(initial_target.is_gold) if initial_target is not None else False
    fish_vx = 0.0
    fish_vy = 0.0
    last_fish_at = task_time.monotonic()
    # Verified from live SeizeInput telemetry: ~3.5-4.5 mouse counts per 1280x720 reticle px.
    # Start slightly conservative (3.2) and self-calibrate on observed displacement.
    gain_x = 3.2
    gain_y = 3.2
    prev_ret: CastReticle | None = None
    prev_move: tuple[int, int] | None = None
    last_water_ret: tuple[int, int] | None = None
    drop_xy: tuple[int, int] | None = None
    clamped_streak = 0
    missing_ret_streak = 0
    on_target_miss_steps = 0
    lead_nudges_done = 0
    sweep_step = 0
    sweeping = (not strict) and (target_x is None)
    hit_cast = False
    first_live_snap = fish_detector is not None
    last_frame = runtime.capture()

    set_left_hold(adapter, True, allow_background=False)
    try:
        runtime.sleep(max(0.18, min(0.25, fallback_hold_s)))
        aim_deadline = task_time.monotonic() + timeout_s

        while task_time.monotonic() < aim_deadline and not runtime.stopped:
            adapter.check()
            frame = runtime.capture()
            now_t = task_time.monotonic()
            last_frame = frame

            ret = coastal.detect_cast_reticle(frame)
            if ret is None:
                missing_ret_streak += 1
                # Only run OCR for zero-stamina toast when reticle failed to appear
                # (keeps the active aiming loop running at ~10-12 FPS instead of ~1.8 FPS).
                if missing_ret_streak == 2:
                    if runtime.find_text(NO_STAMINA_KEYWORDS, roi=CENTER_TOAST_ROI, frame=frame) is not None:
                        return AimResult("stamina", frame, None)
                max_missing = 6 if strict else 3
                if missing_ret_streak >= max_missing:
                    if strict:
                        runtime.log("按住抛竿后未识别到抛竿落点指示器，取消本次瞄准。", detail=True)
                    else:
                        runtime.log("未识别到抛竿落点指示器，直接按常规抛竿松手。", detail=True)
                    break
                runtime.sleep(0.07)
                continue
            missing_ret_streak = 0

            if ret.state in ("hit", "miss"):
                last_water_ret = (ret.cx, ret.cy)
                drop_xy = (ret.cx, ret.cy)

            # Refresh visible open-water fish shadows & estimate 2D swimming velocity on static camera.
            if not sweeping:
                if fish_detector is not None:
                    all_fishes = fish_detector(frame)
                else:
                    ocean = segment_open_ocean(frame)
                    all_fishes = detect_fish_shadows(frame, ocean_mask=ocean)
                fishes = select_fish_shadows(all_fishes, quality_policy)
                if fishes:
                    if first_live_snap:
                        # Holding LMB zooms and pans the aiming camera (~1.7x in Bazaar canal),
                        # so re-anchor onto the closest live fish to the reticle on the first aim frame.
                        first_live_snap = False
                        picked = min(
                            fishes,
                            key=lambda f: (0 if f.is_gold else 1, math.hypot(f.cx - ret.cx, f.cy - ret.cy)),
                        )
                        target_x, target_y = picked.cx, picked.cy
                        target_is_gold = picked.is_gold
                        fish_vx, fish_vy = 0.0, 0.0
                        last_fish_at = now_t
                    elif target_x is not None and target_y is not None:
                        if quality_policy == "gold_priority" and not target_is_gold and fishes[0].is_gold:
                            target_x, target_y = fishes[0].cx, fishes[0].cy
                            target_is_gold = True
                            fish_vx, fish_vy = 0.0, 0.0
                            last_fish_at = now_t
                        else:
                            nearest = min(
                                fishes,
                                key=lambda f: math.hypot(f.cx - target_x, f.cy - target_y),
                            )
                            if math.hypot(nearest.cx - target_x, nearest.cy - target_y) <= 210.0:
                                dt_f = now_t - last_fish_at
                                if 0.04 <= dt_f <= 0.60:
                                    inst_vx = (nearest.cx - target_x) / dt_f
                                    inst_vy = (nearest.cy - target_y) / dt_f
                                    if math.hypot(inst_vx, inst_vy) <= 260.0:
                                        fish_vx = 0.50 * fish_vx + 0.50 * inst_vx
                                        fish_vy = 0.50 * fish_vy + 0.50 * inst_vy
                                target_x, target_y = nearest.cx, nearest.cy
                                target_is_gold = target_is_gold or nearest.is_gold
                                last_fish_at = now_t
                            elif ret.state == "red" or not strict:
                                target_x, target_y = fishes[0].cx, fishes[0].cy
                                target_is_gold = fishes[0].is_gold
                                fish_vx, fish_vy = 0.0, 0.0
                                last_fish_at = now_t
                    else:
                        target_x, target_y = fishes[0].cx, fishes[0].cy
                        target_is_gold = fishes[0].is_gold
                        fish_vx, fish_vy = 0.0, 0.0
                        last_fish_at = now_t
                elif (
                    quality_policy == "gold_only"
                    and target_x is not None
                    and target_y is not None
                    and all_fishes
                ):
                    # Keep tight continuity tracking (<= 75 px) on an already-confirmed gold fish
                    # if its golden rim momentarily flickers out for a single frame, without jumping
                    # to unrelated ordinary fish elsewhere in the ocean.
                    nearest_any = min(
                        all_fishes,
                        key=lambda f: math.hypot(f.cx - target_x, f.cy - target_y),
                    )
                    if math.hypot(nearest_any.cx - target_x, nearest_any.cy - target_y) <= 75.0:
                        dt_f = now_t - last_fish_at
                        if 0.04 <= dt_f <= 0.60:
                            inst_vx = (nearest_any.cx - target_x) / dt_f
                            inst_vy = (nearest_any.cy - target_y) / dt_f
                            if math.hypot(inst_vx, inst_vy) <= 260.0:
                                fish_vx = 0.50 * fish_vx + 0.50 * inst_vx
                                fish_vy = 0.50 * fish_vy + 0.50 * inst_vy
                        target_x, target_y = nearest_any.cx, nearest_any.cy
                        last_fish_at = now_t
                elif (not strict) and target_x is None:
                    sweeping = True

            fish_speed = math.hypot(fish_vx, fish_vy)
            lead_x = 0.0
            lead_y = 0.0
            if fish_speed >= 22.0 and target_x is not None and target_y is not None:
                # Predict ~0.55s bobber flight time ahead, capped at 55 px so we stay within lock range.
                lead_dist = min(55.0, fish_speed * 0.55)
                lead_x = (fish_vx / fish_speed) * lead_dist
                lead_y = (fish_vy / fish_speed) * lead_dist

            # Instant lock-on: solid glowing ring confirmed!
            # In strict gold_only mode, ignore incidental solid hits while crossing over an
            # unrelated ordinary fish far from our locked gold target.
            hit_allowed = True
            if (
                strict
                and quality_policy == "gold_only"
                and target_x is not None
                and target_y is not None
                and math.hypot(ret.cx - target_x, ret.cy - target_y) > 95.0
            ):
                hit_allowed = False

            # If the fish is actively swimming and we only clipped its tail (reticle trails behind
            # its velocity vector), apply ONE quick lead nudge ahead of its nose before releasing.
            if ret.state == "hit" and hit_allowed:
                should_lead_nudge = False
                if (
                    lead_nudges_done == 0
                    and fish_speed >= 28.0
                    and target_x is not None
                    and target_y is not None
                ):
                    rel_x = ret.cx - target_x
                    rel_y = ret.cy - target_y
                    along_v = (rel_x * fish_vx + rel_y * fish_vy) / fish_speed
                    if along_v < 8.0:
                        should_lead_nudge = True

                if should_lead_nudge and target_x is not None and target_y is not None:
                    lead_nudges_done += 1
                    aim_tx = target_x + lead_x
                    aim_ty = target_y + lead_y
                    ndx = int(max(-260, min(260, round((aim_tx - ret.cx) * gain_x * 0.85))))
                    ndy = int(max(-200, min(200, round((aim_ty - ret.cy) * gain_y * 0.85))))
                    if abs(ndx) >= 16 or abs(ndy) >= 16:
                        prev_ret = ret
                        prev_move = (ndx, ndy)
                        relative_camera(runtime.controller, ndx, ndy)
                        runtime.sleep(0.065)
                        # Verify nudge stayed valid (or release immediately on next frame).
                        post = runtime.capture()
                        last_frame = post
                        post_ret = coastal.detect_cast_reticle(post)
                        if post_ret is not None and post_ret.state == "hit":
                            drop_xy = (post_ret.cx, post_ret.cy)
                            hit_cast = True
                            runtime.log(
                                f"抛竿落点已带提前量实线命中游动鱼影（v={fish_speed:.0f}px/s），立即松手抛竿。",
                                detail=True,
                            )
                            break
                        # If the lead nudge stepped slightly ahead of the solid ring, keep tracking 1 more tick.
                        continue

                hit_cast = True
                drop_xy = (ret.cx, ret.cy)
                runtime.log(
                    f"抛竿落点实线命中鱼影（cov={ret.coverage:.2f}, tr={ret.transitions}），立即松手抛竿。",
                    detail=True,
                )
                break

            # Self-calibrate mouse-delta -> screen-pixel gain and detect max cast-radius clamping.
            if prev_ret is not None and prev_move is not None:
                sent_dx, sent_dy = prev_move
                drx = ret.cx - prev_ret.cx
                dry = ret.cy - prev_ret.cy
                if abs(sent_dx) >= 40 and abs(drx) >= 6:
                    obs_gx = float(sent_dx) / float(drx)
                    if 0.35 <= obs_gx <= 12.0:
                        gain_x = 0.55 * gain_x + 0.45 * obs_gx
                if abs(sent_dy) >= 40 and abs(dry) >= 6:
                    obs_gy = float(sent_dy) / float(dry)
                    if 0.35 <= obs_gy <= 12.0:
                        gain_y = 0.55 * gain_y + 0.45 * obs_gy

                if math.hypot(sent_dx, sent_dy) >= 90.0 and math.hypot(drx, dry) < 6.0:
                    clamped_streak += 1
                else:
                    clamped_streak = 0

                if strict and clamped_streak >= 3:
                    runtime.log("抛竿落点已达最大抛竿半径仍未命中目标鱼影，放弃该目标继续巡逻。", detail=True)
                    break
                if (not strict) and (not sweeping) and clamped_streak >= 3:
                    sweeping = True
                    target_x = None
                    target_y = None
                    clamped_streak = 0

            if sweeping:
                if sweep_step >= len(_STATIONARY_SWEEP_DELTAS):
                    break
                if ret.state == "red" and last_water_ret is not None:
                    ex = last_water_ret[0] - ret.cx
                    ey = last_water_ret[1] - ret.cy
                    dx = int(max(-520, min(520, round(ex * gain_x * 0.95))))
                    dy = int(max(-260, min(260, round(ey * gain_y * 0.95))))
                    sweep_step += 1
                else:
                    base_dx, base_dy = _STATIONARY_SWEEP_DELTAS[sweep_step]
                    sweep_step += 1
                    scale = max(0.5, min(1.8, gain_x / 3.5))
                    dx = int(max(-520, min(520, round(base_dx * scale))))
                    dy = int(max(-260, min(260, round(base_dy * scale))))
            else:
                assert target_x is not None and target_y is not None
                aim_x = target_x + lead_x
                aim_y = target_y + lead_y
                ex = aim_x - ret.cx
                ey = aim_y - ret.cy
                dist = math.hypot(target_x - ret.cx, target_y - ret.cy)

                if dist <= 34.0 and ret.state == "miss":
                    # Reticle covers the candidate yet stayed dashed (not solid).
                    # Probe two small offsets for a swimming fish; if still dashed, it's not a real fish.
                    on_target_miss_steps += 1
                    if on_target_miss_steps >= 3:
                        if strict:
                            runtime.log(
                                "抛竿落点已移至目标处但虚线未变实线，判定并非真鱼影，取消抛竿继续巡逻。",
                                detail=True,
                            )
                            break
                        sweeping = True
                        target_x = None
                        target_y = None
                        on_target_miss_steps = 0
                        continue
                    off_x, off_y = _MICRO_SWEEP_OFFSETS[(on_target_miss_steps - 1) % len(_MICRO_SWEEP_OFFSETS)]
                    dx = int(max(-280, min(280, round(off_x * gain_x))))
                    dy = int(max(-220, min(220, round(off_y * gain_y))))
                else:
                    scale_boost = 1.05 if ret.state == "red" else 0.88
                    dx = int(max(-550, min(550, round(ex * gain_x * scale_boost))))
                    # Note: relative_camera caps |dy| <= 300; stay safely within +-260.
                    dy = int(max(-260, min(260, round(ey * gain_y * scale_boost))))
                    if dx == 0 and abs(ex) >= 5.0:
                        dx = 24 if ex > 0 else -24
                    if dy == 0 and abs(ey) >= 5.0:
                        dy = 24 if ey > 0 else -24

            prev_ret = ret
            prev_move = (dx, dy)
            relative_camera(runtime.controller, dx, dy)
            runtime.sleep(0.065)

        if runtime.stopped:
            return AimResult("stopped", last_frame, drop_xy)

        if not hit_cast:
            if strict:
                # Drag reticle onto dry land (`red`) before release so unreachable casts cancel cleanly.
                if cancel_direction == "down":
                    cancel_dx, cancel_dy = 0, 240
                else:
                    land_dir = 1 if ocean_side == "left" else -1
                    cancel_dx, cancel_dy = land_dir * 520, 0
                for _ in range(4):
                    if runtime.stopped:
                        return AimResult("stopped", last_frame, drop_xy)
                    relative_camera(runtime.controller, cancel_dx, cancel_dy)
                    runtime.sleep(0.07)
                    chk = runtime.capture()
                    last_frame = chk
                    r_chk = coastal.detect_cast_reticle(chk)
                    if r_chk is not None and r_chk.state == "red":
                        break
            else:
                # Stationary fallback: if sweep ended on dry land (`red`), nudge back onto water before release.
                chk = runtime.capture()
                last_frame = chk
                r_chk = coastal.detect_cast_reticle(chk)
                if r_chk is not None and r_chk.state == "hit":
                    hit_cast = True
                    drop_xy = (r_chk.cx, r_chk.cy)
                elif r_chk is not None and r_chk.state == "red" and last_water_ret is not None:
                    for _ in range(4):
                        if runtime.stopped:
                            return AimResult("stopped", last_frame, drop_xy)
                        ex = last_water_ret[0] - r_chk.cx
                        ey = last_water_ret[1] - r_chk.cy
                        dx = int(max(-520, min(520, round(ex * gain_x))))
                        dy = int(max(-260, min(260, round(ey * gain_y))))
                        relative_camera(runtime.controller, dx, dy)
                        runtime.sleep(0.07)
                        chk = runtime.capture()
                        last_frame = chk
                        r_chk = coastal.detect_cast_reticle(chk)
                        if r_chk is None or r_chk.state in ("hit", "miss"):
                            if r_chk is not None:
                                drop_xy = (r_chk.cx, r_chk.cy)
                                if r_chk.state == "hit":
                                    hit_cast = True
                            break
    finally:
        set_left_hold(adapter, False, allow_background=False)

    if runtime.stopped:
        return AimResult("stopped", last_frame, drop_xy)

    if not hit_cast and strict:
        # If abort happened on a wide coral flat (no dry land), retract immediately if line cast.
        runtime.sleep(0.45)
        chk = runtime.capture()
        if fishing_vision.tool_tab_ready and not fishing_vision.is_tool_visible(chk):
            adapter.click_mouse(0, seconds=0.08)
            runtime.sleep(0.75)
            chk = runtime.capture()
        return AimResult("cancelled", chk, drop_xy)

    return AimResult("hit_cast" if hit_cast else "fallback_cast", last_frame, drop_xy)

