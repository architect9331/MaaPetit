"""家具染色: what one picture shows on each dyeing screen, and the whole dye loop over drawn screens.

The pictures are drawn here to the same geometry as the game's 16:10 fullscreen (1280x794 uniform picture,
720 high normalized frame), so L1's ``uniform()`` scaling and every coordinate the clicks are aimed at are
exercised as they are in play.
"""

from __future__ import annotations

from contextlib import contextmanager
import unittest

import cv2
import numpy as np

from maapetit.agent.dyeing import vision as V
from maapetit.agent.dyeing.l2.dye import DyeVision
from maapetit.agent.dyeing.l3.dye import DyeMacros
from maapetit.agent.dyeing.l4.dye_furniture import DyePlan, dye_furniture_task
from maapetit.agent.layers.l1 import Command, Observation, Sent, TextHit

W, H = 1280, 794
SCALES = (1.0, 720 / H)  # a 16:10 fullscreen capture normalized to 1280x720
GOLD = (209, 177, 116)  # golden backdrop, RGB
DARK = (64, 62, 55)
CREAM = (238, 236, 226)
TEAL = (136, 184, 184)
SCENE = (150, 140, 125)
BLOCK = (150, 130, 110)
RIM = (0, 0, 0)  # filled in below from HSV


def _bgr(rgb: tuple[int, int, int]) -> tuple[int, int, int]:
    return rgb[2], rgb[1], rgb[0]


def _hsv_bgr(hue: int, saturation: int, value: int) -> tuple[int, int, int]:
    pixel = np.uint8([[[hue, saturation, value]]])
    return tuple(int(c) for c in cv2.cvtColor(pixel, cv2.COLOR_HSV2BGR)[0, 0])


RIM = _hsv_bgr(24, 180, 240)  # golden outline of a chosen colour block and of the lit dye button


def _fill(rgb: tuple[int, int, int]) -> np.ndarray:
    return np.full((H, W, 3), _bgr(rgb), np.uint8)


def dye_picture(selected: int | None, *, shift: int = 0, toast: bool = False) -> np.ndarray:
    """The dye screen: dark panel on the right, eight blocks (``selected`` outlined in gold), 确认 below.

    ``toast`` draws the dark pill the game shows at the top centre when 确认 did nothing (no dye coins).
    """
    frame = _fill(GOLD)
    left, top = 916 + shift, 165
    cv2.rectangle(frame, (left, top), (left + 327, top + 509), _bgr(DARK), -1)
    panel = V.Panel(V.Box(left, top, 328, 510))
    for index in range(V.BLOCK_COUNT):
        x, y = panel.block(index)
        cv2.circle(frame, (x, y), 20, _bgr(BLOCK), -1)
        if index == selected:
            cv2.circle(frame, (x, y), 24, RIM, 5)
    cv2.rectangle(frame, (975 + shift, 719), (1185 + shift, 769), _bgr(DARK), -1)
    if toast:
        cv2.rectangle(frame, (528, 161), (752, 207), _bgr(DARK), -1)
    return frame


def modal_picture() -> np.ndarray:
    frame = _fill((160, 145, 110))
    cv2.rectangle(frame, (392, 269), (887, 526), _bgr(CREAM), -1)
    cv2.rectangle(frame, (424, 465), (632, 514), _bgr(DARK), -1)
    cv2.rectangle(frame, (647, 465), (855, 514), _bgr(DARK), -1)
    return frame


def result_picture() -> np.ndarray:
    frame = _fill(GOLD)
    cv2.rectangle(frame, (955, 659), (1184, 708), _bgr(DARK), -1)
    return frame


def backpack_picture(selected: bool) -> np.ndarray:
    frame = _fill(SCENE)
    cv2.rectangle(frame, (856, 15), (1200, 700), _bgr((228, 226, 203)), -1)
    for x, y in ((938, 79), (1007, 83), (1077, 88), (1147, 93)):
        cv2.circle(frame, (x, y), 27, _bgr(TEAL), -1)
    if selected:
        cv2.rectangle(frame, (621, 514), (842, 567), _bgr(DARK), -1)
        cv2.rectangle(frame, (614, 507), (849, 574), RIM, 4)
    return frame


def cut_picture() -> np.ndarray:
    return np.zeros((H, W, 3), np.uint8)


