"""Vision helpers, calibrated ROIs, and state datatypes for the Alai Stage rhythm loop."""
from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING

import cv2
import numpy as np

from maapetit.paths import app_root

if TYPE_CHECKING:
    from maapetit.agent.img_types import Frame

RESOURCE = app_root() / "resource"

# Calibrated 1280x720 ROIs and points for Alai Stage rhythm challenge.
BAZAAR_HUD_ROI = (760, 0, 520, 95)
BAZAAR_HUD_KEYWORDS = ("离开", "背包", "活动中心", "街市导览", "星湾")

QUEUE_BADGE_ROI = (75, 10, 230, 60)
QUEUE_BADGE_KEYWORD = "匹配中"
QUEUE_PANEL_HEADER_ROI = (40, 70, 410, 60)
QUEUE_PANEL_HEADER_KEYWORD = "节奏挑战"
QUEUE_EARLY_START_ROI = (230, 520, 230, 130)
QUEUE_EARLY_START_KEYWORD = "提前开始"
QUEUE_EARLY_START_FALLBACK_PT = (346, 597)

STAGE_BUSY_TOAST_ROI = (450, 145, 380, 90)
STAGE_BUSY_KEYWORDS = ("舞台活动中", "请稍候再报名", "请稍后再报名")

CENTER_MODAL_ROI = (360, 175, 560, 330)
MODAL_YES_ROI = (630, 410, 260, 90)
MODAL_YES_KEYWORD = "是的"
MODAL_YES_FALLBACK_PT = (748, 452)

JOIN_CONFIRM_ROI = (510, 410, 260, 85)
JOIN_CONFIRM_KEYWORD = "确认"
JOIN_CONFIRM_FALLBACK_PT = (640, 452)
JOIN_EXISTING_KEYWORDS = ("当前已有人发起", "是否加入挑战")

OTHER_EARLY_START_ROI = (850, 120, 340, 145)
OTHER_EARLY_START_KEYWORDS = ("是否提前开始", "提前开始")
OTHER_EARLY_START_ACCEPT_ROI = (1185, 170, 85, 80)
OTHER_EARLY_START_ACCEPT_PT = (1226, 209)
OTHER_EARLY_START_YELLOW_MIN = 180

INTERACT_LIST_ROI = (820, 330, 280, 230)
INTERACT_F_ROI = (825, 330, 55, 220)
INTERACT_SIGNUP_KEYWORD = "报名"
INTERACT_F_MATCH_THRESHOLD = 0.72

DIALOGUE_BUBBLE_ROI = (320, 470, 640, 230)
DIALOGUE_SIGN_KEYWORDS = ("阿莱代班站牌", "代理报名牌", "节奏挑战舞蹈大赛")
DIALOGUE_CHOICE_ROI = (840, 280, 220, 210)
DIALOGUE_JOIN_KEYWORD = "报名参赛"

SONG_MENU_TITLE_ROI = (0, 0, 260, 80)
SONG_MENU_TITLE_KEYWORD = "选择街舞音乐"
FIRST_SONG_PT = (315, 166)
DIFFICULTY_ROI = (580, 615, 440, 100)
SIMPLE_DIFFICULTY_KEYWORD = "简单节奏"
SIMPLE_DIFFICULTY_FALLBACK_PT = (650, 668)
CONFIRM_SIGNUP_ROI = (1000, 610, 240, 105)
CONFIRM_SIGNUP_KEYWORD = "确认报名"
CONFIRM_SIGNUP_FALLBACK_PT = (1120, 664)

STAGE_INTRO_ROI = (420, 95, 440, 170)
STAGE_INTRO_KEYWORDS = ("本场曲目", "试试按键做出动作")

SETTLEMENT_ROI = (280, 200, 720, 350)
SETTLEMENT_KEYWORDS = ("单人总成绩", "舞台总成绩", "本场奖励")
SAFE_CONTINUE_PT = (640, 660)

SIGN_SEARCH_ROI = (20, 30, 1240, 360)
SIGN_TARGET_X = 540
SIGN_SCALES = (0.60, 0.78, 0.98, 1.22, 1.52)
SIGN_COARSE_THRESHOLD = 0.34
SIGN_REFINE_PAD_PX = 12
SIGN_HINT_HALF_W = 180
SIGN_HINT_HALF_H = 100
SIGN_MATCH_THRESHOLD = 0.54
SIGN_MIN_PATCH_STD = 22.0
MOTION_CHECK_ROI = (260, 160, 760, 320)


