"""The scan of the neighbors' gift preferences (``maapetit.next.neighbor_scan``), from the parameters to the report.

A small stand-in for the game sits below L1: it draws the profile page and the faces above it, answers
the key, clicks, drags and the wheel, and "reads" text it knows is there. After a click it shows the
neighbor before for some looks, as the game does. The things are made up; how well real ones are told
apart was measured on a recording, which is not part of the repository.
"""

from __future__ import annotations

from dataclasses import dataclass, field
import importlib.util
import json
from pathlib import Path

import cv2
import numpy as np
import pytest

from maapetit.agent.game_view import GameViewport
from maapetit.agent.img_types import OCRHit
from maapetit.agent.next.l1.runtime_adapter import RuntimeOps
from maapetit.agent.next.l2 import Gifts, Mark, NeighborGifts, NeighborVision
from maapetit.agent.next.l2 import neighbor_page as page
from maapetit.agent.next.l2.cooking_resources import GIFT_KINDS, GIFT_LIST, gift_icons, neighbor_gifts
from maapetit.agent.next.l3 import NeighborMacros
from maapetit.agent.next.l3.neighbors import found_out
from maapetit.agent.next.l4 import neighbor_scan, scan_report
from maapetit.agent.next.l4.neighbor_scan import neighbor_scan_task
from maapetit.agent.stats_accounts import compute_uid_ocr_roi
from maapetit.agent.task_control import TaskStopped

ROOT = Path(__file__).resolve().parents[1]
SESSION = "0123456789abcdef" * 2
VIEWS = [(1920, 1080), (2560, 1600), (3440, 1440)]
UID_ROI = compute_uid_ocr_roi((720, 1280))
REGIONS = (page.HEADER, page.MENU, page.PANEL, page.HUD, page.STATUS)
GROUND, FACE = (62, 44, 15), (56, 36, 13)
# How the marks of the game are off the ground: a thing and a tag that are not found out, a tag that is.
HIDDEN_ITEM, HIDDEN_TAG, SHOWN_TAG = (9, 13, 7), (11, 16, 8), (47, 61, 33)
NAMES = "甲乙丙丁戊己庚辛壬癸"


def icon(name: str) -> np.ndarray:
    rng = np.random.default_rng(sum(map(ord, name)))
    image = np.zeros((106, 106, 4), np.uint8)
    for _ in range(6):
        shape = rng.normal(53, 24, (4, 2)).clip(8, 98).astype(np.int32)
        cv2.fillConvexPoly(image, cv2.convexHull(shape), (*(int(v) for v in rng.integers(30, 250, 3)), 255))
        cv2.polylines(image, [cv2.convexHull(shape)], True, (40, 45, 60, 255), 2)
    return image


@dataclass
class Person:
    """One neighbor of the small game: the marks of the page, by kind. "*" is a thing, "" not found out."""

    name: str
    love: list[str] = field(default_factory=lambda: ["*木马", "*"])
    like: list[str] = field(default_factory=lambda: ["红色", "", "木制", "头部饰品", ""])
    dislike: list[str] = field(default_factory=lambda: ["", "*"])
    status: str = "安居休闲"
    diary: bool = True


# In another order than the page has them, as for some neighbors in the handbook.
LISTED = {"love": Gifts(("木马", "风车"), ()), "like": Gifts((), ("木制", "浪漫", "红色", "头部饰品", "含海鲜")),
          "dislike": Gifts(("杂草",), ("古典",))}
FOUND = {"love": {"木马": True, "风车": False},
         "like": {"木制": True, "红色": True, "头部饰品": True, "浪漫": False, "含海鲜": False},
         "dislike": {"杂草": False, "古典": False}}
ICONS = {name: icon(name) for name in ("木马", "风车", "杂草", "灯塔")}


def neighbors(names) -> dict[str, NeighborGifts]:
    return {f"友{name}": NeighborGifts(f"n{NAMES.index(name)}", f"友{name}", LISTED) for name in names}