class Pictures(unittest.TestCase):
    def test_the_dye_screen_shows_panel_choice_and_confirm(self):
        frame = dye_picture(2)
        panel = V.find_panel(frame)
        self.assertIsNotNone(panel)
        self.assertEqual(panel.box, V.Box(916, 165, 328, 510))
        self.assertEqual(V.selected_block(frame, panel), 2)
        self.assertEqual(V.find_confirm(frame, panel).center, (1080, 744))
        # The dye screen's own 确认 is not the 收下 of the result page (which is looked for only without a panel).
        self.assertIsNone(V.find_modal(frame))

    def test_every_block_can_be_told_apart_from_the_others(self):
        for chosen in range(V.BLOCK_COUNT):
            frame = dye_picture(chosen)
            panel = V.find_panel(frame)
            self.assertEqual(V.selected_block(frame, panel), chosen)

    def test_no_choice_yet_reads_as_none(self):
        panel = V.find_panel(dye_picture(None))
        self.assertIsNone(V.selected_block(dye_picture(None), panel))

    def test_a_sliding_panel_is_recognised_wherever_it_is(self):
        for shift in (14, 28):
            frame = dye_picture(4, shift=shift)
            panel = V.find_panel(frame)
            self.assertIsNotNone(panel, shift)
            self.assertEqual(V.selected_block(frame, panel), 4)
            self.assertEqual(V.find_confirm(frame, panel).center, (1080 + shift, 744))

    def test_the_modal_shows_its_apply_button_on_the_right(self):
        modal = V.find_modal(modal_picture())
        self.assertIsNotNone(modal)
        self.assertEqual(modal.apply, (751, 490))
        self.assertEqual(modal.box, V.Box(392, 269, 496, 258))

    def test_the_result_page_shows_collect_and_no_panel(self):
        frame = result_picture()
        self.assertIsNone(V.find_panel(frame))
        self.assertEqual(V.find_result_button(frame).center, (1070, 684))

    def test_the_backpack_shows_its_cards_and_a_lit_dye_button_only_when_chosen(self):
        idle, chosen = backpack_picture(False), backpack_picture(True)
        self.assertEqual(len(V.find_cards(idle)), 4)
        self.assertEqual(V.top_row(V.find_cards(chosen)), ((938, 79), (1007, 83), (1077, 88), (1147, 93)))
        self.assertIsNone(V.find_dye_button(idle))
        self.assertEqual(V.find_dye_button(chosen).center, (732, 541))

    def test_a_toast_pill_is_told_apart_from_the_rest_of_the_dye_screen(self):
        self.assertIsNone(V.find_toast(dye_picture(2)))
        self.assertEqual(V.find_toast(dye_picture(2, toast=True)), V.Box(528, 161, 225, 47))
        # Still found when the panel sits in its other place, and never on the modal or the backpack.
        self.assertEqual(V.find_toast(dye_picture(5, shift=28, toast=True)), V.Box(528, 161, 225, 47))
        self.assertIsNone(V.find_toast(modal_picture()))
        self.assertIsNone(V.find_toast(backpack_picture(True)))

    def test_cutscene_black_shows_none_of_the_screens(self):
        frame = cut_picture()
        self.assertIsNone(V.find_panel(frame))
        self.assertIsNone(V.find_modal(frame))
        self.assertEqual(V.find_cards(frame), ())
        self.assertIsNone(V.find_result_button(frame))


