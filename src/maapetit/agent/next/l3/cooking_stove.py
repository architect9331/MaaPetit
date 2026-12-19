"""L3 macros for cooking at the stove: wait for the cooking screen, then cook rounds of the
selected dish until a limit, an empty larder, the quality cap or a full backpack ends it.

A port of the stable ``run_auto_cook_loop`` (``action/cooking.py`` at d1327e0e, and #910 at
9d0be97e) onto the L2 stove vision, with the same timings and checks. As there since #910
(fixes #909, #919), a round counts once the cooking screen is back after the cutscene, without
the reward page, and a full backpack stops the run without counting the round, from its toast.
These changes are deliberate:

* #352: optionally stop when the game says 今日熟练度已满 above 开始烹饪.
* #687: when the cooking screen is gone and nothing on screen is recognised for a while,
  the skip badge was probably missed. Press Esc once (the game's own skip key during the
  cutscene), log it, and carry on as after a recognised skip, instead of timing out.
"""

from __future__ import annotations

from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from uuid import uuid4

from maapetit.agent.cooking_vision import CookStartButton, HighQualityWarningHit, normalize_cook_max_quality
from maapetit.agent.next.l2 import CookingStoveVision, Observation
from maapetit.agent.next.l2.cooking_picker import IngredientPicker
from maapetit.agent.next.l2.cooking_stove import MAX_BATCH
from maapetit.agent.task_control import TaskStopped

from .checkpoint import Requirement, checkpoint

SLOT_MAX_RETRIES = 2
SLOT_ROW_TOLERANCE = 12  # adjacent ingredient rows are ~93 px apart at 720p
INSUFFICIENT_CONFIRM_FRAMES = 2
DISABLED_CONFIRM_FRAMES = 3
HQ_CONFIRM_MAX_ATTEMPTS = 2
STAGE2_POLL = 0.05
RESULT_REVEAL_TIMEOUT = 1.0
MIRACLE_FEAST_PAUSE = 1.5
ESCAPE_FALLBACK_IDLE = 4.0  # seconds off the cooking screen with nothing recognised
ESCAPE_FALLBACK_MAX = 1  # per round
STOPPED = "任务已停止"
# What a round needs before its slots are checked, asked in this order (``checkpoint``).
PREPARE_REQUIRES = (
    Requirement("no_quality_modal", "没有高品质食材确认弹窗", "hq_warning_modal"),
    Requirement("cooking_screen", "在烹饪界面（看得到「开始烹饪」）", "cooking_ui_closed"),
    Requirement("start_enabled", "「开始烹饪」可用", "ingredients_exhausted"),
    Requirement("daily_room", "今日熟练度未满（开启了熟练度满就停时）", "daily_proficiency_full"),
)
MAX_PICKER_PAGES = 30
QUALITY_RANK = {"white": 0, "blue": 1, "purple": 2, "gold": 3}  # list background colours allowed

QUALITY_DESC = {
    "white": "品质范围：仅白色（普通）（仅普通放行，遇蓝/紫/金槽位或高品质弹窗自动取消并停机）",
    "blue": "品质范围：蓝色及以下（普通/蓝色放行，高品质弹窗自动取消并停机）",
    "purple": "品质范围：紫色及以下（普通/蓝/紫色放行并自动确认高品质弹窗，遇金色槽位停机）",
    "gold": "品质范围：金色及以下（全部品质放行并自动确认高品质弹窗）",
}
_QUALITY_SHORT = {"white": "仅白色（普通）", "blue": "蓝色及以下", "purple": "紫色及以下", "gold": "金色及以下"}
_QUALITY_DETAIL = {"white": "仅普通（白色）", "blue": "普通/蓝色", "purple": "普通/蓝/紫色", "gold": "普通/蓝/紫/金色"}
# Stop reasons that come from the ingredients in the slots, not from the dish or the run.
QUALITY_STOPS = ("blue_slot", "purple_slot", "gold_slot", "no_slots", "unknown_slot",
                 "hq_warning_modal", "hq_confirm_no_response")


def slot_block_message(reason: str, tier: str) -> str:
    short, detail = _QUALITY_SHORT[tier], _QUALITY_DETAIL[tier]
    return {
        "blue_slot": f"检测到蓝色（优质）食材已进入右侧槽位，超出所选品质范围（{short}），已自动停机。",
        "purple_slot": f"检测到紫色（特优）食材已进入右侧槽位，超出所选品质范围（{short}），已自动停机。",
        "gold_slot": f"检测到金色（顶级）食材已进入右侧槽位，超出所选品质范围（{short}），已自动停机。",
        "no_slots": "未检测到右侧食材槽位，已自动停机。",
        "unknown_slot": f"右侧食材槽位底色未能确认为允许的品质（{detail}，可能材料不足或槽位遮挡），已自动停机。",
    }.get(reason, f"右侧食材槽位未通过品质校验（{short}），已自动停机。")


@dataclass(frozen=True)
class StoveTimings:
    """The stable loop's timings; tests shorten the waits."""

    settle: float = 0.35  # after the menu comes back
    double_check: float = 0.14  # between the two clear frames before a click
    poll: float = 0.10
    start_wait: float = 3.0  # for the cooking screen when the run starts
    post_click: float = 4.5  # for the cutscene to start after 开始烹饪
    retry_after: float = 1.8  # one more click when the screen did not react
    disabled_confirm: float = 0.80
    hq_confirm_retry: float = 0.50
    round_clear: float = 22.0  # for the round to come back to the menu
    quantity_delay: float = 0.12
    backpack_poll: float = 0.25
    backpack_watch: float = 2.0
    escape_idle: float = ESCAPE_FALLBACK_IDLE


