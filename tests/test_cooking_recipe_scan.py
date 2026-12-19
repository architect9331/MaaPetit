"""扫描料理菜谱（重构版）: card tiers, header counts, the L3 tab walk and record writing."""

import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import cv2
import numpy as np

from maapetit.agent.cuisine_record import CuisineRecordError, apply_recipe_scan, read_record, record_path
from maapetit.agent.next.l1 import Command, Observation, Sent
from maapetit.agent.next.l2 import PENDING, CatalogCard, CatalogPage, CookingCatalogVision, DetectionFailed
from maapetit.agent.next.l2.cooking_catalog import THUMB_BOTTOM, DishAtlas, DishGuess
from maapetit.agent.next.l2.cooking_catalog import card_tier, parse_count
from maapetit.agent.next.l3 import MacroFailed, RecipeCatalogMacros, TabReading
from maapetit.agent.next.l4.cooking_recipe_scan import load_categories, recipe_changes

CENTER = (200, 200)
KEY = "CN:12345"


def card_frame(paint):
    """A frame with a plain card whose bottom row (y 250-272, x 150-250) ``paint`` fills in."""
    frame = np.full((720, 1280, 3), (120, 130, 140), np.uint8)
    paint(frame)
    return frame


def hats(count, color=(200, 235, 240)):
    def paint(frame):
        for i in range(count):
            x = 160 + i * 22
            cv2.rectangle(frame, (x, 254), (x + 13, 265), color, -1)
    return paint


class CardTierTest(unittest.TestCase):
    def test_bottom_row_marks(self):
        def ribbon(frame):
            frame[250:272, 150:250] = (170, 160, 80)

        def badge(frame):
            cv2.rectangle(frame, (170, 252), (230, 270), (60, 170, 230), -1)

        self.assertEqual(card_tier(card_frame(ribbon), CENTER), PENDING)
        self.assertEqual(card_tier(card_frame(badge), CENTER), 4)
        for count in (1, 2, 3):
            self.assertEqual(card_tier(card_frame(hats(count)), CENTER), count)

    def test_dimmed_hats_are_counted_from_brightness(self):
        self.assertEqual(card_tier(card_frame(hats(2, color=(175, 180, 185))), CENTER), 2)

    def test_unclear_row_is_none(self):
        self.assertIsNone(card_tier(card_frame(lambda frame: None), CENTER))
        self.assertIsNone(card_tier(card_frame(hats(4)), CENTER))
        self.assertIsNone(card_tier(card_frame(lambda frame: None), (1270, 710)))

    def test_squeezed_capture_is_resized(self):
        frame = card_frame(hats(3))
        squeezed = cv2.resize(frame, (1280, 650), interpolation=cv2.INTER_AREA)
        center = (CENTER[0], round(CENTER[1] * 650 / 720))
        self.assertEqual(card_tier(squeezed, center, (1.0, 650 / 720)), 3)


class DishAtlasTest(unittest.TestCase):
    """The card's picture names the dish without a click, also on a squeezed (16:10) capture."""

    @classmethod
    def setUpClass(cls):
        cls.atlas = DishAtlas()
        cls.names = [str(name) for name in np.load(DishAtlas.__init__.__defaults__[0])["names"]][:40]

    def card(self, name, scales=(1.0, 1.0), fade=0.0):
        sx, sy = scales
        frame = np.full((720, 1280, 3), (190, 205, 120), np.uint8)
        icon = self.atlas._icons[name]
        w, h = round(62 * sx), round(62 * sy)
        small = cv2.resize(icon, (w, h), interpolation=cv2.INTER_AREA).astype(np.float32)
        alpha = small[..., 3:4] / 255.0
        x, y = 200 - w // 2, 300 - h // 2
        region = frame[y:y + h, x:x + w].astype(np.float32)
        art = small[..., :3] * (1 - fade) + 255 * fade
        frame[y:y + h, x:x + w] = (art * alpha + region * (1 - alpha)).astype(np.uint8)
        return frame

    def test_pictures_name_their_dish(self):
        for name in self.names[::7]:
            for scales, fade in (((1.0, 1.0), 0.0), ((1.0, 0.9), 0.0), ((1.0, 1.0), 0.45)):
                with self.subTest(name=name, scales=scales, fade=fade):
                    guess = self.atlas.guess(self.card(name, scales, fade), (200, 300), self.names, scales)
                    self.assertEqual(guess.name, name)
                    self.assertTrue(guess.confident, guess)

    def test_an_empty_card_is_not_named(self):
        frame = np.full((720, 1280, 3), (190, 205, 120), np.uint8)
        self.assertFalse(self.atlas.guess(frame, (200, 300), self.names).confident)
        self.assertEqual(DishAtlas.load(Path("/nonexistent.npz")), None)


