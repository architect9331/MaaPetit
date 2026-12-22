"""The refactored 万象收藏 scan (``maapetit.next.album_scan``), from the parameters to the report.

A small stand-in for the game sits below L1: it draws the album's pages, answers clicks and drags,
and "reads" text by finding which drawn name a picture shows. Real recordings and the real OCR
model are not part of the repository; the shapes here only follow their measured layout.
"""

from __future__ import annotations

import json
from types import SimpleNamespace

import cv2
import numpy as np
import pytest

from maapetit.agent.action import album_sync as old
from maapetit.agent.game_view import GameViewport
from maapetit.agent.img_types import OCRHit
from maapetit.agent.navigation.models import GameWindowClosed
from maapetit.agent.next.l1 import Observation
from maapetit.agent.next.l1.runtime_adapter import RuntimeOps
from maapetit.agent.next.l2 import album
from maapetit.agent.next.l2 import ALBUM_SECTIONS, AlbumStrip, AlbumTitle, AlbumVision, DetectionFailed
from maapetit.agent.next.l3 import AlbumMacros
from maapetit.agent.next.l4 import album_scan
from maapetit.agent.next.l4.album_scan import ALL_TABS, AlbumPlan, AlbumReport, album_scan_task
from maapetit.agent.task_control import TaskStopped

SESSION = "0123456789abcdef" * 2
PAPER, INK, GREY = (227, 242, 243), (50, 60, 70), (150, 150, 150)
SECTIONS = {section.key: section for section in ALBUM_SECTIONS}
TITLES = {tab.key: tab.title for section in ALBUM_SECTIONS for tab in section.tabs}


