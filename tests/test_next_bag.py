"""The backpack scan (``maapetit.next.bag_scan``), from the parameters to the report.

A small stand-in for the game sits below L1: it draws the backpack's curved grid, answers keys,
clicks, drags and the wheel, and "reads" text it knows is there. The items are made up; how well
real ones are told apart was measured on recordings, which are not part of the repository.
"""

from __future__ import annotations

from dataclasses import replace
import json
from pathlib import Path

import cv2
import numpy as np
import pytest

from maapetit.agent.game_view import GameViewport
from maapetit.agent.img_types import OCRHit
from maapetit.agent.next.l1.runtime_adapter import RuntimeOps
from maapetit.agent.handbook.l2.backpack import BAG_TABS, BagList, BagVision
from maapetit.agent.handbook.l2.item_matching import ItemMatcher, Look
from maapetit.agent.handbook.l2.item_pictures import save_pictures
from maapetit.agent.handbook.l2.resources import LivingItems
from maapetit.agent.next.l2.closed_loop import DetectionFailed
from maapetit.agent.handbook.l2 import backpack, item_matching, item_pictures, resources as handbook_resources
from maapetit.agent.handbook.l2.item_pictures import DISC_COLOURS, album_picture, icon_picture, load_pictures
from maapetit.agent.handbook.l3.backpack import BagMacros
from maapetit.agent.handbook.l4 import bag_scan, scan_report
from maapetit.agent.handbook.l4.bag_scan import BagPlan, bag_scan_task
from maapetit.agent.stats_accounts import compute_uid_ocr_roi
from maapetit.agent.task_control import TaskStopped

ROOT = Path(__file__).resolve().parents[1]
SESSION = "0123456789abcdef" * 2
VIEWS = [(1920, 1080), (2560, 1600), (3440, 1440)]
FIRST_ROW = 101
LAST_ROW = 608  # where the last row comes to rest in the game, on a 720 px high picture
FAR = np.hypot(*np.mgrid[-32:32, -32:32])
UID_ROI = compute_uid_ocr_roi((720, 1280))
# What the shimmering disc looks like at three moments, from its left side to its right (BGR).
SHIMMERS = (((225, 205, 195), (247, 188, 193)), ((243, 213, 193), (229, 232, 205)), ((201, 219, 238), (196, 232, 249)))


def icon(seed: int) -> np.ndarray:
    """A made-up item with a transparent background, and a dark outline as the game draws them."""
    rng = np.random.default_rng(seed)
    image = np.zeros((160, 160, 4), np.uint8)
    for _ in range(6):
        shape = (rng.normal(80, 34, (4, 2))).clip(12, 148).astype(np.int32)
        colour = tuple(int(v) for v in rng.integers(30, 250, 3)) + (255,)
        cv2.fillConvexPoly(image, cv2.convexHull(shape), colour)
        cv2.polylines(image, [cv2.convexHull(shape)], True, (40, 45, 60, 255), 3)
    return image


def quality_of(seed: int) -> int:
    return seed % 5 + 1


def shimmering(size: int, moment: int) -> np.ndarray:
    """The colour of the shimmering disc at every x of a picture ``size`` wide."""
    left, right = (np.array(colour, np.float32) for colour in SHIMMERS[moment])
    return left + (right - left) * np.linspace(0, 1, size, dtype=np.float32)[None, :, None]


def draw_cell(seed: int, count: int = 1, moment: int = 0) -> np.ndarray:
    """An item on its disc and the panel, with its number."""
    quality = quality_of(seed)
    disc = shimmering(64, moment) if quality == item_pictures.SHIMMER else DISC_COLOURS[quality - 1]
    cell = icon_picture(icon(seed)).on(disc)
    cell[FAR > 29.4] = backpack.PANEL
    if count > 1:
        digits = str(count)
        for digit, x in zip(digits, (backpack.SINGLE_X,) if len(digits) == 1 else backpack.PAIR_X):
            glyph = cv2.warpAffine(backpack._GLYPHS[digit], np.float32([[1, 0, x % 1 + 2], [0, 1, 2.5]]), (14, 18),
                                   borderValue=15)
            left, top = 32 + int(x) - 6, 32 + 8
            area = cell[top:top + 18, left:left + 14]
            ink = np.clip((13 - glyph) / 10, 0, 1)
            edge = cv2.dilate(ink, np.ones((3, 3)))[:, :, None]  # the light outline around every digit
            area[:] = area * (1 - edge) + np.array((215, 232, 236)) * edge
            area[:] = area * (1 - ink[:, :, None]) + np.array((50, 60, 75)) * ink[:, :, None]
    return np.clip(cell, 0, 255).astype(np.uint8)


def name(seed: int) -> str:
    return f"物品{seed}"


def living(seeds) -> LivingItems:
    """The items of a small game, in the backpack's default order."""
    seeds = list(seeds)
    return LivingItems(tuple(name(seed) for seed in seeds), np.array([quality_of(seed) for seed in seeds], np.uint8),
                       tuple(cv2.imencode(".png", icon(seed))[1].tobytes() for seed in seeds))


ITEMS = {"furniture": living(range(100)), "clothing": living(range(100, 120))}