@dataclass(frozen=True)
class SignHit:
    x: int
    y: int
    score: float
    scale: float


@dataclass(frozen=True)
class RhythmStageResult:
    succeeded: bool
    rounds: int
    stop_reason: str


def parse_max_rounds(raw: object) -> int:
    """Normalize `max_rounds` config values (`0` / `'unlimited'` -> `0`)."""
    if raw is None or isinstance(raw, bool):
        return 0
    if isinstance(raw, int):
        return max(0, raw)
    if isinstance(raw, float):
        return max(0, int(raw))
    text = str(raw).strip().lower()
    if not text or text in ("unlimited", "none", "inf"):
        return 0
    try:
        return max(0, int(text))
    except ValueError:
        return 0


def _load_bgr_image(path: Path) -> Frame | None:
    if not path.is_file():
        return None
    raw = cv2.imdecode(np.fromfile(str(path), dtype=np.uint8), cv2.IMREAD_COLOR)
    if raw is None or raw.ndim != 3:
        return None
    return np.ascontiguousarray(raw)


def _scale_y_roi(
    roi: tuple[int, int, int, int],
    scale: float,
    *,
    anchor_y: int,
    pad_y: int = 0,
) -> tuple[int, int, int, int]:
    """Scale a 1280x720 ROI vertically around `anchor_y` (pure Python for 16:10 support)."""
    s = max(0.5, min(1.5, float(scale)))
    if abs(s - 1.0) < 1e-6 and pad_y == 0:
        return roi
    x, y, w, h = roi
    pad = max(0, int(pad_y))
    y0 = max(0, min(719, round(anchor_y + (y - anchor_y) * s) - pad))
    y1 = max(y0 + 1, min(720, round(anchor_y + (y + h - anchor_y) * s) + pad))
    return (x, y0, w, y1 - y0)


def _elliptical_mask(h: int, w: int) -> Frame:
    yy, xx = np.ogrid[:h, :w]
    cy, cx = (h - 1) / 2.0, (w - 1) / 2.0
    rx, ry = max(1.0, w / 2.0 - 1.0), max(1.0, h / 2.0 - 1.0)
    mask = ((((xx - cx) / rx) ** 2 + ((yy - cy) / ry) ** 2) <= 1.0).astype(np.uint8) * 255
    return np.ascontiguousarray(cv2.merge([mask, mask, mask]))


