"""家具染色: what one picture shows on each dyeing screen, and the whole dye loop over drawn screens.

The pictures are drawn here to the same geometry as the game's 16:10 fullscreen (1280x794 uniform picture,
720 high normalized frame) and its 16:9 window (1280x720 uniform picture), so L1's ``uniform()`` scaling
and every coordinate the clicks are aimed at are exercised as they are in play.
"""

from __future__ import annotations

from contextlib import contextmanager
import unittest

import cv2
import numpy as np

from maapetit.agent.dyeing import vision as V
from maapetit.agent.dyeing.l2.dye import Card, DyeVision, Target
from maapetit.agent.dyeing.l3.dye import DyeMacros
from maapetit.agent.dyeing.l4.dye_furniture import DyePlan, dye_furniture_task
from maapetit.agent.layers.l1 import Command, Observation, Sent, TextHit
from maapetit.agent.shared.backpack_grid import backpack_rows

BASE = (1280, 794)  # 16:10 fullscreen uniform picture
SIZES = (BASE, (1280, 720))  # 16:10 and 16:9
GOLD = (209, 177, 116)  # golden backdrop, RGB
DARK = (64, 62, 55)
CREAM = (238, 236, 226)
TEAL = (136, 184, 184)
WHITE = (232, 236, 238)
PURPLE = (162, 128, 155)
AMBER = (205, 167, 66)
SCENE = (150, 140, 125)
BLOCK = (150, 130, 110)
RING_BGR = (226, 254, 254)  # the bright ring round the selected backpack cell (shared/l2/backpack_panel)
CARDS = ((930, 150), (1000, 154), (1070, 156), (1138, 160))  # first whole row of the furniture grid as found, top left first


def _on_a_card(click: tuple[int, int]) -> bool:
    return any(abs(click[0] - x) <= 2 and abs(click[1] - y) <= 2 for x, y in CARDS)
CARD_FILLS = (TEAL, WHITE, PURPLE, AMBER)  # quality colours: never only the teal one
RIM = (0, 0, 0)  # filled in below from HSV


def _bgr(rgb: tuple[int, int, int]) -> tuple[int, int, int]:
    return rgb[2], rgb[1], rgb[0]


def _hsv_bgr(hue: int, saturation: int, value: int) -> tuple[int, int, int]:
    pixel = np.uint8([[[hue, saturation, value]]])
    return tuple(int(c) for c in cv2.cvtColor(pixel, cv2.COLOR_HSV2BGR)[0, 0])


RIM = _hsv_bgr(24, 180, 240)  # golden outline of a chosen colour block and of the lit dye button


def _fill(rgb: tuple[int, int, int], shape: tuple[int, int] = BASE) -> np.ndarray:
    width, height = shape
    return np.full((height, width, 3), _bgr(rgb), np.uint8)


def _panel_top(shape: tuple[int, int]) -> int:
    return shape[1] - 629  # 165 on the 794 high picture, 91 on the 720 one


def dye_picture(selected: int | None, *, shape: tuple[int, int] = BASE, shift: int = 0, toast: bool = False,
                toast_width: int = 225, blocks: tuple[int, ...] | None = None) -> np.ndarray:
    """The dye screen: dark panel on the right, its colour blocks (``selected`` outlined in gold), 确认 below.

    ``toast`` draws the dark pill the game shows at the top centre when 确认 did nothing (no dye coins).
    """
    width, height = shape
    frame = _fill(GOLD, shape)
    left, top = 916 + shift, _panel_top(shape)
    cv2.rectangle(frame, (left, top), (left + 327, top + 509), _bgr(DARK), -1)
    panel = V.Panel(V.Box(left, top, 328, 510))
    for index in (range(V.BLOCK_COUNT) if blocks is None else blocks):
        x, y = panel.block(index)
        cv2.circle(frame, (x, y), 20, _bgr(BLOCK), -1)
        if index == selected:
            cv2.circle(frame, (x, y), 24, RIM, 5)
    confirm_top = top + 554
    cv2.rectangle(frame, (975 + shift, confirm_top), (1185 + shift, confirm_top + 50), _bgr(DARK), -1)
    if toast:
        pill_top = round(161 * height / BASE[1])
        pill_height = round(47 * height / BASE[1])
        x1 = width // 2 - toast_width // 2
        cv2.rectangle(frame, (x1, pill_top), (x1 + toast_width - 1, pill_top + pill_height - 1), _bgr(DARK), -1)
    return frame


