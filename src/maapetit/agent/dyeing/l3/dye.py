"""L3 macros for 家具染色: bring up the dye screen, dye the chosen furniture once, come back for the next time.

One dyeing round, on the dye screen:

1. pick a colour block other than the one outlined in gold now, among the blocks the furniture has
   (the colours simply rotate 0..7, so every round really changes the colour);
2. click 确认; the 是否应用当前染色方案？ card comes up;
3. click 应用; through the cutscene, press the skip key whenever the [Esc] 跳过 badge shows, until the
   all-gold success page with 收下 shows;
4. click 收下; the backpack comes back (or the dye screen again, depending on the game), and the next
   round picks the same furniture again: the grid cell that carried the bright ring when the task
   started. What the task never does is click other cards by guess: a backpack without a chosen
   furniture and a lit 染色 button is reported before anything is clicked.

The task starts on the backpack with a furniture chosen (its cell ringed and a lit 染色 button below
it), so that the cell to pick again after every 收下 is known. Starting on the dye screen is reported
with what to do instead, since no furniture would be recorded for the second round. What the game
shows decides the next step every time; nothing is assumed to have happened because a click was sent.
When something cannot be confirmed the macro fails with what it saw, and ``diagnose`` keeps that picture.
"""

from __future__ import annotations

from maapetit.agent.dyeing.l2.dye import Card, DyeVision, Screen, Target
from maapetit.agent.dyeing.vision import BLOCK_COUNT
from maapetit.agent.layers.l2 import Observation
from maapetit.agent.layers.l2.closed_loop import DetectionFailed
from maapetit.agent.layers.l3.failure import MacroFailed

LOOK_PAUSE = 0.22  # between two looks at a screen that is changing
WAIT_DYE = 8.0  # click 染色 -> dye screen with its panel standing still
WAIT_DETAIL = 4.0  # click a furniture card -> detail card with the lit 染色 button
WAIT_MODAL = 2.5  # click 确认 -> confirmation card
WAIT_RESULT = 45.0  # click 应用 -> success page, skipping cutscenes on the way
WAIT_LEAVE = 8.0  # click 收下 -> backpack (or dye screen) again
REAPPLY_AFTER = 1.6  # the confirmation card still there this long after 应用 was clicked: click it again
SKIP_EVERY = 0.8  # at most one skip press this often
MAX_CLICKS = 3  # tries at one click before giving up


def _describe(screen: Screen) -> str:
    """What the task was looking at, for a failure message."""
    return {
        "dye": "停在染色界面",
        "modal": "停在确认弹窗",
        "result": "停在染色成功页",
        "backpack": "停在背包家具列表",
        "cutscene": "还在过场动画里",
        "unknown": "画面认不出来",
    }[screen.kind]


def _cell(card: Card | None) -> tuple[int, int] | None:
    return None if card is None else (card.row, card.column)