class Stars:
    """What ``RuntimeOps`` uses of a ``Runtime``, played by the pages of a few neighbors."""

    def __init__(self, people: list[Person], *, where="world", chosen=0, view=(1920, 1080)):
        self.people, self.where, self.chosen, self.shown = people, where, chosen, chosen
        self.frame_viewport = viewport = GameViewport(view, top=0, height=view[1])
        self.capture_horizontal_scale = viewport.horizontal_scale
        self.size = round(1280 / viewport.horizontal_scale), round(720 / viewport.vertical_scale)
        self.faces_at = 0.0  # how far the faces are moved to the left
        self.late = 0        # looks until the page shows the chosen neighbor, and then stands still
        self.stopped = False
        self.keys: list[str] = []
        self.clicks: list[tuple[int, int]] = []
        self.key_works = self.drag_works = True
        self.uid = ""
        self.logs: list[str] = []
        self.kept: list[str] = []
        self.on_click = lambda: None

    # ── the picture ─────────────────────────────────────────────────────
    def _first_face(self) -> float:
        return self.size[0] / 2 + page.FIRST_FACE - self.faces_at

    def _end(self) -> float:
        return max(0.0, page.FIRST_FACE + (len(self.people) - 1) * page.FACE_PITCH - 166)

    def _slide(self) -> int:
        return {1: 14, 2: 60}.get(self.late, 0)

    def _marks(self):
        """The marks of the page: middle, width of what is seen of it, and what it says."""
        person = self.people[self.shown]
        y = 181.0
        for kind in GIFT_KINDS:
            yield kind, y, None
            row, x = y + page.FIRST_ROW, self.size[0] - 378 + self._slide()
            for mark in getattr(person, kind):
                width = 44 if mark[:1] == "*" else 70 if not mark else 46 + 16 * len(mark)
                if x + width > self.size[0] - 80 + self._slide():
                    row, x = row + page.ROW_PITCH, self.size[0] - 378 + self._slide()
                yield mark, row, (x + width / 2, width)
                x += width + 9
            y = row + 58

    def capture(self):
        width, height = self.size
        image = np.full((height, width, 3), GROUND, np.uint8)
        if self.where == "world":
            image[:] = (90, 140, 120)
        else:
            if self.late > 0:
                self.late -= 1
                if self.late == 2:
                    self.shown = self.chosen
            middle = width // 2
            strip = image[:80, middle - 205:middle + 217]
            for index in range(len(self.people)):
                x = round(self._first_face() + index * page.FACE_PITCH) - middle + 205
                cv2.circle(strip, (x, page.FACE_Y), 30, FACE, -1)
                cv2.circle(strip, (x, page.FACE_Y), 14, tuple(int(v) for v in icon(str(index))[53, 53, :3]), -1)
                if index == self.chosen:
                    cv2.circle(strip, (x, page.FACE_Y), 29, (84, 212, 250), 4)
            if self.where == "profile":
                for mark, y, place in self._marks():
                    if place is not None:
                        self._draw(image, mark, y, *place)
        return cv2.resize(image, (1280, 720), interpolation=cv2.INTER_AREA)

    @staticmethod
    def _draw(image, mark, y, x, width):
        x, y = round(x), round(y)
        if mark[:1] == "*":
            shown = page.ITEM_DISC if mark[1:] else np.add(GROUND, HIDDEN_ITEM)
            cv2.circle(image, (x, y), 22, tuple(int(v) for v in shown), -1)
            if mark[1:]:
                small = cv2.resize(icon(mark[1:]), (page.ITEM_ICON,) * 2, interpolation=cv2.INTER_AREA).astype(np.float32)
                area = image[y - 17:y + 17, x - 17:x + 17]
                cover = small[:, :, 3:] / 255
                area[:] = small[:, :, :3] * cover + area * (1 - cover)
            return
        colour = tuple(int(v) for v in np.add(GROUND, SHOWN_TAG if mark else HIDDEN_TAG))
        half = round(width / 2)
        cv2.rectangle(image, (x - half + 18, y - 18), (x + half - 18, y + 18), colour, -1)
        for side in (-1, 1):
            cv2.circle(image, (x + side * (half - 18), y), 18, colour, -1)

    def _texts(self):
        """Everything there is to read: text, middle and height."""
        width = self.size[0]
        if self.where == "world":
            return [("星湾", width - 200, 60, 18), ("背包", width - 40, 60, 18)]
        person = self.people[self.shown]
        name = person.name
        # The star in front of the title is read as a 3, and the title in two parts.
        texts = [("3星湾", 80, 40, 22), (f"·{name}", 165, 40, 22), ("友邻", 70, 152, 22), ("资料", 80, 211, 22),
                 (person.status, width / 2 - 85, 614, 18)] + ([("交换日记", 113, 392, 22)] if person.diary else [])
        if self.where == "profile":
            slide = self._slide()
            texts += [(name, width - 370 + slide, 100, 38), ("2月15日", width - 350 + slide, 134, 20)]
            for mark, y, place in self._marks():
                if place is None:
                    texts.append((page.HEADINGS[mark], width - 361 + slide, y, 22))
                elif mark[:1] == "*":
                    texts += [] if mark[1:] else [("2", place[0], y, 14)]  # a question mark
                else:
                    texts.append((mark or "???", place[0], y, 20))
        return texts

    def ocr(self, *, roi=(0, 0, 1280, 720), frame=None, anchor="auto", **_):
        if tuple(roi) == UID_ROI and frame.shape == (720, 1280, 3):
            return [OCRHit(f"UID:{self.uid}", (1100, 690, 120, 20), 1.0)] if self.uid else []
        sx, sy = self.frame_viewport.horizontal_scale, self.frame_viewport.vertical_scale
        across, down = 2 * sx * sy, 2 * sy
        x, y, w, h = min(REGIONS, key=lambda region: abs(region[2] * across - frame.shape[1]) + abs(region[3] * down - frame.shape[0]))
        x += self.size[0] // 2 if y == page.STATUS[1] else self.size[0] if x < 0 else 0
        return [OCRHit(text, (round((mx - x - 20) * across), round((my - y - tall / 2) * down), round(40 * across), round(tall * down)), 1.0)
                for text, mx, my, tall in self._texts() if x < mx < x + w and y < my < y + h]

    # ── the input ───────────────────────────────────────────────────────
    def press_key(self, key, **_):
        self.keys.append(key)
        if key == "star_bay" and self.key_works and self.where == "world":
            self.where = "story"
        return True

    def click(self, x, y, **_):
        self.clicks.append((x, y))
        x, y = x * self.size[0] / 1280, y * self.size[1] / 720
        if self.where == "world":
            assert abs(x - self.size[0] + 200) < 5 and abs(y - 60) < 5
            self.where = "story"
        elif x < 200:
            assert abs(y - 211) < 5
            self.where = "profile"
        else:
            index = round((x - self._first_face()) / page.FACE_PITCH)
            assert abs(self._first_face() + index * page.FACE_PITCH - x) < 6 and 0 <= index < len(self.people)
            if index != self.chosen:
                self.chosen, self.late = index, 5
        self.on_click()
        return True

    def swipe(self, x1, y1, x2, y2, **_):
        assert y1 == y2 and self.where == "profile"
        if self.drag_works:
            self.faces_at = min(self._end(), max(0.0, self.faces_at + (x1 - x2) * self.size[0] / 1280 - 6))
        return True

    def scroll(self, x, y, *, dy, steps, **_):
        self.faces_at = min(self._end(), max(0.0, self.faces_at - dy / 120 * steps * 60))
        return True

    def sleep(self, seconds):
        pass

    def log(self, text, **_):
        self.logs.append(text)

    def diagnostic(self, category, reason, image=None, details=None):
        self.kept.append(reason)


