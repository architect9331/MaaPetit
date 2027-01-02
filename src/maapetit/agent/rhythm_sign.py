"""Visual search and short-lived tracking for the rhythm signup sign."""
from __future__ import annotations

from dataclasses import dataclass

import cv2
import numpy as np

from maapetit.agent.daily.runtime import RESOURCE
from maapetit.agent.img_types import Frame


@dataclass(frozen=True)
class SignMove:
    reason: str
    dx: int = 0
    forward: float = 0.0


@dataclass(frozen=True)
class _Match:
    x: int
    y: int
    width: int
    height: int
    score: float

    @property
    def center(self) -> float:
        return self.x + self.width / 2


def _match(scene: Frame, templates: list[Frame]) -> _Match | None:
    best = None
    for template in templates:
        scores = cv2.matchTemplate(scene, template, cv2.TM_CCOEFF_NORMED)
        _, score, _, (x, y) = cv2.minMaxLoc(scores)
        if score > 0.77 and (best is None or score > best.score):
            height, width = template.shape[:2]
            best = _Match(x, y, width, height, score)
    return best


class SignSearch:
    """One signup attempt. Only static matches can seed a new tracking patch."""

    def __init__(self):
        self.templates: list[Frame] = []
        widths = (12, 15, 19, 24, 30, 38, 48, 60, 76, 96, 120)
        for filename, sizes in (
            ("signup_sign.png", widths),
            ("signup_sign_stage.png", widths + (33,)),
            ("signup_sign_plaza.png", widths + (40,)),
            ("signup_sign_plaza_angle.png", (45, 50, 55)),
            ("signup_sign_stage_face.png", widths),
            ("signup_sign_stage_board.png", widths),
            ("signup_sign_side.png", (23, 24, 30, 31, 33)),
        ):
            path = RESOURCE / "image" / "rhythm" / filename
            source = cv2.imdecode(np.fromfile(str(path), dtype=np.uint8), cv2.IMREAD_COLOR)
            for width in sizes:
                height = round(width * source.shape[0] / source.shape[1])
                self.templates.append(cv2.resize(source, (width, height), interpolation=cv2.INTER_AREA))
        self.reset()

    def reset(self) -> None:
        self.patches: list[Frame] = []
        self.expected_x = 320.0
        self.last_turn = 0
        self.before_turn: Frame | None = None
        self.recovery: list[int] = []

    def _track(self, scene: Frame) -> float | None:
        if not self.patches:
            return None
        left = max(0, round(self.expected_x) - 160)
        right = min(640, round(self.expected_x) + 160)
        hit = _match(scene[:, left:right], self.patches)
        if hit is None:
            return None
        # Smaller patches share the top-left corner of the original match.
        return left + hit.x + self.patches[0].shape[1] / 2

    def _remember(self, scene: Frame, hit: _Match) -> None:
        w, h = hit.width, hit.height
        patch = scene[hit.y:hit.y+h, hit.x:hit.x+w].copy()
        self.patches = [patch]
        if min(w, h) >= 24:
            # The lower portion is often covered by the player's hat or name.
            self.patches.extend([patch[:2*h//3, :2*w//3], patch[:h//2, :]])

    def next_move(self, frame: Frame) -> SignMove:
        scene = cv2.resize(frame, (640, 360), interpolation=cv2.INTER_AREA)
        center = self._track(scene)
        source = "跟踪展牌"
        if center is None:
            hit = _match(scene, self.templates)
            if hit is None:
                return self._recover_or_scan(scene)
            self._remember(scene, hit)
            center = hit.center
            source = f"识别展牌 匹配度={hit.score:.3f}"

        offset = center / 640 - 0.5
        # A small correction can hide the sign behind the avatar. If backing
        # out reveals it at the same bearing, avoid repeating that turn.
        recovered = bool(self.recovery) and abs(offset * 1200 - self.last_turn) <= 20
        self.recovery.clear()
        reason = f"{source} 偏移={offset:.3f}"
        centered = abs(offset) <= 0.05
        if centered or (recovered and abs(offset) <= 0.10):
            self.expected_x = center
            self.before_turn = None
            self.last_turn = 0
            if centered:
                return SignMove(reason, forward=1.0)
            return SignMove(f"{reason} 回扫后短步靠近", forward=0.25)

        self.last_turn = round(max(-300, min(300, offset * 1200)))
        self.expected_x = center - self.last_turn * 640 / 1200
        self.before_turn = self._background(scene) if abs(self.expected_x - 320) <= 32 else None
        return SignMove(reason, dx=self.last_turn)

    @staticmethod
    def _background(scene: Frame) -> Frame:
        # Exclude the fixed HUD along the top and the foreground near the feet.
        return cv2.cvtColor(scene[55:260], cv2.COLOR_BGR2GRAY).astype(np.float32)

    def _recover_or_scan(self, scene: Frame) -> SignMove:
        if self.before_turn is not None:
            previous, self.before_turn = self.before_turn, None
            (dx, dy), confidence = cv2.phaseCorrelate(previous, self._background(scene))
            expected_shift = -self.last_turn * 640 / 1200
            if confidence >= 0.2 and abs(dy) < 25 and abs(dx - expected_shift) < 30:
                return SignMove("转向已确认，短步寻找展牌", forward=0.25)
        if self.patches and not self.recovery:
            back = -100 if self.last_turn >= 0 else 100
            self.recovery = [back, -2 * back, back]
        if self.recovery:
            dx = self.recovery.pop(0)
            self.expected_x -= dx * 640 / 1200
            if not self.recovery:
                self.patches.clear()
            return SignMove("在展牌附近回扫", dx=dx)

        return SignMove("水平搜索展牌", dx=360)