def word(index: int) -> str:
    return "".join(chr(65 + index // 26 ** place % 26) for place in (2, 1, 0)) + "Q"


def draw_word(image, text: str, x: int, y: int) -> None:
    (width, height), _ = cv2.getTextSize(text, cv2.FONT_HERSHEY_SIMPLEX, 0.65, 2)
    cv2.putText(image, text, (x - width // 2, y + height // 2), cv2.FONT_HERSHEY_SIMPLEX, 0.65, INK, 2)


def grouped_list(items: list[tuple[str, bool]], tab: str, width: int) -> np.ndarray:
    """Two groups, one of them after a partly filled row."""
    creature = tab in album.CREATURE_TABS
    pitch = 194 if creature else 198
    columns = [167 + 184 * i for i in range(16) if 167 + 184 * i + 85 <= width - 100]
    columns = columns[:-1] if tab == "crop" else columns
    image = np.full((9000, width, 3), PAPER, np.uint8)
    y, half = 119, len(items) // 2 + 1
    for group in (items[:half], items[half:]):
        cv2.circle(image, (95, y), 15, (35, 35, 35), -1)
        for index, (name, owned) in enumerate(group):
            row, column = divmod(index, len(columns))
            x, line = columns[column], y + 194 + row * pitch
            shade = (30, 60 + index * 31 % 190, 220 - index * 17 % 190) if owned else GREY
            cv2.ellipse(image, (x, line - 85), (24 + index * 7 % 20, 22 + index * 5 % 18), 0, 0, 360, shade, -1)
            if creature and not owned:
                cv2.putText(image, "???", (x - 18, line + 6), 0, 0.7, (180, 180, 180), 2)
            else:
                draw_word(image, name, x, line + (9 if tab == "dishes" else 0))
        y = y + 194 + (-(-len(group) // len(columns)) - 1) * pitch + 70
    return image[:y + 60]


class Album:
    """What ``RuntimeOps`` uses of a ``Runtime``, played by a small album."""

    def __init__(self, tabs: dict[str, list[tuple[str, bool]]], *, page="home", view=(1920, 1080)):
        self.tabs, self.page, self.view = tabs, page, view
        viewport = GameViewport(view, top=0, height=view[1])
        self.frame_viewport = viewport
        self.capture_horizontal_scale = viewport.horizontal_scale
        self.size = round(1280 / viewport.horizontal_scale), round(720 / viewport.vertical_scale)
        self.y = 0.0
        self.stopped = False
        self.clicks: list[tuple[float, float]] = []
        self.drags = 0
        self.logs: list[str] = []
        self.names_read = 0
        self.popups = 0
        self.missed = 0          # clicks on a tab still to be swallowed
        self.fading = 0          # pictures for which the old page still shows after going back
        self.after = None
        self.counts: dict[str, tuple[int, int]] = {}
        self.on_drag = self.on_name = self.on_title = lambda: None
        self._lists: dict[str, np.ndarray] = {}
        self._words = {name: self._word(name) for items in tabs.values() for name, _ in items}

    @staticmethod
    def _word(name: str) -> np.ndarray:
        image = np.full((36, 180, 3), PAPER, np.uint8)
        draw_word(image, name, 90, 18)
        return cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)[4:32, 50:130]

    # ── the pages ───────────────────────────────────────────────────────
    @property
    def section(self):
        return next((s for s in ALBUM_SECTIONS if self.page in [tab.key for tab in s.tabs]), None)

    def _list(self) -> np.ndarray:
        if self.page not in self._lists:
            self._lists[self.page] = grouped_list(self.tabs.get(self.page, []), self.page, self.size[0])
        return self._lists[self.page]

    def capture(self):
        width, height = self.size
        image = np.full((height, width, 3), PAPER, np.uint8)
        if self.page not in ("home", "world"):
            part = self._list()[round(self.y):round(self.y) + height]
            image[:len(part)] = part
            image[:80] = PAPER
            image[8:80, width // 2 - 240:width // 2 + 240] = (62, 60, 58)
            seed = sum(map(ord, self.page))
            for index in range(6):  # another title is another picture
                x = 20 + index * 38
                image[16:60, x:x + 30] = [(seed * (index + 3) * 41 + shade * 90) % 256 for shade in range(3)]
        if self.popups:
            image = (image * 0.35).astype(np.uint8)
        return cv2.resize(image, (1280, 720), interpolation=cv2.INTER_AREA) if self.size != (1280, 720) else image

    def ocr(self, *, roi=(0, 0, 1280, 720), frame=None, anchor="auto", **_):
        x, y, width, height = (int(value) for value in roi)
        if frame.shape[:2] != (720, 1280):
            return self._read_name(frame)
        if (x, y) == (65, 0):
            self.on_title()
            return [OCRHit(text, (70, 20, 90, 30), 1.0) for text in self._heading()]
        if self.popups and y > 500:
            return [OCRHit("点击屏幕继续", (560, 640, 160, 30), 1.0)]
        return []

    def _heading(self) -> list[str]:
        if self.fading:
            self.fading -= 1
            return ["生物 水生", "1/2"]
        if self.page in ("home", "world"):
            return ["万象收藏"] if self.page == "home" else ["星布谷地"]
        items = self.tabs.get(self.page, [])
        owned, total = self.counts.get(self.page, (sum(owned for _, owned in items), len(items)))
        return [self.section.title, TITLES[self.page], f"{owned}/{total}"]

    def _read_name(self, picture):
        self.names_read += 1
        self.on_name()
        gray = cv2.cvtColor(picture, cv2.COLOR_BGR2GRAY)
        gray = cv2.resize(gray, (round(picture.shape[1] / 3 / self.capture_horizontal_scale), picture.shape[0] // 3))
        gray = cv2.copyMakeBorder(gray, 4, 4, 4, 4, cv2.BORDER_REPLICATE)
        fits = {name: float(cv2.matchTemplate(gray, shape, cv2.TM_CCOEFF_NORMED).max())
                for name, shape in self._words.items()}
        name = max(fits, key=lambda key: fits[key])
        assert fits[name] > 0.6, "the picture shows no name"
        return [OCRHit(name, (0, 0, *picture.shape[1::-1]), 1.0)]

    # ── the input ───────────────────────────────────────────────────────
    def _place(self, x, y) -> tuple[float, float]:
        return x * self.size[0] / 1280, y * self.size[1] / 720

    def click(self, x, y, *, post_delay=0.45):
        self.clicks.append((x, y))
        x, y = self._place(x, y)
        width, height = self.size
        if self.popups:
            self.popups -= 1
        elif self.page == "home":
            for section in ALBUM_SECTIONS:
                place = width / 2 + section.label[0] - 640, height / 2 + section.label[1] - 360
                if abs(x - place[0]) < 60 and abs(y - place[1]) < 40:
                    self._open(section.tabs[0].key)
        elif self.page != "world":
            if abs(x - (width - 58)) < 25 and abs(y - 40) < 25:
                self.page = "home"
                self.fading = self.after or 0
            elif abs(y - album.BAR_Y) < 28 and abs(x - width / 2) < 238:
                for tab, place in zip(self.section.tabs, self.section.buttons):
                    if abs(x - (width / 2 + place - 640)) < 24:
                        if self.missed:
                            self.missed -= 1
                        else:
                            self._open(tab.key)
                        break
        return True

    def _open(self, page: str) -> None:
        self.page, self.y = page, 0.0

    def swipe(self, x1, y1, x2, y2, **_):
        self.drags += 1
        self.on_drag()
        x1, y1 = self._place(x1, y1)
        x2, y2 = self._place(x2, y2)
        if self.popups or self.page in ("home", "world"):
            return True
        end = max(0, len(self._list()) - self.size[1])
        self.y = min(end, max(0.0, self.y - (y2 - y1) * (1 + self.drags % 4 * 0.03)))
        return True

    def sleep(self, seconds):
        pass

    def log(self, text, **_):
        self.logs.append(text)


def items(count: int, owned, start: int = 0) -> list[tuple[str, bool]]:
    return [(word(start + index), index in owned) for index in range(count)]


def collected(game: Album, tab: str) -> list[str]:
    return [name for name, owned in game.tabs[tab] if owned]


@pytest.fixture
def report(tmp_path, monkeypatch):
    path = tmp_path / "cache" / "album-sync.json"
    monkeypatch.setattr(album_scan, "report_path", lambda: path)
    monkeypatch.setattr(album_scan, "write_message", lambda *_: None)
    return lambda: json.loads(path.read_text(encoding="utf-8"))


def scan(game: Album, tabs, **params) -> bool:
    macros = AlbumMacros(AlbumVision(RuntimeOps(game)))
    return album_scan_task(macros, {"session": SESSION, "speed": 1, "tabs": list(tabs), **params})


# ── whole runs ──────────────────────────────────────────────────────────
@pytest.mark.parametrize("view", [(1920, 1080), (2560, 1600), (3440, 1440)])
def test_reads_every_kind_of_list_on_every_screen(report, view):
    game = Album({
        "fish": items(33, {0, 4, 9, 18, 19, 27, 32}),
        "dishes": items(31, {1, 2, 11, 25}, 100),
        "crop": items(45, {0, 7, 8, 21, 44}, 200),
    }, view=view)
    assert scan(game, game.tabs) is True
    result = report()
    assert result["session"] == SESSION and result["status"] == "succeeded" and result["skipped"] == {}
    assert result["results"] == {
        tab: {"count": len(collected(game, tab)), "names": collected(game, tab)} for tab in game.tabs
    }


def test_an_empty_tab_is_not_scrolled(report):
    game = Album({"land": items(30, set())})
    assert scan(game, ["land"]) is True
    assert game.drags == 0 and report()["results"] == {"land": {"count": 0, "names": []}}


# ── getting there ───────────────────────────────────────────────────────
def test_nothing_is_clicked_outside_the_album(report):
    game = Album({"fish": items(4, {0})}, page="world")
    assert scan(game, ["fish"]) is False
    assert game.clicks == [] and game.drags == 0
    assert report()["status"] == "failed" and "万象收藏首页" in report()["lines"][-1]


def test_an_open_page_is_left_first_and_only_once(report):
    game = Album({"fish": items(4, {0}), "dishes": items(4, {1}, 10)}, page="fish")
    game.after = 3  # the old page still shows in the first pictures after the click
    assert scan(game, ["dishes"]) is True
    back = [place for place in game.clicks if place[0] > 1200]
    assert len(back) == 1 and report()["results"]["dishes"]["names"] == [word(11)]


def test_a_missed_tab_click_is_made_again(report):
    game = Album({"star": items(4, {2})})
    game.missed = 1
    assert scan(game, ["star"]) is True
    assert report()["results"]["star"]["names"] == [word(2)]


def test_a_reward_popup_is_closed_before_reading_on(report):
    game = Album({"fish": items(33, {0, 30})})
    opened = []

    def reward():
        if game.page == "fish" and not opened:
            opened.append(True)
            game.popups = 2

    game.on_title = reward
    assert scan(game, ["fish"]) is True
    assert game.popups == 0 and report()["results"]["fish"]["names"] == [word(0), word(30)]


# ── skipping ────────────────────────────────────────────────────────────
def test_a_tab_with_the_same_counts_is_skipped_on_two_readings(report):
    game = Album({"fish": items(33, {0, 1}), "land": items(30, {4})})
    known = {"fish": {"owned": 2, "total": 33}, "land": {"owned": 0, "total": 30}}
    assert scan(game, game.tabs, known_counts=known) is True
    assert report()["skipped"] == {"fish": 2} and set(report()["results"]) == {"land"}


def test_a_second_reading_that_differs_scans_the_tab(report):
    game = Album({"fish": items(12, {0, 1})})
    titles = []

    def change():
        titles.append(game.page)
        game.counts["fish"] = (1, 12) if titles.count("fish") == 1 else (2, 12)

    game.on_title = change
    assert scan(game, ["fish"], known_counts={"fish": {"owned": 1, "total": 12}}) is True
    assert report()["skipped"] == {} and report()["results"]["fish"]["names"] == [word(0), word(1)]


@pytest.mark.parametrize("title,known,same", [
    (AlbumTitle("生物水生2/12", 2, 12, True), {"fish": (2, 12)}, True),
    (AlbumTitle("生物水生2/13", 2, 13, True), {"fish": (2, 12)}, False),
    (AlbumTitle("生物水生2/12", 2, 12, False), {"fish": (2, 12)}, False),
    (AlbumTitle("生物水生2/12", 2, 12, True), {}, False),
])
def test_only_a_clear_equal_count_is_unchanged(title, known, same):
    plan = AlbumPlan(SESSION, frozenset({"fish"}), known=known)
    assert plan.unchanged(SECTIONS["creature"].tabs[0], title) is same


# ── stopping and failing ────────────────────────────────────────────────
def test_a_stop_while_reading_names_keeps_only_whole_tabs(report):
    game = Album({"fish": items(12, {0}), "land": items(12, {1, 2, 3}, 40)})

    def stop():
        game.stopped = game.names_read >= 3

    game.on_name = stop
    with pytest.raises(TaskStopped):
        scan(game, game.tabs)
    clicks = len(game.clicks)
    assert report()["status"] == "stopped" and set(report()["results"]) == {"fish"}
    assert len(game.clicks) == clicks


def test_another_page_while_scrolling_fails_and_keeps_the_tabs_before(report):
    game = Album({"fish": items(12, {0}), "land": items(60, {1}, 40)})

    def leave():
        if game.page == "land" and game.drags > 12:
            game.page = "world"

    game.on_drag = leave
    assert scan(game, game.tabs) is False
    assert report()["status"] == "failed" and set(report()["results"]) == {"fish"}
    assert "陆地" in report()["lines"][-1] and game.logs


@pytest.mark.parametrize("error", [GameWindowClosed("窗口已关闭"), ConnectionError("连接已断开")])
def test_a_lost_connection_still_ends_the_report(report, error):
    class Broken(Album):
        @property
        def stopped(self):
            if self.drags:
                raise error
            return False

        @stopped.setter
        def stopped(self, value):
            pass

    game = Broken({"fish": items(12, {0})})
    assert scan(game, ["fish"]) is False
    assert report()["status"] == "failed" and report()["lines"][-1] == str(error)


# ── the parameters and the report ───────────────────────────────────────
@pytest.mark.parametrize("params", [
    {}, {"session": "short", "tabs": ["fish"]}, {"session": SESSION}, {"session": SESSION, "tabs": "fish"},
    {"session": SESSION, "tabs": ["nothing"]},
])
def test_senseless_parameters_start_nothing(report, params):
    game = Album({"fish": items(4, {0})})
    assert album_scan_task(AlbumMacros(AlbumVision(RuntimeOps(game))), params) is False
    assert game.clicks == [] and game.names_read == 0 and game.logs


def test_parameters_are_brought_into_range():
    plan = AlbumPlan.parse({"session": SESSION, "tabs": ["land", "flower", "x"], "speed": 9,
                            "known_counts": {"land": {"owned": 3, "total": 9}, "fish": {"owned": 9, "total": 3},
                                             "star": {"owned": True, "total": 3}, "crop": 4}})
    assert plan.speed == 3 and plan.known == {"land": (3, 9)}
    assert [(section.key, [tab.key for tab in tabs]) for section, tabs in plan.sections()] == [
        ("creature", ["land"]), ("plant", ["flower"])]
    assert AlbumPlan.parse({"session": SESSION, "tabs": list(ALL_TABS), "speed": "fast"}).speed == 1


def test_a_note_the_client_blocks_is_dropped_but_a_result_is_not(tmp_path, monkeypatch):
    monkeypatch.setattr(album_scan, "write_message", lambda *_: None)

    def refuse(*_):
        raise PermissionError("in use")

    monkeypatch.setattr(album_scan, "write_json", refuse)
    plan = AlbumPlan(SESSION, frozenset({"fish"}))
    report = AlbumReport(plan, AlbumMacros(AlbumVision(RuntimeOps(Album({})))), tmp_path / "report.json")
    report.note("进行中")
    with pytest.raises(PermissionError):
        report.finish("succeeded", "完成")


# ── against the released scan ───────────────────────────────────────────
@pytest.mark.parametrize("tab", ["fish", "land", "star", "crop", "flower", "dishes"])
def test_grouped_lists_read_as_in_the_released_scan(tab):
    """Same pages in, same joined list and same name pictures out. Goes when the released scan does."""
    rng = np.random.default_rng(len(tab))
    for width, height in ((1280, 720), (1280, 800), (1707, 720)):
        whole = grouped_list(items(40, set(rng.choice(40, 15, replace=False).tolist())), tab, width)
        end, y = len(whole) - height, 0
        pages = [whole[:height]]
        while y < end:
            y = min(end, y + int(rng.integers(90, 190)))
            pages += [whole[y:y + height]] * (1 + int(rng.random() < 0.2))
        strip = AlbumStrip(pages[0])
        for page in pages[1:]:
            strip.add(page)
        joined = strip.image()
        assert np.array_equal(joined, old.join_frames(pages))
        plates = [item.name for item in album.album_items(joined, tab)]
        before = list(old.nameplates(joined, tab))
        assert len(plates) == len(before) == 15 and all(map(np.array_equal, plates, before))


def test_pages_that_do_not_overlap_are_refused():
    first, second = (np.random.default_rng(seed).integers(0, 255, (720, 1280, 3), dtype=np.uint8) for seed in (1, 2))
    strip = AlbumStrip(first)
    with pytest.raises(DetectionFailed, match="重叠"):
        strip.add(second)
    with pytest.raises(DetectionFailed, match="尺寸"):
        strip.add(second[:700])


# ── L2 and L1 details ───────────────────────────────────────────────────
def test_every_tab_name_is_told_apart():
    for section in ALBUM_SECTIONS:
        for tab in section.tabs:
            title = AlbumTitle(f"{section.title}{tab.title}1/2", 1, 2, True)
            assert [other.key for other in section.tabs if title.says((other.title,))] == [tab.key]
    assert ALL_TABS == ("fish", "land", "star", "crop", "flower", "dishes")


def test_text_places_are_given_in_the_picture_that_was_read():
    hit = OCRHit("服饰", (60, 30, 90, 24), 0.9)
    runtime = SimpleNamespace(ocr=lambda **_: [hit], stopped=False)
    ops = RuntimeOps(runtime)
    image = np.zeros((720, 1280, 3), np.uint8)
    assert ops.read(image, (100, 200, 300, 100))[0].box == (60, 30, 90, 24)
    assert ops.read(image, (100, 200, 300, 100), zoom=3.0)[0].box == (120, 210, 30, 8)


def test_a_section_is_clicked_where_its_label_is_read():
    observation = Observation(np.zeros((720, 1280, 3), np.uint8))
    section = SECTIONS["plant"]
    for hits, place in (([SimpleNamespace(text="植 物", box=(560, 200, 60, 30))], (590, 215)), ([], section.label)):
        ops = SimpleNamespace(read=lambda *_, hits=hits, **__: hits)
        assert AlbumVision(ops)._label(observation, section) == place