class Bag:
    """What ``RuntimeOps`` uses of a ``Runtime``, played by a small backpack."""

    def __init__(self, tabs: dict[str, list[tuple[int, int]]], *, page="world", view=(1920, 1080)):
        self.tabs, self.page, self.view, self.tab = tabs, page, view, "消耗品"
        self.frame_viewport = viewport = GameViewport(view, top=0, height=view[1])
        self.capture_horizontal_scale = viewport.horizontal_scale
        self.size = round(1280 / viewport.horizontal_scale), round(720 / viewport.vertical_scale)
        self.y = 0.0
        self.last_row = LAST_ROW
        self.stopped = False
        self.keys: list[str | int] = []
        self.clicks: list[tuple[int, int]] = []
        self.key_works = self.drag_works = True
        self.wheels = self.moves = 0
        self.logs: list[str] = []
        self.kept: list[tuple[str, np.ndarray, dict]] = []
        self.on_move = lambda: None
        self.cover: tuple[int, int] | None = None  # something over a place of the uniform picture
        self.selected: int | None = None
        self.opened: list[str] = []  # the items whose cards were opened
        self.uids: list[str] = []  # what the UID on the main screen reads as, look by look; the last one stays
        self.card_says = lambda seed: (name(seed), "摆件·其他")
        self._cells = {pair: draw_cell(*pair) for items in tabs.values() for pair in items}

    # ── the picture ─────────────────────────────────────────────────────
    def _end(self) -> float:
        rows = -(-len(self.tabs.get(self.tab, [])) // 4)
        return max(0.0, (rows - 1) * backpack.ROW_PITCH + FIRST_ROW - (self.size[1] - 720 + self.last_row))

    def capture(self):
        width, height = self.size
        image = np.full((height, width, 3), (90, 140, 120), np.uint8)
        if self.page == "bag":
            left = width - 1280 + 870
            image[:, left:] = backpack.PANEL
            for index, pair in enumerate(self.tabs.get(self.tab, [])):
                y = FIRST_ROW + index // 4 * backpack.ROW_PITCH - self.y
                if not 50 < y < height - 50:
                    continue
                x = round(backpack.column_x(index % 4, y, (height, width)))
                area = image[round(y) - 32:round(y) + 32, x - 32:x + 32]
                shown = FAR < 31
                area[shown] = self._cells[pair][shown]
                if index == self.selected:
                    cv2.circle(image, (x, round(y)), 32, backpack.RING_COLOUR, 4)
            image[:64, left:] = image[height - 82:, left:] = backpack.PANEL
            fade = np.linspace(0, 1, 8)[:, None, None]  # the list fades out at both edges
            for rows, shown in ((slice(64, 72), fade), (slice(height - 90, height - 82), fade[::-1])):
                image[rows, left:] = image[rows, left:] * shown + np.array(backpack.PANEL) * (1 - shown)
            if self.cover:
                x, y = self.cover
                image[y:y + 26, x:x + 20] = (60, 220, 250)
        return cv2.resize(image, (1280, 720), interpolation=cv2.INTER_AREA)

    def ocr(self, *, roi=(0, 0, 1280, 720), frame=None, anchor="auto", **_):
        if frame.shape != (720, 1280, 3):
            return self._read_card() if frame.shape[0] > 100 else self._read_number(frame)
        if tuple(roi) == UID_ROI:
            uid = (self.uids.pop(0) if len(self.uids) > 1 else self.uids[0]) if self.uids and self.page == "world" else ""
            return [OCRHit(f"UID:{uid}", (1100, 690, 120, 20), 1.0)] if uid else []
        words = {backpack.HUD_ROI: ["星湾", "背包"] if self.page == "world" else [],
                 backpack.ENTRY_ROI: ["背包"] if self.page == "world" else [],
                 backpack.HEADER_ROI: [self.tab, "2461"] if self.page == "bag" else [],
                 backpack.FOOTER_ROI: ["默认顺序"] if self.page == "bag" else []}[tuple(roi)]
        return [OCRHit(word, (1200, 40, 40, 20), 1.0) for word in words]

    def _read_card(self):
        if self.page != "bag" or self.selected is None:
            return []
        texts = self.card_says(self.tabs[self.tab][self.selected][0])
        return [OCRHit(text, (60, 40 + 40 * line, 100, 20), 1.0) for line, text in enumerate(texts)][::-1]

    def _read_number(self, picture):
        """The number of the cell the picture was cut from; artwork without one reads as a poor 7."""
        small = cv2.resize(picture, (23, 18), interpolation=cv2.INTER_AREA).astype(np.int16)[:, :21]
        count = min(self._cells, key=lambda pair: np.abs(self._cells[pair][40:58, 42:63] - small).mean())[1]
        return [OCRHit(str(count) if count > 1 else "7", (0, 0, 10, 10), 1.0 if count > 1 else 0.6)]

    # ── the input ───────────────────────────────────────────────────────
    def press_key(self, key, **_):
        self.keys.append(key)
        if key == "backpack" and self.key_works and self.page == "world":
            self.page = "bag"
        return True

    def click(self, x, y, **_):
        self.clicks.append((x, y))
        x, y = x * self.size[0] / 1280, y * self.size[1] / 720
        if self.page == "world":
            self.page = "bag" if y < 110 else self.page
        elif abs(x - (self.size[0] - 58)) < 25:
            for tab in BAG_TABS:
                if abs(y - self.size[1] / 2 - tab.y + 360) < 25:
                    self.tab, self.y, self.selected = tab.title, 0.0, None
        else:
            row = round((y + self.y - FIRST_ROW) / backpack.ROW_PITCH)
            columns = [abs(x - backpack.column_x(column, y, self.size[::-1])) for column in range(4)]
            index = row * 4 + columns.index(min(columns))
            assert min(columns) < 8 and index < len(self.tabs[self.tab])  # nothing else is ever clicked
            self.selected = index
            self.opened.append(name(self.tabs[self.tab][index][0]))
        return True

    def _scroll(self, by: float) -> None:
        self.y = min(self._end(), max(0.0, self.y + by))
        self.on_move()

    def swipe(self, x1, y1, x2, y2, **_):
        assert x1 == x2 and self.page == "bag"
        self.moves += 1
        if self.drag_works:
            self._scroll((y1 - y2) * self.size[1] / 720 - 9)  # the start of a drag moves nothing
        return True

    def scroll(self, x, y, *, dy, steps, **_):
        self.wheels += 1
        self._scroll(-dy / 120 * steps * 55)
        return True

    def move(self, x, y):
        return True

    def sleep(self, seconds):
        pass

    def log(self, text, **_):
        self.logs.append(text)

    def diagnostic(self, category, reason, image=None, details=None):
        self.kept.append((category, image, details))


@pytest.fixture
def kept(tmp_path, monkeypatch):
    """The files around a run: ``kept(tab, seeds)`` keeps album pictures, ``kept.report()`` reads the report."""
    monkeypatch.setattr(bag_scan, "report_path", lambda: tmp_path / "bag-scan.json")
    monkeypatch.setattr(bag_scan, "pictures_path", lambda tab: tmp_path / "pictures" / f"{tab}.npz")
    monkeypatch.setattr(bag_scan, "opened_path", lambda tab: tmp_path / "opened" / f"{tab}.npz")
    monkeypatch.setattr(scan_report, "write_message", lambda *_: None)
    monkeypatch.setattr(bag_scan, "certain_account_key", lambda: "CN:500000001")

    def keep(tab: str, seeds) -> None:
        save_pictures(tmp_path / "pictures" / f"{tab}.npz", {
            name(seed): album_picture(album_view(seed)) for seed in seeds}, len(seeds))

    keep.opened = lambda tab: load_pictures(tmp_path / "opened" / f"{tab}.npz")
    keep.report = lambda: json.loads((tmp_path / "bag-scan.json").read_text(encoding="utf-8"))
    return keep


def macros(game: Bag, items=ITEMS) -> BagMacros:
    return BagMacros(BagVision(RuntimeOps(game)), items)


def scan(game: Bag, tabs=("furniture",), items=ITEMS) -> bool:
    return bag_scan_task(macros(game, items), {"session": SESSION, "tabs": list(tabs)})


# ── whole runs ──────────────────────────────────────────────────────────
@pytest.mark.parametrize("view", VIEWS)
def test_names_and_counts_every_cell_on_every_screen(kept, view):
    furniture = [(seed, (1, 1, 2, 10 + seed, 7)[seed % 5]) for seed in range(70)]
    clothing = [(seed, 1) for seed in (100, 101, 101, 102, 103)]
    game = Bag({"家具": furniture, "服装": clothing}, view=view)
    assert scan(game, ["clothing", "furniture"]) is True
    report = kept.report()
    assert report["session"] == SESSION and report["status"] == "succeeded"
    results = report["results"]
    assert {tab: (result["cells"], result["unknown"]) for tab, result in results.items()} == {
        "furniture": (70, 0), "clothing": (5, 0)}
    assert results["clothing"]["items"] == [{"name": name(seed), "count": 1} for seed, _ in clothing]
    items = results["furniture"]["items"]
    assert [item["name"] for item in items] == [name(seed) for seed, _ in furniture]
    # The artwork behind a number can leave it open, never wrong. This one is much wilder than the game's.
    assert all(item["count"] in (count, None) for item, (_, count) in zip(items, furniture))
    assert sum(item["count"] is None for item in items) <= 5


@pytest.mark.parametrize("last_row", [586, 594, 600, 608])
def test_the_last_row_is_read_where_it_comes_to_rest(kept, last_row):
    game = Bag({"家具": [(seed, 1) for seed in range(66)]})
    game.last_row = last_row
    assert scan(game) is True
    result = kept.report()["results"]["furniture"]
    assert (result["cells"], [item["name"] for item in result["items"]][-2:]) == (66, [name(64), name(65)])


@pytest.mark.parametrize("last_row, moves", [(608, 2), (600, 3)])
def test_rows_that_rest_at_an_end_save_a_move(kept, last_row, moves):
    game = Bag({"家具": [(seed, 1) for seed in range(66)]})
    game.last_row, game.page, game.tab = last_row, "bag", "家具"
    game.y = game._end()
    vision = BagVision(RuntimeOps(game))
    BagMacros(vision, ITEMS)._walk(BAG_TABS[0], vision.settle(), lambda text: None, BagList())
    assert game.moves + game.wheels == moves


def test_an_item_new_to_the_game_is_only_counted_and_its_picture_kept(kept):
    # Its name on the card is not that of 物品1 or 物品2, however little is missing.
    game = Bag({"家具": [(seed, 1) for seed in range(15)]})
    assert scan(game, items={"furniture": living(range(12))}) is True
    result = kept.report()["results"]["furniture"]
    assert (result["cells"], result["unknown"], len(result["items"])) == (15, 3, 12)
    assert "3 格没认准" in "".join(kept.report()["lines"])
    (category, sheet, details), = game.kept
    assert (category, details["tab"], details["cells"], len(details["guesses"])) == ("bag_scan", "furniture", 15, 3)
    assert [guess.split(":")[0] for guess in details["guesses"]] == ["13", "14", "15"]
    assert sheet.shape == (720, 1280, 3)
    for index, seed in enumerate((12, 13, 14)):
        shown = sheet[:128:2, index * 128:(index + 1) * 128:2][FAR < 25].astype(int)
        assert min(range(15), key=lambda other: np.abs(shown - draw_cell(other)[FAR < 25]).mean()) == seed


def test_nothing_is_kept_when_every_cell_has_a_name(kept):
    game = Bag({"家具": [(seed, 1) for seed in range(15)]})
    assert scan(game) is True and game.kept == []


# ── whose backpack it is ────────────────────────────────────────────────
@pytest.mark.parametrize("uids, current, account", [
    ([], "CN:500000001", "CN:500000001"),  # no UID to be read: the client's current account
    ([], "default", "default"),
    (["500000001"], "CN:500000001", "CN:500000001"),
    (["500000002"], "CN:500000001", "CN:500000002"),  # another account is logged in than the client has open
    (["500000002"], None, "CN:500000002"),
    (["500000007", "500000001"], "CN:500000001", "CN:500000001"),  # one digit read wrong, once
])
def test_the_report_says_whose_backpack_it_is(kept, monkeypatch, uids, current, account):
    monkeypatch.setattr(bag_scan, "certain_account_key", lambda: current)
    game = Bag({"家具": [(seed, 1) for seed in range(5)]})
    game.uids = list(uids)
    assert scan(game) is True
    assert kept.report()["account"] == account


def test_nothing_is_scanned_for_an_account_that_would_be_a_guess(kept, monkeypatch):
    monkeypatch.setattr(bag_scan, "certain_account_key", lambda: None)
    game = Bag({"家具": [(0, 1)]})
    assert scan(game) is False
    report = kept.report()
    assert (report["status"], report["account"], report["results"], game.keys) == ("failed", None, {}, [])
    assert "哪个账号" in report["lines"][-1]


def test_an_account_is_certain_when_active_or_the_only_one(tmp_path):
    from maapetit.agent.cooking.record import certain_account_key, default_account_key
    assert certain_account_key(tmp_path) == "default"
    folder = tmp_path / "config" / "backpack" / "CN"
    folder.mkdir(parents=True)
    (folder / "500000001.json").write_text("{}", encoding="utf-8")
    assert certain_account_key(tmp_path) == "CN:500000001"
    (folder / "500000002.json").write_text("{}", encoding="utf-8")
    assert (certain_account_key(tmp_path), default_account_key(tmp_path)) == (None, "CN:500000001")
    (tmp_path / "config" / "account_state.json").write_text('{"current_uid": "500000002"}', encoding="utf-8")
    assert certain_account_key(tmp_path) == "CN:500000002"


def test_an_empty_tab(kept):
    assert scan(Bag({"家具": []})) is True
    assert kept.report()["results"]["furniture"] == {"cells": 0, "unknown": 0, "items": []}


def test_what_the_album_scan_kept_is_used_as_well(kept):
    """An item new to the program is not named, but the album's picture keeps others from being taken for it."""
    items = {"furniture": living([seed for seed in range(20) if seed != 7])}
    kept("furniture-living", range(20))
    game = Bag({"家具": [(seed, 1) for seed in range(20)]})
    assert scan(game, items=items) is True
    result = kept.report()["results"]["furniture"]
    assert [item["name"] for item in result["items"]] == [name(seed) for seed in range(20) if seed != 7]
    assert result["unknown"] == 1


# ── names read on the cards ─────────────────────────────────────────────
def lacking(seeds, without) -> dict[str, LivingItems]:
    """The items of ``seeds`` without the icon pack, and none of the icons of ``without`` here."""
    items = living(seeds)
    return {"furniture": replace(items, complete=False, pictures=tuple(
        None if seed in without else picture for seed, picture in zip(seeds, items.pictures)))}


@pytest.mark.parametrize("view", VIEWS)
def test_cells_no_picture_settles_are_opened_once_and_known_from_then_on(kept, view):
    seeds, without = range(70), (0, 3, 21, 40, 41, 69)
    items = lacking(seeds, without)
    game = Bag({"家具": [(seed, 1) for seed in seeds]}, view=view)
    assert scan(game, items=items) is True
    result = kept.report()["results"]["furniture"]
    assert [item["name"] for item in result["items"]] == [name(seed) for seed in seeds] and result["unknown"] == 0
    assert game.opened == [name(seed) for seed in (69, 40, 41, 21, 0, 3)]  # from the end of the list back to its top
    assert set(kept.opened("furniture")) == {name(seed) for seed in without} and game.kept == []

    again = Bag({"家具": [(seed, 1) for seed in seeds]}, view=view)
    assert scan(again, items=items) is True
    assert again.opened == [] and kept.report()["results"]["furniture"] == result


def test_clothing_is_one_a_cell_whatever_the_picture_looks_like(kept, monkeypatch):
    read = []
    monkeypatch.setattr(BagVision, "count", lambda *_, **__: read.append(1))
    assert scan(Bag({"服装": [(seed, 7) for seed in range(100, 110)]}), ["clothing"]) is True
    assert [item["count"] for item in kept.report()["results"]["clothing"]["items"]] == [1] * 10
    assert not read


def test_a_scan_counts_even_when_its_pictures_cannot_be_kept(kept, monkeypatch):
    def full(*_):
        raise OSError("disk full")

    monkeypatch.setattr(bag_scan, "save_pictures", full)
    game = Bag({"家具": [(seed, 1) for seed in range(100, 112)]})  # not among the furniture that has icons
    monkeypatch.setitem(ITEMS, "furniture", bare(range(100, 112)))
    assert scan(game, ["furniture"]) is True
    assert game.opened
    assert kept.report()["results"]["furniture"]["unknown"] == 0


def test_a_number_on_a_kept_cell_is_not_part_of_the_item(kept):
    items = lacking(range(12), (4, 8))
    assert scan(Bag({"家具": [(seed, 35) for seed in range(12)]}), items=items) is True
    game = Bag({"家具": [(seed, 1 if seed == 4 else 7) for seed in range(12)]})
    assert scan(game, items=items) is True and game.opened == []
    counts = [item["count"] for item in kept.report()["results"]["furniture"]["items"]]
    assert all(count in (1 if seed == 4 else 7, None) for seed, count in enumerate(counts))


def test_a_card_without_a_known_name_leaves_the_cell_unknown(kept):
    game = Bag({"家具": [(seed, 1) for seed in range(12)]})
    game.card_says = lambda seed: ("新出的家具", "摆件·其他") if seed == 4 else (name(seed), "摆件·其他")
    assert scan(game, items=lacking(range(12), (4, 8))) is True
    result = kept.report()["results"]["furniture"]
    assert result["unknown"] == 1 and name(4) not in [item["name"] for item in result["items"]]
    assert list(kept.opened("furniture")) == [name(8)] and "新出的家具" in "".join(game.logs)


def test_opening_ends_when_no_card_shows_a_name(kept):
    game = Bag({"家具": [(seed, 1) for seed in range(40)]})
    game.card_says = lambda seed: ()
    assert scan(game, items=lacking(range(40), range(10, 30))) is True
    assert len(set(game.opened)) == 4 and kept.report()["results"]["furniture"]["unknown"] == 20
    assert kept.opened("furniture") == {} and "读不到名字" in "".join(kept.report()["lines"])


def test_nothing_is_clicked_where_the_cell_is_not_there_any_more():
    game = Bag({"家具": [(seed, 1) for seed in range(12)]}, page="bag")
    game.tab = "家具"
    vision = BagVision(RuntimeOps(game))
    row = vision.rows(vision.settle())[1]
    assert vision.read_card(row.centres[2], draw_cell(9)) == () and game.clicks == []
    assert vision.read_card(row.centres[2], row.cells[2]) == (name(6), "摆件·其他") and game.opened == [name(6)]
    # Selected already: its card is open.
    assert vision.read_card(row.centres[2], row.cells[2])[0] == name(6) and len(game.clicks) == 1


@pytest.mark.parametrize("view", [(1920, 1080), (1920, 1200), (3440, 1440)])
def test_a_card_is_read_in_the_proportions_of_the_game(view):
    """L1 undoes the width of an ultrawide screen itself, so the reader must not stretch it, too."""
    game = Bag({"家具": [(1, 1)]}, view=view)
    ops, seen = RuntimeOps(game), []
    ops.read = lambda image, roi, **options: seen.append(options["width_scale"]) or []  # type: ignore[method-assign]
    BagVision(ops).card(ops.observe())
    assert seen == [pytest.approx(game.frame_viewport.vertical_scale)]


def test_the_card_of_the_item_before_is_not_taken_for_this_one():
    game = Bag({"家具": [(seed, 1) for seed in range(12)]}, page="bag")
    game.tab, game.selected = "家具", 0
    vision = BagVision(RuntimeOps(game))
    row = vision.rows(vision.settle())[1]
    looks = []

    def late(seed):
        looks.append(seed)
        return (name(0 if len(looks) < 4 else seed), "摆件·其他")  # the ring moves before the card changes

    game.card_says = late
    assert vision.read_card(row.centres[1], row.cells[1])[0] == name(5)


def test_a_stop_while_cards_are_read_keeps_nothing(kept):
    game = Bag({"家具": [(seed, 1) for seed in range(12)]})

    def says(seed):
        game.stopped = len(game.opened) > 1
        return name(seed), "摆件·其他"

    game.card_says = says
    with pytest.raises(TaskStopped):
        scan(game, items=lacking(range(12), (4, 8)))
    assert kept.opened("furniture") == {} and kept.report()["status"] == "stopped"


# ── getting there ───────────────────────────────────────────────────────
def test_the_button_is_clicked_when_the_key_does_nothing(kept):
    game = Bag({"家具": [(seed, 1) for seed in range(4)]})
    game.key_works = False
    assert scan(game) is True
    assert game.keys == ["backpack"] and len(kept.report()["results"]["furniture"]["items"]) == 4


def test_an_open_backpack_is_used_as_it_is(kept):
    game = Bag({"家具": [(seed, 1) for seed in range(4)]}, page="bag")
    assert scan(game) is True and game.keys == []


def test_nothing_is_pressed_on_another_page(kept):
    game = Bag({"家具": [(0, 1)]}, page="shop")
    assert scan(game) is False
    assert game.keys == [] and game.clicks == [] and "主界面" in kept.report()["lines"][-1]


def test_the_wheel_takes_over_when_drags_do_nothing(kept):
    game = Bag({"家具": [(seed, 1) for seed in range(60)]})
    game.drag_works = False
    assert scan(game) is True
    assert len(kept.report()["results"]["furniture"]["items"]) == 60 and game.wheels > 5


def test_a_changed_page_ends_the_scan(kept):
    game = Bag({"家具": [(seed, 1) for seed in range(60)], "服装": [(seed, 1) for seed in range(60)]})

    def leave():
        if game.y > 300:
            game.tab, game.y = "服装", 0.0

    game.on_move = leave
    assert scan(game) is False
    assert kept.report()["results"] == {} and "已经不在" in kept.report()["lines"][-1]


def test_a_stop_is_reported_and_passed_on(kept):
    game = Bag({"家具": [(seed, 1) for seed in range(60)]})
    game.on_move = lambda: setattr(game, "stopped", game.y > 300)
    with pytest.raises(TaskStopped):
        scan(game)
    assert kept.report()["status"] == "stopped"


@pytest.mark.parametrize("params", [{}, {"session": "x", "tabs": ["furniture"]}, {"session": SESSION, "tabs": ["food"]},
                                    {"session": SESSION, "tabs": "furniture"}])
def test_parameters_that_make_no_sense_start_nothing(kept, params):
    game = Bag({})
    assert bag_scan_task(macros(game), params) is False
    assert game.keys == [] and "未开始" in game.logs[-1]


def test_the_tabs_run_in_the_backpacks_order():
    assert [tab.key for tab in BagPlan.parse({"session": SESSION, "tabs": ["clothing", "furniture"]}).tabs] == [
        "furniture", "clothing"]


# ── numbers ─────────────────────────────────────────────────────────────
class Reader:
    """L1 as far as reading a number needs it: each call gives the next of ``texts``."""

    def __init__(self, *texts: tuple[str, float]):
        self.texts = list(texts)

    def read(self, frame, roi, **_):
        text, score = self.texts.pop(0)
        return [OCRHit(text, (0, 0, 10, 10), score)] if text else []


def count(cell: np.ndarray, *texts: tuple[str, float], views=()) -> int | None:
    return BagVision(Reader(*texts)).count(cell, views)  # type: ignore[arg-type]


def larger(cell: np.ndarray) -> np.ndarray:
    """The cell as the game draws it when it is selected, its number away from its usual place."""
    return cv2.warpAffine(cell, np.float32([[1.12, 0, -3], [0, 1.12, -7]]), (64, 64), borderMode=cv2.BORDER_REPLICATE)


@pytest.mark.parametrize("number", (3, 36, 48))
def test_the_number_of_a_selected_item_is_read_and_never_taken_for_none(number):
    # Realtest 2026-12-22: three benches, the item selected, were counted as one.
    cell = larger(draw_cell(3, number))
    assert not backpack.looks_like(cell, str(number)) and backpack.digit_near(cell)
    assert count(cell, (str(number), 1.0), (str(number), 1.0)) == number
    assert count(cell, (str(number), 1.0), ("8", 1.0)) is None  # the looks do not agree
    assert count(cell, (str(number), 1.0), (str(number), 0.8)) is None
    assert count(cell, ("", 0.0), (str(number), 1.0)) is None
    assert count(cell, ("1", 1.0), ("1", 1.0)) is None  # a single item has no number at all


def test_artwork_alone_is_one_item():
    assert count(draw_cell(3), ("7", 0.6), ("7", 0.6)) == 1
    assert count(draw_cell(3), ("", 0.0), ("", 0.0)) == 1


def test_other_pictures_of_a_cell_settle_a_number_one_does_not_show():
    poor, plain = larger(draw_cell(3, 36)), draw_cell(3, 36)
    unread = [("", 0.0), ("36", 1.0)]
    assert count(poor, *unread, *unread, ("36", 1.0), views=[poor, plain]) == 36
    assert count(poor, *unread, ("36", 1.0), ("8", 1.0), views=[plain, draw_cell(3, 8)]) is None  # they differ
    covered = draw_cell(3)  # as when the cursor is over the number
    nothing = [("", 0.0), ("", 0.0)]
    assert count(poor, *unread, *nothing, *unread, views=[covered, poor]) is None
    assert count(poor, *unread, *nothing, *nothing, views=[covered, covered]) == 1


# ── the grid ────────────────────────────────────────────────────────────
@pytest.mark.parametrize("scrolled", range(0, 69, 4))
def test_rows_are_placed_right_where_the_list_fades_out(scrolled):
    game = Bag({"家具": [(seed, 1) for seed in range(66)]})
    game.page, game.tab, game.y = "bag", "家具", scrolled
    rows = BagVision(RuntimeOps(game)).rows(BagVision(RuntimeOps(game)).settle())
    assert len(rows) >= 7
    for row in rows:
        nearest = round((row.y + scrolled - FIRST_ROW) / backpack.ROW_PITCH)
        assert abs(FIRST_ROW + nearest * backpack.ROW_PITCH - scrolled - row.y) <= 2


def test_a_covered_disc_does_not_lose_its_cell():
    game = Bag({"家具": [(seed, 1) for seed in range(32)]}, page="bag")
    game.tab = "家具"
    assert [len(row.cells) for row in backpack.bag_rows(game.capture())] == [4] * 8
    game.cover = (1070, 125)  # over the edge of a disc of the second row
    assert len(backpack._discs(game.capture())[0]) < 32
    assert [len(row.cells) for row in backpack.bag_rows(game.capture())] == [4] * 8


def test_pages_that_share_no_row_are_refused():
    game = Bag({"家具": [(seed, 1) for seed in range(100)]}, page="bag")
    game.tab = "家具"
    cells = BagList()
    cells.add(backpack.bag_rows(game.capture()))
    game.y = 1200.0
    with pytest.raises(DetectionFailed, match="接不上"):
        cells.add(backpack.bag_rows(game.capture()))


# ── telling items apart ─────────────────────────────────────────────────
def album_view(seed: int, moment: int = 0) -> np.ndarray:
    """The item as the album shows it: on the wide disc, above its name."""
    crop = np.full((160, 180, 3), item_pictures.PAPER, np.float32)
    quality = quality_of(seed)
    start = end = shimmering(180, moment)
    if quality != item_pictures.SHIMMER:
        start, end = (np.array(colour, np.float32) for colour in item_pictures.ALBUM_DISCS[quality])
    y, x = np.mgrid[:160, :180]
    disc = ((x - 90) / 69) ** 2 + ((y - 72) / 49) ** 2 < 1
    down = np.clip((y - 74) / 44, 0, 1)[:, :, None]
    crop[disc] = np.broadcast_to(start + (end - start) * down, crop.shape)[disc]
    small = cv2.resize(icon(seed), (118, 118), interpolation=cv2.INTER_AREA)[12:].astype(np.float32)
    cover = small[:, :, 3:] / 255
    area = crop[:106, 31:149]
    area[:] = area * (1 - cover) + small[:, :, :3] * cover
    return crop.astype(np.uint8)


NOTHING = living([])


def tell(matcher: ItemMatcher, cell: np.ndarray):
    """One cell on its own."""
    return matcher.name([matcher.look(cell)])[0]


def bare(seeds) -> LivingItems:
    """The names and qualities of items whose icons are missing."""
    items = living(seeds)
    return replace(items, complete=False, pictures=(None,) * len(items.names))


def test_the_album_shows_quality_and_item():
    pictures = {name(seed): album_picture(album_view(seed)) for seed in range(30)}
    assert [picture.quality for picture in pictures.values()] == [quality_of(seed) for seed in range(30)]
    matcher = ItemMatcher(bare(range(30)), pictures, stacks=True)
    matches = [tell(matcher, draw_cell(seed)) for seed in range(30)]
    assert all(match.name == name(seed) for seed, match in enumerate(matches) if match.sure)
    assert sum(match.sure for match in matches) >= 27


@pytest.mark.parametrize("synced", range(len(SHIMMERS)))
def test_the_shimmering_disc_may_have_changed_its_colour_since_the_sync(synced):
    seeds = [seed for seed in range(60) if quality_of(seed) == item_pictures.SHIMMER]
    pictures = {name(seed): album_picture(album_view(seed, synced)) for seed in seeds}
    assert {picture.quality for picture in pictures.values()} == {item_pictures.SHIMMER}
    matcher = ItemMatcher(bare(seeds), pictures, stacks=True)
    for moment in range(len(SHIMMERS)):
        cells = {seed: draw_cell(seed, moment=moment) for seed in seeds}
        assert {item_pictures.cell_disc(cell)[0] for cell in cells.values()} == {item_pictures.SHIMMER}
        matches = {seed: tell(matcher, cell) for seed, cell in cells.items()}
        assert all(match.name == name(seed) for seed, match in matches.items() if match.sure)
        assert sum(match.sure for match in matches.values()) >= len(seeds) - 1


def test_icons_name_every_item_without_a_sync():
    matcher = ItemMatcher(living(range(60)), {}, stacks=True)
    assert [tell(matcher, draw_cell(seed)).name for seed in range(60)] == [name(seed) for seed in range(60)]


@pytest.mark.parametrize("dx, dy", [(0, 4), (-3, 1), (4, -4)])
def test_an_item_may_stand_beside_its_pictures_place(dx, dy):
    matcher = ItemMatcher(living(range(60)), {}, stacks=True)
    for seed in (3, 8, 26):
        flat = np.empty((64, 64, 3), np.float32)
        flat[:] = DISC_COLOURS[quality_of(seed) - 1]
        whole = icon_picture(icon(seed))
        moved = item_pictures.ItemPicture(*(np.roll(layer, (dy, dx), axis=(0, 1)) for layer in (whole.paint, whole.cover, whole.clear)))
        match = tell(matcher, moved.on(flat).astype(np.uint8))
        assert match.sure and match.name == name(seed) and match.score > 0.97


def twins(*others: int) -> LivingItems:
    """物品5 and 物品10, whose icons are the same, with other items around them."""
    items = living(sorted({5, 10, *others}))
    pictures = list(items.pictures)
    pictures[items.names.index(name(10))] = pictures[items.names.index(name(5))]
    return replace(items, pictures=tuple(pictures))


def test_two_items_that_look_alike_are_not_told_apart_on_their_own():
    match = tell(ItemMatcher(twins(), {}, stacks=True), draw_cell(5))
    assert match.score > 0.95 and not match.sure


def test_the_place_in_the_list_tells_items_that_look_alike():
    assert quality_of(5) == quality_of(10)
    matcher = ItemMatcher(twins(*range(20)), {}, stacks=True)

    def named(seeds):
        """The list as the game would show it; 物品10 looks like 物品5."""
        looks = [matcher.look(draw_cell(5 if seed == 10 else seed)) for seed in seeds]
        return [match.name if match.sure else None for match in matcher.name(looks)]

    both = list(range(20))
    assert named(both) == [name(seed) for seed in both]
    after = [seed for seed in both if seed != 5]
    assert named(after) == [name(seed) for seed in after]
    # Nothing between the two: it could be either.
    alone = [seed for seed in both if seed not in (5, 6, 7, 8, 9)]
    assert named(alone) == [None if seed == 10 else name(seed) for seed in alone]
    # Sorted another way, no place says anything.
    mixed = both[::-1]
    assert named(mixed) == [None if seed in (5, 10) else name(seed) for seed in mixed]


def test_clothing_repeats_and_furniture_does_not():
    seeds = sorted([*range(30), 5])
    for stacks in (True, False):
        matcher = ItemMatcher(living(range(32)), {}, stacks=stacks)
        named = [match.name for match in matcher.name([matcher.look(draw_cell(seed)) for seed in seeds]) if match.sure]
        assert named == [name(seed) for seed in seeds if not stacks or seed != 5]


def test_a_poor_cell_between_two_of_the_same_piece_is_not_certain():
    """Review of #1602: leaving the cell out was thought to cost one of the two around it."""
    items = living(range(32))
    places = [*range(12), 12, 12, 12, *range(13, 24)]
    looks = [Look({place: 0.50 if index == 13 else 0.95}) for index, place in enumerate(places)]
    named = ItemMatcher(items, {}, stacks=False).name(looks)
    assert [match.sure for match in named] == [index != 13 for index in range(len(places))]
    assert [match.name for match in named] == [items.names[place] for place in places]


def test_an_item_out_of_its_place_is_not_certain():
    seeds = [*range(25), 3, *range(25, 45)]
    matcher = ItemMatcher(living(range(45)), {}, stacks=False)
    matches = matcher.name([matcher.look(draw_cell(seed)) for seed in seeds])
    assert [match.sure for match in matches] == [index != 25 for index in range(len(seeds))]


def test_names_read_a_little_wrong_in_the_album_find_their_item():
    items = LivingItems(("膨膨杏鲍菇服", "嘭嘭杏鲍菇服", "深澜背带裙", "烈火萝萝", "甲乙丙丁", "甲乙丙戊"),
                        np.array([1, 2, 2, 2, 3, 3], np.uint8), (b"",) * 6)
    matcher = ItemMatcher(items, {}, stacks=False)

    def found(read: str, quality: int | None, album=()):
        place = matcher._place_of(read, quality, dict.fromkeys(album))
        return None if place is None else items.names[place]

    assert found("嘭嘭杏鲍菇服", 2) == "嘭嘭杏鲍菇服"
    assert found("膨嘭杏鲍菇服", 2) == "嘭嘭杏鲍菇服"  # the quality leaves only one
    assert found("膨嘭杏鲍菇服", None) is None
    assert found("深澜背帯裙", 2) == "深澜背带裙" and found("深澜背裙", 2) == "深澜背带裙"
    assert found("深澜背帯裙", 2, album=["深澜背带裙"]) is None  # that one was read by its own name
    assert found("3烈火萝萝", 2) == found("烈火萝萝x", 2) == "烈火萝萝"
    assert found("甲乙丙己", 3) is None and found("新的家具", 3) is None


@pytest.mark.parametrize("one, other, expected", [
    ("甲乙", "甲乙", False), ("甲乙", "甲丙", True), ("甲乙", "甲", True), ("乙", "甲乙", True), ("甲乙丙", "甲丙", True),
    ("甲乙", "乙甲", False), ("甲乙丙", "甲", False), ("甲乙丙丁", "甲丙乙丁", False)])
def test_one_edit(one, other, expected):
    assert item_matching.one_edit(one, other) is expected and item_matching.one_edit(other, one) is expected


def test_an_item_is_not_taken_for_a_look_alike_whose_picture_is_missing():
    """物品10 has 物品5's icon. Only 物品5 was synced or opened before; the cell may be either."""
    seen = {name(5): album_picture(album_view(5))}
    opened = {name(5): item_pictures.cell_picture(draw_cell(5))}
    pair = twins(*range(20))
    pair = replace(pair, alike={5: ((10, 1.0),), 10: ((5, 1.0),)})
    one_icon = replace(pair, complete=False, pictures=tuple(None if place == 10 else picture for place, picture in enumerate(pair.pictures)))
    for items in (pair, one_icon):
        for matcher in (ItemMatcher(items, seen, stacks=True), ItemMatcher(items, {}, opened, stacks=True)):
            assert not tell(matcher, draw_cell(5)).sure
        both = ItemMatcher(items, {}, {**opened, name(10): item_pictures.cell_picture(draw_cell(11))}, stacks=True)
        assert tell(both, draw_cell(5)).name == name(5)
    alone = replace(one_icon, alike={})
    assert tell(ItemMatcher(alone, {}, opened, stacks=True), draw_cell(5)).sure  # what the list of look-alikes is for


def test_an_item_without_any_picture_is_never_certain():
    items = replace(living(range(12)), alike={3: ((8, 1.0),)}, complete=False)
    items = replace(items, pictures=tuple(None if place == 8 else picture for place, picture in enumerate(items.pictures)))
    matcher = ItemMatcher(items, {}, stacks=True)
    looks = [matcher.look(draw_cell(3 if seed == 8 else seed)) for seed in range(12)]
    # The place in the list says 物品8, but nothing here shows what that looks like.
    assert [match.sure for match in matcher.name(looks)] == [seed != 8 for seed in range(12)]


def test_the_name_on_a_card_has_to_fit_the_quality_of_the_cell():
    items = LivingItems(("甲乙围栏", "甲乙丙戊", "嘭嘭杏鲍菇服", "1号花箱"), np.array([1, 1, 2, 1], np.uint8), (None,) * 4)
    matcher = ItemMatcher(items, {}, stacks=True)
    white, blue = (draw_cell(next(seed for seed in range(9) if quality_of(seed) == quality)) for quality in (1, 2))
    assert matcher.named_on_card(blue, ("嘭嘭杏鲍菇服", "上衣·外套")) == "嘭嘭杏鲍菇服"
    assert matcher.named_on_card(blue, ("膨嘭杏鲍菇服", "上衣·外套")) == "嘭嘭杏鲍菇服"
    assert matcher.named_on_card(white, ("嘭嘭杏鲍菇服",)) is None
    assert matcher.named_on_card(white, ("甲乙国栏",)) == matcher.named_on_card(white, ("I甲乙国栏",)) == "甲乙围栏"
    assert matcher.named_on_card(white, ("1号花箱",)) == "1号花箱" and matcher.named_on_card(white, ("2号花箱",)) is None
    # One character off can be an item that is new to the game.
    assert matcher.named_on_card(white, ("甲乙丙己",)) is None and matcher.named_on_card(white, ()) is None


def test_no_pictures_no_match():
    assert tell(ItemMatcher(NOTHING, {}, stacks=True), draw_cell(1)) is None
    assert ItemMatcher(NOTHING, {}, stacks=True).name([]) == []


def test_a_quality_no_picture_has_is_no_match():
    assert quality_of(6) != quality_of(5)
    assert tell(ItemMatcher(living([5]), {}, stacks=True), draw_cell(6)) is None


def test_without_all_icons_a_poor_likeness_is_not_enough():
    whole = living(range(40))
    bare = LivingItems(whole.names, whole.quality, whole.pictures, complete=False)
    faint = Look({20: 0.68})
    for items, expected in ((whole, True), (bare, False)):
        matcher = ItemMatcher(items, {}, stacks=True)
        looks = [faint if seed == 20 else matcher.look(draw_cell(seed)) for seed in range(40)]
        assert [match.sure for match in matcher.name(looks)] == [expected or seed != 20 for seed in range(40)]


# ── the items, and where their icons come from ──────────────────────────
def test_the_programs_items_are_those_of_the_handbook_in_the_backpacks_order(tmp_path):
    found = handbook_resources.living_items(pack=tmp_path / "none.npz", icons=tmp_path / "none")
    for section, items in found.items():
        handbook = json.loads((ROOT / f"client/src/data/handbook/{section}.json").read_text(encoding="utf-8"))["items"]
        last = {"wall", "flooring"}
        handbook.sort(key=lambda item: (item["kind"] in last, -item["quality"], item["id"]))
        assert items.names == tuple(item["name"] for item in handbook)
        assert items.quality.tolist() == [item["quality"] for item in handbook]
        with pytest.raises(ValueError):
            items.quality[0] = 0
        assert not items.complete and set(items.icons()) == {None}


def pack(path, **changed):
    """An icon pack with one piece of furniture and one of clothing, and one without a picture."""
    blobs = [cv2.imencode(".webp", icon(seed))[1].tobytes() for seed in (1, 2)] + [b""]
    content = {"section": np.array([0, 1, 1], np.uint8), "names": np.array(["花野栖居舞台", "肤色 #1", "肤色 #2"]),
               "ends": np.cumsum([len(blob) for blob in blobs]), "pictures": np.frombuffer(b"".join(blobs), np.uint8)}
    np.savez(path, **content | changed)
    return path


def test_icons_come_from_the_pack_and_what_it_lacks_from_the_client(tmp_path):
    icons = tmp_path / "icons"
    icons.mkdir()
    for title, seed in (("花野栖居舞台", 3), ("肤色 #2", 4)):
        cv2.imencode(".png", icon(seed))[1].tofile(icons / f"{title}.png")
    (icons / "肤色 #3.png").write_bytes(b"not a picture")

    def pictures(path):
        found = handbook_resources.living_items(pack=path, icons=icons)
        return {title: picture for items in found.values()
                for title, picture in zip(items.names, items.icons()) if picture is not None}

    named = pictures(pack(tmp_path / "pack.npz"))
    assert set(named) == {"花野栖居舞台", "肤色 #1", "肤色 #2"}
    assert np.abs(named["花野栖居舞台"].astype(int) - icon(1)).mean() < 10  # the pack's, not the client's
    np.testing.assert_array_equal(named["肤色 #2"], icon(4))

    assert set(pictures(tmp_path / "none.npz")) == {"花野栖居舞台", "肤色 #2"}


def test_icons_are_looked_for_where_the_client_keeps_its_data(tmp_path, monkeypatch):
    monkeypatch.setenv("MAAPETIT_DATA_DIR", str(tmp_path))
    installed = tmp_path / "cache/resource-packs/living-icons.npz"
    single = tmp_path / "cache/aggregator/icons/肤色 #2.png"
    for path in (installed, single):
        path.parent.mkdir(parents=True)
    pack(installed)
    cv2.imencode(".png", icon(4))[1].tofile(single)
    found = {title for items in handbook_resources.living_items().values()
             for title, picture in zip(items.names, items.icons()) if picture is not None}
    assert found == {"花野栖居舞台", "肤色 #1", "肤色 #2"}


def test_all_icons_one_by_one_are_as_good_as_the_pack(tmp_path):
    listed, icons = tmp_path / "items.json", tmp_path / "icons"
    listed.write_text(json.dumps({"furniture": [["花箱", 3], ["围栏", 1]], "clothing": [["三角眉", 2]]}), encoding="utf-8")
    alike = tmp_path / "alike.json"
    alike.write_text(json.dumps({"furniture": [], "clothing": []}), encoding="utf-8")
    icons.mkdir()

    def complete():
        found = handbook_resources.living_items(listed, tmp_path / "none.npz", icons, alike)
        return [found[section].complete for section in ("furniture", "clothing")]

    assert complete() == [False, False]
    for seed, title in enumerate(("花箱", "三角簇眉")):  # the second as the BWIKI calls it
        cv2.imencode(".png", icon(seed))[1].tofile(icons / f"{title}.png")
    assert complete() == [False, True]
    cv2.imencode(".png", icon(5))[1].tofile(icons / "围栏.png")
    assert complete() == [True, True]


@pytest.mark.parametrize("changed", [
    {"ends": np.array([5, 3, 9])}, {"ends": np.array([5])}, {"section": np.array([0, 1, 7])}, None])
def test_a_pack_that_cannot_be_used_counts_as_missing(tmp_path, changed):
    path = tmp_path / "pack.npz"
    if changed is None:
        path.write_bytes(b"half a download")
    else:
        pack(path, **changed)
    assert not any(handbook_resources.living_items(pack=path, icons=tmp_path)["clothing"].pictures)


def test_a_pack_installed_later_is_found(tmp_path):
    path = tmp_path / "pack.npz"
    assert not any(handbook_resources.living_items(pack=path, icons=tmp_path)["clothing"].pictures)
    pack(path)
    assert any(handbook_resources.living_items(pack=path, icons=tmp_path)["clothing"].pictures)


def test_many_cards_to_open_without_the_pack_are_announced(kept):
    for without, expected in ((range(25), True), (range(3), False)):
        assert scan(Bag({"家具": [(seed, 1) for seed in range(28)]}), items=lacking(range(28), without))
        assert any("先下载图标资源包会快很多" in line for line in kept.report()["lines"]) is expected
        assert kept.report()["results"]["furniture"]["unknown"] == 0


def test_the_list_of_look_alikes_fits_the_items(tmp_path):
    found = handbook_resources.living_items(pack=tmp_path / "none.npz", icons=tmp_path / "none")
    furniture, clothing = found["furniture"], found["clothing"]
    for items in (furniture, clothing):
        assert items.alike
        for place, others in items.alike.items():
            for other, alike in others:
                assert items.quality[place] == items.quality[other] and 0.7 <= alike <= 1
                assert (place, alike) in items.alike[other]
    sofa = furniture.names.index("果果乐沙发")
    assert (furniture.names.index("成熟气质沙发"), 1.0) in furniture.alike[sofa]


def test_pictures_survive_the_disk(tmp_path):
    path = tmp_path / "new" / "tab.npz"
    before = {name(seed): album_picture(album_view(seed)) for seed in range(3)}
    save_pictures(path, before, 4)
    after = load_pictures(path)
    assert list(after) == list(before) and item_pictures.pictures_for(path) == 4
    for one, other in zip(before.values(), after.values()):
        assert one.quality == other.quality and np.array_equal(one.clear, other.clear)
        assert np.abs(one.paint - other.paint).max() <= 1 and np.abs(one.cover - other.cover).max() < 0.01
    assert [found.name for found in path.parent.iterdir()] == ["tab.npz"]


def test_files_that_cannot_be_used_count_as_missing(tmp_path, monkeypatch):
    path = tmp_path / "tab.npz"
    assert load_pictures(path) == {} and item_pictures.pictures_for(path) is None
    path.write_bytes(b"PK\x03\x04 broken")
    assert load_pictures(path) == {} and item_pictures.pictures_for(path) is None
    save_pictures(path, {"甲": icon_picture(icon(1))}, 1)
    monkeypatch.setattr(item_pictures, "FORMAT", 99)
    assert load_pictures(path) == {} and item_pictures.pictures_for(path) is None


# ── numbers ─────────────────────────────────────────────────────────────
@pytest.mark.parametrize("count", [1, 2, 4, 9, 10, 35, 67, 80, 99])
def test_numbers(count):
    vision = BagVision(RuntimeOps(Bag({"家具": [(seed, count) for seed in (1, 4, 8)]})))
    for seed in (1, 4, 8):
        assert vision.count(draw_cell(seed, count)) == count


def test_dark_artwork_is_not_a_number_and_a_misread_one_is_not_certain():
    game = Bag({"家具": [(1, 1)]})
    vision = BagVision(RuntimeOps(game))
    dark = icon(1)
    cv2.rectangle(dark, (110, 100), (150, 150), (30, 35, 40, 255), -1)
    assert vision.count(icon_picture(dark).on(DISC_COLOURS[0]).astype(np.uint8)) == 1  # "read" as a 7
    game._read_number = lambda picture: [OCRHit("9", (0, 0, 10, 10), 1.0)]
    assert vision.count(draw_cell(1, 9)) == 9 and vision.count(draw_cell(1, 4)) is None
    game._read_number = lambda picture: []
    assert vision.count(draw_cell(1, 4)) is None
