"""L2 for 万象收藏 (the collection album): what one picture shows, and single closed-loop actions.

The home page leads to sections (生物, 植物, 菜肴 are read). A section shows one tab at a time,
picked from a dark bar at the top, with the tab's collected and total counts in the title at the
top left. Its list has group headings with a round marker at the left edge. An item not collected
is ``???`` (生物) or a grey icon (the others), and its name is not read.

Everything is measured on a *uniform* picture: the 1280x720 capture stretched back so that one
unit is the same length both ways (1280x800 at 16:10, wider than 1280 on ultrawide screens). The
lists keep their 16:9 distances from the top left on it; wider screens show more columns.
"""

from __future__ import annotations

from collections.abc import Iterable, Sequence
from dataclasses import dataclass
import re

import cv2
import numpy as np

from maapetit.agent.creature_catalog import lookup_creature
from maapetit.agent.img_types import Frame
from maapetit.agent.next.l1 import BasicOps, Command, Observation
from maapetit.agent.task_control import TaskStopped
from maapetit.agent.zh_text import normalize_zh_ocr, normalize_zh_recipe_name, to_simplified

from .cooking_inventory import DetectionFailed, StaleBudget


@dataclass(frozen=True)
class AlbumTab:
    key: str    # its name in the report
    title: str  # its name in the game's title


@dataclass(frozen=True)
class AlbumSection:
    key: str
    title: str
    label: tuple[int, int]  # its label on the home page, in the centred 16:9 band
    tabs: tuple[AlbumTab, ...]
    buttons: tuple[int, ...] = ()  # the tabs' places in the bar (centred band)

    @property
    def words(self) -> tuple[str, ...]:
        """What the title of this section may say."""
        return self.title, *(tab.title for tab in self.tabs)


def _tabs(prefix: str, *pairs: tuple[str, str]) -> tuple[AlbumTab, ...]:
    return tuple(AlbumTab(prefix + key, title) for key, title in pairs)


ALBUM_SECTIONS = (
    AlbumSection("creature", "生物", (602, 522), _tabs("", ("fish", "水生"), ("land", "陆地"), ("star", "海岸")),
                 (582, 640, 696)),
    AlbumSection("plant", "植物", (588, 223), _tabs("", ("crop", "作物"), ("flower", "花")), (555, 612)),
    AlbumSection("dishes", "菜肴", (998, 557), _tabs("", ("dishes", "菜肴"))),
)
CREATURE_TABS = frozenset({"fish", "land", "star"})
SUBPAGE_WORDS = ("家具", "服饰", "杂物", *dict.fromkeys(word for section in ALBUM_SECTIONS for word in section.words))

HOME = "万象收藏"
HOME_ROI = (65, 0, 275, 78)
TITLE_ROI = (65, 0, 410, 74)
TITLE_PICTURE = (10, 10, 250, 58)  # compared between pictures to notice a page change
BACK_FROM_RIGHT, TOP_BUTTON_Y = 58, 40
LABEL_REACH = (140, 75)  # half the area searched around a section's label

# The 获得物品 popup, in the centred band.
POPUP_WORDS = ("点击屏幕继续", "点击空白处继续", "点击任意位置继续", "点击继续")
POPUP_TITLES = ("获得物品", "恭喜获得")
POPUP_ROI = (420, 560, 440, 150)
POPUP_TITLE_ROI = (480, 110, 320, 95)
POPUP_CLOSE = (640, 675)

BAR_Y = 45  # the tab bar
MAX_TAB_CLICKS = 6

# The lists. The collection badge and the sort button cover LIST_FOOT at the bottom.
LIST_HEAD, LIST_FOOT = 90, 110
LIST_RIGHT = 110
STABLE_DELTA = 2.5
MIN_OVERLAP = 0.85
OVERLAP_BAND = 140


@dataclass(frozen=True)
class AlbumTitle:
    """The title of an open page, for example ``生物 水生 48/96``."""

    text: str
    collected: int
    total: int
    single: bool  # one count was read; more than one leaves it open which is right

    def says(self, words: Iterable[str]) -> bool:
        return any(word in self.text for word in words)


@dataclass(frozen=True)
class AlbumItem:
    """One collected item of a list: the picture of its name."""

    name: Frame