class Game:
    """A drawn game whose screens follow each other as clicks land, with L1's ``Command`` answers."""

    def __init__(self, start: tuple = ("bp", False), *, accept_card: bool = True,
                 accept_confirm: bool = True, accept_apply: bool = True, paying_confirms: int | None = None,
                 toast_words: str = "当前色彩罐头数量不足"):
        self.current: tuple = start
        self.pending: list[tuple] = []
        self.clock = 0.0
        self.stopped = False
        self.accept_card, self.accept_confirm, self.accept_apply = accept_card, accept_confirm, accept_apply
        # None: every 确认 brings the modal. N: only the first N do; after that the coins ran out and
        # 确认 only shows the toast while the screen stays as it was.
        self.paying_confirms = paying_confirms
        self.paid = 0
        self.toast_words = toast_words  # what the OCR reads on the toast pill; "" = unreadable
        self.clicks: list[tuple[int, int]] = []
        self.presses: list[str] = []
        self.logs: list[str] = []
        self.selected = 5
        self.chosen: list[int] = []
        self.collected = 0
        self._ready: dict[tuple, np.ndarray] = {}

    # ── what shows ──────────────────────────────────────────────────────
    def _uniform(self, key: tuple) -> np.ndarray:
        if key not in self._ready:
            kind = key[0]
            if kind == "dye":
                picture = dye_picture(key[1], shift=key[2], toast=len(key) > 3 and bool(key[3]))
            elif kind == "modal":
                picture = modal_picture()
            elif kind == "result":
                picture = result_picture()
            elif kind == "bp":
                picture = backpack_picture(key[1])
            else:  # black, cut
                picture = cut_picture()
            self._ready[key] = cv2.resize(picture, (W, 720), interpolation=cv2.INTER_AREA)
        return self._ready[key]

    def observe(self) -> Observation:
        if self.pending:
            self.current = self.pending.pop(0)
        return Observation(self._uniform(self.current).copy(), SCALES)

    def shows_skip(self, _observation: Observation) -> bool:
        return self.current[0] == "cut"

    # ── Task / BasicOps ─────────────────────────────────────────────────
    def now(self) -> float:
        return self.clock

    def wait(self, seconds: float) -> None:
        self.clock += seconds

    def log(self, text: str) -> None:
        self.logs.append(text)

    @contextmanager
    def overlay(self):
        yield lambda *args, **kwargs: None

    def click(self, x: int, y: int, *, post_delay: float = 0.45, basis: Observation | None = None) -> Command:
        self.clock += post_delay
        ux, uy = x, y / SCALES[1]
        self.clicks.append((round(ux), round(uy)))
        self._dispatch(ux, uy)
        return Command(Sent.SENT)

    def read(self, image: np.ndarray, roi: tuple[int, int, int, int], **options) -> list[TextHit]:
        if len(self.current) > 3 and self.current[3] and self.toast_words:
            return [TextHit(self.toast_words, 0.99, None)]
        return []

    def press(self, key: int | str, *, post_delay: float = 0.08) -> Command:
        self.clock += post_delay
        self.presses.append(str(key))
        kind = self.current[0]
        if kind == "cut":
            segment = self.current[1]
            self.current = ("cut", 2) if segment == 1 else ("result",)
        return Command(Sent.SENT)

    # ── what a click does ───────────────────────────────────────────────
    def _dispatch(self, x: float, y: float) -> None:
        kind = self.current[0]
        if kind == "bp":
            if y < 200 and x > 850:
                if self.accept_card:
                    self.current = ("bp", True)
            elif 480 < y < 600 and 600 < x < 900 and self.current[1]:
                self.pending = [("dye", self.selected, 28), ("dye", self.selected, 0)]
        elif kind == "dye":
            shift = self.current[2]
            if y < 400:
                panel = V.Panel(V.Box(916 + shift, 165, 328, 510))
                for index in range(V.BLOCK_COUNT):
                    cx, cy = panel.block(index)
                    if abs(x - cx) <= 45 and abs(y - cy) <= 55:
                        self.selected = index
                        self.chosen.append(index)
                        self.current = ("dye", index, 0)
                        return
            elif y > 690 and self.accept_confirm:
                if self.paying_confirms is not None and self.paid >= self.paying_confirms:  # coins ran out
                    self.current = ("dye", self.selected, 0, True)
                else:
                    self.paid += 1
                    self.pending = [("black",), ("modal",)]
        elif kind == "modal":
            if 430 < y < 540:
                if x > 640 and self.accept_apply:
                    self.current = ("black",)
                    self.pending = [("cut", 1)]
                elif x <= 640:
                    self.current = ("dye", self.selected, 0)
        elif kind == "result":
            if y > 600 and x > 900:
                self.collected += 1
                self.current = ("bp", False)


def play(params: dict, start: tuple = ("bp", False), **options) -> tuple[bool, DyeMacros, Game]:
    game = Game(start, **options)
    vision = DyeVision(game)
    vision.skip_showing = game.shows_skip  # the [Esc] 跳过 badge is drawn as a flag on the cutscene screen
    macros = DyeMacros(vision)
    return dye_furniture_task(macros, params), macros, game


