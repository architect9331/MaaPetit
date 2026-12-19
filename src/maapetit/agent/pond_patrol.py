"""Carry short fish tracks across patrol, shore approach and the first aiming frame."""
from __future__ import annotations

from dataclasses import dataclass
import math
from typing import TYPE_CHECKING

import numpy as np

from maapetit.agent.adaptive_flick import scene_sample, scene_transform
from maapetit.agent.flick_calibration import POND_MAX_INTERVAL, POND_MAX_SPEED, FlickTrial, XY
from maapetit.agent.img_types import Frame

if TYPE_CHECKING:
    from maapetit.agent.coastal_vision import FishShadow


@dataclass
class _Track:
    xy: XY
    gold: bool
    velocity: XY | None = None
    swimming_s: float = 0.0
    resting_s: float = 0.0


class PondPatrol:
    """Only the last grayscale frame and the current observations are retained."""

    def __init__(self, min_speed: float) -> None:
        self.min_speed = min_speed
        self.scene: Frame | None = None
        self.at = 0.0
        self.tracks: list[_Track] = []

    def _project(self, scene: Frame, dt: float, *, zoom: bool = False) -> list[_Track]:
        if self.scene is None or not 0.04 <= dt <= POND_MAX_INTERVAL:
            return []
        points = [(round(t.xy[0]), round(t.xy[1])) for t in self.tracks]
        matrix = scene_transform(self.scene, scene, points, patrol=True, zoom=zoom)
        if matrix is None:
            return []
        projected = []
        for t in self.tracks:
            x, y = matrix @ (*t.xy, 2.0)
            velocity = None
            if t.velocity is not None:
                vx, vy = matrix[:, :2] @ t.velocity
                velocity = float(vx), float(vy)
            projected.append(_Track((float(x), float(y)), t.gold, velocity, t.swimming_s, t.resting_s))
        return projected

    @staticmethod
    def _match(old: list[_Track], fishes: list[FishShadow], fish: FishShadow, dt: float) -> _Track | None:
        # Only a one-to-one association may supply velocity. Ambiguity does
        # not change which fish the ordinary steering logic can aim at.
        radius = POND_MAX_SPEED * dt
        matches = [t for t in old if math.dist(t.xy, (fish.cx, fish.cy)) <= radius]
        if len(matches) != 1 or matches[0].gold != fish.is_gold:
            return None
        t = matches[0]
        return t if sum(math.dist(t.xy, (f.cx, f.cy)) <= radius for f in fishes) == 1 else None

    def observe(self, frame: Frame, fishes: list[FishShadow], now: float) -> None:
        if not fishes:
            self.scene, self.tracks = None, []
            return
        scene = scene_sample(frame)
        # Shore approach may scan the same confirmation capture again.
        if self.scene is not None and np.array_equal(scene, self.scene):
            if [(f.cx, f.cy, f.is_gold) for f in fishes] == [(*t.xy, t.gold) for t in self.tracks]:
                return
        dt = now - self.at
        old = self._project(scene, dt)
        self.scene, self.at, self.tracks = scene, now, []
        for f in fishes:
            current = _Track((f.cx, f.cy), f.is_gold)
            self.tracks.append(current)
            prev = self._match(old, fishes, f, dt)
            if prev is None:
                continue
            vx, vy = (f.cx - prev.xy[0]) / dt, (f.cy - prev.xy[1]) / dt
            if math.hypot(vx, vy) < self.min_speed:
                current.resting_s = prev.resting_s + dt
            else:
                current.velocity = vx, vy
                continuing = prev.velocity is not None and vx * prev.velocity[0] + vy * prev.velocity[1] > 0
                current.swimming_s = prev.swimming_s + dt if continuing else dt

    def handoff(
        self, trial: FlickTrial, frame: Frame, fishes: list[FishShadow], initial: FishShadow,
        live: FishShadow, now: float, max_lead: float,
    ) -> str:
        """Seed only the predictor. Calibration still starts with a real ring and fish."""
        motion = trial.pond_motion
        dt = now - self.at
        if motion is None or motion.last is None or not 0.04 <= dt <= POND_MAX_INTERVAL:
            return "观测中断或过期"
        projected = self._project(scene_sample(frame), dt, zoom=True)
        if not projected:
            # During the rod zoom the translation can be unobservable. Only
            # transfer a measured patrol heading for a single unambiguous fish.
            # Never use the jump between views to estimate swimming speed.
            if len(self.tracks) == len(fishes) == 1:
                t = self.tracks[0]
                if (t.xy == (initial.cx, initial.cy) and t.gold == initial.is_gold == live.is_gold
                        and t.velocity is not None and fishes[0] is live):
                    motion.carry(t.velocity, t.swimming_s, dt, max_lead)
                    return f"变焦时沿用巡逻方向，间隔 {dt:.3f}s，已观测游动 {t.swimming_s:.2f}s"
            return "镜头位移无法确认"
        prev = self._match(projected, fishes, live, dt)
        if prev is None or not any(
            new is prev and old.xy == (initial.cx, initial.cy) and old.gold == initial.is_gold
            for old, new in zip(self.tracks, projected)
        ):
            return "鱼影匹配不唯一或已换鱼"
        motion.swimming_s, motion.resting_s = prev.swimming_s, prev.resting_s
        motion.advance(trial, prev.xy, (live.cx, live.cy), dt, min_speed=self.min_speed,
                       max_lead=max_lead, patrol_velocity=prev.velocity)
        return (f"间隔 {dt:.3f}s，镜头位移 ({prev.xy[0]-initial.cx:.1f},{prev.xy[1]-initial.cy:.1f})，"
                f"游动 {motion.swimming_s:.2f}s，停留 {motion.resting_s:.2f}s")
