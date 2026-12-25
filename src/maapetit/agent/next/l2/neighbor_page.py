"""L2 for the neighbors' pages (星湾): open 资料, read what one neighbor thinks of gifts, and go on to the next.

The page lists 喜爱, 好感 and 反感 below each other, each with one or more rows of marks: a circle for a
thing and a wider tag for a kind of things. What the player has found out is shown by its picture or its
name; the rest says ? and ???. Which of these a mark is shows in its width and in how its colour is off
the background, so nothing has to be concluded from a question mark, which is easily read as a 2.

The faces at the top open the other neighbors. The ring moves to a face at once, but the page goes on
showing the neighbor before for about 0.4 s and then slides in, pale at first. ``read`` waits for that.

Everything is measured on recordings, on the picture without the capture's squeeze
(``uniform_picture``), from the right edge or from the middle.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass, field

import cv2
import numpy as np

from maapetit.agent.img_types import Frame
from maapetit.agent.next.l1 import BasicOps, Command, Observation, TextHit
from maapetit.agent.next.l1.ops import text_key
from maapetit.agent.task_control import TaskStopped

from .album import uniform_picture
from .cooking_inventory import DetectionFailed, StaleBudget
from .cooking_resources import GIFT_KINDS
from .item_matching import REACH, likeness
from .item_pictures import CELL, ICON_SIZE, icon_picture

HEADINGS = dict(zip(GIFT_KINDS, ("喜爱", "好感", "反感")))
BELOW = "关于"  # the heading after them, on most pages
PAGE, TAB, ENTRY = "星湾", "资料", "星湾"
DIARY, TRAVELLING = "交换日记", "正在星海旅行"  # a page only neighbors who moved in have, and what the others are doing
HUD_WORDS = ("星湾", "络米足迹", "背包", "街市导览")

# Regions as (x, y, w, h): the first two from the left edge, the others from the right one.
HEADER = (40, 16, 300, 50)
MENU = (10, 110, 300, 330)
PANEL = (-460, 60, 460, 600)
HUD = (-330, 0, 330, 120)
STATUS = (-240, 570, 480, 90)  # from the middle

# Marks, from the right edge and from the middle of the heading above them.
MARKS_LEFT, MARKS_RIGHT = -392, -68
FIRST_ROW, ROW_PITCH = 46.5, 46.3
ROW_FREE = 20      # a row begins at least this far above the next heading
INSIDE = (10, 15)  # from the middle of a row: the part of a mark above and below what it says
OUTSIDE = (22, 25)  # beside every mark
MIN_OFF = 7        # a mark is this far off the background in one colour
ITEM_WIDTH = 46    # circles are 34 to 38 wide there, tags 56 or more
MIN_WIDTH = 24
ITEM_DISC = np.array((63, 48, 49), np.float32)  # behind the picture of a thing that is shown (BGR)
ITEM_ICON = 34     # the side of such a picture, transparent margin included
MIN_SCORE, MIN_LEAD = 0.85, 0.10  # recorded: 0.95 or more, and 0.15 before the next of all 39 things

# The faces: their distance, and from the middle of the picture where the first one rests and the last
# one that is not cut off can be.
FACE_PITCH = 63.75
FACE_Y = 40
FIRST_FACE = -171.5
LAST_FACE = 180
STRIP = (-205, 215)
RING = (54, 66)    # its size as it pulses
DRAG_FACES = 4
MOVED = 6.0        # difference of the strip

OPEN_TRIES, TAB_TRIES, FACE_TRIES = 4, 4, 2
READ_LOOKS = 24
LOOK_AGAIN = 0.15


@dataclass(frozen=True)
class Mark:
    """One entry of the page: a thing, or a tag. ``name`` is None as long as the player has not found it
    out, and "" when it is shown but could not be told."""

    item: bool
    name: str | None


@dataclass(frozen=True)
class Profile:
    """What the page says about one neighbor."""

    name: str
    marks: Mapping[str, tuple[Mark, ...]]  # by ``GIFT_KINDS``
    left: float = field(default=0.0, compare=False)  # where its headings are: it slides in


@dataclass(frozen=True)
class _Text:
    text: str
    x: float  # its middle
    y: float
    left: float
    height: float


# ── marks ───────────────────────────────────────────────────────────────
def mark_of(width: int, off: tuple[float, float, float]) -> tuple[bool, bool] | None:
    """Whether a mark is a thing (or a tag), and whether it is shown, from its width and how far it is
    off the background (BGR). None when it is like none of them, as while the page fades in."""
    blue, green, red = off
    item = width <= ITEM_WIDTH
    if red - blue >= 24 and blue < 3:
        return (True, True) if item else None
    if green >= 40 and blue >= 30:
        return None if item else (False, True)
    if 8 <= green <= 24 and blue <= green + 3 and red <= green:
        return item, False
    return None


def row_marks(picture: Frame, y: float) -> list[tuple[int, int, tuple[bool, bool] | None]]:
    """The marks of the row around ``y`` from left to right: left edge, width, and what ``mark_of`` says."""
    width, middle = picture.shape[1], round(y)
    if middle - OUTSIDE[1] < 0 or middle + OUTSIDE[1] >= picture.shape[0]:
        return []
    part = picture[:, width + MARKS_LEFT:width + MARKS_RIGHT].astype(np.float32)

    def beside(near: int, far: int) -> Frame:
        rows = np.concatenate([part[middle - far:middle - near + 1], part[middle + near:middle + far + 1]])
        return np.median(rows, axis=0)

    ground = cv2.GaussianBlur(beside(*OUTSIDE)[None], (0, 0), 25)[0]
    off = beside(*INSIDE) - ground
    there = (np.abs(off).max(axis=1) > MIN_OFF).astype(np.uint8)[None]
    there = cv2.morphologyEx(there, cv2.MORPH_CLOSE, np.ones((1, 5), np.uint8))
    there = cv2.morphologyEx(there, cv2.MORPH_OPEN, np.ones((1, 9), np.uint8))[0]
    edges = np.flatnonzero(np.diff(np.concatenate([[0], there, [0]]).astype(np.int8)))
    found: list[tuple[int, int, tuple[bool, bool] | None]] = []
    for start, end in ((int(run[0]), int(run[1])) for run in edges.reshape(-1, 2)):
        blue, green, red = np.median(off[start + 3:end - 3], axis=0).tolist()
        cut = start == 0 or end == there.size  # it goes on beyond, as while the page slides in
        kind = None if cut or end - start < MIN_WIDTH else mark_of(end - start, (blue, green, red))
        found.append((width + MARKS_LEFT + start, end - start, kind))
    return found


def cut_icon(picture: Frame, x: float, y: float) -> Frame:
    """The circle around (x, y), as large as ``item_matching.likeness`` takes a backpack cell."""
    size, scale = CELL + 2 * REACH, ITEM_ICON / ICON_SIZE
    start = np.array((x, y)) - (size - 1) / 2 * scale
    return cv2.warpAffine(picture, np.array(((scale, 0, start[0]), (0, scale, start[1])), np.float32), (size, size),
                          flags=cv2.INTER_CUBIC | cv2.WARP_INVERSE_MAP, borderMode=cv2.BORDER_REPLICATE).astype(np.float32)


# ── faces ───────────────────────────────────────────────────────────────
def ring_place(picture: Frame) -> float | None:
    """Where the middle of the yellow ring round the chosen face is, or None when it is out of sight."""
    left = picture.shape[1] // 2 + STRIP[0] - 25
    blue, green, red = cv2.split(picture[:FACE_Y + 70, left:left + STRIP[1] - STRIP[0] + 50].astype(np.int16))
    yellow = (red > 200) & (green > 165) & (green < 235) & (blue < 140) & (red - blue > 95)
    count, _, stats, _ = cv2.connectedComponentsWithStats(yellow.astype(np.uint8), connectivity=8)
    for x, y, width, height, _ in stats[1:count].tolist():
        if width >= RING[0] and height >= RING[0] and abs(y + 30 - FACE_Y) <= 8:
            # The cursor is yellow, too, and can lie on its lower right part.
            return float(left + x + (width / 2 if width <= RING[1] else 30))
    return None


def face_at(picture: Frame, x: float) -> bool:
    """Whether there is a face around ``x``. Its disc is a little darker than the gaps, or bright."""
    rows = np.r_[FACE_Y - 27:FACE_Y - 20, FACE_Y + 21:FACE_Y + 28]

    def green(near: float, far: float) -> float:
        left, right = round(x + near), round(x + far)
        return float(np.median(picture[rows, left:right, 1])) if 0 <= left < right <= picture.shape[1] else 0.0

    gaps = (green(-34, -29) + green(30, 35)) / 2
    return abs(green(-8, 9) - gaps) >= 2.5


def faces(picture: Frame) -> Frame:
    middle = picture.shape[1] // 2
    return picture[FACE_Y - 24:FACE_Y + 24, middle + STRIP[0]:middle + STRIP[1]].astype(np.float32)


def faces_moved(before: Frame, after: Frame) -> bool:
    """Whether the strip shows other faces. One of them turns bright under the cursor, so a part of it
    may differ."""
    parts = np.abs(before - after).mean(axis=(0, 2)).reshape(-1, 30).mean(axis=1)
    return bool(np.quantile(parts, 0.7) >= MOVED)


class NeighborVision:
    """L2 for the neighbors' pages. Holds an L1 ``BasicOps`` and the pictures of the things some neighbor
    loves or dislikes, by name."""

    def __init__(self, ops: BasicOps, icons: Mapping[str, Frame]):
        self._ops = ops
        self._icons = {name: picture for name, icon in icons.items() if (picture := icon_picture(icon)) is not None}
        self._wheel = False  # the wheel moved the faces when a drag did not

    # ── passthroughs for the layer above ────────────────────────────────
    @property
    def stopped(self) -> bool:
        return self._ops.stopped

    def log(self, text: str) -> None:
        self._ops.log(text)

    def check(self) -> None:
        if self._ops.stopped:
            raise TaskStopped("友邻喜好扫描已停止。")

    def account_key(self) -> str | None:
        """The account whose UID the game shows now, or None."""
        self.check()
        return self._ops.account_key(self._ops.observe())

    # ── detections ──────────────────────────────────────────────────────
    def _read(self, observation: Observation, region: tuple[int, ...]) -> list[_Text]:
        """The texts of a region, with their places in the uniform picture."""
        (x, y, w, h), (sx, sy) = region, observation.scales
        if x < 0:
            x += round(observation.frame.shape[1] / sx)
        # The picture is squeezed: L1 undoes the width of ultrawide screens itself, not the height of 16:10.
        hits = self._ops.read(observation.frame, (round(x * sx), round(y * sy), round(w * sx), round(h * sy)),
                              zoom=2.0, width_scale=sy, min_score=0.3)
        return [self._placed(hit, sx, sy) for hit in hits if hit.box is not None]

    @staticmethod
    def _placed(hit: TextHit, sx: float, sy: float) -> _Text:
        assert hit.box is not None
        x, y, w, h = hit.box
        return _Text(hit.text.strip(), (x + w / 2) / sx, (y + h / 2) / sy, x / sx, h / sy)

    def _header(self, observation: Observation) -> str | None:
        """The neighbor the upper left corner names, or None on any other page of the game. The star in
        front of 星湾 may be read as some character."""
        texts = sorted(self._read(observation, HEADER), key=lambda text: text.left)
        _, page, name = text_key("".join(text.text for text in texts)).partition(PAGE)
        return name if page else None

    def look(self, observation: Observation) -> Profile | None:
        """What the page says, or None unless all of it is there and belongs to one neighbor."""
        header = self._header(observation)
        if not header:
            return None
        texts = self._read(observation, PANEL)
        headings = {text.text: text for text in texts}
        if any(word not in headings for word in HEADINGS.values()):
            return None
        first = headings[HEADINGS[GIFT_KINDS[0]]]
        above = [text for text in texts if text.y < first.y - 40]
        name = max(above, key=lambda text: text.height).text if above else ""
        # The dot before the name in the corner may be read as one more character.
        if not text_key(name) or header not in (text_key(name), header[:1] + text_key(name)):
            return None  # the page still shows the neighbor before
        picture = uniform_picture(observation.frame, observation.scales)
        ends = [headings[word].y for word in (*HEADINGS.values(), BELOW) if word in headings]
        marks: dict[str, tuple[Mark, ...]] = {}
        for number, kind in enumerate(GIFT_KINDS):
            top = headings[HEADINGS[kind]].y
            foot = ends[number + 1] if number + 1 < len(ends) else float(picture.shape[0])
            read = self._section(picture, texts, top, foot)
            if not read:
                return None
            marks[kind] = read
        return Profile(text_key(name), marks, first.left)

    def _section(self, picture: Frame, texts: list[_Text], top: float, foot: float) -> tuple[Mark, ...]:
        """The marks between two headings. None of them when one is not clear."""
        found: list[Mark] = []
        y = top + FIRST_ROW
        while y < foot - ROW_FREE:
            row = row_marks(picture, y)
            if not row:
                break
            for left, width, kind in row:
                if kind is None:
                    return ()
                item, shown = kind
                said = "".join(text.text for text in sorted(texts, key=lambda text: text.left)
                               if left <= text.x <= left + width and abs(text.y - y) <= INSIDE[1])
                if item:
                    name = self._thing(picture, left + width / 2, y) if shown else None
                else:
                    name = text_key(said) if shown else None
                    if not shown and text_key(said):
                        return ()  # a name on a tag that looks hidden: the page is still fading in
                found.append(Mark(item, name))
            y += ROW_PITCH
        return tuple(found)

    def _thing(self, picture: Frame, x: float, y: float) -> str:
        """Which thing the circle around (x, y) shows, "" when that is not certain."""
        cell = cut_icon(picture, x, y)
        ranked = sorted(((likeness(cell, icon, ITEM_DISC), name) for name, icon in self._icons.items()), reverse=True)
        if not ranked or ranked[0][0] < MIN_SCORE or len(ranked) > 1 and ranked[0][0] - ranked[1][0] < MIN_LEAD:
            return ""
        return ranked[0][1]

    # ── closed-loop actions ─────────────────────────────────────────────
    def open(self) -> None:
        """Open 资料 of a neighbor from the main screen, or from any of the neighbors' pages."""
        presses = tabs = 0
        looks = StaleBudget(self._ops, "打开友邻的资料页")
        observation = self._ops.observe()
        while True:
            self.check()
            command: Command | None = None
            if self._header(observation) is not None:
                if self.look(observation) is not None:
                    return
                if tabs == TAB_TRIES * 3:
                    raise DetectionFailed("没有打开友邻的「资料」，请在游戏里打开星湾，选一位友邻的「资料」，再重试。")
                # Every third look, as the page needs a moment to slide in.
                tab = next((text for text in self._read(observation, MENU) if TAB in text.text), None)
                if tab is not None and tabs % 3 == 0:
                    command = self._click(observation, tab.x, tab.y)
                tabs += 1
            elif presses == OPEN_TRIES:
                raise DetectionFailed("星湾没有打开，请先在游戏里打开星湾，选一位友邻的「资料」，再重试。")
            elif world := self._on_main_screen(observation):
                entry = next((text for text in world if ENTRY in text.text), None)
                if presses % 2 == 0 or entry is None:
                    self._ops.press("star_bay", post_delay=0.8)
                else:
                    command = self._click(observation, entry.x, entry.y, post_delay=0.8)
                presses += 1
            else:
                self._ops.wait(0.4)  # a page may still be fading over
                observation = self._ops.observe()
                if not self._on_main_screen(observation) and self._header(observation) is None:
                    raise DetectionFailed("没有找到星湾，请在游戏里回到能走动的主界面，或先打开星湾，再重试。")
                continue
            if command is not None and command.stale:
                observation = looks.look_again()
                continue
            self._ops.wait(0.3)
            observation = self._ops.observe()

    def _on_main_screen(self, observation: Observation) -> list[_Text]:
        """The names of the buttons that only the main screen has."""
        return [text for text in self._read(observation, HUD) if any(word in text.text for word in HUD_WORDS)]

    def _click(self, observation: Observation, x: float, y: float, *, post_delay: float = 0.25) -> Command:
        sx, sy = observation.scales
        return self._ops.click(round(x * sx), round(y * sy), post_delay=post_delay, basis=observation)

    def read(self, before: str | None = None) -> Profile | None:
        """The neighbor the page shows once it stands still: two looks in a row say the same. None when
        it does not get there, or goes on showing ``before``."""
        last: Profile | None = None
        for _ in range(READ_LOOKS):
            self.check()
            seen = self.look(self._ops.observe())
            if seen is not None and seen.name != before:
                if seen == last and abs(seen.left - last.left) <= 2:
                    return seen
                last = seen
            else:
                last = None
            self._ops.wait(LOOK_AGAIN)
        return None

    def settled(self) -> bool | None:
        """Whether the neighbor on the page moved in: only then they take gifts. None when neither shows."""
        self.check()
        observation = self._ops.observe()
        if any(DIARY in text.text for text in self._read(observation, MENU)):
            return True
        x, *rest = STATUS
        middle = round(observation.frame.shape[1] / observation.scales[0] / 2)
        away = any(TRAVELLING in text.text for text in self._read(observation, (middle + x, *rest)))
        return False if away else None

    def keep(self, reason: str) -> None:
        """Keep a picture of the page as it is now, for a later look at what was not told."""
        self._ops.diagnostic("neighbor_scan", reason, self._ops.observe(), {})

    def _picture(self, observation: Observation) -> Frame:
        return uniform_picture(observation.frame, observation.scales)

    def _scroll(self, *, to_right: bool) -> bool:
        """Move the faces by some of them and wait until they rest. False when nothing moved."""
        looks = StaleBudget(self._ops, "翻动友邻头像")
        for wheel in (self._wheel, not self._wheel):
            observation = self._ops.observe()
            while True:
                self.check()
                before = faces(self._picture(observation))
                command = self._move(observation, to_right=to_right, wheel=wheel)
                if not command.stale:
                    break
                observation = looks.look_again()
            last = before
            for _ in range(12):
                self._ops.wait(LOOK_AGAIN)
                self.check()
                now = faces(self._picture(self._ops.observe()))
                still = not faces_moved(last, now)
                last = now
                if still:
                    break
            if faces_moved(before, last):
                self._wheel = wheel
                return True
        return False

    def _move(self, observation: Observation, *, to_right: bool, wheel: bool) -> Command:
        (sx, sy), middle = observation.scales, self._picture(observation).shape[1] / 2
        near, far = middle - DRAG_FACES / 2 * FACE_PITCH, middle + DRAG_FACES / 2 * FACE_PITCH
        y = round(FACE_Y * sy)
        if wheel:
            return self._ops.wheel(round(middle * sx), y, dy=-120 if to_right else 120, ticks=3, basis=observation)
        start, end = (far, near) if to_right else (near, far)
        return self._ops.drag((round(start * sx), y), (round(end * sx), y), duration_ms=450, end_hold_ms=260,
                              post_delay=0.3, basis=observation)

    def to_first(self) -> None:
        """Choose the first neighbor."""
        for _ in range(READ_LOOKS):
            if not self._scroll(to_right=False):
                break
        picture = self._picture(self._ops.observe())
        ring, first = ring_place(picture), picture.shape[1] / 2 + FIRST_FACE
        x = first if ring is None else ring
        while x - FACE_PITCH > first - FACE_PITCH / 4 and face_at(picture, x - FACE_PITCH):
            x -= FACE_PITCH
        if ring is None or x != ring:
            self._choose(x)

    def to_next(self) -> bool:
        """Choose the neighbor after this one. False when this is the last."""
        for _ in range(2):
            self.check()
            picture = self._picture(self._ops.observe())
            ring = ring_place(picture)
            if ring is None:
                raise DetectionFailed("没有找到当前选中的友邻头像。")
            x = ring + FACE_PITCH
            if x <= picture.shape[1] / 2 + LAST_FACE:
                if not face_at(picture, x):
                    return False
                self._choose(x)
                return True
            if not self._scroll(to_right=True):
                return False
        raise DetectionFailed("友邻头像没有翻到下一位。")

    def _choose(self, x: float) -> None:
        """Click the face at ``x`` until the ring is round it."""
        looks = StaleBudget(self._ops, "切换友邻")
        observation = self._ops.observe()
        for _ in range(FACE_TRIES):
            while self._click(observation, x, FACE_Y).stale:
                self.check()
                observation = looks.look_again()
            for _ in range(6):
                self.check()
                observation = self._ops.observe()
                ring = ring_place(self._picture(observation))
                if ring is not None and abs(ring - x) <= FACE_PITCH / 4:
                    return
                self._ops.wait(LOOK_AGAIN)
        raise DetectionFailed("点了友邻的头像，但没有切换过去。")