class ParseCountTest(unittest.TestCase):
    def test_header_counts(self):
        self.assertEqual(parse_count("16/43"), (16, 43))
        self.assertEqual(parse_count(" 3／32 "), (3, 32))
        self.assertIsNone(parse_count("50/43"))
        self.assertIsNone(parse_count("16/"))
        self.assertIsNone(parse_count("宴客"))


class TabReadingTest(unittest.TestCase):
    def test_complete_needs_the_header_and_every_name(self):
        reading = TabReading(0, "简单", "simple", (2, 44), {"甲": 1, "乙": 4, "丙": PENDING}, ended=True)
        self.assertEqual(reading.mastered, 2)
        self.assertTrue(reading.complete)
        reading.missed = 1
        self.assertFalse(reading.complete)
        self.assertFalse(TabReading(3, "秘制", "secret", None, {"甲": 1}).complete)
        self.assertFalse(TabReading(0, "简单", "simple", (3, 44), {"甲": 1, "乙": 2}, ended=True).complete)

    def test_a_matching_count_without_the_end_is_not_complete(self):
        # The count leaves out 待掌握 cards: a walk that stopped early may not have reached them.
        reading = TabReading(0, "简单", "simple", (2, 44), {"甲": 1, "乙": 4})
        self.assertFalse(reading.complete)

    def test_secret_tab_lists_only_learned_recipes_so_reading_it_to_the_end_completes_it(self):
        self.assertTrue(TabReading(3, "秘制", "secret", None, {"甲": 1}, ended=True).complete)
        self.assertFalse(TabReading(3, "秘制", "secret", None, {"甲": 1}, missed=1, ended=True).complete)
        self.assertFalse(TabReading(3, "秘制", "secret", None, {"甲": 1}, padlocks=True, ended=True).complete)
        self.assertFalse(TabReading(0, "简单", "simple", None, {"甲": 1}, ended=True).complete)


class RecipeChangesTest(unittest.TestCase):
    CATEGORIES = {"simple": ["甲", "乙", "丙", "丁"], "secret": ["戊", "己"]}

    def test_complete_tab_locks_the_unread_and_pending_is_tier_zero(self):
        readings = [
            TabReading(0, "简单", "simple", (2, 4), {"甲": 1, "乙": None, "丙": PENDING}, ended=True),
            TabReading(3, "秘制", "secret", None, {"戊": 4}),
        ]
        unlocked, locked, notes = recipe_changes(readings, self.CATEGORIES)
        self.assertEqual(unlocked, {"甲": 1, "乙": None, "丙": 0, "戊": 4})
        self.assertEqual(locked, ["丁"])
        self.assertEqual(len(notes), 1)
        self.assertIn("秘制", notes[0])

    def test_secret_tab_read_to_the_end_locks_the_rest(self):
        readings = [TabReading(3, "秘制", "secret", None, {"戊": 4}, ended=True)]
        unlocked, locked, notes = recipe_changes(readings, self.CATEGORIES)
        self.assertEqual((unlocked, locked, notes), ({"戊": 4}, ["己"], []))

    def test_incomplete_tab_leaves_the_unread_alone(self):
        readings = [TabReading(0, "简单", "simple", (3, 4), {"甲": 1, "乙": 2}, missed=1, ended=True)]
        unlocked, locked, notes = recipe_changes(readings, self.CATEGORIES)
        self.assertEqual(unlocked, {"甲": 1, "乙": 2})
        self.assertEqual(locked, [])
        self.assertIn("2/3", notes[0])

    def test_a_tab_not_read_to_its_end_locks_nothing(self):
        readings = [TabReading(0, "简单", "simple", (2, 4), {"甲": 1, "乙": 2})]
        unlocked, locked, notes = recipe_changes(readings, self.CATEGORIES)
        self.assertEqual((unlocked, locked), ({"甲": 1, "乙": 2}, []))
        self.assertIn("没有翻到列表底部", notes[0])

    def test_categories_match_the_tab_counts(self):
        categories = load_categories()
        self.assertEqual({name: len(categories[name]) for name in ("simple", "signature", "banquet", "secret")},
                         {"simple": 44, "signature": 43, "banquet": 32, "secret": 25})


class ApplyRecipeScanTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)

    def tearDown(self):
        self._tmp.cleanup()

    def test_writes_tiers_locks_and_level(self):
        path = record_path(KEY, self.root)
        path.parent.mkdir(parents=True)
        path.write_text(json.dumps({
            "schema_version": 1, "cooking_level": 3, "updated_at": None, "inventory": None,
            "recipes": {"乙": {"state": "unlocked", "proficiency": 3, "source": "manual", "updated_at": None},
                        "庚": {"state": "unlocked", "proficiency": 2, "source": "manual", "updated_at": None}},
        }), encoding="utf-8")
        apply_recipe_scan(KEY, {"甲": 0, "乙": None, "丙": None}, ["丁", "甲"], 8, root=self.root)
        record = read_record(KEY, self.root)
        recipes = record["recipes"]
        self.assertEqual(record["cooking_level"], 8)
        self.assertEqual((recipes["甲"]["state"], recipes["甲"]["proficiency"]), ("unlocked", 0))
        self.assertEqual(recipes["乙"]["proficiency"], 3)  # an unclear card keeps the recorded tier
        self.assertIsNone(recipes["丙"]["proficiency"])
        self.assertEqual(recipes["丁"]["state"], "locked")
        self.assertEqual(recipes["庚"]["source"], "manual")  # recipes the scan did not touch stay
        self.assertEqual({recipes[name]["source"] for name in "甲乙丙丁"}, {"scan"})

    def test_rejects_bad_tiers_and_ignores_a_bad_level(self):
        with self.assertRaises(CuisineRecordError):
            apply_recipe_scan(KEY, {"甲": 5}, [], None, root=self.root)
        with self.assertRaises(CuisineRecordError):
            apply_recipe_scan(KEY, {"\x07": 1}, [], None, root=self.root)
        self.assertFalse(record_path(KEY, self.root).exists())
        apply_recipe_scan(KEY, {"甲": 1}, [], 300, root=self.root)
        self.assertIsNone(read_record(KEY, self.root)["cooking_level"])


