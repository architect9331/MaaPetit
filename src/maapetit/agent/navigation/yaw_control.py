"""Shared horizontal camera control and calibration with pluggable heading sensors."""
from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field
from math import ceil, isfinite
from statistics import median
from time import perf_counter
from typing import TYPE_CHECKING

from maapetit.agent.navigation.yaw_profile import (
    YawError as YawError,
    YawProfile as YawProfile,
    load_yaw_profile as load_yaw_profile,
)
from maapetit.agent.task_control import TaskStopped, active_session

if TYPE_CHECKING:
    from maapetit.agent.daily.runtime import Runtime
    from maapetit.agent.img_types import Frame
    from maapetit.agent.navigation.controller import ForegroundInput


def angle_delta(after: float, before: float) -> float:
    return (after - before + 180) % 360 - 180


@dataclass
class YawReport:
    polarity: int = 0
    units_per_degree: dict[int, float] = field(default_factory=dict)
    samples: dict[int, list[float]] = field(default_factory=dict)
    validation_errors: list[float] = field(default_factory=list)
    repeatability_error: float | None = None
    pulses: int = 0
    seconds: float = 0
    failure: str | None = None


class YawTrial:
    """Positive headings denote rightward camera motion in the sensor's basis."""

    def __init__(self, read: Callable[[], float], send: Callable[[int], bool]):
        self.read = read
        self.send = send
        self.report = YawReport()
        self.heading = 0.0
        self.origin = 0.0
        self.progress = 0.0
        self.max_dx = 4

    def observe(self) -> float:
        heading = self.read()
        if not isfinite(heading):
            raise YawError("heading_unavailable")
        return heading

    def pulse(self, dx: int) -> float:
        self.report.pulses += 1
        if not self.send(dx):
            raise YawError("input_rejected")
        current = self.observe()
        change = angle_delta(current, self.heading)
        if abs(change) > 22:
            raise YawError("step_outside_observation_range")
        self.progress += change
        self.heading = current
        return change

    def turn_to(self, target: float) -> float:
        initial_distance = abs(target - self.progress)
        slow_step = self.max_dx / max(self.report.units_per_degree.values())
        budget = min(180, ceil(initial_distance / slow_step * 1.35) + 8)
        for _ in range(budget):
            remain = target - self.progress
            if abs(remain) <= 2.5:
                error = angle_delta(self.heading, self.origin + target)
                if abs(error) > 2.5:
                    raise YawError("anchor_disagrees")
                return error
            sign = self.report.polarity if remain > 0 else -self.report.polarity
            dx = sign * max(1, min(self.max_dx, round(
                abs(remain) * self.report.units_per_degree[sign]
            )))
            change = self.pulse(dx)
            if change * remain <= 0 or abs(change - dx * self.report.polarity /
                                           self.report.units_per_degree[sign]) > 4:
                raise YawError("unexpected_response")
        raise YawError("turn_budget_exhausted")

    def run(self) -> YawReport:
        start = perf_counter()
        report = self.report
        try:
            self.origin = self.heading = self.observe()
            for size in (4, 8, 16, 24, 32, 48, 64, 80, 96):
                positive = self.pulse(size)
                negative = self.pulse(-size)
                if abs(self.progress) > 5:
                    raise YawError("probe_return_error")
                if min(abs(positive), abs(negative)) >= 3:
                    if positive * negative >= 0 or max(abs(positive), abs(negative)) > 18:
                        raise YawError("probe_direction_or_size")
                    self.max_dx = size
                    report.polarity = 1 if positive > 0 else -1
                    break
            else:
                raise YawError("no_resolvable_probe")

            relative_errors = []
            for _ in range(4):
                for sign in (1, -1):
                    change = self.pulse(sign * self.max_dx)
                    if change * sign * report.polarity < 2:
                        raise YawError("inconsistent_sample_direction")
                    report.samples.setdefault(sign, []).append(abs(change))
                if abs(self.progress) > 12:
                    raise YawError("sample_return_error")
            for sign, samples in report.samples.items():
                typical = median(samples)
                relative_errors.extend(abs(sample / typical - 1) for sample in samples)
                report.units_per_degree[sign] = self.max_dx / typical
            report.repeatability_error = max(relative_errors)
            if report.repeatability_error > 0.20:
                raise YawError("poor_repeatability")

            for target in (27, 0, -37, 0):
                report.validation_errors.append(self.turn_to(target))
        except YawError as error:
            report.failure = str(error)
        finally:
            report.seconds = perf_counter() - start
        return report

