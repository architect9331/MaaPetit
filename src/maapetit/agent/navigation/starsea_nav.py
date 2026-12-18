"""Read-only goal state machine for star-sea island travel.

The machine recommends screen-level steps only. It never sends input or starts tasks.
A region code confirms only the region's central moon, never an island arrival.
"""
from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field
from enum import StrEnum
import re
import time

from maapetit.agent.navigation.starsea_vision import StarseaObservation, StarseaScene

_REGION_CODE_RE = re.compile(r"[A-Za-z]\d{2}")
_ISLAND_DOT_RE = re.compile(r"[・•.]")


def _normalize_island_name(name: str | None) -> str | None:
    if name is None:
        return None
    normalized = _ISLAND_DOT_RE.sub("·", name.strip())
    return normalized or None


class StarseaAction(StrEnum):
    OBSERVE = "observe"
    OPEN_MAP = "open_map"
    SELECT_TARGET = "select_target"
    TELEPORT_TO_REGION_CENTER = "teleport_to_region_center"
    SAIL_TO_ISLAND = "sail_to_island"
    LANDING_READY = "landing_ready"
    BLOCKED = "blocked"


class StarseaPhase(StrEnum):
    UNKNOWN = "unknown"
    SAILING = "sailing"
    MAP_OPEN = "map_open"
    REGION_CENTER = "region_center"
    LANDING_READY = "landing_ready"
    BLOCKED = "blocked"


@dataclass(frozen=True)
class StarseaTarget:
    region_code: str
    island_name: str | None = None

    def __post_init__(self) -> None:
        code = "".join(self.region_code.split()).upper()
        if _REGION_CODE_RE.fullmatch(code) is None:
            raise ValueError(f"无效的星海区域代号: {self.region_code!r}")
        object.__setattr__(self, "region_code", code)
        object.__setattr__(self, "island_name", _normalize_island_name(self.island_name))

    @property
    def display_name(self) -> str:
        return f"{self.island_name} {self.region_code}" if self.island_name else self.region_code


@dataclass(frozen=True)
class StarseaDecision:
    action: StarseaAction
    phase: StarseaPhase
    reason: str
    target: StarseaTarget
    observation: StarseaObservation
    stalled_seconds: float = 0.0