def modal_picture(shape: tuple[int, int] = BASE) -> np.ndarray:
    width, height = shape
    frame = _fill((160, 145, 110), shape)
    top = (height - 256) // 2
    cv2.rectangle(frame, (392, top), (887, top + 257), _bgr(CREAM), -1)
    cv2.rectangle(frame, (424, top + 196), (632, top + 245), _bgr(DARK), -1)
    cv2.rectangle(frame, (647, top + 196), (855, top + 245), _bgr(DARK), -1)
    return frame


def modal_with_one_capsule(shape: tuple[int, int] = BASE) -> np.ndarray:
    width, height = shape
    frame = _fill((160, 145, 110), shape)
    top = (height - 256) // 2
    cv2.rectangle(frame, (392, top), (887, top + 257), _bgr(CREAM), -1)
    cv2.rectangle(frame, (647, top + 196), (855, top + 245), _bgr(DARK), -1)
    return frame


def result_picture(shape: tuple[int, int] = BASE) -> np.ndarray:
    width, height = shape
    frame = _fill(GOLD, shape)
    cv2.rectangle(frame, (955, height - 135), (1184, height - 86), _bgr(DARK), -1)
    return frame


def sliding_out_picture(shape: tuple[int, int] = BASE) -> np.ndarray:
    """The dye screen's panel all but gone off the right edge, 确认 still on screen: not the success page."""
    width, height = shape
    frame = _fill(GOLD, shape)
    top = _panel_top(shape)
    cv2.rectangle(frame, (width - 30, top), (width - 1, top + 509), _bgr(DARK), -1)
    cv2.rectangle(frame, (975, top + 554), (1185, top + 604), _bgr(DARK), -1)
    return frame


def backpack_picture(selected: int | None, shape: tuple[int, int] = BASE) -> np.ndarray:
    width, height = shape
    frame = _fill(SCENE, shape)
    cv2.rectangle(frame, (856, 15), (1200, min(700, height - 1)), _bgr((228, 226, 203)), -1)
    for (x, y), colour in zip(CARDS, CARD_FILLS):
        cv2.circle(frame, (x, y), 27, _bgr(colour), -1)
    if selected is not None:
        cv2.circle(frame, CARDS[selected], 31, RING_BGR, 3)
        # The detail card left of the grid, cream, with its single dark 染色 capsule lit by a golden rim.
        cv2.rectangle(frame, (542, 300), (842, 590), _bgr(CREAM), -1)
        cv2.rectangle(frame, (621, 514), (842, 567), _bgr(DARK), -1)
        cv2.rectangle(frame, (614, 507), (849, 574), RIM, 4)
    return frame


def cut_picture(shape: tuple[int, int] = BASE) -> np.ndarray:
    width, height = shape
    return np.zeros((height, width, 3), np.uint8)