@dataclass
class CookRun:
    rounds: int = 0
    stop_reason: str = ""
    hq_cancels: int = 0
    hq_confirms: int = 0
    esc_presses: int = 0
    quantity_clicks: int = 0
    escape_fallbacks: int = 0
    portions: int = 0  # dishes made, counted from the batch bar (only when a portion target is set)
    notes: list[str] = field(default_factory=list)


@dataclass
class _Showcase:
    """Keeps one picture of a 奇迹盛宴 result page per round (stable ``_MiracleFeastScreenshot``)."""

    directory: Path | None
    mask_uid: bool = True
    handled: bool = False
    reveal_deadline: float | None = None


_Menu = tuple[Observation, CookStartButton] | HighQualityWarningHit | None


@dataclass(frozen=True)
class SlotChoice:
    """Put ``name`` into slot ``index`` (top to bottom); ``candidates`` are what the slot accepts.
    ``tabs`` gives the list tab (``INVENTORY_TABS`` index) each candidate sits under. ``keep``
    units of the ingredient, every star level and quality together, are to be left after cooking."""

    index: int
    name: str
    candidates: tuple[str, ...]
    tabs: tuple[tuple[str, int], ...] = ()
    keep: int = 0

    def tab(self, name: str) -> int:
        """The list tab holding ``name``; 0 (全部) when not known."""
        return next((tab for known, tab in self.tabs if known == name), 0)


@dataclass
class SlotPlan:
    """A chosen slot during one ``cook``: what the list showed and which stack fed it last."""

    choice: SlotChoice
    stock: int | None = None  # units it may use: within the quality and star range, less the reserve
    stack: tuple[int, int] | None = None  # (stars, rank) of the one stack that filled it last
    left: int = 0  # units that stack still holds after the rounds cooked from it
    shared: bool = False  # the ingredient is chosen for another slot too


