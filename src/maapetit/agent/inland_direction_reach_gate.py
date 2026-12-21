"""Station-scoped, lazy four-direction reach gate for inland fishing.

This module keeps the directional calibration state and its cold paths out of
the long inland patrol loop.  The loop only asks three small questions per
iteration: observe the current water mask, fetch the filter map, and (when a
new direction is first seen) run one lazy calibration.  The gate never builds a
filter from mirrored, builtin or legacy reach data; only the saved measured
group for the current station can enable it.
"""
from __future__ import annotations

from collections.abc import Callable, Sequence
import time
from typing import Any

from maapetit.agent.cast_aim_direction_reach import (
    DirectionReachStore,
    StationSignature,
    direction_for_point,
)
from maapetit.agent.cast_aim_reach import CastAimReachMap
from maapetit.agent.coastal_vision import CoastalVision, FishShadow
from maapetit.agent.daily.runtime import Runtime
from maapetit.agent.fishing_vision import (
    FishingVision,
    is_cast_line_active,
    is_idle_hud,
)
from maapetit.agent.img_types import Frame
from maapetit.agent.inland_ai import InlandSegResult
from maapetit.agent.navigation.controller import ForegroundInput
from maapetit.agent.task_control import TaskStopped

REACH_DIRECTION_LABELS = {"up": "上", "down": "下", "left": "左", "right": "右"}
StationResolver = Callable[[Frame | None], StationSignature | None]
SafeIdleCheck = Callable[[Runtime, FishingVision, Frame, str], bool]
SegmentWaterOnly = Callable[[Frame], InlandSegResult | None]


def reach_direction_target(
    fishes: Sequence[FishShadow],
    reach_store: DirectionReachStore | None,
    *,
    now: float,
    enabled: bool = True,
) -> str | None:
    """Pick the first detected fish whose cardinal direction still needs calibration."""
    if not enabled or reach_store is None or reach_store.station is None:
        return None
    unresolved = set(reach_store.unresolved_directions)
    for fish in fishes:
        name = direction_for_point(float(fish.cx), float(fish.cy))
        if name in unresolved and reach_store.can_attempt(name, now=now):
            return name
    return None


def direction_calibration_safe_idle(
    runtime: Runtime,
    fishing_vision: FishingVision,
    frame: Frame,
    guard_status: str,
) -> bool:
    """Check that a lazy directional calibration may interrupt nothing.

    The patrol loop is synchronous between fish sessions, but the caller still
    verifies the guard result and the idle HUD here so an unexpected line/aim
    state can never be interrupted.
    """
    if guard_status != "ok" or bool(getattr(runtime, "stopped", False)):
        return False
    if not is_idle_hud(fishing_vision, frame):
        return False
    if is_cast_line_active(fishing_vision, frame):
        return False
    # Match the pre-eat guard: even if the idle HUD template is still fading
    # in, an active rod icon means aiming/casting/reeling is in progress.
    if getattr(fishing_vision, "rod_action_ready", False):
        return not bool(fishing_vision.is_fishing_rod_active(frame))
    return True