class Pictures(unittest.TestCase):
    def test_the_dye_screen_shows_panel_choice_blocks_and_confirm(self):
        for shape in SIZES:
            with self.subTest(shape=shape):
                frame = dye_picture(2, shape=shape)
                panel = V.find_panel(frame)
                self.assertIsNotNone(panel)
                top = _panel_top(shape)
                self.assertEqual(panel.box, V.Box(916, top, 328, 510))
                self.assertEqual(V.selected_block(frame, panel), 2)
                self.assertEqual(V.find_confirm(frame, panel).center, (1080, top + 579))
                self.assertEqual(V.present_blocks(frame, panel), tuple(range(V.BLOCK_COUNT)))
                # The dye screen's own 确认 is not the 收下 of the result page (which is looked for only without a panel).
                self.assertIsNone(V.find_modal(frame))
                self.assertIsNone(V.find_result_button(frame))

    def test_a_furniture_with_fewer_colour_blocks_shows_only_those(self):
        frame = dye_picture(1, blocks=(0, 2, 5))
        panel = V.find_panel(frame)
        self.assertEqual(V.present_blocks(frame, panel), (0, 2, 5))

    def test_every_block_can_be_told_apart_from_the_others(self):
        for chosen in range(V.BLOCK_COUNT):
            frame = dye_picture(chosen)
            panel = V.find_panel(frame)
            self.assertEqual(V.selected_block(frame, panel), chosen)

    def test_no_choice_yet_reads_as_none(self):
        panel = V.find_panel(dye_picture(None))
        self.assertIsNone(V.selected_block(dye_picture(None), panel))

    def test_a_sliding_panel_is_recognised_wherever_it_is(self):
        for shape in SIZES:
            for shift in (14, 28):
                with self.subTest(shape=shape, shift=shift):
                    frame = dye_picture(4, shape=shape, shift=shift)
                    panel = V.find_panel(frame)
                    self.assertIsNotNone(panel, shift)
                    self.assertEqual(V.selected_block(frame, panel), 4)
                    self.assertEqual(V.find_confirm(frame, panel).center, (1080 + shift, _panel_top(shape) + 579))

    def test_the_modal_shows_its_apply_button_on_the_right(self):
        for shape in SIZES:
            with self.subTest(shape=shape):
                frame = modal_picture(shape)
                modal = V.find_modal(frame)
                self.assertIsNotNone(modal)
                top = (shape[1] - 256) // 2
                self.assertEqual(modal.apply, (751, top + 221))
                self.assertEqual(modal.box, V.Box(392, top, 496, 258))

    def test_one_capsule_alone_is_never_taken_for_the_apply_button(self):
        self.assertIsNone(V.find_modal(modal_with_one_capsule()))
        # The backpack's cream detail card with its single 染色 capsule is not the modal either.
        for selected in (None, 0, 2):
            self.assertIsNone(V.find_modal(backpack_picture(selected)))

    def test_the_result_page_shows_collect_and_no_panel(self):
        for shape in SIZES:
            with self.subTest(shape=shape):
                frame = result_picture(shape)
                self.assertIsNone(V.find_panel(frame))
                self.assertIsNone(V.find_toast(frame))
                self.assertEqual(V.find_result_button(frame).center, (1070, shape[1] - 110))

    def test_a_dye_screen_sliding_out_is_not_the_result_page(self):
        for shape in SIZES:
            with self.subTest(shape=shape):
                frame = sliding_out_picture(shape)
                self.assertIsNone(V.find_panel(frame))
                self.assertGreaterEqual(V.golden_share(frame), V.BACKDROP_SHARE)
                self.assertIsNone(V.find_result_button(frame))

    def test_the_backpack_shows_cards_of_every_quality_and_a_lit_dye_button_only_when_chosen(self):
        for shape in SIZES:
            with self.subTest(shape=shape):
                idle, chosen = backpack_picture(None, shape), backpack_picture(1, shape)
                self.assertIsNone(V.find_dye_button(idle))
                self.assertEqual(V.find_dye_button(chosen).center, (732, 541))
                rows = backpack_rows(idle)
                centres = tuple(centre for row in rows for _, centre in sorted(row.centres.items()))
                self.assertEqual(centres[:4], CARDS)

    def test_the_chosen_card_is_found_by_its_bright_ring(self):
        for shape in SIZES:
            for index in range(4):
                with self.subTest(shape=shape, index=index):
                    game = Game(("bp", index), shape=shape)
                    screen = DyeVision(game).screen(game.observe())
                    self.assertEqual(screen.kind, "backpack")
                    self.assertEqual(len(screen.cards), 4)
                    self.assertIsNotNone(screen.chosen)
                    self.assertEqual((screen.chosen.row, screen.chosen.column), (0, index))
                    self.assertIsNotNone(screen.dye_button)
            with self.subTest(shape=shape, chosen=None):
                game = Game(("bp", None), shape=shape)
                screen = DyeVision(game).screen(game.observe())
                self.assertEqual(screen.kind, "backpack")
                self.assertIsNone(screen.chosen)
                self.assertIsNone(screen.dye_button)

    def test_a_toast_pill_is_told_apart_from_the_rest_of_the_dye_screen(self):
        for shape in SIZES:
            with self.subTest(shape=shape):
                width, height = shape
                top, pill_h = round(161 * height / BASE[1]), round(47 * height / BASE[1])
                self.assertIsNone(V.find_toast(dye_picture(2, shape=shape)))
                self.assertEqual(V.find_toast(dye_picture(2, shape=shape, toast=True)), V.Box(528, top, 225, pill_h))
                # Still found when the panel sits in its other place, and never on the modal or the backpack.
                self.assertEqual(V.find_toast(dye_picture(5, shape=shape, shift=28, toast=True)), V.Box(528, top, 225, pill_h))
                self.assertIsNone(V.find_toast(modal_picture(shape)))
                self.assertIsNone(V.find_toast(backpack_picture(True, shape)))

    def test_a_long_toast_in_another_language_is_found_as_well(self):
        frame = dye_picture(2, toast=True, toast_width=462)
        self.assertEqual(V.find_toast(frame), V.Box(409, 161, 462, 47))
        frame = dye_picture(2, toast=True, toast_width=540)
        self.assertEqual(V.find_toast(frame), V.Box(370, 161, 540, 47))

    def test_cutscene_black_shows_none_of_the_screens(self):
        frame = cut_picture()
        self.assertIsNone(V.find_panel(frame))
        self.assertIsNone(V.find_modal(frame))
        self.assertEqual(backpack_rows(frame), [])
        self.assertIsNone(V.find_result_button(frame))


