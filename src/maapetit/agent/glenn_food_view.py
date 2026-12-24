"""Map the independently anchored panels in Glenn's Goods to reference pixels."""

from collections.abc import Sequence
from concurrent.futures import Executor
from dataclasses import dataclass
from typing import Literal

import cv2

from maapetit.agent import video_annotations
from maapetit.agent.daily.runtime import Runtime
from maapetit.agent.frame_stream import ReadFrame
from maapetit.agent.game_view import desquash_frame
from maapetit.agent.glenn_goods import safe_point
from maapetit.agent.image_ocr import worker_ocr
from maapetit.agent.img_types import Frame, OCRHit


def _read_crop(crop: Frame) -> list[OCRHit]:
    height, width = crop.shape[:2]
    return worker_ocr().ocr(roi=(0, 0, width, height), frame=crop)


@dataclass
class ShopView:
    runtime: Runtime
    worker: Executor
    panel: Literal["shop", "picker", "filter"] = "shop"
    picker_closed: bool = False
    reader: ReadFrame | None = None

    @property
    def stopped(self) -> bool:
        return self.runtime.stopped

    def capture(self) -> Frame:
        return self.arrange(self.runtime.capture(reader=self.reader))

    def arrange(self, raw: Frame) -> Frame:
        """The panel's parts of a `Runtime.capture` picture, moved to their reference places."""
        rt = self.runtime
        frame = desquash_frame(raw, rt.capture_horizontal_scale)
        if rt.capture_vertical_scale < 1:
            frame = cv2.resize(frame, (1280, round(720 / rt.capture_vertical_scale)))
        height, width = frame.shape[:2]
        if (width, height) == (1280, 720):
            return frame
        top = (height - 720) // 2
        if self.panel == "picker":
            left = (width - 1280) // 2
            return frame[top : top + 720, left : left + 1280].copy()
        if self.panel == "filter":
            return frame[-720:, -1280:].copy()
        # Keep all inventory rows on taller screens. The item details are
        # vertically centered, the header and Buy switch stay on the left.
        shop = frame[:, -1280:].copy()
        shop[:70, :250] = frame[:70, :250]
        shop[630:720, :250] = frame[-90:, :250]
        shop[600:720, 600:870] = frame[-120:, -680:-410]
        # Keep the centered refusal toast intact across the edge of the detail panel.
        shop[100:600, 340:880] = frame[100 + top : 600 + top, -940:-400]
        return shop

    def point(self, x: int, y: int) -> tuple[int, int]:
        ax = 640 if self.panel == "picker" else 1280
        ay = 720 if self.panel == "filter" else 360
        if self.panel == "shop" and 880 <= x <= 1195:
            ay = 0
        return (
            round(ax + (x - ax) * self.runtime.capture_horizontal_scale),
            round(ay + (y - ay) * self.runtime.capture_vertical_scale),
        )

    def after_input(self) -> None:
        if self.reader:
            self.reader.after_input()

    def click(self, x: int, y: int, *, post_delay: float):
        self.after_input()
        if post_delay:
            return self.runtime.click(*self.point(x, y), post_delay=post_delay)
        with self.during_click(x, y):
            return True

    def during_click(self, x: int, y: int):
        self.after_input()
        return self.runtime.foreground_click(*self.point(*safe_point(x, y)))

    def move(self, x: int, y: int):
        self.after_input()
        return self.runtime.move(*self.point(x, y))

    def ocr(self, *, roi: Sequence[int], frame: Frame | None = None) -> list[OCRHit]:
        source = self.capture() if frame is None else frame
        x, y, w, h = roi
        # Transfer only the natural-size panel region. Keep hit coordinates
        # in the caller's frame for filter clicks and video annotations.
        crop = source[y : y + h, x : x + w].copy()
        hits = self.worker.submit(_read_crop, crop).result()
        mapped = []
        for hit in hits:
            left, top, width, height = hit.box
            mapped.append(OCRHit(hit.text, (left + x, top + y, width, height), hit.score, hit.video_score))
        if mapped:
            video_annotations.publish_frame_boxes(
                source, (hit.box for hit in mapped), label=video_annotations.Label.OCR,
                scores=(hit.video_score for hit in mapped),
            )
        return mapped
