"""Shared skin-independent tool HUD & radial wheel switcher for 《星布谷地》(Petit Planet).

Kept registration-free so farming (`auto_watering`, future `auto_farming`) and gathering
(future `auto_chopping`, `auto_mining`) actions can reuse the verified `1280x720` `Tab`
tool-wheel geometry without modifying `fishing_vision.py` or re-importing `@agent_action`.

Uncalibrated tools keep `default_wheel_xy = None` and gracefully fall back to manual-equip
mode when their icon templates have not yet been captured from live `1280x720` gameplay.
"""
from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

import cv2
import numpy as np

from daily.runtime import RESOURCE
from fishing_vision import (
    ROD_ACTION_ACTIVE_ROI,
    ROD_ACTION_CC_THRESHOLD,
    ROD_ACTION_ROI,
    TOOL_TAB_CC_THRESHOLD,
    TOOL_TAB_ROI,
    TOOL_TAB_SQ_THRESHOLD,
    VK_TAB,
    WHEEL_BADGE_ROI,
    WHEEL_CENTER_XY,
    WHEEL_ROD_CC_THRESHOLD,
    WHEEL_SEARCH_ROI,
    dismiss_fishing_blocking_popup,
    set_left_hold,
)
from task_control import task_time


# Re-exported generic aliases referencing the verified 1280x720 tool HUD coordinates.
TOOL_ACTION_ROI: tuple[int, int, int, int] = ROD_ACTION_ROI
TOOL_ACTION_ACTIVE_ROI: tuple[int, int, int, int] = ROD_ACTION_ACTIVE_ROI
TOOL_WHEEL_BADGE_KEYWORDS: tuple[str, ...] = ("工具焕新", "工具换新")


@dataclass(frozen=True)
class ToolSpec:
    """Descriptor for an equippable in-game hand tool on the `Tab` radial wheel."""

    key: str
    display_name: str
    action_template: str
    wheel_template: str
    label_keywords: tuple[str, ...]
    # Leave None until verified from real 1280x720 wheel screenshots; never guess slot pixels.
    default_wheel_xy: tuple[int, int] | None = None
    action_threshold: float = ROD_ACTION_CC_THRESHOLD
    wheel_threshold: float = WHEEL_ROD_CC_THRESHOLD


# Phase 1-3 tool descriptors (PNG templates populated once live 1280x720 samples are captured).
WATERING_CAN_SPEC = ToolSpec(
    key="watering_can",
    display_name="水壶",
    action_template="farming/watering_can_action.png",
    wheel_template="farming/wheel_watering_can.png",
    label_keywords=("水壶", "浇水壶", "洒水壶"),
)
SHOVEL_SPEC = ToolSpec(
    key="shovel",
    display_name="铲子",
    action_template="farming/shovel_action.png",
    wheel_template="farming/wheel_shovel.png",
    label_keywords=("铲子", "园艺铲", "锄头"),
)
AXE_SPEC = ToolSpec(
    key="axe",
    display_name="斧头",
    action_template="gathering/axe_action.png",
    wheel_template="gathering/wheel_axe.png",
    label_keywords=("斧头", "伐木斧", "手斧"),
)
PICKAXE_SPEC = ToolSpec(
    key="pickaxe",
    display_name="镐子",
    action_template="gathering/pickaxe_action.png",
    wheel_template="gathering/wheel_pickaxe.png",
    label_keywords=("镐子", "矿镐", "鹤嘴镐"),
)


ToolEquipStatus = Literal[
    "already_equipped",
    "recovered_active",
    "switched",
    "manual_uncalibrated",
    "failed",
]


@dataclass(frozen=True)
class ToolEquipResult:
    ok: bool
    status: ToolEquipStatus
    frame: np.ndarray | None = None


def _imread_unicode(path: Path, flags: int) -> np.ndarray | None:
    if not path.is_file():
        return None
    buf = np.fromfile(str(path), dtype=np.uint8)
    if buf.size == 0:
        return None
    return cv2.imdecode(buf, flags)