class FakeCatalog:
    """Pages of named cards; overlap knows the cards already read by their position.
    ``pictures`` maps a card's dish to what its picture is taken for (absent: not sure)."""

    def __init__(self, pages, counts, *, unreadable=(), pictures=None):
        self.pages = pages  # list of [(center, name, tier)]
        self.counts = counts
        self.unreadable = set(unreadable)
        self.pictures = pictures or {}
        self.index = 0
        self.clicked = []
        self.selected = None
        self.stopped = False

    def observe(self):
        return Observation(np.zeros((720, 1280, 3), np.uint8))

    def wait(self, seconds):
        pass

    def log(self, text):
        pass

    def open_tab(self, index):
        return self.observe()

    def tab_header(self, observation, index):
        return True, self.counts

    def scroll(self, observation, *, upward=False):
        if upward:
            if self.index == 0:
                return None
            self.index -= 1
        else:
            if self.index == len(self.pages) - 1:
                return None
            self.index += 1
        return self.observe()

    def settle(self, observation):
        return observation

    def end_visible(self, page, scales):
        return getattr(self, "end_shown", False) and self.index == len(self.pages) - 1

    def page(self, observation):
        cards = tuple(CatalogCard(center, tier, False) for center, _, tier in self.pages[self.index])
        return CatalogPage(cards, 0, (100, 200))

    def thumb(self, observation):
        return self.page(observation).thumb

    def overlap(self, observation, page, previous, anchor, prior_thumb, names):
        if self.index == 0:
            return {}, "start"
        before = {name for _, name, _ in self.pages[self.index - 1]}
        return {center: (name, tier == PENDING) for center, name, tier in self.pages[self.index]
                if name in before}, "thumb"

    def identify(self, observation, card, names):
        name = next(name for center, name, _ in self.pages[self.index] if center == card.center)
        guessed = self.pictures.get(name)
        return DishGuess(guessed, 0.95, 0.4) if guessed else DishGuess(None, 0.3, 0.01)

    def select(self, observation, card):
        self.clicked.append(card.center)
        self.selected = next(name for center, name, _ in self.pages[self.index] if center == card.center)
        return self.observe()

    def selected_name(self, observation, names):
        return None if self.selected in self.unreadable else self.selected


class SpringyCatalog(FakeCatalog):
    """A short tab with no thumb whose list springs back: every drag reads as a move."""

    def __init__(self, pages, counts, **kwargs):
        super().__init__(pages, counts, **kwargs)
        self.drags = 0

    def scroll(self, observation, *, upward=False):
        if upward:
            return None
        self.drags += 1
        self.index = min(self.index + 1, len(self.pages) - 1)
        return self.observe()

    def page(self, observation):
        cards = tuple(CatalogCard(center, tier, False) for center, _, tier in self.pages[self.index])
        return CatalogPage(cards, 0, None)

    def overlap(self, observation, page, previous, anchor, prior_thumb, names):
        return {}, "none"