class DyeingTask(unittest.TestCase):
    def test_plan_reads_the_count_and_refuses_anything_else(self):
        self.assertEqual(DyePlan.parse({"count": 3}), DyePlan(3))
        self.assertEqual(DyePlan.parse({"count": 999}), DyePlan(999))
        self.assertEqual(DyePlan.parse({}), DyePlan(1))
        for bad in ({"count": 0}, {"count": 1000}, {"count": "3"}, {"count": True}, {"bogus": 1}, {"count": 1, "extra": 2}):
            with self.subTest(bad), self.assertRaises(ValueError):
                DyePlan.parse(bad)

    def test_a_bad_setting_stops_before_anything_is_clicked(self):
        for bad in ({"count": 0}, {"bogus": 1}):
            with self.subTest(bad):
                ok, macros, game = play(bad)
                self.assertFalse(ok)
                self.assertEqual((macros.done, game.clicks), (0, []))
                self.assertIn("未开始", game.logs[0])

    def test_three_dyes_rotate_the_colour_and_pick_the_furniture_again_after_each(self):
        ok, macros, game = play({"count": 3})
        self.assertTrue(ok, game.logs)
        self.assertEqual((macros.done, game.collected, len(game.chosen)), (3, 3, 3))
        # A different colour every round, never the one outlined when the screen came up.
        self.assertEqual(len(set(game.chosen)), 3)
        self.assertNotIn(5, game.chosen)
        # After each 收下 the backpack comes back and the top-left card is clicked before 染色 again.
        cards = [index for index, (x, y) in enumerate(game.clicks) if y < 200]
        self.assertEqual(len(cards), 3)
        self.assertEqual(len(game.presses), 6)  # two cutscene segments skipped every round, and only there
        self.assertIn("共染色 3 次", game.logs[-1])

    def test_a_toast_instead_of_the_modal_stops_at_once_and_never_clicks_确认_again(self):
        for words in ("当前色彩罐头数量不足", ""):  # as read, or unreadable: the pill alone still stops the run
            with self.subTest(words=words):
                ok, macros, game = play({"count": 1}, paying_confirms=0, toast_words=words)
                self.assertFalse(ok)
                self.assertEqual((macros.done, game.collected), (0, 0))
                confirms = [click for click in game.clicks if click[1] > 690]
                self.assertEqual(len(confirms), 1)  # one 确认, one look at the toast, stop
                self.assertIn("当前色彩罐头数量不足", game.logs[-1])
                self.assertIn("染色币", game.logs[-1])
                self.assertIn("已完成 0 次", game.logs[-1])
                self.assertLess(game.clock, 6)  # no waiting out the modal timeout again and again

    def test_running_out_of_coins_after_some_dyes_keeps_what_was_done_and_says_why(self):
        ok, macros, game = play({"count": 3}, paying_confirms=1)
        self.assertFalse(ok)
        self.assertEqual((macros.done, game.collected, game.paid), (1, 1, 1))
        confirms = [click for click in game.clicks if click[1] > 690]
        self.assertEqual(len(confirms), 2)  # the round that worked, and the one that met the toast
        self.assertIn("已完成 1 次", game.logs[-1])
        self.assertIn("染色币", game.logs[-1])
        self.assertEqual(len(game.presses), 2)  # only the cutscene of the round that worked

    def test_a_chosen_furniture_with_a_lit_button_is_used_directly(self):
        ok, macros, game = play({"count": 1}, start=("bp", True))
        self.assertTrue(ok, game.logs)
        self.assertEqual(game.clicks[0], (732, 541))  # 染色, no card clicked
        self.assertEqual((macros.done, game.collected), (1, 1))

    def test_a_confirm_that_opens_nothing_fails_and_says_why(self):
        ok, macros, game = play({"count": 1}, accept_confirm=False)
        self.assertFalse(ok)
        self.assertEqual(macros.done, 0)
        self.assertIn("是否应用当前染色方案", game.logs[-1])

    def test_an_apply_that_does_nothing_fails_on_the_stuck_modal(self):
        ok, macros, game = play({"count": 1}, start=("bp", True), accept_apply=False)
        self.assertFalse(ok)
        self.assertEqual(macros.done, 0)
        self.assertIn("确认弹窗", game.logs[-1])
        self.assertLess(game.clock, 20)  # gives up on the stuck modal instead of waiting out the cutscene limit

    def test_a_card_without_a_lit_button_fails(self):
        ok, macros, game = play({"count": 1}, accept_card=False)
        self.assertFalse(ok)
        self.assertEqual(game.collected, 0)
        self.assertIn("染色", game.logs[-1])

    def test_starting_on_another_screen_fails_with_what_to_do(self):
        ok, macros, game = play({"count": 1}, start=("black",))
        self.assertFalse(ok)
        self.assertEqual(game.clicks, [])
        self.assertIn("背包", game.logs[-1])


if __name__ == "__main__":
    unittest.main()