def _extract_white_action_mask(bgr: np.ndarray | None) -> np.ndarray | None:
    if bgr is None or not hasattr(cv2, "cvtColor"):
        return None
    hsv = cv2.cvtColor(bgr, cv2.COLOR_BGR2HSV)
    mask = ((hsv[:, :, 2] >= 195) & (hsv[:, :, 1] <= 60)).astype(np.uint8) * 255
    return mask if int(np.count_nonzero(mask)) >= 80 else None


def _extract_wheel_glyph_mask(bgr: np.ndarray | None) -> np.ndarray | None:
    if bgr is None or not hasattr(cv2, "cvtColor"):
        return None
    hsv = cv2.cvtColor(bgr, cv2.COLOR_BGR2HSV)
    mask = (hsv[:, :, 2] < 135).astype(np.uint8) * 255
    return mask if int(np.count_nonzero(mask)) >= 80 else None


def resolve_tool_ring_vk(runtime) -> int:
    """Resolve the configured `tool_ring` virtual key code, defaulting to `Tab`."""
    game_keys = getattr(runtime, "game_keys", None)
    if game_keys is not None:
        try:
            binding = game_keys.get("tool_ring")
            if getattr(binding, "kind", None) == "key":
                code = int(binding.code)
                if 0 < code < 256:
                    return code
        except (AttributeError, KeyError, TypeError, ValueError):
            pass
    return VK_TAB


