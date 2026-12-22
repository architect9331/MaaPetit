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


@dataclass(frozen=True)
class Batch:
    bags: int
    minutes: int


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
    duration = (int(hours[1]) * 60 if hours else 0) + (int(minutes[1]) if minutes else 0)
    # BFertilizerTimeCfg has a shared minimum for the two lowest output tiers.
    expected = max(10, bags) * 16
    if duration != expected:
        if hours and minutes:
            return None  # Conflicting readings during a recipe change. Retry next frame.
        duration = expected
    return Batch(bags, duration)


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
        self.clicks: SimpleQueue[tuple[float, int] | None] = SimpleQueue()
        self.thread = Thread(target=self._sample, args=(runtime, button), daemon=True)
        self.thread.start()

    def _sample(self, runtime: Runtime, button: Box) -> None:
        previous = None
        pressed = False
        while not self.stop.is_set():
            sample = runtime.primary_pointer(self.viewport, self.close_key)
            if sample is None:
                self.clicks.put(None)
                return
            down, point = sample
            if down and previous is False:
                pressed = _inside(point, button)
                self.clicks.put(None)
            if previous and not down and pressed and _inside(point, button):
                self.clicks.put((time.monotonic(), time.time_ns() // 1_000_000))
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
        self.click: tuple[float, int] | None = None
        self.missing = 0
        self.interval = 0.35

    def _read(self, frame: Frame, box: Box) -> str:
        hits = self.runtime.ocr(frame=frame, roi=box, anchor="world")
        return "".join(hit.text for hit in sorted(hits, key=lambda h: (h.box[1] // 12, h.box[0])))

    def observe(self, frame: Frame) -> None:
        viewport = self.runtime.viewport
        scale = viewport.vertical_scale
        if self.sampler and (self.sampler.viewport != viewport or not self.sampler.thread.is_alive()):
            self.reset()
        if self.sampler:
            while not self.sampler.clicks.empty():
                click = self.sampler.clicks.get()
                self.click = click if self.batch else None
            if self.click and time.monotonic() - self.click[0] > 2:
                self.click = None

        # The inventory strip and top-right close icon survive button hover/press.
        strip = frame[140:570, 68:94]
        close = _crop(frame, scale_vertical_roi((1193, 17, 56, 47), scale, anchor_y=0))
        inventory = np.mean(strip.min(axis=2) > 185) > 0.55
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
                emit_fertilizer_start(self.click[1], self.batch.bags, self.batch.minutes)
            self.reset()
            return
        self.missing = 0
        if not self.sampler:
            title = scale_vertical_roi((64, 14, 78, 54), scale, anchor_y=0)
            if "配肥" not in self._read(frame, title):
                return
            button = scale_bottom_anchored_roi((960, 641, 203, 49), scale)
            self.sampler = ButtonSampler(self.runtime, viewport, button)
            self.interval = 0.09
        if self.click:
            return  # Hold the last pre-click reading through the exit animation.
        label = _crop(frame, scale_bottom_anchored_roi((1042, 652, 87, 28), scale))
        if np.mean(label.min(axis=2) > 190) < 0.08:
            self.batch = None
            self.signature = None
            return
        numbers = _crop(frame, scale_bottom_anchored_roi((1016, 581, 112, 45), scale))
        signature = np.all(numbers >= (65, 187, 210), axis=2).astype(np.uint8)
        if self.signature is not None and cv2.countNonZero(cv2.absdiff(signature, self.signature)) < 35:
            return
        materials = self._read(frame, scale_vertical_roi((1160, 80, 102, 45), scale, anchor_y=0))
        summary = self._read(frame, scale_bottom_anchored_roi((970, 570, 195, 123), scale))
        self.batch = parse_batch(materials, summary)
        self.signature = signature if self.batch else None