@pytest.fixture
def report(tmp_path, monkeypatch):
    monkeypatch.setattr(neighbor_scan, "report_path", lambda: tmp_path / "neighbor-scan.json")
    monkeypatch.setattr(scan_report, "write_message", lambda *_: None)
    monkeypatch.setattr(scan_report, "certain_account_key", lambda: "CN:500000001")
    return lambda: json.loads((tmp_path / "neighbor-scan.json").read_text(encoding="utf-8"))


def scan(game: Stars, known=NAMES) -> bool:
    macros = NeighborMacros(NeighborVision(RuntimeOps(game), ICONS), neighbors(known))
    return neighbor_scan_task(macros, {"session": SESSION})


# ── whole runs ──────────────────────────────────────────────────────────
@pytest.mark.parametrize("view", VIEWS)
def test_reads_every_neighbor_from_the_main_screen(report, view):
    game = Stars([Person(f"友{name}") for name in NAMES], view=view)
    assert scan(game) is True
    result = report()
    assert (result["session"], result["status"], result["account"]) == (SESSION, "succeeded", "CN:500000001")
    assert result["results"] == {f"n{index}": FOUND for index in range(len(NAMES))}
    assert result["settled"] == {f"n{index}": True for index in range(len(NAMES))}
    assert game.keys == ["star_bay"] and not game.kept


def test_starts_with_the_first_neighbor_wherever_the_page_is(report):
    for chosen in (0, 3, 9):
        game = Stars([Person(f"友{name}") for name in NAMES], where="profile", chosen=chosen)
        game.faces_at = game._end() if chosen == 9 else 0.0
        assert scan(game) is True
        assert list(report()["results"]) == [f"n{index}" for index in range(len(NAMES))] and not game.keys


def test_goes_on_when_the_key_or_a_drag_does_nothing(report):
    game = Stars([Person(f"友{name}") for name in NAMES])
    game.key_works = game.drag_works = False
    assert scan(game) is True and len(report()["results"]) == len(NAMES)