class ToolVision:
    """Skin-independent OpenCV detector for one `ToolSpec` plus shared `Tab` HUD badge."""

    def __init__(self, spec: ToolSpec, *, image_root: Path | None = None) -> None:
        self.spec = spec
        root = image_root if image_root is not None else (RESOURCE / "image")
        self._tool_tab = _imread_unicode(root / "fishing" / "tool_tab.png", cv2.IMREAD_COLOR)
        self._action_mask = _extract_white_action_mask(
            _imread_unicode(root / spec.action_template, cv2.IMREAD_COLOR)
        )
        self._wheel_mask = _extract_wheel_glyph_mask(
            _imread_unicode(root / spec.wheel_template, cv2.IMREAD_COLOR)
        )

    @property
    def tool_tab_ready(self) -> bool:
        return self._tool_tab is not None

    @property
    def action_ready(self) -> bool:
        return self._action_mask is not None

    @property
    def wheel_ready(self) -> bool:
        return self._wheel_mask is not None

    def tool_tab_scores(self, frame: np.ndarray) -> tuple[float, float]:
        if self._tool_tab is None or frame is None:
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
        """Return True when the bottom-right `Tab` tool indicator is visible (idle HUD)."""
        if self._tool_tab is not None and frame is not None:
            cc_score, sq_score = self.tool_tab_scores(frame)
            if cc_score >= TOOL_TAB_CC_THRESHOLD and sq_score >= TOOL_TAB_SQ_THRESHOLD:
                return True
        if allow_ocr and runtime is not None and frame is not None:
            for hit in runtime.ocr(roi=TOOL_TAB_ROI, frame=frame):
                if "tab" in getattr(hit, "text", "").lower():
                    return True
        return False

    def action_score(
        self,
        frame: np.ndarray,
        *,
        roi: tuple[int, int, int, int] = TOOL_ACTION_ROI,
    ) -> float:
        """Match the skin-independent white bottom-right tool action silhouette."""
        if self._action_mask is None or frame is None:
            return 0.0
        rx, ry, rw, rh = roi
        crop = frame[ry : ry + rh, rx : rx + rw]
        th, tw = self._action_mask.shape[:2]
        if crop.shape[0] < th or crop.shape[1] < tw:
            return 0.0
        hsv = cv2.cvtColor(crop, cv2.COLOR_BGR2HSV)
        white_mask = ((hsv[:, :, 2] >= 195) & (hsv[:, :, 1] <= 60)).astype(np.uint8) * 255
        if int(np.count_nonzero(white_mask)) < 80:
            return 0.0
        return float(cv2.matchTemplate(white_mask, self._action_mask, cv2.TM_CCOEFF_NORMED).max())

    def is_equipped(self, frame: np.ndarray) -> bool:
        """Return True when the bottom-right idle action slot displays this tool."""
        return self.action_score(frame) >= self.spec.action_threshold

    def is_active(self, frame: np.ndarray) -> bool:
        """Return True when this tool is shown in the shifted active slot (`Tab` hidden)."""
        if self.tool_tab_ready and self.is_tool_visible(frame):
            return False
        return self.action_score(frame, roi=TOOL_ACTION_ACTIVE_ROI) >= self.spec.action_threshold

    def find_wheel_slot(self, frame: np.ndarray) -> tuple[int, int] | None:
        """Locate this tool's glyph inside an open `Tab` radial tool wheel (1280x720)."""
        if self._wheel_mask is None or frame is None:
            return None
        rx, ry, rw, rh = WHEEL_SEARCH_ROI
        crop = frame[ry : ry + rh, rx : rx + rw]
        th, tw = self._wheel_mask.shape[:2]
        if crop.shape[0] < th or crop.shape[1] < tw:
            return None
        hsv = cv2.cvtColor(crop, cv2.COLOR_BGR2HSV)
        bright_bg = (hsv[:, :, 2] >= 170).astype(np.uint8) * 255
        bright_dil = cv2.dilate(bright_bg, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (15, 15)))
        glyph_mask = ((hsv[:, :, 2] < 135) & (bright_dil > 0)).astype(np.uint8) * 255
        if int(np.count_nonzero(glyph_mask)) < 120:
            return None
        res = cv2.matchTemplate(glyph_mask, self._wheel_mask, cv2.TM_CCOEFF_NORMED)
        _, max_val, _, max_loc = cv2.minMaxLoc(res)
        if float(max_val) < self.spec.wheel_threshold:
            return None
        return (rx + int(max_loc[0]) + tw // 2, ry + int(max_loc[1]) + th // 2)

    @staticmethod
    def is_wheel_slot_highlighted(frame: np.ndarray, slot_xy: tuple[int, int]) -> bool:
        """Return True when the wheel slot at `slot_xy` carries the golden highlight fill."""
        if frame is None:
            return False
        h, w = frame.shape[:2]
        cx, cy = int(slot_xy[0]), int(slot_xy[1])
        x0, y0 = max(0, cx - 48), max(0, cy - 48)
        x1, y1 = min(w, cx + 48), min(h, cy + 48)
        if x1 <= x0 or y1 <= y0:
            return False
        hsv = cv2.cvtColor(frame[y0:y1, x0:x1], cv2.COLOR_BGR2HSV)
        gold = (
            (hsv[:, :, 0] >= 14)
            & (hsv[:, :, 0] <= 36)
            & (hsv[:, :, 1] >= 95)
            & (hsv[:, :, 2] >= 185)
        )
        return int(np.count_nonzero(gold)) >= 900

    def wait_for_tool_idle(
        self,
        runtime,
        *,
        min_wait_s: float = 0.22,
        timeout_s: float = 2.6,
        poll_s: float = 0.12,
        fallback_wait_s: float = 0.55,
    ) -> tuple[bool, bool, np.ndarray | None]:
        """Wait for a tool-use animation to settle back to the idle `Tab` HUD.

        Returns `(returned_idle, saw_hidden, latest_frame)`. When `tool_tab_ready` is False,
        sleeps `fallback_wait_s` and returns `(True, False, captured_frame)`.
        """
        if not self.tool_tab_ready:
            runtime.sleep(max(0.05, float(fallback_wait_s)))
            return (True, False, runtime.capture())

        initial = max(0.05, float(min_wait_s))
        runtime.sleep(initial)
        if getattr(runtime, "stopped", False):
            return (False, False, None)

        saw_hidden = False
        latest = runtime.capture()
        if latest is not None and not self.is_tool_visible(latest):
            saw_hidden = True
        elif latest is not None:
            # Brief second sample so an animation whose HUD hides slightly later is still observed.
            extra = max(0.0, float(fallback_wait_s) - initial)
            if extra > 0:
                runtime.sleep(min(extra, 0.20))
                if getattr(runtime, "stopped", False):
                    return (False, False, latest)
                latest = runtime.capture()
                if latest is not None and not self.is_tool_visible(latest):
                    saw_hidden = True
            if not saw_hidden:
                return (True, False, latest)

        deadline = task_time.monotonic() + max(0.2, float(timeout_s))
        while task_time.monotonic() < deadline and not getattr(runtime, "stopped", False):
            runtime.sleep(max(0.05, float(poll_s)))
            latest = runtime.capture()
            if latest is None:
                continue
            if self.is_tool_visible(latest):
                return (True, saw_hidden, latest)
        return (False, saw_hidden, latest)


def ensure_tool_equipped(
    runtime,
    adapter,
    vision: ToolVision,
    *,
    frame: np.ndarray | None = None,
    max_attempts: int = 2,
    allow_uncalibrated_manual: bool = True,
    on_active_recover: Callable[[], None] | None = None,
) -> ToolEquipResult:
    """Auto-switch to `vision.spec` via the `Tab` radial wheel when templates are available.

    - Gracefully falls back to `manual_uncalibrated` when the tool's action icon template
      is not bundled yet (instead of failing or guessing unverified wheel coordinates).
    - Never presses `Esc` on retry while the `Tab` HUD is already visible (since `Esc`
      opens the in-game phone menu in 《星布谷地》).
    - Always releases the held `tool_ring` key inside `try ... finally`.
    """
    spec = vision.spec
    curr = runtime.capture() if frame is None else frame

    if not vision.action_ready:
        if allow_uncalibrated_manual:
            runtime.log(
                f"当前尚未内置{spec.display_name}图标模板（resource/image/{spec.action_template}），"
                f"将默认使用当前手持工具继续；请确认已手动切出{spec.display_name}。"
            )
            return ToolEquipResult(ok=True, status="manual_uncalibrated", frame=curr)
        runtime.log(f"缺少{spec.display_name}图标模板 resource/image/{spec.action_template}，无法自动切换工具。")
        return ToolEquipResult(ok=False, status="failed", frame=curr)

    if curr is not None and vision.is_equipped(curr):
        return ToolEquipResult(ok=True, status="already_equipped", frame=curr)

    is_active_fn = getattr(vision, "is_active", None)
    if curr is not None and callable(is_active_fn) and is_active_fn(curr):
        if hasattr(adapter, "buttons"):
            set_left_hold(adapter, False, allow_background=False)
        runtime.sleep(0.30)
        chk = runtime.capture()
        if chk is not None and vision.is_equipped(chk):
            runtime.log(f"检测到当前正处于{spec.display_name}蓄力/使用状态，已自动复位为待机手持。", detail=True)
            return ToolEquipResult(ok=True, status="recovered_active", frame=chk)
        if on_active_recover is not None:
            on_active_recover()
            chk = runtime.capture()
            if chk is not None and vision.is_equipped(chk):
                runtime.log(f"已将{spec.display_name}复位为待机手持状态。", detail=True)
                return ToolEquipResult(ok=True, status="recovered_active", frame=chk)
        if chk is not None and is_active_fn(chk):
            runtime.log(f"检测到当前已手持{spec.display_name}（激活态），跳过工具轮盘切换。", detail=True)
            return ToolEquipResult(ok=True, status="recovered_active", frame=chk)
        if chk is not None:
            curr = chk

    # Clear blocking overlays (e.g. 06:00 monthly card, reward popup, overeat confirm) when Tab is hidden.
    if (
        curr is not None
        and getattr(vision, "tool_tab_ready", False)
        and not vision.is_tool_visible(curr)
        and callable(getattr(runtime, "ocr", None))
    ):
        cleared, refreshed = dismiss_fishing_blocking_popup(runtime, curr)
        if cleared and refreshed is not None:
            curr = refreshed
            if vision.is_equipped(curr):
                return ToolEquipResult(ok=True, status="already_equipped", frame=curr)

    from navigation.controller import relative_camera

    tool_vk = resolve_tool_ring_vk(runtime)

    def _wheel_open(img: np.ndarray) -> bool:
        if runtime.find_text(TOOL_WHEEL_BADGE_KEYWORDS, roi=WHEEL_BADGE_ROI, frame=img) is not None:
            return True
        return vision.find_wheel_slot(img) is not None

    def _slot_highlighted(img: np.ndarray, slot_xy: tuple[int, int]) -> bool:
        if vision.is_wheel_slot_highlighted(img, slot_xy):
            return True
        if not spec.label_keywords:
            return False
        sx, sy = slot_xy
        label_roi = (max(0, sx - 75), max(0, sy - 95), 150, 68)
        return runtime.find_text(spec.label_keywords, roi=label_roi, frame=img) is not None

    for attempt in range(max(1, int(max_attempts))):
        if getattr(runtime, "stopped", False):
            return ToolEquipResult(ok=False, status="failed", frame=curr)
        adapter.check()

        # On retry, only clear overlays when the bottom-right Tab HUD is actually missing;
        # never press Esc while Tab is visible (Esc opens the phone menu).
        if attempt > 0:
            rechk = runtime.capture()
            if rechk is not None:
                curr = rechk
                if vision.is_equipped(curr):
                    return ToolEquipResult(ok=True, status="switched", frame=curr)
                if (
                    getattr(vision, "tool_tab_ready", False)
                    and not vision.is_tool_visible(curr)
                    and callable(getattr(runtime, "ocr", None))
                ):
                    _, refreshed = dismiss_fishing_blocking_popup(runtime, curr, max_steps=2)
                    if refreshed is not None:
                        curr = refreshed
                        if vision.is_equipped(curr):
                            return ToolEquipResult(ok=True, status="switched", frame=curr)

        tab_held = False
        slot_xy: tuple[int, int] | None = spec.default_wheel_xy
        try:
            if adapter.controller.post_key_down(tool_vk).wait().succeeded:
                adapter.held.add(tool_vk)
                tab_held = True
            runtime.sleep(0.28)
            wheel_frame = runtime.capture()
            if not _wheel_open(wheel_frame):
                runtime.sleep(0.20)
                wheel_frame = runtime.capture()
                if not _wheel_open(wheel_frame):
                    continue

            detected_slot = vision.find_wheel_slot(wheel_frame)
            if detected_slot is not None:
                slot_xy = detected_slot
            elif slot_xy is None and spec.label_keywords and callable(getattr(runtime, "find_text", None)):
                label_hit = runtime.find_text(spec.label_keywords, roi=WHEEL_SEARCH_ROI, frame=wheel_frame)
                box = getattr(label_hit, "box", None)
                if box is not None and len(box) >= 4:
                    slot_xy = (int(box[0] + box[2] // 2), int(box[1] + box[3] // 2))

            if slot_xy is None:
                continue

            vx = int(slot_xy[0] - WHEEL_CENTER_XY[0])
            vy = int(slot_xy[1] - WHEEL_CENTER_XY[1])
            relative_camera(runtime.controller, vx, vy)
            runtime.sleep(0.15)
            sel_frame = runtime.capture()
            if not _slot_highlighted(sel_frame, slot_xy):
                relative_camera(runtime.controller, int(round(vx * 1.4)), int(round(vy * 1.4)))
                runtime.sleep(0.12)
                sel_frame = runtime.capture()
            if not _slot_highlighted(sel_frame, slot_xy):
                runtime.controller.post_move(int(slot_xy[0]), int(slot_xy[1])).wait()
                runtime.sleep(0.14)
        finally:
            if tab_held:
                adapter.release_key(tool_vk)

        runtime.sleep(0.42)
        after_frame = runtime.capture()
        curr = after_frame

        # Toggle-wheel fallback: click slot directly if wheel stays open after releasing key.
        if (
            slot_xy is not None
            and runtime.find_text(TOOL_WHEEL_BADGE_KEYWORDS, roi=WHEEL_BADGE_ROI, frame=after_frame) is not None
        ):
            runtime.click(int(slot_xy[0]), int(slot_xy[1]), post_delay=0.42)
            after_frame = runtime.capture()
            curr = after_frame
            if runtime.find_text(TOOL_WHEEL_BADGE_KEYWORDS, roi=WHEEL_BADGE_ROI, frame=after_frame) is not None:
                runtime.controller.post_click_key(tool_vk).wait()
                runtime.sleep(0.25)
                after_frame = runtime.capture()
                curr = after_frame

        if after_frame is not None and vision.is_equipped(after_frame):
            runtime.log(f"检测到当前未手持{spec.display_name}，已自动通过工具轮盘切换为{spec.display_name}。")
            return ToolEquipResult(ok=True, status="switched", frame=after_frame)

    runtime.log(f"未能自动切换为{spec.display_name}，请确认工具轮盘中已有{spec.display_name}或手动切出后重试。")
    return ToolEquipResult(ok=False, status="failed", frame=curr)