class Game:
    """A drawn game whose screens follow each other as clicks land, with L1's ``Command`` answers."""

    def __init__(self, start: tuple = ("bp", 0), *, shape: tuple[int, int] = BASE, accept_card: bool = True,
                 accept_confirm: bool = True, accept_apply: bool = True, paying_confirms: int | None = None,
                 toast_words: str = "当前色彩罐头数量不足", blocks: tuple[int, ...] | None = None,
                 toast_width: int = 225, stale_to: tuple | None = None):
        self.shape = shape
        self.scales = (1.0, 720 / shape[1])  # the capture is normalized to 1280x720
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
        self.blocks = blocks  # colour blocks the furniture has; None = all eight
        self.toast_width = toast_width
        self.stale_to = stale_to  # what the next click really hit instead (returns STALE, sends nothing)
        self.clicks: list[tuple[int, int]] = []
        self.attempts: list[tuple[int, int]] = []
        self.presses: list[str] = []
        self.logs: list[str] = []
        self.diagnostics: list[tuple] = []
        self.selected = 5
        self.chosen: list[int] = []
        self.collected = 0
        self._ready: dict[tuple, np.ndarray] = {}

    # ── what shows ──────────────────────────────────────────────────────
    def _uniform(self, key: tuple) -> np.ndarray:
        if key not in self._ready:
            kind = key[0]
            if kind == "dye":
                picture = dye_picture(key[1], shape=self.shape, shift=key[2], toast=len(key) > 3 and bool(key[3]),
                                      toast_width=self.toast_width, blocks=self.blocks)
            elif kind == "modal":
                picture = modal_picture(self.shape)
            elif kind == "result":
                picture = result_picture(self.shape)
            elif kind == "bp":
                picture = backpack_picture(key[1], self.shape)
            else:  # black, cut
                picture = cut_picture(self.shape)
            self._ready[key] = cv2.resize(picture, (1280, 720), interpolation=cv2.INTER_AREA)
        return self._ready[key]

    def observe(self) -> Observation:
        if self.pending:
            self.current = self.pending.pop(0)
        return Observation(self._uniform(self.current).copy(), self.scales)

    def shows_skip(self, _observation: Observation) -> bool:
        return self.current[0] == "cut"

    # ── Task / BasicOps ─────────────────────────────────────────────────
    def now(self) -> float:
        return self.clock

    def wait(self, seconds: float) -> None:
        self.clock += seconds

    def log(self, text: str) -> None:
        self.logs.append(text)

    def diagnostic(self, category: str, reason: str, observation: Observation, details: dict) -> None:
        self.diagnostics.append((category, reason, observation, details))

    @contextmanager
    def overlay(self):
        yield lambda *args, **kwargs: None

    def click(self, x: int, y: int, *, post_delay: float = 0.45, basis: Observation | None = None) -> Command:
        self.clock += post_delay
        ux, uy = x / self.scales[0], y / self.scales[1]
        self.attempts.append((round(ux), round(uy)))
        if self.stale_to is not None:
            self.current, self.stale_to = self.stale_to, None
            return Command(Sent.NOT_SENT, stale=True)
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
        height = self.shape[1]
        if kind == "bp":
            sel = self.current[1]
            if y < 200 and x > 850:
                index = min(range(len(CARDS)), key=lambda i: (CARDS[i][0] - x) ** 2 + (CARDS[i][1] - y) ** 2)
                if abs(CARDS[index][0] - x) <= 40 and abs(CARDS[index][1] - y) <= 40 and self.accept_card:
                    self.current = ("bp", index)
            elif 480 < y < 600 and 600 < x < 900 and sel is not None:
                self.pending = [("dye", self.selected, 28), ("dye", self.selected, 0)]
        elif kind == "dye":
            shift = self.current[2]
            if y < 400:
                panel = V.Panel(V.Box(916 + shift, _panel_top(self.shape), 328, 510))
                for index in (range(V.BLOCK_COUNT) if self.blocks is None else self.blocks):
                    cx, cy = panel.block(index)
                    if abs(x - cx) <= 45 and abs(y - cy) <= 55:
                        self.selected = index
                        self.chosen.append(index)
                        self.current = ("dye", index, 0)
                        return
            elif abs(y - (height - 50)) <= 40 and self.accept_confirm:
                if self.paying_confirms is not None and self.paid >= self.paying_confirms:  # coins ran out
                    self.current = ("dye", self.selected, 0, True)
                else:
                    self.paid += 1
                    self.pending = [("black",), ("modal",)]
        elif kind == "modal":
            if abs(y - ((height - 256) // 2 + 221)) <= 55:
                if x > 640 and self.accept_apply:
                    self.current = ("black",)
                    self.pending = [("cut", 1)]
                elif x <= 640:
                    self.current = ("dye", self.selected, 0)
        elif kind == "result":
            if y > height - 160 and x > 900:
                self.collected += 1
                self.current = ("bp", None)


def play(params: dict, start: tuple = ("bp", 0), **options) -> tuple[bool, DyeMacros, Game]:
    game = Game(start, **options)
    vision = DyeVision(game)
    vision.skip_showing = game.shows_skip  # the [Esc] 跳过 badge is drawn as a flag on the cutscene screen
    macros = DyeMacros(vision)
    return dye_furniture_task(macros, params), macros, game


class Clicking(unittest.TestCase):
    def test_a_stale_click_is_aimed_again_on_the_fresh_picture(self):
        game = Game(("dye", 0, 0), stale_to=("dye", 0, 28))
        vision = DyeVision(game)
        observation = game.observe()
        self.assertTrue(vision.click(observation, Target("block", index=1), action="点击「颜色」", delay=0.1))
        self.assertEqual(game.selected, 1)
        self.assertEqual(len(game.attempts), 2)
        self.assertEqual(game.attempts[1][0] - game.attempts[0][0], 28)

    def test_a_target_gone_from_the_fresh_picture_is_not_clicked_again(self):
        game = Game(("dye", 0, 0), stale_to=("modal",))
        vision = DyeVision(game)
        observation = game.observe()
        self.assertFalse(vision.click(observation, Target("block", index=1), action="点击「颜色」", delay=0.1))
        self.assertEqual(len(game.attempts), 1)
        self.assertEqual(game.clicks, [])
        self.assertEqual(game.current, ("modal",))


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

    def test_three_dyes_rotate_the_colour_and_pick_the_same_furniture_again_after_each(self):
        for shape in SIZES:
            with self.subTest(shape=shape):
                ok, macros, game = play({"count": 3}, shape=shape)
                self.assertTrue(ok, game.logs)
                self.assertEqual((macros.done, game.collected, len(game.chosen)), (3, 3, 3))
                # A different colour every round, never the one outlined when the screen came up.
                self.assertEqual(len(set(game.chosen)), 3)
                self.assertNotIn(5, game.chosen)
                # The furniture chosen at the start is clicked again after each 收下: only that card, twice.
                cards = [click for click in game.clicks if _on_a_card(click)]
                self.assertEqual(cards, [CARDS[0], CARDS[0]])
                self.assertEqual(len(game.presses), 6)  # two cutscene segments skipped every round, and only there
                self.assertIn("共染色 3 次", game.logs[-1])

    def test_a_furniture_not_at_the_top_left_is_the_one_picked_again(self):
        ok, macros, game = play({"count": 3}, start=("bp", 2))
        self.assertTrue(ok, game.logs)
        self.assertEqual(macros.done, 3)
        cards = [click for click in game.clicks if _on_a_card(click)]
        self.assertEqual(len(cards), 2)
        self.assertTrue(all(abs(x - CARDS[2][0]) <= 2 and abs(y - CARDS[2][1]) <= 2 for x, y in cards), cards)
        self.assertEqual(macros._furniture, (0, 2))

    def test_only_the_colour_blocks_the_furniture_has_are_tried(self):
        ok, macros, game = play({"count": 3}, blocks=(0, 1, 2))
        self.assertTrue(ok, game.logs)
        self.assertEqual(len(game.chosen), 3)
        self.assertTrue(set(game.chosen) <= {0, 1, 2})
        self.assertEqual(len(set(game.chosen)), 3)

    def test_a_toast_instead_of_the_modal_stops_at_once_and_never_clicks_确认_again(self):
        for words in ("当前色彩罐头数量不足", ""):  # as read, or unreadable: the pill alone still stops the run
            with self.subTest(words=words):
                ok, macros, game = play({"count": 1}, paying_confirms=0, toast_words=words)
                self.assertFalse(ok)
                self.assertEqual((macros.done, game.collected), (0, 0))
                confirms = [click for click in game.clicks if click[1] > _panel_top(BASE) + 540]
                self.assertEqual(len(confirms), 1)  # one 确认, one look at the toast, stop
                self.assertIn("当前色彩罐头数量不足", game.logs[-1])
                self.assertIn("染色币", game.logs[-1])
                self.assertIn("已完成 0 次", game.logs[-1])
                self.assertLess(game.clock, 6)  # no waiting out the modal timeout again and again
                # The picture that stopped it is kept for troubleshooting, with how far the run got.
                self.assertEqual(len(game.diagnostics), 1)
                category, reason, _picture, details = game.diagnostics[0]
                self.assertEqual(category, "dye_furniture")
                self.assertIn("提示", reason)
                self.assertEqual(details["done"], 0)

    def test_running_out_of_coins_after_some_dyes_keeps_what_was_done_and_says_why(self):
        ok, macros, game = play({"count": 3}, paying_confirms=1)
        self.assertFalse(ok)
        self.assertEqual((macros.done, game.collected, game.paid), (1, 1, 1))
        confirms = [click for click in game.clicks if click[1] > _panel_top(BASE) + 540]
        self.assertEqual(len(confirms), 2)  # the round that worked, and the one that met the toast
        self.assertIn("已完成 1 次", game.logs[-1])
        self.assertIn("染色币", game.logs[-1])
        self.assertEqual(len(game.presses), 2)  # only the cutscene of the round that worked

    def test_a_chosen_furniture_with_a_lit_button_is_used_directly(self):
        ok, macros, game = play({"count": 1}, start=("bp", 2))
        self.assertTrue(ok, game.logs)
        self.assertEqual(game.clicks[0], (732, 540))  # 染色, no card clicked
        self.assertEqual((macros.done, game.collected), (1, 1))

    def test_a_backpack_without_a_chosen_furniture_fails_without_clicking_anything(self):
        ok, macros, game = play({"count": 1}, start=("bp", None))
        self.assertFalse(ok)
        self.assertEqual((macros.done, game.clicks, game.attempts), (0, [], []))
        self.assertIn("选中", game.logs[-1])
        self.assertIn("染色", game.logs[-1])
        self.assertEqual(len(game.diagnostics), 1)

    def test_a_confirm_that_opens_nothing_fails_and_says_why(self):
        ok, macros, game = play({"count": 1}, accept_confirm=False)
        self.assertFalse(ok)
        self.assertEqual(macros.done, 0)
        self.assertIn("是否应用当前染色方案", game.logs[-1])
        self.assertEqual(len(game.diagnostics), 1)

    def test_an_apply_that_does_nothing_fails_on_the_stuck_modal(self):
        ok, macros, game = play({"count": 1}, start=("bp", 0), accept_apply=False)
        self.assertFalse(ok)
        self.assertEqual(macros.done, 0)
        self.assertIn("确认弹窗", game.logs[-1])
        self.assertLess(game.clock, 20)  # gives up on the stuck modal instead of waiting out the cutscene limit

    def test_a_card_that_does_not_open_a_lit_button_fails_on_the_second_round(self):
        ok, macros, game = play({"count": 2}, accept_card=False)
        self.assertFalse(ok)
        self.assertEqual((macros.done, game.collected), (1, 1))
        self.assertIn("染色", game.logs[-1])

    def test_starting_on_the_dye_screen_asks_to_go_back_to_the_backpack(self):
        for count in (1, 2):
            with self.subTest(count=count):
                ok, macros, game = play({"count": count}, start=("dye", 5, 0))
                self.assertFalse(ok)
                self.assertEqual((macros.done, game.clicks, game.attempts), (0, [], []))
                self.assertIn("背包", game.logs[-1])
                self.assertIn("染色", game.logs[-1])
                self.assertEqual(len(game.diagnostics), 1)

    def test_starting_on_another_screen_fails_with_what_to_do(self):
        ok, macros, game = play({"count": 1}, start=("black",))
        self.assertFalse(ok)
        self.assertEqual(game.clicks, [])
        self.assertIn("背包", game.logs[-1])


if __name__ == "__main__":
    unittest.main()