class RhythmStageVision:
    """OpenCV landmark and UI helpers for navigating to and queueing at 阿莱代班站牌."""

    def __init__(
        self,
        sign_template_path: Path = RESOURCE / "image" / "rhythm" / "sign_bunny_head.png",
        interact_f_path: Path = RESOURCE / "image" / "exploration" / "interact_f.png",
        sign_front_template_path: Path = RESOURCE / "image" / "rhythm" / "sign_bunny_front.png",
        *,
        vertical_scale_fn: Callable[[], float] | None = None,
    ):
        self._sign_tpl = _load_bgr_image(sign_template_path)
        self._sign_front_tpl = _load_bgr_image(sign_front_template_path)
        self._interact_f_tpl = _load_bgr_image(interact_f_path)
        self._vertical_scale = vertical_scale_fn or (lambda: 1.0)
        self._interact_f_cache: tuple[float, Frame] | None = None
        self._scaled_signs: list[tuple[float, Frame, Frame, Frame]] = []
        for base_tpl in (self._sign_front_tpl, self._sign_tpl):
            if base_tpl is None:
                continue
            th, tw = base_tpl.shape[:2]
            for scale in SIGN_SCALES:
                if abs(scale - 1.0) < 1e-6:
                    full_tpl = base_tpl
                    sh, sw = th, tw
                else:
                    sw = max(8, round(tw * scale))
                    sh = max(8, round(th * scale))
                    interp = cv2.INTER_AREA if scale < 1.0 else cv2.INTER_LINEAR
                    full_tpl = cv2.resize(base_tpl, (sw, sh), interpolation=interp)
                full_mask = _elliptical_mask(sh, sw)
                coarse_tpl = cv2.resize(
                    full_tpl,
                    (max(6, sw // 2), max(6, sh // 2)),
                    interpolation=cv2.INTER_AREA,
                )
                self._scaled_signs.append((scale, coarse_tpl, full_tpl, full_mask))

    @property
    def ready(self) -> bool:
        return self._sign_tpl is not None or self._sign_front_tpl is not None

    def _detect_in_roi(
        self,
        crop: Frame,
        ox: int,
        oy: int,
        *,
        hint_scale: float | None = None,
    ) -> SignHit | None:
        ch, cw = crop.shape[:2]
        if ch < 16 or cw < 16:
            return None
        half = cv2.resize(crop, (max(4, cw // 2), max(4, ch // 2)), interpolation=cv2.INTER_AREA)

        candidates: list[tuple[float, int, int, float, Frame, Frame]] = []
        for scale, coarse_tpl, full_tpl, full_mask in self._scaled_signs:
            if hint_scale is not None and abs(scale - hint_scale) > 0.30:
                continue
            cth, ctw = coarse_tpl.shape[:2]
            if half.shape[0] < cth or half.shape[1] < ctw:
                continue
            res = cv2.matchTemplate(half, coarse_tpl, cv2.TM_CCOEFF_NORMED)
            _, max_val, _, max_loc = cv2.minMaxLoc(res)
            coarse_score = float(max_val)
            if np.isfinite(coarse_score) and coarse_score >= SIGN_COARSE_THRESHOLD:
                candidates.append(
                    (coarse_score, int(max_loc[0]) * 2, int(max_loc[1]) * 2, scale, full_tpl, full_mask)
                )

        if not candidates:
            return None
        candidates.sort(key=lambda item: item[0], reverse=True)

        best: SignHit | None = None
        for _, lx, ly, scale, full_tpl, full_mask in candidates[:3]:
            fh, fw = full_tpl.shape[:2]
            x0 = max(0, lx - SIGN_REFINE_PAD_PX)
            y0 = max(0, ly - SIGN_REFINE_PAD_PX)
            x1 = min(cw, lx + fw + SIGN_REFINE_PAD_PX)
            y1 = min(ch, ly + fh + SIGN_REFINE_PAD_PX)
            sub = crop[y0:y1, x0:x1]
            if sub.shape[0] < fh or sub.shape[1] < fw:
                continue
            res = cv2.matchTemplate(sub, full_tpl, cv2.TM_CCOEFF_NORMED, mask=full_mask)
            res = np.where(np.isfinite(res) & (res <= 1.01), res, 0.0)
            _, max_val, _, max_loc = cv2.minMaxLoc(res)
            score = float(max_val)
            if score < SIGN_MATCH_THRESHOLD:
                continue
            mx, my = int(max_loc[0]), int(max_loc[1])
            patch = sub[my : my + fh, mx : mx + fw]
            if float(np.std(patch)) < SIGN_MIN_PATCH_STD:
                continue
            if best is None or score > best.score:
                best = SignHit(
                    x=ox + x0 + mx + fw // 2,
                    y=oy + y0 + my + fh // 2,
                    score=score,
                    scale=scale,
                )
        return best

    def detect_bunny_sign(self, frame: Frame, *, hint: SignHit | None = None) -> SignHit | None:
        """Locate the registration stand's winking bunny head using fast coarse-to-fine matching."""
        if not self._scaled_signs or frame is None:
            return None
        if frame.ndim != 3:
            return None
        rx, ry, rw, rh = SIGN_SEARCH_ROI
        if frame.shape[0] < ry + rh or frame.shape[1] < rx + rw:
            return None

        if hint is not None:
            hx0 = max(rx, hint.x - SIGN_HINT_HALF_W)
            hy0 = max(ry, hint.y - SIGN_HINT_HALF_H)
            hx1 = min(rx + rw, hint.x + SIGN_HINT_HALF_W)
            hy1 = min(ry + rh, hint.y + SIGN_HINT_HALF_H)
            if hx1 - hx0 >= 40 and hy1 - hy0 >= 40:
                hit = self._detect_in_roi(
                    frame[hy0:hy1, hx0:hx1],
                    hx0,
                    hy0,
                    hint_scale=hint.scale,
                )
                if hit is not None:
                    return hit

        return self._detect_in_roi(frame[ry : ry + rh, rx : rx + rw], rx, ry)

    def _clamped_scale(self) -> float:
        return max(0.5, min(1.5, float(self._vertical_scale())))

    def accept_early_start_point(self) -> tuple[int, int]:
        """Return the 1280x720 click coordinate for the upper-right checkmark under 16:9 or 16:10."""
        scale = self._clamped_scale()
        y = max(0, min(719, round(OTHER_EARLY_START_ACCEPT_PT[1] * scale)))
        return (OTHER_EARLY_START_ACCEPT_PT[0], y)

    def detect_interact_f_y(self, frame: Frame) -> int | None:
        """Return the screen-space center Y of the active `[F]` keycap inside `INTERACT_F_ROI`."""
        if self._interact_f_tpl is None or frame is None:
            return None
        if frame.ndim != 3:
            return None
        scale = self._clamped_scale()
        rx, ry, rw, rh = _scale_y_roi(INTERACT_F_ROI, scale, anchor_y=360, pad_y=12)
        if frame.shape[0] < ry + rh or frame.shape[1] < rx + rw:
            return None
        crop = frame[ry : ry + rh, rx : rx + rw]
        if abs(scale - 1.0) <= 1e-4:
            tpl = self._interact_f_tpl
        else:
            if self._interact_f_cache is None or abs(self._interact_f_cache[0] - scale) > 1e-4:
                base_h, base_w = self._interact_f_tpl.shape[:2]
                resized = cv2.resize(
                    self._interact_f_tpl,
                    (base_w, max(6, round(base_h * scale))),
                    interpolation=cv2.INTER_AREA if scale < 1.0 else cv2.INTER_LINEAR,
                )
                self._interact_f_cache = (scale, resized)
            tpl = self._interact_f_cache[1]
        th, tw = tpl.shape[:2]
        if crop.shape[0] < th or crop.shape[1] < tw:
            return None
        res = cv2.matchTemplate(crop, tpl, cv2.TM_CCOEFF_NORMED)
        res = np.where(np.isfinite(res) & (res <= 1.01), res, 0.0)
        _, max_val, _, max_loc = cv2.minMaxLoc(res)
        if float(max_val) < INTERACT_F_MATCH_THRESHOLD:
            return None
        return ry + int(max_loc[1]) + th // 2

    def has_yellow_accept_circle(self, frame: Frame) -> bool:
        """Detect the yellow checkmark circle on the teammate early-start toast."""
        if frame is None or frame.ndim != 3:
            return False
        scale = self._clamped_scale()
        rx, ry, rw, rh = _scale_y_roi(OTHER_EARLY_START_ACCEPT_ROI, scale, anchor_y=0)
        if frame.shape[0] < ry + rh or frame.shape[1] < rx + rw:
            return False
        crop = frame[ry : ry + rh, rx : rx + rw]
        b = crop[:, :, 0]
        g = crop[:, :, 1]
        r = crop[:, :, 2]
        yellow_px = int(((r > 200) & (g > 170) & (b < 120)).sum())
        return yellow_px >= int(OTHER_EARLY_START_YELLOW_MIN * scale)

    def compute_frame_motion(self, prev_frame: Frame, curr_frame: Frame) -> float:
        """Compute mean absolute intensity change in `MOTION_CHECK_ROI` for stall detection."""
        if prev_frame is None or curr_frame is None:
            return 999.0
        if prev_frame.shape != curr_frame.shape or curr_frame.ndim != 3:
            return 999.0
        rx, ry, rw, rh = MOTION_CHECK_ROI
        if curr_frame.shape[0] < ry + rh or curr_frame.shape[1] < rx + rw:
            return 999.0
        prev_crop = cv2.cvtColor(prev_frame[ry : ry + rh, rx : rx + rw], cv2.COLOR_BGR2GRAY)
        curr_crop = cv2.cvtColor(curr_frame[ry : ry + rh, rx : rx + rw], cv2.COLOR_BGR2GRAY)
        return float(np.mean(cv2.absdiff(prev_crop, curr_crop)))