@dataclass
class StarseaNavigator:
    target: StarseaTarget
    confirm_frames: int = 2
    unknown_reset_frames: int = 2
    stall_timeout_seconds: float = 30.0
    clock: Callable[[], float] = time.monotonic
    _scene: StarseaScene = field(default=StarseaScene.UNKNOWN, init=False)
    _pending_scene: StarseaScene | None = field(default=None, init=False)
    _pending_count: int = field(default=0, init=False)
    _unknown_count: int = field(default=0, init=False)
    _phase: StarseaPhase = field(default=StarseaPhase.UNKNOWN, init=False)
    _stall_started: float | None = field(default=None, init=False)
    _blocked_scene: StarseaScene | None = field(default=None, init=False)

    def __post_init__(self) -> None:
        if self.confirm_frames < 1:
            raise ValueError("confirm_frames 必须 >= 1")
        if self.unknown_reset_frames < 1:
            raise ValueError("unknown_reset_frames 必须 >= 1")
        if self.stall_timeout_seconds <= 0:
            raise ValueError("stall_timeout_seconds 必须 > 0")

    @property
    def phase(self) -> StarseaPhase:
        return self._phase

    def reset(self) -> None:
        self._scene = StarseaScene.UNKNOWN
        self._pending_scene = None
        self._pending_count = 0
        self._unknown_count = 0
        self._phase = StarseaPhase.UNKNOWN
        self._stall_started = None
        self._blocked_scene = None

    def _confirm(self, scene: StarseaScene) -> StarseaScene:
        if scene is StarseaScene.UNKNOWN:
            self._pending_scene = None
            self._pending_count = 0
            if self._scene is StarseaScene.UNKNOWN:
                self._unknown_count = 0
                return StarseaScene.UNKNOWN
            self._unknown_count += 1
            if self._unknown_count >= self.unknown_reset_frames:
                self._scene = StarseaScene.UNKNOWN
                self._unknown_count = 0
                self._stall_started = None
                self._blocked_scene = None
            return self._scene
        self._unknown_count = 0
        if scene is self._scene:
            self._pending_scene = None
            self._pending_count = 0
            return scene
        if scene is self._pending_scene:
            self._pending_count += 1
        else:
            self._pending_scene = scene
            self._pending_count = 1
        if self._pending_count >= self.confirm_frames:
            self._scene = scene
            self._pending_scene = None
            self._pending_count = 0
        return self._scene

    def _elapsed(self) -> float:
        return 0.0 if self._stall_started is None else max(0.0, self.clock() - self._stall_started)

    def _decision(
        self,
        action: StarseaAction,
        phase: StarseaPhase,
        reason: str,
        observation: StarseaObservation,
    ) -> StarseaDecision:
        self._phase = phase
        return StarseaDecision(action, phase, reason, self.target, observation, self._elapsed())

    def step(self, observation: StarseaObservation) -> StarseaDecision:
        scene = self._confirm(observation.scene)
        if observation.scene is StarseaScene.UNKNOWN:
            if scene is StarseaScene.UNKNOWN:
                self._stall_started = None
                self._blocked_scene = None
                return self._decision(
                    StarseaAction.OBSERVE,
                    StarseaPhase.UNKNOWN,
                    "证据不足，保持只读观察，不推断导航状态。",
                    observation,
                )
            return self._decision(
                StarseaAction.OBSERVE,
                self._phase,
                "当前帧证据不足，暂保持只读观察并等待连续确认。",
                observation,
            )

        if scene is StarseaScene.UNKNOWN:
            return self._decision(
                StarseaAction.OBSERVE,
                StarseaPhase.UNKNOWN,
                "正在等待连续帧确认当前星海状态，保持只读观察。",
                observation,
            )

        if observation.scene is not scene:
            return self._decision(
                StarseaAction.OBSERVE,
                self._phase,
                "正在等待场景切换连续帧确认，保持只读观察。",
                observation,
            )

        if scene is StarseaScene.STARSEA_MAP:
            self._stall_started = None
            self._blocked_scene = None
            obs_island = _normalize_island_name(observation.island_name)
            if observation.travel_prompt:
                if observation.region_code == self.target.region_code:
                    return self._decision(
                        StarseaAction.TELEPORT_TO_REGION_CENTER,
                        StarseaPhase.MAP_OPEN,
                        f"已选中目标区域 {self.target.region_code} 并见到“传送到这里”；按下后只会到区域中央月亮，"
                        f"之后仍需继续航行到岛屿 {self.target.island_name or '目标岛'}。",
                        observation,
                    )
                if observation.region_code is not None:
                    return self._decision(
                        StarseaAction.SELECT_TARGET,
                        StarseaPhase.MAP_OPEN,
                        f"当前地图选中区域为 {observation.region_code}，与目标区域 {self.target.region_code} 不符；"
                        "请先切换选择目标区域后再传送到月亮中央并航行到岛屿。",
                        observation,
                    )
                return self._decision(
                    StarseaAction.SELECT_TARGET,
                    StarseaPhase.MAP_OPEN,
                    f"已见到“传送到这里”，但未读出当前地图选中的区域代号；请先核对目标区域 {self.target.region_code} 后再传送。",
                    observation,
                )
            if obs_island:
                return self._decision(
                    StarseaAction.SELECT_TARGET,
                    StarseaPhase.MAP_OPEN,
                    f"星海地图已打开（当前预览岛屿“{obs_island}”）；请先在底部选中目标区域 {self.target.region_code} "
                    f"并点击“传送到这里”前往月亮中央，再航行到岛屿 {self.target.island_name or '目标岛'}。",
                    observation,
                )
            return self._decision(
                StarseaAction.SELECT_TARGET,
                StarseaPhase.MAP_OPEN,
                f"星海地图已打开；先选择目标区域/岛屿 {self.target.display_name} 并核对名称，"
                f"再传送到月亮中央并航行到岛屿 {self.target.island_name or '目标岛'}。",
                observation,
            )

        if scene is StarseaScene.STARSEA_LANDING:
            self._stall_started = None
            self._blocked_scene = None
            if observation.region_code is not None and observation.region_code != self.target.region_code:
                return self._decision(
                    StarseaAction.OBSERVE,
                    StarseaPhase.SAILING,
                    f"检测到“停船登陆”，但当前区域 {observation.region_code} 并非目标区域 {self.target.region_code}，保持只读观察。",
                    observation,
                )
            return self._decision(
                StarseaAction.LANDING_READY,
                StarseaPhase.LANDING_READY,
                "检测到“停船登陆”；这是登陆交互提示，不宣称已经登陆。",
                observation,
            )

        current_code = observation.region_code
        if current_code == self.target.region_code:
            self._stall_started = None
            self._blocked_scene = None
            return self._decision(
                StarseaAction.SAIL_TO_ISLAND,
                StarseaPhase.REGION_CENTER,
                f"HUD 显示目标区域 {self.target.region_code}；区域码只确认中央月亮所在区域，仍需继续航行到岛屿 {self.target.island_name or '目标岛'}。",
                observation,
            )

        if self._blocked_scene is scene:
            return self._decision(
                StarseaAction.BLOCKED,
                StarseaPhase.BLOCKED,
                "目标区域未变化，停滞超时，等待人工确认。",
                observation,
            )
        if self._stall_started is None:
            self._stall_started = self.clock()
        elapsed = self._elapsed()
        if elapsed >= self.stall_timeout_seconds:
            self._blocked_scene = scene
            return self._decision(
                StarseaAction.BLOCKED,
                StarseaPhase.BLOCKED,
                f"在非目标区域 {current_code or '未知'} 停留 {elapsed:.1f} 秒，停止自动推进并等待人工确认。",
                observation,
            )
        return self._decision(
            StarseaAction.OPEN_MAP,
            StarseaPhase.SAILING,
            f"当前 HUD 区域为 {current_code or '未知'}，目标区域为 {self.target.region_code}；建议打开星海地图选择目标区域并传送到中央月亮。",
            observation,
        )


__all__ = ["StarseaAction", "StarseaDecision", "StarseaNavigator", "StarseaPhase", "StarseaTarget"]
