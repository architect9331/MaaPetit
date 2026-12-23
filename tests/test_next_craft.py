"""家具制作 (``maapetit.next.craft_queue``), from the parameters to the report.

A small stand-in for the crafting table sits below L1: it draws what is looked at by colour, answers
clicks, drags and Esc, and "reads" the text it knows is there. How well real pages are read was
measured on a recording, which is not part of the repository.
"""

from __future__ import annotations

from dataclasses import replace
import json
from pathlib import Path
from typing import Any

import cv2
import numpy as np
import pytest

from maapetit.agent.game_view import GameViewport
from maapetit.agent.img_types import OCRHit
from maapetit.agent.next.l1.runtime_adapter import RuntimeOps
from maapetit.agent.next.l2 import CraftDetail, CraftingVision, CraftList, CraftResult, crafting
from maapetit.agent.next.l3 import CraftMacros
from maapetit.agent.next.l4 import craft_queue, scan_report
from maapetit.agent.next.l4.craft_queue import CraftPlan, craft_queue_task
from maapetit.agent.task_control import TaskStopped

SESSION = "0123456789abcdef" * 2
VIEWS = [(1920, 1080), (2560, 1600), (3440, 1440)]
COLUMNS = (139, 324.5, 510, 695, 880, 1066)
PAPER, DARK, GREY, YELLOW = (215, 238, 240), (53, 46, 42), (129, 124, 112), (96, 201, 246)
NAMES = [f"家具{a}{b}" for a in "甲乙丙丁戊己庚辛" for b in "一二三四五六"]
COSTS = {name: {"碎木": 5} for name in NAMES} | {"家具甲二": {"碎木": 5, "树胶": 3}, "家具辛六": {"月石": 1}}