# ── pictures ────────────────────────────────────────────────────────────
def uniform_picture(frame: Frame, scales: tuple[float, float] = (1.0, 1.0)) -> Frame:
    """Undo the capture's squeeze (``Observation.scales``)."""
    sx, sy = scales
    height, width = frame.shape[:2]
    size = (max(width, round(width / sx)), max(height, round(height / sy)))
    return frame if size == (width, height) else cv2.resize(frame, size, interpolation=cv2.INTER_LINEAR)


def list_difference(a: Frame, b: Frame) -> float:
    """The median change over 30 bands of the list; small when the page stands still."""
    if a.shape != b.shape:
        raise DetectionFailed("扫描期间游戏窗口尺寸发生变化，请保持窗口大小稳定后重试。")
    rows, right = 30, a.shape[1] - 100
    trim = (a.shape[0] - LIST_FOOT - 100) // rows * rows
    if trim <= 0 or right <= 90:
        return float(cv2.absdiff(a, b).mean())
    diff = cv2.absdiff(a[100:100 + trim, 90:right, 1], b[100:100 + trim, 90:right, 1])
    return float(np.median(diff.reshape(rows, trim // rows, -1).mean(axis=(1, 2))))


def same_page(previous: Frame, current: Frame) -> bool:
    """Whether the list did not move. A mostly locked page can move by a whole row with little
    change, so the group markers at its left edge are compared too."""
    if list_difference(previous, current) >= STABLE_DELTA:
        return False
    bottom = previous.shape[0] - LIST_FOOT
    markers = cv2.absdiff(previous[100:bottom, 75:235, 1], current[100:bottom, 75:235, 1])
    return int(np.count_nonzero(markers > 60)) < 140


class AlbumStrip:
    """The pages of one list joined into one tall picture, top to bottom.

    Each page is placed by the bottom band of the page before it (or the band above that when the
    bottom one is blank). Rows of ``???`` look alike, so a tie takes the smaller movement, and a
    movement by whole rows is not taken for a page that stood still. A page that springs back at
    the end of the list adds nothing."""

    def __init__(self, first: Frame):
        self._previous = first
        self._bottom = first.shape[0] - LIST_FOOT
        self._parts = [first[:self._bottom]]

    def add(self, page: Frame) -> None:
        previous = self._previous
        if page.shape != previous.shape:
            raise DetectionFailed("扫描期间游戏窗口尺寸发生变化，请保持窗口大小稳定后重试。")
        if same_page(previous, page):
            return
        shift = self._shift(previous, page)
        if shift is None:
            return
        self._parts.append(page[self._bottom - shift:self._bottom])
        self._previous = page

    def image(self) -> Frame:
        """The whole list, with the covered foot of the last page below it."""
        return np.vstack([*self._parts, self._previous[self._bottom:]])

    def _shift(self, previous: Frame, page: Frame) -> int | None:
        """How far the list moved up; None for a page that only sprang back."""
        reach = self._bottom - LIST_HEAD
        right = page.shape[1] - LIST_RIGHT
        area = page[LIST_HEAD:self._bottom, 90:right]
        best_score, best_shift = -1.0, 0
        still: list[float] = []  # per band looked at, how well "did not move forward" fits
        for bottom in (self._bottom, self._bottom - OVERLAP_BAND):
            top = bottom - OVERLAP_BAND
            band = previous[top:bottom, 90:right]
            if top < LIST_HEAD or float(band.std()) < 3.5:
                continue
            still.append(-1.0)
            scores = cv2.matchTemplate(area, band, cv2.TM_CCOEFF_NORMED)
            score, y = _last_best(scores)
            shift = top - LIST_HEAD - y
            if 3 <= shift < reach:
                if score > best_score:
                    best_score, best_shift = score, shift
                if score >= 0.90:
                    break
            elif -120 <= shift <= 2:
                still[-1] = score
                ahead = top - LIST_HEAD - 2
                if shift >= 0 and ahead > 0:
                    forward, y = _last_best(scores[:ahead])
                    moved = top - LIST_HEAD - y
                    if (3 <= moved < reach and forward >= max(MIN_OVERLAP, score - 0.03)
                            and forward > best_score):
                        best_score, best_shift = forward, moved
                        if forward >= 0.90:
                            break
        if best_score >= MIN_OVERLAP and 3 <= best_shift < reach:
            return best_shift
        # The upper band decides when it was looked at: something fixed over the lower one (a
        # tooltip, the cursor) must not pass a page off as one that stood still.
        rest = still[-1] if still else -1.0
        if rest >= 0.93 or (rest >= MIN_OVERLAP and list_difference(previous, page) < STABLE_DELTA * 2):
            return None
        raise DetectionFailed("画面重叠不足，请降低拖动速度并保持默认分组。")


def _last_best(scores: Frame) -> tuple[float, int]:
    """The best score and its lowest position: among equal ones, the smallest movement."""
    _, score, _, (_, y) = cv2.minMaxLoc(scores[::-1])
    return float(score), scores.shape[0] - 1 - int(y)


# ── reading a joined list ───────────────────────────────────────────────
def album_items(image: Frame, tab: str) -> list[AlbumItem]:
    """The collected items of a joined list. Rows are placed from each group's round marker."""
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    height, width = gray.shape
    top = min(75, height)
    bottom = max(top, height - LIST_FOOT)
    contours = cv2.findContours((gray[top:bottom, :118] < 120).astype(np.uint8),
                                cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)[0]
    markers: list[int] = []
    for y in sorted(y + top + 15 for x, y, w, h in map(cv2.boundingRect, contours)
                    if 77 <= x <= 83 and 27 <= w <= 34 and 27 <= h <= 34):
        if not markers or y - markers[-1] > 20:
            markers.append(y)
    if not markers:
        raise DetectionFailed("未找到图鉴分组，请使用默认分组并展开列表。")

    creature = tab in CREATURE_TABS
    columns = [167 + 184 * i for i in range(16) if 167 + 184 * i + 85 <= width - 100]
    if tab == "crop":
        columns = columns[:-1]
    items: list[AlbumItem] = []
    for start, end in zip(markers, [*markers[1:], height - 70]):
        for y in range(start + 194, end - 20, 194 if creature else 198):
            for x in columns:
                if creature:
                    if np.count_nonzero(gray[y - 13:y + 14, x - 70:x + 70] < 140) > 45:
                        items.append(AlbumItem(image[max(0, y - 17):y + 18, x - 85:x + 85].copy()))
                    continue
                icon = image[max(0, y - 128):max(0, y - 42), x - 60:x + 60]
                if not icon.size:
                    continue
                colour = cv2.cvtColor(icon, cv2.COLOR_BGR2HSV)[:, :, 1]
                colour[:34, -40:] = 0  # the yellow 新 badge, which a grey icon can carry too
                if np.count_nonzero(colour > 70) >= 100:
                    z = y + (9 if tab == "dishes" else 0)
                    items.append(AlbumItem(image[max(0, z - 13):z + 15, x - 90:x + 90].copy()))
    return items


def canonical_name(tab: str, text: str) -> str:
    text = text.strip()
    if tab in CREATURE_TABS and text:
        entry = lookup_creature(text)
        return entry.name if entry is not None else to_simplified(text)
    return normalize_zh_recipe_name(text) if tab in ("dishes", "crop") and text else to_simplified(text)


@dataclass(frozen=True)
class Pace:
    """One drag of the list: how long it takes, the pause after it, and its length."""

    duration_ms: int
    pause: float
    length: int


# Slowest first.
PACES = (Pace(650, 1.0, 176), Pace(500, 0.72, 176), Pace(350, 0.42, 148), Pace(200, 0.20, 108))


class AlbumVision:
    """L2 for 万象收藏. Holds only an L1 ``BasicOps``."""

    def __init__(self, ops: BasicOps):
        self._ops = ops
        self._picture: tuple[int, Frame] | None = None

    # ── passthroughs for the layer above ────────────────────────────────
    @property
    def stopped(self) -> bool:
        return self._ops.stopped

    def log(self, text: str) -> None:
        self._ops.log(text)

    def check(self) -> None:
        if self._ops.stopped:
            raise TaskStopped("图鉴同步已停止。")

    # ── detections ──────────────────────────────────────────────────────
    def picture(self, observation: Observation) -> Frame:
        """The uniform picture of ``observation``; every place below is on it."""
        if self._picture is None or self._picture[0] != observation.seq:
            self._picture = observation.seq, uniform_picture(observation.frame, observation.scales)
        return self._picture[1]

    @staticmethod
    def _aim(observation: Observation, x: float, y: float) -> tuple[int, int]:
        """A place on the uniform picture, in the capture's coordinates."""
        sx, sy = observation.scales
        return round(x * sx), round(y * sy)

    def _centred(self, observation: Observation, x: float, y: float) -> tuple[float, float]:
        """A place of the centred 16:9 band, on the uniform picture."""
        height, width = self.picture(observation).shape[:2]
        return width / 2 + x - 640, height / 2 + y - 360

    def _heading(self, observation: Observation, roi: tuple[int, int, int, int]) -> str:
        x, y, w, h = roi
        roi = (x, y, w, max(1, round(h * observation.scales[1])))
        hits = self._ops.read(observation.frame, roi, min_score=0.0, anchor="hud")
        return normalize_zh_ocr(" ".join(hit.text.strip() for hit in hits if hit.text.strip()))

    def is_home(self, observation: Observation) -> bool:
        text = self._heading(observation, HOME_ROI).replace(" ", "")
        return HOME in text and "收藏值" not in text

    def title(self, observation: Observation) -> AlbumTitle | None:
        """The open page's title, or None when no count shows."""
        text = self._heading(observation, TITLE_ROI)
        counts = re.findall(r"(\d+)\s*/\s*(\d+)", text)
        if not counts:
            return None
        return AlbumTitle(text.replace(" ", ""), int(counts[0][0]), int(counts[0][1]), len(counts) == 1)

    def is_subpage(self, observation: Observation) -> bool:
        title = self.title(observation)
        return title is not None and HOME not in title.text and title.says(SUBPAGE_WORDS)

    def same_title(self, before: Observation, after: Observation) -> bool:
        """Whether the title looks the same, without reading it."""
        def crop(observation: Observation) -> Frame:
            sx, sy = observation.scales
            x, y, w, h = TITLE_PICTURE
            return observation.frame[round(y * sy):round((y + h) * sy), round(x * sx):round((x + w) * sx)]

        a, b = crop(before), crop(after)
        return a.shape == b.shape and float(cv2.absdiff(a, b).mean()) <= 20.0

    def moved(self, before: Observation, after: Observation) -> bool:
        """Whether the list moved between two pictures of the same page."""
        return not same_page(self.picture(before), self.picture(after))

    def _popup(self, observation: Observation) -> bool:
        def shows(words: Sequence[str], roi: tuple[int, int, int, int]) -> bool:
            texts = [normalize_zh_ocr(hit.text.replace(" ", ""))
                     for hit in self._ops.read(observation.frame, roi, min_score=0.0, anchor="auto")]
            return any(word in text for text in texts for word in words)

        return shows(POPUP_WORDS, POPUP_ROI) or shows(POPUP_TITLES, POPUP_TITLE_ROI)

    def _look(self) -> Observation:
        """A picture without the 获得物品 popup, which opens over the album when a page gives a reward."""
        observation = self._ops.observe()
        for _ in range(4):
            self.check()
            if not self._popup(observation):
                break
            x, y = self._aim(observation, *self._centred(observation, *POPUP_CLOSE))
            self._ops.click(x, y, post_delay=0.65, basis=observation)
            observation = self._ops.observe()  # sent, uncertain or stale: the next look decides
        return observation

    # ── closed-loop actions ─────────────────────────────────────────────
    def find_home(self, tries: int = 4) -> tuple[bool, Observation]:
        """Wait a moment for the home page; the last picture either way."""
        observation = self._look()
        for left in range(tries - 1, -1, -1):
            self.check()
            if self.is_home(observation):
                return True, observation
            if left:
                self._ops.wait(0.25)
                observation = self._look()
        return False, observation

    def find_title(self, words: Sequence[str], tries: int = 6) -> tuple[Observation, AlbumTitle]:
        """Wait for a page whose title says one of ``words``."""
        for _ in range(tries):
            observation = self._look()
            self.check()
            title = self.title(observation)
            if title is not None and title.says(words):
                return observation, title
            self._ops.wait(0.25)
        raise DetectionFailed(f"未识别到{words[0]}，请确认游戏使用简体中文并保持在万象收藏界面。")

    def leave_page(self, observation: Observation) -> Observation:
        """From an open page back to the home page. The same button leaves the album from the home
        page, so it is pressed again only while a page still shows."""
        looks = StaleBudget(self._ops, "返回万象收藏首页")
        presses = 0
        while presses < 3:
            self.check()
            width = self.picture(observation).shape[1]
            command = self._ops.click(*self._aim(observation, width - BACK_FROM_RIGHT, TOP_BUTTON_Y),
                                      post_delay=1.0, basis=observation)
            if command.stale:
                observation = looks.look_again()
                if self.is_home(observation):
                    return observation
                continue
            presses += 1
            home, observation = self.find_home()
            if not home and not self.is_subpage(observation):
                self._ops.wait(0.6)  # still fading over
                home, observation = self.find_home()
            if home:
                return observation
            if not self.is_subpage(observation):
                break
        raise DetectionFailed("未能返回万象收藏首页，请检查游戏画面状态。")

    def open_section(self, section: AlbumSection, home: Observation) -> tuple[Observation, AlbumTitle]:
        """From the home page into a section: click its label where it is read, or where it should be."""
        observation = home
        looks = StaleBudget(self._ops, f"打开「{section.title}」")
        while True:
            self.check()
            command = self._ops.click(*self._label(observation, section), post_delay=1.0, basis=observation)
            if not command.stale:
                return self.find_title(section.words)
            observation = looks.look_again()

    def _label(self, observation: Observation, section: AlbumSection) -> tuple[int, int]:
        x, y = section.label
        reach_x, reach_y = LABEL_REACH
        roi = (max(0, x - reach_x), y - reach_y, 2 * reach_x, 2 * reach_y)
        for hit in self._ops.read(observation.frame, roi, min_score=0.0, anchor="auto"):
            if hit.box is not None and section.title in normalize_zh_ocr(hit.text.replace(" ", "")):
                left, top, width, height = hit.box
                return left + width // 2, top + height // 2
        return self._aim(observation, *self._centred(observation, x, y))

    def open_tab(self, section: AlbumSection, tab: AlbumTab, observation: Observation,
                 title: AlbumTitle) -> tuple[Observation, AlbumTitle]:
        """Open one tab of the section and confirm its title."""
        looks = StaleBudget(self._ops, f"切换到「{tab.title}」")
        clicks = 0
        while not title.says((tab.title,)):
            self.check()
            if clicks == MAX_TAB_CLICKS:
                raise DetectionFailed(f"未识别到{tab.title}，请确认游戏使用简体中文并保持在万象收藏界面。")
            x, _ = self._centred(observation, section.buttons[section.tabs.index(tab)], 0)
            command = self._ops.click(*self._aim(observation, x, BAR_Y), post_delay=1.0, basis=observation)
            if command.stale:
                observation = looks.look_again()
                continue
            clicks += 1
            try:
                observation, title = self.find_title((tab.title,))
            except DetectionFailed:
                observation, title = self.find_title(section.words)  # the click was missed: look again
        return observation, title

    def _drag(self, observation: Observation, start: tuple[int, int], end: tuple[int, int], pace: Pace) -> Command:
        return self._ops.drag(start, end, duration_ms=pace.duration_ms, end_hold_ms=60, post_delay=pace.pause,
                              basis=observation)

    def scroll(self, observation: Observation, pace: Pace, *, upward: bool) -> None:
        """Drag the list once, in the gap between two columns. The caller looks where it ended."""
        x, start = 810, 450
        ys = (200, 515) if upward else (start, start - pace.length)
        looks = StaleBudget(self._ops, "拖动列表")
        for attempt in range(2):
            while True:
                self.check()
                command = self._drag(observation, self._aim(observation, x, ys[0]),
                                     self._aim(observation, x, ys[1]), pace)
                if not command.stale:
                    break
                observation = looks.look_again()
            if command.sent:
                return
            if attempt == 0:
                self._ops.wait(0.25)
                observation = self._ops.observe()
        raise DetectionFailed("拖动失败，请确认游戏窗口在前台。")

    def settle(self) -> tuple[Observation, bool]:
        """Wait until the list stands still: the picture, and whether it kept moving for long."""
        previous = self._ops.observe()
        best, chosen, restless = float("inf"), previous, False
        for attempt in range(18):
            self.check()
            self._ops.wait(0.15)
            current = self._ops.observe()
            delta = list_difference(uniform_picture(previous.frame, previous.scales),
                                    uniform_picture(current.frame, current.scales))
            if delta < STABLE_DELTA:
                return current, restless
            if attempt >= 6 and delta < best:
                best, chosen = delta, current
            restless = restless or attempt >= 11
            previous = current
        return chosen, restless

    def read_name(self, tab: str, item: AlbumItem, scales: tuple[float, float]) -> str:
        """The name on ``item``'s picture, in simplified characters; empty when nothing was read."""
        height, width = item.name.shape[:2]
        if not height or not width:
            return ""
        # L1 stretches what it reads back to natural proportions on wide screens; this picture
        # already is, so it is handed over squeezed.
        hits = self._ops.read(item.name, (0, 0, width, height), zoom=3.0, width_scale=scales[0], min_score=0.0)
        return canonical_name(tab, "".join(hit.text for hit in hits))
