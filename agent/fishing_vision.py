"""Shared OpenCV fishing vision helpers for 《星布谷地》(Petit Planet).

Kept in a registration-free module so both `action/fishing.py` and
`daily/exploration.py` can share it without re-importing `@agent_action`.
"""
from __future__ import annotations

from dataclasses import dataclass
import math
from pathlib import Path

import cv2
import numpy as np

from daily.runtime import RESOURCE


# Normalized 1280x720 ROIs (scaled 2/3 from 1920x1080 verified coordinates).
BITE_SEARCH_ROI = (80, 40, 1120, 620)
TOOL_TAB_ROI = (1175, 570, 90, 60)
RED_LINE_ROI = (267, 200, 920, 233)
# Covers the low-stamina orange-red digit left of the `Z` portable meal gauge (launch & beta 16:9 HUD).
STAMINA_DIGIT_ROI = (1010, 548, 62, 68)

BITE_SCALES = (0.72, 0.80, 0.88, 0.96, 1.00, 1.08, 1.18, 1.30)
BITE_CC_THRESHOLD = 0.78
BITE_SQ_THRESHOLD = 0.70

TOOL_TAB_CC_THRESHOLD = 0.75
TOOL_TAB_SQ_THRESHOLD = 0.75


@dataclass(frozen=True)
class BiteHit:
    scale: float
    cc_score: float
    sq_score: float
    box: tuple[int, int, int, int]


