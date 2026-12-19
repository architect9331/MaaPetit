"""L2 for the stove's cooking screen: the start button, the slot quality check, the batch
quantity, the cutscene and result pages, and the toasts that end a run.

The detectors are the stable edition's ``CookingVision`` at d1327e0e (``action/cooking.py``
and ``cooking_vision.py``), called unchanged. This module only binds them to one
``Observation`` at a time and turns the stable loop's inline input into closed-loop
actions: ``maximize`` ports ``_maximize_batch_quantity`` and ``dismiss_warning`` ports
``_dismiss_hq_warning``, with the same timings.
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Literal
import unicodedata

from maapetit.agent.cooking_vision import (
    SAFE_CONTINUE_CLICK,
    CookingSkipController,
    CookingStepDecision,
    CookingVision,
    CookStartButton,
    HighQualityWarningHit,
    SlotSafetyReport,
)
import cv2
import numpy as np

from maapetit.agent.game_view import hud_x
from maapetit.agent.next.l1 import NOT_SENT, BasicOps, Command, Observation, Sent
from maapetit.agent.task_control import TaskStopped
from maapetit.agent.next.l1.ops import text_key

VK_ESCAPE = 27
# Short upper-centre toast, visible during the animation even when the menu is gone.
BACKPACK_TOAST_ROI = (365, 115, 550, 135)
BACKPACK_PHRASES = (
    "背包已满", "背包已滿", "请先清理背包", "請先清理背包",
    "inventoryisfull", "backpackisfull", "inventoryfull", "backpackfull",
)
# What the game prints in the action area of the selected dish (#352's ``classify_status``):
# ``今日熟练度已满`` above a still-active 开始烹饪, 探索菜肴 for a dish not learned yet,
# 食材不足 for one whose ingredients are gone.
DAILY_FULL_MARKERS = ("今日熟练度已满", "今日提升熟练度已达上限", "今日熟練度已滿", "今日提升熟練度已達上限")
STATUS_ABOVE_BUTTON = 70  # px of the action area above the button box that the status line can use
SKIP_COOLDOWN = 0.18
SKIP_COOLDOWN_SCREENSHOT = 0.60  # the skip icon lingers while the result opens
REWARD_COOLDOWN = 0.40
STAGE2_COOLDOWN = 0.06
QUANTITY_MAX_ACTIONS = 6
QUANTITY_CLICK_DELAY = 0.12
QUANTITY_PARK_DX = 84
QUANTITY_DRAG_MS = 180
QUANTITY_DRAG_HOLD_MS = 80
QUANTITY_MIN_DRAG_PX = 12
# The batch bar left of 开始烹饪 (recorded 2026-12-18): − at the left end, + at the right end,
# and the current count in a yellow bubble above the knob ("MAX" above it at the top).
QUANTITY_MINUS_HUD_X = 752
QUANTITY_PLUS_HUD_X = 986
QUANTITY_BAR_LEFT_HUD_X, QUANTITY_BAR_RIGHT_HUD_X = 766, 978
QUANTITY_BUBBLE_DY = (-54, -18)  # bubble rows relative to the button's centre row
QUANTITY_STEP_DELAY = 0.15
MAX_BATCH = 5

DishStatus = Literal["cookable", "daily_full", "unlearned", "no_ingredients", "unknown"]


@dataclass(frozen=True)
class Quantity:
    """After ``maximize`` or ``set_quantity``: the last observation, its button, the adjustments
    sent, a high-quality warning if one opened on the way, and the batch read off the bar."""

    observation: Observation
    button: CookStartButton | None
    actions: int
    warning: HighQualityWarningHit | None
    count: int | None = None


class CookingStoveVision:
    """L2 for the cooking screen. Holds only an L1 ``BasicOps`` and the stable detectors."""

    def __init__(self, ops: BasicOps, vision: CookingVision | None = None):
        self._ops = ops
        self._scales = (1.0, 1.0)
        self.vision = vision or CookingVision(
            horizontal_scale_fn=lambda: self._scales[0],
            vertical_scale_fn=lambda: self._scales[1],
        )

    # ── passthroughs for the layer above ────────────────────────────────
    @property
    def ready(self) -> bool:
        return self.vision.auto_cook_ready

    @property
    def stopped(self) -> bool:
        return self._ops.stopped

    def _check_stop(self) -> None:
        if self._ops.stopped:
            raise TaskStopped("任务已停止")

    def observe(self) -> Observation:
        observation = self._ops.observe()
        self._scales = observation.scales
        return observation

    def wait(self, seconds: float) -> None:
        self._ops.wait(seconds)

    def now(self) -> float:
        return self._ops.now()

    def log(self, text: str) -> None:
        self._ops.log(text)

    # ── detections ──────────────────────────────────────────────────────
    def _use(self, observation: Observation) -> None:
        self._scales = observation.scales

    def button(self, observation: Observation) -> CookStartButton | None:
        """``开始烹饪`` (or its 食材不足 fork); None away from the cooking screen."""
        self._use(observation)
        return self.vision.detect_cook_button(observation.frame)

    def warning(self, observation: Observation, *, structural: bool = False) -> HighQualityWarningHit | None:
        """The ``本次烹饪会使用高品质的食材`` modal. ``structural`` also accepts the dialog's frame
        alone, for the moments after a click when its text is still fading."""
        self._use(observation)
        return self.vision.detect_high_quality_warning(observation.frame, allow_structural_fallback=structural)

    def slots(self, observation: Observation, tier: str) -> SlotSafetyReport:
        self._use(observation)
        return self.vision.inspect_slots(observation.frame, max_quality=tier)

    def backpack_full(self, observation: Observation) -> bool:
        hits = self._ops.read(observation.frame, BACKPACK_TOAST_ROI, min_score=0.0, anchor="auto")
        text = "".join("".join(hit.text for hit in hits).split()).casefold()
        return any(phrase in text for phrase in BACKPACK_PHRASES)

    def dish_status(self, observation: Observation, button: CookStartButton) -> DishStatus:
        """The game's verdict on the selected dish, read around its action button."""
        if button.kind == "insufficient":
            return "no_ingredients"
        x, y, w, h = button.box
        top = max(0, y - round(STATUS_ABOVE_BUTTON * observation.scales[1]))
        text = text_key("".join(hit.text for hit in self._ops.read(
            observation.frame, (max(0, x - 40), top, w + 80, y + h - top), min_score=0.0)))
        if any(text_key(marker) in text for marker in DAILY_FULL_MARKERS):
            return "daily_full"
        return "cookable" if button.enabled else "unknown"

    def quantity(self, observation: Observation, button: CookStartButton) -> int | None:
        """The batch size in the bubble above the bar's knob, or None when it cannot be read."""
        sx = observation.scales[0]
        cy = button.click_point[1]
        x0, x1 = hud_x(QUANTITY_BAR_LEFT_HUD_X, sx), hud_x(QUANTITY_BAR_RIGHT_HUD_X, sx)
        y0, y1 = max(0, cy + QUANTITY_BUBBLE_DY[0]), max(0, cy + QUANTITY_BUBBLE_DY[1])
        band = observation.frame[y0:y1, x0:x1]
        if band.size == 0:
            return None
        hsv = cv2.cvtColor(band, cv2.COLOR_BGR2HSV)
        yellow = ((hsv[..., 0] >= 15) & (hsv[..., 0] <= 35) & (hsv[..., 1] >= 90) & (hsv[..., 2] >= 170)).astype(np.uint8)
        count, _, stats, _ = cv2.connectedComponentsWithStats(yellow)
        if count <= 1:
            return None
        best = max(range(1, count), key=lambda i: stats[i, cv2.CC_STAT_AREA])
        bx, by, bw, bh = (int(v) for v in stats[best, :4])
        if stats[best, cv2.CC_STAT_AREA] < 120 or bw > 90:
            return None
        # Inside the bubble's outline (and above its pointer), which OCR otherwise reads as ⑤.
        inner = (x0 + bx + 6, y0 + by + 2, max(8, bw - 12), max(8, bh - 9))
        outer = (x0 + max(0, bx - 4), y0 + max(0, by - 2), bw + 8, bh + 4)
        for roi in (inner, outer):
            for hit in self._ops.read(observation.frame, roi, zoom=2.0, min_score=0.3):
                digits = "".join(ch for ch in unicodedata.normalize("NFKC", hit.text) if ch.isdecimal())
                if digits and 1 <= int(digits) <= 99:
                    return int(digits)
        return None

    def unlearned(self, observation: Observation) -> bool:
        """探索菜肴 instead of 开始烹饪: the selected dish has not been learned yet."""
        self._use(observation)
        return self.vision.detect_explore_button(observation.frame) is not None

    def result_title(self, observation: Observation) -> Literal["miracle_feast", "perfect"] | None:
        self._use(observation)
        return self.vision.detect_result_title(observation.frame)

    def skipper(self, *, screenshots: bool) -> CookingSkipController:
        """Cutscene, rapid-click and reward stages of one round (``CookingSkipController``),
        armed for the whole round: the task clicked 开始烹饪 itself."""
        return CookingSkipController(
            self.vision,
            require_menu_gate=False,
            skip_cooldown=SKIP_COOLDOWN_SCREENSHOT if screenshots else SKIP_COOLDOWN,
            stage2_cooldown=STAGE2_COOLDOWN,
            reward_cooldown=REWARD_COOLDOWN,
        )

    def skip_step(self, skipper: CookingSkipController, observation: Observation, now: float) -> CookingStepDecision:
        self._use(observation)
        return skipper.step(observation.frame, now, tab_visible=False, foreground=True,
                            allow_standalone_reward=True, check_menu_guards=False)

    # ── commands and closed-loop actions ───────────────────────────────
    def start(self, button: CookStartButton | HighQualityWarningHit) -> Command:
        """Click 开始烹饪, on the menu or inside the high-quality modal."""
        if isinstance(button, HighQualityWarningHit):
            return self._ops.click(*button.confirm_point, post_delay=0.25)
        return self._ops.click(*button.click_point, post_delay=0.18)

    def skip(self, decision: CookingStepDecision) -> Command:
        """Esc past the cutscene; tap the safe blank spot on the showcase and reward pages."""
        if decision.kind == "skip":
            return self._ops.press(VK_ESCAPE, post_delay=0.08)
        return self._ops.click_panel(*SAFE_CONTINUE_CLICK, post_delay=0.02 if decision.kind == "stage2" else 0.08)

    def save_screenshot(self, observation: Observation, path: Path, *, mask_uid: bool = True) -> None:
        self._ops.save_screenshot(observation, path, mask_uid=mask_uid)

    def diagnostic(self, reason: str, observation: Observation, details: dict[str, object]) -> None:
        self._ops.diagnostic("cooking_slots", reason, observation, dict(details))

    def blind_skip(self, skipper: CookingSkipController, now: float) -> CookingStepDecision:
        """Esc without having seen the skip badge, then run the round on as if it had been seen:
        the showcase gets the usual rapid taps and the reward page its dismissal."""
        decision = CookingStepDecision("esc", "skip", cooldown=skipper.skip_cooldown)
        self._ops.press(VK_ESCAPE, post_delay=0.08)
        skipper.on_acted(decision, now)
        return decision

    def dismiss_warning(self, warning: HighQualityWarningHit) -> None:
        """Click 取消 on the high-quality modal, and once more if it is still open."""
        self._ops.click(*warning.cancel_point, post_delay=0.35)
        self._check_stop()
        still_open = self.warning(self.observe(), structural=True)
        if still_open is not None:
            self._ops.click(*still_open.cancel_point, post_delay=0.35)

    def _park(self, plus_point: tuple[int, int]) -> Command:
        """Move the cursor off ``+`` without clicking, so its sprite never hides ``+``."""
        if not self._ops.can_move:
            return NOT_SENT
        scale = min(1.0, max(0.4, float(self.vision.horizontal_scale())))
        return self._ops.move(max(0, plus_point[0] - int(round(QUANTITY_PARK_DX * scale))), plus_point[1])

    def _after_adjust(self, plus_point: tuple[int, int], rest: float) -> Observation | None:
        if self._ops.can_move:
            self._park(plus_point)
            if rest > 0:
                self._ops.wait(rest)
            self._check_stop()
        return self.observe()

    def maximize(self, observation: Observation, button: CookStartButton, *,
                 delay: float = QUANTITY_CLICK_DELAY, budget: int = QUANTITY_MAX_ACTIONS) -> Quantity:
        """Raise the batch to the most the ingredients allow (up to 5): one drag of the slider
        knob to the end of its track, then ``+`` clicks until ``+`` dims or the button changes."""
        done = 0
        delay = max(0.0, delay)
        self._check_stop()
        if budget <= 0 or not button.enabled:
            return Quantity(observation, button, 0, None)
        self._use(observation)
        plus = self.vision.detect_quantity_plus_button(observation.frame, button)
        if plus is None:
            return Quantity(observation, button, 0, None)
        first_rest = min(0.03, delay) if self._ops.can_move else delay
        rest = delay - first_rest
        current: CookStartButton | None = button

        knob = self.vision.detect_quantity_slider_knob(observation.frame, button, plus)
        if knob is not None and knob.drag_end[0] - knob.center[0] >= QUANTITY_MIN_DRAG_PX:
            dragged = self._ops.drag(knob.center, knob.drag_end, duration_ms=QUANTITY_DRAG_MS,
                                     end_hold_ms=QUANTITY_DRAG_HOLD_MS, post_delay=first_rest)
            self._check_stop()
            # Sent or uncertain: look again before pressing +. Not sent: go on with + on this picture.
            if dragged.state is not Sent.NOT_SENT:
                done += 1
                fresh = self._after_adjust(plus.click_point, rest)
                if fresh is None:
                    return Quantity(observation, current, done, None)
                observation = fresh
                warning = self.warning(observation)
                if warning is not None:
                    return Quantity(observation, None, done, warning)
                current = self.button(observation)
                if current is None or not current.enabled:
                    return Quantity(observation, current, done, None)
                plus = self.vision.detect_quantity_plus_button(observation.frame, current)

        while done < budget and plus is not None:
            self._check_stop()
            if current is None or not current.enabled:
                break
            self._ops.click(*plus.click_point, post_delay=first_rest)
            done += 1
            self._check_stop()
            fresh = self._after_adjust(plus.click_point, rest)
            if fresh is None:
                break
            observation = fresh
            warning = self.warning(observation)
            if warning is not None:
                return Quantity(observation, None, done, warning)
            current = self.button(observation)
            if current is None or not current.enabled:
                break
            plus = self.vision.detect_quantity_plus_button(observation.frame, current)
        return Quantity(observation, current, done, None)

    def set_quantity(self, observation: Observation, button: CookStartButton, target: int, *,
                     delay: float = QUANTITY_STEP_DELAY) -> Quantity:
        """Bring the batch to ``target`` with − and +, reading the bubble after each pass. When
        the ingredients allow fewer, it ends at the most they allow; ``count`` is what the bar
        finally shows (None when it never could be read). When − presses do not land in three
        passes, ``count`` stays above ``target``: the caller must not cook that batch."""
        sx = observation.scales[0]
        cy = button.click_point[1]
        minus, plus = (hud_x(QUANTITY_MINUS_HUD_X, sx), cy), (hud_x(QUANTITY_PLUS_HUD_X, sx), cy)
        target = max(1, min(MAX_BATCH, target))
        done = 0
        current: CookStartButton | None = button
        count = self.quantity(observation, button)
        for _ in range(3):
            self._check_stop()
            if current is None or not current.enabled or count == target:
                break
            # Unreadable: walk down to 1 first, then count the steps up.
            if count is None:
                presses = [(minus, MAX_BATCH), (plus, target - 1)]
            elif count < target:
                presses = [(plus, target - count)]
            else:
                presses = [(minus, count - target)]
            for point, times in presses:
                for _ in range(times):
                    self._check_stop()
                    self._ops.click(*point, post_delay=delay)
                    done += 1
            fresh = self._after_adjust(plus, 0.0)
            if fresh is None:
                break
            observation = fresh
            warning = self.warning(observation)
            if warning is not None:
                return Quantity(observation, None, done, warning, None)
            current = self.button(observation)
            if current is None:
                break
            before, count = count, self.quantity(observation, current)
            if count is None:
                break  # unreadable bar: the counted presses are all there is to go on
            if before is not None and count == before and count < target:
                break  # + no longer moves it: the ingredients allow no more
            # Still above the target after − (a press that did not land): go round again. The
            # layer above refuses to cook a batch the bar still shows above the target.
        return Quantity(observation, current, done, None, count)
