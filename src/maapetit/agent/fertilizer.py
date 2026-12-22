"""Detect a manual fertilizer start on the resident assist's normalized frames."""
from __future__ import annotations

from dataclasses import dataclass
from queue import SimpleQueue
import re
from threading import Event, Thread
import time

import cv2
import numpy as np

from maapetit.agent.client_events import emit_fertilizer_start
from maapetit.agent.daily.runtime import Runtime
from maapetit.agent.game_view import GameViewport, scale_bottom_anchored_roi, scale_vertical_roi
from maapetit.agent.img_types import Frame
from maapetit.agent.zh_text import normalize_zh_ocr

Box = tuple[int, int, int, int]
CLOSE_BUTTON = (1193, 17, 56, 47)


@dataclass(frozen=True)
class Batch:
    bags: int
    minutes: int


@dataclass(frozen=True)
class Click:
    pressed_at: float
    released_at: float
    started_ms: int


def parse_batch(materials: str, summary: str) -> Batch | None:
    count = re.fullmatch(r"(\d{1,2})/50", materials.replace(" ", ""))
    text = normalize_zh_ocr(re.sub(r"\s+", "", summary))
    output = re.search(r"(?<!\d)(\d{1,2})份", text)
    if not count or not 1 <= int(count[1]) <= 50 or not output or "开始配肥" not in text:
        return None
    bags = int(output[1])
    if bags != 2 and bags not in range(10, 76, 5):
        return None
    hours = re.search(r"(\d+)小时", text)
    minutes = re.search(r"(\d+)分钟", text)
    # BFertilizerTimeCfg has a shared minimum for the two lowest output tiers.
    expected = max(10, bags) * 16
    # Fill missing units from the tier, but retry a frame with conflicting digits.
    h, m = divmod(expected, 60)
    duration = (int(hours[1]) if hours else h) * 60 + (int(minutes[1]) if minutes else m)
    return Batch(bags, duration) if duration == expected else None


def _crop(frame: Frame, box: Box) -> Frame:
    x, y, w, h = box
    return frame[y:y+h, x:x+w]


def _inside(point: tuple[int, int] | None, box: Box) -> bool:
    x, y, w, h = box
    return point is not None and x <= point[0] < x+w and y <= point[1] < y+h