class FishingVision:
    """Fast local OpenCV detectors for 《星布谷地》 fishing cues (1280x720)."""

    def __init__(self, image_root: Path = RESOURCE / "image" / "fishing"):
        self._image_root = image_root
        self._bite_templates: list[tuple[float, np.ndarray]] = []
        self._tool_tab: np.ndarray | None = None
        self._load_templates()

    def _load_bgr(self, filename: str) -> np.ndarray | None:
        path = self._image_root / filename
        if not path.is_file():
            return None
        raw = cv2.imdecode(np.fromfile(str(path), dtype=np.uint8), cv2.IMREAD_UNCHANGED)
        if raw is None or raw.ndim != 3:
            return None
        return np.ascontiguousarray(raw[:, :, :3])

    def _load_templates(self) -> None:
        bite = self._load_bgr("bite_icon.png")
        if bite is not None:
            bh, bw = bite.shape[:2]
            for scale in BITE_SCALES:
                sw = max(8, int(round(bw * scale)))
                sh = max(8, int(round(bh * scale)))
                interp = cv2.INTER_AREA if scale < 1.0 else cv2.INTER_CUBIC
                scaled = bite if abs(scale - 1.0) < 1e-6 else cv2.resize(bite, (sw, sh), interpolation=interp)
                self._bite_templates.append((scale, np.ascontiguousarray(scaled)))
        self._tool_tab = self._load_bgr("tool_tab.png")

    @property
    def bite_ready(self) -> bool:
        return bool(self._bite_templates)

    @property
    def tool_tab_ready(self) -> bool:
        return self._tool_tab is not None

    def detect_bite(self, frame: np.ndarray) -> BiteHit | None:
        """Multi-scale shape + color match for the golden hook bite icon."""
        if not self._bite_templates:
            return None
        rx, ry, rw, rh = BITE_SEARCH_ROI
        crop = frame[ry : ry + rh, rx : rx + rw]
        best: BiteHit | None = None

        for scale, tpl in self._bite_templates:
            th, tw = tpl.shape[:2]
            if crop.shape[0] < th or crop.shape[1] < tw:
                continue
            cc_map = cv2.matchTemplate(crop, tpl, cv2.TM_CCOEFF_NORMED)
            _, max_val, _, max_loc = cv2.minMaxLoc(cc_map)
            cc_score = float(max_val)
            if cc_score < BITE_CC_THRESHOLD:
                continue
            lx, ly = int(max_loc[0]), int(max_loc[1])
            patch = crop[ly : ly + th, lx : lx + tw]
            sq_val = float(cv2.matchTemplate(patch, tpl, cv2.TM_SQDIFF_NORMED)[0, 0])
            sq_score = 1.0 - sq_val
            if sq_score < BITE_SQ_THRESHOLD:
                continue
            if best is None or cc_score > best.cc_score:
                best = BiteHit(
                    scale=scale,
                    cc_score=cc_score,
                    sq_score=sq_score,
                    box=(rx + lx, ry + ly, tw, th),
                )
        return best

    def tool_tab_scores(self, frame: np.ndarray) -> tuple[float, float]:
        if self._tool_tab is None:
            return (0.0, 0.0)
        rx, ry, rw, rh = TOOL_TAB_ROI
        crop = frame[ry : ry + rh, rx : rx + rw]
        th, tw = self._tool_tab.shape[:2]
        if crop.shape[0] < th or crop.shape[1] < tw:
            return (0.0, 0.0)
        cc_map = cv2.matchTemplate(crop, self._tool_tab, cv2.TM_CCOEFF_NORMED)
        _, max_val, _, max_loc = cv2.minMaxLoc(cc_map)
        cc_score = float(max_val)
        lx, ly = int(max_loc[0]), int(max_loc[1])
        patch = crop[ly : ly + th, lx : lx + tw]
        sq_score = 1.0 - float(cv2.matchTemplate(patch, self._tool_tab, cv2.TM_SQDIFF_NORMED)[0, 0])
        return (cc_score, sq_score)

    def is_tool_visible(self, frame: np.ndarray, runtime=None, *, allow_ocr: bool = False) -> bool:
        """Return True when the bottom-right `Tab` tool indicator is visible (idle / not fishing)."""
        if self._tool_tab is not None:
            cc_score, sq_score = self.tool_tab_scores(frame)
            if cc_score >= TOOL_TAB_CC_THRESHOLD and sq_score >= TOOL_TAB_SQ_THRESHOLD:
                return True
        if allow_ocr and runtime is not None:
            hits = runtime.ocr(roi=TOOL_TAB_ROI, frame=frame)
            for hit in hits:
                if "tab" in hit.text.lower():
                    return True
        return False

    @staticmethod
    def has_red_line(frame: np.ndarray) -> bool:
        """Detect the taut thin red fishing line (anti-snap signal).

        Ported & scaled 2/3 from `mywen35-beep/XXB` (`FishingVision.HasRedLine`, GPL-3.0).
        """
        rx, ry, rw, rh = RED_LINE_ROI
        roi = frame[ry : ry + rh, rx : rx + rw]
        hsv = cv2.cvtColor(roi, cv2.COLOR_BGR2HSV)

        mask_high = cv2.inRange(hsv, np.array([150, 60, 100], dtype=np.uint8), np.array([179, 255, 255], dtype=np.uint8))
        mask_low = cv2.inRange(hsv, np.array([0, 190, 150], dtype=np.uint8), np.array([8, 255, 255], dtype=np.uint8))
        red_mask = cv2.bitwise_or(mask_high, mask_low)

        if int(cv2.countNonZero(red_mask)) < 90:
            return False

        dilated = cv2.dilate(red_mask, np.ones((3, 3), dtype=np.uint8), iterations=1)
        lines = cv2.HoughLinesP(
            dilated,
            rho=1,
            theta=math.pi / 180.0,
            threshold=30,
            minLineLength=130,
            maxLineGap=18,
        )
        if lines is None or len(lines) == 0:
            return False

        best_seg: tuple[int, int, int, int] | None = None
        best_len = 0.0
        for item in lines:
            x1, y1, x2, y2 = (int(v) for v in item[0])
            length = math.hypot(x2 - x1, y2 - y1)
            if length > best_len:
                best_len = length
                best_seg = (x1, y1, x2, y2)

        if best_seg is None or best_len < 130.0:
            return False

        x1, y1, x2, y2 = best_seg
        ux = (x2 - x1) / best_len
        uy = (y2 - y1) / best_len
        nx, ny = -uy, ux

        sample_count = 40
        thicknesses: list[int] = []
        hit_samples = 0
        for i in range(sample_count):
            t = (i + 0.5) / sample_count
            cx = x1 + (x2 - x1) * t
            cy = y1 + (y2 - y1) * t
            center_x, center_y = int(round(cx)), int(round(cy))
            if not (0 <= center_x < rw and 0 <= center_y < rh):
                continue
            found_center = False
            for d in (0, -1, 1, -2, 2):
                px = int(round(cx + nx * d))
                py = int(round(cy + ny * d))
                if 0 <= px < rw and 0 <= py < rh and red_mask[py, px] > 0:
                    found_center = True
                    break
            if not found_center:
                continue
            hit_samples += 1
            width = 1
            for step in range(1, 11):
                px = int(round(cx + nx * step))
                py = int(round(cy + ny * step))
                if 0 <= px < rw and 0 <= py < rh and red_mask[py, px] > 0:
                    width += 1
                else:
                    break
            for step in range(1, 11):
                px = int(round(cx - nx * step))
                py = int(round(cy - ny * step))
                if 0 <= px < rw and 0 <= py < rh and red_mask[py, px] > 0:
                    width += 1
                else:
                    break
            thicknesses.append(width)

        if hit_samples < 26 or not thicknesses:
            return False
        median_thickness = float(np.median(thicknesses))
        if median_thickness > 6.5:
            return False

        ys, xs = np.nonzero(red_mask)
        if xs.size == 0:
            return False
        dx = xs.astype(np.float32) - float(x1)
        dy = ys.astype(np.float32) - float(y1)
        proj = dx * ux + dy * uy
        perp = np.abs(dx * nx + dy * ny)
        near = (perp <= 6.0) & (proj >= 0.0) & (proj <= best_len)
        near_proj = proj[near]
        if near_proj.size < 25:
            return False

        bins = 9
        bin_idx = np.clip((near_proj / best_len * bins).astype(np.int32), 0, bins - 1)
        counts = np.bincount(bin_idx, minlength=bins)
        active_bins = int(np.sum(counts >= 5))
        return active_bins >= 4

    @staticmethod
    def is_stamina_zero(frame: np.ndarray | None) -> bool:
        """Detect the orange-red `0` stamina digit next to the bottom-right `Z` meal gauge.

        Uses pure color + connected-component topology + 4-quadrant symmetry (<0.2ms, zero
        template assets):
        - Rejects normal white/cream stamina numbers (>=10).
        - Rejects open red digits (`1, 2, 3, 4, 5, 7`: 0 enclosed holes) and `8` (2 holes).
        - Rejects `6` and `9` via centered-hole & 4-quadrant stroke balance checks.
        - Rejects multi-digit red numbers (`10`, `20`) via single-glyph width/count bounds.
        """
        if frame is None or frame.ndim != 3 or frame.shape[0] < 720 or frame.shape[1] < 1280:
            return False
        rx, ry, rw, rh = STAMINA_DIGIT_ROI
        crop = frame[ry : ry + rh, rx : rx + rw]
        b = crop[:, :, 0].astype(np.int16)
        g = crop[:, :, 1].astype(np.int16)
        r = crop[:, :, 2].astype(np.int16)
        red = (r >= 145) & (r >= g + 32) & (r >= b + 42) & (g <= 145)
        red_total = int(np.count_nonzero(red))
        if red_total < 35 or red_total > 360:
            return False

        # Label 8-connected red foreground components in pure NumPy/OpenCV-agnostic BFS.
        h_roi, w_roi = red.shape
        visited = np.zeros_like(red, dtype=bool)
        glyphs: list[tuple[int, int, int, int, np.ndarray]] = []
        for sy in range(h_roi):
            for sx in range(w_roi):
                if not red[sy, sx] or visited[sy, sx]:
                    continue
                stack = [(sy, sx)]
                visited[sy, sx] = True
                pts: list[tuple[int, int]] = []
                while stack:
                    cy, cx = stack.pop()
                    pts.append((cy, cx))
                    for ny in range(max(0, cy - 1), min(h_roi, cy + 2)):
                        for nx in range(max(0, cx - 1), min(w_roi, cx + 2)):
                            if red[ny, nx] and not visited[ny, nx]:
                                visited[ny, nx] = True
                                stack.append((ny, nx))
                if len(pts) < 18:
                    continue
                ys_p = [p[0] for p in pts]
                xs_p = [p[1] for p in pts]
                y0, y1 = min(ys_p), max(ys_p) + 1
                x0, x1 = min(xs_p), max(xs_p) + 1
                gw, gh = x1 - x0, y1 - y0
                if gh < 11:
                    continue
                if gw > 20 or gh > 28 or gw < 7:
                    # Rejects multi-digit numbers (`10` has a narrow `1` with gw<7 beside `0`, or merged >20px).
                    return False
                box_mask = np.zeros((gh, gw), dtype=bool)
                for py, px in pts:
                    box_mask[py - y0, px - x0] = True
                glyphs.append((x0, y0, gw, gh, box_mask))

        if len(glyphs) != 1:
            return False

        _, _, gw, gh, glyph = glyphs[0]
        if not (0.50 <= gw / float(gh) <= 0.90):
            return False

        # Flood-fill 4-connected background on 1px-padded glyph to find enclosed interior holes.
        padded = np.zeros((gh + 2, gw + 2), dtype=bool)
        padded[1 : gh + 1, 1 : gw + 1] = glyph
        bg = ~padded
        bg_vis = np.zeros_like(bg, dtype=bool)
        holes: list[list[tuple[int, int]]] = []
        ph, pw = bg.shape
        for sy in range(ph):
            for sx in range(pw):
                if not bg[sy, sx] or bg_vis[sy, sx]:
                    continue
                touches_border = False
                stack = [(sy, sx)]
                bg_vis[sy, sx] = True
                comp: list[tuple[int, int]] = []
                while stack:
                    cy, cx = stack.pop()
                    if cy == 0 or cy == ph - 1 or cx == 0 or cx == pw - 1:
                        touches_border = True
                    comp.append((cy - 1, cx - 1))
                    for ny, nx in ((cy - 1, cx), (cy + 1, cx), (cy, cx - 1), (cy, cx + 1)):
                        if 0 <= ny < ph and 0 <= nx < pw and bg[ny, nx] and not bg_vis[ny, nx]:
                            bg_vis[ny, nx] = True
                            stack.append((ny, nx))
                if not touches_border and len(comp) >= 6:
                    holes.append(comp)

        if len(holes) != 1:
            return False

        hole = holes[0]
        hcy = sum(p[0] for p in hole) / float(len(hole))
        hcx = sum(p[1] for p in hole) / float(len(hole))
        if not (0.34 <= hcx / float(gw) <= 0.66 and 0.34 <= hcy / float(gh) <= 0.66):
            return False

        # 4-quadrant stroke symmetry check (separates symmetric `0` from `6` / `9`).
        mid_y, mid_x = gh // 2, gw // 2
        q_counts = (
            int(np.count_nonzero(glyph[:mid_y, :mid_x])),
            int(np.count_nonzero(glyph[:mid_y, gw - mid_x :])),
            int(np.count_nonzero(glyph[gh - mid_y :, :mid_x])),
            int(np.count_nonzero(glyph[gh - mid_y :, gw - mid_x :])),
        )
        if min(q_counts) < 4:
            return False
        return (min(q_counts) / float(max(q_counts))) >= 0.45


def set_left_hold(adapter, held: bool) -> None:
    """Idempotently hold or release Left Mouse without cursor warping."""
    if held:
        if 0 not in adapter.buttons:
            adapter.mouse_down(0)
    else:
        if 0 in adapter.buttons:
            adapter.release_mouse(0)