class ReadTabTest(unittest.TestCase):
    PAGES = [
        [((80, 170), "甲", 1), ((190, 170), "乙", PENDING), ((80, 400), "丙", 4)],
        [((80, 170), "丙", 4), ((190, 170), "丁", 2)],
    ]

    def test_a_springy_short_tab_ends_after_two_scrolls_without_new_dishes(self):
        catalog = SpringyCatalog(self.PAGES, (4, 44))
        reading = RecipeCatalogMacros(catalog, None).read_tab(3, {"甲", "乙", "丙", "丁"}, lambda reading: None)
        self.assertEqual(reading.tiers, {"甲": 1, "乙": PENDING, "丙": 4, "丁": 2})
        self.assertEqual(catalog.drags, 3)
        self.assertFalse(reading.ended)  # it stopped without seeing the bottom: nothing is locked from it

    def test_a_short_tab_whose_bottom_shows_ends_there(self):
        catalog = SpringyCatalog(self.PAGES[:1], (2, 44))
        catalog.end_shown = True
        reading = RecipeCatalogMacros(catalog, None).read_tab(3, {"甲", "乙", "丙"}, lambda reading: None)
        self.assertEqual((reading.ended, catalog.drags), (True, 0))

    def test_each_card_is_clicked_once_and_the_tab_is_complete(self):
        catalog = FakeCatalog(self.PAGES, (3, 44))
        catalog.index = 1  # the tab opens where it was left; the walk starts from the top
        progress = []
        reading = RecipeCatalogMacros(catalog, None).read_tab(0, {"甲", "乙", "丙", "丁"}, progress.append)
        self.assertEqual(reading.tiers, {"甲": 1, "乙": PENDING, "丙": 4, "丁": 2})
        self.assertEqual(len(catalog.clicked), 4)
        self.assertTrue(reading.complete)
        self.assertEqual(len(progress), 4)

    def test_an_unread_name_keeps_the_tab_incomplete(self):
        catalog = FakeCatalog(self.PAGES, (3, 44), unreadable={"丁"})
        reading = RecipeCatalogMacros(catalog, None).read_tab(0, {"甲", "乙", "丙", "丁"}, lambda reading: None)
        self.assertEqual(reading.missed, 1)
        self.assertFalse(reading.complete)

    def test_pictures_name_cards_after_one_checked_click(self):
        names = {"甲", "乙", "丙", "丁"}
        catalog = FakeCatalog(self.PAGES, (3, 44), pictures={name: name for name in names})
        reading = RecipeCatalogMacros(catalog, None).read_tab(0, names, lambda reading: None)
        self.assertEqual(reading.tiers, {"甲": 1, "乙": PENDING, "丙": 4, "丁": 2})
        self.assertEqual(len(catalog.clicked), 1)  # only the first, to check the pictures
        self.assertTrue(reading.complete)

    def test_a_wrong_picture_switches_back_to_clicking(self):
        names = {"甲", "乙", "丙", "丁"}
        catalog = FakeCatalog(self.PAGES, (3, 44), pictures={"甲": "丁", "乙": "乙", "丙": "丙", "丁": "丁"})
        macros = RecipeCatalogMacros(catalog, None)
        reading = macros.read_tab(0, names, lambda reading: None)
        self.assertFalse(macros.trust_pictures)
        self.assertEqual(reading.tiers, {"甲": 1, "乙": PENDING, "丙": 4, "丁": 2})
        self.assertEqual(len(catalog.clicked), 4)

    def test_a_dish_claimed_twice_on_a_page_is_clicked(self):
        names = {"甲", "乙", "丙", "丁"}
        catalog = FakeCatalog(self.PAGES, (3, 44), pictures={"甲": "甲", "乙": "丙", "丙": "丙", "丁": "丁"})
        macros = RecipeCatalogMacros(catalog, None)
        reading = macros.read_tab(0, names, lambda reading: None)
        self.assertTrue(macros.trust_pictures)
        self.assertEqual(reading.tiers, {"甲": 1, "乙": PENDING, "丙": 4, "丁": 2})
        self.assertEqual(catalog.clicked, [(80, 170), (190, 170), (80, 400)])

    def test_select_dish_clicks_only_the_dish_it_looks_for(self):
        names = {"甲", "乙", "丙", "丁"}
        catalog = FakeCatalog(self.PAGES, (3, 44), pictures={name: name for name in names})
        macros = RecipeCatalogMacros(catalog, None)
        macros._picture_checked = True
        self.assertTrue(macros.select_dish("丁", "simple", names))
        self.assertEqual(catalog.clicked, [(190, 170)])
        self.assertEqual(catalog.selected, "丁")

    def test_a_walk_that_cannot_reach_the_top_does_not_start_halfway(self):
        class Endless(FakeCatalog):
            def scroll(self, observation, *, upward=False):
                return self.observe()  # always "moved", never at the top

        with self.assertRaises(MacroFailed):
            RecipeCatalogMacros(Endless(self.PAGES, (3, 44)), None).read_tab(0, {"甲", "乙", "丙", "丁"}, lambda r: None)

    def test_a_list_that_does_not_move_fails_the_tab(self):
        class Stuck(FakeCatalog):
            def scroll(self, observation, *, upward=False):
                if upward:
                    return None
                raise DetectionFailed("菜谱列表向下翻不动")

        with self.assertRaises(MacroFailed):
            RecipeCatalogMacros(Stuck(self.PAGES, (3, 44)), None).read_tab(0, {"甲", "乙", "丙", "丁"}, lambda r: None)

    def test_the_end_is_judged_on_the_picture_the_scroll_looked_at(self):
        class Flicker(FakeCatalog):
            # The settled page showed a thumb; the picture the scroll looked at did not.
            def thumb(self, observation):
                return None

        catalog = Flicker(self.PAGES, (3, 44))
        reading = RecipeCatalogMacros(catalog, None).read_tab(0, {"甲", "乙", "丙", "丁"}, lambda r: None)
        self.assertFalse(reading.ended)
        self.assertFalse(reading.complete)

    def test_stop_propagates_and_is_not_read_as_a_failure(self):
        from maapetit.agent.task_control import TaskStopped
        catalog = FakeCatalog(self.PAGES, (3, 44))
        catalog.stopped = True
        with self.assertRaises(TaskStopped):
            RecipeCatalogMacros(catalog, None).read_tab(0, {"甲"}, lambda reading: None)