class StoveMacros:
    """L3 for the cooking screen. Holds only L2 visions: the stove and, to choose ingredients,
    the slot picker."""

    def __init__(self, stove: CookingStoveVision, timings: StoveTimings = StoveTimings(),
                 picker: IngredientPicker | None = None):
        self._stove = stove
        self._picker = picker
        self.t = timings

    # ── passthroughs for the layer above ────────────────────────────────
    @property
    def ready(self) -> bool:
        return self._stove.ready

    @property
    def stopped(self) -> bool:
        return self._stove.stopped

    def log(self, text: str) -> None:
        self._stove.log(text)

    def _check_stop(self) -> None:
        """A stop ends every macro with ``TaskStopped``: it produces no result and says nothing
        about what the game did (the layer above may log what was done before re-raising)."""
        if self._stove.stopped:
            raise TaskStopped(STOPPED)

    # ── questions ───────────────────────────────────────────────────────
    def dish_status(self) -> str | None:
        """The selected dish's action area: cookable, daily_full, unlearned, no_ingredients
        or unknown. None when the cooking screen is not up."""
        observation = self._stove.observe()
        button = self._stove.button(observation)
        if button is None:
            return "unlearned" if self._stove.unlearned(observation) else None
        return self._stove.dish_status(observation, button)

    # ── macros ──────────────────────────────────────────────────────────
    def _showcase(self, run: CookRun, showcase: _Showcase, observation: Observation) -> bool:
        """True while waiting for the result banner or saving a 奇迹盛宴 picture."""
        stove = self._stove
        self._check_stop()
        if showcase.directory is None or showcase.handled:
            return False
        title = stove.result_title(observation)
        if title is None:
            now = stove.now()
            if showcase.reveal_deadline is None:
                showcase.reveal_deadline = now + RESULT_REVEAL_TIMEOUT
            if now < showcase.reveal_deadline:
                stove.wait(STAGE2_POLL)
                return True
        showcase.handled = True
        self._check_stop()
        if title != "miracle_feast":
            return False
        stove.wait(MIRACLE_FEAST_PAUSE)
        self._check_stop()
        stamp = datetime.now().strftime("%Y%m%d-%H%M%S-%f")
        path = showcase.directory / f"{stamp}-{uuid4().hex[:8]}.png"
        try:
            stove.save_screenshot(observation, path, mask_uid=showcase.mask_uid)
        except Exception as error:  # noqa: BLE001 - a lost picture must not end the run
            if isinstance(error, TaskStopped):
                raise
            stove.log(f"奇迹盛宴截图保存失败，继续烹饪（{type(error).__name__}）。")
        else:
            stove.log(f"已保存奇迹盛宴截图：{path.name}")
        return True

    def _wait_for_menu(self, run: CookRun, tier: str, screenshots: Path | None, mask_uid: bool) -> bool:
        """Reach the cooking screen, clearing a cutscene or reward left over from a manual cook."""
        stove, t = self._stove, self.t
        start_deadline = stove.now() + max(0.2, t.start_wait)
        hard_deadline = start_deadline + 12.0
        skipper = stove.skipper(screenshots=screenshots is not None)
        showcase = _Showcase(screenshots, mask_uid)
        next_esc = 0.0
        while True:
            self._check_stop()
            observation = stove.observe()
            warning = stove.warning(observation)
            if warning is not None:
                run.hq_cancels += 1
                stove.log("当前已弹出高品质食材确认提醒，正在点击「取消」并安全停机。")
                stove.dismiss_warning(warning)
                run.stop_reason = "hq_warning_modal"
                return False
            if stove.button(observation) is not None:
                return True
            now = stove.now()
            decision = stove.skip_step(skipper, observation, now)
            rest = t.poll
            deadline_now = now
            if decision.action == "esc":
                if now >= next_esc:
                    if decision.kind == "stage2" and self._showcase(run, showcase, observation):
                        start_deadline = max(start_deadline, stove.now() + 4.0)
                        hard_deadline = max(hard_deadline, start_deadline + 12.0)
                        continue
                    stove.skip(decision)
                    run.esc_presses += 1
                    done = stove.now()
                    skipper.on_acted(decision, done)
                    next_esc = done + decision.cooldown
                    if decision.kind != "stage2":
                        start_deadline = min(hard_deadline, max(start_deadline, done + 4.0))
                    deadline_now = done
                rest = min(t.poll, STAGE2_POLL) if skipper.phase == "stage2" else t.poll
            elif decision.kind in ("reward_fade", "reward_closing"):
                rest = min(t.poll, STAGE2_POLL) if decision.kind == "reward_fade" else t.poll
            if deadline_now >= start_deadline:
                stove.log("未检测到烹饪界面与「开始烹饪」按钮，请先在灶台打开烹饪界面并选好菜谱后再启动。")
                run.stop_reason = "cooking_ui_not_found"
                return False
            stove.wait(rest)

    def _settled_menu(self) -> _Menu:
        """A redraw can hide the button once, then leave it dim for one more frame."""
        stove, delay = self._stove, self.t.double_check

        def read() -> _Menu:
            observation = stove.observe()
            warning = stove.warning(observation)
            if warning is not None:
                return warning
            button = stove.button(observation)
            return (observation, button) if button is not None else None

        menu = read()
        if menu is None:
            stove.wait(delay)
            self._check_stop()
            menu = read()
        if menu is not None and not isinstance(menu, HighQualityWarningHit) and menu[1].dimmed:
            stove.wait(delay)
            self._check_stop()
            return read()
        return menu

    def _prepare(self, run: CookRun, tier: str, auto_max: bool, daily_full_stops: bool,
                 want: int | None = None) -> tuple[CookStartButton, int | None] | None:
        """Check the ingredient slots on two clear frames after the last quantity change, setting
        the batch first: to ``want`` when given, else to the most allowed when ``auto_max``.
        Returns the button to click and the batch it will cook (read off the bar when ``want``
        is set), or None with ``run.stop_reason`` set."""
        stove, t = self._stove, self.t
        menu = self._settled_menu()
        self._check_stop()
        screen = menu if menu is not None and not isinstance(menu, HighQualityWarningHit) else None
        verdict = checkpoint(PREPARE_REQUIRES, {
            "no_quality_modal": lambda: not isinstance(menu, HighQualityWarningHit),
            "cooking_screen": lambda: screen is not None,
            "start_enabled": lambda: screen is not None and screen[1].enabled,
            "daily_room": lambda: (not daily_full_stops or screen is None
                                   or stove.dish_status(*screen) != "daily_full"),
        })
        if not verdict.go and verdict.failed is not None:
            run.stop_reason = verdict.failed.reason
            if isinstance(menu, HighQualityWarningHit):
                run.hq_cancels += 1
                stove.log("检测到高品质食材确认弹窗，正在点击「取消」并安全停机。")
                stove.dismiss_warning(menu)
            elif verdict.failed.fact == "cooking_screen":
                stove.log(f"烹饪界面已关闭或离开（已完成 {run.rounds} 轮），自动做菜安全停止。")
            elif verdict.failed.fact == "start_enabled":
                stove.log(f"「开始烹饪」按钮当前不可用（材料已耗尽或未满足配方，共完成 {run.rounds} 轮），自动做菜安全停止。")
            else:
                stove.log(f"这道菜今日熟练度已满（共完成 {run.rounds} 轮），不再继续做。")
            return None
        assert screen is not None
        observation, button = screen

        expected_rows: list[int] = []
        retries = clear_frames = 0
        adjust = auto_max or want is not None
        batch: int | None = None
        phase = "初检"
        current: CookStartButton | None = button
        while True:
            self._check_stop()
            report = stove.slots(observation, tier)
            rows = [slot.center[1] for slot in report.slots]
            for y in rows:
                if not any(abs(y - prev) <= SLOT_ROW_TOLERANCE for prev in expected_rows):
                    expected_rows.append(y)
            reason = report.blocked_reason
            if report.allowed and len(rows) != len(expected_rows):
                reason = "unknown_slot"
            if reason:
                if reason not in ("unknown_slot", "no_slots") or retries >= SLOT_MAX_RETRIES:
                    run.stop_reason = reason
                    if reason in ("unknown_slot", "no_slots"):
                        stove.diagnostic(reason, observation, {
                            "phase": phase, "rounds": run.rounds, "max_quality": tier, "retries": retries,
                            "expected_rows": expected_rows,
                            "slots": [(slot.center, slot.rarity) for slot in report.slots],
                        })
                    stove.log(f"{slot_block_message(reason, tier)}（已完成 {run.rounds} 轮）")
                    return None
                clear_frames = 0
                retries += 1
                stove.log(f"食材槽位{phase}未确认（{reason}），复核 {retries}/{SLOT_MAX_RETRIES}。")
            else:
                if adjust and current is not None:
                    adjust = False
                    if want is not None:
                        quantity = stove.set_quantity(observation, current, want)
                        batch = quantity.count if quantity.count is not None else want
                    else:
                        quantity = stove.maximize(observation, current, delay=t.quantity_delay)
                    run.quantity_clicks += quantity.actions
                    observation, current = quantity.observation, quantity.button
                    self._check_stop()
                    if quantity.warning is not None:
                        run.hq_cancels += 1
                        stove.log("调整数量时检测到高品质食材确认弹窗，正在点击「取消」并安全停机。")
                        stove.dismiss_warning(quantity.warning)
                        run.stop_reason = "hq_warning_modal"
                        return None
                    if current is None or not current.enabled:
                        run.stop_reason = "ingredients_exhausted" if current is not None else "cooking_ui_closed"
                        stove.log(f"调整数量后烹饪按钮不可用或界面关闭（已完成 {run.rounds} 轮），自动做菜安全停止。")
                        return None
                    if want is not None and quantity.count is not None and quantity.count > want:
                        # − did not land: cooking now would use more than asked for.
                        run.stop_reason = "quantity_not_set"
                        stove.log(f"数量条仍显示 {quantity.count} 份，没能调到 {want} 份（已完成 {run.rounds} 轮），"
                                  "为免多做已停止。")
                        return None
                    if quantity.actions:
                        phase = "调量后"
                        continue
                clear_frames += 1
                if clear_frames == 2 and current is not None:
                    return current, batch
                phase = "开火前确认"
            if t.double_check > 0:
                stove.wait(t.double_check)
            self._check_stop()
            observation = stove.observe()
            warning = stove.warning(observation)
            if warning is not None:
                run.hq_cancels += 1
                stove.log("检测到高品质食材确认弹窗，正在点击「取消」并安全停机。")
                stove.dismiss_warning(warning)
                run.stop_reason = "hq_warning_modal"
                return None
            current = stove.button(observation)
            if current is None or not current.enabled:
                run.stop_reason = "ingredients_exhausted" if current is not None else "cooking_ui_closed"
                stove.log(f"确认帧检测到烹饪按钮不可用或界面关闭（已完成 {run.rounds} 轮），自动做菜安全停止。")
                return None

    def _round(self, run: CookRun, button: CookStartButton, tier: str, screenshots: Path | None,
               mask_uid: bool) -> bool:
        """Click 开始烹饪 and see the round through. True when the cooking screen is back and
        the round counted; False with ``run.stop_reason`` set otherwise."""
        stove, t = self._stove, self.t
        allow_hq = tier in ("purple", "gold")
        stove.start(button)
        click_started = stove.now()
        budget = max(t.post_click, t.round_clear)
        round_deadline = click_started + budget
        hard_deadline = round_deadline + 12.0
        click_retries = hq_attempts = disabled_streak = escapes = 0
        next_hq_confirm = 0.0
        disabled_since: float | None = None
        left_menu = False
        sequence_seen = False  # the skipper recognised a stage of this round (skip badge, showcase, reward)
        next_backpack_check = click_started
        idle_since: float | None = None
        skipper = stove.skipper(screenshots=screenshots is not None)
        showcase = _Showcase(screenshots, mask_uid)
        next_esc = 0.0

        while True:
            self._check_stop()
            now = stove.now()
            observation = stove.observe()

            # The high-quality modal comes before anything else.
            warning = stove.warning(observation, structural=True)
            if warning is not None:
                disabled_streak, disabled_since = 0, None
                if not allow_hq:
                    run.hq_cancels += 1
                    stove.log(f"触发高品质食材确认弹窗拦截（共完成 {run.rounds} 轮），正在点击「取消」并停机。")
                    stove.dismiss_warning(warning)
                    run.stop_reason = "hq_warning_modal"
                    return False
                if now < next_hq_confirm:
                    stove.wait(t.poll)
                    continue
                if hq_attempts < HQ_CONFIRM_MAX_ATTEMPTS:
                    hq_attempts += 1
                    run.hq_confirms += 1
                    if run.hq_confirms == 1:
                        stove.log("检测到高品质食材确认弹窗，当前品质范围允许使用，已自动点击「开始烹饪」确认。")
                    stove.start(warning)
                    done = stove.now()
                    click_started = next_backpack_check = done
                    round_deadline = max(round_deadline, done + budget)
                    hard_deadline = max(hard_deadline, round_deadline + 12.0)
                    next_hq_confirm = done + max(0.0, t.hq_confirm_retry)
                    continue
                run.hq_cancels += 1
                stove.log(f"点击高品质弹窗「开始烹饪」后未进入烹饪（共完成 {run.rounds} 轮），正在点击「取消」并停机。")
                stove.dismiss_warning(warning)
                run.stop_reason = "hq_confirm_no_response"
                return False

            current = stove.button(observation)
            # A full backpack still plays the cutscene but grants nothing. Read the short toast
            # before sending Skip, and once more when the menu is back.
            returned = current is not None and left_menu
            if returned or (now >= next_backpack_check and now - click_started <= t.backpack_watch):
                full = stove.backpack_full(observation)
                self._check_stop()
                next_backpack_check = now + t.backpack_poll
                if full:
                    run.stop_reason = "backpack_full"
                    stove.log(f"背包已满，请先清理背包。自动做菜已停止（已完成 {run.rounds} 轮，本轮未计入）。")
                    return False

            if returned:
                run.rounds += 1
                if run.rounds == 1 or run.rounds % 5 == 0:
                    stove.log(f"已完成第 {run.rounds} 轮烹饪。")
                if t.settle > 0:
                    stove.wait(t.settle)
                return True

            rest = t.poll
            deadline_now = now
            if current is None:
                # Cutscene Esc → rapid clicks through the showcase → dismiss 获得物品.
                disabled_streak, disabled_since = 0, None
                left_menu = True
                decision = stove.skip_step(skipper, observation, now)
                idle = decision.action != "esc" and decision.kind in ("idle", "none", "done")
                idle_since = (idle_since if idle_since is not None else now) if idle else None
                sequence_seen = sequence_seen or not idle
                if decision.action == "esc":
                    if now >= next_esc:
                        if decision.kind == "stage2" and self._showcase(run, showcase, observation):
                            round_deadline = max(round_deadline, stove.now() + 10.0)
                            hard_deadline = max(hard_deadline, round_deadline + 12.0)
                            continue
                        stove.skip(decision)
                        run.esc_presses += 1
                        done = stove.now()
                        skipper.on_acted(decision, done)
                        next_esc = done + decision.cooldown
                        if decision.kind != "stage2":
                            round_deadline = min(hard_deadline, max(round_deadline, done + 10.0))
                        deadline_now = done
                    rest = min(t.poll, STAGE2_POLL) if skipper.phase == "stage2" else t.poll
                elif decision.kind in ("reward_fade", "reward_closing"):
                    rest = min(t.poll, STAGE2_POLL) if decision.kind == "reward_fade" else t.poll
                elif (idle_since is not None and not sequence_seen and escapes < ESCAPE_FALLBACK_MAX
                      and now - idle_since >= t.escape_idle):
                    # Nothing recognised for a while: the skip badge may not match this display.
                    # Never after the skipper has seen this round's cutscene, showcase or reward:
                    # then the round is past the cutscene, and an Esc would only restart the taps.
                    escapes += 1
                    run.escape_fallbacks += 1
                    stove.log("烹饪过场中未识别到跳过按钮，已按一次 Esc 跳过，之后按正常流程处理结算。")
                    done = stove.now()
                    decision = stove.blind_skip(skipper, done)
                    run.esc_presses += 1
                    next_esc = done + decision.cooldown
                    round_deadline = min(hard_deadline, max(round_deadline, done + 10.0))
                    idle_since = None
            elif not current.enabled:
                if current.dimmed:
                    # A modal scrim or the cutscene fade darkens the active button: never take it
                    # for an empty larder; the modal check or the cutscene resolves it.
                    disabled_streak, disabled_since = 0, None
                else:
                    disabled_streak += 1
                    if disabled_since is None:
                        disabled_since = now
                    insufficient = current.kind == "insufficient"
                    frames = INSUFFICIENT_CONFIRM_FRAMES if insufficient else DISABLED_CONFIRM_FRAMES
                    seconds = 0.0 if insufficient else max(0.0, t.disabled_confirm)
                    if disabled_streak >= frames and now - disabled_since >= seconds:
                        run.stop_reason = "ingredients_exhausted"
                        stove.log(f"「开始烹饪」按钮变为不可用（已完成 {run.rounds} 轮），自动做菜安全停止。")
                        return False
            else:
                disabled_streak, disabled_since = 0, None
                if now - click_started >= t.retry_after:
                    if click_retries < 1:
                        recheck = stove.slots(observation, tier)
                        if not recheck.allowed:
                            run.stop_reason = recheck.blocked_reason
                            stove.log(f"{slot_block_message(recheck.blocked_reason, tier)}（已完成 {run.rounds} 轮）")
                            return False
                        click_retries += 1
                        click_started = next_backpack_check = now
                        stove.start(current)
                        continue
                    run.stop_reason = "cook_start_no_response"
                    stove.log(f"点击「开始烹饪」后未进入烹饪（可能背包已满或配方不可制作，已完成 {run.rounds} 轮），自动做菜安全停止。")
                    return False

            if deadline_now >= round_deadline:
                run.stop_reason = "round_timeout"
                stove.log(f"等待本轮烹饪结算超时（已完成 {run.rounds} 轮），自动做菜安全停止。")
                return False
            if not left_menu and now - click_started >= t.post_click:
                run.stop_reason = "cook_start_no_response"
                stove.log(f"等待进入烹饪超时（已完成 {run.rounds} 轮），自动做菜安全停止。")
                return False
            stove.wait(rest)

    # ── choosing ingredients ────────────────────────────────────────────
    def _walk_picker(self, visit: Callable[[Observation], bool]) -> bool:
        """From the top of the picker list, page down and call ``visit`` on each page until it
        returns True (True) or the list ends (False)."""
        picker = self._require_picker()
        observation = self._stove.observe()
        for _ in range(MAX_PICKER_PAGES):
            upper = picker.scroll(observation, upward=True)
            if upper is None or upper is observation:
                break
            observation = upper
        for _ in range(MAX_PICKER_PAGES):
            self._check_stop()
            if visit(observation):
                return True
            following = picker.scroll(self._stove.observe())
            if following is None:
                return False
            observation = following
        return False

    def _slot_center(self, observation: Observation, index: int) -> tuple[int, int] | None:
        slots = sorted((slot.center for slot in self._stove.slots(observation, "gold").slots), key=lambda c: c[1])
        return slots[index] if index < len(slots) else None

    def prepare_slot(self, plan: SlotPlan, want: int, max_rank: int = 3,
                     need: tuple[int, int] | None = None, max_stars: int = 3, *,
                     uses: int = 1, budget: dict[str, int] | None = None) -> tuple[int, str | None]:
        """Make the slot of ``plan`` hold ``want`` units of its chosen ingredient, from the cooking
        screen back to it. Returns (units in the slot, None) or (0, why not, user-facing).

        When the slot already shows the ingredient and the one stack it was filled from still
        holds a round, the game refills from that stack: nothing to do. Otherwise, as players do
        it, in the slot's list: read every stack of the ingredient with its count, take as usable
        the stacks within ``max_rank`` and ``max_stars`` less what the choice's ``keep`` leaves of
        all of them, refuse when ``need`` (units, portions) is more than that (the game would
        quietly mix in another ingredient and still show this one), take the game's choice out
        with its badge ``−``, then click the stacks with the fewest stars first and ``+`` up to
        ``want``, never past the usable units.

        ``uses`` is how many slots of the dish the ingredient is chosen for: a slot then takes at
        most its share of the usable units. ``budget`` holds the usable units read for each
        ingredient in this round: the first of its slots reads them, and the others go by that
        count, since a list that shows what is left drops once the first slot is filled."""
        stove, picker = self._stove, self._picker
        choice = plan.choice
        if picker is None:
            return 0, "缺少食材图标，无法指定食材"
        observation = stove.observe()
        centers = self._slot_centers(observation)
        if choice.index >= len(centers):
            return 0, f"没有找到第 {choice.index + 1} 个食材槽"
        center = centers[choice.index]
        others = [c for i, c in enumerate(centers) if i != choice.index]
        held = picker.slot_icon(observation, center, choice.candidates)
        _, placed = self._read_placed(center)
        if placed is None:
            return 0, f"读不到第 {choice.index + 1} 个槽位的数量"
        if (plan.stack is not None and plan.left >= want and placed >= want
                and held.sure and held.name == choice.name):
            return want, None
        if placed > 0 and (not held.sure or held.name is None):
            return 0, f"认不出第 {choice.index + 1} 个槽位里现在的食材"
        picker.click(center, delay=0.4)
        for _ in range(4):
            if picker.is_open(stove.observe()):
                break
            stove.wait(0.25)
        else:
            return 0, "点开食材槽后没有出现食材列表"
        problem, units = self._swap(plan, center, others, held.name if placed > 0 else None, want, max_rank, need,
                                    max_stars, uses=uses, budget=budget)
        if problem is not None:
            picker.diagnostic(f"指定食材：{problem}", stove.observe(),
                              {"slot": choice.index, "want": choice.name, "count": want, "held": held.name,
                               "stock": plan.stock})
        picker.back(stove.observe())
        for _ in range(4):
            stove.wait(0.3)
            back = stove.observe()
            if not picker.is_open(back) and stove.button(back) is not None:
                break
        else:
            return 0, problem or "没能从食材列表回到烹饪界面"
        return (0, problem) if problem is not None else (units, None)

    def slot_matches(self, plan: SlotPlan) -> bool:
        """The cooking screen shows the chosen ingredient in the plan's slot."""
        picker = self._picker
        if picker is None:
            return False
        observation = self._stove.observe()
        centers = self._slot_centers(observation)
        if plan.choice.index >= len(centers):
            return False
        icon = picker.slot_icon(observation, centers[plan.choice.index], plan.choice.candidates)
        return icon.sure and icon.name == plan.choice.name

    def _require_picker(self) -> IngredientPicker:
        assert self._picker is not None
        return self._picker

    def _slot_centers(self, observation: Observation) -> list[tuple[int, int]]:
        return sorted((slot.center for slot in self._stove.slots(observation, "gold").slots), key=lambda c: c[1])

    def _read_placed(self, center: tuple[int, int]) -> tuple[Observation, int | None]:
        """Units in the slot: its ``placed/portions`` text, and 0 for an empty slot (dark, no text)."""
        stove, picker = self._stove, self._require_picker()
        for _ in range(2):
            observation = stove.observe()
            counts = picker.slot_counts(observation, center)
            if counts is not None:
                return observation, counts[0]
            if picker.slot_empty(observation, center):
                return observation, 0
            stove.wait(0.2)
        return observation, None

    def _swap(self, plan: SlotPlan, center: tuple[int, int], others: Sequence[tuple[int, int]], held: str | None,
              want: int, max_rank: int, need: tuple[int, int] | None,
              max_stars: int = 3, *, uses: int = 1, budget: dict[str, int] | None = None) -> tuple[str | None, int]:
        """In the slot's list: survey, refuse a short stock, take the game's choice out, fill.
        Each step works under the ingredient's own tab (shorter than 全部), and falls back to
        全部 when the tab does not show it."""
        choice, picker = plan.choice, self._require_picker()
        shown: list[int | None] = [None]

        def show(tab: int) -> bool:
            if shown[0] == tab:
                return True
            if picker.show_tab(tab):
                shown[0] = tab
                return True
            return tab != 0 and show(0)

        tab = choice.tab(choice.name)
        if not show(tab):
            return "食材列表没能切换分类", 0
        stacks = self._survey(choice)
        if not stacks and shown[0] != 0 and show(0):
            stacks = self._survey(choice)
        tab = shown[0] if shown[0] is not None else 0
        if not stacks:
            return f"食材列表里没有找到「{choice.name}」", 0
        # Stars bound only the stock counted and the stacks clicked; a stack without stars reads 0.
        allowed = sorted((stack for stack in stacks if stack[1] <= max_rank and stack[0] <= max_stars),
                         key=lambda stack: (stack[0], stack[1]))
        scope = "品质范围" if max_stars >= 3 else "品质和星级范围"
        if not allowed:
            return f"「{choice.name}」只有超出{scope}的", 0
        counts = [stack[2] for stack in allowed]
        if any(count is None for count in counts):
            return f"读不清「{choice.name}」的库存数量", 0
        in_range = plan.stock = sum(count for count in counts if count is not None)
        total: int | None = None
        if choice.keep > 0:
            # The reserve counts every stack, those outside the quality and star range too. A stack
            # missed by the survey only lowers the total, so the slot gets less, never more.
            if any(stack[2] is None for stack in stacks):
                return f"读不清「{choice.name}」每一格的库存数量，无法核对要保留的 {choice.keep} 个", 0
            total = sum(stack[2] or 0 for stack in stacks)
            plan.stock = max(0, min(in_range, total - choice.keep))
        reserved = total is not None and plan.stock < in_range
        if budget is not None:
            # The round's first read of this ingredient counts for all its slots (see prepare_slot).
            plan.stock = budget.setdefault(choice.name, plan.stock)
        if need is not None and plan.stock < need[0]:
            portions = f"{need[1]} 份" + (f"（需 {need[0]} 个）" if need[0] != need[1] else "")
            if reserved:
                return (f"「{choice.name}」共 {total} 个，要保留 {choice.keep} 个，只能用 {plan.stock} 个，"
                        f"不够还要做的 {portions}；指定食材时不做超出可用数量的份数"), 0
            return (f"「{choice.name}」在{scope}内只有 {plan.stock} 个，不够还要做的 {portions}；"
                    "指定食材时不做超出库存的份数"), 0
        if reserved and plan.stock <= 0:
            return f"「{choice.name}」共 {total} 个，要保留 {choice.keep} 个，没有可以用的了", 0
        share = plan.stock // max(1, uses)
        if share <= 0:
            usable = f"只能用 {plan.stock} 个" if reserved else f"在{scope}内只有 {plan.stock} 个"
            slots = f"，{uses} 格都用它" if uses > 1 else ""
            return f"「{choice.name}」{usable}{slots}，不够做 1 份", 0
        if held is not None:
            if not show(choice.tab(held)):
                return "食材列表没能切换分类", 0
            problem = self._take_out(center, others, held, choice.candidates)
            if problem is not None and shown[0] != 0 and show(0):
                problem = self._take_out(center, others, held, choice.candidates)
            if problem is not None:
                return problem, 0
        if not show(tab):
            return "食材列表没能切换分类", 0
        units, used = self._fill(center, choice, min(want, share), allowed)
        if not units:
            return f"没能把「{choice.name}」放进槽位", 0
        if len(used) == 1:
            plan.stack, plan.left = (used[0][0], used[0][1]), used[0][2] or 0
        else:
            plan.stack, plan.left = None, 0
        return None, units

    def _survey(self, choice: SlotChoice) -> list[tuple[int, int, int | None]]:
        """Every stack of the chosen ingredient as (stars, rank, count), top to bottom. Its stacks
        sit together in the list, so the walk stops at the first page past them."""
        picker = self._require_picker()
        stacks: list[tuple[int, int, int | None]] = []

        def visit(observation: Observation) -> bool:
            found = [cell for cell in picker.cells(observation, {choice.name}, choice.candidates, counts=True)
                     if cell.name == choice.name]
            for cell in found:
                key = (cell.stars, cell.rank, cell.count)
                if key not in stacks:
                    stacks.append(key)
            return bool(stacks) and not found

        self._walk_picker(visit)
        return stacks

    def _take_out(self, center: tuple[int, int], others: Sequence[tuple[int, int]], held: str,
                  accepts: Sequence[str]) -> str | None:
        """Take every unit out of the active slot through the badges of ``held``'s stacks."""
        picker = self._require_picker()
        problem: list[str] = []

        def visit(observation: Observation) -> bool:
            observation, placed = self._read_placed(center)
            if placed is None:
                problem.append("读不到槽位里的数量")
                return True
            if placed == 0:
                return True
            # The badge covers a corner of its stack's icon: name such a stack by a whole-icon match.
            mine = []
            for minus, stack in picker.badges(observation):
                guess = picker.slot_icon(observation, stack, accepts)
                if guess.name == held and guess.score >= 0.6 and guess.margin >= 0.04:
                    mine.append(minus)
            for minus in mine:
                # The cursor stays on the badge after a click and can hide it: keep clicking the
                # same point while the active slot's count goes down.
                for _ in range(MAX_BATCH + 1):
                    before = placed
                    others_before = [picker.slot_counts(observation, other) for other in others]
                    picker.click(minus)
                    observation, placed = self._read_placed(center)
                    if placed is None:
                        problem.append("读不到槽位里的数量")
                        return True
                    if placed == 0:
                        return True
                    if placed < before:
                        continue
                    if any(old is not None and new is not None and new[0] < old[0] for old, new in
                           zip(others_before, (picker.slot_counts(observation, other) for other in others))):
                        problem.append(f"「{held}」也放在别的槽位里，减少的是别的槽位")
                        return True
                    break  # this stack holds none of the active slot's units
            return False

        self._walk_picker(visit)
        if problem:
            return problem[0]
        _, placed = self._read_placed(center)
        return None if placed == 0 else f"没能把「{held}」从槽位里拿出来"

    def _fill(self, center: tuple[int, int], choice: SlotChoice, count: int,
              stacks: Sequence[tuple[int, int, int | None]]) -> tuple[int, list[tuple[int, int, int | None]]]:
        """Click the stacks in order and ``+`` until the slot holds ``count``. Returns the units in
        the slot and the stacks that gave some."""
        picker = self._require_picker()
        used: list[tuple[int, int, int | None]] = []
        for stack in stacks:
            _, placed = self._read_placed(center)
            if placed is not None and placed >= count:
                break
            if not stack[2]:
                continue

            def visit(observation: Observation, stack: tuple[int, int, int | None] = stack) -> bool:
                same = [cell for cell in picker.cells(observation, {choice.name}, choice.candidates, counts=True)
                        if cell.name == choice.name and (cell.stars, cell.rank) == stack[:2]]
                # Two stacks can share stars and quality; their counts tell them apart.
                for cell in sorted(same, key=lambda cell: cell.count != stack[2])[:1]:
                    _, held = self._read_placed(center)
                    if held is None or held >= count:
                        return True
                    before = held
                    picker.click(cell.center, delay=0.35)
                    fresh, held = self._read_placed(center)
                    bar = picker.popup(fresh)
                    for _ in range(MAX_BATCH):
                        if held is None or held >= count or bar is None:
                            break
                        step = held
                        picker.click(bar.plus)
                        _, held = self._read_placed(center)
                        if held == step:
                            break  # this stack has no more
                    if held is not None and held > before:
                        used.append(stack)
                    return True
                return False

            self._walk_picker(visit)
        _, placed = self._read_placed(center)
        return placed or 0, used

    def cook(self, *, max_rounds: int = 0, max_portions: int = 0, max_quality: str = "blue", max_stars: int = 3,
             auto_max: bool = True,
             stop_when_daily_full: bool = False, screenshots: Path | None = None, mask_uid: bool = True,
             progress: Callable[[CookRun], None] | None = None, wait_for_menu: bool = True,
             choices: Sequence[SlotChoice] = ()) -> CookRun:
        """Cook the selected dish. ``max_portions`` counts dishes: each round is set to at most 5
        and the last to what is left. ``max_rounds`` counts clicks of 开始烹饪. 0 means no limit.
        ``max_stars`` (1 to 3) bounds the stacks of chosen ingredients and the stock counted for
        them, and each choice's ``keep`` is taken off that stock; the game's own choice in the
        other slots is left as it is, and so bound by neither."""
        stove = self._stove
        run = CookRun()
        if not stove.ready:
            stove.log("缺少自动做菜识别模板（resource/image/cooking/cook_*.png），任务无法启动。")
            run.stop_reason = "missing_templates"
            return run
        tier = normalize_cook_max_quality(max_quality)
        plans = [SlotPlan(choice) for choice in choices]
        uses = {name: sum(1 for plan in plans if plan.choice.name == name) for name in {p.choice.name for p in plans}}
        for plan in plans:
            plan.shared = uses[plan.choice.name] > 1  # one stack feeds two slots: refill through the list
        cooked = 0  # portions cooked in this call, counted for the stock limit
        stock_limit: int | None = None  # portions the chosen ingredients allow, without a portion target
        if wait_for_menu and not self._wait_for_menu(run, tier, screenshots, mask_uid):
            return run
        while True:
            self._check_stop()
            if max_rounds > 0 and run.rounds >= max_rounds:
                run.stop_reason = "max_rounds_reached"
                break
            if max_portions > 0 and run.portions >= max_portions:
                run.stop_reason = "portions_reached"
                break
            want = min(MAX_BATCH, max_portions - run.portions) if max_portions > 0 else None
            if plans:
                prepared, want = self._prepare_choices(run, plans, tier, max_portions, cooked, stock_limit,
                                                       stop_when_daily_full, max_stars)
                if prepared is not None and stock_limit is None and max_portions <= 0:
                    stock_limit = _stock_limit(plans)
            else:
                prepared = self._prepare(run, tier, auto_max, stop_when_daily_full, want)
            if prepared is None:
                break
            button, batch = prepared
            if plans and not all(self.slot_matches(plan) for plan in plans):
                # Checked right before every start: the cooking screen must show the chosen ones.
                run.stop_reason = "ingredient_choice_failed"
                run.notes.append("开火前槽位里的食材和指定的不一致")
                stove.log(f"开火前发现槽位里的食材和指定的不一致，这道菜不再继续做（已完成 {run.rounds} 轮）。")
                break
            if not self._round(run, button, tier, screenshots, mask_uid):
                break
            done = batch if batch is not None else (want or 0)
            cooked += done
            for plan in plans:
                plan.left -= done
            if want is not None:
                run.portions += done
            if progress is not None:
                progress(run)
        return run

    def _prepare_choices(self, run: CookRun, plans: Sequence[SlotPlan], tier: str, max_portions: int, cooked: int,
                         stock_limit: int | None, daily_full_stops: bool, max_stars: int = 3
                         ) -> tuple[tuple[CookStartButton, int | None] | None, int | None]:
        """One round with chosen ingredients: fill each chosen slot (refusing more portions than
        the stock holds), set the batch to what they hold, then the usual slot checks. Returns
        (what ``_prepare`` returns, the batch asked for)."""
        stove = self._stove
        max_rank = QUALITY_RANK[tier]
        if max_portions > 0:
            left = max_portions - run.portions
        elif stock_limit is not None:
            left = stock_limit - cooked
        else:
            left = MAX_BATCH
        if left <= 0:
            run.stop_reason = "ingredients_exhausted"
            stove.log(f"指定的食材已用完（共完成 {run.rounds} 轮）。")
            return None, None
        want = min(MAX_BATCH, left)
        units = []
        budget: dict[str, int] = {}  # usable units read this round, by ingredient
        for plan in plans:
            uses = _uses(plans, plan)
            need = (left * uses, left) if max_portions > 0 else None
            if plan.shared:
                plan.stack = None
            placed, problem = self.prepare_slot(plan, want, max_rank, need, max_stars, uses=uses, budget=budget)
            if problem is not None:
                run.stop_reason = "ingredient_choice_failed"
                run.notes.append(problem)
                stove.log(f"指定食材没有完成：{problem}。这道菜不再继续做（已完成 {run.rounds} 轮）。")
                return None, None
            units.append(placed)
        batch = min([want, *units])
        if max_portions <= 0 and stock_limit is None:
            # The first round: no more than the stock read allows, before the batch is set.
            batch = min(batch, _stock_limit(plans))
        if batch <= 0:
            run.stop_reason = "ingredients_exhausted"
            return None, None
        return self._prepare(run, tier, False, daily_full_stops, batch), batch


def _uses(plans: Sequence[SlotPlan], plan: SlotPlan) -> int:
    """How many of the dish's slots ``plan``'s ingredient is chosen for."""
    return sum(1 for other in plans if other.choice.name == plan.choice.name)


def _stock_limit(plans: Sequence[SlotPlan]) -> int:
    """Portions the chosen ingredients allow, from the stock read for them: each portion takes
    one unit from every slot it is chosen for."""
    return min((plan.stock or 0) // _uses(plans, plan) for plan in plans)