class InlandDirectionReachGate:
    """Own the lazy directional calibration flow and filter-gate state."""

    def __init__(
        self,
        runtime: Runtime,
        adapter: ForegroundInput,
        fishing_vision: FishingVision,
        coastal_vision: CoastalVision,
        *,
        store: DirectionReachStore | None,
        no_water_directions: Sequence[str],
        reach_filter_disabled: bool,
        audit: Any,
        station_resolver: StationResolver,
        segment_water_only: SegmentWaterOnly,
        safe_idle_check: SafeIdleCheck,
    ) -> None:
        self._runtime = runtime
        self._adapter = adapter
        self._fishing_vision = fishing_vision
        self._coastal_vision = coastal_vision
        self._store = store
        self._no_water_directions = tuple(no_water_directions)
        self._disabled = bool(reach_filter_disabled)
        self._audit = audit
        self._station_resolver = station_resolver
        self._segment_water_only = segment_water_only
        self._safe_idle_check = safe_idle_check
        self.filter_map: CastAimReachMap | None = None
        self._last_filter_state: tuple[object, ...] | None = None
        self._station_ready = False

    # ------------------------------------------------------------------
    # Per-loop hooks
    # ------------------------------------------------------------------
    def observe_water_mask(self, water_mask: Frame | None) -> None:
        """Observe the current station water mask and apply no-water marks."""
        station = self._station_resolver(water_mask) if water_mask is not None else None
        self.observe_station(station)

    def observe_station(self, station: StationSignature | None) -> None:
        if self._store is None:
            self._station_ready = False
            return
        change = self._store.observe_station(station)
        self._station_ready = station is not None and self._store.station is not None
        if change == "reset":
            self._runtime.log(
                "站位/分辨率/水域发生变化：旧四向实测组已重置，可达图筛选关闭；"
                "新站位四向齐前继续只记录、不筛鱼。",
                detail=True,
            )
        if station is not None and self._no_water_directions:
            self._apply_configured_no_water(station)

    def _apply_configured_no_water(self, station: StationSignature) -> None:
        store = self._store
        assert store is not None
        before = store.direction_states()
        saved = store.configure_no_water(self._no_water_directions, station=station)
        after = store.direction_states()
        newly = [
            name
            for name in self._no_water_directions
            if before.get(name) == "pending" and after.get(name) == "no_water"
        ]
        if not newly:
            return
        labels = "、".join(REACH_DIRECTION_LABELS[name] for name in newly)
        self._runtime.log(
            f"已按配置将方向（{labels}）标记为无水域/不适用（不生成边界）；"
            + ("保存成功。" if saved else "保存失败，四向可达筛选保持关闭。"),
            detail=True,
        )

    def update_filter_map(
        self,
        water_mask: Frame | None,
        water_side: int,
    ) -> CastAimReachMap | None:
        """Refresh the gate map and audit/log only its state transitions."""
        was_enabled = self.filter_map is not None
        self.filter_map = self._select_filter_map()
        state = self._filter_state_key(water_mask)
        if state != self._last_filter_state:
            self._record_filter_transition(water_mask, water_side)
            self._last_filter_state = state
        if not was_enabled and self.filter_map is not None:
            self._runtime.log(
                "四向实测可达组已齐并成功保存，开始用实测边界筛除明显不可达鱼影："
                f"外边界={self.filter_map.outer_model}，实测测点={len(self.filter_map.endpoints)}。",
                detail=True,
            )
        return self.filter_map

    def _select_filter_map(self) -> CastAimReachMap | None:
        if self._disabled or self._store is None:
            return None
        return self._store.filter_map()

    def _filter_state_key(self, water_mask: Frame | None) -> tuple[object, ...]:
        store = self._store
        states = store.direction_states() if store is not None else {}
        return (
            self._disabled,
            store is not None,
            water_mask is not None,
            store.persisted if store is not None else False,
            store.station is not None if store is not None else False,
            tuple(states.get(name, "pending") for name in REACH_DIRECTION_LABELS),
            self.filter_map is not None,
        )

    def _filter_off_reason(self, water_mask: Frame | None) -> str:
        store = self._store
        if self._disabled:
            return "env_disabled"
        if store is None:
            return "direction_store_unavailable"
        if water_mask is None:
            return "no_water_mask"
        if store.station is None:
            return "no_station"
        if not store.is_complete:
            return "awaiting_directions"
        if not store.persisted:
            return "save_pending"
        if store.anchor is None:
            return "no_measured_anchor"
        return "too_few_measured_directions"

    def _record_filter_transition(
        self,
        water_mask: Frame | None,
        water_side: int,
    ) -> None:
        if self.filter_map is not None:
            self._audit.note_reach_map(
                stage="filter",
                source=self.filter_map.source,
                cache="direction_measured",
                reason="four_directions_complete",
                ok=True,
                reach_map=self.filter_map,
                water_side=water_side,
                mirrored=False,
            )
            return
        self._audit.note_reach_map(
            stage="filter",
            source=None,
            cache="direction_measured",
            reason=self._filter_off_reason(water_mask),
            ok=False,
            reach_map=None,
            water_side=water_side,
            mirrored=False,
            include_endpoints=False,
        )

    def calibration_direction(
        self,
        fishes: Sequence[FishShadow],
        *,
        frame: Frame,
        guard_status: str,
        now: float,
    ) -> str | None:
        """Return a safe, lazy-calibration direction for the current fish scan."""
        if not self._station_ready:
            return None
        direction = reach_direction_target(
            fishes,
            self._store,
            now=now,
            enabled=not self._disabled,
        )
        if direction is None:
            return None
        if not self._safe_idle_check(
            self._runtime,
            self._fishing_vision,
            frame,
            guard_status,
        ):
            return None
        return direction

    # ------------------------------------------------------------------
    # Lazy calibration
    # ------------------------------------------------------------------
    def run_lazy_calibration(self, direction: str) -> None:
        """Run and record one station-scoped, single-direction calibration."""
        if self._store is None or not self._station_ready:
            return
        label = REACH_DIRECTION_LABELS.get(direction, direction)
        self._audit.emit("direction_reach_calibration", stage="start", direction=direction)
        self._runtime.log(
            f"首次遇到需要实测可达边界的鱼影方向（{label}）："
            "本次不抛竿，先在该方向做一次真实标定；完成后继续正常钓鱼。",
            detail=True,
        )
        run, failure_reason = self._probe_direction(direction, label)
        if self._runtime.stopped:
            return
        self._refresh_station_after_calibration()
        self._finish_lazy_calibration(direction, label, run, failure_reason)

    def _probe_direction(self, direction: str, label: str) -> tuple[Any, str]:
        from maapetit.agent.action.cast_aim_mapping import (
            run_cast_aim_direction_calibration,
        )

        try:
            run = run_cast_aim_direction_calibration(
                self._runtime,
                self._adapter,
                self._fishing_vision,
                self._coastal_vision,
                mode="pond",
                direction=direction,
            )
            return run, ""
        except TaskStopped:
            raise
        except Exception as exc:
            self._runtime.log(
                f"方向可达标定执行异常（{label}）：{type(exc).__name__}: {exc}",
                detail=True,
                after_stop=self._runtime.stopped,
            )
            return None, f"exception:{type(exc).__name__}"

    def _refresh_station_after_calibration(self) -> None:
        fresh_frame = self._runtime.capture()
        if fresh_frame is None:
            return
        fresh_seg = self._segment_water_only(fresh_frame)
        if fresh_seg is None or fresh_seg.water_px < 2000:
            return
        self.observe_water_mask(fresh_seg.water_mask)

    def _finish_lazy_calibration(
        self,
        direction: str,
        label: str,
        run: Any,
        failure_reason: str,
    ) -> None:
        store = self._store
        assert store is not None
        result = run.result if run is not None else None
        if run is not None and run.succeeded and result is not None:
            anchor = result.range_anchor
            endpoint = self._endpoint_for_direction(result, direction)
            if store.station is not None and anchor is not None and endpoint is not None:
                self._record_measured(direction, label, anchor, endpoint)
                return
        if store.station is None:
            return
        self._record_failure(direction, label, run, result, failure_reason)

    @staticmethod
    def _endpoint_for_direction(
        result: Any,
        direction: str,
    ) -> tuple[float, float] | None:
        for name, ex, ey in result.range_endpoints:
            if name == direction:
                return (float(ex), float(ey))
        return None

    def _record_measured(
        self,
        direction: str,
        label: str,
        anchor: tuple[float, float],
        endpoint: tuple[float, float],
    ) -> None:
        store = self._store
        assert store is not None and store.station is not None
        station_now = store.station
        try:
            saved = store.mark_measured(
                direction,
                endpoint=endpoint,
                anchor=anchor,
                station=station_now,
            )
        except ValueError as exc:
            self._runtime.log(
                f"方向可达实测数据无效（{label}）：{exc}；按本次标定失败记入退避。",
                detail=True,
            )
            store.mark_failure(direction, station=station_now, now=time.time())
            self._audit.emit(
                "direction_reach_calibration",
                stage="done",
                ok=False,
                direction=direction,
                saved=False,
                reason="invalid_measurement",
            )
            return
        if saved:
            self._runtime.log(
                f"方向可达标定完成（{label}）：{self._completion_detail()}",
                detail=True,
            )
        else:
            self._runtime.log(
                f"方向可达标定完成（{label}）但结果保存失败；"
                "四向可达筛选保持关闭，保存恢复前不会把该方向当作可用筛鱼依据。",
                detail=True,
            )
        self._audit.emit(
            "direction_reach_calibration",
            stage="done",
            ok=saved,
            direction=direction,
            saved=saved,
            reason="complete" if store.is_complete else "awaiting_directions",
            anchor=anchor,
            endpoint=endpoint,
        )

    def _completion_detail(self) -> str:
        store = self._store
        assert store is not None
        if not store.is_complete:
            counts = {state: 0 for state in ("measured", "no_water", "pending")}
            for state in store.direction_states().values():
                counts[state] = counts.get(state, 0) + 1
            resolved = counts["measured"] + counts["no_water"]
            return f"已解析 {resolved}/4 个方向；四向未齐前继续只记录、不筛鱼。"
        if store.filter_map() is None:
            return "四向已齐且保存成功，但实测边界点不足，可达图筛选保持关闭（不补造默认边界）。"
        return "四向已齐且保存成功，接下来用实测边界参与筛鱼。"

    def _record_failure(
        self,
        direction: str,
        label: str,
        run: Any,
        result: Any,
        failure_reason: str,
    ) -> None:
        store = self._store
        assert store is not None and store.station is not None
        station_now = store.station
        if failure_reason:
            reason = failure_reason
        elif result is not None and getattr(result, "reason", ""):
            reason = str(result.reason)
        elif run is not None and run.succeeded:
            reason = "endpoint_missing"
        else:
            reason = "not_succeeded"
        store.mark_failure(direction, station=station_now, now=time.time())
        count = store.failure_count(direction)
        retry_after = store.retry_after(direction)
        wait_s = max(0.0, retry_after - time.time())
        self._runtime.log(
            f"方向可达标定失败（{label}）：原因={reason}，"
            f"已记录第 {count} 次失败，冷却 {wait_s:.0f} 秒后再试；"
            "冷却期间继续正常钓鱼，不会每条鱼重复触发。",
            detail=True,
        )
        self._audit.emit(
            "direction_reach_calibration",
            stage="done",
            ok=False,
            direction=direction,
            saved=False,
            reason=reason,
            failure_count=count,
            retry_after=retry_after,
        )