class ButtonSampler:
    """Capture short clicks even while OCR is in progress. Never invoke Maa here."""

    def __init__(self, runtime: Runtime, viewport: GameViewport, button: Box):
        self.viewport = viewport
        self.close_key = runtime.game_keys.get("menu").code
        self.stop = Event()
        self.clicks: SimpleQueue[Click] = SimpleQueue()
        self.pressed_at: float | None = None
        self.thread = Thread(target=self._sample, args=(runtime, button), daemon=True)
        self.thread.start()

    def _sample(self, runtime: Runtime, button: Box) -> None:
        previous = None
        close = scale_vertical_roi(CLOSE_BUTTON, self.viewport.vertical_scale, anchor_y=0)
        while not self.stop.is_set():
            sample = runtime.primary_pointer(self.viewport, self.close_key)
            if sample is None:
                return
            down, point = sample
            if down and _inside(point, close):
                return  # Manual close invalidates this page, including queued clicks.
            if down and previous is False and _inside(point, button):
                self.pressed_at = time.monotonic()
            if previous and not down and self.pressed_at is not None:
                if _inside(point, button):
                    self.clicks.put(Click(self.pressed_at, time.monotonic(), time.time_ns() // 1_000_000))
                self.pressed_at = None
            previous = down
            self.stop.wait(0.01)

    def close(self) -> None:
        self.stop.set()
        self.thread.join(timeout=0.1)


class FertilizerWatcher:
    def __init__(self, runtime: Runtime):
        self.runtime = runtime
        self.sampler: ButtonSampler | None = None
        self.reset()

    def reset(self) -> None:
        if self.sampler:
            self.sampler.close()
        self.sampler = None
        self.signature: Frame | None = None
        self.batch: Batch | None = None
        self.click: Click | None = None
        self.missing = 0
        self.interval = 0.35

    def _read(self, frame: Frame, box: Box) -> str:
        hits = self.runtime.ocr(frame=frame, roi=box, anchor="world")
        return "".join(hit.text for hit in sorted(hits, key=lambda h: (h.box[1] // 12, h.box[0])))

    def observe(self, frame: Frame, capture_started: float) -> None:
        viewport = self.runtime.viewport
        scale = viewport.vertical_scale
        if self.sampler and (self.sampler.viewport != viewport or not self.sampler.thread.is_alive()):
            self.reset()
            return
        if self.sampler:
            now = time.monotonic()
            if self.click and now - self.click.released_at > 2:
                self.click = None
                self.missing = 0
            while not self.sampler.clicks.empty():
                click = self.sampler.clicks.get()
                if self.click is None and now - click.released_at <= 2 and (
                    self.batch is not None or capture_started < click.pressed_at
                ):
                    self.click = click

        # The inventory strip and top-right close icon survive button hover/press.
        strip = frame[140:570, 68:94]
        close = _crop(frame, scale_vertical_roi(CLOSE_BUTTON, scale, anchor_y=0))
        # Bright snow or sky in the world must not look like the cream inventory panel.
        cream = cv2.inRange(strip, np.array([185, 208, 210]), np.array([232, 255, 255]))
        inventory = cv2.countNonZero(cream) > cream.size * 0.55
        cross = np.mean(close.min(axis=2) > 190) > 0.08 and np.mean(close.max(axis=2) < 100) > 0.25
        if not (inventory and cross):
            if self.click and self.batch:
                # During the exit animation the panels can disappear on different frames.
                if inventory or cross or frame[::12, ::12].std() <= 10:
                    self.missing = 0
                    return
                self.missing += 1
                if self.missing < 2:
                    return
                if self.sampler and self.sampler.thread.is_alive():
                    emit_fertilizer_start(self.click.started_ms, self.batch.bags, self.batch.minutes)
            self.reset()
            return
        self.missing = 0
        if not self.sampler:
            title = scale_vertical_roi((64, 14, 78, 54), scale, anchor_y=0)
            button = scale_bottom_anchored_roi((960, 641, 203, 49), scale)
            self.sampler = ButtonSampler(self.runtime, viewport, button)
            if "配肥" not in self._read(frame, title):
                self.reset()
                return
            self.interval = 0.09
        # A capture started before the press can contain the final ingredient change.
        # Ignore dimmed frames while the button is held.
        pressed_at = self.sampler.pressed_at
        if pressed_at is not None and capture_started >= pressed_at:
            return
        if self.click and self.click.pressed_at <= capture_started < self.click.released_at:
            return
        after_click = self.click is not None and capture_started >= self.click.released_at
        self._update_batch(frame, scale, after_click)

    def _update_batch(self, frame: Frame, scale: float, after_click: bool) -> None:
        label = _crop(frame, scale_bottom_anchored_roi((1042, 652, 87, 28), scale))
        if np.mean(label.min(axis=2) > 190) < 0.08 or np.mean(label.max(axis=2) < 100) < 0.2:
            if not self.click and self.sampler and self.sampler.pressed_at is None:
                self.batch = None
                self.signature = None
                self.click = None
            return
        numbers = _crop(frame, scale_bottom_anchored_roi((1016, 581, 112, 45), scale))
        signature = np.all(numbers >= (65, 187, 210), axis=2).astype(np.uint8)
        if self.signature is not None and cv2.countNonZero(cv2.absdiff(signature, self.signature)) < 35:
            return
        materials = self._read(frame, scale_vertical_roi((1160, 80, 102, 45), scale, anchor_y=0))
        summary = self._read(frame, scale_bottom_anchored_roi((970, 570, 195, 123), scale))
        batch = parse_batch(materials, summary)
        if after_click and not batch:
            return  # The summary can fade before the rest of the panel.
        if not batch or (after_click and batch != self.batch):
            self.click = None  # A new recipe on the same page needs its own click.
        self.batch = batch
        self.signature = signature if self.batch else None