@dataclass(frozen=True)
class TurnResult:
    requested: float
    travel: float
    heading: float
    error: float
    pulses: int
    corrections: int


class TurnCompensation:
    """Per-controller inverse response gain. Learn from reliable coarse moves only."""

    def __init__(self):
        self._scale = {-1: 1.0, 1: 1.0}

    def scale(self, sign: int) -> float:
        return self._scale[sign]

    def observe(self, nominal: float, measured: float, *, max_change: float = 0.15) -> None:
        if abs(nominal) < 7 or not 0.78 <= measured / nominal <= 1.22:
            return
        sign = 1 if nominal > 0 else -1
        sample = max(0.85, min(1.15, nominal / measured))
        change = 0.5 * (sample - self._scale[sign])
        self._scale[sign] += max(-max_change, min(max_change, change))


class YawController:
    """Foreground-only yaw in degrees. Supply a signed, right-positive heading sensor.

    A sensor may return None on a missing frame. It must resolve any periodic
    ambiguity itself, or raise YawError if its reference is no longer trustworthy.
    """

    def __init__(self, runtime: Runtime, adapter: ForegroundInput, profile: YawProfile,
                 heading: Callable[[Frame], float | None], *, mode: str = "direct",
                 step_limit: Callable[[], float] | None = None,
                     recheck: Callable[[Frame], float | None] | None = None):
        if mode not in ("calibrated", "fast", "direct", "tracking", "compensated", "confirmed", "paced", "rechecked", "balanced"):
            raise YawError("invalid_yaw_mode")
        self._runtime = runtime
        self._adapter = adapter
        self._profile = profile
        self._heading = heading
        self._recheck = recheck
        self._mode = mode
        self._gain = TurnCompensation() if mode in ("compensated", "confirmed", "paced", "rechecked", "balanced") else None
        self._step_limit = step_limit
        self._session = active_session()
        self._generation = self._session.generation if self._session else None

    @classmethod
    def from_runtime(cls, runtime: Runtime, heading: Callable[[Frame], float | None],
                     *, mode: str = "calibrated",
                     step_limit: Callable[[], float] | None = None,
                     recheck: Callable[[Frame], float | None] | None = None) -> YawController:
        """Use the latest verified profile. Bind after the initial foreground wait."""
        profile = load_yaw_profile()
        runtime._foreground_guard(require_foreground=True)
        return cls(runtime, runtime._foreground_input(), profile, heading, mode=mode, step_limit=step_limit, recheck=recheck)

    def _guard(self) -> None:
        if self._runtime.stopped:
            raise TaskStopped("水平转向已停止。")
        if (not self._adapter.foreground() or active_session() is not self._session
                or (self._session and self._session.generation != self._generation)):
            raise YawError("focus_lost")

    def _observe(self, *, rechecking: bool = False) -> float:
        paced = self._mode in ("paced", "rechecked", "balanced")
        reader = self._recheck if rechecking else self._heading
        if reader is None:
            raise YawError("heading_unavailable")
        revision = {"rechecked": "R9", "balanced": "R10"}.get(self._mode, "R8")
        for attempt in range(3):
            if attempt:
                self._runtime.sleep(0.025 if paced else 0.10)
            self._guard()
            started = perf_counter()
            frame = self._runtime.capture()
            captured = perf_counter()
            self._guard()
            heading = reader(frame) if frame is not None else None
            self._guard()
            if paced:
                self._runtime.log(
                    f"{revision} read={attempt + 1} capture_ms={(captured - started) * 1000:.1f} "
                    f"vision_ms={(perf_counter() - captured) * 1000:.1f} heading={heading}", detail=True,
                )
            if heading is not None and isfinite(heading):
                return heading
        raise YawError("heading_unavailable")

    def turn_by(self, degrees: float) -> TurnResult:
        """Signed relative rotation, including explicit +180 and -180."""
        if not isfinite(degrees) or abs(degrees) > 180:
            raise YawError("invalid_relative_angle")
        return self._turn(self._observe(), degrees)

    def turn_to(self, target: float) -> TurnResult:
        """Take the shortest arc to a heading in the sensor's coordinate system."""
        if not isfinite(target):
            raise YawError("invalid_heading")
        start = self._observe()
        return self._turn(start, angle_delta(target, start))

    def verify(self, target: float) -> float:
        """Check a fresh observation without issuing any input."""
        error = angle_delta(self._observe(), target)
        if not isfinite(error) or abs(error) > 2.5:
            raise YawError("settled_heading_disagrees")
        return error

    def _turn(self, start: float, goal: float) -> TurnResult:
        runtime, profile, mode = self._runtime, self._profile, self._mode
        # Probe first. The direct batch stays below 180 degrees even with
        # appreciable gain drift. Smaller batches then close the residual.
        fast = mode in ("fast", "direct")
        batch_deg = 30 if fast else 12
        pulse_gap, settle = (0.004, 0.090) if fast else (0.055, 0.24)
        gain = self._gain
        if gain is not None and self._step_limit is None:
            raise YawError("missing_tracking_limit")
        adaptive = mode in ("tracking", "compensated", "confirmed", "paced", "rechecked", "balanced") and self._step_limit is not None
        if adaptive:
            pulse_gap, settle = 0.004, 0.095
        if gain is not None:
            pulse_gap, settle = 0.003, 0.078
        if mode == "direct":
            pulse_gap = 0.002
        previous_ratio = None
        previous_nominal = 0.0
        confirmed = False
        balanced = mode == "balanced"
        rechecked = mode in ("rechecked", "balanced")
        paced = mode in ("paced", "rechecked", "balanced")
        revision = {"confirmed": "R7", "paced": "R8", "rechecked": "R9", "balanced": "R10"}.get(mode, "R6")
        if paced or mode == "confirmed":
            pulse_gap, settle = 0.002, 0.065
        corrections = 0
        pulses = 0
        progress = 0.0
        last = start
        tolerance = 0.65 if fast or abs(goal) < 5 else (1.0 if adaptive else 1.5)
        for step in range(16 if fast else 100):
            remaining = goal - progress
            left_finish = rechecked and goal <= -5
            if balanced:
                tolerance = 0.4
            elif left_finish:
                tolerance = 0.4 if remaining > 0 else 0.7
            if abs(remaining) <= tolerance:
                break
            sign = 1 if remaining > 0 else -1
            nominal_rate = profile.rate(sign)
            scale = gain.scale(sign) if gain is not None else 1.0
            rate = nominal_rate * scale
            if adaptive and self._step_limit is not None:
                limit = self._step_limit()
                if not isfinite(limit) or not 0 < limit <= (18 if gain is not None else 9.5):
                    raise YawError("invalid_tracking_limit")
                if (rechecked and (balanced or sign < 0) and abs(remaining) > 19
                        and sign * previous_nominal >= 7
                        and previous_ratio is not None and limit <= 3.5):
                    # A plausible large move already established direction.
                    # Keep the recovery step within the short optical-flow range.
                    limit = 8.0
                if confirmed:
                    limit = max(limit, 15.5 if paced else 14.0)
                if paced:
                    # Avoid the large jump after the probe. Leave room for
                    # six similar batches on a quarter turn.
                    limit = min(limit, 15.5)
                cap = int(limit * min(rate, nominal_rate))
                if step == 0:
                    cap = min(profile.pulse, cap)
            elif step == 0 or (mode == "tracking" and abs(goal) >= 60):
                cap = profile.pulse
            elif mode == "tracking":
                # Leave room for the heading already accumulated since the
                # last ground reference, within the optical flow's 12° limit.
                cap = int(7 * rate)
            elif mode == "direct" and step == 1:
                # The probe already confirmed the sign. Send the remaining angle
                # in calibrated pulses, checking focus and stop before each one.
                cap = round(min(96, abs(remaining)) * rate)
            elif fast and abs(remaining) <= 5:
                if corrections >= 3:
                    break
                corrections += 1
                cap = profile.pulse
            elif fast:
                cap = int(batch_deg * rate)
            else:
                cap = profile.pulse * max(1, min(3, int(batch_deg * rate / profile.pulse)))
            requested = abs(remaining)
            if left_finish and sign < 0 and requested <= 15.5:
                requested -= min(0.10 if balanced else 0.25, requested)
            units = max(1, min(cap, round(requested * rate)))
            input_started = perf_counter()
            pending = units
            while pending:
                self._guard()
                size = min(pending, profile.pulse)
                if not runtime.relative_camera(sign * profile.polarity * size, 0, expected_generation=self._generation):
                    raise YawError("input_rejected")
                pending -= size
                pulses += 1
                runtime.sleep(pulse_gap if pending else settle)
            if paced:
                runtime.log(f"{revision} batch={step + 1} input_and_settle_ms={(perf_counter() - input_started)*1000:.1f}",
                            detail=True)
            if mode == "tracking":
                runtime.log(f"地面跟踪 step={step + 1} dx={sign * profile.polarity * units} "
                            f"prior={last:+.2f} pulses={pulses}", detail=True)
            heading = self._observe()
            delta = angle_delta(heading, last)
            expected = sign * units / rate
            if gain is not None:
                valid = abs(delta) <= 24 and abs(delta - expected) <= max(2, abs(expected) * 0.35)
            elif mode == "direct" and step == 1:
                valid = abs(delta - expected) <= min(20, max(2, abs(expected) * 0.45))
            else:
                valid = (abs(delta) <= (40 if fast else 18)
                         and abs(delta - expected) <= max(2, units / rate * 0.45))
            repeated = False
            if (rechecked and step > 0 and abs(remaining) <= 18
                    and (not valid or delta * sign <= 0)):
                runtime.sleep(0.025)
                fresh = self._observe(rechecking=True)
                measured = angle_delta(fresh, last)
                runtime.log(f"{revision} end_recheck first={delta:+.2f} fresh={measured:+.2f} "
                            f"expected={expected:+.2f}", detail=True)
                # Use a fresh normal response or two agreeing same-direction
                # shortfalls. Reject a conflicting abnormal heading.
                normal = abs(measured - expected) <= max(2, abs(expected) * 0.35)
                shortfall = abs(measured - delta) <= 0.65 and 0 < measured * sign < abs(expected)
                valid = 0 < measured * sign <= 24 and (normal or shortfall)
                heading, delta = fresh, measured
                repeated = True
            if fast or not valid:
                runtime.log(f"{mode} dx={sign * profile.polarity * units}, delta={delta:+.2f}, heading={heading:+.2f}", detail=True)
            if delta * sign <= 0 or not valid:
                runtime.log("镜头响应与校准不符。若已修改横向灵敏度、反转或输入设置，请重新校准。")
                raise YawError("unexpected_response")
            if gain is not None and self._step_limit is not None:
                quality_limit = self._step_limit()
                nominal = sign * units / nominal_rate
                ratio = delta / nominal
                # Two consecutive stationary observations must independently agree
                # on the response before relaxing the conservative step limit.
                confirmed = (mode in ("confirmed", "paced", "rechecked", "balanced") and previous_ratio is not None
                             and nominal * previous_nominal > 0 and max(abs(nominal), abs(previous_nominal)) >= 7
                             and 0.85 <= ratio <= 1.15 and abs(previous_ratio - ratio) <= 0.055)
                previous_nominal = nominal
                previous_ratio = ratio if (0.78 if rechecked else 0.85) <= ratio <= 1.15 else None
                if repeated:
                    confirmed = False
                    previous_ratio = None
                if not repeated and (quality_limit >= 12 or confirmed):
                    gain.observe(nominal, delta, max_change=0.02 if paced else 0.15)
                runtime.log(
                    f"{revision} confirmed={confirmed} dx={sign * profile.polarity * units} delta={delta:+.2f} "
                    f"scale={scale:.4f}->{gain.scale(sign):.4f} next_limit={quality_limit:.1f}",
                    detail=True,
                )
            progress += delta
            last = heading
        if fast:
            runtime.log(f"{mode} 输入 {pulses} 次，小步纠偏 {corrections} 次。", detail=True)
        self._guard()
        error = progress - goal
        if abs(error) > 2.5 or abs(angle_delta(last, start + goal)) > 2.5:
            raise YawError("turn_unconfirmed")
        return TurnResult(goal, progress, last, error, pulses, corrections)