class DyeMacros:
    """L3 for furniture dyeing: one round on the dye screen, and getting back to it after 收下."""

    def __init__(self, vision: DyeVision):
        self._vision, self.task = vision, vision.task
        self._next_block = 0  # the colour block to try next
        self._furniture: tuple[int, int] | None = None  # row and column of the furniture chosen at the start
        self._last: Observation | None = None  # the last picture looked at, kept for a failure diagnostic
        self.done = 0  # dyeing rounds seen through to 收下

    # ── looking and clicking ────────────────────────────────────────────
    def _look(self) -> tuple[Observation, Screen]:
        observation = self._vision.observe()
        self._last = observation
        return observation, self._vision.screen(observation)

    def _click(self, observation: Observation, target: Target, what: str, *, delay: float = 0.45) -> bool:
        """Click ``target``; False when it was gone from the fresh picture, so the caller looks again."""
        try:
            return self._vision.click(observation, target, action=f"点击「{what}」", delay=delay)
        except DetectionFailed as error:
            raise MacroFailed(str(error)) from error

    def _skip(self) -> None:
        try:
            self._vision.skip()
        except DetectionFailed as error:
            raise MacroFailed(str(error)) from error

    def _wait_for(self, what: str, timeout: float, accept) -> tuple[Observation, Screen]:
        """Look again and again until ``accept(observation, screen)``; fail saying what was waited for and what shows."""
        end = self.task.now() + timeout
        while True:
            observation, screen = self._look()
            if accept(observation, screen):
                return observation, screen
            if self.task.now() >= end:
                raise MacroFailed(f"等待{what}超时：{_describe(screen)}。")
            self.task.wait(LOOK_PAUSE)

    def _wait_dye_screen(self, timeout: float) -> tuple[Observation, Screen]:
        """Wait for the dye screen with its colour panel standing still (it slides in when the page opens)."""
        left: list[int] = []

        def settled(_observation: Observation, screen: Screen) -> bool:
            if screen.kind != "dye" or screen.panel is None or screen.confirm is None:
                left.clear()
                return False
            if left and abs(screen.panel.box.x - left[-1]) <= 2:
                return True
            left[:] = [screen.panel.box.x]
            return False

        return self._wait_for("染色界面", timeout, settled)

    def diagnose(self, reason: str) -> None:
        """Keep the last picture seen with why the run stopped (UID-masked by L1)."""
        if self._last is not None:
            self._vision.diagnostic(reason, self._last, {"done": self.done, "furniture": self._furniture})

    # ── the backpack ────────────────────────────────────────────────────
    def _pick_card(self, observation: Observation, card: Card) -> tuple[Observation, Screen] | None:
        """Click the chosen furniture's card and wait for its ring and lit 染色 button; None when they do not come up."""
        if not self._click(observation, Target("card", place=card.centre), "家具", delay=0.5):
            return None
        end = self.task.now() + WAIT_DETAIL
        while True:
            observation, screen = self._look()
            if screen.kind == "backpack" and screen.dye_button is not None and _cell(screen.chosen) == _cell(card):
                return observation, screen
            if screen.kind != "backpack" or self.task.now() >= end:
                return None
            self.task.wait(LOOK_PAUSE)

    def _select_recorded(self, observation: Observation, screen: Screen) -> tuple[Observation, Screen]:
        """On the backpack, make sure the furniture chosen when the task started is the one selected."""
        if self._furniture is None:
            raise MacroFailed("没有记住开始时选中的是哪件家具。请先在背包里选中家具，再重新开始任务。")
        row, column = self._furniture
        target = next((card for card in screen.cards if (card.row, card.column) == (row, column)), None)
        if target is None:
            raise MacroFailed("回到背包后没有看到开始时选中的那件家具（列表位置可能变了）。请保持家具列表在开始时的位置后再试。")
        if screen.dye_button is not None and _cell(screen.chosen) == (row, column):
            return observation, screen
        picked = self._pick_card(observation, target)
        if picked is not None:
            return picked
        raise MacroFailed("点了开始时选中的家具卡片，但下面没有出现亮起的「染色」按钮。请确认选中的家具可以染色后再试。")

    def _enter_dye(self, observation: Observation, screen: Screen) -> tuple[Observation, Screen]:
        """Click the lit 染色 button of the backpack detail card and wait for the dye screen."""
        if screen.dye_button is None:
            raise MacroFailed("没有看到亮起的「染色」按钮。请先在背包里选中一件家具后再试。")
        if not self._click(observation, Target("dye_button"), "染色", delay=0.5):
            raise MacroFailed("点「染色」时按钮消失了，请重新选中家具后再试。")
        try:
            return self._wait_dye_screen(WAIT_DYE)
        except MacroFailed as error:
            raise MacroFailed("点了「染色」后没有等到染色界面出现。请确认染色币足够、游戏窗口在前台后再试。") from error

    # ── the dye screen ──────────────────────────────────────────────────
    def start(self) -> None:
        """From the backpack with a furniture chosen to a settled dye screen; anything else is reported."""
        observation, screen = self._look()
        if screen.kind == "unknown":
            end = self.task.now() + WAIT_DETAIL
            while screen.kind == "unknown" and self.task.now() < end:
                self.task.wait(LOOK_PAUSE)
                observation, screen = self._look()
        if screen.kind == "dye":
            raise MacroFailed("任务需要从背包的家具页签选中家具后再启动：请先退回背包，点选要染色的家具，看到下方亮起「染色」按钮后再试。")
        if screen.kind != "backpack":
            raise MacroFailed("没有看到家具背包：请先打开背包的家具页签，选中一件家具（下方有亮起的「染色」按钮）后再开始。")
        end = self.task.now() + WAIT_DETAIL
        while screen.dye_button is not None and screen.chosen is None and screen.kind == "backpack" and self.task.now() < end:
            self.task.wait(LOOK_PAUSE)
            observation, screen = self._look()
        if screen.kind != "backpack":
            raise MacroFailed(f"开始前背包界面变了：{_describe(screen)}。请回到家具背包并选中一件家具后再试。")
        if screen.dye_button is None:
            raise MacroFailed("背包里还没有选中可染色的家具：请先在背包家具页签点选一件家具，看到下方亮起「染色」按钮后再开始。")
        if screen.chosen is None:
            raise MacroFailed("没有看清背包里当前选中的是哪件家具（选中格应有亮圈）。请把鼠标移开选中格后再试。")
        self._furniture = (screen.chosen.row, screen.chosen.column)
        self._enter_dye(observation, screen)

    def _next_colour(self, current: int | None, blocks: tuple[int, ...]) -> int:
        """The next colour block to click among those the furniture has, never the one chosen now."""
        choices = blocks or tuple(range(BLOCK_COUNT))
        course = tuple(block for block in choices if block != current) or choices
        if len(choices) == 1 and choices[0] == current:
            raise MacroFailed("染色界面只有一个可用的颜色块，没法换成别的颜色。请换一件家具后再试。")
        return min(course, key=lambda block: (block - self._next_block) % BLOCK_COUNT)

    def _choose_colour(self, observation: Observation, screen: Screen) -> tuple[Observation, Screen]:
        """Pick a block other than the one outlined in gold now, and see it outlined."""
        for _ in range(MAX_CLICKS):
            if screen.kind != "dye" or screen.panel is None:
                observation, screen = self._wait_dye_screen(WAIT_DYE)
            panel = screen.panel
            if panel is None:
                continue
            target = self._next_colour(screen.selected, screen.blocks)
            if not self._click(observation, Target("block", index=target), "颜色", delay=0.35):
                observation, screen = self._look()
                continue
            observation, screen = self._look()
            if screen.kind == "dye" and screen.selected == target:
                self._next_block = (target + 1) % BLOCK_COUNT
                return observation, screen
        raise MacroFailed("点了颜色块，但染色界面没有选中它。请确认游戏窗口在前台后再试。")

    def _toast_stop(self, said: str) -> str:
        """Why 确认 did nothing, from the toast pill the game shows: usually the dye coins ran out."""
        if not said:
            return ("点「确认」后游戏弹出提示（多半是染色币不足，如「当前色彩罐头数量不足」），染色没有应用。"
                    "请补足染色币（每次消耗 2 个）后再试。")
        hint = "请补足染色币（每次消耗 2 个）后再试。" if ("不足" in said or "罐头" in said) else "请按提示处理后再试。"
        return f"点「确认」后游戏提示「{said}」，染色没有应用。{hint}"

    def _open_apply(self, observation: Observation, screen: Screen) -> tuple[Observation, Screen]:
        """Click 确认 and wait for the confirmation card; a toast instead of the card (coins ran out) stops at once."""
        for _ in range(MAX_CLICKS):
            if screen.kind != "dye" or screen.confirm is None:
                observation, screen = self._look()
                if screen.kind != "dye" or screen.confirm is None:
                    raise MacroFailed(f"染色界面下方没有看到「确认」按钮：{_describe(screen)}。")
            if not self._click(observation, Target("confirm"), "确认", delay=0.4):
                observation, screen = self._look()
                continue
            end = self.task.now() + WAIT_MODAL
            while True:
                observation, screen = self._look()
                if screen.kind == "modal" and screen.modal is not None:
                    return observation, screen
                if screen.kind == "dye" and screen.toast is not None:
                    raise MacroFailed(self._toast_stop(screen.toast))
                if self.task.now() >= end:
                    break
                self.task.wait(LOOK_PAUSE)
        raise MacroFailed("点了「确认」后没有出现「是否应用当前染色方案？」弹窗，也没有提示。请确认游戏窗口在前台，并保证所选颜色与当前染色不同后再试。")

    def _apply_to_result(self, observation: Observation, screen: Screen) -> tuple[Observation, Screen]:
        """Click 应用 on the confirmation card, skip every cutscene, and stop on the success page."""
        end = self.task.now() + WAIT_RESULT
        clicks = 0
        applied_at: float | None = None
        skipped_at: float | None = None
        while True:
            now = self.task.now()
            if screen.kind == "result" and screen.result is not None:
                return observation, screen
            if screen.kind == "modal" and screen.modal is not None:
                if applied_at is None or (clicks < MAX_CLICKS and now - applied_at >= REAPPLY_AFTER):
                    if self._click(observation, Target("apply"), "应用", delay=0.4):
                        applied_at, clicks = now, clicks + 1
                elif clicks >= MAX_CLICKS and now - applied_at >= REAPPLY_AFTER:
                    raise MacroFailed("点了「应用」后确认弹窗一直没有关闭，染色没有应用成功。请确认游戏窗口在前台后再试。")
            elif screen.kind == "cutscene":
                if skipped_at is None or now - skipped_at >= SKIP_EVERY:
                    self._skip()
                    skipped_at = now
            if self.task.now() >= end:
                raise MacroFailed(f"点了「应用」后一直没有出现染色成功页面：{_describe(screen)}（已过 {WAIT_RESULT:.0f} 秒）。")
            self.task.wait(LOOK_PAUSE)
            observation, screen = self._look()

    def _collect(self, observation: Observation, screen: Screen) -> None:
        """Click 收下 on the success page and wait until the backpack or the dye screen is back."""
        for _ in range(MAX_CLICKS):
            if screen.result is None:
                observation, screen = self._look()
                if screen.result is None:
                    break
            if not self._click(observation, Target("result"), "收下", delay=0.5):
                observation, screen = self._look()
                continue
            end = self.task.now() + WAIT_LEAVE
            while True:
                observation, screen = self._look()
                if screen.kind in ("backpack", "dye"):
                    return
                if self.task.now() >= end:
                    break
                self.task.wait(LOOK_PAUSE)
        raise MacroFailed(f"点了「收下」后没有回到家具背包：{_describe(screen)}。")

    def dye_once(self) -> None:
        """One colouring: from the settled dye screen through 确认, 应用, the cutscene and 收下."""
        observation, screen = self._look()
        if screen.kind != "dye":
            observation, screen = self._wait_dye_screen(WAIT_DYE)
        observation, screen = self._choose_colour(observation, screen)
        observation, screen = self._open_apply(observation, screen)
        observation, screen = self._apply_to_result(observation, screen)
        self._collect(observation, screen)

    def reopen(self) -> None:
        """After 收下: pick the same furniture again on the backpack and open the dye screen; already on it is fine."""
        end = self.task.now() + WAIT_LEAVE
        while True:
            observation, screen = self._look()
            if screen.kind == "backpack":
                observation, screen = self._select_recorded(observation, screen)
                self._enter_dye(observation, screen)
                return
            if screen.kind == "dye":
                self._wait_dye_screen(WAIT_DYE)
                return
            if self.task.now() >= end:
                raise MacroFailed(f"收下染色后没有回到家具背包或染色界面：{_describe(screen)}。")
            self.task.wait(LOOK_PAUSE)


__all__ = ["DyeMacros"]