def test_what_is_not_certain_is_left_out(report):
    odd = [Person("友甲", love=["*灯塔", "*"]),                 # a thing the list does not have for them
           Person("友乙", like=["红色", "", "竹制", "", ""]),     # a tag it does not have
           Person("友丙", like=["红色", "", "木制"]),            # fewer than listed
           Person("友丁", dislike=["古典", "*灯"]),              # a picture like none
           Person("友戊")]
    game = Stars(odd)
    assert scan(game, known="甲乙丙丁") is True
    found = report()["results"]
    assert found["n0"] == {**FOUND, "love": {}}
    assert found["n1"] == {**FOUND, "like": {"红色": True}}
    assert found["n2"] == {**FOUND, "like": {"红色": True, "木制": True}}
    assert found["n3"] == {**FOUND, "dislike": {"古典": True}}
    assert "n4" not in found  # a neighbor the program does not know
    lines = "\n".join(report()["lines"])
    assert "「灯塔」" in lines and "「竹制」" in lines and "1 个没认准" in lines and "友戊" in lines
    assert len(game.kept) == 3


def test_tells_who_moved_in_only_when_it_is_certain(report):
    game = Stars([Person("友甲"), Person("友乙", status="正在星海旅行", diary=False), Person("友丙", status="休息中", diary=False)])
    assert scan(game) is True
    assert report()["settled"] == {"n0": True, "n1": False}
    assert "友乙 · 已解锁 4 条，未解锁 5 条，还没入住" in report()["lines"]


def test_a_page_that_never_stands_still_ends_the_scan(report):
    game = Stars([Person("友甲"), Person("友乙")])
    game.on_click = lambda: setattr(game, "late", 1000 if game.chosen else 0)
    assert scan(game) is False
    assert report()["status"] == "failed" and report()["results"] == {"n0": FOUND}


def test_does_not_start_without_knowing_the_account(report, monkeypatch):
    monkeypatch.setattr(scan_report, "certain_account_key", lambda: None)
    game = Stars([Person("友甲")])
    assert scan(game) is False and not game.keys and not game.clicks
    game.uid = "500000002"
    assert scan(game) is True and report()["account"] == "CN:500000002"


def test_stops_when_told_to(report):
    game = Stars([Person(f"友{name}") for name in NAMES])
    game.on_click = lambda: setattr(game, "stopped", len(game.clicks) > 3)
    with pytest.raises(TaskStopped):
        scan(game)
    assert report()["status"] == "stopped"


@pytest.mark.parametrize("session", [None, "", "A" * 32])
def test_needs_a_session(report, session):
    game = Stars([Person("友甲")])
    macros = NeighborMacros(NeighborVision(RuntimeOps(game), ICONS), neighbors("甲"))
    assert neighbor_scan_task(macros, {"session": session}) is False and not game.keys


# ── what a mark is, and what follows ────────────────────────────────────
def test_marks_of_the_recording_are_told_apart():
    for width, off, kind in ((36, (-10, 5, 31), (True, True)), (38, (-3, 6, 30), (True, True)), (36, (9, 12, 5), (True, False)),
                             (37, (11, 14, 7), (True, False)), (68, (47, 61, 32), (False, True)), (101, (44, 57, 30), (False, True)),
                             (61, (12, 17, 9), (False, False)), (62, (10, 14, 7), (False, False))):
        assert page.mark_of(width, off) == kind
    # A thing and a tag that are still fading in.
    assert page.mark_of(36, (-2, 1, 8)) is None and page.mark_of(68, (24, 30, 16)) is None


def test_two_marks_of_one_name_prove_nothing_about_the_rest():
    listed = Gifts((), ("红色", "木制"))
    assert found_out([Mark(False, "红色"), Mark(False, "红色")], listed) == ({"红色": True}, [])
    assert found_out([Mark(False, None), Mark(False, "红色")], listed) == ({"红色": True, "木制": False}, [])


# ── the data ────────────────────────────────────────────────────────────
def test_the_list_is_that_of_the_handbook():
    spec = importlib.util.spec_from_file_location("build_neighbor_gifts", ROOT / "scripts/build_neighbor_gifts.py")
    script = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(script)
    assert GIFT_LIST.read_text(encoding="utf-8") == script.gift_list()


def test_every_thing_has_a_picture_like_no_other():
    icons = gift_icons()
    assert set(icons) == {name for neighbor in neighbor_gifts().values() for gifts in neighbor.gifts.values() for name in gifts.items}
    vision = NeighborVision(RuntimeOps(Stars([])), icons)
    for name, picture in icons.items():
        image = np.full((100, 100, 3), page.ITEM_DISC, np.uint8)
        small = cv2.resize(picture, (page.ITEM_ICON,) * 2, interpolation=cv2.INTER_AREA).astype(np.float32)
        cover = small[:, :, 3:] / 255
        image[33:67, 33:67] = small[:, :, :3] * cover + image[33:67, 33:67] * (1 - cover)
        assert vision._thing(image, 49.5, 49.5) == name