class Table:
    """What ``RuntimeOps`` uses of a ``Runtime``, played by a small crafting table."""

    def __init__(self, stock: dict[str, int], *, view=(1920, 1080), names=NAMES, page="list"):
        self.stock, self.names, self.page = dict(stock), list(names), page
        self.frame_viewport = viewport = GameViewport(view, top=0, height=view[1])
        self.capture_horizontal_scale = viewport.horizontal_scale
        self.size = round(1280 / viewport.horizontal_scale), round(720 / viewport.vertical_scale)
        self.y, self.tab, self.name, self.count = 0.0, "全部", names[0], 1
        self.made: dict[str, int] = {}
        self.time = 0.0
        self.stopped = False
        self.confirms = self.escapes = self.drags = 0
        self.logs: list[str] = []
        self.kept: list[str] = []
        self.icons = ""  # what a material's icon is read as
        self.answers = True  # whether 确认制作 does anything
        self.most = 99  # what the game lets one make at once
        self.shown: str | None = None  # another name than the one clicked, on the detail
        self.said: str | None = None  # what the result page says instead of the truth
        self.on_cut = lambda: None
        self.crafted: set[str] = set()  # the check on these cards, and the small bag on those
        self.carried: set[str] = set()

    # ── the game ────────────────────────────────────────────────────────
    def materials(self) -> list[tuple[str, int, int]]:
        return [(name, self.stock.get(name, 0), need) for name, need in COSTS[self.name].items()]

    def limit(self) -> int:
        return min(self.most, *(held // need for _, held, need in self.materials()))

    def cards(self) -> list[tuple[str, float, float]]:
        return [(name, COLUMNS[index % 6], 284 + index // 6 * 226 - self.y) for index, name in enumerate(self.names)]

    def end(self) -> float:
        return max(0.0, 284 + (len(self.names) - 1) // 6 * 226 - (self.size[1] - 130))

    def button(self) -> tuple[float, float]:
        return self.size[0] - 210, self.size[1] - 57

    def texts(self) -> list[tuple[str, float, float]]:
        """Every text with the place of its middle, on the uniform picture."""
        width, _ = self.size
        if self.page == "list":
            shown = [card for card in self.cards() if 85 < card[2] < self.size[1] - 85]
            return [("手工图桌", 112, 26), (self.tab, 97, 50), *shown]
        if self.page == "detail":
            bx, by = self.button()
            rows = [("手工图桌", 112, 26), ("家具详情", 116, 50), (self.shown or self.name, width - 470, 108),
                    ("需要材料（持有数量/需要数量）", width - 429, 298), ("确认制作", bx, by)]
            for index, (name, held, need) in enumerate(self.materials()):
                y = 340 + 51 * index
                rows += [(name, width - 440, y), (f"{held}/{need}", width - 170, y)]
                rows += [(self.icons, width - 512, y)] if self.icons else []
            return rows
        if self.page == "result":
            return [("制作完成", 192, 114), (self.said or f"{self.name} ×{self.count}", 158, 199),
                    ("收下", 526, 637), ("继续制作", 807, 637)]
        return []

    def picture(self) -> np.ndarray:
        width, height = self.size
        frame = np.full((height, width, 3), PAPER, np.uint8)
        if self.page == "list":
            for name, x, y in self.cards():
                top, bottom = max(92, round(y - 150)), min(height - 75, round(y + 20))
                if top < bottom:
                    shade = 60 + 3 * self.names.index(name)
                    frame[top:bottom, round(x - 80):round(x + 80)] = shade
                    self.draw_marks(frame, name, round(x) - 57, round(y) - 31)
            frame[:92], frame[height - 75:] = PAPER, PAPER
        elif self.page == "detail":
            bx, by = map(round, self.button())
            limit = self.limit()
            frame[by - 25:by + 25, bx - 120:bx + 90] = DARK if limit else GREY
            if limit:
                middle = bx - 92 + round((self.count - 1) / max(1, limit - 1) * 150)
                frame[by - 114:by - 87, middle - 22:middle + 22] = YELLOW
                frame[by - 83:by - 50, bx - 145:bx - 113] = DARK if self.count > 1 else GREY
                frame[by - 83:by - 50, bx + 81:bx + 113] = DARK if self.count < limit else GREY
        return frame

    def draw_marks(self, frame: np.ndarray, name: str, x: int, y: int) -> None:
        """The marks as the game shows them: the bag over the check, or in its place without one."""
        if name not in self.crafted | self.carried:
            return
        frame[max(0, y - 40):max(0, y + 15), x - 20:x + 20] = PAPER
        if name in self.crafted:
            cv2.polylines(frame, [np.array([(x - 7, y), (x - 2, y + 4), (x + 7, y - 4)])], False, DARK, 5)
            y -= 22
        if name in self.carried:
            cv2.ellipse(frame, (x, y + 1), (9, 6), 0, 0, 360, DARK, -1)
            cv2.rectangle(frame, (x - 4, y - 12), (x + 4, y - 8), DARK, -1)

    # ── Runtime ─────────────────────────────────────────────────────────
    def capture(self) -> np.ndarray:
        picture = self.picture()
        return picture if picture.shape[:2] == (720, 1280) else cv2.resize(picture, (1280, 720),
                                                                           interpolation=cv2.INTER_AREA)

    def click(self, x, y, post_delay=0.0, **_):
        self.time += post_delay
        x, y = x * self.size[0] / 1280, y * self.size[1] / 720
        bx, by = self.button()

        def on(px, py, reach=16):
            return abs(x - px) < reach and abs(y - py) < reach

        if self.page == "list":
            if on(self.size[0] / 2 - 207, 43):
                self.tab = "全部"
            else:
                self.name = min(self.cards(), key=lambda card: abs(x - card[1]) + abs(y - card[2] + 60))[0]
                self.page, self.count = "detail", 1
        elif self.page == "detail":
            if on(self.size[0] - 58, 38):
                self.page = "list"
            elif on(bx - 129, by - 67):
                self.count = max(1, self.count - 1)
            elif on(bx + 97, by - 67):
                self.count = min(self.limit(), self.count + 1)
            else:
                assert on(bx, by), (x, y)
                self.confirms += 1
                if self.answers:
                    for name, held, need in self.materials():
                        self.stock[name] = held - need * self.count
                    self.made[self.name] = self.made.get(self.name, 0) + self.count
                    self.page = "cut"
                    self.on_cut()
        else:
            assert self.page == "result" and on(807, 637), (self.page, x, y)
            self.page = "list"
        return True

    def press_key(self, key, post_delay=0.0, **_):
        assert key == crafting.VK_ESCAPE and self.page == "cut"
        self.escapes += 1
        self.time += post_delay
        self.page = "result"
        return True

    def swipe(self, x1, y1, x2, y2, **_):
        assert self.page == "list"
        self.drags += 1
        self.y = min(self.end(), max(0.0, self.y + (y1 - y2) * self.size[1] / 720))
        return True

    def sleep(self, seconds):
        self.time += seconds

    def log(self, text, **_):
        self.logs.append(text)

    def diagnostic(self, category, reason, **_):
        self.kept.append(reason)

    def ocr(self, *, roi=(0, 0, 1280, 720), frame=None, anchor="auto", **_):
        if frame.shape[:2] != (720, 1280):  # a small picture of the bubble, or the name's line enlarged
            return [OCRHit(str(self.count), (0, 0, 10, 10), 1.0)] if frame.shape[1] < 250 else []
        sx, sy = 1280 / self.size[0], 720 / self.size[1]
        return [OCRHit(text, (round((x - 17 * len(text) / 2) * sx), round((y - 9) * sy),
                              round(17 * len(text) * sx), round(18 * sy)), 1.0)
                for text, x, y in self.texts()]


@pytest.fixture(autouse=True)
def report(tmp_path, monkeypatch):
    path = tmp_path / "craft-queue.json"
    monkeypatch.setattr(craft_queue, "report_path", lambda: path)
    monkeypatch.setattr(scan_report, "write_message", lambda *args: None)
    return path


def macros_for(table: Table) -> CraftMacros:
    ops = RuntimeOps(table)
    ops.now = lambda: table.time  # type: ignore[method-assign]
    vision = CraftingVision(ops, NAMES, ("碎木", "树胶", "月石"))
    vision.cutscene = lambda observation: table.page == "cut"  # type: ignore[method-assign]
    return CraftMacros(vision)


def run(table: Table, path: Path, *orders: tuple[str, int]) -> tuple[bool, dict[str, Any]]:
    queue = [{"id": str(index), "name": name, "count": count} for index, (name, count) in enumerate(orders)]
    done = craft_queue_task(macros_for(table), {"session": SESSION, "queue": queue})
    return done, json.loads(path.read_text(encoding="utf-8"))


def states(result: dict[str, Any]) -> list[tuple[str, int, str]]:
    return [(line["name"], line["made"], line["state"]) for line in result["queue"]]


# ── the queue ───────────────────────────────────────────────────────────
@pytest.mark.parametrize("view", VIEWS)
def test_the_queue_is_made_in_order_and_reported(view, report):
    table = Table({"碎木": 60, "树胶": 9, "月石": 0}, view=view)
    done, result = run(table, report, ("家具辛五", 4), ("家具甲二", 5), ("家具辛六", 1), ("家具乙一", 1))
    assert done and result["status"] == "succeeded"
    assert states(result) == [("家具辛五", 4, "done"), ("家具甲二", 3, "short"), ("家具辛六", 0, "short"),
                              ("家具乙一", 1, "done")]
    assert table.made == {"家具辛五": 4, "家具甲二": 3, "家具乙一": 1}
    assert result["queue"][1]["lacking"] == {"树胶": 6}  # 碎木 was enough for the two others
    assert result["queue"][2]["lacking"] == {"月石": 1}
    assert result["lines"][-1] == "家具制作结束：共做了 8 件，2 种全部做完，2 种没做完。"


def test_more_than_the_game_makes_at_once_takes_several_rounds(report):
    table = Table({"碎木": 5 * 250})
    done, result = run(table, report, ("家具甲一", 210))
    assert done and states(result) == [("家具甲一", 210, "done")]
    assert table.confirms == 3 and table.made == {"家具甲一": 210}


@pytest.mark.parametrize("want, enough, rounds", [(200, 150, 2), (105, 102, 2), (200, 250, 3), (99, 99, 1), (100, 99, 1)])
def test_the_materials_are_used_up_over_several_rounds(want, enough, rounds, report):
    table = Table({"碎木": 5 * enough})
    done, result = run(table, report, ("家具甲一", want), ("家具甲三", 1))
    made = min(want, enough)
    line, after = result["queue"]
    assert done and (line["made"], line["state"], table.made["家具甲一"]) == (made, "done" if made == want else "short", made)
    assert line["lacking"] == ({"碎木": 5 * (want - made)} if made < want else {})
    assert after["state"] == ("done" if enough > want else "short")
    assert table.confirms == rounds + (enough > want)


def test_a_smaller_limit_of_the_game_is_taken_as_it_is(report):
    table = Table({"碎木": 500})
    table.most = 7
    done, result = run(table, report, ("家具甲一", 16))
    assert done and states(result) == [("家具甲一", 16, "done")]
    assert table.confirms == 3 and any("只能调到 7 件" in text for text in table.logs)


def test_a_piece_that_is_not_in_the_list_is_skipped_after_all_of_it(report):
    table = Table({"碎木": 50}, names=[name for name in NAMES if name != "家具丁三"])
    table.y = 600.0  # the player had scrolled down
    done, result = run(table, report, ("家具丁三", 1), ("家具甲一", 1))
    assert done and states(result) == [("家具丁三", 0, "missing"), ("家具甲一", 1, "done")]


def test_a_known_place_is_gone_to_directly(report):
    table = Table({"碎木": 50})
    run(table, report, ("家具辛一", 1))
    there = table.drags
    table = Table({"碎木": 50})
    run(table, report, ("家具辛一", 1), ("家具甲一", 1), ("家具辛二", 1))
    assert table.made == {"家具辛一": 1, "家具甲一": 1, "家具辛二": 1}
    assert table.drags < 3 * there  # the way back takes longer drags


@pytest.mark.parametrize("view", VIEWS)
def test_the_marks_on_the_cards_are_reported_for_what_came_into_view(view, report):
    table = Table({"碎木": 50}, view=view)
    table.crafted = {"家具甲一", "家具乙三", "家具辛六"}
    table.carried = {"家具甲一", "家具乙四"}
    done, result = run(table, report, ("家具甲二", 1))
    assert done
    assert result["crafted"] == ["家具乙三", "家具甲一"]  # the last row was never on the screen
    assert result["carried"] == ["家具乙四", "家具甲一"]


@pytest.mark.parametrize("dark", [(0, 0, 30, 40), (0, 0, 19, 4), (12, 0, 19, 13)])
def test_other_dark_things_beside_a_card_are_no_marks(dark):
    picture = np.full((720, 1280, 3), PAPER, np.uint8)
    dx, dy, width, height = dark
    left, top = 500 - 57 - width // 2 + dx, 400 - 31 - height // 2 + dy
    picture[top:top + height, left:left + width] = DARK
    assert CraftingVision._marks(picture, 500, 400) == (False, False)


# ── what must never happen ──────────────────────────────────────────────
def test_without_a_result_nothing_is_pressed_again(report):
    table = Table({"碎木": 50})
    table.answers = False
    done, result = run(table, report, ("家具甲一", 2), ("家具甲三", 1))
    assert not done and result["status"] == "failed"
    assert states(result) == [("家具甲一", 0, "unknown"), ("家具甲三", 0, "waiting")]
    assert table.confirms == 1 and table.kept == ["no_result"]
    assert "不确定" in result["lines"][-1]


def test_a_result_that_says_something_else_stops_everything(report):
    table = Table({"碎木": 50})
    table.said = "家具甲二 ×2"
    done, result = run(table, report, ("家具甲一", 2), ("家具甲三", 1))
    assert not done and states(result)[0] == ("家具甲一", 0, "unknown") and table.confirms == 1


@pytest.mark.parametrize("said", [1, 3])
def test_another_number_than_was_set_stops_everything_and_counts_nothing(said, report):
    table = Table({"碎木": 50})
    table.said = f"家具甲一 ×{said}"
    done, result = run(table, report, ("家具甲一", 2), ("家具甲三", 1))
    assert not done and result["status"] == "failed"
    assert states(result) == [("家具甲一", 0, "unknown"), ("家具甲三", 0, "waiting")]
    assert table.confirms == 1 and table.made == {"家具甲一": 2} and table.kept == ["count_differs"]
    assert "选了 2 件" in result["lines"][-1] and f"读到 {said} 件" in result["lines"][-1]


def test_rounds_before_one_that_is_not_clear_still_count(report):
    table = Table({"碎木": 5 * 200})

    def second():
        if table.confirms == 2:
            table.said = "家具甲一 ×7"
    table.on_cut = second
    done, result = run(table, report, ("家具甲一", 150), ("家具甲三", 1))
    assert not done and states(result) == [("家具甲一", 99, "unknown"), ("家具甲三", 0, "waiting")]
    assert table.confirms == 2


def test_a_stop_during_the_animation_leaves_the_line_open(report):
    table = Table({"碎木": 50})
    table.on_cut = lambda: setattr(table, "stopped", True)
    with pytest.raises(TaskStopped):
        run(table, report, ("家具甲一", 2))
    result = json.loads(report.read_text(encoding="utf-8"))
    assert result["status"] == "stopped" and states(result) == [("家具甲一", 0, "unknown")]


def test_another_piece_than_the_wanted_one_is_not_made(report):
    table = Table({"碎木": 50})
    table.shown = "家具甲四"
    done, result = run(table, report, ("家具甲一", 1))
    assert not done and table.confirms == 0 and states(result) == [("家具甲一", 0, "failed")]


def test_an_unclear_number_is_not_confirmed(report, monkeypatch):
    table = Table({"碎木": 50})
    monkeypatch.setattr(CraftingVision, "count", lambda self, observation, detail: None)
    done, result = run(table, report, ("家具甲一", 2))
    assert not done and table.confirms == 0 and "没有读清" in result["lines"][-1]


def test_a_place_away_from_the_table_is_said(report):
    table = Table({}, page="world")
    done, result = run(table, report, ("家具甲一", 1))
    assert not done and "没有看到手工图桌" in result["lines"][-1]


# ── the pages ───────────────────────────────────────────────────────────
@pytest.mark.parametrize("page", ["detail", "result"])
def test_it_starts_from_any_page_of_the_table(page, report):
    table = Table({"碎木": 50}, page=page)
    table.tab = "桌椅"
    done, _ = run(table, report, ("家具甲三", 1))
    assert done and table.tab == "全部" and table.made == {"家具甲三": 1}


@pytest.mark.parametrize("view", VIEWS)
def test_a_detail_is_read_with_its_materials(view):
    table = Table({"碎木": 533, "树胶": 26}, view=view, page="detail")
    table.name, table.icons = "家具甲二", "冰"
    vision = CraftingVision(RuntimeOps(table), NAMES, ("碎木", "树胶"))
    observation, detail = vision.find_page(CraftDetail)
    assert isinstance(detail, CraftDetail)
    assert detail.name == "家具甲二" and detail.enabled and detail.limit == 8
    assert [(item.name, item.held, item.need) for item in detail.materials] == [("碎木", 533, 5), ("树胶", 26, 3)]
    assert vision.count(observation, detail) == 1 and vision.has_bar(observation, detail)
    table.stock["树胶"] = 2
    _, poor = vision.find_page(CraftDetail)
    assert isinstance(poor, CraftDetail) and not poor.enabled and poor.limit == 0


def test_a_detail_with_a_part_missing_is_no_page_yet():
    table = Table({"碎木": 533, "树胶": 26}, page="detail")
    table.name = "家具甲二"
    vision = CraftingVision(RuntimeOps(table), NAMES)
    whole = table.texts()
    for left_out in ("26/3", "树胶", "确认制作", "家具甲二"):
        table.texts = lambda left_out=left_out: [text for text in whole if text[0] != left_out]
        assert vision.page(vision.observe()) is None, left_out


@pytest.mark.parametrize("size", [(1920, 1080), (1920, 1200), (3440, 1440)])
def test_a_line_read_again_has_the_proportions_of_the_game(size):
    """L1 undoes the width of an ultrawide screen itself; what is read must not be stretched twice."""
    table = Table({"碎木": 26, "树胶": 9}, view=size, page="detail")
    ops, texts, seen = RuntimeOps(table), table.texts(), []
    table.texts = lambda: [text for text in texts if text[0] != table.name]
    read = ops.read

    def spy(image, roi, *, zoom=1.0, width_scale=1.0, **options):
        if zoom != 1.0:
            seen.append((roi, width_scale))
        return read(image, roi, zoom=zoom, width_scale=width_scale, **options)

    ops.read = spy  # type: ignore[method-assign]
    CraftingVision(ops, NAMES).page(ops.observe())
    (left, top, _, _), stretched = seen[0]
    assert min(left, top) >= 0 and stretched == pytest.approx(table.frame_viewport.vertical_scale)


def test_names_are_only_taken_when_they_are_exact():
    table = Table({}, names=["家具甲一", "家具甲", "星意礼物纸"])
    page = CraftingVision(RuntimeOps(table), NAMES).page(RuntimeOps(table).observe())
    assert isinstance(page, CraftList)
    assert [card.name for card in page.cards] == ["家具甲一"] and page.unread == ("家具甲", "星意礼物纸")


def test_a_result_needs_a_known_name_and_a_number():
    table = Table({}, page="result")
    for said, expected in (("家具甲一 ×12", ("家具甲一", 12)), ("家具甲一", (None, None)), ("家具 ×2", (None, None)),
                           ("家具甲一 ×0", (None, None)), ("家具甲一 ×05", (None, None))):
        table.said = said
        page = CraftingVision(RuntimeOps(table), NAMES).page(RuntimeOps(table).observe())
        assert isinstance(page, CraftResult) and (page.name, page.count) == expected


# ── the parameters ──────────────────────────────────────────────────────
@pytest.mark.parametrize("queue", [
    None, [], [{"name": "", "count": 1}], [{"name": "家具甲一", "count": 0}], [{"name": "家具甲一", "count": "2"}],
    [{"name": "家具甲一", "count": True}], [{"name": "家具甲一", "count": 1000}],
    [{"name": "家具甲一", "count": 1}] * 2, [{"name": f"家具{index}", "count": 1} for index in range(101)],
])
def test_parameters_that_make_no_sense_start_nothing(queue, report):
    table = Table({})
    assert craft_queue_task(macros_for(table), {"session": SESSION, "queue": queue}) is False
    assert not report.exists() and "未开始" in table.logs[-1]


def test_a_session_is_needed():
    with pytest.raises(ValueError, match="会话"):
        CraftPlan.parse({"queue": [{"name": "家具甲一", "count": 1}]})
    order = CraftPlan.parse({"session": SESSION, "queue": [{"id": "7", "name": "家具甲一", "count": 3}]}).orders[0]
    assert replace(order, made=1).left == 2