class CatalogOps:
    """A scripted L1 for the recipe list: each input returns a ``Command`` in the state given."""

    stopped = False

    def __init__(self, **results):
        self.results = results
        self.sent = []

    def _send(self, name):
        self.sent.append(name)
        return Command(self.results.get(name, Sent.SENT))

    def observe(self):
        return Observation(np.zeros((720, 1280, 3), np.uint8))

    def drag(self, start, end, **kwargs):
        return self._send("drag")

    def native_wheel(self, x, y, *, delta):
        return self._send("native_wheel")

    def click(self, x, y, **kwargs):
        return self._send("click")

    def wait(self, seconds):
        pass


class CatalogScrollTest(unittest.TestCase):
    MODULE = "maapetit.agent.next.l2.cooking_catalog"

    def scroll(self, ops, thumb, moves, *, upward=False):
        """``moves``: what each look after an input shows (moved or not); then nothing moves."""
        looks = iter(moves)
        with patch(f"{self.MODULE}.catalog_thumb", return_value=thumb), \
                patch(f"{self.MODULE}.catalog_moved", side_effect=lambda *a: next(looks, False)):
            vision = CookingCatalogVision(ops)  # type: ignore[arg-type]
            return vision.scroll(vision.observe(), upward=upward)

    def test_a_list_short_of_its_end_that_does_not_move_is_not_the_end(self):
        for state in Sent:
            with self.subTest(state=state):
                ops = CatalogOps(drag=state, native_wheel=state)
                with self.assertRaises(DetectionFailed):
                    self.scroll(ops, (300, 360), [False, False])
                with self.assertRaises(DetectionFailed):
                    self.scroll(CatalogOps(drag=state, native_wheel=state), (300, 360), [False, False], upward=True)

    def test_the_thumb_at_the_end_is_the_end(self):
        ops = CatalogOps()
        self.assertIsNone(self.scroll(ops, (THUMB_BOTTOM - 60, THUMB_BOTTOM), []))
        self.assertEqual(ops.sent, [])

    def test_an_uncertain_drag_that_moved_late_is_taken(self):
        ops = CatalogOps(drag=Sent.UNCERTAIN)
        self.assertIsNotNone(self.scroll(ops, (300, 360), [False, True]))  # the second look sees it
        self.assertEqual(ops.sent, ["drag"])

    def test_an_uncertain_or_unsent_drag_falls_back_to_the_wheel(self):
        for state, looks in ((Sent.UNCERTAIN, [False, False, True]), (Sent.NOT_SENT, [True])):
            for thumb in ((300, 360), None):
                with self.subTest(state=state, thumb=thumb):
                    ops = CatalogOps(drag=state)
                    self.assertIsNotNone(self.scroll(ops, thumb, looks))
                    self.assertEqual(ops.sent, ["drag", "native_wheel"])

    def test_a_short_list_a_sent_drag_did_not_move_has_nothing_more(self):
        ops = CatalogOps()
        self.assertIsNone(self.scroll(ops, None, [False]))
        self.assertEqual(ops.sent, ["drag"])

    def test_select_gives_up_only_on_a_click_that_was_not_sent(self):
        card = CatalogCard((200, 300), 1, False)
        with patch(f"{self.MODULE}.card_selected", return_value=True):
            self.assertIsNone(CookingCatalogVision(CatalogOps(click=Sent.NOT_SENT)).select(CatalogOps().observe(), card))  # type: ignore[arg-type]
            ops = CatalogOps(click=Sent.UNCERTAIN)
            self.assertIsNotNone(CookingCatalogVision(ops).select(ops.observe(), card))  # type: ignore[arg-type]
            self.assertEqual(ops.sent, ["click"])  # it landed: no second click


if __name__ == "__main__":
    unittest.main()
